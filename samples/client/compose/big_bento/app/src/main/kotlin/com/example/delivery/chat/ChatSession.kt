/*
 * Copyright 2024 Google LLC
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *      https://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

package com.example.delivery.chat

import android.util.Log
import androidx.a2ui.model.processor.A2uiSurfaceModel
import androidx.a2ui.model.protocol.A2uiClientErrorMessage
import androidx.a2ui.model.protocol.A2uiClientEventMessage
import androidx.a2ui.model.protocol.A2uiClientToServerMessage
import com.example.delivery.a2ui.AgentReplyParser
import com.example.delivery.a2ui.createdSurfaceId
import com.example.delivery.a2ui.describeA2uiMessage
import com.example.delivery.a2ui.repairTarget
import com.example.delivery.a2ui.toAgentInput
import com.example.delivery.chat.ChatMessage.AgentReply
import com.example.delivery.chat.ChatMessage.AppMessage
import com.example.delivery.chat.ChatMessage.ClientMessage
import com.example.delivery.chat.ChatMessage.UserPrompt
import com.example.delivery.order.AppContext
import com.example.delivery.order.DemoBackend
import com.example.delivery.order.DemoOrderStore
import java.io.IOException
import java.time.Instant
import kotlin.time.Duration
import kotlin.time.TimeMark
import kotlin.time.TimeSource
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

/**
 * A conversation with the agent, independent of how its UI is rendered:
 * 1. Prompts that the user types, and the A2UI client messages that the app sends, go to the
 *    [agent]. Every turn starts with the [AppContext] block, which the chat never shows.
 * 2. The agent's replies stream into [uiState]. Each A2UI message in them goes to [onA2uiMessage]
 *    as soon as it's ready.
 * 3. Each reply in [uiState] has the [surfaces] that it created.
 * 4. The fake [backend] applies each action of the user to the order before the agent hears of it.
 *
 * The demo aids build on it: they inject A2UI messages with [injectAgentMessage], hold errors
 * back, and replay the last reply slowly or one message at a time. What they inject and what they
 * hold shows in the chat.
 *
 * Call it from the main thread, and use a [scope] with the main dispatcher, such as
 * `viewModelScope`: the session keeps its state in plain fields.
 *
 * @param clock returns the current time, for the app context
 */
class ChatSession(
    private val agent: GeminiAgent,
    private val apiKeyStore: ApiKeyStore,
    private val orderStore: DemoOrderStore,
    private val scope: CoroutineScope,
    private val onA2uiMessage: (String) -> Unit,
    surfaces: StateFlow<List<A2uiSurfaceModel>>,
    private val backend: DemoBackend = DemoBackend(orderStore),
    private val timeSource: TimeSource = TimeSource.Monotonic,
    private val clock: () -> Instant = Instant::now,
) {
    private val state =
        MutableStateFlow(
            ChatUiState(
                apiKey = apiKeyStore.apiKey,
                usePriorityTier = apiKeyStore.usePriorityTier,
            )
        )

    val uiState: StateFlow<ChatUiState> =
        combine(state, surfaces, ChatUiState::withSurfaces)
            .stateIn(scope, SharingStarted.Eagerly, state.value.withSurfaces(surfaces.value))

    /** The system instruction that the agent follows. */
    val systemInstruction: String
        get() = agent.systemInstruction

    /** The IDs of the surfaces that are live in this chat, oldest first. */
    val liveSurfaceIds: List<String>
        get() =
            uiState.value.messages.flatMap { message ->
                (message as? AgentReply)?.surfaceModels.orEmpty().map { it.id }
            }

    /** Messages for the agent, which replies to them one batch at a time. */
    private val agentInputs = Channel<AgentInput>(Channel.UNLIMITED)

    /**
     * The errors that were reported since the agent's current reply started. The renderer can
     * report an error more than once, for example when a component with an error scrolls back into
     * view.
     */
    private val recentErrors = mutableSetOf<String>()

    /** How many replies the agent has had in this turn to fix each [repairTarget]. */
    private val repairAttempts = mutableMapOf<String, Int>()

    /** The errors that are held back while [ChatUiState.holdErrors] is on, oldest first. */
    private val heldErrors = ArrayDeque<HeldError>()

    private var lastReply: ReplyRecording? = null
    private var stepReplay: StepReplayRun? = null
    private var nextMessageId = 0L
    private var isReplaying = false

    init {
        scope.launch {
            while (true) {
                val inputs = receiveAgentInputs()
                // The agent gets a chance to fix each part of its UI that these messages report
                // errors in, and new errors in its reply are reported again.
                for (target in inputs.flatMap { it.repairTargets }.distinct()) {
                    repairAttempts[target] = (repairAttempts[target] ?: 0) + 1
                }
                recentErrors.clear()
                // The context is as fresh as the turn: the fake backend has already applied the
                // actions in it. The first turn after a reset of the order starts its delivery
                // clock, so the order is due 34 minutes after the first prompt.
                val now = clock()
                val context = AppContext.render(orderStore.current, orderStore.startClock(now), now)
                val turn = AppContext.prepend(context, inputs.joinToString("\n") { it.text })
                val prompt = inputs.find { it.isPrompt }?.text
                streamAgentReply(
                    chunks = agent.streamReply(turn),
                    recording = prompt?.let { ReplyRecording(it, timeSource) },
                )
            }
        }
    }

    /** Sends a prompt that the user typed or tapped to the agent. */
    fun sendPrompt(prompt: String) {
        val text = AppContext.strip(prompt).trim()
        if (text.isEmpty() || state.value.isAgentReplying) return
        state.update { it.copy(stepReplay = null) }
        addMessage(UserPrompt(nextMessageId++, text))
        // A new turn gives the agent new chances to fix its UI.
        repairAttempts.clear()
        agentInputs.trySend(AgentInput(text, isPrompt = true))
    }

    /**
     * Applies an A2UI message as if the agent had sent it: records [json] in the JSON card of the
     * newest reply, shows it in the chat as a message of its own, and forwards it to
     * [onA2uiMessage]. This is how the demo aids reach the renderer.
     */
    fun injectAgentMessage(json: String) {
        val replies = state.value.messages.filterIsInstance<AgentReply>()
        // A surface belongs to the reply that created it.
        val newSurfaceId =
            createdSurfaceId(json)?.takeIf { id -> replies.none { id in it.surfaceIds } }
        val newestReply =
            replies.lastOrNull()
                ?: AgentReply(nextMessageId++, isStreaming = false).also(::addMessage)
        updateReply(
            newestReply.copy(
                surfaceIds = newestReply.surfaceIds + listOfNotNull(newSurfaceId),
                a2uiMessages = newestReply.a2uiMessages + json,
            )
        )
        addMessage(AppMessage(nextMessageId++, describeA2uiMessage(json), json))
        onA2uiMessage(json)
    }

    /**
     * Sends a user action or a rendering error to the agent.
     *
     * An action goes to the fake backend first, which can drop it. While [ChatUiState.holdErrors]
     * is on, an error waits instead, until [setHoldErrors] turns it off: the chat shows it as held.
     * Actions are never held.
     */
    fun sendClientMessage(message: A2uiClientToServerMessage) {
        val json = message.toAgentInput()
        if (isReplaying) {
            // The agent already got the errors in the replayed reply, and isn't part of the replay.
            Log.d(LogTag, "Not sending a client message during a replay: $json")
            return
        }
        when (message) {
            is A2uiClientEventMessage -> {
                Log.i(LogTag, "Action: $json")
                if (!backend.apply(message)) {
                    Log.i(LogTag, "The backend dropped the action")
                    return
                }
            }
            is A2uiClientErrorMessage -> {
                Log.w(LogTag, "Rendering error: $json")
                if (!shouldSendError(message, json)) return
                if (state.value.holdErrors) {
                    holdError(message, json)
                    return
                }
            }
        }
        enqueueClientMessage(message)
    }

    /**
     * Turns holding back rendering errors on or off. Turning it off sends the errors that were held
     * to the agent.
     */
    fun setHoldErrors(enabled: Boolean) {
        state.update { it.copy(holdErrors = enabled) }
        if (!enabled) sendHeldErrors()
    }

    /**
     * Sends the held errors to the agent, oldest first, in one turn. Their messages stay where
     * they are in the chat, and are no longer marked as held.
     */
    private fun sendHeldErrors() {
        if (heldErrors.isEmpty()) return
        val held = heldErrors.toList()
        heldErrors.clear()
        val sentIds = held.map { it.messageId }.toSet()
        state.update { current ->
            current.copy(
                messages =
                    current.messages.map { message ->
                        if (message is ClientMessage && message.id in sentIds) {
                            message.copy(isHeld = false)
                        } else {
                            message
                        }
                    },
                heldErrorCount = 0,
            )
        }
        // One input for all of them. The session can take an input as soon as it is queued, so
        // separate inputs could go to the agent in separate turns.
        agentInputs.trySend(
            AgentInput(
                text = held.joinToString("\n") { it.json },
                repairTargets = held.map { it.error.repairTarget }.distinct(),
            )
        )
    }

    /** Shows [message] once, where errors are shown. */
    fun showNotice(message: String) {
        state.update { it.copy(errorMessage = message) }
    }

    /** Scrolls the chat to the reply that created the surface [surfaceId], if it's live. */
    fun revealSurface(surfaceId: String) {
        val reply =
            uiState.value.messages.find { message ->
                (message as? AgentReply)?.surfaceModels.orEmpty().any { it.id == surfaceId }
            } ?: return
        state.update { it.copy(revealMessageId = reply.id) }
    }

    fun onMessageRevealed() {
        state.update { it.copy(revealMessageId = null) }
    }

    /**
     * Replays the agent's last reply to a prompt, [ReplaySlowdown] times slower than it arrived, so
     * that you can watch its UI load. The replay doesn't call the agent, and the conversation
     * continues from the replayed reply. Call it after [clear], while the agent isn't replying.
     */
    fun replayLastReply() {
        val recording = lastReply ?: return
        if (isReplaying || state.value.isAgentReplying) return
        addMessage(UserPrompt(nextMessageId++, recording.prompt))
        agent.conversationId = recording.conversationId
        isReplaying = true
        scope.launch {
            try {
                streamAgentReply(recording.replay(ReplaySlowdown))
            } finally {
                isReplaying = false
            }
        }
    }

    /**
     * Replays the agent's last reply to a prompt one A2UI message at a time: the text of the reply
     * shows at once, and each call of [nextReplayStep] applies the next message. The replay doesn't
     * call the agent. Call it after [clear], while the agent isn't replying.
     */
    fun replayStepByStep() {
        val recording = lastReply ?: return
        if (isReplaying || state.value.isAgentReplying) return
        addMessage(UserPrompt(nextMessageId++, recording.prompt))
        agent.conversationId = recording.conversationId
        val replyId = nextMessageId++
        addMessage(AgentReply(replyId, text = recording.text, isStreaming = false))
        if (recording.messages.isEmpty()) return
        isReplaying = true
        stepReplay = StepReplayRun(replyId, recording.messages)
        state.update { it.copy(stepReplay = StepReplay(applied = 0, recording.messages.size)) }
    }

    /** Applies the next A2UI message of the reply that [replayStepByStep] replays. */
    fun nextReplayStep() {
        val run = stepReplay ?: return
        val reply = state.value.messages.find { it.id == run.replyId } as? AgentReply ?: return
        val message = run.messages[run.applied++]
        val newSurfaceId = createdSurfaceId(message)?.takeIf { it !in reply.surfaceIds }
        updateReply(
            reply.copy(
                surfaceIds = reply.surfaceIds + listOfNotNull(newSurfaceId),
                a2uiMessages = reply.a2uiMessages + message,
            )
        )
        onA2uiMessage(message)
        state.update {
            it.copy(
                stepReplay =
                    StepReplay(run.applied, run.messages.size, describeA2uiMessage(message))
            )
        }
        if (run.applied == run.messages.size) {
            stepReplay = null
            isReplaying = false
        }
    }

    /** Starts a new conversation with the agent. Call it only while the agent isn't replying. */
    fun clear() {
        agent.resetConversation()
        backend.startNewChat()
        recentErrors.clear()
        repairAttempts.clear()
        heldErrors.clear()
        stepReplay = null
        isReplaying = false
        state.update {
            it.copy(
                messages = emptyList(),
                heldErrorCount = 0,
                stepReplay = null,
                revealMessageId = null,
            )
        }
    }

    fun saveApiKey(apiKey: String, usePriorityTier: Boolean = apiKeyStore.usePriorityTier) {
        apiKeyStore.apiKey = apiKey.trim()
        apiKeyStore.usePriorityTier = usePriorityTier
        state.update {
            it.copy(
                apiKey = apiKeyStore.apiKey,
                usePriorityTier = apiKeyStore.usePriorityTier,
            )
        }
    }

    fun onErrorShown() {
        state.update { it.copy(errorMessage = null) }
    }

    /** Shows [message] in the chat, and queues it for the agent. */
    private fun enqueueClientMessage(message: A2uiClientToServerMessage) {
        val json = message.toAgentInput()
        addMessage(clientMessageOf(message, json))
        val repairTarget = (message as? A2uiClientErrorMessage)?.repairTarget
        agentInputs.trySend(AgentInput(json, listOfNotNull(repairTarget)))
    }

    /**
     * Shows [error], as [json], in the chat as a held message, which waits until [setHoldErrors]
     * turns holding off. The renderer can report an error again while it waits, and it is only
     * held once.
     */
    private fun holdError(error: A2uiClientErrorMessage, json: String) {
        if (heldErrors.any { it.json == json }) return
        val message = clientMessageOf(error, json, isHeld = true)
        heldErrors += HeldError(message.id, error, json)
        addMessage(message)
        state.update { it.copy(heldErrorCount = heldErrors.size) }
    }

    /** The chat's message for [message], which is [json] for the agent. */
    private fun clientMessageOf(
        message: A2uiClientToServerMessage,
        json: String,
        isHeld: Boolean = false,
    ) =
        ClientMessage(
            id = nextMessageId++,
            name =
                when (message) {
                    is A2uiClientEventMessage -> message.type
                    is A2uiClientErrorMessage -> message.code
                },
            isError = message is A2uiClientErrorMessage,
            json = json,
            isHeld = isHeld,
        )

    /**
     * Returns whether to send [error], as [json], to the agent. It isn't sent again if it was
     * already reported during the agent's current reply. And if the agent has run out of attempts
     * to fix that part of its UI, the error is shown to the user instead.
     */
    private fun shouldSendError(error: A2uiClientErrorMessage, json: String): Boolean {
        if (!recentErrors.add(json)) {
            Log.d(LogTag, "Not sending the error again during the same reply")
            return false
        }
        if ((repairAttempts[error.repairTarget] ?: 0) >= MaxRepairAttempts) {
            // The agent already tried to fix this part of its UI, so don't retry in a loop.
            Log.w(LogTag, "Not sending the error: the agent already tried to fix it")
            state.update { it.copy(errorMessage = error.message) }
            return false
        }
        return true
    }

    /**
     * Waits for the next message for the agent, and takes the messages that are already waiting
     * too, such as the ones that arrived while the agent was replying, so they're sent together.
     */
    private suspend fun receiveAgentInputs(): List<AgentInput> {
        val next = agentInputs.receive()
        val waiting = generateSequence { agentInputs.tryReceive().getOrNull() }
        return listOf(next) + waiting
    }

    /**
     * Shows the agent's reply as its [chunks] stream in, and sends its A2UI messages to
     * [onA2uiMessage]. The chunks also go to [recording], which becomes the reply that
     * [replayLastReply] and [replayStepByStep] replay if the reply completes.
     */
    private suspend fun streamAgentReply(chunks: Flow<String>, recording: ReplyRecording? = null) {
        val replyId = nextMessageId++
        val parser = AgentReplyParser()
        // A surface belongs to the reply that created it, even if a later reply tries to create
        // it again.
        val earlierSurfaceIds =
            state.value.messages.flatMap { (it as? AgentReply)?.surfaceIds.orEmpty() }
        fun showReply(isStreaming: Boolean) =
            updateReply(
                AgentReply(
                    id = replyId,
                    text = parser.text,
                    surfaceIds = parser.createdSurfaceIds - earlierSurfaceIds,
                    a2uiMessages = parser.messages,
                    isStreaming = isStreaming,
                )
            )

        addMessage(AgentReply(replyId))
        try {
            chunks.collect { chunk ->
                recording?.add(chunk)
                parser.append(chunk).forEach(onA2uiMessage)
                showReply(isStreaming = true)
            }
            parser.finish().forEach(onA2uiMessage)
            if (recording != null) {
                recording.conversationId = agent.conversationId
                recording.text = parser.text
                recording.messages = parser.messages
                lastReply = recording
                state.update { it.copy(canReplay = true) }
            }
        } catch (e: IOException) {
            Log.w(LogTag, "The agent couldn't reply", e)
            state.update { it.copy(errorMessage = e.message ?: e.toString()) }
        } finally {
            showReply(isStreaming = false)
        }
    }

    private fun addMessage(message: ChatMessage) {
        state.update { it.copy(messages = it.messages + message) }
    }

    /** Replaces the reply with the same ID, or removes it if it has finished without content. */
    private fun updateReply(reply: AgentReply) {
        val isEmpty = !reply.isStreaming && reply.text.isEmpty() && reply.a2uiMessages.isEmpty()
        state.update { current ->
            current.copy(
                messages =
                    current.messages.mapNotNull { message ->
                        when {
                            message.id != reply.id -> message
                            isEmpty -> null
                            else -> reply
                        }
                    }
            )
        }
    }

    /**
     * What the app sends to the agent, as [text]: a prompt, or A2UI client messages, one per line.
     *
     * @property repairTargets the parts of the agent's UI that the errors in [text] are about
     */
    private class AgentInput(
        val text: String,
        val repairTargets: List<String> = emptyList(),
        val isPrompt: Boolean = false,
    )

    /** An [error] that is held back, as [json], and the ID of its message in the chat. */
    private class HeldError(
        val messageId: Long,
        val error: A2uiClientErrorMessage,
        val json: String,
    )

    /** A step-by-step replay of [messages] into the reply with [replyId]. */
    private class StepReplayRun(val replyId: Long, val messages: List<String>) {
        var applied = 0
    }

    /**
     * The chunks of the agent's reply to [prompt], with the time at which each one arrived, and
     * the [text] and the A2UI [messages] that they add up to.
     */
    private class ReplyRecording(val prompt: String, private val timeSource: TimeSource) {
        var conversationId: String? = null
        var text: String = ""
        var messages: List<String> = emptyList()

        private var firstChunkMark: TimeMark? = null
        private val chunks = mutableListOf<Pair<Duration, String>>()

        /** Records a [chunk] that just arrived. The time is measured from the first chunk. */
        fun add(chunk: String) {
            val mark = firstChunkMark ?: timeSource.markNow().also { firstChunkMark = it }
            chunks += mark.elapsedNow() to chunk
        }

        /** Emits the recorded chunks, with the gaps between them made [slowdown] times longer. */
        fun replay(slowdown: Int): Flow<String> = flow {
            var previous = Duration.ZERO
            for ((time, chunk) in chunks) {
                delay((time - previous) * slowdown)
                previous = time
                emit(chunk)
            }
        }
    }

    private companion object {
        /** How many replies the agent gets in each turn to fix each part of its UI. */
        const val MaxRepairAttempts = 2

        /** How many times slower than the original a replayed reply streams in. */
        const val ReplaySlowdown = 8

        const val LogTag = "ChatSession"
    }
}

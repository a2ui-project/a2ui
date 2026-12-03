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

import androidx.a2ui.compose.runtime.A2uiMessageParser
import androidx.a2ui.compose.runtime.A2uiMessageProcessor
import androidx.a2ui.model.processor.processInput
import androidx.a2ui.model.protocol.A2uiClientToServerMessage
import com.example.delivery.Brand
import com.example.delivery.R
import com.example.delivery.a2ui.catalog.createCatalog
import com.example.delivery.a2ui.clearSurfaces
import com.example.delivery.chat.ChatMessage.AgentReply
import com.example.delivery.chat.ChatMessage.AppMessage
import com.example.delivery.chat.ChatMessage.ClientMessage
import com.example.delivery.order.DemoOrder
import com.example.delivery.order.DemoOrderStore
import com.google.common.truth.Truth.assertThat
import java.time.Duration
import java.time.Instant
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.job
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment

/**
 * Tests the demo aids against a real renderer, connected to the chat session as the app connects
 * it.
 */
@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(RobolectricTestRunner::class)
class DemoAidsTest {
    private val context = RuntimeEnvironment.getApplication()
    private var now = Instant.parse("2026-12-01T19:14:00Z")
    private val orderStore = DemoOrderStore(context, clock = { now })

    /** How long the agent takes to reply. */
    private var replyDelayMillis = 0L

    /** The rest of a reply that is streaming in would undo what an aid writes. */
    @Test
    fun aidsThatWriteToASurface_waitForTheReplyToFinish() = runTest {
        val app = createApp()
        app.chat.sendPrompt("Where's my order?")
        advanceUntilIdle()
        replyDelayMillis = 1_000
        app.chat.sendPrompt("Show a countdown")
        runCurrent()
        assertThat(app.chat.uiState.value.isAgentReplying).isTrue()

        app.aids.kitchenOnItsWay()
        app.aids.kitchenArrivedEarly()
        runCurrent()

        assertThat(orderStore.current.status).isEqualTo(DemoOrder.StatusPreparing)
        assertThat(app.chat.uiState.value.messages.filterIsInstance<AppMessage>()).isEmpty()
        assertThat(app.chat.uiState.value.errorMessage).isNull()

        advanceUntilIdle()
        app.aids.kitchenOnItsWay()
        advanceUntilIdle()

        assertThat(orderStore.current.status).isEqualTo(DemoOrder.StatusOnItsWay)
        assertThat(app.chat.uiState.value.messages.filterIsInstance<AppMessage>()).hasSize(1)
    }

    @Test
    fun kitchenOnItsWay_updatesTheStatusOfTheorderCardInPlace() = runTest {
        val app = createApp()
        app.chat.sendPrompt("Where's my order?")
        advanceUntilIdle()

        app.aids.kitchenOnItsWay()
        advanceUntilIdle()

        assertThat(orderStore.current.status).isEqualTo(DemoOrder.StatusOnItsWay)
        // The update is in the JSON of the reply, as if the agent had sent it.
        assertThat(app.lastReply().a2uiMessages.last())
            .isEqualTo(
                """{"version":"v0.9","updateDataModel":{"surfaceId":"order","path":"/order/statusLabel","value":"${Brand.statusLabel(DemoOrder.StatusOnItsWay)}"}}"""
            )
        // And it shows in the chat by itself, as what the app sent.
        val shown = app.chat.uiState.value.messages.last() as AppMessage
        assertThat(shown.description).isEqualTo("updateDataModel · /order/statusLabel")
        assertThat(shown.json).isEqualTo(app.lastReply().a2uiMessages.last())
        assertThat(app.clientMessages).isEmpty()
        assertThat(app.chat.uiState.value.errorMessage).isNull()
    }

    @Test
    fun kitchenOnItsWay_withoutAnorderCard_changesTheOrder_andSaysSo() = runTest {
        val app = createApp()

        app.aids.kitchenOnItsWay()
        advanceUntilIdle()

        assertThat(orderStore.current.status).isEqualTo(DemoOrder.StatusOnItsWay)
        assertThat(app.chat.uiState.value.messages).isEmpty()
        assertThat(app.chat.uiState.value.errorMessage)
            .isEqualTo(context.getString(R.string.no_order_surface))
    }

    @Test
    fun kitchenArrivedEarly_makesTheOrderDueNow_andZeroesTheCountdown() = runTest {
        val app = createApp()
        app.chat.sendPrompt("Show a live countdown")
        advanceUntilIdle()
        now += Duration.ofMinutes(5)

        app.aids.kitchenArrivedEarly()
        advanceUntilIdle()

        assertThat(orderStore.etaAt).isEqualTo(now)
        assertThat(app.lastReply().a2uiMessages.last())
            .isEqualTo(
                """{"version":"v0.9","updateDataModel":{"surfaceId":"countdown","path":"/etaSeconds","value":0}}"""
            )
        // The chat scrolls to the countdown, which only dispatches its action while on screen.
        assertThat(app.chat.uiState.value.revealMessageId).isEqualTo(app.lastReply().id)
        val shown = app.chat.uiState.value.messages.last() as AppMessage
        assertThat(shown.description).isEqualTo("updateDataModel · /etaSeconds")
        assertThat(app.clientMessages).isEmpty()
    }

    @Test
    fun kitchenArrivedEarly_withoutACountdown_makesTheOrderDueNow_andSaysSo() = runTest {
        val app = createApp()
        app.chat.sendPrompt("Where's my order?")
        advanceUntilIdle()
        now += Duration.ofMinutes(5)

        app.aids.kitchenArrivedEarly()
        advanceUntilIdle()

        assertThat(orderStore.etaAt).isEqualTo(now)
        assertThat(app.chat.uiState.value.errorMessage)
            .isEqualTo(context.getString(R.string.no_countdown_surface))
        assertThat(app.chat.uiState.value.revealMessageId).isNull()
    }

    /**
     * Self-correction, with a real renderer: Hold errors is ticked, the agent uses a component
     * that the catalog doesn't have, and Hold errors is unticked.
     */
    @Test
    fun holdErrors_holdsTheErrorOfAReply_andTurningItOffSendsItToTheAgent() = runTest {
        val app = createApp()
        app.aids.setHoldErrors(true)

        app.chat.sendPrompt("Show a sparkline")
        advanceUntilIdle()

        // The chat ends with the error that the renderer reported about the component. It is
        // held: the agent hasn't replied to it.
        val messages = app.chat.uiState.value.messages
        assertThat(messages.filterIsInstance<AgentReply>()).hasSize(1)
        val held = messages.last() as ClientMessage
        assertThat(held.isHeld).isTrue()
        assertThat(held.name).isEqualTo("VALIDATION_FAILED")
        assertThat(held.json).contains("Component type 'Sparkline' not found in catalog")
        assertThat(app.chat.uiState.value.heldErrorCount).isEqualTo(1)

        app.aids.setHoldErrors(false)
        advanceUntilIdle()

        // The agent replies, after the message of the error, which is no longer held.
        val after = app.chat.uiState.value.messages
        assertThat((after[after.size - 2] as ClientMessage).isHeld).isFalse()
        assertThat((after.last() as AgentReply).text).isEqualTo("Here.")
        assertThat(app.chat.uiState.value.holdErrors).isFalse()
        assertThat(app.chat.uiState.value.heldErrorCount).isEqualTo(0)
        // The renderer still works: the surface is live.
        assertThat(app.chat.liveSurfaceIds).containsExactly("sparkline")
    }

    @Test
    fun resetDemoOrder_restoresTheOrder_andClearsTheChat() = runTest {
        val app = createApp()
        app.chat.sendPrompt("Where's my order?")
        advanceUntilIdle()
        app.aids.kitchenOnItsWay()
        now += Duration.ofHours(2)

        app.aids.resetDemoOrder()
        advanceUntilIdle()

        assertThat(orderStore.current).isEqualTo(DemoOrder())
        assertThat(app.chat.uiState.value.messages).isEmpty()
        assertThat(app.chat.liveSurfaceIds).isEmpty()
    }

    @Test
    fun resetDemoOrder_stopsTheDeliveryClock_untilTheNextPrompt() = runTest {
        val app = createApp()
        app.chat.sendPrompt("Where's my order?")
        advanceUntilIdle()
        assertThat(orderStore.etaAt).isEqualTo(now + Duration.ofMinutes(34))

        app.aids.resetDemoOrder()
        advanceUntilIdle()
        // The order was reset some minutes before the first prompt.
        now += Duration.ofMinutes(12)

        assertThat(orderStore.etaAt).isNull()

        app.chat.sendPrompt("Where's my order?")
        advanceUntilIdle()

        assertThat(orderStore.etaAt).isEqualTo(now + Duration.ofMinutes(34))
    }

    /** The chat session, the renderer and the demo aids, connected as in the app. */
    private class App(
        val chat: ChatSession,
        val aids: DemoAids,
        val clientMessages: List<A2uiClientToServerMessage>,
    ) {
        fun lastReply() = chat.uiState.value.messages.filterIsInstance<AgentReply>().last()
    }

    private fun TestScope.createApp(): App {
        val scope = CoroutineScope(StandardTestDispatcher(testScheduler) + Job())
        backgroundScope.coroutineContext.job.invokeOnCompletion { scope.cancel() }
        val processor = A2uiMessageProcessor(catalogs = listOf(createCatalog(context)))
        val messageParser = A2uiMessageParser()
        val clientMessages = mutableListOf<A2uiClientToServerMessage>()
        // The agent replies to a prompt with a surface, and to an error with text.
        val transport = GeminiTransport { _, _, body ->
            val messages =
                when {
                    "\\\"error\\\"" in body -> emptyList()
                    "countdown" in body -> countdownCard
                    "sparkline" in body -> sparklineCard
                    else -> orderCard
                }
            val reply = JsonPrimitive("Here.\n<a2ui-json>\n$messages\n</a2ui-json>")
            flow {
                delay(replyDelayMillis)
                emit("""data: {"delta": {"type": "text", "text": $reply}}""")
            }
        }
        val chat =
            ChatSession(
                agent = GeminiAgent(systemInstruction = "", apiKey = { "key" }, transport = transport),
                apiKeyStore = ApiKeyStore(context),
                orderStore = orderStore,
                scope = scope,
                onA2uiMessage = { processor.processInput(messageParser, it) },
                surfaces = processor.activeSurfaces,
                clock = { now },
            )
        scope.launch { processor.collectMessages() }
        scope.launch(start = CoroutineStart.UNDISPATCHED) {
            processor.outboundEvents.collect { message ->
                clientMessages += message
                chat.sendClientMessage(message)
            }
        }
        val aids =
            DemoAids(chat, orderStore, context.resources) {
                processor.clearSurfaces()
                chat.clear()
            }
        return App(chat, aids, clientMessages)
    }

    private val catalogId = createCatalog(context).id

    private val orderCard =
        listOf(
            """{"version":"v0.9","createSurface":{"surfaceId":"order","catalogId":"$catalogId"}}""",
            """{"version":"v0.9","updateComponents":{"surfaceId":"order","components":[{"id":"root","component":"Text","text":{"path":"/order/statusLabel"}}]}}""",
            """{"version":"v0.9","updateDataModel":{"surfaceId":"order","path":"/order","value":{"statusLabel":"${Brand.statusLabel(DemoOrder.StatusPreparing)}"}}}""",
        )

    /** The countdown's surface, with a text in place of the component. */
    private val countdownCard =
        listOf(
            """{"version":"v0.9","createSurface":{"surfaceId":"countdown","catalogId":"$catalogId"}}""",
            """{"version":"v0.9","updateComponents":{"surfaceId":"countdown","components":[{"id":"root","component":"Text","text":"${Brand.CountdownLabel}"}]}}""",
            """{"version":"v0.9","updateDataModel":{"surfaceId":"countdown","path":"/","value":{"etaSeconds":2040}}}""",
        )

    /** A surface with a component that the catalog doesn't have. */
    private val sparklineCard =
        listOf(
            """{"version":"v0.9","createSurface":{"surfaceId":"sparkline","catalogId":"$catalogId"}}""",
            """{"version":"v0.9","updateComponents":{"surfaceId":"sparkline","components":[{"id":"root","component":"Sparkline","points":[3,1,2]}]}}""",
        )
}

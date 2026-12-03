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

import androidx.a2ui.model.processor.A2uiSurfaceModel

/**
 * The state of the Help screen.
 *
 * @property errorMessage a message to show once, such as an error or a notice from a demo aid
 * @property canReplay whether there's a reply to a prompt that can be replayed
 * @property stepReplay the progress of a step-by-step replay, or null if there's none
 * @property holdErrors whether rendering errors are held back instead of sent to the agent
 * @property heldErrorCount how many rendering errors are held back
 * @property revealMessageId the ID of a message to scroll to, or null
 */
data class ChatUiState(
    val messages: List<ChatMessage> = emptyList(),
    val apiKey: String = "",
    val usePriorityTier: Boolean = false,
    val errorMessage: String? = null,
    val canReplay: Boolean = false,
    val stepReplay: StepReplay? = null,
    val holdErrors: Boolean = false,
    val heldErrorCount: Int = 0,
    val revealMessageId: Long? = null,
) {
    val hasApiKey: Boolean
        get() = apiKey.isNotBlank()

    /** Whether a reply is streaming in, or being replayed step by step. */
    val isAgentReplying: Boolean
        get() =
            messages.any { it is ChatMessage.AgentReply && it.isStreaming } ||
                stepReplay?.isFinished == false
}

/**
 * The progress of a step-by-step replay of a reply's A2UI messages.
 *
 * @property applied how many messages have been applied
 * @property total how many messages the reply has
 * @property lastMessage what the last applied message was, such as `updateComponents · 4
 *   components`, or null before the first one
 */
data class StepReplay(val applied: Int, val total: Int, val lastMessage: String? = null) {
    val isFinished: Boolean
        get() = applied >= total
}

/** A message in the chat. */
sealed interface ChatMessage {
    /** A unique ID, which identifies the message in the message list. */
    val id: Long

    /** A prompt that the user typed or tapped. */
    data class UserPrompt(override val id: Long, val text: String) : ChatMessage

    /**
     * An A2UI client-to-server message of the app for the agent: an action that the user triggered
     * in a surface, or an error that the renderer reported.
     *
     * @property name the name of the action, or the code of the error
     * @property json the message as the agent receives it
     * @property isHeld whether this is an error that the demo holds back: the agent hasn't got it
     *   yet
     */
    data class ClientMessage(
        override val id: Long,
        val name: String,
        val isError: Boolean,
        val json: String,
        val isHeld: Boolean = false,
    ) : ChatMessage

    /**
     * An A2UI message that the app applied by itself, as if the agent had sent it: what a demo aid
     * injects, such as the kitchen's update of the order's status. Its chip says "Code:", because
     * plain code wrote the message, and no model did.
     *
     * @property description the type of the message and what it changes, such as `updateDataModel
     *   · /order/statusLabel`
     * @property json the message
     */
    data class AppMessage(override val id: Long, val description: String, val json: String) :
        ChatMessage

    /**
     * A reply from the agent.
     *
     * @property text the plain text of the reply
     * @property surfaceIds the IDs of the A2UI surfaces that the reply created
     * @property surfaceModels the models of the A2UI surfaces that the reply created and that are
     *   still active, in the order of [surfaceIds]
     * @property a2uiMessages the A2UI messages in the reply, as JSON
     * @property isStreaming whether the reply is still streaming in
     */
    data class AgentReply(
        override val id: Long,
        val text: String = "",
        val surfaceIds: List<String> = emptyList(),
        val surfaceModels: List<A2uiSurfaceModel> = emptyList(),
        val a2uiMessages: List<String> = emptyList(),
        val isStreaming: Boolean = true,
    ) : ChatMessage
}

/** Returns this state with the active [surfaces] in the agent replies that created them. */
internal fun ChatUiState.withSurfaces(surfaces: List<A2uiSurfaceModel>): ChatUiState {
    val surfacesById = surfaces.associateBy { it.id }
    return copy(
        messages =
            messages.map { message ->
                if (message is ChatMessage.AgentReply) {
                    message.copy(
                        surfaceModels = message.surfaceIds.mapNotNull { surfacesById[it] }
                    )
                } else {
                    message
                }
            }
    )
}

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
import com.example.delivery.chat.ChatMessage.AgentReply
import com.example.delivery.chat.ChatMessage.UserPrompt
import com.google.common.truth.Truth.assertThat
import org.junit.Test
import org.junit.runner.RunWith
import org.junit.runners.JUnit4

@RunWith(JUnit4::class)
class ChatUiStateTest {

    @Test
    fun withSurfaces_putsEachSurfaceInTheReplyThatCreatedIt() {
        val order = FakeSurface("order")
        val tip = FakeSurface("tip")
        val quiz = FakeSurface("quiz")
        val state =
            ChatUiState(
                messages =
                    listOf(
                        UserPrompt(id = 0, text = "Where's my order?"),
                        AgentReply(id = 1, surfaceIds = listOf("order", "tip")),
                        AgentReply(id = 2, surfaceIds = listOf("quiz")),
                    )
            )

        val messages = state.withSurfaces(listOf(quiz, tip, order)).messages

        assertThat(messages[0]).isEqualTo(state.messages[0])
        assertThat((messages[1] as AgentReply).surfaceModels).containsExactly(order, tip).inOrder()
        assertThat((messages[2] as AgentReply).surfaceModels).containsExactly(quiz)
    }

    @Test
    fun withSurfaces_deletedSurface_isLeftOut() {
        val tip = FakeSurface("tip")
        val state = ChatUiState(messages = listOf(AgentReply(id = 1, surfaceIds = listOf("order"))))

        val reply = state.withSurfaces(listOf(tip)).messages.single() as AgentReply

        assertThat(reply.surfaceModels).isEmpty()
    }

    private class FakeSurface(override val id: String) : A2uiSurfaceModel
}

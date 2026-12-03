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

package com.example.delivery.ui

import androidx.a2ui.model.protocol.A2uiClientErrorMessage
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.test.ComposeUiTest
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.isToggleable
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.v2.runComposeUiTest
import com.example.delivery.chat.ApiKeyStore
import com.example.delivery.chat.ChatMessage.AgentReply
import com.example.delivery.chat.ChatMessage.AppMessage
import com.example.delivery.chat.ChatMessage.ClientMessage
import com.example.delivery.chat.ChatMessage.UserPrompt
import com.example.delivery.chat.ChatSession
import com.example.delivery.chat.ChatUiState
import com.example.delivery.chat.DemoAids
import com.example.delivery.chat.GeminiAgent
import com.example.delivery.chat.GeminiTransport
import com.example.delivery.order.DemoOrderStore
import com.example.delivery.ui.theme.DeliveryTheme
import com.google.common.truth.Truth.assertThat
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.emptyFlow
import org.junit.After
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment

/** Tests what the Help screen shows for a state of the chat. */
@RunWith(RobolectricTestRunner::class)
class ChatScreenTest {
    private val context = RuntimeEnvironment.getApplication()
    private val scope = CoroutineScope(Dispatchers.Unconfined + Job())
    private val orderStore = DemoOrderStore(context)

    @After
    fun cancelScope() {
        scope.cancel()
    }

    @Test
    fun topBar_withoutASwitchOfTheDemo_hasNoBadge() = runComposeUiTest {
        show(ChatUiState(apiKey = "key"))

        onNodeWithText("Help").assertIsDisplayed()
        onNodeWithText("Errors held", substring = true).assertDoesNotExist()
    }

    @Test
    fun topBar_whileErrorsAreHeld_saysHowMany() = runComposeUiTest {
        show(ChatUiState(apiKey = "key", holdErrors = true, heldErrorCount = 1))

        onNodeWithText("Errors held: 1").assertIsDisplayed()
    }

    /** The empty chat suggests its five prompts, in their order, and no other. */
    @Test
    fun emptyChat_suggestsItsFivePrompts() = runComposeUiTest {
        show(ChatUiState(apiKey = "key"))

        val prompts = SuggestionChips.map { context.getString(it.prompt) }
        assertThat(prompts)
            .containsExactly(
                "Where's my order?",
                "Change the delivery address",
                "Show a live countdown until my order arrives. Use a Countdown component.",
                "Add a tip",
                "While I wait, run a London pub quiz!",
            )
            .inOrder()
        // On a small screen, the empty chat scrolls.
        for (prompt in prompts) {
            onNodeWithText(prompt).performScrollTo().assertIsDisplayed().assertIsEnabled()
        }
        onNodeWithText("Can you deliver it later this evening?").assertDoesNotExist()
    }

    /** The menu has one item for the errors, a switch, and nothing that writes a rogue value. */
    @Test
    fun menu_hasOneSwitchForTheErrors_andNoRogueWrite() = runComposeUiTest {
        show(ChatUiState(apiKey = "key", holdErrors = true, heldErrorCount = 1))

        onNodeWithContentDescription("More options").performClick()

        onNodeWithText("Hold errors").assertIsEnabled()
        onNodeWithText("Send held errors").assertDoesNotExist()
        onNodeWithText("Rogue write").assertDoesNotExist()
    }

    /** Unticking Hold errors sends the held error to the agent. */
    @Test
    fun menu_untickingHoldErrors_sendsTheHeldErrorsToTheAgent() = runComposeUiTest {
        val requests = mutableListOf<String>()
        val chat =
            createChat(
                transport = { _, _, body ->
                    requests += body
                    emptyFlow()
                }
            )
        chat.setHoldErrors(true)
        chat.sendClientMessage(
            A2uiClientErrorMessage(
                code = "VALIDATION_FAILED",
                surfaceId = "countdown",
                message = "Component type 'Countdown' not found in catalog",
                context = mapOf("path" to "/components/timer"),
            )
        )
        showLive(chat)
        onNodeWithText("Errors held: 1").assertIsDisplayed()
        onNodeWithText("Error: VALIDATION_FAILED · held").assertIsDisplayed()
        assertThat(requests).isEmpty()

        onNodeWithContentDescription("More options").performClick()
        onNodeWithText("Hold errors").performClick()
        waitForIdle()

        // The agent gets the error, and nothing is held any more.
        assertThat(requests.single()).contains("Component type 'Countdown' not found in catalog")
        assertThat(chat.uiState.value.holdErrors).isFalse()
        assertThat(chat.uiState.value.heldErrorCount).isEqualTo(0)
        onNodeWithText("Errors held", substring = true).assertDoesNotExist()
        onNodeWithText("Error: VALIDATION_FAILED").assertIsDisplayed()
    }

    @Test
    fun menu_tickingHoldErrors_holdsTheNextError() = runComposeUiTest {
        val requests = mutableListOf<String>()
        val chat =
            createChat(
                transport = { _, _, body ->
                    requests += body
                    emptyFlow()
                }
            )
        showLive(chat)

        onNodeWithContentDescription("More options").performClick()
        onNodeWithText("Hold errors").performClick()
        waitForIdle()

        assertThat(chat.uiState.value.holdErrors).isTrue()
        onNodeWithText("Errors held: 0").assertIsDisplayed()
        assertThat(requests).isEmpty()
    }

    @Test
    fun menu_whileTheAgentReplies_doesNotOfferToWriteToASurface() = runComposeUiTest {
        val messages = listOf(UserPrompt(0, "Where's my order?"), AgentReply(1, isStreaming = true))
        show(ChatUiState(messages = messages, apiKey = "key"))

        onNodeWithContentDescription("More options").performClick()

        onNodeWithText("Kitchen: on its way").assertIsNotEnabled()
        onNodeWithText("Kitchen: arrived early").assertIsNotEnabled()
        onNodeWithText("Hold errors").assertIsEnabled()
    }

    @Test
    fun menu_afterTheReply_offersToWriteToASurface() = runComposeUiTest {
        val messages =
            listOf(UserPrompt(0, "Where's my order?"), AgentReply(1, isStreaming = false))
        show(ChatUiState(messages = messages, apiKey = "key"))

        onNodeWithContentDescription("More options").performClick()

        onNodeWithText("Kitchen: on its way").assertIsEnabled()
        onNodeWithText("Kitchen: arrived early").assertIsEnabled()
    }

    /** The chat shows what plain code sent, and the error that is held. */
    @Test
    fun chat_showsWhatTheAppSent_andTheHeldError() = runComposeUiTest {
        val messages =
            listOf(
                UserPrompt(0, "Where's my order?"),
                AppMessage(1, "updateDataModel · /order/statusLabel", "{}"),
                ClientMessage(2, "VALIDATION_FAILED", isError = true, json = "{}", isHeld = true),
            )

        show(
            ChatUiState(messages = messages, apiKey = "key", holdErrors = true, heldErrorCount = 1)
        )

        onNodeWithText("Code: updateDataModel · /order/statusLabel").assertIsDisplayed()
        onNodeWithText("Error: VALIDATION_FAILED · held").assertIsDisplayed()
        onNodeWithText("Errors held: 1").assertIsDisplayed()
    }

    @Test
    fun settings_priorityTierIsOff_andCanBeTurnedOn() = runComposeUiTest {
        var saved: Pair<String, Boolean>? = null
        show(
            ChatUiState(apiKey = "key"),
            onSaveApiKey = { key, usePriority -> saved = key to usePriority },
        )

        onNodeWithContentDescription("More options").performClick()
        onNodeWithText("Settings").performScrollTo().performClick()
        onNode(isToggleable()).performClick()
        onNodeWithText("Save").performClick()

        assertThat(saved).isEqualTo("key" to true)
    }

    /** Shows the screen for a state that doesn't change. */
    private fun ComposeUiTest.show(
        uiState: ChatUiState,
        onSaveApiKey: (String, Boolean) -> Unit = { _, _ -> },
    ) {
        val chat = createChat()
        setContent { DeliveryTheme { Screen(uiState, chat, onSaveApiKey) } }
    }

    /** Shows the screen for the state of [chat], as the app does: the menu changes what shows. */
    private fun ComposeUiTest.showLive(chat: ChatSession) {
        setContent {
            val uiState by chat.uiState.collectAsState()
            DeliveryTheme { Screen(uiState.copy(apiKey = "key"), chat) }
        }
    }

    @Composable
    private fun Screen(
        uiState: ChatUiState,
        chat: ChatSession,
        onSaveApiKey: (String, Boolean) -> Unit = { _, _ -> },
    ) {
        ChatScreen(
            uiState = uiState,
            systemInstruction = "",
            demoAids = DemoAids(chat, orderStore, context.resources, clearChat = {}),
            onSendPrompt = {},
            onClearChat = {},
            onSaveApiKey = onSaveApiKey,
            onErrorShown = {},
            onMessageRevealed = {},
        )
    }

    private fun createChat(
        transport: GeminiTransport = GeminiTransport { _, _, _ -> emptyFlow() }
    ) =
        ChatSession(
            agent = GeminiAgent("", apiKey = { "key" }, transport = transport),
            apiKeyStore = ApiKeyStore(context),
            orderStore = orderStore,
            scope = scope,
            onA2uiMessage = {},
            surfaces = MutableStateFlow(emptyList()),
        )
}

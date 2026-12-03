/*
 * Copyright 2026 Google LLC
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

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotDisplayed
import androidx.compose.ui.test.isDisplayed
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.v2.runComposeUiTest
import com.example.delivery.chat.ChatMessage
import com.example.delivery.chat.ChatMessage.AppMessage
import com.example.delivery.chat.ChatMessage.ClientMessage
import com.example.delivery.chat.ChatMessage.UserPrompt
import com.example.delivery.ui.theme.DeliveryTheme
import com.google.common.truth.Truth.assertThat
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

@RunWith(RobolectricTestRunner::class)
class MessageListTest {
    @Test
    fun heldError_saysThatItIsHeld_andShowsItsJsonWhenTapped() = runComposeUiTest {
        val held = ClientMessage(1, "VALIDATION_FAILED", isError = true, ErrorJson, isHeld = true)
        setContent { DeliveryTheme { MessageList(listOf(held)) } }

        onNodeWithText("Error: VALIDATION_FAILED · held").assertIsDisplayed()
        onNodeWithText(NotInCatalog, substring = true).assertDoesNotExist()

        onNodeWithText("Error: VALIDATION_FAILED · held").performClick()

        // The JSON is what the agent will get, pretty-printed.
        onNodeWithText(NotInCatalog, substring = true).assertExists()
        onNodeWithText("\"path\": \"/components/countdown-timer\"", substring = true).assertExists()
    }

    @Test
    fun errorThatWasSent_doesNotSayHeld() = runComposeUiTest {
        val sent = ClientMessage(1, "VALIDATION_FAILED", isError = true, ErrorJson)
        setContent { DeliveryTheme { MessageList(listOf(sent)) } }

        onNodeWithText("Error: VALIDATION_FAILED").assertIsDisplayed()
        onNodeWithText("held", substring = true).assertDoesNotExist()
    }

    @Test
    fun action_isNamed() = runComposeUiTest {
        val action = ClientMessage(1, "changeAddress", isError = false, json = "{}")
        setContent { DeliveryTheme { MessageList(listOf(action)) } }

        onNodeWithText("Action: changeAddress").assertIsDisplayed()
    }

    @Test
    fun appMessage_saysWhatTheAppSent_andShowsItsJsonWhenTapped() = runComposeUiTest {
        val update = AppMessage(1, "updateDataModel · /order/statusLabel", StatusUpdate)
        setContent { DeliveryTheme { MessageList(listOf(update)) } }

        onNodeWithText("Code: updateDataModel · /order/statusLabel").assertIsDisplayed()
        onNodeWithText("\"value\": \"On its way\"", substring = true).assertDoesNotExist()

        onNodeWithText("Code: updateDataModel · /order/statusLabel").performClick()

        onNodeWithText("\"value\": \"On its way\"", substring = true).assertExists()
    }

    /**
     * The arrival of the order: the app adds its message, and asks to reveal the countdown above
     * it, which is on screen. Scrolling to the countdown would hide the new message below it.
     */
    @Test
    fun reveal_ofAMessageThatIsOnScreen_keepsTheNewestMessageInView() = runComposeUiTest {
        // A chat that is longer than the screen, so that it can scroll.
        var messages by mutableStateOf(prompts(40))
        var revealMessageId by mutableStateOf<Long?>(null)
        var revealed = 0
        setContent {
            DeliveryTheme {
                MessageList(
                    messages = messages,
                    revealMessageId = revealMessageId,
                    onRevealed = {
                        revealed++
                        revealMessageId = null
                    },
                )
            }
        }
        onNodeWithText("Prompt 39").assertIsDisplayed()

        messages = messages + AppMessage(100, "updateDataModel · /etaSeconds", StatusUpdate)
        revealMessageId = 39
        waitForIdle()

        onNodeWithText("Code: updateDataModel · /etaSeconds").assertIsDisplayed()
        onNodeWithText("Prompt 39").assertIsDisplayed()
        assertThat(revealed).isEqualTo(1)
    }

    @Test
    fun newMessage_scrollsIntoView() = runComposeUiTest {
        var messages by mutableStateOf(prompts(40))
        setContent { DeliveryTheme { MessageList(messages) } }

        messages = messages + AppMessage(100, "updateDataModel · /order/statusLabel", StatusUpdate)
        waitForIdle()

        onNodeWithText("Code: updateDataModel · /order/statusLabel").assertIsDisplayed()
    }

    @Test
    fun reveal_ofAMessageThatIsOffScreen_scrollsToIt() = runComposeUiTest {
        val messages = prompts(40)
        var revealMessageId by mutableStateOf<Long?>(null)
        var revealed = 0
        setContent {
            DeliveryTheme {
                MessageList(
                    messages = messages,
                    revealMessageId = revealMessageId,
                    onRevealed = {
                        revealed++
                        revealMessageId = null
                    },
                )
            }
        }
        // The chat shows its newest messages. The first one is far above them.
        onNodeWithText("Prompt 39").assertIsDisplayed()
        onNodeWithText("Prompt 2").assertDoesNotExist()

        revealMessageId = 2
        waitForIdle()

        onNodeWithText("Prompt 2").assertIsDisplayed()
        onNodeWithText("Prompt 39").assertIsNotDisplayed()
        assertThat(revealed).isEqualTo(1)
    }

    /**
     * The user has scrolled up to the countdown. The app adds its message, which scrolls the
     * chat to its end, and asks to reveal the countdown: the chat ends on the countdown.
     */
    @Test
    fun reveal_ofAMessageThatANewMessageScrollsAway_scrollsBackToIt() = runComposeUiTest {
        var messages by mutableStateOf(prompts(40))
        var revealMessageId by mutableStateOf<Long?>(null)
        setContent {
            DeliveryTheme {
                MessageList(
                    messages = messages,
                    revealMessageId = revealMessageId,
                    onRevealed = { revealMessageId = null },
                )
            }
        }
        revealMessageId = 2
        waitForIdle()
        onNodeWithText("Prompt 2").assertIsDisplayed()

        messages = messages + AppMessage(100, "updateDataModel · /etaSeconds", StatusUpdate)
        revealMessageId = 2
        waitForIdle()

        onNodeWithText("Prompt 2").assertIsDisplayed()
        onNodeWithText("Prompt 39").assertIsNotDisplayed()
        assertThat(revealMessageId).isNull()
    }

    /**
     * The chat scrolls to a countdown that is off screen. The countdown comes into view, reaches
     * zero and sends its action, whose message takes the scroll over.
     */
    @Test
    fun reveal_whoseScrollANewMessageTakesOver_isOverAllTheSame() = runComposeUiTest {
        var messages by mutableStateOf(prompts(40))
        var revealMessageId by mutableStateOf<Long?>(null)
        var revealed = 0
        setContent {
            DeliveryTheme {
                MessageList(
                    messages = messages,
                    revealMessageId = revealMessageId,
                    onRevealed = {
                        revealed++
                        revealMessageId = null
                    },
                )
            }
        }
        waitForIdle()
        mainClock.autoAdvance = false
        revealMessageId = 2
        // Until the scroll is on its way: the newest message has left the screen.
        var frames = 0
        while (frames++ < 200 && onNodeWithText("Prompt 39").isDisplayed()) {
            mainClock.advanceTimeByFrame()
        }
        assertThat(revealed).isEqualTo(0)

        messages = messages + UserPrompt(200, "New prompt")
        mainClock.autoAdvance = true
        waitForIdle()

        // The chat shows the new message, and the reveal is over.
        onNodeWithText("New prompt").assertIsDisplayed()
        assertThat(revealed).isEqualTo(1)
        assertThat(revealMessageId).isNull()

        // So the same message can be revealed again.
        revealMessageId = 2
        waitForIdle()

        onNodeWithText("Prompt 2").assertIsDisplayed()
        assertThat(revealed).isEqualTo(2)
    }

    private fun prompts(count: Int): List<ChatMessage> =
        List(count) { UserPrompt(it.toLong(), "Prompt $it") }

    private companion object {
        const val NotInCatalog = "Component type 'Countdown' not found in catalog"

        const val ErrorJson =
            """{"version":"v0.9","error":{"code":"VALIDATION_FAILED","surfaceId":"countdown","message":"$NotInCatalog","path":"/components/countdown-timer"}}"""

        const val StatusUpdate =
            """{"version":"v0.9","updateDataModel":{"surfaceId":"order","path":"/order/statusLabel","value":"On its way"}}"""
    }
}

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

package com.example.delivery.a2ui.catalog

import androidx.a2ui.compose.ui.testing.A2uiTestController
import androidx.a2ui.compose.ui.testing.A2uiTestSurface
import androidx.a2ui.model.protocol.A2uiComponentPayload
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.v2.runComposeUiTest
import com.example.delivery.testutil.basicCatalog
import com.example.delivery.ui.theme.DeliveryTheme
import com.google.common.truth.Truth.assertThat
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment

@RunWith(RobolectricTestRunner::class)
class BentoButtonComponentTest {
    private val postcodeCheck =
        mapOf(
            "condition" to
                mapOf(
                    "call" to "regex",
                    "args" to
                        mapOf(
                            "value" to mapOf("path" to "/form/postcode"),
                            "pattern" to "^[A-Za-z]{1,2}[0-9][A-Za-z0-9]? ?[0-9][A-Za-z]{2}$",
                        ),
                    "returnType" to "boolean",
                ),
            "message" to "That doesn't look like a UK postcode",
        )

    private fun createController(): A2uiTestController {
        return A2uiTestController(
            catalog = basicCatalog(RuntimeEnvironment.getApplication()),
            initialComponents =
                listOf(
                    A2uiComponentPayload(
                        id = "root",
                        type = "Button",
                        properties =
                            mapOf(
                                "child" to "label",
                                "variant" to "primary",
                                "checks" to listOf(postcodeCheck),
                                "action" to
                                    mapOf(
                                        "event" to
                                            mapOf(
                                                "name" to "changeAddress",
                                                "context" to
                                                    mapOf(
                                                        "postcode" to
                                                            mapOf("path" to "/form/postcode")
                                                    ),
                                            )
                                    ),
                            ),
                    ),
                    A2uiComponentPayload(
                        id = "label",
                        type = "Text",
                        properties = mapOf("text" to "Submit"),
                    ),
                ),
            initialData = mapOf("form" to mapOf("postcode" to "NW1 6XE")),
        )
    }

    @Test
    fun click_dispatchesTheAction_withItsResolvedContext() = runComposeUiTest {
        val controller = createController()
        val surface = controller.start()
        setContent { DeliveryTheme { A2uiTestSurface(surface) } }

        onNodeWithText("Submit").assertIsEnabled().performClick()
        waitForIdle()
        controller.waitForIdle()

        val event = controller.outboundEvents.single()
        assertThat(event.type).isEqualTo("changeAddress")
        assertThat(event.context).containsExactly("postcode", "NW1 6XE")
    }

    @Test
    fun failedCheck_disablesTheButton_untilItPassesAgain() = runComposeUiTest {
        val controller = createController()
        val surface = controller.start()
        setContent { DeliveryTheme { A2uiTestSurface(surface) } }

        controller.updateData("/form/postcode", "NW1")
        controller.waitForIdle()
        waitForIdle()

        onNodeWithText("Submit").assertIsNotEnabled().performClick()
        waitForIdle()
        controller.waitForIdle()
        assertThat(controller.outboundEvents).isEmpty()

        controller.updateData("/form/postcode", "SW1A 2AA")
        controller.waitForIdle()
        waitForIdle()

        onNodeWithText("Submit").assertIsEnabled()
    }
}

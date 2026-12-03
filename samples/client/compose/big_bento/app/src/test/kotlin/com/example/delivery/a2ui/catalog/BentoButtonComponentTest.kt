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
import androidx.compose.material3.MaterialTheme
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.ComposeUiTest
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.v2.runComposeUiTest
import androidx.compose.ui.text.TextLayoutResult
import com.example.delivery.testutil.basicCatalog
import com.example.delivery.ui.theme.BrandNavy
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

    @Test
    fun primaryVariant_isTheFilledButton_andTheOtherVariantsAreOutlined() = runComposeUiTest {
        val controller =
            A2uiTestController(
                catalog = basicCatalog(RuntimeEnvironment.getApplication()),
                initialComponents =
                    listOf(
                        A2uiComponentPayload(
                            id = "root",
                            type = "Column",
                            properties =
                                mapOf("children" to listOf("pay", "back", "skip", "later")),
                        )
                    ) +
                        button(id = "pay", label = "Pay", variant = "primary") +
                        button(id = "back", label = "Back", variant = "default") +
                        button(id = "skip", label = "Skip", variant = "borderless") +
                        button(id = "later", label = "Later", variant = null),
            )
        val surface = controller.start()
        var onSurface = Color.Unspecified
        setContent {
            DeliveryTheme {
                onSurface = MaterialTheme.colorScheme.onSurface
                A2uiTestSurface(surface)
            }
        }

        // The label of the filled button is navy. The label of the outlined one has the colour of
        // text on the surface.
        assertThat(labelColor("Pay")).isEqualTo(BrandNavy)
        assertThat(labelColor("Back")).isEqualTo(onSurface)
        assertThat(labelColor("Skip")).isEqualTo(onSurface)
        assertThat(labelColor("Later")).isEqualTo(onSurface)
    }

    /** A button with the ID [id] and its label, with [variant] or, if it's null, without one. */
    private fun button(id: String, label: String, variant: String?): List<A2uiComponentPayload> =
        listOf(
            A2uiComponentPayload(
                id = id,
                type = "Button",
                properties =
                    buildMap {
                        put("child", "$id-label")
                        if (variant != null) put("variant", variant)
                        put("action", mapOf("event" to mapOf("name" to id)))
                    },
            ),
            A2uiComponentPayload(
                id = "$id-label",
                type = "Text",
                properties = mapOf("text" to label),
            ),
        )

    /** The colour that the text [label] is drawn in. */
    private fun ComposeUiTest.labelColor(label: String): Color {
        val layouts = mutableListOf<TextLayoutResult>()
        onNodeWithText(label)
            .fetchSemanticsNode()
            .config
            .getOrNull(SemanticsActions.GetTextLayoutResult)
            ?.action
            ?.invoke(layouts)
        return layouts.single().layoutInput.style.color
    }
}

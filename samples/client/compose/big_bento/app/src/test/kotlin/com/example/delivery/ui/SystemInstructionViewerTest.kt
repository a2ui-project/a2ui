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

import android.content.Context
import androidx.compose.ui.test.ComposeUiTest
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.StateRestorationTester
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.v2.runComposeUiTest
import com.example.delivery.a2ui.buildSystemInstruction
import com.example.delivery.a2ui.catalog.createCatalog
import com.example.delivery.ui.theme.DeliveryTheme
import com.google.common.truth.Truth.assertThat
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

/** The screen of the tests is about the size of a Pixel phone, in portrait. */
@RunWith(RobolectricTestRunner::class)
@Config(qualifiers = "w411dp-h914dp-xxhdpi")
class SystemInstructionViewerTest {
    private val context: Context = RuntimeEnvironment.getApplication()

    @Test
    fun displayLines_prettyPrintTheSchemas_andNothingElse() {
        val lines = instructionDisplayLines(Instruction)

        // A schema, which is one line of the instruction, shows with a line per value.
        assertThat(lines).containsAtLeast("{", "    \"createSurface\": {", "}").inOrder()
        assertThat(lines).contains("            \"description\": \"$CountdownDescription\"")
        // JSON outside the schemas shows as it is: the agent reads it that way.
        assertThat(lines).contains("""{"order":{"id":"4821"}}""")
        assertThat(lines)
            .contains("""  {"version":"v0.9","createSurface":{"surfaceId":"order"}},""")
        assertThat(lines.take(2)).containsExactly("You are Ben.", "- Rule 0.").inOrder()
        // Only whitespace is added.
        assertThat(lines.joinToString("").filterNot(Char::isWhitespace))
            .isEqualTo(Instruction.filterNot(Char::isWhitespace))
    }

    @Test
    fun displayLines_ofAnInstructionWithoutSchemas_areItsLines() {
        val instruction = "Rules\n{\"a\":1}\n\n## Examples\n{\"b\":2}"

        assertThat(instructionDisplayLines(instruction)).isEqualTo(instruction.lines())
    }

    @Test
    fun search_findsALineInsideASchema_andShowsWhatLeadsToIt() = runComposeUiTest {
        setContent { DeliveryTheme { SystemInstructionViewer(Instruction, onDismiss = {}) } }
        // The schema of the countdown is far below the first screen.
        onNodeWithText(CountdownDescription, substring = true).assertDoesNotExist()

        search("mm:ss")

        // One match, with the whole schema of the component above it: its name, its two
        // properties and their descriptions.
        onNodeWithText("1/1").assertIsDisplayed()
        onNodeWithText(CountdownDescription, substring = true).assertIsDisplayed()
        onNodeWithText("\"Countdown\": {", substring = true).assertIsDisplayed()
        onNodeWithText("\"description\": \"$SecondsDescription\"", substring = true)
            .assertIsDisplayed()
        onNodeWithText("\"description\": \"$OnFinishedDescription\"", substring = true)
            .assertIsDisplayed()
    }

    /** A change of the theme recreates the viewer, with its query, before its list has a size. */
    @OptIn(ExperimentalTestApi::class)
    @Test
    fun search_inAViewerThatIsRecreated_showsWhatLeadsToTheMatchAgain() = runComposeUiTest {
        val restorationTester = StateRestorationTester(this)
        restorationTester.setContent {
            DeliveryTheme { SystemInstructionViewer(Instruction, onDismiss = {}) }
        }
        search("mm:ss")

        restorationTester.emulateSaveAndRestore()
        waitForIdle()

        onNodeWithText("1/1").assertIsDisplayed()
        onNodeWithText(CountdownDescription, substring = true).assertIsDisplayed()
        onNodeWithText("\"Countdown\": {", substring = true).assertIsDisplayed()
    }

    @Test
    fun search_withSeveralMatches_goesFromOneToTheNext_andAround() = runComposeUiTest {
        setContent { DeliveryTheme { SystemInstructionViewer(Instruction, onDismiss = {}) } }

        search("\"Component7")

        // The name of the component, and its `const`.
        onNodeWithText("1/2").assertIsDisplayed()
        onNodeWithText("\"Component7\": {", substring = true).assertIsDisplayed()
        onNodeWithContentDescription("Next match").performClick()
        onNodeWithText("2/2").assertIsDisplayed()
        onNodeWithText("\"const\": \"Component7\"", substring = true).assertIsDisplayed()
        onNodeWithContentDescription("Next match").performClick()
        onNodeWithText("1/2").assertIsDisplayed()
        onNodeWithContentDescription("Previous match").performClick()
        onNodeWithText("2/2").assertIsDisplayed()
    }

    @Test
    fun search_withoutAMatch_saysSo() = runComposeUiTest {
        setContent { DeliveryTheme { SystemInstructionViewer(Instruction, onDismiss = {}) } }

        search("StarRating")

        onNodeWithText("0/0").assertIsDisplayed()
        onNodeWithText("You are Ben.").assertIsDisplayed()
    }

    @Test
    fun jumpToCatalogSchema_showsItsFirstLines() = runComposeUiTest {
        setContent { DeliveryTheme { SystemInstructionViewer(Instruction, onDismiss = {}) } }
        onNodeWithText("### Component catalog").assertDoesNotExist()

        onNodeWithText("Jump to catalog schema").performClick()

        onNodeWithText("### Component catalog").assertIsDisplayed()
        onNodeWithText("    \"components\": {").assertIsDisplayed()
    }

    @Test
    fun characterCount_isOfTheInstructionThatTheAgentGets() = runComposeUiTest {
        val instruction = "x".repeat(1_234) + "\n## A2UI JSON schemas\n{\"a\":{\"b\":1}}"
        setContent { DeliveryTheme { SystemInstructionViewer(instruction, onDismiss = {}) } }

        // Not of what the viewer shows, which has the whitespace of the pretty-printing.
        onNodeWithText("1,269 characters").assertIsDisplayed()
    }

    /** The instruction that the app sends, with the schema of its own `Countdown`. */
    @Test
    fun instructionOfTheApp_searchForTheDescriptionOfCountdown_showsItsSchema() =
        runComposeUiTest {
            val instruction = buildSystemInstruction(context.resources, createCatalog(context))
            setContent { DeliveryTheme { SystemInstructionViewer(instruction, onDismiss = {}) } }

            search("mm:ss")

            onNodeWithText("1/1").assertIsDisplayed()
            onNodeWithText(CountdownDescription, substring = true).assertIsDisplayed()
            onNodeWithText("\"Countdown\": {", substring = true).assertIsDisplayed()
            onNodeWithText("\"description\": \"$SecondsDescription\"", substring = true)
                .assertIsDisplayed()
            onNodeWithText("\"description\": \"$OnFinishedDescription\"", substring = true)
                .assertIsDisplayed()
        }

    private fun ComposeUiTest.search(query: String) {
        onNode(hasSetTextAction()).performTextInput(query)
        waitForIdle()
    }

    private companion object {
        /** The descriptions in `CountdownComponent`. */
        const val CountdownDescription = "Live mm:ss countdown, use it for ETAs and timers"
        const val SecondsDescription = "Remaining seconds"
        const val OnFinishedDescription = "Action dispatched at 0"

        /** The schema of a component as the catalog generates it, on one line. */
        fun component(
            name: String,
            description: String,
            seconds: String = "The seconds of $name.",
            onFinished: String = "The action of $name.",
        ) =
            """"$name":{"type":"object","properties":{"component":{"type":"string","const":"$name"},""" +
                """"seconds":{"${'$'}ref":"common_types.json#/${'$'}defs/DynamicNumber","description":"$seconds"},""" +
                """"onFinished":{"${'$'}ref":"common_types.json#/${'$'}defs/Action","description":"$onFinished"}},""" +
                """"required":["component","seconds","onFinished"],""" +
                """"description":"$description"}"""

        /** An instruction with the structure of the app's, and a long schema of the catalog. */
        val Instruction =
            (listOf("You are Ben.") +
                    // More rules than fit on a screen.
                    List(80) { "- Rule $it." } +
                    Structure)
                .joinToString("\n")

        private val Structure: List<String>
            get() =
                listOf(
                    "",
                    "<app-context>",
                    """{"order":{"id":"4821"}}""",
                    "</app-context>",
                    "",
                    "## A2UI JSON schemas",
                    "### Server-to-client messages",
                    """{"createSurface":{"type":"object","required":["surfaceId"]}}""",
                    "### Component catalog",
                    """{"components":{""" +
                        List(30) { component("Component$it", "Number $it.") }.joinToString(",") +
                        "," +
                        component(
                            name = "Countdown",
                            description = CountdownDescription,
                            seconds = SecondsDescription,
                            onFinished = OnFinishedDescription,
                        ) +
                        """},"functions":{}}""",
                    "",
                    "## Examples",
                    "<a2ui-json>",
                    "[",
                    """  {"version":"v0.9","createSurface":{"surfaceId":"order"}},""",
                    "]",
                    "</a2ui-json>",
                ) +
                    // More examples than fit on a screen: the list can scroll well past the schema.
                    List(80) { "Example line $it." }
    }
}

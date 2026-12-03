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

package com.example.delivery.a2ui

import androidx.a2ui.compose.ui.A2uiCatalog
import androidx.a2ui.model.protocol.A2uiClientErrorMessage
import androidx.compose.foundation.layout.Column
import androidx.compose.ui.test.ComposeUiTest
import androidx.compose.ui.test.v2.runComposeUiTest
import com.example.delivery.a2ui.catalog.createCatalog
import com.example.delivery.testutil.AgentExample
import com.example.delivery.testutil.TestRenderer
import com.example.delivery.testutil.basicCatalog
import com.example.delivery.testutil.examplesOf
import com.example.delivery.testutil.renderingCatalog
import com.example.delivery.ui.theme.DeliveryTheme
import com.google.common.truth.Truth.assertThat
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment

/**
 * Checks the example replies of the system instruction: the renderer accepts them, and they teach
 * the agent the names that the app's own code relies on.
 */
@RunWith(RobolectricTestRunner::class)
class AgentExamplesTest {
    private val context = RuntimeEnvironment.getApplication()
    private val catalog = createCatalog(context)
    private val instruction = buildSystemInstruction(context.resources, catalog)
    private val examples = examplesOf(instruction)

    @Test
    fun examples_renderWithoutErrors() = runComposeUiTest {
        assertThat(examples.map { it.prompt })
            .containsExactly(
                "Where's my order?",
                "Change the delivery address",
                "event:changeAddress",
                CountdownPrompt,
                "event:arrived",
                "Add a tip",
                "event:addTip",
                "While I wait, run a London pub quiz!",
                "event:answer",
                "event:nextRound",
            )
            .inOrder()
        assertThat(render(examples, renderingCatalog(context))).isEmpty()
    }

    @Test
    fun countdownOnTheBasicCatalog_isAnErrorInOneComponent() = runComposeUiTest {
        // With a catalog that doesn't have the app's own component, the agent uses a component
        // that the renderer doesn't know, and hears about it.
        val countdown = example(CountdownPrompt)
        val basicCatalog = basicCatalog(context)
        val messages = countdown.messages.map { it.replace(catalog.id, basicCatalog.id) }

        val renderer = TestRenderer.create(basicCatalog)
        setContent { DeliveryTheme { Column { renderer.Surfaces() } } }
        val errors = with(renderer) { render(messages).also { close() } }

        // One error, for the one slot of the surface that the component would fill.
        val error = errors.single()
        assertThat(error.code).isEqualTo("VALIDATION_FAILED")
        assertThat(error.surfaceId).isEqualTo("countdown")
        assertThat(error.message).isEqualTo("Component type 'Countdown' not found in catalog")
        assertThat(error.context).containsExactly("path", "/components/countdown-timer")
    }

    /** The kitchen's updates in the overflow menu write to these surfaces, at these paths. */
    @Test
    fun examples_bindWhatTheDemoAidsUpdate() {
        val order = example("Where's my order?")
        assertThat(order.messages.mapNotNull(::createdSurfaceId))
            .containsExactly(DemoMessages.OrderSurface)
        assertThat(order.reply).contains("""{"path":"${DemoMessages.StatusLabelPath}"}""")

        val countdown = example(CountdownPrompt)
        assertThat(countdown.messages.mapNotNull(::createdSurfaceId))
            .containsExactly(DemoMessages.CountdownSurface)
        assertThat(countdown.reply)
            .contains(""""seconds":{"path":"${DemoMessages.EtaSecondsPath}"}""")
    }

    /** The fake backend applies these actions to the order, and reads these values of theirs. */
    @Test
    fun examples_dispatchTheActionsThatTheBackendApplies() {
        assertThat(example("Change the delivery address").reply)
            .contains(
                """"action":{"event":{"name":"changeAddress","context":{"line1":{"path":"/form/line1"},"postcode":{"path":"/form/postcode"}}}}"""
            )
        assertThat(example("Add a tip").reply)
            .contains(""""action":{"event":{"name":"addTip","context":{"percent":{"path":"/tipPercent"}""")
        assertThat(example(CountdownPrompt).reply)
            .contains(""""onFinished":{"event":{"name":"arrived"}}""")
        val quiz = example("While I wait, run a London pub quiz!").reply
        assertThat(quiz).contains(""""onFinished":{"event":{"name":"timeUp"}}""")
        assertThat(quiz).contains(""""action":{"event":{"name":"answer",""")
    }

    @Test
    fun orderExample_copiesTheOrderFromItsAppContext() {
        val appContext =
            instruction
                .substringAfter("## Examples")
                .substringAfter("<app-context>\n")
                .substringBefore("\n</app-context>")
        val orderUpdate =
            example("Where's my order?")
                .messages
                .mapNotNull { Json.parseToJsonElement(it).jsonObject["updateDataModel"]?.jsonObject }
                .single { it["path"]?.jsonPrimitive?.content == "/order" }

        assertThat(orderUpdate["value"])
            .isEqualTo(Json.parseToJsonElement(appContext).jsonObject["order"])
    }

    private fun example(prompt: String): AgentExample = examples.single { it.prompt == prompt }

    /**
     * Renders the [examples] with [catalog], one after the other, as a conversation.
     *
     * @return the errors that the renderer reported
     */
    private suspend fun ComposeUiTest.render(
        examples: List<AgentExample>,
        catalog: A2uiCatalog,
    ): List<A2uiClientErrorMessage> {
        val renderer = TestRenderer.create(catalog)
        setContent { DeliveryTheme { Column { renderer.Surfaces() } } }
        return with(renderer) { examples.flatMap { render(it.messages) }.also { close() } }
    }

    private companion object {
        const val CountdownPrompt =
            "Show a live countdown until my order arrives. Use a Countdown component."
    }
}

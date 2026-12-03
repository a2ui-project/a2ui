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

package com.example.delivery.a2ui

import androidx.a2ui.compose.ui.catalog.A2uiBasicCatalogV1
import com.example.delivery.Brand
import com.example.delivery.R
import com.example.delivery.a2ui.catalog.createCatalog
import com.example.delivery.order.DemoOrderStore
import com.google.common.truth.Truth.assertThat
import java.io.File
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment

@RunWith(RobolectricTestRunner::class)
class SystemInstructionTest {
    private val context = RuntimeEnvironment.getApplication()
    private val resources = context.resources
    private val catalog = createCatalog(context)
    private val instruction = buildSystemInstruction(resources, catalog)

    @Test
    fun compactA2uiJson_removesWhitespaceFromJsonOnly_withAMessagePerLine() {
        val replies =
            """
            User: Show my order.
            Assistant:
            Here's your order.
            <a2ui-json>
            [
              {
                "version": "v0.9",
                "createSurface": { "surfaceId": "order", "catalogId": "{{CATALOG_ID}}" }
              }
            ]
            </a2ui-json>
            """
                .trimIndent()

        assertEquals(
            """
            User: Show my order.
            Assistant:
            Here's your order.
            <a2ui-json>
            [
              {"version":"v0.9","createSurface":{"surfaceId":"order","catalogId":"{{CATALOG_ID}}"}}
            ]
            </a2ui-json>
            """
                .trimIndent(),
            compactA2uiJson(replies),
        )
    }

    @Test
    fun compactA2uiJson_updateComponents_putsEachComponentOnItsOwnLine() {
        val replies =
            """
            <a2ui-json>
            [
              {
                "version": "v0.9",
                "updateComponents": {
                  "surfaceId": "order",
                  "components": [
                    { "id": "root", "component": "Column", "children": ["title"] },
                    { "id": "title", "component": "Text", "text": "Fry Me to the Moon" }
                  ]
                }
              },
              { "version": "v0.9", "updateDataModel": { "surfaceId": "order", "value": {} } }
            ]
            </a2ui-json>
            """
                .trimIndent()

        assertEquals(
            """
            <a2ui-json>
            [
              {"version":"v0.9","updateComponents":{"surfaceId":"order","components":[
                {"id":"root","component":"Column","children":["title"]},
                {"id":"title","component":"Text","text":"Fry Me to the Moon"}
              ]}},
              {"version":"v0.9","updateDataModel":{"surfaceId":"order","value":{}}}
            ]
            </a2ui-json>
            """
                .trimIndent(),
            compactA2uiJson(replies),
        )
    }

    @Test
    fun compactA2uiJson_exampleFile_keepsTheJsonOfEveryBlock() {
        val examples = File("src/main/res/raw/agent_examples.md").readText()
        val compacted = compactA2uiJson(examples)
        assertEquals(jsonBlocks(examples), jsonBlocks(compacted))
        // The file indents the properties of each component deeper than that.
        assertFalse(compacted.contains("\n      "))
    }

    @Test
    fun instruction_hasTheSchemaOfTheAppsCatalog_andTheRulesAndExamplesForIt() {
        assertThat(instruction).contains("\"catalogId\":\"${catalog.id}\"}")
        assertThat(instruction).doesNotContain(A2uiBasicCatalogV1.CatalogId)
        // The schema that the catalog generates, with the component and the function.
        val schema = instruction.substringAfter(CatalogSchemaHeader).substringBefore("## Examples")
        assertThat(schema).contains("\"Countdown\"")
        assertThat(schema).contains("\"percentOf\"")
        // The rules, the conventions and the question bank.
        assertThat(instruction).contains("call `percentOf`, inside `formatCurrency`")
        assertThat(instruction).contains("### The countdown")
        assertThat(instruction).contains("### The quiz")
        assertThat(instruction).contains("Options: The tower · The clock · The bell · ${Brand.QuizDecoys[0]}.")
        // The examples.
        val examples = instruction.substringAfter("## Examples")
        assertThat(examples).contains(""""component":"Countdown","seconds":{"path":"/etaSeconds"}""")
        assertThat(examples).contains(""""component":"Countdown","seconds":15""")
        assertThat(examples).contains(""""amount":{"call":"percentOf"""")
        assertThat(examples).contains("\"surfaceId\":\"quiz\"")
    }

    @Test
    fun instruction_hasTheBrand_andNoPlaceholdersOrComments() {
        val assistant = resources.getString(R.string.brand_assistant)
        val appName = resources.getString(R.string.app_name)
        val tagline = resources.getString(R.string.brand_tagline)
        assertThat(instruction)
            .startsWith("You are $assistant, the support assistant of $appName (\"$tagline\")")
        assertThat(instruction).contains("- ${Brand.Voice}")
        assertThat(instruction)
            .contains("the words ${Brand.ChimeWords.joinToString(", ")} must never appear")
        assertThat(instruction).doesNotContain("{{")
        assertThat(instruction).doesNotContain("<!--")
    }

    /** The kitchen can dispatch the order before the user asks for the form. */
    @Test
    fun instruction_saysThatTheAddressCanChangeWhileTheOrderIsOnItsWay() {
        assertThat(instruction)
            .contains(
                "- The address can change until the order is delivered, also while it is on " +
                    "its way. So show the form for every `status` except `delivered`"
            )
    }

    /** The first turn of a chat has the same time left as the examples of that turn. */
    @Test
    fun exampleContexts_showAnOrderWhoseDeliveryClockHasJustStarted() {
        val seconds = DemoOrderStore.DeliveryTime.seconds
        assertThat(instruction)
            .contains("\"eta\":{\"seconds\":$seconds,\"minutes\":${seconds / 60},")
    }

    @Test
    fun instruction_hasNothingVolatile() {
        // No timestamps and no live order: those are in the app context of each turn. The times
        // of the example contexts are fixed, whatever the time and the time zone of the device.
        assertThat(instruction).contains("\"now\":\"2026-12-01T19:14:00\"}")
        assertThat(instruction)
            .contains("\"eta\":{\"seconds\":2040,\"minutes\":34,\"clock\":\"19:48\"}")
        assertEquals(instruction, buildSystemInstruction(resources, createCatalog(context)))
    }

    private fun jsonBlocks(replies: String) =
        Regex("<a2ui-json>(.*?)</a2ui-json>", RegexOption.DOT_MATCHES_ALL)
            .findAll(replies)
            .map { Json.parseToJsonElement(it.groupValues[1]) }
            .toList()
}

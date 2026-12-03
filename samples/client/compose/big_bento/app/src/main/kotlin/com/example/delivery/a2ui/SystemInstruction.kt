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

import android.content.res.Resources
import androidx.a2ui.compose.ui.A2uiCatalog
import androidx.a2ui.compose.ui.toJsonSchemaString
import androidx.annotation.RawRes
import com.example.delivery.Brand
import com.example.delivery.R
import com.example.delivery.order.AppContext
import com.example.delivery.order.DemoOrder
import java.time.Instant
import java.time.ZoneOffset
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

/** Builds the system instruction that teaches the agent A2UI and the app's component catalog. */
fun buildSystemInstruction(resources: Resources, catalog: A2uiCatalog): String {
    val catalogSchema = catalog.toJsonSchemaString()
    return assembleSystemInstruction(resources, catalogSchema)
}

/**
 * Puts the system instruction together: rules for replies, the A2UI protocol schemas, the
 * [catalogSchema] of the component catalog, and example replies.
 *
 * The agent uses the components and functions that [catalogSchema] has, so it must be the schema
 * of the catalog that the app renders with. The example replies create their surfaces with the
 * `catalogId` that the schema names.
 *
 * Nothing in the instruction changes while the app runs. The order and the time are in the
 * [AppContext] block of each turn instead.
 */
private fun assembleSystemInstruction(resources: Resources, catalogSchema: String): String {
    val schemaObject = Json.parseToJsonElement(catalogSchema).jsonObject
    val catalogId = schemaObject.getValue("catalogId").jsonPrimitive.content
    val rules = resources.readRawText(R.raw.agent_instructions).trim()
    val examples =
        compactA2uiJson(resources.readRawText(R.raw.agent_examples).trim())
            .replace(CatalogIdPlaceholder, catalogId)
    val tokens = Brand.instructionTokens(resources) + sampleContexts()
    return buildString {
        appendLine(rules.replaceTokens(tokens))
        appendLine()
        appendLine(SchemasHeader)
        appendLine("### Server-to-client messages")
        appendLine(resources.readRawText(R.raw.a2ui_server_to_client_schema))
        appendLine("### Common types")
        appendLine(resources.readRawText(R.raw.a2ui_common_types_schema))
        appendLine(CatalogSchemaHeader)
        appendLine(catalogSchema)
        appendLine()
        appendLine("## Examples")
        append(examples.replaceTokens(tokens))
    }
}

/** The line above the JSON schemas in the system instruction. Each schema is one line. */
internal const val SchemasHeader = "## A2UI JSON schemas"

/** The line above the catalog schema in the system instruction. */
internal const val CatalogSchemaHeader = "### Component catalog"

/**
 * Compacts the A2UI JSON in [replies], which halves its tokens: each A2UI message goes on its own
 * line, and so does each component of an `updateComponents` message, without the rest of the
 * whitespace. The agent writes its replies the same way, and a line per component keeps it from
 * losing track of the closing braces of long components, which makes the JSON invalid. The example
 * file keeps its whitespace so that it is easy to read and edit.
 */
internal fun compactA2uiJson(replies: String): String =
    A2uiJsonBlock.replace(replies) { block ->
        val messages = Json.parseToJsonElement(block.groupValues[1]).jsonArray
        messages.joinToString(",\n", prefix = "<a2ui-json>\n[\n", postfix = "\n]\n</a2ui-json>") {
            "  " + compactMessage(it.jsonObject)
        }
    }

/** Compacts [message] onto one line, or onto a line per component if it updates components. */
private fun compactMessage(message: JsonObject): String {
    val update = message[UpdateComponents] as? JsonObject ?: return message.toString()
    val components = update[Components] as? JsonArray
    if (
        components.isNullOrEmpty() ||
            message.keys.last() != UpdateComponents ||
            update.keys.last() != Components
    ) {
        return message.toString()
    }
    val head = "{${entries(message - UpdateComponents)}\"$UpdateComponents\":"
    val updateHead = "{${entries(update - Components)}\"$Components\":["
    return components.joinToString(",\n", prefix = "$head$updateHead\n", postfix = "\n  ]}}") {
        "    $it"
    }
}

/** The entries of a JSON object, compacted, each followed by a comma. */
private fun entries(entries: Map<String, JsonElement>): String =
    entries.entries.joinToString("") { (key, value) -> "${JsonPrimitive(key)}:$value," }

/**
 * The `<app-context>` blocks of the example turns, for a sample order at a fixed time, so that the
 * examples show the agent what it copies from the block, in the format that the app really sends.
 */
private fun sampleContexts(): Map<String, String> {
    val now = Instant.parse("2026-12-01T19:14:00Z")
    val order = DemoOrder()
    fun context(order: DemoOrder, etaAt: Instant = now.plusSeconds(2040)) =
        AppContext.render(order, etaAt, now, ZoneOffset.UTC)
    val newAddress = order.address.copy(line1 = "10 Downing Street", postcode = "SW1A 2AA")
    return mapOf(
        "{{CONTEXT}}" to context(order),
        "{{CONTEXT_NEW_ADDRESS}}" to context(order.copy(address = newAddress)),
        "{{CONTEXT_TIPPED}}" to context(order.copy(tipPercent = 10)),
        "{{CONTEXT_ARRIVED}}" to
            context(order.copy(status = DemoOrder.StatusDelivered), etaAt = now),
    )
}

private fun String.replaceTokens(tokens: Map<String, String>): String =
    tokens.entries.fold(this) { text, (token, value) -> text.replace(token, value) }

private fun Resources.readRawText(@RawRes id: Int): String =
    openRawResource(id).bufferedReader().use { it.readText() }

/** Matches an A2UI block in a reply, and captures its JSON. */
private val A2uiJsonBlock = Regex("<a2ui-json>(.*?)</a2ui-json>", RegexOption.DOT_MATCHES_ALL)

/** Stands for the catalog ID in the example replies. */
private const val CatalogIdPlaceholder = "{{CATALOG_ID}}"

private const val UpdateComponents = "updateComponents"
private const val Components = "components"

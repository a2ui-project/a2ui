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

import androidx.a2ui.model.protocol.A2uiProtocolConstants
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import kotlinx.serialization.json.putJsonObject

/**
 * Parses an agent reply while it streams in.
 *
 * A reply is plain text with A2UI messages in `<a2ui-json>` blocks:
 * ```
 * Your order is in the kitchen.
 * <a2ui-json>
 * [
 *   {"version": "v0.9", "createSurface": {"surfaceId": "order", ...}},
 *   {"version": "v0.9", "updateComponents": {"surfaceId": "order", "components": [...]}}
 * ]
 * </a2ui-json>
 * ```
 *
 * [append] returns each A2UI message as soon as it is complete. So that the UI builds up
 * progressively, it also returns the components of an `updateComponents` message that is still
 * streaming in, each as soon as it is complete, in messages of their own. When that message is
 * complete, only the components that weren't returned yet are returned. This works because
 * `updateComponents` inserts or replaces components by ID, whereas `updateDataModel` replaces the
 * value at its path, so it's only returned once complete.
 */
class AgentReplyParser {
    private val reply = StringBuilder()
    private var streamedComponentCount = 0

    /** The plain text of the reply, without the A2UI blocks. */
    var text: String = ""
        private set

    /** The complete A2UI messages in the reply. */
    var messages: List<String> = emptyList()
        private set

    /** The IDs of the surfaces that [messages] create. */
    var createdSurfaceIds: List<String> = emptyList()
        private set

    /** Appends a [chunk] of the reply and returns the A2UI messages that are ready to render. */
    fun append(chunk: String): List<String> {
        reply.append(chunk)
        return parse(isReplyComplete = false)
    }

    /**
     * Returns the A2UI messages that are left at the end of the reply. A message that was cut off
     * is returned as is, so that the renderer reports the error to the agent.
     */
    fun finish(): List<String> = parse(isReplyComplete = true)

    private fun parse(isReplyComplete: Boolean): List<String> {
        val completeMessages = mutableListOf<String>()
        var streamingMessage: String? = null
        for (block in A2uiBlock.findAll(reply)) {
            val jsonObjects = scanJsonObjects(block.groupValues[1])
            completeMessages += jsonObjects.complete
            val isBlockClosed = block.groupValues[2].isNotEmpty()
            if (isBlockClosed || isReplyComplete) {
                completeMessages += listOfNotNull(jsonObjects.incomplete)
            } else {
                streamingMessage = jsonObjects.incomplete
            }
        }

        val plainText = reply.replace(A2uiBlock, "").replace(CodeFence, "").trim()
        text = if (isReplyComplete) plainText else plainText.withoutPartialOpeningTag()

        val readyMessages = completeMessages.drop(messages.size).toMutableList()
        if (readyMessages.isNotEmpty()) {
            messages = completeMessages
            createdSurfaceIds += readyMessages.mapNotNull(::createdSurfaceId)
            if (streamedComponentCount > 0) {
                // The first ready message is the one whose components were already returned.
                val rest = withoutComponents(readyMessages.removeAt(0), streamedComponentCount)
                if (rest != null) readyMessages.add(0, rest)
                streamedComponentCount = 0
            }
        }
        streamingMessage?.let(::newComponentsOf)?.let(readyMessages::add)
        return readyMessages
    }

    /**
     * Returns an `updateComponents` message with the components of [message] that streamed in since
     * the last call, or null if there are none.
     */
    private fun newComponentsOf(message: String): String? {
        val start = UpdateComponentsStart.find(message) ?: return null
        val components = scanJsonObjects(message.substring(start.range.last + 1)).complete
        if (components.size <= streamedComponentCount) return null
        val update =
            updateComponentsMessage(
                surfaceId = start.groupValues[1],
                components = components.drop(streamedComponentCount),
            ) ?: return null
        streamedComponentCount = components.size
        return update
    }
}

/** An `<a2ui-json>` block, which may still be streaming in. */
private val A2uiBlock = Regex("""<a2ui-json>(.*?)(</a2ui-json>|\z)""", RegexOption.DOT_MATCHES_ALL)

/** A Markdown code fence, which models sometimes add around A2UI blocks despite instructions. */
private val CodeFence = Regex("^```.*$", RegexOption.MULTILINE)

/** The start of an `updateComponents` message, up to the opening bracket of its components. */
private val UpdateComponentsStart =
    Regex(
        """"updateComponents"\s*:\s*\{\s*"surfaceId"\s*:\s*"([^"\\]*)"\s*,\s*"components"\s*:\s*\["""
    )

private const val OpeningTag = "<a2ui-json>"

/** Removes the beginning of an `<a2ui-json>` tag that is still streaming in. */
private fun String.withoutPartialOpeningTag(): String {
    val tagStart = lastIndexOf('<')
    return if (tagStart != -1 && OpeningTag.startsWith(substring(tagStart))) {
        take(tagStart).trimEnd()
    } else {
        this
    }
}

/** The top-level objects of a JSON array that may still be streaming in. */
private class JsonObjects(val complete: List<String>, val incomplete: String?)

/**
 * Finds the top-level objects of a JSON array that may still be streaming in, such as `[{"a": 1},
 * {"b": [2, 3]}, {"c":`. Anything between the objects is skipped, and the scan stops at the end of
 * the array.
 */
private fun scanJsonObjects(json: String): JsonObjects {
    val complete = mutableListOf<String>()
    var objectStart = 0
    var depth = 0
    var isInString = false
    var isEscaped = false
    for ((index, char) in json.withIndex()) {
        if (isInString) {
            when {
                isEscaped -> isEscaped = false
                char == '\\' -> isEscaped = true
                char == '"' -> isInString = false
            }
            continue
        }
        when (char) {
            '"' -> isInString = true
            '{' -> {
                if (depth == 0) objectStart = index
                depth++
            }
            '}' ->
                if (depth > 0) {
                    depth--
                    if (depth == 0) complete += json.substring(objectStart, index + 1)
                }
            ']' -> if (depth == 0) break
        }
    }
    return JsonObjects(complete, incomplete = if (depth > 0) json.substring(objectStart) else null)
}

/** Returns the ID of the surface that [message] creates, or null if it doesn't create one. */
internal fun createdSurfaceId(message: String): String? =
    try {
        Json.parseToJsonElement(message)
            .jsonObject["createSurface"]
            ?.jsonObject
            ?.get("surfaceId")
            ?.jsonPrimitive
            ?.content
    } catch (e: IllegalArgumentException) {
        null // The renderer reports malformed messages to the agent.
    }

/** Creates an `updateComponents` message, or returns null if a component isn't valid JSON. */
private fun updateComponentsMessage(surfaceId: String, components: List<String>): String? =
    try {
        buildJsonObject {
            put("version", A2uiProtocolConstants.PROTOCOL_VERSION)
            putJsonObject("updateComponents") {
                put("surfaceId", surfaceId)
                putJsonArray("components") {
                    components.forEach { add(Json.parseToJsonElement(it)) }
                }
            }
        }
            .toString()
    } catch (e: SerializationException) {
        null // The renderer reports the error once the whole message has streamed in.
    }

/**
 * Returns the `updateComponents` [message] without its first [count] components, or null if it has
 * no other components. A message that isn't a valid `updateComponents` message is returned as is,
 * so that the renderer reports the error to the agent.
 */
private fun withoutComponents(message: String, count: Int): String? {
    val json =
        try {
            Json.parseToJsonElement(message) as? JsonObject
        } catch (e: SerializationException) {
            null
        } ?: return message
    val update = json["updateComponents"] as? JsonObject ?: return message
    val components = update["components"] as? JsonArray ?: return message
    if (components.size <= count) return null
    val rest = JsonObject(update + ("components" to JsonArray(components.drop(count))))
    return JsonObject(json + ("updateComponents" to rest)).toString()
}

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

import androidx.a2ui.model.protocol.A2uiClientErrorMessage
import androidx.a2ui.model.protocol.A2uiClientEventMessage
import androidx.a2ui.model.protocol.A2uiClientToServerMessage
import androidx.a2ui.model.protocol.A2uiProtocolConstants
import java.time.Instant
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject

/**
 * Encodes this message as input for the agent: the A2UI v0.9 client-to-server message as JSON,
 * followed by the client data model on the next line, if the message carries one.
 *
 * Transports such as A2A send the data model in the message metadata instead.
 */
fun A2uiClientToServerMessage.toAgentInput(): String {
    val dataModel = (this as? A2uiClientEventMessage)?.clientDataModel
    return listOfNotNull(toJson(), dataModel?.toPayloadMap()?.toJsonElement()).joinToString("\n")
}

private fun A2uiClientToServerMessage.toJson(): JsonObject = buildJsonObject {
    put("version", A2uiProtocolConstants.PROTOCOL_VERSION)
    when (val message = this@toJson) {
        is A2uiClientEventMessage ->
            putJsonObject("action") {
                put("name", message.type)
                put("surfaceId", message.surfaceId)
                put("sourceComponentId", message.componentId)
                put("timestamp", Instant.ofEpochMilli(message.timestamp).toString())
                put("context", message.context.toJsonElement())
            }
        is A2uiClientErrorMessage ->
            putJsonObject("error") {
                put("code", message.code)
                put("surfaceId", message.surfaceId)
                put("message", message.message)
                // Details of the error, such as the path of a validation error.
                message.context.forEach { (key, value) -> put(key, value.toJsonElement()) }
            }
    }
}

/**
 * The part of the UI that this error is about, such as `trip/components/header`: the component, for
 * errors in a component, or else the whole surface. The app uses it to limit how many times the
 * agent tries to fix the same part of its UI.
 */
val A2uiClientErrorMessage.repairTarget: String
    get() {
        val componentPath = (context["path"] as? String)?.let { ComponentPath.find(it)?.value }
        return surfaceId + componentPath.orEmpty()
    }

/** Matches the path of a component at the start of a path, such as `/components/header`. */
private val ComponentPath = Regex("^/components/[^/]+")

/** Converts a value of an A2UI data model, such as a map, a list or a primitive, to JSON. */
private fun Any?.toJsonElement(): JsonElement =
    when (this) {
        null -> JsonNull
        is Boolean -> JsonPrimitive(this)
        is Number -> JsonPrimitive(this)
        is String -> JsonPrimitive(this)
        is Map<*, *> ->
            JsonObject(
                entries.associate { (key, value) -> key.toString() to value.toJsonElement() }
            )
        is Iterable<*> -> JsonArray(map { it.toJsonElement() })
        else -> JsonPrimitive(toString())
    }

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

import androidx.a2ui.model.protocol.A2uiProtocolConstants
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject

/** The A2UI messages that the demo aids inject, as if the agent had sent them. */
object DemoMessages {
    /** The surface of the order card, and the path of its status, which the kitchen aid sets. */
    const val OrderSurface = "order"
    const val StatusLabelPath = "/order/statusLabel"

    /** The surface of the countdown, and the path of its seconds, which the arrival aid zeroes. */
    const val CountdownSurface = "countdown"
    const val EtaSecondsPath = "/etaSeconds"

    /** An `updateDataModel` message that sets [path] of the surface [surfaceId] to [value]. */
    fun updateDataModel(surfaceId: String, path: String, value: JsonElement): String =
        buildJsonObject {
                put("version", A2uiProtocolConstants.PROTOCOL_VERSION)
                putJsonObject("updateDataModel") {
                    put("surfaceId", surfaceId)
                    put("path", path)
                    put("value", value)
                }
            }
            .toString()
}

/**
 * Describes an A2UI [message] by its type and what it added, such as `updateComponents · 4
 * components`, for the step-by-step replay.
 */
internal fun describeA2uiMessage(message: String): String {
    val json =
        try {
            Json.parseToJsonElement(message) as? JsonObject
        } catch (e: IllegalArgumentException) {
            null
        } ?: return "invalid JSON"
    val type = json.keys.firstOrNull { it != "version" } ?: return "empty message"
    val body = json[type] as? JsonObject
    val detail =
        when (type) {
            "createSurface",
            "deleteSurface" -> (body?.get("surfaceId") as? JsonPrimitive)?.content
            "updateComponents" ->
                (body?.get("components") as? JsonArray)?.size?.let { count ->
                    if (count == 1) "1 component" else "$count components"
                }
            "updateDataModel" -> (body?.get("path") as? JsonPrimitive)?.content ?: "/"
            else -> null
        }
    return listOfNotNull(type, detail).joinToString(" · ")
}

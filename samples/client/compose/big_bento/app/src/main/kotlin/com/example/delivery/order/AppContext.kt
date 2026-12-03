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

package com.example.delivery.order

import com.example.delivery.Brand
import java.time.Duration
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject

/**
 * The `<app-context>` block that starts every turn that the app sends to the model: a prompt, an
 * action or an error. It is the truth about the order, so the system instruction has nothing that
 * changes, and the chat never shows it.
 *
 * ```
 * <app-context>
 * {"order":{…the order…,"statusLabel":"…",
 *           "eta":{"seconds":2040,"minutes":34,"clock":"19:48"}},
 *  "now":"2026-12-01T19:14:00"}
 * </app-context>
 * ```
 */
object AppContext {
    /**
     * Renders the block for [order], which is due at [etaAt], as of [now].
     *
     * The app computes the status label and every `eta` field here, so that the model never has to
     * calculate: it copies them.
     *
     * @param zone the time zone of the times in the block
     */
    fun render(
        order: DemoOrder,
        etaAt: Instant,
        now: Instant,
        zone: ZoneId = ZoneId.systemDefault(),
    ): String {
        val secondsLeft = Duration.between(now, etaAt).seconds.coerceAtLeast(0)
        val context = buildJsonObject {
            put(
                "order",
                JsonObject(
                    ContextJson.encodeToJsonElement(DemoOrder.serializer(), order).jsonObject +
                        buildJsonObject {
                            put("statusLabel", Brand.statusLabel(order.status))
                            putJsonObject("eta") {
                                put("seconds", secondsLeft)
                                // Rounded up, as the countdown shows the time.
                                put("minutes", (secondsLeft + 59) / 60)
                                put("clock", ClockTime.format(etaAt.atZone(zone)))
                            }
                        }
                ),
            )
            put("now", LocalDateTime.format(now.atZone(zone)))
        }
        return "$OpeningTag\n$context\n$ClosingTag"
    }

    /** Puts [contextBlock] in front of the [turn] that the app sends to the model. */
    fun prepend(contextBlock: String, turn: String): String = "$contextBlock\n${strip(turn)}"

    /** Removes the block from the start of [text], if it has one. */
    fun strip(text: String): String = text.replace(LeadingBlock, "")

    private const val OpeningTag = "<app-context>"
    private const val ClosingTag = "</app-context>"

    private val LeadingBlock =
        Regex("""^\s*$OpeningTag.*?$ClosingTag\s*""", RegexOption.DOT_MATCHES_ALL)

    private val ContextJson = Json {
        encodeDefaults = true
        explicitNulls = true
    }

    private val ClockTime = DateTimeFormatter.ofPattern("HH:mm")
    private val LocalDateTime = DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm:ss")
}

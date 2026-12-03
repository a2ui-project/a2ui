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

package com.example.delivery.order

import androidx.a2ui.model.protocol.A2uiClientEventMessage
import kotlin.math.roundToInt

/**
 * The app's fake backend. It applies the actions that the user triggers in the agent's UI to the
 * order in [store], before the agent hears about them: the agent only reports what the app did.
 *
 * | Event | Effect |
 * |---|---|
 * | `changeAddress` with `line1`, `postcode` | Updates the address |
 * | `addTip` with `percent` | Sets the tip |
 * | `arrived` | Sets the status to delivered |
 * | `arrived` again from the same surface | Dropped |
 * | `timeUp` after an `answer` from the same surface, or the reverse | Dropped |
 */
class DemoBackend(private val store: DemoOrderStore) {
    /** The surfaces whose countdown has announced the arrival of the order. */
    private val arrivedSurfaces = mutableSetOf<String>()

    /** The event that settled each quiz round's surface: `answer` or `timeUp`. */
    private val settledRounds = mutableMapOf<String, String>()

    /**
     * Applies [event] to the order.
     *
     * @return whether to send the event on to the agent. Two kinds of events are dropped:
     *   - An order arrives once. A countdown at zero dispatches `arrived` again when the renderer
     *     composes it anew, which the Material `Card` does while it swaps its child.
     *   - A quiz round ends with the first of `answer` and `timeUp`. The other one is dropped, so
     *     that the agent doesn't judge a round twice.
     */
    fun apply(event: A2uiClientEventMessage): Boolean {
        when (event.type) {
            "changeAddress" -> {
                val address = store.current.address
                store.updateAddress(
                    line1 = event.text("line1") ?: address.line1,
                    postcode = event.text("postcode") ?: address.postcode,
                )
            }
            "addTip" -> (event.context["percent"] as? Number)?.let { percent ->
                store.updateTipPercent(percent.toDouble().roundToInt())
            }
            "arrived" -> {
                if (!arrivedSurfaces.add(event.surfaceId)) return false
                store.updateStatus(DemoOrder.StatusDelivered)
            }
            "answer",
            "timeUp" -> {
                val settledBy = settledRounds.getOrPut(event.surfaceId) { event.type }
                return settledBy == event.type
            }
        }
        return true
    }

    /** Forgets the surfaces of the previous chat. */
    fun startNewChat() {
        arrivedSurfaces.clear()
        settledRounds.clear()
    }

    private fun A2uiClientEventMessage.text(key: String): String? =
        (context[key] as? String)?.trim()?.takeIf { it.isNotEmpty() }
}

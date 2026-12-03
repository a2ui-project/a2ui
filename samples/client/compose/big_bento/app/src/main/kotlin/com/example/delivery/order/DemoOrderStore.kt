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

import android.content.Context
import androidx.core.content.edit
import java.time.Duration
import java.time.Instant
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.Json

/**
 * Holds the demo order and the time at which it is due.
 *
 * Both are kept in [android.content.SharedPreferences], so that they survive a restart of the
 * app: the countdown shows the order's real ETA.
 *
 * The delivery clock doesn't run after a [reset]. [startClock] starts it, which the chat does with
 * the first turn that it sends. So the order is due [DeliveryTime] after the first prompt, however
 * long before it the order was reset.
 *
 * @param name the name of the preferences file, which tests set to keep stores apart
 * @param clock returns the current time
 */
class DemoOrderStore(
    context: Context,
    name: String = "demo_order",
    private val clock: () -> Instant = Instant::now,
) {
    private val preferences = context.getSharedPreferences(name, Context.MODE_PRIVATE)

    /** The current order. */
    var current: DemoOrder = loadOrder()
        private set

    /** When the order is due, or null while the delivery clock isn't running. */
    var etaAt: Instant? = loadEtaAt()
        private set

    fun updateStatus(status: String) = update(current.copy(status = status))

    fun updateAddress(line1: String, postcode: String) =
        update(current.copy(address = current.address.copy(line1 = line1, postcode = postcode)))

    fun updateTipPercent(tipPercent: Int?) = update(current.copy(tipPercent = tipPercent))

    /**
     * Starts the delivery clock, unless it is running: the order is then due [DeliveryTime] after
     * [now].
     *
     * @return when the order is due
     */
    fun startClock(now: Instant = clock()): Instant =
        etaAt ?: (now + DeliveryTime).also(::saveEtaAt)

    /** Makes the order due now, as if the courier were early. */
    fun arriveNow() = saveEtaAt(clock())

    /** Restores the original order, and stops the delivery clock until [startClock]. */
    fun reset() {
        current = DemoOrder()
        etaAt = null
        preferences.edit {
            putString(OrderKey, OrderJson.encodeToString(DemoOrder.serializer(), current))
            remove(EtaAtKey)
        }
    }

    private fun saveEtaAt(etaAt: Instant) {
        this.etaAt = etaAt
        preferences.edit { putLong(EtaAtKey, etaAt.toEpochMilli()) }
    }

    private fun update(order: DemoOrder) {
        current = order
        preferences.edit {
            putString(OrderKey, OrderJson.encodeToString(DemoOrder.serializer(), order))
        }
    }

    private fun loadOrder(): DemoOrder {
        val json = preferences.getString(OrderKey, null) ?: return DemoOrder()
        return try {
            OrderJson.decodeFromString(DemoOrder.serializer(), json)
        } catch (e: SerializationException) {
            DemoOrder() // An order that an older build of the app saved.
        }
    }

    /** On the first run the clock isn't running, as after a reset. */
    private fun loadEtaAt(): Instant? =
        if (preferences.contains(EtaAtKey)) {
            Instant.ofEpochMilli(preferences.getLong(EtaAtKey, 0))
        } else {
            null
        }

    companion object {
        /**
         * How long after the start of its clock the order is due. The examples of the system
         * instruction show an order with this much time left.
         */
        val DeliveryTime: Duration = Duration.ofMinutes(34)
    }
}

private val OrderJson = Json {
    encodeDefaults = true
    ignoreUnknownKeys = true
}

private const val OrderKey = "order"
private const val EtaAtKey = "eta_at"

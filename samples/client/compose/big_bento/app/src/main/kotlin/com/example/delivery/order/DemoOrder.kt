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

import kotlinx.serialization.Serializable

/**
 * The food delivery order that the demo follows through one evening.
 *
 * Its total is £24.00, so that a 10% tip is £2.40. The texts of the prices are part of the order,
 * so that the agent copies them instead of formatting numbers.
 */
@Serializable
data class DemoOrder(
    val id: String = "4821",
    val restaurant: String = "Fry Me to the Moon",
    val items: List<Item> = DefaultItems,
    val total: Double = 24.00,
    val totalText: String = "£24.00",
    val currency: String = "GBP",
    val status: String = StatusPreparing,
    val address: Address = Address(),
    val tipPercent: Int? = null,
) {
    @Serializable
    data class Item(val name: String, val qty: Int, val price: Double, val priceText: String)

    @Serializable
    data class Address(
        val line1: String = "221B Baker Street",
        val city: String = "London",
        val postcode: String = "NW1 6XE",
    )

    companion object {
        const val StatusReceived = "received"
        const val StatusPreparing = "preparing"
        const val StatusOnItsWay = "on_its_way"
        const val StatusDelivered = "delivered"

        val DefaultItems: List<Item> =
            listOf(
                Item(name = "Cod & chips bento", qty = 1, price = 12.50, priceText = "£12.50"),
                Item(name = "Mushy peas", qty = 1, price = 2.50, priceText = "£2.50"),
                Item(name = "Battered sausage", qty = 1, price = 4.50, priceText = "£4.50"),
                Item(name = "Curry sauce", qty = 1, price = 1.50, priceText = "£1.50"),
                Item(name = "Can of Vimto", qty = 1, price = 3.00, priceText = "£3.00"),
            )
    }
}

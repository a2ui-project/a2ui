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

package com.example.delivery

import android.content.res.Resources
import com.example.delivery.order.DemoOrder

/**
 * The brand sheet. Every brand-dependent word is here, in the brand entries of `strings.xml`, or
 * in the theme, so that the brand can change without touching anything else. A unit test fails if
 * a brand word appears anywhere else.
 */
object Brand {
    /** How the assistant writes. */
    const val Voice = "Concise, UK English, dry, punctual. At most one remark about time per reply."

    /** What the user reads above a countdown to the order's arrival. */
    const val CountdownLabel = "Arrives in"

    /** What the assistant says when the order arrives. */
    const val ArrivalLine = "Dinner's here, on the dot."

    /** The wrong answer that ends the options of each quiz question, in the order of the bank. */
    val QuizDecoys: List<String> =
        listOf("Ben's big brother", "Android Debug Bridge", "The Composables")

    /**
     * A bell's chime, written as a sound. No string that the user can see may contain one of these
     * words: the system instruction forbids them too.
     */
    val ChimeWords: List<String> = listOf("bong", "dong", "ding")

    private val StatusLabels: Map<String, String> =
        mapOf(
            DemoOrder.StatusReceived to "Order received",
            DemoOrder.StatusPreparing to "In the kitchen",
            DemoOrder.StatusOnItsWay to "On its way",
            DemoOrder.StatusDelivered to "Delivered",
        )

    /** What the user reads for the [status] of an order, such as "In the kitchen". */
    fun statusLabel(status: String): String = StatusLabels[status] ?: status

    /**
     * The substitution block of the system instruction: what each `{{TOKEN}}` in the instruction's
     * rules and examples stands for. The values go into JSON strings as they are, so they can't
     * contain double quotes or backslashes.
     */
    fun instructionTokens(resources: Resources): Map<String, String> =
        mapOf(
            "{{APP_NAME}}" to resources.getString(R.string.app_name),
            "{{TAGLINE}}" to resources.getString(R.string.brand_tagline),
            "{{ASSISTANT}}" to resources.getString(R.string.brand_assistant),
            "{{VOICE}}" to Voice,
            "{{STATUS_RECEIVED}}" to statusLabel(DemoOrder.StatusReceived),
            "{{STATUS_PREPARING}}" to statusLabel(DemoOrder.StatusPreparing),
            "{{STATUS_ON_ITS_WAY}}" to statusLabel(DemoOrder.StatusOnItsWay),
            "{{STATUS_DELIVERED}}" to statusLabel(DemoOrder.StatusDelivered),
            "{{COUNTDOWN_LABEL}}" to CountdownLabel,
            "{{ARRIVAL_LINE}}" to ArrivalLine,
            "{{DECOY_1}}" to QuizDecoys[0],
            "{{DECOY_2}}" to QuizDecoys[1],
            "{{DECOY_3}}" to QuizDecoys[2],
            "{{CHIME_WORDS}}" to ChimeWords.joinToString(", "),
        )
}

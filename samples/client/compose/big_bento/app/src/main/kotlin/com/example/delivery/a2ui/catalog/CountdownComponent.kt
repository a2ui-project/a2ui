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

package com.example.delivery.a2ui.catalog

import androidx.a2ui.compose.runtime.A2uiComponentProperties
import androidx.a2ui.compose.runtime.A2uiComponentScope
import androidx.a2ui.compose.runtime.A2uiProperty
import androidx.a2ui.compose.ui.A2uiComponent
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import com.example.delivery.ui.components.Countdown

object CountdownComponent : A2uiComponent {
    private val secondsProp = A2uiProperty.dynamicNumber(
        key = "seconds",
        required = true,
        description = "Remaining seconds"
    )
    private val onFinishedProp = A2uiProperty.action(
        key = "onFinished",
        required = true,
        description = "Action dispatched at 0"
    )
    override val name: String
        get() = "Countdown"
    override val description: String
        get() = "Live mm:ss countdown, use it for ETAs and timers"
    override val properties: List<A2uiProperty<*>>
        get() = listOf(secondsProp, onFinishedProp)

    @Composable
    override fun A2uiComponentScope.Content(
        properties: A2uiComponentProperties,
        modifier: Modifier
    ) {
        val seconds = properties.bind(secondsProp) ?: return
        val onFinished = properties[onFinishedProp]
        Countdown(
            seconds = seconds,
            onFinished = { onFinished?.let { dispatchAction(it) } },
            modifier = modifier
        )
    }
}

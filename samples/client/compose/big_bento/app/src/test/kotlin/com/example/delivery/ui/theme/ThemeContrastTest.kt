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

package com.example.delivery.ui.theme

import androidx.compose.material3.ColorScheme
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import com.google.common.truth.Truth.assertWithMessage
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

/** Checks that the theme's text colours pass WCAG AA, 4.5 to 1, on their backgrounds. */
@RunWith(RobolectricTestRunner::class)
class ThemeContrastTest {

    @Test
    fun lightTheme_passesWcagAa() = assertPassesWcagAa("light", LightColors)

    @Test
    fun darkTheme_passesWcagAa() = assertPassesWcagAa("dark", DarkColors)

    @Test
    fun buttonText_passesWcagAa_onEveryGoldOfTheGradient() {
        for (gold in BrandGradient) {
            assertWithMessage("navy on $gold").that(contrast(BrandNavy, gold)).isAtLeast(4.5f)
        }
    }

    private fun assertPassesWcagAa(theme: String, colors: ColorScheme) {
        val pairs =
            with(colors) {
                mapOf(
                    "onPrimary on primary" to (onPrimary to primary),
                    "onPrimaryContainer on primaryContainer" to (onPrimaryContainer to primaryContainer),
                    "onSecondary on secondary" to (onSecondary to secondary),
                    "onSecondaryContainer on secondaryContainer" to
                        (onSecondaryContainer to secondaryContainer),
                    "onTertiary on tertiary" to (onTertiary to tertiary),
                    "onTertiaryContainer on tertiaryContainer" to
                        (onTertiaryContainer to tertiaryContainer),
                    "onBackground on background" to (onBackground to background),
                    "onSurface on surface" to (onSurface to surface),
                    "onSurface on surfaceContainerLowest" to (onSurface to surfaceContainerLowest),
                    "onSurface on surfaceContainerHighest" to (onSurface to surfaceContainerHighest),
                    "onSurfaceVariant on surface" to (onSurfaceVariant to surface),
                    "onSurfaceVariant on surfaceVariant" to (onSurfaceVariant to surfaceVariant),
                    "onSurfaceVariant on surfaceContainerHighest" to
                        (onSurfaceVariant to surfaceContainerHighest),
                    "primary on surface" to (primary to surface),
                    "primary on surfaceContainerHighest" to (primary to surfaceContainerHighest),
                    "secondary on surface" to (secondary to surface),
                    "error on surface" to (error to surface),
                    "onError on error" to (onError to error),
                    "onErrorContainer on errorContainer" to (onErrorContainer to errorContainer),
                    "inverseOnSurface on inverseSurface" to (inverseOnSurface to inverseSurface),
                    "inversePrimary on inverseSurface" to (inversePrimary to inverseSurface),
                )
            }
        for ((name, pair) in pairs) {
            val (text, background) = pair
            assertWithMessage("$theme theme: $name").that(contrast(text, background)).isAtLeast(4.5f)
        }
    }

    /** The WCAG contrast ratio of two colours, from 1 to 21. */
    private fun contrast(first: Color, second: Color): Float {
        val lighter = maxOf(first.luminance(), second.luminance())
        val darker = minOf(first.luminance(), second.luminance())
        return (lighter + 0.05f) / (darker + 0.05f)
    }
}

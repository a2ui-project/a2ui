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

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp

/**
 * The app's Material theme, which is the visual part of the brand sheet: midnight navy and
 * clock-face gold, on a warm off-white in the light theme and on a near-black navy in the dark
 * theme, with 16 dp corners, so that cards read as the compartments of a bento box.
 *
 * Dynamic colour is off, so that the brand shows on every device. A unit test checks that the text
 * colours pass WCAG AA on their backgrounds.
 */
@Composable
fun DeliveryTheme(darkTheme: Boolean = isSystemInDarkTheme(), content: @Composable () -> Unit) {
    MaterialTheme(
        colorScheme = if (darkTheme) DarkColors else LightColors,
        shapes = BrandShapes,
        typography = BrandTypography,
        content = content,
    )
}

/** Midnight navy: the primary colour of the light theme, and the text on gold in both themes. */
internal val BrandNavy = Color(0xFF1B2A49)

/** Clock-face gold: the accent of the light theme. */
internal val BrandGold = Color(0xFFC9A227)

/** A lighter gold, which is the primary colour of the dark theme. */
internal val BrandGoldBright = Color(0xFFE2C25C)

/**
 * The golds of the brand gradient, which turns in the design system's button and fills the bar of
 * the countdown. It ends where it starts, so that it has no seam as it turns.
 */
internal val BrandGradient =
    listOf(
        BrandGold,
        Color(0xFFE8C95A),
        Color(0xFFF4DD8A),
        Color(0xFFD9B23A),
        Color(0xFFBF9620),
        BrandGold,
    )

private val BrandShapes =
    Shapes(
        extraSmall = RoundedCornerShape(8.dp),
        small = RoundedCornerShape(12.dp),
        medium = RoundedCornerShape(16.dp),
        large = RoundedCornerShape(16.dp),
        extraLarge = RoundedCornerShape(24.dp),
    )

private val DefaultTypography = Typography()

/** The display styles have tabular numerals, so that a countdown doesn't jitter as it ticks. */
private val BrandTypography =
    Typography(
        displayLarge =
            DefaultTypography.displayLarge.copy(
                fontWeight = FontWeight.Bold,
                fontFeatureSettings = "tnum",
            ),
        displayMedium =
            DefaultTypography.displayMedium.copy(
                fontWeight = FontWeight.Bold,
                fontFeatureSettings = "tnum",
            ),
        displaySmall =
            DefaultTypography.displaySmall.copy(
                fontWeight = FontWeight.SemiBold,
                fontFeatureSettings = "tnum",
            ),
        headlineMedium = DefaultTypography.headlineMedium.copy(fontWeight = FontWeight.Bold),
        headlineSmall = DefaultTypography.headlineSmall.copy(fontWeight = FontWeight.SemiBold),
        titleLarge = DefaultTypography.titleLarge.copy(fontWeight = FontWeight.SemiBold),
        titleMedium = DefaultTypography.titleMedium.copy(fontWeight = FontWeight.SemiBold),
    )

internal val LightColors =
    lightColorScheme(
        primary = BrandNavy,
        onPrimary = Color(0xFFFFFFFF),
        primaryContainer = Color(0xFFDCE3F5),
        onPrimaryContainer = Color(0xFF0E1A33),
        inversePrimary = BrandGoldBright,
        // Gold itself is too light for text on the background, so the text accent is darker.
        secondary = Color(0xFF6B5600),
        onSecondary = Color(0xFFFFFFFF),
        secondaryContainer = Color(0xFFF5E3A3),
        onSecondaryContainer = Color(0xFF231B00),
        tertiary = BrandGold,
        onTertiary = BrandNavy,
        tertiaryContainer = Color(0xFFFBEFC4),
        onTertiaryContainer = Color(0xFF231B00),
        background = Color(0xFFFBF8F1),
        onBackground = Color(0xFF1B1C20),
        surface = Color(0xFFFBF8F1),
        onSurface = Color(0xFF1B1C20),
        surfaceVariant = Color(0xFFE9E3D3),
        onSurfaceVariant = Color(0xFF4A4639),
        surfaceTint = BrandNavy,
        inverseSurface = Color(0xFF303135),
        inverseOnSurface = Color(0xFFF2F0EA),
        surfaceContainerLowest = Color(0xFFFFFFFF),
        surfaceContainerLow = Color(0xFFF6F2E8),
        surfaceContainer = Color(0xFFF0ECE1),
        surfaceContainerHigh = Color(0xFFEAE6DB),
        surfaceContainerHighest = Color(0xFFE4E0D5),
        outline = Color(0xFF7B7667),
        outlineVariant = Color(0xFFCCC6B5),
    )

internal val DarkColors =
    darkColorScheme(
        primary = BrandGoldBright,
        onPrimary = BrandNavy,
        primaryContainer = Color(0xFF574500),
        onPrimaryContainer = Color(0xFFFBE8A6),
        inversePrimary = BrandNavy,
        secondary = Color(0xFFC4CCE4),
        onSecondary = BrandNavy,
        secondaryContainer = Color(0xFF2B3A5C),
        onSecondaryContainer = Color(0xFFDCE3F5),
        tertiary = BrandGoldBright,
        onTertiary = BrandNavy,
        tertiaryContainer = Color(0xFF574500),
        onTertiaryContainer = Color(0xFFFBE8A6),
        background = Color(0xFF0A101D),
        onBackground = Color(0xFFE6E2D8),
        surface = Color(0xFF0A101D),
        onSurface = Color(0xFFE6E2D8),
        surfaceVariant = Color(0xFF2A3040),
        onSurfaceVariant = Color(0xFFC6C3B8),
        surfaceTint = BrandGoldBright,
        inverseSurface = Color(0xFFE6E2D8),
        inverseOnSurface = Color(0xFF2E3036),
        surfaceContainerLowest = Color(0xFF060A13),
        surfaceContainerLow = Color(0xFF111827),
        surfaceContainer = Color(0xFF151C2C),
        surfaceContainerHigh = Color(0xFF1F2637),
        surfaceContainerHighest = Color(0xFF2A3142),
        outline = Color(0xFF918E83),
        outlineVariant = Color(0xFF3A4050),
    )

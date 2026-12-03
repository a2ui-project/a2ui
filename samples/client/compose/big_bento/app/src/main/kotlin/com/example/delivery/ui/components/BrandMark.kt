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

package com.example.delivery.ui.components

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.size
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.example.delivery.ui.theme.BrandGold
import com.example.delivery.ui.theme.BrandNavy
import kotlin.math.cos
import kotlin.math.sin

/**
 * The brand's mark, which is also the assistant's avatar: a bento box whose lid is a clock face at
 * seven o'clock. It is a rounded square, a circle and two hands.
 *
 * The box has the theme's primary colour, navy in the light theme and gold in the dark theme, and
 * the clock face has the other one.
 */
@Composable
fun BrandMark(modifier: Modifier = Modifier, size: Dp = 28.dp) {
    val boxColor = MaterialTheme.colorScheme.primary
    val faceColor = if (boxColor.luminance() < 0.5f) BrandGold else BrandNavy
    Canvas(modifier.size(size)) {
        val side = this.size.minDimension
        drawRoundRect(boxColor, cornerRadius = CornerRadius(side * 0.26f))
        drawCircle(faceColor, radius = side * 0.34f)

        fun drawHand(hour: Int, length: Float) {
            val angle = Math.toRadians(hour * 30.0)
            drawLine(
                color = boxColor,
                start = center,
                end =
                    center +
                        Offset(sin(angle).toFloat(), -cos(angle).toFloat()) * (side * length),
                strokeWidth = side * 0.07f,
                cap = StrokeCap.Round,
            )
        }
        drawHand(hour = 12, length = 0.25f)
        drawHand(hour = 7, length = 0.18f)
    }
}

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

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.AnimationVector1D
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.withInfiniteAnimationFrameMillis
import androidx.compose.foundation.LocalIndication
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.InteractionSource
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.PressInteraction
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.LocalTextStyle
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.minimumInteractiveComponentSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.FloatState
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.MotionDurationScale
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Matrix
import androidx.compose.ui.graphics.ShaderBrush
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.SweepGradientShader
import androidx.compose.ui.graphics.drawOutline
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import com.example.delivery.ui.theme.BrandGradient
import com.example.delivery.ui.theme.BrandNavy
import kotlin.math.sqrt
import kotlinx.coroutines.launch

/**
 * The design system's button: filled, or outlined if it isn't [isPrimary], with the brand gradient,
 * which turns around its centre. It springs when pressed.
 */
@Composable
fun BentoButton(
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    isPrimary: Boolean = true,
    content: @Composable RowScope.() -> Unit,
) {
    val colorScheme = MaterialTheme.colorScheme
    val disabledColors = ButtonDefaults.buttonColors()
    val contentColor =
        when {
            !enabled -> disabledColors.disabledContentColor
            isPrimary -> PrimaryContentColor
            else -> colorScheme.onSurface
        }
    val interactionSource = remember { MutableInteractionSource() }
    val scale = rememberPressScale(interactionSource)
    val look =
        when {
            enabled -> {
                val turn = rememberTurn()
                if (isPrimary) {
                    Modifier.gradientFill { turn.floatValue }
                } else {
                    Modifier.gradientBorder(ButtonShape) { turn.floatValue }
                }
            }
            isPrimary -> Modifier.background(disabledColors.disabledContainerColor)
            else ->
                Modifier.border(BorderWidth, colorScheme.onSurface.copy(alpha = 0.12f), ButtonShape)
        }
    CompositionLocalProvider(
        LocalContentColor provides contentColor,
        LocalTextStyle provides LocalTextStyle.current.merge(MaterialTheme.typography.labelLarge),
    ) {
        Row(
            modifier =
                modifier
                    .minimumInteractiveComponentSize()
                    .graphicsLayer {
                        scaleX = scale.value
                        scaleY = scale.value
                    }
                    .clip(ButtonShape)
                    .then(look)
                    .clickable(
                        interactionSource = interactionSource,
                        indication = LocalIndication.current,
                        enabled = enabled,
                        role = Role.Button,
                        onClick = onClick,
                    )
                    .defaultMinSize(ButtonDefaults.MinWidth, ButtonDefaults.MinHeight)
                    .padding(ButtonDefaults.ContentPadding),
            horizontalArrangement = Arrangement.Center,
            verticalAlignment = Alignment.CenterVertically,
            content = content,
        )
    }
}

@Composable
private fun rememberTurn(): FloatState {
    val turn = remember { mutableFloatStateOf(0f) }
    LaunchedEffect(Unit) {
        while (true) {
            withInfiniteAnimationFrameMillis { frameTimeMillis ->
                turn.floatValue = frameTimeMillis % TurnMillis / TurnMillis.toFloat()
            }
        }
    }
    return turn
}

@Composable
private fun rememberPressScale(
    interactionSource: InteractionSource
): Animatable<Float, AnimationVector1D> {
    val scale = remember { Animatable(1f) }
    LaunchedEffect(interactionSource) {
        interactionSource.interactions.collect { interaction ->
            when (interaction) {
                is PressInteraction.Press ->
                    launch(FullSpeed) { scale.animateTo(PressedScale, PressSpring) }
                is PressInteraction.Release,
                is PressInteraction.Cancel ->
                    launch(FullSpeed) {
                        scale.animateTo(PressedScale, PressSpring)
                        scale.animateTo(1f, ReleaseSpring)
                    }
            }
        }
    }
    return scale
}

private val FullSpeed =
    object : MotionDurationScale {
        override val scaleFactor: Float
            get() = 1f
    }

private fun gradientBrush() = ShaderBrush(SweepGradientShader(Offset.Zero, BrandGradient))

private fun Matrix.turnGradient(size: Size, turn: Float): Matrix {
    reset()
    translate(size.width / 2, size.height / 2)
    if (size.height > 0f) scale(sqrt(size.width / size.height), 1f)
    rotateZ(turn * 360f)
    return this
}

private fun Modifier.gradientFill(turn: () -> Float): Modifier = drawWithCache {
    val brush = gradientBrush()
    val transform = Matrix()
    onDrawWithContent {
        brush.transform = transform.turnGradient(size, turn())
        drawRect(brush)
        drawContent()
    }
}

private fun Modifier.gradientBorder(shape: Shape, turn: () -> Float): Modifier = drawWithCache {
    val outline = shape.createOutline(size, layoutDirection, this)
    val brush = gradientBrush()
    val transform = Matrix()
    val stroke = Stroke(width = BorderWidth.toPx() * 2)
    onDrawWithContent {
        drawContent()
        brush.transform = transform.turnGradient(size, turn())
        drawOutline(outline, brush, style = stroke)
    }
}

private val ButtonShape = RoundedCornerShape(16.dp)
private val BorderWidth = 4.dp
private const val TurnMillis = 4_000

/** The text of a filled button is navy in both themes, as the gradient is gold in both. */
private val PrimaryContentColor = BrandNavy

private const val PressedScale = 0.92f

private val PressSpring = spring(stiffness = 3_000f, visibilityThreshold = 0.005f)
private val ReleaseSpring =
    spring(dampingRatio = 0.35f, stiffness = 600f, visibilityThreshold = 0.001f)

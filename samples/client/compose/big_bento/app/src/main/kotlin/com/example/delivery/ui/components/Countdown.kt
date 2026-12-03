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

package com.example.delivery.ui.components

import androidx.compose.animation.core.withInfiniteAnimationFrameMillis
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameMillis
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.unit.dp
import com.example.delivery.ui.theme.BrandGradient
import java.util.Locale
import kotlinx.coroutines.delay

/**
 * The design system's countdown: the time left as `mm:ss`, above a thin bar in the brand gradient
 * that empties as the time runs out.
 *
 * The time is rounded up, so the countdown shows the full time at the start, and `00:00` only at
 * zero. With [seconds] of zero or less, it shows `00:00` and calls [onFinished] at once.
 *
 * It takes its time from the frame clock, and sleeps between the seconds. So it ticks while the
 * device's animations are off, it lets a Compose test become idle, and it follows the test's
 * `mainClock`.
 *
 * It remembers when it started, across leaving the composition and coming back, for example when
 * it scrolls out of a lazy list. So scrolling doesn't restart it, and [onFinished] is called once
 * per value of [seconds], also if the time runs out while it's off screen: then it's called when
 * it comes back.
 *
 * @param seconds the time to count down from. It can be any [Number], so that a number that comes
 *   from JSON can be passed as it is. The countdown counts its whole seconds: a fraction is dropped
 * @param onFinished called once when the time has run out
 * @param modifier the [Modifier] to be applied to the countdown
 * @param label a short text above the time, such as "Time left"
 */
@Composable
fun Countdown(
    seconds: Number,
    onFinished: () -> Unit,
    modifier: Modifier = Modifier,
    label: String? = null,
) {
    // Everything below is kept per whole second, so 420 and 420.0 are the same countdown.
    val wholeSeconds = seconds.toInt()
    val totalMillis = wholeSeconds.coerceAtLeast(0) * 1_000L
    // The frame time at which the countdown started, or null before its first frame.
    var startMillis by rememberSaveable(wholeSeconds) { mutableStateOf<Long?>(null) }
    var isFinished by rememberSaveable(wholeSeconds) { mutableStateOf(false) }
    // Saved too, so that the countdown comes back with the time that it left with.
    var elapsedMillis by rememberSaveable(wholeSeconds) { mutableLongStateOf(0L) }
    val currentOnFinished by rememberUpdatedState(onFinished)

    LaunchedEffect(wholeSeconds) {
        if (isFinished) return@LaunchedEffect
        if (totalMillis > 0L) {
            val start = startMillis ?: withFrameMillis { it }.also { startMillis = it }
            while (true) {
                elapsedMillis = (withFrameMillis { it } - start).coerceIn(0L, totalMillis)
                if (elapsedMillis >= totalMillis) break
                // Sleeps until the frame in which the next second starts.
                delay((1_000L - elapsedMillis % 1_000L - FrameMillis).coerceAtLeast(1L))
            }
        }
        isFinished = true
        currentOnFinished()
    }

    // The bar moves on every frame, which the text doesn't need. Unlike the loop above, this one
    // doesn't run in tests, which is how they become idle.
    var smoothElapsedMillis by remember(wholeSeconds) { mutableLongStateOf(0L) }
    LaunchedEffect(wholeSeconds) {
        while (!isFinished) {
            withInfiniteAnimationFrameMillis { frameMillis ->
                startMillis?.let { smoothElapsedMillis = frameMillis - it }
            }
        }
    }

    val secondsLeft = (totalMillis - elapsedMillis + 999L) / 1_000L
    val trackColor = MaterialTheme.colorScheme.surfaceVariant
    Column(
        modifier = modifier.fillMaxWidth(),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        if (!label.isNullOrBlank()) {
            Text(
                text = label,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                style = MaterialTheme.typography.labelLarge,
            )
        }
        Text(
            text = String.format(Locale.ROOT, "%02d:%02d", secondsLeft / 60, secondsLeft % 60),
            style = MaterialTheme.typography.displayMedium,
        )
        Canvas(Modifier.fillMaxWidth().height(6.dp)) {
            val elapsed = maxOf(elapsedMillis, smoothElapsedMillis).coerceAtMost(totalMillis)
            val fractionLeft = if (totalMillis > 0L) 1f - elapsed.toFloat() / totalMillis else 0f
            val corner = CornerRadius(size.height / 2)
            drawRoundRect(trackColor, cornerRadius = corner)
            if (fractionLeft > 0f) {
                drawRoundRect(
                    brush = Brush.horizontalGradient(BrandGradient),
                    size = Size(size.width * fractionLeft, size.height),
                    cornerRadius = corner,
                )
            }
        }
    }
}

/** The time of a frame, which the loop waits for after it has slept. */
private const val FrameMillis = 16L

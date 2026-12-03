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

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.v2.runComposeUiTest
import com.example.delivery.ui.theme.DeliveryTheme
import com.google.common.truth.Truth.assertThat
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

@RunWith(RobolectricTestRunner::class)
class CountdownTest {

    @Test
    fun showsTheFullTimeAtTheStart_andZeroOnlyAtZero() = runComposeUiTest {
        var finished = 0
        setContent {
            DeliveryTheme { Countdown(seconds = 3, onFinished = { finished++ }, label = "Time left") }
        }

        onNodeWithText("Time left").assertExists()
        onNodeWithText("00:03").assertExists()

        // It follows the test's clock, and rounds up: 00:01 until the last second is over.
        mainClock.advanceTimeBy(1_100)
        onNodeWithText("00:02").assertExists()
        mainClock.advanceTimeBy(1_800)
        onNodeWithText("00:01").assertExists()
        assertThat(finished).isEqualTo(0)

        mainClock.advanceTimeBy(200)
        onNodeWithText("00:00").assertExists()
        assertThat(finished).isEqualTo(1)
    }

    @Test
    fun callsOnFinishedOnce() = runComposeUiTest {
        var finished = 0
        setContent { DeliveryTheme { Countdown(seconds = 2, onFinished = { finished++ }) } }

        mainClock.advanceTimeBy(10_000)

        onNodeWithText("00:00").assertExists()
        assertThat(finished).isEqualTo(1)
    }

    @Test
    fun letsTheTestBecomeIdle_whileItCounts() = runComposeUiTest {
        setContent { DeliveryTheme { Countdown(seconds = 420, onFinished = {}) } }

        // A test with a countdown that kept the UI busy would time out here.
        waitForIdle()

        onNodeWithText("07:00").assertExists()
    }

    @Test
    fun zeroOrLess_showsZero_andFinishesAtOnce() = runComposeUiTest {
        var finished = 0
        setContent {
            DeliveryTheme {
                Countdown(seconds = 0, onFinished = { finished++ })
                Countdown(seconds = -5, onFinished = { finished++ })
            }
        }

        waitForIdle()

        assertThat(finished).isEqualTo(2)
    }

    @Test
    fun newSeconds_startANewCountdown_whichFinishesAgain() = runComposeUiTest {
        var seconds by mutableIntStateOf(420)
        var finished = 0
        setContent { DeliveryTheme { Countdown(seconds, onFinished = { finished++ }) } }
        onNodeWithText("07:00").assertExists()

        // The kitchen says: it's here.
        seconds = 0
        waitForIdle()

        onNodeWithText("00:00").assertExists()
        assertThat(finished).isEqualTo(1)

        seconds = 15
        waitForIdle()

        onNodeWithText("00:15").assertExists()
        mainClock.advanceTimeBy(15_100)
        assertThat(finished).isEqualTo(2)
    }

    @Test
    fun takesAnyNumber_andCountsItsWholeSeconds() = runComposeUiTest {
        var seconds by mutableStateOf<Number>(90.9)
        var finished = 0
        setContent { DeliveryTheme { Countdown(seconds, onFinished = { finished++ }) } }
        onNodeWithText("01:30").assertExists()
        mainClock.advanceTimeBy(3_100)
        onNodeWithText("01:27").assertExists()

        // The same whole seconds as another kind of number are the same countdown: it goes on.
        seconds = 90L
        waitForIdle()

        onNodeWithText("01:27").assertExists()
        assertThat(finished).isEqualTo(0)
    }

    @Test
    fun scrollingOutAndBackIn_doesNotRestartIt() = runComposeUiTest {
        var isOnScreen by mutableStateOf(true)
        var finished = 0
        setContent {
            DeliveryTheme {
                // What a lazy list does for an item that scrolls out and back in.
                val stateHolder = rememberSaveableStateHolder()
                if (isOnScreen) {
                    stateHolder.SaveableStateProvider("countdown") {
                        Countdown(seconds = 10, onFinished = { finished++ })
                    }
                }
            }
        }
        mainClock.advanceTimeBy(3_100)
        onNodeWithText("00:07").assertExists()

        isOnScreen = false
        waitForIdle()
        mainClock.advanceTimeBy(4_000)
        isOnScreen = true
        waitForIdle()

        onNodeWithText("00:03").assertExists()
        assertThat(finished).isEqualTo(0)
    }

    @Test
    fun timeRunsOutOffScreen_finishesOnceWhenItIsBack() = runComposeUiTest {
        var isOnScreen by mutableStateOf(true)
        var finished = 0
        setContent {
            DeliveryTheme {
                val stateHolder = rememberSaveableStateHolder()
                if (isOnScreen) {
                    stateHolder.SaveableStateProvider("countdown") {
                        Countdown(seconds = 5, onFinished = { finished++ })
                    }
                }
            }
        }
        mainClock.advanceTimeBy(1_100)

        isOnScreen = false
        waitForIdle()
        mainClock.advanceTimeBy(10_000)
        assertThat(finished).isEqualTo(0)
        isOnScreen = true
        waitForIdle()

        onNodeWithText("00:00").assertExists()
        assertThat(finished).isEqualTo(1)

        // And not again when it scrolls out and back in once more.
        isOnScreen = false
        waitForIdle()
        isOnScreen = true
        waitForIdle()
        mainClock.advanceTimeBy(1_000)

        assertThat(finished).isEqualTo(1)
    }
}

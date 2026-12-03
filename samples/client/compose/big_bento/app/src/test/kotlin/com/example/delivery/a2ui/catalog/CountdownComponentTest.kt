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

import androidx.a2ui.compose.ui.A2uiCatalog
import androidx.a2ui.compose.ui.testing.A2uiTestController
import androidx.a2ui.compose.ui.testing.A2uiTestSurface
import androidx.a2ui.model.protocol.A2uiComponentPayload
import androidx.compose.material3.MaterialTheme
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.v2.runComposeUiTest
import com.google.common.truth.Truth.assertThat
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

@RunWith(RobolectricTestRunner::class)
class CountdownComponentTest {
    @Test
    fun reachingZero_dispatchesOnFinished() = runComposeUiTest {
        val controller =
            A2uiTestController(
                catalog = A2uiCatalog(catalogId = "test", components = listOf(CountdownComponent)),
                initialComponents =
                    listOf(
                        A2uiComponentPayload(
                            id = "root",
                            type = "Countdown",
                            properties =
                                mapOf(
                                    "seconds" to mapOf("path" to "/etaSeconds"),
                                    "onFinished" to mapOf("event" to mapOf("name" to "arrived")),
                                ),
                        )
                    ),
                initialData = mapOf("etaSeconds" to 420),
            )
        val surface = controller.start()
        setContent { MaterialTheme { A2uiTestSurface(surface) } }
        onNodeWithText("07:00").assertExists()

        controller.updateData("/etaSeconds", 0) // The kitchen says: it's here.
        controller.waitForIdle() // The data arrives,
        waitForIdle() // the countdown recomposes and finishes,
        controller.waitForIdle() // and its action goes out.

        assertThat(controller.outboundEvents.map { it.type }).containsExactly("arrived")
    }
}

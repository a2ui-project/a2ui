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

package com.example.delivery.ui

import androidx.a2ui.compose.ui.A2uiCatalog
import androidx.a2ui.compose.ui.testing.A2uiTestController
import androidx.a2ui.model.protocol.A2uiComponentPayload
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.a2ui.A2uiSurface
import androidx.compose.material3.a2ui.catalog.MaterialA2uiBasicCatalogV1Defaults
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.v2.runComposeUiTest
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

@RunWith(RobolectricTestRunner::class)
class MaxSurfaceHeightTest {
    /** A vertical `List` is a lazy layout, which needs a bounded height in the chat's list. */
    @Test
    fun surfaceWithAVerticalList_rendersInALazyColumn() = runComposeUiTest {
        val controller =
            A2uiTestController(
                catalog =
                    A2uiCatalog(
                        catalogId = "test",
                        components =
                            listOf(
                                MaterialA2uiBasicCatalogV1Defaults.list,
                                MaterialA2uiBasicCatalogV1Defaults.text,
                            ),
                    ),
                initialComponents =
                    listOf(
                        A2uiComponentPayload(
                            id = "root",
                            type = "List",
                            properties = mapOf("children" to listOf("first", "second")),
                        ),
                        A2uiComponentPayload(
                            id = "first",
                            type = "Text",
                            properties = mapOf("text" to "Cod & chips"),
                        ),
                        A2uiComponentPayload(
                            id = "second",
                            type = "Text",
                            properties = mapOf("text" to "Mushy peas"),
                        ),
                    ),
            )
        val surface = controller.start()
        setContent {
            MaterialTheme {
                LazyColumn {
                    item {
                        A2uiSurface(
                            surfaceModel = surface,
                            modifier = Modifier.fillMaxWidth().heightIn(max = MaxSurfaceHeight),
                        )
                    }
                }
            }
        }

        onNodeWithText("Cod & chips").assertIsDisplayed()
        onNodeWithText("Mushy peas").assertIsDisplayed()
    }
}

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

package com.example.delivery.testutil

import android.content.Context
import androidx.a2ui.compose.ui.A2uiCatalog
import androidx.a2ui.compose.ui.catalog.A2uiBasicCatalogV1
import androidx.compose.foundation.layout.Box
import androidx.compose.material3.a2ui.catalog.MaterialA2uiBasicCatalogV1Defaults
import androidx.compose.material3.a2ui.catalog.materialA2uiBasicCatalogV1
import com.example.delivery.a2ui.catalog.BentoButtonComponent
import com.example.delivery.a2ui.catalog.createCatalog

/**
 * The app's catalog for tests that compose surfaces: the components and functions of
 * [createCatalog], but with media that renders as empty boxes instead of loading.
 */
fun renderingCatalog(context: Context): A2uiCatalog {
    val catalog = createCatalog(context)
    val emptyMedia = listOf(EmptyImage, EmptyVideo, EmptyAudioPlayer).associateBy { it.name }
    return A2uiCatalog(
        catalogId = catalog.id,
        components = catalog.components.map { emptyMedia[it.name] ?: it },
        functions = catalog.functions,
    )
}

/**
 * The Material Basic Catalog with the app's button, and media that renders as empty boxes. It has
 * neither the app's `Countdown` component nor its `percentOf` function.
 */
fun basicCatalog(context: Context): A2uiCatalog =
    materialA2uiBasicCatalogV1(
        image = EmptyImage,
        video = EmptyVideo,
        audioPlayer = EmptyAudioPlayer,
        functions = A2uiBasicCatalogV1.Functions(context),
        button = BentoButtonComponent,
    )

private val EmptyImage: A2uiBasicCatalogV1.Image =
    MaterialA2uiBasicCatalogV1Defaults.image { _, _, _, modifier, _ -> Box(modifier) }

private val EmptyVideo: A2uiBasicCatalogV1.Video =
    MaterialA2uiBasicCatalogV1Defaults.video { _, modifier, _ -> Box(modifier) }

private val EmptyAudioPlayer: A2uiBasicCatalogV1.AudioPlayer =
    MaterialA2uiBasicCatalogV1Defaults.audioPlayer { _, _, modifier, _ -> Box(modifier) }

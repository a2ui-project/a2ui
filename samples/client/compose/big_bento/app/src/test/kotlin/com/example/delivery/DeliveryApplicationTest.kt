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

package com.example.delivery

import androidx.compose.foundation.layout.size
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.test.v2.runComposeUiTest
import androidx.compose.ui.unit.dp
import com.example.delivery.a2ui.catalog.CoilA2uiImageRenderer
import com.example.delivery.a2ui.catalog.WikipediaPhotos
import com.google.common.truth.Truth.assertThat
import java.io.File
import kotlinx.coroutines.test.runTest
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment

/**
 * Tests what the application sets up when the app starts: the photos that an earlier run found
 * for Wikipedia articles, which a run without a network depends on.
 */
@RunWith(RobolectricTestRunner::class)
class DeliveryApplicationTest {
    private val application = RuntimeEnvironment.getApplication() as DeliveryApplication

    /** The file that the app keeps the photos in. */
    private val lookupsFile = File(application.filesDir, "wikipedia_photos.json")

    @Test
    fun onCreate_startsFromThePhotosThatAnEarlierRunFound() = runTest {
        // Not a real photo: a lookup on the network would not return this.
        val photo = "https://upload.wikimedia.org/a-photo-that-only-this-test-knows.jpg"
        lookupsFile.writeText("""{"$Article":"$photo"}""")

        application.onCreate() // The app runs again.

        assertThat(WikipediaPhotos.find(Article)).isEqualTo(photo)
    }

    /** The article may have another photo by now, so the next run looks it up again. */
    @Test
    fun photoThatFailsToLoad_isForgotten_alsoInTheFile() = runComposeUiTest {
        val missingPhoto = "file://" + File(application.cacheDir, "no-such-photo.jpg").absolutePath
        lookupsFile.writeText("""{"$Article":"$missingPhoto"}""")
        application.onCreate()
        val errors = mutableListOf<Throwable?>()

        setContent {
            CoilA2uiImageRenderer.Image(
                url = Article,
                contentDescription = null,
                contentScale = ContentScale.Crop,
                modifier = Modifier.size(100.dp),
                onError = { errors += it },
            )
        }
        waitUntil(timeoutMillis = 10_000) { errors.isNotEmpty() }

        assertThat(lookupsFile.readText()).isEqualTo("{}")
    }

    private companion object {
        /** Not a real article: a lookup on the network would find no photo. */
        const val Article = "https://en.wikipedia.org/wiki/An_article_that_only_this_test_knows"
    }
}

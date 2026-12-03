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

package com.example.delivery.a2ui.catalog

import com.google.common.truth.Truth.assertThat
import java.io.File
import kotlinx.coroutines.test.runTest
import org.junit.After
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class PhotoLookupsTest {
    @get:Rule val folder = TemporaryFolder()

    private val file: File
        get() = File(folder.root, "photos/wikipedia_photos.json")

    @After
    fun forgetTheFile() {
        // The object outlives the test.
        WikipediaPhotos.keepIn(File(folder.root, "unused.json"))
    }

    @Test
    fun lookups_areKeptInTheFile_forTheNextRunOfTheApp() {
        val lookups = PhotoLookups(file)
        assertThat(lookups[TowerBridge]).isNull()

        lookups[TowerBridge] = TowerBridgePhoto
        lookups[BigBen] = BigBenPhoto

        assertThat(lookups[TowerBridge]).isEqualTo(TowerBridgePhoto)
        val rerun = PhotoLookups(file)
        assertThat(rerun[TowerBridge]).isEqualTo(TowerBridgePhoto)
        assertThat(rerun[BigBen]).isEqualTo(BigBenPhoto)
        // The file is a JSON object, in the order of the articles.
        assertThat(file.readText())
            .isEqualTo("""{"$BigBen":"$BigBenPhoto","$TowerBridge":"$TowerBridgePhoto"}""")
    }

    @Test
    fun remove_forgetsThePhoto_alsoInTheFile() {
        val lookups = PhotoLookups(file)
        lookups[TowerBridge] = TowerBridgePhoto
        lookups[BigBen] = BigBenPhoto

        lookups.remove(TowerBridge)

        assertThat(lookups[TowerBridge]).isNull()
        val rerun = PhotoLookups(file)
        assertThat(rerun[TowerBridge]).isNull()
        assertThat(rerun[BigBen]).isEqualTo(BigBenPhoto)
    }

    @Test
    fun set_replacesAPhoto() {
        val lookups = PhotoLookups(file)
        lookups[TowerBridge] = BigBenPhoto

        lookups[TowerBridge] = TowerBridgePhoto

        assertThat(PhotoLookups(file)[TowerBridge]).isEqualTo(TowerBridgePhoto)
    }

    @Test
    fun fileThatIsNotALookupFile_isIgnored_andReplaced() {
        file.parentFile!!.mkdirs()
        file.writeText("not JSON")

        val lookups = PhotoLookups(file)

        assertThat(lookups[TowerBridge]).isNull()

        lookups[TowerBridge] = TowerBridgePhoto

        assertThat(PhotoLookups(file)[TowerBridge]).isEqualTo(TowerBridgePhoto)
    }

    /** A re-run of the app in the middle of a save leaves the file as it was. */
    @Test
    fun save_writesBesideTheFile_whichTheNewFileThenReplaces() {
        val lookups = PhotoLookups(file)
        lookups[BigBen] = BigBenPhoto
        // What a save that was cut short leaves behind.
        File(file.path + ".new").writeText("{\"https://en.wiki")

        lookups[TowerBridge] = TowerBridgePhoto

        assertThat(file.parentFile!!.list()).asList().containsExactly(file.name)
        val rerun = PhotoLookups(file)
        assertThat(rerun[BigBen]).isEqualTo(BigBenPhoto)
        assertThat(rerun[TowerBridge]).isEqualTo(TowerBridgePhoto)
    }

    @Test
    fun withoutAFile_lookupsAreInMemoryOnly() {
        val lookups = PhotoLookups(file = null)

        lookups[TowerBridge] = TowerBridgePhoto
        lookups.remove(BigBen)

        assertThat(lookups[TowerBridge]).isEqualTo(TowerBridgePhoto)
        assertThat(folder.root.list()).isEmpty()
    }

    /** Without a network, the lookup of a photo that was shown before comes from the file. */
    @Test
    fun find_ofAnArticleInTheFile_returnsItsPhoto_withoutALookup() = runTest {
        // Not a real article or a real photo: a lookup on the network would not return this.
        val article = "https://en.wikipedia.org/wiki/An_article_that_only_this_test_knows"
        val photo = "https://upload.wikimedia.org/a-photo-that-only-this-test-knows.jpg"
        PhotoLookups(file)[article] = photo

        WikipediaPhotos.keepIn(file)

        assertThat(WikipediaPhotos.find(article)).isEqualTo(photo)
    }

    @Test
    fun find_ofAnotherUrl_returnsIt() = runTest {
        WikipediaPhotos.keepIn(file)

        assertThat(WikipediaPhotos.find("https://example.com/photo.jpg"))
            .isEqualTo("https://example.com/photo.jpg")
        assertThat(file.exists()).isFalse()
    }

    private companion object {
        const val TowerBridge = "https://en.wikipedia.org/wiki/Tower_Bridge"
        const val TowerBridgePhoto = "https://upload.wikimedia.org/tower-bridge-960px.jpg"
        const val BigBen = "https://en.wikipedia.org/wiki/Big_Ben"
        const val BigBenPhoto = "https://upload.wikimedia.org/big-ben-960px.jpg"
    }
}

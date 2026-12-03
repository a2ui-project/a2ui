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

import kotlin.test.assertFailsWith
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class WikipediaPhotosTest {
    @Test
    fun lookupUrl_articleUrl_looksUpItsLeadPhoto() {
        assertEquals(
            "https://en.wikipedia.org/w/api.php?action=query&format=json&formatversion=2" +
                "&redirects=1&prop=pageimages&piprop=thumbnail&pithumbsize=960" +
                "&titles=Tower_Bridge",
            WikipediaPhotos.lookupUrl("https://en.wikipedia.org/wiki/Tower_Bridge"),
        )
    }

    @Test
    fun lookupUrl_bareArticleTitle_looksUpEnglishWikipediaLeadPhoto() {
        assertEquals(
            WikipediaPhotos.lookupUrl("https://en.wikipedia.org/wiki/Fish_and_chips"),
            WikipediaPhotos.lookupUrl("Fish and chips"),
        )
    }

    @Test
    fun lookupUrl_ignoresFragmentAndQuery() {
        assertEquals(
            WikipediaPhotos.lookupUrl("https://en.wikipedia.org/wiki/Big_Ben"),
            WikipediaPhotos.lookupUrl("https://en.wikipedia.org/wiki/Big_Ben#History"),
        )
        assertEquals(
            WikipediaPhotos.lookupUrl("https://en.wikipedia.org/wiki/Big_Ben"),
            WikipediaPhotos.lookupUrl("https://en.wikipedia.org/wiki/Big_Ben?useskin=vector"),
        )
    }

    @Test
    fun lookupUrl_encodesTitleOnce() {
        val expected = WikipediaPhotos.lookupUrl("https://en.wikipedia.org/wiki/St_Paul's_Cathedral")
        assertEquals(
            expected,
            WikipediaPhotos.lookupUrl("https://en.wikipedia.org/wiki/St_Paul%27s_Cathedral"),
        )
        assertEquals(true, expected!!.endsWith("&titles=St_Paul%27s_Cathedral"))
    }

    @Test
    fun lookupUrl_otherUrl_returnsNull() {
        assertNull(WikipediaPhotos.lookupUrl("https://example.com/wiki/Tower_Bridge"))
        assertNull(WikipediaPhotos.lookupUrl("https://upload.wikimedia.org/photo.jpg"))
    }

    @Test
    fun lookupUrl_strayPercentSign_throwsIllegalArgumentException() {
        assertFailsWith<IllegalArgumentException> {
            WikipediaPhotos.lookupUrl("https://en.wikipedia.org/wiki/100%")
        }
    }

    @Test
    fun parsePhotoUrl_withThumbnail_returnsItsSource() {
        val response =
            """
            {"batchcomplete":true,"query":{"pages":[{"pageid":1,"ns":0,"title":"Tower Bridge",
            "thumbnail":{"source":"https://upload.wikimedia.org/bridge.jpg","width":960,
            "height":1280}}]}}
            """
        assertEquals(
            "https://upload.wikimedia.org/bridge.jpg",
            WikipediaPhotos.parsePhotoUrl(response),
        )
    }

    @Test
    fun parsePhotoUrl_withoutThumbnail_returnsNull() {
        val response =
            """{"batchcomplete":true,"query":{"pages":[{"pageid":1,"ns":0,"title":"London"}]}}"""
        assertNull(WikipediaPhotos.parsePhotoUrl(response))
    }

    @Test
    fun parsePhotoUrl_missingArticle_returnsNull() {
        val response =
            """{"batchcomplete":true,"query":{"pages":[{"ns":0,"title":"Nope","missing":true}]}}"""
        assertNull(WikipediaPhotos.parsePhotoUrl(response))
    }

    @Test
    fun parsePhotoUrl_answerThatIsNotJson_throwsIllegalArgumentException() {
        assertFailsWith<IllegalArgumentException> {
            WikipediaPhotos.parsePhotoUrl("<html>Sign in to the network</html>")
        }
    }

    @Test
    fun openConnection_hasConnectAndReadTimeouts() {
        val connection =
            WikipediaPhotos.openConnection("https://en.wikipedia.org/w/api.php?action=query")

        assertTrue(connection.connectTimeout > 0)
        assertTrue(connection.readTimeout > 0)
    }
}

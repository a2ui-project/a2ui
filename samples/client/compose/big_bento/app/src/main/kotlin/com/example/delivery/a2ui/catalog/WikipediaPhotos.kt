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

import com.example.delivery.UserAgent
import java.io.File
import java.io.FileNotFoundException
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLDecoder
import java.net.URLEncoder
import java.util.concurrent.ConcurrentHashMap
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.MapSerializer
import kotlinx.serialization.builtins.serializer
import kotlinx.serialization.json.Json

/**
 * Finds the lead photos of Wikipedia articles, which the agent refers to instead of image URLs, so
 * that its images match their subjects. Wikipedia only returns freely licensed lead photos.
 */
internal object WikipediaPhotos {
    @Volatile private var lookups = PhotoLookups(file = null)

    /**
     * Keeps the photos that [find] finds in [file], and starts from the ones that it has.
     *
     * So a photo that was shown once shows again without a network: its lookup is in the file, and
     * the image is in the disk cache of the image loader, under the URL that the lookup returned.
     */
    fun keepIn(file: File) {
        lookups = PhotoLookups(file)
    }

    /**
     * Returns the URL of the lead photo of the Wikipedia article at [url], such as
     * `https://en.wikipedia.org/wiki/Tower_Bridge` (or a bare article title such as
     * `Tower Bridge`), or [url] itself if it's another URL.
     *
     * @throws IOException if the article has no photo, or if the lookup fails
     * @throws IllegalArgumentException if [url] has a stray percent sign, or if the answer to the
     *   lookup isn't JSON
     */
    suspend fun find(url: String): String {
        val lookupUrl = lookupUrl(url) ?: return url
        val lookups = lookups
        lookups[url]?.let { return it }
        return withContext(Dispatchers.IO) {
            val photoUrl =
                parsePhotoUrl(fetch(lookupUrl))
                    ?: throw FileNotFoundException("No photo in the article $url")
            lookups[url] = photoUrl
            photoUrl
        }
    }

    /**
     * Forgets the photo of the article at [url], so that the next [find] looks it up again. Call
     * it when the photo fails to load: the article may have another photo by now.
     */
    fun forget(url: String) = lookups.remove(url)

    /**
     * Returns the URL of the Wikipedia API request that looks up the lead photo of the article at
     * [url], or null if [url] is a non-Wikipedia URL.
     */
    internal fun lookupUrl(url: String): String? {
        val normalized =
            if (!url.contains("://") && url.isNotBlank()) {
                "https://en.wikipedia.org/wiki/${url.trim().replace(' ', '_')}"
            } else {
                url
            }
        val (host, title) = ArticleUrl.find(normalized)?.destructured ?: return null
        val encodedTitle = URLEncoder.encode(URLDecoder.decode(title, "UTF-8"), "UTF-8")
        return "https://$host/w/api.php?action=query&format=json&formatversion=2&redirects=1" +
            "&prop=pageimages&piprop=thumbnail&pithumbsize=$PhotoWidth&titles=$encodedTitle"
    }

    /** Returns the photo URL in a response to a [lookupUrl] request, or null if there's none. */
    internal fun parsePhotoUrl(response: String): String? =
        LookupJson.decodeFromString<LookupResponse>(response)
            .query
            ?.pages
            ?.firstOrNull()
            ?.thumbnail
            ?.source

    private fun fetch(url: String): String {
        val connection = openConnection(url)
        return try {
            connection.inputStream.bufferedReader().use { it.readText() }
        } finally {
            connection.disconnect()
        }
    }

    /** Opens the connection for a request to [url], which gives up after [TimeoutMillis]. */
    internal fun openConnection(url: String): HttpURLConnection {
        val connection = URL(url).openConnection() as HttpURLConnection
        connection.connectTimeout = TimeoutMillis
        connection.readTimeout = TimeoutMillis
        connection.setRequestProperty("User-Agent", UserAgent)
        return connection
    }

    /** Matches the host and the title in a Wikipedia article URL. */
    private val ArticleUrl = Regex("""^https://([a-z-]+\.wikipedia\.org)/wiki/([^#?]+)""")

    /** The width of the photos, in pixels, which fills a surface on a phone screen. */
    private const val PhotoWidth = 960

    /** How long a lookup waits for the connection, and for the answer, in milliseconds. */
    private const val TimeoutMillis = 15_000
}

/**
 * The photos that were found, by the URL of their article: in memory and, with a [file], on the
 * device too, as a JSON object.
 */
internal class PhotoLookups(private val file: File?) {
    private val photoUrls = ConcurrentHashMap(load())

    operator fun get(articleUrl: String): String? = photoUrls[articleUrl]

    operator fun set(articleUrl: String, photoUrl: String) {
        if (photoUrls.put(articleUrl, photoUrl) != photoUrl) save()
    }

    fun remove(articleUrl: String) {
        if (photoUrls.remove(articleUrl) != null) save()
    }

    private fun load(): Map<String, String> =
        try {
            file?.takeIf { it.isFile }?.let { LookupJson.decodeFromString(Lookups, it.readText()) }
        } catch (e: IOException) {
            null
        } catch (e: IllegalArgumentException) {
            null // Not the JSON that this class writes.
        }
            .orEmpty()

    @Synchronized
    private fun save() {
        val file = file ?: return
        try {
            file.parentFile?.mkdirs()
            // Written beside the file, which the new file then replaces: if the app is re-run in
            // the middle of this, the file still has the lookups that it had.
            val newFile = File(file.path + NewFileSuffix)
            newFile.writeText(LookupJson.encodeToString(Lookups, photoUrls.toSortedMap()))
            if (!newFile.renameTo(file)) newFile.delete()
        } catch (e: IOException) {
            // The photos are still in memory.
        }
    }

    private companion object {
        val Lookups = MapSerializer(String.serializer(), String.serializer())
        const val NewFileSuffix = ".new"
    }
}

private val LookupJson = Json { ignoreUnknownKeys = true }

@Serializable private class LookupResponse(val query: Query? = null)

@Serializable private class Query(val pages: List<Page> = emptyList())

@Serializable private class Page(val thumbnail: Thumbnail? = null)

@Serializable private class Thumbnail(val source: String)

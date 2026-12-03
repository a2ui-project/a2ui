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

import android.app.Application
import coil3.ImageLoader
import coil3.PlatformContext
import coil3.SingletonImageLoader
import coil3.intercept.Interceptor
import coil3.network.httpHeaders
import coil3.request.ImageResult
import com.example.delivery.a2ui.catalog.WikipediaPhotos
import java.io.File

/**
 * Sets up the image loader that renders the images in agent UIs, and keeps the photos that were
 * found for them on the device.
 */
class DeliveryApplication : Application(), SingletonImageLoader.Factory {
    override fun onCreate() {
        super.onCreate()
        // With the image loader's disk cache, a photo that was shown once shows without a network.
        WikipediaPhotos.keepIn(File(filesDir, PhotoLookupsFileName))
    }

    override fun newImageLoader(context: PlatformContext): ImageLoader =
        ImageLoader.Builder(context).components { add(UserAgentInterceptor) }.build()
}

/**
 * Identifies the app in image requests. Some image hosts, such as Wikimedia Commons, reject
 * requests with a generic user agent, such as the default of OkHttp.
 */
private object UserAgentInterceptor : Interceptor {
    override suspend fun intercept(chain: Interceptor.Chain): ImageResult {
        val request = chain.request
        val headers = request.httpHeaders.newBuilder().set("User-Agent", UserAgent).build()
        return chain.withRequest(request.newBuilder().httpHeaders(headers).build()).proceed()
    }
}

/** The file in the app's files with the photos that were found for Wikipedia articles. */
private const val PhotoLookupsFileName = "wikipedia_photos.json"

/** Identifies the app in HTTP requests, as Wikimedia asks API clients to. */
internal const val UserAgent = "DeliveryDemo/1.0 (Jetpack Compose A2UI demo app)"

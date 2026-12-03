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

package com.example.delivery.chat

import android.content.Context
import androidx.core.content.edit

/**
 * Stores the Gemini API key on the device.
 *
 * The key is stored in plain text, which is fine for a demo. Production apps shouldn't store API
 * keys on devices, and should call Gemini through a backend instead.
 */
class ApiKeyStore(context: Context) {
    private val preferences = context.getSharedPreferences("settings", Context.MODE_PRIVATE)

    var apiKey: String
        get() = preferences.getString(ApiKeyPreference, null).orEmpty()
        set(value) = preferences.edit { putString(ApiKeyPreference, value) }

    /**
     * Whether requests to Gemini ask for [PriorityServiceTier] (`"service_tier": "priority"`). It
     * is off until the user turns it on.
     */
    var usePriorityTier: Boolean
        get() = preferences.getBoolean(PriorityTierPreference, false)
        set(value) = preferences.edit { putBoolean(PriorityTierPreference, value) }

    /** The `service_tier` value to send on Gemini requests, or null to omit the field. */
    val serviceTier: String?
        get() = PriorityServiceTier.takeIf { usePriorityTier }
}

private const val ApiKeyPreference = "gemini_api_key"
private const val PriorityTierPreference = "gemini_priority_tier"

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

import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import kotlin.math.pow
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.flowOn
import kotlinx.coroutines.flow.mapNotNull
import kotlinx.coroutines.flow.retryWhen
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonPrimitive

/**
 * An AI agent, backed by the Gemini Interactions API, that replies to messages with text that
 * contains A2UI messages.
 *
 * Gemini keeps the conversation history on the server: each request refers to the previous
 * interaction by its ID.
 *
 * @param systemInstruction tells the model how to reply
 * @param apiKey returns the Gemini API key
 * @param model the Gemini model that replies
 * @param transport sends the HTTP requests
 * @param serviceTier returns the Gemini `service_tier` (such as [PriorityServiceTier]), or null for
 *   the server's default standard tier
 */
class GeminiAgent(
    val systemInstruction: String,
    private val apiKey: () -> String,
    private val model: String = DefaultModel,
    private val transport: GeminiTransport = HttpUrlConnectionTransport,
    private val serviceTier: () -> String? = { null },
) {

    /**
     * The ID of the conversation with the agent: the ID of the last interaction, which the next
     * message continues. It's null before the first message.
     */
    var conversationId: String? = null

    /**
     * Sends [message] to the agent and streams its reply in chunks of text.
     *
     * The flow fails with an [IOException] if the agent can't be reached.
     */
    fun streamReply(message: String): Flow<String> =
        flow {
                val request =
                    InteractionRequest(
                        model = model,
                        input = message,
                        // The server keeps the history of the conversation, but not the instruction.
                        systemInstruction = systemInstruction,
                        previousInteractionId = conversationId,
                        stream = true,
                        serviceTier = serviceTier(),
                    )
                var newConversationId: String? = null
                var hasEmittedText = false
                try {
                    transport
                        .streamEvents(
                            url = InteractionsUrl,
                            apiKey = apiKey(),
                            body =
                                GeminiJson.encodeToString(
                                    InteractionRequest.serializer(),
                                    request,
                                ),
                        )
                        .mapNotNull(::parseEvent)
                        .collect { event ->
                            event.interaction?.id?.let { id ->
                                newConversationId = id
                                if (hasEmittedText) conversationId = id
                            }
                            event.error?.let { error ->
                                throw GeminiApiException(
                                    message = error.message ?: "Gemini request failed",
                                    isTransientStreamError = error.isRetryable(),
                                )
                            }
                            if (event.delta?.type == "text") {
                                event.delta.text?.let { text ->
                                    if (!hasEmittedText) {
                                        hasEmittedText = true
                                        newConversationId?.let { conversationId = it }
                                    }
                                    emit(text)
                                }
                            }
                        }
                    newConversationId?.let { conversationId = it }
                } catch (e: GeminiApiException) {
                    // Once text has reached the caller, retrying would repeat the start of the reply.
                    if (hasEmittedText && e.isRetryable) {
                        throw GeminiApiException(e.message ?: "Gemini request failed")
                    }
                    throw e
                }
            }
            .retryWhen { cause, attempt ->
                val shouldRetry =
                    cause is GeminiApiException && cause.isRetryable && attempt < MaxRetries
                if (shouldRetry) delay(InitialRetryDelay * 2.0.pow(attempt.toInt()))
                shouldRetry
            }

    /** Starts a new conversation, in which the agent doesn't remember previous messages. */
    fun resetConversation() {
        conversationId = null
    }
}

/** Sends requests to the Gemini API. */
fun interface GeminiTransport {
    /**
     * Posts [body] to [url] and emits the lines of the streamed response.
     *
     * The flow fails with a [GeminiApiException] if the server responds with an HTTP error.
     */
    fun streamEvents(url: String, apiKey: String, body: String): Flow<String>
}

/** An error returned by the Gemini API. */
class GeminiApiException(
    message: String,
    val httpStatus: Int? = null,
    private val isTransientStreamError: Boolean = false,
) : IOException(message) {
    /** Whether the request can succeed later, for example once the model is less busy. */
    val isRetryable: Boolean
        get() =
            isTransientStreamError ||
                httpStatus == 408 ||
                httpStatus == 429 ||
                (httpStatus ?: 0) >= 500
}

/** The Priority inference `service_tier`, which routes requests to non-sheddable capacity. */
const val PriorityServiceTier = "priority"

private const val DefaultModel = "gemini-3.5-flash-lite"
private const val InteractionsUrl = "https://generativelanguage.googleapis.com/v1beta/interactions"
private const val MaxRetries = 3
private val InitialRetryDelay = 1.seconds

private val GeminiJson = Json { ignoreUnknownKeys = true }

@Serializable
private class InteractionRequest(
    val model: String,
    val input: String,
    @SerialName("system_instruction") val systemInstruction: String,
    @SerialName("previous_interaction_id") val previousInteractionId: String? = null,
    val stream: Boolean,
    @SerialName("service_tier") val serviceTier: String? = null,
)

/**
 * A server-sent event of a streamed interaction, with only the fields that the app needs:
 * `interaction.created` events have the [interaction] ID, `step.delta` events have a [delta] of
 * text or thoughts, and `error` events have an [error].
 */
@Serializable
private class InteractionEvent(
    val interaction: Interaction? = null,
    val delta: Delta? = null,
    val error: ApiError? = null,
)

@Serializable private class Interaction(val id: String? = null)

@Serializable private class Delta(val type: String? = null, val text: String? = null)

@Serializable
private class ApiError(
    val code: JsonPrimitive? = null,
    val status: String? = null,
    val message: String? = null,
) {
    fun isRetryable(): Boolean {
        val rawCode = code?.content?.lowercase()
        val rawStatus = status?.lowercase()
        val text = message?.lowercase().orEmpty()
        return rawCode in RetryableErrorCodes ||
            rawStatus in RetryableErrorCodes ||
            RetryableErrorPhrases.any { it in text }
    }
}

private val RetryableErrorCodes =
    setOf(
        "408",
        "500",
        "502",
        "503",
        "504",
        "unavailable",
        "internal",
        "overloaded",
        "deadline_exceeded",
    )

private val RetryableErrorPhrases =
    listOf("high demand", "overloaded", "temporarily unavailable", "try again later")

@Serializable private class ErrorResponse(val error: ApiError? = null)

/** Parses a line of a server-sent event stream, such as `data: {"delta": ...}`. */
private fun parseEvent(line: String): InteractionEvent? {
    if (!line.startsWith("data:")) return null
    return try {
        GeminiJson.decodeFromString(InteractionEvent.serializer(), line.removePrefix("data:"))
    } catch (e: IllegalArgumentException) {
        null // Skips events that aren't JSON objects.
    }
}

/** A [GeminiTransport] that uses [HttpURLConnection]. */
internal object HttpUrlConnectionTransport : GeminiTransport {
    override fun streamEvents(url: String, apiKey: String, body: String): Flow<String> = flow {
        val connection = URL(url).openConnection() as HttpURLConnection
        try {
            connection.requestMethod = "POST"
            connection.connectTimeout = 30_000 // milliseconds
            connection.readTimeout = 60_000
            connection.doOutput = true
            connection.setRequestProperty("Content-Type", "application/json")
            connection.setRequestProperty("x-goog-api-key", apiKey)
            connection.outputStream.use { it.write(body.toByteArray()) }

            val status = connection.responseCode
            if (status !in 200..299) {
                val error = connection.errorStream?.bufferedReader()?.use { it.readText() }
                throw GeminiApiException(errorMessage(error) ?: "HTTP error $status", status)
            }
            connection.inputStream.bufferedReader().useLines { lines ->
                lines.forEach { emit(it) }
            }
        } finally {
            connection.disconnect()
        }
    }
        .flowOn(Dispatchers.IO)

    private fun errorMessage(responseBody: String?): String? =
        try {
            responseBody
                ?.let { GeminiJson.decodeFromString(ErrorResponse.serializer(), it) }
                ?.error
                ?.message
        } catch (e: IllegalArgumentException) {
            null
        }
}

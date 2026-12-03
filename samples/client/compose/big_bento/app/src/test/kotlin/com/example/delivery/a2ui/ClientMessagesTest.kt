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

package com.example.delivery.a2ui

import androidx.a2ui.model.protocol.A2uiClientDataModel
import androidx.a2ui.model.protocol.A2uiClientErrorMessage
import androidx.a2ui.model.protocol.A2uiClientEventMessage
import com.google.common.truth.Truth.assertThat
import kotlinx.serialization.json.Json
import org.junit.Test
import org.junit.runner.RunWith
import org.junit.runners.JUnit4

@RunWith(JUnit4::class)
class ClientMessagesTest {

    @Test
    fun toAgentInput_action_encodesActionAndDataModel() {
        val action =
            A2uiClientEventMessage(
                type = "book",
                surfaceId = "trip",
                componentId = "book-button",
                timestamp = 0,
                context = mapOf("guests" to 2, "dates" to listOf("2026-10-03", "2026-10-04")),
                clientDataModel = A2uiClientDataModel(mapOf("trip" to mapOf("guests" to 2))),
            )

        val lines = action.toAgentInput().lines().map(Json::parseToJsonElement)

        assertThat(lines)
            .containsExactly(
                Json.parseToJsonElement(
                    """
                    {
                      "version": "v0.9",
                      "action": {
                        "name": "book",
                        "surfaceId": "trip",
                        "sourceComponentId": "book-button",
                        "timestamp": "1970-01-01T00:00:00Z",
                        "context": {"guests": 2, "dates": ["2026-10-03", "2026-10-04"]}
                      }
                    }
                    """
                ),
                Json.parseToJsonElement(
                    """{"a2uiClientDataModel": {"v0.9": {"surfaces": {"trip": {"guests": 2}}}}}"""
                ),
            )
            .inOrder()
    }

    @Test
    fun toAgentInput_error_encodesErrorWithDetails() {
        val error =
            A2uiClientErrorMessage(
                code = "VALIDATION_FAILED",
                surfaceId = "trip",
                message = "Unknown component type",
                context = mapOf("path" to "/components/1"),
            )

        val json = Json.parseToJsonElement(error.toAgentInput())

        assertThat(json)
            .isEqualTo(
                Json.parseToJsonElement(
                    """
                    {
                      "version": "v0.9",
                      "error": {
                        "code": "VALIDATION_FAILED",
                        "surfaceId": "trip",
                        "message": "Unknown component type",
                        "path": "/components/1"
                      }
                    }
                    """
                )
            )
    }

    @Test
    fun repairTarget_errorInComponentProperty_isComponent() {
        val error =
            A2uiClientErrorMessage(
                code = "VALIDATION_FAILED",
                surfaceId = "trip",
                message = "Expected a string",
                context = mapOf("path" to "/components/header/text"),
            )

        assertThat(error.repairTarget).isEqualTo("trip/components/header")
    }

    @Test
    fun repairTarget_errorOutsideComponents_isSurface() {
        val error =
            A2uiClientErrorMessage(
                code = "VALIDATION_FAILED",
                surfaceId = "trip",
                message = "Malformed JSON message",
                context = mapOf("path" to "/"),
            )

        assertThat(error.repairTarget).isEqualTo("trip")
    }

    @Test
    fun repairTarget_errorWithoutPath_isSurface() {
        val error =
            A2uiClientErrorMessage(
                code = "RUNTIME_ERROR",
                surfaceId = "trip",
                message = "Function 'shout' not found in catalog.",
            )

        assertThat(error.repairTarget).isEqualTo("trip")
    }
}

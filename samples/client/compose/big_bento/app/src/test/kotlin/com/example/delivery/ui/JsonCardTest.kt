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

package com.example.delivery.ui

import com.google.common.truth.Truth.assertThat
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import org.junit.Test
import org.junit.runner.RunWith
import org.junit.runners.JUnit4

@RunWith(JUnit4::class)
class JsonCardTest {

    @Test
    fun prettyPrintJson_validJson_formatsItLikeKotlinxSerialization() {
        val json =
            """
            {"version": "v0.9", "updateComponents": {"surfaceId": "order", "components": [
              {"id": "root", "component": "Text", "text": "Say \"coo\": [a, b] {c} \\"},
              {"id": "pay", "component": "Button", "weight": 1.5, "checks": [], "visible": true,
                "action": {"event": {"name": "pay", "context": {}}}, "accessibility": null}
            ]}}
            """

        val prettyJson = Json { prettyPrint = true }
        assertThat(prettyPrintJson(json))
            .isEqualTo(
                prettyJson.encodeToString(JsonElement.serializer(), Json.parseToJsonElement(json))
            )
    }

    @Test
    fun prettyPrintJson_missingClosingBrace_formatsTheRestToo() {
        val json =
            """
            {"version": "v0.9", "updateComponents": {"surfaceId": "order", "components": [
              {"id": "root", "component": "Button", "child": "label",
                "action": {"event": {"name": "pay"}},
              {"id": "label", "component": "Text", "text": "Pay"}
            ]}},
            {"version": "v0.9", "updateDataModel": {"surfaceId": "order", "path": "/", "value": {}}}]
            """

        assertThat(prettyPrintJson(json))
            .isEqualTo(
                """
                {
                    "version": "v0.9",
                    "updateComponents": {
                        "surfaceId": "order",
                        "components": [
                            {
                                "id": "root",
                                "component": "Button",
                                "child": "label",
                                "action": {
                                    "event": {
                                        "name": "pay"
                                    }
                                },
                                {
                                    "id": "label",
                                    "component": "Text",
                                    "text": "Pay"
                                }
                            ]
                        }
                    },
                    {
                        "version": "v0.9",
                        "updateDataModel": {
                            "surfaceId": "order",
                            "path": "/",
                            "value": {}
                        }
                    }
                ]
                """
                    .trimIndent()
            )
    }

    @Test
    fun prettyPrintJson_cutOffMessage_formatsItUpToTheEnd() {
        val json = """{"version": "v0.9", "deleteSurface": {"surfaceId": "or"""

        assertThat(prettyPrintJson(json))
            .isEqualTo(
                """
                {
                    "version": "v0.9",
                    "deleteSurface": {
                        "surfaceId": "or
                """
                    .trimIndent()
            )
    }

    @Test
    fun prettyPrintJson_valuesSeparatedOnlyByWhitespace_keepsThemApart() {
        assertThat(prettyPrintJson("""["a"  "b", 1 2]"""))
            .isEqualTo("[\n    \"a\" \"b\",\n    1 2\n]")
    }
}

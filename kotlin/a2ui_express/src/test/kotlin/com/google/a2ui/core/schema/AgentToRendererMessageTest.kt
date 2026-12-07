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

package com.google.a2ui.core.schema

import com.google.a2ui.agent.inferenceformats.express.ExpressFormat
import com.google.a2ui.agent.utils.validatePayload
import com.google.a2ui.core.basiccatalog.BasicCatalog
import com.google.a2ui.core.catalog.Catalog
import com.google.a2ui.core.common.ProtocolVersion
import com.google.a2ui.core.common.jsonValuesEqual
import com.google.a2ui.core.exceptions.A2uiCatalogError
import com.google.a2ui.core.exceptions.A2uiValidationError
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject

class AgentToRendererMessageTest {

  @Test
  fun agentFunctionResponseMessageMatchesCommonTypesSchema() {
    val okJson =
      Json.parseToJsonElement(
          """{"version":"1.0","agentFunctionResponse":{"functionCallId":"c1","value":{"ok":true}}}"""
        )
        .jsonObject
    val okMsg = AgentToRendererMessage.fromJsonObject(okJson) as AgentFunctionResponseMessage
    assertEquals("c1", okMsg.response.functionCallId)
    assertTrue(jsonValuesEqual(okJson, okMsg.toJsonObject()))

    val errMsg =
      AgentFunctionResponseMessage(
        response = FunctionResponse.failure("c2", "TIMEOUT", "Timed out")
      )
    val roundTripped =
      AgentToRendererMessage.fromJsonObject(errMsg.toJsonObject()) as AgentFunctionResponseMessage
    assertEquals(errMsg, roundTripped)
  }

  @Test
  fun catalogFromJsonFailsClosedWithoutProtocolVersionAndAcceptsExplicitExpectedVersion() {
    val schema =
      Json.parseToJsonElement(
          """
          {
            "catalogId": "https://example.com/slider-v1",
            "components": {
              "Slider": {
                "type": "object",
                "description": "Opacity slider (0.8 to 0.95)",
                "properties": {
                  "component": {"const": "Slider"},
                  "opacity": {"type": "number", "minimum": 0.8, "maximum": 0.95}
                }
              }
            }
          }
          """
            .trimIndent()
        )
        .jsonObject
    assertFailsWith<A2uiCatalogError> { Catalog.fromJson(schema) }
    val catalog = Catalog.fromJson(schema, expectedVersion = ProtocolVersion.V1_0)
    assertEquals(ProtocolVersion.V1_0, catalog.protocolVersion)
  }

  @Test
  fun stringJsonOverloadsRoundTripWithoutExposedJsonTypes() {
    val catalogJson =
      """
      {
        "catalogId": "https://example.com/string-api-v1",
        "protocolVersion": "1.0",
        "components": {
          "Note": {
            "type": "object",
            "properties": {
              "component": {"const": "Note"},
              "text": {"type": "string"}
            },
            "required": ["component", "text"]
          }
        }
      }
      """
        .trimIndent()
    val catalog = Catalog.fromJsonString(catalogJson)
    assertEquals("https://example.com/string-api-v1", catalog.id)
    assertEquals(catalog.id, Catalog.fromJsonString(catalog.toJsonString()).id)

    val parser = ExpressFormat(listOf(catalog)).createParser()
    val compiled = parser.compile("""root = Note("hello")""")
    val singleJson = compiled.single().toJsonString()
    val parsedSingle = AgentToRendererMessage.fromJsonString(singleJson)
    assertEquals(compiled.single(), parsedSingle)

    val listJson = AgentToRendererMessage.listToJsonString(compiled)
    val parsedList = AgentToRendererMessage.listFromJsonString(listJson)
    assertEquals(compiled, parsedList)

    assertFailsWith<A2uiCatalogError> { Catalog.fromJsonString("not json") }
    assertFailsWith<A2uiValidationError> { AgentToRendererMessage.fromJsonString("[]") }
    assertFailsWith<A2uiValidationError> { AgentToRendererMessage.listFromJsonString("{}") }
  }

  @Test
  fun bundledBasicCatalogV1LoadsAndCompilesExpress() {
    val basic = BasicCatalog.v1()
    assertEquals(ProtocolVersion.V1_0, basic.protocolVersion)
    assertEquals(18, basic.components.size)
    assertEquals(14, basic.functions.size)
    assertTrue("Text" in basic.components)
    assertTrue("formatString" in basic.functions)

    val format = ExpressFormat(listOf(basic))
    val messages = format.createParser().compile("""root = Text("Hello from BasicCatalog")""")
    validatePayload(listOf(basic), messages)
  }

  @Test
  fun nestedFunctionCallDepthBeyondFiveIsAllowedAndCallerBoundaryIsEnforced() {
    val catalogJson =
      """
      {
        "catalogId": "https://example.com/rpc-rules-v1",
        "protocolVersion": "1.0",
        "components": {
          "Text": {
            "type": "object",
            "properties": {
              "component": {"const": "Text"},
              "text": {"${'$'}ref": "common_types.json#/${'$'}defs/DynamicString"}
            },
            "required": ["component", "text"]
          }
        },
        "functions": {
          "wrap": {
            "type": "object",
            "returnType": "string",
            "allowedCallers": "rendererOrAgent",
            "properties": {
              "@call": {"const": "wrap"},
              "args": {
                "type": "object",
                "properties": {"v": {"${'$'}ref": "common_types.json#/${'$'}defs/DynamicString"}},
                "required": ["v"]
              }
            }
          },
          "rendererSecret": {
            "type": "object",
            "returnType": "string",
            "allowedCallers": "rendererOnly",
            "properties": {
              "@call": {"const": "rendererSecret"},
              "args": {"type": "object", "additionalProperties": false}
            }
          },
          "agentOnlyFn": {
            "type": "object",
            "returnType": "string",
            "allowedCallers": "agentOnly",
            "properties": {
              "@call": {"const": "agentOnlyFn"},
              "args": {"type": "object", "additionalProperties": false}
            }
          }
        }
      }
      """
        .trimIndent()
    val catalog = Catalog.fromJsonString(catalogJson)
    val parser = ExpressFormat(listOf(catalog)).createParser()

    // 6 nested calls are allowed now that the depth-5 limit is removed (#4296).
    val deepMessages = parser.compile("""root = Text(wrap(wrap(wrap(wrap(wrap(wrap("ok")))))))""")
    validatePayload(listOf(catalog), deepMessages)

    // Nested agentOnly call inside callRendererFunction is allowed (#4336).
    val nestedAgentCall = parser.compile("""wrap(agentOnlyFn())""")
    validatePayload(listOf(catalog), nestedAgentCall)

    // Nested rendererOnly call inside callRendererFunction is rejected (#4336).
    val nestedRendererCall = parser.compile("""wrap(rendererSecret())""")
    val err =
      assertFailsWith<A2uiValidationError> { validatePayload(listOf(catalog), nestedRendererCall) }
    assertTrue("rendererOnly" in err.message)
  }
}

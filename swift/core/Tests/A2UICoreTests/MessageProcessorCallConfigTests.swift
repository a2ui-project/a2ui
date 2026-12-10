// Copyright 2024 Google LLC
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     https://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import A2UICore
import JSONSchema
import OrderedJSON
import Testing

/// Tests for the `validationConfig` a processing call passes, and for
/// `MessageProcessor.catalogs`.
@MainActor
struct MessageProcessorCallConfigTests {

  // MARK: - Setup

  /// A v0.9.1 payload that creates `surfaceID` with a root and an orphan component.
  private func orphanPayload(surfaceID: String) throws -> JSONValue {
    try JSONValue.parse(
      """
      [
        {
          "version": "v0.9.1",
          "createSurface": { "surfaceId": "\(surfaceID)", "catalogId": "default" }
        },
        {
          "version": "v0.9.1",
          "updateComponents": {
            "surfaceId": "\(surfaceID)",
            "components": [
              { "id": "root", "component": "text", "text": "Root" },
              { "id": "orphan", "component": "text", "text": "Orphan" }
            ]
          }
        }
      ]
      """
    )
  }

  /// A v1.0 payload that creates `surfaceID` with a theme its catalog does not declare.
  private func undeclaredThemePayload(surfaceID: String) throws -> JSONValue {
    try JSONValue.parse(
      """
      {
        "version": "1.0",
        "createSurface": {
          "surfaceId": "\(surfaceID)",
          "catalogId": "cat-v10",
          "theme": { "primaryColor": "#FF00AA" }
        }
      }
      """
    )
  }

  private func makeV10Catalog() throws -> AnyCatalog {
    Catalog(
      id: "cat-v10",
      protocolVersion: .v10,
      components: [
        AnyComponentAPI(name: "Text", schema: try Schema(instance: "{\"type\": \"object\"}"))
      ]
    )
  }

  // MARK: - Per-call validationConfig

  @Test func callConfigRelaxesStrictProcessorForThatCallOnly() throws {
    let processor = MessageProcessor(
      catalogs: [try makeMessageProcessorTestCatalog()],
      validationConfig: .strict
    )

    try processor.processMessages(
      try orphanPayload(surfaceID: "relaxed_call"),
      validationConfig: ValidationConfig(allowOrphanComponents: true)
    )
    #expect(processor.surfaceGroupModel["relaxed_call"]?.componentsModel.components.count == 2)

    let error = try #require(throws: A2UIIntegrityError.self) {
      try processor.processMessages(try orphanPayload(surfaceID: "strict_call"))
    }
    #expect(error.message.contains("is not reachable from"))
    #expect(processor.surfaceGroupModel["strict_call"]?.componentsModel.components.isEmpty ?? true)
  }

  @Test func callConfigTightensRelaxedProcessorForThatCallOnly() throws {
    let processor = MessageProcessor(catalogs: [try makeV10Catalog()])

    let error = try #require(throws: A2UIValidationError.self) {
      try processor.processMessages(
        try undeclaredThemePayload(surfaceID: "strict_call"),
        validationConfig: .strict
      )
    }
    #expect(error.message.contains("unrecognized property 'theme'"))
    #expect(processor.surfaceGroupModel["strict_call"] == nil)

    try processor.processMessages(try undeclaredThemePayload(surfaceID: "relaxed_call"))
    let surface = try #require(processor.surfaceGroupModel["relaxed_call"])
    #expect(surface.theme == nil)
    #expect(processor.validationConfig == .relaxed)
  }

  @Test func callConfigLeavesOutRulesAsStrict() throws {
    let processor = MessageProcessor(catalogs: [try makeMessageProcessorTestCatalog()])
    let payload = try JSONValue.parse(
      """
      [
        {
          "version": "v0.9.1",
          "createSurface": { "surfaceId": "s1", "catalogId": "default" }
        },
        {
          "version": "v0.9.1",
          "updateComponents": {
            "surfaceId": "s1",
            "components": [{ "id": "not_root", "component": "text", "text": "Hi" }]
          }
        }
      ]
      """
    )

    let error = try #require(throws: A2UIIntegrityError.self) {
      try processor.processMessages(
        payload,
        validationConfig: ValidationConfig(allowOrphanComponents: true)
      )
    }
    #expect(error.message.contains("Missing root component"))
    #expect(processor.surfaceGroupModel["s1"]?.componentsModel.components.isEmpty ?? true)
  }

  @Test func processMessageReportsErrorUnderCallConfig() throws {
    let handler = TestProcessorActionHandler()
    let processor = MessageProcessor(catalogs: [try makeV10Catalog()], actionHandler: handler)
    let message = AgentToRendererMessage.createSurface(
      CreateSurfaceMessage(
        surfaceID: "s1",
        catalogID: "cat-v10",
        theme: ["primaryColor": .string("#FF00AA")],
        version: .v10
      )
    )

    processor.process(message: message, validationConfig: .strict)
    #expect(processor.surfaceGroupModel["s1"] == nil)
    #expect(handler.capturedErrors.count == 1)

    processor.process(message: message)
    #expect(processor.surfaceGroupModel["s1"] != nil)
    #expect(handler.capturedErrors.count == 1)
  }

  @Test func processPayloadAppliesCallConfig() throws {
    let handler = TestProcessorActionHandler()
    let processor = MessageProcessor(catalogs: [try makeV10Catalog()], actionHandler: handler)

    processor.process(
      payload: try undeclaredThemePayload(surfaceID: "s1"),
      validationConfig: .strict
    )
    #expect(processor.surfaceGroupModel["s1"] == nil)
    #expect(handler.capturedErrors.count == 1)
  }

  @Test func processMessagesListAppliesCallConfig() throws {
    let handler = TestProcessorActionHandler()
    let processor = MessageProcessor(catalogs: [try makeV10Catalog()], actionHandler: handler)
    let message = AgentToRendererMessage.createSurface(
      CreateSurfaceMessage(
        surfaceID: "s1",
        catalogID: "cat-v10",
        theme: ["primaryColor": .string("#FF00AA")],
        version: .v10
      )
    )

    processor.process(messages: [message], validationConfig: .strict)
    #expect(processor.surfaceGroupModel["s1"] == nil)
    #expect(handler.capturedErrors.count == 1)

    processor.process(messages: [message])
    #expect(processor.surfaceGroupModel["s1"] != nil)
    #expect(handler.capturedErrors.count == 1)
  }

  @Test func unknownComponentTypeUsesPerCallPayloadValidatorCache() throws {
    let processor = MessageProcessor(
      catalogs: [try makeV10Catalog()],
      validationConfig: .strict
    )
    func makePayload(surfaceID: String) throws -> JSONValue {
      try JSONValue.parse(
        """
        [
          {
            "version": "v1.0",
            "createSurface": { "surfaceId": "\(surfaceID)", "catalogId": "cat-v10" }
          },
          {
            "version": "v1.0",
            "updateComponents": {
              "surfaceId": "\(surfaceID)",
              "components": [{ "id": "root", "component": "CustomBanner" }]
            }
          }
        ]
        """
      )
    }

    #expect(throws: A2UIValidationError.self) {
      try processor.processMessages(try makePayload(surfaceID: "s1"), validationConfig: .strict)
    }

    try processor.processMessages(
      try makePayload(surfaceID: "s2"),
      validationConfig: ValidationConfig(allowUnknownElements: true)
    )
    let surface = try #require(processor.surfaceGroupModel["s2"])
    #expect(surface.componentsModel.get("root")?.type == "CustomBanner")
  }

  // MARK: - catalogs

  @Test func catalogsListsInitialThenAddedCatalogsInOrder() throws {
    let processor = MessageProcessor(
      catalogs: [
        AnyCatalog(id: "first", components: []),
        AnyCatalog(id: "second", components: []),
      ]
    )
    try processor.addCatalog(AnyCatalog(id: "added", components: []))

    #expect(processor.catalogs.map(\.id) == ["first", "second", "added"])
  }

  @Test func changingReturnedCatalogsLeavesProcessorUnchanged() throws {
    let processor = MessageProcessor(catalogs: [AnyCatalog(id: "first", components: [])])

    var catalogs = processor.catalogs
    catalogs.removeAll()
    catalogs.append(AnyCatalog(id: "other", components: []))

    #expect(processor.catalogs.map(\.id) == ["first"])
  }
}

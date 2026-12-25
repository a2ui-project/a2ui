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
import A2UIJSON
import Combine
import Foundation
import JSONSchema
import OrderedJSON
import Testing

struct MessageParserTests {

  @Test func parseInvalidJSONThrows() throws {
    let parser = MessageParser()
    #expect(throws: MessageParseError.self) {
      try parser.parse(jsonString: "not valid json")
    }
  }

  @Test func decodeFromData() throws {
    let parser = MessageParser()
    let json = try #require(
      """
      {
        "version": "v0.9.1",
        "deleteSurface": {
          "surfaceId": "s1"
        }
      }
      """.data(using: .utf8)
    )
    let msg = try parser.decode(jsonData: json)
    if case .deleteSurface(let delete) = msg {
      #expect(delete.surfaceID == "s1")
    } else {
      Issue.record("Expected .deleteSurface")
    }
  }
}

@MainActor
struct MessageProcessorTests {

  // MARK: - Setup

  private let parser = MessageParser()

  private func parse(_ json: String) throws -> AgentToRendererMessage {
    try parser.parse(jsonString: json)
  }

  private func makeProcessor() throws -> (MessageProcessor, TestProcessorActionHandler) {
    let handler = TestProcessorActionHandler()
    let catalog = try makeMessageProcessorTestCatalog()
    let processor = MessageProcessor(
      catalogs: [catalog],
      actionHandler: handler
    )
    return (processor, handler)
  }

  // MARK: - Omitted ValidationConfig

  /// A v0.9.1 catalog of a `box` with one child, and a `leaf` that only a `box` may hold.
  private func makeGraphCatalog() throws -> AnyCatalog {
    let boxSchema = try Schema(
      instance: """
        {"type": "object", "properties": {"child": {"type": "string",
          "description": "REF:common_types.json#/$defs/ComponentId"}}}
        """
    )
    return Catalog(
      id: "graph",
      components: [
        AnyComponentAPI(name: "box", schema: boxSchema),
        AnyComponentAPI(name: "leaf", schema: boxSchema, allowedParents: ["box"]),
      ]
    )
  }

  private func graphPayload(_ components: String) throws -> JSONValue {
    try JSONValue.parse(
      """
      [
        {
          "version": "v0.9.1",
          "createSurface": { "surfaceId": "s1", "catalogId": "graph" }
        },
        {
          "version": "v0.9.1",
          "updateComponents": { "surfaceId": "s1", "components": [\(components)] }
        }
      ]
      """
    )
  }

  private nonisolated static let selfReference =
    #"{ "id": "root", "component": "box", "child": "root" }"#

  private nonisolated static let cycle = """
    { "id": "root", "component": "box", "child": "a" },
    { "id": "a", "component": "box", "child": "root" }
    """

  @Test(arguments: [selfReference, cycle])
  func processorWithoutConfigSkipsTopologyChecks(components: String) throws {
    let processor = MessageProcessor(catalogs: [try makeGraphCatalog()])
    try processor.processMessages(try graphPayload(components))
    let surface = try #require(processor.surfaceGroupModel["s1"])
    #expect(!surface.componentsModel.components.isEmpty)
  }

  @Test func processorWithoutConfigSkipsDepthLimit() throws {
    // Longer than the default depth limit of 50.
    let chain = (0...60)
      .map { #"{ "id": "n\#($0)", "component": "box", "child": "n\#($0 + 1)" }"# }
      .joined(separator: ",")
    let processor = MessageProcessor(catalogs: [try makeGraphCatalog()])
    try processor.processMessages(try graphPayload(chain))
    let surface = try #require(processor.surfaceGroupModel["s1"])
    #expect(!surface.componentsModel.components.isEmpty)
  }

  @Test func processorWithoutConfigAppliesCallConfigTopologyChecks() throws {
    let processor = MessageProcessor(catalogs: [try makeGraphCatalog()])
    #expect(throws: A2UIRecursionError.self) {
      try processor.processMessages(try graphPayload(Self.cycle), validationConfig: .relaxed)
    }
  }

  @Test func processorWithoutConfigRejectsDuplicateIDsAndComposition() throws {
    let duplicate = MessageProcessor(catalogs: [try makeGraphCatalog()])
    #expect(throws: A2UIIntegrityError.self) {
      try duplicate.processMessages(
        try graphPayload(
          #"{ "id": "root", "component": "box" }, { "id": "root", "component": "box" }"#
        )
      )
    }

    let composition = MessageProcessor(catalogs: [try makeGraphCatalog()])
    #expect(throws: A2UIValidationError.self) {
      try composition.processMessages(
        try graphPayload(#"{ "id": "root", "component": "leaf" }"#)
      )
    }
  }

  // MARK: - Atomic Failure & Error Continuation

  @Test func processUpdateComponentsAtomicFailure() throws {
    let (processor, handler) = try makeProcessor()
    processor.process(
      message: try parse(
        """
        {
          "version": "v0.9.1",
          "createSurface": {
            "surfaceId": "s1",
            "catalogId": "default"
          }
        }
        """))
    processor.process(
      message: try parse(
        """
        {
          "version": "v0.9.1",
          "updateComponents": {
            "surfaceId": "s1",
            "components": [
              {
                "id": "c1",
                "component": "text",
                "text": "First"
              },
              {
                "id": "c2",
                "component": "text",
                "text": 12345
              }
            ]
          }
        }
        """))
    let vm = processor.surfaceGroupModel.surfacesMap["s1"]
    let components = vm?.componentsModel.components
    #expect(components?.isEmpty == true)
    #expect(components?["c1"] == nil)
    #expect(handler.capturedErrors.count == 1)
  }

  @Test func processMessagesDispatchesErrorsAndContinues() throws {
    let (processor, handler) = try makeProcessor()
    let msg1 = try parse(
      """
      {
        "version": "v0.9.1",
        "createSurface": {
          "surfaceId": "s1",
          "catalogId": "unknown"
        }
      }
      """)
    let msg2 = try parse(
      """
      {
        "version": "v0.9.1",
        "createSurface": {
          "surfaceId": "s2",
          "catalogId": "default"
        }
      }
      """)
    processor.process(messages: [msg1, msg2])
    #expect(handler.capturedErrors.count == 1)
    let s2 = try #require(processor.surfaceGroupModel.surfacesMap["s2"])
    #expect(s2.surfaceID == "s2")
    #expect(processor.surfaceGroupModel.surfacesMap["s1"] == nil)
  }

  // MARK: - Surface Management

  @Test func groupAllSurfacesReturnsAllActiveSurfaces() throws {
    let (processor, _) = try makeProcessor()
    processor.process(
      message: try parse(
        """
        {
          "version": "v0.9.1",
          "createSurface": {
            "surfaceId": "s1",
            "catalogId": "default"
          }
        }
        """))
    processor.process(
      message: try parse(
        """
        {
          "version": "v0.9.1",
          "createSurface": {
            "surfaceId": "s2",
            "catalogId": "default"
          }
        }
        """))
    let surfaces = processor.surfaceGroupModel.surfacesMap
    #expect(surfaces.count == 2)
    #expect(surfaces["s1"]?.surfaceID == "s1")
    #expect(surfaces["s2"]?.surfaceID == "s2")
  }

  @Test func groupSurfaceReturnsNilForUnknownID() throws {
    let (processor, _) = try makeProcessor()
    #expect(processor.surfaceGroupModel.surfacesMap["unknown"] == nil)
  }

  // MARK: - sendDataModel

  @Test func processCreateSurfaceWithSendDataModelSetsFlag() throws {
    let (processor, _) = try makeProcessor()
    processor.process(
      message: try parse(
        """
        {
          "version": "v0.9.1",
          "createSurface": {
            "surfaceId": "s1",
            "catalogId": "default",
            "sendDataModel": true
          }
        }
        """))
    let dataModel = try #require(try processor.getRendererDataModel())
    #expect(dataModel["version"]?.stringValue == "v0.9.1")
    #expect(dataModel["surfaces"]?["s1"]?.objectValue != nil)
  }

  @Test func processCreateSurfaceWithoutSendDataModelDoesNotSetFlag() throws {
    let (processor, _) = try makeProcessor()
    processor.process(
      message: try parse(
        """
        {
          "version": "v0.9.1",
          "createSurface": {
            "surfaceId": "s1",
            "catalogId": "default"
          }
        }
        """))
    #expect(try processor.getRendererDataModel() == nil)
  }

  // MARK: - v1.0 createSurface theme

  private static let v10CreateSurfaceWithTheme = """
    {
      "version": "1.0",
      "createSurface": {
        "surfaceId": "s1",
        "catalogId": "cat-v10",
        "theme": { "primaryColor": "#FF00AA" }
      }
    }
    """

  private func makeV10Catalog() throws -> Catalog<AnyComponentAPI> {
    Catalog(
      id: "cat-v10",
      protocolVersion: .v10,
      components: [
        AnyComponentAPI(name: "Text", schema: try Schema(instance: "{\"type\": \"object\"}"))
      ]
    )
  }

  @Test func relaxedProcessorDropsV10CreateSurfaceTheme() throws {
    let processor = MessageProcessor(catalogs: [try makeV10Catalog()])
    try processor.processMessages(try JSONValue.parse(Self.v10CreateSurfaceWithTheme))
    let surface = try #require(processor.surfaceGroupModel["s1"])
    #expect(surface.theme == nil)
  }

  @Test func strictProcessorRejectsV10CreateSurfaceTheme() throws {
    let processor = MessageProcessor(
      catalogs: [try makeV10Catalog()],
      validationConfig: .strict
    )
    let error = try #require(throws: A2UIValidationError.self) {
      try processor.processMessages(try JSONValue.parse(Self.v10CreateSurfaceWithTheme))
    }
    #expect(error.message.contains("unrecognized property 'theme'"))
    #expect(processor.surfaceGroupModel["s1"] == nil)
  }

  @Test(arguments: [true, false])
  func processMessageAppliesUnknownElementPolicyToV10CreateSurfaceTheme(
    allowUnknownElements: Bool
  ) throws {
    let handler = TestProcessorActionHandler()
    let processor = MessageProcessor(
      catalogs: [try makeV10Catalog()],
      actionHandler: handler,
      validationConfig: allowUnknownElements ? .relaxed : .strict
    )
    processor.process(
      message: .createSurface(
        CreateSurfaceMessage(
          surfaceID: "s1",
          catalogID: "cat-v10",
          theme: ["primaryColor": .string("#FF00AA")],
          version: .v10
        )
      )
    )
    if allowUnknownElements {
      let surface = try #require(processor.surfaceGroupModel["s1"])
      #expect(surface.theme == nil)
      #expect(handler.capturedErrors.isEmpty)
    } else {
      #expect(processor.surfaceGroupModel["s1"] == nil)
      #expect(handler.capturedErrors.count == 1)
    }
  }

  @Test func getRendererDataModelMultiVersionRequiresExplicitVersion() throws {
    let v091Catalog = Catalog(
      id: "cat-v091",
      protocolVersion: .v091,
      components: [
        AnyComponentAPI(name: "text", schema: try Schema(instance: "{\"type\": \"object\"}"))
      ]
    )
    let v10Catalog = Catalog(
      id: "cat-v10",
      protocolVersion: .v10,
      components: [
        AnyComponentAPI(name: "text", schema: try Schema(instance: "{\"type\": \"object\"}"))
      ]
    )
    let processor = MessageProcessor(catalogs: [v091Catalog, v10Catalog])
    processor.process(
      message: try parse(
        """
        {
          "version": "v0.9.1",
          "createSurface": {
            "surfaceId": "s1",
            "catalogId": "cat-v091",
            "sendDataModel": true
          }
        }
        """))
    processor.process(
      message: try parse(
        """
        {
          "version": "1.0",
          "createSurface": {
            "surfaceId": "s2",
            "catalogId": "cat-v10",
            "sendDataModel": true
          }
        }
        """))

    #expect(throws: A2UIValidationError.self) {
      _ = try processor.getRendererDataModel()
    }

    let v091Model = try #require(try processor.getRendererDataModel(version: .v091))
    #expect(v091Model["version"]?.stringValue == "v0.9.1")
    #expect(v091Model["surfaces"]?["s1"] != nil)
    #expect(v091Model["surfaces"]?["s2"] == nil)

    let v10Model = try #require(try processor.getRendererDataModel(version: .v10))
    #expect(v10Model["version"]?.stringValue == "1.0")
    #expect(v10Model["surfaces"]?["s1"] == nil)
    #expect(v10Model["surfaces"]?["s2"] != nil)
  }

  @Test func incompatibleCatalogVersionRejectedOnSurfaceCreation() throws {
    let v09Catalog = Catalog(
      id: "cat-v09",
      protocolVersion: .v091,
      components: [
        AnyComponentAPI(name: "Text", schema: try Schema(instance: "{\"type\": \"object\"}"))
      ]
    )
    let handler = TestProcessorActionHandler()
    let processor = MessageProcessor(catalogs: [v09Catalog], actionHandler: handler)
    processor.process(
      message: try parse(
        """
        {
          "version": "1.0",
          "createSurface": {
            "surfaceId": "s1",
            "catalogId": "cat-v09"
          }
        }
        """))
    #expect(processor.surfaceGroupModel["s1"] == nil)
    #expect(handler.capturedErrors.count == 1)
  }

  // MARK: - addCatalog

  @Test func addCatalogResolvesLaterCreateSurfaceNamingIt() throws {
    let (processor, handler) = try makeProcessor()
    let createSurface = try parse(
      """
      {
        "version": "v0.9.1",
        "createSurface": {
          "surfaceId": "s1",
          "catalogId": "late"
        }
      }
      """)
    processor.process(message: createSurface)
    #expect(processor.surfaceGroupModel["s1"] == nil)
    #expect(handler.capturedErrors.count == 1)

    try processor.addCatalog(AnyCatalog(id: "late", components: []))
    processor.process(message: createSurface)

    #expect(processor.surfaceGroupModel["s1"]?.defaultCatalogID == "late")
    #expect(handler.capturedErrors.count == 1)
  }

  @Test func addCatalogRejectsHeldCatalogID() throws {
    let (processor, _) = try makeProcessor()
    #expect(throws: A2UICatalogError.self) {
      try processor.addCatalog(AnyCatalog(id: "default", components: []))
    }
  }

  @Test func addCatalogListsItInRendererCapabilities() throws {
    let (processor, _) = try makeProcessor()
    try processor.addCatalog(AnyCatalog(id: "late", components: []))

    let caps = try processor.getRendererCapabilities(
      options: MessageProcessor.CapabilitiesOptions(protocolVersion: .v091)
    )

    let ids = caps["v0.9.1"]?["supportedCatalogIds"]?.arrayValue?.compactMap(\.stringValue)
    #expect(ids == ["default", "late"])
  }

  @Test func addCatalogResolvesCallRendererFunction() async throws {
    let processor = MessageProcessor(
      catalogs: [AnyCatalog(id: "basic", protocolVersion: .v10, components: [])]
    )
    var capturedOutbound: [RendererToAgentMessage] = []
    processor.outboundListener = { msg in
      MainActor.assumeIsolated {
        capturedOutbound.append(msg)
      }
    }
    let echoSchema = try Schema(
      instance: """
        {
          "type": "object",
          "properties": {
            "text": { "type": "string" }
          }
        }
        """
    )
    try processor.addCatalog(
      AnyCatalog(
        id: "late",
        protocolVersion: .v10,
        components: [],
        functions: [TestEchoFunction(schema: echoSchema)]
      )
    )

    processor.process(
      message: try parse(
        """
        {
          "version": "1.0",
          "callRendererFunction": {
            "functionCallId": "rpc-1",
            "callFunction": {
              "@call": "echo",
              "catalogId": "late",
              "args": { "text": "Hi Alice" }
            }
          }
        }
        """))

    try await Task.sleep(nanoseconds: 20_000_000)
    #expect(capturedOutbound.count == 1)
    if case .rendererFunctionResponse(let resp) = capturedOutbound.first {
      #expect(resp.functionCallID == "rpc-1")
      #expect(resp.value == .string("Hi Alice"))
    } else {
      Issue.record("Expected .rendererFunctionResponse")
    }
  }

  @Test func addCatalogPropagatesToEarlierCompatibleSurfacesAndSkipsIncompatibleVersions() throws {
    let textSchema = try Schema(instance: "{\"type\": \"object\"}")
    let cat1 = AnyCatalog(
      id: "cat1",
      protocolVersion: .v10,
      components: [AnyComponentAPI(name: "Text", schema: textSchema)]
    )
    let processor = MessageProcessor(catalogs: [cat1])

    processor.process(
      message: try parse(
        """
        {
          "version": "1.0",
          "createSurface": {
            "surfaceId": "s1",
            "catalogId": "cat1"
          }
        }
        """))

    let late = AnyCatalog(
      id: "late",
      protocolVersion: .v10,
      components: [AnyComponentAPI(name: "Gauge", schema: textSchema)]
    )
    let oldV09 = AnyCatalog(
      id: "old_v09",
      protocolVersion: .v09,
      components: [AnyComponentAPI(name: "Legacy", schema: textSchema)]
    )
    try processor.addCatalog(late)
    try processor.addCatalog(oldV09)

    let surface = try #require(processor.surfaceGroupModel.surfacesMap["s1"])
    #expect(surface.catalogs["late"] != nil)
    #expect(surface.catalogs["old_v09"] == nil)

    processor.process(
      message: try parse(
        """
        {
          "version": "1.0",
          "updateComponents": {
            "surfaceId": "s1",
            "components": [
              { "id": "root", "component": "Gauge", "@catalogId": "late" }
            ]
          }
        }
        """))
    #expect(surface.componentsModel.get("root") != nil)
  }

  // MARK: - getRendererCapabilities

  @Test func getRendererCapabilitiesReturnsSupportedCatalogIDs() throws {
    let (processor, _) = try makeProcessor()
    let caps = try processor.getRendererCapabilities(
      options: MessageProcessor.CapabilitiesOptions(protocolVersion: .v091)
    )
    #expect(caps["v0.9.1"]?["supportedCatalogIds"]?.arrayValue?.first?.stringValue == "default")
  }

  @Test func getRendererCapabilitiesThrowsForEmptyVersions() throws {
    let (processor, _) = try makeProcessor()
    #expect(throws: A2UIValidationError.self) {
      _ = try processor.getRendererCapabilities(
        options: MessageProcessor.CapabilitiesOptions(versions: [])
      )
    }
  }

  @Test func getRendererCapabilitiesIncludesInlineCatalogs() throws {
    let (processor, _) = try makeProcessor()
    let caps = try processor.getRendererCapabilities(
      options: MessageProcessor.CapabilitiesOptions(
        protocolVersion: .v091,
        includeInlineCatalogs: true
      )
    )
    let inlineCatalogs = caps["v0.9.1"]?["inlineCatalogs"]?.arrayValue
    #expect(inlineCatalogs?.count == 1)
    let firstCatalog = try #require(inlineCatalogs?.first)
    #expect(firstCatalog["catalogId"]?.stringValue == "default")
    let textComponent = try #require(firstCatalog["components"]?["text"])
    #expect(textComponent.objectValue != nil)
  }

  @Test func getRendererCapabilitiesTransformsRefDescriptions() throws {
    let customSchema = try Schema(
      instance: """
        {
          "type": "object",
          "properties": {
            "title": {
              "type": "string",
              "description": "REF:common_types.json#/$defs/DynamicString|The title"
            }
          }
        }
        """
    )
    let catalog = Catalog(
      id: "cat-ref",
      components: [AnyComponentAPI(name: "Custom", schema: customSchema)]
    )
    let processor = MessageProcessor(catalogs: [catalog])
    let caps = try processor.getRendererCapabilities(
      options: MessageProcessor.CapabilitiesOptions(
        protocolVersion: .v091,
        includeInlineCatalogs: true
      )
    )

    let inlineCatalog = caps["v0.9.1"]?["inlineCatalogs"]?.arrayValue?.first
    let customComponent = inlineCatalog?["components"]?["Custom"]
    let titleProp = customComponent?["allOf/1/properties/title"]

    #expect(titleProp?["$ref"]?.stringValue == "common_types.json#/$defs/DynamicString")
    #expect(titleProp?["description"]?.stringValue == "The title")
    #expect(titleProp?["type"] == nil)
  }

  @Test func getRendererCapabilitiesRejectsUserActivationFunctionCallableByAgent() throws {
    let schema = try Schema(instance: "{\"type\": \"object\"}")
    let catalog = Catalog(
      id: "cat-bad-callers",
      protocolVersion: .v10,
      components: [AnyComponentAPI(name: "Button", schema: schema)],
      functions: [TestUserActivationFunction(schema: schema, allowedCallers: .rendererOrAgent)]
    )
    let processor = MessageProcessor(catalogs: [catalog])
    #expect(throws: A2UICatalogError.self) {
      _ = try processor.getRendererCapabilities(
        options: MessageProcessor.CapabilitiesOptions(
          protocolVersion: .v10,
          includeInlineCatalogs: true
        )
      )
    }
    // Without inline catalogs nothing is advertised, so nothing is checked.
    _ = try processor.getRendererCapabilities(
      options: MessageProcessor.CapabilitiesOptions(protocolVersion: .v10)
    )
  }

  @Test func getRendererCapabilitiesRejectsInvalidV10CatalogMetadata() throws {
    let schema = try Schema(instance: "{\"type\": \"object\"}")
    for invalidMetadata: [String: JSONValue] in [
      ["displayName": .string("Legacy")],
      ["extensions": .object(["com.acme.dotted": .boolean(true)])],
    ] {
      let catalog = Catalog(
        id: "cat-bad-metadata",
        protocolVersion: .v10,
        components: [AnyComponentAPI(name: "Text", schema: schema)],
        metadata: invalidMetadata
      )
      let processor = MessageProcessor(catalogs: [catalog])
      #expect(throws: A2UICatalogError.self) {
        _ = try processor.getRendererCapabilities(
          options: MessageProcessor.CapabilitiesOptions(
            protocolVersion: .v10,
            includeInlineCatalogs: true
          )
        )
      }
      // Without inline catalogs nothing is advertised, so nothing is checked.
      _ = try processor.getRendererCapabilities(
        options: MessageProcessor.CapabilitiesOptions(protocolVersion: .v10)
      )
    }
  }

  @Test func getRendererCapabilitiesGeneratesFunctionsAndThemeSchema() throws {
    let funcSchema = try Schema(
      instance: """
        {
          "type": "object",
          "description": "Adds two numbers",
          "properties": {
            "a": { "type": "number" },
            "b": { "type": "number" }
          }
        }
        """
    )

    let addFunc = TestAddFunction(schema: funcSchema)

    let themeSchema = try Schema(
      instance: """
        {
          "type": "object",
          "properties": {
            "primaryColor": {
              "type": "string",
              "description": "REF:common_types.json#/$defs/Color|The main color"
            }
          }
        }
        """
    )

    let requiredFuncSchema = try Schema(
      instance: """
        {
          "type": "object",
          "description": "Opens a URL",
          "properties": {
            "url": { "type": "string" }
          },
          "required": ["url"]
        }
        """
    )
    let openURLFunc = TestOpenURLFunction(schema: requiredFuncSchema)

    let textSchema = try Schema(instance: "{\"type\": \"object\"}")
    let catalogV091 = Catalog(
      id: "cat-full-v091",
      protocolVersion: .v091,
      components: [AnyComponentAPI(name: "Button", schema: textSchema)],
      functions: [addFunc],
      themeSchema: themeSchema
    )
    let catalogV10 = Catalog(
      id: "cat-full-v10",
      protocolVersion: .v10,
      components: [AnyComponentAPI(name: "Button", schema: textSchema)],
      functions: [addFunc, openURLFunc],
      themeSchema: themeSchema
    )
    let processor = MessageProcessor(catalogs: [catalogV091, catalogV10])
    let caps = try processor.getRendererCapabilities(
      options: MessageProcessor.CapabilitiesOptions(
        versions: [.v091, .v10],
        includeInlineCatalogs: true
      )
    )

    let inlineCatalogV091 = caps["v0.9.1"]?["inlineCatalogs"]?.arrayValue?.first
    #expect(inlineCatalogV091?["catalogId"]?.stringValue == "cat-full-v091")

    let functionsV091 = inlineCatalogV091?["functions"]?.arrayValue
    #expect(functionsV091?.count == 1)
    #expect(functionsV091?.first?["name"]?.stringValue == "add")
    #expect(functionsV091?.first?["returnType"]?.stringValue == "number")
    #expect(functionsV091?.first?["description"]?.stringValue == "Adds two numbers")

    let theme = inlineCatalogV091?["theme"]
    #expect(theme?["primaryColor"]?["$ref"]?.stringValue == "common_types.json#/$defs/Color")
    #expect(theme?["primaryColor"]?["description"]?.stringValue == "The main color")

    let inlineCatalogV10 = caps["1.0"]?["inlineCatalogs"]?.arrayValue?.first
    #expect(inlineCatalogV10?["protocolVersion"]?.stringValue == "1.0")
    #expect(inlineCatalogV10?["catalogId"]?.stringValue == "cat-full-v10")
    #expect(inlineCatalogV10?["theme"] == nil)
    let functionsV10 = inlineCatalogV10?["functions"]?.objectValue
    #expect(functionsV10?["add"]?["type"]?.stringValue == "object")
    #expect(functionsV10?["add"]?["returnType"]?.stringValue == "number")
    #expect(functionsV10?["add"]?["allowedCallers"]?.stringValue == "rendererOnly")
    #expect(functionsV10?["add"]?["requiresUserActivation"]?.boolValue == false)
    #expect(functionsV10?["add"]?["description"]?.stringValue == "Adds two numbers")
    #expect(functionsV10?["add"]?["properties"]?["@call"]?["const"]?.stringValue == "add")
    #expect(
      functionsV10?["add"]?["properties"]?["args"]?["unevaluatedProperties"]?.boolValue == false)
    #expect(functionsV10?["add"]?["required"] == .array([.string("@call")]))

    #expect(functionsV10?["openUrl"]?["allowedCallers"]?.stringValue == "rendererOnly")
    #expect(functionsV10?["openUrl"]?["requiresUserActivation"]?.boolValue == true)
    #expect(
      functionsV10?["openUrl"]?["required"] == .array([.string("@call"), .string("args")]))
    #expect(functionsV10?["@index"] == nil)
    #expect(functionsV10?.count == 2)

    #expect(inlineCatalogV091?["$defs"] == nil)
    let expectedDefsV10: JSONValue = .object([
      "anyComponent": .object([
        "oneOf": .array([.object(["$ref": .string("#/components/Button")])]),
        "discriminator": .object(["propertyName": .string("component")]),
      ]),
      "anyFunction": .object([
        "oneOf": .array([
          .object(["$ref": .string("#/functions/add")]),
          .object(["$ref": .string("#/functions/openUrl")]),
        ])
      ]),
    ])
    #expect(inlineCatalogV10?["$defs"] == expectedDefsV10)
  }

  @Test func getRendererCapabilitiesAlwaysWritesBothUnionsForV10() throws {
    let buttonSchema = try Schema(instance: "{\"type\": \"object\"}")
    let componentsOnly = Catalog(
      id: "cat-components-only",
      protocolVersion: .v10,
      components: [AnyComponentAPI(name: "Button", schema: buttonSchema)]
    )
    let empty = Catalog(
      id: "cat-empty",
      protocolVersion: .v10,
      components: [AnyComponentAPI]()
    )
    let processor = MessageProcessor(catalogs: [componentsOnly, empty])
    let capabilities = try processor.getRendererCapabilities(
      options: MessageProcessor.CapabilitiesOptions(
        protocolVersion: .v10,
        includeInlineCatalogs: true
      )
    )

    let inlineCatalogs = try #require(capabilities["1.0"]?["inlineCatalogs"]?.arrayValue)
    #expect(inlineCatalogs.count == 2)
    let emptyUnion: JSONValue = .object(["not": .object([:])])

    let componentsOnlyCatalog = try #require(
      inlineCatalogs.first { $0["catalogId"]?.stringValue == "cat-components-only" }
    )
    let expectedComponentsOnlyDefs: JSONValue = .object([
      "anyComponent": .object([
        "oneOf": .array([.object(["$ref": .string("#/components/Button")])]),
        "discriminator": .object(["propertyName": .string("component")]),
      ]),
      "anyFunction": emptyUnion,
    ])
    #expect(componentsOnlyCatalog["functions"] == nil)
    #expect(componentsOnlyCatalog["$defs"] == expectedComponentsOnlyDefs)

    let emptyCatalog = try #require(
      inlineCatalogs.first { $0["catalogId"]?.stringValue == "cat-empty" }
    )
    let expectedEmptyDefs: JSONValue = .object([
      "anyComponent": emptyUnion,
      "anyFunction": emptyUnion,
    ])
    #expect(emptyCatalog["components"] == nil)
    #expect(emptyCatalog["$defs"] == expectedEmptyDefs)
  }

  @Test func getRendererCapabilitiesWritesInstructionsForV10Only() throws {
    let schema = try Schema(instance: "{\"type\": \"object\"}")
    let components = [AnyComponentAPI(name: "Button", schema: schema)]
    let withInstructionsV10 = Catalog(
      id: "cat-instructions-v10",
      protocolVersion: .v10,
      components: components,
      instructions: "Prefer Button for actions."
    )
    let withoutInstructionsV10 = Catalog(
      id: "cat-plain-v10",
      protocolVersion: .v10,
      components: components
    )
    let withInstructionsV091 = Catalog(
      id: "cat-instructions-v091",
      protocolVersion: .v091,
      components: components,
      instructions: "Prefer Button for actions."
    )
    let processor = MessageProcessor(
      catalogs: [withInstructionsV10, withoutInstructionsV10, withInstructionsV091]
    )
    let capabilities = try processor.getRendererCapabilities(
      options: MessageProcessor.CapabilitiesOptions(
        versions: [.v091, .v10],
        includeInlineCatalogs: true
      )
    )

    let inlineV10 = try #require(capabilities["1.0"]?["inlineCatalogs"]?.arrayValue)
    let instructionsV10 = try #require(
      inlineV10.first { $0["catalogId"]?.stringValue == "cat-instructions-v10" }
    )
    #expect(instructionsV10["instructions"]?.stringValue == "Prefer Button for actions.")
    let plainV10 = try #require(
      inlineV10.first { $0["catalogId"]?.stringValue == "cat-plain-v10" }
    )
    #expect(plainV10["instructions"] == nil)

    let inlineV091 = try #require(capabilities["v0.9.1"]?["inlineCatalogs"]?.arrayValue)
    let instructionsV091 = try #require(
      inlineV091.first { $0["catalogId"]?.stringValue == "cat-instructions-v091" }
    )
    #expect(instructionsV091["instructions"] == nil)
  }

  @Test func getRendererCapabilitiesEscapesUnionReferencesForV10() throws {
    let schema = try Schema(instance: "{\"type\": \"object\"}")
    let catalog = Catalog(
      id: "cat-escaped",
      protocolVersion: .v10,
      components: [AnyComponentAPI(name: "a~1/b", schema: schema)],
      functions: [TestNamedFunction(name: "x~0/y", schema: schema)]
    )
    let processor = MessageProcessor(catalogs: [catalog])
    let capabilities = try processor.getRendererCapabilities(
      options: MessageProcessor.CapabilitiesOptions(
        protocolVersion: .v10,
        includeInlineCatalogs: true
      )
    )

    let inlineCatalog = try #require(capabilities["1.0"]?["inlineCatalogs"]?.arrayValue?.first)
    let componentRef = try #require(
      inlineCatalog["$defs"]?["anyComponent"]?["oneOf"]?.arrayValue?.first?["$ref"]?.stringValue
    )
    let functionRef = try #require(
      inlineCatalog["$defs"]?["anyFunction"]?["oneOf"]?.arrayValue?.first?["$ref"]?.stringValue
    )
    #expect(componentRef == "#/components/a~01~1b")
    #expect(functionRef == "#/functions/x~00~1y")

    // Each reference, read as a JSON pointer into the inline catalog, reaches its entry.
    let resolvedComponent = inlineCatalog[String(componentRef.dropFirst())]
    let resolvedFunction = inlineCatalog[String(functionRef.dropFirst())]
    #expect(resolvedComponent == inlineCatalog["components"]?.objectValue?["a~1/b"])
    #expect(resolvedComponent != nil)
    #expect(resolvedFunction == inlineCatalog["functions"]?.objectValue?["x~0/y"])
    #expect(resolvedFunction != nil)
  }

  @Test func getRendererCapabilitiesV10InlineCatalogsMatchCatalogDefinition() throws {
    let buttonSchema = try Schema(
      instance: """
        {
          "type": "object",
          "properties": {
            "label": { "type": "string" }
          },
          "required": ["label"]
        }
        """
    )
    let addSchema = try Schema(
      instance: """
        {
          "type": "object",
          "properties": {
            "a": { "type": "number" },
            "b": { "type": "number" }
          }
        }
        """
    )
    let withFunctions = Catalog(
      id: "cat-with-functions",
      protocolVersion: .v10,
      components: [AnyComponentAPI(name: "Button", schema: buttonSchema)],
      functions: [TestAddFunction(schema: addSchema)]
    )
    let withoutFunctions = Catalog(
      id: "cat-without-functions",
      protocolVersion: .v10,
      components: [AnyComponentAPI(name: "Button", schema: buttonSchema)]
    )
    let withoutComponents = Catalog(
      id: "cat-without-components",
      protocolVersion: .v10,
      components: [AnyComponentAPI](),
      functions: [TestAddFunction(schema: addSchema)]
    )
    let processor = MessageProcessor(
      catalogs: [withFunctions, withoutFunctions, withoutComponents]
    )
    let capabilities = try processor.getRendererCapabilities(
      options: MessageProcessor.CapabilitiesOptions(
        protocolVersion: .v10,
        includeInlineCatalogs: true
      )
    )

    let catalogDefinition = try Schema(
      rawSchema: A2UICommonSchema.v10CatalogDefinitionDocument,
      context: A2UISchemaRegistry.makeContext()
    )
    let inlineCatalogs = try #require(capabilities["1.0"]?["inlineCatalogs"]?.arrayValue)
    #expect(inlineCatalogs.count == 3)
    for inlineCatalog in inlineCatalogs {
      let result = catalogDefinition.validate(inlineCatalog)
      #expect(result.isValid, "\(inlineCatalog["catalogId"] ?? .null): \(result)")
    }

    // The schema rejects `$defs` that leave out either union.
    let baseCatalog = try #require(inlineCatalogs.first?.objectValue)
    let baseDefs = try #require(baseCatalog["$defs"]?.objectValue)
    for unionKey in ["anyComponent", "anyFunction"] {
      var missingUnionCatalog = baseCatalog
      var defs = baseDefs
      defs.removeValue(forKey: unionKey)
      missingUnionCatalog["$defs"] = .object(defs)
      #expect(!catalogDefinition.validate(.object(missingUnionCatalog)).isValid)
    }
  }

  @Test func getRendererCapabilitiesWrapsComponentEnvelopeOnlyBeforeV10() throws {
    let buttonSchema = try Schema(
      instance: """
        {
          "type": "object",
          "properties": {
            "label": { "type": "string" }
          },
          "required": ["label"]
        }
        """
    )
    let catalogV091 = Catalog(
      id: "cat-v091",
      protocolVersion: .v091,
      components: [AnyComponentAPI(name: "Button", schema: buttonSchema)]
    )
    let catalogV10 = Catalog(
      id: "cat-v10",
      protocolVersion: .v10,
      components: [AnyComponentAPI(name: "Button", schema: buttonSchema)]
    )
    let processor = MessageProcessor(catalogs: [catalogV091, catalogV10])
    let capabilities = try processor.getRendererCapabilities(
      options: MessageProcessor.CapabilitiesOptions(
        versions: [.v091, .v10],
        includeInlineCatalogs: true,
        componentEnvelopeRef: "custom.json#/$defs/Envelope"
      )
    )

    let buttonV091 = try #require(
      capabilities["v0.9.1"]?["inlineCatalogs"]?.arrayValue?.first?["components"]?["Button"]
    )
    #expect(buttonV091["allOf/0/$ref"]?.stringValue == "custom.json#/$defs/Envelope")

    let inlineCatalogV10 = try #require(capabilities["1.0"]?["inlineCatalogs"]?.arrayValue?.first)
    let buttonV10 = try #require(inlineCatalogV10["components"]?["Button"])
    let expectedButtonV10: JSONValue = .object([
      "type": .string("object"),
      "properties": .object([
        "component": .object(["const": .string("Button")]),
        "label": .object(["type": .string("string")]),
      ]),
      "required": .array([.string("component"), .string("label")]),
    ])
    #expect(buttonV10 == expectedButtonV10)
    // `@index` is a system function every v1.0 catalog provides; catalogs must not declare it.
    #expect(inlineCatalogV10["functions"] == nil)
  }

  @Test func getRendererCapabilitiesKeepsV10ComponentDefinitionFields() throws {
    let cardSchema = try Schema(
      instance: """
        {
          "type": "object",
          "description": "A card container",
          "properties": {
            "child": { "type": "string" }
          }
        }
        """
    )
    let catalog = Catalog(
      id: "cat-v10",
      protocolVersion: .v10,
      components: [
        AnyComponentAPI(
          name: "Card",
          schema: cardSchema,
          allowedParents: ["Column", "Row"],
          allowedChildren: ["Text"],
          metadata: ["icon": .string("card"), "category": .string("layout")]
        )
      ]
    )
    let processor = MessageProcessor(catalogs: [catalog])
    let capabilities = try processor.getRendererCapabilities(
      options: MessageProcessor.CapabilitiesOptions(
        protocolVersion: .v10,
        includeInlineCatalogs: true
      )
    )

    let card = try #require(
      capabilities["1.0"]?["inlineCatalogs"]?.arrayValue?.first?["components"]?["Card"]
    )
    let expectedCard: JSONValue = .object([
      "type": .string("object"),
      "description": .string("A card container"),
      "properties": .object([
        "component": .object(["const": .string("Card")]),
        "child": .object(["type": .string("string")]),
      ]),
      "required": .array([.string("component")]),
      "allowedParents": .array([.string("Column"), .string("Row")]),
      "allowedChildren": .array([.string("Text")]),
      "metadata": .object(["category": .string("layout"), "icon": .string("card")]),
    ])
    #expect(card == expectedCard)
  }

  @Test func v10InlineCatalogEmitsRootMetadata() throws {
    let catalog = Catalog(
      id: "urn:a2ui:test:root-metadata",
      protocolVersion: .v10,
      components: [
        AnyComponentAPI(
          name: "Box",
          schema: try Schema(instance: #"{"type": "object"}"#)
        )
      ],
      metadata: [
        "extensions": .object([
          "com_acme_vendor": .string("acme")
        ])
      ]
    )
    let processor = MessageProcessor(catalogs: [catalog])
    let capabilities = try processor.getRendererCapabilities(
      options: MessageProcessor.CapabilitiesOptions(
        protocolVersion: .v10,
        includeInlineCatalogs: true
      )
    )

    let inlineCatalog = try #require(
      capabilities["1.0"]?["inlineCatalogs"]?.arrayValue?.first
    )
    let expectedMetadata: JSONValue = .object([
      "extensions": .object([
        "com_acme_vendor": .string("acme")
      ])
    ])
    #expect(inlineCatalog["metadata"] == expectedMetadata)
  }

  // MARK: - RPC DataContext, Outbound Transport & Lifecycle

  @Test func callRendererFunctionResolvesArgsAgainstActiveSurfaceDataModel() async throws {
    let echoSchema = try Schema(
      instance: """
        {
          "type": "object",
          "properties": {
            "text": { "type": ["string", "null"] }
          }
        }
        """
    )
    let echoFunc = TestEchoFunction(schema: echoSchema)
    let catalog = Catalog(
      id: "default",
      protocolVersion: .v10,
      components: [
        AnyComponentAPI(name: "Text", schema: try Schema(instance: "{\"type\": \"object\"}"))
      ],
      functions: [echoFunc]
    )
    let processor = MessageProcessor(catalogs: [catalog])
    var capturedOutbound: [RendererToAgentMessage] = []
    processor.outboundListener = { msg in
      MainActor.assumeIsolated {
        capturedOutbound.append(msg)
      }
    }

    processor.process(
      message: try parse(
        """
        {
          "version": "1.0",
          "createSurface": {
            "surfaceId": "s1",
            "catalogId": "default"
          }
        }
        """))
    processor.process(
      message: try parse(
        """
        {
          "version": "1.0",
          "updateDataModel": {
            "surfaceId": "s1",
            "path": "/user/name",
            "value": "Alice"
          }
        }
        """))
    processor.process(
      message: try parse(
        """
        {
          "version": "1.0",
          "callRendererFunction": {
            "surfaceId": "s1",
            "functionCallId": "rpc-1",
            "callFunction": {
              "@call": "echo",
              "catalogId": "default",
              "args": {
                "text": { "@path": "/user/name" }
              }
            }
          }
        }
        """))

    try await Task.sleep(nanoseconds: 20_000_000)
    #expect(capturedOutbound.count == 1)
    if case .rendererFunctionResponse(let resp) = capturedOutbound.first {
      #expect(resp.functionCallID == "rpc-1")
      #expect(resp.value == .string("Alice"))
    } else {
      Issue.record("Expected .rendererFunctionResponse")
    }

    // Calling with a non-existent surfaceId returns INVALID_FUNCTION_CALL
    processor.process(
      message: try parse(
        """
        {
          "version": "1.0",
          "callRendererFunction": {
            "surfaceId": "missing_surface",
            "functionCallId": "rpc-2",
            "callFunction": {
              "@call": "echo",
              "catalogId": "default",
              "args": {
                "text": "hello"
              }
            }
          }
        }
        """))

    try await Task.sleep(nanoseconds: 20_000_000)
    #expect(capturedOutbound.count == 2)
    if case .rendererFunctionResponse(let resp2) = capturedOutbound.last {
      #expect(resp2.functionCallID == "rpc-2")
      #expect(resp2.error?.code == FunctionErrorPayload.Code.invalidFunctionCall.rawValue)
    } else {
      Issue.record("Expected .rendererFunctionResponse with error")
    }

    // Calling with omitted surfaceId runs against an isolated empty root data model
    processor.process(
      message: try parse(
        """
        {
          "version": "1.0",
          "callRendererFunction": {
            "functionCallId": "rpc-3",
            "callFunction": {
              "@call": "echo",
              "catalogId": "default",
              "args": {
                "text": { "@path": "/user/name" }
              }
            }
          }
        }
        """))

    try await Task.sleep(nanoseconds: 20_000_000)
    #expect(capturedOutbound.count == 3)
    if case .rendererFunctionResponse(let resp3) = capturedOutbound.last {
      #expect(resp3.functionCallID == "rpc-3")
      #expect(resp3.value == .null)
      #expect(resp3.error == nil)
    } else {
      Issue.record("Expected .rendererFunctionResponse with null value")
    }

    // Calling with @call: "@index" at root context returns EXECUTION_ERROR
    processor.process(
      message: try parse(
        """
        {
          "version": "1.0",
          "callRendererFunction": {
            "functionCallId": "rpc-4",
            "callFunction": {
              "@call": "echo",
              "catalogId": "default",
              "args": {
                "text": { "@call": "@index" }
              }
            }
          }
        }
        """))

    try await Task.sleep(nanoseconds: 20_000_000)
    #expect(capturedOutbound.count == 4)
    if case .rendererFunctionResponse(let resp4) = capturedOutbound.last {
      #expect(resp4.functionCallID == "rpc-4")
      #expect(resp4.error?.code == FunctionErrorPayload.Code.executionError.rawValue)
    } else {
      Issue.record("Expected .rendererFunctionResponse with executionError")
    }

    // "surfaceId": null is rejected by V10VersionAdapter as type_mismatch and by MessageParser
    let nullSurfacePayload = try JSONValue.parse(
      """
      {
        "version": "1.0",
        "callRendererFunction": {
          "surfaceId": null,
          "functionCallId": "rpc-5",
          "callFunction": {
            "@call": "echo",
            "catalogId": "default",
            "args": {}
          }
        }
      }
      """
    )
    #expect(throws: A2UIValidationError.self) {
      try processor.processMessages(nullSurfacePayload)
    }
    #expect(throws: MessageParseError.self) {
      try parse(
        """
        {
          "version": "1.0",
          "callRendererFunction": {
            "surfaceId": null,
            "functionCallId": "rpc-5",
            "callFunction": {
              "@call": "echo",
              "catalogId": "default",
              "args": {}
            }
          }
        }
        """)
    }

    // "surfaceId": "" passes envelope parsing and fails in RPCHandler with INVALID_FUNCTION_CALL
    processor.process(
      message: try parse(
        """
        {
          "version": "1.0",
          "callRendererFunction": {
            "surfaceId": "",
            "functionCallId": "rpc-6",
            "callFunction": {
              "@call": "echo",
              "catalogId": "default",
              "args": {}
            }
          }
        }
        """))

    try await Task.sleep(nanoseconds: 20_000_000)
    #expect(capturedOutbound.count == 6)
    if case .rendererFunctionResponse(let resp6) = capturedOutbound.last {
      #expect(resp6.functionCallID == "rpc-6")
      #expect(resp6.error?.code == FunctionErrorPayload.Code.invalidFunctionCall.rawValue)
    } else {
      Issue.record("Expected .rendererFunctionResponse with invalidFunctionCall")
    }
  }

  @Test func outboundListenerReceivesSurfaceErrorsAndDisposeClearsSurfaces() throws {
    let (processor, handler) = try makeProcessor()
    var capturedOutbound: [RendererToAgentMessage] = []
    processor.outboundListener = { msg in
      MainActor.assumeIsolated {
        capturedOutbound.append(msg)
      }
    }

    processor.process(
      message: try parse(
        """
        {
          "version": "v0.9.1",
          "createSurface": {
            "surfaceId": "s1",
            "catalogId": "unknown-catalog"
          }
        }
        """))

    #expect(handler.capturedErrors.count == 1)
    #expect(capturedOutbound.count == 1)
    if case .error = capturedOutbound.first {
      // Expected .error forwarded to outboundListener
    } else {
      Issue.record("Expected .error forwarded to outboundListener")
    }

    processor.process(
      message: try parse(
        """
        {
          "version": "v0.9.1",
          "createSurface": {
            "surfaceId": "s2",
            "catalogId": "default"
          }
        }
        """))
    #expect(processor.surfaceGroupModel["s2"] != nil)
    processor.dispose()
    #expect(processor.surfaceGroupModel["s2"] == nil)
  }

  @Test func rejectedBindingWriteSendsOneDataErrorToOutboundListener() throws {
    let (processor, handler) = try makeProcessor()
    var capturedOutbound: [RendererToAgentMessage] = []
    processor.outboundListener = { message in
      MainActor.assumeIsolated {
        capturedOutbound.append(message)
      }
    }
    try processor.processMessages(
      JSONValue.parse(
        """
        [
          {
            "version": "v0.9.1",
            "createSurface": { "surfaceId": "s1", "catalogId": "default" }
          },
          {
            "version": "v0.9.1",
            "updateDataModel": { "surfaceId": "s1", "path": "/name", "value": "Ada" }
          },
          {
            "version": "v0.9.1",
            "updateComponents": {
              "surfaceId": "s1",
              "components": [
                { "id": "root", "component": "text", "text": { "path": "/name/first" } }
              ]
            }
          }
        ]
        """
      )
    )
    let surface = try #require(processor.surfaceGroupModel["s1"])
    let binding = try #require(surface.rootNode?.properties["text"] as? DataBinding<String>)
    #expect(capturedOutbound.isEmpty)

    binding.set("Grace")

    #expect(surface.dataModel.get("/") == .object(["name": .string("Ada")]))
    #expect(handler.capturedErrors.count == 1)
    #expect(capturedOutbound.count == 1)
    guard case .error(.generic(let error)) = capturedOutbound.first else {
      Issue.record("Expected a generic error forwarded to outboundListener")
      return
    }
    #expect(error.code == "DATA_ERROR")
    #expect(error.surfaceID == "s1")
    #expect(error.message.contains("/name/first"))
  }

  @Test func createSurfaceStoresMetadataAndEscapesDataModelKeys() throws {
    let catalog = Catalog(
      id: "cat-v10",
      protocolVersion: .v10,
      components: [
        AnyComponentAPI(
          name: "Counter",
          schema: try Schema(
            instance: """
              {
                "type": "object",
                "properties": {
                  "count": {
                    "$ref": "https://a2ui.org/specification/v1_0/common_types.json#/$defs/DynamicNumber"
                  }
                }
              }
              """,
            remoteSchemas: A2UICommonSchema.allSchemas
          )
        )
      ]
    )
    let handler = TestProcessorActionHandler()
    let processor = MessageProcessor(catalogs: [catalog], actionHandler: handler)
    var rootNotifications = 0
    var watchCancellable: AnyCancellable?
    let surfaceCancellable = processor.surfaceGroupModel.$surfacesMap.sink { map in
      guard let surface = map["s1"], watchCancellable == nil else { return }
      watchCancellable = try? surface.dataModel.watch("/") { _ in
        rootNotifications += 1
      }
    }
    defer {
      surfaceCancellable.cancel()
      watchCancellable?.cancel()
    }

    let payload = try JSONValue.parse(
      """
      {
        "version": "1.0",
        "createSurface": {
          "surfaceId": "s1",
          "catalogId": "cat-v10",
          "metadata": {
            "extensions": {
              "custom_ext": { "enabled": true }
            }
          },
          "dataModel": {
            "a": 1,
            "x/y~z": { "c": 2 }
          },
          "components": [
            {
              "id": "root",
              "component": "Counter",
              "count": { "@path": "/x~1y~0z/c" }
            }
          ]
        }
      }
      """
    )
    try processor.processMessages(payload)
    let surface = try #require(processor.surfaceGroupModel["s1"])
    #expect(surface.metadata?["extensions"]?["custom_ext"]?["enabled"]?.boolValue == true)
    #expect(watchCancellable != nil)
    #expect(rootNotifications == 2)
    #expect(surface.dataModel.get("/x~1y~0z/c")?.intValue == 2)
    #expect(handler.capturedErrors.isEmpty)
    #expect(surface.rootNode?.double(for: "count") == 2)
    #expect(surface.rootNode?.box.propsRevision == 0)
  }

  @Test func componentMetadataIsAnOrdinaryPropertyBeforeV10() throws {
    let cardSchema = try Schema(instance: "{\"type\": \"object\"}")
    let processor = MessageProcessor(catalogs: [
      Catalog(
        id: "cat-v09",
        protocolVersion: .v09,
        components: [AnyComponentAPI(name: "Card", schema: cardSchema)]
      ),
      Catalog(
        id: "cat-v10",
        protocolVersion: .v10,
        components: [AnyComponentAPI(name: "Card", schema: cardSchema)]
      ),
    ])

    try processor.processMessages(
      JSONValue.parse(
        """
        [
          {
            "version": "v0.9",
            "createSurface": { "surfaceId": "s09", "catalogId": "cat-v09" }
          },
          {
            "version": "v0.9",
            "updateComponents": {
              "surfaceId": "s09",
              "components": [
                {
                  "id": "plain",
                  "component": "Card",
                  "metadata": { "source": "crm" }
                },
                {
                  "id": "shaped",
                  "component": "Card",
                  "metadata": { "extensions": { "trace": "t1" } }
                }
              ]
            }
          }
        ]
        """
      )
    )
    try processor.processMessages(
      JSONValue.parse(
        """
        {
          "version": "1.0",
          "createSurface": {
            "surfaceId": "s10",
            "catalogId": "cat-v10",
            "components": [
              {
                "id": "root",
                "component": "Card",
                "metadata": { "extensions": { "trace": "t1" } }
              }
            ]
          }
        }
        """
      )
    )

    let v09Components = try #require(processor.surfaceGroupModel["s09"]).componentsModel
    let plain = try #require(v09Components.get("plain"))
    #expect(plain.properties["metadata"] == .object(["source": .string("crm")]))
    #expect(plain.metadata == nil)
    let shaped = try #require(v09Components.get("shaped"))
    #expect(
      shaped.properties["metadata"]
        == .object(["extensions": .object(["trace": .string("t1")])])
    )
    #expect(shaped.metadata == nil)

    let v10Root = try #require(processor.surfaceGroupModel["s10"]?.componentsModel.get("root"))
    #expect(v10Root.properties["metadata"] == nil)
    #expect(v10Root.extensions == ["trace": .string("t1")])
  }

  @Test func processPayloadResolvesLenientV10VersionOnError() throws {
    let handler = TestProcessorActionHandler()
    let catalogV09 = Catalog(
      id: "cat-v09",
      protocolVersion: .v09,
      components: [
        AnyComponentAPI(name: "Text", schema: try Schema(instance: "{\"type\": \"object\"}"))
      ]
    )
    let catalogV10 = Catalog(
      id: "cat-v10",
      protocolVersion: .v10,
      components: [
        AnyComponentAPI(name: "Text", schema: try Schema(instance: "{\"type\": \"object\"}"))
      ]
    )
    let processor = MessageProcessor(
      catalogs: [catalogV09, catalogV10],
      actionHandler: handler
    )
    let payload = try JSONValue.parse(
      """
      {
        "version": "1.0",
        "updateComponents": {
          "surfaceId": "missing-surface",
          "components": [
            { "id": "root", "component": "Text" }
          ]
        }
      }
      """
    )
    processor.process(payload: payload)
    let capturedError = try #require(handler.capturedErrors.first)
    #expect(capturedError.version == .v10)
  }

  @Test func incompatibleCatalogReferencedInComponentOrCallReportsIncompatibleVersion() throws {
    let openSchema = try Schema(instance: "{\"type\": \"object\"}")
    let v10Catalog = Catalog(
      id: "cat-v10",
      protocolVersion: .v10,
      components: [AnyComponentAPI(name: "Text", schema: openSchema)]
    )
    let v09Catalog = Catalog(
      id: "cat-v09",
      protocolVersion: .v09,
      components: [AnyComponentAPI(name: "LegacyWidget", schema: openSchema)],
      functions: [TestNamedFunction(name: "legacyFn", schema: openSchema)]
    )
    let processor = MessageProcessor(catalogs: [v10Catalog, v09Catalog])
    try processor.processMessages(
      try JSONValue.parse(
        """
        {
          "version": "1.0",
          "createSurface": {
            "surfaceId": "s1",
            "catalogId": "cat-v10"
          }
        }
        """
      )
    )

    let expectedMessage =
      "Catalog 'cat-v09' (version v0.9) is incompatible with surface version 1.0."

    do {
      try processor.processMessages(
        try JSONValue.parse(
          """
          {
            "version": "1.0",
            "updateComponents": {
              "surfaceId": "s1",
              "components": [
                { "id": "root", "component": "LegacyWidget", "catalogId": "cat-v09" }
              ]
            }
          }
          """
        )
      )
      Issue.record("Expected A2UICatalogError for incompatible component catalog")
    } catch let error as A2UICatalogError {
      #expect(error.message == expectedMessage)
      #expect(error.details.first?.code == "INCOMPATIBLE_CATALOG_VERSION")
      #expect(error.details.first?.path == "catalogId")
    }

    do {
      try processor.processMessages(
        try JSONValue.parse(
          """
          {
            "version": "1.0",
            "updateComponents": {
              "surfaceId": "s1",
              "components": [
                { "id": "root", "component": "LegacyWidget", "@catalogId": "cat-v09" }
              ]
            }
          }
          """
        )
      )
      Issue.record("Expected A2UICatalogError for incompatible @catalogId component catalog")
    } catch let error as A2UICatalogError {
      #expect(error.message == expectedMessage)
      #expect(error.details.first?.code == "INCOMPATIBLE_CATALOG_VERSION")
      #expect(error.details.first?.path == "@catalogId")
    }

    do {
      try processor.processMessages(
        try JSONValue.parse(
          """
          {
            "version": "1.0",
            "updateComponents": {
              "surfaceId": "s1",
              "components": [
                {
                  "id": "root",
                  "component": "Text",
                  "text": { "@call": "legacyFn", "catalogId": "cat-v09", "args": {} }
                }
              ]
            }
          }
          """
        )
      )
      Issue.record("Expected A2UICatalogError for incompatible function catalog")
    } catch let error as A2UICatalogError {
      #expect(error.message == expectedMessage)
      #expect(error.details.first?.code == "INCOMPATIBLE_CATALOG_VERSION")
      #expect(error.details.first?.path == "functions.legacyFn.catalogId")
    }
  }

  @Test func unknownPrefixedCatalogIDReportsCatalogNotFound() throws {
    let openSchema = try Schema(instance: "{\"type\": \"object\"}")
    let v10Catalog = Catalog(
      id: "cat-v10",
      protocolVersion: .v10,
      components: [AnyComponentAPI(name: "Text", schema: openSchema)]
    )
    let processor = MessageProcessor(catalogs: [v10Catalog])
    try processor.processMessages(
      try JSONValue.parse(
        """
        {
          "version": "1.0",
          "createSurface": {
            "surfaceId": "s1",
            "catalogId": "cat-v10"
          }
        }
        """
      )
    )

    do {
      try processor.processMessages(
        try JSONValue.parse(
          """
          {
            "version": "1.0",
            "updateComponents": {
              "surfaceId": "s1",
              "components": [
                { "id": "root", "component": "Text", "@catalogId": "missing-cat" }
              ]
            }
          }
          """
        )
      )
      Issue.record("Expected A2UICatalogError for unknown @catalogId component catalog")
    } catch let error as A2UICatalogError {
      #expect(error.message == "Catalog not found: missing-cat")
      #expect(error.details.first?.code == "CATALOG_NOT_FOUND")
      #expect(error.details.first?.path == "@catalogId")
    }
  }

  @Test func duplicateCatalogIDLastWinsReportsIncompatibleCatalogVersion() throws {
    let openSchema = try Schema(instance: "{\"type\": \"object\"}")
    let v10DefaultCatalog = Catalog(
      id: "default-v10",
      protocolVersion: .v10,
      components: [AnyComponentAPI(name: "Text", schema: openSchema)]
    )
    let v10SharedCatalog = Catalog(
      id: "shared-cat",
      protocolVersion: .v10,
      components: [AnyComponentAPI(name: "SharedWidget", schema: openSchema)]
    )
    let v09SharedCatalog = Catalog(
      id: "shared-cat",
      protocolVersion: .v09,
      components: [AnyComponentAPI(name: "SharedWidget", schema: openSchema)]
    )
    let processor = MessageProcessor(
      catalogs: [v10DefaultCatalog, v10SharedCatalog, v09SharedCatalog]
    )
    try processor.processMessages(
      try JSONValue.parse(
        """
        {
          "version": "1.0",
          "createSurface": {
            "surfaceId": "s1",
            "catalogId": "default-v10"
          }
        }
        """
      )
    )

    do {
      try processor.processMessages(
        try JSONValue.parse(
          """
          {
            "version": "1.0",
            "updateComponents": {
              "surfaceId": "s1",
              "components": [
                { "id": "root", "component": "SharedWidget", "@catalogId": "shared-cat" }
              ]
            }
          }
          """
        )
      )
      Issue.record("Expected A2UICatalogError for overridden incompatible catalog")
    } catch let error as A2UICatalogError {
      #expect(
        error.message
          == "Catalog 'shared-cat' (version v0.9) is incompatible with surface version 1.0."
      )
      #expect(error.details.first?.code == "INCOMPATIBLE_CATALOG_VERSION")
      #expect(error.details.first?.path == "@catalogId")
    }
  }

  @Test func outboundActionEmitsCatalogIDOnlyForNonDefaultComponents() throws {
    let openSchema = try Schema(instance: "{\"type\": \"object\"}")
    let containerSchema = try Schema(
      instance: """
        {
          "type": "object",
          "properties": {
            "id": { "type": "string" },
            "component": { "type": "string" },
            "children": {
              "$ref": "\(A2UICommonSchema.v10URI(for: "ChildList"))"
            }
          }
        }
        """,
      remoteSchemas: A2UICommonSchema.allSchemas
    )
    let catA = Catalog(
      id: "cat-a",
      protocolVersion: .v10,
      components: [
        AnyComponentAPI(name: "Container", schema: containerSchema),
        AnyComponentAPI(name: "Button", schema: openSchema),
      ]
    )
    let catB = Catalog(
      id: "cat-b",
      protocolVersion: .v10,
      components: [AnyComponentAPI(name: "Button", schema: openSchema)]
    )
    let processor = MessageProcessor(catalogs: [catA, catB])
    var capturedActions: [RendererAction] = []
    processor.outboundListener = { message in
      MainActor.assumeIsolated {
        if case .action(let action) = message {
          capturedActions.append(action)
        }
      }
    }

    try processor.processMessages(
      try JSONValue.parse(
        """
        [
          {
            "version": "1.0",
            "createSurface": { "surfaceId": "s1", "catalogId": "cat-a" }
          },
          {
            "version": "1.0",
            "updateComponents": {
              "surfaceId": "s1",
              "components": [
                {
                  "id": "root",
                  "component": "Container",
                  "children": ["explicit_default", "custom_btn"]
                },
                { "id": "explicit_default", "component": "Button", "@catalogId": "cat-a" },
                { "id": "custom_btn", "component": "Button", "@catalogId": "cat-b" }
              ]
            }
          }
        ]
        """
      )
    )

    let surface = try #require(processor.surfaceGroupModel["s1"])
    surface.componentsModel.addComponent(
      ComponentModel(id: "empty_cat_btn", type: "Button", catalogID: "", properties: [:])
    )

    let eventPayload: JSONValue = .object(["event": .object(["name": .string("tap")])])
    try surface.dispatchAction(eventPayload, sourceComponentID: "root")
    try surface.dispatchAction(eventPayload, sourceComponentID: "explicit_default")
    try surface.dispatchAction(eventPayload, sourceComponentID: "custom_btn")
    try surface.dispatchAction(eventPayload, sourceComponentID: "empty_cat_btn")

    #expect(capturedActions.map(\.catalogID) == [nil, nil, "cat-b", nil])
  }

  @Test func outboundActionEmitsCatalogIDOnDefaultlessSurface() throws {
    let openSchema = try Schema(instance: "{\"type\": \"object\"}")
    let catB = Catalog(
      id: "cat-b",
      protocolVersion: .v10,
      components: [AnyComponentAPI(name: "Button", schema: openSchema)]
    )
    let processor = MessageProcessor(catalogs: [catB])
    var capturedActions: [RendererAction] = []
    processor.outboundListener = { message in
      MainActor.assumeIsolated {
        if case .action(let action) = message {
          capturedActions.append(action)
        }
      }
    }

    try processor.processMessages(
      try JSONValue.parse(
        """
        [
          {
            "version": "1.0",
            "createSurface": { "surfaceId": "s2" }
          },
          {
            "version": "1.0",
            "updateComponents": {
              "surfaceId": "s2",
              "components": [
                { "id": "root", "component": "Button", "@catalogId": "cat-b" }
              ]
            }
          }
        ]
        """
      )
    )

    let surface = try #require(processor.surfaceGroupModel["s2"])
    try surface.dispatchAction(
      .object(["event": .object(["name": .string("tap")])]),
      sourceComponentID: "root"
    )

    #expect(capturedActions.count == 1)
    #expect(capturedActions.first?.catalogID == "cat-b")
  }

  @Test func outboundActionPreservesSourceCatalogWhenReplacedDuringPendingAgentCall() async throws {
    let openSchema = try Schema(instance: "{\"type\": \"object\"}")
    let catA = Catalog(
      id: "cat-a",
      protocolVersion: .v10,
      components: [AnyComponentAPI(name: "Button", schema: openSchema)]
    )
    let catB = Catalog(
      id: "cat-b",
      protocolVersion: .v10,
      components: [AnyComponentAPI(name: "Button", schema: openSchema)],
      functions: [
        SchemaOnlyFunction(
          api: FunctionAPI(
            name: "mintToken",
            returnType: .string,
            schema: openSchema
          )
        )
      ]
    )
    let processor = MessageProcessor(catalogs: [catA, catB])
    var capturedActions: [RendererAction] = []
    var capturedCallID: String?
    processor.outboundListener = { message in
      MainActor.assumeIsolated {
        switch message {
        case .action(let action):
          capturedActions.append(action)
        case .callAgentFunction(let call):
          capturedCallID = call.functionCallID
        default:
          break
        }
      }
    }

    processor.process(
      message: try parse(
        """
        {
          "version": "1.0",
          "createSurface": {
            "surfaceId": "s1",
            "catalogId": "cat-a",
            "components": [
              { "id": "root", "component": "Button", "@catalogId": "cat-b" }
            ]
          }
        }
        """))

    let surface = try #require(processor.surfaceGroupModel.surfacesMap["s1"])
    try surface.dispatchAction(
      .object([
        "event": .object([
          "name": .string("checkout"),
          "context": .object([
            "token": .object([
              "@call": .string("mintToken"),
              "catalogId": .string("cat-b"),
              "args": .object([:]),
            ])
          ]),
        ])
      ]),
      sourceComponentID: "root"
    )

    for _ in 0..<40 where capturedCallID == nil {
      try await Task.sleep(nanoseconds: 5_000_000)
    }
    let callID = try #require(capturedCallID)

    // Replace `root` with a default-catalog (`cat-a`) component while `mintToken` is pending.
    processor.process(
      message: try parse(
        """
        {
          "version": "1.0",
          "updateComponents": {
            "surfaceId": "s1",
            "components": [
              { "id": "root", "component": "Button" }
            ]
          }
        }
        """))

    // Answer the pending agent call.
    processor.process(
      message: try parse(
        """
        {
          "version": "1.0",
          "agentFunctionResponse": {
            "functionCallId": "\(callID)",
            "value": "t-99"
          }
        }
        """))

    for _ in 0..<40 where capturedActions.isEmpty {
      try await Task.sleep(nanoseconds: 5_000_000)
    }
    #expect(capturedActions.count == 1)
    #expect(capturedActions.first?.catalogID == "cat-b")
  }
}

private struct TestAddFunction: FunctionImplementation {
  let api: FunctionAPI

  init(schema: Schema) {
    self.api = FunctionAPI(name: "add", returnType: .number, schema: schema)
  }

  func evaluate(arguments: [String: JSONValue], context: DataContext) throws -> JSONValue {
    .null
  }
}

private struct TestNamedFunction: FunctionImplementation {
  let api: FunctionAPI

  init(name: String, schema: Schema) {
    self.api = FunctionAPI(name: name, returnType: .any, schema: schema)
  }

  func evaluate(arguments: [String: JSONValue], context: DataContext) throws -> JSONValue {
    .null
  }
}

private struct TestEchoFunction: FunctionImplementation {
  let api: FunctionAPI

  init(schema: Schema) {
    self.api = FunctionAPI(
      name: "echo",
      returnType: .string,
      schema: schema,
      allowedCallers: .rendererOrAgent
    )
  }

  func evaluate(arguments: [String: JSONValue], context: DataContext) throws -> JSONValue {
    arguments["text"] ?? .null
  }
}

private struct TestOpenURLFunction: FunctionImplementation {
  let api: FunctionAPI

  init(schema: Schema) {
    self.api = FunctionAPI(
      name: "openUrl",
      returnType: .void,
      schema: schema,
      allowedCallers: .rendererOnly,
      requiresUserActivation: true
    )
  }

  func evaluate(arguments: [String: JSONValue], context: DataContext) throws -> JSONValue {
    .null
  }
}

private struct TestUserActivationFunction: FunctionImplementation {
  let api: FunctionAPI

  init(schema: Schema, allowedCallers: AllowedCallers) {
    self.api = FunctionAPI(
      name: "openUrl",
      returnType: .void,
      schema: schema,
      allowedCallers: allowedCallers,
      requiresUserActivation: true
    )
  }

  func evaluate(arguments: [String: JSONValue], context: DataContext) throws -> JSONValue {
    .null
  }
}

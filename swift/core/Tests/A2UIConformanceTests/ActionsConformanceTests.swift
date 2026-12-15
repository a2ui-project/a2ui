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
import BasicCatalog
import Foundation
import JSONSchema
import OrderedCollections
import OrderedJSON
import Testing

private final class RecordingOpenURLHandler: OpenURLHandler, @unchecked Sendable {
  var openedURLs: [URL] = []

  func open(_ url: URL) {
    openedURLs.append(url)
  }
}

private final class OutboundCapture: @unchecked Sendable {
  var actions: [RendererAction] = []
  var errors: [RendererError] = []
}

private final class ActionTestFunction: FunctionImplementation, Sendable {
  let api: FunctionAPI
  private let block: @MainActor @Sendable ([String: JSONValue], DataContext) throws -> JSONValue

  init(
    name: String,
    block: @escaping @MainActor @Sendable ([String: JSONValue], DataContext) throws -> JSONValue
  ) throws {
    let emptySchema = try Schema(instance: "{}")
    self.api = FunctionAPI(
      name: name,
      returnType: .any,
      schema: emptySchema
    )
    self.block = block
  }

  @MainActor
  func evaluate(arguments: [String: JSONValue], context: DataContext) throws -> JSONValue {
    try block(arguments, context)
  }
}

/// Runs the shared `conformance/core/actions.yaml` suite.
@MainActor
struct ActionsConformanceTests {
  private static let knownCaseKeys: Set<String> = [
    "action",
    "actionPayload",
    "dataModel",
    "expectDataModel",
    "expectDispatched",
    "expectError",
    "metadata",
    "protocolVersion",
    "scope",
    "sourceComponentId",
    "surfaceId",
    "userActivation",
  ]

  private static let knownExpectErrorKeys: Set<String> = [
    "category",
    "code",
    "message",
    "path",
    "surfaceId",
  ]

  private static let knownExpectDispatchedKeys: Set<String> = [
    "context",
    "metadata",
    "name",
    "sourceComponentId",
    "surfaceId",
    "timestampIso8601",
    "userMessage",
  ]

  @Test(arguments: ConformanceTestHelper.cases("core/actions.yaml"))
  func actionsConformance(_ conformanceCase: ConformanceCase) throws {
    try ConformanceManifest.run(conformanceCase) {
      let testCase = conformanceCase.rawDictionary
      let action = testCase["action"] as? String ?? ""
      guard action == "dispatch_action" else {
        throw UnknownConformanceKeyError(
          "[\(conformanceCase.name)] Unknown actions.yaml action '\(action)'"
        )
      }
      try runDispatchActionCase(testCase, name: conformanceCase.name)
    }
  }

  private func runDispatchActionCase(_ testCase: [String: Any], name: String) throws {
    try ConformanceTestHelper.assertKnownKeys(
      testCase,
      Self.knownCaseKeys,
      "actions.yaml case '\(name)'"
    )
    let versionStr = testCase["protocolVersion"] as? String ?? "v0.9"
    let protocolVersion = A2UIProtocolVersion(lenientRawValue: versionStr) ?? .v09
    let surfaceID = testCase["surfaceId"] as? String ?? "default"
    let sourceComponentID = testCase["sourceComponentId"] as? String ?? "comp"
    let userActivation = testCase["userActivation"] as? Bool ?? true
    let scope = testCase["scope"] as? String ?? "/"
    let index = extractTrailingIndex(from: scope)

    let initialData: JSONValue =
      (testCase["dataModel"] ?? testCase["data_model"]).map {
        ConformanceTestHelper.toJSONValue($0)
      } ?? .object([:])
    let rawAction =
      (testCase["actionPayload"] ?? testCase["action_data"]).map {
        ConformanceTestHelper.toJSONValue($0)
      } ?? .null
    let callMetadataJSON = testCase["metadata"].map { ConformanceTestHelper.toJSONValue($0) }
    let overrideMeta = callMetadataJSON?.objectValue.map {
      Dictionary(uniqueKeysWithValues: $0.map { ($0.key, $0.value) })
    }

    let openURLHandler = RecordingOpenURLHandler()
    let baseCatalog = BasicCatalog.makeCatalog(
      version: protocolVersion,
      openURLHandler: openURLHandler
    )
    let testFunctions = try makeConformanceFunctions(baseFunctions: baseCatalog.functions.values)
    let catalog = Catalog(
      id: baseCatalog.id,
      protocolVersion: baseCatalog.protocolVersion,
      components: Array(baseCatalog.components.values),
      functions: testFunctions,
      themeSchema: baseCatalog.themeSchema
    )
    let processor = MessageProcessor(catalog: catalog)
    let capture = OutboundCapture()
    processor.outboundListener = { message in
      switch message {
      case .action(let action):
        capture.actions.append(action)
      case .error(let error):
        capture.errors.append(error)
      case .callAgentFunction, .rendererFunctionResponse:
        break
      }
    }

    let createMessage: JSONValue = .object([
      "version": .string(protocolVersion.rawValue),
      "createSurface": .object([
        "surfaceId": .string(surfaceID),
        "catalogId": .string(catalog.id),
      ]),
    ])
    try processor.processMessages(createMessage)
    let surface = try #require(
      processor.surfaceGroupModel[surfaceID],
      "\(name): expected surface '\(surfaceID)' to be created"
    )
    surface.dataModel.set("/", value: initialData)

    if let expectErrorDict = testCase["expectError"] as? [String: Any],
      expectErrorDict["category"] as? String == "ValidationError"
    {
      try ConformanceTestHelper.assertKnownKeys(
        expectErrorDict,
        Self.knownExpectErrorKeys,
        "actions.yaml expectError in '\(name)'",
        allowMetadata: false
      )
      #expect(throws: A2UIValidationError.self, "\(name): expected metadata validation error") {
        try surface.dispatchAction(
          rawAction,
          sourceComponentID: sourceComponentID,
          scope: scope,
          index: index,
          metadata: overrideMeta,
          userActivation: userActivation
        )
      }
      #expect(capture.actions.isEmpty, "\(name): invalid metadata must dispatch nothing")
      #expect(capture.errors.isEmpty, "\(name): invalid metadata must not emit outbound error")
      return
    }

    try surface.dispatchAction(
      rawAction,
      sourceComponentID: sourceComponentID,
      scope: scope,
      index: index,
      metadata: overrideMeta,
      userActivation: userActivation
    )

    try verifyActionOutcome(
      testCase: testCase,
      dispatchedActions: capture.actions,
      model: surface.dataModel,
      capturedErrors: capture.errors,
      openURLHandler: openURLHandler,
      userActivation: userActivation,
      rawAction: rawAction,
      name: name
    )
  }

  private func makeConformanceFunctions(
    baseFunctions: some Sequence<any FunctionImplementation>
  ) throws -> [any FunctionImplementation] {
    var functions = Array(baseFunctions)
    functions.append(
      try ActionTestFunction(name: "incrementCounter") { args, context in
        guard let path = args["path"]?.stringValue else { return .null }
        let step = args["step"]?.intValue ?? 1
        let current = context.dataModel.get(path)?.intValue ?? 0
        context.set(path, value: .integer(current + step))
        return .integer(current + step)
      }
    )
    functions.append(
      try ActionTestFunction(name: "failingAction") { _, _ in
        throw FunctionError.executionFailed(
          name: "failingAction", message: "Simulated action error")
      }
    )
    return functions
  }

  private func extractTrailingIndex(from scope: String) -> Int? {
    guard let lastSegment = scope.split(separator: "/").last else { return nil }
    return Int(lastSegment)
  }

  private func verifyActionOutcome(
    testCase: [String: Any],
    dispatchedActions: [RendererAction],
    model: DataModel,
    capturedErrors: [RendererError],
    openURLHandler: RecordingOpenURLHandler,
    userActivation: Bool,
    rawAction: JSONValue,
    name: String
  ) throws {
    if rawAction["functionCall"]?["@call"]?.stringValue == "openUrl"
      || rawAction["functionCall"]?["call"]?.stringValue == "openUrl"
    {
      if userActivation && testCase["expectError"] == nil {
        if let expectedURL = rawAction["functionCall"]?["args"]?["url"]?.stringValue
          .flatMap(URL.init(string:))
        {
          #expect(
            openURLHandler.openedURLs == [expectedURL],
            "\(name): expected real OpenURLFunction handler to open URL"
          )
        }
      } else {
        #expect(
          openURLHandler.openedURLs.isEmpty,
          "\(name): denied or failing openUrl must not invoke OpenURLHandler"
        )
      }
    }

    if let expectDataModel = testCase["expectDataModel"] {
      #expect(
        model.data == ConformanceTestHelper.toJSONValue(expectDataModel),
        "\(name): dataModel mismatch"
      )
    }

    if let expectErrorDict = testCase["expectError"] as? [String: Any] {
      try ConformanceTestHelper.assertKnownKeys(
        expectErrorDict,
        Self.knownExpectErrorKeys,
        "actions.yaml expectError in '\(name)'",
        allowMetadata: false
      )
      assertActionErrorMatches(
        capturedErrors: capturedErrors,
        expectError: expectErrorDict,
        name: name
      )
    } else {
      #expect(capturedErrors.isEmpty, "\(name): unexpected action errors \(capturedErrors)")
    }

    if testCase["expectDispatched"] is NSNull {
      #expect(
        dispatchedActions.isEmpty,
        "\(name): expected no dispatched action, got \(dispatchedActions)"
      )
      return
    }

    guard let rawExpected = testCase["expectDispatched"] ?? testCase["expected"],
      case .object(let expDict) = ConformanceTestHelper.toJSONValue(rawExpected)
    else {
      return
    }
    try ConformanceTestHelper.assertKnownKeys(
      expDict,
      Self.knownExpectDispatchedKeys,
      "actions.yaml expectDispatched in '\(name)'",
      allowMetadata: false
    )
    #expect(dispatchedActions.count == 1, "\(name): expected exactly one dispatched action")
    try assertDispatchedActionMatches(
      dispatched: dispatchedActions.first,
      expected: expDict,
      name: name
    )
  }

  private func assertActionErrorMatches(
    capturedErrors: [RendererError],
    expectError: [String: Any],
    name: String
  ) {
    guard let lastError = capturedErrors.last else {
      Issue.record("\(name): expected action error but none was captured")
      return
    }
    let expected = ConformanceExpectRendererError(
      code: expectError["code"] as? String,
      surfaceID: expectError["surfaceId"] as? String,
      functionCallID: nil,
      path: expectError["path"] as? String,
      message: expectError["message"] as? String
    )
    ConformanceTestHelper.assertRendererErrorMatches(lastError, expected: expected, context: name)
  }

  private func assertDispatchedActionMatches(
    dispatched: RendererAction?,
    expected expDict: OrderedDictionary<String, JSONValue>,
    name: String
  ) throws {
    guard let dispatched else {
      Issue.record("\(name): expected dispatched action but got nil")
      return
    }
    if let expName = expDict["name"]?.stringValue {
      #expect(dispatched.name == expName, "\(name): event name mismatch")
    }
    if let expSurfaceID = expDict["surfaceId"]?.stringValue {
      #expect(dispatched.surfaceID == expSurfaceID, "\(name): surfaceId mismatch")
    }
    if let expSourceID = expDict["sourceComponentId"]?.stringValue {
      #expect(dispatched.sourceComponentID == expSourceID, "\(name): sourceComponentId mismatch")
    }
    if expDict["timestampIso8601"]?.boolValue == true {
      let parsed = ISO8601DateFormatter().date(from: dispatched.timestamp)
      #expect(
        parsed != nil, "\(name): expected valid ISO8601 timestamp, got '\(dispatched.timestamp)'")
    }
    if let expCtx = expDict["context"]?.objectValue {
      var actualOrdered: OrderedDictionary<String, JSONValue> = [:]
      for key in expCtx.keys {
        actualOrdered[key] = dispatched.context[key]
      }
      #expect(
        dispatched.context.count == expCtx.count,
        "\(name): event context key count mismatch: got \(dispatched.context), expected \(expCtx)"
      )
      #expect(
        JSONValue.object(actualOrdered) == JSONValue.object(expCtx),
        "\(name): event context mismatch: got \(dispatched.context), expected \(expCtx)"
      )
    }
    if let expMsg = expDict["userMessage"]?.stringValue {
      #expect(dispatched.userMessage == expMsg, "\(name): userMessage mismatch")
    }
    if let expMeta = expDict["metadata"] {
      if expMeta == .null {
        #expect(dispatched.metadata == nil, "\(name): action metadata should be nil")
      } else {
        let expectedMetaDict = try MetadataValidator.validate(
          expMeta,
          pathPrefix: "action.metadata"
        )
        #expect(
          MetadataValidator.areEqual(dispatched.metadata, expectedMetaDict),
          "\(name): action metadata mismatch"
        )
      }
    }
  }
}

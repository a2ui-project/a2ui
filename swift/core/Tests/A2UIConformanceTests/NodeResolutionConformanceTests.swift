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
import BasicCatalog
import Foundation
import JSONSchema
import OrderedCollections
import OrderedJSON
import Testing

private final class NodeResolutionActionCapture: ActionHandling, @unchecked Sendable {
  var events: [ResolvedAction] = []
  var errors: [RendererError] = []
  var functionCalls: [(name: String, args: [String: JSONValue])] = []

  func clearStep() {
    events.removeAll()
    errors.removeAll()
    functionCalls.removeAll()
  }

  func handle(action: ResolvedAction, from surfaceID: String) {
    events.append(action)
  }

  func handle(error: RendererError, from surfaceID: String) {
    errors.append(error)
  }
}

@MainActor
private final class WatchedBoxState {
  let box: NodeBox
  var lastPath: String
  var lastPropsRevision: UInt64
  var lastMetadataRevision: UInt64
  var lastDisposeCount: Int

  init(box: NodeBox, path: String) {
    self.box = box
    self.lastPath = path
    self.lastPropsRevision = box.propsRevision
    self.lastMetadataRevision = box.metadataRevision
    self.lastDisposeCount = box.disposeCount
  }
}

private final class RecordingFunctionImplementation: FunctionImplementation, @unchecked Sendable {
  let api: FunctionAPI
  private let base: (any FunctionImplementation)?
  private let capture: NodeResolutionActionCapture

  init(
    api: FunctionAPI,
    base: (any FunctionImplementation)?,
    capture: NodeResolutionActionCapture
  ) {
    self.api = api
    self.base = base
    self.capture = capture
  }

  func evaluate(arguments: [String: JSONValue], context: DataContext) throws -> JSONValue {
    capture.functionCalls.append((name: api.name, args: arguments))
    return try base?.evaluate(arguments: arguments, context: context) ?? .null
  }
}

/// Runs the shared `conformance/core/node_resolution.yaml` suite.
@MainActor
struct NodeResolutionConformanceTests {
  static let placeholderKnownIssues: [String: String] = [:]

  private static let knownCaseKeys: Set<String> = [
    "action",
    "expect",
    "fixture",
    "steps",
  ]

  private static let knownStepKeys: Set<String> = [
    "component_id",
    "components",
    "expect",
    "messages",
    "metadata",
    "node",
    "op",
    "path",
    "property",
    "value",
  ]

  private static let knownExpectKeys: Set<String> = [
    "created_emissions",
    "data",
    "destroyed",
    "emissions",
    "errors",
    "events",
    "functions",
    "metadata_emissions",
    "nodes",
    "replaced_nodes",
    "same_nodes",
  ]

  private static let knownNodeSpecKeys: Set<String> = [
    "component_id",
    "data_path",
    "isValid",
    "metadata",
    "props",
    "state",
    "type",
    "validationErrors",
    "validationResults",
  ]

  @Test(arguments: ConformanceTestHelper.cases("core/node_resolution.yaml"))
  func nodeResolutionConformance(_ conformanceCase: ConformanceCase) throws {
    let knownIssueReason = Self.placeholderKnownIssues[conformanceCase.name]
    try ConformanceManifest.run(conformanceCase, knownIssueReason: knownIssueReason) {
      try runResolveNodesCase(conformanceCase.rawDictionary)
    }
  }

  private func runResolveNodesCase(_ testCase: [String: Any]) throws {
    let name = testCase["name"] as? String ?? "<unnamed>"
    try ConformanceTestHelper.assertKnownKeys(
      testCase,
      Self.knownCaseKeys,
      "node_resolution.yaml case '\(name)'"
    )
    let action = testCase["action"] as? String ?? ""
    guard action == "resolve_nodes" else {
      throw UnknownConformanceKeyError("[\(name)] Unknown node_resolution.yaml action '\(action)'")
    }
    let fixturePath = try #require(
      testCase["fixture"] as? String,
      "[\(name)] Missing fixture path"
    )
    let fixtureRaw = try ConformanceTestHelper.loadYAML(filename: fixturePath)
    let fixture = try #require(fixtureRaw as? [String: Any], "[\(name)] Invalid fixture YAML")

    let fixtureCatalog = fixture["catalog"] as? String ?? ""
    let isV10 = fixtureCatalog.contains("/v1/") || fixtureCatalog.contains("v1_0")
    let version: A2UIProtocolVersion = isV10 ? .v10 : .v091

    let capture = NodeResolutionActionCapture()
    let catalogs = try buildNodeResolutionCatalogs(
      capture: capture,
      version: version,
      fixtureCatalog: fixtureCatalog
    )
    let processor = MessageProcessor(
      catalogs: catalogs,
      actionHandler: capture,
      validationConfig: .relaxed
    )
    if (fixture["surface"] as? Bool) != false {
      let surface = SurfaceViewModel(
        surfaceID: "s",
        catalogs: catalogs,
        defaultCatalogID: "basic",
        actionHandler: capture,
        protocolVersion: version
      )
      processor.surfaceGroupModel.addSurface(surface)
      applyFixture(fixture, to: surface)
    }

    var watchedBoxes: [ObjectIdentifier: WatchedBoxState] = [:]
    if let initialExpect = testCase["expect"] as? [String: Any] {
      try assertStepExpectations(
        initialExpect,
        surface: processor.surfaceGroupModel["s"],
        beforeNodes: [:],
        watchedBoxes: &watchedBoxes,
        capture: capture,
        caseName: name,
        stepContext: "initial"
      )
    }

    let steps = (testCase["steps"] as? [[String: Any]]) ?? []
    for (stepIndex, step) in steps.enumerated() {
      let beforeNodes = collectMountedNodes(
        from: processor.surfaceGroupModel["s"]?.rootNode,
        caseName: name,
        stepContext: "before step \(stepIndex)"
      )
      for (path, node) in beforeNodes {
        let id = node.identity
        if let state = watchedBoxes[id] {
          state.lastPath = path
          state.lastPropsRevision = node.box.propsRevision
          state.lastMetadataRevision = node.box.metadataRevision
          state.lastDisposeCount = node.box.disposeCount
        } else {
          watchedBoxes[id] = WatchedBoxState(box: node.box, path: path)
        }
      }
      capture.clearStep()
      try executeStep(step, processor: processor, caseName: name)
      if let stepExpect = step["expect"] as? [String: Any] {
        let op = step["op"] as? String ?? ""
        try assertStepExpectations(
          stepExpect,
          surface: processor.surfaceGroupModel["s"],
          beforeNodes: beforeNodes,
          watchedBoxes: &watchedBoxes,
          capture: capture,
          caseName: name,
          stepContext: "step \(stepIndex) (\(op))"
        )
      }
    }
  }

  private func buildNodeResolutionCatalogs(
    capture: NodeResolutionActionCapture,
    version: A2UIProtocolVersion,
    fixtureCatalog: String
  ) throws -> [AnyCatalog] {
    let baseCatalog = BasicCatalog.makeCatalog(version: version)
    let wrappedFunctions: [any FunctionImplementation] = baseCatalog.functions.values.map { fn in
      RecordingFunctionImplementation(api: fn.api, base: fn, capture: capture)
    }
    var components = Array(baseCatalog.components.values)
    if version != .v10, let tabsSchema = try? makeTabsComponentSchema() {
      components.append(AnyComponentAPI(name: "Tabs", schema: tabsSchema))
    }
    let versionString = version == .v10 ? "1.0" : "v0.9.1"
    // A test catalog under test_data/ adds its components to the basic ones.
    if fixtureCatalog.hasPrefix("test_data/") {
      let testCatalog = ConformanceTestHelper.buildCatalog(
        catalogSchema: try ConformanceTestHelper.loadJSON(filename: fixtureCatalog),
        commonTypes: try ConformanceTestHelper.commonTypesSchema(forProtocolVersion: versionString)
      )
      components += testCatalog.components.values
    }
    return ["basic", baseCatalog.id].map { id in
      Catalog(
        id: id,
        protocolVersion: versionString,
        components: components,
        functions: wrappedFunctions,
        themeSchema: baseCatalog.themeSchema
      ).eraseToAnyCatalog()
    }
  }

  private func makeTabsComponentSchema() throws -> Schema {
    try Schema(
      instance: """
        {
          "type": "object",
          "properties": {
            "tabs": {
              "type": "array",
              "items": {
                "type": "object",
                "properties": {
                  "title": { "$ref": "common_types.json#/$defs/DynamicString" },
                  "child": { "$ref": "common_types.json#/$defs/ComponentId" }
                }
              }
            }
          }
        }
        """
    )
  }

  private func applyFixture(_ fixture: [String: Any], to surface: SurfaceViewModel) {
    if let rawData = fixture["data"] as? [String: Any] {
      for (key, val) in rawData {
        surface.dataModel.set("/\(key)", value: ConformanceTestHelper.toJSONValue(val))
      }
    }
    if let rawComponents = fixture["components"] as? [[String: Any]] {
      applyComponentDicts(rawComponents, to: surface)
    }
  }

  private func applyComponentDicts(_ rawComponents: [[String: Any]], to surface: SurfaceViewModel) {
    var models: [ComponentModel] = []
    for compDict in rawComponents {
      guard let id = compDict["id"] as? String,
        let type = compDict["component"] as? String
      else { continue }
      var props: [String: JSONValue] = [:]
      for (key, val) in compDict
      where key != "id" && key != "component" && key != "catalogId" && key != "metadata" {
        props[key] = ConformanceTestHelper.toJSONValue(val)
      }
      let metadata = compDict["metadata"].flatMap { rawMeta in
        try? MetadataValidator.validate(ConformanceTestHelper.toJSONValue(rawMeta))
      }
      models.append(
        ComponentModel(
          id: id,
          type: type,
          catalogID: compDict["catalogId"] as? String,
          properties: props,
          metadata: metadata
        )
      )
    }
    if !models.isEmpty {
      surface.componentsModel.applyBatch(adding: models)
    }
  }

  private func executeStep(
    _ step: [String: Any],
    processor: MessageProcessor,
    caseName: String
  ) throws {
    try ConformanceTestHelper.assertKnownKeys(
      step,
      Self.knownStepKeys,
      "node_resolution.yaml step in '\(caseName)'",
      allowMetadata: false
    )
    let op = step["op"] as? String ?? ""
    switch op {
    case "write":
      executeWriteStep(step, surface: processor.surfaceGroupModel["s"], caseName: caseName)
    case "set_data":
      if let path = step["path"] as? String {
        let value = ConformanceTestHelper.toJSONValue(step["value"] as Any)
        processor.surfaceGroupModel["s"]?.dataModel.set(path, value: value)
      }
    case "update_components":
      if let comps = step["components"] as? [[String: Any]],
        let surface = processor.surfaceGroupModel["s"]
      {
        applyComponentDicts(comps, to: surface)
      }
    case "remove_component":
      if let compID = step["component_id"] as? String {
        processor.surfaceGroupModel["s"]?.componentsModel.removeComponent(compID)
      }
    case "process_messages":
      if let rawMessages = step["messages"] {
        try processor.processMessages(ConformanceTestHelper.toJSONValue(rawMessages))
      }
    case "invoke":
      executeInvokeStep(step, surface: processor.surfaceGroupModel["s"], caseName: caseName)
    case "dispose":
      processor.surfaceGroupModel.removeSurface(id: "s")
    default:
      throw UnknownConformanceKeyError("[\(caseName)] Unknown node_resolution step op '\(op)'")
    }
  }

  private func executeWriteStep(
    _ step: [String: Any],
    surface: SurfaceViewModel?,
    caseName: String
  ) {
    guard let surface,
      let nodePath = step["node"] as? String,
      let propKey = step["property"] as? String,
      let node = findNodeByPath(nodePath, from: surface.rootNode, surface: surface)
    else {
      Issue.record("[\(caseName)] write step could not locate node or surface")
      return
    }
    let jsonVal = ConformanceTestHelper.toJSONValue(step["value"] as Any)
    if let strBinding = node.properties[propKey] as? DataBinding<String>,
      let str = jsonVal.stringValue
    {
      strBinding.set(str)
    } else if let boolBinding = node.properties[propKey] as? DataBinding<Bool>,
      let boolVal = jsonVal.boolValue
    {
      boolBinding.set(boolVal)
    } else if let numBinding = node.properties[propKey] as? DataBinding<Double>,
      let numVal = jsonVal.doubleValue
    {
      numBinding.set(numVal)
    } else if let valBinding = node.properties[propKey] as? DataBinding<JSONValue> {
      valBinding.set(jsonVal)
    }
  }

  private func executeInvokeStep(
    _ step: [String: Any],
    surface: SurfaceViewModel?,
    caseName: String
  ) {
    guard let surface,
      let nodePath = step["node"] as? String,
      let propKey = step["property"] as? String,
      let node = findNodeByPath(nodePath, from: surface.rootNode, surface: surface),
      let action = node.action(for: propKey, userActivation: true)
    else {
      Issue.record("[\(caseName)] invoke step could not locate action")
      return
    }
    if let rawMeta = step["metadata"] {
      let callMeta = ConformanceTestHelper.toJSONValue(rawMeta).dictionaryValue
      try? action(metadata: callMeta)
    } else {
      action()
    }
  }

  private func findNodeByPath(
    _ path: String,
    from root: Node?,
    surface: SurfaceViewModel? = nil
  ) -> Node? {
    guard let root else { return nil }
    let segments = path.split(separator: "/").map(String.init)
    guard segments.first == "root" else { return nil }
    var current: any Resolved = root
    var lastParentNode: Node? = root
    var lastPropertyKey: String?
    for segment in segments.dropFirst() {
      guard
        let next = stepResolvedValue(
          current,
          segment: segment,
          parentNode: lastParentNode,
          propertyKey: lastPropertyKey,
          surface: surface
        )
      else {
        return nil
      }
      if let currentAsNode = current as? Node {
        lastParentNode = currentAsNode
        lastPropertyKey = segment
      } else {
        lastParentNode = nil
        lastPropertyKey = nil
      }
      current = next
    }
    return current as? Node
  }

  private func stepResolvedValue(
    _ current: any Resolved,
    segment: String,
    parentNode: Node? = nil,
    propertyKey: String? = nil,
    surface: SurfaceViewModel? = nil
  ) -> (any Resolved)? {
    if let node = current as? Node {
      return node.properties[segment]
    }
    if let nodes = current as? [Node], let idx = Int(segment) {
      return stepNodeArrayElement(
        nodes: nodes,
        idx: idx,
        parentNode: parentNode,
        propertyKey: propertyKey,
        surface: surface
      )
    }
    if let arr = current as? ResolvedArray,
      let idx = Int(segment),
      arr.elements.indices.contains(idx)
    {
      return arr.elements[idx]
    }
    if let dict = current as? ResolvedDictionary {
      return dict[segment]
    }
    return nil
  }

  private func stepNodeArrayElement(
    nodes: [Node],
    idx: Int,
    parentNode: Node?,
    propertyKey: String?,
    surface: SurfaceViewModel?
  ) -> Node? {
    if let parentNode, let propertyKey, let surface {
      let parentDefID =
        parentNode.id.split(separator: "_").first.map(String.init) ?? parentNode.id
      if let rawChildren = surface.componentsModel.components[parentDefID]?.properties[
        propertyKey
      ]?.arrayValue,
        rawChildren.indices.contains(idx),
        let childDefID = rawChildren[idx].stringValue
      {
        if let match = nodes.first(where: {
          $0.id == childDefID || $0.id.hasPrefix("\(childDefID)_")
            || $0.id.hasPrefix("\(childDefID):")
        }) {
          return match
        }
      }
    }
    return nodes.indices.contains(idx) ? nodes[idx] : nil
  }

  private func collectMountedNodes(
    from root: Node?,
    caseName: String,
    stepContext: String
  ) -> [String: Node] {
    var result: [String: Node] = [:]
    var seenBoxes: Set<ObjectIdentifier> = []
    guard let root else { return result }
    func visit(_ value: any Resolved, path: String) {
      if let node = value as? Node {
        #expect(
          seenBoxes.insert(node.identity).inserted,
          "[\(caseName)] \(stepContext): node at '\(path)' shares identity with another path"
        )
        #expect(
          node.box.disposeCount == 0,
          "[\(caseName)] \(stepContext): mounted node '\(path)' is marked disposed"
        )
        result[path] = node
        for (key, propVal) in node.properties {
          visit(propVal, path: "\(path)/\(key)")
        }
      } else if let nodes = value as? [Node] {
        for (idx, child) in nodes.enumerated() {
          visit(child, path: "\(path)/\(idx)")
        }
      } else if let arr = value as? ResolvedArray {
        for (idx, elem) in arr.elements.enumerated() {
          visit(elem, path: "\(path)/\(idx)")
        }
      } else if let dict = value as? ResolvedDictionary {
        for (key, elem) in dict.storage {
          visit(elem, path: "\(path)/\(key)")
        }
      }
    }
    visit(root, path: "root")
    return result
  }

  private func collectCreatedPropsEmissions(
    from currentNodes: [String: Node],
    beforeBoxes: Set<ObjectIdentifier>
  ) -> [String: Int] {
    var result: [String: Int] = [:]
    for (path, node) in currentNodes where !beforeBoxes.contains(node.identity) {
      result[path] = Int(node.box.propsRevision)
    }
    return result
  }

  private func assertStepExpectations(
    _ expect: [String: Any],
    surface: SurfaceViewModel?,
    beforeNodes: [String: Node],
    watchedBoxes: inout [ObjectIdentifier: WatchedBoxState],
    capture: NodeResolutionActionCapture,
    caseName: String,
    stepContext: String
  ) throws {
    try ConformanceTestHelper.assertKnownKeys(
      expect,
      Self.knownExpectKeys,
      "node_resolution.yaml expect in '\(caseName)'",
      allowMetadata: false
    )
    let currentNodes = collectMountedNodes(
      from: surface?.rootNode,
      caseName: caseName,
      stepContext: stepContext
    )
    if let expectedNodes = expect["nodes"] as? [String: Any] {
      #expect(
        Set(currentNodes.keys) == Set(expectedNodes.keys),
        """
        [\(caseName)] \(stepContext): mounted paths mismatch: \
        got \(Set(currentNodes.keys).sorted()), expected \(Set(expectedNodes.keys).sorted())
        """
      )
      try assertExpectedNodes(expectedNodes, surface: surface, caseName: caseName)
    }
    let expectedEmissions = (expect["emissions"] as? [String: Int]) ?? [:]
    var retainedEmissions: [String: Int] = [:]
    for (path, node) in currentNodes {
      if let prev = beforeNodes[path],
        prev.identity == node.identity,
        let state = watchedBoxes[node.identity]
      {
        let delta = Int(node.box.propsRevision - state.lastPropsRevision)
        if delta > 0 {
          retainedEmissions[path] = delta
        }
      }
    }
    #expect(
      retainedEmissions == expectedEmissions,
      """
      [\(caseName)] \(stepContext): emissions mismatch: \
      got \(retainedEmissions), expected \(expectedEmissions)
      """
    )
    if expect.keys.contains("metadata_emissions") {
      let expectedMetaEmissions = (expect["metadata_emissions"] as? [String: Int]) ?? [:]
      var retainedMetaEmissions: [String: Int] = [:]
      for (path, node) in currentNodes {
        if let prev = beforeNodes[path],
          prev.identity == node.identity,
          let state = watchedBoxes[node.identity]
        {
          let delta = Int(node.box.metadataRevision - state.lastMetadataRevision)
          if delta > 0 {
            retainedMetaEmissions[path] = delta
          }
        }
      }
      #expect(
        retainedMetaEmissions == expectedMetaEmissions,
        """
        [\(caseName)] \(stepContext): metadata_emissions mismatch: \
        got \(retainedMetaEmissions), expected \(expectedMetaEmissions)
        """
      )
    }
    if let expectedCreatedEmissions = expect["created_emissions"] as? [String: Int] {
      let beforeBoxes = Set(beforeNodes.values.map(\.identity))
      let actualCreated = collectCreatedPropsEmissions(
        from: currentNodes,
        beforeBoxes: beforeBoxes
      )
      #expect(
        actualCreated == expectedCreatedEmissions,
        """
        [\(caseName)] \(stepContext): created_emissions mismatch: \
        got \(actualCreated), expected \(expectedCreatedEmissions)
        """
      )
    }
    let expectedDestroyed = (expect["destroyed"] as? [String: Int]) ?? [:]
    var actualDestroyed: [String: Int] = [:]
    for state in watchedBoxes.values {
      let delta = state.box.disposeCount - state.lastDisposeCount
      if delta > 0 {
        #expect(
          state.box.disposeCount == 1,
          """
          [\(caseName)] \(stepContext): node at '\(state.lastPath)' disposed \
          \(state.box.disposeCount) times
          """
        )
        actualDestroyed[state.lastPath, default: 0] += delta
        state.lastDisposeCount = state.box.disposeCount
      }
    }
    #expect(
      actualDestroyed == expectedDestroyed,
      """
      [\(caseName)] \(stepContext): destroyed mismatch: \
      got \(actualDestroyed), expected \(expectedDestroyed)
      """
    )
    for path in (expect["same_nodes"] as? [String]) ?? [] {
      let beforeNode = beforeNodes[path]
      let currentNode = currentNodes[path]
      #expect(
        beforeNode != nil && currentNode != nil,
        "[\(caseName)] \(stepContext): same_nodes '\(path)' missing before or after step"
      )
      #expect(
        beforeNode?.identity == currentNode?.identity,
        "[\(caseName)] \(stepContext): same_nodes '\(path)' identity changed"
      )
    }
    for path in (expect["replaced_nodes"] as? [String]) ?? [] {
      let beforeNode = beforeNodes[path]
      let currentNode = currentNodes[path]
      #expect(
        beforeNode != nil && currentNode != nil,
        "[\(caseName)] \(stepContext): replaced_nodes '\(path)' missing before or after step"
      )
      #expect(
        beforeNode?.identity != currentNode?.identity,
        "[\(caseName)] \(stepContext): replaced_nodes '\(path)' kept same identity"
      )
    }
    if let expectedData = expect["data"] as? [String: Any], let surface {
      for (path, rawVal) in expectedData {
        #expect(
          surface.dataModel.get(path) == ConformanceTestHelper.toJSONValue(rawVal),
          "[\(caseName)] \(stepContext): data mismatch at '\(path)'"
        )
      }
    }
    let expectedEvents = (expect["events"] as? [[String: Any]]) ?? []
    assertExpectedEvents(expectedEvents, actual: capture.events, caseName: caseName)
    let expectedFunctions = (expect["functions"] as? [[String: Any]]) ?? []
    assertExpectedFunctions(expectedFunctions, actual: capture.functionCalls, caseName: caseName)
    if let expectedErrors = expect["errors"] as? [[String: Any]] {
      assertExpectedErrors(expectedErrors, actual: capture.errors, caseName: caseName)
    }
  }

  private func assertExpectedNodes(
    _ expectedNodes: [String: Any],
    surface: SurfaceViewModel?,
    caseName: String
  ) throws {
    if expectedNodes.isEmpty {
      #expect(surface?.rootNode == nil, "[\(caseName)] Expected empty tree (rootNode == nil)")
      return
    }
    for (nodePath, rawSpec) in expectedNodes {
      guard let spec = rawSpec as? [String: Any] else { continue }
      try ConformanceTestHelper.assertKnownKeys(
        spec,
        Self.knownNodeSpecKeys,
        "node_resolution.yaml node spec '\(nodePath)' in '\(caseName)'",
        allowMetadata: false
      )
      guard let node = findNodeByPath(nodePath, from: surface?.rootNode, surface: surface) else {
        Issue.record("[\(caseName)] Expected resolved node at '\(nodePath)'")
        continue
      }
      assertSingleNodeMatches(
        node: node,
        spec: spec,
        surface: surface,
        nodePath: nodePath,
        caseName: caseName
      )
    }
  }

  private func assertSingleNodeMatches(
    node: Node,
    spec: [String: Any],
    surface: SurfaceViewModel?,
    nodePath: String,
    caseName: String
  ) {
    // Like the other runners, only check `state` when the spec names it: an empty
    // spec such as `root/children/0: {}` asserts presence, not a resolved state.
    if let expectedState = spec["state"] as? String {
      #expect(
        node.state.rawValue == expectedState,
        """
        [\(caseName)] \(nodePath) state mismatch: \
        got '\(node.state.rawValue)', expected '\(expectedState)'
        """
      )
    }
    let unnumberedID = node.id.split(separator: "#").first.map(String.init) ?? node.id
    let baseID = unnumberedID.split(separator: ":").first.map(String.init) ?? unnumberedID
    let strippedID = baseID.split(separator: "_").first.map(String.init) ?? baseID
    if let expectedCompID = spec["component_id"] as? String {
      #expect(
        node.id == expectedCompID || baseID == expectedCompID || strippedID == expectedCompID,
        """
        [\(caseName)] \(nodePath) component_id mismatch: \
        got '\(node.id)', expected '\(expectedCompID)'
        """
      )
    }
    if let expectedDataPath = spec["data_path"] as? String {
      #expect(
        node.dataContextPath == expectedDataPath,
        """
        [\(caseName)] \(nodePath) data_path mismatch: \
        got '\(node.dataContextPath)', expected '\(expectedDataPath)'
        """
      )
    }
    if let expectedType = spec["type"] as? String {
      let declaredType =
        surface?.componentsModel.components[baseID]?.type
        ?? surface?.componentsModel.components[strippedID]?.type
      let actualType =
        (node.state == .cyclic && node.type == "Placeholder")
        ? (declaredType ?? node.type) : node.type
      #expect(actualType == expectedType, "[\(caseName)] \(nodePath) type mismatch")
    }
    if let expectedIsValid = spec["isValid"] as? Bool {
      #expect(node.isValid == expectedIsValid, "[\(caseName)] \(nodePath) isValid mismatch")
    }
    if let expectedErrors = spec["validationErrors"] as? [String] {
      #expect(
        node.validationErrors == expectedErrors,
        "[\(caseName)] \(nodePath) validationErrors mismatch"
      )
    }
    if let expectedResults = spec["validationResults"] as? [[String: Any]] {
      assertValidationResultsMatch(
        node.validationResults,
        expected: expectedResults,
        nodePath: nodePath,
        caseName: caseName
      )
    }
    if spec.keys.contains("metadata") {
      if spec["metadata"] is NSNull {
        #expect(node.metadata == nil, "[\(caseName)] \(nodePath) expected nil metadata")
      } else {
        let expectedMeta = try? MetadataValidator.validate(
          ConformanceTestHelper.toJSONValue(spec["metadata"] as Any)
        )
        #expect(
          MetadataValidator.areEqual(node.metadata, expectedMeta),
          "[\(caseName)] \(nodePath) metadata mismatch"
        )
      }
    }
    if let expectedProps = spec["props"] as? [String: Any] {
      assertNodePropsMatch(
        node: node, expectedProps: expectedProps, nodePath: nodePath, caseName: caseName)
    }
  }

  private func assertValidationResultsMatch(
    _ actual: [A2UICore.ValidationResult],
    expected: [[String: Any]],
    nodePath: String,
    caseName: String
  ) {
    #expect(
      actual.count == expected.count,
      """
      [\(caseName)] \(nodePath) validationResults count mismatch: \
      got \(actual.count), expected \(expected.count)
      """
    )
    for (result, exp) in zip(actual, expected) {
      if let expValid = exp["valid"] as? Bool {
        #expect(
          result.valid == expValid, "[\(caseName)] \(nodePath) validationResult.valid mismatch")
      }
      if let expMessage = exp["message"] as? String {
        #expect(
          result.message == expMessage,
          "[\(caseName)] \(nodePath) validationResult.message mismatch"
        )
      }
      if let expSeverity = exp["severity"] as? String {
        #expect(
          result.severity?.rawValue == expSeverity,
          "[\(caseName)] \(nodePath) validationResult.severity mismatch"
        )
      }
      if let expCode = exp["code"] as? String {
        #expect(
          result.code == expCode, "[\(caseName)] \(nodePath) validationResult.code mismatch")
      }
    }
  }

  private func assertNodePropsMatch(
    node: Node,
    expectedProps: [String: Any],
    nodePath: String,
    caseName: String
  ) {
    for (propKey, rawExpectedProp) in expectedProps {
      guard let rawActual = node.properties[propKey] else {
        Issue.record("[\(caseName)] \(nodePath).\(propKey) missing from node.properties")
        continue
      }
      let actualNormalized = normalizeResolvedValue(rawActual, path: "\(nodePath)/\(propKey)")
      let expectedJSON = ConformanceTestHelper.toJSONValue(rawExpectedProp)
      #expect(
        jsonValuesMatch(actualNormalized, expectedJSON),
        """
        [\(caseName)] \(nodePath).\(propKey) mismatch: \
        got \(actualNormalized), expected \(expectedJSON)
        """
      )
    }
  }

  private func normalizeResolvedValue(_ value: any Resolved, path: String) -> JSONValue {
    if value is Node {
      return .object(["node": .string(path)])
    }
    if let nodes = value as? [Node] {
      return .array(nodes.indices.map { .object(["node": .string("\(path)/\($0)")]) })
    }
    if value is ResolvedAction {
      return .object(["action": .boolean(true)])
    }
    if let b = value as? DataBinding<String> {
      return normalizedBinding(value: b.value.map(JSONValue.string) ?? .null, identity: b.identity)
    }
    if let b = value as? DataBinding<Bool> {
      return normalizedBinding(value: b.value.map(JSONValue.boolean) ?? .null, identity: b.identity)
    }
    if let b = value as? DataBinding<Double> {
      return normalizedBinding(value: b.value.map(JSONValue.number) ?? .null, identity: b.identity)
    }
    if let b = value as? DataBinding<Int> {
      return normalizedBinding(value: b.value.map(JSONValue.integer) ?? .null, identity: b.identity)
    }
    if let b = value as? DataBinding<[String]> {
      return normalizedBinding(
        value: b.value.map { .array($0.map(JSONValue.string)) } ?? .null,
        identity: b.identity
      )
    }
    if let b = value as? DataBinding<JSONValue> {
      return normalizedBinding(value: b.value ?? .null, identity: b.identity)
    }
    if let str = value as? String {
      return .string(str)
    }
    if let boolVal = value as? Bool {
      return .boolean(boolVal)
    }
    if let intVal = value as? Int {
      return .integer(intVal)
    }
    if let dblVal = value as? Double {
      return .number(dblVal)
    }
    if let jsonVal = value as? JSONValue {
      return jsonVal
    }
    if let arr = value as? ResolvedArray {
      return .array(
        arr.elements.enumerated().map {
          normalizeResolvedValue($0.element, path: "\(path)/\($0.offset)")
        }
      )
    }
    if let dict = value as? ResolvedDictionary {
      var ordered: OrderedDictionary<String, JSONValue> = [:]
      for (key, elem) in dict.storage {
        ordered[key] = normalizeResolvedValue(elem, path: "\(path)/\(key)")
      }
      return .object(ordered)
    }
    return .null
  }

  private func normalizedBinding<T>(
    value: JSONValue,
    identity: DataBinding<T>.Identity
  ) -> JSONValue {
    let isWritable: Bool
    switch identity {
    case .path:
      isWritable = true
    case .literal:
      isWritable = false
    }
    return .object(["value": value, "writable": .boolean(isWritable)])
  }

  private func jsonValuesMatch(_ lhs: JSONValue, _ rhs: JSONValue) -> Bool {
    switch (lhs, rhs) {
    case (.integer(let a), .number(let b)):
      return Double(a) == b
    case (.number(let a), .integer(let b)):
      return a == Double(b)
    case (.array(let a), .array(let b)):
      return a.count == b.count && zip(a, b).allSatisfy { jsonValuesMatch($0, $1) }
    case (.object(let a), .object(let b)):
      guard a.count == b.count else { return false }
      for (k, av) in a {
        guard let bv = b[k], jsonValuesMatch(av, bv) else { return false }
      }
      return true
    default:
      return lhs == rhs
    }
  }

  private func assertExpectedEvents(
    _ expectedEvents: [[String: Any]],
    actual: [ResolvedAction],
    caseName: String
  ) {
    #expect(actual.count == expectedEvents.count, "[\(caseName)] Event count mismatch")
    for (actualEvent, expSpec) in zip(actual, expectedEvents) {
      assertSingleEventMatches(actualEvent: actualEvent, expSpec: expSpec, caseName: caseName)
    }
  }

  private func assertExpectedErrors(
    _ expectedErrors: [[String: Any]],
    actual: [RendererError],
    caseName: String
  ) {
    #expect(actual.count >= expectedErrors.count, "[\(caseName)] Error count mismatch")
    for expSpec in expectedErrors {
      let expCode = expSpec["code"] as? String
      let expSurface = expSpec["surfaceId"] as? String
      let expMessage = (expSpec["messageContains"] ?? expSpec["message"]) as? String
      let matched = actual.contains { err in
        let (code, surfaceID, message): (String, String?, String)
        switch err {
        case .validationFailed(let valError):
          (code, surfaceID, message) = (
            valError.code.rawValue, valError.surfaceID, valError.message
          )
        case .generic(let genError):
          (code, surfaceID, message) = (genError.code, genError.surfaceID, genError.message)
        }
        let codeMatch = expCode == nil || code == expCode
        let surfaceMatch = expSurface == nil || surfaceID == expSurface
        let messageMatch = expMessage == nil || message.contains(expMessage ?? "")
        return codeMatch && surfaceMatch && messageMatch
      }
      #expect(matched, "[\(caseName)] Expected error matching \(expSpec) in \(actual)")
    }
  }

  private func assertSingleEventMatches(
    actualEvent: ResolvedAction,
    expSpec: [String: Any],
    caseName: String
  ) {
    guard case .event(let name, let context, _) = actualEvent.identity else {
      Issue.record("[\(caseName)] Expected .event identity")
      return
    }
    if let expName = expSpec["name"] as? String {
      #expect(name == expName, "[\(caseName)] Event name mismatch")
    }
    if let expSource = expSpec["source_component_id"] as? String {
      #expect(
        actualEvent.sourceComponentID == expSource,
        "[\(caseName)] source_component_id mismatch"
      )
    }
    if let expCtx = expSpec["context"] as? [String: Any] {
      for (key, val) in expCtx {
        #expect(
          context?[key] == ConformanceTestHelper.toJSONValue(val),
          "[\(caseName)] Event context[\(key)] mismatch"
        )
      }
    }
    assertEventMetadata(actualEvent: actualEvent, expSpec: expSpec, caseName: caseName)
  }

  private func assertEventMetadata(
    actualEvent: ResolvedAction,
    expSpec: [String: Any],
    caseName: String
  ) {
    guard expSpec.keys.contains("metadata"), !(expSpec["metadata"] is NSNull) else {
      #expect(actualEvent.metadata == nil, "[\(caseName)] Expected nil event metadata")
      return
    }
    let expectedMeta = try? MetadataValidator.validate(
      ConformanceTestHelper.toJSONValue(expSpec["metadata"] as Any),
      pathPrefix: "action.metadata"
    )
    #expect(
      MetadataValidator.areEqual(actualEvent.metadata, expectedMeta),
      "[\(caseName)] Event metadata mismatch"
    )
  }

  private func assertExpectedFunctions(
    _ expectedFunctions: [[String: Any]],
    actual: [(name: String, args: [String: JSONValue])],
    caseName: String
  ) {
    #expect(actual.count == expectedFunctions.count, "[\(caseName)] Function call count mismatch")
    for (actualCall, expSpec) in zip(actual, expectedFunctions) {
      if let expName = expSpec["name"] as? String {
        #expect(actualCall.name == expName, "[\(caseName)] Function name mismatch")
      }
      if let expArgs = expSpec["args"] as? [String: Any] {
        for (key, val) in expArgs {
          #expect(
            actualCall.args[key] == ConformanceTestHelper.toJSONValue(val),
            "[\(caseName)] Function arg '\(key)' mismatch"
          )
        }
      }
    }
  }
}

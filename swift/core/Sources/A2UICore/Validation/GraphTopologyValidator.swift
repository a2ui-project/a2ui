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

import OrderedCollections
import OrderedJSON

/// Validates component graph topology, hierarchy completeness, and structural cycles.
public enum GraphTopologyValidator {
  static let maxGlobalDepth = 50

  /// Maximum permitted expanded component tree node count during topology validation and node
  /// resolution.
  public static let maxExpandedNodes = 10_000

  public typealias Reference = (referenceID: String, field: String)
  public typealias AdjacencyMap = [String: [Reference]]

  /// Validates the topology, integrity, and composition constraints of a list of component
  /// JSON objects.
  ///
  /// - Parameters:
  ///   - components: The component JSON dictionaries to validate.
  ///   - rootID: The expected root component ID (default "root").
  ///   - config: The validation configuration controlling strictness.
  ///   - catalogs: Optional dictionary of registered catalogs to validate composition constraints.
  ///   - defaultCatalogID: Optional default catalog identifier.
  /// - Throws: `A2UIIntegrityError`, `A2UIRecursionError`, or `A2UIValidationError` on violations.
  public static func validate(
    components: [[String: JSONValue]],
    rootID: String = "root",
    config: ValidationConfig = .strict,
    catalogs: [String: AnyCatalog]? = nil,
    defaultCatalogID: String? = nil
  ) throws {
    let (allComponentIDs, adjacencyList) = try buildAdjacencyMap(
      from: components,
      config: config,
      catalogs: catalogs,
      defaultCatalogID: defaultCatalogID
    )

    try validateRootPresence(allIDs: allComponentIDs, rootID: rootID, config: config)
    try validateNoDanglingReferences(
      components: components,
      allIDs: allComponentIDs,
      adjacencyList: adjacencyList,
      config: config
    )
    try validateCyclesAndReachability(
      allIDs: allComponentIDs,
      adjacencyList: adjacencyList,
      rootID: rootID,
      config: config
    )
    try validateExpandedNodeLimit(
      allIDs: allComponentIDs,
      adjacencyList: adjacencyList,
      rootID: rootID,
      config: config
    )

    if let catalogs, !catalogs.isEmpty {
      try validateCompositionConstraints(
        components: components,
        allIDs: allComponentIDs,
        adjacencyList: adjacencyList,
        rootID: rootID,
        catalogs: catalogs,
        defaultCatalogID: defaultCatalogID
      )
    }
  }

  /// Validates only the composition constraints of a list of component JSON objects, leaving
  /// topology unchecked.
  static func validateComposition(
    components: [[String: JSONValue]],
    rootID: String,
    catalogs: [String: AnyCatalog],
    defaultCatalogID: String?
  ) throws {
    var config = ValidationConfig.relaxed
    config.allowCyclicReferences = true
    let (allComponentIDs, adjacencyList) = try buildAdjacencyMap(
      from: components,
      config: config,
      catalogs: catalogs,
      defaultCatalogID: defaultCatalogID
    )
    try validateCompositionConstraints(
      components: components,
      allIDs: allComponentIDs,
      adjacencyList: adjacencyList,
      rootID: rootID,
      catalogs: catalogs,
      defaultCatalogID: defaultCatalogID
    )
  }

  /// Returns the catalog a component runs in: the one its `@catalogId` (or legacy `catalogId`)
  /// names, else the default catalog.
  static func componentCatalogID(
    of component: [String: JSONValue],
    defaultCatalogID: String?
  ) -> String? {
    component["@catalogId"]?.stringValue ?? component["catalogId"]?.stringValue
      ?? defaultCatalogID
  }

  /// The component keys that never hold component references: the structural keys, and the
  /// catalog id and metadata mixins.
  private static let nonReferenceKeys: Set<String> = [
    "id", "component", "catalogId", "@catalogId", "@metadata",
  ]

  static func lookupComponentAPI(
    type: String,
    catalogID: String?,
    catalogs: [String: AnyCatalog]?,
    defaultCatalogID: String?
  ) -> (any ComponentAPI)? {
    guard let catalogs, !catalogs.isEmpty else { return nil }

    if let catalogID, let catalog = catalogs[catalogID] {
      return catalog.components[type]
    }
    if let defaultCatalogID, let catalog = catalogs[defaultCatalogID] {
      return catalog.components[type]
    }
    if catalogs.count == 1, let soleCatalog = catalogs.values.first {
      return soleCatalog.components[type]
    }
    return nil
  }

  private struct ComponentMeta {
    let type: String
    let catalogID: String?
    let index: Int
  }

  private static func validateCompositionConstraints(
    components: [[String: JSONValue]],
    allIDs: Set<String>,
    adjacencyList: AdjacencyMap,
    rootID: String,
    catalogs: [String: AnyCatalog],
    defaultCatalogID: String?
  ) throws {
    var componentMeta: [String: ComponentMeta] = [:]
    for (index, component) in components.enumerated() {
      guard let id = component["id"]?.stringValue,
        let type = component["component"]?.stringValue
      else { continue }
      let catalogID = componentCatalogID(of: component, defaultCatalogID: defaultCatalogID)
      componentMeta[id] = ComponentMeta(type: type, catalogID: catalogID, index: index)
    }

    try validateRootComposition(
      rootID: rootID,
      componentMeta: componentMeta,
      catalogs: catalogs,
      defaultCatalogID: defaultCatalogID
    )

    for component in components {
      guard let parentID = component["id"]?.stringValue,
        let parentInfo = componentMeta[parentID],
        let references = adjacencyList[parentID]
      else { continue }

      for ref in references {
        try validateEdgeComposition(
          parentID: parentID,
          parentInfo: parentInfo,
          ref: ref,
          componentMeta: componentMeta,
          catalogs: catalogs,
          defaultCatalogID: defaultCatalogID
        )
      }
    }
  }

  private static func validateRootComposition(
    rootID: String,
    componentMeta: [String: ComponentMeta],
    catalogs: [String: AnyCatalog],
    defaultCatalogID: String?
  ) throws {
    guard let rootInfo = componentMeta[rootID],
      let rootCompAPI = lookupComponentAPI(
        type: rootInfo.type,
        catalogID: rootInfo.catalogID,
        catalogs: catalogs,
        defaultCatalogID: defaultCatalogID
      ),
      let allowedParents = rootCompAPI.allowedParents,
      !allowedParents.contains("Surface")
    else { return }

    let allowedFormatted = allowedParents.map { "'\($0)'" }.joined(separator: ", ")
    let msg =
      "Component '\(rootID)' (\(rootInfo.type)) cannot be placed under parent "
      + "'Surface' (Surface). Allowed parents: [\(allowedFormatted)]."
    let detail = A2UIErrorDetail(
      path: "/components/\(rootInfo.index)",
      code: "UNALLOWED_PARENT",
      message: msg
    )
    throw A2UIValidationError(msg, details: [detail])
  }

  private static func validateEdgeComposition(
    parentID: String,
    parentInfo: ComponentMeta,
    ref: Reference,
    componentMeta: [String: ComponentMeta],
    catalogs: [String: AnyCatalog],
    defaultCatalogID: String?
  ) throws {
    let childID = ref.referenceID
    guard let childInfo = componentMeta[childID] else { return }

    let parentComponentAPI = lookupComponentAPI(
      type: parentInfo.type,
      catalogID: parentInfo.catalogID,
      catalogs: catalogs,
      defaultCatalogID: defaultCatalogID
    )
    let childComponentAPI = lookupComponentAPI(
      type: childInfo.type,
      catalogID: childInfo.catalogID,
      catalogs: catalogs,
      defaultCatalogID: defaultCatalogID
    )

    if let allowedChildren = parentComponentAPI?.allowedChildren {
      guard allowedChildren.contains(childInfo.type) else {
        let allowedFormatted = allowedChildren.map { "'\($0)'" }.joined(separator: ", ")
        let message =
          "Container '\(parentID)' (\(parentInfo.type)) cannot contain child "
          + "'\(childID)' (\(childInfo.type)). Allowed children: [\(allowedFormatted)]."
        let pointerField = toJSONPointerSegment(ref.field)
        let detail = A2UIErrorDetail(
          path: "/components/\(parentInfo.index)/\(pointerField)",
          code: "UNALLOWED_CHILD",
          message: message
        )
        throw A2UIValidationError(message, details: [detail])
      }
    }

    if let allowedParents = childComponentAPI?.allowedParents {
      guard allowedParents.contains(parentInfo.type) else {
        let allowedFormatted = allowedParents.map { "'\($0)'" }.joined(separator: ", ")
        let message =
          "Component '\(childID)' (\(childInfo.type)) cannot be placed under parent "
          + "'\(parentID)' (\(parentInfo.type)). Allowed parents: [\(allowedFormatted)]."
        let detail = A2UIErrorDetail(
          path: "/components/\(childInfo.index)",
          code: "UNALLOWED_PARENT",
          message: message
        )
        throw A2UIValidationError(message, details: [detail])
      }
    }
  }

  private static func toJSONPointerSegment(_ field: String) -> String {
    field
      .replacingOccurrences(of: "[", with: "/")
      .replacingOccurrences(of: "]", with: "")
      .replacingOccurrences(of: ".", with: "/")
  }

  private static func buildAdjacencyMap(
    from components: [[String: JSONValue]],
    config: ValidationConfig,
    catalogs: [String: AnyCatalog]?,
    defaultCatalogID: String?
  ) throws -> (allIDs: Set<String>, adjacencyList: AdjacencyMap) {
    var allComponentIDs: Set<String> = []
    var adjacencyList: AdjacencyMap = [:]

    for component in components {
      guard let componentID = component["id"]?.stringValue else { continue }
      if allComponentIDs.contains(componentID) {
        throw A2UIIntegrityError("Duplicate component ID: \(componentID)")
      }
      allComponentIDs.insert(componentID)
      adjacencyList[componentID] = []

      let componentSchema: JSONValue?
      if let type = component["component"]?.stringValue {
        let catalogID = componentCatalogID(of: component, defaultCatalogID: defaultCatalogID)
        componentSchema =
          lookupComponentAPI(
            type: type,
            catalogID: catalogID,
            catalogs: catalogs,
            defaultCatalogID: defaultCatalogID
          )?.schema.jsonValue
      } else {
        componentSchema = nil
      }

      let references = extractReferences(from: component, schema: componentSchema)
      for reference in references {
        if reference.referenceID == componentID, !config.allowCyclicReferences {
          throw A2UIRecursionError(
            """
            Self-reference detected: Component '\(componentID)' \
            references itself in field '\(reference.field)'
            """
          )
        }
        adjacencyList[componentID, default: []].append(reference)
      }
    }
    return (allComponentIDs, adjacencyList)
  }

  private static func validateRootPresence(
    allIDs: Set<String>,
    rootID: String,
    config: ValidationConfig
  ) throws {
    if !config.allowMissingRoot && !allIDs.contains(rootID) {
      throw A2UIIntegrityError("Missing root component: No component has id='\(rootID)'")
    }
  }

  private static func validateNoDanglingReferences(
    components: [[String: JSONValue]],
    allIDs: Set<String>,
    adjacencyList: AdjacencyMap,
    config: ValidationConfig
  ) throws {
    guard !config.allowDanglingReferences else { return }

    for component in components {
      guard let componentID = component["id"]?.stringValue else { continue }
      for reference in adjacencyList[componentID] ?? [] {
        if !allIDs.contains(reference.referenceID) {
          throw A2UIIntegrityError(
            """
            Dangling reference: Component '\(componentID)' references non-existent component \
            '\(reference.referenceID)' in field '\(reference.field)'
            """
          )
        }
      }
    }
  }

  private static func validateCyclesAndReachability(
    allIDs: Set<String>,
    adjacencyList: AdjacencyMap,
    rootID: String,
    config: ValidationConfig
  ) throws {
    var visited: Set<String> = []
    var recursionStack: Set<String> = []

    if config.allowMissingRoot {
      for nodeID in allIDs.sorted() where !visited.contains(nodeID) {
        try depthFirstSearch(
          nodeID: nodeID,
          depth: 0,
          allIDs: allIDs,
          adjacencyList: adjacencyList,
          allowsCycles: config.allowCyclicReferences,
          visited: &visited,
          recursionStack: &recursionStack
        )
      }
      return
    }

    guard allIDs.contains(rootID) else { return }
    try depthFirstSearch(
      nodeID: rootID,
      depth: 0,
      allIDs: allIDs,
      adjacencyList: adjacencyList,
      allowsCycles: config.allowCyclicReferences,
      visited: &visited,
      recursionStack: &recursionStack
    )

    guard !config.allowOrphanComponents else { return }
    let orphans = allIDs.subtracting(visited)
    if let firstOrphan = orphans.sorted().first {
      throw A2UIIntegrityError("Component '\(firstOrphan)' is not reachable from '\(rootID)'")
    }
  }

  private static func depthFirstSearch(
    nodeID: String,
    depth: Int,
    allIDs: Set<String>,
    adjacencyList: AdjacencyMap,
    allowsCycles: Bool,
    visited: inout Set<String>,
    recursionStack: inout Set<String>
  ) throws {
    if depth > maxGlobalDepth {
      throw A2UIRecursionError(
        "Global recursion limit exceeded: logical depth > \(maxGlobalDepth)"
      )
    }
    visited.insert(nodeID)
    recursionStack.insert(nodeID)

    for reference in adjacencyList[nodeID] ?? [] {
      let neighbor = reference.referenceID
      if !visited.contains(neighbor) {
        if allIDs.contains(neighbor) {
          try depthFirstSearch(
            nodeID: neighbor,
            depth: depth + 1,
            allIDs: allIDs,
            adjacencyList: adjacencyList,
            allowsCycles: allowsCycles,
            visited: &visited,
            recursionStack: &recursionStack
          )
        }
      } else if !allowsCycles, recursionStack.contains(neighbor) {
        throw A2UIRecursionError(
          "Circular component reference (Circular reference detected) involving component '\(neighbor)'"
        )
      }
    }
    recursionStack.remove(nodeID)
  }

  private struct ExpandedCountFrame {
    let nodeID: String
    let depth: Int
    let references: [Reference]
    var nextIndex: Int = 0
    var total: Int = 1
    var minBackEdgeDepth: Int = .max
  }

  private static func validateExpandedNodeLimit(
    allIDs: Set<String>,
    adjacencyList: AdjacencyMap,
    rootID: String,
    config: ValidationConfig
  ) throws {
    let limit = config.maxExpandedNodes ?? maxExpandedNodes
    guard limit >= 1 else {
      throw A2UIValidationError(
        "maxExpandedNodes must be a positive integer, got \(limit)"
      )
    }

    var memo: [String: Int] = [:]
    var visitingDepth: [String: Int] = [:]

    func countFrom(_ startID: String) throws {
      guard memo[startID] == nil else { return }

      var stack: [ExpandedCountFrame] = [
        ExpandedCountFrame(
          nodeID: startID,
          depth: 0,
          references: adjacencyList[startID] ?? []
        )
      ]
      visitingDepth[startID] = 0

      while !stack.isEmpty {
        let frameIndex = stack.count - 1
        if stack[frameIndex].nextIndex < stack[frameIndex].references.count {
          let childID = stack[frameIndex].references[stack[frameIndex].nextIndex].referenceID
          stack[frameIndex].nextIndex += 1

          let childCount: Int
          if !allIDs.contains(childID) {
            childCount = 1
          } else if let cached = memo[childID] {
            childCount = cached
          } else if let ancestorDepth = visitingDepth[childID] {
            childCount = 1
            stack[frameIndex].minBackEdgeDepth = min(
              stack[frameIndex].minBackEdgeDepth,
              ancestorDepth
            )
          } else {
            guard stack.count < limit else {
              throw A2UIRecursionError(
                "Expanded component tree limit exceeded: node count > \(limit)"
              )
            }
            let childDepth = stack[frameIndex].depth + 1
            visitingDepth[childID] = childDepth
            stack.append(
              ExpandedCountFrame(
                nodeID: childID,
                depth: childDepth,
                references: adjacencyList[childID] ?? []
              )
            )
            continue
          }

          guard childCount <= limit - stack[frameIndex].total else {
            throw A2UIRecursionError(
              "Expanded component tree limit exceeded: node count > \(limit)"
            )
          }
          stack[frameIndex].total += childCount
        } else {
          let finished = stack.removeLast()
          visitingDepth.removeValue(forKey: finished.nodeID)
          if finished.minBackEdgeDepth > finished.depth {
            memo[finished.nodeID] = finished.total
          }
          if !stack.isEmpty {
            let parentIndex = stack.count - 1
            guard finished.total <= limit - stack[parentIndex].total else {
              throw A2UIRecursionError(
                "Expanded component tree limit exceeded: node count > \(limit)"
              )
            }
            stack[parentIndex].total += finished.total
            if finished.minBackEdgeDepth <= stack[parentIndex].depth,
              finished.minBackEdgeDepth < stack[parentIndex].minBackEdgeDepth
            {
              stack[parentIndex].minBackEdgeDepth = finished.minBackEdgeDepth
            }
          }
        }
      }
    }

    if config.allowMissingRoot {
      for nodeID in allIDs.sorted() {
        try countFrom(nodeID)
      }
    } else if allIDs.contains(rootID) {
      try countFrom(rootID)
    }
  }

  /// Extracts component reference pointers from a component property dictionary.
  public static func extractReferences(
    from component: [String: JSONValue],
    schema: JSONValue? = nil
  ) -> [Reference] {
    guard let schema else { return [] }
    var references: [Reference] = []
    let propertySchemas = extractPropertiesSchema(from: schema)
    for (key, propertyValue) in component where !nonReferenceKeys.contains(key) {
      guard let propSchema = propertySchemas[key] else { continue }
      collectSchemaReferences(
        from: propertyValue,
        schema: propSchema,
        path: key,
        into: &references
      )
    }
    return references
  }

  private static func collectSchemaReferences(
    from value: JSONValue,
    schema: JSONValue,
    path: String,
    into result: inout [Reference]
  ) {
    if isChildListSchema(schema) {
      collectChildListReferences(from: value, path: path, into: &result)
      return
    }

    if isSingleChildSchema(schema) {
      if let childID = value.stringValue {
        result.append((childID, path))
      }
      return
    }

    // If the schema has an explicit $ref to another type (e.g. DynamicString, Action, CheckRule),
    // it is definitively not a child component reference.
    guard schema["$ref"]?.stringValue == nil else {
      return
    }

    collectNestedSchemaReferences(from: value, schema: schema, path: path, into: &result)
  }

  private static func collectChildListReferences(
    from value: JSONValue,
    path: String,
    into result: inout [Reference]
  ) {
    switch value {
    case .array(let array):
      for (index, item) in array.enumerated() {
        if let childID = item.stringValue {
          result.append((childID, "\(path)[\(index)]"))
        }
      }
    case .object(let dict):
      if let componentID = dict["componentId"]?.stringValue {
        result.append((componentID, "\(path).componentId"))
      }
    default:
      break
    }
  }

  private static func collectNestedSchemaReferences(
    from value: JSONValue,
    schema: JSONValue,
    path: String,
    into result: inout [Reference]
  ) {
    switch value {
    case .array(let array):
      guard let itemsSchema = schema["items"] else { break }
      for (index, item) in array.enumerated() {
        collectSchemaReferences(
          from: item,
          schema: itemsSchema,
          path: "\(path)[\(index)]",
          into: &result
        )
      }
    case .object(let dict):
      let subProperties = extractPropertiesSchema(from: schema)
      for (key, propValue) in dict {
        guard let subSchema = subProperties[key] else { continue }
        collectSchemaReferences(
          from: propValue,
          schema: subSchema,
          path: "\(path).\(key)",
          into: &result
        )
      }
    default:
      break
    }
  }

  private static func schemaRefName(_ schema: JSONValue) -> String? {
    if let ref = schema["$ref"]?.stringValue {
      return ref.split(separator: "/").last.map(String.init)
    }
    if let desc = schema["description"]?.stringValue, desc.hasPrefix("REF:") {
      let ref = String(desc.dropFirst(4)).split(separator: "|").first.map(String.init) ?? ""
      return ref.split(separator: "/").last.map(String.init)
    }
    return nil
  }

  private static func isChildListSchema(_ schema: JSONValue) -> Bool {
    if schemaRefName(schema) == "ChildList" {
      return true
    }
    if schema["type"]?.stringValue == "array", let items = schema["items"] {
      if isSingleChildSchema(items) || isChildListSchema(items) {
        return true
      }
    }
    for combiner in ["oneOf", "anyOf", "allOf"] {
      if let subSchemas = schema[combiner]?.arrayValue,
        subSchemas.contains(where: { isChildListSchema($0) })
      {
        return true
      }
    }
    return false
  }

  private static func isSingleChildSchema(_ schema: JSONValue) -> Bool {
    if let refName = schemaRefName(schema), refName == "Child" || refName == "ComponentId" {
      return true
    }
    for combiner in ["oneOf", "anyOf", "allOf"] {
      if let subSchemas = schema[combiner]?.arrayValue,
        subSchemas.contains(where: { isSingleChildSchema($0) })
      {
        return true
      }
    }
    return false
  }

  private static func extractPropertiesSchema(from schemaJSON: JSONValue) -> [String: JSONValue] {
    var result: [String: JSONValue] = [:]
    if let props = schemaJSON["properties"]?.objectValue {
      for (k, v) in props {
        result[k] = v
      }
    }
    for combiner in ["allOf", "oneOf", "anyOf"] {
      if let subSchemas = schemaJSON[combiner]?.arrayValue {
        for subSchema in subSchemas {
          let subProps = extractPropertiesSchema(from: subSchema)
          for (k, v) in subProps {
            result[k] = v
          }
        }
      }
    }
    return result
  }
}

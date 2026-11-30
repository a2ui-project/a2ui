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

import A2UIJSON
import Foundation
import JSONSchema
import OrderedCollections
import OrderedJSON

/// Parses authored catalog definition JSON documents into ``AnyCatalog`` values.
package enum CatalogJSONParser {
  private static let documentKeys: Set<String> = [
    "$schema",
    "$id",
    "title",
    "description",
    "protocolVersion",
    "catalogId",
    "instructions",
    "components",
    "functions",
    "theme",
    "$defs",
  ]

  private static let instanceDataKeywords: Set<String> = [
    "const", "default", "enum", "examples",
  ]

  package static func parse(
    _ json: JSONValue,
    id: String? = nil,
    protocolVersion: String? = nil,
    functions liveFunctions: [any FunctionImplementation] = [],
    themeSchema explicitThemeSchema: Schema? = nil
  ) throws -> AnyCatalog {
    guard let root = json.objectValue else {
      throw A2UICatalogError("Catalog schema must be a JSON object")
    }

    let catalogID = id ?? root["catalogId"]?.stringValue ?? root["id"]?.stringValue
    guard let catalogID, !catalogID.isEmpty else {
      throw A2UICatalogError("catalog_id must be provided or exist in catalog schema")
    }

    let declaredProtocolVersion =
      root["protocolVersion"]?.stringValue ?? root["protocol_version"]?.stringValue
    let effectiveProtocolVersion = normalizeProtocolVersion(
      protocolVersion ?? declaredProtocolVersion
    )
    let isAtLeastV10 = Self.isAtLeastV10(effectiveProtocolVersion)

    if isAtLeastV10 {
      try validateV10Identifiers(root)
      try checkV10ExternalRefs(json)
    }

    let rawDefs = root["$defs"]?.objectValue ?? [:]
    let componentUnion = parseUnionFilter(
      rawDefs["anyComponent"],
      sectionPrefix: "#/components/"
    )
    let functionUnion = parseUnionFilter(
      rawDefs["anyFunction"],
      sectionPrefix: "#/functions/"
    )

    let (context, allDefs) = makeCompilationContext(
      root: root,
      isAtLeastV10: isAtLeastV10
    )

    let components = try buildComponents(
      root: root,
      allowedNames: componentUnion.allowedNames,
      allDefs: allDefs,
      context: context
    )
    let liveMap = Dictionary(
      liveFunctions.map { ($0.api.name, $0) },
      uniquingKeysWith: { _, last in last }
    )
    let parsedFunctions = try buildFunctions(
      root: root,
      allowedNames: functionUnion.allowedNames,
      isAtLeastV10: isAtLeastV10,
      allDefs: allDefs,
      context: context,
      liveFunctions: liveMap
    )

    let (themeSchema, authoredThemeJSON, themeInDefs) = try parseTheme(
      root: root,
      rawDefs: rawDefs,
      explicitThemeSchema: explicitThemeSchema,
      allDefs: allDefs,
      context: context
    )

    var storedDefs: OrderedDictionary<String, JSONValue> = [:]
    for (key, value) in rawDefs {
      if key == "theme", themeInDefs == true { continue }
      if key == "anyComponent", componentUnion.writesUnion { continue }
      if key == "anyFunction", functionUnion.writesUnion == true { continue }
      storedDefs[key] = value
    }

    var otherFields: OrderedDictionary<String, JSONValue> = [:]
    for (key, value) in root where !documentKeys.contains(key) {
      otherFields[key] = value
    }

    let listsFunctions: Bool = {
      if case .array = root["functions"] { return true }
      return false
    }()

    let layout = CatalogDocumentLayout(
      writesCatalogID: root["catalogId"] != nil,
      writesComponents: root["components"] != nil,
      writesFunctions: root["functions"] != nil,
      listsFunctions: listsFunctions,
      writesDefs: root["$defs"] != nil,
      themeInDefs: themeInDefs,
      writesComponentUnion: componentUnion.writesUnion,
      writesFunctionUnion: functionUnion.writesUnion,
      componentUnionDiscriminator: componentUnion.discriminator,
      functionUnionDiscriminator: functionUnion.discriminator,
      componentOrder: componentUnion.orderedNames ?? components.map(\.name),
      functionOrder: functionUnion.orderedNames ?? parsedFunctions.map(\.api.name)
    )

    let hasExplicitIndex = parsedFunctions.contains { $0.api.name == "@index" }
    return Catalog(
      id: catalogID,
      protocolVersion: effectiveProtocolVersion,
      declaredProtocolVersion: declaredProtocolVersion,
      components: components,
      functions: parsedFunctions,
      themeSchema: themeSchema,
      authoredThemeSchema: authoredThemeJSON,
      instructions: root["instructions"]?.stringValue,
      schemaDialect: root["$schema"]?.stringValue,
      schemaID: root["$id"]?.stringValue,
      title: root["title"]?.stringValue,
      description: root["description"]?.stringValue,
      definitions: storedDefs,
      otherFields: otherFields,
      documentLayout: layout,
      hasExplicitIndexFunction: hasExplicitIndex
    )
  }

  // MARK: - Version Normalization

  package static func isAtLeastV10(_ protocolVersion: String?) -> Bool {
    guard let protocolVersion else { return false }
    if let parsed = A2UIProtocolVersion(lenientRawValue: protocolVersion) {
      return parsed.isAtLeastV10
    }
    let cleanVersion =
      protocolVersion.hasPrefix("v") ? String(protocolVersion.dropFirst()) : protocolVersion
    return cleanVersion.compare("1.0", options: .numeric) != .orderedAscending
  }

  private static func normalizeProtocolVersion(_ raw: String?) -> String {
    guard let raw, !raw.isEmpty else { return "v0.9" }
    switch raw {
    case "1.0", "v1.0":
      return "1.0"
    case "0.9.1", "v0.9.1":
      return "v0.9.1"
    case "0.8", "v0.8":
      return "v0.8"
    case "0.9", "v0.9":
      return "v0.9"
    default:
      return raw
    }
  }

  // MARK: - v1.0 Validation

  private static func validateV10Identifiers(
    _ root: OrderedDictionary<String, JSONValue>
  ) throws {
    if let components = root["components"]?.objectValue {
      for (name, def) in components {
        guard UnicodeIdentifierValidator.isValidIdentifier(name) else {
          throw A2UICatalogError("Invalid UAX #31 component identifier: '\(name)'")
        }
        if let rawMeta = def["metadata"] {
          _ = try MetadataValidator.validate(rawMeta, pathPrefix: "components.\(name).metadata")
        }
        try validateComponentPropertyIdentifiers(def, componentName: name)
      }
    }
    if let functions = root["functions"]?.objectValue {
      for (name, def) in functions {
        try validateV10FunctionIdentifiers(name: name, definition: def)
      }
    } else if let functionList = root["functions"]?.arrayValue {
      for entry in functionList {
        let (name, definition) = try parseFunctionListEntry(entry)
        try validateV10FunctionIdentifiers(name: name, definition: definition)
      }
    }
  }

  private static func validateComponentPropertyIdentifiers(
    _ definition: JSONValue,
    componentName: String
  ) throws {
    if let props = definition["properties"]?.objectValue {
      for propName in props.keys where !UnicodeIdentifierValidator.isValidIdentifier(propName) {
        throw A2UICatalogError(
          "Invalid UAX #31 property identifier '\(propName)' in component '\(componentName)'"
        )
      }
    }
    if let branches = definition["allOf"]?.arrayValue {
      for branch in branches {
        try validateComponentPropertyIdentifiers(branch, componentName: componentName)
      }
    }
  }

  private static func validateV10FunctionIdentifiers(
    name: String,
    definition: JSONValue
  ) throws {
    guard !name.hasPrefix("@"), UnicodeIdentifierValidator.isValidIdentifier(name) else {
      throw A2UICatalogError("Invalid UAX #31 function identifier: '\(name)'")
    }
    let paramDict =
      definition["parameters"]?.objectValue
      ?? definition["properties"]?["args"]?["properties"]?.objectValue
    guard let paramDict else { return }
    for argName in paramDict.keys where !UnicodeIdentifierValidator.isValidIdentifier(argName) {
      throw A2UICatalogError(
        "Invalid UAX #31 argument identifier '\(argName)' in function '\(name)'"
      )
    }
  }

  private static func isSupportedV10Ref(_ ref: String) -> Bool {
    let document =
      ref.split(separator: "#", maxSplits: 1, omittingEmptySubsequences: false).first.map(
        String.init
      ) ?? ""
    if document.isEmpty || document == "catalog.json" {
      return true
    }
    return document.split(separator: "/", omittingEmptySubsequences: false).last
      == "common_types.json"
  }

  private static func checkV10ExternalRefs(_ node: JSONValue, pointer: String = "") throws {
    switch node {
    case .object(let obj):
      if let ref = obj["$ref"]?.stringValue, !isSupportedV10Ref(ref) {
        throw A2UICatalogError(
          """
          Unsupported external $ref '\(ref)' at \(pointer)/$ref: a v1.0 catalog may only \
          reference its own components and functions (#/...) or common_types.json.
          """
        )
      }
      for (key, value) in obj where !instanceDataKeywords.contains(key) {
        let escapedKey = CatalogJSONPointer.escapeSegment(key)
        try checkV10ExternalRefs(value, pointer: "\(pointer)/\(escapedKey)")
      }
    case .array(let arr):
      for (index, item) in arr.enumerated() {
        try checkV10ExternalRefs(item, pointer: "\(pointer)/\(index)")
      }
    default:
      break
    }
  }

  // MARK: - Unions

  private struct UnionFilter {
    let allowedNames: Set<String>?
    let orderedNames: [String]?
    let discriminator: JSONValue?
    let writesUnion: Bool
  }

  private static func parseUnionFilter(
    _ unionDef: JSONValue?,
    sectionPrefix: String
  ) -> UnionFilter {
    guard let obj = unionDef?.objectValue else {
      return UnionFilter(
        allowedNames: nil,
        orderedNames: nil,
        discriminator: nil,
        writesUnion: false
      )
    }
    if obj.count == 1, let notObj = obj["not"]?.objectValue, notObj.isEmpty {
      return UnionFilter(
        allowedNames: [],
        orderedNames: [],
        discriminator: nil,
        writesUnion: true
      )
    }
    if let oneOf = obj["oneOf"]?.arrayValue, !oneOf.isEmpty {
      var names: Set<String> = []
      var ordered: [String] = []
      var allMatchSection = true
      for item in oneOf {
        guard let itemObj = item.objectValue, itemObj.count == 1,
          let ref = itemObj["$ref"]?.stringValue,
          ref.hasPrefix(sectionPrefix)
        else {
          allMatchSection = false
          break
        }
        let escaped = String(ref.dropFirst(sectionPrefix.count))
        let decoded = CatalogJSONPointer.unescapeSegment(escaped)
        names.insert(decoded)
        ordered.append(decoded)
      }
      if allMatchSection {
        return UnionFilter(
          allowedNames: names,
          orderedNames: ordered,
          discriminator: obj["discriminator"],
          writesUnion: true
        )
      }
    }
    return UnionFilter(
      allowedNames: nil,
      orderedNames: nil,
      discriminator: nil,
      writesUnion: false
    )
  }

  // MARK: - Schema Context

  private static func makeCompilationContext(
    root: OrderedDictionary<String, JSONValue>,
    isAtLeastV10: Bool
  ) -> (Context, OrderedDictionary<String, JSONValue>) {
    let commonTypesDoc =
      isAtLeastV10 ? A2UICommonSchema.v10Document : A2UICommonSchema.document
    let functionStubDoc =
      isAtLeastV10
      ? A2UICommonSchema.v10CatalogFunctionStubDocument
      : A2UICommonSchema.v09CatalogFunctionStubDocument

    var remoteSchemas = A2UICommonSchema.allSchemas
    if let idStr = commonTypesDoc["$id"]?.stringValue {
      remoteSchemas[idStr] = commonTypesDoc
    }
    remoteSchemas["common_types.json"] = commonTypesDoc
    remoteSchemas["https://swift-json-schema.invalid/common_types.json"] = commonTypesDoc
    remoteSchemas["https://a2ui.org/specification/v1_0/common_types.json"] = commonTypesDoc
    remoteSchemas["https://a2ui.org/specification/v0_9/common_types.json"] = commonTypesDoc
    remoteSchemas["https://a2ui.org/schemas/v0_9_1/common.json"] = commonTypesDoc
    remoteSchemas["catalog.json"] = functionStubDoc
    remoteSchemas["https://swift-json-schema.invalid/catalog.json"] = functionStubDoc
    if let schemaID = root["$id"]?.stringValue, let baseURL = URL(string: schemaID) {
      if let commonURL = URL(string: "common_types.json", relativeTo: baseURL)?.absoluteString {
        remoteSchemas[commonURL] = commonTypesDoc
      }
      if let catalogURL = URL(string: "catalog.json", relativeTo: baseURL)?.absoluteString {
        remoteSchemas[catalogURL] = functionStubDoc
      }
    }

    var allDefs: OrderedDictionary<String, JSONValue> = [:]
    for (key, value) in commonTypesDoc["$defs"]?.objectValue ?? [:] {
      allDefs[key] = value
    }
    for (key, value) in root["$defs"]?.objectValue ?? [:]
    where key != "anyComponent" && key != "anyFunction" {
      allDefs[key] = value
    }

    let context = Context(
      dialect: .draft2020_12,
      remoteSchema: RemoteSchemaAliases.identifyingAliases(in: remoteSchemas)
    )
    return (context, allDefs)
  }

  private static func compileSchemaWithDefs(
    _ rawValue: JSONValue,
    allDefs: OrderedDictionary<String, JSONValue>,
    context: Context
  ) throws -> Schema {
    if case .boolean = rawValue {
      return try Schema(rawSchema: rawValue, context: context)
    }
    guard var obj = rawValue.objectValue else {
      throw A2UICatalogError("Schema definition must be a JSON object or boolean")
    }
    if !allDefs.isEmpty {
      var defs = obj["$defs"]?.objectValue ?? [:]
      for (key, value) in allDefs where defs[key] == nil {
        defs[key] = value
      }
      obj["$defs"] = .object(defs)
    }
    return try Schema(rawSchema: .object(obj), context: context)
  }

  // MARK: - Components

  private static func buildComponents(
    root: OrderedDictionary<String, JSONValue>,
    allowedNames: Set<String>?,
    allDefs: OrderedDictionary<String, JSONValue>,
    context: Context
  ) throws -> [AnyComponentAPI] {
    guard let rawComponents = root["components"] else { return [] }
    guard let compObj = rawComponents.objectValue else {
      throw A2UICatalogError("Catalog 'components' must be a JSON object")
    }
    var components: [AnyComponentAPI] = []
    for (name, schemaValue) in compObj {
      if let allowedNames, !allowedNames.contains(name) { continue }
      let schema = try compileSchemaWithDefs(schemaValue, allDefs: allDefs, context: context)
      let parents = schemaValue["allowedParents"]?.arrayValue?.compactMap(\.stringValue)
      let children = schemaValue["allowedChildren"]?.arrayValue?.compactMap(\.stringValue)
      let metadata = try MetadataValidator.validate(
        schemaValue["metadata"],
        pathPrefix: "components.\(name).metadata"
      )
      components.append(
        AnyComponentAPI(
          name: name,
          schema: schema,
          allowedParents: parents,
          allowedChildren: children,
          metadata: metadata,
          authoredSchema: schemaValue
        )
      )
    }
    return components
  }

  // MARK: - Functions

  private static func parseFunctionListEntry(_ item: JSONValue) throws -> (String, JSONValue) {
    guard let name = item["name"]?.stringValue, !name.isEmpty else {
      throw A2UICatalogError("Function list item is missing a valid 'name' string")
    }
    return (name, item)
  }

  private static func buildFunctions(
    root: OrderedDictionary<String, JSONValue>,
    allowedNames: Set<String>?,
    isAtLeastV10: Bool,
    allDefs: OrderedDictionary<String, JSONValue>,
    context: Context,
    liveFunctions: [String: any FunctionImplementation]
  ) throws -> [any FunctionImplementation] {
    guard let rawFunctions = root["functions"] else { return [] }
    var entries: [(String, JSONValue)] = []
    switch rawFunctions {
    case .object(let dict):
      for (name, def) in dict {
        entries.append((name, def))
      }
    case .array(let items):
      entries = try items.map(parseFunctionListEntry)
    default:
      throw A2UICatalogError("Catalog 'functions' must be a JSON object or array")
    }

    var included: [any FunctionImplementation] = []
    for (name, def) in entries {
      let api = try parseFunctionAPI(
        name: name,
        definition: def,
        allDefs: allDefs,
        context: context
      )
      // Caller constraints are validated for every declared function, including entries left out
      // by `$defs.anyFunction`.
      if isAtLeastV10 {
        try api.validateCallerConstraints()
      }
      if let allowedNames, !allowedNames.contains(name) { continue }
      if let liveImpl = liveFunctions[name] {
        included.append(CatalogBoundFunction(api: api, implementation: liveImpl))
      } else {
        included.append(SchemaOnlyFunction(api: api))
      }
    }
    return included
  }

  private static func parseFunctionAPI(
    name: String,
    definition: JSONValue,
    allDefs: OrderedDictionary<String, JSONValue>,
    context: Context
  ) throws -> FunctionAPI {
    let description = definition["description"]?.stringValue
    let rawReturnType =
      definition["returnType"] ?? definition["properties"]?["returnType"]?["const"]
    let returnType: FunctionReturnType
    if let rawReturnType {
      guard let returnTypeString = rawReturnType.stringValue else {
        throw A2UICatalogError("Invalid 'returnType' on function '\(name)': expected string")
      }
      guard let parsed = FunctionReturnType(rawValue: returnTypeString) else {
        throw A2UICatalogError("Unknown returnType '\(returnTypeString)' on function '\(name)'")
      }
      returnType = parsed
    } else {
      returnType = .any
    }

    let declaredCallers: AllowedCallers?
    if let rawCallers = definition["allowedCallers"] {
      guard let rawString = rawCallers.stringValue else {
        throw A2UICatalogError("Invalid 'allowedCallers' on function '\(name)': expected string")
      }
      guard let parsed = AllowedCallers(rawValue: rawString) else {
        throw A2UICatalogError("Unknown allowedCallers '\(rawString)' on function '\(name)'")
      }
      declaredCallers = parsed
    } else {
      declaredCallers = nil
    }

    let declaredActivation: Bool?
    if let rawActivation = definition["requiresUserActivation"] {
      guard let boolVal = rawActivation.boolValue else {
        throw A2UICatalogError(
          "Invalid 'requiresUserActivation' on function '\(name)': expected boolean"
        )
      }
      declaredActivation = boolVal
    } else {
      declaredActivation = nil
    }

    let argsSchemaValue = extractFunctionArgsSchema(from: definition)
    let schema = try compileSchemaWithDefs(argsSchemaValue, allDefs: allDefs, context: context)
    return FunctionAPI(
      name: name,
      description: description,
      returnType: returnType,
      schema: schema,
      allowedCallers: declaredCallers ?? .rendererOnly,
      requiresUserActivation: declaredActivation ?? false,
      declaredAllowedCallers: declaredCallers,
      declaredRequiresUserActivation: declaredActivation,
      authoredDefinition: definition
    )
  }

  private static func extractFunctionArgsSchema(from definition: JSONValue) -> JSONValue {
    if let argsSchema = definition["properties"]?["args"], argsSchema.objectValue != nil {
      return argsSchema
    }
    if let paramsObj = definition["parameters"]?.objectValue {
      if paramsObj["type"]?.stringValue == "object" {
        return .object(paramsObj)
      }
      return .object([
        "type": .string("object"),
        "properties": .object(paramsObj),
      ])
    }
    return .object(["type": .string("object")])
  }

  // MARK: - Theme

  private static func parseTheme(
    root: OrderedDictionary<String, JSONValue>,
    rawDefs: OrderedDictionary<String, JSONValue>,
    explicitThemeSchema: Schema?,
    allDefs: OrderedDictionary<String, JSONValue>,
    context: Context
  ) throws -> (Schema?, JSONValue?, Bool?) {
    let topLevelTheme = root["theme"]
    let defsTheme = rawDefs["theme"]
    let authoredThemeJSON = topLevelTheme ?? defsTheme
    let themeInDefs: Bool? =
      topLevelTheme != nil ? false : (defsTheme != nil ? true : nil)

    if let explicitThemeSchema {
      return (explicitThemeSchema, authoredThemeJSON ?? explicitThemeSchema.jsonValue, themeInDefs)
    }
    guard let authoredThemeJSON else {
      return (nil, nil, themeInDefs)
    }
    let compiled = try compileSchemaWithDefs(authoredThemeJSON, allDefs: allDefs, context: context)
    return (compiled, authoredThemeJSON, themeInDefs)
  }
}

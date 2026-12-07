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

  private static let v10ComponentEnvelopeKeys: Set<String> = [
    "@catalogId", "@accessibility", "@metadata", "@checks",
  ]

  private struct DocumentHeader {
    let root: OrderedDictionary<String, JSONValue>
    let catalogID: String
    let declaredProtocolVersion: String?
    let effectiveProtocolVersion: String
    let isAtLeastV10: Bool
  }

  private struct FunctionMetadata {
    let description: String?
    let returnType: FunctionReturnType
    let declaredCallers: AllowedCallers?
    let declaredActivation: Bool?
  }

  private static let fallbackEmptyObjectSchema = try! Schema(
    rawSchema: .object(["type": .string("object")]),
    context: Context(dialect: .draft2020_12)
  )

  package static func parse(
    _ json: JSONValue,
    id: String? = nil,
    protocolVersion: String? = nil
  ) throws -> AnyCatalog {
    let header = try validateDocumentHeader(json, id: id, protocolVersion: protocolVersion)
    let root = header.root

    if header.isAtLeastV10 {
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

    let (remoteSchemas, allDefs) = makeCompilationContext(
      root: root,
      isAtLeastV10: header.isAtLeastV10
    )

    let components = try buildComponents(
      root: root,
      allowedNames: componentUnion.allowedNames,
      allDefs: allDefs,
      remoteSchemas: remoteSchemas
    )
    let parsedFunctions = try buildFunctions(
      root: root,
      allowedNames: functionUnion.allowedNames,
      isAtLeastV10: header.isAtLeastV10,
      allDefs: allDefs,
      remoteSchemas: remoteSchemas
    )

    let (themeSchema, authoredThemeJSON, themeInDefs) = try parseTheme(
      root: root,
      rawDefs: rawDefs,
      allDefs: allDefs,
      remoteSchemas: remoteSchemas
    )

    let componentOrder = componentUnion.orderedNames ?? components.map(\.name)
    let functionOrder = functionUnion.orderedNames ?? parsedFunctions.map(\.api.name)
    let metadata = buildDocumentMetadata(
      root: root,
      rawDefs: rawDefs,
      componentUnion: componentUnion,
      functionUnion: functionUnion,
      themeInDefs: themeInDefs,
      componentOrder: componentOrder,
      functionOrder: functionOrder
    )

    let componentJSONs = Dictionary(
      uniqueKeysWithValues: components.compactMap { comp in
        comp.authoredSchema.map { (comp.name, $0) }
      }
    )
    let functionJSONs = Dictionary(
      uniqueKeysWithValues: parsedFunctions.compactMap { fn in
        (fn.api.authoredDefinition ?? fn.api.authoredArgsSchema).map { (fn.api.name, $0) }
      }
    )
    let schemaID = root["$id"]?.stringValue
    let defRefIndex = Catalog<AnyComponentAPI>.buildDefRefIndex(
      components: componentJSONs,
      functions: functionJSONs,
      theme: authoredThemeJSON ?? themeSchema?.jsonValue,
      definitions: metadata.storedDefs,
      schemaID: schemaID
    )
    let hasExplicitIndex =
      !header.isAtLeastV10 && parsedFunctions.contains { $0.api.name == "@index" }
    return Catalog(
      id: header.catalogID,
      protocolVersion: header.effectiveProtocolVersion,
      declaredProtocolVersion: header.declaredProtocolVersion,
      components: components,
      functions: parsedFunctions,
      themeSchema: themeSchema,
      authoredThemeSchema: authoredThemeJSON,
      instructions: root["instructions"]?.stringValue,
      schemaDialect: root["$schema"]?.stringValue,
      schemaID: schemaID,
      title: root["title"]?.stringValue,
      description: root["description"]?.stringValue,
      definitions: metadata.storedDefs,
      otherFields: metadata.otherFields,
      documentLayout: metadata.layout,
      hasExplicitIndexFunction: hasExplicitIndex,
      defRefIndex: defRefIndex
    )
  }

  /// Builds an ``AnyCatalog`` from a canonical catalog document paired with precompiled runtime
  /// component schemas and function implementations, skipping redundant JSON Schema compilation.
  package static func parseWithPrecompiledRuntime(
    _ json: JSONValue,
    id: String,
    protocolVersion: String,
    runtimeComponents: [AnyComponentAPI],
    runtimeFunctions: [any FunctionImplementation],
    themeSchema explicitThemeSchema: Schema?
  ) throws -> AnyCatalog {
    let header = try validateDocumentHeader(json, id: id, protocolVersion: protocolVersion)
    let root = header.root
    let rawDefs = root["$defs"]?.objectValue ?? [:]
    let componentUnion = parseUnionFilter(
      rawDefs["anyComponent"],
      sectionPrefix: "#/components/"
    )
    let functionUnion = parseUnionFilter(
      rawDefs["anyFunction"],
      sectionPrefix: "#/functions/"
    )

    let compObj = root["components"]?.objectValue ?? [:]
    var enrichedComponents: [String: AnyComponentAPI] = [:]
    enrichedComponents.reserveCapacity(runtimeComponents.count)
    var componentJSONs: [String: JSONValue] = [:]
    componentJSONs.reserveCapacity(runtimeComponents.count)
    for runtimeComp in runtimeComponents {
      let authored = compObj[runtimeComp.name]
      let meta =
        if let authored {
          try extractComponentMetadata(name: runtimeComp.name, schemaValue: authored)
        } else {
          (
            allowedParents: runtimeComp.allowedParents,
            allowedChildren: runtimeComp.allowedChildren,
            metadata: runtimeComp.metadata
          )
        }
      enrichedComponents[runtimeComp.name] = AnyComponentAPI(
        name: runtimeComp.name,
        schema: runtimeComp.schema,
        allowedParents: meta.allowedParents ?? runtimeComp.allowedParents,
        allowedChildren: meta.allowedChildren ?? runtimeComp.allowedChildren,
        metadata: meta.metadata ?? runtimeComp.metadata,
        authoredSchema: authored
      )
      if let authored {
        componentJSONs[runtimeComp.name] = authored
      }
    }

    var functionMap = Dictionary(
      runtimeFunctions.map { ($0.api.name, $0) },
      uniquingKeysWith: { _, last in last }
    )
    let parsedFunctionEntries = try parseFunctionEntries(root: root)
    var authoredAPIs: [String: FunctionAPI] = [:]
    authoredAPIs.reserveCapacity(parsedFunctionEntries.count)
    var functionJSONs: [String: JSONValue] = [:]
    functionJSONs.reserveCapacity(parsedFunctionEntries.count)
    var parsedOrder: [String] = []
    parsedOrder.reserveCapacity(parsedFunctionEntries.count)
    var hasExplicitIndex = false

    for (name, def) in parsedFunctionEntries {
      let fnMeta = try parseFunctionMetadata(name: name, definition: def)
      if let allowed = functionUnion.allowedNames, !allowed.contains(name) { continue }
      if name == "@index" { hasExplicitIndex = true }
      parsedOrder.append(name)
      guard name != "@index" else { continue }
      let api = FunctionAPI(
        name: name,
        description: fnMeta.description,
        returnType: fnMeta.returnType,
        schema: functionMap[name]?.api.schema ?? fallbackEmptyObjectSchema,
        allowedCallers: fnMeta.declaredCallers ?? .rendererOnly,
        requiresUserActivation: fnMeta.declaredActivation ?? false,
        declaredAllowedCallers: fnMeta.declaredCallers,
        declaredRequiresUserActivation: fnMeta.declaredActivation,
        authoredDefinition: def,
        authoredArgsSchema: extractFunctionArgsSchema(from: def)
      )
      authoredAPIs[name] = api
      functionJSONs[name] = def
    }

    if header.isAtLeastV10 && functionMap["@index"] == nil {
      functionMap["@index"] = IndexFunction()
    }

    let topLevelTheme = root["theme"]
    let defsTheme = rawDefs["theme"]
    let authoredThemeJSON = topLevelTheme ?? defsTheme ?? explicitThemeSchema?.jsonValue
    let themeInDefs: Bool? =
      topLevelTheme != nil ? false : (defsTheme != nil ? true : nil)

    let componentOrder = componentUnion.orderedNames ?? runtimeComponents.map(\.name)
    let functionOrder = functionUnion.orderedNames ?? parsedOrder
    let metadata = buildDocumentMetadata(
      root: root,
      rawDefs: rawDefs,
      componentUnion: componentUnion,
      functionUnion: functionUnion,
      themeInDefs: themeInDefs,
      componentOrder: componentOrder,
      functionOrder: functionOrder
    )
    let schemaID = root["$id"]?.stringValue
    let defRefIndex = Catalog<AnyComponentAPI>.buildDefRefIndex(
      components: componentJSONs,
      functions: functionJSONs,
      theme: authoredThemeJSON ?? explicitThemeSchema?.jsonValue,
      definitions: metadata.storedDefs,
      schemaID: schemaID
    )
    let storage = CatalogMetadataStorage(
      instructions: root["instructions"]?.stringValue,
      schemaDialect: root["$schema"]?.stringValue,
      schemaID: schemaID,
      title: root["title"]?.stringValue,
      description: root["description"]?.stringValue,
      declaredProtocolVersion: header.declaredProtocolVersion,
      definitions: metadata.storedDefs,
      authoredFunctionAPIs: authoredAPIs,
      authoredThemeSchema: authoredThemeJSON,
      otherFields: metadata.otherFields,
      documentLayout: metadata.layout,
      hasExplicitIndexFunction: hasExplicitIndex,
      defRefIndex: defRefIndex
    )
    return Catalog(
      id: header.catalogID,
      protocolVersion: header.effectiveProtocolVersion,
      componentsMap: enrichedComponents,
      functionsMap: functionMap,
      themeSchema: explicitThemeSchema,
      metadataStorage: storage
    )
  }

  private static func validateDocumentHeader(
    _ json: JSONValue,
    id: String?,
    protocolVersion: String?
  ) throws -> DocumentHeader {
    guard let root = json.objectValue else {
      throw A2UICatalogError("Catalog schema must be a JSON object")
    }
    let catalogID = id ?? root["catalogId"]?.stringValue
    guard let catalogID, !catalogID.isEmpty else {
      throw A2UICatalogError("catalog_id must be provided or exist in catalog schema")
    }
    let declaredProtocolVersion = root["protocolVersion"]?.stringValue
    let effectiveProtocolVersion = normalizeProtocolVersion(
      protocolVersion ?? declaredProtocolVersion
    )
    return DocumentHeader(
      root: root,
      catalogID: catalogID,
      declaredProtocolVersion: declaredProtocolVersion,
      effectiveProtocolVersion: effectiveProtocolVersion,
      isAtLeastV10: Self.isAtLeastV10(effectiveProtocolVersion)
    )
  }

  private static func buildDocumentMetadata(
    root: OrderedDictionary<String, JSONValue>,
    rawDefs: OrderedDictionary<String, JSONValue>,
    componentUnion: UnionFilter,
    functionUnion: UnionFilter,
    themeInDefs: Bool?,
    componentOrder: [String],
    functionOrder: [String]
  ) -> (
    storedDefs: OrderedDictionary<String, JSONValue>,
    otherFields: OrderedDictionary<String, JSONValue>,
    layout: CatalogDocumentLayout
  ) {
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
      componentOrder: componentOrder,
      functionOrder: functionOrder
    )
    return (storedDefs, otherFields, layout)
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
    let rootJSON = JSONValue.object(root)
    if let components = root["components"]?.objectValue {
      for (name, def) in components {
        guard UnicodeIdentifierValidator.isValidIdentifier(name) else {
          throw A2UICatalogError("Invalid UAX #31 component identifier: '\(name)'")
        }
        if let rawMeta = def["metadata"] {
          _ = try MetadataValidator.validate(rawMeta, pathPrefix: "components.\(name).metadata")
        }
        var visitedRefs: Set<String> = []
        try validateComponentPropertyIdentifiers(
          def,
          componentName: name,
          rootJSON: rootJSON,
          visitedRefs: &visitedRefs
        )
      }
    }
    if let functions = root["functions"]?.objectValue {
      for (name, def) in functions {
        try validateV10FunctionIdentifiers(name: name, definition: def, rootJSON: rootJSON)
      }
    } else if let functionList = root["functions"]?.arrayValue {
      for entry in functionList {
        let (name, definition) = try parseFunctionListEntry(entry)
        try validateV10FunctionIdentifiers(
          name: name,
          definition: definition,
          rootJSON: rootJSON
        )
      }
    }
  }

  private static func mergedLocalDefsRoot(
    for node: JSONValue,
    baseRoot: JSONValue
  ) -> JSONValue {
    guard let localDefs = node["$defs"]?.objectValue, !localDefs.isEmpty else {
      return baseRoot
    }
    var rootObj = baseRoot.objectValue ?? [:]
    var defs = rootObj["$defs"]?.objectValue ?? [:]
    for (key, value) in localDefs {
      defs[key] = value
    }
    rootObj["$defs"] = .object(defs)
    return .object(rootObj)
  }

  private static func validateComponentPropertyIdentifiers(
    _ definition: JSONValue,
    componentName: String,
    rootJSON: JSONValue,
    visitedRefs: inout Set<String>
  ) throws {
    let lookupJSON = mergedLocalDefsRoot(for: definition, baseRoot: rootJSON)
    if let ref = definition["$ref"]?.stringValue,
      ref.hasPrefix("#/$defs/"),
      visitedRefs.insert(ref).inserted,
      let resolved = CatalogJSONPointer.resolve(ref, in: lookupJSON)
    {
      try validateComponentPropertyIdentifiers(
        resolved,
        componentName: componentName,
        rootJSON: lookupJSON,
        visitedRefs: &visitedRefs
      )
    }
    if let props = definition["properties"]?.objectValue {
      for propName in props.keys
      where !v10ComponentEnvelopeKeys.contains(propName)
        && !UnicodeIdentifierValidator.isValidIdentifier(propName)
      {
        throw A2UICatalogError(
          "Invalid UAX #31 property identifier '\(propName)' in component '\(componentName)'"
        )
      }
    }
    if let branches = definition["allOf"]?.arrayValue {
      for branch in branches {
        try validateComponentPropertyIdentifiers(
          branch,
          componentName: componentName,
          rootJSON: lookupJSON,
          visitedRefs: &visitedRefs
        )
      }
    }
  }

  private static func validateV10FunctionIdentifiers(
    name: String,
    definition: JSONValue,
    rootJSON: JSONValue
  ) throws {
    guard !name.hasPrefix("@"), UnicodeIdentifierValidator.isValidIdentifier(name) else {
      throw A2UICatalogError("Invalid UAX #31 function identifier: '\(name)'")
    }
    var visitedRefs: Set<String> = []
    if let paramsSchema = definition["parameters"] {
      guard let paramsObj = paramsSchema.objectValue else { return }
      if isFullParameterSchema(paramsObj) {
        try validateFunctionSchemaParameterIdentifiers(
          paramsSchema,
          functionName: name,
          rootJSON: rootJSON,
          visitedRefs: &visitedRefs
        )
      } else {
        for argName in paramsObj.keys where !UnicodeIdentifierValidator.isValidIdentifier(argName) {
          throw A2UICatalogError(
            "Invalid UAX #31 argument identifier '\(argName)' in function '\(name)'"
          )
        }
      }
    } else if let argsSchema = definition["properties"]?["args"] {
      try validateFunctionSchemaParameterIdentifiers(
        argsSchema,
        functionName: name,
        rootJSON: rootJSON,
        visitedRefs: &visitedRefs
      )
    }
  }

  package static func isFullParameterSchema(
    _ obj: OrderedDictionary<String, JSONValue>
  ) -> Bool {
    obj["properties"]?.objectValue != nil
      || obj["type"]?.stringValue != nil
      || obj["type"]?.arrayValue != nil
      || obj["allOf"]?.arrayValue != nil
      || obj["anyOf"]?.arrayValue != nil
      || obj["oneOf"]?.arrayValue != nil
      || obj["$ref"]?.stringValue != nil
      || obj["$defs"]?.objectValue != nil
      || obj["$schema"]?.stringValue != nil
      || obj["required"]?.arrayValue != nil
  }

  private static func validateFunctionSchemaParameterIdentifiers(
    _ schema: JSONValue,
    functionName: String,
    rootJSON: JSONValue,
    visitedRefs: inout Set<String>
  ) throws {
    let lookupJSON = mergedLocalDefsRoot(for: schema, baseRoot: rootJSON)
    if let ref = schema["$ref"]?.stringValue,
      ref.hasPrefix("#/$defs/"),
      visitedRefs.insert(ref).inserted,
      let resolved = CatalogJSONPointer.resolve(ref, in: lookupJSON)
    {
      try validateFunctionSchemaParameterIdentifiers(
        resolved,
        functionName: functionName,
        rootJSON: lookupJSON,
        visitedRefs: &visitedRefs
      )
    }
    if let props = schema["properties"]?.objectValue {
      for argName in props.keys where !UnicodeIdentifierValidator.isValidIdentifier(argName) {
        throw A2UICatalogError(
          "Invalid UAX #31 argument identifier '\(argName)' in function '\(functionName)'"
        )
      }
    }
    for combinator in ["allOf", "anyOf", "oneOf"] {
      if let branches = schema[combinator]?.arrayValue {
        for branch in branches {
          try validateFunctionSchemaParameterIdentifiers(
            branch,
            functionName: functionName,
            rootJSON: lookupJSON,
            visitedRefs: &visitedRefs
          )
        }
      }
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
  ) -> ([String: JSONValue], OrderedDictionary<String, JSONValue>) {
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

    return (RemoteSchemaAliases.identifyingAliases(in: remoteSchemas), allDefs)
  }

  private struct LocalRefResolver {
    let root: OrderedDictionary<String, JSONValue>
    let rootJSON: JSONValue
    let rootSchemaID: String?
    var defs: OrderedDictionary<String, JSONValue>
    private var hoistedKeys: [String: String] = [:]
    private var walkedDefs: Set<String> = []
    private var nextHoistedIndex = 0

    init(
      root: OrderedDictionary<String, JSONValue>,
      allDefs: OrderedDictionary<String, JSONValue>
    ) {
      self.root = root
      self.rootJSON = .object(root)
      self.rootSchemaID = root["$id"]?.stringValue
      self.defs = allDefs
    }

    mutating func walkSchemaRoot(_ schema: JSONValue) throws -> JSONValue {
      if case .object(var obj) = schema,
        let localDefs = obj.removeValue(forKey: "$defs")?.objectValue,
        !localDefs.isEmpty
      {
        let localDefMap = try liftLocalDefs(localDefs)
        return try walk(.object(obj), isSchemaMap: false, localDefMap: localDefMap)
      }
      return try walk(schema, isSchemaMap: false, localDefMap: [:])
    }

    private mutating func liftLocalDefs(
      _ localDefs: OrderedDictionary<String, JSONValue>
    ) throws -> [String: String] {
      var renameMap: [String: String] = [:]
      renameMap.reserveCapacity(localDefs.count)
      // Reserve all hoisted names upfront so direct and mutual references within local `$defs`
      // resolve consistently without colliding with root or caller-scoped definitions.
      for localName in localDefs.keys {
        let hoistedKey = allocateHoistedKey()
        renameMap[localName] = hoistedKey
        walkedDefs.insert(hoistedKey)
        defs[hoistedKey] = .object([:])
      }
      for (localName, localValue) in localDefs {
        guard let hoistedKey = renameMap[localName] else { continue }
        defs[hoistedKey] = try walk(localValue, isSchemaMap: false, localDefMap: renameMap)
      }
      return renameMap
    }

    mutating func walk(
      _ value: JSONValue,
      isSchemaMap: Bool,
      localDefMap: [String: String]
    ) throws -> JSONValue {
      switch value {
      case .object(var dict):
        if !isSchemaMap, let ref = dict["$ref"]?.stringValue {
          if let pointer = nonDefsLocalPointer(for: ref) {
            let defKey = try hoistPointer(pointer, originalRef: ref)
            dict["$ref"] = .string("#/$defs/\(CatalogJSONPointer.escapeSegment(defKey))")
          } else if ref.hasPrefix("#/$defs/") {
            let afterPrefix = String(ref.dropFirst("#/$defs/".count))
            let parts = afterPrefix.split(
              separator: "/",
              maxSplits: 1,
              omittingEmptySubsequences: false
            )
            let defKey = parts.first.map { CatalogJSONPointer.unescapeSegment(String($0)) } ?? ""
            if let remapped = localDefMap[defKey] {
              let suffix = parts.count > 1 ? "/\(parts[1])" : ""
              dict["$ref"] = .string(
                "#/$defs/\(CatalogJSONPointer.escapeSegment(remapped))\(suffix)"
              )
            } else {
              try ensureDefWalked(forDefKey: defKey)
            }
          }
        }
        for (key, child) in dict {
          if !isSchemaMap && (key == "$ref" || instanceDataKeywords.contains(key)) {
            continue
          }
          let isMapKey =
            key == "properties" || key == "patternProperties"
            || key == "dependentSchemas" || key == "$defs"
          dict[key] = try walk(
            child,
            isSchemaMap: !isSchemaMap && isMapKey,
            localDefMap: localDefMap
          )
        }
        return .object(dict)
      case .array(let items):
        return .array(
          try items.map { try walk($0, isSchemaMap: false, localDefMap: localDefMap) }
        )
      default:
        return value
      }
    }

    private func nonDefsLocalPointer(for ref: String) -> String? {
      if ref.hasPrefix("#/") {
        return ref.hasPrefix("#/$defs/") ? nil : ref
      }
      for prefix in ["catalog.json", rootSchemaID].compactMap(\.self) where !prefix.isEmpty {
        let base = "\(prefix)#/"
        guard ref.hasPrefix(base) else { continue }
        let fragment = String(ref.dropFirst(prefix.count))
        if fragment == "#/$defs/anyComponent" || fragment == "#/$defs/anyFunction" {
          return nil
        }
        return fragment
      }
      return nil
    }

    private mutating func ensureDefWalked(forDefKey defKey: String) throws {
      guard !defKey.isEmpty, !walkedDefs.contains(defKey), let defValue = defs[defKey] else {
        return
      }
      walkedDefs.insert(defKey)
      defs[defKey] = try walk(defValue, isSchemaMap: false, localDefMap: [:])
    }

    private mutating func hoistPointer(_ pointer: String, originalRef: String) throws -> String {
      if let existingKey = hoistedKeys[pointer] {
        return existingKey
      }
      guard let target = CatalogJSONPointer.resolve(pointer, in: rootJSON) else {
        throw A2UICatalogError("Unresolved local $ref '\(originalRef)'")
      }
      let key = allocateHoistedKey()
      // Register the pointer and a placeholder before recursing so direct or mutual cycles halt.
      hoistedKeys[pointer] = key
      walkedDefs.insert(key)
      defs[key] = .object([:])
      defs[key] = try walkSchemaRoot(target)
      return key
    }

    private mutating func allocateHoistedKey() -> String {
      while true {
        let candidate = "__local_ref_\(nextHoistedIndex)"
        nextHoistedIndex += 1
        if defs[candidate] == nil && candidate != "anyComponent" && candidate != "anyFunction" {
          return candidate
        }
      }
    }
  }

  private static func compileSchemaWithDefs(
    _ rawValue: JSONValue,
    root: OrderedDictionary<String, JSONValue>,
    allDefs: OrderedDictionary<String, JSONValue>,
    remoteSchemas: [String: JSONValue]
  ) throws -> Schema {
    // Each standalone component/function/theme schema needs its own Context because JSONSchema
    // caches the root in-memory document by its default URI, which would collide across schemas.
    let context = Context(dialect: .draft2020_12, remoteSchema: remoteSchemas)
    if case .boolean = rawValue {
      return try Schema(rawSchema: rawValue, context: context)
    }
    guard rawValue.objectValue != nil else {
      throw A2UICatalogError("Schema definition must be a JSON object or boolean")
    }
    var resolver = LocalRefResolver(root: root, allDefs: allDefs)
    guard case .object(var walkedObj) = try resolver.walkSchemaRoot(rawValue) else {
      return try Schema(rawSchema: rawValue, context: context)
    }
    if !resolver.defs.isEmpty {
      walkedObj["$defs"] = .object(resolver.defs)
    }
    return try Schema(rawSchema: .object(walkedObj), context: context)
  }

  // MARK: - Components

  private static func extractComponentMetadata(
    name: String,
    schemaValue: JSONValue
  ) throws -> (
    allowedParents: [String]?,
    allowedChildren: [String]?,
    metadata: [String: JSONValue]?
  ) {
    let parents = schemaValue["allowedParents"]?.arrayValue?.compactMap(\.stringValue)
    let children = schemaValue["allowedChildren"]?.arrayValue?.compactMap(\.stringValue)
    let metadata = try MetadataValidator.validate(
      schemaValue["metadata"],
      pathPrefix: "components.\(name).metadata"
    )
    return (parents, children, metadata)
  }

  private static func buildComponents(
    root: OrderedDictionary<String, JSONValue>,
    allowedNames: Set<String>?,
    allDefs: OrderedDictionary<String, JSONValue>,
    remoteSchemas: [String: JSONValue]
  ) throws -> [AnyComponentAPI] {
    guard let rawComponents = root["components"] else { return [] }
    guard let compObj = rawComponents.objectValue else {
      throw A2UICatalogError("Catalog 'components' must be a JSON object")
    }
    var components: [AnyComponentAPI] = []
    for (name, schemaValue) in compObj {
      if let allowedNames, !allowedNames.contains(name) { continue }
      let schema = try compileSchemaWithDefs(
        schemaValue,
        root: root,
        allDefs: allDefs,
        remoteSchemas: remoteSchemas
      )
      let meta = try extractComponentMetadata(name: name, schemaValue: schemaValue)
      components.append(
        AnyComponentAPI(
          name: name,
          schema: schema,
          allowedParents: meta.allowedParents,
          allowedChildren: meta.allowedChildren,
          metadata: meta.metadata,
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

  private static func parseFunctionEntries(
    root: OrderedDictionary<String, JSONValue>
  ) throws -> [(String, JSONValue)] {
    guard let rawFunctions = root["functions"] else { return [] }
    switch rawFunctions {
    case .object(let dict):
      return dict.map { ($0.key, $0.value) }
    case .array(let items):
      var seen: Set<String> = []
      return try items.map { item in
        let (name, entry) = try parseFunctionListEntry(item)
        guard seen.insert(name).inserted else {
          throw A2UICatalogError("Duplicate function name '\(name)'")
        }
        return (name, entry)
      }
    default:
      throw A2UICatalogError("Catalog 'functions' must be a JSON object or array")
    }
  }

  private static func buildFunctions(
    root: OrderedDictionary<String, JSONValue>,
    allowedNames: Set<String>?,
    isAtLeastV10: Bool,
    allDefs: OrderedDictionary<String, JSONValue>,
    remoteSchemas: [String: JSONValue]
  ) throws -> [any FunctionImplementation] {
    let entries = try parseFunctionEntries(root: root)
    guard !entries.isEmpty else { return [] }

    var included: [any FunctionImplementation] = []
    for (name, def) in entries {
      let api = try parseFunctionAPI(
        name: name,
        definition: def,
        root: root,
        allDefs: allDefs,
        remoteSchemas: remoteSchemas
      )
      // Caller constraints are validated for every declared function, including entries left out
      // by `$defs.anyFunction`.
      if isAtLeastV10 {
        try api.validateCallerConstraints()
      }
      if let allowedNames, !allowedNames.contains(name) { continue }
      included.append(SchemaOnlyFunction(api: api))
    }
    return included
  }

  private static func parseFunctionMetadata(
    name: String,
    definition: JSONValue
  ) throws -> FunctionMetadata {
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

    return FunctionMetadata(
      description: description,
      returnType: returnType,
      declaredCallers: declaredCallers,
      declaredActivation: declaredActivation
    )
  }

  private static func parseFunctionAPI(
    name: String,
    definition: JSONValue,
    root: OrderedDictionary<String, JSONValue>,
    allDefs: OrderedDictionary<String, JSONValue>,
    remoteSchemas: [String: JSONValue]
  ) throws -> FunctionAPI {
    let meta = try parseFunctionMetadata(name: name, definition: definition)
    let argsSchemaValue = extractFunctionArgsSchema(from: definition)
    let schema = try compileSchemaWithDefs(
      argsSchemaValue,
      root: root,
      allDefs: allDefs,
      remoteSchemas: remoteSchemas
    )
    return FunctionAPI(
      name: name,
      description: meta.description,
      returnType: meta.returnType,
      schema: schema,
      allowedCallers: meta.declaredCallers ?? .rendererOnly,
      requiresUserActivation: meta.declaredActivation ?? false,
      declaredAllowedCallers: meta.declaredCallers,
      declaredRequiresUserActivation: meta.declaredActivation,
      authoredDefinition: definition,
      authoredArgsSchema: argsSchemaValue
    )
  }

  package static func extractFunctionArgsSchema(from definition: JSONValue) -> JSONValue {
    if let argsSchema = definition["properties"]?["args"], argsSchema.objectValue != nil {
      return argsSchema
    }
    if let paramsObj = definition["parameters"]?.objectValue {
      if isFullParameterSchema(paramsObj) {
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
    allDefs: OrderedDictionary<String, JSONValue>,
    remoteSchemas: [String: JSONValue]
  ) throws -> (Schema?, JSONValue?, Bool?) {
    let topLevelTheme = root["theme"]
    let defsTheme = rawDefs["theme"]
    let authoredThemeJSON = topLevelTheme ?? defsTheme
    let themeInDefs: Bool? =
      topLevelTheme != nil ? false : (defsTheme != nil ? true : nil)

    guard let authoredThemeJSON else {
      return (nil, nil, themeInDefs)
    }
    let compiled = try compileSchemaWithDefs(
      authoredThemeJSON,
      root: root,
      allDefs: allDefs,
      remoteSchemas: remoteSchemas
    )
    return (compiled, authoredThemeJSON, themeInDefs)
  }
}

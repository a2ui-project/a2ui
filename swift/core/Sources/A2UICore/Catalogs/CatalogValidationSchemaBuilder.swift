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
import JSONSchema
import OrderedCollections
import OrderedJSON

/// Builds a self-contained, bundled JSON Schema (`Catalog.validationSchema()`)
/// for validating A2UI payloads and prompting models.
package enum CatalogValidationSchemaBuilder {
  private static let draft202012Dialect = "https://json-schema.org/draft/2020-12/schema"
  private static let builtDefNames: Set<String> = ["theme", "anyComponent", "anyFunction"]
  private static let componentMergedKeys: Set<String> = [
    "$defs",
    "additionalProperties",
    "allOf",
    "allowedChildren",
    "allowedParents",
    "description",
    "metadata",
    "properties",
    "required",
    "type",
    "unevaluatedProperties",
  ]

  package static func build<Component: ComponentAPI>(
    _ catalog: Catalog<Component>
  ) -> JSONValue {
    let isAtLeastV10 = catalog.isAtLeastV10
    let standardDoc = isAtLeastV10 ? A2UICommonSchema.v10Document : A2UICommonSchema.document
    let standardDefs = standardDoc["$defs"]?.objectValue ?? [:]
    let v10StandardDefs = A2UICommonSchema.v10Document["$defs"]?.objectValue ?? [:]
    let catalogDocument = CatalogJSONSerializer.serialize(catalog)

    let componentNames = CatalogDocumentLayout.orderedNames(
      Array(catalog.components.keys),
      preferredOrder: catalog.documentLayout.componentOrder
    )
    let rawFunctionNames = catalog.functions.keys.filter { name in
      name != "@index" || (!isAtLeastV10 && catalog.hasExplicitIndexFunction)
    }
    let functionNames = CatalogDocumentLayout.orderedNames(
      Array(rawFunctionNames),
      preferredOrder: catalog.documentLayout.functionOrder
    )

    var hoistedLocalDefs: OrderedDictionary<String, JSONValue> = [:]
    var serializedComponents: OrderedDictionary<String, JSONValue> = [:]
    for name in componentNames {
      if let component = catalog.components[name] {
        serializedComponents[name] = serializeComponent(
          name: name,
          component: component,
          catalogDocument: catalogDocument,
          authoredDefs: catalog.definitions,
          isAtLeastV10: isAtLeastV10,
          standardDefs: standardDefs,
          v10StandardDefs: v10StandardDefs,
          hoistedLocalDefs: &hoistedLocalDefs
        )
      }
    }

    var serializedFunctions: OrderedDictionary<String, JSONValue> = [:]
    for name in functionNames {
      if let fn = catalog.functions[name] {
        let api = catalog.authoredFunctionAPIs[name] ?? fn.api
        serializedFunctions[name] = serializeFunction(
          name: name,
          api: api,
          catalogDocument: catalogDocument,
          authoredDefs: catalog.definitions,
          isAtLeastV10: isAtLeastV10,
          standardDefs: standardDefs,
          hoistedLocalDefs: &hoistedLocalDefs
        )
      }
    }

    var defs: OrderedDictionary<String, JSONValue> = [:]
    if let themeValue = catalog.authoredThemeSchema ?? catalog.themeSchema?.jsonValue {
      let keptTheme = keepAuthoredDefRefs(
        themeValue,
        rootDoc: catalogDocument,
        authoredDefs: catalog.definitions,
        standardDefs: standardDefs
      )
      let localizedTheme = restoreRefs(keptTheme, standardDefs: standardDefs)
      let validatedTheme = validationTheme(from: localizedTheme)
      if let localThemeDefs = themeValue["$defs"]?.objectValue {
        defs["theme"] = hoistRemainingLocalDefs(
          in: validatedTheme,
          localDefs: localThemeDefs,
          prefix: "theme",
          authoredDefs: catalog.definitions,
          standardDefs: standardDefs,
          rootDoc: catalogDocument,
          into: &hoistedLocalDefs
        )
      } else {
        defs["theme"] = validatedTheme
      }
    }
    let componentRefs: [JSONValue] = componentNames.map { name in
      .object(["$ref": .string("#/components/\(CatalogJSONPointer.escapeSegment(name))")])
    }
    defs["anyComponent"] =
      componentRefs.isEmpty
      ? .object(["not": .object([:])])
      : .object([
        "oneOf": .array(componentRefs),
        "discriminator": .object(["propertyName": .string("component")]),
      ])
    if !functionNames.isEmpty {
      let functionRefs: [JSONValue] = functionNames.map { name in
        .object(["$ref": .string("#/functions/\(CatalogJSONPointer.escapeSegment(name))")])
      }
      defs["anyFunction"] = .object(["oneOf": .array(functionRefs)])
    }

    // Collect referenced `$defs` iteratively until fixed point.
    var defsCountBefore = -1
    while defs.count > defsCountBefore {
      defsCountBefore = defs.count
      var referenced: Set<String> = []
      collectReferencedDefs(.object(serializedComponents), into: &referenced)
      collectReferencedDefs(.object(serializedFunctions), into: &referenced)
      collectReferencedDefs(.object(defs), into: &referenced)

      for refName in referenced.sorted() {
        if defs[refName] != nil { continue }
        if let hoistedDef = hoistedLocalDefs[refName] {
          defs[refName] = hoistedDef
        } else if let standardDef = standardDefs[refName] {
          defs[refName] = standardDef
        } else if let authoredDef = catalog.definitions[refName],
          !builtDefNames.contains(refName)
        {
          let kept = keepAuthoredDefRefs(
            authoredDef,
            rootDoc: catalogDocument,
            authoredDefs: catalog.definitions,
            standardDefs: standardDefs
          )
          defs[refName] = restoreRefs(kept, standardDefs: standardDefs)
        }
      }
    }

    let namesFunctionUnion = localizeExternalDefRefs(in: &defs)
    if namesFunctionUnion && defs["anyFunction"] == nil {
      defs["anyFunction"] = .object(["not": .object([:])])
    }

    var result: OrderedDictionary<String, JSONValue> = [
      "$schema": .string(draft202012Dialect)
    ]
    if let declared = catalog.declaredProtocolVersion, !declared.isEmpty {
      result["protocolVersion"] = .string(semverString(declared))
    }
    result["catalogId"] = .string(catalog.id)
    if let instructions = catalog.instructions {
      result["instructions"] = .string(instructions)
    }
    result["components"] = .object(serializedComponents)
    if !serializedFunctions.isEmpty {
      result["functions"] = .object(serializedFunctions)
    }
    result["$defs"] = .object(defs)
    return .object(result)
  }

  // MARK: - Components

  private static func serializeComponent<Component: ComponentAPI>(
    name: String,
    component: Component,
    catalogDocument: JSONValue,
    authoredDefs: OrderedDictionary<String, JSONValue>,
    isAtLeastV10: Bool,
    standardDefs: OrderedDictionary<String, JSONValue>,
    v10StandardDefs: OrderedDictionary<String, JSONValue>,
    hoistedLocalDefs: inout OrderedDictionary<String, JSONValue>
  ) -> JSONValue {
    let rawComponent =
      (component as? AnyComponentAPI)?.authoredSchema ?? component.schema.jsonValue
    if case .boolean = rawComponent {
      return rawComponent
    }
    let rawObj = rawComponent.objectValue ?? [:]
    var localComponentDefs = rawObj["$defs"]?.objectValue ?? [:]
    let componentLookupDoc = mergeDefs(localComponentDefs, into: catalogDocument)
    let customProperties = inspectAuthoredComponent(
      rawComponent,
      rootDoc: componentLookupDoc
    )

    var subSchemas: [OrderedDictionary<String, JSONValue>] = []
    var unmerged: [JSONValue] = []
    var visitedPointers: Set<String> = []
    collectComponentSubSchemas(
      rawObj,
      rootDoc: componentLookupDoc,
      into: &subSchemas,
      visited: &visitedPointers,
      isAtLeastV10: isAtLeastV10,
      v10StandardDefs: v10StandardDefs,
      unmerged: &unmerged,
      localDefs: &localComponentDefs
    )

    var mergedProperties: OrderedDictionary<String, JSONValue> = [:]
    var requiredSet: Set<String> = []
    var requiredOrder: [String] = []
    var subSchemaDescription: String?

    for sub in subSchemas {
      if let desc = sub["description"]?.stringValue {
        subSchemaDescription = desc
      }
      if let props = sub["properties"]?.objectValue {
        for (propKey, propValue) in props {
          mergedProperties[propKey] = propValue
        }
      }
      if let req = sub["required"]?.arrayValue {
        for item in req {
          if let reqKey = item.stringValue, requiredSet.insert(reqKey).inserted {
            requiredOrder.append(reqKey)
          }
        }
      }
    }

    var envelope: Set<String> = ["id", "component", "@catalogId"]
    if !customProperties.contains("catalogId") {
      envelope.insert("catalogId")
    }

    var innerProperties: OrderedDictionary<String, JSONValue> = [:]
    var idProperty: OrderedDictionary<String, JSONValue> = [:]
    localizeRef(&idProperty, fragment: "ComponentId", standardDefs: standardDefs)
    innerProperties["id"] = .object(idProperty)
    innerProperties["component"] = .object(["const": .string(name)])

    for (propKey, propValue) in mergedProperties where !envelope.contains(propKey) {
      let kept = keepAuthoredDefRefs(
        propValue,
        rootDoc: catalogDocument,
        authoredDefs: authoredDefs,
        standardDefs: standardDefs,
        inheritedLocalDefs: localComponentDefs
      )
      innerProperties[propKey] = restoreRefs(kept, standardDefs: standardDefs)
    }

    var innerRequired: [JSONValue] = [.string("id")]
    for reqKey in requiredOrder where !envelope.contains(reqKey) {
      innerRequired.append(.string(reqKey))
    }
    innerRequired.append(.string("component"))

    let compDescription = rawObj["description"]?.stringValue ?? subSchemaDescription
    let rawClosed = rawObj["unevaluatedProperties"] ?? rawObj["additionalProperties"]
    let closed = rawClosed.map { closedSchema in
      let kept = keepAuthoredDefRefs(
        closedSchema,
        rootDoc: catalogDocument,
        authoredDefs: authoredDefs,
        standardDefs: standardDefs,
        inheritedLocalDefs: localComponentDefs
      )
      return restoreRefs(kept, standardDefs: standardDefs)
    }

    var extraKeywords: OrderedDictionary<String, JSONValue> = [:]
    var preservedLocalTopRef: String?
    for (key, value) in rawObj where !componentMergedKeys.contains(key) {
      if key == "$ref", let refStr = value.stringValue,
        let refDefName = CatalogJSONPointer.defName(from: refStr),
        localComponentDefs[refDefName] != nil
      {
        preservedLocalTopRef = refStr
        continue
      }
      extraKeywords[key] = value
    }

    var output: OrderedDictionary<String, JSONValue> = ["type": .string("object")]
    if let preservedLocalTopRef {
      output["$ref"] = .string(preservedLocalTopRef)
    }
    if !extraKeywords.isEmpty {
      let keptExtra = keepAuthoredDefRefs(
        .object(extraKeywords),
        rootDoc: catalogDocument,
        authoredDefs: authoredDefs,
        standardDefs: standardDefs,
        inheritedLocalDefs: localComponentDefs
      )
      if let localizedExtra = restoreRefs(keptExtra, standardDefs: standardDefs).objectValue {
        for (key, value) in localizedExtra {
          output[key] = value
        }
      }
    }
    if let compDescription {
      output["description"] = .string(compDescription)
    }
    if let parents = component.allowedParents, !parents.isEmpty {
      output["allowedParents"] = .array(parents.map(JSONValue.string))
    }
    if let children = component.allowedChildren, !children.isEmpty {
      output["allowedChildren"] = .array(children.map(JSONValue.string))
    }
    output["properties"] = .object(innerProperties)
    output["required"] = .array(innerRequired)
    if !unmerged.isEmpty {
      output["allOf"] = .array(
        unmerged.map { item in
          let kept = keepAuthoredDefRefs(
            item,
            rootDoc: catalogDocument,
            authoredDefs: authoredDefs,
            standardDefs: standardDefs,
            inheritedLocalDefs: localComponentDefs
          )
          return restoreRefs(kept, standardDefs: standardDefs)
        }
      )
    }
    if let closed {
      output["unevaluatedProperties"] = closed
    } else if !isAtLeastV10 {
      output["unevaluatedProperties"] = .boolean(false)
    }
    return hoistRemainingLocalDefs(
      in: .object(output),
      localDefs: localComponentDefs,
      prefix: name,
      authoredDefs: authoredDefs,
      standardDefs: standardDefs,
      rootDoc: catalogDocument,
      into: &hoistedLocalDefs
    )
  }

  private static func collectComponentSubSchemas(
    _ schema: OrderedDictionary<String, JSONValue>,
    rootDoc: JSONValue,
    into result: inout [OrderedDictionary<String, JSONValue>],
    visited: inout Set<String>,
    isAtLeastV10: Bool,
    v10StandardDefs: OrderedDictionary<String, JSONValue>,
    unmerged: inout [JSONValue],
    localDefs: inout OrderedDictionary<String, JSONValue>,
    isRoot: Bool = true
  ) {
    var activeRootDoc = rootDoc
    if let schemaDefs = schema["$defs"]?.objectValue, !schemaDefs.isEmpty {
      for (key, value) in schemaDefs where localDefs[key] == nil {
        localDefs[key] = value
      }
      activeRootDoc = mergeDefs(schemaDefs, into: rootDoc)
    }

    if let allOf = schema["allOf"]?.arrayValue {
      var commonSubs: [OrderedDictionary<String, JSONValue>] = []
      var localRefSubs: [OrderedDictionary<String, JSONValue>] = []
      var inlineSubs: [OrderedDictionary<String, JSONValue>] = []

      for item in allOf {
        guard let subMap = item.objectValue else {
          if case .boolean(false) = item {
            unmerged.append(item)
          }
          continue
        }
        if let ref = subMap["$ref"]?.stringValue {
          var siblings = subMap
          siblings.removeValue(forKey: "$ref")

          if ref.hasSuffix("/ComponentCommon") {
            commonSubs.append(
              componentCommonMixin(isAtLeastV10: isAtLeastV10, v10StandardDefs: v10StandardDefs)
            )
          } else if ref.hasSuffix("/Checkable") {
            commonSubs.append(
              checkableMixin(isAtLeastV10: isAtLeastV10, v10StandardDefs: v10StandardDefs)
            )
          } else if ref.hasPrefix("#/"),
            let target = CatalogJSONPointer.resolve(ref, in: activeRootDoc)?.objectValue
          {
            if visited.insert(ref).inserted {
              collectComponentSubSchemas(
                target,
                rootDoc: activeRootDoc,
                into: &localRefSubs,
                visited: &visited,
                isAtLeastV10: isAtLeastV10,
                v10StandardDefs: v10StandardDefs,
                unmerged: &unmerged,
                localDefs: &localDefs,
                isRoot: false
              )
            }
          } else if !siblings.isEmpty,
            siblings["properties"] != nil
              || siblings["description"] != nil
              || siblings["required"] != nil
              || siblings["allOf"] != nil
          {
            unmerged.append(.object(["$ref": .string(ref)]))
          } else {
            unmerged.append(item)
            continue
          }

          if !siblings.isEmpty {
            collectComponentSubSchemas(
              siblings,
              rootDoc: activeRootDoc,
              into: &inlineSubs,
              visited: &visited,
              isAtLeastV10: isAtLeastV10,
              v10StandardDefs: v10StandardDefs,
              unmerged: &unmerged,
              localDefs: &localDefs,
              isRoot: false
            )
          }
          continue
        }
        collectComponentSubSchemas(
          subMap,
          rootDoc: activeRootDoc,
          into: &inlineSubs,
          visited: &visited,
          isAtLeastV10: isAtLeastV10,
          v10StandardDefs: v10StandardDefs,
          unmerged: &unmerged,
          localDefs: &localDefs,
          isRoot: false
        )
      }
      result.append(contentsOf: commonSubs)
      result.append(contentsOf: localRefSubs)
      result.append(contentsOf: inlineSubs)
    }

    if schema["properties"] != nil
      || schema["description"] != nil
      || schema["required"] != nil
    {
      result.append(schema)
    }

    if !isRoot {
      var residual = schema
      for mergedKey in componentMergedKeys {
        residual.removeValue(forKey: mergedKey)
      }
      if !residual.isEmpty {
        unmerged.append(.object(residual))
      }
    }
  }

  private static func componentCommonMixin(
    isAtLeastV10: Bool,
    v10StandardDefs: OrderedDictionary<String, JSONValue>
  ) -> OrderedDictionary<String, JSONValue> {
    var props: OrderedDictionary<String, JSONValue> = [
      "id": .object(["$ref": .string("common_types.json#/$defs/ComponentId")]),
      (isAtLeastV10 ? "@accessibility" : "accessibility"): .object([
        "$ref": .string("common_types.json#/$defs/AccessibilityAttributes")
      ]),
    ]
    if isAtLeastV10,
      let metadata = v10StandardDefs["ComponentCommon"]?["properties"]?["@metadata"]
    {
      props["@metadata"] = externalizingCommonRefs(in: metadata)
    }
    return [
      "properties": .object(props),
      "required": .array([.string("id")]),
    ]
  }

  private static func checkableMixin(
    isAtLeastV10: Bool,
    v10StandardDefs: OrderedDictionary<String, JSONValue>
  ) -> OrderedDictionary<String, JSONValue> {
    let defaultDesc =
      "A list of checks to perform. These are function calls that must return a boolean "
      + "indicating validity."
    let v10Desc =
      v10StandardDefs["Checkable"]?["properties"]?["@checks"]?["description"]?.stringValue
    let description = isAtLeastV10 ? (v10Desc ?? defaultDesc) : defaultDesc
    return [
      "properties": .object([
        (isAtLeastV10 ? "@checks" : "checks"): .object([
          "type": .string("array"),
          "description": .string(description),
          "items": .object(["$ref": .string("common_types.json#/$defs/CheckRule")]),
        ])
      ])
    ]
  }

  private static func externalizingCommonRefs(in value: JSONValue) -> JSONValue {
    switch value {
    case .object(let obj):
      var copy: OrderedDictionary<String, JSONValue> = [:]
      for (key, child) in obj {
        copy[key] = externalizingCommonRefs(in: child)
      }
      if let ref = copy["$ref"]?.stringValue, ref.hasPrefix("#/$defs/") {
        copy["$ref"] = .string("common_types.json\(ref)")
      }
      return .object(copy)
    case .array(let items):
      return .array(items.map(externalizingCommonRefs(in:)))
    default:
      return value
    }
  }

  private static func inspectAuthoredComponent(
    _ comp: JSONValue,
    rootDoc: JSONValue
  ) -> Set<String> {
    var customProperties: Set<String> = []
    var visitedRefs: Set<String> = []

    func visit(_ node: JSONValue) {
      guard let obj = node.objectValue else { return }
      if let ref = obj["$ref"]?.stringValue,
        !ref.hasSuffix("/ComponentCommon"),
        !ref.hasSuffix("/Checkable"),
        ref.hasPrefix("#/"),
        visitedRefs.insert(ref).inserted,
        let resolved = CatalogJSONPointer.resolve(ref, in: rootDoc)
      {
        visit(resolved)
      }
      if let props = obj["properties"]?.objectValue {
        let hasInlineID = props["id"] != nil
        for (key, propSchema) in props where key != "id" && key != "component" {
          if isProtocolMixinProperty(key: key, propSchema: propSchema, hasInlineID: hasInlineID) {
            continue
          }
          customProperties.insert(key)
        }
      }
      for combinator in ["allOf", "anyOf", "oneOf"] {
        if let branches = obj[combinator]?.arrayValue {
          branches.forEach(visit)
        }
      }
    }

    visit(comp)
    return customProperties
  }

  private static func isProtocolMixinProperty(
    key: String,
    propSchema: JSONValue,
    hasInlineID: Bool
  ) -> Bool {
    if key.hasPrefix("@") { return true }
    guard let obj = propSchema.objectValue else { return false }
    let ref = obj["$ref"]?.stringValue
    if key == "catalogId" {
      return hasInlineID && obj["type"]?.stringValue == "string"
    }
    if key == "accessibility" {
      return ref?.hasSuffix("/AccessibilityAttributes") == true
    }
    if key == "metadata" {
      if ref?.hasSuffix("/ComponentCommonMetadata") == true {
        return true
      }
      if let metaProps = obj["properties"]?.objectValue {
        return hasInlineID
          && obj["type"]?.stringValue == "object"
          && metaProps.count == 1
          && metaProps["extensions"] != nil
      }
    }
    if key == "checks" {
      if let ref,
        ref.hasSuffix("/Checkable/properties/checks") || ref.hasSuffix("/CheckRule")
      {
        return true
      }
      if let itemObj = obj["items"]?.objectValue {
        if let itemRef = itemObj["$ref"]?.stringValue, itemRef.hasSuffix("/CheckRule") {
          return true
        }
        if let itemProps = itemObj["properties"]?.objectValue {
          return itemProps["condition"] != nil && itemProps["message"] != nil
        }
      }
    }
    return false
  }

  // MARK: - Functions

  private static func serializeFunction(
    name: String,
    api: FunctionAPI,
    catalogDocument: JSONValue,
    authoredDefs: OrderedDictionary<String, JSONValue>,
    isAtLeastV10: Bool,
    standardDefs: OrderedDictionary<String, JSONValue>,
    hoistedLocalDefs: inout OrderedDictionary<String, JSONValue>
  ) -> JSONValue {
    let callKey = isAtLeastV10 ? "@call" : "call"
    let rawArgs = extractAuthoredArgsSchema(api: api)
    let keptArgs = keepAuthoredDefRefs(
      rawArgs,
      rootDoc: catalogDocument,
      authoredDefs: authoredDefs,
      standardDefs: standardDefs
    )
    var argsValue = restoreRefs(keptArgs, standardDefs: standardDefs)
    if case .object(var argsObj) = argsValue, argsObj["type"]?.stringValue == "object" {
      let additional = argsObj.removeValue(forKey: "additionalProperties")
      argsObj["unevaluatedProperties"] =
        argsObj["unevaluatedProperties"] ?? additional ?? .boolean(false)
      argsValue = .object(argsObj)
    }
    if let localArgsDefs = rawArgs["$defs"]?.objectValue ?? argsValue["$defs"]?.objectValue {
      argsValue = hoistRemainingLocalDefs(
        in: argsValue,
        localDefs: localArgsDefs,
        prefix: name,
        authoredDefs: authoredDefs,
        standardDefs: standardDefs,
        rootDoc: catalogDocument,
        into: &hoistedLocalDefs
      )
    }

    var required: [JSONValue] = [.string(callKey)]
    if CatalogJSONPointer.hasRequiredArguments(rawArgs, defs: authoredDefs) {
      required.append(.string("args"))
    }

    var result: OrderedDictionary<String, JSONValue> = ["type": .string("object")]
    if let description = api.description {
      result["description"] = .string(description)
    }
    if isAtLeastV10 {
      result["returnType"] = .string(api.returnType.rawValue)
      if let callers = api.declaredAllowedCallers {
        result["allowedCallers"] = .string(callers.rawValue)
      }
      if let activation = api.declaredRequiresUserActivation {
        result["requiresUserActivation"] = .boolean(activation)
      }
      result["properties"] = .object([
        callKey: .object(["const": .string(name)]),
        "args": argsValue,
      ])
      result["required"] = .array(required)
    } else {
      result["properties"] = .object([
        callKey: .object(["const": .string(name)]),
        "args": argsValue,
        "returnType": .object(["const": .string(api.returnType.rawValue)]),
      ])
      result["required"] = .array(required)
      result["unevaluatedProperties"] = .boolean(false)
    }
    return .object(result)
  }

  private static func extractAuthoredArgsSchema(api: FunctionAPI) -> JSONValue {
    if let authored = api.authoredDefinition {
      return CatalogJSONParser.extractFunctionArgsSchema(from: authored)
    }
    return api.authoredArgsSchema ?? api.schema.jsonValue
  }

  // MARK: - Ref Localization & Defs

  private static func mergeDefs(
    _ extraDefs: OrderedDictionary<String, JSONValue>,
    into rootDoc: JSONValue
  ) -> JSONValue {
    guard !extraDefs.isEmpty else { return rootDoc }
    var lookupRoot = rootDoc.objectValue ?? [:]
    var mergedDefs = lookupRoot["$defs"]?.objectValue ?? [:]
    for (key, value) in extraDefs {
      mergedDefs[key] = value
    }
    lookupRoot["$defs"] = .object(mergedDefs)
    return .object(lookupRoot)
  }

  private static func keepAuthoredDefRefs(
    _ node: JSONValue,
    rootDoc: JSONValue,
    authoredDefs: OrderedDictionary<String, JSONValue>,
    standardDefs: OrderedDictionary<String, JSONValue>,
    inheritedLocalDefs: OrderedDictionary<String, JSONValue>? = nil
  ) -> JSONValue {
    let nodeLocalDefs = node["$defs"]?.objectValue
    var mergedLocalDefs = inheritedLocalDefs ?? [:]
    if let nodeLocalDefs {
      for (key, value) in nodeLocalDefs {
        mergedLocalDefs[key] = value
      }
    }
    let lookupDoc = mergeDefs(mergedLocalDefs, into: rootDoc)

    func visit(_ current: JSONValue, visited: Set<String>) -> JSONValue {
      switch current {
      case .array(let items):
        return .array(items.map { visit($0, visited: visited) })
      case .object(let obj):
        if let ref = obj["$ref"]?.stringValue, ref.hasPrefix("#/") {
          let defName = CatalogJSONPointer.defName(from: ref)
          let isLocalOverride = defName.map { mergedLocalDefs[$0] != nil } ?? false
          let keep =
            ref.hasPrefix("#/$defs/")
            && !isLocalOverride
            && (defName.map {
              (authoredDefs[$0] != nil && !builtDefNames.contains($0))
                || standardDefs[$0] != nil
            } ?? false)
          if !keep, !visited.contains(ref),
            let target = CatalogJSONPointer.resolve(ref, in: lookupDoc)
          {
            var nextVisited = visited
            nextVisited.insert(ref)
            let resolved = visit(target, visited: nextVisited)
            if var merged = resolved.objectValue {
              for (key, value) in obj where key != "$ref" {
                merged[key] = visit(value, visited: visited)
              }
              return .object(merged)
            }
          }
        }
        var copy: OrderedDictionary<String, JSONValue> = [:]
        for (key, value) in obj {
          copy[key] = visit(value, visited: visited)
        }
        return .object(copy)
      default:
        return current
      }
    }

    let rewritten = visit(node, visited: [])
    if let nodeLocalDefs, var obj = rewritten.objectValue {
      var withoutDefs = obj
      withoutDefs.removeValue(forKey: "$defs")
      var remainingRefs: Set<String> = []
      collectReferencedDefs(.object(withoutDefs), into: &remainingRefs)
      let needsLocalDefs = nodeLocalDefs.keys.contains { remainingRefs.contains($0) }
      if !needsLocalDefs {
        obj.removeValue(forKey: "$defs")
        return .object(obj)
      }
    }
    return rewritten
  }

  private static func hoistRemainingLocalDefs(
    in node: JSONValue,
    localDefs: OrderedDictionary<String, JSONValue>,
    prefix: String,
    authoredDefs: OrderedDictionary<String, JSONValue>,
    standardDefs: OrderedDictionary<String, JSONValue>,
    rootDoc: JSONValue,
    into hoistedDefs: inout OrderedDictionary<String, JSONValue>
  ) -> JSONValue {
    var nodeWithoutDefs = node
    if case .object(var nodeObj) = nodeWithoutDefs, nodeObj["$defs"] != nil {
      nodeObj.removeValue(forKey: "$defs")
      nodeWithoutDefs = .object(nodeObj)
    }
    var referenced: Set<String> = []
    collectReferencedDefs(nodeWithoutDefs, into: &referenced)
    let needed = localDefs.keys.filter { referenced.contains($0) }
    guard !needed.isEmpty else { return node }

    var renameMap: [String: String] = [:]
    var pending = Array(needed)
    var processed: Set<String> = []

    func targetName(for localName: String) -> String {
      if let mapped = renameMap[localName] { return mapped }
      let hasCollision =
        authoredDefs[localName] != nil
        || standardDefs[localName] != nil
        || builtDefNames.contains(localName)
        || hoistedDefs[localName] != nil
      if !hasCollision {
        renameMap[localName] = localName
        return localName
      }
      var candidate = "\(prefix)_\(localName)"
      var suffix = 2
      while authoredDefs[candidate] != nil
        || standardDefs[candidate] != nil
        || builtDefNames.contains(candidate)
        || hoistedDefs[candidate] != nil
        || renameMap.values.contains(candidate)
      {
        candidate = "\(prefix)_\(localName)_\(suffix)"
        suffix += 1
      }
      renameMap[localName] = candidate
      return candidate
    }

    while let localName = pending.popLast() {
      guard processed.insert(localName).inserted,
        let rawDef = localDefs[localName]
      else { continue }
      let mappedName = targetName(for: localName)
      let kept = keepAuthoredDefRefs(
        rawDef,
        rootDoc: rootDoc,
        authoredDefs: authoredDefs,
        standardDefs: standardDefs,
        inheritedLocalDefs: localDefs
      )
      let restored = restoreRefs(kept, standardDefs: standardDefs)
      var nestedRefs: Set<String> = []
      collectReferencedDefs(restored, into: &nestedRefs)
      for nested in nestedRefs where localDefs[nested] != nil && !processed.contains(nested) {
        pending.append(nested)
      }
      hoistedDefs[mappedName] = restored
    }

    var cleanedNode = node
    if case .object(var nodeObj) = cleanedNode, nodeObj["$defs"] != nil {
      nodeObj.removeValue(forKey: "$defs")
      cleanedNode = .object(nodeObj)
    }
    let activeRenames = renameMap.filter { $0.key != $0.value }
    guard !activeRenames.isEmpty else { return cleanedNode }
    for mappedName in renameMap.values {
      if let defVal = hoistedDefs[mappedName] {
        hoistedDefs[mappedName] = rewriteDefRefs(defVal, renames: activeRenames)
      }
    }
    return rewriteDefRefs(cleanedNode, renames: activeRenames)
  }

  private static func rewriteDefRefs(
    _ value: JSONValue,
    renames: [String: String]
  ) -> JSONValue {
    switch value {
    case .array(let items):
      return .array(items.map { rewriteDefRefs($0, renames: renames) })
    case .object(var obj):
      if let ref = obj["$ref"]?.stringValue, ref.hasPrefix("#/$defs/") {
        let tail = String(ref.dropFirst("#/$defs/".count))
        let parts = tail.split(separator: "/", maxSplits: 1, omittingEmptySubsequences: false)
        if let rawName = parts.first {
          let decoded = CatalogJSONPointer.unescapeSegment(String(rawName))
          if let newName = renames[decoded] {
            let escaped = CatalogJSONPointer.escapeSegment(newName)
            let suffix = parts.count > 1 ? "/\(parts[1])" : ""
            obj["$ref"] = .string("#/$defs/\(escaped)\(suffix)")
          }
        }
      }
      for (key, child) in obj {
        obj[key] = rewriteDefRefs(child, renames: renames)
      }
      return .object(obj)
    default:
      return value
    }
  }

  private static func restoreRefs(
    _ node: JSONValue,
    standardDefs: OrderedDictionary<String, JSONValue>,
    isPropertiesMap: Bool = false
  ) -> JSONValue {
    switch node {
    case .array(let items):
      return .array(
        items.map { restoreRefs($0, standardDefs: standardDefs) }
      )
    case .object(var obj):
      if !isPropertiesMap, let ref = obj["$ref"]?.stringValue,
        let fragment = commonTypesFragment(ref, standardDefs: standardDefs)
      {
        localizeRef(&obj, fragment: fragment, standardDefs: standardDefs)
      }
      var result: OrderedDictionary<String, JSONValue> = [:]
      for (key, value) in obj {
        result[key] = restoreRefs(
          value,
          standardDefs: standardDefs,
          isPropertiesMap: !isPropertiesMap && key == "properties"
        )
      }
      return .object(result)
    default:
      return node
    }
  }

  private static func commonTypesFragment(
    _ ref: String,
    standardDefs: OrderedDictionary<String, JSONValue>
  ) -> String? {
    let marker = "#/$defs/"
    let fragment: String
    if let markerRange = ref.range(of: "common_types.json\(marker)") {
      fragment = String(ref[markerRange.upperBound...])
    } else if let markerRange = ref.range(of: "common.json\(marker)") {
      fragment = String(ref[markerRange.upperBound...])
    } else if ref.hasPrefix(marker) {
      fragment = String(ref.dropFirst(marker.count))
    } else {
      return nil
    }
    guard let defName = fragment.split(separator: "/", maxSplits: 1).first.map(String.init),
      !defName.isEmpty,
      standardDefs[defName] != nil
    else {
      return nil
    }
    return fragment
  }

  private static func localizeRef(
    _ obj: inout OrderedDictionary<String, JSONValue>,
    fragment: String,
    standardDefs: OrderedDictionary<String, JSONValue>
  ) {
    obj["$ref"] = .string("#/$defs/\(fragment)")
    if obj["description"] != nil || fragment.contains("/") {
      return
    }
    if let desc = standardDefs[fragment]?["description"]?.stringValue {
      obj["description"] = .string(desc)
    }
  }

  private static func collectReferencedDefs(_ node: JSONValue, into result: inout Set<String>) {
    switch node {
    case .array(let items):
      for item in items {
        collectReferencedDefs(item, into: &result)
      }
    case .object(let obj):
      if let ref = obj["$ref"]?.stringValue,
        let defName = CatalogJSONPointer.defName(from: ref)
      {
        result.insert(defName)
      }
      for value in obj.values {
        collectReferencedDefs(value, into: &result)
      }
    default:
      break
    }
  }

  private static func localizeExternalDefRefs(
    in defs: inout OrderedDictionary<String, JSONValue>
  ) -> Bool {
    var namesFunctionUnion = false
    func visit(_ value: JSONValue) -> JSONValue {
      switch value {
      case .array(let items):
        return .array(items.map(visit))
      case .object(var obj):
        if let ref = obj["$ref"]?.stringValue, !ref.hasPrefix("#"),
          let markerRange = ref.range(of: "#/$defs/")
        {
          let local = "#/$defs/" + String(ref[markerRange.upperBound...])
          obj["$ref"] = .string(local)
          if local == "#/$defs/anyFunction" {
            namesFunctionUnion = true
          }
        }
        for (key, child) in obj {
          obj[key] = visit(child)
        }
        return .object(obj)
      default:
        return value
      }
    }

    for (key, value) in defs {
      defs[key] = visit(value)
    }
    return namesFunctionUnion
  }

  private static func validationTheme(from raw: JSONValue) -> JSONValue {
    if case .boolean = raw {
      return raw
    }
    var obj = raw.objectValue ?? [:]
    if obj["additionalProperties"] == nil && obj["unevaluatedProperties"] == nil {
      obj["additionalProperties"] = .boolean(true)
    }
    return .object(obj)
  }

  private static func semverString(_ raw: String) -> String {
    if raw.hasPrefix("v") || raw.hasPrefix("V") {
      return String(raw.dropFirst())
    }
    return raw
  }
}

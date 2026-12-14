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

/// Serializes a ``Catalog`` back into its authored catalog definition JSON document
/// without bundling external references or common types.
package enum CatalogJSONSerializer {
  package static func serialize<Component: ComponentAPI>(
    _ catalog: Catalog<Component>
  ) -> JSONValue {
    let layout = catalog.documentLayout
    let themeInDefs = layout.themeInDefs ?? true
    let themeJSON = catalog.authoredThemeSchema ?? catalog.themeSchema?.jsonValue

    let componentNames = CatalogDocumentLayout.orderedNames(
      Array(catalog.components.keys),
      preferredOrder: layout.componentOrder
    )
    let rawFunctionNames = catalog.functions.keys.filter { name in
      name != "@index" || (!catalog.isAtLeastV10 && catalog.hasExplicitIndexFunction)
    }
    let functionNames = CatalogDocumentLayout.orderedNames(
      Array(rawFunctionNames),
      preferredOrder: layout.functionOrder
    )

    var defs = catalog.definitions
    if let themeJSON, themeInDefs {
      defs["theme"] = themeJSON
    }
    if layout.writesComponentUnion {
      defs["anyComponent"] = componentUnion(
        of: componentNames,
        discriminator: layout.componentUnionDiscriminator
      )
    }
    let shouldWriteFunctionUnion =
      layout.writesFunctionUnion ?? (!functionNames.isEmpty || catalog.isAtLeastV10)
    if shouldWriteFunctionUnion {
      defs["anyFunction"] = functionUnion(
        of: functionNames,
        discriminator: layout.functionUnionDiscriminator
      )
    }

    var doc: OrderedDictionary<String, JSONValue> = [:]
    if let schemaDialect = catalog.schemaDialect {
      doc["$schema"] = .string(schemaDialect)
    }
    if let schemaID = catalog.schemaID {
      doc["$id"] = .string(schemaID)
    }
    if let declaredVersion = catalog.declaredProtocolVersion {
      doc["protocolVersion"] = .string(declaredVersion)
    }
    if let title = catalog.title {
      doc["title"] = .string(title)
    }
    if let description = catalog.description {
      doc["description"] = .string(description)
    }
    if layout.writesCatalogID {
      doc["catalogId"] = .string(catalog.id)
    }
    if let instructions = catalog.instructions {
      doc["instructions"] = .string(instructions)
    }

    if layout.writesComponents || !componentNames.isEmpty {
      var componentsObj: OrderedDictionary<String, JSONValue> = [:]
      for name in componentNames {
        if let comp = catalog.components[name] {
          componentsObj[name] = serializeComponent(comp)
        }
      }
      doc["components"] = .object(componentsObj)
    }

    if layout.writesFunctions || !functionNames.isEmpty {
      if layout.listsFunctions {
        let items: [JSONValue] = functionNames.compactMap { name in
          catalog.functions[name].map {
            let api = catalog.authoredFunctionAPIs[name] ?? $0.api
            return serializeFunctionListItem(name: name, api: api)
          }
        }
        doc["functions"] = .array(items)
      } else {
        var functionsObj: OrderedDictionary<String, JSONValue> = [:]
        for name in functionNames {
          if let fn = catalog.functions[name] {
            let api = catalog.authoredFunctionAPIs[name] ?? fn.api
            functionsObj[name] = serializeFunctionMapEntry(
              name: name,
              api: api,
              isAtLeastV10: catalog.isAtLeastV10,
              defs: catalog.definitions
            )
          }
        }
        doc["functions"] = .object(functionsObj)
      }
    }

    if let themeJSON, !themeInDefs {
      doc["theme"] = themeJSON
    }
    if layout.writesDefs || !defs.isEmpty {
      doc["$defs"] = .object(defs)
    }
    for (key, value) in catalog.otherFields {
      doc[key] = value
    }
    return .object(doc)
  }

  // MARK: - Components & Functions

  private static func serializeComponent<Component: ComponentAPI>(
    _ component: Component
  ) -> JSONValue {
    let baseJSON =
      (component as? AnyComponentAPI)?.authoredSchema ?? component.schema.jsonValue
    if case .boolean = baseJSON,
      component.allowedParents == nil,
      component.allowedChildren == nil,
      component.metadata == nil
    {
      return baseJSON
    }
    var obj = baseJSON.objectValue ?? [:]
    if let allowedParents = component.allowedParents {
      obj["allowedParents"] = .array(allowedParents.map(JSONValue.string))
    } else {
      obj.removeValue(forKey: "allowedParents")
    }
    if let allowedChildren = component.allowedChildren {
      obj["allowedChildren"] = .array(allowedChildren.map(JSONValue.string))
    } else {
      obj.removeValue(forKey: "allowedChildren")
    }
    if let metadata = component.metadata {
      if let authoredMeta = baseJSON["metadata"]?.objectValue,
        MetadataValidator.areEqual(
          Dictionary(uniqueKeysWithValues: Array(authoredMeta)),
          metadata
        )
      {
        obj["metadata"] = .object(authoredMeta)
      } else {
        obj["metadata"] = .object(
          OrderedDictionary(
            uniqueKeysWithValues: metadata.keys.sorted().compactMap { key in
              metadata[key].map { (key, $0) }
            }
          )
        )
      }
    } else {
      obj.removeValue(forKey: "metadata")
    }
    return .object(obj)
  }

  private static func serializeFunctionMapEntry(
    name: String,
    api: FunctionAPI,
    isAtLeastV10: Bool,
    defs: OrderedDictionary<String, JSONValue>
  ) -> JSONValue {
    let callKey = isAtLeastV10 ? "@call" : "call"
    let otherCallKey = isAtLeastV10 ? "call" : "@call"
    if let authored = api.authoredDefinition,
      case .object(let authoredObj) = authored,
      let props = authoredObj["properties"]?.objectValue,
      props[callKey] != nil || props[otherCallKey] == nil
    {
      return authored
    }

    let argsJSON = api.authoredArgsSchema ?? api.schema.jsonValue
    var required: [JSONValue] = [.string(callKey)]
    if CatalogJSONPointer.hasRequiredArguments(argsJSON, defs: defs) {
      required.append(.string("args"))
    }

    var obj: OrderedDictionary<String, JSONValue> = ["type": .string("object")]
    if let description = api.description {
      obj["description"] = .string(description)
    }
    if isAtLeastV10 {
      obj["returnType"] = .string(api.returnType.rawValue)
      appendCallerMetadata(api, to: &obj)
      obj["properties"] = .object([
        callKey: .object(["const": .string(name)]),
        "args": argsJSON,
      ])
      obj["required"] = .array(required)
    } else {
      appendCallerMetadata(api, to: &obj)
      obj["properties"] = .object([
        callKey: .object(["const": .string(name)]),
        "args": argsJSON,
        "returnType": .object(["const": .string(api.returnType.rawValue)]),
      ])
      obj["required"] = .array(required)
      obj["unevaluatedProperties"] = .boolean(false)
    }
    return .object(obj)
  }

  private static func serializeFunctionListItem(
    name: String,
    api: FunctionAPI
  ) -> JSONValue {
    if let authored = api.authoredDefinition, authored["name"] != nil {
      return authored
    }
    var obj: OrderedDictionary<String, JSONValue> = ["name": .string(name)]
    if let description = api.description {
      obj["description"] = .string(description)
    }
    obj["returnType"] = .string(api.returnType.rawValue)
    appendCallerMetadata(api, to: &obj)
    obj["parameters"] = api.authoredArgsSchema ?? api.schema.jsonValue
    return .object(obj)
  }

  private static func appendCallerMetadata(
    _ api: FunctionAPI,
    to obj: inout OrderedDictionary<String, JSONValue>
  ) {
    if let callers = api.declaredAllowedCallers {
      obj["allowedCallers"] = .string(callers.rawValue)
    }
    if let activation = api.declaredRequiresUserActivation {
      obj["requiresUserActivation"] = .boolean(activation)
    }
  }

  // MARK: - Unions

  private static func componentUnion(
    of names: [String],
    discriminator: JSONValue?
  ) -> JSONValue {
    guard !names.isEmpty else { return .object(["not": .object([:])]) }
    let refs: [JSONValue] = names.map { name in
      .object(["$ref": .string("#/components/\(CatalogJSONPointer.escapeSegment(name))")])
    }
    var obj: OrderedDictionary<String, JSONValue> = ["oneOf": .array(refs)]
    if let discriminator {
      obj["discriminator"] = discriminator
    }
    return .object(obj)
  }

  private static func functionUnion(
    of names: [String],
    discriminator: JSONValue?
  ) -> JSONValue {
    guard !names.isEmpty else { return .object(["not": .object([:])]) }
    let refs: [JSONValue] = names.map { name in
      .object(["$ref": .string("#/functions/\(CatalogJSONPointer.escapeSegment(name))")])
    }
    var obj: OrderedDictionary<String, JSONValue> = ["oneOf": .array(refs)]
    if let discriminator {
      obj["discriminator"] = discriminator
    }
    return .object(obj)
  }
}

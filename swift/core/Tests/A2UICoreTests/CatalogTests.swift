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

/// A concrete `FunctionImplementation` for testing that concatenates
/// string arguments.
struct ConcatFunction: FunctionImplementation {
  let api = FunctionAPI(
    name: "concat",
    returnType: .string,
    schema: try! Schema(
      instance: """
        {
          "type": "object",
          "properties": {
            "a": { "type": "string" },
            "b": { "type": "string" }
          }
        }
        """
    )
  )

  @MainActor
  func evaluate(arguments: [String: JSONValue], context: DataContext) throws -> JSONValue {
    let first = arguments["a"]?.stringValue ?? ""
    let second = arguments["b"]?.stringValue ?? ""
    return .string(first + second)
  }
}

/// A concrete `FunctionImplementation` for testing that returns a
/// boolean.
struct IsEmptyFunction: FunctionImplementation {
  let api = FunctionAPI(
    name: "isEmpty",
    returnType: .boolean,
    schema: try! Schema(
      instance: """
        {
          "type": "object",
          "properties": {
            "value": { "type": "string" }
          }
        }
        """
    )
  )

  @MainActor
  func evaluate(arguments: [String: JSONValue], context: DataContext) throws -> JSONValue {
    let value = arguments["value"]?.stringValue ?? ""
    return .boolean(value.isEmpty)
  }
}

struct ComponentAPITests {

  // MARK: - Initialization

  @Test func componentAPIInitializesWithNameAndSchema() throws {
    let schema = try Schema(
      instance: """
        {
          "type": "object",
          "properties": {
            "id": { "type": "string" }
          }
        }
        """
    )
    let api = AnyComponentAPI(name: "Button", schema: schema)
    #expect(api.name == "Button")
    #expect(api.schema == schema)
  }

  // MARK: - Equality

  @Test func componentAPIsEqualByNameAndSchema() throws {
    let schema = try Schema(instance: "{\"type\": \"object\"}")
    let a = AnyComponentAPI(name: "Button", schema: schema)
    let b = AnyComponentAPI(name: "Button", schema: schema)
    #expect(a == b)
  }

  @Test func componentAPIsNotEqualByDifferentName() throws {
    let schema = try Schema(instance: "{\"type\": \"object\"}")
    let a = AnyComponentAPI(name: "Button", schema: schema)
    let b = AnyComponentAPI(name: "Text", schema: schema)
    #expect(a != b)
  }
}

struct FunctionAPITests {

  // MARK: - Initialization

  @Test func functionAPIInitializesWithNameReturnTypeAndSchema() throws {
    let schema = try Schema(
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
    let api = FunctionAPI(
      name: "add",
      returnType: .number,
      schema: schema
    )
    #expect(api.name == "add")
    #expect(api.returnType == .number)
    #expect(api.schema == schema)
  }

  // MARK: - ReturnType

  @Test func functionReturnTypeRawValuesAreCorrect() {
    #expect(FunctionReturnType.string.rawValue == "string")
    #expect(FunctionReturnType.number.rawValue == "number")
    #expect(FunctionReturnType.boolean.rawValue == "boolean")
    #expect(FunctionReturnType.array.rawValue == "array")
    #expect(FunctionReturnType.object.rawValue == "object")
    #expect(FunctionReturnType.any.rawValue == "any")
    #expect(FunctionReturnType.void.rawValue == "void")
  }
}

struct CatalogTests {

  // MARK: - Initialization

  @Test func catalogInitializesWithIDComponentsAndFunctions() throws {
    let buttonSchema = try Schema(
      instance: """
        {
          "type": "object",
          "properties": {
            "id": { "type": "string" }
          }
        }
        """
    )
    let buttonAPI = AnyComponentAPI(name: "Button", schema: buttonSchema)
    let catalog = Catalog(
      id: "test-catalog",
      components: [buttonAPI],
      functions: [ConcatFunction()]
    )

    #expect(catalog.id == "test-catalog")
    #expect(catalog.components.count == 1)
    #expect(catalog.components["Button"] != nil)
    #expect(catalog.functions.count == 1)
    #expect(catalog.functions["concat"] != nil)
  }

  @Test func catalogInitializesWithEmptyDefaults() {
    let catalog = AnyCatalog(id: "empty-catalog", components: [])
    #expect(catalog.id == "empty-catalog")
    #expect(catalog.components.isEmpty)
    #expect(catalog.functions.isEmpty)
    #expect(catalog.themeSchema == nil)
  }

  @Test func catalogInitializesWithThemeSchema() throws {
    let themeSchema = try Schema(
      instance: """
        {
          "type": "object",
          "properties": {
            "primaryColor": { "type": "string" }
          }
        }
        """
    )
    let catalog = AnyCatalog(
      id: "themed-catalog",
      components: [],
      themeSchema: themeSchema
    )
    #expect(catalog.themeSchema != nil)
  }

  // MARK: - Component Lookup

  @Test func catalogComponentsLookupReturnsAPIForRegisteredName() throws {
    let schema = try Schema(instance: "{\"type\": \"object\"}")
    let api = AnyComponentAPI(name: "Text", schema: schema)
    let catalog = Catalog(id: "test", components: [api])

    let result = catalog.components["Text"]
    #expect(result != nil)
    #expect(result?.name == "Text")
    #expect(result?.schema == schema)
  }

  @Test func catalogComponentsLookupReturnsNilForUnregisteredName() {
    let catalog = AnyCatalog(id: "test", components: [])
    #expect(catalog.components["Unknown"] == nil)
  }

  // MARK: - Function Lookup

  @Test func catalogFunctionsLookupReturnsImplementation() {
    let catalog = AnyCatalog(
      id: "test",
      components: [],
      functions: [ConcatFunction(), IsEmptyFunction()]
    )
    let function = catalog.functions["concat"]
    #expect(function != nil)
  }

  @Test func catalogFunctionsLookupReturnsNilForUnregistered() {
    let catalog = AnyCatalog(id: "test", components: [])
    #expect(catalog.functions["unknown"] == nil)
  }

  // MARK: - Derive

  private func deriveSource() throws -> AnyCatalog {
    let schema = try Schema(instance: "{\"type\": \"object\"}")
    return AnyCatalog(
      id: "source",
      protocolVersion: .v10,
      components: ["Text", "Image", "Button"].map { AnyComponentAPI(name: $0, schema: schema) },
      functions: [ConcatFunction(), IsEmptyFunction()],
      themeSchema: schema,
      instructions: "Write components of source."
    )
  }

  @Test func deriveKeepsNamedEntries() throws {
    let source = try deriveSource()
    let derived = try source.derive(
      id: "derived",
      components: ["Text", "Button"],
      functions: ["concat"]
    )

    #expect(derived.id == "derived")
    #expect(Set(derived.components.keys) == ["Text", "Button"])
    #expect(derived.components["Text"] == source.components["Text"])
    #expect(Set(derived.functions.keys) == ["concat", "@index"])
  }

  @Test func deriveAddsAndReplacesEntries() throws {
    let card = AnyComponentAPI(name: "Card", schema: try Schema(instance: "{\"type\": \"object\"}"))
    let button = AnyComponentAPI(
      name: "Button",
      schema: try Schema(instance: "{\"type\": \"object\", \"required\": [\"label\"]}")
    )
    let source = try deriveSource()
    let derived = try source.derive(
      id: "derived",
      components: ["Text", .add(card), .add(button)]
    )

    #expect(Set(derived.components.keys) == ["Text", "Card", "Button"])
    #expect(derived.components["Button"] == button)
    #expect(derived.components["Button"] != source.components["Button"])
  }

  @Test func deriveKeepsEveryEntryOfAnOmittedList() throws {
    let derived = try deriveSource().derive(id: "derived", components: ["Text"])

    #expect(Set(derived.components.keys) == ["Text"])
    #expect(Set(derived.functions.keys) == ["concat", "isEmpty", "@index"])
  }

  @Test func deriveKeepsProtocolVersionAndTheme() throws {
    let source = try deriveSource()
    let derived = try source.derive(id: "derived")

    #expect(derived.protocolVersion == source.protocolVersion)
    #expect(derived.themeSchema == source.themeSchema)
    #expect(Set(derived.components.keys) == Set(source.components.keys))
  }

  @Test func deriveDropsTheSourceInstructions() throws {
    let source = try deriveSource()
    let derived = try source.derive(id: "derived")

    #expect(source.instructions == "Write components of source.")
    #expect(derived.instructions == nil)
  }

  @Test func deriveSetsTheGivenInstructions() throws {
    let derived = try deriveSource().derive(
      id: "derived",
      components: ["Text"],
      instructions: "Write components of derived."
    )

    #expect(derived.instructions == "Write components of derived.")
  }

  @Test func eraseToAnyCatalogKeepsInstructions() throws {
    let catalog = Catalog(
      id: "test",
      protocolVersion: .v10,
      components: [AnyComponentAPI](),
      instructions: "Use Text for prose."
    )

    #expect(catalog.instructions == "Use Text for prose.")
    #expect(catalog.eraseToAnyCatalog().instructions == "Use Text for prose.")
    #expect(AnyCatalog(id: "bare", components: []).instructions == nil)
  }

  @Test func deriveThrowsForAnUnknownComponent() throws {
    let source = try deriveSource()
    #expect(throws: A2UICatalogError.self) {
      try source.derive(id: "derived", components: ["Text", "Slider"])
    }
  }

  @Test func deriveThrowsForAnUnknownFunction() throws {
    let source = try deriveSource()
    #expect(throws: A2UICatalogError.self) {
      try source.derive(id: "derived", functions: ["capitalize"])
    }
  }

  @Test func fromJSONAndToJSONPreserveCatalogMetadataAndFunctions() throws {
    let rawCatalog: JSONValue = .object([
      "$schema": .string("https://json-schema.org/draft/2020-12/schema"),
      "$id": .string("https://example.com/custom.json"),
      "protocolVersion": .string("1.0"),
      "title": .string("Custom Catalog"),
      "description": .string("Custom description"),
      "catalogId": .string("https://example.com/custom"),
      "instructions": .string("Follow rules."),
      "components": .object([
        "Badge": .object([
          "type": .string("object"),
          "properties": .object([
            "component": .object(["const": .string("Badge")]),
            "text": .object(["$ref": .string("common_types.json#/$defs/DynamicString")]),
          ]),
          "required": .array([.string("component"), .string("text")]),
        ])
      ]),
      "functions": .object([
        "concat": .object([
          "type": .string("object"),
          "description": .string("Concatenates strings."),
          "returnType": .string("string"),
          "properties": .object([
            "@call": .object(["const": .string("concat")]),
            "args": .object([
              "type": .string("object"),
              "properties": .object([
                "values": .object(["type": .string("array")])
              ]),
              "required": .array([.string("values")]),
            ]),
          ]),
          "required": .array([.string("@call"), .string("args")]),
        ])
      ]),
      "$defs": .object([
        "anyComponent": .object([
          "oneOf": .array([.object(["$ref": .string("#/components/Badge")])]),
          "discriminator": .object(["propertyName": .string("component")]),
        ]),
        "anyFunction": .object([
          "oneOf": .array([.object(["$ref": .string("#/functions/concat")])])
        ]),
      ]),
    ])

    let loaded = try Catalog.fromJSON(rawCatalog)
    #expect(loaded.schemaID == "https://example.com/custom.json")
    #expect(loaded.title == "Custom Catalog")
    #expect(loaded.description == "Custom description")
    #expect(loaded.functions["concat"]?.hasLocalImplementation == false)
    #expect(loaded.toJSON() == rawCatalog)

    let derived = try loaded.derive(id: "https://example.com/derived")
    let derivedJSON = derived.toJSON()
    #expect(derivedJSON["catalogId"]?.stringValue == "https://example.com/derived")
    #expect(derivedJSON["$id"] == nil)
    #expect(derivedJSON["title"] == nil)
    #expect(derivedJSON["description"] == nil)
    #expect(derivedJSON["instructions"] == nil)

    let validation = loaded.validationSchema()
    #expect(validation["components"]?["Badge"]?["properties"]?["id"] != nil)
    #expect(validation["$defs"]?["DynamicString"] != nil)
    #expect(validation["$id"] == nil)
  }

  @Test func fromJSONPreservesBooleanSchemasAndRejectsNonSchemaValues() throws {
    let rawCatalog: JSONValue = .object([
      "catalogId": .string("https://example.com/boolean-schemas"),
      "protocolVersion": .string("1.0"),
      "components": .object([
        "Denied": .boolean(false),
        "Unconstrained": .boolean(true),
      ]),
    ])

    let loaded = try Catalog.fromJSON(rawCatalog)
    let deniedSchema = try #require(loaded.components["Denied"]?.schema)
    let unconstrainedSchema = try #require(loaded.components["Unconstrained"]?.schema)
    #expect(!deniedSchema.validate(.object(["id": .string("c1")])).isValid)
    #expect(unconstrainedSchema.validate(.object(["id": .string("c2")])).isValid)

    let invalidCatalog: JSONValue = .object([
      "catalogId": .string("https://example.com/bad-component-schema"),
      "protocolVersion": .string("1.0"),
      "components": .object(["Broken": .string("not-a-schema")]),
    ])
    #expect(throws: A2UICatalogError.self) {
      try Catalog.fromJSON(invalidCatalog)
    }
  }

  @Test func fromJSONRejectsInvalidFunctionMetadataAndUnnamedEntries() throws {
    let malformedMetadataPayloads: [JSONValue] = [
      .object(["returnType": .integer(42)]),
      .object(["returnType": .string("notAReturnType")]),
      .object(["allowedCallers": .boolean(true)]),
      .object(["requiresUserActivation": .string("yes")]),
    ]

    for extraFields in malformedMetadataPayloads {
      var fnDef = extraFields.objectValue ?? [:]
      fnDef["type"] = .string("object")
      let rawCatalog: JSONValue = .object([
        "catalogId": .string("https://example.com/bad-fn-meta"),
        "protocolVersion": .string("1.0"),
        "functions": .object(["badFn": .object(fnDef)]),
      ])
      #expect(throws: A2UICatalogError.self) {
        try Catalog.fromJSON(rawCatalog)
      }
    }

    for version in ["1.0", "v0.9"] {
      let unnamedEntryCatalog: JSONValue = .object([
        "catalogId": .string("https://example.com/unnamed-fn-\(version)"),
        "protocolVersion": .string(version),
        "functions": .array([.object(["returnType": .string("string")])]),
      ])
      #expect(throws: A2UICatalogError.self) {
        try Catalog.fromJSON(unnamedEntryCatalog)
      }
    }
  }

  @Test func validationSchemaPreservesSiblingKeywordsAlongsideRefInAllOf() throws {
    let rawCatalog: JSONValue = .object([
      "catalogId": .string("https://example.com/ref-siblings"),
      "protocolVersion": .string("v0.9"),
      "components": .object([
        "SiblingCard": .object([
          "type": .string("object"),
          "allOf": .array([
            .object([
              "$ref": .string("#/$defs/BaseCard"),
              "properties": .object([
                "subtitle": .object(["type": .string("string")])
              ]),
              "required": .array([.string("subtitle")]),
            ]),
            .object([
              "$ref": .string("https://example.com/external.json#/$defs/Mixin"),
              "properties": .object([
                "badge": .object(["type": .string("string")])
              ]),
              "required": .array([.string("badge")]),
            ]),
          ]),
        ])
      ]),
      "$defs": .object([
        "BaseCard": .object([
          "type": .string("object"),
          "properties": .object([
            "title": .object(["type": .string("string")])
          ]),
          "required": .array([.string("title")]),
        ])
      ]),
    ])

    let loaded = try Catalog.fromJSON(rawCatalog)
    let validation = loaded.validationSchema()
    let comp = validation["components"]?["SiblingCard"]
    #expect(comp?["properties"]?["title"] != nil)
    #expect(comp?["properties"]?["subtitle"] != nil)
    #expect(comp?["properties"]?["badge"] != nil)

    let required = comp?["required"]?.arrayValue?.compactMap(\.stringValue) ?? []
    #expect(required.contains("title"))
    #expect(required.contains("subtitle"))
    #expect(required.contains("badge"))

    let unmergedAllOf = comp?["allOf"]?.arrayValue ?? []
    #expect(unmergedAllOf.count == 1)
    #expect(
      unmergedAllOf.first?["$ref"]?.stringValue
        == "https://example.com/external.json#/$defs/Mixin"
    )
    #expect(unmergedAllOf.first?["properties"] == nil)
    #expect(unmergedAllOf.first?["required"] == nil)
  }

  // MARK: - Review Fixes (Items 1-13)

  private struct CustomFunction: FunctionImplementation {
    let api: FunctionAPI

    @MainActor
    func evaluate(arguments: [String: JSONValue], context: DataContext) throws -> JSONValue {
      .null
    }
  }

  private func collectRefs(in node: JSONValue) -> [String] {
    switch node {
    case .array(let items):
      return items.flatMap(collectRefs(in:))
    case .object(let obj):
      var refs: [String] = []
      if let ref = obj["$ref"]?.stringValue {
        refs.append(ref)
      }
      for value in obj.values {
        refs.append(contentsOf: collectRefs(in: value))
      }
      return refs
    default:
      return []
    }
  }

  private func resolvesPointer(_ pointer: String, in doc: JSONValue) -> Bool {
    guard pointer.hasPrefix("#/") else { return false }
    let segments = pointer.dropFirst(2).split(separator: "/", omittingEmptySubsequences: false)
    var current = doc
    for raw in segments {
      let segment =
        String(raw)
        .replacingOccurrences(of: "~1", with: "/")
        .replacingOccurrences(of: "~0", with: "~")
      guard let obj = current.objectValue, let next = obj[segment] else { return false }
      current = next
    }
    return true
  }

  @Test func fromJSONRejectsDuplicateFunctionNamesInArray() {
    for version in ["1.0", "v0.9"] {
      let rawCatalog: JSONValue = .object([
        "catalogId": .string("https://example.com/dup-fn-\(version)"),
        "protocolVersion": .string(version),
        "functions": .array([
          .object(["name": .string("dupFn"), "returnType": .string("string")]),
          .object(["name": .string("dupFn"), "returnType": .string("number")]),
        ]),
      ])
      #expect(throws: A2UICatalogError.self) {
        try Catalog.fromJSON(rawCatalog)
      }
    }
  }

  @Test func mutatingParsedFunctionMetadataPreservesAuthoredArgsSchemaAndDefRefs() throws {
    let rawCatalog: JSONValue = .object([
      "catalogId": .string("https://example.com/mutate-fn-metadata"),
      "protocolVersion": .string("1.0"),
      "components": .object([
        "OldComp": .object([
          "type": .string("object"),
          "properties": .object([
            "component": .object(["const": .string("OldComp")]),
            "arg": .object(["$ref": .string("#/$defs/SharedArg")]),
          ]),
        ]),
        "KeepComp": .object([
          "type": .string("object"),
          "properties": .object(["component": .object(["const": .string("KeepComp")])]),
        ]),
      ]),
      "functions": .object([
        "openUrl": .object([
          "type": .string("object"),
          "returnType": .string("void"),
          "properties": .object([
            "@call": .object(["const": .string("openUrl")]),
            "args": .object([
              "type": .string("object"),
              "properties": .object([
                "url": .object(["$ref": .string("common_types.json#/$defs/DynamicString")]),
                "shared": .object(["$ref": .string("#/$defs/SharedArg")]),
              ]),
              "required": .array([.string("url")]),
            ]),
          ]),
          "required": .array([.string("@call"), .string("args")]),
        ])
      ]),
      "$defs": .object([
        "SharedArg": .object(["type": .string("string")]),
        "UnrelatedDef": .object(["type": .string("integer")]),
      ]),
    ])

    var catalog = try Catalog.fromJSON(rawCatalog)
    var fnAPI = try #require(catalog.functions["openUrl"]?.api)
    fnAPI.requiresUserActivation = true
    fnAPI.returnType = .boolean
    catalog.functions["openUrl"] = CustomFunction(api: fnAPI)

    let serializedFn = try #require(catalog.toJSON()["functions"]?["openUrl"])
    #expect(serializedFn["requiresUserActivation"] == .boolean(true))
    #expect(serializedFn["returnType"] == .string("boolean"))
    #expect(serializedFn["properties"]?["args"]?["$defs"] == nil)
    #expect(
      serializedFn["properties"]?["args"]?["properties"]?["url"]?["$ref"]
        == .string("common_types.json#/$defs/DynamicString")
    )

    let validationFn = try #require(catalog.validationSchema()["functions"]?["openUrl"])
    #expect(validationFn["requiresUserActivation"] == .boolean(true))
    #expect(validationFn["properties"]?["args"]?["$defs"] == nil)
    #expect(
      validationFn["properties"]?["args"]?["properties"]?["url"]?["$ref"]
        == .string("#/$defs/DynamicString")
    )

    let derived = try catalog.derive(
      id: "https://example.com/mutate-fn-derived",
      components: [.keep("KeepComp")]
    )
    #expect(derived.toJSON()["$defs"]?["SharedArg"] != nil)

    let derivedWithAdded = try Catalog.fromJSON(rawCatalog).derive(
      id: "https://example.com/mutate-fn-added",
      components: [.keep("KeepComp")],
      functions: [.add(CustomFunction(api: fnAPI))]
    )
    #expect(derivedWithAdded.toJSON()["$defs"]?["SharedArg"] != nil)

    let listCatalog: JSONValue = .object([
      "catalogId": .string("https://example.com/mutate-list-fn"),
      "protocolVersion": .string("1.0"),
      "functions": .array([
        .object([
          "name": .string("ping"),
          "returnType": .string("void"),
          "parameters": .object([
            "type": .string("object"),
            "properties": .object([
              "target": .object(["$ref": .string("common_types.json#/$defs/DynamicString")])
            ]),
          ]),
        ])
      ]),
    ])
    var loadedList = try Catalog.fromJSON(listCatalog)
    var listFnAPI = try #require(loadedList.functions["ping"]?.api)
    listFnAPI.allowedCallers = .agentOnly
    loadedList.functions["ping"] = CustomFunction(api: listFnAPI)
    let serializedListFn = try #require(loadedList.toJSON()["functions"]?.arrayValue?.first)
    #expect(serializedListFn["allowedCallers"] == .string("agentOnly"))
    #expect(serializedListFn["parameters"]?["$defs"] == nil)
  }

  @Test func mutatingCatalogPropertiesInvalidatesAuthoredMetadata() throws {
    let rawCatalog: JSONValue = .object([
      "catalogId": .string("https://example.com/mutate-catalog"),
      "protocolVersion": .string("v0.9"),
      "components": .object([:]),
      "functions": .object([
        "f": .object([
          "type": .string("object"),
          "properties": .object([
            "call": .object(["const": .string("f")]),
            "args": .object(["type": .string("object")]),
            "returnType": .object(["const": .string("string")]),
          ]),
          "required": .array([.string("call")]),
        ])
      ]),
      "$defs": .object([
        "theme": .object([
          "type": .string("object"),
          "properties": .object(["oldColor": .object(["type": .string("string")])]),
        ])
      ]),
    ])

    var catalog = try Catalog.fromJSON(rawCatalog)
    catalog.protocolVersion = "1.0"
    let updatedTheme = try Schema(
      instance: #"{"type": "object", "properties": {"accent": {"type": "string"}}}"#
    )
    catalog.themeSchema = updatedTheme

    let customFn = CustomFunction(
      api: FunctionAPI(
        name: "f",
        description: "Updated fn",
        returnType: .number,
        schema: try Schema(instance: #"{"type": "object"}"#)
      )
    )
    catalog.functions["f"] = customFn

    let out = catalog.toJSON()
    #expect(out["protocolVersion"]?.stringValue == "1.0")
    #expect(out["$defs"]?["theme"]?["properties"]?["accent"] != nil)
    #expect(out["$defs"]?["theme"]?["properties"]?["oldColor"] == nil)
    #expect(out["functions"]?["f"]?["properties"]?["@call"] != nil)
    #expect(out["functions"]?["f"]?["returnType"]?.stringValue == "number")

    let schemaOut = catalog.validationSchema()
    #expect(schemaOut["protocolVersion"]?.stringValue == "1.0")
    #expect(schemaOut["$defs"]?["theme"]?["properties"]?["accent"] != nil)
    #expect(schemaOut["functions"]?["f"]?["returnType"]?.stringValue == "number")

    catalog.themeSchema = nil
    #expect(catalog.toJSON()["$defs"]?["theme"] == nil)
    #expect(catalog.validationSchema()["$defs"]?["theme"] == nil)

    let derived = try catalog.derive(
      id: "https://example.com/derived-fn",
      functions: [
        .keep("f"),
        .add(
          CustomFunction(
            api: FunctionAPI(
              name: "f",
              returnType: .boolean,
              schema: try Schema(instance: #"{"type": "object"}"#)
            )
          )
        ),
      ]
    )
    #expect(derived.toJSON()["functions"]?["f"]?["returnType"]?.stringValue == "boolean")
  }

  @Test func mutatingFunctionAPIAndComponentAPIUpdatesSerialization() throws {
    let rawCatalog: JSONValue = .object([
      "catalogId": .string("https://example.com/mutate-apis"),
      "protocolVersion": .string("1.0"),
      "components": .object([
        "Card": .object([
          "type": .string("object"),
          "allowedParents": .array([.string("Column")]),
          "allowedChildren": .array([.string("Text")]),
          "metadata": .object([
            "extensions": .object(["vendor_a": .integer(1)])
          ]),
          "properties": .object([
            "component": .object(["const": .string("Card")]),
            "oldProp": .object(["type": .string("string")]),
          ]),
        ])
      ]),
      "functions": .object([
        "openUrl": .object([
          "type": .string("object"),
          "description": .string("Original description"),
          "returnType": .string("void"),
          "properties": .object([
            "@call": .object(["const": .string("openUrl")]),
            "args": .object(["type": .string("object")]),
          ]),
        ])
      ]),
    ])

    var catalog = try Catalog.fromJSON(rawCatalog)
    var card = try #require(catalog.components["Card"])
    card.allowedParents = nil
    card.allowedChildren = nil
    card.metadata = nil
    card.schema = try Schema(
      instance: """
        {
          "type": "object",
          "properties": {
            "component": {"const": "Card"},
            "newProp": {"type": "number"}
          }
        }
        """
    )
    catalog.components["Card"] = card

    let serializedCard = catalog.toJSON()["components"]?["Card"]
    #expect(serializedCard?["allowedParents"] == nil)
    #expect(serializedCard?["allowedChildren"] == nil)
    #expect(serializedCard?["metadata"] == nil)
    #expect(serializedCard?["properties"]?["newProp"] != nil)
    #expect(serializedCard?["properties"]?["oldProp"] == nil)

    var fnAPI = try #require(catalog.functions["openUrl"]?.api)
    fnAPI.returnType = .boolean
    fnAPI.allowedCallers = .agentOnly
    fnAPI.requiresUserActivation = false
    fnAPI.schema = try Schema(
      instance: #"{"type": "object", "properties": {"target": {"type": "string"}}}"#
    )
    catalog.functions["openUrl"] = CustomFunction(api: fnAPI)

    var activatedAPI = FunctionAPI(
      name: "launch",
      returnType: .void,
      schema: try Schema(instance: #"{"type": "object"}"#)
    )
    activatedAPI.requiresUserActivation = true
    catalog.functions["launch"] = CustomFunction(api: activatedAPI)

    let outJSON = catalog.toJSON()
    #expect(outJSON["functions"]?["openUrl"]?["description"]?.stringValue == "Original description")
    #expect(outJSON["functions"]?["openUrl"]?["returnType"]?.stringValue == "boolean")
    #expect(outJSON["functions"]?["openUrl"]?["allowedCallers"]?.stringValue == "agentOnly")
    #expect(
      outJSON["functions"]?["openUrl"]?["properties"]?["args"]?["properties"]?["target"] != nil
    )
    #expect(outJSON["functions"]?["launch"]?["requiresUserActivation"] == .boolean(true))

    let valSchema = catalog.validationSchema()
    #expect(valSchema["functions"]?["launch"]?["requiresUserActivation"] == .boolean(true))
    #expect(valSchema["functions"]?["openUrl"]?["allowedCallers"]?.stringValue == "agentOnly")
  }

  @Test func deriveRetainsDefsReferencedByOtherFieldsAndUnconditionalDefs() throws {
    let rawCatalog: JSONValue = .object([
      "catalogId": .string("https://example.com/derive-defs"),
      "protocolVersion": .string("1.0"),
      "x-extension": .object(["$ref": .string("#/$defs/ExtTarget")]),
      "components": .object([
        "KeptComp": .object(["type": .string("object")]),
        "OldComp": .object([
          "type": .string("object"),
          "properties": .object([
            "style": .object(["$ref": .string("#/$defs/SharedStyle")]),
            "ext": .object(["$ref": .string("#/$defs/ExtTarget")]),
          ]),
        ]),
      ]),
      "$defs": .object([
        "SharedStyle": .object(["type": .string("string")]),
        "UnusedAlias": .object(["$ref": .string("#/$defs/SharedStyle")]),
        "ExtTarget": .object(["type": .string("integer")]),
      ]),
    ])

    let source = try Catalog.fromJSON(rawCatalog)
    let derived = try source.derive(
      id: "https://example.com/derived-defs",
      components: ["KeptComp"]
    )
    let defs = try #require(derived.toJSON()["$defs"]?.objectValue)
    #expect(defs["UnusedAlias"] != nil)
    #expect(defs["SharedStyle"] != nil)
    #expect(defs["ExtTarget"] != nil)
  }

  @Test func fromJSONAcceptsV10EnvelopeKeysAndRejectsInvalidMixinProperty() throws {
    let flattenedV10: JSONValue = .object([
      "catalogId": .string("https://example.com/flattened-v10"),
      "protocolVersion": .string("1.0"),
      "components": .object([
        "FlattenedCard": .object([
          "type": .string("object"),
          "properties": .object([
            "id": .object(["type": .string("string")]),
            "component": .object(["const": .string("FlattenedCard")]),
            "@catalogId": .object(["type": .string("string")]),
            "@accessibility": .object(["type": .string("object")]),
            "@metadata": .object(["type": .string("object")]),
            "@checks": .object(["type": .string("array")]),
            "title": .object(["type": .string("string")]),
          ]),
        ])
      ]),
    ])
    let loaded = try Catalog.fromJSON(flattenedV10)
    #expect(loaded.components["FlattenedCard"] != nil)

    let badMixinCatalog: JSONValue = .object([
      "catalogId": .string("https://example.com/bad-mixin"),
      "protocolVersion": .string("1.0"),
      "components": .object([
        "Card": .object([
          "type": .string("object"),
          "allOf": .array([.object(["$ref": .string("#/$defs/BadMixin")])]),
        ])
      ]),
      "$defs": .object([
        "BadMixin": .object([
          "type": .string("object"),
          "properties": .object(["bad-prop": .object(["type": .string("string")])]),
        ])
      ]),
    ])
    #expect(throws: A2UICatalogError.self) {
      try Catalog.fromJSON(badMixinCatalog)
    }
  }

  @Test func fromJSONValidatesV10FullSchemaParametersAndResolvesRefs() throws {
    let validCatalog: JSONValue = .object([
      "catalogId": .string("https://example.com/full-params-valid"),
      "protocolVersion": .string("1.0"),
      "functions": .array([
        .object([
          "name": .string("search"),
          "returnType": .string("array"),
          "parameters": .object([
            "type": .string("object"),
            "$defs": .object(["Query": .object(["type": .string("string")])]),
            "allOf": .array([.object(["$ref": .string("#/$defs/SharedParams")])]),
            "properties": .object([
              "query": .object(["$ref": .string("#/$defs/Query")])
            ]),
          ]),
        ])
      ]),
      "$defs": .object([
        "SharedParams": .object([
          "type": .string("object"),
          "properties": .object(["limit": .object(["type": .string("integer")])]),
        ])
      ]),
    ])
    let loaded = try Catalog.fromJSON(validCatalog)
    #expect(loaded.functions["search"] != nil)

    let badFullParamCatalog: JSONValue = .object([
      "catalogId": .string("https://example.com/full-params-bad"),
      "protocolVersion": .string("1.0"),
      "functions": .array([
        .object([
          "name": .string("search"),
          "returnType": .string("array"),
          "parameters": .object([
            "type": .string("object"),
            "properties": .object(["bad-arg": .object(["type": .string("string")])]),
          ]),
        ])
      ]),
    ])
    #expect(throws: A2UICatalogError.self) {
      try Catalog.fromJSON(badFullParamCatalog)
    }

    let badRefParamCatalog: JSONValue = .object([
      "catalogId": .string("https://example.com/ref-params-bad"),
      "protocolVersion": .string("1.0"),
      "functions": .array([
        .object([
          "name": .string("search"),
          "returnType": .string("array"),
          "parameters": .object(["$ref": .string("#/$defs/BadParams")]),
        ])
      ]),
      "$defs": .object([
        "BadParams": .object([
          "type": .string("object"),
          "properties": .object(["bad-ref-arg": .object(["type": .string("string")])]),
        ])
      ]),
    ])
    #expect(throws: A2UICatalogError.self) {
      try Catalog.fromJSON(badRefParamCatalog)
    }
  }

  @Test func toJSONAndValidationSchemaPreserveBooleanSchemasAndMetadataOrder() throws {
    let rawCatalog: JSONValue = .object([
      "catalogId": .string("https://example.com/boolean-roundtrip"),
      "protocolVersion": .string("1.0"),
      "theme": .boolean(false),
      "components": .object([
        "Denied": .boolean(false),
        "Unconstrained": .boolean(true),
        "MetaComp": .object([
          "type": .string("object"),
          "metadata": .object([
            "extensions": .object([
              "zeta_ext": .integer(1),
              "alpha_ext": .integer(2),
            ])
          ]),
          "properties": .object([
            "component": .object(["const": .string("MetaComp")])
          ]),
        ]),
      ]),
    ])

    var catalog = try Catalog.fromJSON(rawCatalog)
    let serialized = catalog.toJSON()
    #expect(serialized["components"]?["Denied"] == .boolean(false))
    #expect(serialized["components"]?["Unconstrained"] == .boolean(true))
    #expect(serialized["theme"] == .boolean(false))

    let authoredExtKeys = Array(
      serialized["components"]?["MetaComp"]?["metadata"]?["extensions"]?.objectValue?.keys ?? []
    )
    #expect(authoredExtKeys == ["zeta_ext", "alpha_ext"])

    let validation = catalog.validationSchema()
    #expect(validation["components"]?["Denied"] == .boolean(false))
    #expect(validation["components"]?["Unconstrained"] == .boolean(true))
    #expect(validation["$defs"]?["theme"] == .boolean(false))

    var metaComp = try #require(catalog.components["MetaComp"])
    metaComp.metadata = ["extensions": .object(["beta_ext": .integer(3)])]
    catalog.components["MetaComp"] = metaComp
    #expect(
      catalog.toJSON()["components"]?["MetaComp"]?["metadata"]?["extensions"]?["beta_ext"]
        == .integer(3)
    )
  }

  @Test func validationSchemaPreservesRequiredOnlyBranchesAndResidualConstraints() throws {
    let rawCatalog: JSONValue = .object([
      "catalogId": .string("https://example.com/residual-allof"),
      "protocolVersion": .string("v0.9"),
      "components": .object([
        "ConstrainedCard": .object([
          "type": .string("object"),
          "allOf": .array([
            .object(["$ref": .string("#/$defs/BaseCard")]),
            .object(["required": .array([.string("subtitle")])]),
            .object([
              "$ref": .string("https://example.com/ext.json#/$defs/ExtMixin"),
              "required": .array([.string("badge")]),
            ]),
            .object([
              "anyOf": .array([
                .object(["required": .array([.string("min")])]),
                .object(["required": .array([.string("max")])]),
              ])
            ]),
          ]),
          "properties": .object([
            "component": .object(["const": .string("ConstrainedCard")]),
            "subtitle": .object(["type": .string("string")]),
            "badge": .object(["type": .string("string")]),
            "min": .object(["type": .string("number")]),
            "max": .object(["type": .string("number")]),
          ]),
        ])
      ]),
      "$defs": .object([
        "BaseCard": .object([
          "type": .string("object"),
          "properties": .object(["title": .object(["type": .string("string")])]),
          "dependentRequired": .object(["title": .array([.string("subtitle")])]),
        ])
      ]),
    ])

    let loaded = try Catalog.fromJSON(rawCatalog)
    let validation = loaded.validationSchema()
    let comp = try #require(validation["components"]?["ConstrainedCard"])

    let required = comp["required"]?.arrayValue?.compactMap(\.stringValue) ?? []
    #expect(required.contains("subtitle"))
    #expect(required.contains("badge"))

    let allOf = comp["allOf"]?.arrayValue ?? []
    #expect(allOf.contains { $0["dependentRequired"] != nil })
    #expect(
      allOf.contains { $0["$ref"]?.stringValue == "https://example.com/ext.json#/$defs/ExtMixin" })
    #expect(allOf.contains { $0["anyOf"] != nil })

    var compWithDefs = try #require(comp.objectValue)
    compWithDefs["$defs"] = validation["$defs"]
    let extDoc: JSONValue = .object([
      "$defs": .object(["ExtMixin": .object(["type": .string("object")])])
    ])
    let compiled = try Schema(
      rawSchema: .object(compWithDefs),
      context: Context(
        dialect: .draft2020_12,
        remoteSchema: ["https://example.com/ext.json": extDoc]
      )
    )
    let missingAnyOf: JSONValue = .object([
      "id": .string("c1"),
      "component": .string("ConstrainedCard"),
      "subtitle": .string("Sub"),
      "badge": .string("New"),
    ])
    #expect(!compiled.validate(missingAnyOf).isValid)

    let validInstance: JSONValue = .object([
      "id": .string("c1"),
      "component": .string("ConstrainedCard"),
      "subtitle": .string("Sub"),
      "badge": .string("New"),
      "min": .integer(1),
    ])
    #expect(compiled.validate(validInstance).isValid)
  }

  @Test func validationSchemaLocalizesThemeExtraKeywordsUnmergedAndComponentLocalDefs() throws {
    let rawCatalog: JSONValue = .object([
      "catalogId": .string("https://example.com/localize-all"),
      "protocolVersion": .string("1.0"),
      "theme": .object([
        "type": .string("object"),
        "properties": .object([
          "brand": .object(["$ref": .string("common_types.json#/$defs/DynamicString")])
        ]),
      ]),
      "components": .object([
        "LocalBox": .object([
          "type": .string("object"),
          "$defs": .object([
            "Size": .object([
              "type": .string("string"),
              "enum": .array([.string("sm"), .string("lg")]),
            ]),
            "TreeNode": .object([
              "type": .string("object"),
              "properties": .object([
                "label": .object(["$ref": .string("common_types.json#/$defs/DynamicString")]),
                "next": .object(["$ref": .string("#/$defs/TreeNode")]),
              ]),
            ]),
          ]),
          "properties": .object([
            "component": .object(["const": .string("LocalBox")]),
            "size": .object(["$ref": .string("#/$defs/Size")]),
            "tree": .object(["$ref": .string("#/$defs/TreeNode")]),
          ]),
          "oneOf": .array([
            .object([
              "properties": .object([
                "extra": .object(["$ref": .string("common_types.json#/$defs/DynamicBoolean")])
              ])
            ])
          ]),
          "allOf": .array([
            .object([
              "anyOf": .array([
                .object([
                  "properties": .object([
                    "count": .object(["$ref": .string("common_types.json#/$defs/DynamicNumber")])
                  ])
                ])
              ])
            ])
          ]),
        ])
      ]),
    ])

    let loaded = try Catalog.fromJSON(rawCatalog)
    let validation = loaded.validationSchema()
    let refs = collectRefs(in: validation)
    #expect(!refs.isEmpty)
    for ref in refs {
      #expect(ref.hasPrefix("#/"), "Expected local ref, got \(ref)")
      #expect(resolvesPointer(ref, in: validation), "Dangling ref \(ref)")
    }
    #expect(validation["components"]?["LocalBox"]?["$defs"] == nil)
    #expect(validation["$defs"]?["DynamicString"] != nil)
    #expect(validation["$defs"]?["DynamicBoolean"] != nil)
    #expect(validation["$defs"]?["DynamicNumber"] != nil)
  }

  @Test func validationSchemaUsesNotEmptyObjectForEmptyComponents() throws {
    let catalog = AnyCatalog(
      id: "https://example.com/functions-only",
      protocolVersion: .v10,
      components: [],
      functions: [ConcatFunction()]
    )
    let validation = catalog.validationSchema()
    #expect(validation["$defs"]?["anyComponent"] == .object(["not": .object([:])]))
    let compiled = try Schema(rawSchema: validation, context: Context(dialect: .draft2020_12))
    #expect(compiled.validate(.object(["id": .string("x")])).isValid)
  }

  @Test func v10CatalogNeverSerializesExplicitIndexFunction() throws {
    let v10 = AnyCatalog(
      id: "https://example.com/v10-index",
      protocolVersion: .v10,
      components: [],
      functions: [IndexFunction(), ConcatFunction()]
    )
    #expect(v10.toJSON()["functions"]?["@index"] == nil)
    #expect(v10.validationSchema()["functions"]?["@index"] == nil)

    let derived = try v10.derive(id: "https://example.com/v10-index-derived", functions: ["@index"])
    #expect(derived.toJSON()["functions"]?["@index"] == nil)
    #expect(derived.validationSchema()["functions"]?["@index"] == nil)

    let v09 = AnyCatalog(
      id: "https://example.com/v09-index",
      protocolVersion: .v09,
      components: [],
      functions: [IndexFunction()]
    )
    #expect(v09.toJSON()["functions"]?["@index"] != nil)
  }

  @Test func localNonDefsComponentPointerCompilesAndPreservesAuthoredRef() throws {
    let rawCatalog = JSONValue.object([
      "catalogId": .string("https://example.com/local-comp-ref"),
      "protocolVersion": .string("1.0"),
      "components": .object([
        "Button": .object([
          "type": .string("object"),
          "properties": .object([
            "label": .object([
              "type": .string("string"),
              "minLength": .integer(2),
            ])
          ]),
          "allOf": .array([
            .object([
              "properties": .object([
                "count": .object([
                  "type": .string("integer"),
                  "minimum": .integer(1),
                ])
              ])
            ])
          ]),
        ]),
        "Badge": .object([
          "type": .string("object"),
          "properties": .object([
            "label": .object([
              "$ref": .string("#/components/Button/properties/label"),
              "description": .string("Inherited label constraint"),
            ]),
            "count": .object([
              "$ref": .string("#/components/Button/allOf/0/properties/count")
            ]),
            "alias": .object([
              "$ref": .string("#/$defs/LabelAlias")
            ]),
          ]),
          "required": .array([.string("label"), .string("count")]),
        ]),
      ]),
      "$defs": .object([
        "LabelAlias": .object([
          "$ref": .string("#/components/Button/properties/label")
        ])
      ]),
    ])

    let catalog = try Catalog.fromJSON(rawCatalog)
    let badgeSchema = try #require(catalog.components["Badge"]?.schema)
    #expect(
      badgeSchema.validate(.object(["label": .string("OK"), "count": .integer(1)])).isValid
    )
    #expect(
      !badgeSchema.validate(.object(["label": .string("X"), "count": .integer(1)])).isValid
    )
    #expect(
      !badgeSchema.validate(.object(["label": .string("OK"), "count": .integer(0)])).isValid
    )
    #expect(
      badgeSchema.validate(
        .object(["label": .string("OK"), "count": .integer(1), "alias": .string("AB")])
      ).isValid
    )
    #expect(
      !badgeSchema.validate(
        .object(["label": .string("OK"), "count": .integer(1), "alias": .string("A")])
      ).isValid
    )

    let serializedLabel =
      catalog.toJSON()["components"]?["Badge"]?["properties"]?["label"]
    #expect(serializedLabel?["$ref"]?.stringValue == "#/components/Button/properties/label")
    #expect(serializedLabel?["description"]?.stringValue == "Inherited label constraint")
  }

  @Test func cyclicLocalNonDefsPointersCompileAndValidate() throws {
    let rawCatalog = JSONValue.object([
      "catalogId": .string("https://example.com/local-cyclic-ref"),
      "protocolVersion": .string("1.0"),
      "components": .object([
        "Node": .object([
          "type": .string("object"),
          "properties": .object([
            "next": .object([
              "$ref": .string("#/components/Node")
            ])
          ]),
        ]),
        "Left": .object([
          "type": .string("object"),
          "properties": .object([
            "right": .object([
              "$ref": .string("#/components/Right")
            ])
          ]),
        ]),
        "Right": .object([
          "type": .string("object"),
          "properties": .object([
            "left": .object([
              "$ref": .string("#/components/Left")
            ])
          ]),
        ]),
      ]),
    ])

    let catalog = try Catalog.fromJSON(rawCatalog)
    let nodeSchema = try #require(catalog.components["Node"]?.schema)
    #expect(nodeSchema.validate(.object(["next": .object(["next": .object([:])])])).isValid)
    #expect(!nodeSchema.validate(.object(["next": .string("not-a-node")])).isValid)

    let leftSchema = try #require(catalog.components["Left"]?.schema)
    #expect(leftSchema.validate(.object(["right": .object(["left": .object([:])])])).isValid)
    #expect(
      !leftSchema.validate(.object(["right": .object(["left": .number(42)])])).isValid
    )

    #expect(
      catalog.toJSON()["components"]?["Node"]?["properties"]?["next"]?["$ref"]?.stringValue
        == "#/components/Node"
    )
  }

  @Test func localNonDefsFunctionPointersCompileAndValidate() throws {
    let rawCatalog = JSONValue.object([
      "catalogId": .string("https://example.com/local-fn-ref"),
      "protocolVersion": .string("1.0"),
      "components": .object([
        "Badge": .object([
          "type": .string("object"),
          "properties": .object([
            "tone": .object([
              "type": .string("string"),
              "enum": .array([.string("info"), .string("warn")]),
            ])
          ]),
        ])
      ]),
      "functions": .object([
        "formatTone": .object([
          "returnType": .string("string"),
          "properties": .object([
            "args": .object([
              "type": .string("object"),
              "properties": .object([
                "tone": .object([
                  "$ref": .string("#/components/Badge/properties/tone")
                ])
              ]),
              "required": .array([.string("tone")]),
            ])
          ]),
        ]),
        "aliasTone": .object([
          "returnType": .string("string"),
          "properties": .object([
            "args": .object([
              "type": .string("object"),
              "properties": .object([
                "tone": .object([
                  "$ref": .string(
                    "catalog.json#/functions/formatTone/properties/args/properties/tone")
                ])
              ]),
              "required": .array([.string("tone")]),
            ])
          ]),
        ]),
      ]),
    ])

    let catalog = try Catalog.fromJSON(rawCatalog)
    let formatArgsSchema = try #require(catalog.functions["formatTone"]?.api.schema)
    #expect(formatArgsSchema.validate(.object(["tone": .string("info")])).isValid)
    #expect(!formatArgsSchema.validate(.object(["tone": .string("error")])).isValid)

    let aliasArgsSchema = try #require(catalog.functions["aliasTone"]?.api.schema)
    #expect(aliasArgsSchema.validate(.object(["tone": .string("warn")])).isValid)
    #expect(!aliasArgsSchema.validate(.object(["tone": .string("other")])).isValid)

    #expect(
      catalog.toJSON()["functions"]?["formatTone"]?["properties"]?["args"]?["properties"]?[
        "tone"
      ]?["$ref"]?.stringValue == "#/components/Badge/properties/tone"
    )
    #expect(
      catalog.toJSON()["functions"]?["aliasTone"]?["properties"]?["args"]?["properties"]?[
        "tone"
      ]?["$ref"]?.stringValue
        == "catalog.json#/functions/formatTone/properties/args/properties/tone"
    )
  }

  @Test func brokenLocalNonDefsPointerThrowsCatalogError() throws {
    let missingComponentDoc = JSONValue.object([
      "catalogId": .string("https://example.com/broken-comp-ref"),
      "protocolVersion": .string("1.0"),
      "components": .object([
        "Card": .object([
          "type": .string("object"),
          "properties": .object([
            "header": .object(["$ref": .string("#/components/Missing")])
          ]),
        ])
      ]),
    ])
    #expect(throws: A2UICatalogError.self) {
      _ = try Catalog.fromJSON(missingComponentDoc)
    }

    let missingFunctionDoc = JSONValue.object([
      "catalogId": .string("https://example.com/broken-fn-ref"),
      "protocolVersion": .string("1.0"),
      "functions": .object([
        "caller": .object([
          "returnType": .string("string"),
          "properties": .object([
            "args": .object([
              "type": .string("object"),
              "properties": .object([
                "x": .object(["$ref": .string("#/functions/missing")])
              ]),
            ])
          ]),
        ])
      ]),
    ])
    #expect(throws: A2UICatalogError.self) {
      _ = try Catalog.fromJSON(missingFunctionDoc)
    }
  }

  @Test func fromJSONRejectsLegacyIdHeaderFallback() throws {
    let legacyIDDoc = JSONValue.object([
      "id": .string("https://example.com/legacy-id"),
      "protocolVersion": .string("1.0"),
    ])
    #expect(throws: A2UICatalogError.self) {
      _ = try Catalog.fromJSON(legacyIDDoc)
    }
  }

  @Test func fromJSONIgnoresLegacyProtocolVersionHeaderAlias() throws {
    let snakeVersionDoc = JSONValue.object([
      "catalogId": .string("https://example.com/snake-protocol-version"),
      "protocol_version": .string("1.0"),
    ])
    let catalog = try Catalog.fromJSON(snakeVersionDoc)
    #expect(catalog.protocolVersion == "v0.9")

    let serialized = catalog.toJSON()
    #expect(serialized["protocolVersion"] == nil)
    #expect(serialized["protocol_version"]?.stringValue == "1.0")
  }

  @Test func fromJSONCompilesAndSerializesFullParameterSchemasWithoutTypeObject() throws {
    let rawCatalog: JSONValue = .object([
      "catalogId": .string("https://example.com/full-params-no-type"),
      "protocolVersion": .string("1.0"),
      "functions": .array([
        .object([
          "name": .string("searchByRef"),
          "returnType": .string("array"),
          "parameters": .object(["$ref": .string("#/$defs/SearchParams")]),
        ]),
        .object([
          "name": .string("searchByProps"),
          "returnType": .string("array"),
          "parameters": .object([
            "properties": .object(["q": .object(["type": .string("string")])]),
            "required": .array([.string("q")]),
          ]),
        ]),
      ]),
      "$defs": .object([
        "SearchParams": .object([
          "type": .string("object"),
          "properties": .object(["query": .object(["type": .string("string")])]),
          "required": .array([.string("query")]),
        ])
      ]),
    ])

    let loaded = try Catalog.fromJSON(rawCatalog)
    let byRef = try #require(loaded.functions["searchByRef"])
    #expect(byRef.api.schema.validate(.object(["query": .string("swift")])).isValid)
    #expect(!byRef.api.schema.validate(.object([:])).isValid)

    let byProps = try #require(loaded.functions["searchByProps"])
    #expect(byProps.api.schema.validate(.object(["q": .string("swift")])).isValid)
    #expect(!byProps.api.schema.validate(.object([:])).isValid)

    let validation = loaded.validationSchema()
    #expect(
      validation["functions"]?["searchByRef"]?["properties"]?["args"]?["$ref"]
        == .string("#/$defs/SearchParams")
    )
    #expect(validation["$defs"]?["SearchParams"] != nil)
    let byPropsArgs = try #require(
      validation["functions"]?["searchByProps"]?["properties"]?["args"])
    #expect(byPropsArgs["properties"]?["q"] != nil)
    #expect(byPropsArgs["properties"]?["properties"] == nil)
  }

  @Test func validationSchemaHoistsRecursiveFunctionLocalDefs() throws {
    let recursiveNode: JSONValue = .object([
      "type": .string("object"),
      "properties": .object([
        "value": .object(["type": .string("string")]),
        "next": .object(["$ref": .string("#/$defs/Node")]),
      ]),
      "required": .array([.string("value")]),
      "additionalProperties": .boolean(false),
    ])
    let rawCatalog: JSONValue = .object([
      "catalogId": .string("https://example.com/recursive-fn-defs"),
      "protocolVersion": .string("1.0"),
      "components": .object([:]),
      "functions": .object([
        "walk": .object([
          "type": .string("object"),
          "returnType": .string("void"),
          "properties": .object([
            "@call": .object(["const": .string("walk")]),
            "args": .object([
              "type": .string("object"),
              "$defs": .object(["Node": recursiveNode]),
              "properties": .object([
                "root": .object(["$ref": .string("#/$defs/Node")])
              ]),
              "required": .array([.string("root")]),
            ]),
          ]),
          "required": .array([.string("@call"), .string("args")]),
        ])
      ]),
      "$defs": .object([
        "Node": .object(["type": .string("integer")])
      ]),
    ])

    let loaded = try Catalog.fromJSON(rawCatalog)
    let validation = loaded.validationSchema()
    #expect(validation["functions"]?["walk"]?["properties"]?["args"]?["$defs"] == nil)
    #expect(validation["$defs"]?["walk_Node"] != nil)

    let callValidator = try Schema(
      rawSchema: .object([
        "$ref": .string("#/functions/walk"),
        "functions": try #require(validation["functions"]),
        "$defs": try #require(validation["$defs"]),
      ]),
      context: Context(dialect: .draft2020_12)
    )
    let validCall: JSONValue = .object([
      "@call": .string("walk"),
      "args": .object([
        "root": .object([
          "value": .string("head"),
          "next": .object(["value": .string("tail")]),
        ])
      ]),
    ])
    let invalidCall: JSONValue = .object([
      "@call": .string("walk"),
      "args": .object([
        "root": .object([
          "value": .string("head"),
          "next": .object(["value": .integer(42)]),
        ])
      ]),
    ])
    #expect(callValidator.validate(validCall).isValid)
    #expect(!callValidator.validate(invalidCall).isValid)
  }

  @Test func fromJSONIsolatesLocalDefsInsideHoistedSameCatalogRefs() throws {
    let rawCatalog: JSONValue = .object([
      "catalogId": .string("https://example.com/hoisted-local-defs"),
      "protocolVersion": .string("1.0"),
      "components": .object([
        "Base": .object([
          "type": .string("object"),
          "$defs": .object([
            "Size": .object(["enum": .array([.string("s"), .string("m")])])
          ]),
          "properties": .object([
            "size": .object(["$ref": .string("#/$defs/Size")]),
            "baseTone": .object(["$ref": .string("#/$defs/Tone")]),
          ]),
        ]),
        "Derived": .object([
          "type": .string("object"),
          "$defs": .object([
            "Size": .object(["enum": .array([.string("xl"), .string("xxl")])]),
            "Tone": .object(["enum": .array([.string("cool")])]),
          ]),
          "allOf": .array([.object(["$ref": .string("#/components/Base")])]),
          "properties": .object([
            "ownSize": .object(["$ref": .string("#/$defs/Size")]),
            "ownTone": .object(["$ref": .string("#/$defs/Tone")]),
          ]),
        ]),
      ]),
      "$defs": .object([
        "Tone": .object(["enum": .array([.string("warm")])])
      ]),
    ])

    let loaded = try Catalog.fromJSON(rawCatalog)
    let derivedSchema = try #require(loaded.components["Derived"]?.schema)
    #expect(
      derivedSchema.validate(
        .object([
          "size": .string("s"),
          "ownSize": .string("xl"),
          "baseTone": .string("warm"),
          "ownTone": .string("cool"),
        ])
      ).isValid
    )
    #expect(!derivedSchema.validate(.object(["size": .string("xl")])).isValid)
    #expect(!derivedSchema.validate(.object(["ownSize": .string("s")])).isValid)
    #expect(!derivedSchema.validate(.object(["baseTone": .string("cool")])).isValid)
    #expect(!derivedSchema.validate(.object(["ownTone": .string("warm")])).isValid)
  }
}

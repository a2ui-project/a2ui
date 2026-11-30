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

  @Test func fromJSONAndToJSONPreserveProgrammaticAndLiveFunctions() throws {
    let impl = ConcatFunction()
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

    let loaded = try Catalog.fromJSON(rawCatalog, functions: [impl])
    #expect(loaded.schemaID == "https://example.com/custom.json")
    #expect(loaded.title == "Custom Catalog")
    #expect(loaded.description == "Custom description")
    #expect(loaded.functions["concat"]?.hasLocalImplementation == true)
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
}

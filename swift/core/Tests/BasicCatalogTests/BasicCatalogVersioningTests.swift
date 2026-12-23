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
import JSONSchema
import OrderedJSON
import Testing

@MainActor
struct BasicCatalogVersioningTests {
  @Test func versionedCatalogStructuresMatchForwardingAPIs() {
    #expect(V09BasicCatalog.components.count == 18)
    #expect(V10BasicCatalog.components.count == 18)

    #expect(BasicCatalog.makeCatalog(version: .v09).id == V09BasicCatalog.catalogURI)
    #expect(BasicCatalog.makeCatalog(version: .v091).id == V09BasicCatalog.v091CatalogURI)
    #expect(BasicCatalog.makeCatalog(version: .v10).id == V10BasicCatalog.catalogURI)
    #expect(BasicCatalog.catalogURI(version: .v09) == V09BasicCatalog.catalogURI)
    #expect(BasicCatalog.catalogURI(version: .v091) == V09BasicCatalog.v091CatalogURI)
    #expect(BasicCatalog.catalogURI(version: .v10) == V10BasicCatalog.catalogURI)

    #expect(BasicCatalogComponents.allComponents.count == 18)
    #expect(BasicCatalogComponents.v10Components.count == 18)
    #expect(BasicCatalogComponents.text.name == V09BasicCatalogComponents.text.name)
    #expect(BasicCatalogComponents.v10Text.name == V10BasicCatalogComponents.text.name)
    #expect(V09BasicCatalogComponents.button.name == "Button")
    #expect(V10BasicCatalogComponents.button.name == "Button")

    #expect(V09BasicFunctions.allFunctions.count == 14)
    #expect(V10BasicFunctions.allFunctions.count == 15)
    #expect(BasicFunctions.v09Functions.count == 14)
    #expect(BasicFunctions.v10Functions.count == 15)
  }

  @Test func v10ComponentSchemasValidateWeightProperty() throws {
    let validTextWithIntegerWeight = try JSONValue.parse(
      """
      {"id": "t1", "component": "Text", "text": "Hello", "weight": 1}
      """
    )
    let validButtonWithDecimalWeight = try JSONValue.parse(
      """
      {
        "id": "b1",
        "component": "Button",
        "child": "t1",
        "action": {"event": {"name": "tap"}},
        "weight": 1.5
      }
      """
    )
    let invalidTextWithStringWeight = try JSONValue.parse(
      """
      {"id": "t2", "component": "Text", "text": "Hello", "weight": "heavy"}
      """
    )

    #expect(V10BasicCatalogComponents.text.schema.validate(validTextWithIntegerWeight).isValid)
    #expect(V10BasicCatalogComponents.button.schema.validate(validButtonWithDecimalWeight).isValid)
    #expect(!V10BasicCatalogComponents.text.schema.validate(invalidTextWithStringWeight).isValid)
  }

  @Test func v10StaticListValidationPreservesSchemaResults() throws {
    let list = V10BasicCatalogComponents.list
    let originalAPI = AnyComponentAPI(name: list.name, schema: list.schema)
    #expect(list.validatesStaticStringChildren)
    #expect(V10BasicCatalogComponents.row.validatesStaticStringChildren)
    #expect(V10BasicCatalogComponents.column.validatesStaticStringChildren)
    #expect(!V10BasicCatalogComponents.text.validatesStaticStringChildren)
    #expect(!originalAPI.validatesStaticStringChildren)
    #expect(list == originalAPI)

    let erased = V10BasicCatalog.catalog.eraseToAnyCatalog()
    #expect(erased.components["List"]?.validatesStaticStringChildren == true)
    #expect(erased.components["Row"]?.validatesStaticStringChildren == true)
    #expect(erased.components["Column"]?.validatesStaticStringChildren == true)
    #expect(erased.components["Text"]?.validatesStaticStringChildren == false)

    let optimized = PayloadValidator(catalog: V10BasicCatalog.catalog)
    let originalCatalog = Catalog(
      id: V10BasicCatalog.catalogURI,
      protocolVersion: .v10,
      components: [originalAPI]
    )
    let original = PayloadValidator(catalog: originalCatalog)
    let validChildren: [JSONValue] = [
      .array([]),
      .array([.string("first"), .string("first"), .string("third")]),
      .array([.string("αβγ_1"), .string("组件_2")]),
      .array((0..<5000).map { .string("message_\($0)") }),
      .object(["componentId": .string("template"), "path": .string("/items")]),
    ]
    for children in validChildren {
      let input: [String: JSONValue] = [
        "id": .string("root"), "component": .string("List"), "children": children,
      ]
      try original.validateComponent(input)
      try optimized.validateComponent(input)
    }

    let allowUnknownConfig = ValidationConfig(allowUnknownElements: true, protocolVersion: .v10)
    let lenientOriginal = PayloadValidator(catalog: originalCatalog, config: allowUnknownConfig)
    let lenientOptimized = PayloadValidator(
      catalog: V10BasicCatalog.catalog,
      config: allowUnknownConfig
    )
    let withUnknownProperty: [String: JSONValue] = [
      "id": .string("root"),
      "component": .string("List"),
      "children": .array([.string("first"), .string("second")]),
      "unchecked": .boolean(true),
    ]
    try lenientOriginal.validateComponent(withUnknownProperty)
    try lenientOptimized.validateComponent(withUnknownProperty)

    let legacyValidator = PayloadValidator(
      catalog: Catalog(
        id: V10BasicCatalog.catalogURI,
        protocolVersion: .v09,
        components: [list]
      )
    )
    try legacyValidator.validateComponent([
      "id": .string("root"),
      "component": .string("List"),
      "children": .array([.string("first")]),
      "accessibility": .object(["label": .string("Items")]),
    ])
    #expect(throws: A2UIValidationError.self) {
      try legacyValidator.validateComponent([
        "id": .string("root"),
        "component": .string("List"),
        "children": .array([.string("first")]),
        "accessibility": .object(["label": .integer(123)]),
      ])
    }

    #expect(list.canReduceStaticStringChildren(.array([.string("first"), .string("_item_2")])))
    #expect(!list.canReduceStaticStringChildren(.array([])))
    #expect(!list.canReduceStaticStringChildren(.array([.string("first"), .string("bad-id")])))
    #expect(!list.canReduceStaticStringChildren(.array([.string("αβγ_1")])))
    #expect(!list.canReduceStaticStringChildren(.array([.string("_\u{0301}")])))
    #expect(!originalAPI.canReduceStaticStringChildren(.array([.string("first")])))

    let malformed: [[String: JSONValue]] = [
      ["children": .array([.string("first"), .integer(2)])],
      ["children": .array([.string("first"), .string("bad-id")])],
      ["children": .array([.string("first"), .string("123")])],
      ["children": .array([.string("")])],
      ["children": .object(["componentId": .string("template")])],
      ["children": .array([.string("first")]), "direction": .string("diagonal")],
      ["children": .array([.string("first")]), "unchecked": .boolean(true)],
      [:],
    ]
    for properties in malformed {
      let input = properties.merging(["id": .string("root"), "component": .string("List")]) {
        existing, _ in existing
      }
      let expected = try #require(
        #expect(throws: A2UIValidationError.self) {
          try original.validateComponent(input)
        }
      )
      let actual = try #require(
        #expect(throws: A2UIValidationError.self) {
          try optimized.validateComponent(input)
        }
      )
      #expect(actual.details == expected.details)
    }
  }

  @Test func replacingBuiltInListSchemaChecksCustomChildrenConstraints() throws {
    var list = V10BasicCatalogComponents.list
    #expect(list.validatesStaticStringChildren)
    list.schema = try Schema(
      instance: """
        {
          "type": "object",
          "properties": {
            "children": {"type": "array", "items": {"const": "allowed"}}
          },
          "required": ["children"]
        }
        """
    )
    #expect(!list.validatesStaticStringChildren)
    let validator = PayloadValidator(
      catalog: Catalog(id: V10BasicCatalog.catalogURI, protocolVersion: .v10, components: [list]))
    let valid: [String: JSONValue] = [
      "id": .string("root"), "component": .string("List"),
      "children": .array([.string("allowed")]),
    ]
    try validator.validateComponent(valid)
    var invalid = valid
    invalid["children"] = .array([.string("other")])
    #expect(throws: A2UIValidationError.self) { try validator.validateComponent(invalid) }
  }
}

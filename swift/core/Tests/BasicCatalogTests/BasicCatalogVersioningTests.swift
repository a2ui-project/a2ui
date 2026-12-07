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

  @Test func basicCatalogSerializationAndValidationSchema() throws {
    let v09 = BasicCatalog.makeCatalog(version: .v09)
    let v09JSON = v09.toJSON()
    #expect(v09JSON["components"]?["List"]?["allOf"] != nil)
    #expect(v09JSON["protocolVersion"] == nil)
    let v09Schema = v09.validationSchema()
    #expect(v09Schema["components"]?["List"]?["properties"]?["listStyle"] != nil)
    #expect(v09Schema["$defs"]?["DynamicString"] != nil)

    let v091 = BasicCatalog.makeCatalog(version: .v091)
    #expect(v091.toJSON()["catalogId"]?.stringValue == V09BasicCatalog.v091CatalogURI)
    #expect(v091.validationSchema()["components"]?["List"]?["properties"]?["listStyle"] == nil)

    let v10 = BasicCatalog.makeCatalog(version: .v10)
    let v10JSON = v10.toJSON()
    #expect(v10JSON["protocolVersion"]?.stringValue == "1.0")
    #expect(v10JSON["instructions"]?.stringValue != nil)
    let v10Schema = v10.validationSchema()
    #expect(v10Schema["protocolVersion"]?.stringValue == "1.0")
    #expect(v10Schema["functions"]?["@index"] == nil)
    #expect(v10Schema["$defs"]?["Weight"] != nil)

    let reparsed = try Catalog.fromJSON(v10Schema)
    #expect(reparsed.components["Button"] != nil)
  }

  @Test func mutatingBasicCatalogFunctionsInvalidatesAuthoredAPIs() throws {
    struct OverrideOpenURLFunction: FunctionImplementation {
      let api: FunctionAPI

      init(name: String, schema: Schema) {
        self.api = FunctionAPI(
          name: name,
          description: "Custom override",
          returnType: .boolean,
          schema: schema
        )
      }

      @MainActor
      func evaluate(arguments: [String: JSONValue], context: DataContext) throws -> JSONValue {
        .boolean(true)
      }
    }

    var v10 = BasicCatalog.makeCatalog(version: .v10)
    let customSchema = try Schema(instance: #"{"type": "object"}"#)
    let extraFn = OverrideOpenURLFunction(name: "myCustomFn", schema: customSchema)
    v10.functions["myCustomFn"] = extraFn
    #expect(
      v10.toJSON()["functions"]?["formatString"]?["properties"]?["args"]?["properties"]?["value"]?[
        "$ref"
      ] == .string("common_types.json#/$defs/DynamicString")
    )
    #expect(
      v10.validationSchema()["functions"]?["formatString"]?["properties"]?["args"]?["properties"]?[
        "value"
      ]?["$ref"] == .string("#/$defs/DynamicString")
    )

    let customOpenURL = OverrideOpenURLFunction(name: "openUrl", schema: customSchema)
    v10.functions["openUrl"] = customOpenURL
    #expect(v10.toJSON()["functions"]?["openUrl"]?["returnType"]?.stringValue == "boolean")
    #expect(
      v10.validationSchema()["functions"]?["openUrl"]?["returnType"]?.stringValue == "boolean"
    )
    #expect(
      v10.toJSON()["functions"]?["formatString"]?["properties"]?["args"]?["properties"]?["value"]?[
        "$ref"
      ] == .string("common_types.json#/$defs/DynamicString")
    )

    let fresh = BasicCatalog.makeCatalog(version: .v10)
    let derived = try fresh.derive(
      id: "https://example.com/derived-basic",
      functions: [.keep("openUrl"), .add(customOpenURL)]
    )
    #expect(derived.toJSON()["functions"]?["openUrl"]?["returnType"]?.stringValue == "boolean")
  }

  @Test func basicCatalogFunctionDescriptionsMatchCatalogJSON() throws {
    let cases: [(A2UIProtocolVersion, JSONValue)] = [
      (.v09, BasicCatalogDocuments.v09Document),
      (.v091, BasicCatalogDocuments.v091Document),
      (.v10, BasicCatalogDocuments.v10Document),
    ]

    for (version, document) in cases {
      let catalog = BasicCatalog.makeCatalog(version: version)
      let parsedFromJSON = try Catalog.fromJSON(document)

      for (name, parsedFn) in parsedFromJSON.functions where name != "@index" {
        let runtimeFn = try #require(catalog.functions[name])
        let runtimeDesc = try #require(runtimeFn.api.description)
        let parsedDesc = try #require(parsedFn.api.description)
        #expect(!runtimeDesc.isEmpty)
        #expect(runtimeDesc == parsedDesc)
      }

      for (name, runtimeFn) in catalog.functions where name != "@index" {
        let runtimeDesc = try #require(runtimeFn.api.description)
        #expect(runtimeDesc == parsedFromJSON.functions[name]?.api.description)
      }
    }

    #expect(OpenURLFunction().api.description != nil)
    #expect(
      OpenURLFunction(requiresUserActivation: false).api.description
        != OpenURLFunction(requiresUserActivation: true).api.description
    )
  }
}

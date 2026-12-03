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

/// Marks a generated schema whose static children rule accepts every array of strings.
package protocol StaticStringChildrenValidation: ComponentAPI {
  var validatesStaticStringChildren: Bool { get }
}

extension AnyComponentAPI {
  /// Enable only while building the Basic Catalog against the bundled common schemas.
  package func enablingStaticStringChildrenValidation() -> Self {
    guard
      let root = schema.jsonValue.dictionaryValue,
      Set(root.keys).isSubset(of: [
        "type", "properties", "required", "unevaluatedProperties", "description",
      ]),
      let children = root["properties"]?.object?["children"]?.dictionaryValue,
      Set(children.keys).isSubset(of: ["$ref", "description"]),
      children["$ref"]?.string == A2UICommonSchema.v10URI(for: "ChildList"),
      let definitions = A2UICommonSchema.v10Document.object?["$defs"]?.object,
      let childList = definitions["ChildList"]?.dictionaryValue,
      Set(childList.keys).isSubset(of: ["oneOf", "description"]),
      let branches = childList["oneOf"]?.array, branches.count == 2,
      let array = branches[0].dictionaryValue,
      Set(array.keys).isSubset(of: ["type", "items", "description"]),
      array["type"]?.string == "array",
      array["items"] == .object(["$ref": .string("#/$defs/ComponentId")]),
      branches[1].object?["type"]?.string == "object",
      let id = definitions["ComponentId"]?.dictionaryValue,
      Set(id.keys).isSubset(of: ["type", "description"]),
      id["type"]?.string == "string"
    else { return self }

    var component = self
    component.validatesStaticStringChildren = true
    return component
  }
}

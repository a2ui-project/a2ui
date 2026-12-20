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

extension ComponentAPI {
  package var usesStaticStringChildrenValidation: Bool {
    (self as? any StaticStringChildrenValidation)?.validatesStaticStringChildren ?? false
  }
}

extension AnyComponentAPI {
  private static let allowedRootKeys: Set<String> = [
    "type", "properties", "required", "unevaluatedProperties", "description",
  ]
  private static let allowedChildrenKeys: Set<String> = ["$ref", "description"]
  private static let allowedChildListKeys: Set<String> = ["oneOf", "description"]
  private static let allowedArrayBranchKeys: Set<String> = ["type", "items", "description"]
  private static let allowedComponentIDKeys: Set<String> = ["type", "description"]

  /// Enable only while building the Basic Catalog against the bundled common schemas.
  package func enablingStaticStringChildrenValidation() -> Self {
    guard
      let root = schema.jsonValue.object,
      root.keys.allSatisfy(Self.allowedRootKeys.contains),
      root["type"]?.string == "object",
      let children = root["properties"]?.object?["children"]?.object,
      children.keys.allSatisfy(Self.allowedChildrenKeys.contains),
      children["$ref"]?.string == A2UICommonSchema.v10URI(for: "ChildList"),
      let definitions = A2UICommonSchema.v10Document.object?["$defs"]?.object,
      let childList = definitions["ChildList"]?.object,
      childList.keys.allSatisfy(Self.allowedChildListKeys.contains),
      let branches = childList["oneOf"]?.array,
      branches.count == 2,
      let arrayBranch = branches.first(where: { $0.object?["type"]?.string == "array" })?.object,
      arrayBranch.keys.allSatisfy(Self.allowedArrayBranchKeys.contains),
      arrayBranch["items"] == .object(["$ref": .string("#/$defs/ComponentId")]),
      branches.contains(where: { $0.object?["type"]?.string == "object" }),
      let componentID = definitions["ComponentId"]?.object,
      componentID.keys.allSatisfy(Self.allowedComponentIDKeys.contains),
      componentID["type"]?.string == "string"
    else {
      assertionFailure("Expected bundled v1.0 ChildList schema for '\(name)'.")
      return self
    }

    var component = self
    component.validatesStaticStringChildren = true
    return component
  }
}

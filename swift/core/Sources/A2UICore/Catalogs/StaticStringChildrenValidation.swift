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
import OrderedJSON

/// Marks a generated schema whose static children rule accepts arrays of `ComponentId` strings.
package protocol StaticStringChildrenValidation: ComponentAPI {
  var validatesStaticStringChildren: Bool { get }
}

extension ComponentAPI {
  package var usesStaticStringChildrenValidation: Bool {
    (self as? any StaticStringChildrenValidation)?.validatesStaticStringChildren ?? false
  }

  /// Returns whether `children` is a non-empty array of ASCII `ComponentId` values that can be
  /// reduced to `[]` while validating the rest of the component schema.
  ///
  /// Every ASCII identifier (`[A-Za-z_][A-Za-z0-9_]*`) is guaranteed to satisfy the bundled v1.0
  /// `ComponentId` pattern (`^[\p{XID_Start}_][\p{XID_Continue}]*$`). Non-ASCII and invalid
  /// entries return `false` so they fall back to full schema validation.
  package func canReduceStaticStringChildren(_ children: JSONValue?) -> Bool {
    guard
      usesStaticStringChildrenValidation,
      case .array(let childIDs)? = children,
      !childIDs.isEmpty
    else {
      return false
    }
    return childIDs.allSatisfy { value in
      guard let id = value.string else { return false }
      return AnyComponentAPI.isASCIIIdentifier(id)
    }
  }
}

extension AnyComponentAPI {
  private static let allowedRootKeys: Set<String> = [
    "type", "properties", "required", "unevaluatedProperties", "description",
  ]
  private static let allowedChildrenKeys: Set<String> = ["$ref", "description"]
  private static let allowedChildListKeys: Set<String> = ["oneOf", "description"]
  private static let allowedArrayBranchKeys: Set<String> = ["type", "items", "description"]
  private static let allowedComponentIDKeys: Set<String> = ["type", "pattern", "description"]
  private static let expectedComponentIDPattern = #"^[\p{XID_Start}_][\p{XID_Continue}]*$"#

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
      componentID["type"]?.string == "string",
      componentID["pattern"]?.string == Self.expectedComponentIDPattern
    else {
      assertionFailure("Expected bundled v1.0 ChildList schema for '\(name)'.")
      return self
    }

    var component = self
    component.validatesStaticStringChildren = true
    return component
  }

  fileprivate static func isASCIIIdentifier(_ string: String) -> Bool {
    var bytes = string.utf8.makeIterator()
    guard let first = bytes.next(), isASCIIIdentifierStart(first) else {
      return false
    }
    while let byte = bytes.next() {
      guard isASCIIIdentifierContinue(byte) else { return false }
    }
    return true
  }

  private static func isASCIIIdentifierStart(_ byte: UInt8) -> Bool {
    (byte >= UInt8(ascii: "A") && byte <= UInt8(ascii: "Z"))
      || (byte >= UInt8(ascii: "a") && byte <= UInt8(ascii: "z"))
      || byte == UInt8(ascii: "_")
  }

  private static func isASCIIIdentifierContinue(_ byte: UInt8) -> Bool {
    isASCIIIdentifierStart(byte) || (byte >= UInt8(ascii: "0") && byte <= UInt8(ascii: "9"))
  }
}

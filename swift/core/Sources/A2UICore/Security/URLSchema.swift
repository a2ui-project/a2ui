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
import OrderedCollections
import OrderedJSON

/// Helpers that mark catalog properties as URLs with the `x-a2ui-url-context` keyword.
///
/// The resolver passes every resolved value of a marked property through the surface's
/// ``URLSecurityPolicy`` before the component sees it, including values built from data
/// bindings or `formatString`. A blocked value resolves to `null`. Properties nested in objects
/// and lists can be marked too.
///
/// ```swift
/// let productCard = AnyComponentAPI(
///   name: "ProductCard",
///   schema: try Schema(
///     rawSchema: [
///       "type": "object",
///       "properties": [
///         "imageUrl": URLSchema.dynamicString(.media),
///         "productPageUrl": URLSchema.dynamicString(.navigation),
///       ],
///     ],
///     context: context
///   )
/// )
/// ```
public enum URLSchema {
  /// The JSON Schema keyword that marks a property as a URL: `x-a2ui-url-context`.
  public static let keyword = "x-a2ui-url-context"

  /// Returns a v1.0 `DynamicString` property schema marked with `annotation`.
  ///
  /// - Parameter annotation: How the renderer uses the URL, or ``URLContextAnnotation/notURL``
  ///   for a property whose name looks like a URL but whose value isn't one.
  public static func dynamicString(_ annotation: URLContextAnnotation) -> JSONValue {
    marking(.object(["$ref": .string(A2UICommonSchema.v10URI(for: "DynamicString"))]), annotation)
  }

  /// Returns a copy of a property schema marked with `annotation`.
  ///
  /// - Parameters:
  ///   - schema: The property schema, which must be a JSON object.
  ///   - annotation: How the renderer uses the URL.
  /// - Returns: The marked schema, or `schema` unchanged if it isn't an object.
  public static func marking(_ schema: JSONValue, _ annotation: URLContextAnnotation) -> JSONValue {
    guard var object = schema.objectValue else { return schema }
    object[keyword] = .string(annotation.rawValue)
    return .object(object)
  }

  /// Returns the annotation a property schema declares with `x-a2ui-url-context`, or `nil` when
  /// it declares none or an unknown value.
  public static func annotation(of schema: JSONValue) -> URLContextAnnotation? {
    schema.objectValue?[keyword]?.stringValue.flatMap(URLContextAnnotation.init(rawValue:))
  }

  /// Returns the annotation the resolver applies to a property schema: the strictest of the
  /// marks on the schema itself, local `#/$defs/` references, and `allOf`, `anyOf`, and `oneOf`
  /// branches at any depth (`embed`, then `navigation`, then `media`), so a mark inside a union,
  /// such as a marked string or `null`, still makes the property a URL.
  ///
  /// A mark with an unknown or non-string value, such as `"Media"` or `true`, counts as `embed`,
  /// the strictest context, so a malformed annotation never turns the check off.
  /// ``URLContextAnnotation/notURL`` applies only when no branch names a URL context.
  static func effectiveAnnotation(
    of schema: JSONValue,
    defs: OrderedDictionary<String, JSONValue>? = nil
  ) -> URLContextAnnotation? {
    var found: URLContextAnnotation?
    var visitedRefs: Set<String> = []
    collectAnnotations(of: schema, defs: defs, depth: 0, visitedRefs: &visitedRefs, into: &found)
    return found
  }

  /// Resolves a local `#/$defs/<name>` reference against `defs`, or returns `nil`.
  static func localDef(
    for ref: String,
    in defs: OrderedDictionary<String, JSONValue>?
  ) -> JSONValue? {
    guard let defs, ref.hasPrefix("#/$defs/") else { return nil }
    let name = String(ref.dropFirst("#/$defs/".count))
    return defs[name]
  }

  /// How deep ``effectiveAnnotation(of:defs:)`` looks into nested branches.
  private static let maxBranchDepth = 16

  private static func collectAnnotations(
    of schema: JSONValue,
    defs: OrderedDictionary<String, JSONValue>?,
    depth: Int,
    visitedRefs: inout Set<String>,
    into found: inout URLContextAnnotation?
  ) {
    guard let object = schema.objectValue else { return }
    if let rawValue = object[keyword] {
      let parsed = rawValue.stringValue.flatMap(URLContextAnnotation.init(rawValue:))
      found = stricter(found, parsed ?? .embed)
    }
    guard depth < maxBranchDepth else { return }
    if let ref = object["$ref"]?.stringValue,
      let def = localDef(for: ref, in: defs),
      visitedRefs.insert(ref).inserted
    {
      collectAnnotations(
        of: def, defs: defs, depth: depth + 1, visitedRefs: &visitedRefs, into: &found)
      visitedRefs.remove(ref)
    }
    for branchKeyword in ["allOf", "anyOf", "oneOf"] {
      for branch in object[branchKeyword]?.arrayValue ?? [] {
        collectAnnotations(
          of: branch, defs: defs, depth: depth + 1, visitedRefs: &visitedRefs, into: &found)
      }
    }
  }

  /// Returns the stricter of two annotations: `embed`, then `navigation`, then `media`, then
  /// ``URLContextAnnotation/notURL``.
  static func stricter(
    _ first: URLContextAnnotation?,
    _ second: URLContextAnnotation?
  ) -> URLContextAnnotation? {
    let order: [URLContextAnnotation] = [.embed, .navigation, .media, .notURL]
    guard let first else { return second }
    guard let second else { return first }
    return order.first { $0 == first || $0 == second }
  }

  /// Merges two schemas of the same property, as when `allOf` branches each list it: preserves
  /// structural keys (`properties`, `items`, `additionalProperties`, `$ref`, etc.) from `older`
  /// when `newer` omits them, and marks the result with the stricter of both schemas' annotations.
  static func mergingAnnotation(
    of older: JSONValue,
    into newer: JSONValue,
    defs: OrderedDictionary<String, JSONValue>? = nil
  ) -> JSONValue {
    let mergedAnnotation = stricter(
      effectiveAnnotation(of: older, defs: defs),
      effectiveAnnotation(of: newer, defs: defs)
    )
    guard var mergedObject = newer.objectValue else { return older }
    if let olderObject = older.objectValue {
      for (key, value) in olderObject {
        if mergedObject[key] == nil {
          mergedObject[key] = value
        } else if key == "properties",
          let olderProps = value.objectValue,
          var newerProps = mergedObject[key]?.objectValue
        {
          for (propKey, propVal) in olderProps {
            if let existing = newerProps[propKey] {
              newerProps[propKey] = mergingAnnotation(of: propVal, into: existing, defs: defs)
            } else {
              newerProps[propKey] = propVal
            }
          }
          mergedObject[key] = .object(newerProps)
        }
      }
    }
    if let mergedAnnotation {
      mergedObject[keyword] = .string(mergedAnnotation.rawValue)
    }
    return .object(mergedObject)
  }
}

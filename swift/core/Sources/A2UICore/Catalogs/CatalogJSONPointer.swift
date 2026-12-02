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

/// RFC 6901 JSON Pointer and shared schema inspection helpers used by catalog parsing,
/// serialization, and validation schema bundling.
package enum CatalogJSONPointer {
  /// Escapes a single reference token for use inside a JSON Pointer.
  package static func escapeSegment(_ segment: String) -> String {
    segment
      .replacingOccurrences(of: "~", with: "~0")
      .replacingOccurrences(of: "/", with: "~1")
  }

  /// Unescapes a single RFC 6901 JSON Pointer reference token in a single pass.
  package static func unescapeSegment(_ segment: String) -> String {
    var result = ""
    result.reserveCapacity(segment.count)
    var index = segment.startIndex
    while index < segment.endIndex {
      let char = segment[index]
      let next = segment.index(after: index)
      if char == "~", next < segment.endIndex {
        let escaped = segment[next]
        if escaped == "1" {
          result.append("/")
          index = segment.index(after: next)
          continue
        }
        if escaped == "0" {
          result.append("~")
          index = segment.index(after: next)
          continue
        }
      }
      result.append(char)
      index = next
    }
    return result
  }

  /// Resolves a local fragment pointer (`"#/..."`) within `root`.
  package static func resolve(_ pointer: String, in root: JSONValue) -> JSONValue? {
    guard pointer.hasPrefix("#/") else { return nil }
    let segments = pointer.dropFirst(2).split(separator: "/", omittingEmptySubsequences: false)
    var current: JSONValue = root
    for rawSegment in segments {
      let segment = unescapeSegment(String(rawSegment))
      switch current {
      case .object(let dict):
        guard let next = dict[segment] else { return nil }
        current = next
      case .array(let items):
        guard let idx = Int(segment), items.indices.contains(idx) else { return nil }
        current = items[idx]
      default:
        return nil
      }
    }
    return current
  }

  /// Extracts the top-level `$defs` key name from a `#/$defs/<name>(/...)` pointer.
  package static func defName(from ref: String) -> String? {
    let marker = "#/$defs/"
    guard ref.hasPrefix(marker) else { return nil }
    let tail = ref.dropFirst(marker.count)
    guard !tail.isEmpty else { return nil }
    let rawName = tail.split(separator: "/", maxSplits: 1, omittingEmptySubsequences: false).first
    guard let rawName, !rawName.isEmpty else { return nil }
    return unescapeSegment(String(rawName))
  }

  /// Returns whether a function's `args` schema requires at least one parameter.
  package static func hasRequiredArguments(
    _ raw: JSONValue,
    defs: OrderedDictionary<String, JSONValue>
  ) -> Bool {
    var visited: Set<String> = []
    func check(_ node: JSONValue?) -> Bool {
      guard let obj = node?.objectValue else { return false }
      if let required = obj["required"]?.arrayValue, !required.isEmpty {
        return true
      }
      for combinator in ["allOf", "oneOf", "anyOf"] {
        if let branches = obj[combinator]?.arrayValue, branches.contains(where: { check($0) }) {
          return true
        }
      }
      if let ref = obj["$ref"]?.stringValue, ref.hasPrefix("#/$defs/"),
        visited.insert(ref).inserted
      {
        return check(resolve(ref, in: .object(["$defs": .object(defs)])))
      }
      return false
    }
    return check(raw)
  }
}

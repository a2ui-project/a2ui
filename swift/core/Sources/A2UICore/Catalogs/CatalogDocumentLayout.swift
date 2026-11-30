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

import OrderedJSON

/// Records the structural choices of an authored catalog JSON document so
/// ``Catalog/toJSON()`` preserves the document's layout on round-trip.
package struct CatalogDocumentLayout: Sendable, Equatable {
  /// Whether to emit top-level `"catalogId"`.
  package var writesCatalogID: Bool

  /// Whether to emit top-level `"components"` even when empty.
  package var writesComponents: Bool

  /// Whether to emit top-level `"functions"` even when empty.
  package var writesFunctions: Bool

  /// Whether `"functions"` is emitted as a JSON array rather than a dictionary.
  package var listsFunctions: Bool

  /// Whether to emit top-level `"$defs"` even when empty.
  package var writesDefs: Bool

  /// Where `"theme"` lives when present: `true` inside `"$defs"`, `false` at top level,
  /// or `nil` for programmatic catalogs (defaulting to inside `"$defs"`).
  package var themeInDefs: Bool?

  /// Whether `"$defs.anyComponent"` is generated from the catalog's components.
  package var writesComponentUnion: Bool

  /// Whether `"$defs.anyFunction"` is generated from the catalog's functions, or `nil` to
  /// emit automatically when functions exist or the catalog targets v1.0+.
  package var writesFunctionUnion: Bool?

  /// Discriminator object declared on `"$defs.anyComponent"`, if any.
  package var componentUnionDiscriminator: JSONValue?

  /// Discriminator object declared on `"$defs.anyFunction"`, if any.
  package var functionUnionDiscriminator: JSONValue?

  /// Authored order of component names.
  package var componentOrder: [String]

  /// Authored order of function names.
  package var functionOrder: [String]

  package init(
    writesCatalogID: Bool = true,
    writesComponents: Bool = false,
    writesFunctions: Bool = false,
    listsFunctions: Bool = false,
    writesDefs: Bool = false,
    themeInDefs: Bool? = nil,
    writesComponentUnion: Bool = true,
    writesFunctionUnion: Bool? = nil,
    componentUnionDiscriminator: JSONValue? = .object([
      "propertyName": .string("component")
    ]),
    functionUnionDiscriminator: JSONValue? = nil,
    componentOrder: [String] = [],
    functionOrder: [String] = []
  ) {
    self.writesCatalogID = writesCatalogID
    self.writesComponents = writesComponents
    self.writesFunctions = writesFunctions
    self.listsFunctions = listsFunctions
    self.writesDefs = writesDefs
    self.themeInDefs = themeInDefs
    self.writesComponentUnion = writesComponentUnion
    self.writesFunctionUnion = writesFunctionUnion
    self.componentUnionDiscriminator = componentUnionDiscriminator
    self.functionUnionDiscriminator = functionUnionDiscriminator
    self.componentOrder = componentOrder
    self.functionOrder = functionOrder
  }

  /// Orders `current` by `preferredOrder` first, then lexicographically for new entries.
  package static func orderedNames(
    _ current: [String],
    preferredOrder: [String]
  ) -> [String] {
    let currentSet = Set(current)
    var ordered: [String] = []
    var seen: Set<String> = []
    for name in preferredOrder where currentSet.contains(name) && seen.insert(name).inserted {
      ordered.append(name)
    }
    for name in current.sorted() where seen.insert(name).inserted {
      ordered.append(name)
    }
    return ordered
  }
}

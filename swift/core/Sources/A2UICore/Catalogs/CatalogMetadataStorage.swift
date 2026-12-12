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

/// Copy-on-write reference storage for optional catalog serialization metadata and `$defs`
/// reference indices, keeping `Catalog` compact for value copies.
package final class CatalogMetadataStorage: @unchecked Sendable {
  /// Cached map of direct `$defs` references per component, function, theme, and `$def` entry.
  package struct DefRefIndex: Sendable {
    package var byComponent: [String: Set<String>]
    package var byFunction: [String: Set<String>]
    package var byTheme: Set<String>
    package var byDef: [String: Set<String>]
    package var allReferenced: Set<String>

    package init(
      byComponent: [String: Set<String>],
      byFunction: [String: Set<String>],
      byTheme: Set<String>,
      byDef: [String: Set<String>],
      allReferenced: Set<String>
    ) {
      self.byComponent = byComponent
      self.byFunction = byFunction
      self.byTheme = byTheme
      self.byDef = byDef
      self.allReferenced = allReferenced
    }
  }

  /// Shared immutable empty metadata storage used by default programmatic catalogs.
  package static let empty = CatalogMetadataStorage()

  package var instructions: String?
  package var schemaDialect: String?
  package var schemaID: String?
  package var title: String?
  package var description: String?
  package var declaredProtocolVersion: String?
  package var definitions: OrderedDictionary<String, JSONValue>
  package var authoredFunctionAPIs: [String: FunctionAPI]
  package var authoredThemeSchema: JSONValue?
  package var otherFields: OrderedDictionary<String, JSONValue>
  package var documentLayout: CatalogDocumentLayout
  package var hasExplicitIndexFunction: Bool
  package var defRefIndex: DefRefIndex?

  package init(
    instructions: String? = nil,
    schemaDialect: String? = nil,
    schemaID: String? = nil,
    title: String? = nil,
    description: String? = nil,
    declaredProtocolVersion: String? = nil,
    definitions: OrderedDictionary<String, JSONValue> = [:],
    authoredFunctionAPIs: [String: FunctionAPI] = [:],
    authoredThemeSchema: JSONValue? = nil,
    otherFields: OrderedDictionary<String, JSONValue> = [:],
    documentLayout: CatalogDocumentLayout = CatalogDocumentLayout(),
    hasExplicitIndexFunction: Bool = false,
    defRefIndex: DefRefIndex? = nil
  ) {
    self.instructions = instructions
    self.schemaDialect = schemaDialect
    self.schemaID = schemaID
    self.title = title
    self.description = description
    self.declaredProtocolVersion = declaredProtocolVersion
    self.definitions = definitions
    self.authoredFunctionAPIs = authoredFunctionAPIs
    self.authoredThemeSchema = authoredThemeSchema
    self.otherFields = otherFields
    self.documentLayout = documentLayout
    self.hasExplicitIndexFunction = hasExplicitIndexFunction
    self.defRefIndex = defRefIndex
  }

  package func copy() -> CatalogMetadataStorage {
    CatalogMetadataStorage(
      instructions: instructions,
      schemaDialect: schemaDialect,
      schemaID: schemaID,
      title: title,
      description: description,
      declaredProtocolVersion: declaredProtocolVersion,
      definitions: definitions,
      authoredFunctionAPIs: authoredFunctionAPIs,
      authoredThemeSchema: authoredThemeSchema,
      otherFields: otherFields,
      documentLayout: documentLayout,
      hasExplicitIndexFunction: hasExplicitIndexFunction,
      defRefIndex: defRefIndex
    )
  }
}

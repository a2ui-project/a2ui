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
import Foundation
import JSONSchema
import OrderedJSON

/// Provides pre-configured Basic Catalog instances containing all 18 standard components
/// and basic client-side functions across supported A2UI specification versions.
public enum BasicCatalog: Sendable {
  /// Returns the canonical catalog URI for the specified A2UI protocol version.
  public static func catalogURI(version: A2UIProtocolVersion) -> String {
    switch version {
    case .v09:
      return V09BasicCatalog.catalogURI
    case .v091:
      return V09BasicCatalog.v091CatalogURI
    case .v10:
      return V10BasicCatalog.catalogURI
    }
  }

  /// Returns a pre-configured Basic Catalog instance for the specified A2UI protocol version.
  public static func makeCatalog(version: A2UIProtocolVersion) -> AnyCatalog {
    switch version {
    case .v09:
      return V09BasicCatalog.catalog
    case .v091:
      return V09BasicCatalog.v091Catalog
    case .v10:
      return V10BasicCatalog.catalog
    }
  }

  /// Returns a new Basic Catalog instance for the specified A2UI protocol version whose
  /// `formatNumber`, `formatCurrency` and `pluralize` functions use `locale`, and whose `openUrl`
  /// function passes the resolved URL to `openURLHandler`. The handler is held weakly, so keep a
  /// strong reference to it for as long as the catalog is in use.
  ///
  /// `makeCatalog(version:)` returns shared instances that use `BasicFunctions.defaultLocale`
  /// and have no `OpenURLHandler`, so their `openUrl` only validates the URL.
  public static func makeCatalog(
    version: A2UIProtocolVersion,
    locale: Locale = BasicFunctions.defaultLocale,
    openURLHandler: (any OpenURLHandler)? = nil
  ) -> AnyCatalog {
    switch version {
    case .v09:
      return buildCatalog(
        id: catalogURI(version: .v09),
        version: .v09,
        document: BasicCatalogDocuments.v09Document,
        runtimeComponents: V09BasicCatalog.v09Components,
        functions: V09BasicFunctions.makeFunctions(locale: locale, openURLHandler: openURLHandler),
        themeSchema: V09BasicCatalog.themeSchema
      )
    case .v091:
      return buildCatalog(
        id: catalogURI(version: .v091),
        version: .v091,
        document: BasicCatalogDocuments.v091Document,
        runtimeComponents: V09BasicCatalog.components,
        functions: V09BasicFunctions.makeFunctions(locale: locale, openURLHandler: openURLHandler),
        themeSchema: V09BasicCatalog.themeSchema
      )
    case .v10:
      return buildCatalog(
        id: catalogURI(version: .v10),
        version: .v10,
        document: BasicCatalogDocuments.v10Document,
        runtimeComponents: V10BasicCatalog.components,
        functions: V10BasicFunctions.makeFunctions(locale: locale, openURLHandler: openURLHandler),
        themeSchema: nil
      )
    }
  }

  /// Builds a Basic Catalog instance combining compiled runtime component schemas with the
  /// canonical published document metadata, authored schemas, and live function bodies.
  package static func buildCatalog(
    id: String,
    version: A2UIProtocolVersion,
    document: JSONValue,
    runtimeComponents: [AnyComponentAPI],
    functions: [any FunctionImplementation],
    themeSchema: Schema?
  ) -> AnyCatalog {
    let parsed = try! Catalog.fromJSON(
      document,
      id: id,
      protocolVersion: version.rawValue,
      themeSchema: themeSchema
    )
    let components = runtimeComponents.map { runtimeComp -> AnyComponentAPI in
      let parsedComp = parsed.components[runtimeComp.name]
      return AnyComponentAPI(
        name: runtimeComp.name,
        schema: runtimeComp.schema,
        allowedParents: parsedComp?.allowedParents ?? runtimeComp.allowedParents,
        allowedChildren: parsedComp?.allowedChildren ?? runtimeComp.allowedChildren,
        metadata: parsedComp?.metadata ?? runtimeComp.metadata,
        authoredSchema: parsedComp?.authoredSchema
      )
    }
    var updated = parsed
    updated.components = Dictionary(
      components.map { ($0.name, $0) },
      uniquingKeysWith: { _, last in last }
    )
    var authoredAPIs: [String: FunctionAPI] = [:]
    for (name, fn) in parsed.functions where name != "@index" {
      authoredAPIs[name] = fn.api
    }
    var functionMap = Dictionary(
      functions.map { ($0.api.name, $0) },
      uniquingKeysWith: { _, last in last }
    )
    if updated.isAtLeastV10 && functionMap["@index"] == nil {
      functionMap["@index"] = IndexFunction()
    }
    updated.functions = functionMap
    updated.authoredFunctionAPIs = authoredAPIs
    return updated
  }

  /// All supported standard Basic Catalog instances.
  public static let allCatalogs: [AnyCatalog] =
    A2UIProtocolVersion.allCases.map(makeCatalog(version:))
}

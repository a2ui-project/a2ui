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

import JSONSchema
import OrderedJSON

/// A protocol representing a catalog containing component schemas, functions, and an
/// optional theme schema.
///
/// `CatalogProtocol` exists primarily to support Swift existentials (e.g., `any CatalogProtocol`)
/// in heterogeneous collections. Because ``Catalog`` is generic over its component type
/// (`Catalog<Component>`), Swift does not allow heterogeneous arrays like `[Catalog<Component>]`
/// when elements have different generic types (such as mixing
/// ``Catalog<ComponentImplementation>`` with type-erased ``Catalog<AnyComponentAPI>``).
///
/// By conforming ``Catalog`` to `CatalogProtocol`, framework APIs like `MessageProcessor` and
/// `SurfaceViewModel` can accept `[any CatalogProtocol]` and erase them to ``AnyCatalog`` without
/// requiring generic type parameters or forcing callers into complex type-erasure acrobatics.
public protocol CatalogProtocol: Sendable {
  /// Unique catalog identifier (conventionally a URI string).
  var id: String { get }

  /// Optional protocol version this catalog conforms to (e.g. "1.0" or "v0.9.1").
  var protocolVersion: String? { get }

  /// Optional theme schema for this catalog.
  var themeSchema: Schema? { get }

  /// Optional catalog-level metadata (`extensions` bag).
  var metadata: [String: JSONValue]? { get }

  /// Optional Markdown design guidelines for this catalog, which agents add to the prompt
  /// alongside its components and functions.
  var instructions: String? { get }

  /// Map of function name → ``FunctionImplementation``.
  var functions: [String: any FunctionImplementation] { get }

  /// Erases this catalog's components to their name and schema.
  func eraseToAnyCatalog() -> AnyCatalog
}

/// A collection of component definitions, function implementations,
/// and an optional theme schema.
///
/// Mirrors `Catalog<T>` in the core blueprint and `web_core`.
public struct Catalog<Component: ComponentAPI>: CatalogProtocol, Sendable {
  /// Unique catalog identifier (conventionally a URI string).
  public var id: String

  /// Optional protocol version this catalog conforms to.
  public var protocolVersion: String?

  /// Map of component name → component implementation conforming to ``ComponentAPI``.
  public var components: [String: Component]

  /// Map of function name → ``FunctionImplementation``.
  public var functions: [String: any FunctionImplementation]

  /// Optional theme schema for this catalog.
  public var themeSchema: Schema?

  /// Optional catalog-level metadata (`extensions` bag).
  public var metadata: [String: JSONValue]?

  /// Optional Markdown design guidelines for this catalog, which agents add to the prompt
  /// alongside its components and functions.
  public var instructions: String?

  /// Creates a catalog from arrays of components and functions.
  ///
  /// - Parameters:
  ///   - id: Unique catalog identifier.
  ///   - protocolVersion: Optional protocol version this catalog conforms to.
  ///   - components: Array of component definitions conforming to ``ComponentAPI``.
  ///   - functions: Array of function implementations (defaults to empty).
  ///   - themeSchema: Optional theme schema (defaults to nil; omitted for v1.0 and later catalogs).
  ///   - instructions: Optional Markdown design guidelines for agents (defaults to nil).
  ///   - metadata: Optional catalog-level metadata (`extensions` bag, defaults to nil).
  public init(
    id: String,
    protocolVersion: String? = nil,
    components: [Component],
    functions: [any FunctionImplementation] = [],
    themeSchema: Schema? = nil,
    instructions: String? = nil,
    metadata: [String: JSONValue]? = nil
  ) {
    self.id = id
    self.protocolVersion = protocolVersion
    self.instructions = instructions
    self.metadata = metadata
    self.components = Dictionary(
      components.map { ($0.name, $0) },
      uniquingKeysWith: { _, last in last }
    )
    var functionMap = Dictionary(
      functions.map { ($0.api.name, $0) },
      uniquingKeysWith: { _, last in last }
    )
    self.themeSchema = themeSchema
    self.functions = functionMap
    if self.isAtLeastV10 {
      self.themeSchema = nil
      if self.functions["@index"] == nil {
        functionMap["@index"] = IndexFunction()
        self.functions = functionMap
      }
    }
  }

  /// Validates that all functions in this catalog satisfy caller and user activation constraints.
  ///
  /// - Throws: ``A2UICatalogError`` if any function sets `requiresUserActivation` to `true`
  ///   while `allowedCallers` is not `.rendererOnly`.
  public func validateFunctionCallerConstraints() throws {
    for function in functions.values {
      try function.api.validateCallerConstraints()
    }
  }

  /// Erases this catalog's components to their name and schema.
  public func eraseToAnyCatalog() -> Catalog<AnyComponentAPI> {
    Catalog<AnyComponentAPI>(
      id: id,
      protocolVersion: protocolVersion,
      components: components.values.map {
        var component = AnyComponentAPI(
          name: $0.name,
          schema: $0.schema,
          allowedParents: $0.allowedParents,
          allowedChildren: $0.allowedChildren,
          metadata: $0.metadata
        )
        component.validatesStaticStringChildren =
          ($0 as? any StaticStringChildrenValidation)?.validatesStaticStringChildren ?? false
        return component
      },
      functions: Array(functions.values),
      themeSchema: themeSchema,
      instructions: instructions,
      metadata: metadata
    )
  }

  /// Creates a catalog with a new ID from entries of this one, plus new entries.
  ///
  /// Use it to keep part of a catalog, such as the basic catalog, under an ID of your own:
  ///
  /// ```swift
  /// let chatCatalog = try basicCatalog.derive(
  ///   id: "https://example.com/catalogs/chat.json",
  ///   components: ["Text", "Image", "Row", "Column", "Button", .add(MyCarousel())],
  ///   functions: ["openUrl"]
  /// )
  /// ```
  ///
  /// The derived catalog keeps this catalog's protocol version, metadata, and (for pre-v1.0
  /// catalogs) theme schema; v1.0 and later catalogs omit `themeSchema`. It does not keep this
  /// catalog's ``instructions``, which describe this catalog: instructions often name its ID and
  /// its components in their examples, so they would teach a model to write messages for the wrong
  /// catalog. `instructions` are the derived catalog's own.
  ///
  /// - Parameters:
  ///   - id: The derived catalog's ID.
  ///   - components: The components of the derived catalog. A name keeps this catalog's
  ///     component of that name, and a new entry is added. If `nil`, the derived catalog keeps
  ///     every component of this one.
  ///   - functions: The functions of the derived catalog, as for `components`. If `nil`, the
  ///     derived catalog keeps every function of this one.
  ///   - instructions: The derived catalog's Markdown design guidelines for agents. If `nil`,
  ///     the derived catalog has none.
  /// - Throws: ``A2UICatalogError`` if a name is not an entry of this catalog.
  public func derive(
    id: String,
    components: [DerivedCatalogEntry<Component>]? = nil,
    functions: [DerivedCatalogEntry<any FunctionImplementation>]? = nil,
    instructions: String? = nil
  ) throws -> Catalog<Component> {
    let derivedComponents = try components.map { entries in
      try entries.map { entry -> Component in
        switch entry {
        case .keep(let name):
          guard let component = self.components[name] else {
            throw A2UICatalogError("Catalog \"\(self.id)\" has no component \"\(name)\".")
          }
          return component
        case .add(let component):
          return component
        }
      }
    }
    let derivedFunctions = try functions.map { entries in
      try entries.map { entry -> any FunctionImplementation in
        switch entry {
        case .keep(let name):
          guard let function = self.functions[name] else {
            throw A2UICatalogError("Catalog \"\(self.id)\" has no function \"\(name)\".")
          }
          return function
        case .add(let function):
          return function
        }
      }
    }
    return Catalog(
      id: id,
      protocolVersion: protocolVersion,
      components: derivedComponents ?? Array(self.components.values),
      functions: derivedFunctions ?? Array(self.functions.values),
      themeSchema: themeSchema,
      instructions: instructions,
      metadata: metadata
    )
  }

  /// Creates a catalog with an `A2UIProtocolVersion` enum.
  public init(
    id: String,
    protocolVersion: A2UIProtocolVersion,
    components: [Component],
    functions: [any FunctionImplementation] = [],
    themeSchema: Schema? = nil,
    instructions: String? = nil,
    metadata: [String: JSONValue]? = nil
  ) {
    self.init(
      id: id,
      protocolVersion: protocolVersion.rawValue,
      components: components,
      functions: functions,
      themeSchema: themeSchema,
      instructions: instructions,
      metadata: metadata
    )
  }
}

extension CatalogProtocol {
  /// No instructions, for a conforming type that does not declare its own.
  public var instructions: String? { nil }

  /// No metadata, for a conforming type that does not declare its own.
  public var metadata: [String: JSONValue]? { nil }

  /// The protocol version of this catalog as an `A2UIProtocolVersion` enum, if recognized.
  public var a2uiProtocolVersion: A2UIProtocolVersion? {
    guard let protocolVersion else { return nil }
    return A2UIProtocolVersion(lenientRawValue: protocolVersion)
  }

  /// Whether this catalog conforms to A2UI Protocol v1.0 or later.
  public var isAtLeastV10: Bool {
    if let a2uiProtocolVersion {
      return a2uiProtocolVersion >= .v10
    }
    guard let protocolVersion else { return false }
    let cleanVersion =
      protocolVersion.hasPrefix("v") ? String(protocolVersion.dropFirst()) : protocolVersion
    return cleanVersion.compare("1.0", options: .numeric) != .orderedAscending
  }
}

extension Dictionary where Key == String, Value: CatalogProtocol {
  /// Filters catalogs to those compatible with `protocolVersion`.
  public func filterCompatible(with protocolVersion: A2UIProtocolVersion?) -> [String: Value] {
    guard let protocolVersion else { return self }
    return filter { _, catalog in
      guard let catalogVersion = catalog.a2uiProtocolVersion else { return true }
      return catalogVersion.isAtLeastV10 == protocolVersion.isAtLeastV10
    }
  }

  /// Resolves the default catalog ID when not explicitly provided.
  public func resolveDefaultCatalogID(
    explicitDefaultID: String?,
    protocolVersion: A2UIProtocolVersion?
  ) -> String? {
    if let explicitDefaultID {
      return explicitDefaultID
    }
    let allCatalogsAtLeastV10 = !isEmpty && values.allSatisfy(\.isAtLeastV10)
    let isAtLeastV10 = protocolVersion?.isAtLeastV10 ?? allCatalogsAtLeastV10
    if !isAtLeastV10, count == 1 {
      return keys.first
    }
    return nil
  }

  /// Resolves the effective protocol version based on catalogs and default catalog ID.
  public func resolveExplicitProtocolVersion(
    requestedVersion: A2UIProtocolVersion?,
    defaultCatalogID: String?
  ) -> A2UIProtocolVersion? {
    if let requestedVersion {
      return requestedVersion
    }
    if let defaultCatalogID,
      let defaultCatalog = self[defaultCatalogID],
      let catalogVersion = defaultCatalog.a2uiProtocolVersion
    {
      return catalogVersion
    }
    if !isEmpty && values.allSatisfy(\.isAtLeastV10) {
      return .v10
    }
    if count == 1, let onlyCatalogVersion = values.first?.a2uiProtocolVersion {
      return onlyCatalogVersion
    }
    return nil
  }
}

/// A catalog whose components are erased to their name and schema.
///
/// Its functions keep their implementations, so this is not the schema-only `CatalogApi` of the
/// core blueprint. Swift's ``Catalog`` is not generic over its function type, and nothing here
/// builds a catalog without implementations, so the Swift SDK has no `CatalogApi`.
public typealias AnyCatalog = Catalog<AnyComponentAPI>

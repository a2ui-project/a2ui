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
import OrderedCollections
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

  /// Optional Markdown design guidelines for this catalog, which agents add to the prompt
  /// alongside its components and functions.
  public var instructions: String?

  /// Optional JSON Schema dialect URI (`"$schema"`).
  public var schemaDialect: String?

  /// Optional JSON Schema canonical document identifier (`"$id"`).
  public var schemaID: String?

  /// Optional human-readable catalog title.
  public var title: String?

  /// Optional human-readable catalog description.
  public var description: String?

  package var declaredProtocolVersion: String?
  package var definitions: OrderedDictionary<String, JSONValue>
  package var authoredFunctionAPIs: [String: FunctionAPI]
  package var authoredThemeSchema: JSONValue?
  package var otherFields: OrderedDictionary<String, JSONValue>
  package var documentLayout: CatalogDocumentLayout
  package var hasExplicitIndexFunction: Bool

  /// Creates a catalog from arrays of components and functions.
  ///
  /// - Parameters:
  ///   - id: Unique catalog identifier.
  ///   - protocolVersion: Optional protocol version this catalog conforms to.
  ///   - components: Array of component definitions conforming to ``ComponentAPI``.
  ///   - functions: Array of function implementations (defaults to empty).
  ///   - themeSchema: Optional theme schema (defaults to nil).
  ///   - instructions: Optional Markdown design guidelines for agents (defaults to nil).
  public init(
    id: String,
    protocolVersion: String? = nil,
    components: [Component],
    functions: [any FunctionImplementation] = [],
    themeSchema: Schema? = nil,
    instructions: String? = nil
  ) {
    self.init(
      id: id,
      protocolVersion: protocolVersion,
      declaredProtocolVersion: protocolVersion,
      components: components,
      functions: functions,
      themeSchema: themeSchema,
      authoredThemeSchema: nil,
      instructions: instructions,
      schemaDialect: nil,
      schemaID: nil,
      title: nil,
      description: nil,
      definitions: [:],
      authoredFunctionAPIs: [:],
      otherFields: [:],
      documentLayout: CatalogDocumentLayout(),
      hasExplicitIndexFunction: functions.contains { $0.api.name == "@index" }
    )
  }

  package init(
    id: String,
    protocolVersion: String?,
    declaredProtocolVersion: String?,
    components: [Component],
    functions: [any FunctionImplementation],
    themeSchema: Schema?,
    authoredThemeSchema: JSONValue?,
    instructions: String?,
    schemaDialect: String?,
    schemaID: String?,
    title: String?,
    description: String?,
    definitions: OrderedDictionary<String, JSONValue>,
    authoredFunctionAPIs: [String: FunctionAPI] = [:],
    otherFields: OrderedDictionary<String, JSONValue>,
    documentLayout: CatalogDocumentLayout,
    hasExplicitIndexFunction: Bool
  ) {
    self.id = id
    self.protocolVersion = protocolVersion
    self.declaredProtocolVersion = declaredProtocolVersion
    self.instructions = instructions
    self.schemaDialect = schemaDialect
    self.schemaID = schemaID
    self.title = title
    self.description = description
    self.definitions = definitions
    self.authoredFunctionAPIs = authoredFunctionAPIs
    self.authoredThemeSchema = authoredThemeSchema
    self.otherFields = otherFields
    self.documentLayout = documentLayout
    self.hasExplicitIndexFunction = hasExplicitIndexFunction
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
    if self.isAtLeastV10 && self.functions["@index"] == nil {
      functionMap["@index"] = IndexFunction()
      self.functions = functionMap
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

  /// Serializes this catalog to its unbundled catalog definition JSON document.
  public func toJSON() -> JSONValue {
    CatalogJSONSerializer.serialize(self)
  }

  /// Emits this catalog as a single self-contained, bundled JSON Schema.
  public func validationSchema() -> JSONValue {
    CatalogValidationSchemaBuilder.build(self)
  }

  /// Erases this catalog's components to their name and schema.
  public func eraseToAnyCatalog() -> Catalog<AnyComponentAPI> {
    Catalog<AnyComponentAPI>(
      id: id,
      protocolVersion: protocolVersion,
      declaredProtocolVersion: declaredProtocolVersion,
      components: components.values.map {
        AnyComponentAPI(
          name: $0.name,
          schema: $0.schema,
          allowedParents: $0.allowedParents,
          allowedChildren: $0.allowedChildren,
          metadata: $0.metadata,
          authoredSchema: ($0 as? AnyComponentAPI)?.authoredSchema
        )
      },
      functions: Array(functions.values),
      themeSchema: themeSchema,
      authoredThemeSchema: authoredThemeSchema,
      instructions: instructions,
      schemaDialect: schemaDialect,
      schemaID: schemaID,
      title: title,
      description: description,
      definitions: definitions,
      authoredFunctionAPIs: authoredFunctionAPIs,
      otherFields: otherFields,
      documentLayout: documentLayout,
      hasExplicitIndexFunction: hasExplicitIndexFunction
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
  /// The derived catalog keeps this catalog's protocol version and theme schema. It does not
  /// keep this catalog's ``instructions``, which describe this catalog: instructions often name
  /// its ID and its components in their examples, so they would teach a model to write messages
  /// for the wrong catalog. `instructions` are the derived catalog's own.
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
    let nextComponents = derivedComponents ?? Array(self.components.values)
    let fallbackFunctions = Array(
      self.functions.filter { key, _ in
        key != "@index" || hasExplicitIndexFunction
      }.values
    )
    let nextFunctions = derivedFunctions ?? fallbackFunctions
    let nextDefs = prunedDefinitions(
      nextComponents: nextComponents,
      nextFunctions: nextFunctions,
      componentsChanged: components != nil,
      functionsChanged: functions != nil
    )
    let nextAuthoredFunctionAPIs: [String: FunctionAPI]
    if let functions {
      var updated: [String: FunctionAPI] = [:]
      for entry in functions {
        if case .keep(let name) = entry, let authored = authoredFunctionAPIs[name] {
          updated[name] = authored
        }
      }
      nextAuthoredFunctionAPIs = updated
    } else {
      nextAuthoredFunctionAPIs = authoredFunctionAPIs
    }
    let nextLayout = CatalogDocumentLayout(
      writesCatalogID: documentLayout.writesCatalogID,
      writesComponents: documentLayout.writesComponents,
      writesFunctions: documentLayout.writesFunctions,
      listsFunctions: isAtLeastV10 ? false : documentLayout.listsFunctions,
      writesDefs: documentLayout.writesDefs,
      themeInDefs: documentLayout.themeInDefs,
      writesComponentUnion: components != nil
        ? (documentLayout.writesComponentUnion || definitions["anyComponent"] != nil)
        : documentLayout.writesComponentUnion,
      writesFunctionUnion: functions != nil
        ? (definitions["anyFunction"] != nil ? true : documentLayout.writesFunctionUnion)
        : documentLayout.writesFunctionUnion,
      componentUnionDiscriminator: documentLayout.componentUnionDiscriminator,
      functionUnionDiscriminator: documentLayout.functionUnionDiscriminator,
      componentOrder: components != nil
        ? nextComponents.map(\.name)
        : documentLayout.componentOrder,
      functionOrder: functions != nil
        ? nextFunctions.map(\.api.name)
        : documentLayout.functionOrder
    )
    return Catalog(
      id: id,
      protocolVersion: protocolVersion,
      declaredProtocolVersion: declaredProtocolVersion,
      components: nextComponents,
      functions: nextFunctions,
      themeSchema: themeSchema,
      authoredThemeSchema: authoredThemeSchema,
      instructions: instructions,
      schemaDialect: schemaDialect,
      schemaID: nil,
      title: nil,
      description: nil,
      definitions: nextDefs,
      authoredFunctionAPIs: nextAuthoredFunctionAPIs,
      otherFields: otherFields,
      documentLayout: nextLayout,
      hasExplicitIndexFunction: nextFunctions.contains { $0.api.name == "@index" }
    )
  }

  private func prunedDefinitions(
    nextComponents: [Component],
    nextFunctions: [any FunctionImplementation],
    componentsChanged: Bool,
    functionsChanged: Bool
  ) -> OrderedDictionary<String, JSONValue> {
    guard !definitions.isEmpty else { return definitions }
    let before = referencedDefNames(
      components: Array(self.components.values),
      functions: Array(self.functions.values)
    )
    let after = referencedDefNames(
      components: nextComponents,
      functions: nextFunctions
    )
    var pruned: OrderedDictionary<String, JSONValue> = [:]
    for (key, value) in definitions {
      if componentsChanged && key == "anyComponent" { continue }
      if functionsChanged && key == "anyFunction" { continue }
      if !before.contains(key) || after.contains(key) {
        pruned[key] = value
      }
    }
    return pruned
  }

  private func referencedDefNames(
    components: [Component],
    functions: [any FunctionImplementation]
  ) -> Set<String> {
    var roots: [JSONValue] = []
    for comp in components {
      roots.append((comp as? AnyComponentAPI)?.authoredSchema ?? comp.schema.jsonValue)
    }
    for fn in functions {
      roots.append(fn.api.authoredDefinition ?? fn.api.schema.jsonValue)
    }
    if let theme = authoredThemeSchema ?? themeSchema?.jsonValue {
      roots.append(theme)
    }

    var referenced: Set<String> = []
    var pending = roots
    while let node = pending.popLast() {
      switch node {
      case .array(let items):
        pending.append(contentsOf: items)
      case .object(let obj):
        if let ref = (obj["$ref"] ?? obj["catalogDefRef"])?.stringValue {
          let fragment: String?
          if ref.hasPrefix("#/") {
            fragment = ref
          } else if let base = schemaID, ref.hasPrefix("\(base)#/") {
            fragment = String(ref.dropFirst(base.count))
          } else {
            fragment = nil
          }
          if let fragment, let name = CatalogJSONPointer.defName(from: fragment),
            referenced.insert(name).inserted,
            let target = definitions[name]
          {
            pending.append(target)
          }
        }
        pending.append(contentsOf: obj.values)
      default:
        break
      }
    }
    return referenced
  }

  /// Creates a catalog with an `A2UIProtocolVersion` enum.
  public init(
    id: String,
    protocolVersion: A2UIProtocolVersion,
    components: [Component],
    functions: [any FunctionImplementation] = [],
    themeSchema: Schema? = nil,
    instructions: String? = nil
  ) {
    self.init(
      id: id,
      protocolVersion: protocolVersion.rawValue,
      components: components,
      functions: functions,
      themeSchema: themeSchema,
      instructions: instructions
    )
  }
}

extension CatalogProtocol {
  /// No instructions, for a conforming type that does not declare its own.
  public var instructions: String? { nil }

  /// The protocol version of this catalog as an `A2UIProtocolVersion` enum, if recognized.
  public var a2uiProtocolVersion: A2UIProtocolVersion? {
    guard let protocolVersion else { return nil }
    return A2UIProtocolVersion(lenientRawValue: protocolVersion)
  }

  /// Whether this catalog conforms to A2UI Protocol v1.0 or later.
  public var isAtLeastV10: Bool {
    CatalogJSONParser.isAtLeastV10(protocolVersion)
  }
}

extension Catalog where Component == AnyComponentAPI {
  /// Parses a catalog definition JSON document into an ``AnyCatalog``.
  ///
  /// - Parameters:
  ///   - json: The catalog definition JSON document.
  ///   - id: Optional catalog ID overriding `"catalogId"` in the document.
  ///   - protocolVersion: Optional protocol version fallback or override string.
  ///   - functions: Live function implementations to bind by name onto matching declarations.
  ///   - themeSchema: Optional compiled theme schema override.
  /// - Throws: ``A2UICatalogError`` or ``A2UIValidationError`` when validation fails.
  public static func fromJSON(
    _ json: JSONValue,
    id: String? = nil,
    protocolVersion: String? = nil,
    functions: [any FunctionImplementation] = [],
    themeSchema: Schema? = nil
  ) throws -> AnyCatalog {
    try CatalogJSONParser.parse(
      json,
      id: id,
      protocolVersion: protocolVersion,
      functions: functions,
      themeSchema: themeSchema
    )
  }

  /// Parses a catalog definition JSON document into an ``AnyCatalog`` for an
  /// ``A2UIProtocolVersion``.
  public static func fromJSON(
    _ json: JSONValue,
    id: String? = nil,
    protocolVersion: A2UIProtocolVersion,
    functions: [any FunctionImplementation] = [],
    themeSchema: Schema? = nil
  ) throws -> AnyCatalog {
    try CatalogJSONParser.parse(
      json,
      id: id,
      protocolVersion: protocolVersion.rawValue,
      functions: functions,
      themeSchema: themeSchema
    )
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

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
  public var protocolVersion: String? {
    didSet {
      if protocolVersion != oldValue {
        declaredProtocolVersion = protocolVersion
      }
    }
  }

  /// Map of component name → component implementation conforming to ``ComponentAPI``.
  public var components: [String: Component] {
    didSet { invalidateDefRefIndexIfNeeded() }
  }

  /// Map of function name → ``FunctionImplementation``.
  public var functions: [String: any FunctionImplementation] {
    didSet {
      if !metadataStorage.authoredFunctionAPIs.isEmpty {
        authoredFunctionAPIs = [:]
      }
      invalidateDefRefIndexIfNeeded()
    }
  }

  /// Optional theme schema for this catalog.
  public var themeSchema: Schema? {
    didSet {
      if metadataStorage.authoredThemeSchema != nil {
        authoredThemeSchema = nil
      }
      invalidateDefRefIndexIfNeeded()
    }
  }

  package var metadataStorage: CatalogMetadataStorage

  /// Optional Markdown design guidelines for this catalog, which agents add to the prompt
  /// alongside its components and functions.
  public var instructions: String? {
    get { metadataStorage.instructions }
    set {
      ensureUniqueMetadataStorage()
      metadataStorage.instructions = newValue
    }
  }

  /// Optional JSON Schema dialect URI (`"$schema"`).
  public var schemaDialect: String? {
    get { metadataStorage.schemaDialect }
    set {
      ensureUniqueMetadataStorage()
      metadataStorage.schemaDialect = newValue
    }
  }

  /// Optional JSON Schema canonical document identifier (`"$id"`).
  public var schemaID: String? {
    get { metadataStorage.schemaID }
    set {
      ensureUniqueMetadataStorage()
      metadataStorage.schemaID = newValue
    }
  }

  /// Optional human-readable catalog title.
  public var title: String? {
    get { metadataStorage.title }
    set {
      ensureUniqueMetadataStorage()
      metadataStorage.title = newValue
    }
  }

  /// Optional human-readable catalog description.
  public var description: String? {
    get { metadataStorage.description }
    set {
      ensureUniqueMetadataStorage()
      metadataStorage.description = newValue
    }
  }

  package var declaredProtocolVersion: String? {
    get { metadataStorage.declaredProtocolVersion }
    set {
      ensureUniqueMetadataStorage()
      metadataStorage.declaredProtocolVersion = newValue
    }
  }

  package var definitions: OrderedDictionary<String, JSONValue> {
    get { metadataStorage.definitions }
    set {
      ensureUniqueMetadataStorage()
      metadataStorage.definitions = newValue
      metadataStorage.defRefIndex = nil
    }
  }

  package var authoredFunctionAPIs: [String: FunctionAPI] {
    get { metadataStorage.authoredFunctionAPIs }
    set {
      ensureUniqueMetadataStorage()
      metadataStorage.authoredFunctionAPIs = newValue
    }
  }

  package var authoredThemeSchema: JSONValue? {
    get { metadataStorage.authoredThemeSchema }
    set {
      ensureUniqueMetadataStorage()
      metadataStorage.authoredThemeSchema = newValue
    }
  }

  package var otherFields: OrderedDictionary<String, JSONValue> {
    get { metadataStorage.otherFields }
    set {
      ensureUniqueMetadataStorage()
      metadataStorage.otherFields = newValue
    }
  }

  package var documentLayout: CatalogDocumentLayout {
    get { metadataStorage.documentLayout }
    set {
      ensureUniqueMetadataStorage()
      metadataStorage.documentLayout = newValue
    }
  }

  package var hasExplicitIndexFunction: Bool {
    get { metadataStorage.hasExplicitIndexFunction }
    set {
      ensureUniqueMetadataStorage()
      metadataStorage.hasExplicitIndexFunction = newValue
    }
  }

  private mutating func ensureUniqueMetadataStorage() {
    if !isKnownUniquelyReferenced(&metadataStorage)
      || metadataStorage === CatalogMetadataStorage.empty
    {
      metadataStorage = metadataStorage.copy()
    }
  }

  private mutating func invalidateDefRefIndexIfNeeded() {
    guard metadataStorage.defRefIndex != nil else { return }
    ensureUniqueMetadataStorage()
    metadataStorage.defRefIndex = nil
  }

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
    let hasExplicitIndex =
      !CatalogJSONParser.isAtLeastV10(protocolVersion)
      && functions.contains { $0.api.name == "@index" }
    let storage: CatalogMetadataStorage
    if instructions == nil && protocolVersion == nil && !hasExplicitIndex {
      storage = .empty
    } else {
      storage = CatalogMetadataStorage(
        instructions: instructions,
        declaredProtocolVersion: protocolVersion,
        hasExplicitIndexFunction: hasExplicitIndex
      )
    }
    var functionMap = Dictionary(
      functions.map { ($0.api.name, $0) },
      uniquingKeysWith: { _, last in last }
    )
    if CatalogJSONParser.isAtLeastV10(protocolVersion) && functionMap["@index"] == nil {
      functionMap["@index"] = IndexFunction()
    }
    self.init(
      id: id,
      protocolVersion: protocolVersion,
      componentsMap: Dictionary(
        components.map { ($0.name, $0) },
        uniquingKeysWith: { _, last in last }
      ),
      functionsMap: functionMap,
      themeSchema: themeSchema,
      metadataStorage: storage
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
    hasExplicitIndexFunction: Bool,
    defRefIndex: CatalogMetadataStorage.DefRefIndex? = nil
  ) {
    var functionMap = Dictionary(
      functions.map { ($0.api.name, $0) },
      uniquingKeysWith: { _, last in last }
    )
    if CatalogJSONParser.isAtLeastV10(protocolVersion) && functionMap["@index"] == nil {
      functionMap["@index"] = IndexFunction()
    }
    let storage = CatalogMetadataStorage(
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
    self.init(
      id: id,
      protocolVersion: protocolVersion,
      componentsMap: Dictionary(
        components.map { ($0.name, $0) },
        uniquingKeysWith: { _, last in last }
      ),
      functionsMap: functionMap,
      themeSchema: themeSchema,
      metadataStorage: storage
    )
  }

  package init(
    id: String,
    protocolVersion: String?,
    componentsMap: [String: Component],
    functionsMap: [String: any FunctionImplementation],
    themeSchema: Schema?,
    metadataStorage: CatalogMetadataStorage
  ) {
    self.id = id
    self.protocolVersion = protocolVersion
    self.components = componentsMap
    self.functions = functionsMap
    self.themeSchema = themeSchema
    self.metadataStorage = metadataStorage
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

  /// Returns a copy of this catalog reusing its components and metadata storage while swapping
  /// in `functions` (injecting `@index` automatically for v1.0+ catalogs).
  package func withRuntimeFunctions(
    _ functions: [any FunctionImplementation]
  ) -> Catalog<Component> {
    var functionMap = Dictionary(
      functions.map { ($0.api.name, $0) },
      uniquingKeysWith: { _, last in last }
    )
    if isAtLeastV10 && functionMap["@index"] == nil {
      functionMap["@index"] = IndexFunction()
    }
    let storage: CatalogMetadataStorage
    if metadataStorage.authoredFunctionAPIs.isEmpty && metadataStorage.defRefIndex != nil {
      let copied = metadataStorage.copy()
      copied.defRefIndex = nil
      storage = copied
    } else {
      storage = metadataStorage
    }
    return Catalog(
      id: id,
      protocolVersion: protocolVersion,
      componentsMap: components,
      functionsMap: functionMap,
      themeSchema: themeSchema,
      metadataStorage: storage
    )
  }

  /// Erases this catalog's components to their name and schema.
  public func eraseToAnyCatalog() -> Catalog<AnyComponentAPI> {
    let erasedComponents = components.mapValues { comp -> AnyComponentAPI in
      if let alreadyErased = comp as? AnyComponentAPI {
        return alreadyErased
      }
      return AnyComponentAPI(
        name: comp.name,
        schema: comp.schema,
        allowedParents: comp.allowedParents,
        allowedChildren: comp.allowedChildren,
        metadata: comp.metadata
      )
    }
    return Catalog<AnyComponentAPI>(
      id: id,
      protocolVersion: protocolVersion,
      componentsMap: erasedComponents,
      functionsMap: functions,
      themeSchema: themeSchema,
      metadataStorage: metadataStorage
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
    if components == nil && functions == nil {
      let nextStorage = metadataStorage.copy()
      nextStorage.instructions = instructions
      nextStorage.schemaID = nil
      nextStorage.title = nil
      nextStorage.description = nil
      if isAtLeastV10 {
        nextStorage.documentLayout.listsFunctions = false
        nextStorage.hasExplicitIndexFunction = false
      }
      return Catalog(
        id: id,
        protocolVersion: protocolVersion,
        componentsMap: self.components,
        functionsMap: self.functions,
        themeSchema: themeSchema,
        metadataStorage: nextStorage
      )
    }

    var nextComponentsMap = self.components
    var nextComponentOrder = documentLayout.componentOrder
    if let components {
      nextComponentsMap = [:]
      nextComponentsMap.reserveCapacity(components.count)
      nextComponentOrder = []
      nextComponentOrder.reserveCapacity(components.count)
      for entry in components {
        let component: Component
        switch entry {
        case .keep(let name):
          guard let existing = self.components[name] else {
            throw A2UICatalogError("Catalog \"\(self.id)\" has no component \"\(name)\".")
          }
          component = existing
        case .add(let added):
          component = added
        }
        nextComponentsMap[component.name] = component
        nextComponentOrder.append(component.name)
      }
    }

    var nextFunctionsMap = self.functions
    var nextFunctionOrder = documentLayout.functionOrder
    var nextHasExplicitIndexFunction = isAtLeastV10 ? false : hasExplicitIndexFunction
    let nextAuthoredFunctionAPIs: [String: FunctionAPI]
    if let functions {
      nextFunctionsMap = [:]
      nextFunctionsMap.reserveCapacity(functions.count + (isAtLeastV10 ? 1 : 0))
      nextFunctionOrder = []
      nextFunctionOrder.reserveCapacity(functions.count)
      var updatedAuthoredAPIs: [String: FunctionAPI] = [:]
      var explicitIndex = false
      for entry in functions {
        let function: any FunctionImplementation
        switch entry {
        case .keep(let name):
          guard let existing = self.functions[name] else {
            throw A2UICatalogError("Catalog \"\(self.id)\" has no function \"\(name)\".")
          }
          function = existing
          if let authored = authoredFunctionAPIs[name] {
            updatedAuthoredAPIs[name] = authored
          }
        case .add(let added):
          function = added
          updatedAuthoredAPIs[added.api.name] = nil
        }
        let fnName = function.api.name
        if !isAtLeastV10, fnName == "@index" { explicitIndex = true }
        nextFunctionsMap[fnName] = function
        nextFunctionOrder.append(fnName)
      }
      if isAtLeastV10 && nextFunctionsMap["@index"] == nil {
        nextFunctionsMap["@index"] = IndexFunction()
      }
      nextHasExplicitIndexFunction = explicitIndex
      nextAuthoredFunctionAPIs = updatedAuthoredAPIs
    } else {
      nextAuthoredFunctionAPIs = authoredFunctionAPIs
    }

    let (nextDefs, nextDefRefIndex) = deriveDefinitions(
      components: components,
      nextComponentsMap: nextComponentsMap,
      functions: functions,
      nextFunctionsMap: nextFunctionsMap
    )

    let currentLayout = documentLayout
    let nextLayout = CatalogDocumentLayout(
      writesCatalogID: currentLayout.writesCatalogID,
      writesComponents: currentLayout.writesComponents,
      writesFunctions: currentLayout.writesFunctions,
      listsFunctions: isAtLeastV10 ? false : currentLayout.listsFunctions,
      writesDefs: currentLayout.writesDefs,
      themeInDefs: currentLayout.themeInDefs,
      writesComponentUnion: components != nil
        ? (currentLayout.writesComponentUnion || definitions["anyComponent"] != nil)
        : currentLayout.writesComponentUnion,
      writesFunctionUnion: functions != nil
        ? (definitions["anyFunction"] != nil ? true : currentLayout.writesFunctionUnion)
        : currentLayout.writesFunctionUnion,
      componentUnionDiscriminator: currentLayout.componentUnionDiscriminator,
      functionUnionDiscriminator: currentLayout.functionUnionDiscriminator,
      componentOrder: nextComponentOrder,
      functionOrder: nextFunctionOrder
    )
    let nextStorage = CatalogMetadataStorage(
      instructions: instructions,
      schemaDialect: schemaDialect,
      schemaID: nil,
      title: nil,
      description: nil,
      declaredProtocolVersion: declaredProtocolVersion,
      definitions: nextDefs,
      authoredFunctionAPIs: nextAuthoredFunctionAPIs,
      authoredThemeSchema: authoredThemeSchema,
      otherFields: otherFields,
      documentLayout: nextLayout,
      hasExplicitIndexFunction: nextHasExplicitIndexFunction,
      defRefIndex: nextDefRefIndex
    )
    return Catalog(
      id: id,
      protocolVersion: protocolVersion,
      componentsMap: nextComponentsMap,
      functionsMap: nextFunctionsMap,
      themeSchema: themeSchema,
      metadataStorage: nextStorage
    )
  }

  package static func buildDefRefIndex(
    components: [String: JSONValue],
    functions: [String: JSONValue],
    theme: JSONValue?,
    definitions: OrderedDictionary<String, JSONValue>,
    schemaID: String?
  ) -> CatalogMetadataStorage.DefRefIndex? {
    guard !definitions.isEmpty else { return nil }
    var byComponent: [String: Set<String>] = [:]
    byComponent.reserveCapacity(components.count)
    for (name, root) in components {
      byComponent[name] = directDefNames(in: root, schemaID: schemaID, validDefKeys: definitions)
    }

    var byFunction: [String: Set<String>] = [:]
    byFunction.reserveCapacity(functions.count)
    for (name, root) in functions {
      byFunction[name] = directDefNames(in: root, schemaID: schemaID, validDefKeys: definitions)
    }

    let byTheme =
      theme.map { directDefNames(in: $0, schemaID: schemaID, validDefKeys: definitions) } ?? []

    var byDef: [String: Set<String>] = [:]
    byDef.reserveCapacity(definitions.count)
    for (name, defRoot) in definitions {
      byDef[name] = directDefNames(in: defRoot, schemaID: schemaID, validDefKeys: definitions)
    }

    let allReferenced = expandReferencedDefs(
      byComponent: byComponent,
      byFunction: byFunction,
      byTheme: byTheme,
      byDef: byDef
    )
    return CatalogMetadataStorage.DefRefIndex(
      byComponent: byComponent,
      byFunction: byFunction,
      byTheme: byTheme,
      byDef: byDef,
      allReferenced: allReferenced
    )
  }

  private func buildCurrentDefRefIndex() -> CatalogMetadataStorage.DefRefIndex {
    var compJSONs: [String: JSONValue] = [:]
    compJSONs.reserveCapacity(components.count)
    for (name, comp) in components {
      compJSONs[name] = (comp as? AnyComponentAPI)?.authoredSchema ?? comp.schema.jsonValue
    }
    var fnJSONs: [String: JSONValue] = [:]
    fnJSONs.reserveCapacity(functions.count)
    for (name, fn) in functions {
      let api = authoredFunctionAPIs[name] ?? fn.api
      fnJSONs[name] = api.authoredDefinition ?? api.schema.jsonValue
    }
    let themeJSON = authoredThemeSchema ?? themeSchema?.jsonValue
    if let built = Self.buildDefRefIndex(
      components: compJSONs,
      functions: fnJSONs,
      theme: themeJSON,
      definitions: definitions,
      schemaID: schemaID
    ) {
      return built
    }
    return CatalogMetadataStorage.DefRefIndex(
      byComponent: [:],
      byFunction: [:],
      byTheme: [],
      byDef: [:],
      allReferenced: []
    )
  }

  private func deriveDefinitions(
    components: [DerivedCatalogEntry<Component>]?,
    nextComponentsMap: [String: Component],
    functions: [DerivedCatalogEntry<any FunctionImplementation>]?,
    nextFunctionsMap: [String: any FunctionImplementation]
  ) -> (OrderedDictionary<String, JSONValue>, CatalogMetadataStorage.DefRefIndex?) {
    guard !definitions.isEmpty else { return (definitions, nil) }
    let baseIndex = metadataStorage.defRefIndex ?? buildCurrentDefRefIndex()
    let before = baseIndex.allReferenced

    let nextByComponent: [String: Set<String>]
    if let components {
      var map: [String: Set<String>] = [:]
      map.reserveCapacity(nextComponentsMap.count)
      for entry in components {
        switch entry {
        case .keep(let name):
          map[name] = baseIndex.byComponent[name] ?? []
        case .add(let added):
          let root = (added as? AnyComponentAPI)?.authoredSchema ?? added.schema.jsonValue
          map[added.name] = Self.directDefNames(
            in: root,
            schemaID: schemaID,
            validDefKeys: definitions
          )
        }
      }
      nextByComponent = map
    } else {
      nextByComponent = baseIndex.byComponent
    }

    let nextByFunction: [String: Set<String>]
    if let functions {
      var map: [String: Set<String>] = [:]
      map.reserveCapacity(nextFunctionsMap.count)
      for entry in functions {
        switch entry {
        case .keep(let name):
          map[name] = baseIndex.byFunction[name] ?? []
        case .add(let added):
          let root = added.api.authoredDefinition ?? added.api.schema.jsonValue
          map[added.api.name] = Self.directDefNames(
            in: root,
            schemaID: schemaID,
            validDefKeys: definitions
          )
        }
      }
      nextByFunction = map
    } else {
      nextByFunction = baseIndex.byFunction
    }

    let componentsChanged = components != nil
    let functionsChanged = functions != nil
    var extraSeeds: Set<String> = []
    if !otherFields.isEmpty {
      extraSeeds.formUnion(
        Self.directDefNames(
          in: .object(otherFields),
          schemaID: schemaID,
          validDefKeys: definitions
        )
      )
    }
    for key in definitions.keys where !before.contains(key) {
      if componentsChanged && key == "anyComponent" { continue }
      if functionsChanged && key == "anyFunction" { continue }
      extraSeeds.insert(key)
    }

    let after = Self.expandReferencedDefs(
      byComponent: nextByComponent,
      byFunction: nextByFunction,
      byTheme: baseIndex.byTheme,
      byDef: baseIndex.byDef,
      extraSeeds: extraSeeds
    )

    var pruned: OrderedDictionary<String, JSONValue> = [:]
    for (key, value) in definitions {
      if componentsChanged && key == "anyComponent" { continue }
      if functionsChanged && key == "anyFunction" { continue }
      if !before.contains(key) || after.contains(key) {
        pruned[key] = value
      }
    }
    guard !pruned.isEmpty else { return (pruned, nil) }

    var nextByDef: [String: Set<String>] = [:]
    nextByDef.reserveCapacity(pruned.count)
    for key in pruned.keys {
      if let refs = baseIndex.byDef[key] {
        nextByDef[key] = refs
      }
    }
    let nextReferenced =
      extraSeeds.isEmpty
      ? after
      : Self.expandReferencedDefs(
        byComponent: nextByComponent,
        byFunction: nextByFunction,
        byTheme: baseIndex.byTheme,
        byDef: nextByDef
      )
    let nextIndex = CatalogMetadataStorage.DefRefIndex(
      byComponent: nextByComponent,
      byFunction: nextByFunction,
      byTheme: baseIndex.byTheme,
      byDef: nextByDef,
      allReferenced: nextReferenced
    )
    return (pruned, nextIndex)
  }

  private static func expandReferencedDefs(
    byComponent: [String: Set<String>],
    byFunction: [String: Set<String>],
    byTheme: Set<String>,
    byDef: [String: Set<String>],
    extraSeeds: Set<String> = []
  ) -> Set<String> {
    var referenced = byTheme
    referenced.formUnion(extraSeeds)
    for refs in byComponent.values {
      referenced.formUnion(refs)
    }
    for refs in byFunction.values {
      referenced.formUnion(refs)
    }
    var pending = Array(referenced)
    while let name = pending.popLast() {
      guard let nested = byDef[name] else { continue }
      for targetName in nested where referenced.insert(targetName).inserted {
        pending.append(targetName)
      }
    }
    return referenced
  }

  private static func directDefNames(
    in root: JSONValue,
    schemaID: String?,
    validDefKeys: OrderedDictionary<String, JSONValue>
  ) -> Set<String> {
    var referenced: Set<String> = []
    var pending: [JSONValue] = [root]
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
            validDefKeys[name] != nil
          {
            referenced.insert(name)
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

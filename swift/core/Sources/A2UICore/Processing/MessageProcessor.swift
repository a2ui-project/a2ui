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
import Foundation
import JSONSchema
import OrderedCollections
import OrderedJSON

/// The central controller for processing server-to-client messages,
/// maintaining active surface models, validating protocol updates,
/// and dispatching client-side actions and errors.
@MainActor
public final class MessageProcessor: ObservableObject {
  /// The surface group model owning all active surfaces.
  public let surfaceGroupModel: SurfaceGroupModel

  /// Listener for outbound messages destined to the agent.
  ///
  /// While it is set, each v1.0 surface sends calls to functions the renderer does not implement
  /// to the agent with `callAgentFunction` (see ``SurfaceViewModel/agentFunctionCaller``).
  /// Without it there is no way to reach the agent, so such calls keep failing locally.
  public var outboundListener: (@Sendable (RendererToAgentMessage) -> Void)? {
    didSet {
      for surface in surfaceGroupModel.surfacesMap.values {
        installAgentFunctionCaller(on: surface)
      }
    }
  }

  /// The maximum time, in seconds, that a surface waits for the agent to answer a function call
  /// that it routes to the agent. Defaults to 30 seconds.
  public var agentFunctionTimeoutSeconds: TimeInterval = 30.0

  /// The validation configuration controlling strictness.
  ///
  /// A processing call that passes its own `validationConfig` uses that one instead, for that
  /// call only.
  public let validationConfig: ValidationConfig

  /// The catalogs the processor holds, in priority order: the ones it was created with, then the
  /// ones ``addCatalog(_:)`` added.
  ///
  /// The array is a copy, so changing it does not change the processor.
  public var catalogs: [AnyCatalog] { registeredCatalogs }

  private struct ValidatorCacheKey: Hashable {
    let catalogID: String
    let config: ValidationConfig
  }

  let rpcHandler: RPCHandler
  private var registeredCatalogs: [AnyCatalog]
  private var catalogsByID: [String: AnyCatalog]
  private weak var actionHandler: (any ActionHandling)?
  private let actionForwarder = ProcessorActionForwarder()
  private let errorMapper = MessageErrorMapper()
  private let adapterFactory: VersionAdapterFactory
  private var activeRPCTasks: [String: Task<Void, Never>] = [:]
  private var payloadValidators: [ValidatorCacheKey: PayloadValidator] = [:]
  /// What the last graph check of each surface found, by surface id.
  private var graphBounds: [String: ComponentGraphBound] = [:]

  /// Creates a new message processor with an array of catalogs.
  ///
  /// - Parameters:
  ///   - catalogs: The catalogs available to surfaces managed by this processor.
  ///   - actionHandler: An optional handler for client-side actions and errors.
  ///   - validationConfig: The validation configuration controlling strictness.
  ///     Defaults to `.relaxed` for streaming updates.
  ///   - adapterFactory: Optional version adapter factory. Defaults to `.shared`.
  public init(
    catalogs: [any CatalogProtocol],
    actionHandler: (any ActionHandling)? = nil,
    validationConfig: ValidationConfig = .relaxed,
    adapterFactory: VersionAdapterFactory = .shared
  ) {
    let anyCatalogs = catalogs.map { $0.eraseToAnyCatalog() }
    var uniqueCatalogs: [AnyCatalog] = []
    var indexByID: [String: Int] = [:]
    var catalogMap: [String: AnyCatalog] = [:]
    for cat in anyCatalogs {
      if let existingIndex = indexByID[cat.id] {
        uniqueCatalogs[existingIndex] = cat
      } else {
        indexByID[cat.id] = uniqueCatalogs.count
        uniqueCatalogs.append(cat)
      }
      catalogMap[cat.id] = cat
    }
    self.registeredCatalogs = uniqueCatalogs
    self.catalogsByID = catalogMap
    self.validationConfig = validationConfig
    self.actionHandler = actionHandler
    self.surfaceGroupModel = SurfaceGroupModel()
    self.rpcHandler = RPCHandler()
    self.adapterFactory = adapterFactory
    self.actionForwarder.processor = self
  }

  /// Creates a new message processor with a single catalog.
  ///
  /// - Parameters:
  ///   - catalog: The catalog available to surfaces managed by this processor.
  ///   - actionHandler: An optional handler for client-side actions and errors.
  ///   - validationConfig: The validation configuration controlling strictness.
  ///     Defaults to `.relaxed` for streaming updates.
  public convenience init(
    catalog: any CatalogProtocol,
    actionHandler: (any ActionHandling)? = nil,
    validationConfig: ValidationConfig = .relaxed
  ) {
    self.init(catalogs: [catalog], actionHandler: actionHandler, validationConfig: validationConfig)
  }

  /// Adds a catalog to the ones this processor holds.
  ///
  /// Existing active surfaces whose protocol version is compatible with the added catalog,
  /// future `createSurface` messages, renderer function calls, and
  /// `getRendererCapabilities(options:)` see the catalog from this call on.
  ///
  /// - Note: SwiftUI hosts render components from the `CatalogRegistry` passed to `Surface`,
  ///   so callers that add a catalog at runtime should also register matching view builders
  ///   in that registry.
  ///
  /// - Parameter catalog: The catalog to add.
  /// - Throws: `A2UICatalogError` if the processor already holds a catalog with the same ID.
  public func addCatalog(_ catalog: any CatalogProtocol) throws {
    let anyCatalog = catalog.eraseToAnyCatalog()
    guard catalogsByID[anyCatalog.id] == nil else {
      throw A2UICatalogError("Catalog already registered: \(anyCatalog.id)")
    }
    registeredCatalogs.append(anyCatalog)
    catalogsByID[anyCatalog.id] = anyCatalog
    for surface in surfaceGroupModel.surfacesMap.values {
      if isCatalogCompatible(anyCatalog, with: surface.protocolVersion) {
        surface.addCatalog(anyCatalog)
      }
    }
  }

  /// Returns the aggregated data model for active surfaces with `sendDataModel` enabled.
  ///
  /// - If `version` is provided, returns data models only for surfaces compatible with that
  ///   protocol version.
  /// - If `version` is omitted (`nil`), automatically derives the protocol version from the active
  ///   surfaces with `sendDataModel` enabled, or throws `A2UIValidationError` if active surfaces
  ///   have conflicting protocol versions.
  ///
  /// - Parameter version: Optional target protocol version to filter surfaces.
  /// - Returns: A `JSONValue` containing `"version"` and `"surfaces"`, or `nil` if no matching
  ///   surfaces have `sendDataModel` enabled.
  public func getRendererDataModel(
    version: A2UIProtocolVersion? = nil
  ) throws -> JSONValue? {
    let enabledEntries = surfaceGroupModel.surfacesMap
      .filter { $0.value.sendDataModel }
      .sorted { $0.key < $1.key }
    guard !enabledEntries.isEmpty else { return nil }

    if let version {
      var surfacesDict: OrderedDictionary<String, JSONValue> = [:]
      for (surfaceID, vm) in enabledEntries {
        let catalogCompatible: Bool
        if let defaultCatalogID = vm.defaultCatalogID,
          let defaultCatalog = vm.catalogs[defaultCatalogID]
        {
          catalogCompatible = isCatalogCompatible(defaultCatalog, with: version)
        } else {
          catalogCompatible = true
        }
        if areVersionsCompatible(vm.protocolVersion, version), catalogCompatible {
          surfacesDict[surfaceID] = vm.dataModel.data
        }
      }
      guard !surfacesDict.isEmpty else { return nil }
      return .object([
        "version": .string(version.rawValue),
        "surfaces": .object(surfacesDict),
      ])
    }

    let versionsSet = Set(enabledEntries.map(\.value.protocolVersion))
    if versionsSet.count > 1 {
      let sortedVersions = versionsSet.map(\.rawValue).sorted().joined(separator: ", ")
      throw A2UIValidationError(
        "Multiple protocol versions detected among active surfaces: \(sortedVersions). "
          + "Specify a target protocol version in getRendererDataModel(version:)."
      )
    }

    let inferredVersion = enabledEntries.first?.value.protocolVersion ?? .v10
    var surfacesDict: OrderedDictionary<String, JSONValue> = [:]
    for (surfaceID, vm) in enabledEntries {
      surfacesDict[surfaceID] = vm.dataModel.data
    }
    return .object([
      "version": .string(inferredVersion.rawValue),
      "surfaces": .object(surfacesDict),
    ])
  }

  /// Returns the data model for a specific surface ID, if it exists.
  public func getRendererDataModel(surfaceID: String) -> JSONValue? {
    surfaceGroupModel[surfaceID]?.dataModel.data
  }

  // MARK: - Capabilities Generation

  /// Options for generating renderer capabilities.
  public struct CapabilitiesOptions: Sendable {
    /// Protocol versions to generate capabilities for. Must contain at least one version.
    public var versions: [A2UIProtocolVersion]

    /// If true, full definitions of all catalogs will be included as inline catalogs.
    public var includeInlineCatalogs: Bool

    /// Optional JSON Schema `$ref` used as the base envelope for inline component schemas
    /// before v1.0. Defaults to `common_types.json#/$defs/ComponentCommon`.
    ///
    /// v1.0 inline catalogs ignore it: v1.0 composes `ComponentCommon` in the message envelope,
    /// so catalog components must not wrap it again.
    public var componentEnvelopeRef: String?

    /// Creates a capabilities option instance with explicit protocol versions.
    ///
    /// - Parameters:
    ///   - versions: Protocol versions to generate capabilities for (must not be empty).
    ///   - includeInlineCatalogs: Whether to include inline catalog definitions.
    ///   - componentEnvelopeRef: Optional JSON Schema `$ref` for component envelopes before
    ///     v1.0.
    public init(
      versions: [A2UIProtocolVersion],
      includeInlineCatalogs: Bool = false,
      componentEnvelopeRef: String? = nil
    ) {
      self.versions = versions
      self.includeInlineCatalogs = includeInlineCatalogs
      self.componentEnvelopeRef = componentEnvelopeRef
    }

    /// Creates a capabilities option instance with a single `A2UIProtocolVersion`.
    ///
    /// - Parameters:
    ///   - protocolVersion: The `A2UIProtocolVersion` enum case.
    ///   - includeInlineCatalogs: Whether to include inline catalog definitions.
    ///   - componentEnvelopeRef: Optional JSON Schema `$ref` for component envelopes before
    ///     v1.0.
    public init(
      protocolVersion: A2UIProtocolVersion,
      includeInlineCatalogs: Bool = false,
      componentEnvelopeRef: String? = nil
    ) {
      self.versions = [protocolVersion]
      self.includeInlineCatalogs = includeInlineCatalogs
      self.componentEnvelopeRef = componentEnvelopeRef
    }
  }

  /// Generates the `a2uiRendererCapabilities` / `a2uiClientCapabilities` object for all
  /// registered catalogs across the requested protocol versions.
  ///
  /// - Parameter options: Configuration options for capability generation.
  /// - Returns: A `JSONValue` representing the capabilities structure keyed by protocol version.
  /// - Throws: `A2UIValidationError` if `options.versions` is empty, or ``A2UICatalogError``
  ///   if a v1.0 inline catalog has a function that sets `requiresUserActivation` to `true`
  ///   while `allowedCallers` is not `.rendererOnly`.
  public func getRendererCapabilities(
    options: CapabilitiesOptions
  ) throws -> JSONValue {
    guard !options.versions.isEmpty else {
      throw A2UIValidationError(
        "At least one protocol version must be provided in CapabilitiesOptions "
          + "to generate renderer capabilities."
      )
    }

    var result: OrderedDictionary<String, JSONValue> = [:]
    for version in options.versions {
      let compatibleCatalogs = registeredCatalogs.filter {
        isCatalogCompatible($0, with: version)
      }
      let supportedCatalogIDs = compatibleCatalogs.map(\.id).sorted()
      var versionCaps: OrderedDictionary<String, JSONValue> = [
        "supportedCatalogIds": .array(supportedCatalogIDs.map { .string($0) })
      ]

      if options.includeInlineCatalogs {
        if version.isAtLeastV10 {
          // The v1.0 `catalog_definition.json` rejects a function that requires user
          // activation unless only the renderer may call it, and enforces the root
          // `metadata` envelope shape, so don't advertise an invalid inline catalog.
          for catalog in compatibleCatalogs {
            try catalog.validateFunctionCallerConstraints()
            if let metadata = catalog.metadata {
              do {
                _ = try MetadataValidator.validate(metadata)
              } catch let error as A2UIValidationError {
                throw A2UICatalogError(error.message, details: error.details)
              }
            }
          }
        }
        let inlineCatalogs = compatibleCatalogs.map {
          generateInlineCatalog($0, for: version, options: options)
        }
        versionCaps["inlineCatalogs"] = .array(inlineCatalogs)
      }

      result[version.rawValue] = .object(versionCaps)
    }

    return .object(result)
  }

  private func generateInlineCatalog(
    _ catalog: AnyCatalog,
    for version: A2UIProtocolVersion,
    options: CapabilitiesOptions
  ) -> JSONValue {
    let envelopeRef =
      options.componentEnvelopeRef ?? "common_types.json#/$defs/ComponentCommon"
    let componentsDictionary = generateInlineComponents(
      catalog,
      version: version,
      envelopeRef: envelopeRef
    )

    var catalogDictionary: OrderedDictionary<String, JSONValue> = [:]
    if version.isAtLeastV10 {
      let semver =
        version.rawValue.hasPrefix("v")
        ? String(version.rawValue.dropFirst())
        : version.rawValue
      catalogDictionary["protocolVersion"] = .string(semver)
    }
    catalogDictionary["catalogId"] = .string(catalog.id)
    // Only v1.0 `catalog_definition.json` defines `instructions` and root `metadata`.
    if version.isAtLeastV10, let instructions = catalog.instructions {
      catalogDictionary["instructions"] = .string(instructions)
    }
    if version.isAtLeastV10, let metadata = catalog.metadata {
      var orderedMetadata: OrderedDictionary<String, JSONValue> = [:]
      for key in metadata.keys.sorted() {
        orderedMetadata[key] = metadata[key]
      }
      catalogDictionary["metadata"] = .object(orderedMetadata)
    }
    if !componentsDictionary.isEmpty {
      catalogDictionary["components"] = .object(componentsDictionary)
    }

    let functionsDictionary =
      version.isAtLeastV10 && !catalog.functions.isEmpty
      ? generateV10InlineFunctions(catalog)
      : [:]
    if !functionsDictionary.isEmpty {
      catalogDictionary["functions"] = .object(functionsDictionary)
    } else if !version.isAtLeastV10, !catalog.functions.isEmpty {
      catalogDictionary["functions"] = .array(generateV09InlineFunctions(catalog))
    }

    if !version.isAtLeastV10, let themeSchema = catalog.themeSchema {
      let schemaJSON = schemaToJSONValue(themeSchema) ?? .object([:])
      let processedTheme = processRefs(schemaJSON)
      catalogDictionary["theme"] = processedTheme["properties"] ?? processedTheme
    }

    if version.isAtLeastV10 {
      // `catalog_definition.json` requires `$defs` to hold both unions, even for a catalog with
      // no components or no functions.
      catalogDictionary["$defs"] = .object([
        "anyComponent": inlineCatalogUnion(
          of: componentsDictionary.keys,
          in: "components",
          discriminator: "component"
        ),
        "anyFunction": inlineCatalogUnion(of: functionsDictionary.keys, in: "functions"),
      ])
    }

    return .object(catalogDictionary)
  }

  /// A `oneOf` of references to `#/<section>/<name>` for each name, or `{"not": {}}` when there
  /// are none, since JSON Schema requires `oneOf` to be non-empty.
  private func inlineCatalogUnion(
    of names: some Collection<String>,
    in section: String,
    discriminator: String? = nil
  ) -> JSONValue {
    guard !names.isEmpty else { return .object(["not": .object([:])]) }
    let refs: [JSONValue] = names.map { name in
      let token = name.replacingOccurrences(of: "~", with: "~0")
        .replacingOccurrences(of: "/", with: "~1")
      return .object(["$ref": .string("#/\(section)/\(token)")])
    }
    var union: OrderedDictionary<String, JSONValue> = ["oneOf": .array(refs)]
    if let discriminator {
      union["discriminator"] = .object(["propertyName": .string(discriminator)])
    }
    return .object(union)
  }

  private func generateInlineComponents(
    _ catalog: AnyCatalog,
    version: A2UIProtocolVersion,
    envelopeRef: String
  ) -> OrderedDictionary<String, JSONValue> {
    var componentsDictionary: OrderedDictionary<String, JSONValue> = [:]
    for name in catalog.components.keys.sorted() {
      guard let componentAPI = catalog.components[name] else { continue }
      componentsDictionary[name] = buildInlineComponentSchema(
        name: name,
        componentAPI: componentAPI,
        version: version,
        envelopeRef: envelopeRef
      )
    }
    return componentsDictionary
  }

  private func buildInlineComponentSchema(
    name: String,
    componentAPI: AnyComponentAPI,
    version: A2UIProtocolVersion,
    envelopeRef: String
  ) -> JSONValue {
    let schemaJSON = schemaToJSONValue(componentAPI.schema) ?? .object([:])
    let processedSchema = processRefs(schemaJSON)

    let checkableSchema = version.isAtLeastV10 ? v10CheckableComponentFields(processedSchema) : nil
    let propertySource = checkableSchema ?? processedSchema
    let envelopeKeys: Set<String> =
      checkableSchema == nil
      ? []
      : ["id", "@catalogId", "@accessibility", "@metadata"]

    var properties: OrderedDictionary<String, JSONValue> = [
      "component": .object(["const": .string(name)])
    ]
    var required: [JSONValue] = [.string("component")]

    if let originalProperties = propertySource["properties"]?.objectValue {
      for (key, value) in originalProperties where !envelopeKeys.contains(key) {
        properties[key] = version.isAtLeastV10 ? v10RelativeInlineRefs(in: value) : value
      }
    }
    if let originalRequired = propertySource["required"]?.arrayValue {
      for property in originalRequired where !required.contains(property) {
        if let key = property.stringValue, envelopeKeys.contains(key) { continue }
        required.append(property)
      }
    }

    // v1.0 composes ComponentCommon in the message envelope (`agent_to_renderer.json`), so
    // its catalog components are plain schemas. Before v1.0, each component carries it.
    if version.isAtLeastV10 {
      var componentSchema: OrderedDictionary<String, JSONValue> = [
        "type": .string("object")
      ]
      if let description = processedSchema["description"]?.stringValue {
        componentSchema["description"] = .string(description)
      }
      componentSchema["properties"] = .object(properties)
      componentSchema["required"] = .array(required)
      if checkableSchema != nil {
        componentSchema["allOf"] = .array([
          .object(["$ref": .string("common_types.json#/$defs/Checkable")])
        ])
      }
      // `JSONSchema.Schema` drops these A2UI keywords, so they come from the component API.
      if let allowedParents = componentAPI.allowedParents {
        componentSchema["allowedParents"] = .array(allowedParents.map { .string($0) })
      }
      if let allowedChildren = componentAPI.allowedChildren {
        componentSchema["allowedChildren"] = .array(allowedChildren.map { .string($0) })
      }
      if let metadata = componentAPI.metadata {
        var orderedMetadata: OrderedDictionary<String, JSONValue> = [:]
        for key in metadata.keys.sorted() {
          orderedMetadata[key] = metadata[key]
        }
        componentSchema["metadata"] = .object(orderedMetadata)
      }
      return .object(componentSchema)
    }
    return .object([
      "allOf": .array([
        .object(["$ref": .string(envelopeRef)]),
        .object([
          "properties": .object(properties),
          "required": .array(required),
        ]),
      ])
    ])
  }

  /// Extracts the local object from the v1.0 Checkable trait composition.
  ///
  /// Only lift a single property block. Arbitrary allOf branches can intersect schemas
  /// for the same field or impose additional constraints, so don't merge them.
  private func v10CheckableComponentFields(_ schema: JSONValue) -> JSONValue? {
    guard let root = schema.objectValue,
      root.keys.allSatisfy({
        ["type", "description", "allOf", "unevaluatedProperties"].contains($0)
      }),
      root["type"] == nil || root["type"] == .string("object"),
      let parts = root["allOf"]?.arrayValue,
      parts.count == 2,
      let traitIndex = parts.firstIndex(where: isV10CheckableTrait),
      let fields = parts[1 - traitIndex].objectValue,
      fields["properties"]?.objectValue != nil,
      fields["type"] == nil || fields["type"] == .string("object"),
      fields.keys.allSatisfy({ ["type", "properties", "required"].contains($0) })
    else {
      return nil
    }

    return .object(fields)
  }

  private func isV10CheckableTrait(_ schema: JSONValue) -> Bool {
    guard let trait = schema.objectValue, trait.count == 1,
      let reference = trait["$ref"]?.stringValue
    else {
      return false
    }
    return v10RelativeInlineReference(reference) == "common_types.json#/$defs/Checkable"
  }

  private func v10RelativeInlineReference(_ reference: String) -> String {
    let prefix = A2UICommonSchema.v10BaseURI + "#/"
    guard reference.hasPrefix(prefix) else { return reference }
    return "common_types.json#/" + reference.dropFirst(prefix.count)
  }

  private func v10RelativeInlineRefs(in schema: JSONValue) -> JSONValue {
    // Only visit schema-valued keywords. Instance values can contain literal "$ref" keys,
    // and a nested "$id" changes the base against which a relative reference resolves.
    guard var fields = schema.objectValue, fields["$id"] == nil else { return schema }
    if let reference = fields["$ref"]?.stringValue {
      fields["$ref"] = .string(v10RelativeInlineReference(reference))
    }
    for keyword in ["properties", "patternProperties", "dependentSchemas", "$defs"] {
      guard var definitions = fields[keyword]?.objectValue else { continue }
      for (name, definition) in definitions {
        definitions[name] = v10RelativeInlineRefs(in: definition)
      }
      fields[keyword] = .object(definitions)
    }
    for keyword in ["allOf", "anyOf", "oneOf", "prefixItems"] {
      guard let items = fields[keyword]?.arrayValue else { continue }
      fields[keyword] = .array(items.map { v10RelativeInlineRefs(in: $0) })
    }
    for keyword in [
      "additionalProperties", "unevaluatedProperties", "propertyNames", "items",
      "unevaluatedItems", "contains", "not", "if", "then", "else", "contentSchema",
    ] {
      guard let item = fields[keyword] else { continue }
      fields[keyword] = v10RelativeInlineRefs(in: item)
    }
    return .object(fields)
  }

  private func generateV10InlineFunctions(
    _ catalog: AnyCatalog
  ) -> OrderedDictionary<String, JSONValue> {
    var functionsDict: OrderedDictionary<String, JSONValue> = [:]
    // The `@` namespace is reserved for system functions such as `@index`, which every v1.0
    // catalog provides and no catalog may declare.
    for key in catalog.functions.keys.sorted() where !key.hasPrefix("@") {
      guard let functionImplementation = catalog.functions[key] else { continue }
      let functionAPI = functionImplementation.api
      functionsDict[functionAPI.name] = buildV10InlineFunction(functionAPI)
    }
    return functionsDict
  }

  private func buildV10InlineFunction(_ functionAPI: FunctionAPI) -> JSONValue {
    let schemaJSON = schemaToJSONValue(functionAPI.schema) ?? .object([:])
    let processedParameters = processRefs(schemaJSON)

    var argsDict = processedParameters.objectValue ?? ["type": .string("object")]
    let functionDescription = argsDict.removeValue(forKey: "description")?.stringValue
    if argsDict["type"] == nil {
      argsDict["type"] = .string("object")
    }
    if argsDict["unevaluatedProperties"] == nil {
      argsDict["unevaluatedProperties"] = .boolean(false)
    }

    var functionDefinition: OrderedDictionary<String, JSONValue> = [
      "type": .string("object")
    ]
    if let functionDescription {
      functionDefinition["description"] = .string(functionDescription)
    }
    functionDefinition["returnType"] = .string(functionAPI.returnType.rawValue)
    functionDefinition["allowedCallers"] = .string(functionAPI.allowedCallers.rawValue)
    functionDefinition["requiresUserActivation"] = .boolean(
      functionAPI.requiresUserActivation
    )
    functionDefinition["properties"] = .object([
      "@call": .object(["const": .string(functionAPI.name)]),
      "args": .object(argsDict),
    ])
    let requiredArgs = argsDict["required"]?.arrayValue ?? []
    var requiredFields: [JSONValue] = [.string("@call")]
    if !requiredArgs.isEmpty {
      requiredFields.append(.string("args"))
    }
    functionDefinition["required"] = .array(requiredFields)
    return .object(functionDefinition)
  }

  private func generateV09InlineFunctions(_ catalog: AnyCatalog) -> [JSONValue] {
    var functionsArray: [JSONValue] = []
    for key in catalog.functions.keys.sorted() {
      guard let functionImplementation = catalog.functions[key] else { continue }
      let functionAPI = functionImplementation.api
      let schemaJSON = schemaToJSONValue(functionAPI.schema) ?? .object([:])
      let processedParameters = processRefs(schemaJSON)

      var functionDictionary: OrderedDictionary<String, JSONValue> = [
        "name": .string(functionAPI.name),
        "returnType": .string(functionAPI.returnType.rawValue),
      ]
      if let functionDescription = processedParameters["description"]?.stringValue {
        functionDictionary["description"] = .string(functionDescription)
      }
      functionDictionary["parameters"] = processedParameters
      functionsArray.append(.object(functionDictionary))
    }
    return functionsArray
  }

  private func schemaToJSONValue(_ schema: Schema) -> JSONValue? {
    let encoder = JSONEncoder()
    guard let data = try? encoder.encode(schema),
      let json = try? JSONValue.parse(data)
    else {
      return nil
    }
    return json
  }

  private func processRefs(_ value: JSONValue) -> JSONValue {
    switch value {
    case .object(let dict):
      if let desc = dict["description"]?.stringValue, desc.hasPrefix("REF:") {
        let parts = desc.dropFirst(4).split(separator: "|")
        let refPart = parts.first.map(String.init) ?? ""
        let customDescription = parts.count > 1 ? String(parts[1]) : nil
        var resultDict: OrderedDictionary<String, JSONValue> = ["$ref": .string(refPart)]
        if let customDescription, !customDescription.isEmpty {
          resultDict["description"] = .string(customDescription)
        }
        return .object(resultDict)
      }
      var newDict: OrderedDictionary<String, JSONValue> = [:]
      for (k, v) in dict {
        newDict[k] = processRefs(v)
      }
      return .object(newDict)

    case .array(let arr):
      return .array(arr.map { processRefs($0) })

    default:
      return value
    }
  }

  // MARK: - Message Processing

  /// Processes a single agent-to-renderer message by adapting it into version-neutral
  /// ``InternalOperation`` values and executing them.
  ///
  /// Any validation or lifecycle errors are mapped via `MessageErrorMapper`
  /// and reported to `ActionHandling`.
  ///
  /// - Parameters:
  ///   - message: The message to process.
  ///   - isUserActivated: Whether the message is handled within a user gesture. Only when this
  ///     is `true` may a v1.0 `callRendererFunction` run functions that set
  ///     `requiresUserActivation`, such as a nested call in its arguments.
  ///   - validationConfig: The validation rules for this call only, in place of the processor's
  ///     ``validationConfig``; none of the processor's rules carry over, so a rule the config
  ///     leaves at its default is strict. `nil`, the default, uses the processor's config.
  public func process(
    message: AgentToRendererMessage,
    isUserActivated: Bool = false,
    validationConfig: ValidationConfig? = nil
  ) {
    let config = validationConfig ?? self.validationConfig
    do {
      let operations = try adaptToOperations(message, config: config)
      for operation in operations {
        try processOperation(operation, isUserActivated: isUserActivated, config: config)
      }
    } catch {
      let surfaceID = extractSurfaceID(from: error, fallback: message.surfaceID ?? "")
      let isCallRendererFunction: Bool
      let functionCallID: String?
      if case .callRendererFunction(let payload) = message {
        functionCallID = payload.functionCallID
        isCallRendererFunction = true
      } else {
        functionCallID = nil
        isCallRendererFunction = false
      }
      let clientError = errorMapper.map(
        error,
        surfaceID: surfaceID,
        functionCallID: functionCallID,
        isCallRendererFunction: isCallRendererFunction,
        version: message.version
      )
      forwardError(clientError, from: surfaceID)
    }
  }

  /// Processes an array of agent-to-renderer messages.
  ///
  /// Any validation or lifecycle errors are mapped via `MessageErrorMapper`
  /// and reported to `ActionHandling`.
  ///
  /// - Parameters:
  ///   - messages: The messages to process.
  ///   - isUserActivated: Whether the messages are handled within a user gesture, as for
  ///     ``process(message:isUserActivated:validationConfig:)``.
  ///   - validationConfig: The validation rules for this call only, as for
  ///     ``process(message:isUserActivated:validationConfig:)``.
  public func process(
    messages: [AgentToRendererMessage],
    isUserActivated: Bool = false,
    validationConfig: ValidationConfig? = nil
  ) {
    for message in messages {
      process(
        message: message,
        isUserActivated: isUserActivated,
        validationConfig: validationConfig
      )
    }
  }

  /// Processes a single version-neutral ``InternalOperation``.
  internal func process(operation: InternalOperation) {
    do {
      try processOperation(operation, config: validationConfig)
    } catch {
      let surfaceID = extractSurfaceID(from: error, fallback: operation.surfaceID ?? "")
      let version = resolveVersion(for: operation, surfaceID: surfaceID)
      let isCallRendererFunction: Bool
      let functionCallID: String?
      if case .callRendererFunction(let op) = operation {
        functionCallID = op.functionCallID
        isCallRendererFunction = true
      } else {
        functionCallID = nil
        isCallRendererFunction = false
      }
      let clientError = errorMapper.map(
        error,
        surfaceID: surfaceID,
        functionCallID: functionCallID,
        isCallRendererFunction: isCallRendererFunction,
        version: version
      )
      forwardError(clientError, from: surfaceID)
    }
  }

  /// Processes an array of version-neutral ``InternalOperation`` values.
  internal func process(operations: [InternalOperation]) {
    for operation in operations {
      process(operation: operation)
    }
  }

  /// Resolves a version adapter from a raw JSON payload, normalizes it into
  /// ``InternalOperation`` values, and executes them, forwarding any errors to
  /// `ActionHandling` and `outboundListener`.
  ///
  /// - Parameters:
  ///   - payload: The raw JSON payload: a single message or an array of messages.
  ///   - isUserActivated: Whether the payload is handled within a user gesture, as for
  ///     ``process(message:isUserActivated:validationConfig:)``.
  ///   - validationConfig: The validation rules for this call only, as for
  ///     ``process(message:isUserActivated:validationConfig:)``.
  public func process(
    payload: JSONValue,
    isUserActivated: Bool = false,
    validationConfig: ValidationConfig? = nil
  ) {
    try? processMessages(
      payload,
      isUserActivated: isUserActivated,
      validationConfig: validationConfig
    )
  }

  /// Resolves a version adapter from a raw JSON payload, normalizes it into
  /// ``InternalOperation`` values, and executes them, forwarding any mapped
  /// `RendererError` to `ActionHandling` and `outboundListener` before throwing
  /// the underlying validation, integrity, recursion, or catalog error.
  ///
  /// - Parameters:
  ///   - payload: The raw JSON payload: a single message or an array of messages.
  ///   - isUserActivated: Whether the payload is handled within a user gesture, as for
  ///     ``process(message:isUserActivated:validationConfig:)``.
  ///   - validationConfig: The validation rules for this call only, as for
  ///     ``process(message:isUserActivated:validationConfig:)``. The next call that passes none
  ///     uses the processor's ``validationConfig`` again.
  public func processMessages(
    _ payload: JSONValue,
    isUserActivated: Bool = false,
    validationConfig: ValidationConfig? = nil
  ) throws {
    // The config is passed down rather than stored, so it cannot outlive this call or reach
    // another one.
    let config = validationConfig ?? self.validationConfig
    let operations: [InternalOperation]
    let envelopeVersion: A2UIProtocolVersion
    do {
      let adapter = try adapterFactory.resolveFromPayload(payload)
      envelopeVersion = adapter.version
      operations = try adapter.extractOperations(
        from: payload,
        allowUnknownElements: config.allowUnknownElements
      )
    } catch {
      let rawContext = extractRawEnvelopeContext(from: payload, error: error)
      let surfaceID = extractSurfaceID(from: error, fallback: rawContext.surfaceID ?? "")
      let version = resolveVersion(for: payload, surfaceID: surfaceID)
      let clientError = errorMapper.map(
        error,
        surfaceID: surfaceID,
        functionCallID: rawContext.functionCallID,
        isCallRendererFunction: rawContext.isCallRendererFunction,
        version: version
      )
      forwardError(clientError, from: surfaceID)
      throw error
    }

    for operation in operations {
      do {
        try processOperation(operation, isUserActivated: isUserActivated, config: config)
      } catch {
        let surfaceID = extractSurfaceID(from: error, fallback: operation.surfaceID ?? "")
        let version = resolveVersion(
          for: operation,
          surfaceID: surfaceID,
          fallbackVersion: envelopeVersion
        )
        var functionCallID: String?
        var isCallRendererFunction = false
        if case .callRendererFunction(let op) = operation {
          functionCallID = op.functionCallID
          isCallRendererFunction = true
        }
        let clientError = errorMapper.map(
          error,
          surfaceID: surfaceID,
          functionCallID: functionCallID,
          isCallRendererFunction: isCallRendererFunction,
          version: version
        )
        forwardError(clientError, from: surfaceID)
        throw error
      }
    }
  }

  private struct RawEnvelopeContext {
    var surfaceID: String?
    var functionCallID: String?
    var isCallRendererFunction: Bool = false
  }

  private func extractRawEnvelopeContext(
    from payload: JSONValue,
    error: any Error
  ) -> RawEnvelopeContext {
    let messageObjects = extractRawMessageObjects(from: payload)
    if let failingIndex = extractFailingMessageIndex(from: error),
      failingIndex >= 0,
      failingIndex < messageObjects.count
    {
      return extractContextFromMessageObject(messageObjects[failingIndex])
    }
    var merged = RawEnvelopeContext()
    for messageObject in messageObjects {
      let context = extractContextFromMessageObject(messageObject)
      if context.isCallRendererFunction {
        return context
      }
      if let surfaceID = context.surfaceID {
        merged.surfaceID = surfaceID
      }
    }
    return merged
  }

  private func extractRawMessageObjects(
    from payload: JSONValue
  ) -> [OrderedDictionary<String, JSONValue>] {
    switch payload {
    case .array(let items):
      return items.compactMap(\.objectValue)
    case .object(let dict):
      if let messages = dict["messages"]?.arrayValue {
        return messages.compactMap(\.objectValue)
      }
      return [dict]
    default:
      return []
    }
  }

  private func extractFailingMessageIndex(from error: any Error) -> Int? {
    guard let a2uiError = error as? (any A2UIError),
      let path = a2uiError.details.first?.path
    else {
      return nil
    }
    let segments = path.split(separator: ".")
    guard segments.count >= 2, segments[0] == "messages", let index = Int(segments[1]) else {
      return nil
    }
    return index
  }

  private static let surfaceEnvelopeKeys: [String] = [
    "createSurface",
    "updateComponents",
    "updateDataModel",
    "deleteSurface",
    "beginRendering",
    "surfaceUpdate",
    "dataModelUpdate",
  ]

  private func extractContextFromMessageObject(
    _ dictionary: OrderedDictionary<String, JSONValue>
  ) -> RawEnvelopeContext {
    if dictionary["callRendererFunction"] != nil {
      let callObject = dictionary["callRendererFunction"]?.objectValue
      return RawEnvelopeContext(
        surfaceID: callObject?["surfaceId"]?.stringValue,
        functionCallID: callObject?["functionCallId"]?.stringValue,
        isCallRendererFunction: true
      )
    }
    for key in Self.surfaceEnvelopeKeys {
      if let actionObject = dictionary[key]?.objectValue,
        let surfaceID = actionObject["surfaceId"]?.stringValue
      {
        return RawEnvelopeContext(surfaceID: surfaceID)
      }
    }
    return RawEnvelopeContext()
  }

  private func resolveVersion(
    for operation: InternalOperation,
    surfaceID: String,
    fallbackVersion: A2UIProtocolVersion? = nil
  ) -> A2UIProtocolVersion {
    switch operation {
    case .createSurface(let op):
      if let version = op.version { return version }
    case .callRendererFunction(let op):
      return op.version
    case .agentFunctionResponse(let op):
      return op.version
    case .updateComponents, .updateDataModel, .deleteSurface:
      break
    }
    if let surfaceVersion = surfaceGroupModel[surfaceID]?.protocolVersion {
      return surfaceVersion
    }
    if let fallbackVersion {
      return fallbackVersion
    }
    return registeredCatalogs.first?.a2uiProtocolVersion ?? .v10
  }

  private func resolveVersion(
    for payload: JSONValue,
    surfaceID: String
  ) -> A2UIProtocolVersion {
    if let versionStr = payload["version"]?.stringValue,
      let version = A2UIProtocolVersion(lenientRawValue: versionStr)
    {
      return version
    }
    if let firstItem = payload.arrayValue?.first,
      let versionStr = firstItem["version"]?.stringValue,
      let version = A2UIProtocolVersion(lenientRawValue: versionStr)
    {
      return version
    }
    if let surfaceVersion = surfaceGroupModel[surfaceID]?.protocolVersion {
      return surfaceVersion
    }
    return registeredCatalogs.first?.a2uiProtocolVersion ?? .v10
  }

  private func adaptToOperations(
    _ message: AgentToRendererMessage,
    config: ValidationConfig
  ) throws -> [InternalOperation] {
    let adapter = adapterFactory.getAdapter(for: message.version)
    return try adapter.adaptMessage(
      message,
      allowUnknownElements: config.allowUnknownElements
    )
  }

  private func extractSurfaceID(from error: Error, fallback: String) -> String {
    if let validationError = error as? ValidationFailedError {
      return validationError.surfaceID
    }
    if let genericError = error as? GenericError {
      return genericError.surfaceID ?? fallback
    }
    return fallback
  }

  // MARK: - Version-Neutral Operation Execution

  /// Runs `operation` under `config`, the validation config of the call it belongs to.
  private func processOperation(
    _ operation: InternalOperation,
    isUserActivated: Bool = false,
    config: ValidationConfig
  ) throws {
    switch operation {
    case .createSurface(let op):
      try processCreateSurfaceOp(op, config: config)
    case .updateComponents(let op):
      try processUpdateComponentsOp(op, config: config)
    case .updateDataModel(let op):
      try processUpdateDataModelOp(op)
    case .deleteSurface(let op):
      try processDeleteSurfaceOp(op)
    case .callRendererFunction(let op):
      try processCallRendererFunctionOp(op, isUserActivated: isUserActivated)
    case .agentFunctionResponse(let op):
      try processAgentFunctionResponseOp(op)
    }
  }

  private func processCreateSurfaceOp(
    _ op: InternalCreateSurfaceOp,
    config: ValidationConfig
  ) throws {
    guard surfaceGroupModel.surfacesMap[op.surfaceID] == nil else {
      throw A2UIIntegrityError(
        "Surface \(op.surfaceID) already exists.",
        details: [
          A2UIErrorDetail(
            path: "createSurface.surfaceId",
            code: "SURFACE_EXISTS",
            message: "Surface \(op.surfaceID) already exists."
          )
        ]
      )
    }
    var targetCatalog: AnyCatalog?
    if let catalogID = op.catalogID {
      guard let cat = findCatalog(catalogID, preferredVersion: op.version) else {
        throw A2UICatalogError(
          "Catalog not found: \(catalogID)",
          details: [
            A2UIErrorDetail(
              path: "createSurface.catalogId",
              code: "CATALOG_NOT_FOUND",
              message: "Catalog not found: \(catalogID)"
            )
          ]
        )
      }
      targetCatalog = cat
    } else if !(op.version ?? .v091).isAtLeastV10, registeredCatalogs.count == 1 {
      targetCatalog = registeredCatalogs.first
    }

    if let targetCatalog, let opVersion = op.version,
      !isCatalogCompatible(targetCatalog, with: opVersion)
    {
      let catVerStr = targetCatalog.protocolVersion ?? "v0.9"
      let catalogName = op.catalogID ?? targetCatalog.id
      let msg =
        "Catalog '\(catalogName)' (version \(catVerStr)) is incompatible with surface version \(opVersion.rawValue)."
      throw A2UICatalogError(
        msg,
        details: [
          A2UIErrorDetail(
            path: "createSurface.catalogId",
            code: "INCOMPATIBLE_CATALOG_VERSION",
            message: msg
          )
        ]
      )
    }

    if let targetCatalog {
      try validateSurfaceTheme(
        op.theme,
        surfaceID: op.surfaceID,
        against: targetCatalog,
        config: config
      )
    }

    let maxNodes = config.maxExpandedNodes ?? GraphTopologyValidator.maxExpandedNodes
    guard maxNodes >= 1 else {
      throw A2UIValidationError(
        "maxExpandedNodes must be a positive integer, got \(maxNodes)"
      )
    }

    let vm = SurfaceViewModel(
      surfaceID: op.surfaceID,
      catalogs: catalogsByID,
      defaultCatalogID: op.catalogID,
      theme: op.theme,
      metadata: op.metadata,
      actionHandler: actionForwarder,
      sendDataModel: op.sendDataModel,
      protocolVersion: op.version ?? targetCatalog?.a2uiProtocolVersion,
      maxNodes: maxNodes
    )
    installAgentFunctionCaller(on: vm)

    if let components = op.components {
      try validateComponentsBatch(components, on: vm, config: config)
    }

    surfaceGroupModel.addSurface(vm)

    do {
      if let dataModel = op.dataModel {
        for (key, value) in dataModel {
          if key.isEmpty {
            var currentRoot = vm.dataModel.get("/")?.objectValue ?? [:]
            if value == .null {
              currentRoot.removeValue(forKey: "")
            } else {
              currentRoot[""] = value
            }
            try vm.dataModel.setThrowing("/", value: .object(currentRoot))
          } else {
            let escapedKey =
              key
              .replacingOccurrences(of: "~", with: "~0")
              .replacingOccurrences(of: "/", with: "~1")
            try vm.dataModel.setThrowing("/\(escapedKey)", value: value)
          }
        }
      }

      if let components = op.components {
        applyComponentsBatch(components, to: vm)
      }
    } catch {
      surfaceGroupModel.removeSurface(id: op.surfaceID)
      throw error
    }
  }

  private func processCallRendererFunctionOp(
    _ op: InternalCallRendererFunctionOp,
    isUserActivated: Bool
  ) throws {
    let msg = CallRendererFunctionMessage(
      surfaceID: op.surfaceID,
      functionCallID: op.functionCallID,
      callFunction: CallFunctionPayload(
        call: op.call,
        catalogID: op.catalogID,
        args: op.args
      ),
      version: op.version
    )
    let userActivated = isUserActivated || op.isUserActivated
    let (dataContext, defaultCatalogID) = resolveRPCDataContext(surfaceID: op.surfaceID)
    let callID = op.functionCallID
    activeRPCTasks[callID]?.cancel()
    let task = Task { @MainActor [weak self] in
      guard let self else { return }
      defer { self.activeRPCTasks.removeValue(forKey: callID) }
      let response = await self.rpcHandler.handleIncomingCall(
        msg,
        catalogs: self.catalogsByID,
        defaultCatalogID: defaultCatalogID,
        dataContext: dataContext,
        userActivationPresent: userActivated
      )
      guard !Task.isCancelled else { return }
      let outbound = RendererToAgentMessage.rendererFunctionResponse(response)
      self.outboundListener?(outbound)
    }
    activeRPCTasks[callID] = task
  }

  private func processAgentFunctionResponseOp(_ op: InternalAgentFunctionResponseOp) throws {
    let msg: AgentFunctionResponseMessage
    if let error = op.error {
      msg = AgentFunctionResponseMessage(
        functionCallID: op.functionCallID,
        error: error,
        version: op.version
      )
    } else {
      msg = AgentFunctionResponseMessage(
        functionCallID: op.functionCallID,
        value: op.value ?? .null,
        version: op.version
      )
    }
    rpcHandler.handleAgentResponse(msg)
  }

  /// Initiates a remote function call to the agent and awaits the response.
  ///
  /// - Parameters:
  ///   - surfaceID: The surface ID initiating the function call.
  ///   - functionName: The name of the function to execute on the agent.
  ///   - catalogID: Optional catalog identifier.
  ///   - args: Named argument dictionary.
  ///   - version: The A2UI protocol version for the outbound message.
  ///   - timeoutSeconds: Maximum duration to wait before timing out (default 30s).
  /// - Returns: The evaluated JSONValue returned by the agent.
  @discardableResult
  public func callAgentFunction(
    surfaceID: String,
    functionName: String,
    catalogID: String? = nil,
    functionCallID: String? = nil,
    args: [String: JSONValue]? = nil,
    version: A2UIProtocolVersion,
    timeoutSeconds: TimeInterval = 30.0
  ) async throws -> JSONValue {
    guard !rpcHandler.isDisposed else {
      throw FunctionError.disposed(callID: functionCallID ?? UUID().uuidString)
    }
    guard let listener = outboundListener else {
      throw FunctionError.noListener(name: functionName)
    }
    return try await rpcHandler.callAgentFunction(
      surfaceID: surfaceID,
      functionName: functionName,
      catalogID: catalogID,
      functionCallID: functionCallID,
      args: args,
      version: version,
      timeoutSeconds: timeoutSeconds,
      sendOutbound: listener
    )
  }

  /// Lets a v1.0 surface send calls to functions the renderer does not implement to the agent,
  /// while this processor has an ``outboundListener``; otherwise removes that ability.
  ///
  /// The caller dispatches `callAgentFunction` through ``RPCHandler``, waiting up to
  /// ``agentFunctionTimeoutSeconds`` for the agent's response.
  private func installAgentFunctionCaller(on surface: SurfaceViewModel) {
    guard outboundListener != nil, surface.protocolVersion.isAtLeastV10 else {
      surface.agentFunctionCaller = nil
      return
    }
    let surfaceID = surface.surfaceID
    let version = surface.protocolVersion
    surface.agentFunctionCaller = { [weak self, weak surface] call in
      guard let self else { throw FunctionError.noListener(name: call.name) }
      // A call resumed after the surface was deleted sends nothing.
      guard let surface, self.surfaceGroupModel[surfaceID] === surface else {
        throw FunctionError.surfaceCallsCancelled(surfaceID: surfaceID)
      }
      return try await self.callAgentFunction(
        surfaceID: surfaceID,
        functionName: call.name,
        catalogID: call.catalogID,
        args: call.args,
        version: version,
        timeoutSeconds: self.agentFunctionTimeoutSeconds
      )
    }
  }

  private func payloadValidator(
    for catalog: AnyCatalog,
    config: ValidationConfig
  ) -> PayloadValidator {
    let cacheKey = ValidatorCacheKey(catalogID: catalog.id, config: config)
    if let cached = payloadValidators[cacheKey] {
      return cached
    }
    let validator = PayloadValidator(catalog: catalog, config: config)
    payloadValidators[cacheKey] = validator
    return validator
  }

  private func validateSurfaceTheme(
    _ theme: [String: JSONValue]?,
    surfaceID: String,
    against catalog: AnyCatalog,
    config: ValidationConfig
  ) throws {
    let validator = payloadValidator(for: catalog, config: config)
    do {
      try validator.validateTheme(theme)
    } catch let error as A2UIValidationError {
      let prefix = "Validation failed for theme on surface '\(surfaceID)': "
      let wrappedDetails = error.details.map { detail in
        A2UIErrorDetail(
          path: detail.path,
          code: detail.code,
          message: detail.message.hasPrefix(prefix) ? detail.message : prefix + detail.message
        )
      }
      throw A2UIValidationError(prefix + error.message, details: wrappedDetails)
    }
  }

  private func processUpdateComponentsOp(
    _ op: InternalUpdateComponentsOp,
    config: ValidationConfig
  ) throws {
    guard let surface = surfaceGroupModel.surfacesMap[op.surfaceID] else {
      throw A2UIIntegrityError(
        "Surface not found for message: \(op.surfaceID)",
        details: [
          A2UIErrorDetail(
            path: "updateComponents.surfaceId",
            code: "SURFACE_NOT_FOUND",
            message: "Surface not found for message: \(op.surfaceID)"
          )
        ]
      )
    }

    try validateComponentsBatch(op.components, on: surface, config: config)
    applyComponentsBatch(op.components, to: surface)
  }

  private func processUpdateDataModelOp(_ op: InternalUpdateDataModelOp) throws {
    guard let surface = surfaceGroupModel.surfacesMap[op.surfaceID] else {
      throw A2UIIntegrityError(
        "Surface not found for message: \(op.surfaceID)",
        details: [
          A2UIErrorDetail(
            path: "updateDataModel.surfaceId",
            code: "SURFACE_NOT_FOUND",
            message: "Surface not found for message: \(op.surfaceID)"
          )
        ]
      )
    }
    try surface.dataModel.setThrowing(op.path, value: op.value)
  }

  private func processDeleteSurfaceOp(_ op: InternalDeleteSurfaceOp) throws {
    guard surfaceGroupModel.surfacesMap[op.surfaceID] != nil else {
      return
    }
    graphBounds[op.surfaceID] = nil
    surfaceGroupModel.removeSurface(id: op.surfaceID)
    rpcHandler.cancelPendingCalls(forSurfaceID: op.surfaceID)
  }

  private func validateComponentsBatch(
    _ components: [[String: JSONValue]],
    on surface: SurfaceViewModel,
    config: ValidationConfig
  ) throws {
    var effectiveConfig = config
    if surface.protocolVersion.isAtLeastV10
      && !(effectiveConfig.protocolVersion?.isAtLeastV10 ?? false)
    {
      effectiveConfig.targetVersion = surface.protocolVersion.rawValue
    }

    if surface.protocolVersion.isAtLeastV10 {
      for (index, componentDict) in components.enumerated() {
        if let id = componentDict["id"]?.stringValue,
          !UnicodeIdentifierValidator.isValidIdentifier(id)
        {
          let msg = "Component id '\(id)' must be a valid Unicode identifier (UAX #31)"
          throw A2UIValidationError(
            msg,
            details: [
              A2UIErrorDetail(
                path: "/components/\(index)/id",
                code: "invalid_identifier",
                message: msg
              )
            ]
          )
        }
      }
    }

    for (index, componentDict) in components.enumerated() {
      try validateBatchComponent(
        componentDict,
        at: index,
        on: surface,
        config: effectiveConfig
      )
    }

    guard !components.isEmpty else { return }
    try validateComponentGraph(components, on: surface, config: effectiveConfig)
  }

  /// Checks the component graph of `surface` with `components` applied.
  ///
  /// When the config allows dangling references and a missing root, the graph check finds only
  /// self-references, cycles, chains deeper than the depth limit and composition violations. The
  /// surface passed it before the batch, so the batch is checked against what it changes, through
  /// the surface's ``ComponentGraphBound``, and the cost of a batch grows with the batch rather
  /// than the surface. The bound is used only while the surface components are at the
  /// ``SurfaceComponentsModel/revision`` it recorded, so a change made to them outside the
  /// processor is checked again. When the bound cannot show the batch passes, or under any other
  /// config, the whole surface is checked, so an error is that of the whole-surface check.
  private func validateComponentGraph(
    _ components: [[String: JSONValue]],
    on surface: SurfaceViewModel,
    config: ValidationConfig
  ) throws {
    let held = surface.componentsModel.components
    let catalogs = surface.catalogs
    let defaultCatalogID = surface.defaultCatalogID
    // The graph checks read each component's catalog from `@catalogId`.
    let components = components.map { topologyComponent($0, on: surface) }
    // The bound assumes the graph is acyclic, so a config that admits cycles checks the whole
    // surface each time.
    let checksBatch =
      config.allowDanglingReferences && config.allowMissingRoot && !config.allowCyclicReferences
    var batch: [String: [String: JSONValue]] = [:]
    for component in components {
      guard let id = component["id"]?.stringValue else { continue }
      guard batch.updateValue(component, forKey: id) == nil else {
        throw A2UIIntegrityError("Duplicate component ID: \(id)")
      }
    }

    if checksBatch, let bound = graphBounds[surface.surfaceID], bound.surface === surface,
      bound.revision == surface.componentsModel.revision,
      bound.admits(
        batch: batch.mapValues { componentReferences($0, on: surface) },
        limit: GraphTopologyValidator.maxGlobalDepth,
        held: { held[$0] != nil },
        maxExpandedNodes: config.maxExpandedNodes ?? GraphTopologyValidator.maxExpandedNodes
      ),
      bound.compositionHolds(
        batch: batch.keys,
        rootID: "root",
        catalogs: catalogs,
        defaultCatalogID: defaultCatalogID,
        typeOf: { id in
          if let component = batch[id] {
            guard let type = component["component"]?.stringValue else { return nil }
            return (type, component["@catalogId"]?.stringValue ?? defaultCatalogID)
          }
          return held[id].map { ($0.type, $0.catalogID ?? defaultCatalogID) }
        }
      )
    {
      bound.revision = nil
      return
    }
    graphBounds[surface.surfaceID] = nil

    let allComponents = try buildCombinedComponentsForTopology(components, on: surface)
    try GraphTopologyValidator.validate(
      components: allComponents,
      rootID: "root",
      config: config,
      catalogs: catalogs,
      defaultCatalogID: defaultCatalogID
    )
    if checksBatch {
      var graph: [String: [String]] = [:]
      for component in allComponents {
        guard let id = component["id"]?.stringValue else { continue }
        graph[id] = componentReferences(component, on: surface)
      }
      graphBounds[surface.surfaceID] = ComponentGraphBound(surface: surface, graph: graph)
    }
  }

  /// Returns a component as the graph checks read it: with the catalog it runs in under
  /// `@catalogId`.
  ///
  /// Before v1.0 a component runs in the surface default catalog, and a `catalogId` it carries is
  /// a property of its own.
  private func topologyComponent(
    _ component: [String: JSONValue],
    on surface: SurfaceViewModel
  ) -> [String: JSONValue] {
    var result = component
    let catalogID: String?
    if surface.protocolVersion.isAtLeastV10 {
      catalogID =
        ComponentEnvelope.catalogIDEntry(
          in: component,
          defaultCatalogSchema: defaultCatalogSchema(for: component, on: surface)
        )?.value.stringValue ?? surface.defaultCatalogID
    } else {
      catalogID = surface.defaultCatalogID
    }
    if let catalogID {
      result[ComponentEnvelope.Mixin.catalogID.prefixedKey] = .string(catalogID)
    }
    return result
  }

  /// The schema of a component's type in the surface default catalog, or nil.
  private func defaultCatalogSchema(
    for component: [String: JSONValue],
    on surface: SurfaceViewModel
  ) -> JSONValue? {
    guard let type = component["component"]?.stringValue else { return nil }
    return surface.getCatalog(id: surface.defaultCatalogID)?.components[type]?.schema.jsonValue
  }

  /// Returns a v1.0 component with the legacy bare `catalogId` that routes it renamed to
  /// `@catalogId`, or the component unchanged when no bare `catalogId` routes it.
  ///
  /// The component's schema in the surface default catalog decides whether a bare `catalogId`
  /// routes it. A routing `catalogId` is the mixin even when the component's schema in the
  /// catalog it routes to declares a `catalogId` property of its own, so that schema must not
  /// read it as that property.
  private func routedV10Component(
    _ component: [String: JSONValue],
    on surface: SurfaceViewModel
  ) -> [String: JSONValue] {
    let mixin = ComponentEnvelope.Mixin.catalogID
    guard
      let entry = ComponentEnvelope.catalogIDEntry(
        in: component,
        defaultCatalogSchema: defaultCatalogSchema(for: component, on: surface)
      ),
      entry.key == mixin.bareKey
    else {
      return component
    }
    var routed = component
    routed.removeValue(forKey: mixin.bareKey)
    routed[mixin.prefixedKey] = entry.value
    return routed
  }

  /// The ids of the components that `component` references, read through the schema of its
  /// type as ``GraphTopologyValidator`` reads them. `component` is a ``topologyComponent(_:on:)``.
  private func componentReferences(
    _ component: [String: JSONValue],
    on surface: SurfaceViewModel
  ) -> [String] {
    guard let type = component["component"]?.stringValue else { return [] }
    let schema = GraphTopologyValidator.lookupComponentAPI(
      type: type,
      catalogID: component["@catalogId"]?.stringValue ?? surface.defaultCatalogID,
      catalogs: surface.catalogs,
      defaultCatalogID: surface.defaultCatalogID
    )?.schema.jsonValue
    return GraphTopologyValidator.extractReferences(from: component, schema: schema)
      .map(\.referenceID)
  }

  private func validateBatchComponent(
    _ componentDict: [String: JSONValue],
    at index: Int,
    on surface: SurfaceViewModel,
    config: ValidationConfig
  ) throws {
    guard let type = componentDict["component"]?.stringValue, !type.isEmpty else {
      throw A2UIValidationError(
        "Missing required key 'component'",
        details: [
          A2UIErrorDetail(
            path: "/components/\(index)/component",
            code: componentDict["component"] == nil ? "missing_field" : "type_mismatch",
            message: "Missing required key 'component'"
          )
        ]
      )
    }

    guard let id = componentDict["id"]?.stringValue else {
      throw A2UIValidationError(
        "Missing required key 'id'",
        details: [
          A2UIErrorDetail(
            path: "/components/\(index)/id",
            code: componentDict["id"] == nil ? "missing_field" : "type_mismatch",
            message: "Missing required key 'id'"
          )
        ]
      )
    }

    let targetCatalog = try resolveComponentCatalog(componentDict, id: id, on: surface)
    let validator = payloadValidator(for: targetCatalog, config: config)
    do {
      if surface.protocolVersion.isAtLeastV10 {
        // Validate against the target catalog with the routing `catalogId` as `@catalogId`, so a
        // `catalogId` property declared there doesn't check the routing value.
        let routedDict = routedV10Component(componentDict, on: surface)
        let envelope = try componentEnvelope(routedDict, id: id, catalog: targetCatalog)
        if let rawMeta = envelope[.metadata] {
          let key = envelope.key(of: .metadata) ?? ComponentEnvelope.Mixin.metadata.prefixedKey
          _ = try MetadataValidator.validate(rawMeta, pathPrefix: "components.\(id).\(key)")
        }
        // The validator takes a component that names no catalogId to be in the surface default
        // catalog, so it names one only when the component's catalog isn't the default.
        let componentInDefault = targetCatalog.id == surface.defaultCatalogID
        try validator.validateComponent(
          routedDict,
          componentNamesCatalog: !componentInDefault
        )
        try validateNestedFunctionCalls(
          in: routedDict,
          envelope: envelope,
          componentID: id,
          componentCatalog: targetCatalog,
          componentInDefault: componentInDefault,
          on: surface,
          config: config
        )
      } else {
        try validator.validateComponent(componentDict)
      }
    } catch let error as A2UIValidationError {
      throw prefixComponentValidationPaths(
        error,
        index: index,
        componentType: type,
        componentID: id
      )
    }
  }

  private func resolveComponentCatalog(
    _ componentDict: [String: JSONValue],
    id: String,
    on surface: SurfaceViewModel
  ) throws -> AnyCatalog {
    let componentCatalogID: String?
    let catalogIDPath: String
    if surface.protocolVersion.isAtLeastV10 {
      let entry = ComponentEnvelope.catalogIDEntry(
        in: componentDict,
        defaultCatalogSchema: defaultCatalogSchema(for: componentDict, on: surface)
      )
      catalogIDPath =
        entry?.key == ComponentEnvelope.Mixin.catalogID.prefixedKey
        ? ComponentEnvelope.Mixin.catalogID.prefixedKey
        : CatalogResolutionErrors.componentCatalogIDPath
      componentCatalogID = try resolveV10CatalogID(
        entry?.value,
        subject: "Component '\(id)'",
        on: surface,
        path: catalogIDPath
      )
    } else {
      // Before v1.0 a component's `catalogId` is a property of its own.
      componentCatalogID = surface.defaultCatalogID
      catalogIDPath = CatalogResolutionErrors.componentCatalogIDPath
    }

    return try resolveSurfaceCatalog(
      id: componentCatalogID,
      surfaceCatalog: surface.getCatalog(id: componentCatalogID),
      on: surface,
      path: catalogIDPath
    )
  }

  private func resolveSurfaceCatalog(
    id: String?,
    surfaceCatalog: AnyCatalog?,
    on surface: SurfaceViewModel,
    path: String
  ) throws -> AnyCatalog {
    let resolvedCatalogID = id ?? "default"
    guard let targetCatalog = surfaceCatalog else {
      if let id,
        let registered = catalogsByID[id],
        !isCatalogCompatible(registered, with: surface.protocolVersion)
      {
        throw CatalogResolutionErrors.incompatibleCatalog(
          id,
          catalog: registered,
          surfaceVersion: surface.protocolVersion,
          path: path
        )
      }
      throw CatalogResolutionErrors.catalogNotFound(resolvedCatalogID, path: path)
    }

    // Reachable when `surface.catalogs` holds a versionless catalog kept by `filterCompatible`,
    // or a surface built with `protocolVersion: nil` and mixed-version catalogs.
    guard isCatalogCompatible(targetCatalog, with: surface.protocolVersion) else {
      throw CatalogResolutionErrors.incompatibleCatalog(
        resolvedCatalogID,
        catalog: targetCatalog,
        surfaceVersion: surface.protocolVersion,
        path: path
      )
    }
    return targetCatalog
  }

  private func prefixComponentValidationPaths(
    _ error: A2UIValidationError,
    index: Int,
    componentType: String,
    componentID: String
  ) -> A2UIValidationError {
    let prefixedDetails = error.details.map { detail -> A2UIErrorDetail in
      let raw = detail.path
      let newPath: String
      if raw.isEmpty || raw == "/\(componentType)" {
        newPath = "/components/\(index)"
      } else if raw == "/\(componentID)/id" {
        newPath = "/components/\(index)/id"
      } else if raw.hasPrefix("/components/") {
        newPath = raw
      } else {
        let trimmed = raw.hasPrefix("/") ? String(raw.dropFirst()) : raw
        let normalized = trimmed.replacingOccurrences(of: ".", with: "/")
        newPath = "/components/\(index)/\(normalized)"
      }
      return A2UIErrorDetail(path: newPath, code: detail.code, message: detail.message)
    }
    return A2UIValidationError(error.message, details: prefixedDetails)
  }

  private func buildCombinedComponentsForTopology(
    _ components: [[String: JSONValue]],
    on surface: SurfaceViewModel
  ) throws -> [[String: JSONValue]] {
    var allComponentsMap: OrderedDictionary<String, [String: JSONValue]> = [:]
    var batchIDs: Set<String> = []
    for component in components {
      guard let id = component["id"]?.stringValue else { continue }
      guard batchIDs.insert(id).inserted else {
        throw A2UIIntegrityError("Duplicate component ID: \(id)")
      }
      allComponentsMap[id] = component
    }
    for existing in surface.componentsModel.components.values
    where !batchIDs.contains(existing.id) {
      var dict: [String: JSONValue] = [
        "id": .string(existing.id),
        "component": .string(existing.type),
      ]
      for (k, v) in existing.properties {
        dict[k] = v
      }
      if let catalogID = existing.catalogID {
        dict[ComponentEnvelope.Mixin.catalogID.prefixedKey] = .string(catalogID)
      }
      allComponentsMap[existing.id] = dict
    }
    return Array(allComponentsMap.values)
  }

  /// Resolves the catalog of every v1.0 function call nested in a component's properties.
  ///
  /// A call runs in the catalog it names, else in the surface default catalog, which is not
  /// necessarily the component's own. This pass raises `A2UICatalogError` when a call's catalog
  /// can't be resolved or belongs to another protocol version, and checks the arguments of the
  /// calls that the component's validator left to identifier checks against the catalog they
  /// resolve to. Reserved `@` names are left to the validator.
  private func validateNestedFunctionCalls(
    in componentDict: [String: JSONValue],
    envelope: ComponentEnvelope,
    componentID: String,
    componentCatalog: AnyCatalog,
    componentInDefault: Bool,
    on surface: SurfaceViewModel,
    config: ValidationConfig
  ) throws {
    // The catalog id and metadata mixins hold no function calls.
    var skippedKeys: Set<String> = [
      "id", "component",
      ComponentEnvelope.Mixin.catalogID.prefixedKey,
      ComponentEnvelope.Mixin.metadata.prefixedKey,
    ]
    for mixin in [ComponentEnvelope.Mixin.catalogID, .metadata] {
      if let key = envelope.key(of: mixin) {
        skippedKeys.insert(key)
      }
    }
    for (key, value) in componentDict where !skippedKeys.contains(key) {
      try validateNestedFunctionCallsInValue(
        value,
        propertyPath: key,
        componentID: componentID,
        componentCatalog: componentCatalog,
        componentInDefault: componentInDefault,
        on: surface,
        config: config
      )
    }
  }

  private func validateNestedFunctionCallsInValue(
    _ value: JSONValue,
    propertyPath: String,
    componentID: String,
    componentCatalog: AnyCatalog,
    componentInDefault: Bool,
    on surface: SurfaceViewModel,
    config: ValidationConfig
  ) throws {
    var stack: [(value: JSONValue, path: String)] = [(value, propertyPath)]
    while let current = stack.popLast() {
      switch current.value {
      case .array(let items):
        appendNestedArrayItems(items, basePath: current.path, to: &stack)
      case .object(let dict):
        if let callName = dict["@call"]?.stringValue, !callName.hasPrefix("@") {
          try validateNestedFunctionCall(
            named: callName,
            in: dict,
            propertyPath: current.path,
            componentID: componentID,
            componentCatalog: componentCatalog,
            componentInDefault: componentInDefault,
            on: surface,
            config: config
          )
        }
        appendNestedObjectItems(dict, basePath: current.path, to: &stack)
      default:
        break
      }
    }
  }

  private func appendNestedArrayItems(
    _ items: [JSONValue],
    basePath: String,
    to stack: inout [(value: JSONValue, path: String)]
  ) {
    for (index, item) in items.enumerated().reversed() {
      let itemPath = basePath.isEmpty ? "\(index)" : "\(basePath)/\(index)"
      stack.append((item, itemPath))
    }
  }

  private func appendNestedObjectItems(
    _ dict: OrderedDictionary<String, JSONValue>,
    basePath: String,
    to stack: inout [(value: JSONValue, path: String)]
  ) {
    for (subKey, childValue) in dict.reversed() {
      let nextPath = basePath.isEmpty ? subKey : "\(basePath)/\(subKey)"
      stack.append((childValue, nextPath))
    }
  }

  private func validateNestedFunctionCall(
    named callName: String,
    in dict: OrderedDictionary<String, JSONValue>,
    propertyPath: String,
    componentID: String,
    componentCatalog: AnyCatalog,
    componentInDefault: Bool,
    on surface: SurfaceViewModel,
    config: ValidationConfig
  ) throws {
    let catalogIDPath = CatalogResolutionErrors.callCatalogIDPath(functionName: callName)
    let callCatalogID = try resolveV10CatalogID(
      dict["catalogId"],
      subject: "Function call '\(callName)' in component '\(componentID)'",
      on: surface,
      path: catalogIDPath
    )
    let namedCatalogID = dict["catalogId"]?.stringValue

    let callCatalog = try resolveSurfaceCatalog(
      id: callCatalogID,
      surfaceCatalog: surface.catalogs[callCatalogID],
      on: surface,
      path: catalogIDPath
    )

    let checkedByComponentValidator =
      namedCatalogID.map { $0 == componentCatalog.id } ?? componentInDefault
    guard !checkedByComponentValidator else { return }

    do {
      if let rawArgs = dict["args"], rawArgs != .null, rawArgs.objectValue == nil {
        throw CatalogResolutionErrors.nonObjectArguments(functionName: callName)
      }
      let callValidator = payloadValidator(for: callCatalog, config: config)
      try callValidator.assertRendererMayCall(callName)
      try callValidator.validateFunctionInternal(
        name: callName,
        args: dict["args"]?.dictionaryValue,
        allowDynamicArgValues: true
      )
    } catch let error as A2UIValidationError {
      throw PayloadValidator.remapNestedFunctionError(
        error,
        functionName: callName,
        propertyPath: propertyPath
      )
    }
  }

  /// Resolves the catalog that a v1.0 component or function call runs in: the one its
  /// `catalogId` names, else the surface default catalog.
  ///
  /// - Parameters:
  ///   - rawCatalogID: The value of the `catalogId` key, or nil when the key is absent.
  ///   - subject: Names the component or call in the error raised when the surface has no
  ///     default catalog.
  ///   - surface: The surface whose default catalog is the fallback.
  ///   - path: The error detail path of the `catalogId` key.
  /// - Throws: `A2UIValidationError` when `catalogId` is not a string, and `A2UICatalogError`
  ///   when nothing names a catalog and the surface has no default catalog.
  private func resolveV10CatalogID(
    _ rawCatalogID: JSONValue?,
    subject: String,
    on surface: SurfaceViewModel,
    path: String
  ) throws -> String {
    if let rawCatalogID {
      guard let catalogID = rawCatalogID.stringValue else {
        throw CatalogResolutionErrors.nonStringCatalogID(path: path)
      }
      return catalogID
    }
    guard let defaultCatalogID = surface.defaultCatalogID else {
      throw CatalogResolutionErrors.noDefaultCatalog(
        subject: subject,
        surfaceID: surface.surfaceID,
        path: path
      )
    }
    return defaultCatalogID
  }

  private func applyComponentsBatch(
    _ components: [[String: JSONValue]],
    to surface: SurfaceViewModel
  ) {
    var removedIDs: [String] = []
    var addedComponents: [ComponentModel] = []
    for componentDict in components {
      guard let type = componentDict["component"]?.stringValue,
        let id = componentDict["id"]?.stringValue
      else {
        continue
      }
      let component =
        surface.protocolVersion.isAtLeastV10
        ? v10ComponentModel(componentDict, id: id, type: type, on: surface)
        : ComponentModel(
          id: id,
          type: type,
          catalogID: surface.defaultCatalogID,
          properties: componentDict.filter { $0.key != "id" && $0.key != "component" }
        )

      let existing = surface.componentsModel.get(id)
      if let existing, existing.type != type || existing.catalogID != component.catalogID {
        removedIDs.append(id)
      }
      addedComponents.append(component)
    }
    if !removedIDs.isEmpty || !addedComponents.isEmpty {
      surface.componentsModel.applyBatch(removing: removedIDs, adding: addedComponents)
    }
    // The graph check left the bound describing the surface with this batch applied.
    if let bound = graphBounds[surface.surfaceID], bound.surface === surface,
      bound.revision == nil
    {
      bound.revision = surface.componentsModel.revision
    }
  }

  /// Builds the model of a validated v1.0 component.
  ///
  /// The catalog id and metadata mixins move to ``ComponentModel/catalogID`` and
  /// ``ComponentModel/metadata``. The accessibility and checks mixins stay in the properties
  /// under `@accessibility` and `@checks`, so they never collide with component properties of
  /// the same bare names.
  private func v10ComponentModel(
    _ componentDict: [String: JSONValue],
    id: String,
    type: String,
    on surface: SurfaceViewModel
  ) -> ComponentModel {
    // A bare `catalogId` that routed the component (its schema in the default catalog declares
    // none) is the mixin even if the target catalog declares a `catalogId` of its own.
    let routedDict = routedV10Component(componentDict, on: surface)
    let catalogID =
      routedDict[ComponentEnvelope.Mixin.catalogID.prefixedKey]?.stringValue
      ?? surface.defaultCatalogID
    let envelope = try? componentEnvelope(
      routedDict,
      id: id,
      catalog: surface.getCatalog(id: catalogID)
    )
    var properties =
      envelope?.properties
      ?? routedDict.filter { $0.key != "id" && $0.key != "component" }
    for mixin in [ComponentEnvelope.Mixin.accessibility, .checks] {
      if let value = envelope?[mixin] {
        properties[mixin.prefixedKey] = value
      }
    }
    let metadata = try? MetadataValidator.validate(
      envelope?[.metadata],
      pathPrefix: "components.\(id).metadata"
    )
    return ComponentModel(
      id: id,
      type: type,
      catalogID: catalogID,
      properties: properties,
      metadata: metadata
    )
  }

  /// Splits a v1.0 component into its mixins and its own properties, against the schema of its
  /// type in `catalog`.
  private func componentEnvelope(
    _ componentDict: [String: JSONValue],
    id: String,
    catalog: AnyCatalog?
  ) throws -> ComponentEnvelope {
    let schema = componentDict["component"]?.stringValue.flatMap {
      catalog?.components[$0]?.schema.jsonValue
    }
    return try ComponentEnvelope(component: componentDict, schema: schema, componentID: id)
  }

  private func findCatalog(
    _ catalogID: String?,
    preferredVersion: A2UIProtocolVersion? = nil
  ) -> AnyCatalog? {
    guard let catalogID else {
      return registeredCatalogs.count == 1 ? registeredCatalogs.first : nil
    }
    return catalogsByID[catalogID]
  }

  /// Cancels all in-flight incoming and outgoing RPC function calls.
  public func cancelPendingCalls() {
    for (_, task) in activeRPCTasks {
      task.cancel()
    }
    activeRPCTasks.removeAll()
    rpcHandler.cancelAllPendingCalls()
  }

  /// Disposes the processor, cancelling all pending RPC tasks and clearing active surfaces.
  public func dispose() {
    for (_, task) in activeRPCTasks {
      task.cancel()
    }
    activeRPCTasks.removeAll()
    graphBounds.removeAll()
    for surfaceID in Array(surfaceGroupModel.surfacesMap.keys) {
      surfaceGroupModel.removeSurface(id: surfaceID)
    }
    rpcHandler.disposeAllPendingCalls()
  }

  private func resolveRPCDataContext(surfaceID: String?) -> (DataContext?, String?) {
    guard let surfaceID, let surface = surfaceGroupModel.surfacesMap[surfaceID] else {
      return (nil, nil)
    }
    let context = DataContext(
      dataModel: surface.dataModel,
      path: "",
      functionHandler: surface,
      protocolVersion: surface.protocolVersion
    )
    return (context, surface.defaultCatalogID)
  }

  fileprivate func forwardAction(_ action: ResolvedAction, from surfaceID: String) {
    actionHandler?.handle(action: action, from: surfaceID)
    if case .event(let name, let context, let userMessage) = action.identity {
      let surface = surfaceGroupModel[surfaceID]
      let version =
        surface?.protocolVersion
        ?? registeredCatalogs.first?.a2uiProtocolVersion
        ?? .v10
      let sourceCatalogID: String?
      let compCatalogID =
        action.sourceCatalogID
        ?? action.sourceComponentID.flatMap { surface?.componentsModel.get($0)?.catalogID }
      if let compCatalogID,
        !compCatalogID.isEmpty,
        compCatalogID != surface?.defaultCatalogID
      {
        sourceCatalogID = compCatalogID
      } else {
        sourceCatalogID = nil
      }
      let rendererAction = RendererAction(
        name: name,
        surfaceID: surfaceID,
        sourceComponentID: action.sourceComponentID ?? "",
        timestamp: ISO8601DateFormatter().string(from: Date()),
        context: context ?? [:],
        catalogID: sourceCatalogID,
        userMessage: userMessage,
        metadata: action.metadata,
        version: version
      )
      outboundListener?(.action(rendererAction))
    }
  }

  fileprivate func forwardError(_ error: RendererError, from surfaceID: String) {
    actionHandler?.handle(error: error, from: surfaceID)
    outboundListener?(.error(error))
  }

  private func isCatalogCompatible(
    _ catalog: AnyCatalog,
    with version: A2UIProtocolVersion
  ) -> Bool {
    let catVersion = catalog.a2uiProtocolVersion ?? .v09
    return areVersionsCompatible(catVersion, version)
  }

  private func areVersionsCompatible(
    _ lhs: A2UIProtocolVersion,
    _ rhs: A2UIProtocolVersion
  ) -> Bool {
    if lhs == rhs { return true }
    if lhs.isV09Family && rhs.isV09Family { return true }
    if lhs.isAtLeastV10 && rhs.isAtLeastV10 { return true }
    return false
  }
}

private final class ProcessorActionForwarder: ActionHandling, @unchecked Sendable {
  weak var processor: MessageProcessor?

  init(processor: MessageProcessor? = nil) {
    self.processor = processor
  }

  func handle(action: ResolvedAction, from surfaceID: String) {
    if Thread.isMainThread {
      MainActor.assumeIsolated {
        processor?.forwardAction(action, from: surfaceID)
      }
    } else {
      Task { @MainActor [weak self] in
        self?.processor?.forwardAction(action, from: surfaceID)
      }
    }
  }

  func handle(error: RendererError, from surfaceID: String) {
    if Thread.isMainThread {
      MainActor.assumeIsolated {
        processor?.forwardError(error, from: surfaceID)
      }
    } else {
      Task { @MainActor [weak self] in
        self?.processor?.forwardError(error, from: surfaceID)
      }
    }
  }
}

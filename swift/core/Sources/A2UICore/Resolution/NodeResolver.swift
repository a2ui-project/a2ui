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
import Combine
import Foundation
import OrderedCollections
import OrderedJSON

/// Resolves raw component models, data model state, and catalog schemas
/// into a living tree of resolved ``Node`` instances.
///
/// Follows component references, validates schemas, evaluates dynamic values,
/// and builds the hierarchical view tree.
@MainActor
public final class NodeResolver: Sendable {

  // MARK: - Properties

  public let surfaceID: String
  public let catalogs: [String: AnyCatalog]
  public let defaultCatalogID: String?
  public let componentsModel: SurfaceComponentsModel
  public let dataModel: DataModel
  public weak var actionHandler: (any ActionHandling)?
  public let protocolVersion: A2UIProtocolVersion?

  /// The policy that every URL resolved or checked on this resolver goes through.
  ///
  /// Properties a catalog marks with `x-a2ui-url-context` (see ``URLSchema``) and the properties
  /// listed in ``URLSecurityPolicy/urlProperties`` resolve to the URL the policy returns, or to
  /// `null` when it blocks the URL.
  public let urlSecurityPolicy: any URLSecurityPolicy

  private struct CachedComponentSchema {
    let propertiesSchema: [String: JSONValue]
    let classifiedTypes: [String: PropertyType]
    let hasMultipleChildBearingProperties: Bool
    /// Local `$defs` declared on the component schema, for resolving `#/$defs/` references.
    let defs: OrderedDictionary<String, JSONValue>?
    /// The URL annotation of each top-level property (see
    /// ``urlAnnotations(for:componentType:catalogID:defs:)``), worked out once per component type
    /// instead of on every resolution.
    let urlAnnotations: [String: URLContextAnnotation]
    /// Properties whose annotation came from the host's ``URLSecurityPolicy/urlProperties``.
    let hostURLOverrides: Set<String>
  }

  private struct ComponentIdentity: Equatable {
    let type: String
    let catalogID: String?
    let state: NodeState
  }

  private struct SlotLocation {
    let property: String
    var steps: [NodeBox.SlotStep] = []

    func appending(_ step: NodeBox.SlotStep) -> SlotLocation {
      var copy = self
      copy.steps.append(step)
      return copy
    }

    func makeSlot() -> NodeBox.ChildSlot {
      steps.isEmpty
        ? .direct(property: property)
        : .nested(property: property, steps: steps)
    }

    func makeListSlot(index: Int) -> NodeBox.ChildSlot {
      steps.isEmpty
        ? .listElement(property: property, index: index)
        : .nested(property: property, steps: steps + [.nodeListIndex(index)])
    }
  }

  private typealias NodeKey = Int
  private static let rootNodeKey: NodeKey = 0
  private static let noNodeKey: NodeKey = -1

  private struct ChildNodeKeySpec: Hashable {
    let parentNodeKey: NodeKey
    let propertyPath: String
    let definitionID: String
    let instanceID: String
    let normalizedScope: String
    let occurrence: Int
  }

  private struct CycleKey: Hashable {
    let definitionID: String
    let normalizedScope: String
  }

  private struct CyclicNodeKey: Hashable {
    let parentNodeKey: NodeKey
    let propertyPath: String
    let definitionID: String
    let instanceID: String
    let normalizedScope: String
    let occurrence: Int
  }

  private struct NodeResolutionRecord {
    let nodeKey: NodeKey
    let cycleKey: CycleKey
    let depth: Int
    let definitionID: String
    let instanceID: String
    let basePath: String?
    let normalizedScope: String
    let index: Int?
    let instanceSuffix: String?
    var componentSnapshot: ComponentModel?
    var readValues: [String: JSONValue?]
    var templateCounts: [String: Int]
    var childSlots: [NodeKey: NodeBox.ChildSlot] = [:]
    var agentCalls: Set<AgentFunctionCall>
    /// The keys in `activeCyclicNodes` of the cyclic placeholders this node references.
    var cyclicKeys: [CyclicNodeKey] = []
    /// Ancestor cycle keys whose cyclic placeholders this node references.
    var cyclicTargetCycleKeys: Set<CycleKey> = []
  }

  private struct ExpressionErrorKey: Hashable {
    let nodeKey: NodeKey
    let dedupeKey: String
  }

  /// The number of `resolveNode` invocations executed during the most recent `resolveTree()` pass.
  package private(set) var lastResolvedNodeCount = 0

  private var activeNodes: [NodeKey: Node] = [:]
  /// Cyclic placeholder nodes, keyed by the referencing node, the property that holds the
  /// reference, the repeated node and the occurrence of that reference within the property.
  private var activeCyclicNodes: [CyclicNodeKey: Node] = [:]
  private var schemaCache: [String: CachedComponentSchema] = [:]
  private var nodeRecords: [NodeKey: NodeResolutionRecord] = [:]
  private var childNodeKeyTable: [ChildNodeKeySpec: NodeKey] = [:]
  private var childNodeKeySpecs: [NodeKey: ChildNodeKeySpec] = [:]
  private var nextNodeKey: NodeKey = 1
  private var nodesByDefinitionID: [String: Set<NodeKey>] = [:]
  private var parentByNodeKey: [NodeKey: NodeKey] = [:]
  private var closersByCyclicTargetCycleKey: [CycleKey: Set<NodeKey>] = [:]
  private var nodesByReadPath: [String: Set<NodeKey>] = [:]
  private var readPathsByAncestorPath: [String: Set<String>] = [:]
  private var nodesByTemplatePath: [String: Set<NodeKey>] = [:]
  private var dirtyComponentIDs: Set<String> = []
  private var dirtyDataPaths: Set<String> = []
  private var needsFullResolve = false
  private var resolvedInCurrentPass: Set<NodeKey> = []
  private var isTrackingNodeReplacements = false
  private var replacedNodesInCurrentPass:
    OrderedDictionary<NodeKey, (oldBox: NodeBox, newNode: Node)> = [:]
  private var activeAncestorCycleKeys: Set<CycleKey>?
  private var currentNodeCycleKey: CycleKey?
  private var currentNodeDepth = 0
  private var currentNodeReadValues: [String: JSONValue?]?
  private var currentNodeTemplateCounts: [String: Int]?
  private var currentNodeChildSlots: [NodeKey: NodeBox.ChildSlot]?
  private var currentNodeFirstChildBaseID: String?
  private var currentNodeChildOccurrences: [String: Int]?
  /// The cyclic placeholder keys the node being resolved references, in order.
  private var currentNodeCyclicKeys: [CyclicNodeKey]?
  private var currentNodeCyclicTargetCycleKeys: Set<CycleKey>?
  private var reportedExpressionErrors: Set<ExpressionErrorKey> = []
  /// Reference counts per `dedupeKey` across `reportedExpressionErrors` for O(1) shared lookup.
  private var reportedDedupeKeyCounts: [String: Int] = [:]
  /// The error keys each node reported in the current pass, by node key.
  private var expressionErrorsInCurrentPass: [NodeKey: Set<ExpressionErrorKey>] = [:]
  /// Shared dedupe keys reported in the current pass, so nodes that report the same one in a
  /// pass report it once.
  private var sharedErrorsInCurrentPass: Set<String> = []
  private var isResolvingTree = false
  private var currentComponentKey: NodeKey?
  private var currentPropertyPath: String?
  private var modelCancellables = Set<AnyCancellable>()

  /// The surface that sends calls to functions the renderer does not implement to the agent, and
  /// keeps their results; ``SurfaceViewModel`` sets itself.
  ///
  /// The resolver records which nodes make each such call, and resolves them again when the call
  /// settles.
  weak var agentCallHost: SurfaceViewModel? {
    didSet {
      agentCallCancellable = agentCallHost?.agentCallCache.settledCallSubject
        .sink { [weak self] call in
          self?.markAgentCallSettled(call)
        }
    }
  }
  private var agentCallCancellable: AnyCancellable?

  /// Agent function calls made while resolving a node, keyed to the nodes that made them.
  private var nodesByAgentCall: [AgentFunctionCall: Set<NodeKey>] = [:]
  /// The agent calls the node being resolved makes.
  private var currentNodeAgentCalls: Set<AgentFunctionCall>?
  /// The agent calls the action being run makes.
  private var currentActionAgentCalls: Set<AgentFunctionCall>?
  /// The agent calls the condition of the check rule being resolved makes.
  private var currentCheckAgentCalls: Set<AgentFunctionCall>?
  /// Per-action cache used while running an imperative action so action calls never read from or
  /// populate the surface-wide reactive ``AgentCallCache``.
  private var currentActionCallCache: AgentCallCache?
  /// Agent calls settled since the last pass, whose nodes must be resolved again.
  private var dirtyAgentCalls: Set<AgentFunctionCall> = []
  private var isDisposed = false
  private let agentCallSettledSubject = PassthroughSubject<Void, Never>()
  private let urlBlockedSubject = PassthroughSubject<URLBlockedWarning, Never>()
  /// Where the URLs of the node being resolved come from: the surface, catalog, component type
  /// and component identifier. The resolver adds the property name.
  private var currentURLCheckInfo: URLCheckInfo?
  /// The blocked URLs already reported, so each is reported once, oldest first.
  private var reportedBlockedURLs: Set<BlockedURLKey> = []
  private var reportedBlockedURLOrder: [BlockedURLKey] = []
  /// The most blocked URLs remembered as reported. Past it, the oldest is forgotten.
  private static let maxReportedBlockedURLs = 256
  /// How many leading characters of a blocked URL its dedupe key keeps.
  private static let maxBlockedURLKeyPrefix = 2048

  /// Identifies a blocked URL by where it appears, to report it once.
  ///
  /// It keeps the URL's length and only its first ``maxBlockedURLKeyPrefix`` characters, so
  /// remembering large `data:` or query URLs doesn't hold their full text.
  private struct BlockedURLKey: Hashable {
    let urlPrefix: String
    let urlLength: Int
    let context: URLContext
    let componentID: String?
    let propertyName: String?
    let functionName: String?
  }

  /// Publishes a ``URLBlockedWarning`` the first time the URL security policy blocks a URL in a
  /// given place on this resolver: a component property or a function.
  public var urlBlockedPublisher: AnyPublisher<URLBlockedWarning, Never> {
    urlBlockedSubject.eraseToAnyPublisher()
  }

  /// Publishes when a call that a resolved node makes settles, so that the tree should be
  /// resolved again to pick up the result or the failure. ``SurfaceViewModel`` rebuilds its tree.
  var agentFunctionResultPublisher: AnyPublisher<Void, Never> {
    agentCallSettledSubject.eraseToAnyPublisher()
  }

  /// Whether this resolver follows v1.0 rules.
  ///
  /// Uses `protocolVersion` when set. Otherwise it is taken from the default catalog, or, with
  /// no default, it holds when every catalog is at least v1.0.
  public var atLeastV10: Bool {
    if let protocolVersion {
      return protocolVersion.isAtLeastV10
    }
    if let defaultCatalog {
      return defaultCatalog.isAtLeastV10
    }
    return !catalogs.isEmpty && catalogs.values.allSatisfy(\.isAtLeastV10)
  }

  /// The default catalog of this resolver, or an empty catalog when it has none.
  ///
  /// A resolver without a default catalog (allowed from v1.0) never falls back to one of its
  /// other catalogs, because components and function calls must name the catalog they run in.
  /// To resolve that catalog, use ``getCatalog(id:)``.
  public var catalog: AnyCatalog {
    defaultCatalog ?? Catalog(id: "empty", components: [])
  }

  /// The default catalog, if this resolver has one and it is available.
  private var defaultCatalog: AnyCatalog? {
    defaultCatalogID.flatMap { catalogs[$0] }
  }

  /// The protocol version used for evaluation and error envelopes: `protocolVersion` when set,
  /// else the default catalog's version, else v1.0 when every catalog is at least v1.0.
  private var effectiveProtocolVersion: A2UIProtocolVersion? {
    protocolVersion ?? defaultCatalog?.a2uiProtocolVersion ?? (atLeastV10 ? .v10 : nil)
  }

  // MARK: - Initialization

  public init(
    surfaceID: String,
    catalogs: [String: AnyCatalog],
    defaultCatalogID: String? = nil,
    componentsModel: SurfaceComponentsModel? = nil,
    dataModel: DataModel? = nil,
    actionHandler: (any ActionHandling)? = nil,
    protocolVersion: A2UIProtocolVersion? = nil,
    urlSecurityPolicy: (any URLSecurityPolicy)? = nil
  ) {
    self.surfaceID = surfaceID
    self.urlSecurityPolicy = urlSecurityPolicy ?? PermissiveURLSecurityPolicy()
    let compatibleCatalogs = catalogs.filterCompatible(with: protocolVersion)
    self.catalogs = compatibleCatalogs
    self.defaultCatalogID = compatibleCatalogs.resolveDefaultCatalogID(
      explicitDefaultID: defaultCatalogID,
      protocolVersion: protocolVersion
    )
    let resolvedComponentsModel = componentsModel ?? SurfaceComponentsModel()
    let resolvedDataModel = dataModel ?? DataModel()
    self.componentsModel = resolvedComponentsModel
    self.dataModel = resolvedDataModel
    self.actionHandler = actionHandler
    self.protocolVersion = protocolVersion

    resolvedComponentsModel.changedIDsSubject
      .sink { [weak self] ids in
        self?.dirtyComponentIDs.formUnion(ids)
      }
      .store(in: &modelCancellables)

    resolvedComponentsModel.metadataChangedSubject
      .sink { [weak self] compID, newMetadata in
        self?.applyMetadataUpdate(forComponentID: compID, newMetadata: newMetadata)
      }
      .store(in: &modelCancellables)

    resolvedDataModel.pathChangeSubject
      .sink { [weak self] path in
        self?.dirtyDataPaths.insert(path)
      }
      .store(in: &modelCancellables)
  }

  public convenience init(
    surface: SurfaceViewModel,
    actionHandler: (any ActionHandling)? = nil,
    protocolVersion: A2UIProtocolVersion? = nil
  ) {
    self.init(
      surfaceID: surface.surfaceID,
      catalogs: surface.catalogs,
      defaultCatalogID: surface.defaultCatalogID,
      componentsModel: surface.componentsModel,
      dataModel: surface.dataModel,
      actionHandler: actionHandler ?? surface.actionHandler,
      protocolVersion: protocolVersion ?? surface.nodeResolver.protocolVersion,
      urlSecurityPolicy: surface.urlSecurityPolicy
    )
  }

  public convenience init(
    surfaceID: String,
    catalogs: [any CatalogProtocol],
    defaultCatalogID: String? = nil,
    componentsModel: SurfaceComponentsModel? = nil,
    dataModel: DataModel? = nil,
    actionHandler: (any ActionHandling)? = nil,
    protocolVersion: A2UIProtocolVersion? = nil,
    urlSecurityPolicy: (any URLSecurityPolicy)? = nil
  ) {
    let anyCatalogs = catalogs.map { $0.eraseToAnyCatalog() }
    let dict = Dictionary(anyCatalogs.map { ($0.id, $0) }, uniquingKeysWith: { _, last in last })
    self.init(
      surfaceID: surfaceID,
      catalogs: dict,
      defaultCatalogID: defaultCatalogID,
      componentsModel: componentsModel,
      dataModel: dataModel,
      actionHandler: actionHandler,
      protocolVersion: protocolVersion,
      urlSecurityPolicy: urlSecurityPolicy
    )
  }

  // MARK: - Catalog Lookup

  /// Resolves a catalog by ID, falling back to the default catalog.
  public func getCatalog(id: String? = nil) -> AnyCatalog? {
    let targetCatalogID = id ?? defaultCatalogID
    if let targetCatalogID {
      return catalogs[targetCatalogID]
    }
    if id == nil, !atLeastV10, catalogs.count == 1 {
      return catalogs.values.first
    }
    return nil
  }

  // MARK: - Tree Resolution

  /// Resolves the component tree starting from the root component ("root")
  /// using the stored component and data models.
  public func resolveTree() -> Node? {
    if isResolvingTree {
      let previousAncestors = activeAncestorCycleKeys
      activeAncestorCycleKeys = []
      defer {
        activeAncestorCycleKeys = previousAncestors
      }
      return resolveNode(
        definitionID: "root",
        instanceID: "root",
        nodeKey: Self.rootNodeKey,
        depth: 0,
        basePath: nil,
        normalizedScope: "/",
        components: componentsModel.components,
        data: dataModel.data,
        recurseIntoChildren: true
      )
    }

    lastResolvedNodeCount = 0
    let components = componentsModel.components
    guard components["root"] != nil else {
      resetResolutionState()
      return nil
    }

    if activeNodes[Self.rootNodeKey] != nil && !needsFullResolve {
      return resolveIncrementalChanges(components: components, currentData: dataModel.data)
    }

    resetResolutionState()
    isResolvingTree = true
    activeAncestorCycleKeys = []
    defer {
      commitExpressionErrorsOfCurrentPass()
      resolvedInCurrentPass.removeAll()
      sharedErrorsInCurrentPass.removeAll()
      activeAncestorCycleKeys = nil
      isResolvingTree = false
    }
    return resolveNode(
      definitionID: "root",
      instanceID: "root",
      nodeKey: Self.rootNodeKey,
      depth: 0,
      basePath: nil,
      normalizedScope: "/",
      components: components,
      data: dataModel.data,
      recurseIntoChildren: true
    )
  }

  private func resetResolutionState() {
    disposeAllActiveNodes()
    nodeRecords.removeAll()
    childNodeKeyTable.removeAll()
    childNodeKeySpecs.removeAll()
    nextNodeKey = 1
    nodesByDefinitionID.removeAll()
    parentByNodeKey.removeAll()
    closersByCyclicTargetCycleKey.removeAll()
    nodesByReadPath.removeAll()
    readPathsByAncestorPath.removeAll()
    nodesByTemplatePath.removeAll()
    dirtyComponentIDs.removeAll()
    dirtyDataPaths.removeAll()
    needsFullResolve = false
    isTrackingNodeReplacements = false
    activeAncestorCycleKeys = nil
    resolvedInCurrentPass.removeAll()
    replacedNodesInCurrentPass.removeAll()
    sharedErrorsInCurrentPass.removeAll()
    reportedExpressionErrors.removeAll()
    reportedDedupeKeyCounts.removeAll()
    expressionErrorsInCurrentPass.removeAll()
    for call in nodesByAgentCall.keys {
      agentCallHost?.agentCallCache.forgetFailure(call)
    }
    nodesByAgentCall.removeAll()
    dirtyAgentCalls.removeAll()
  }

  private func resolveIncrementalChanges(
    components: [String: ComponentModel],
    currentData: JSONValue
  ) -> Node? {
    let changedCompIDs = dirtyComponentIDs
    let changedDataPaths = dirtyDataPaths
    let changedAgentCalls = dirtyAgentCalls
    dirtyComponentIDs.removeAll()
    dirtyDataPaths.removeAll()
    dirtyAgentCalls.removeAll()

    guard !changedCompIDs.isEmpty || !changedDataPaths.isEmpty || !changedAgentCalls.isEmpty
    else {
      return activeNodes[Self.rootNodeKey]
    }

    var affectedNodeIDs: Set<NodeKey> = []

    for call in changedAgentCalls {
      if let callNodes = nodesByAgentCall[call] {
        affectedNodeIDs.formUnion(callNodes)
      }
    }

    for compID in changedCompIDs {
      let currentComp = components[compID]
      let currentIdentity = componentIdentity(for: compID, in: components)
      let instances = nodesByDefinitionID[compID]

      let hadClearedErrors: Bool
      if reportedExpressionErrors.isEmpty {
        hadClearedErrors = false
      } else if let instances, !instances.isEmpty {
        let previousErrorCount = reportedExpressionErrors.count
        reportedExpressionErrors = reportedExpressionErrors.filter {
          if instances.contains($0.nodeKey) {
            decrementReportedDedupeCount(for: $0.dedupeKey)
            return false
          }
          return true
        }
        hadClearedErrors = reportedExpressionErrors.count != previousErrorCount
      } else {
        hadClearedErrors = false
      }

      if let instances {
        for nodeKey in instances {
          guard let record = nodeRecords[nodeKey] else { continue }
          if record.componentSnapshot != currentComp || hadClearedErrors {
            if !closersByCyclicTargetCycleKey.isEmpty,
              let closers = closersByCyclicTargetCycleKey[record.cycleKey]
            {
              affectedNodeIDs.formUnion(closers)
            }
            let previousIdentity = record.componentSnapshot.map {
              componentIdentity(for: $0)
            }
            if let currentComp,
              let previousSnap = record.componentSnapshot,
              !hadClearedErrors,
              currentIdentity == previousIdentity,
              previousSnap.properties == currentComp.properties
            {
              var updatedRecord = record
              updatedRecord.componentSnapshot = currentComp
              nodeRecords[nodeKey] = updatedRecord
              if let existing = activeNodes[nodeKey] {
                existing.updateMetadata(currentComp.metadata)
              }
            } else if currentIdentity == previousIdentity || nodeKey == Self.rootNodeKey {
              if currentIdentity != nil {
                affectedNodeIDs.insert(nodeKey)
              }
            } else {
              affectedNodeIDs.insert(nodeKey)
            }
          }
        }
      }
    }

    if !changedDataPaths.isEmpty {
      var candidateReadPaths: Set<String> = []
      for rawChanged in changedDataPaths {
        let normChanged = normalizePath(rawChanged)

        if nodesByReadPath[normChanged] != nil {
          candidateReadPaths.insert(normChanged)
        }
        for ancestor in ancestorPaths(of: normChanged) where nodesByReadPath[ancestor] != nil {
          candidateReadPaths.insert(ancestor)
        }
        if let subReadPaths = readPathsByAncestorPath[normChanged] {
          candidateReadPaths.formUnion(subReadPaths)
        }

        for (templatePath, templateNodes) in nodesByTemplatePath
        where pathsOverlap(templatePath, normChanged) {
          let currentCount = currentData[templatePath]?.arrayValue?.count ?? 0
          for nodeKey in templateNodes {
            if nodeRecords[nodeKey]?.templateCounts[templatePath] != currentCount {
              affectedNodeIDs.insert(nodeKey)
            }
          }
        }
      }

      for readPath in candidateReadPaths {
        let currentVal = currentData[readPath]
        if let readers = nodesByReadPath[readPath] {
          for nodeKey in readers {
            if let record = nodeRecords[nodeKey],
              let recordedVal = record.readValues[readPath],
              recordedVal != currentVal
            {
              affectedNodeIDs.insert(nodeKey)
            }
          }
        }
      }
    }

    guard !affectedNodeIDs.isEmpty else {
      return activeNodes[Self.rootNodeKey]
    }

    let sortedAffected: [NodeKey]
    if affectedNodeIDs.count == 1, let onlyKey = affectedNodeIDs.first {
      sortedAffected = [onlyKey]
    } else {
      sortedAffected = affectedNodeIDs.sorted {
        (nodeRecords[$0]?.depth ?? 0) < (nodeRecords[$1]?.depth ?? 0)
      }
    }

    isResolvingTree = true
    isTrackingNodeReplacements = true
    activeAncestorCycleKeys = nil
    resolvedInCurrentPass.removeAll()
    replacedNodesInCurrentPass.removeAll()
    sharedErrorsInCurrentPass.removeAll()
    defer {
      commitExpressionErrorsOfCurrentPass()
      activeAncestorCycleKeys = nil
      resolvedInCurrentPass.removeAll()
      replacedNodesInCurrentPass.removeAll()
      sharedErrorsInCurrentPass.removeAll()
      isTrackingNodeReplacements = false
      isResolvingTree = false
    }

    for nodeKey in sortedAffected {
      guard !resolvedInCurrentPass.contains(nodeKey),
        let record = nodeRecords[nodeKey]
      else {
        continue
      }
      _ = resolveNode(
        definitionID: record.definitionID,
        instanceID: record.instanceID,
        nodeKey: nodeKey,
        depth: record.depth,
        basePath: record.basePath,
        normalizedScope: record.normalizedScope,
        index: record.index,
        instanceSuffix: record.instanceSuffix,
        components: components,
        data: currentData,
        recurseIntoChildren: false
      )
    }

    // Re-resolve any surviving cycle closer whose cyclic target is no longer a live ancestor
    // (for example, when an intermediate node dropped the branch that closed the cycle).
    if !closersByCyclicTargetCycleKey.isEmpty {
      var brokenClosers: Set<NodeKey> = []
      for (targetCycleKey, closers) in closersByCyclicTargetCycleKey {
        for closerKey in closers where !resolvedInCurrentPass.contains(closerKey) {
          guard nodeRecords[closerKey] != nil else { continue }
          if !isLiveAncestorCycleKey(targetCycleKey, of: closerKey) {
            brokenClosers.insert(closerKey)
          }
        }
      }
      if !brokenClosers.isEmpty {
        let sortedClosers = brokenClosers.sorted {
          (nodeRecords[$0]?.depth ?? 0) < (nodeRecords[$1]?.depth ?? 0)
        }
        for closerKey in sortedClosers where !resolvedInCurrentPass.contains(closerKey) {
          guard let record = nodeRecords[closerKey] else { continue }
          _ = resolveNode(
            definitionID: record.definitionID,
            instanceID: record.instanceID,
            nodeKey: closerKey,
            depth: record.depth,
            basePath: record.basePath,
            normalizedScope: record.normalizedScope,
            index: record.index,
            instanceSuffix: record.instanceSuffix,
            components: components,
            data: currentData,
            recurseIntoChildren: false
          )
        }
      }
    }

    if !replacedNodesInCurrentPass.isEmpty {
      var pendingParentReplacements: OrderedDictionary<NodeKey, [NodeBox.ChildSlotReplacement]> =
        [:]
      for (nodeKey, replacement) in replacedNodesInCurrentPass
      where activeNodes[nodeKey]?.box === replacement.newNode.box {
        guard let parentKey = parentByNodeKey[nodeKey],
          !resolvedInCurrentPass.contains(parentKey),
          let slot = nodeRecords[parentKey]?.childSlots[nodeKey]
        else {
          continue
        }
        pendingParentReplacements[parentKey, default: []].append(
          NodeBox.ChildSlotReplacement(
            slots: [slot],
            oldBox: replacement.oldBox,
            newNode: replacement.newNode
          )
        )
      }

      for (parentKey, replacements) in pendingParentReplacements {
        activeNodes[parentKey]?.box.replaceChildSlots(replacements)
      }
    }

    return activeNodes[Self.rootNodeKey]
  }

  private func internChildNodeKey(_ spec: ChildNodeKeySpec) -> NodeKey {
    if let existing = childNodeKeyTable[spec] {
      return existing
    }
    let key = nextNodeKey
    nextNodeKey += 1
    childNodeKeyTable[spec] = key
    childNodeKeySpecs[key] = spec
    return key
  }

  /// Ensures `activeAncestorCycleKeys` holds the live ancestor chain's cycle keys for the node
  /// currently being resolved.
  private func ensureActiveAncestorCycleKeysLoaded() -> Set<CycleKey> {
    if let cached = activeAncestorCycleKeys {
      return cached
    }
    var ancestors: Set<CycleKey> = []
    if let currentNodeCycleKey {
      ancestors.insert(currentNodeCycleKey)
    }
    if var current = currentComponentKey {
      while let parentKey = parentByNodeKey[current], parentKey < current {
        if let parentRecord = nodeRecords[parentKey] {
          ancestors.insert(parentRecord.cycleKey)
        }
        if parentKey == Self.rootNodeKey { break }
        current = parentKey
      }
    }
    activeAncestorCycleKeys = ancestors
    return ancestors
  }

  private func isLiveAncestorCycleKey(_ targetCycleKey: CycleKey, of nodeKey: NodeKey) -> Bool {
    if nodeRecords[nodeKey]?.cycleKey == targetCycleKey, activeNodes[nodeKey] != nil {
      return true
    }
    var current = nodeKey
    while let parentKey = parentByNodeKey[current], parentKey < current {
      guard let parentRecord = nodeRecords[parentKey], activeNodes[parentKey] != nil else {
        return false
      }
      if parentRecord.cycleKey == targetCycleKey {
        return true
      }
      if parentKey == Self.rootNodeKey {
        return false
      }
      current = parentKey
    }
    return false
  }

  private func recordNodeReplacementIfNeeded(for nodeKey: NodeKey, newNode: Node) {
    guard isTrackingNodeReplacements,
      let previousBox = activeNodes[nodeKey]?.box,
      previousBox !== newNode.box
    else {
      return
    }
    let originalOldBox = replacedNodesInCurrentPass[nodeKey]?.oldBox ?? previousBox
    replacedNodesInCurrentPass[nodeKey] = (oldBox: originalOldBox, newNode: newNode)
  }

  private func componentIdentity(
    for definitionID: String,
    in components: [String: ComponentModel]
  ) -> ComponentIdentity? {
    guard let comp = components[definitionID] else { return nil }
    return componentIdentity(for: comp)
  }

  private func componentIdentity(for comp: ComponentModel) -> ComponentIdentity {
    let effectiveCatalogID = comp.catalogID ?? defaultCatalogID
    let targetCatalog = getCatalog(id: effectiveCatalogID)
    let isRegistered = targetCatalog?.components[comp.type] != nil
    return ComponentIdentity(
      type: comp.type,
      catalogID: effectiveCatalogID,
      state: isRegistered ? .resolved : .unknownType
    )
  }

  private func applyMetadataUpdate(
    forComponentID compID: String,
    newMetadata: [String: JSONValue]?
  ) {
    guard let instances = nodesByDefinitionID[compID] else { return }
    let currentComp = componentsModel.get(compID)
    for nodeKey in instances {
      if let existing = activeNodes[nodeKey] {
        existing.updateMetadata(newMetadata)
      }
      if var record = nodeRecords[nodeKey],
        let currentComp,
        let snapshot = record.componentSnapshot,
        snapshot.type == currentComp.type,
        snapshot.catalogID == currentComp.catalogID,
        snapshot.properties == currentComp.properties
      {
        record.componentSnapshot = currentComp
        nodeRecords[nodeKey] = record
      }
    }
  }

  private func pathsOverlap(_ pathA: String, _ pathB: String) -> Bool {
    if pathA == pathB || pathA == "/" || pathB == "/" { return true }
    if pathA.count > pathB.count, pathA.hasPrefix(pathB) {
      return pathA[pathA.index(pathA.startIndex, offsetBy: pathB.count)] == "/"
    }
    if pathB.count > pathA.count, pathB.hasPrefix(pathA) {
      return pathB[pathB.index(pathB.startIndex, offsetBy: pathA.count)] == "/"
    }
    return false
  }

  private func normalizePath(_ path: String) -> String {
    if path.isEmpty || path == "/" { return "/" }
    if Self.isAlreadyNormalizedPath(path) { return path }
    let segments = JSONValue.parsePath(path).map { segment in
      segment
        .replacingOccurrences(of: "~", with: "~0")
        .replacingOccurrences(of: "/", with: "~1")
    }
    return segments.isEmpty ? "/" : "/" + segments.joined(separator: "/")
  }

  private static func isAlreadyNormalizedPath(_ path: String) -> Bool {
    let utf8 = path.utf8
    guard let first = utf8.first, first == UInt8(ascii: "/") else { return false }
    if utf8.count == 1 { return true }
    if utf8.last == UInt8(ascii: "/") { return false }

    var prevSlash = true
    var segStart = utf8.index(after: utf8.startIndex)
    var idx = segStart
    while idx < utf8.endIndex {
      let byte = utf8[idx]
      if byte == UInt8(ascii: "~") {
        return false
      }
      if byte == UInt8(ascii: "/") {
        if prevSlash { return false }
        if JSONValue.isForbiddenPathSegment(path[segStart..<idx]) {
          return false
        }
        prevSlash = true
        idx = utf8.index(after: idx)
        segStart = idx
        continue
      }
      prevSlash = false
      idx = utf8.index(after: idx)
    }
    if JSONValue.isForbiddenPathSegment(path[segStart..<utf8.endIndex]) {
      return false
    }
    return true
  }

  private func ancestorPaths(of normalizedPath: String) -> [String] {
    guard normalizedPath != "/" else { return [] }
    var result: [String] = ["/"]
    var current = ""
    let parts = normalizedPath.dropFirst().split(separator: "/", omittingEmptySubsequences: false)
    for part in parts.dropLast() {
      current += "/" + part
      result.append(current)
    }
    return result
  }

  private func recordReadPath(_ path: String, in data: JSONValue) {
    let normalized = normalizePath(path)
    currentNodeReadValues?.updateValue(data[normalized], forKey: normalized)
  }

  private func readData(_ absPath: String, from data: JSONValue) -> JSONValue? {
    let normalized = normalizePath(absPath)
    let value = data[normalized]
    currentNodeReadValues?.updateValue(value, forKey: normalized)
    return value
  }

  private func registerNodeDependencies(_ record: NodeResolutionRecord) {
    let nodeKey = record.nodeKey
    var removedChildren: [NodeKey] = []

    if let oldRecord = nodeRecords[nodeKey] {
      if oldRecord.definitionID != record.definitionID {
        nodesByDefinitionID[oldRecord.definitionID]?.remove(nodeKey)
        if nodesByDefinitionID[oldRecord.definitionID]?.isEmpty == true {
          nodesByDefinitionID.removeValue(forKey: oldRecord.definitionID)
        }
        nodesByDefinitionID[record.definitionID, default: []].insert(nodeKey)
      }
      for oldReadPath in oldRecord.readValues.keys
      where record.readValues.index(forKey: oldReadPath) == nil {
        nodesByReadPath[oldReadPath]?.remove(nodeKey)
        if nodesByReadPath[oldReadPath]?.isEmpty == true {
          nodesByReadPath.removeValue(forKey: oldReadPath)
          for ancestor in ancestorPaths(of: oldReadPath) {
            readPathsByAncestorPath[ancestor]?.remove(oldReadPath)
          }
        }
      }
      for readPath in record.readValues.keys
      where oldRecord.readValues.index(forKey: readPath) == nil {
        addReadPathIndex(readPath, for: nodeKey)
      }
      for oldTemplatePath in oldRecord.templateCounts.keys
      where record.templateCounts[oldTemplatePath] == nil {
        nodesByTemplatePath[oldTemplatePath]?.remove(nodeKey)
        if nodesByTemplatePath[oldTemplatePath]?.isEmpty == true {
          nodesByTemplatePath.removeValue(forKey: oldTemplatePath)
        }
      }
      for templatePath in record.templateCounts.keys
      where oldRecord.templateCounts[templatePath] == nil {
        nodesByTemplatePath[templatePath, default: []].insert(nodeKey)
      }
      for oldCall in oldRecord.agentCalls where !record.agentCalls.contains(oldCall) {
        unregisterAgentCall(oldCall, for: nodeKey)
      }
      for call in record.agentCalls where !oldRecord.agentCalls.contains(call) {
        nodesByAgentCall[call, default: []].insert(nodeKey)
      }
      if !oldRecord.cyclicKeys.isEmpty {
        for oldCyclicKey in Set(oldRecord.cyclicKeys).subtracting(record.cyclicKeys) {
          if let removedCyclic = activeCyclicNodes.removeValue(forKey: oldCyclicKey) {
            removedCyclic.box.markDisposed()
          }
        }
      }
      for oldTarget in oldRecord.cyclicTargetCycleKeys
      where !record.cyclicTargetCycleKeys.contains(oldTarget) {
        closersByCyclicTargetCycleKey[oldTarget]?.remove(nodeKey)
        if closersByCyclicTargetCycleKey[oldTarget]?.isEmpty == true {
          closersByCyclicTargetCycleKey.removeValue(forKey: oldTarget)
        }
      }
      for target in record.cyclicTargetCycleKeys
      where !oldRecord.cyclicTargetCycleKeys.contains(target) {
        closersByCyclicTargetCycleKey[target, default: []].insert(nodeKey)
      }

      for oldChild in oldRecord.childSlots.keys where record.childSlots[oldChild] == nil {
        removedChildren.append(oldChild)
      }
      for addedChild in record.childSlots.keys where oldRecord.childSlots[addedChild] == nil {
        parentByNodeKey[addedChild] = nodeKey
      }
    } else {
      nodesByDefinitionID[record.definitionID, default: []].insert(nodeKey)
      for readPath in record.readValues.keys {
        addReadPathIndex(readPath, for: nodeKey)
      }
      for templatePath in record.templateCounts.keys {
        nodesByTemplatePath[templatePath, default: []].insert(nodeKey)
      }
      for call in record.agentCalls {
        nodesByAgentCall[call, default: []].insert(nodeKey)
      }
      for target in record.cyclicTargetCycleKeys {
        closersByCyclicTargetCycleKey[target, default: []].insert(nodeKey)
      }
      for child in record.childSlots.keys {
        parentByNodeKey[child] = nodeKey
      }
    }

    nodeRecords[nodeKey] = record

    for removedChild in removedChildren {
      if parentByNodeKey[removedChild] == nodeKey {
        parentByNodeKey.removeValue(forKey: removedChild)
      }
      pruneSubtree(removedChild)
    }
  }

  private func addReadPathIndex(_ readPath: String, for nodeKey: NodeKey) {
    var pathSet = nodesByReadPath[readPath] ?? []
    let isNewReadPath = pathSet.isEmpty
    pathSet.insert(nodeKey)
    nodesByReadPath[readPath] = pathSet
    if isNewReadPath {
      for ancestor in ancestorPaths(of: readPath) {
        readPathsByAncestorPath[ancestor, default: []].insert(readPath)
      }
    }
  }

  private func pruneSubtree(_ nodeKey: NodeKey) {
    if let removed = activeNodes.removeValue(forKey: nodeKey) {
      removed.box.markDisposed()
    }
    if let spec = childNodeKeySpecs.removeValue(forKey: nodeKey) {
      childNodeKeyTable.removeValue(forKey: spec)
    }
    if !reportedExpressionErrors.isEmpty {
      reportedExpressionErrors = reportedExpressionErrors.filter {
        if $0.nodeKey == nodeKey {
          decrementReportedDedupeCount(for: $0.dedupeKey)
          return false
        }
        return true
      }
    }
    expressionErrorsInCurrentPass.removeValue(forKey: nodeKey)
    guard let record = nodeRecords.removeValue(forKey: nodeKey) else { return }

    nodesByDefinitionID[record.definitionID]?.remove(nodeKey)
    if nodesByDefinitionID[record.definitionID]?.isEmpty == true {
      nodesByDefinitionID.removeValue(forKey: record.definitionID)
    }
    for readPath in record.readValues.keys {
      nodesByReadPath[readPath]?.remove(nodeKey)
      if nodesByReadPath[readPath]?.isEmpty == true {
        nodesByReadPath.removeValue(forKey: readPath)
        for ancestor in ancestorPaths(of: readPath) {
          readPathsByAncestorPath[ancestor]?.remove(readPath)
        }
      }
    }
    for templatePath in record.templateCounts.keys {
      nodesByTemplatePath[templatePath]?.remove(nodeKey)
      if nodesByTemplatePath[templatePath]?.isEmpty == true {
        nodesByTemplatePath.removeValue(forKey: templatePath)
      }
    }
    for call in record.agentCalls {
      unregisterAgentCall(call, for: nodeKey)
    }
    for cyclicKey in record.cyclicKeys {
      if let removedCyclic = activeCyclicNodes.removeValue(forKey: cyclicKey) {
        removedCyclic.box.markDisposed()
      }
    }
    for target in record.cyclicTargetCycleKeys {
      closersByCyclicTargetCycleKey[target]?.remove(nodeKey)
      if closersByCyclicTargetCycleKey[target]?.isEmpty == true {
        closersByCyclicTargetCycleKey.removeValue(forKey: target)
      }
    }

    for childNodeKey in record.childSlots.keys {
      if parentByNodeKey[childNodeKey] == nodeKey {
        parentByNodeKey.removeValue(forKey: childNodeKey)
      }
      pruneSubtree(childNodeKey)
    }
  }

  /// Removes a node from the nodes making an agent call.
  private func unregisterAgentCall(_ call: AgentFunctionCall, for nodeKey: NodeKey) {
    nodesByAgentCall[call]?.remove(nodeKey)
    if nodesByAgentCall[call]?.isEmpty ?? true {
      nodesByAgentCall.removeValue(forKey: call)
      // A call that failed for nodes is sent again once a node makes it anew.
      agentCallHost?.agentCallCache.forgetFailure(call)
    }
  }

  /// Marks all currently active resolved and cyclic node boxes as disposed and clears active maps.
  private func disposeAllActiveNodes() {
    for node in activeNodes.values {
      node.box.markDisposed()
    }
    for node in activeCyclicNodes.values {
      node.box.markDisposed()
    }
    activeNodes.removeAll()
    activeCyclicNodes.removeAll()
  }

  /// Stores `node` under `nodeKey`, marking any previously active different box as disposed.
  private func setActiveNode(_ node: Node, for nodeKey: NodeKey) {
    if let previous = activeNodes[nodeKey], previous.box !== node.box {
      previous.box.markDisposed()
    }
    activeNodes[nodeKey] = node
  }

  /// Disposes the resolver: cancels model change subscriptions, clears cached resolution state,
  /// and suppresses late async callbacks.
  public func dispose() {
    isDisposed = true
    modelCancellables.removeAll()
    agentCallCancellable = nil
    resetResolutionState()
    reportedBlockedURLs.removeAll()
    reportedBlockedURLOrder.removeAll()
  }

  /// The schema of the accessibility mixin: `AccessibilityAttributes`.
  private static let accessibilityMixinSchema: JSONValue = .object([
    "$ref": .string(A2UICommonSchema.v10URI(for: "AccessibilityAttributes"))
  ])

  /// The schema of the checks mixin: a list of `CheckRule`.
  private static let checksMixinSchema: JSONValue = .object([
    "type": .string("array"),
    "items": .object(["$ref": .string(A2UICommonSchema.v10URI(for: "CheckRule"))]),
  ])

  private func cachedSchema(
    for type: String,
    catalogID: String?,
    catalog: AnyCatalog?
  ) -> CachedComponentSchema {
    let cacheKey = "\(catalogID ?? ""):\(type)"
    if let cached = schemaCache[cacheKey] {
      return cached
    }
    let schemaJSON = catalog?.components[type]?.schema.jsonValue ?? .object([:])
    let defs = schemaJSON["$defs"]?.objectValue
    var propertiesSchema = extractPropertiesSchema(from: schemaJSON, defs: defs)
    // The shared v1.0 `Checkable` definition declares only `@checks`. A v0.9 component, or a
    // v1.0 component sent with the legacy bare key, still carries its checks as `checks`, so a
    // checkable component that declares no `checks` of its own accepts that key as the mixin.
    if propertiesSchema["checks"] == nil, let prefixedChecks = propertiesSchema["@checks"] {
      propertiesSchema["checks"] = prefixedChecks
    }
    // `accessibility` comes from `ComponentCommon`, so a component schema need not declare it.
    if propertiesSchema["accessibility"] == nil {
      propertiesSchema["accessibility"] = Self.accessibilityMixinSchema
    }
    // A v1.0 component keeps its accessibility and checks mixins under `@accessibility` and
    // `@checks`, apart from any `accessibility` or `checks` property of its own.
    if propertiesSchema["@accessibility"] == nil {
      propertiesSchema["@accessibility"] = Self.accessibilityMixinSchema
    }
    if propertiesSchema["@checks"] == nil {
      propertiesSchema["@checks"] = Self.checksMixinSchema
    }
    let classifiedTypes = propertiesSchema.mapValues { classifySchema($0) }
    var childBearingCount = 0
    for (key, propType) in classifiedTypes {
      if let propSchema = propertiesSchema[key],
        propertyCanBearChildren(propSchema, classifiedType: propType)
      {
        childBearingCount += 1
        if childBearingCount > 1 { break }
      }
    }
    let (urlAnnotations, hostURLOverrides) = urlAnnotations(
      for: propertiesSchema,
      componentType: type,
      catalogID: catalog?.id ?? catalogID,
      defs: defs
    )
    let entry = CachedComponentSchema(
      propertiesSchema: propertiesSchema,
      classifiedTypes: classifiedTypes,
      hasMultipleChildBearingProperties: childBearingCount > 1,
      defs: defs,
      urlAnnotations: urlAnnotations,
      hostURLOverrides: hostURLOverrides
    )
    schemaCache[cacheKey] = entry
    return entry
  }

  private func urlAnnotations(
    for propertiesSchema: [String: JSONValue],
    componentType: String,
    catalogID: String?,
    defs: OrderedDictionary<String, JSONValue>?
  ) -> (annotations: [String: URLContextAnnotation], hostOverrides: Set<String>) {
    var propertyNames = Set(propertiesSchema.keys)
    let hostProperties = catalogID.flatMap { urlSecurityPolicy.urlProperties?[$0]?[componentType] }
    if let hostProperties {
      propertyNames.formUnion(hostProperties.keys)
    }
    var annotations: [String: URLContextAnnotation] = [:]
    var hostOverrides: Set<String> = []
    for property in propertyNames {
      if let hostAnnotation = hostProperties?[property] {
        annotations[property] = hostAnnotation
        hostOverrides.insert(property)
      } else if let schemaAnnotation = URLSchema.effectiveAnnotation(
        of: propertiesSchema[property] ?? .boolean(true),
        defs: defs
      ) {
        annotations[property] = schemaAnnotation
      }
    }
    return (annotations, hostOverrides)
  }

  private func propertyCanBearChildren(
    _ schemaJSON: JSONValue,
    classifiedType: PropertyType,
    depth: Int = 0
  ) -> Bool {
    switch classifiedType {
    case .childList, .componentID:
      return true
    case .dynamicBoolean, .dynamicString, .dynamicNumber, .dynamicValue, .dynamicStringList,
      .checks, .action, .number, .integer:
      return false
    case .standard:
      guard depth < 16 else { return false }
      if let itemsSchema = schemaJSON["items"],
        propertyCanBearChildren(
          itemsSchema,
          classifiedType: classifySchema(itemsSchema),
          depth: depth + 1
        )
      {
        return true
      }
      let objectProperties = extractPropertiesSchema(from: schemaJSON)
      for nestedSchema in objectProperties.values {
        if propertyCanBearChildren(
          nestedSchema,
          classifiedType: classifySchema(nestedSchema),
          depth: depth + 1
        ) {
          return true
        }
      }
      return false
    }
  }

  /// Resolves a component definition into a concrete ``Node``.
  ///
  /// - Parameters:
  ///   - definitionID: The ID of the component in `components`.
  ///   - instanceID: The unique identifier for this instance in the tree.
  ///   - nodeKey: The interned integer key identifying this instance slot.
  ///   - depth: Depth of this node from the tree root (`0` for root).
  ///   - basePath: The raw data model base path for relative bindings.
  ///   - normalizedScope: Pre-normalized form of `basePath ?? "/"`, if already computed.
  ///   - components: The current map of component models on the surface.
  ///   - data: The current data model JSON snapshot.
  /// - Returns: A resolved node, or `nil` if root is missing.
  private func resolveNode(
    definitionID: String,
    instanceID: String,
    nodeKey: NodeKey = NodeResolver.rootNodeKey,
    depth: Int = 0,
    basePath: String? = nil,
    normalizedScope: String? = nil,
    index: Int? = nil,
    instanceSuffix: String? = nil,
    components: [String: ComponentModel],
    data: JSONValue,
    recurseIntoChildren: Bool = true
  ) -> Node? {
    let effectiveDataPath = normalizedScope ?? (basePath.map(normalizePath) ?? "/")
    let cycleKey = CycleKey(definitionID: definitionID, normalizedScope: effectiveDataPath)
    if activeAncestorCycleKeys?.contains(cycleKey) == true {
      return resolveCyclicNode(
        definitionID: definitionID,
        instanceID: instanceID,
        targetCycleKey: cycleKey,
        basePath: basePath,
        dataContextPath: effectiveDataPath
      )
    }

    guard let component = components[definitionID] else {
      guard nodeKey != Self.rootNodeKey else {
        return nil
      }
      return resolvePendingNode(
        definitionID: definitionID,
        instanceID: instanceID,
        nodeKey: nodeKey,
        cycleKey: cycleKey,
        depth: depth,
        basePath: basePath,
        dataContextPath: effectiveDataPath,
        index: index,
        instanceSuffix: instanceSuffix
      )
    }

    lastResolvedNodeCount += 1
    resolvedInCurrentPass.insert(nodeKey)

    let hadLoadedAncestors = activeAncestorCycleKeys != nil
    let insertedCycleKey = activeAncestorCycleKeys?.insert(cycleKey).inserted ?? false
    let previousComponentKey = currentComponentKey
    let previousCycleKey = currentNodeCycleKey
    let previousDepth = currentNodeDepth
    let previousPropertyPath = currentPropertyPath
    let previousReadValues = currentNodeReadValues
    let previousTemplateCounts = currentNodeTemplateCounts
    let previousChildSlots = currentNodeChildSlots
    let previousFirstChildBaseID = currentNodeFirstChildBaseID
    let previousChildOccurrences = currentNodeChildOccurrences
    let previousAgentCalls = currentNodeAgentCalls
    let previousCyclicKeys = currentNodeCyclicKeys
    let previousCyclicTargetCycleKeys = currentNodeCyclicTargetCycleKeys
    let previousURLCheckInfo = currentURLCheckInfo
    currentComponentKey = nodeKey
    currentNodeCycleKey = cycleKey
    currentNodeDepth = depth
    currentNodeReadValues = [:]
    currentNodeTemplateCounts = [:]
    currentNodeChildSlots = [:]
    currentNodeFirstChildBaseID = nil
    currentNodeChildOccurrences = nil
    currentNodeAgentCalls = []
    currentNodeCyclicKeys = []
    currentNodeCyclicTargetCycleKeys = []
    defer {
      if !hadLoadedAncestors {
        activeAncestorCycleKeys = nil
      } else if insertedCycleKey {
        activeAncestorCycleKeys?.remove(cycleKey)
      }
      currentComponentKey = previousComponentKey
      currentNodeCycleKey = previousCycleKey
      currentNodeDepth = previousDepth
      currentPropertyPath = previousPropertyPath
      currentNodeReadValues = previousReadValues
      currentNodeTemplateCounts = previousTemplateCounts
      currentNodeChildSlots = previousChildSlots
      currentNodeFirstChildBaseID = previousFirstChildBaseID
      currentNodeChildOccurrences = previousChildOccurrences
      currentNodeAgentCalls = previousAgentCalls
      currentNodeCyclicKeys = previousCyclicKeys
      currentNodeCyclicTargetCycleKeys = previousCyclicTargetCycleKeys
      currentURLCheckInfo = previousURLCheckInfo
    }

    let type = component.type
    let effectiveCatalogID = component.catalogID ?? defaultCatalogID
    let targetCatalog = getCatalog(id: effectiveCatalogID)
    currentURLCheckInfo = URLCheckInfo(
      surfaceID: surfaceID,
      catalogID: targetCatalog?.id ?? effectiveCatalogID,
      componentType: type,
      componentID: definitionID
    )
    let isRegisteredType = targetCatalog?.components[type] != nil
    let nodeState: NodeState = isRegisteredType ? .resolved : .unknownType
    if !isRegisteredType {
      let catalogLabel = targetCatalog?.id ?? effectiveCatalogID ?? "none"
      reportResolutionError(
        code: "UNKNOWN_COMPONENT_TYPE",
        message: "Component '\(definitionID)' has type '\(type)', which is not in catalog "
          + "'\(catalogLabel)'.",
        dedupeKey: "UNKNOWN_COMPONENT_TYPE:\(definitionID)@\(effectiveDataPath)",
        sharedAcrossNodes: true
      )
    }

    let cached = cachedSchema(for: type, catalogID: effectiveCatalogID, catalog: targetCatalog)

    // An unknown-type node stays inert like the `pending` and `cyclic` placeholders: its
    // properties are not resolved, so it reads no data, makes no calls and has no children.
    let resolvesProperties = nodeState == .resolved
    var componentChecks: [ResolvedCheck] = []
    var preResolvedChecksByKey: [String: [ResolvedCheck]] = [:]
    var resolvedProperties: [String: any Resolved] = [:]
    if resolvesProperties {
      for (key, val) in component.properties where cached.classifiedTypes[key] == .checks {
        currentPropertyPath = key
        let resolved = resolveChecks(val, basePath: basePath, index: index, data: data)
        preResolvedChecksByKey[key] = resolved
        componentChecks.append(contentsOf: resolved)
      }

      resolvedProperties.reserveCapacity(component.properties.count)
      if cached.hasMultipleChildBearingProperties && component.properties.count > 1 {
        for key in component.properties.keys.sorted() {
          if let val = component.properties[key],
            let resolvedVal = resolveNodeProperty(
              key: key,
              value: val,
              cached: cached,
              preResolvedChecksByKey: preResolvedChecksByKey,
              basePath: basePath,
              index: index,
              instanceSuffix: instanceSuffix,
              definitionID: definitionID,
              components: components,
              data: data,
              checks: componentChecks,
              recurseIntoChildren: recurseIntoChildren
            )
          {
            resolvedProperties[key] = resolvedVal
          }
        }
      } else {
        for (key, val) in component.properties {
          if let resolvedVal = resolveNodeProperty(
            key: key,
            value: val,
            cached: cached,
            preResolvedChecksByKey: preResolvedChecksByKey,
            basePath: basePath,
            index: index,
            instanceSuffix: instanceSuffix,
            definitionID: definitionID,
            components: components,
            data: data,
            checks: componentChecks,
            recurseIntoChildren: recurseIntoChildren
          ) {
            resolvedProperties[key] = resolvedVal
          }
        }
      }
    }

    let record = NodeResolutionRecord(
      nodeKey: nodeKey,
      cycleKey: cycleKey,
      depth: depth,
      definitionID: definitionID,
      instanceID: instanceID,
      basePath: basePath,
      normalizedScope: effectiveDataPath,
      index: index,
      instanceSuffix: instanceSuffix,
      componentSnapshot: component,
      readValues: currentNodeReadValues ?? [:],
      templateCounts: currentNodeTemplateCounts ?? [:],
      childSlots: currentNodeChildSlots ?? [:],
      agentCalls: currentNodeAgentCalls ?? [],
      cyclicKeys: currentNodeCyclicKeys ?? [],
      cyclicTargetCycleKeys: currentNodeCyclicTargetCycleKeys ?? []
    )
    registerNodeDependencies(record)

    if let existing = activeNodes[nodeKey],
      existing.state == nodeState
        && existing.type == type
        && existing.catalogID == effectiveCatalogID
        && existing.componentID == definitionID
    {
      existing.updateProperties(resolvedProperties, metadata: component.metadata)
      return existing
    }

    let node = Node(
      id: instanceID,
      componentID: definitionID,
      type: type,
      catalogID: effectiveCatalogID,
      state: nodeState,
      scopeKey: basePath,
      dataContextPath: effectiveDataPath,
      properties: resolvedProperties,
      metadata: component.metadata,
      protocolVersion: effectiveProtocolVersion
    )
    recordNodeReplacementIfNeeded(for: nodeKey, newNode: node)
    setActiveNode(node, for: nodeKey)
    return node
  }

  private func resolveNodeProperty(
    key: String,
    value: JSONValue,
    cached: CachedComponentSchema,
    preResolvedChecksByKey: [String: [ResolvedCheck]],
    basePath: String?,
    index: Int?,
    instanceSuffix: String?,
    definitionID: String,
    components: [String: ComponentModel],
    data: JSONValue,
    checks: [ResolvedCheck],
    recurseIntoChildren: Bool
  ) -> (any Resolved)? {
    if let preResolved = preResolvedChecksByKey[key] {
      return preResolved
    }
    let propSchema = cached.propertiesSchema[key] ?? .boolean(true)
    let propType = cached.classifiedTypes[key] ?? .standard
    return resolveProperty(
      value: value,
      schema: propSchema,
      type: propType,
      basePath: basePath,
      index: index,
      instanceSuffix: instanceSuffix,
      componentID: definitionID,
      propertyKey: key,
      slotLocation: SlotLocation(property: key),
      components: components,
      data: data,
      checks: checks,
      recurseIntoChildren: recurseIntoChildren,
      defs: cached.defs,
      urlAnnotation: cached.urlAnnotations[key],
      isHostURLOverride: cached.hostURLOverrides.contains(key)
    )
  }

  /// Escapes delimiter characters (`~`, `#`, `[`, `]`, `>`, `@`) in a single pass so literal
  /// component IDs cannot collide with `#<n>` occurrence suffixes.
  private static func escapeIDPart(_ part: String) -> String {
    let utf8 = part.utf8
    guard
      let firstSpecialIndex = utf8.firstIndex(where: { byte in
        byte == UInt8(ascii: "~") || byte == UInt8(ascii: "#") || byte == UInt8(ascii: "[")
          || byte == UInt8(ascii: "]") || byte == UInt8(ascii: ">")
          || byte == UInt8(ascii: "@")
      })
    else {
      return part
    }
    var result: [UInt8] = []
    result.reserveCapacity(utf8.count + 4)
    result.append(contentsOf: utf8[..<firstSpecialIndex])
    for byte in utf8[firstSpecialIndex...] {
      switch byte {
      case UInt8(ascii: "~"):
        result.append(UInt8(ascii: "~"))
        result.append(UInt8(ascii: "0"))
      case UInt8(ascii: "#"):
        result.append(UInt8(ascii: "~"))
        result.append(UInt8(ascii: "1"))
      case UInt8(ascii: "["):
        result.append(UInt8(ascii: "~"))
        result.append(UInt8(ascii: "2"))
      case UInt8(ascii: "]"):
        result.append(UInt8(ascii: "~"))
        result.append(UInt8(ascii: "3"))
      case UInt8(ascii: ">"):
        result.append(UInt8(ascii: "~"))
        result.append(UInt8(ascii: "4"))
      case UInt8(ascii: "@"):
        result.append(UInt8(ascii: "~"))
        result.append(UInt8(ascii: "5"))
      default:
        result.append(byte)
      }
    }
    return String(decoding: result, as: UTF8.self)
  }

  private func nextChildOccurrence(for baseID: String) -> Int {
    if var occurrences = currentNodeChildOccurrences {
      currentNodeChildOccurrences = nil
      let occurrence = occurrences[baseID, default: 0]
      occurrences[baseID] = occurrence + 1
      currentNodeChildOccurrences = occurrences
      return occurrence
    }
    if let firstBaseID = currentNodeFirstChildBaseID {
      currentNodeFirstChildBaseID = nil
      var occurrences: [String: Int] = [:]
      occurrences.reserveCapacity(4)
      occurrences[firstBaseID] = 1
      let occurrence = occurrences[baseID, default: 0]
      occurrences[baseID] = occurrence + 1
      currentNodeChildOccurrences = occurrences
      return occurrence
    }
    currentNodeFirstChildBaseID = baseID
    return 0
  }

  private func resolvePendingNode(
    definitionID: String,
    instanceID: String,
    nodeKey: NodeKey,
    cycleKey: CycleKey,
    depth: Int,
    basePath: String?,
    dataContextPath: String,
    index: Int?,
    instanceSuffix: String?
  ) -> Node {
    resolvedInCurrentPass.insert(nodeKey)
    let record = NodeResolutionRecord(
      nodeKey: nodeKey,
      cycleKey: cycleKey,
      depth: depth,
      definitionID: definitionID,
      instanceID: instanceID,
      basePath: basePath,
      normalizedScope: dataContextPath,
      index: index,
      instanceSuffix: instanceSuffix,
      componentSnapshot: nil,
      readValues: [:],
      templateCounts: [:],
      agentCalls: []
    )
    registerNodeDependencies(record)

    if let existing = activeNodes[nodeKey], existing.state == .pending {
      return existing
    }
    let node = Node.pending(id: instanceID, scopeKey: basePath, dataContextPath: dataContextPath)
    recordNodeReplacementIfNeeded(for: nodeKey, newNode: node)
    setActiveNode(node, for: nodeKey)
    return node
  }

  private func resolveCyclicNode(
    definitionID: String,
    instanceID: String,
    targetCycleKey: CycleKey,
    basePath: String?,
    dataContextPath: String
  ) -> Node {
    // Every descendant that repeats this ancestor closes the same cycle, so the report is
    // shared and keyed by the repeated component and data path, as in the other core SDKs.
    let dedupeKey =
      "CYCLIC_REFERENCE:\(targetCycleKey.definitionID)@\(targetCycleKey.normalizedScope)"
    reportResolutionError(
      code: "CYCLIC_REFERENCE",
      message: "Component '\(definitionID)' at '\(dataContextPath)' is referenced by one of its "
        + "own descendants; omitting the reference.",
      dedupeKey: dedupeKey,
      sharedAcrossNodes: true
    )
    // Each reference that closes a cycle gets its own placeholder, so two slots that repeat the
    // same ancestor never share one node.
    let propertyPath = currentPropertyPath ?? ""
    let baseID = Self.escapeIDPart(instanceID)
    let occurrence = nextChildOccurrence(for: baseID)
    let effectiveID = occurrence == 0 ? baseID : "\(baseID)#\(occurrence + 1)"
    let cyclicKey = CyclicNodeKey(
      parentNodeKey: currentComponentKey ?? Self.noNodeKey,
      propertyPath: propertyPath,
      definitionID: definitionID,
      instanceID: instanceID,
      normalizedScope: dataContextPath,
      occurrence: occurrence
    )
    currentNodeCyclicKeys?.append(cyclicKey)
    currentNodeCyclicTargetCycleKeys?.insert(targetCycleKey)
    if let existing = activeCyclicNodes[cyclicKey] {
      return existing
    }
    let node = Node.cyclic(id: effectiveID, scopeKey: basePath, dataContextPath: dataContextPath)
    activeCyclicNodes[cyclicKey] = node
    return node
  }

  private func resolveChildReference(
    definitionID childID: String,
    instanceID childInstanceID: String,
    slot: NodeBox.ChildSlot,
    basePath: String?,
    normalizedScope preNormalizedScope: String? = nil,
    precomputedIdentity: ComponentIdentity?? = nil,
    index: Int?,
    instanceSuffix: String?,
    components: [String: ComponentModel],
    data: JSONValue,
    recurseIntoChildren: Bool
  ) -> Node? {
    let resolvedScope = preNormalizedScope ?? (basePath.map(normalizePath) ?? "/")
    let childCycleKey = CycleKey(definitionID: childID, normalizedScope: resolvedScope)
    if ensureActiveAncestorCycleKeysLoaded().contains(childCycleKey) {
      return resolveCyclicNode(
        definitionID: childID,
        instanceID: childInstanceID,
        targetCycleKey: childCycleKey,
        basePath: basePath,
        dataContextPath: resolvedScope
      )
    }

    let parentNodeKey = currentComponentKey ?? Self.rootNodeKey
    let propertyPath = currentPropertyPath ?? ""
    let baseID = Self.escapeIDPart(childInstanceID)
    let occurrence = nextChildOccurrence(for: baseID)
    let effectiveInstanceID = occurrence == 0 ? baseID : "\(baseID)#\(occurrence + 1)"
    let spec = ChildNodeKeySpec(
      parentNodeKey: parentNodeKey,
      propertyPath: propertyPath,
      definitionID: childID,
      instanceID: childInstanceID,
      normalizedScope: resolvedScope,
      occurrence: occurrence
    )
    let childNodeKey = internChildNodeKey(spec)

    let childIdentity = precomputedIdentity ?? componentIdentity(for: childID, in: components)
    let existingRecord = nodeRecords[childNodeKey]
    let expectedState = childIdentity?.state ?? .pending
    let expectedType = childIdentity?.type ?? "Placeholder"
    if !recurseIntoChildren,
      let existing = activeNodes[childNodeKey],
      let existingRecord,
      existingRecord.definitionID == childID,
      existingRecord.instanceID == effectiveInstanceID,
      existingRecord.basePath == basePath,
      existingRecord.index == index,
      existingRecord.instanceSuffix == instanceSuffix,
      existing.state == expectedState,
      existing.type == expectedType && existing.catalogID == childIdentity?.catalogID
    {
      currentNodeChildSlots?[childNodeKey] = slot
      return existing
    }

    let shouldRecurse =
      recurseIntoChildren
      || (existingRecord != nil
        && (existingRecord?.basePath != basePath
          || existingRecord?.index != index
          || existingRecord?.instanceSuffix != instanceSuffix))
    if let childNode = resolveNode(
      definitionID: childID,
      instanceID: effectiveInstanceID,
      nodeKey: childNodeKey,
      depth: currentNodeDepth + 1,
      basePath: basePath,
      normalizedScope: resolvedScope,
      index: index,
      instanceSuffix: instanceSuffix,
      components: components,
      data: data,
      recurseIntoChildren: shouldRecurse
    ) {
      currentNodeChildSlots?[childNodeKey] = slot
      return childNode
    }
    return nil
  }

  // MARK: - Property Classification & Extraction

  private enum PropertyType {
    case dynamicBoolean
    case dynamicString
    case dynamicNumber
    case dynamicValue
    case dynamicStringList
    case checks
    case action
    case childList
    case componentID
    case number
    case integer
    case standard
  }

  private static let refPropertyTypes: [String: PropertyType] = [
    "DynamicBoolean": .dynamicBoolean,
    "DynamicString": .dynamicString,
    "DynamicNumber": .dynamicNumber,
    "DynamicValue": .dynamicValue,
    "DynamicStringList": .dynamicStringList,
    "DataBinding": .dynamicValue,
    "FunctionCall": .dynamicValue,
    "CheckRule": .checks,
    "Checkable": .checks,
    "Action": .action,
    "ChildList": .childList,
    "Child": .componentID,
    "ComponentId": .componentID,
  ]

  private func classifySchema(_ schemaJSON: JSONValue) -> PropertyType {
    if let ref = schemaJSON["$ref"]?.stringValue,
      let typeName = ref.split(separator: "/").last.map(String.init),
      let matched = Self.refPropertyTypes[typeName]
    {
      return matched
    }
    if let composite = classifyCompositeSchema(schemaJSON) {
      return composite
    }
    if let items = schemaJSON["items"], classifySchema(items) == .checks {
      return .checks
    }
    return classifyNumericTypeSchema(schemaJSON)
  }

  private func classifyCompositeSchema(_ schemaJSON: JSONValue) -> PropertyType? {
    for keyword in ["oneOf", "anyOf"] {
      guard let subSchemas = schemaJSON[keyword]?.arrayValue else { continue }
      if let classified = classifyUnionSchemas(subSchemas) {
        return classified
      }
    }
    if let allOf = schemaJSON["allOf"]?.arrayValue {
      for sub in allOf {
        let type = classifySchema(sub)
        if type != .standard { return type }
      }
    }
    return nil
  }

  private func classifyUnionSchemas(_ subSchemas: [JSONValue]) -> PropertyType? {
    var firstDynamic: PropertyType?
    var firstNonDynamicSpecial: PropertyType?
    var nonNullLiteralTypes: Set<String> = []
    var hasUntypedLiteralBranch = false

    for sub in subSchemas {
      let classified = classifySchema(sub)
      switch classified {
      case .dynamicBoolean, .dynamicString, .dynamicNumber, .dynamicValue,
        .dynamicStringList:
        if firstDynamic == nil { firstDynamic = classified }
        continue
      case .checks, .action, .childList, .componentID:
        if firstNonDynamicSpecial == nil { firstNonDynamicSpecial = classified }
        continue
      case .number:
        if firstNonDynamicSpecial == nil { firstNonDynamicSpecial = .number }
        nonNullLiteralTypes.insert("number")
        continue
      case .integer:
        if firstNonDynamicSpecial == nil { firstNonDynamicSpecial = .integer }
        nonNullLiteralTypes.insert("integer")
        continue
      case .standard:
        break
      }
      if sub["type"]?.stringValue == "null" { continue }
      if let typeStr = sub["type"]?.stringValue {
        nonNullLiteralTypes.insert(typeStr)
      } else if let types = sub["type"]?.arrayValue {
        let strs = types.compactMap(\.stringValue).filter { $0 != "null" }
        nonNullLiteralTypes.formUnion(strs)
      } else if sub["properties"] != nil {
        nonNullLiteralTypes.insert("object")
      } else {
        hasUntypedLiteralBranch = true
      }
    }

    guard let dynamicType = firstDynamic else {
      return firstNonDynamicSpecial
    }
    if dynamicType != .dynamicValue { return dynamicType }
    if !hasUntypedLiteralBranch && !nonNullLiteralTypes.isEmpty {
      if nonNullLiteralTypes == ["boolean"] { return .dynamicBoolean }
      if nonNullLiteralTypes == ["string"] { return .dynamicString }
      if nonNullLiteralTypes.isSubset(of: ["number", "integer"]) { return .dynamicNumber }
    }
    return .dynamicValue
  }

  private func classifyNumericTypeSchema(_ schemaJSON: JSONValue) -> PropertyType {
    if let type = schemaJSON["type"]?.stringValue {
      if type == "number" { return .number }
      if type == "integer" { return .integer }
    } else if let types = schemaJSON["type"]?.arrayValue {
      let typeStrings = types.compactMap(\.stringValue)
      if typeStrings.contains("number") { return .number }
      if typeStrings.contains("integer") { return .integer }
    }
    return .standard
  }

  private static let maxSchemaTraversalDepth = 16

  private func extractPropertiesSchema(
    from schemaJSON: JSONValue,
    defs: OrderedDictionary<String, JSONValue>? = nil,
    visitedRefs: Set<String> = [],
    depth: Int = 0
  ) -> [String: JSONValue] {
    guard depth < Self.maxSchemaTraversalDepth else { return [:] }
    var result: [String: JSONValue] = [:]
    if let props = schemaJSON["properties"]?.objectValue {
      for (k, v) in props {
        result[k] = v
      }
    }
    if let ref = schemaJSON["$ref"]?.stringValue,
      !visitedRefs.contains(ref),
      let def = URLSchema.localDef(for: ref, in: defs) ?? lookupCommonDef(ref: ref)
    {
      let nextVisited = visitedRefs.union([ref])
      result.merge(
        extractPropertiesSchema(from: def, defs: defs, visitedRefs: nextVisited, depth: depth + 1)
      ) { old, new in
        URLSchema.mergingAnnotation(of: old, into: new, defs: defs)
      }
    }
    for keyword in ["allOf", "oneOf", "anyOf"] {
      for subSchema in schemaJSON[keyword]?.arrayValue ?? [] {
        // A URL mark in one branch survives a branch that lists the property without one.
        result.merge(
          extractPropertiesSchema(
            from: subSchema, defs: defs, visitedRefs: visitedRefs, depth: depth + 1)
        ) { old, new in
          URLSchema.mergingAnnotation(of: old, into: new, defs: defs)
        }
      }
    }
    return result
  }

  private func extractItemsSchema(
    from schemaJSON: JSONValue,
    defs: OrderedDictionary<String, JSONValue>? = nil,
    visitedRefs: Set<String> = [],
    depth: Int = 0
  ) -> JSONValue? {
    guard depth < Self.maxSchemaTraversalDepth else { return nil }
    var found: JSONValue? = schemaJSON["items"]
    if let ref = schemaJSON["$ref"]?.stringValue,
      !visitedRefs.contains(ref),
      let def = URLSchema.localDef(for: ref, in: defs) ?? lookupCommonDef(ref: ref),
      let refItems = extractItemsSchema(
        from: def, defs: defs, visitedRefs: visitedRefs.union([ref]), depth: depth + 1)
    {
      found =
        found.map { URLSchema.mergingAnnotation(of: $0, into: refItems, defs: defs) }
        ?? refItems
    }
    for keyword in ["allOf", "oneOf", "anyOf"] {
      for subSchema in schemaJSON[keyword]?.arrayValue ?? [] {
        if let branchItems = extractItemsSchema(
          from: subSchema, defs: defs, visitedRefs: visitedRefs, depth: depth + 1)
        {
          found =
            found.map { URLSchema.mergingAnnotation(of: $0, into: branchItems, defs: defs) }
            ?? branchItems
        }
      }
    }
    return found
  }

  private func extractAdditionalPropertiesSchema(
    from schemaJSON: JSONValue,
    defs: OrderedDictionary<String, JSONValue>? = nil,
    visitedRefs: Set<String> = [],
    depth: Int = 0
  ) -> JSONValue? {
    guard depth < Self.maxSchemaTraversalDepth else { return nil }
    var found: JSONValue? =
      schemaJSON["additionalProperties"]?.objectValue != nil
      ? schemaJSON["additionalProperties"] : nil
    if let ref = schemaJSON["$ref"]?.stringValue,
      !visitedRefs.contains(ref),
      let def = URLSchema.localDef(for: ref, in: defs) ?? lookupCommonDef(ref: ref),
      let refAddl = extractAdditionalPropertiesSchema(
        from: def, defs: defs, visitedRefs: visitedRefs.union([ref]), depth: depth + 1)
    {
      found =
        found.map { URLSchema.mergingAnnotation(of: $0, into: refAddl, defs: defs) }
        ?? refAddl
    }
    for keyword in ["allOf", "oneOf", "anyOf"] {
      for subSchema in schemaJSON[keyword]?.arrayValue ?? [] {
        if let branchAddl = extractAdditionalPropertiesSchema(
          from: subSchema, defs: defs, visitedRefs: visitedRefs, depth: depth + 1)
        {
          found =
            found.map { URLSchema.mergingAnnotation(of: $0, into: branchAddl, defs: defs) }
            ?? branchAddl
        }
      }
    }
    return found
  }

  private func lookupCommonDef(ref: String) -> JSONValue? {
    let typeName = ref.split(separator: "/").last.map(String.init) ?? ""
    return A2UICommonSchema.v10Document["$defs"]?.objectValue?[typeName]
      ?? A2UICommonSchema.document["$defs"]?.objectValue?[typeName]
  }

  // MARK: - Property Resolution

  private func resolveProperty(
    value: JSONValue,
    schema: JSONValue,
    type: PropertyType,
    basePath: String?,
    index: Int? = nil,
    instanceSuffix: String? = nil,
    componentID: String,
    propertyKey: String,
    slotLocation: SlotLocation,
    components: [String: ComponentModel],
    data: JSONValue,
    checks: [ResolvedCheck] = [],
    recurseIntoChildren: Bool = true,
    defs: OrderedDictionary<String, JSONValue>? = nil,
    urlAnnotation: URLContextAnnotation? = nil,
    isHostURLOverride: Bool = false
  ) -> (any Resolved)? {
    let previousPropertyPath = currentPropertyPath
    currentPropertyPath = propertyKey
    defer {
      currentPropertyPath = previousPropertyPath
    }
    let resolved: (any Resolved)?
    switch type {
    case .dynamicBoolean:
      resolved = resolveDynamicBoolean(value, basePath: basePath, index: index, data: data)
    case .dynamicString:
      resolved = resolveDynamicString(value, basePath: basePath, index: index, data: data)
    case .dynamicNumber:
      resolved = resolveDynamicNumber(value, basePath: basePath, index: index, data: data)
    case .dynamicValue:
      resolved = resolveDynamicValueBinding(value, basePath: basePath, index: index, data: data)
    case .dynamicStringList:
      resolved = resolveDynamicStringList(value, basePath: basePath, index: index, data: data)
    case .checks:
      resolved = resolveChecks(value, basePath: basePath, index: index, data: data)
    case .action:
      resolved = resolveAction(
        value,
        checks: checks,
        basePath: basePath,
        index: index,
        componentID: componentID,
        data: data
      )
    case .childList:
      resolved = resolveChildList(
        value,
        basePath: basePath,
        index: index,
        instanceSuffix: instanceSuffix,
        componentID: componentID,
        slotLocation: slotLocation,
        components: components,
        data: data,
        recurseIntoChildren: recurseIntoChildren
      )
    case .componentID:
      resolved = resolveComponentIDProperty(
        value: value,
        slotLocation: slotLocation,
        basePath: basePath,
        index: index,
        instanceSuffix: instanceSuffix,
        components: components,
        data: data,
        recurseIntoChildren: recurseIntoChildren
      )
    case .number:
      resolved = value.doubleValue
    case .integer:
      resolved = value.intValue
    case .standard:
      resolved = resolveStandardProperty(
        value: value,
        schema: schema,
        basePath: basePath,
        index: index,
        instanceSuffix: instanceSuffix,
        componentID: componentID,
        propertyKey: propertyKey,
        slotLocation: slotLocation,
        components: components,
        data: data,
        checks: checks,
        recurseIntoChildren: recurseIntoChildren,
        defs: defs,
        urlAnnotation: urlAnnotation,
        isHostURLOverride: isHostURLOverride
      )
    }
    if isHostURLOverride, urlAnnotation == .notURL {
      return resolved
    }
    if resolved is ResolvedArray {
      // `resolveStandardArrayProperty` already merged any outer annotation with `items`.
      return resolved
    }
    if let urlContext = urlAnnotation?.urlContext {
      return filterURL(resolved, context: urlContext, propertyPath: propertyKey)
    }
    return filterNestedURLs(in: resolved, schema: schema, defs: defs, propertyPath: propertyKey)
  }

  private func resolveComponentIDProperty(
    value: JSONValue,
    slotLocation: SlotLocation,
    basePath: String?,
    index: Int?,
    instanceSuffix: String?,
    components: [String: ComponentModel],
    data: JSONValue,
    recurseIntoChildren: Bool = true
  ) -> (any Resolved)? {
    guard let childID = value.stringValue else { return nil }
    let effectiveSuffix = instanceSuffix ?? index.map { "\($0)" }
    let childInstanceID = effectiveSuffix.map { "\(childID)_\($0)" } ?? childID
    return resolveChildReference(
      definitionID: childID,
      instanceID: childInstanceID,
      slot: slotLocation.makeSlot(),
      basePath: basePath,
      index: index,
      instanceSuffix: effectiveSuffix,
      components: components,
      data: data,
      recurseIntoChildren: recurseIntoChildren
    )
  }

  private func resolveStandardProperty(
    value: JSONValue,
    schema: JSONValue,
    basePath: String?,
    index: Int?,
    instanceSuffix: String?,
    componentID: String,
    propertyKey: String,
    slotLocation: SlotLocation,
    components: [String: ComponentModel],
    data: JSONValue,
    checks: [ResolvedCheck],
    recurseIntoChildren: Bool = true,
    defs: OrderedDictionary<String, JSONValue>? = nil,
    urlAnnotation: URLContextAnnotation? = nil,
    isHostURLOverride: Bool = false
  ) -> (any Resolved)? {
    if let array = value.arrayValue {
      return resolveStandardArrayProperty(
        array: array,
        rawValue: value,
        schema: schema,
        basePath: basePath,
        index: index,
        instanceSuffix: instanceSuffix,
        componentID: componentID,
        propertyKey: propertyKey,
        slotLocation: slotLocation,
        components: components,
        data: data,
        checks: checks,
        recurseIntoChildren: recurseIntoChildren,
        defs: defs,
        outerURLAnnotation: urlAnnotation,
        isHostURLOverride: isHostURLOverride
      )
    }
    if let object = value.objectValue {
      let objectProperties = extractPropertiesSchema(from: schema, defs: defs)
      let additionalPropsSchema = extractAdditionalPropertiesSchema(from: schema, defs: defs)
      if !objectProperties.isEmpty || additionalPropsSchema != nil {
        return resolveStandardObjectProperty(
          object: object,
          objectProperties: objectProperties,
          additionalPropertiesSchema: additionalPropsSchema,
          basePath: basePath,
          index: index,
          instanceSuffix: instanceSuffix,
          componentID: componentID,
          propertyKey: propertyKey,
          slotLocation: slotLocation,
          components: components,
          data: data,
          checks: checks,
          recurseIntoChildren: recurseIntoChildren,
          defs: defs
        )
      }
    }
    return resolvePrimitiveValue(value)
  }

  private func resolveStandardArrayProperty(
    array: [JSONValue],
    rawValue: JSONValue,
    schema: JSONValue,
    basePath: String?,
    index: Int?,
    instanceSuffix: String?,
    componentID: String,
    propertyKey: String,
    slotLocation: SlotLocation,
    components: [String: ComponentModel],
    data: JSONValue,
    checks: [ResolvedCheck],
    recurseIntoChildren: Bool = true,
    defs: OrderedDictionary<String, JSONValue>? = nil,
    outerURLAnnotation: URLContextAnnotation? = nil,
    isHostURLOverride: Bool = false
  ) -> (any Resolved)? {
    let itemsSchema = extractItemsSchema(from: schema, defs: defs) ?? .boolean(true)
    let itemType = classifySchema(itemsSchema)
    if itemType == .checks {
      return resolveChecks(rawValue, basePath: basePath, index: index, data: data)
    }
    let itemAnnotation: URLContextAnnotation?
    if isHostURLOverride, outerURLAnnotation == .notURL {
      itemAnnotation = .notURL
    } else if isHostURLOverride, let outerURLAnnotation {
      itemAnnotation = outerURLAnnotation
    } else {
      itemAnnotation = URLSchema.stricter(
        outerURLAnnotation,
        URLSchema.effectiveAnnotation(of: itemsSchema, defs: defs)
      )
    }
    let itemHasURLContext = itemAnnotation?.urlContext != nil
    var resolvedArray: [any Resolved] = []
    resolvedArray.reserveCapacity(array.count)
    for (itemIndex, item) in array.enumerated() {
      let itemSlotLocation = slotLocation.appending(.arrayIndex(resolvedArray.count))
      if let resolved = resolveProperty(
        value: item,
        schema: itemsSchema,
        type: itemType,
        basePath: basePath,
        index: index,
        instanceSuffix: instanceSuffix,
        componentID: componentID,
        propertyKey: "\(propertyKey)/\(itemIndex)",
        slotLocation: itemSlotLocation,
        components: components,
        data: data,
        checks: checks,
        recurseIntoChildren: recurseIntoChildren,
        defs: defs,
        urlAnnotation: itemAnnotation,
        isHostURLOverride: isHostURLOverride && outerURLAnnotation == .notURL
      ) {
        // Blocked strings in a marked list are omitted rather than replaced with null.
        if itemHasURLContext, item != .null, (resolved as? JSONValue) == .null {
          continue
        }
        resolvedArray.append(resolved)
      } else if item == .null {
        resolvedArray.append(item)
      }
    }
    return ResolvedArray(resolvedArray)
  }

  private func resolveStandardObjectProperty(
    object: OrderedDictionary<String, JSONValue>,
    objectProperties: [String: JSONValue],
    additionalPropertiesSchema: JSONValue? = nil,
    basePath: String?,
    index: Int?,
    instanceSuffix: String?,
    componentID: String,
    propertyKey: String,
    slotLocation: SlotLocation,
    components: [String: ComponentModel],
    data: JSONValue,
    checks: [ResolvedCheck],
    recurseIntoChildren: Bool = true,
    defs: OrderedDictionary<String, JSONValue>? = nil
  ) -> ResolvedDictionary {
    var resolvedObject: [String: any Resolved] = [:]
    let bindingKey = atLeastV10 ? "@path" : "path"
    for (key, propertyValue) in object {
      let nestedPropSchema = objectProperties[key] ?? additionalPropertiesSchema ?? .boolean(true)
      let classified = classifySchema(nestedPropSchema)
      let nestedPropType: PropertyType =
        (classified == .standard && propertyValue.objectValue?[bindingKey] != nil)
        ? .dynamicValue : classified
      if let resolvedValue = resolveProperty(
        value: propertyValue,
        schema: nestedPropSchema,
        type: nestedPropType,
        basePath: basePath,
        index: index,
        instanceSuffix: instanceSuffix,
        componentID: componentID,
        propertyKey: "\(propertyKey)/\(key)",
        slotLocation: slotLocation.appending(.key(key)),
        components: components,
        data: data,
        checks: checks,
        recurseIntoChildren: recurseIntoChildren,
        defs: defs,
        urlAnnotation: URLSchema.effectiveAnnotation(of: nestedPropSchema, defs: defs)
      ) {
        resolvedObject[key] = resolvedValue
      }
    }
    return ResolvedDictionary(resolvedObject)
  }

  private func resolvePrimitiveValue(_ value: JSONValue) -> (any Resolved)? {
    switch value {
    case .string(let str): return str
    case .boolean(let b): return b
    case .number(let n): return n
    case .integer(let i): return i
    case .null: return nil
    default: return value
    }
  }

  // MARK: - Dynamic Value Evaluation

  private func evaluateDynamicValue(
    _ value: JSONValue,
    basePath: String?,
    index: Int? = nil,
    userActivation: Bool = false
  ) -> JSONValue {
    let currentData = dataModel.data
    let previousReadHook = dataModel.onReadPath
    if currentNodeReadValues != nil {
      dataModel.onReadPath = { [weak self] path in
        self?.recordReadPath(path, in: currentData)
      }
    }
    defer {
      dataModel.onReadPath = previousReadHook
    }
    let context = DataContext(
      dataModel: dataModel,
      path: basePath ?? "",
      functionHandler: self,
      protocolVersion: effectiveProtocolVersion,
      index: index,
      isUserActivated: userActivation
    )
    return context.resolveDynamicValue(value)
  }

  private func coerceToString(_ value: JSONValue?) -> String? {
    guard let value, value != .null else { return nil }
    switch value {
    case .string(let s):
      return s
    case .integer(let i):
      return String(i)
    case .number(let d):
      return d.ecmaScriptString
    case .boolean(let b):
      return b ? "true" : "false"
    default:
      if let encoded = try? JSONEncoder().encode(value),
        let str = String(data: encoded, encoding: .utf8)
      {
        return str
      }
      return "\(value)"
    }
  }

  // MARK: - Dynamic Type-Specific Resolvers

  /// Writes a two-way binding's new value to the data model.
  ///
  /// A write the data model rejects, such as a child path under a primitive value, leaves the
  /// data model unchanged and is reported to the action handler as a `DATA_ERROR`.
  private func writeBinding(_ path: String, value: JSONValue?) {
    // A binding held by a view that outlives a deleted surface must not write to it.
    guard !isDisposed else { return }
    do {
      try dataModel.setThrowing(path, value: value)
    } catch {
      let rendererError = MessageErrorMapper.map(
        error,
        surfaceID: surfaceID,
        version: effectiveProtocolVersion ?? .v09
      )
      actionHandler?.handle(error: rendererError, from: surfaceID)
    }
  }

  private func resolveDynamicBoolean(
    _ value: JSONValue,
    basePath: String?,
    index: Int? = nil,
    data: JSONValue
  ) -> DataBinding<Bool> {
    let bindingKey = atLeastV10 ? "@path" : "path"
    if let dict = value.dictionaryValue,
      let pathStr = dict[bindingKey]?.stringValue
    {
      let absPath = JSONValue.absolutePath(for: pathStr, in: basePath)
      let resolvedValue = readData(absPath, from: data)?.coercedDynamicBoolean ?? false
      return DataBinding<Bool>(
        identity: .path(absPath),
        value: resolvedValue,
        set: { [weak self] newValue in
          self?.writeBinding(absPath, value: .boolean(newValue))
        }
      )
    }
    let resolvedValue = evaluateDynamicValue(
      value, basePath: basePath, index: index
    ).coercedDynamicBoolean
    return DataBinding<Bool>(
      identity: .literal(value),
      value: resolvedValue,
      set: { _ in }
    )
  }

  private func resolveDynamicString(
    _ value: JSONValue,
    basePath: String?,
    index: Int? = nil,
    data: JSONValue
  ) -> DataBinding<String> {
    let bindingKey = atLeastV10 ? "@path" : "path"
    if let dict = value.dictionaryValue,
      let pathStr = dict[bindingKey]?.stringValue
    {
      let absPath = JSONValue.absolutePath(for: pathStr, in: basePath)
      let resolvedValue = coerceToString(readData(absPath, from: data))
      return DataBinding<String>(
        identity: .path(absPath),
        value: resolvedValue,
        set: { [weak self] newValue in
          self?.writeBinding(absPath, value: .string(newValue))
        }
      )
    }
    let evaluated = evaluateDynamicValue(value, basePath: basePath, index: index)
    let resolvedValue = coerceToString(evaluated)
    return DataBinding<String>(
      identity: .literal(value),
      value: resolvedValue,
      set: { _ in }
    )
  }

  private func resolveDynamicNumber(
    _ value: JSONValue,
    basePath: String?,
    index: Int? = nil,
    data: JSONValue
  ) -> DataBinding<Double> {
    let bindingKey = atLeastV10 ? "@path" : "path"
    if let dict = value.dictionaryValue,
      let pathStr = dict[bindingKey]?.stringValue
    {
      let absPath = JSONValue.absolutePath(for: pathStr, in: basePath)
      let resolvedValue = readData(absPath, from: data)?.doubleValue
      return DataBinding<Double>(
        identity: .path(absPath),
        value: resolvedValue,
        set: { [weak self] newValue in
          self?.writeBinding(absPath, value: .number(newValue))
        }
      )
    }
    let resolvedValue = evaluateDynamicValue(value, basePath: basePath, index: index).doubleValue
    return DataBinding<Double>(
      identity: .literal(value),
      value: resolvedValue,
      set: { _ in }
    )
  }

  private func resolveDynamicValueBinding(
    _ value: JSONValue,
    basePath: String?,
    index: Int? = nil,
    data: JSONValue
  ) -> DataBinding<JSONValue> {
    let bindingKey = atLeastV10 ? "@path" : "path"
    if let dict = value.dictionaryValue,
      let pathStr = dict[bindingKey]?.stringValue
    {
      let absPath = JSONValue.absolutePath(for: pathStr, in: basePath)
      let resolvedValue = readData(absPath, from: data)
      return DataBinding<JSONValue>(
        identity: .path(absPath),
        value: resolvedValue,
        set: { [weak self] newValue in
          self?.writeBinding(absPath, value: newValue)
        }
      )
    }
    let resolvedValue = evaluateDynamicValue(value, basePath: basePath, index: index)
    return DataBinding<JSONValue>(
      identity: .literal(value),
      value: resolvedValue,
      set: { _ in }
    )
  }

  private func resolveDynamicStringList(
    _ value: JSONValue,
    basePath: String?,
    index: Int? = nil,
    data: JSONValue
  ) -> DataBinding<[String]> {
    let bindingKey = atLeastV10 ? "@path" : "path"
    if let dict = value.dictionaryValue,
      let pathStr = dict[bindingKey]?.stringValue
    {
      let absPath = JSONValue.absolutePath(for: pathStr, in: basePath)
      let resolvedValue = readData(absPath, from: data)?.arrayValue?.compactMap {
        self.coerceToString($0)
      }
      return DataBinding<[String]>(
        identity: .path(absPath),
        value: resolvedValue,
        set: { [weak self] newValue in
          self?.writeBinding(absPath, value: .array(newValue.map { .string($0) }))
        }
      )
    }
    let resolvedValue = evaluateDynamicValue(value, basePath: basePath, index: index).arrayValue?
      .compactMap {
        self.coerceToString($0)
      }
    return DataBinding<[String]>(
      identity: .literal(value),
      value: resolvedValue,
      set: { _ in }
    )
  }

  // MARK: - Validation Checks Resolution

  private func resolveChecks(
    _ value: JSONValue,
    basePath: String?,
    index: Int? = nil,
    data: JSONValue
  ) -> [ResolvedCheck] {
    if let array = value.arrayValue {
      return array.compactMap {
        parseSingleCheckRule($0, basePath: basePath, index: index, data: data)
      }
    }
    if value.dictionaryValue != nil,
      let check = parseSingleCheckRule(value, basePath: basePath, index: index, data: data)
    {
      return [check]
    }
    return []
  }

  private func parseSingleCheckRule(
    _ ruleJSON: JSONValue,
    basePath: String?,
    index: Int?,
    data: JSONValue
  ) -> ResolvedCheck? {
    let ruleDict = ruleJSON.dictionaryValue
    let conditionJSON = ruleDict?["condition"] ?? ruleJSON
    let fallbackMessage = ruleDict?["message"]?.stringValue ?? "Validation failed"
    let explicitRuleMessage = ruleDict?["message"]?.stringValue
    let bindingKey = atLeastV10 ? "@path" : "path"

    if let dict = conditionJSON.dictionaryValue, let pathStr = dict[bindingKey]?.stringValue {
      let absPath = JSONValue.absolutePath(for: pathStr, in: basePath)
      return makePathBoundCheck(
        absPath: absPath,
        rawVal: readData(absPath, from: data),
        fallbackMessage: fallbackMessage
      )
    }

    let previousCheckAgentCalls = currentCheckAgentCalls
    currentCheckAgentCalls = []
    let evaluated = evaluateDynamicValue(conditionJSON, basePath: basePath, index: index)
    let agentCalls = currentCheckAgentCalls ?? []
    currentCheckAgentCalls = previousCheckAgentCalls
    // A condition waiting on the agent neither passes nor fails until the call settles.
    if evaluated == .null, agentCalls.contains(where: isAgentCallPending) {
      return ResolvedCheck(
        condition: DataBinding(identity: .literal(conditionJSON), value: nil, set: { _ in }),
        message: explicitRuleMessage ?? fallbackMessage,
        isPending: true
      )
    }
    return makeEvaluatedCheck(
      conditionJSON: conditionJSON,
      evaluated: evaluated,
      fallbackMessage: fallbackMessage,
      explicitRuleMessage: explicitRuleMessage
    )
  }

  /// Whether `call`, routed to the agent from a binding or check, awaits the agent's response.
  private func isAgentCallPending(_ call: AgentFunctionCall) -> Bool {
    guard case .pending = agentCallHost?.agentCallCache[call] else { return false }
    return true
  }

  private func makePathBoundCheck(
    absPath: String,
    rawVal: JSONValue?,
    fallbackMessage: String
  ) -> ResolvedCheck {
    if let rawDict = rawVal?.objectValue, let valid = rawDict["valid"]?.boolValue {
      let result = parseValidationResultObject(
        rawDict,
        valid: valid,
        fallbackMessage: fallbackMessage
      )
      return ResolvedCheck(
        condition: DataBinding(identity: .path(absPath), value: valid, set: { _ in }),
        message: result.message ?? fallbackMessage,
        validationResult: result
      )
    }
    let valid = rawVal?.boolValue ?? false
    let result = ValidationResult(
      valid: valid,
      code: nil,
      message: fallbackMessage,
      severity: .error
    )
    return ResolvedCheck(
      condition: DataBinding(
        identity: .path(absPath),
        value: valid,
        set: { [weak self] newValue in
          self?.writeBinding(absPath, value: .boolean(newValue))
        }
      ),
      message: fallbackMessage,
      validationResult: result
    )
  }

  private func makeEvaluatedCheck(
    conditionJSON: JSONValue,
    evaluated: JSONValue,
    fallbackMessage: String,
    explicitRuleMessage: String? = nil
  ) -> ResolvedCheck {
    if let evalDict = evaluated.objectValue, let valid = evalDict["valid"]?.boolValue {
      let result = parseValidationResultObject(
        evalDict,
        valid: valid,
        fallbackMessage: fallbackMessage,
        explicitRuleMessage: explicitRuleMessage
      )
      return ResolvedCheck(
        condition: DataBinding(identity: .literal(conditionJSON), value: valid, set: { _ in }),
        message: result.message ?? explicitRuleMessage ?? fallbackMessage,
        validationResult: result
      )
    }
    let valid = evaluated.boolValue ?? false
    let result = ValidationResult(
      valid: valid,
      code: nil,
      message: explicitRuleMessage ?? fallbackMessage,
      severity: .error
    )
    return ResolvedCheck(
      condition: DataBinding(identity: .literal(conditionJSON), value: valid, set: { _ in }),
      message: explicitRuleMessage ?? fallbackMessage,
      validationResult: result
    )
  }

  private func parseValidationResultObject(
    _ dict: OrderedDictionary<String, JSONValue>,
    valid: Bool,
    fallbackMessage: String,
    explicitRuleMessage: String? = nil
  ) -> ValidationResult {
    let code = dict["code"]?.stringValue
    let msg = explicitRuleMessage ?? dict["message"]?.stringValue ?? fallbackMessage
    let severity =
      dict["severity"]?.stringValue.flatMap { ValidationSeverity(rawValue: $0) } ?? .error
    return ValidationResult(valid: valid, code: code, message: msg, severity: severity)
  }

  // MARK: - Action Resolution

  /// Dispatches an A2UI action payload (event or local function call) on the surface.
  package func dispatchAction(
    _ payload: JSONValue,
    sourceComponentID: String,
    scope: String = "/",
    index: Int? = nil,
    metadata: [String: JSONValue]? = nil,
    userActivation: Bool = false
  ) throws {
    let rawBaseMetadata = payload.objectValue.flatMap { obj in
      obj["event"]?["metadata"] ?? obj["metadata"]
    }
    let validatedBase = try MetadataValidator.validate(
      rawBaseMetadata,
      pathPrefix: "action.metadata"
    )
    let validatedOverride = try MetadataValidator.validate(
      metadata,
      pathPrefix: "action.metadata"
    )

    switch parseAction(payload) {
    case .event(let name, let eventObject, _):
      let mergedMetadata = MetadataValidator.mergeValidatedActionMetadata(
        base: validatedBase,
        override: validatedOverride
      )
      runEventAction(
        name: name,
        contextEntries: eventObject["context"]?.objectValue,
        userMessageValue: eventObject["userMessage"],
        metadata: mergedMetadata,
        basePath: scope,
        index: index,
        componentID: sourceComponentID,
        isUserActivated: userActivation
      )
    case .functionCall(_, let functionCallValue, _):
      runActionFunctionCall(
        functionCallValue,
        basePath: scope,
        index: index,
        isUserActivated: userActivation
      )
    case nil:
      reportInvalidAction()
    }
  }

  private func reportInvalidAction() {
    guard !isDisposed else { return }
    let version = effectiveProtocolVersion ?? .v10
    actionHandler?.handle(
      error: .generic(
        GenericError(
          code: "INVALID_ACTION",
          surfaceID: surfaceID,
          message: "Action payload is invalid or missing a valid event 'name'.",
          version: version
        )
      ),
      from: surfaceID
    )
  }

  private enum ParsedAction {
    case event(
      name: String,
      eventObject: OrderedDictionary<String, JSONValue>,
      outerObject: OrderedDictionary<String, JSONValue>
    )
    case functionCall(
      call: String,
      value: JSONValue,
      object: OrderedDictionary<String, JSONValue>
    )
  }

  private func parseAction(_ payload: JSONValue) -> ParsedAction? {
    guard let object = payload.objectValue else { return nil }
    let eventObject: OrderedDictionary<String, JSONValue>? =
      if let wrapped = object["event"]?.objectValue {
        wrapped
      } else if object["name"]?.stringValue != nil {
        object
      } else {
        nil
      }
    if let eventObject,
      let name = eventObject["name"]?.stringValue,
      !name.isEmpty
    {
      return .event(name: name, eventObject: eventObject, outerObject: object)
    }
    let callKey = atLeastV10 ? "@call" : "call"
    let functionCallValue: JSONValue? =
      if let wrapped = object["functionCall"], wrapped.objectValue != nil {
        wrapped
      } else if object[callKey]?.stringValue != nil {
        payload
      } else {
        nil
      }
    if let functionCallValue,
      let functionCallObject = functionCallValue.objectValue,
      let call = functionCallObject[callKey]?.stringValue
    {
      return .functionCall(call: call, value: functionCallValue, object: functionCallObject)
    }
    return nil
  }

  private func resolveAction(
    _ value: JSONValue,
    checks: [ResolvedCheck] = [],
    basePath: String?,
    index: Int? = nil,
    componentID: String,
    data: JSONValue
  ) -> ResolvedAction? {
    switch parseAction(value) {
    case .event(let name, let eventObject, let outerObject):
      return makeEventResolvedAction(
        name: name,
        eventObject: eventObject,
        outerObject: outerObject,
        checks: checks,
        basePath: basePath,
        index: index,
        componentID: componentID
      )
    case .functionCall(let call, let functionCallValue, let functionCallObject):
      return makeFunctionResolvedAction(
        call: call,
        functionCallValue: functionCallValue,
        functionCallObject: functionCallObject,
        checks: checks,
        basePath: basePath,
        index: index,
        componentID: componentID
      )
    case nil:
      return nil
    }
  }

  private func makeEventResolvedAction(
    name: String,
    eventObject: OrderedDictionary<String, JSONValue>,
    outerObject: OrderedDictionary<String, JSONValue>,
    checks: [ResolvedCheck],
    basePath: String?,
    index: Int?,
    componentID: String
  ) -> ResolvedAction {
    let contextDictionary = eventObject["context"]?.dictionaryValue
    // The entries of `context`, in the order the decoded object holds them.
    let contextEntries = eventObject["context"]?.objectValue
    let userMessageValue = eventObject["userMessage"]
    let rawMetadata = eventObject["metadata"] ?? outerObject["metadata"]
    let baseMetadataResult: Result<[String: JSONValue]?, any Error> = Result {
      try MetadataValidator.validate(rawMetadata, pathPrefix: "action.metadata")
    }
    let actionMetadata = try? baseMetadataResult.get()
    let unresolvedIdentity = ResolvedAction.Identity.event(
      name: name,
      context: contextDictionary,
      userMessage: userMessageValue?.stringValue
    )
    return ResolvedAction(
      identity: unresolvedIdentity,
      sourceComponentID: componentID,
      dataContextPath: basePath,
      rawUserMessage: userMessageValue,
      metadata: actionMetadata,
      triggerWithUserActivation: { [weak self] userActivation, callMetadata in
        guard let self else { return }
        guard self.reportFailedActionChecksIfNeeded(checks, componentID: componentID) else {
          return
        }
        let validatedBase = try baseMetadataResult.get()
        let validatedOverride = try MetadataValidator.validate(
          callMetadata,
          pathPrefix: "action.metadata"
        )
        let mergedMetadata = MetadataValidator.mergeValidatedActionMetadata(
          base: validatedBase,
          override: validatedOverride
        )
        self.runEventAction(
          name: name,
          contextEntries: contextEntries,
          userMessageValue: userMessageValue,
          metadata: mergedMetadata,
          basePath: basePath,
          index: index,
          componentID: componentID,
          isUserActivated: userActivation
        )
      }
    )
  }

  private func makeFunctionResolvedAction(
    call: String,
    functionCallValue: JSONValue,
    functionCallObject: OrderedDictionary<String, JSONValue>,
    checks: [ResolvedCheck],
    basePath: String?,
    index: Int?,
    componentID: String
  ) -> ResolvedAction {
    let argsDictionary = functionCallObject["args"]?.dictionaryValue
    let unresolvedIdentity = ResolvedAction.Identity.function(call: call, args: argsDictionary)
    return ResolvedAction(
      identity: unresolvedIdentity,
      sourceComponentID: componentID,
      dataContextPath: basePath,
      triggerWithUserActivation: { [weak self] userActivation, _ in
        guard let self else { return }
        guard self.reportFailedActionChecksIfNeeded(checks, componentID: componentID) else {
          return
        }
        self.runActionFunctionCall(
          functionCallValue,
          basePath: basePath,
          index: index,
          isUserActivated: userActivation
        )
      }
    )
  }

  private func reportFailedActionChecksIfNeeded(
    _ checks: [ResolvedCheck],
    componentID: String
  ) -> Bool {
    let failedChecks = checks.filter { !$0.isValid }
    guard !failedChecks.isEmpty else { return true }
    let errorMessage = failedChecks.map(\.message).joined(separator: ", ")
    let version = effectiveProtocolVersion ?? .v10
    actionHandler?.handle(
      error: .validationFailed(
        ValidationFailedError(
          surfaceID: surfaceID,
          path: componentID,
          message: errorMessage,
          version: version
        )
      ),
      from: surfaceID
    )
    return false
  }

  /// The outcome of resolving one value of an action: an entry of an event's `context`, its
  /// `userMessage`, or the function call of an action.
  private enum ActionValueResolution {
    /// The value resolved.
    case resolved(JSONValue)
    /// The value waits on these calls routed to the agent.
    case pending(Set<AgentFunctionCall>)
    /// A call failed, and its error was reported. The action stops.
    case failed
  }

  /// Resolves one value of an action run in response to a user gesture, with `actionCache`
  /// holding the agent's answers for this run of the action.
  private func resolveActionValue(
    _ value: JSONValue,
    in context: DataContext,
    actionCache: AgentCallCache
  ) -> ActionValueResolution {
    let previousActionCallCache = currentActionCallCache
    let previousActionAgentCalls = currentActionAgentCalls
    currentActionCallCache = actionCache
    currentActionAgentCalls = []
    let resolved = context.resolveDynamicValue(value)
    let agentCalls = currentActionAgentCalls ?? []
    currentActionCallCache = previousActionCallCache
    currentActionAgentCalls = previousActionAgentCalls

    if context.hasFailedFunctionCall {
      actionCache.stop()
      return .failed
    }
    let pendingCalls = agentCalls.filter { call in
      if case .pending = actionCache[call] { return true }
      return false
    }
    return pendingCalls.isEmpty ? .resolved(resolved) : .pending(pendingCalls)
  }

  /// Runs `resume` once every call in `calls` has been answered, unless one of them fails or the
  /// action stops first.
  private func resumeAction(
    after calls: Set<AgentFunctionCall>,
    in actionCache: AgentCallCache,
    _ resume: @escaping @MainActor () -> Void
  ) {
    Task { @MainActor in
      for call in calls {
        guard await actionCache.awaitSettlement(of: call), !actionCache.isStopped else { return }
      }
      resume()
    }
  }

  /// Runs an event action, waiting for any agent function calls in `context` or `userMessage` to
  /// settle before dispatching the event. When no agent calls are pending, the event is
  /// dispatched synchronously.
  ///
  /// The `context` entries are resolved one at a time, in the order the `context` object holds
  /// them, then `userMessage`. That is the payload's order unless the JSON decoder reordered the
  /// keys, as Foundation's `JSONDecoder` may. An entry that waits on the agent is awaited before
  /// the next entry is resolved, so no later entry sends a call before it settles. The first entry
  /// that fails stops the action: no later entry is
  /// resolved, and the event isn't dispatched. Each run resolves the entries again, reading the
  /// answers already received from `actionCache`.
  ///
  /// A `userMessage` that resolves to null is absent. One that resolves to any other non-string,
  /// whether at once or after an agent call, stops the action with an `INVALID_ACTION` error, and
  /// the event isn't dispatched.
  private func runEventAction(
    name: String,
    contextEntries: OrderedDictionary<String, JSONValue>?,
    userMessageValue: JSONValue?,
    metadata: [String: JSONValue]?,
    basePath: String?,
    index: Int?,
    componentID: String,
    isUserActivated: Bool = true,
    actionCache: AgentCallCache = AgentCallCache()
  ) {
    guard !isDisposed, !actionCache.isStopped else { return }
    let context = DataContext(
      dataModel: dataModel,
      path: basePath ?? "",
      functionHandler: self,
      protocolVersion: effectiveProtocolVersion,
      index: index,
      isUserActivated: isUserActivated
    )
    let resume: @MainActor () -> Void = { [weak self] in
      self?.runEventAction(
        name: name,
        contextEntries: contextEntries,
        userMessageValue: userMessageValue,
        metadata: metadata,
        basePath: basePath,
        index: index,
        componentID: componentID,
        isUserActivated: isUserActivated,
        actionCache: actionCache
      )
    }
    var resolvedContext: [String: JSONValue] = [:]
    for (key, value) in contextEntries ?? [:] {
      if let reason = invalidDynamicValueReason(value) {
        actionCache.stop()
        reportInvalidEventValue("Action event context entry '\(key)' is invalid: \(reason)")
        return
      }
      switch resolveActionValue(value, in: context, actionCache: actionCache) {
      case .resolved(let resolved):
        resolvedContext[key] = resolved
      case .pending(let calls):
        resumeAction(after: calls, in: actionCache, resume)
        return
      case .failed:
        return
      }
    }
    var resolvedUserMessage: String?
    if let userMessageValue {
      if let reason = invalidDynamicValueReason(userMessageValue) {
        actionCache.stop()
        reportInvalidEventValue("Action event userMessage is invalid: \(reason)")
        return
      }
      switch resolveActionValue(userMessageValue, in: context, actionCache: actionCache) {
      case .resolved(.null):
        // A `userMessage` that resolves to null, such as a missing path, is absent.
        resolvedUserMessage = nil
      case .resolved(let resolved):
        guard let message = resolved.stringValue else {
          reportInvalidUserMessage()
          return
        }
        resolvedUserMessage = message
      case .pending(let calls):
        resumeAction(after: calls, in: actionCache, resume)
        return
      case .failed:
        return
      }
    }
    let triggerAction = ResolvedAction(
      identity: .event(
        name: name,
        context: resolvedContext,
        userMessage: resolvedUserMessage
      ),
      sourceComponentID: componentID,
      metadata: metadata,
      trigger: {}
    )
    actionHandler?.handle(action: triggerAction, from: surfaceID)
  }

  /// Returns why `value` isn't a well-formed dynamic value, or `nil` if it is.
  ///
  /// From v1.0, an object key that starts with `@` must be `@path` or `@call` (`@@` escapes a
  /// literal `@`). A data binding's path and a function call's name must be strings, and a
  /// function call's `args` must be an object. Nested values are checked too.
  private func invalidDynamicValueReason(_ value: JSONValue) -> String? {
    let pathKey = atLeastV10 ? "@path" : "path"
    let callKey = atLeastV10 ? "@call" : "call"
    switch value {
    case .array(let elements):
      return elements.lazy.compactMap { self.invalidDynamicValueReason($0) }.first
    case .object(let members):
      if atLeastV10,
        let unknownKey = members.keys.first(where: {
          $0.hasPrefix("@") && !$0.hasPrefix("@@") && $0 != "@path" && $0 != "@call"
        })
      {
        return "'\(unknownKey)' is not a known expression key."
      }
      if let path = members[pathKey], path.stringValue == nil,
        atLeastV10 || members["componentId"] == nil
      {
        return "'\(pathKey)' must be a string."
      }
      if let call = members[callKey] {
        guard let name = call.stringValue else {
          return "'\(callKey)' must be a string."
        }
        if let args = members["args"], args.objectValue == nil {
          return "the 'args' of '\(name)' must be an object."
        }
      }
      return members.values.lazy.compactMap { self.invalidDynamicValueReason($0) }.first
    default:
      return nil
    }
  }

  /// Reports a malformed `context` entry or `userMessage` of an event action.
  private func reportInvalidEventValue(_ message: String) {
    actionHandler?.handle(
      error: .generic(
        GenericError(
          code: "EXPRESSION_ERROR",
          surfaceID: surfaceID,
          message: message,
          version: effectiveProtocolVersion ?? .v10
        )
      ),
      from: surfaceID
    )
  }

  /// Reports an event action whose `userMessage` didn't resolve to a string.
  private func reportInvalidUserMessage() {
    actionHandler?.handle(
      error: .generic(
        GenericError(
          code: "INVALID_ACTION",
          surfaceID: surfaceID,
          message: "Action event 'userMessage' must resolve to a string.",
          version: effectiveProtocolVersion ?? .v10
        )
      ),
      from: surfaceID
    )
  }

  /// Runs the function call of an action, in response to a user gesture.
  ///
  /// Each action invocation uses its own `actionCache`, so action calls never read from or write
  /// to the surface-wide reactive ``AgentCallCache`` or share in-flight calls across clicks. A
  /// function call whose arguments include calls routed to the agent runs once those calls have
  /// settled in `actionCache`. The run stops at the first call that fails, after reporting its
  /// error once; the failures of sibling calls that settle later are not reported.
  private func runActionFunctionCall(
    _ functionCall: JSONValue,
    basePath: String?,
    index: Int?,
    isUserActivated: Bool = true,
    actionCache: AgentCallCache = AgentCallCache()
  ) {
    guard !isDisposed, !actionCache.isStopped else { return }
    let context = DataContext(
      dataModel: dataModel,
      path: basePath ?? "",
      functionHandler: self,
      protocolVersion: effectiveProtocolVersion,
      index: index,
      isUserActivated: isUserActivated
    )
    // Run again only once the agent calls in the arguments settle. A call sent to the agent
    // itself, rather than deferred, needs no second run.
    let resolution = resolveActionValue(functionCall, in: context, actionCache: actionCache)
    guard case .pending(let calls) = resolution, context.hasDeferredFunctionCall else { return }
    resumeAction(after: calls, in: actionCache) { [weak self] in
      self?.runActionFunctionCall(
        functionCall,
        basePath: basePath,
        index: index,
        isUserActivated: isUserActivated,
        actionCache: actionCache
      )
    }
  }

  // MARK: - Child List Resolution

  private func resolveChildList(
    _ value: JSONValue,
    basePath: String?,
    index: Int? = nil,
    instanceSuffix: String? = nil,
    componentID: String,
    slotLocation: SlotLocation,
    components: [String: ComponentModel],
    data: JSONValue,
    recurseIntoChildren: Bool = true
  ) -> [Node]? {
    switch value {
    case .array(let arr):
      return resolveStaticChildList(
        arr,
        slotLocation: slotLocation,
        basePath: basePath,
        index: index,
        instanceSuffix: instanceSuffix,
        components: components,
        data: data,
        recurseIntoChildren: recurseIntoChildren
      )
    case .object(let dict):
      return resolveTemplateChildList(
        dict,
        slotLocation: slotLocation,
        basePath: basePath,
        instanceSuffix: instanceSuffix,
        components: components,
        data: data,
        recurseIntoChildren: recurseIntoChildren
      )
    default:
      return nil
    }
  }

  private func reserveChildSlotCapacity(_ additionalCount: Int) {
    let existingCount = currentNodeChildSlots?.count ?? 0
    currentNodeChildSlots?.reserveCapacity(existingCount + additionalCount)
  }

  private func resolveStaticChildList(
    _ arr: [JSONValue],
    slotLocation: SlotLocation,
    basePath: String?,
    index: Int?,
    instanceSuffix: String?,
    components: [String: ComponentModel],
    data: JSONValue,
    recurseIntoChildren: Bool = true
  ) -> [Node] {
    let effectiveSuffix = instanceSuffix ?? index.map { "\($0)" }
    let resolvedScope = basePath.map(normalizePath) ?? "/"
    var resolvedNodes: [Node] = []
    resolvedNodes.reserveCapacity(arr.count)
    reserveChildSlotCapacity(arr.count)
    for item in arr {
      guard let childID = item.stringValue else { continue }
      let childInstanceID = effectiveSuffix.map { "\(childID)_\($0)" } ?? childID
      let slot = slotLocation.makeListSlot(index: resolvedNodes.count)
      if let childNode = resolveChildReference(
        definitionID: childID,
        instanceID: childInstanceID,
        slot: slot,
        basePath: basePath,
        normalizedScope: resolvedScope,
        index: index,
        instanceSuffix: effectiveSuffix,
        components: components,
        data: data,
        recurseIntoChildren: recurseIntoChildren
      ) {
        resolvedNodes.append(childNode)
      }
    }
    return resolvedNodes
  }

  private func resolveTemplateChildList(
    _ dict: OrderedDictionary<String, JSONValue>,
    slotLocation: SlotLocation,
    basePath: String?,
    instanceSuffix: String?,
    components: [String: ComponentModel],
    data: JSONValue,
    recurseIntoChildren: Bool = true
  ) -> [Node]? {
    guard
      let templateID = dict["componentId"]?.stringValue ?? dict["template"]?.stringValue,
      let pathStr = dict["path"]?.stringValue ?? dict["data"]?.stringValue
    else {
      return nil
    }
    let absPath = JSONValue.absolutePath(for: pathStr, in: basePath)
    let normalizedTemplatePath = normalizePath(absPath)
    guard let dataItems = data[normalizedTemplatePath]?.arrayValue else {
      currentNodeTemplateCounts?[normalizedTemplatePath] = 0
      return []
    }
    currentNodeTemplateCounts?[normalizedTemplatePath] = dataItems.count
    let templateIdentity = componentIdentity(for: templateID, in: components)
    var expandedNodes: [Node] = []
    expandedNodes.reserveCapacity(dataItems.count)
    reserveChildSlotCapacity(dataItems.count)
    for itemIndex in dataItems.indices {
      let itemSuffix = instanceSuffix.map { "\($0)_\(itemIndex)" } ?? "\(itemIndex)"
      let itemID = "\(templateID)_\(itemSuffix)"
      let itemBasePath =
        normalizedTemplatePath == "/"
        ? "/\(itemIndex)" : "\(normalizedTemplatePath)/\(itemIndex)"
      let slot = slotLocation.makeListSlot(index: expandedNodes.count)
      if let itemNode = resolveChildReference(
        definitionID: templateID,
        instanceID: itemID,
        slot: slot,
        basePath: itemBasePath,
        normalizedScope: itemBasePath,
        precomputedIdentity: .some(templateIdentity),
        index: itemIndex,
        instanceSuffix: itemSuffix,
        components: components,
        data: data,
        recurseIntoChildren: recurseIntoChildren
      ) {
        expandedNodes.append(itemNode)
      }
    }
    return expandedNodes
  }
}

// MARK: - FunctionHandler Conformance

extension NodeResolver: FunctionHandler {
  public func function(named name: String, catalogID: String?) -> (any FunctionImplementation)? {
    if name == "@index" {
      return catalogID == nil ? IndexFunction() : nil
    }
    let callCatalogID = resolvedFunctionCatalogID(forCallCatalogID: catalogID)
    return getCatalog(id: callCatalogID)?.functions[name]
  }

  public func resolvedFunctionCatalogID(forCallCatalogID catalogID: String?) -> String? {
    atLeastV10 ? (catalogID ?? defaultCatalogID) : defaultCatalogID
  }

  /// Checks that the catalog a v1.0 function call runs in resolves on this surface: the
  /// catalog the call names, else the default catalog.
  ///
  /// - Throws: `A2UICatalogError` with the detail code `CATALOG_ERROR` if the named catalog is
  ///   not available, or the call names none and there is no default catalog.
  public func validateFunctionCatalog(id catalogID: String?, functionName: String) throws {
    let path = CatalogResolutionErrors.callCatalogIDPath(functionName: functionName)
    let code = CatalogResolutionErrors.runtimeCatalogErrorCode
    if let catalogID {
      guard catalogs[catalogID] != nil else {
        throw CatalogResolutionErrors.catalogNotFound(catalogID, path: path, code: code)
      }
      return
    }
    guard let defaultCatalogID else {
      throw CatalogResolutionErrors.noDefaultCatalog(
        subject: "Function call '\(functionName)'",
        surfaceID: surfaceID,
        path: path,
        code: code
      )
    }
    guard catalogs[defaultCatalogID] != nil else {
      throw CatalogResolutionErrors.catalogNotFound(defaultCatalogID, path: path, code: code)
    }
  }

  /// Returns the catalog a v1.0 call is sent to the agent with: the catalog it names, else the
  /// default catalog. Returns `nil` before v1.0, or when the surface has no
  /// ``SurfaceViewModel/agentFunctionCaller``.
  public func agentFunctionCatalogID(forCallCatalogID catalogID: String?) -> String? {
    guard atLeastV10, agentCallHost?.agentFunctionCaller != nil else { return nil }
    return catalogID ?? defaultCatalogID
  }

  /// Sends a call to the agent through the surface, returning its result if available.
  ///
  /// While a node is being resolved, the call is recorded as a dependency of that node, and the
  /// node is resolved again when the agent answers it (see ``agentFunctionResultPublisher``).
  /// For reactive bindings and checks, the surface keeps the result so an identical call made
  /// again reads it instead of being sent again. For imperative actions, each action invocation
  /// uses its own ``currentActionCallCache`` and always sends a fresh call.
  ///
  /// An agent error or timeout is reported as an `EXPRESSION_ERROR`, and the value is `null`.
  ///
  /// - Returns: The agent's result if already received, else `nil`.
  public func agentFunctionValue(for call: AgentFunctionCall) -> JSONValue? {
    guard !isDisposed else { return nil }
    let hadCallInCurrentPass = currentNodeAgentCalls?.contains(call) == true
    currentNodeAgentCalls?.insert(call)
    currentActionAgentCalls?.insert(call)
    currentCheckAgentCalls?.insert(call)
    guard let agentCallHost else {
      handleFunctionError(FunctionError.noListener(name: call.name), functionName: call.name)
      return nil
    }
    if let actionCache = currentActionCallCache {
      return agentCallHost.actionAgentFunctionValue(for: call, in: actionCache)
    }
    if let nodeKey = currentComponentKey,
      !hadCallInCurrentPass,
      !(nodesByAgentCall[call]?.contains(nodeKey) ?? false)
    {
      agentCallHost.agentCallCache.forgetFailure(call)
    }
    return agentCallHost.agentFunctionValue(
      for: call,
      isRequestedByNode: currentNodeAgentCalls != nil
    )
  }

  /// Makes the next ``resolveTree()`` resolve every node again, discarding cached resolutions.
  func setNeedsFullResolve() {
    needsFullResolve = true
  }

  /// Whether a resolved node makes `call`.
  func hasNodes(makingAgentCall call: AgentFunctionCall) -> Bool {
    nodesByAgentCall[call] != nil
  }

  /// Marks the nodes making `call` for resolution once it has settled, and publishes on
  /// ``agentFunctionResultPublisher`` if there are any.
  ///
  /// A failed call is resolved again too, so that a check waiting on it becomes invalid.
  private func markAgentCallSettled(_ call: AgentFunctionCall) {
    guard nodesByAgentCall[call] != nil else { return }
    dirtyAgentCalls.insert(call)
    agentCallSettledSubject.send()
  }

  /// Reports a failed function call: unresolvable catalogs map through `MessageErrorMapper`
  /// (`CATALOG_ERROR`), while missing functions and errors thrown by `evaluate` are reported as
  /// `EXPRESSION_ERROR`, matching the other core SDKs. A local function that throws while an
  /// action runs is reported as `EXECUTION_ERROR`. A call cancelled with the RPC code
  /// `CANCELLED`, such as when its surface is deleted, reports nothing.
  public func handleFunctionError(_ error: any Error, functionName: String) {
    guard !isDisposed else { return }
    var error = error
    var code = "EXPRESSION_ERROR"
    if let executionError = error as? ActionExecutionError {
      error = executionError.underlying
      code = "EXECUTION_ERROR"
    }
    if error is URLBlockedError {
      code = URLBlockedError.code
    }
    if let functionError = error as? FunctionError, functionError.rpcCode == "CANCELLED" {
      return
    }
    let version = effectiveProtocolVersion ?? .v09
    let rendererError: RendererError
    if let catalogError = error as? A2UICatalogError {
      rendererError = MessageErrorMapper().map(
        catalogError,
        surfaceID: surfaceID,
        version: version
      )
    } else {
      let message: String
      if let a2uiError = error as? any A2UIError {
        message = a2uiError.message
      } else if let description = (error as? any LocalizedError)?.errorDescription {
        message = description
      } else {
        message = String(describing: error)
      }
      if let functionCallID = (error as? FunctionError)?.functionCallID {
        rendererError = .generic(
          GenericError(
            code: code,
            functionCallID: functionCallID,
            message: message,
            expression: functionName,
            version: version
          )
        )
      } else {
        rendererError = .generic(
          GenericError(
            code: code,
            surfaceID: surfaceID,
            message: message,
            expression: functionName,
            version: version
          )
        )
      }
    }
    report(
      rendererError,
      dedupeKey: "\(currentPropertyPath ?? ""):\(functionName):\(rendererError)"
    )
  }
}

// MARK: - Error Reporting

extension NodeResolver {
  private func decrementReportedDedupeCount(for dedupeKey: String) {
    guard let count = reportedDedupeKeyCounts[dedupeKey] else { return }
    if count <= 1 {
      reportedDedupeKeyCounts.removeValue(forKey: dedupeKey)
    } else {
      reportedDedupeKeyCounts[dedupeKey] = count - 1
    }
  }

  /// Replaces the errors recorded for each node resolved in the pass with the ones it reported in
  /// the pass, so an error is reported again only after its node resolves without it.
  private func commitExpressionErrorsOfCurrentPass() {
    if !reportedExpressionErrors.isEmpty {
      reportedExpressionErrors = reportedExpressionErrors.filter {
        if resolvedInCurrentPass.contains($0.nodeKey) {
          decrementReportedDedupeCount(for: $0.dedupeKey)
          return false
        }
        return true
      }
    }
    if !expressionErrorsInCurrentPass.isEmpty {
      for nodeKey in resolvedInCurrentPass {
        if let keys = expressionErrorsInCurrentPass[nodeKey] {
          for key in keys where reportedExpressionErrors.insert(key).inserted {
            reportedDedupeKeyCounts[key.dedupeKey, default: 0] += 1
          }
        }
      }
      expressionErrorsInCurrentPass.removeAll()
    }
  }

  /// Reports a `GenericError` for a problem in the component tree.
  private func reportResolutionError(
    code: String,
    message: String,
    dedupeKey: String,
    sharedAcrossNodes: Bool = false
  ) {
    let error = GenericError(
      code: code,
      surfaceID: surfaceID,
      message: message,
      version: effectiveProtocolVersion ?? .v09
    )
    report(.generic(error), dedupeKey: dedupeKey, sharedAcrossNodes: sharedAcrossNodes)
  }

  /// Reports an error to the action handler.
  ///
  /// While resolving the tree, an error is keyed to the node being resolved and reported once
  /// until that node resolves without it, so re-renders don't repeat it.
  ///
  /// - Parameter sharedAcrossNodes: Whether nodes reporting the same `dedupeKey` share one
  ///   report. Each node still records the key, so the error is reported again only once no node
  ///   reports it.
  private func report(_ error: RendererError, dedupeKey: String, sharedAcrossNodes: Bool = false) {
    if isResolvingTree {
      let nodeKey = currentComponentKey ?? Self.noNodeKey
      let key = ExpressionErrorKey(nodeKey: nodeKey, dedupeKey: dedupeKey)
      let isFirstInPass = expressionErrorsInCurrentPass[nodeKey, default: []].insert(key).inserted
      guard isFirstInPass, !reportedExpressionErrors.contains(key) else {
        return
      }
      if sharedAcrossNodes {
        guard sharedErrorsInCurrentPass.insert(dedupeKey).inserted,
          reportedDedupeKeyCounts[dedupeKey] == nil
        else {
          return
        }
      }
    }
    actionHandler?.handle(error: error, from: surfaceID)
  }
}

// MARK: - URL Security

extension NodeResolver {
  /// Checks a URL against ``urlSecurityPolicy``: the baseline, the policy, and the baseline again
  /// on a rewritten URL.
  ///
  /// A blocked URL is published once on ``urlBlockedPublisher`` as a ``URLBlockedWarning``,
  /// which carries a redacted form of the URL and never the full URL.
  ///
  /// - Parameters:
  ///   - url: The URL to check.
  ///   - context: How the URL is used.
  ///   - info: Where the URL comes from. The surface identifier is filled in.
  /// - Returns: The URL to use, possibly rewritten, or `nil` when it is blocked.
  public func sanitizeURL(_ url: String, context: URLContext, info: URLCheckInfo?) -> String? {
    sanitizeURL(url, context: context, info: info, reportsBlockedURL: true)
  }

  public func sanitizeURL(
    _ url: String,
    context: URLContext,
    info: URLCheckInfo?,
    reportsBlockedURL: Bool
  ) -> String? {
    var fullInfo = info ?? URLCheckInfo()
    fullInfo.surfaceID = surfaceID
    let result = URLPolicyEvaluator.apply(
      urlSecurityPolicy, to: url, context: context, info: fullInfo)
    if result == nil, reportsBlockedURL {
      reportBlockedURL(url, context: context, info: fullInfo)
    }
    return result
  }

  /// Passes a resolved value of a URL property through ``sanitizeURL(_:context:info:)``.
  ///
  /// A string value becomes the URL the policy returns, while non-string values stay unchanged.
  /// A blocked string becomes `JSONValue.null` (or is omitted from a string list), so the
  /// component sees no URL and makes no request. The component doesn't check the result again,
  /// which keeps a rewritten URL (such as a proxy URL) from being checked against the allowlist
  /// a second time.
  private func filterURL(
    _ resolved: (any Resolved)?,
    context: URLContext,
    propertyPath: String
  ) -> (any Resolved)? {
    guard let resolved else { return nil }
    let info = urlCheckInfo(forPath: propertyPath)
    switch resolved {
    case let binding as DataBinding<String>:
      guard let value = binding.value else { return binding }
      guard let allowed = sanitizeURL(value, context: context, info: info) else {
        return JSONValue.null
      }
      guard allowed != value else { return binding }
      return DataBinding<String>(identity: binding.identity, value: allowed) { binding.set($0) }
    case let string as String:
      return sanitizeURL(string, context: context, info: info) ?? JSONValue.null
    case let binding as DataBinding<JSONValue>:
      guard let value = binding.value, value != .null else { return binding }
      let filtered = filterJSONValue(value, context: context, info: info)
      if value.stringValue != nil, filtered == .null { return JSONValue.null }
      guard filtered != value else { return binding }
      return DataBinding<JSONValue>(identity: binding.identity, value: filtered) {
        binding.set($0)
      }
    case let json as JSONValue:
      return filterJSONValue(json, context: context, info: info)
    case let array as ResolvedArray:
      var filtered: [any Resolved] = []
      for (index, element) in array.elements.enumerated() {
        let checked = filterURL(element, context: context, propertyPath: "\(propertyPath)/\(index)")
        if (element as? JSONValue) != .null, (checked as? JSONValue) == .null { continue }
        if let checked { filtered.append(checked) }
      }
      return ResolvedArray(filtered)
    case let binding as DataBinding<[String]>:
      return filterStringListBinding(binding, context: context, info: info)
    default:
      return resolved
    }
  }

  private func filterJSONValue(
    _ json: JSONValue,
    context: URLContext,
    info: URLCheckInfo
  ) -> JSONValue {
    guard json != .null else { return json }
    if let items = json.arrayValue {
      return filterURLList(items, context: context, info: info)
    }
    guard let string = json.stringValue else { return json }
    return sanitizeURL(string, context: context, info: info).map(JSONValue.string) ?? .null
  }

  private func filterStringListBinding(
    _ binding: DataBinding<[String]>,
    context: URLContext,
    info: URLCheckInfo
  ) -> DataBinding<[String]> {
    guard let values = binding.value else { return binding }
    var itemInfo = info
    itemInfo.propertyName = (info.propertyName ?? "") + "[]"
    let filtered = values.compactMap { sanitizeURL($0, context: context, info: itemInfo) }
    guard filtered != values else { return binding }
    return DataBinding<[String]>(identity: binding.identity, value: filtered) { binding.set($0) }
  }

  /// Walks a resolved dynamic value (such as a bound container object or array) against its
  /// schema to filter any nested URL properties, array items, or `additionalProperties` values.
  private func filterNestedURLs(
    in resolved: (any Resolved)?,
    schema: JSONValue,
    defs: OrderedDictionary<String, JSONValue>?,
    propertyPath: String
  ) -> (any Resolved)? {
    guard let resolved else { return nil }
    switch resolved {
    case let binding as DataBinding<JSONValue>:
      guard let value = binding.value, value != .null else { return binding }
      let filtered = filterNestedJSON(value, schema: schema, defs: defs, propertyPath: propertyPath)
      guard filtered != value else { return binding }
      return DataBinding<JSONValue>(identity: binding.identity, value: filtered) {
        binding.set($0)
      }
    case let json as JSONValue:
      guard json != .null else { return json }
      return filterNestedJSON(json, schema: schema, defs: defs, propertyPath: propertyPath)
    case let binding as DataBinding<[String]>:
      guard let itemsSchema = extractItemsSchema(from: schema, defs: defs),
        let itemContext = URLSchema.effectiveAnnotation(of: itemsSchema, defs: defs)?.urlContext
      else {
        return binding
      }
      return filterStringListBinding(
        binding, context: itemContext, info: urlCheckInfo(forPath: propertyPath))
    default:
      return resolved
    }
  }

  private func filterNestedJSON(
    _ json: JSONValue,
    schema: JSONValue,
    defs: OrderedDictionary<String, JSONValue>?,
    propertyPath: String,
    outerContext: URLContext? = nil,
    depth: Int = 0
  ) -> JSONValue {
    guard depth < Self.maxSchemaTraversalDepth else { return json }
    let directContext = URLSchema.stricter(
      outerContext.map(URLContextAnnotation.init),
      URLSchema.effectiveAnnotation(of: schema, defs: defs)
    )?.urlContext
    switch json {
    case .string(let str):
      guard let directContext else { return json }
      let info = urlCheckInfo(forPath: propertyPath)
      return sanitizeURL(str, context: directContext, info: info).map(JSONValue.string) ?? .null
    case .array(let items):
      return filterNestedJSONArray(
        items,
        schema: schema,
        defs: defs,
        propertyPath: propertyPath,
        directContext: directContext,
        depth: depth
      )
    case .object(let obj):
      let objectProps = extractPropertiesSchema(from: schema, defs: defs)
      let addlProps = extractAdditionalPropertiesSchema(from: schema, defs: defs)
      guard !objectProps.isEmpty || addlProps != nil else { return json }
      var filtered = OrderedDictionary<String, JSONValue>(minimumCapacity: obj.count)
      for (key, value) in obj {
        if let childSchema = objectProps[key] ?? addlProps {
          filtered[key] = filterNestedJSON(
            value,
            schema: childSchema,
            defs: defs,
            propertyPath: "\(propertyPath)/\(key)",
            depth: depth + 1
          )
        } else {
          filtered[key] = value
        }
      }
      return .object(filtered)
    default:
      return json
    }
  }

  private func filterNestedJSONArray(
    _ items: [JSONValue],
    schema: JSONValue,
    defs: OrderedDictionary<String, JSONValue>?,
    propertyPath: String,
    directContext: URLContext?,
    depth: Int
  ) -> JSONValue {
    let itemsSchema = extractItemsSchema(from: schema, defs: defs)
    let itemDirectContext = URLSchema.stricter(
      directContext.map(URLContextAnnotation.init),
      itemsSchema.flatMap { URLSchema.effectiveAnnotation(of: $0, defs: defs) }
    )?.urlContext
    guard itemDirectContext != nil || itemsSchema != nil else { return .array(items) }
    var filtered: [JSONValue] = []
    filtered.reserveCapacity(items.count)
    for (index, item) in items.enumerated() {
      let itemPath = "\(propertyPath)/\(index)"
      if let itemDirectContext {
        if item == .null {
          filtered.append(item)
        } else if let str = item.stringValue {
          if let allowed = sanitizeURL(
            str, context: itemDirectContext, info: urlCheckInfo(forPath: itemPath))
          {
            filtered.append(.string(allowed))
          }
        } else if item.arrayValue != nil {
          filtered.append(
            filterNestedJSON(
              item,
              schema: itemsSchema ?? .boolean(true),
              defs: defs,
              propertyPath: itemPath,
              outerContext: itemDirectContext,
              depth: depth + 1
            )
          )
        } else if let itemsSchema {
          filtered.append(
            filterNestedJSON(
              item, schema: itemsSchema, defs: defs, propertyPath: itemPath, depth: depth + 1)
          )
        } else {
          filtered.append(item)
        }
      } else if let itemsSchema {
        filtered.append(
          filterNestedJSON(
            item, schema: itemsSchema, defs: defs, propertyPath: itemPath, depth: depth + 1)
        )
      }
    }
    return .array(filtered)
  }

  private func urlCheckInfo(forPath propertyPath: String) -> URLCheckInfo {
    var info = currentURLCheckInfo ?? URLCheckInfo(surfaceID: surfaceID)
    info.propertyName = Self.urlPropertyName(fromPath: propertyPath)
    return info
  }

  /// Checks each item of a list of URLs, keeping allowed (possibly rewritten) strings, checking
  /// nested lists item by item, omitting blocked strings, and leaving non-string, non-list items
  /// unchanged.
  ///
  /// Items are reported with `[]` added to the property name, such as `srcs[]`, as items of a
  /// marked list property are.
  private func filterURLList(
    _ items: [JSONValue],
    context: URLContext,
    info: URLCheckInfo
  ) -> JSONValue {
    var itemInfo = info
    itemInfo.propertyName = (info.propertyName ?? "") + "[]"
    return .array(
      items.compactMap { item in
        if item == .null { return item }
        if let nested = item.arrayValue {
          return filterURLList(nested, context: context, info: itemInfo)
        }
        guard let string = item.stringValue else { return item }
        return sanitizeURL(string, context: context, info: itemInfo).map(JSONValue.string)
      }
    )
  }

  /// Writes a resolver property path as ``URLCheckInfo/propertyName`` does: dotted, with `[]`
  /// for list items, such as `items[].imageUrl` for `items/0/imageUrl`.
  private static func urlPropertyName(fromPath path: String) -> String {
    var name = ""
    for segment in path.split(separator: "/", omittingEmptySubsequences: false) {
      if !segment.isEmpty, segment.allSatisfy({ $0.isASCII && $0.isNumber }) {
        name += "[]"
      } else {
        name += name.isEmpty ? String(segment) : ".\(segment)"
      }
    }
    return name
  }

  /// Publishes a warning for a blocked URL, unless the same URL in the same place was reported
  /// already.
  func reportBlockedURL(_ url: String, context: URLContext, info: URLCheckInfo) {
    guard !isDisposed else { return }
    let key = BlockedURLKey(
      urlPrefix: String(url.prefix(Self.maxBlockedURLKeyPrefix)),
      urlLength: url.utf8.count,
      context: context,
      componentID: info.componentID,
      propertyName: info.propertyName,
      functionName: info.functionName
    )
    guard reportedBlockedURLs.insert(key).inserted else { return }
    reportedBlockedURLOrder.append(key)
    if reportedBlockedURLOrder.count > Self.maxReportedBlockedURLs {
      reportedBlockedURLs.remove(reportedBlockedURLOrder.removeFirst())
    }
    let source: String
    if let propertyName = info.propertyName {
      source = "property '\(propertyName)'" + (info.componentID.map { " of '\($0)'" } ?? "")
    } else if let functionName = info.functionName {
      source = "function '\(functionName)'"
    } else {
      source = "a component"
    }
    // The full URL may carry the data being exfiltrated in its path or query, so only a
    // redacted form leaves the resolver.
    let redactedURL = URLBaseline.redact(url)
    let article = context == .embed ? "an" : "a"
    urlBlockedSubject.send(
      URLBlockedWarning(
        surfaceID: surfaceID,
        context: context,
        redactedURL: redactedURL,
        info: info,
        message: "The URL security policy blocked \(article) \(context.rawValue) URL "
          + "(\(redactedURL)) in \(source)."
      )
    )
  }
}

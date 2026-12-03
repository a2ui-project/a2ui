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
import OrderedJSON

/// The state model for a single UI surface.
///
/// Mirrors `SurfaceViewModel` in the core blueprint and `web_core`.
/// Composes a ``DataModel``, ``SurfaceComponentsModel``, ``Catalog``,
/// and an optional theme. Tree resolution is delegated to a dedicated
/// ``NodeResolver`` instance.
@MainActor
public final class SurfaceViewModel: ObservableObject {

  // MARK: - Properties

  public let surfaceID: String
  public let catalogs: [String: AnyCatalog]
  public let defaultCatalogID: String?

  /// The default catalog of this surface, or an empty catalog when it has none.
  ///
  /// A surface without a default catalog (allowed from v1.0) never falls back to one of its
  /// other catalogs, because components and function calls must name the catalog they run in.
  /// To resolve that catalog, use ``getCatalog(id:)``.
  public var catalog: AnyCatalog {
    if let defaultCatalogID, let catalog = catalogs[defaultCatalogID] {
      return catalog
    }
    return Catalog(id: "empty", components: [])
  }
  public let theme: [String: JSONValue]?
  @Published public private(set) var metadata: [String: JSONValue]?
  public let sendDataModel: Bool
  public let protocolVersion: A2UIProtocolVersion

  /// Convenience accessor returning `metadata["extensions"]` as a dictionary, or `nil`.
  public var extensions: [String: JSONValue]? {
    MetadataValidator.extensions(from: metadata)
  }

  /// Emits whenever the surface's metadata dictionary is replaced or mutated.
  public var metadataPublisher: AnyPublisher<[String: JSONValue]?, Never> {
    $metadata.dropFirst().eraseToAnyPublisher()
  }

  /// Alias for ``metadataPublisher`` matching the core blueprint's `onMetadataChanged` stream.
  public var onMetadataChanged: AnyPublisher<[String: JSONValue]?, Never> {
    metadataPublisher
  }

  public let dataModel: DataModel
  public let componentsModel: SurfaceComponentsModel
  public let nodeResolver: NodeResolver

  public weak var actionHandler: (any ActionHandling)? {
    didSet {
      nodeResolver.actionHandler = actionHandler
    }
  }

  /// Sends calls to functions the renderer does not implement to the agent.
  ///
  /// When set on a v1.0 surface, a function call in a binding, check or action whose function has
  /// no local implementation in the catalog it resolves to (undeclared, or declared schema-only)
  /// is sent here, through ``callAgentFunction(_:)``, instead of failing, as the v1.0 fallback
  /// routing defines. The value is `null` until the agent answers. When unset, such a call fails
  /// with an `EXPRESSION_ERROR`.
  ///
  /// Setting, replacing or clearing it drops the calls awaiting a response and the answers the
  /// surface keeps, and resolves the component tree again, so that calls already resolved are
  /// sent through the new caller, or fail locally. A call made through the previous caller that
  /// settles afterwards is ignored.
  ///
  /// ``MessageProcessor`` sets this on each v1.0 surface while it has an `outboundListener`.
  public var agentFunctionCaller: AgentFunctionCaller? {
    didSet {
      guard !isDisposed else { return }
      callerGeneration += 1
      inFlightAgentCalls.removeAll()
      agentCallCache.removeAll()
      nodeResolver.setNeedsFullResolve()
      if componentsModel.components["root"] != nil {
        rebuildTree()
      }
    }
  }

  /// An agent function call awaiting a response, shared by identical calls.
  private struct InFlightAgentCall {
    /// Tells this call apart from a later identical one.
    let id: UUID
    let task: Task<JSONValue, any Error>
  }

  /// Agent function calls awaiting a response, keyed by call.
  private var inFlightAgentCalls: [AgentFunctionCall: InFlightAgentCall] = [:]

  /// The calls routed to the agent from bindings, checks and actions, and their results.
  let agentCallCache = AgentCallCache()

  /// Whether ``dispose()`` was called.
  private var isDisposed = false

  /// Counts the changes of ``agentFunctionCaller``, so that a call made through a previous caller
  /// doesn't settle into ``agentCallCache``.
  private var callerGeneration = 0

  private var cancellables = Set<AnyCancellable>()

  /// The root node of the resolved component tree, published to the UI
  /// on the Main Thread.
  @Published public private(set) var rootNode: Node?

  // MARK: - Initialization

  public init(
    surfaceID: String,
    catalogs: [String: AnyCatalog],
    defaultCatalogID: String? = nil,
    theme: [String: JSONValue]? = nil,
    metadata: [String: JSONValue]? = nil,
    actionHandler: (any ActionHandling)? = nil,
    sendDataModel: Bool = false,
    protocolVersion: A2UIProtocolVersion? = nil,
    urlSecurityPolicy: (any URLSecurityPolicy)? = nil
  ) {
    self.surfaceID = surfaceID
    let compatibleCatalogs = catalogs.filterCompatible(with: protocolVersion)
    self.catalogs = compatibleCatalogs
    let resolvedDefaultCatalogID = compatibleCatalogs.resolveDefaultCatalogID(
      explicitDefaultID: defaultCatalogID,
      protocolVersion: protocolVersion
    )
    self.defaultCatalogID = resolvedDefaultCatalogID
    self.theme = theme
    self.metadata = metadata
    self.sendDataModel = sendDataModel
    self.actionHandler = actionHandler
    let explicitVersion = compatibleCatalogs.resolveExplicitProtocolVersion(
      requestedVersion: protocolVersion,
      defaultCatalogID: resolvedDefaultCatalogID
    )
    self.protocolVersion = explicitVersion ?? .v091
    self.dataModel = DataModel()
    self.componentsModel = SurfaceComponentsModel()
    self.nodeResolver = NodeResolver(
      surfaceID: surfaceID,
      catalogs: compatibleCatalogs,
      defaultCatalogID: resolvedDefaultCatalogID,
      componentsModel: self.componentsModel,
      dataModel: self.dataModel,
      actionHandler: actionHandler,
      protocolVersion: explicitVersion,
      urlSecurityPolicy: urlSecurityPolicy
    )

    setUpSubscriptions()
  }

  public convenience init(
    surfaceID: String,
    catalogs: [any CatalogProtocol],
    defaultCatalogID: String? = nil,
    theme: [String: JSONValue]? = nil,
    metadata: [String: JSONValue]? = nil,
    actionHandler: (any ActionHandling)? = nil,
    sendDataModel: Bool = false,
    protocolVersion: A2UIProtocolVersion? = nil,
    urlSecurityPolicy: (any URLSecurityPolicy)? = nil
  ) {
    let anyCatalogs = catalogs.map { $0.eraseToAnyCatalog() }
    let dict = Dictionary(anyCatalogs.map { ($0.id, $0) }, uniquingKeysWith: { _, last in last })
    self.init(
      surfaceID: surfaceID,
      catalogs: dict,
      defaultCatalogID: defaultCatalogID,
      theme: theme,
      metadata: metadata,
      actionHandler: actionHandler,
      sendDataModel: sendDataModel,
      protocolVersion: protocolVersion,
      urlSecurityPolicy: urlSecurityPolicy
    )
  }

  public convenience init(
    surfaceID: String,
    catalog: any CatalogProtocol,
    theme: [String: JSONValue]? = nil,
    metadata: [String: JSONValue]? = nil,
    actionHandler: (any ActionHandling)? = nil,
    sendDataModel: Bool = false,
    protocolVersion: A2UIProtocolVersion? = nil,
    urlSecurityPolicy: (any URLSecurityPolicy)? = nil
  ) {
    let anyCatalog = catalog.eraseToAnyCatalog()
    self.init(
      surfaceID: surfaceID,
      catalogs: [anyCatalog.id: anyCatalog],
      defaultCatalogID: anyCatalog.id,
      theme: theme,
      metadata: metadata,
      actionHandler: actionHandler,
      sendDataModel: sendDataModel,
      protocolVersion: protocolVersion,
      urlSecurityPolicy: urlSecurityPolicy
    )
  }

  /// The policy that every URL resolved or checked on this surface goes through.
  ///
  /// ``MessageProcessor`` passes its own policy to every surface it creates. Without one, the
  /// surface uses ``PermissiveURLSecurityPolicy``.
  public var urlSecurityPolicy: any URLSecurityPolicy {
    nodeResolver.urlSecurityPolicy
  }

  /// Publishes a ``URLBlockedWarning`` the first time the URL security policy blocks a URL in a
  /// given place on this surface: a component property or a function.
  public var urlBlockedPublisher: AnyPublisher<URLBlockedWarning, Never> {
    nodeResolver.urlBlockedPublisher
  }

  /// Resolves a catalog by ID, falling back to the surface default catalog if nil.
  public func getCatalog(id: String? = nil) -> AnyCatalog? {
    nodeResolver.getCatalog(id: id)
  }

  /// Dispatches an A2UI action payload (event or local function call) on this surface.
  ///
  /// Event actions whose `context` or `userMessage` trigger pending agent function calls settle
  /// asynchronously after `dispatchAction` returns. Runtime failures (`INVALID_ACTION`,
  /// `EXPRESSION_ERROR`, `EXECUTION_ERROR`) are reported to `actionHandler` instead of thrown
  /// (`throws` covers only ``A2UIValidationError`` on action or call-site metadata).
  /// Component-level `checks` are not evaluated, and for `functionCall` actions `metadata` is
  /// validated but not attached to local function execution.
  ///
  /// - Parameters:
  ///   - payload: The raw action payload (`event`, `functionCall`, or shorthand `{"name": ...}`).
  ///   - sourceComponentID: The ID of the component originating the action.
  ///   - scope: The JSON Pointer data context scope for relative bindings (defaults to `"/"`).
  ///   - index: Optional list item index when dispatching from inside a template scope.
  ///   - metadata: Optional call-site metadata envelope merged with payload metadata.
  ///   - userActivation: Whether the action runs within a user activation context
  ///     (defaults to `false`).
  /// - Throws: ``A2UIValidationError`` when action or call-site metadata fails validation.
  public func dispatchAction(
    _ payload: JSONValue,
    sourceComponentID: String,
    scope: String = "/",
    index: Int? = nil,
    metadata: [String: JSONValue]? = nil,
    userActivation: Bool = false
  ) throws {
    try nodeResolver.dispatchAction(
      payload,
      sourceComponentID: sourceComponentID,
      scope: scope,
      index: index,
      metadata: metadata,
      userActivation: userActivation
    )
  }

  /// Sends a function call to the agent through ``agentFunctionCaller``.
  ///
  /// A call identical to one still awaiting its response (same catalog, function and arguments)
  /// shares that response instead of sending another message. Once answered, the same call is
  /// sent again.
  ///
  /// - Parameter call: The call to send, naming the catalog it resolved to.
  /// - Returns: The agent's result.
  /// - Throws: ``FunctionError/surfaceCallsCancelled(surfaceID:)``, without sending anything,
  ///   once the surface is disposed; ``FunctionError/noListener(name:)`` if no
  ///   ``agentFunctionCaller`` is set; or the error of the caller, such as an agent error or a
  ///   timeout.
  public func callAgentFunction(_ call: AgentFunctionCall) async throws -> JSONValue {
    guard !isDisposed else {
      throw FunctionError.surfaceCallsCancelled(surfaceID: surfaceID)
    }
    guard let caller = agentFunctionCaller else {
      throw FunctionError.noListener(name: call.name)
    }
    return try await inFlightTask(for: call, caller: caller).value
  }

  /// Returns the task awaiting the agent's response to `call`, sending the call unless an
  /// identical one is still awaiting its response.
  ///
  /// The task drops itself from the calls in flight as soon as the caller returns, so an
  /// identical call made after that is sent again.
  private func inFlightTask(
    for call: AgentFunctionCall,
    caller: @escaping AgentFunctionCaller
  ) -> Task<JSONValue, any Error> {
    if let inFlight = inFlightAgentCalls[call] {
      return inFlight.task
    }
    let id = UUID()
    let task = Task { @MainActor [weak self] in
      defer {
        if self?.inFlightAgentCalls[call]?.id == id {
          self?.inFlightAgentCalls.removeValue(forKey: call)
        }
      }
      return try await caller(call)
    }
    inFlightAgentCalls[call] = InFlightAgentCall(id: id, task: task)
    return task
  }

  /// Returns the agent's result for a call routed from a binding or check, sending the
  /// call if the surface has no result for it yet.
  ///
  /// The agent's value is kept in ``agentCallCache``, so every later evaluation of the same call
  /// reads it without sending the call again; ``NodeResolver`` resolves the nodes that made the
  /// call again once it arrives. A failed call has no value. A node keeps reading it as failed,
  /// rather than sending it again on each resolution pass, while an evaluation outside a pass
  /// sends it again.
  ///
  /// - Parameters:
  ///   - call: The call, naming the catalog it resolved to and its resolved arguments.
  ///   - isRequestedByNode: Whether a node resolution pass makes the call. The failure of a call
  ///     that only nodes asked for is reported only while a node still makes it.
  /// - Returns: The agent's value, or `nil` while the call is pending or after it failed.
  func agentFunctionValue(
    for call: AgentFunctionCall,
    isRequestedByNode: Bool
  ) -> JSONValue? {
    guard !isDisposed else { return nil }
    switch agentCallCache[call] {
    case .answered(let value):
      return value
    case .pending:
      if !isRequestedByNode {
        agentCallCache.markRequestedDirectly(call)
      }
      return nil
    case .failed:
      if isRequestedByNode {
        return nil
      }
    case nil:
      break
    }
    guard let caller = agentFunctionCaller else {
      handleFunctionError(FunctionError.noListener(name: call.name), functionName: call.name)
      return nil
    }
    let task = inFlightTask(for: call, caller: caller)
    let generation = callerGeneration
    let settlement = Task { @MainActor [weak self] () -> Bool in
      let result = await task.result
      guard let self, self.callerGeneration == generation else { return false }
      self.settleAgentCall(call, result: result)
      if case .success = result {
        return true
      }
      return false
    }
    agentCallCache.markPending(
      call,
      settlement: settlement,
      isRequestedDirectly: !isRequestedByNode
    )
    return nil
  }

  /// Returns the agent's result for a call made while running an action, sending a fresh call
  /// unless `actionCache` already holds its result for this action invocation.
  ///
  /// Actions represent imperative commands with side effects, so they never read from or write
  /// to the surface's reactive ``agentCallCache`` or share ``inFlightAgentCalls`` across action
  /// invocations. Within a single action invocation, `actionCache` holds settled inner argument
  /// calls across multi-pass evaluation.
  func actionAgentFunctionValue(
    for call: AgentFunctionCall,
    in actionCache: AgentCallCache
  ) -> JSONValue? {
    guard !isDisposed else { return nil }
    switch actionCache[call] {
    case .answered(let value):
      return value
    case .pending, .failed:
      return nil
    case nil:
      break
    }
    guard let caller = agentFunctionCaller else {
      handleFunctionError(FunctionError.noListener(name: call.name), functionName: call.name)
      return nil
    }
    let settlement = Task { @MainActor [weak self] () -> Bool in
      guard let self, !self.isDisposed else { return false }
      do {
        let value = try await caller(call)
        guard !self.isDisposed else { return false }
        actionCache.answer(call, with: value)
        return true
      } catch {
        guard !self.isDisposed else { return false }
        let wasStopped = actionCache.isStopped
        actionCache.fail(call)
        actionCache.stop()
        // The action reports its first failure only.
        if !wasStopped {
          self.handleFunctionError(error, functionName: call.name)
        }
        return false
      }
    }
    actionCache.markPending(
      call,
      settlement: settlement,
      isRequestedDirectly: true
    )
    return nil
  }

  /// Waits until `call`, routed to the agent from a binding or check, has settled.
  ///
  /// - Returns: Whether the agent answered the call with a value; `false` after a failure, which
  ///   has been reported, or if the call was never sent.
  func awaitAgentCallSettlement(_ call: AgentFunctionCall) async -> Bool {
    await agentCallCache.awaitSettlement(of: call)
  }

  /// Records the agent's answer to a call routed from a binding or check.
  ///
  /// An error is reported as an `EXPRESSION_ERROR`, unless only nodes asked for the call and none
  /// of them makes it anymore, such as after the component was removed. When no node makes the
  /// call anymore, the failure is evicted so a future mount retries the call. Otherwise the nodes
  /// that make the call are resolved again, so that a check waiting on it becomes invalid; they
  /// keep reading the call as failed rather than sending it again.
  private func settleAgentCall(_ call: AgentFunctionCall, result: Result<JSONValue, any Error>) {
    guard !isDisposed else { return }
    switch result {
    case .success(let value):
      agentCallCache.answer(call, with: value)
    case .failure(let error) where (error as? FunctionError)?.rpcCode == "CANCELLED":
      // A cancellation isn't a failure: the next evaluation of the call sends it again.
      agentCallCache.forget(call)
    case .failure(let error):
      var isRequestedDirectly = false
      if case .pending(_, let requestedDirectly) = agentCallCache[call] {
        isRequestedDirectly = requestedDirectly
      }
      let hasNodes = nodeResolver.hasNodes(makingAgentCall: call)
      if hasNodes {
        agentCallCache.fail(call)
      } else {
        agentCallCache.forget(call)
      }
      guard isRequestedDirectly || hasNodes else { return }
      handleFunctionError(error, functionName: call.name)
    }
  }

  /// Replaces the surface's metadata dictionary after validating UAX #31 extension keys.
  public func setMetadata(_ metadata: [String: JSONValue]?) throws {
    let nextMetadata = try MetadataValidator.validate(metadata, pathPrefix: "surface.metadata")
    guard !MetadataValidator.areEqual(self.metadata, nextMetadata) else { return }
    self.metadata = nextMetadata
  }

  /// Sets a single extension key inside the surface's metadata envelope.
  public func setExtension(_ key: String, value: JSONValue) throws {
    let nextMetadata = try MetadataValidator.settingExtension(
      key,
      value: value,
      in: metadata,
      pathPrefix: "surface.metadata"
    )
    guard !MetadataValidator.areEqual(self.metadata, nextMetadata) else { return }
    self.metadata = nextMetadata
  }

  /// Removes a single extension key from the surface's metadata envelope.
  public func removeExtension(_ key: String) {
    let nextMetadata = MetadataValidator.removingExtension(key, from: metadata)
    guard !MetadataValidator.areEqual(self.metadata, nextMetadata) else { return }
    self.metadata = nextMetadata
  }

  private func setUpSubscriptions() {
    componentsModel.componentsPublisher
      .sink { [weak self] _ in
        self?.rebuildTree()
      }
      .store(in: &cancellables)

    dataModel.dataPublisher
      .sink { [weak self] _ in
        self?.rebuildTree()
      }
      .store(in: &cancellables)

    nodeResolver.agentCallHost = self
    // The answers of calls that resolved nodes make stay in the cache, so that those nodes never
    // send them again.
    agentCallCache.isInUse = { [weak self] call in
      self?.nodeResolver.hasNodes(makingAgentCall: call) ?? false
    }
    nodeResolver.agentFunctionResultPublisher
      .sink { [weak self] _ in
        self?.rebuildTree()
      }
      .store(in: &cancellables)
  }

  // MARK: - Tree Rebuilding

  /// Rebuilds the node tree and publishes the new root only if the root node identity changed.
  private func rebuildTree() {
    let newRoot = nodeResolver.resolveTree()
    if self.rootNode?.box !== newRoot?.box {
      self.rootNode = newRoot
    }
  }

  /// Disposes the surface: cancels subscriptions, disposes the node resolver and data model, and
  /// clears in-flight agent calls.
  ///
  /// Agent calls that settle afterwards are ignored, and their errors are not reported.
  public func dispose() {
    isDisposed = true
    cancellables.removeAll()
    nodeResolver.dispose()
    dataModel.dispose()
    agentFunctionCaller = nil
    inFlightAgentCalls.removeAll()
    agentCallCache.removeAll()
  }
}

// MARK: - FunctionHandler Conformance

extension SurfaceViewModel: FunctionHandler {
  public func function(named name: String, catalogID: String?) -> (any FunctionImplementation)? {
    nodeResolver.function(named: name, catalogID: catalogID)
  }

  public func handleFunctionError(_ error: any Error, functionName: String) {
    nodeResolver.handleFunctionError(error, functionName: functionName)
  }

  public func validateFunctionCatalog(id catalogID: String?, functionName: String) throws {
    try nodeResolver.validateFunctionCatalog(id: catalogID, functionName: functionName)
  }

  public func resolvedFunctionCatalogID(forCallCatalogID catalogID: String?) -> String? {
    nodeResolver.resolvedFunctionCatalogID(forCallCatalogID: catalogID)
  }

  public func agentFunctionCatalogID(forCallCatalogID catalogID: String?) -> String? {
    nodeResolver.agentFunctionCatalogID(forCallCatalogID: catalogID)
  }

  /// Checks a URL a component or function is about to load, open, or embed against
  /// ``urlSecurityPolicy``, for URLs that don't come from a property marked as a URL (those
  /// resolve already checked).
  ///
  /// A blocked URL is published once on ``urlBlockedPublisher``, redacted.
  ///
  /// - Parameters:
  ///   - url: The URL to check.
  ///   - context: How the URL is used.
  ///   - info: Where the URL comes from. The surface identifier is filled in.
  /// - Returns: The URL to use, possibly rewritten, or `nil` when it is blocked.
  public func sanitizeURL(
    _ url: String,
    context: URLContext,
    info: URLCheckInfo? = nil
  ) -> String? {
    nodeResolver.sanitizeURL(url, context: context, info: info)
  }

  /// Checks a URL like ``sanitizeURL(_:context:info:)``, and reports a blocked URL only when
  /// `reportsBlockedURL` is `true`.
  ///
  /// Pass `false` when the caller reports the URL later or another way, for example a view that
  /// checks a URL while SwiftUI evaluates its `body` and calls
  /// ``reportBlockedURL(_:context:info:)`` once the view update is over.
  ///
  /// - Parameters:
  ///   - url: The URL to check.
  ///   - context: How the URL is used.
  ///   - info: Where the URL comes from. The surface identifier is filled in.
  ///   - reportsBlockedURL: Whether a blocked URL is published on ``urlBlockedPublisher``.
  /// - Returns: The URL to use, possibly rewritten, or `nil` when it is blocked.
  public func sanitizeURL(
    _ url: String,
    context: URLContext,
    info: URLCheckInfo?,
    reportsBlockedURL: Bool
  ) -> String? {
    guard !reportsBlockedURL else {
      return nodeResolver.sanitizeURL(url, context: context, info: info)
    }
    var fullInfo = info ?? URLCheckInfo()
    fullInfo.surfaceID = surfaceID
    return URLPolicyEvaluator.apply(urlSecurityPolicy, to: url, context: context, info: fullInfo)
  }

  /// Publishes a ``URLBlockedWarning`` for a URL that was already checked and blocked, such as
  /// the theme's `iconUrl`, without running the policy again. Like the other warnings of this
  /// surface, it is published once per URL and place, redacted.
  ///
  /// - Parameters:
  ///   - url: The blocked URL.
  ///   - context: How the URL would have been used.
  ///   - info: Where the URL comes from. The surface identifier is filled in.
  public func reportBlockedURL(_ url: String, context: URLContext, info: URLCheckInfo) {
    var fullInfo = info
    fullInfo.surfaceID = surfaceID
    nodeResolver.reportBlockedURL(url, context: context, info: fullInfo)
  }

  /// Returns the agent's answer to `call` if the surface already has it, for a one-shot
  /// evaluation outside a node or an action, such as a ``DataContext`` built on the surface.
  ///
  /// Such an evaluation can't wait for a pending value, so it never sends the call: without an
  /// answer already kept, the call fails with an `EXPRESSION_ERROR`.
  public func agentFunctionValue(for call: AgentFunctionCall) -> JSONValue? {
    guard !isDisposed else { return nil }
    if case .answered(let value) = agentCallCache[call] {
      return value
    }
    handleFunctionError(
      FunctionError.executionFailed(
        name: call.name,
        message: "The function runs on the agent, and a one-shot evaluation can't wait for it."
      ),
      functionName: call.name
    )
    return nil
  }
}

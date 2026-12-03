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

/// Transient object created on-demand during rendering to solve "scope"
/// and binding resolution.
@MainActor
public final class DataContext {
  public let path: String
  public let dataModel: DataModel
  public let protocolVersion: A2UIProtocolVersion?
  public let index: Int?

  /// Whether this context evaluates in response to a user gesture, such as an action.
  ///
  /// A call routed to the agent for a declared function with `requiresUserActivation` is rejected
  /// unless this is `true`.
  public let isUserActivated: Bool

  /// A reference to the function handler to evaluate dynamic function calls.
  public weak var functionHandler: FunctionHandler?

  /// The handler's URL security policy, kept for when the handler is gone.
  private let urlSecurityPolicy: any URLSecurityPolicy

  /// The number of function calls evaluated that have no value: calls routed to the agent that
  /// are still awaiting its response or failed, and calls that failed with a reported error.
  ///
  /// A function call whose arguments include such a call is not evaluated or sent: its value is
  /// pending too, like the value of the nested call. A failed nested call has been reported
  /// already, so the enclosing call reports nothing.
  private var unsettledCallCount = 0

  /// The number of local functions running: a call that one of them resolves while it runs,
  /// such as a `formatString` `${...}` part, can't wait for the agent.
  private var runningFunctionDepth = 0

  /// The catalog ID of the catalog function currently executing in this context, if any.
  public internal(set) var activeFunctionCatalogID: String?

  /// Whether this context evaluates an agent-initiated `callRendererFunction` request.
  var isAgentCall = false

  /// Whether a function call was not evaluated or sent because one of its arguments includes a
  /// call that has no value (see `unsettledCallCount`).
  ///
  /// ``NodeResolver`` runs an action's function call again once those calls have settled.
  private(set) var hasDeferredFunctionCall = false

  /// Whether a function call failed with an error that was reported.
  ///
  /// ``NodeResolver`` doesn't run an action's function call again after such a failure.
  private(set) var hasFailedFunctionCall = false

  /// The outcome of looking up the function that a v1.0 call runs.
  private enum V10FunctionTarget {
    /// The renderer runs the function.
    case local(any FunctionImplementation, catalogID: String?)
    /// The agent runs the function. `declaration` is the catalog's declaration, if any.
    case agent(declaration: (any FunctionImplementation)?, catalogID: String)
  }

  public init(
    dataModel: DataModel,
    path: String,
    functionHandler: FunctionHandler,
    protocolVersion: A2UIProtocolVersion? = nil,
    index: Int? = nil,
    isUserActivated: Bool = false
  ) {
    self.dataModel = dataModel
    self.path = path
    self.functionHandler = functionHandler
    self.urlSecurityPolicy = functionHandler.urlSecurityPolicy
    self.protocolVersion = protocolVersion
    self.index = index
    self.isUserActivated = isUserActivated
  }

  public var atLeastV10: Bool {
    protocolVersion?.isAtLeastV10 ?? false
  }

  public nonisolated static func validateReservedDirectives<S: Sequence>(_ keys: S) throws
  where S.Element == String {
    for key in keys {
      if key.hasPrefix("@") && !key.hasPrefix("@@") && key != "@path" && key != "@call" {
        throw A2UIValidationError(
          "Unrecognized reserved protocol directive '\(key)' in v1.0 dynamic object. Reserved keys must be in @path, @call, or escaped with prefix doubling.",
          details: [
            A2UIErrorDetail(
              path: "/\(key)",
              code: "INVALID_RESERVED_KEY",
              message: "Unrecognized reserved protocol directive '\(key)'"
            )
          ]
        )
      }
    }
  }

  /// Sets a value at the given JSON Pointer path.
  /// If the path is relative, it is resolved against this context's path.
  public func set(_ targetPath: String, value: JSONValue?) {
    let absPath = JSONValue.absolutePath(for: targetPath, in: self.path)
    dataModel.set(absPath, value: value)
  }

  public func nested(relativePath: String, index: Int? = nil) -> DataContext? {
    guard let handler = functionHandler else { return nil }
    let absPath = JSONValue.absolutePath(for: relativePath, in: self.path)

    let nestedContext = DataContext(
      dataModel: dataModel,
      path: absPath,
      functionHandler: handler,
      protocolVersion: protocolVersion,
      index: index ?? self.index,
      isUserActivated: isUserActivated
    )
    nestedContext.activeFunctionCatalogID = activeFunctionCatalogID
    nestedContext.isAgentCall = isAgentCall
    return nestedContext
  }

  public nonisolated static func unescapeObjectKey(_ key: String) -> String {
    key.hasPrefix("@@") ? String(key.dropFirst()) : key
  }

  /// Checks a URL that a function or component is about to open, load, or embed against the
  /// surface's URL security policy.
  ///
  /// Function implementations call it on the `DataContext` they receive. A blocked URL is
  /// reported once as a ``URLBlockedWarning`` on the surface. The context holds its
  /// ``functionHandler`` weakly; once the handler is gone (for example, a function checks a URL
  /// later, after its surface was deleted), the policy the handler had still applies, but blocked
  /// URLs are no longer reported.
  ///
  /// ```swift
  /// func evaluate(arguments: [String: JSONValue], context: DataContext) throws -> JSONValue {
  ///   let info = URLCheckInfo(functionName: "share")
  ///   guard let url = context.sanitizeURL(target, context: .navigation, info: info) else {
  ///     throw URLBlockedError("The URL security policy blocked the URL.", functionName: "share")
  ///   }
  ///   // ...
  /// }
  /// ```
  ///
  /// - Parameters:
  ///   - url: The URL to check.
  ///   - context: How the URL is used.
  ///   - info: Where the URL comes from, such as the function name.
  ///   - reportsBlockedURL: Whether a blocked URL is reported as a ``URLBlockedWarning``. Pass
  ///     `false` when the caller reports it another way, such as by throwing
  ///     ``URLBlockedError``, so it isn't reported twice.
  /// - Returns: The URL to use, possibly rewritten, or `nil` when it is blocked.
  public func sanitizeURL(
    _ url: String,
    context: URLContext,
    info: URLCheckInfo? = nil,
    reportsBlockedURL: Bool = true
  ) -> String? {
    guard reportsBlockedURL else {
      let policy = functionHandler?.urlSecurityPolicy ?? urlSecurityPolicy
      return URLPolicyEvaluator.apply(policy, to: url, context: context, info: info)
    }
    guard let functionHandler else {
      return URLPolicyEvaluator.apply(urlSecurityPolicy, to: url, context: context, info: info)
    }
    return functionHandler.sanitizeURL(url, context: context, info: info)
  }

  /// Resolves a dynamic value to its current literal `JSONValue`.
  ///
  /// Recursively evaluates data bindings (`path` / `@path`), function calls
  /// (`call` / `@call`), arrays, and nested plain objects.
  public func resolveDynamicValue(_ value: JSONValue, userActivation: Bool? = nil) -> JSONValue {
    if let userActivation, userActivation != isUserActivated, let handler = functionHandler {
      let scopedContext = DataContext(
        dataModel: dataModel,
        path: path,
        functionHandler: handler,
        protocolVersion: protocolVersion,
        index: index,
        isUserActivated: userActivation
      )
      scopedContext.activeFunctionCatalogID = activeFunctionCatalogID
      scopedContext.isAgentCall = isAgentCall
      return scopedContext.resolveDynamicValue(value)
    }
    switch value {
    case .array(let arr):
      return .array(arr.map { resolveDynamicValue($0) })
    case .object(let dict):
      let allowAtPrefix = protocolVersion?.isAtLeastV10 ?? true
      let allowUnprefixedDirectives = !atLeastV10

      if allowAtPrefix, let pathStr = dict["@path"]?.stringValue {
        let absPath = JSONValue.absolutePath(for: pathStr, in: self.path)
        return dataModel.get(absPath) ?? .null
      } else if allowUnprefixedDirectives,
        let pathStr = dict["path"]?.stringValue,
        dict["componentId"] == nil
      {
        let absPath = JSONValue.absolutePath(for: pathStr, in: self.path)
        return dataModel.get(absPath) ?? .null
      } else if allowAtPrefix, let callName = dict["@call"]?.stringValue {
        return evaluateFunctionCall(name: callName, dict: dict)
      } else if allowUnprefixedDirectives, let callName = dict["call"]?.stringValue {
        return evaluateFunctionCall(name: callName, dict: dict)
      }

      var resultDict: OrderedDictionary<String, JSONValue> = [:]
      for (k, v) in dict {
        let unescapedKey = allowAtPrefix ? Self.unescapeObjectKey(k) : k
        resultDict[unescapedKey] = resolveDynamicValue(v)
      }
      return .object(resultDict)
    default:
      return value
    }
  }

  /// In v1.0, nested calls inside an agent-initiated `callRendererFunction` evaluate under the
  /// agent caller boundary (`rendererOnly` rejected; `agentOnly` allowed), while bindings, checks,
  /// and actions evaluate under the renderer caller boundary (`agentOnly` rejected).
  private func callerBoundaryError(
    name callName: String,
    function: any FunctionImplementation
  ) -> FunctionError? {
    guard atLeastV10, !callName.hasPrefix("@") else { return nil }
    if isAgentCall {
      return function.api.allowedCallers == .rendererOnly
        ? .callerDisallowed(name: callName, caller: "agent (allowedCallers is rendererOnly).")
        : nil
    }
    return function.api.allowedCallers == .agentOnly
      ? .callerDisallowed(name: callName, caller: "renderer")
      : nil
  }

  private func evaluateFunctionCall(
    name callName: String,
    dict: OrderedDictionary<String, JSONValue>
  ) -> JSONValue {
    let function: (any FunctionImplementation)?
    var resolvedCatalogID: String?
    if atLeastV10 {
      switch resolveV10Function(name: callName, dict: dict) {
      case nil:
        recordFailedCall()
        return .null
      case .local(let resolved, let catalogID):
        function = resolved
        resolvedCatalogID = catalogID
      case .agent(let declaration, let catalogID):
        return routeToAgent(
          name: callName,
          declaration: declaration,
          catalogID: catalogID,
          callDictionary: dict
        )
      }
    } else {
      // Before v1.0 a call can't select a catalog: it always runs in the surface catalog.
      function =
        functionHandler?.function(named: callName, catalogID: nil)
        ?? (callName == "@index" ? IndexFunction() : nil)
    }
    guard let function else {
      functionHandler?.handleFunctionError(
        FunctionError.functionNotFound(callName),
        functionName: callName
      )
      recordFailedCall()
      return .null
    }
    if let boundaryError = callerBoundaryError(name: callName, function: function) {
      functionHandler?.handleFunctionError(boundaryError, functionName: callName)
      recordFailedCall()
      return .null
    }

    guard !function.api.requiresUserActivation || isUserActivated else {
      functionHandler?.handleFunctionError(
        FunctionError.userActivationRequired(name: callName),
        functionName: callName
      )
      recordFailedCall()
      return .null
    }

    guard var resolvedArguments = resolveArguments(of: dict) else {
      return .null
    }
    if let argPropsSchema = function.api.schema.jsonValue["properties"]?.objectValue {
      for (argKey, resolvedVal) in resolvedArguments {
        if let propSchema = argPropsSchema[argKey] {
          resolvedArguments[argKey] = Self.coerceValidationResults(
            schema: propSchema,
            value: resolvedVal
          )
        }
      }
    }
    // A v1.0 call whose arguments don't match the function's schema is refused, not run.
    if atLeastV10 {
      guard
        Self.areLocalArgumentsValid(
          resolvedArguments,
          schema: function.api.schema,
          acceptsStringValue: function is any StringNumericValueAcceptingFunction
        )
      else {
        functionHandler?.handleFunctionError(
          A2UIValidationError(
            "Validation failed for function '\(callName)': the arguments do not match its schema."
          ),
          functionName: callName
        )
        recordFailedCall()
        return .null
      }
    }

    let previousCatalogID = activeFunctionCatalogID
    if atLeastV10, !callName.hasPrefix("@") {
      activeFunctionCatalogID = resolvedCatalogID
    }
    runningFunctionDepth += 1
    defer {
      runningFunctionDepth -= 1
      activeFunctionCatalogID = previousCatalogID
    }
    do {
      return try function.evaluate(arguments: resolvedArguments, context: self)
    } catch {
      // In an action, a local function that throws is an execution error.
      let reportedError = isUserActivated ? ActionExecutionError(underlying: error) : error
      functionHandler?.handleFunctionError(reportedError, functionName: callName)
      recordFailedCall()
      return .null
    }
  }

  private static func isDynamicExpressionBranch(_ schema: JSONValue) -> Bool {
    if let ref = schema["$ref"]?.stringValue {
      return ref.hasSuffix("/$defs/DataBinding") || ref.hasSuffix("/$defs/FunctionCall")
    }
    if let props = schema["properties"]?.objectValue, props["componentId"] == nil {
      return props["@path"] != nil || props["path"] != nil
        || props["@call"] != nil || props["call"] != nil
    }
    return false
  }

  /// Records a function call that failed with a reported error: it has no value, so a call that
  /// takes it as an argument doesn't run.
  private func recordFailedCall() {
    unsettledCallCount += 1
    hasFailedFunctionCall = true
  }

  /// Resolves the arguments of a function call.
  ///
  /// - Returns: The resolved arguments, or `nil` if an argument includes a call that has no
  ///   value: a call routed to the agent that is still awaiting the agent's response or failed,
  ///   or a call that failed with a reported error. The calling function's value is then pending
  ///   too, and it reports nothing.
  private func resolveArguments(
    of callDictionary: OrderedDictionary<String, JSONValue>
  ) -> [String: JSONValue]? {
    let unsettledBefore = unsettledCallCount
    let resolvedArguments =
      callDictionary["args"]?.dictionaryValue?.mapValues { resolveDynamicValue($0) } ?? [:]
    guard unsettledCallCount == unsettledBefore else {
      hasDeferredFunctionCall = true
      return nil
    }
    return resolvedArguments
  }

  /// Sends a v1.0 call that the renderer has no local implementation for to the agent: the
  /// fallback routing of `callAgentFunction`.
  ///
  /// A call to a declared function must be allowed for renderer callers and satisfy its
  /// `requiresUserActivation`, and its arguments must match its schema; the schema's defaults,
  /// including those of nested object properties, are applied to the arguments sent. Arguments
  /// that hold a NaN or infinite number have no JSON form, so the call fails locally and nothing
  /// is sent. A call that a running local function resolves, such as a `formatString` `${...}`
  /// part, is refused the same way.
  ///
  /// - Returns: The agent's result, or `null` while it is pending or after reporting an error.
  private func routeToAgent(
    name callName: String,
    declaration: (any FunctionImplementation)?,
    catalogID: String,
    callDictionary: OrderedDictionary<String, JSONValue>
  ) -> JSONValue {
    // A call that a running local function resolves, such as a `formatString` `${...}` part,
    // can't wait for the agent, so it is refused, and nothing is sent.
    guard runningFunctionDepth == 0 else {
      functionHandler?.handleFunctionError(
        FunctionError.executionFailed(
          name: callName,
          message: "The function runs on the agent, and a template part can't wait for it."
        ),
        functionName: callName
      )
      recordFailedCall()
      return .null
    }
    if let declaration {
      guard declaration.api.allowedCallers != .agentOnly else {
        functionHandler?.handleFunctionError(
          FunctionError.callerDisallowed(name: callName, caller: "renderer"),
          functionName: callName
        )
        recordFailedCall()
        return .null
      }
      guard !declaration.api.requiresUserActivation || isUserActivated else {
        functionHandler?.handleFunctionError(
          FunctionError.securityConstraintViolation(
            "Function '\(callName)' requires user activation and cannot be evaluated without an"
              + " active user gesture."
          ),
          functionName: callName
        )
        recordFailedCall()
        return .null
      }
    }
    guard var arguments = resolveArguments(of: callDictionary) else {
      return .null
    }
    // NaN and infinite numbers have no JSON form: such a call can't be sent, shared or cached.
    guard arguments.values.allSatisfy(Self.isJSONRepresentable) else {
      functionHandler?.handleFunctionError(
        A2UIValidationError("The arguments of function '\(callName)' are not valid JSON."),
        functionName: callName
      )
      recordFailedCall()
      return .null
    }
    if let declaration {
      let schema = declaration.api.schema
      if let argPropsSchema = schema.jsonValue["properties"]?.objectValue {
        for (argKey, resolvedVal) in arguments {
          if let propSchema = argPropsSchema[argKey] {
            arguments[argKey] = Self.coerceValidationResults(
              schema: propSchema,
              value: resolvedVal
            )
          }
        }
      }
      arguments = Self.applyingArgumentDefaults(of: schema.jsonValue, to: arguments)
      let result = schema.validate(.object(OrderedDictionary(uniqueKeysWithValues: arguments)))
      guard result.isValid else {
        functionHandler?.handleFunctionError(
          A2UIValidationError(
            "Validation failed for function '\(callName)': the arguments do not match its schema."
          ),
          functionName: callName
        )
        recordFailedCall()
        return .null
      }
    }
    let call = AgentFunctionCall(name: callName, catalogID: catalogID, args: arguments)
    guard let value = functionHandler?.agentFunctionValue(for: call) else {
      unsettledCallCount += 1
      return .null
    }
    return value
  }

  private static func isDynamicBooleanSchema(_ schema: JSONValue) -> Bool {
    if let ref = schema["$ref"]?.stringValue, ref.hasSuffix("/$defs/DynamicBoolean") {
      return true
    }
    if schema["type"]?.stringValue == "boolean" {
      return true
    }
    if let allOf = schema["allOf"]?.arrayValue,
      allOf.contains(where: { isDynamicBooleanSchema($0) })
    {
      return true
    }
    for keyword in ["oneOf", "anyOf"] {
      if let subSchemas = schema[keyword]?.arrayValue {
        let hasBoolean = subSchemas.contains(where: { isDynamicBooleanSchema($0) })
        let onlyBooleanOrDynamic = subSchemas.allSatisfy {
          isDynamicBooleanSchema($0)
            || $0["type"]?.stringValue == "null"
            || isDynamicExpressionBranch($0)
        }
        if hasBoolean && onlyBooleanOrDynamic {
          return true
        }
      }
    }
    return false
  }

  private static func coerceValidationResults(schema: JSONValue, value: JSONValue) -> JSONValue {
    if isDynamicBooleanSchema(schema) {
      return .boolean(value.coercedDynamicBoolean)
    }
    if let itemsSchema = schema["items"], let arr = value.arrayValue {
      return .array(arr.map { coerceValidationResults(schema: itemsSchema, value: $0) })
    }
    if let propsSchema = schema["properties"]?.objectValue, let obj = value.objectValue {
      var coerced: OrderedDictionary<String, JSONValue> = [:]
      for (k, v) in obj {
        if let propSchema = propsSchema[k] {
          coerced[k] = coerceValidationResults(schema: propSchema, value: v)
        } else {
          coerced[k] = v
        }
      }
      return .object(coerced)
    }
    return value
  }

  /// Whether `value` has a JSON form: it holds no NaN or infinite number.
  private static func isJSONRepresentable(_ value: JSONValue) -> Bool {
    switch value {
    case .number(let number):
      return number.isFinite
    case .array(let elements):
      return elements.allSatisfy(isJSONRepresentable)
    case .object(let members):
      return members.values.allSatisfy(isJSONRepresentable)
    case .string, .integer, .boolean, .null:
      return true
    }
  }

  /// Adds the `default` of each property in an argument schema that `arguments` lacks, and of
  /// the properties of each object argument whose schema declares properties, recursively.
  private static func applyingArgumentDefaults(
    of schemaJSON: JSONValue,
    to arguments: [String: JSONValue]
  ) -> [String: JSONValue] {
    guard let properties = schemaJSON["properties"]?.dictionaryValue else { return arguments }
    var result = arguments
    for (name, propertySchema) in properties {
      if let value = result[name] {
        result[name] = applyingDefaults(of: propertySchema, to: value)
      } else if let defaultValue = propertySchema["default"] {
        result[name] = defaultValue
      }
    }
    return result
  }

  /// Adds the property defaults of `schemaJSON` to `value` if it is an object, recursively.
  private static func applyingDefaults(of schemaJSON: JSONValue, to value: JSONValue) -> JSONValue {
    guard case .object(var members) = value, schemaJSON["properties"] != nil else { return value }
    let completed = applyingArgumentDefaults(
      of: schemaJSON,
      to: Dictionary(uniqueKeysWithValues: members.map { ($0.key, $0.value) })
    )
    for (key, member) in completed {
      members[key] = member
    }
    return .object(members)
  }

  private struct RelaxedSchemaKey: Hashable {
    let schemaJSON: JSONValue
    let allowStringValue: Bool
    let allowNull: Bool
  }

  private static var relaxedSchemaCache: [RelaxedSchemaKey: Schema] = [:]

  /// Checks whether `arguments` match `schema`, leaving `null` argument values (such as a data
  /// binding whose path has no value yet) for the function to handle. When `acceptsStringValue`
  /// is `true`, a resolved string in `arguments["value"]` is also allowed against a numeric
  /// `value` property without widening the function's static wire schema.
  private static func areLocalArgumentsValid(
    _ arguments: [String: JSONValue],
    schema: Schema,
    acceptsStringValue: Bool = false
  ) -> Bool {
    let argumentObject = JSONValue.object(OrderedDictionary(uniqueKeysWithValues: arguments))
    let hasNull = containsNull(argumentObject)
    let needsStringValue = acceptsStringValue && arguments["value"]?.stringValue != nil
    guard hasNull || needsStringValue else {
      return schema.validate(argumentObject).isValid
    }
    let cacheKey = RelaxedSchemaKey(
      schemaJSON: schema.jsonValue,
      allowStringValue: needsStringValue,
      allowNull: hasNull
    )
    if let cached = relaxedSchemaCache[cacheKey] {
      return cached.validate(argumentObject).isValid
    }
    var relaxedJSON = schema.jsonValue
    if needsStringValue {
      relaxedJSON = allowingStringValueProperty(in: relaxedJSON)
    }
    if hasNull {
      relaxedJSON = allowingNullValues(in: relaxedJSON)
    }
    guard
      let relaxedSchema = try? Schema(
        rawSchema: relaxedJSON,
        context: A2UISchemaRegistry.makeContext()
      )
    else {
      return schema.validate(argumentObject).isValid
    }
    relaxedSchemaCache[cacheKey] = relaxedSchema
    return relaxedSchema.validate(argumentObject).isValid
  }

  /// Returns an object schema like `schema` whose top-level `properties["value"]` also accepts
  /// `"string"` when it declares `"type": "number"`.
  private static func allowingStringValueProperty(in schema: JSONValue) -> JSONValue {
    guard case .object(var members) = schema,
      case .object(var properties) = members["properties"],
      case .object(var valueProp) = properties["value"]
    else {
      return schema
    }
    switch valueProp["type"] {
    case .string("number"):
      valueProp["type"] = .array([.string("number"), .string("string")])
    case .array(var types) where !types.contains(.string("string")):
      types.append(.string("string"))
      valueProp["type"] = .array(types)
    default:
      return schema
    }
    properties["value"] = .object(valueProp)
    members["properties"] = .object(properties)
    return .object(members)
  }

  /// Whether `value` is `null` or holds `null` in an array or object.
  private static func containsNull(_ value: JSONValue) -> Bool {
    switch value {
    case .null:
      return true
    case .array(let elements):
      return elements.contains(where: containsNull)
    case .object(let members):
      return members.values.contains(where: containsNull)
    case .string, .number, .integer, .boolean:
      return false
    }
  }

  /// Returns an object schema like `schema` whose properties and array items also accept `null`.
  private static func allowingNullValues(in schema: JSONValue) -> JSONValue {
    guard case .object(var members) = schema else { return schema }
    if case .object(var properties) = members["properties"] {
      for (name, propertySchema) in properties {
        properties[name] = acceptingNull(in: propertySchema)
      }
      members["properties"] = .object(properties)
    }
    for combiner in ["allOf", "anyOf", "oneOf"] {
      if case .array(let branches) = members[combiner] {
        members[combiner] = .array(branches.map(allowingNullValues))
      }
    }
    return .object(members)
  }

  /// Returns a value schema like `schema` that also accepts `null`, recursively in `items` and
  /// `properties`.
  private static func acceptingNull(in schema: JSONValue) -> JSONValue {
    guard case .object(var members) = schema else { return schema }
    if let items = members["items"] {
      members["items"] = acceptingNull(in: items)
    }
    if case .object(var properties) = members["properties"] {
      for (name, propertySchema) in properties {
        properties[name] = acceptingNull(in: propertySchema)
      }
      members["properties"] = .object(properties)
    }
    if members["enum"] == nil && members["const"] == nil {
      switch members["type"] {
      case .string(let typeName) where typeName != "null":
        members["type"] = .array([.string(typeName), .string("null")])
        return .object(members)
      case .array(var types) where !types.contains(.string("null")):
        types.append(.string("null"))
        members["type"] = .array(types)
        return .object(members)
      case .string, .array:
        return .object(members)
      default:
        break
      }
    }
    return .object([
      "anyOf": .array([.object(members), .object(["type": .string("null")])])
    ])
  }
  /// Looks up the function a v1.0 call runs, reporting any failure to the function handler.
  ///
  /// A reserved `@` system function belongs to no catalog: a call to one that carries a
  /// `catalogId` key, whatever its value, is a malformed expression. Any other call runs in the
  /// catalog it names, else in the default catalog; a non-string `catalogId` or a catalog that
  /// can't be resolved is reported as a catalog error, not looked up in the default catalog.
  ///
  /// A function that the resolved catalog doesn't declare, or declares without a local
  /// implementation, runs on the agent when the function handler can call it (see
  /// ``FunctionHandler/agentFunctionCatalogID(forCallCatalogID:)``). Reserved `@` system
  /// functions never do.
  ///
  /// - Returns: Where the function runs, or `nil` after reporting an error. A function missing
  ///   from its resolved catalog, and not routed to the agent, is reported as
  ///   `FunctionError.functionNotFound`.
  private func resolveV10Function(
    name callName: String,
    dict: OrderedDictionary<String, JSONValue>
  ) -> V10FunctionTarget? {
    let rawCatalogID = dict["catalogId"]
    let catalogIDPath = CatalogResolutionErrors.callCatalogIDPath(functionName: callName)
    let failure: any Error
    if callName.hasPrefix("@") {
      if let rawCatalogID {
        failure = Self.systemFunctionNamesCatalogError(
          callName,
          catalogID: rawCatalogID.stringValue ?? Self.jsonText(rawCatalogID)
        )
      } else if callName == "@index" {
        return .local(
          functionHandler?.function(named: callName, catalogID: nil) ?? IndexFunction(),
          catalogID: nil
        )
      } else {
        failure = FunctionError.functionNotFound(callName)
      }
    } else if let rawCatalogID, rawCatalogID.stringValue == nil {
      failure = CatalogResolutionErrors.catalogNotFound(
        Self.jsonText(rawCatalogID),
        path: catalogIDPath,
        code: CatalogResolutionErrors.runtimeCatalogErrorCode
      )
    } else {
      let catalogID = rawCatalogID?.stringValue
      do {
        try functionHandler?.validateFunctionCatalog(id: catalogID, functionName: callName)
      } catch {
        functionHandler?.handleFunctionError(error, functionName: callName)
        return nil
      }
      let resolvedCatalogID =
        functionHandler?.resolvedFunctionCatalogID(forCallCatalogID: catalogID) ?? catalogID
      let function = functionHandler?.function(named: callName, catalogID: catalogID)
      if let function, function.hasLocalImplementation {
        return .local(function, catalogID: resolvedCatalogID)
      }
      if let agentCatalogID = functionHandler?.agentFunctionCatalogID(
        forCallCatalogID: catalogID
      ) {
        return .agent(declaration: function, catalogID: agentCatalogID)
      }
      if let function {
        return .local(function, catalogID: resolvedCatalogID)
      }
      failure = FunctionError.functionNotFound(callName)
    }
    functionHandler?.handleFunctionError(failure, functionName: callName)
    return nil
  }

  /// The error reported for a call to a reserved `@` system function that names a catalog.
  private static func systemFunctionNamesCatalogError(
    _ callName: String,
    catalogID: String
  ) -> FunctionError {
    FunctionError.invalidArgumentType(
      expected: "no catalogId on system function \(callName)",
      actual: catalogID
    )
  }

  /// Returns the JSON text of a value, for error messages.
  private static func jsonText(_ value: JSONValue) -> String {
    guard let data = try? JSONEncoder().encode(value),
      let text = String(data: data, encoding: .utf8)
    else {
      return String(describing: value)
    }
    return text
  }

  /// Resolves an action payload by evaluating dynamic values in its context and userMessage.
  public func resolveAction(_ action: JSONValue) -> JSONValue {
    switch action {
    case .string(let name):
      return .object([
        "event": .object([
          "name": .string(name),
          "context": .object([:]),
        ])
      ])
    case .object(let dict):
      if let eventVal = dict["event"], case .object(let eventDict) = eventVal {
        var resolvedEvent = eventDict
        if let ctxVal = eventDict["context"], case .object(let ctxDict) = ctxVal {
          var resolvedCtx = OrderedDictionary<String, JSONValue>()
          for (k, v) in ctxDict {
            resolvedCtx[k] = resolveDynamicValue(v)
          }
          resolvedEvent["context"] = .object(resolvedCtx)
        } else {
          resolvedEvent["context"] = .object([:])
        }
        if let msgVal = eventDict["userMessage"] {
          resolvedEvent["userMessage"] = resolveDynamicValue(msgVal)
        }
        var newDict = dict
        newDict["event"] = .object(resolvedEvent)
        return .object(newDict)
      } else if dict["name"] != nil {
        var resolvedAction = dict
        if let ctxVal = dict["context"], case .object(let ctxDict) = ctxVal {
          var resolvedCtx = OrderedDictionary<String, JSONValue>()
          for (k, v) in ctxDict {
            resolvedCtx[k] = resolveDynamicValue(v)
          }
          resolvedAction["context"] = .object(resolvedCtx)
        } else {
          resolvedAction["context"] = .object([:])
        }
        if let msgVal = dict["userMessage"] {
          resolvedAction["userMessage"] = resolveDynamicValue(msgVal)
        }
        return .object(resolvedAction)
      }
      return action
    default:
      return action
    }
  }
}

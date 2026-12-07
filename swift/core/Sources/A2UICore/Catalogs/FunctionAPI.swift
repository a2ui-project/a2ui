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

/// The framework-agnostic definition of a local function's API.
///
/// Pairs a function name, its declared return type, and the JSON
/// Schema that validates the function's arguments. This is a pure data
/// type; execution logic lives in ``FunctionImplementation``.
///
/// Mirrors `FunctionApi` in the core blueprint.
public struct FunctionAPI: Sendable, Equatable {
  /// The function name as it appears in `FunctionCall` JSON.
  public var name: String {
    didSet {
      guard name != oldValue else { return }
      authoredDefinition = nil
    }
  }

  /// Optional human-readable description of the function.
  public let description: String?

  /// The declared return type of the function.
  public var returnType: FunctionReturnType {
    didSet {
      guard returnType != oldValue else { return }
      authoredDefinition = nil
    }
  }

  /// The JSON Schema for the function's arguments.
  public var schema: Schema {
    didSet {
      guard schema != oldValue else { return }
      authoredDefinition = nil
      authoredArgsSchema = nil
    }
  }

  /// Specifies which roles are authorized to invoke this function.
  public var allowedCallers: AllowedCallers {
    didSet {
      guard allowedCallers != oldValue else { return }
      declaredAllowedCallers = allowedCallers == .rendererOnly ? nil : allowedCallers
      authoredDefinition = nil
    }
  }

  /// Specifies whether this function requires a user activation context to execute.
  public var requiresUserActivation: Bool {
    didSet {
      guard requiresUserActivation != oldValue else { return }
      declaredRequiresUserActivation = requiresUserActivation ? true : nil
      authoredDefinition = nil
    }
  }

  /// The `allowedCallers` value explicitly declared in catalog JSON, if any.
  package var declaredAllowedCallers: AllowedCallers?

  /// The `requiresUserActivation` value explicitly declared in catalog JSON, if any.
  package var declaredRequiresUserActivation: Bool?

  /// Original function definition JSON preserved when parsed from a catalog document.
  package var authoredDefinition: JSONValue?

  /// Original function arguments schema JSON preserved until ``schema`` is replaced.
  package var authoredArgsSchema: JSONValue?

  public init(
    name: String,
    description: String? = nil,
    returnType: FunctionReturnType,
    schema: Schema,
    allowedCallers: AllowedCallers = .rendererOnly,
    requiresUserActivation: Bool = false
  ) {
    self.name = name
    self.description = description
    self.returnType = returnType
    self.schema = schema
    self.allowedCallers = allowedCallers
    self.requiresUserActivation = requiresUserActivation
    self.declaredAllowedCallers = allowedCallers == .rendererOnly ? nil : allowedCallers
    self.declaredRequiresUserActivation = requiresUserActivation ? true : nil
    self.authoredDefinition = nil
    self.authoredArgsSchema = nil
  }

  package init(
    name: String,
    description: String? = nil,
    returnType: FunctionReturnType,
    schema: Schema,
    allowedCallers: AllowedCallers = .rendererOnly,
    requiresUserActivation: Bool = false,
    declaredAllowedCallers: AllowedCallers?,
    declaredRequiresUserActivation: Bool?,
    authoredDefinition: JSONValue?,
    authoredArgsSchema: JSONValue? = nil
  ) {
    self.name = name
    self.description = description
    self.returnType = returnType
    self.schema = schema
    self.allowedCallers = allowedCallers
    self.requiresUserActivation = requiresUserActivation
    self.declaredAllowedCallers = declaredAllowedCallers
    self.declaredRequiresUserActivation = declaredRequiresUserActivation
    self.authoredDefinition = authoredDefinition
    self.authoredArgsSchema = authoredArgsSchema
  }

  public static func == (lhs: Self, rhs: Self) -> Bool {
    lhs.name == rhs.name
      && lhs.description == rhs.description
      && lhs.returnType == rhs.returnType
      && lhs.schema == rhs.schema
      && lhs.allowedCallers == rhs.allowedCallers
      && lhs.requiresUserActivation == rhs.requiresUserActivation
  }

  /// Validates that a function requiring user activation is restricted to `rendererOnly`.
  ///
  /// - Throws: ``A2UICatalogError`` if `requiresUserActivation` is `true` and
  ///   `allowedCallers` is not `.rendererOnly`.
  public func validateCallerConstraints() throws {
    if requiresUserActivation && allowedCallers != .rendererOnly {
      throw A2UICatalogError(
        """
        Function '\(name)' cannot set requiresUserActivation to true when allowedCallers is \
        '\(allowedCallers.rawValue)'; requiresUserActivation is only valid with rendererOnly.
        """
      )
    }
  }
}

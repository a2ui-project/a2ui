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

/// A protocol for handling URLs opened by the `openUrl` function.
public protocol OpenURLHandler: AnyObject, Sendable {
  /// Opens the specified URL.
  func open(_ url: URL)
}

/// Opens a URL using a registered handler, ensuring it has an `http`, `https`, `mailto` or `tel`
/// scheme.
///
/// The handler is held weakly, so the function never keeps it alive. Keep a strong reference to it
/// outside the catalog, for example in the view model that owns the `MessageProcessor`, or the
/// function only validates the URL and opens nothing.
public final class OpenURLFunction: FunctionImplementation, @unchecked Sendable {
  public let api: FunctionAPI
  /// The handler that opens the URL on the host platform, held weakly.
  public weak var handler: (any OpenURLHandler)?
  public let baseURL: URL?

  /// Initializes a new openUrl function.
  ///
  /// - Parameters:
  ///   - handler: An optional handler that opens the URL on the host platform. It is held weakly,
  ///     so the caller must keep it alive.
  ///   - baseURL: An optional base URL to resolve relative URLs against.
  ///   - requiresUserActivation: Whether this function requires user activation (true in v1.0).
  public init(
    handler: (any OpenURLHandler)? = nil,
    baseURL: URL? = nil,
    requiresUserActivation: Bool = false
  ) {
    self.handler = handler
    self.baseURL = baseURL
    let description =
      if requiresUserActivation {
        """
        Opens the specified URL in a browser or handler (requires user activation). \
        This function has no return value.
        """
      } else {
        "Opens the specified URL in a browser or handler. This function has no return value."
      }
    self.api = FunctionAPI(
      name: "openUrl",
      description: description,
      returnType: .void,
      schema: try! Schema(
        instance: """
          {
            "type": "object",
            "properties": {
              "url": {
                "type": "string",
                "format": "uri",
                "pattern": "^[A-Za-z][A-Za-z0-9+.-]*:\\\\S*$"
              }
            },
            "required": ["url"],
            "additionalProperties": false
          }
          """
      ),
      requiresUserActivation: requiresUserActivation
    )
  }

  /// Evaluates the openUrl function by resolving the URL and invoking the handler.
  ///
  /// The resolved URL is checked against a strict allowlist of schemes (`http`, `https`,
  /// `mailto` and `tel`) to prevent security issues such as XSS via `javascript:` or `data:`.
  ///
  /// - Parameters:
  ///   - arguments: The dictionary of arguments provided to the function.
  ///   - context: The current data context.
  /// - Returns: `JSONValue.null`, since this function is executed purely for its side effects.
  /// - Throws: `FunctionError.securityConstraintViolation` if the scheme is not allowed.
  public func evaluate(arguments: [String: JSONValue], context: DataContext) throws -> JSONValue {
    guard let urlString = arguments["url"]?.stringValue else {
      throw FunctionError.missingArgument("url")
    }

    guard let url = URL(string: urlString, relativeTo: baseURL) else {
      throw FunctionError.invalidArgumentType(
        expected: "valid URL string", actual: "invalid format")
    }

    // Resolve relative paths
    let resolvedURL = url.absoluteURL

    // Enforce scheme allowlist (prevent javascript:, data:, etc.)
    let scheme = resolvedURL.scheme?.lowercased()
    guard scheme == "https" || scheme == "http" || scheme == "mailto" || scheme == "tel" else {
      throw FunctionError.securityConstraintViolation(
        "URL scheme must be http, https, mailto, or tel. Found: \(scheme ?? "none")")
    }

    // Delegate to the handler
    handler?.open(resolvedURL)

    return .null
  }
}

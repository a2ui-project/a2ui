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

public final class EmailFunction: FunctionImplementation, Sendable {
  private static let emailPattern =
    #"\A[a-zA-Z0-9!#$%&'*+/=?^_`{|}~-]+"#
    + #"(?:\.[a-zA-Z0-9!#$%&'*+/=?^_`{|}~-]+)*@"#
    + #"(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?\.)+"#
    + #"[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?\z"#
  private static let emailRegex = try! NSRegularExpression(pattern: emailPattern)

  public let api: FunctionAPI
  private let returnValidationResult: Bool

  public init(returnValidationResult: Bool = false) {
    self.returnValidationResult = returnValidationResult
    self.api = FunctionAPI(
      name: "email",
      returnType: returnValidationResult ? .validationResult : .boolean,
      schema: try! Schema(
        instance: """
          {
            "type": "object",
            "properties": {
              "value": { "type": "string" }
            },
            "required": ["value"],
            "additionalProperties": false
          }
          """
      )
    )
  }

  public func evaluate(arguments: [String: JSONValue], context: DataContext) throws -> JSONValue {
    guard let value = arguments["value"]?.stringValue else {
      if returnValidationResult {
        return .object([
          "valid": .boolean(false),
          "code": .string("INVALID_EMAIL"),
          "message": .string("Please enter a valid email address (e.g. user@example.com)."),
          "severity": .string("error"),
        ])
      }
      return .boolean(false)
    }

    let range = NSRange(value.startIndex..., in: value)
    let isMatch = Self.emailRegex.firstMatch(in: value, range: range) != nil
    if returnValidationResult {
      if isMatch {
        return .object(["valid": .boolean(true)])
      } else {
        return .object([
          "valid": .boolean(false),
          "code": .string("INVALID_EMAIL"),
          "message": .string("Please enter a valid email address (e.g. user@example.com)."),
          "severity": .string("error"),
        ])
      }
    }
    return .boolean(isMatch)
  }
}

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
import JSONSchema

public final class AndFunction: FunctionImplementation, Sendable {
  public let api = FunctionAPI(
    name: "and",
    description: "Performs a logical AND operation on a list of boolean values.",
    returnType: .boolean,
    schema: try! Schema(
      instance: """
        {
          "type": "object",
          "properties": {
            "values": {
              "type": "array",
              "items": { "type": "boolean" },
              "minItems": 2
            }
          },
          "required": ["values"],
          "additionalProperties": false
        }
        """
    )
  )

  private let readsValidationResults: Bool

  /// Creates the function.
  ///
  /// - Parameter readsValidationResults: When `true`, as in v1.0, an operand that is a
  ///   ValidationResult object reads as its `valid` member instead of as a truthy object.
  public init(readsValidationResults: Bool = false) {
    self.readsValidationResults = readsValidationResults
  }

  public func evaluate(arguments: [String: JSONValue], context: DataContext) throws -> JSONValue {
    guard let values = arguments["values"]?.arrayValue, values.count >= 2 else {
      throw FunctionError.executionFailed(
        name: "and", message: "AndFunction requires at least 2 values")
    }
    for v in values {
      if !v.isTruthy(readsValidationResults: readsValidationResults) {
        return .boolean(false)
      }
    }
    return .boolean(true)
  }
}

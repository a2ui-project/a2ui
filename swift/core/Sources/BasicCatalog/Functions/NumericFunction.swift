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

public final class NumericFunction: FunctionImplementation, StringNumericValueAcceptingFunction,
  Sendable
{
  public let api: FunctionAPI
  private let returnValidationResult: Bool

  public init(returnValidationResult: Bool = false) {
    self.returnValidationResult = returnValidationResult
    self.api = FunctionAPI(
      name: "numeric",
      returnType: returnValidationResult ? .validationResult : .boolean,
      schema: try! Schema(
        instance: """
          {
            "type": "object",
            "properties": {
              "value": { "type": "number" },
              "min": { "type": "number" },
              "max": { "type": "number" }
            },
            "required": ["value"],
            "anyOf": [
              { "required": ["min"] },
              { "required": ["max"] }
            ],
            "additionalProperties": false
          }
          """
      )
    )
  }

  public func evaluate(arguments: [String: JSONValue], context: DataContext) throws -> JSONValue {
    let numberValue: Double
    if let val = arguments["value"]?.doubleValue, val.isFinite {
      numberValue = val
    } else if let valStr = arguments["value"]?.stringValue,
      let parsed = Double(valStr.trimmingCharacters(in: .whitespacesAndNewlines)),
      parsed.isFinite
    {
      numberValue = parsed
    } else {
      return returnValidationResult ? .object(["valid": .boolean(false)]) : .boolean(false)
    }

    if let minVal = arguments["min"]?.doubleValue, numberValue < minVal {
      return returnValidationResult ? .object(["valid": .boolean(false)]) : .boolean(false)
    }

    if let maxVal = arguments["max"]?.doubleValue, numberValue > maxVal {
      return returnValidationResult ? .object(["valid": .boolean(false)]) : .boolean(false)
    }

    return returnValidationResult ? .object(["valid": .boolean(true)]) : .boolean(true)
  }
}

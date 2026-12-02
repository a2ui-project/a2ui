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
import OrderedCollections

/// Performs string interpolation of data model values and other functions.
public final class FormatStringFunction: FunctionImplementation, Sendable {
  public let api: FunctionAPI

  private let parser = ExpressionParser()

  public convenience init() {
    self.init(usesRendererTerminology: true)
  }

  package init(usesRendererTerminology: Bool) {
    let callerKind = usesRendererTerminology ? "renderer-side" : "client-side"
    let description = """
      Performs string interpolation of data model values and other functions in the catalog \
      functions list and returns the resulting string. The value string can contain interpolated \
      expressions in the `${expression}` format. Supported expression types include: JSON \
      Pointer paths to the data model (e.g., `${/absolute/path}` or `${relative/path}`), and \
      \(callerKind) function calls (e.g., `${now()}`). Function arguments must be named (e.g., \
      `${formatDate(value:${/currentDate}, format:'MM-dd')}`). To include a literal `${` \
      sequence, escape it as `\\${`.
      """
    self.api = FunctionAPI(
      name: "formatString",
      description: description,
      returnType: .string,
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
    guard let valueString = arguments["value"]?.stringValue else {
      throw FunctionError.missingArgument("value")
    }

    let parts = try parser.parse(valueString)
    var result = ""

    for part in parts {
      let dynamicPart =
        context.atLeastV10
        ? Self.adaptedForV10(part, catalogID: context.activeFunctionCatalogID)
        : part
      let resolved = context.resolveDynamicValue(dynamicPart)

      switch resolved {
      case .string(let s):
        result += s
      case .integer(let i):
        result += String(i)
      case .number(let n):
        // Format to avoid .0 if integer-like, or let Swift default formatting apply.
        // Swift Double to String formatting is usually reasonable.
        if let exactInt = Int(exactly: n) {
          result += String(exactInt)
        } else {
          result += String(n)
        }
      case .boolean(let b):
        result += b ? "true" : "false"
      case .null:
        // skip or append "null"? usually skip or empty. A2UI uses empty for null in strings.
        continue
      case .object, .array:
        result += try resolved.serialized()
      }
    }

    return .string(result)
  }

  /// Rewrites a parsed `path` or `call` part into its v1.0 `@path` or `@call` form.
  ///
  /// `ExpressionParser` emits v0.9 directive keys, which a v1.0 `DataContext` reads as plain
  /// object keys. On a v1.0 surface each part, including nested call arguments, is adapted
  /// before it is resolved. Non-system calls inherit `catalogID` from the enclosing
  /// `formatString` call when present.
  private static func adaptedForV10(_ part: JSONValue, catalogID: String? = nil) -> JSONValue {
    switch part {
    case .array(let items):
      return .array(items.map { adaptedForV10($0, catalogID: catalogID) })
    case .object(let entries):
      if let path = entries["path"]?.stringValue,
        entries["componentId"] == nil,
        entries["@path"] == nil
      {
        return .object(["@path": .string(path)])
      }
      if entries["@call"]?.stringValue != nil {
        var adapted = entries
        if let rawArguments = entries["args"]?.objectValue {
          adapted["args"] = .object(
            rawArguments.mapValues { adaptedForV10($0, catalogID: catalogID) }
          )
        }
        return .object(adapted)
      }
      if entries["@call"] == nil, let callName = entries["call"]?.stringValue {
        let arguments =
          entries["args"]?.objectValue?.mapValues {
            adaptedForV10($0, catalogID: catalogID)
          } ?? [:]
        var adapted: OrderedDictionary<String, JSONValue> = [
          "@call": .string(callName),
          "args": .object(arguments),
        ]
        if let existingCatalogID = entries["catalogId"], existingCatalogID != .null {
          adapted["catalogId"] = existingCatalogID
        } else if let catalogID, !callName.hasPrefix("@") {
          adapted["catalogId"] = .string(catalogID)
        }
        return .object(adapted)
      }
      return .object(entries.mapValues { adaptedForV10($0, catalogID: catalogID) })
    default:
      return part
    }
  }
}

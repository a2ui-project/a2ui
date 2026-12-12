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

import Foundation

/// Build-time generator that emits Swift JSON Schema definitions from `specification/` and
/// `catalogs/basic/`.
package enum A2UISchemaGenerator {
  private static let v091BaseURI = "https://a2ui.org/schemas/v0_9_1/common.json"
  private static let v10BaseURI = "https://a2ui.org/specification/v1_0/common_types.json"

  private static let swiftKeywords: Set<String> = [
    "Any", "Self", "_", "as", "associatedtype", "break", "case", "catch", "class", "continue",
    "default", "defer", "deinit", "do", "else", "enum", "extension", "fallthrough", "false",
    "fileprivate", "for", "func", "guard", "if", "import", "in", "init", "inout", "internal", "is",
    "let", "nil", "open", "operator", "precedencegroup", "private", "protocol", "public", "repeat",
    "rethrows", "return", "self", "static", "struct", "subscript", "super", "switch", "throw",
    "throws", "true", "try", "typealias", "var", "where", "while",
  ]

  package enum GeneratorError: Error, CustomStringConvertible, Equatable {
    case invalidArguments(String)
    case invalidJSON(String)
    case invalidIdentifier(context: String, value: String)
    case invalidSchemaURI(context: String, value: String)
    case invalidDocComment(context: String, value: String)
    case duplicatePropertyName(propertyName: String, componentName: String)

    package var description: String {
      switch self {
      case .invalidArguments(let message):
        return "Invalid arguments: \(message)"
      case .invalidJSON(let path):
        return "Expected JSON object at \(path)"
      case .invalidIdentifier(let context, let value):
        return "Invalid Swift identifier for \(context): \(String(reflecting: value))"
      case .invalidSchemaURI(let context, let value):
        return "Invalid schema URI for \(context): \(String(reflecting: value))"
      case .invalidDocComment(let context, let value):
        return "Invalid doc comment for \(context): \(String(reflecting: value))"
      case .duplicatePropertyName(let propertyName, let componentName):
        return
          "Duplicate generated property name \(String(reflecting: propertyName)) "
          + "for component \(String(reflecting: componentName))"
      }
    }
  }

  package static func run(arguments: [String]) throws {
    var target: String?
    var repoRootPath: String?
    var outputPath: String?

    var index = 0
    while index < arguments.count {
      switch arguments[index] {
      case "--target":
        index += 1
        if index < arguments.count { target = arguments[index] }
      case "--repo-root":
        index += 1
        if index < arguments.count { repoRootPath = arguments[index] }
      case "--output":
        index += 1
        if index < arguments.count { outputPath = arguments[index] }
      default:
        throw GeneratorError.invalidArguments("Unknown flag '\(arguments[index])'")
      }
      index += 1
    }

    guard let target, let repoRootPath, let outputPath else {
      throw GeneratorError.invalidArguments(
        "Usage: A2UISchemaGenerator --target <A2UIJSON|BasicCatalog> "
          + "--repo-root <path> --output <path>"
      )
    }

    let repoRoot = URL(fileURLWithPath: repoRootPath)
    let outputURL = URL(fileURLWithPath: outputPath)
    try FileManager.default.createDirectory(
      at: outputURL.deletingLastPathComponent(),
      withIntermediateDirectories: true
    )

    let generatedSource: String
    switch target {
    case "A2UIJSON":
      generatedSource = try generateA2UIJSONSchemas(repoRoot: repoRoot)
    case "BasicCatalog":
      generatedSource = try generateBasicCatalogComponents(repoRoot: repoRoot)
    default:
      throw GeneratorError.invalidArguments("Unsupported target '\(target)'")
    }

    try generatedSource.write(to: outputURL, atomically: true, encoding: .utf8)
  }

  // MARK: - JSON Helpers

  private static func loadJSONObject(at url: URL) throws -> [String: Any] {
    let data = try Data(contentsOf: url)
    guard let dict = try JSONSerialization.jsonObject(with: data) as? [String: Any] else {
      throw GeneratorError.invalidJSON(url.path)
    }
    return dict
  }

  // MARK: - Validation & Escaping Helpers

  private static func isASCIIIdentifierStart(_ scalar: Unicode.Scalar) -> Bool {
    (0x41...0x5A).contains(scalar.value)
      || (0x61...0x7A).contains(scalar.value)
      || scalar.value == 0x5F
  }

  private static func isASCIIIdentifierContinue(_ scalar: Unicode.Scalar) -> Bool {
    isASCIIIdentifierStart(scalar) || (0x30...0x39).contains(scalar.value)
  }

  private static func isDisallowedControlOrSeparator(_ scalar: Unicode.Scalar) -> Bool {
    switch scalar.properties.generalCategory {
    case .control, .format, .lineSeparator, .paragraphSeparator:
      return true
    default:
      return false
    }
  }

  private static func escapeControlScalar(_ scalar: Unicode.Scalar) -> String? {
    switch scalar.value {
    case 0x00:
      return "\\0"
    case 0x09:
      return "\\t"
    case 0x0A:
      return "\\n"
    case 0x0D:
      return "\\r"
    default:
      guard isDisallowedControlOrSeparator(scalar) else { return nil }
      let hex = String(scalar.value, radix: 16, uppercase: true)
      let padded = hex.count < 4 ? String(repeating: "0", count: 4 - hex.count) + hex : hex
      return "\\u{\(padded)}"
    }
  }

  package static func validateIdentifier(_ value: String, context: String) throws -> String {
    let scalars = value.unicodeScalars
    guard let first = scalars.first, isASCIIIdentifierStart(first) else {
      throw GeneratorError.invalidIdentifier(context: context, value: value)
    }
    guard scalars.dropFirst().allSatisfy(isASCIIIdentifierContinue) else {
      throw GeneratorError.invalidIdentifier(context: context, value: value)
    }
    guard !swiftKeywords.contains(value) else {
      throw GeneratorError.invalidIdentifier(context: context, value: value)
    }
    return value
  }

  package static func validateSchemaURI(_ value: String, context: String) throws -> String {
    guard value.hasPrefix("https://") else {
      throw GeneratorError.invalidSchemaURI(context: context, value: value)
    }
    guard
      !value.unicodeScalars.contains(where: {
        $0 == "\"" || $0 == "\\"
          || $0.properties.isWhitespace
          || isDisallowedControlOrSeparator($0)
      })
    else {
      throw GeneratorError.invalidSchemaURI(context: context, value: value)
    }
    guard
      let components = URLComponents(string: value, encodingInvalidCharacters: false),
      components.scheme == "https",
      let host = components.host,
      !host.isEmpty,
      URL(string: value, encodingInvalidCharacters: false) != nil
    else {
      throw GeneratorError.invalidSchemaURI(context: context, value: value)
    }
    return value
  }

  package static func validateDocComment(_ value: String, context: String) throws -> String {
    guard !value.unicodeScalars.contains(where: isDisallowedControlOrSeparator) else {
      throw GeneratorError.invalidDocComment(context: context, value: value)
    }
    return value
  }

  private static func extractSchemaURI(
    from schema: [String: Any],
    fallback: String,
    context: String
  ) throws -> String {
    guard let rawID = schema["$id"] else {
      return try validateSchemaURI(fallback, context: context)
    }
    guard let idString = rawID as? String else {
      throw GeneratorError.invalidSchemaURI(context: context, value: String(describing: rawID))
    }
    return try validateSchemaURI(idString, context: context)
  }

  package static func escapeSwiftStringLiteral(_ value: String) -> String {
    var result = ""
    result.reserveCapacity(value.utf8.count)
    for scalar in value.unicodeScalars {
      switch scalar {
      case "\\":
        result.append("\\\\")
      case "\"":
        result.append("\\\"")
      default:
        if let escaped = escapeControlScalar(scalar) {
          result.append(escaped)
        } else {
          result.unicodeScalars.append(scalar)
        }
      }
    }
    return result
  }

  package static func escapeSwiftMultilineString(_ raw: String) -> String {
    var result = ""
    result.reserveCapacity(raw.utf8.count)
    var quoteCount = 0

    func flushQuotes() {
      guard quoteCount > 0 else { return }
      result.append(String(repeating: "\"", count: quoteCount))
      quoteCount = 0
    }

    for scalar in raw.unicodeScalars {
      if scalar == "\"" {
        quoteCount += 1
        if quoteCount == 3 {
          result.append("\\\"\\\"\\\"")
          quoteCount = 0
        }
        continue
      }
      flushQuotes()
      switch scalar {
      case "\\":
        result.append("\\\\")
      case "\n":
        result.unicodeScalars.append(scalar)
      default:
        if let escaped = escapeControlScalar(scalar) {
          result.append(escaped)
        } else {
          result.unicodeScalars.append(scalar)
        }
      }
    }
    flushQuotes()
    return result
  }

  package static func formatEmbeddedJSON(_ dict: [String: Any], indent: Int) throws -> String {
    let data = try JSONSerialization.data(
      withJSONObject: dict,
      options: [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]
    )
    let raw = String(decoding: data, as: UTF8.self)
    let escaped = escapeSwiftMultilineString(raw)
    let prefix = String(repeating: " ", count: max(0, indent))
    return
      escaped
      .split(separator: "\n", omittingEmptySubsequences: false)
      .map { "\(prefix)\($0)" }
      .joined(separator: "\n")
  }

  private static func rewriteRefs(
    _ node: Any,
    isV10: Bool,
    localDefs: [String: Any] = [:],
    visitedDefs: Set<String> = []
  ) -> Any {
    if let list = node as? [Any] {
      return list.map {
        rewriteRefs($0, isV10: isV10, localDefs: localDefs, visitedDefs: visitedDefs)
      }
    }
    if let dict = node as? [String: Any] {
      if let refStr = dict["$ref"] as? String,
        refStr.hasPrefix("#/$defs/")
      {
        let defName = String(refStr.dropFirst("#/$defs/".count))
        if !visitedDefs.contains(defName),
          let localDef = localDefs[defName],
          var resolved = rewriteRefs(
            localDef,
            isV10: isV10,
            localDefs: localDefs,
            visitedDefs: visitedDefs.union([defName])
          ) as? [String: Any]
        {
          for (key, value) in dict where key != "$ref" {
            resolved[key] = rewriteRefs(
              value,
              isV10: isV10,
              localDefs: localDefs,
              visitedDefs: visitedDefs
            )
          }
          return resolved
        }
      }

      var out: [String: Any] = [:]
      for (key, value) in dict {
        if key == "$ref", let refStr = value as? String {
          if isV10, refStr.hasPrefix("common_types.json#/") {
            let suffix = refStr.dropFirst("common_types.json".count)
            out[key] = "\(v10BaseURI)\(suffix)"
          } else if !isV10,
            refStr.hasPrefix("https://a2ui.org/specification/v0_9/common_types.json#/")
          {
            let suffix = refStr.dropFirst(
              "https://a2ui.org/specification/v0_9/common_types.json".count
            )
            out[key] = "\(v091BaseURI)\(suffix)"
          } else {
            out[key] = value
          }
        } else {
          out[key] = rewriteRefs(
            value,
            isV10: isV10,
            localDefs: localDefs,
            visitedDefs: visitedDefs
          )
        }
      }
      return out
    }
    return node
  }

  // MARK: - A2UIJSON Generation

  package static func generateA2UIJSONSchemas(repoRoot: URL) throws -> String {
    let escapedV091BaseURI = escapeSwiftStringLiteral(
      try validateSchemaURI(v091BaseURI, context: "v091BaseURI")
    )
    let escapedV10BaseURI = escapeSwiftStringLiteral(
      try validateSchemaURI(v10BaseURI, context: "v10BaseURI")
    )
    let specV091Dir = repoRoot.appendingPathComponent("specification/v0_9_1/json")
    let specV10Dir = repoRoot.appendingPathComponent("specification/v1_0/json")

    var v091Common = try loadJSONObject(
      at: specV091Dir.appendingPathComponent("common_types.json")
    )
    v091Common["$id"] = v091BaseURI
    let v091Body = try formatEmbeddedJSON(v091Common, indent: 4)

    let v09S2C = try loadJSONObject(
      at: specV091Dir.appendingPathComponent("server_to_client.json")
    )
    let v09C2S = try loadJSONObject(
      at: specV091Dir.appendingPathComponent("client_to_server.json")
    )
    let v09Caps = try loadJSONObject(
      at: specV091Dir.appendingPathComponent("client_capabilities.json")
    )

    let v10Common = try loadJSONObject(
      at: specV10Dir.appendingPathComponent("common_types.json")
    )
    let v10Body = try formatEmbeddedJSON(v10Common, indent: 4)

    let v10CatalogDef = try loadJSONObject(
      at: specV10Dir.appendingPathComponent("catalog_definition.json")
    )
    let v10A2R = try loadJSONObject(
      at: specV10Dir.appendingPathComponent("agent_to_renderer.json")
    )
    let v10R2A = try loadJSONObject(
      at: specV10Dir.appendingPathComponent("renderer_to_agent.json")
    )
    let v10Caps = try loadJSONObject(
      at: specV10Dir.appendingPathComponent("renderer_capabilities.json")
    )

    var sections: [String] = [
      """
      // AUTO-GENERATED FILE - DO NOT EDIT MANUALLY
      import Foundation
      import JSONSchema
      import OrderedJSON
      """
    ]

    sections.append(
      """
      /// A2UI v0.9 / v0.9.1 common types JSON Schema definitions.
      public enum V09CommonTypesSchema {
        public static let baseURI = "\(escapedV091BaseURI)"

        public static func uri(for name: String) -> String {
          "\\(baseURI)#/$defs/\\(name)"
        }

        public static let document: JSONValue = parseEmbedded(rawDocument)

        public static let catalogFunctionStubDocument: JSONValue = parseEmbedded(
          catalogFunctionStubRawDocument
        )

        private static func parseEmbedded(_ raw: String) -> JSONValue {
          do {
            return try JSONValue.parse(raw)
          } catch {
            assertionFailure("Failed to parse embedded V09CommonTypesSchema document: \\(error)")
            return .object([:])
          }
        }

        private static let catalogFunctionStubRawDocument = \"\"\"
          {
            "$schema": "https://json-schema.org/draft/2020-12/schema",
            "$id": "https://a2ui.org/schemas/v0_9_1/catalog.json",
            "$defs": {
              "anyFunction": {
                "type": "object",
                "properties": {
                  "call": { "type": "string" },
                  "args": { "type": "object" },
                  "returnType": { "type": "string" }
                },
                "required": ["call"],
                "additionalProperties": false
              },
              "anyComponent": {
                "type": "object"
              },
              "theme": {
                "type": "object"
              }
            }
          }
          \"\"\"

        private static let rawDocument = \"\"\"
      \(v091Body)
          \"\"\"
      }
      """
    )

    sections.append(
      try renderStandaloneSchemaEnum(
        typeName: "V09ServerToClientSchema",
        docComment: "A2UI v0.9 / v0.9.1 server-to-client message JSON Schema.",
        schemaURI: try extractSchemaURI(
          from: v09S2C,
          fallback: "https://a2ui.org/specification/v0_9/server_to_client.json",
          context: "v0_9_1/server_to_client.json $id"
        ),
        schemaData: v09S2C
      )
    )

    sections.append(
      try renderStandaloneSchemaEnum(
        typeName: "V09ClientToServerSchema",
        docComment: "A2UI v0.9 / v0.9.1 client-to-server event JSON Schema.",
        schemaURI: try extractSchemaURI(
          from: v09C2S,
          fallback: "https://a2ui.org/specification/v0_9/client_to_server.json",
          context: "v0_9_1/client_to_server.json $id"
        ),
        schemaData: v09C2S
      )
    )

    sections.append(
      try renderStandaloneSchemaEnum(
        typeName: "V09ClientCapabilitiesSchema",
        docComment: "A2UI v0.9 / v0.9.1 client capabilities JSON Schema.",
        schemaURI: try extractSchemaURI(
          from: v09Caps,
          fallback: "https://a2ui.org/specification/v0_9/client_capabilities.json",
          context: "v0_9_1/client_capabilities.json $id"
        ),
        schemaData: v09Caps
      )
    )

    sections.append(
      """
      /// A2UI v1.0 common types JSON Schema definitions.
      public enum V10CommonTypesSchema {
        public static let baseURI = "\(escapedV10BaseURI)"

        public static func uri(for name: String) -> String {
          "\\(baseURI)#/$defs/\\(name)"
        }

        public static let document: JSONValue = parseEmbedded(rawDocument)

        public static let catalogFunctionStubDocument: JSONValue = parseEmbedded(
          catalogFunctionStubRawDocument
        )

        private static func parseEmbedded(_ raw: String) -> JSONValue {
          do {
            return try JSONValue.parse(raw)
          } catch {
            assertionFailure("Failed to parse embedded V10CommonTypesSchema document: \\(error)")
            return .object([:])
          }
        }

        private static let catalogFunctionStubRawDocument = \"\"\"
          {
            "$schema": "https://json-schema.org/draft/2020-12/schema",
            "$id": "https://a2ui.org/specification/v1_0/catalog.json",
            "$defs": {
              "anyFunction": {
                "type": "object",
                "not": {
                  "properties": {
                    "@call": { "const": "@index" }
                  },
                  "required": ["@call"]
                },
                "properties": {
                  "@call": { "type": "string" },
                  "catalogId": { "type": "string" },
                  "args": {
                    "type": "object",
                    "additionalProperties": {
                      "$ref": "\(escapedV10BaseURI)#/$defs/DynamicValue"
                    }
                  }
                },
                "required": ["@call"]
              },
              "anyComponent": {
                "type": "object"
              }
            }
          }
          \"\"\"

        private static let rawDocument = \"\"\"
      \(v10Body)
          \"\"\"
      }
      """
    )

    sections.append(
      try renderStandaloneSchemaEnum(
        typeName: "V10CatalogDefinitionSchema",
        docComment: "A2UI v1.0 catalog definition JSON Schema.",
        schemaURI: try extractSchemaURI(
          from: v10CatalogDef,
          fallback: "https://a2ui.org/specification/v1_0/catalog_definition.json",
          context: "v1_0/catalog_definition.json $id"
        ),
        schemaData: v10CatalogDef
      )
    )

    sections.append(
      try renderStandaloneSchemaEnum(
        typeName: "V10AgentToRendererSchema",
        docComment: "A2UI v1.0 agent-to-renderer message JSON Schema.",
        schemaURI: try extractSchemaURI(
          from: v10A2R,
          fallback: "https://a2ui.org/specification/v1_0/agent_to_renderer.json",
          context: "v1_0/agent_to_renderer.json $id"
        ),
        schemaData: v10A2R
      )
    )

    sections.append(
      try renderStandaloneSchemaEnum(
        typeName: "V10RendererToAgentSchema",
        docComment: "A2UI v1.0 renderer-to-agent event JSON Schema.",
        schemaURI: try extractSchemaURI(
          from: v10R2A,
          fallback: "https://a2ui.org/specification/v1_0/renderer_to_agent.json",
          context: "v1_0/renderer_to_agent.json $id"
        ),
        schemaData: v10R2A
      )
    )

    sections.append(
      try renderStandaloneSchemaEnum(
        typeName: "V10RendererCapabilitiesSchema",
        docComment: "A2UI v1.0 renderer capabilities JSON Schema.",
        schemaURI: try extractSchemaURI(
          from: v10Caps,
          fallback: "https://a2ui.org/specification/v1_0/renderer_capabilities.json",
          context: "v1_0/renderer_capabilities.json $id"
        ),
        schemaData: v10Caps
      )
    )

    sections.append(
      """
      /// Namespace for A2UI common type schema URIs and schema registration.
      public enum A2UICommonSchema {
        public static let baseURI = V09CommonTypesSchema.baseURI

        public static func uri(for name: String) -> String {
          V09CommonTypesSchema.uri(for: name)
        }

        public static let v10BaseURI = V10CommonTypesSchema.baseURI

        public static let v10CatalogDefinitionURI = V10CatalogDefinitionSchema.schemaURI

        public static func v10URI(for name: String) -> String {
          V10CommonTypesSchema.uri(for: name)
        }

        public static let document: JSONValue = V09CommonTypesSchema.document

        public static let v10Document: JSONValue = V10CommonTypesSchema.document

        public static let v10CatalogDefinitionDocument: JSONValue =
          V10CatalogDefinitionSchema.document

        public static let v09CatalogFunctionStubDocument: JSONValue =
          V09CommonTypesSchema.catalogFunctionStubDocument

        public static let v10CatalogFunctionStubDocument: JSONValue =
          V10CommonTypesSchema.catalogFunctionStubDocument

        /// The shared schema documents by every URL a `$ref` may name them with, for
        /// `remoteSchema` storage. A document under an alias URL is a copy whose `$id` is that
        /// alias, so swift-json-schema builds it once per context rather than once per `$ref`.
        public static let allSchemas: [String: JSONValue] = RemoteSchemaAliases.identifyingAliases(
          in: [
            baseURI: document,
            v10BaseURI: v10Document,
            "common_types.json": v10Document,
            "https://swift-json-schema.invalid/common_types.json": v10Document,
            "https://a2ui.org/specification/v1_0/catalogs/basic/common_types.json": v10Document,
            v10CatalogDefinitionURI: v10CatalogDefinitionDocument,
            "catalog_definition.json": v10CatalogDefinitionDocument,
            "https://swift-json-schema.invalid/catalog_definition.json":
              v10CatalogDefinitionDocument,
            "https://a2ui.org/schemas/v0_9_1/catalog.json": v09CatalogFunctionStubDocument,
            "https://a2ui.org/specification/v0_9/catalog.json": v09CatalogFunctionStubDocument,
            "https://a2ui.org/specification/v0_9_1/catalog.json": v09CatalogFunctionStubDocument,
            "https://a2ui.org/specification/v1_0/catalog.json": v10CatalogFunctionStubDocument,
            "catalog.json": v10CatalogFunctionStubDocument,
            "https://swift-json-schema.invalid/catalog.json": v10CatalogFunctionStubDocument,
          ]
        )
      }
      """
    )

    return sections.joined(separator: "\n\n") + "\n"
  }

  package static func renderStandaloneSchemaEnum(
    typeName: String,
    docComment: String,
    schemaURI: String,
    schemaData: [String: Any]
  ) throws -> String {
    let validTypeName = try validateIdentifier(typeName, context: "schema enum typeName")
    let validDocComment = try validateDocComment(docComment, context: "\(validTypeName) docComment")
    let validSchemaURI = try validateSchemaURI(schemaURI, context: "\(validTypeName) schemaURI")
    let escapedTypeName = escapeSwiftStringLiteral(validTypeName)
    let escapedSchemaURI = escapeSwiftStringLiteral(validSchemaURI)
    let jsonBody = try formatEmbeddedJSON(schemaData, indent: 4)
    return """
      /// \(validDocComment)
      public enum \(validTypeName) {
        public static let schemaURI = "\(escapedSchemaURI)"

        public static let document: JSONValue = parseEmbedded(rawDocument)

        private static func parseEmbedded(_ raw: String) -> JSONValue {
          do {
            return try JSONValue.parse(raw)
          } catch {
            assertionFailure("Failed to parse embedded \(escapedTypeName) document: \\(error)")
            return .object([:])
          }
        }

        private static let rawDocument = \"\"\"
      \(jsonBody)
          \"\"\"
      }
      """
  }

  // MARK: - BasicCatalog Generation

  package static func generateBasicCatalogComponents(repoRoot: URL) throws -> String {
    let v09CatalogURL = repoRoot.appendingPathComponent(
      "catalogs/basic/v0_9/catalog.json"
    )
    let v091CatalogURL = repoRoot.appendingPathComponent(
      "catalogs/basic/v0_9_1/catalog.json"
    )
    let v10CatalogURL = repoRoot.appendingPathComponent(
      "catalogs/basic/v1/catalog.json"
    )

    let v09Catalog = try loadJSONObject(at: v09CatalogURL)
    let v091Catalog = try loadJSONObject(at: v091CatalogURL)
    let v10Catalog = try loadJSONObject(at: v10CatalogURL)

    guard
      let v09Components = v09Catalog["components"] as? [String: [String: Any]],
      let v091Components = v091Catalog["components"] as? [String: [String: Any]],
      let v10Components = v10Catalog["components"] as? [String: [String: Any]]
    else {
      throw GeneratorError.invalidJSON("catalog.json components")
    }

    let v09Defs = (v09Catalog["$defs"] as? [String: Any]) ?? [:]
    let v091Defs = (v091Catalog["$defs"] as? [String: Any]) ?? [:]
    let v10Defs = (v10Catalog["$defs"] as? [String: Any]) ?? [:]

    let v09BodyDoc = try formatEmbeddedJSON(v09Catalog, indent: 6)
    let v091BodyDoc = try formatEmbeddedJSON(v091Catalog, indent: 6)
    let v10BodyDoc = try formatEmbeddedJSON(v10Catalog, indent: 6)

    var sections: [String] = [
      """
      // AUTO-GENERATED FILE - DO NOT EDIT MANUALLY
      import A2UICore
      import A2UIJSON
      import JSONSchema
      import OrderedJSON

      /// Canonical Basic Catalog documents embedded from `catalogs/basic/*/catalog.json`.
      package enum BasicCatalogDocuments {
        package static let v09Document: JSONValue = parseEmbedded(rawV09Document)
        package static let v091Document: JSONValue = parseEmbedded(rawV091Document)
        package static let v10Document: JSONValue = parseEmbedded(rawV10Document)

        private static func parseEmbedded(_ raw: String) -> JSONValue {
          do {
            return try JSONValue.parse(raw)
          } catch {
            assertionFailure("Failed to parse embedded BasicCatalog document: \\(error)")
            return .object([:])
          }
        }

        private static let rawV09Document = \"\"\"
      \(v09BodyDoc)
            \"\"\"

        private static let rawV091Document = \"\"\"
      \(v091BodyDoc)
            \"\"\"

        private static let rawV10Document = \"\"\"
      \(v10BodyDoc)
            \"\"\"
      }
      """
    ]

    if let v09ListDef = v09Components["List"] {
      let v09ListSchema = buildV09ComponentSchema(v09ListDef, localDefs: v09Defs)
      let v09ListBody = try formatEmbeddedJSON(v09ListSchema, indent: 8)
      sections.append(
        """
        extension V09BasicCatalogComponents {
          // MARK: - List (v0.9)
          package static let v09List = AnyComponentAPI(
            name: "List",
            schema: try! Schema(
              instance: \"\"\"
        \(v09ListBody)
                \"\"\",
              remoteSchemas: A2UICommonSchema.allSchemas
            )
          )
        }
        """
      )
    }

    for componentName in v091Components.keys.sorted() {
      _ = try validateIdentifier(componentName, context: "v0.9.1 catalog component")
    }
    for componentName in v10Components.keys.sorted() {
      _ = try validateIdentifier(componentName, context: "v1.0 catalog component")
    }

    var seenPropertyNames: Set<String> = []
    for compName in v091Components.keys.sorted() {
      guard
        let v091Def = v091Components[compName],
        let v10Def = v10Components[compName]
      else {
        continue
      }

      let v09Schema = buildV09ComponentSchema(v091Def, localDefs: v091Defs)
      let v10Schema = buildV10ComponentSchema(v10Def, localDefs: v10Defs)

      let rawPropertyName = compName.prefix(1).lowercased() + compName.dropFirst()
      let propName = try validateIdentifier(
        rawPropertyName,
        context: "component property name for '\(compName)'"
      )
      guard seenPropertyNames.insert(propName).inserted else {
        throw GeneratorError.duplicatePropertyName(
          propertyName: propName,
          componentName: compName
        )
      }
      let escapedComponentName = escapeSwiftStringLiteral(compName)
      let v09Body = try formatEmbeddedJSON(v09Schema, indent: 8)
      let v10Body = try formatEmbeddedJSON(v10Schema, indent: 8)
      let formatValidatorsArg =
        compName == "DateTimeInput"
        ? ",\n      formatValidators: DefaultFormatValidators.all"
        : ""

      sections.append(
        """
        extension V09BasicCatalogComponents {
          // MARK: - \(compName) (v0.9)
          public static let \(propName) = AnyComponentAPI(
            name: "\(escapedComponentName)",
            schema: try! Schema(
              instance: \"\"\"
        \(v09Body)
                \"\"\",
              remoteSchemas: A2UICommonSchema.allSchemas\(formatValidatorsArg)
            )
          )
        }

        extension V10BasicCatalogComponents {
          // MARK: - \(compName) (v1.0)
          public static let \(propName) = AnyComponentAPI(
            name: "\(escapedComponentName)",
            schema: try! Schema(
              instance: \"\"\"
        \(v10Body)
                \"\"\",
              remoteSchemas: A2UICommonSchema.allSchemas\(formatValidatorsArg)
            )
          )
        }
        """
      )
    }

    return sections.joined(separator: "\n\n") + "\n"
  }

  private static func buildV09ComponentSchema(
    _ compDef: [String: Any],
    localDefs: [String: Any]
  ) -> [String: Any] {
    let schema =
      (rewriteRefs(compDef, isV10: false, localDefs: localDefs) as? [String: Any]) ?? compDef
    let commonProps: [String: Any] = [
      "id": ["$ref": "\(v091BaseURI)#/$defs/ComponentId"],
      "accessibility": ["$ref": "\(v091BaseURI)#/$defs/AccessibilityAttributes"],
      "weight": ["type": "number"],
    ]

    if let allOf = schema["allOf"] as? [Any] {
      var filteredAllOf: [[String: Any]] = []
      for item in allOf {
        guard var itemDict = item as? [String: Any] else { continue }
        let ref = (itemDict["$ref"] as? String) ?? ""
        if ref.hasSuffix("/ComponentCommon") || ref.hasSuffix("/CatalogComponentCommon") {
          continue
        }
        if var props = itemDict["properties"] as? [String: Any] {
          for (ck, cv) in commonProps where props[ck] == nil {
            props[ck] = cv
          }
          itemDict["properties"] = props
        }
        filteredAllOf.append(itemDict)
      }

      if filteredAllOf.count == 1, let innerProps = filteredAllOf[0]["properties"] {
        var result: [String: Any] = [
          "type": "object",
          "properties": innerProps,
          "unevaluatedProperties": false,
        ]
        if let required = filteredAllOf[0]["required"] {
          result["required"] = required
        }
        return result
      }

      return [
        "type": "object",
        "allOf": filteredAllOf,
        "unevaluatedProperties": false,
      ]
    }

    var props = (schema["properties"] as? [String: Any]) ?? [:]
    for (ck, cv) in commonProps where props[ck] == nil {
      props[ck] = cv
    }
    var result: [String: Any] = [
      "type": "object",
      "properties": props,
      "unevaluatedProperties": false,
    ]
    if let required = schema["required"] {
      result["required"] = required
    }
    return result
  }

  private static func buildV10ComponentSchema(
    _ compDef: [String: Any],
    localDefs: [String: Any]
  ) -> [String: Any] {
    let schema =
      (rewriteRefs(compDef, isV10: true, localDefs: localDefs) as? [String: Any]) ?? compDef
    let commonProps: [String: Any] = [
      "id": ["$ref": "\(v10BaseURI)#/$defs/ComponentId"],
      "@catalogId": ["type": "string"],
      "@accessibility": ["$ref": "\(v10BaseURI)#/$defs/AccessibilityAttributes"],
      "@metadata": [
        "type": "object",
        "properties": [
          "extensions": ["$ref": "\(v10BaseURI)#/$defs/Extensions"]
        ],
        "additionalProperties": false,
      ],
    ]

    if let allOf = schema["allOf"] as? [Any] {
      var updatedAllOf: [[String: Any]] = []
      for item in allOf {
        guard var itemDict = item as? [String: Any] else { continue }
        if var props = itemDict["properties"] as? [String: Any] {
          for (ck, cv) in commonProps where props[ck] == nil {
            props[ck] = cv
          }
          itemDict["properties"] = props
        }
        updatedAllOf.append(itemDict)
      }
      return [
        "type": "object",
        "allOf": updatedAllOf,
        "unevaluatedProperties": false,
      ]
    }

    var props = (schema["properties"] as? [String: Any]) ?? [:]
    for (ck, cv) in commonProps where props[ck] == nil {
      props[ck] = cv
    }
    var result: [String: Any] = [
      "type": "object",
      "properties": props,
      "unevaluatedProperties": false,
    ]
    if let required = schema["required"] {
      result["required"] = required
    }
    return result
  }
}

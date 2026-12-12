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

import A2UISchemaGeneratorCore
import Foundation
import Testing

struct A2UISchemaGeneratorTests {
  // MARK: - Identifiers

  @Test func validIdentifiers() throws {
    let valid = [
      "Button",
      "DateTimeInput",
      "_Internal2",
      "a",
      "V10AgentToRendererSchema",
      "foo_bar_9",
    ]
    for name in valid {
      #expect(try A2UISchemaGenerator.validateIdentifier(name, context: "test") == name)
    }
  }

  @Test func rejectsInvalidIdentifiers() {
    let invalid = [
      "",
      "123Bad",
      "0",
      "Bad-Name",
      "Bad Name",
      "Bad\"Name",
      "Bad\\Name",
      "Bad\nName",
      "Button\n",
      "Bad\rName",
      "Bad;print(1)",
      "Card = AnyComponentAPI(); //",
      "Bad\u{0301}",
      "Café",
    ]
    for name in invalid {
      #expect(
        throws: A2UISchemaGenerator.GeneratorError.invalidIdentifier(
          context: "test",
          value: name
        )
      ) {
        try A2UISchemaGenerator.validateIdentifier(name, context: "test")
      }
    }
  }

  @Test func rejectsSwiftKeywordsAndWildcard() {
    let reserved = ["_", "class", "import", "let", "var", "return", "Self", "self", "Any", "nil"]
    for name in reserved {
      #expect(
        throws: A2UISchemaGenerator.GeneratorError.invalidIdentifier(
          context: "test",
          value: name
        )
      ) {
        try A2UISchemaGenerator.validateIdentifier(name, context: "test")
      }
    }
  }

  // MARK: - Schema URIs

  @Test func validSchemaURIs() throws {
    let valid = [
      "https://a2ui.org/specification/v1_0/agent_to_renderer.json",
      "https://a2ui.org/schemas/v0_9_1/common.json",
      "https://example.com:8443/schemas/v1/test.json?a=1#frag",
    ]
    for uri in valid {
      #expect(try A2UISchemaGenerator.validateSchemaURI(uri, context: "test") == uri)
    }
  }

  @Test func rejectsInvalidSchemaURIs() {
    let invalid = [
      "",
      "http://a2ui.org/schema.json",
      "HTTPS://a2ui.org/schema.json",
      "javascript:alert(1)",
      "file:///etc/passwd",
      "https://",
      "https:///no-host.json",
      "https://a2ui.org/a b.json",
      "https://a2ui.org/a\tb.json",
      "https://a2ui.org/a\nb.json",
      "https://a2ui.org/a\rb.json",
      "https://a2ui.org/x\"; fatalError() //",
      "https://a2ui.org/a\\b.json",
      "https://a2ui.org/a\u{0000}b.json",
      "https://a2ui.org/a\u{007F}b.json",
      "https://a2ui.org/a\u{0085}b.json",
      "https://a2ui.org/a\u{00A0}b.json",
      "https://a2ui.org/a\u{2028}b.json",
      "https://a2ui.org/a\u{2029}b.json",
      "https://a2ui.org/a\u{202E}b.json",
      "https://a2ui.org/foo%ZZ",
      "https://a2ui.org/a<b>c",
      "https://a2ui.org/a{b}c",
      "https://a2ui.org/a`b",
      "https://a2ui.org/foo\u{0301}",
    ]
    for uri in invalid {
      #expect(
        throws: A2UISchemaGenerator.GeneratorError.invalidSchemaURI(
          context: "test",
          value: uri
        )
      ) {
        try A2UISchemaGenerator.validateSchemaURI(uri, context: "test")
      }
    }
  }

  // MARK: - Doc Comments

  @Test func validatesDocComments() throws {
    #expect(
      try A2UISchemaGenerator.validateDocComment("Valid doc comment.", context: "test")
        == "Valid doc comment."
    )
    let invalid = [
      "Line 1\nLine 2",
      "Line 1\rLine 2",
      "Tab\there",
      "Null\0byte",
      "Del\u{007F}char",
      "Nel\u{0085}break",
      "LineSep\u{2028}break",
      "ParaSep\u{2029}break",
      "Bidi\u{202E}override",
    ]
    for comment in invalid {
      #expect(
        throws: A2UISchemaGenerator.GeneratorError.invalidDocComment(
          context: "test",
          value: comment
        )
      ) {
        try A2UISchemaGenerator.validateDocComment(comment, context: "test")
      }
    }
  }

  // MARK: - String & Multiline Escaping

  @Test func escapesSwiftStringLiterals() {
    #expect(A2UISchemaGenerator.escapeSwiftStringLiteral("plain") == "plain")
    #expect(
      A2UISchemaGenerator.escapeSwiftStringLiteral("a\\b\"c\nd\re\tf\0")
        == "a\\\\b\\\"c\\nd\\re\\tf\\0"
    )
    #expect(
      A2UISchemaGenerator.escapeSwiftStringLiteral("\u{0007}\u{001B}\u{007F}\u{0085}\u{009B}")
        == "\\u{0007}\\u{001B}\\u{007F}\\u{0085}\\u{009B}"
    )
    #expect(
      A2UISchemaGenerator.escapeSwiftStringLiteral("\u{2028}\u{2029}\u{202E}")
        == "\\u{2028}\\u{2029}\\u{202E}"
    )
    // Combining Unicode scalar following backslash or quote must not bypass escaping.
    #expect(
      A2UISchemaGenerator.escapeSwiftStringLiteral("\\\u{0301}\"\u{0301}")
        == "\\\\\u{0301}\\\"\u{0301}"
    )
  }

  @Test func escapesMultilineJSON() throws {
    #expect(A2UISchemaGenerator.escapeSwiftMultilineString("a\"b\"\"c") == "a\"b\"\"c")
    #expect(A2UISchemaGenerator.escapeSwiftMultilineString("\"\"\"") == "\\\"\\\"\\\"")
    #expect(A2UISchemaGenerator.escapeSwiftMultilineString("\"\"\"\"") == "\\\"\\\"\\\"\"")
    #expect(A2UISchemaGenerator.escapeSwiftMultilineString("\"\"\"\"\"") == "\\\"\\\"\\\"\"\"")
    #expect(
      A2UISchemaGenerator.escapeSwiftMultilineString("\"\"\"\"\"\"") == "\\\"\\\"\\\"\\\"\\\"\\\""
    )
    // Combining scalar after backslash or triple quote must not bypass escaping.
    #expect(
      A2UISchemaGenerator.escapeSwiftMultilineString("\\\u{0301}(1+1)") == "\\\\\u{0301}(1+1)"
    )
    #expect(
      A2UISchemaGenerator.escapeSwiftMultilineString("\"\"\"\u{0301}") == "\\\"\\\"\\\"\u{0301}"
    )
    // JSON-encoded triple quotes remain escaped backslashes before quotes.
    #expect(
      A2UISchemaGenerator.escapeSwiftMultilineString("\\\"\\\"\\\"") == "\\\\\"\\\\\"\\\\\""
    )
    // Trailing backslash before newline must be escaped to avoid multiline line continuation.
    #expect(
      A2UISchemaGenerator.escapeSwiftMultilineString("line1\\\nline2") == "line1\\\\\nline2"
    )
    // Literal LF is kept for indentation; CR, tab, NUL, DEL, C1, separators, and bidi are escaped.
    #expect(
      A2UISchemaGenerator.escapeSwiftMultilineString(
        "line1\nline2\r\t\0\u{000B}\u{000C}\u{007F}\u{0085}\u{009B}\u{2028}\u{2029}\u{202E}"
      )
        == "line1\nline2\\r\\t\\0\\u{000B}\\u{000C}\\u{007F}\\u{0085}\\u{009B}"
        + "\\u{2028}\\u{2029}\\u{202E}"
    )

    let formatted = try A2UISchemaGenerator.formatEmbeddedJSON(
      ["text": "x\\\u{0301}y\u{007F}\u{202E}"],
      indent: 2
    )
    #expect(formatted.contains("\\\\\\\\\u{0301}"))
    #expect(formatted.contains("\\u{007F}"))
    #expect(formatted.contains("\\u{202E}"))
  }

  // MARK: - Standalone Enum Rendering

  @Test func renderStandaloneSchemaEnumRejectsUnsafeInputs() throws {
    #expect(
      throws: A2UISchemaGenerator.GeneratorError.invalidIdentifier(
        context: "schema enum typeName",
        value: "Bad { let x = 1 } enum Ignore"
      )
    ) {
      try A2UISchemaGenerator.renderStandaloneSchemaEnum(
        typeName: "Bad { let x = 1 } enum Ignore",
        docComment: "Doc",
        schemaURI: "https://a2ui.org/ok.json",
        schemaData: [:]
      )
    }
    #expect(
      throws: A2UISchemaGenerator.GeneratorError.invalidDocComment(
        context: "OkSchema docComment",
        value: "Line 1\npublic let injected = 1"
      )
    ) {
      try A2UISchemaGenerator.renderStandaloneSchemaEnum(
        typeName: "OkSchema",
        docComment: "Line 1\npublic let injected = 1",
        schemaURI: "https://a2ui.org/ok.json",
        schemaData: [:]
      )
    }
    #expect(
      throws: A2UISchemaGenerator.GeneratorError.invalidSchemaURI(
        context: "OkSchema schemaURI",
        value: "https://a2ui.org/ok\"; let x = 1 //"
      )
    ) {
      try A2UISchemaGenerator.renderStandaloneSchemaEnum(
        typeName: "OkSchema",
        docComment: "Doc",
        schemaURI: "https://a2ui.org/ok\"; let x = 1 //",
        schemaData: [:]
      )
    }
    let rendered = try A2UISchemaGenerator.renderStandaloneSchemaEnum(
      typeName: "OkSchema",
      docComment: "Valid schema.",
      schemaURI: "https://a2ui.org/ok.json",
      schemaData: ["type": "object"]
    )
    #expect(rendered.contains("public enum OkSchema {"))
    #expect(rendered.contains("public static let schemaURI = \"https://a2ui.org/ok.json\""))
  }

  // MARK: - End-to-End Fixtures

  @Test func generateA2UIJSONSchemasRejectsMaliciousID() throws {
    let maliciousID = "https://a2ui.org/x\"; public static let injected = 1; //"
    let root = try makeSpecFixture(overrides: [
      "specification/v0_9_1/json/server_to_client.json": [
        "$id": maliciousID
      ]
    ])
    defer { try? FileManager.default.removeItem(at: root) }

    #expect(
      throws: A2UISchemaGenerator.GeneratorError.invalidSchemaURI(
        context: "v0_9_1/server_to_client.json $id",
        value: maliciousID
      )
    ) {
      try A2UISchemaGenerator.generateA2UIJSONSchemas(repoRoot: root)
    }
  }

  @Test func generateA2UIJSONSchemasRejectsNonStringID() throws {
    for badID in [123 as Any, NSNull() as Any] {
      let root = try makeSpecFixture(overrides: [
        "specification/v1_0/json/agent_to_renderer.json": ["$id": badID]
      ])
      defer { try? FileManager.default.removeItem(at: root) }

      #expect {
        try A2UISchemaGenerator.generateA2UIJSONSchemas(repoRoot: root)
      } throws: { error in
        if case .invalidSchemaURI = error as? A2UISchemaGenerator.GeneratorError { return true }
        return false
      }
    }
  }

  @Test func generateA2UIJSONSchemasUsesFallbackWhenIDAbsent() throws {
    let root = try makeSpecFixture(overrides: [
      "specification/v1_0/json/agent_to_renderer.json": ["type": "object"]
    ])
    defer { try? FileManager.default.removeItem(at: root) }

    let output = try A2UISchemaGenerator.generateA2UIJSONSchemas(repoRoot: root)
    #expect(
      output.contains(
        "public static let schemaURI = "
          + "\"https://a2ui.org/specification/v1_0/agent_to_renderer.json\""
      )
    )
  }

  @Test func generateBasicCatalogRejectsInvalidComponentKey() throws {
    let badComponent: [String: Any] = ["type": "object", "properties": [:]]
    let root = try makeCatalogFixture(
      v091Components: ["Card = AnyComponentAPI(); //": badComponent],
      v10Components: ["Card = AnyComponentAPI(); //": badComponent]
    )
    defer { try? FileManager.default.removeItem(at: root) }

    #expect(
      throws: A2UISchemaGenerator.GeneratorError.invalidIdentifier(
        context: "v0.9.1 catalog component",
        value: "Card = AnyComponentAPI(); //"
      )
    ) {
      try A2UISchemaGenerator.generateBasicCatalogComponents(repoRoot: root)
    }
  }

  @Test func generateBasicCatalogRejectsSingleVersionInvalidKey() throws {
    let empty: [String: Any] = ["type": "object", "properties": [:]]
    let v091Root = try makeCatalogFixture(
      v091Components: ["Card": empty, "Bad-Key": empty],
      v10Components: ["Card": empty]
    )
    defer { try? FileManager.default.removeItem(at: v091Root) }

    #expect(
      throws: A2UISchemaGenerator.GeneratorError.invalidIdentifier(
        context: "v0.9.1 catalog component",
        value: "Bad-Key"
      )
    ) {
      try A2UISchemaGenerator.generateBasicCatalogComponents(repoRoot: v091Root)
    }

    let v10Root = try makeCatalogFixture(
      v091Components: ["Card": empty],
      v10Components: ["Card": empty, "Bad Key": empty]
    )
    defer { try? FileManager.default.removeItem(at: v10Root) }

    #expect(
      throws: A2UISchemaGenerator.GeneratorError.invalidIdentifier(
        context: "v1.0 catalog component",
        value: "Bad Key"
      )
    ) {
      try A2UISchemaGenerator.generateBasicCatalogComponents(repoRoot: v10Root)
    }
  }

  @Test func generateBasicCatalogRejectsKeywordPropertyAndCollisions() throws {
    let empty: [String: Any] = ["type": "object", "properties": [:]]
    let keywordRoot = try makeCatalogFixture(
      v091Components: ["Class": empty],
      v10Components: ["Class": empty]
    )
    defer { try? FileManager.default.removeItem(at: keywordRoot) }

    #expect(
      throws: A2UISchemaGenerator.GeneratorError.invalidIdentifier(
        context: "component property name for 'Class'",
        value: "class"
      )
    ) {
      try A2UISchemaGenerator.generateBasicCatalogComponents(repoRoot: keywordRoot)
    }

    let collisionRoot = try makeCatalogFixture(
      v091Components: ["Card": empty, "card": empty],
      v10Components: ["Card": empty, "card": empty]
    )
    defer { try? FileManager.default.removeItem(at: collisionRoot) }

    #expect(
      throws: A2UISchemaGenerator.GeneratorError.duplicatePropertyName(
        propertyName: "card",
        componentName: "card"
      )
    ) {
      try A2UISchemaGenerator.generateBasicCatalogComponents(repoRoot: collisionRoot)
    }
  }

  @Test func generateBasicCatalogEscapesCombiningScalarAfterBackslash() throws {
    let component: [String: Any] = [
      "type": "object",
      "properties": [
        "label": [
          "type": "string",
          "description": "edge \\\u{0301} value",
        ]
      ],
    ]
    let root = try makeCatalogFixture(
      v091Components: ["Card": component],
      v10Components: ["Card": component]
    )
    defer { try? FileManager.default.removeItem(at: root) }

    let output = try A2UISchemaGenerator.generateBasicCatalogComponents(repoRoot: root)
    #expect(output.contains("public static let card = AnyComponentAPI("))
    #expect(output.contains("edge \\\\\\\\\u{0301} value"))
  }

  // MARK: - Fixture Helpers

  private func makeTempDirectory() throws -> URL {
    let directory = FileManager.default.temporaryDirectory.appendingPathComponent(
      "a2ui-schema-gen-\(UUID().uuidString)",
      isDirectory: true
    )
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    return directory
  }

  private func writeJSON(_ object: [String: Any], to url: URL) throws {
    try FileManager.default.createDirectory(
      at: url.deletingLastPathComponent(),
      withIntermediateDirectories: true
    )
    let data = try JSONSerialization.data(withJSONObject: object, options: [.sortedKeys])
    try data.write(to: url)
  }

  private func makeSpecFixture(overrides: [String: [String: Any]]) throws -> URL {
    let root = try makeTempDirectory()
    let defaults: [String: [String: Any]] = [
      "specification/v0_9_1/json/common_types.json": [
        "$id": "https://a2ui.org/specification/v0_9/common_types.json"
      ],
      "specification/v0_9_1/json/server_to_client.json": [
        "$id": "https://a2ui.org/specification/v0_9_1/server_to_client.json"
      ],
      "specification/v0_9_1/json/client_to_server.json": [
        "$id": "https://a2ui.org/specification/v0_9_1/client_to_server.json"
      ],
      "specification/v0_9_1/json/client_capabilities.json": [
        "$id": "https://a2ui.org/specification/v0_9_1/client_capabilities.json"
      ],
      "specification/v1_0/json/common_types.json": [
        "$id": "https://a2ui.org/specification/v1_0/common_types.json"
      ],
      "specification/v1_0/json/catalog_definition.json": [
        "$id": "https://a2ui.org/specification/v1_0/catalog_definition.json"
      ],
      "specification/v1_0/json/agent_to_renderer.json": [
        "$id": "https://a2ui.org/specification/v1_0/agent_to_renderer.json"
      ],
      "specification/v1_0/json/renderer_to_agent.json": [
        "$id": "https://a2ui.org/specification/v1_0/renderer_to_agent.json"
      ],
      "specification/v1_0/json/renderer_capabilities.json": [
        "$id": "https://a2ui.org/specification/v1_0/renderer_capabilities.json"
      ],
    ]
    for (relativePath, body) in defaults {
      try writeJSON(overrides[relativePath] ?? body, to: root.appendingPathComponent(relativePath))
    }
    return root
  }

  private func makeCatalogFixture(
    v09Components: [String: [String: Any]] = [:],
    v091Components: [String: [String: Any]],
    v10Components: [String: [String: Any]]
  ) throws -> URL {
    let root = try makeTempDirectory()
    try writeJSON(
      ["components": v09Components],
      to: root.appendingPathComponent("catalogs/basic/v0_9/catalog.json")
    )
    try writeJSON(
      ["components": v091Components],
      to: root.appendingPathComponent("catalogs/basic/v0_9_1/catalog.json")
    )
    try writeJSON(
      ["components": v10Components],
      to: root.appendingPathComponent("catalogs/basic/v1/catalog.json")
    )
    return root
  }
}

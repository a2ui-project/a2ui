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
import BasicCatalog
import Foundation
import OrderedJSON
import Testing

/// Runs the shared `conformance/core/catalog.yaml` suite (non-`derive` actions).
struct CatalogConformanceTests {
  static let supportedActions: Set<String> = [
    "from_json",
    "round_trip",
    "to_json",
    "validation_schema",
  ]

  private static let knownCaseKeys: Set<String> = [
    "action",
    "builtinCatalog",
    "catalog",
    "catalogId",
    "catalogPath",
    "expect",
    "expectError",
    "expectFile",
    "protocolVersion",
  ]

  private static let knownFromJSONExpectKeys: Set<String> = [
    "catalogId",
    "componentMetadata",
    "components",
    "functions",
    "invalidComponents",
    "matchesBuiltinCatalog",
    "protocolVersion",
    "selfContained",
    "theme",
    "validComponents",
  ]

  private static let knownExpectErrorKeys: Set<String> = [
    "category",
    "message",
  ]

  @Test(arguments: ConformanceTestHelper.cases("core/catalog.yaml", actions: Self.supportedActions))
  func catalogConformance(_ conformanceCase: ConformanceCase) throws {
    let testCase = conformanceCase.rawDictionary
    let version = testCase["protocolVersion"] as? String
    let action = testCase["action"] as? String ?? ""
    let skippedReason: String? =
      version == "v0.8" && action != "round_trip"
      ? "protocol version v0.8 is not supported by A2UICore"
      : nil
    try ConformanceManifest.run(conformanceCase, skippedReason: skippedReason) {
      try ConformanceTestHelper.assertKnownKeys(
        testCase,
        Self.knownCaseKeys,
        "catalog.yaml case '\(conformanceCase.name)'"
      )
      try dispatchCatalogCase(testCase, action: action)
    }
  }

  private func dispatchCatalogCase(_ testCase: [String: Any], action: String) throws {
    switch action {
    case "from_json":
      try runFromJSONCase(testCase)
    case "to_json":
      try runToJSONCase(testCase)
    case "round_trip":
      try runRoundTripCase(testCase)
    case "validation_schema":
      try runValidationSchemaCase(testCase)
    default:
      throw UnknownConformanceKeyError("Unknown catalog.yaml action '\(action)'")
    }
  }

  // MARK: - Actions

  private func runFromJSONCase(_ testCase: [String: Any]) throws {
    let name = testCase["name"] as? String ?? "<unnamed>"
    if let errDict = (testCase["expectError"] ?? testCase["expect_error"]) as? [String: Any] {
      try ConformanceTestHelper.assertKnownKeys(
        errDict,
        Self.knownExpectErrorKeys,
        "catalog.yaml expectError in '\(name)'",
        allowMetadata: false
      )
    }
    let expectError = ConformanceTestHelper.parseExpectError(
      testCase["expectError"] ?? testCase["expect_error"]
    )
    if let expectError {
      assertFromJSONThrows(testCase, expectError: expectError, caseName: name)
      return
    }
    let catalog = try loadCatalogFromTestCase(testCase)
    if let expect = testCase["expect"] as? [String: Any] {
      try ConformanceTestHelper.assertKnownKeys(
        expect,
        Self.knownFromJSONExpectKeys,
        "catalog.yaml expect in '\(name)'",
        allowMetadata: false
      )
      try assertFromJSONExpectations(catalog, expect: expect, caseName: name)
    }
  }

  private func assertFromJSONThrows(
    _ testCase: [String: Any],
    expectError: ConformanceExpectError,
    caseName: String
  ) {
    assertCatalogError(expectError: expectError, caseName: caseName) {
      _ = try loadCatalogFromTestCase(testCase)
    }
  }

  private func assertCatalogError(
    expectError: ConformanceExpectError,
    caseName: String,
    operation: () throws -> Void
  ) {
    do {
      try operation()
      Issue.record("[\(caseName)] Expected \(expectError.category ?? "error") to be thrown")
    } catch let error as A2UICatalogError {
      #expect(
        expectError.category == nil || expectError.category == "CatalogError",
        "[\(caseName)] Unexpected A2UICatalogError for \(String(describing: expectError.category))"
      )
      if let expectedMessage = expectError.message, !expectedMessage.isEmpty {
        #expect(
          ConformanceTestHelper.messageMatches(error.message, expected: expectedMessage),
          "[\(caseName)] Expected message containing '\(expectedMessage)', got '\(error.message)'"
        )
      }
    } catch let error as A2UIValidationError {
      #expect(
        expectError.category == nil || expectError.category == "ValidationError",
        "[\(caseName)] Unexpected ValidationError for \(String(describing: expectError.category))"
      )
      if let expectedMessage = expectError.message, !expectedMessage.isEmpty {
        #expect(
          ConformanceTestHelper.messageMatches(error.message, expected: expectedMessage),
          "[\(caseName)] Expected message containing '\(expectedMessage)', got '\(error.message)'"
        )
      }
    } catch {
      Issue.record("[\(caseName)] Expected A2UICatalogError or A2UIValidationError, got \(error)")
    }
  }

  private func runToJSONCase(_ testCase: [String: Any]) throws {
    let name = testCase["name"] as? String ?? "<unnamed>"
    guard let expectFile = testCase["expectFile"] as? String else { return }
    let expectedJSON = try ConformanceTestHelper.loadRepositoryJSON(path: expectFile)
    let catalog: AnyCatalog
    if let builtin = testCase["builtinCatalog"] as? String {
      guard builtin == "basic",
        let rawVersion = testCase["protocolVersion"] as? String,
        let version = A2UIProtocolVersion(lenientRawValue: rawVersion)
      else {
        throw UnknownConformanceKeyError(
          "[\(name)] Unknown builtinCatalog '\(builtin)'"
        )
      }
      catalog = BasicCatalog.makeCatalog(version: version)
    } else {
      catalog = try loadCatalogFromTestCase(testCase)
    }

    let differences = ConformanceTestHelper.jsonDifferences(
      catalog.toJSON(),
      expected: expectedJSON
    )
    #expect(
      differences.isEmpty,
      "[\(name)] toJSON() differs from \(expectFile):\n\(differences.joined(separator: "\n"))"
    )
  }

  private func runRoundTripCase(_ testCase: [String: Any]) throws {
    let name = testCase["name"] as? String ?? "<unnamed>"
    let source = try extractRawCatalogSchema(from: testCase)
    let catalogID = testCase["catalogId"] as? String
    let protocolVersion = testCase["protocolVersion"] as? String

    let firstCatalog = try Catalog.fromJSON(
      source,
      id: catalogID,
      protocolVersion: protocolVersion
    )
    let firstOut = firstCatalog.toJSON()
    let firstDiffs = ConformanceTestHelper.jsonDifferences(firstOut, expected: source)
    #expect(
      firstDiffs.isEmpty,
      "[\(name)] First toJSON() differs from source:\n\(firstDiffs.joined(separator: "\n"))"
    )

    let secondCatalog = try Catalog.fromJSON(
      firstOut,
      id: catalogID,
      protocolVersion: protocolVersion
    )
    let secondOut = secondCatalog.toJSON()
    let secondDiffs = ConformanceTestHelper.jsonDifferences(secondOut, expected: firstOut)
    #expect(
      secondDiffs.isEmpty,
      "[\(name)] toJSON() is not idempotent:\n\(secondDiffs.joined(separator: "\n"))"
    )
  }

  private func runValidationSchemaCase(_ testCase: [String: Any]) throws {
    let name = testCase["name"] as? String ?? "<unnamed>"
    if let errDict = (testCase["expectError"] ?? testCase["expect_error"]) as? [String: Any] {
      try ConformanceTestHelper.assertKnownKeys(
        errDict,
        Self.knownExpectErrorKeys,
        "catalog.yaml validation_schema expectError in '\(name)'",
        allowMetadata: false
      )
    }
    if let expectError = ConformanceTestHelper.parseExpectError(
      testCase["expectError"] ?? testCase["expect_error"]
    ) {
      assertCatalogError(expectError: expectError, caseName: name) {
        let catalog = try loadCatalogFromTestCase(testCase)
        _ = catalog.validationSchema()
      }
      return
    }
    guard let expectFile = testCase["expectFile"] as? String else { return }
    let catalog = try loadCatalogFromTestCase(testCase)
    let expectedSchema = try ConformanceTestHelper.loadRepositoryJSON(path: expectFile)
    let diffs = ConformanceTestHelper.jsonDifferences(
      catalog.validationSchema(),
      expected: expectedSchema
    )
    #expect(
      diffs.isEmpty,
      "[\(name)] validationSchema() differs from \(expectFile):\n\(diffs.joined(separator: "\n"))"
    )
  }

  // MARK: - Catalog Loading

  private func loadCatalogFromTestCase(_ testCase: [String: Any]) throws -> AnyCatalog {
    let rawSchema = try extractRawCatalogSchema(from: testCase)
    return try Catalog.fromJSON(
      rawSchema,
      id: testCase["catalogId"] as? String,
      protocolVersion: testCase["protocolVersion"] as? String
    )
  }

  private func extractRawCatalogSchema(from testCase: [String: Any]) throws -> JSONValue {
    if let catalogPath = testCase["catalogPath"] as? String {
      return try ConformanceTestHelper.loadRepositoryJSON(path: catalogPath)
    }
    if let rawCatalog = testCase["catalog"] {
      return ConformanceTestHelper.toJSONValue(rawCatalog)
    }
    throw A2UICatalogError("Missing catalog or catalogPath in test case")
  }

  // MARK: - Assertions

  private func assertFromJSONExpectations(
    _ catalog: AnyCatalog,
    expect: [String: Any],
    caseName: String
  ) throws {
    if let expectedID = expect["catalogId"] as? String {
      #expect(catalog.id == expectedID, "[\(caseName)] catalogId mismatch")
    }
    if let expectedVersion = expect["protocolVersion"] as? String {
      let normalizedExpected = expectedVersion == "v1.0" ? "1.0" : expectedVersion
      #expect(
        catalog.protocolVersion == normalizedExpected || catalog.protocolVersion == expectedVersion,
        "[\(caseName)] protocolVersion mismatch: got \(catalog.protocolVersion ?? "nil")"
      )
    }
    if expect["selfContained"] as? Bool == true {
      assertSelfContained(catalog.validationSchema(), caseName: caseName, requireRefs: true)
    }
    if let rawExpectedTheme = expect["theme"] {
      #expect(catalog.themeSchema != nil, "[\(caseName)] Expected non-nil themeSchema")
      let doc = catalog.toJSON()
      let actualTheme = doc["theme"] ?? doc["$defs"]?["theme"] ?? .null
      let expectedTheme = ConformanceTestHelper.toJSONValue(rawExpectedTheme)
      let diffs = ConformanceTestHelper.jsonDifferences(actualTheme, expected: expectedTheme)
      #expect(
        diffs.isEmpty,
        "[\(caseName)] theme differs from expected:\n\(diffs.joined(separator: "\n"))"
      )
    }
    if expect["matchesBuiltinCatalog"] as? Bool == true {
      try assertMatchesBuiltinCatalog(loaded: catalog, caseName: caseName)
    }
    if let rawComponents = expect["components"] {
      assertExpectedComponents(rawComponents, catalog: catalog, caseName: caseName)
    }
    if let expCompMeta = expect["componentMetadata"] as? [String: Any] {
      assertExpectedComponentMetadata(expCompMeta, catalog: catalog, caseName: caseName)
    }
    if let rawFunctions = expect["functions"] {
      assertExpectedFunctions(rawFunctions, catalog: catalog, caseName: caseName)
    }
    try assertComponentValidationCases(catalog, expect: expect, caseName: caseName)
  }

  private func assertSelfContained(
    _ document: JSONValue,
    caseName: String,
    requireRefs: Bool
  ) {
    let refs = collectAllRefs(in: document)
    if requireRefs {
      #expect(!refs.isEmpty, "[\(caseName)] Expected validationSchema() to contain references")
      for ref in refs {
        #expect(ref.hasPrefix("#"), "[\(caseName)] Reference '\(ref)' leaves the document")
      }
    }
    for ref in refs where ref.hasPrefix("#/") {
      #expect(
        resolvesJSONPointer(ref, in: document),
        "[\(caseName)] Dangling local reference '\(ref)'"
      )
    }
  }

  private func collectAllRefs(in node: JSONValue) -> [String] {
    switch node {
    case .array(let items):
      return items.flatMap(collectAllRefs(in:))
    case .object(let obj):
      var refs: [String] = []
      if let ref = obj["$ref"]?.stringValue {
        refs.append(ref)
      }
      for value in obj.values {
        refs.append(contentsOf: collectAllRefs(in: value))
      }
      return refs
    default:
      return []
    }
  }

  private func resolvesJSONPointer(_ pointer: String, in document: JSONValue) -> Bool {
    guard pointer.hasPrefix("#/") else { return false }
    let segments = pointer.dropFirst(2).split(separator: "/", omittingEmptySubsequences: false)
    var current = document
    for rawSegment in segments {
      let segment =
        String(rawSegment)
        .replacingOccurrences(of: "~1", with: "/")
        .replacingOccurrences(of: "~0", with: "~")
      guard let obj = current.objectValue, let next = obj[segment] else { return false }
      current = next
    }
    return true
  }

  private func assertMatchesBuiltinCatalog(loaded: AnyCatalog, caseName: String) throws {
    let version = try #require(
      loaded.a2uiProtocolVersion,
      "[\(caseName)] Unsupported builtin protocolVersion '\(loaded.protocolVersion ?? "nil")'"
    )
    let builtin = BasicCatalog.makeCatalog(version: version)
    #expect(loaded.id == builtin.id, "[\(caseName)] Builtin catalog id mismatch")
    #expect(
      loaded.protocolVersion == builtin.protocolVersion,
      "[\(caseName)] Builtin catalog protocolVersion mismatch"
    )
    #expect(
      componentShapes(of: loaded) == componentShapes(of: builtin),
      "[\(caseName)] Builtin catalog component shapes mismatch"
    )
    #expect(
      functionSignatures(of: loaded) == functionSignatures(of: builtin),
      "[\(caseName)] Builtin catalog function signatures mismatch"
    )
  }

  private func componentShapes(of catalog: AnyCatalog) -> [String: [String: [String]]] {
    let envelope: Set<String> = ["id", "component"]
    let components = catalog.validationSchema()["components"]?.objectValue ?? [:]
    var shapes: [String: [String: [String]]] = [:]
    for (name, schema) in components {
      let propKeys =
        (schema["properties"]?.objectValue?.keys.filter { !envelope.contains($0) } ?? []).sorted()
      let reqKeys =
        (schema["required"]?.arrayValue?.compactMap(\.stringValue).filter {
          !envelope.contains($0)
        } ?? []).sorted()
      shapes[name] = ["properties": propKeys, "required": reqKeys]
    }
    return shapes
  }

  private func functionSignatures(of catalog: AnyCatalog) -> [String: [String: String]] {
    var signatures: [String: [String: String]] = [:]
    for (name, fn) in catalog.functions where name != "@index" {
      signatures[name] = [
        "returnType": fn.api.returnType.rawValue,
        "allowedCallers": fn.api.allowedCallers.rawValue,
        "requiresUserActivation": String(fn.api.requiresUserActivation),
      ]
    }
    return signatures
  }

  private func assertExpectedComponents(
    _ rawExpected: Any,
    catalog: AnyCatalog,
    caseName: String
  ) {
    if let expectedNames = rawExpected as? [String] {
      #expect(
        Set(catalog.components.keys) == Set(expectedNames),
        """
        [\(caseName)] Expected component names \(expectedNames), \
        got \(Array(catalog.components.keys))
        """
      )
      return
    }
    guard let expectedDict = rawExpected as? [String: Any] else { return }
    for (compName, rawSpec) in expectedDict {
      guard let comp = catalog.components[compName] else {
        Issue.record("[\(caseName)] Missing expected component '\(compName)'")
        continue
      }
      assertSingleComponentMetadata(
        comp,
        spec: (rawSpec as? [String: Any]) ?? [:],
        caseName: caseName
      )
    }
  }

  private func assertSingleComponentMetadata(
    _ comp: AnyComponentAPI,
    spec: [String: Any],
    caseName: String
  ) {
    if let expParents = spec["allowedParents"] as? [String] {
      #expect(
        comp.allowedParents == expParents,
        "[\(caseName)] \(comp.name) allowedParents mismatch"
      )
    }
    if let expChildren = spec["allowedChildren"] as? [String] {
      #expect(
        comp.allowedChildren == expChildren,
        "[\(caseName)] \(comp.name) allowedChildren mismatch"
      )
    }
    if let expDesc = spec["description"] as? String {
      let actualDesc =
        comp.schema.jsonValue["description"]?.stringValue
        ?? comp.metadata?["description"]?.stringValue
      #expect(actualDesc == expDesc, "[\(caseName)] \(comp.name) description mismatch")
    }
  }

  private func assertExpectedComponentMetadata(
    _ expectedMetadata: [String: Any],
    catalog: AnyCatalog,
    caseName: String
  ) {
    for (compName, rawMeta) in expectedMetadata {
      guard let comp = catalog.components[compName] else {
        Issue.record("[\(caseName)] Missing component '\(compName)' for componentMetadata check")
        continue
      }
      if rawMeta is NSNull {
        #expect(comp.metadata == nil, "[\(caseName)] Expected nil metadata for '\(compName)'")
      } else {
        let expectedDict = try? MetadataValidator.validate(
          ConformanceTestHelper.toJSONValue(rawMeta),
          pathPrefix: "components.\(compName).metadata"
        )
        #expect(
          MetadataValidator.areEqual(comp.metadata, expectedDict),
          "[\(caseName)] componentMetadata mismatch for '\(compName)'"
        )
      }
    }
  }

  private func assertExpectedFunctions(
    _ rawExpected: Any,
    catalog: AnyCatalog,
    caseName: String
  ) {
    let declaredFuncNames = Set(catalog.functions.keys.filter { !$0.hasPrefix("@") })
    if let expectedNames = rawExpected as? [String] {
      #expect(
        declaredFuncNames == Set(expectedNames),
        "[\(caseName)] Expected function names \(expectedNames), got \(Array(declaredFuncNames))"
      )
      return
    }
    guard let expectedDict = rawExpected as? [String: Any] else { return }
    for (funcName, rawSpec) in expectedDict {
      guard let fn = catalog.functions[funcName] else {
        Issue.record("[\(caseName)] Missing expected function '\(funcName)'")
        continue
      }
      assertSingleFunctionMetadata(
        fn.api,
        spec: (rawSpec as? [String: Any]) ?? [:],
        caseName: caseName
      )
    }
  }

  private func assertSingleFunctionMetadata(
    _ api: FunctionAPI,
    spec: [String: Any],
    caseName: String
  ) {
    if let expReturn = spec["returnType"] as? String {
      #expect(api.returnType.rawValue == expReturn, "[\(caseName)] \(api.name) returnType mismatch")
    }
    if let expCallers = spec["allowedCallers"] as? String {
      #expect(
        api.allowedCallers.rawValue == expCallers,
        "[\(caseName)] \(api.name) allowedCallers mismatch"
      )
    }
    if let expActivation = spec["requiresUserActivation"] as? Bool {
      #expect(
        api.requiresUserActivation == expActivation,
        "[\(caseName)] \(api.name) requiresUserActivation mismatch"
      )
    }
  }

  private func assertComponentValidationCases(
    _ catalog: AnyCatalog,
    expect: [String: Any],
    caseName: String
  ) throws {
    let version = catalog.a2uiProtocolVersion ?? .v10
    let config = ValidationConfig(allowUnknownElements: false, protocolVersion: version)
    let validator = PayloadValidator(catalog: catalog, config: config)

    if let validComps = expect["validComponents"] as? [[String: Any]] {
      for comp in validComps {
        try validator.validateComponent(ConformanceTestHelper.toJSONValue(comp))
      }
    }
    if let invalidComps = expect["invalidComponents"] as? [[String: Any]] {
      for comp in invalidComps {
        let jsonComp = ConformanceTestHelper.toJSONValue(comp)
        #expect(
          throws: (any Error).self,
          "[\(caseName)] Expected component \(comp) to fail validation"
        ) {
          try validator.validateComponent(jsonComp)
        }
      }
    }
  }
}

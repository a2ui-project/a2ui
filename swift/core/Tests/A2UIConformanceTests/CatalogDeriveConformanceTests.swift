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
import OrderedJSON
import Testing

/// Runs the `derive` cases of the shared `conformance/core/catalog.yaml` suite.
struct CatalogDeriveConformanceTests {
  private static let knownCaseKeys: Set<String> = [
    "action",
    "args",
    "catalog",
    "catalogPath",
    "expect",
    "expectError",
  ]

  private static let knownArgsKeys: Set<String> = [
    "catalogId",
    "components",
    "functions",
    "instructions",
  ]

  private static let knownExpectKeys: Set<String> = [
    "absentKeys",
    "catalogId",
    "components",
    "functions",
    "instructions",
    "protocolVersion",
    "theme",
  ]

  private static let knownExpectErrorKeys: Set<String> = [
    "category",
    "message",
  ]

  @Test(arguments: ConformanceTestHelper.cases("core/catalog.yaml", action: "derive"))
  func catalogDeriveConformance(_ conformanceCase: ConformanceCase) throws {
    try ConformanceManifest.run(conformanceCase) {
      try runDeriveCase(conformanceCase.json, name: conformanceCase.name)
    }
  }

  private func runDeriveCase(_ testCase: JSONValue, name: String) throws {
    if let obj = testCase.objectValue {
      try ConformanceTestHelper.assertKnownKeys(
        obj,
        Self.knownCaseKeys,
        "catalog.yaml derive case '\(name)'"
      )
    }
    let source = try sourceCatalog(of: testCase)
    let args = testCase["args"]
    if let argsObj = args?.objectValue {
      try ConformanceTestHelper.assertKnownKeys(
        argsObj,
        Self.knownArgsKeys,
        "catalog.yaml derive args in '\(name)'",
        allowMetadata: false
      )
    }
    let catalogID = try #require(args?["catalogId"]?.stringValue, "\(name): no catalogId")
    let sourceVersion = source.protocolVersion ?? "v0.9"
    let components = try args?["components"]?.arrayValue.map { entries in
      try entries.map { try componentEntry($0, protocolVersion: sourceVersion) }
    }
    let functions = try args?["functions"]?.arrayValue.map { entries in
      try entries.map { try functionEntry($0, protocolVersion: sourceVersion) }
    }
    let instructions = args?["instructions"]?.stringValue

    if let expectError = testCase["expectError"] {
      if let errObj = expectError.objectValue {
        try ConformanceTestHelper.assertKnownKeys(
          errObj,
          Self.knownExpectErrorKeys,
          "catalog.yaml derive expectError in '\(name)'",
          allowMetadata: false
        )
      }
      #expect(expectError["category"]?.stringValue == "CatalogError", "\(name)")
      let message = expectError["message"]?.stringValue ?? ""
      do {
        _ = try source.derive(
          id: catalogID,
          components: components,
          functions: functions,
          instructions: instructions
        )
        Issue.record("\(name): expected A2UICatalogError")
      } catch let error as A2UICatalogError {
        #expect(error.message.contains(message), "\(name): \(error.message)")
      }
      return
    }

    let derived = try source.derive(
      id: catalogID,
      components: components,
      functions: functions,
      instructions: instructions
    )
    let document = derived.toJSON()
    let expect = try #require(testCase["expect"], "\(name): no expect")
    if let expectObj = expect.objectValue {
      try ConformanceTestHelper.assertKnownKeys(
        expectObj,
        Self.knownExpectKeys,
        "catalog.yaml derive expect in '\(name)'",
        allowMetadata: false
      )
    }
    if let expectedID = expect["catalogId"]?.stringValue {
      #expect(derived.id == expectedID, "\(name)")
      #expect(document["catalogId"]?.stringValue == expectedID, "\(name)")
    }
    if let expectedVersion = expect["protocolVersion"]?.stringValue {
      #expect(derived.protocolVersion == expectedVersion, "\(name)")
      #expect(document["protocolVersion"]?.stringValue == expectedVersion, "\(name)")
    }
    if let expectedComponents = expect["components"] {
      try checkComponents(
        of: derived,
        document: document,
        against: expectedComponents,
        name: name
      )
    }
    if let expectedFunctions = expect["functions"] {
      try checkFunctions(
        of: derived,
        document: document,
        against: expectedFunctions,
        name: name
      )
    }
    if let expectedTheme = expect["theme"] {
      let writtenTheme = document["theme"] ?? document["$defs"]?["theme"] ?? .null
      let diffs = ConformanceTestHelper.jsonDifferences(writtenTheme, expected: expectedTheme)
      #expect(diffs.isEmpty, "\(name) theme:\n\(diffs.joined(separator: "\n"))")
    }
    if let expectedInstructions = expect["instructions"] {
      let expectedText = try #require(expectedInstructions.stringValue, "\(name): bad instructions")
      #expect(derived.instructions == expectedText, "\(name)")
      #expect(document["instructions"]?.stringValue == expectedText, "\(name)")
    }
    if let absentKeys = expect["absentKeys"] {
      let keys = try #require(absentKeys.arrayValue, "\(name): bad absentKeys")
      for key in keys {
        let keyName = try #require(key.stringValue, "\(name): bad absentKeys")
        #expect(document[keyName] == nil, "\(name): expected '\(keyName)' absent in toJSON()")
      }
    }
  }

  private func checkComponents(
    of catalog: AnyCatalog,
    document: JSONValue,
    against expected: JSONValue,
    name: String
  ) throws {
    if let names = expected.arrayValue {
      #expect(Set(catalog.components.keys) == Set(names.compactMap(\.stringValue)), "\(name)")
      return
    }
    let schemas = try #require(expected.objectValue, "\(name): bad components")
    #expect(Set(catalog.components.keys) == Set(schemas.keys), "\(name)")
    for (componentName, expectedSchema) in schemas {
      let actualSchema = document["components"]?[componentName] ?? .null
      let diffs = ConformanceTestHelper.jsonDifferences(actualSchema, expected: expectedSchema)
      #expect(
        diffs.isEmpty,
        "\(name) \(componentName):\n\(diffs.joined(separator: "\n"))"
      )
    }
  }

  private func checkFunctions(
    of catalog: AnyCatalog,
    document: JSONValue,
    against expected: JSONValue,
    name: String
  ) throws {
    // A v1.0 catalog holds synthetic `@index`, which catalog documents do not list.
    let actualNames = Set(catalog.functions.keys).subtracting(["@index"])
    if let names = expected.arrayValue {
      #expect(actualNames == Set(names.compactMap(\.stringValue)), "\(name)")
      return
    }
    let schemas = try #require(expected.objectValue, "\(name): bad functions")
    #expect(actualNames == Set(schemas.keys), "\(name)")
    for (funcName, expectedSchema) in schemas {
      let actualSchema = document["functions"]?[funcName] ?? .null
      let diffs = ConformanceTestHelper.jsonDifferences(actualSchema, expected: expectedSchema)
      #expect(diffs.isEmpty, "\(name) \(funcName):\n\(diffs.joined(separator: "\n"))")
    }
  }

  /// The catalog a case derives from, loaded via `Catalog.fromJSON`.
  private func sourceCatalog(of testCase: JSONValue) throws -> AnyCatalog {
    let document =
      if let path = testCase["catalogPath"]?.stringValue {
        try ConformanceTestHelper.loadRepositoryJSON(path: path)
      } else {
        try #require(testCase["catalog"], "case has no catalog")
      }
    return try Catalog.fromJSON(document)
  }

  private func componentEntry(
    _ value: JSONValue,
    protocolVersion: String
  ) throws -> DerivedCatalogEntry<AnyComponentAPI> {
    if let name = value.stringValue { return .keep(name) }
    let (name, definition) = try onlyEntry(of: value)
    let holder = try Catalog.fromJSON(
      .object([
        "catalogId": .string("conformance:derive-entries"),
        "protocolVersion": .string(protocolVersion),
        "components": .object([name: definition]),
      ])
    )
    let component = try #require(holder.components[name])
    return .add(component)
  }

  private func functionEntry(
    _ value: JSONValue,
    protocolVersion: String
  ) throws -> DerivedCatalogEntry<any FunctionImplementation> {
    if let name = value.stringValue { return .keep(name) }
    let (name, definition) = try onlyEntry(of: value)
    let holder = try Catalog.fromJSON(
      .object([
        "catalogId": .string("conformance:derive-entries"),
        "protocolVersion": .string(protocolVersion),
        "functions": .object([name: definition]),
      ])
    )
    let fn = try #require(holder.functions[name])
    return .add(fn)
  }

  private func onlyEntry(of value: JSONValue) throws -> (String, JSONValue) {
    let object = try #require(value.objectValue, "entry is neither a name nor a map")
    try #require(object.count == 1, "a new entry must be a map with one key")
    let entry = try #require(object.elements.first)
    return (entry.key, entry.value)
  }
}

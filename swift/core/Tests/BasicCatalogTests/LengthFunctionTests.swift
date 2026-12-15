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
import Testing

@testable import BasicCatalog

@MainActor
private final class MockFunctionHandler: FunctionHandler {
  func function(named: String, catalogID: String?) -> (any FunctionImplementation)? {
    return nil
  }
}

@MainActor
struct LengthFunctionTests {

  let function = LengthFunction()
  let context = DataContext(
    dataModel: DataModel(), path: "", functionHandler: MockFunctionHandler())

  // MARK: - Initialization

  @Test func initializesWithExpectedAPI() {
    #expect(function.api.name == "length")
    #expect(function.api.returnType == .boolean)
  }

  // MARK: - Boundary & Type Evaluation

  @Test func evaluatesToTrueWhenOnlyMinIsProvidedAndValid() throws {
    let result = try function.evaluate(
      arguments: ["value": .string("hello"), "min": .number(3)], context: context)
    #expect(result == .boolean(true))
  }

  @Test func evaluatesToTrueWhenOnlyMaxIsProvidedAndValid() throws {
    let result = try function.evaluate(
      arguments: ["value": .string("hello"), "max": .number(10)], context: context)
    #expect(result == .boolean(true))
  }

  @Test func evaluatesToFalseWhenMissingValueIsShorterThanMin() throws {
    let result = try function.evaluate(arguments: ["min": .number(3)], context: context)
    #expect(result == .boolean(false))
  }

  @Test func evaluatesToTrueWhenMissingValueIsWithinMax() throws {
    let result = try function.evaluate(arguments: ["max": .number(10)], context: context)
    #expect(result == .boolean(true))
  }

  @Test func evaluatesToTrueWhenNullValueIsWithinMax() throws {
    let result = try function.evaluate(
      arguments: ["value": .null, "max": .number(10)], context: context)
    #expect(result == .boolean(true))
  }

  @Test func evaluatesToFalseWhenNullValueIsShorterThanMin() throws {
    let result = try function.evaluate(
      arguments: ["value": .null, "min": .number(1)], context: context)
    #expect(result == .boolean(false))
  }

  @Test func returnsValidResultWhenNullValueIsWithinMax() throws {
    let result = try LengthFunction(returnValidationResult: true).evaluate(
      arguments: ["value": .null, "max": .number(10)], context: context)
    #expect(result == .object(["valid": .boolean(true)]))
  }

  @Test func evaluatesToFalseWhenValueIsNotAString() throws {
    let result = try function.evaluate(
      arguments: ["value": .number(100), "max": .number(10)], context: context)
    #expect(result == .boolean(false))
  }

  @Test func schemaAcceptsStringAndArrayAndRejectsNumber() {
    #expect(
      function.api.schema.validate(
        .object(["value": .string("hello"), "min": .integer(1)])
      ).isValid)
    #expect(
      function.api.schema.validate(
        .object([
          "value": .array([.string("A"), .string("B")]), "min": .integer(2), "max": .integer(3),
        ])
      ).isValid)
    #expect(
      !function.api.schema.validate(
        .object(["value": .integer(42), "min": .integer(1)])
      ).isValid)
  }

  @Test func countsUnicodeCodePointsForAstralAndMultiScalarStrings() throws {
    let v10 = LengthFunction(returnValidationResult: true)

    #expect(
      try function.evaluate(
        arguments: ["value": .string("Thumbs 👍"), "max": .number(8)], context: context)
        == .boolean(true))
    #expect(
      try v10.evaluate(
        arguments: ["value": .string("👍🏽"), "min": .number(2), "max": .number(2)],
        context: context) == .object(["valid": .boolean(true)]))
    #expect(
      try v10.evaluate(
        arguments: ["value": .string("👍🏽"), "max": .number(1)], context: context)
        == .object(["valid": .boolean(false)]))
    #expect(
      try function.evaluate(
        arguments: ["value": .string("e\u{0301}"), "min": .number(2), "max": .number(2)],
        context: context) == .boolean(true))
    #expect(
      try function.evaluate(
        arguments: ["value": .string("👨‍👩‍👧‍👦"), "max": .number(1)], context: context)
        == .boolean(false))
  }
}

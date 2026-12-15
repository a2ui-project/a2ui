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
struct EmailFunctionTests {

  let function = EmailFunction()
  let context = DataContext(
    dataModel: DataModel(), path: "", functionHandler: MockFunctionHandler())

  // MARK: - Initialization

  @Test func initializesWithExpectedAPI() {
    #expect(function.api.name == "email")
    #expect(function.api.returnType == .boolean)
  }

  // MARK: - Evaluation

  @Test func evaluatesToTrueWhenEmailIsValid() throws {
    let result = try function.evaluate(
      arguments: ["value": .string("test@example.com")], context: context)
    #expect(result == .boolean(true))
  }

  @Test func evaluatesToFalseWhenEmailIsInvalid() throws {
    let result = try function.evaluate(
      arguments: ["value": .string("test@example")], context: context)
    #expect(result == .boolean(false))
  }

  @Test func evaluatesToFalseWhenEmailIsMissingDomain() throws {
    let result = try function.evaluate(
      arguments: ["value": .string("test@.com")], context: context)
    #expect(result == .boolean(false))
  }

  @Test func evaluatesToFalseWhenEmailIsMissingUser() throws {
    let result = try function.evaluate(
      arguments: ["value": .string("@example.com")], context: context)
    #expect(result == .boolean(false))
  }

  @Test func evaluatesToFalseWhenEmailHasSpaces() throws {
    let result = try function.evaluate(
      arguments: ["value": .string("te st@example.com")], context: context)
    #expect(result == .boolean(false))
  }

  @Test func evaluatesToFalseWhenValueIsMissing() throws {
    let result = try function.evaluate(
      arguments: [:], context: context)
    #expect(result == .boolean(false))
  }

  @Test func evaluatesToFalseWhenValueIsNotAString() throws {
    let result = try function.evaluate(
      arguments: ["value": .boolean(true)], context: context)
    #expect(result == .boolean(false))
  }

  @Test func acceptsRFC5321AtextAndSingleCharTLD() throws {
    let v10 = EmailFunction(returnValidationResult: true)

    for address in [
      "o'brien@example.com",
      "user!#$%&'*+/=?^_`{|}~-@example.com",
      "user@example.x",
    ] {
      #expect(
        try function.evaluate(arguments: ["value": .string(address)], context: context)
          == .boolean(true))
      #expect(
        try v10.evaluate(arguments: ["value": .string(address)], context: context)
          == .object(["valid": .boolean(true)]))
    }
  }

  @Test func rejectsInvalidDotsAndDomainHyphens() throws {
    for address in [
      "a..b@example.com",
      ".user@example.com",
      "user.@example.com",
      "user@-example.com",
      "user@example-.com",
      "user@example.com\n",
    ] {
      #expect(
        try function.evaluate(arguments: ["value": .string(address)], context: context)
          == .boolean(false))
    }
  }
}

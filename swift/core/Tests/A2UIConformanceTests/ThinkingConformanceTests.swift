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

/// Runs the shared `conformance/core/thinking.yaml` suite against
/// `removeA2UIThinking`.
struct ThinkingConformanceTests {
  private static let knownCaseKeys: Set<String> = [
    "action",
    "expect",
    "input",
  ]

  @Test(
    arguments: ConformanceTestHelper.cases(
      "core/thinking.yaml",
      action: "remove_a2ui_thinking"
    )
  )
  func thinkingConformance(_ conformanceCase: ConformanceCase) throws {
    try ConformanceManifest.run(conformanceCase) {
      let testCase = conformanceCase.rawDictionary
      let name = conformanceCase.name
      try ConformanceTestHelper.assertKnownKeys(
        testCase,
        Self.knownCaseKeys,
        "thinking.yaml case '\(name)'"
      )
      let input = try #require(testCase["input"] as? String, "\(name): missing input")
      let expected = try #require(testCase["expect"] as? String, "\(name): missing expect")
      #expect(removeA2UIThinking(input) == expected, "\(name)")
    }
  }
}

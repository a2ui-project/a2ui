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

struct RegexSubsetTests {
  @Test func parsesValidPortableSubsetConstructs() throws {
    let validPatterns = [
      "",
      "abc",
      "^abc$",
      "\\bword\\B",
      "a|b|c",
      "(abc)",
      "(?:abc)",
      "(?=abc)abc",
      "(?!abc)def",
      "a*b+c?d{2}e{2,}f{2,5}",
      "a*?b+?c??d{2,5}?",
      "[a-zA-Z0-9_-]",
      "[^0-9]",
      "[\\d\\w\\s\\D\\W\\S]",
      "\\t\\n\\r\\f\\v",
      "\\^\\$\\\\\\.\\*\\+\\?\\(\\)\\[\\]\\{\\}\\|\\/",
      "\\x41\\u0042\\u{43}\\u{1F600}",
      "\\0",
      "[\\b]",
      "a{1,1000}",
      "[-a]",
      "[a-]",
      "[\\-a]",
      ".",
    ]
    for pattern in validPatterns {
      let res = RegexSubset.analyze(pattern)
      #expect(res.ok, "Expected valid pattern: \(pattern)")
      #expect(res.ast != nil)
    }
  }

  @Test func rejectsUnsupportedSyntaxWithToken() {
    let invalidPatterns = [
      "(a)\\1",
      "\\1",
      "(?<name>a)",
      "(?<=a)b",
      "(?<!a)b",
      "(?i)abc",
      "(?i:abc)",
      "(?>abc)",
      "a*+",
      "a++",
      "a?+",
      "a{2,3}+",
      "\\p{L}",
      "\\P{N}",
      "\\k<name>",
      "\\A",
      "\\Z",
      "\\z",
      "\\a",
      "\\e",
      "\\cA",
      "\\01",
      "\\-",
      "[[:alpha:]]",
      "[a&&b]",
      "[a--b]",
      "[a[b]]",
      "[]",
      "[^]",
      "[z-a]",
      "[\\d-z]",
      "[a-\\d]",
      "a{65536}",
      "a{1,65536}",
      "a{5,3}",
      "a{}",
      "a{,3}",
      "{2}",
      "*",
      "+",
      "?",
      "^*",
      "(?=a)+",
      "(abc",
      "abc)",
      "[abc",
      "abc]",
      "abc}",
      "\\",
      "\\x4",
      "\\xGG",
      "\\u004",
      "\\uD800",
      "\\u{D800}",
      "\\u{110000}",
      "\\u{}",
      "(?=a(?=b))",
      "^.*(?=a.*(?=a.*(?=a.*b)))$",
    ]
    for pattern in invalidPatterns {
      let res = RegexSubset.analyze(pattern)
      #expect(!res.ok, "Expected rejected pattern: \(pattern)")
      #expect(res.reason == .unsupportedSyntax)
    }
  }

  @Test func rule1Enforces256CodePointLimit() {
    let ok256 = String(repeating: "a", count: 256)
    #expect(RegexSubset.analyze(ok256).ok)
    let tooLong257 = String(repeating: "a", count: 257)
    let rejected = RegexSubset.analyze(tooLong257)
    #expect(!rejected.ok)
    #expect(rejected.reason == .patternTooLong)

    let emoji256 = String(repeating: "😀", count: 256)
    #expect(RegexSubset.analyze(emoji256).ok)
    let emoji257 = String(repeating: "😀", count: 257)
    let rejectedEmoji = RegexSubset.analyze(emoji257)
    #expect(!rejectedEmoji.ok)
    #expect(rejectedEmoji.reason == .patternTooLong)
  }

  @Test func rule2RejectsNestedQuantifiers() {
    let evil = [
      "(a+)+",
      "(a*)*",
      "(a+)*",
      "(a*){2,5}",
      "(?:a+){2}",
      "([a-z]*)*",
      "(a|b+)+",
      "((?:a+))+",
      "(\\d+){2,}",
      // Repeated nullable bodies that can consume characters (bounded and unbounded).
      "(a?){1000}a{1000}",
      "(a?){500}a{500}",
      "(?:a?){1000}a{1000}",
      "((a?)){1000}a{1000}",
      "(a?b?){100}a{1000}",
      "(a|b?){1000}a{1000}",
      "(a|){1000}a{1000}",
      "(a|){30}",
      "(a{0,2}){2}",
      "((?:a?){1}){2}",
      "(a?){1000,}a{1000}",
      "(a?){500,}a{500}",
      "(a?){19,}b",
      "(a?a?)+c",
      "(a{0,2})+b",
      "(a?)+",
      "(a?)*",
      // Excessive or unbounded zero-width repeats.
      "(?:){65535}",
      "(?:)+",
      // Variable-length bodies that overlap across iterations (exponential backtracking).
      "(a{1,2})+",
      "^(a{1,2}){30}$",
      "^(?:a?a)+$",
      "^(?:aa?)+$",
      "^(?:a?ba?)+$",
      "^(?:a?ba?){30}$",
      "^(?:a?a?b)+$",
      "^(?:a{1,2}|b)+$",
      "^(?:a{1,2}b?){30}$",
      "((?:a{1,2}b){1,4})+",
      "^(?:a{1,2}){11,12}a$",
    ]
    for pattern in evil {
      let res = RegexSubset.analyze(pattern)
      #expect(!res.ok, "Expected nested quantifier rejection: \(pattern)")
      #expect(res.reason == .nestedQuantifier, "Unexpected reason for \(pattern)")
    }

    let safe = [
      "(?:ab+)?c",
      "(a+){0,1}",
      "(\\d{1,3}){1,4}",
      "(?:\\d{2,4}){2}",
      "(?:ab?){3}c",
      "(?:ab?){0,2}",
      "(?:ab?)+c",
      "(?:a?b)+c",
      "(a|b){2,4}",
      "(a?){1}",
      "(a?){0,1}",
      "((?=a?)){2}",
      "(?:^^){2}",
      "(|){2}",
      "(a{0}){2}",
      "^(\\d{1,3}\\.){3}\\d{1,3}$",
      "^([0-9a-fA-F]{4}:){7}[0-9a-fA-F]{4}$",
      "^([a-z0-9]{1,63}\\.)+[a-z]{2,63}$",
    ]
    for pattern in safe {
      #expect(RegexSubset.analyze(pattern).ok, "Expected safe: \(pattern)")
    }
  }

  @Test func rule2RejectsRepetitionOfAmbiguousNullableGroup() {
    // A repeat that runs its child more than once multiplies every way the child can match. The
    // ICU engine behind `NSRegularExpression` runs for seconds on each of these patterns with a
    // value only a few characters long, with or without an upper bound on the repeat.
    let evil = [
      "(a?){1000}a{1000}",
      "(a?){500}a{500}",
      "(?:a?){1000}a{1000}",
      "((a?)){1000}a{1000}",
      "(a?b?){100}a{1000}",
      "(a|b?){1000}a{1000}",
      "(a|){1000}a{1000}",
      "(a{0,2}){2}",
      "((?:a?){1}){2}",
      "(a?){1000,}a{1000}",
      "(a|b?){300,}a{300}",
      "(a{0,2})+b",
      "(a?)*a{1000}",
    ]
    for pattern in evil {
      let result = RegexSubset.analyze(pattern)
      #expect(!result.ok, "Expected nested quantifier rejection: \(pattern)")
      #expect(result.reason == .nestedQuantifier, "Unexpected reason for \(pattern)")
    }

    let safe = [
      "(?:ab?){3}c",
      "(?:ab?){0,2}",
      "(a|b){2,4}",
      "(?:\\d{2,4}){2}",
      "(a?){1}",
      "(a?){0,1}",
      "(?:ab?)+c",
    ]
    for pattern in safe {
      #expect(RegexSubset.analyze(pattern).ok, "Expected safe: \(pattern)")
    }
  }

  @Test func rule2RejectsCountedNullableRepetitionBeforeMatching() throws {
    // Only the analysis runs here: matching this pattern against "aaa!" does not return within
    // five seconds, so the evaluation below uses an empty value and relies on the guard throwing
    // before any match starts.
    let pattern = "(a?){1000}a{1000}"
    let clock = ContinuousClock()
    let elapsed = clock.measure {
      #expect(RegexSubset.analyze(pattern).reason == .nestedQuantifier)
    }
    #expect(elapsed < .seconds(1))

    let error = #expect(throws: FunctionError.self) {
      _ = try RegexSubset.test(pattern: pattern, value: "")
    }
    let message = try #require(error.map { "\($0)" })
    #expect(message.contains("NESTED_QUANTIFIER"))
  }

  @Test func rule3RejectsOverlappingAlternationInRepetition() {
    let evil = [
      "(a|ab)+",
      "(a|ab)*c",
      "(\\d|[0-5])+",
      "(\\w|\\d)+",
      "([a-m]|[g-z])*",
      "^(a|a){1,1000}$",
      "^(a|a){30}$",
      "(a|aa){1000}b",
      "(a|ab){13}",
      "^(x(a|a))+$",
      "^(a(b|b)){30}$",
      "^(?:a(?:b|bc)){30}$",
      "^(?:a|ab){11,12}a$",
      "^(?:a|ab|c){8}$",
      "(?:a|ab|ac|ad){6}a",
      "(?:a{1,5}b|a{1,5}c){11}",
    ]
    for pattern in evil {
      let res = RegexSubset.analyze(pattern)
      #expect(!res.ok, "Expected overlapping alternation rejection: \(pattern)")
      #expect(res.reason == .overlappingAlternation, "Unexpected reason for \(pattern)")
    }

    let usStates =
      "^(AL|AK|AZ|AR|CA|CO|CT|DE|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|"
      + "MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|"
      + "VT|VA|WA|WV|WI|WY)$"
    let daysOfMonth =
      "^(01|02|03|04|05|06|07|08|09|10|11|12|13|14|15|16|17|18|19|20|21|22|"
      + "23|24|25|26|27|28|29|30|31)$"
    let safe = [
      "(a|b)*c",
      "(cat|dog)+",
      "(a|ab)",
      "(a|ab)?",
      "(\\d|[a-f])+",
      "^(?:foo|bar|baz){1,5}$",
      "^(?:ab|ac){1,2}$",
      "^(?:a|ab){11,12}$",
      "^(?:a|ab){11,12}c$",
      usStates,
      daysOfMonth,
    ]
    for pattern in safe {
      #expect(RegexSubset.analyze(pattern).ok, "Expected safe: \(pattern)")
    }
  }

  @Test func rule4RejectsAdjacentOverlappingUnboundedQuantifiers() {
    let evil = [
      "\\d+\\d+",
      ".*.*",
      "\\d+\\s*\\d+",
      "\\w+\\d+",
      "a+a+",
      ".*a*.*",
      "\\s*.*",
      "(\\d+)(\\d+)",
      "\\d+\\b\\d+",
      // Grouped adjacent unbounded overlaps and large bounded-unbounded overlaps.
      "(?:a+b?)(?:a+b?)c",
      "(?:x|a+)(?:y|a+)b",
      "^(?:^a+)(?:a+$)",
      "^a+(a{1,4096})?b$",
      "^a+a{1,4096}b$",
      "^a+a{0,65}b$",
      "^a{1,4096}a+b$",
      "^(?:x+|a{1,4096})a+b$",
      "^(?:a{1,4096}x*)a+b$",
      "^(?:x+|a{1,4096})(?:y+|a+)b$",
      "^(?:ab)+(?:ab){0,100}c$",
      "^(?:ab){0,100}(?:ab)+c$",
      "^(?:[a-z]-?){0,65}[a-z]+$",
      // Chained overlapping unbounded quantifiers (O(n^3)+ polynomial blowup).
      "^.*a.*a.*a.*b$",
      "(?:.*a)(?:.*a)(?:.*a)b",
      "^(?=.*a.*a.*a.*b).*$",
      "^.*@.*\\..*$",
      "^a+aa+aa+b$",
      "^a+aa+aa+$",
      // Unanchored O(n^2) patterns become O(n^3) across start offsets.
      ".*a.*b",
      ".*?a.*?b",
      "[ab]+a[ab]+c",
      "a+aa+b",
      "a{1,2000}a{1,2000}b",
      "a{1,64}a{1,64}a{1,64}b",
      "(?:a{1,64}){2}a{1,64}b",
      "(?=.*a.*b).*",
      "(?=.*a.*b)^",
      // Combined unbounded + bounded backtracking blowups.
      "^.*a.*a{1,64}b$",
      "^a+a{1,64}a{1,64}a{1,64}c$",
      "^.*a.*\(String(repeating: "a?", count: 12))ab$",
      "^.*a.*\(String(repeating: "(a|.)", count: 11))b$",
      "^.*a.*(a{1,64}){2}b$",
      "^.*a.*aa{1,4096}b$",
      "^.*(?:a|aa){12}z$",
      "^a+aa{1,4096}a{1,4096}b$",
      // Lookahead evaluated after a backtracking prefix (O(n^3)+).
      "^.*(?=.*a.*b)a$",
      "^.*(?=.*a.*b)$",
      "^.*a.*(?=.*a.*b)a$",
      "^.*(?=[a-z]+a[a-z]+c)a$",
      "^.*(?=.*a.*\\d)a$",
      "^.*a.*(?=a{1,2000}a{1,2000}b)a$",
      // Chained optional / ambiguous sequential terms, unrolled suffix runs,
      // and large overlapping bounded runs.
      "^\(String(repeating: "a?", count: 25))\(String(repeating: "a", count: 25))$",
      "^\(String(repeating: "(a|.)", count: 22))b$",
      "^.*a.*\(String(repeating: "(a|b)", count: 45))$",
      ".*\(String(repeating: "(a|b)", count: 45))$",
      "^.*a.*\(String(repeating: "(?:a|b)", count: 30))$",
      "^.*a.*\(String(repeating: "(?=a)", count: 45))$",
      "^.*a.*\(String(repeating: "a", count: 240))$",
      ".*\(String(repeating: "a", count: 240))$",
      "^.*a.*\(String(repeating: "(?:aaaaaaaaaaaaaaa)", count: 12))$",
      "^a{1,2000}a{1,2000}a{1,2000}b$",
      "^a{1,100}a{1,100}a{1,100}b$",
    ]
    for pattern in evil {
      let res = RegexSubset.analyze(pattern)
      #expect(!res.ok, "Expected adjacent overlap rejection: \(pattern)")
      #expect(res.reason == .adjacentOverlap, "Unexpected reason for \(pattern)")
    }

    let safe = [
      "^\\d+-\\d+$",
      "^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\\.[a-zA-Z]{2,}$",
      "\\d+[a-z]+\\d+",
      "\\d{1,3}\\d+",
      "\\w+\\s+\\w+",
      "^[a-z]+@[a-z]+\\.com$",
      "^(?=.*\\d).{8,}$",
      "\\d+-\\d+",
      "[a-z]+\\d+",
      "^https?:\\/\\/[a-zA-Z0-9.-]+\\.[a-zA-Z]{2,}(?:\\/[^\\s]*)?$",
      "^https?:\\/\\/[a-zA-Z0-9.-]+\\.[a-zA-Z]{2,}(?:\\/[^\\s]{1,200})?$",
      "^[0-9]+(?:\\.[0-9]{1,20})?$",
      "^[0-9]+(?:\\.[0-9]{1,100})?$",
      "^[a-z]+(?:-[a-z0-9]{1,100})?$",
      "^(?:[a-z]{1,100}-)[a-z]+$",
      "^(?:[a-z]{1,100}-){0,65}[a-z]+$",
      "^a+(?:b.{1,100})?$",
      "^a+(?:ba){0,65}$",
      "^a+a{1,65}b$",
      "^.*(?:foo|bar|baz){1,5}$",
      "a+(?:a(?:a{0,100}){0})b",
      "^.{1,4096}\\.pdf$",
      "^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$",
      ".*abcd",
      "foo.*bar",
      "^.*foo.*bar$",
      "^.*foo.*(?:a)(?:b)(?:c)(?:d)$",
      "^.*@.*\\.com$",
      "^https?:\\/\\/.*\\/.*\\.pdf$",
      "^https?:\\/\\/[a-zA-Z0-9.-]+\\.[a-zA-Z0-9.-]+\\.com$",
      "^(?=.*foo.*bar).*$",
      "^(?=.*a.*b)(?=.*c.*d).*$",
      "^\\+?[0-9]{1,3}[-.\\s]?\\(?[0-9]{3}\\)?[-.\\s]?[0-9]{3}[-.\\s]?[0-9]{4}$",
      "^(?=.*[A-Z])(?=.*[a-z])(?=.*\\d)(?=.*[@$!%*?&]).{8,}$",
    ]
    for pattern in safe {
      #expect(RegexSubset.analyze(pattern).ok, "Expected safe: \(pattern)")
    }
  }

  @Test func checkSafetyRejectsDirectlyConstructedNestedLookaheadAST() {
    let nestedLookaheadTree: RegexNode = .lookahead(
      negated: false,
      child: .lookahead(
        negated: false,
        child: .charSet([CodePointRange(start: 0x61, end: 0x61)])
      )
    )
    #expect(
      RegexSubset.checkSafety("(?=a(?=a))", tree: nestedLookaheadTree) == .unsupportedSyntax
    )
  }

  @Test func translatesToICUSemantics() throws {
    #expect(try RegexSubset.test(pattern: "^abc$", value: "abc") == true)
    #expect(try RegexSubset.test(pattern: "^abc$", value: "abc\n") == false)
    #expect(try RegexSubset.test(pattern: "^\\d+$", value: "123") == true)
    #expect(try RegexSubset.test(pattern: "^\\d+$", value: "١٢٣") == false)
    #expect(try RegexSubset.test(pattern: "^\\w+$", value: "foo_1") == true)
    #expect(try RegexSubset.test(pattern: "^\\w+$", value: "café") == false)
    #expect(try RegexSubset.test(pattern: "\\bcat\\b", value: "a cat!") == true)
    #expect(try RegexSubset.test(pattern: "\\bcat\\b", value: "écat") == true)
    #expect(try RegexSubset.test(pattern: "^.$", value: "😀") == true)
    #expect(try RegexSubset.test(pattern: "^\\u{00000041}$", value: "A") == true)
    #expect(try RegexSubset.test(pattern: "[^\\s\\S]+", value: "abc") == false)

    let ok4096 = String(repeating: "a", count: 4096)
    #expect(try RegexSubset.test(pattern: "^a+$", value: ok4096) == true)
    let tooLong4097 = String(repeating: "a", count: 4097)
    #expect(try RegexSubset.test(pattern: "^a+$", value: tooLong4097) == nil)
  }
}

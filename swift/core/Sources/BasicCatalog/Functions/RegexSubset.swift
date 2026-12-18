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

/// Inclusive Unicode scalar range (`start <= end`, `0x0000...0x10FFFF`).
public struct CodePointRange: Equatable, Sendable {
  public let start: UInt32
  public let end: UInt32

  public init(start: UInt32, end: UInt32) {
    self.start = start
    self.end = end
  }
}

/// Zero-width assertion anchor kinds supported by the A2UI portable regex subset.
public enum RegexAnchor: String, Equatable, Sendable {
  case start
  case end
  case wordBoundary
  case notWordBoundary
}

/// Abstract syntax tree for the A2UI portable regular expression subset.
public indirect enum RegexNode: Equatable, Sendable {
  case empty
  case charSet([CodePointRange])
  case group(capturing: Bool, child: RegexNode)
  case lookahead(negated: Bool, child: RegexNode)
  case anchor(RegexAnchor)
  case concat([RegexNode])
  case alt([RegexNode])
  case repeatNode(child: RegexNode, min: Int, max: Int?, lazy: Bool)
}

/// Machine-readable reason token for a rejected regex pattern.
public enum RegexRejection: String, Equatable, Sendable, Error {
  case patternTooLong = "PATTERN_TOO_LONG"
  case unsupportedSyntax = "UNSUPPORTED_SYNTAX"
  case nestedQuantifier = "NESTED_QUANTIFIER"
  case overlappingAlternation = "OVERLAPPING_ALTERNATION"
  case adjacentOverlap = "ADJACENT_OVERLAP"
}

/// Thrown when a pattern fails to parse under the A2UI regex subset grammar.
public struct RegexSyntaxError: Error, Equatable, Sendable {
  public let message: String
  public let offset: Int

  public init(_ message: String, offset: Int) {
    self.message = message
    self.offset = offset
  }
}

/// Outcome of validating a pattern against the grammar and static safety guard.
public struct RegexAnalysisResult: Equatable, Sendable {
  public let ok: Bool
  public let ast: RegexNode?
  public let reason: RegexRejection?
  public let detail: String?

  public static func accepted(_ ast: RegexNode) -> RegexAnalysisResult {
    RegexAnalysisResult(ok: true, ast: ast, reason: nil, detail: nil)
  }

  public static func rejected(
    _ reason: RegexRejection,
    detail: String? = nil
  ) -> RegexAnalysisResult {
    RegexAnalysisResult(ok: false, ast: nil, reason: reason, detail: detail)
  }
}

/// Portable A2UI regex subset parser, static safety guard, ICU translator,
/// and LRU-cached compiler.
public enum RegexSubset {
  /// Maximum length of a regex pattern in Unicode code points.
  public static let maxPatternCodePoints = 256

  /// Maximum length of an input value in Unicode code points for regex matching.
  public static let maxValueCodePoints = 4096

  private static let maxQuantifierBound = 65535
  private static let maxZeroWidthRepeat = 16
  private static let unitLiteralRunChunk = 16
  private static let maxAdjacentBoundedSpan = 64
  private static let maxBoundedChoices = maxValueCodePoints
  private static let unboundedBoundedChoiceFactor = 16
  private static let maxBacktrackWork = 4 * maxValueCodePoints * maxValueCodePoints
  private static let surrogateStart: UInt32 = 0xD800
  private static let surrogateEnd: UInt32 = 0xDFFF
  private static let maxCodePoint: UInt32 = 0x10FFFF
  private static let cacheCapacity = 256

  private static let asciiWordClass = "[A-Za-z0-9_]"
  private static let asciiWordBoundary =
    "(?:(?<=\(asciiWordClass))(?!\(asciiWordClass))|(?<!\(asciiWordClass))(?=\(asciiWordClass)))"
  private static let asciiNonWordBoundary =
    "(?:(?<=\(asciiWordClass))(?=\(asciiWordClass))|(?<!\(asciiWordClass))(?!\(asciiWordClass)))"

  private static let digitRanges: [CodePointRange] = [
    CodePointRange(start: 0x30, end: 0x39)
  ]
  private static let nonDigitRanges: [CodePointRange] = complementRanges(digitRanges)

  private static let wordRanges: [CodePointRange] = [
    CodePointRange(start: 0x30, end: 0x39),
    CodePointRange(start: 0x41, end: 0x5A),
    CodePointRange(start: 0x5F, end: 0x5F),
    CodePointRange(start: 0x61, end: 0x7A),
  ]
  private static let nonWordRanges: [CodePointRange] = complementRanges(wordRanges)

  private static let spaceRanges: [CodePointRange] = [
    CodePointRange(start: 0x09, end: 0x0D),
    CodePointRange(start: 0x20, end: 0x20),
    CodePointRange(start: 0xA0, end: 0xA0),
    CodePointRange(start: 0x1680, end: 0x1680),
    CodePointRange(start: 0x2000, end: 0x200A),
    CodePointRange(start: 0x2028, end: 0x2029),
    CodePointRange(start: 0x202F, end: 0x202F),
    CodePointRange(start: 0x205F, end: 0x205F),
    CodePointRange(start: 0x3000, end: 0x3000),
    CodePointRange(start: 0xFEFF, end: 0xFEFF),
  ]
  private static let nonSpaceRanges: [CodePointRange] = complementRanges(spaceRanges)

  private static let dotRanges: [CodePointRange] = normalizeRanges([
    CodePointRange(start: 0x00, end: 0x09),
    CodePointRange(start: 0x0B, end: 0x0C),
    CodePointRange(start: 0x0E, end: 0x2027),
    CodePointRange(start: 0x202A, end: maxCodePoint),
  ])

  // MARK: - Range algebra

  private static func excludeSurrogates(_ r: CodePointRange) -> [CodePointRange] {
    if r.start > r.end { return [] }
    let hi = Swift.min(r.end, maxCodePoint)
    if r.start > hi { return [] }
    if hi < surrogateStart || r.start > surrogateEnd {
      return [CodePointRange(start: r.start, end: hi)]
    }
    var out: [CodePointRange] = []
    if r.start < surrogateStart {
      out.append(CodePointRange(start: r.start, end: surrogateStart - 1))
    }
    if hi > surrogateEnd {
      out.append(CodePointRange(start: surrogateEnd + 1, end: hi))
    }
    return out
  }

  public static func normalizeRanges(_ ranges: [CodePointRange]) -> [CodePointRange] {
    let valid = ranges.flatMap(excludeSurrogates)
    guard !valid.isEmpty else { return [] }
    let sorted = valid.sorted {
      $0.start != $1.start ? $0.start < $1.start : $0.end < $1.end
    }
    var merged: [CodePointRange] = [sorted[0]]
    for cur in sorted.dropFirst() {
      let last = merged[merged.count - 1]
      if cur.start <= last.end + 1 {
        if cur.end > last.end {
          merged[merged.count - 1] = CodePointRange(start: last.start, end: cur.end)
        }
      } else {
        merged.append(cur)
      }
    }
    return merged
  }

  public static func complementRanges(_ ranges: [CodePointRange]) -> [CodePointRange] {
    let normalized = normalizeRanges(
      ranges + [CodePointRange(start: surrogateStart, end: surrogateEnd)]
    )
    var out: [CodePointRange] = []
    var cursor: UInt32 = 0
    for r in normalized {
      if r.start > cursor {
        out.append(contentsOf: excludeSurrogates(CodePointRange(start: cursor, end: r.start - 1)))
      }
      if r.end >= maxCodePoint {
        return out
      }
      cursor = r.end + 1
    }
    if cursor <= maxCodePoint {
      out.append(contentsOf: excludeSurrogates(CodePointRange(start: cursor, end: maxCodePoint)))
    }
    return out
  }

  public static func rangesOverlap(_ a: [CodePointRange], _ b: [CodePointRange]) -> Bool {
    var i = 0
    var j = 0
    while i < a.count && j < b.count {
      let ra = a[i]
      let rb = b[j]
      if ra.start <= rb.end && rb.start <= ra.end {
        return true
      }
      if ra.end < rb.end {
        i += 1
      } else {
        j += 1
      }
    }
    return false
  }

  // MARK: - Parser

  /// Parses `pattern` into a `RegexNode` AST under the portable A2UI grammar.
  public static func parse(_ pattern: String) throws -> RegexNode {
    var parser = Parser(Array(pattern.unicodeScalars.map(\.value)))
    return try parser.parsePattern()
  }

  private struct Parser {
    let cps: [UInt32]
    var pos: Int = 0
    var lookaheadDepth: Int = 0

    init(_ cps: [UInt32]) {
      self.cps = cps
    }

    var atEnd: Bool { pos >= cps.count }

    func peek(_ offset: Int = 0) -> UInt32? {
      let idx = pos + offset
      return idx >= 0 && idx < cps.count ? cps[idx] : nil
    }

    mutating func next() throws -> UInt32 {
      guard pos < cps.count else {
        throw RegexSyntaxError("Unexpected end of pattern", offset: pos)
      }
      let cp = cps[pos]
      pos += 1
      return cp
    }

    mutating func eat(_ expected: UInt32) -> Bool {
      if peek() == expected {
        pos += 1
        return true
      }
      return false
    }

    mutating func parsePattern() throws -> RegexNode {
      let node = try parseDisjunction()
      if !atEnd {
        throw RegexSyntaxError("Unexpected token in pattern", offset: pos)
      }
      return node
    }

    mutating func parseDisjunction() throws -> RegexNode {
      var branches: [RegexNode] = [try parseAlternative()]
      while eat(0x7C) {  // '|'
        branches.append(try parseAlternative())
      }
      return branches.count == 1 ? branches[0] : .alt(branches)
    }

    mutating func parseAlternative() throws -> RegexNode {
      var items: [RegexNode] = []
      while !atEnd, let ch = peek(), ch != 0x7C && ch != 0x29 {
        items.append(try parseTerm())
      }
      if items.isEmpty { return .empty }
      return items.count == 1 ? items[0] : .concat(items)
    }

    mutating func parseTerm() throws -> RegexNode {
      let atom = try parseAtom()
      guard let q = peek(), isQuantifierStart(q) else {
        return atom
      }
      if case .anchor = atom {
        throw RegexSyntaxError("Zero-width assertion cannot be quantified", offset: pos)
      }
      if case .lookahead = atom {
        throw RegexSyntaxError("Zero-width assertion cannot be quantified", offset: pos)
      }
      return try parseQuantifier(atom)
    }

    mutating func parseQuantifier(_ child: RegexNode) throws -> RegexNode {
      let qOffset = pos
      let q = try next()
      let bounds: (min: Int, max: Int?)
      switch q {
      case 0x2A:  // '*'
        bounds = (0, nil)
      case 0x2B:  // '+'
        bounds = (1, nil)
      case 0x3F:  // '?'
        bounds = (0, 1)
      default:
        bounds = try parseBracedBounds(startOffset: qOffset)
      }
      let lazy = eat(0x3F)
      if let after = peek(), isQuantifierStart(after) {
        throw RegexSyntaxError(
          "Possessive or chained quantifiers are not supported",
          offset: pos
        )
      }
      return .repeatNode(child: child, min: bounds.min, max: bounds.max, lazy: lazy)
    }

    mutating func parseBracedBounds(startOffset: Int) throws -> (min: Int, max: Int?) {
      guard let minVal = try readDecimal(startOffset: startOffset) else {
        throw RegexSyntaxError("Malformed brace quantifier", offset: startOffset)
      }
      var maxVal: Int? = minVal
      if eat(0x2C) {  // ','
        if peek() == 0x7D {
          maxVal = nil
        } else {
          guard let parsedMax = try readDecimal(startOffset: startOffset) else {
            throw RegexSyntaxError("Malformed brace quantifier", offset: startOffset)
          }
          maxVal = parsedMax
        }
      }
      guard eat(0x7D) else {  // '}'
        throw RegexSyntaxError("Unclosed or malformed brace quantifier", offset: startOffset)
      }
      if minVal > RegexSubset.maxQuantifierBound {
        throw RegexSyntaxError(
          "Quantifier lower bound exceeds \(RegexSubset.maxQuantifierBound)",
          offset: startOffset
        )
      }
      if let maxVal {
        if maxVal > RegexSubset.maxQuantifierBound {
          throw RegexSyntaxError(
            "Quantifier upper bound exceeds \(RegexSubset.maxQuantifierBound)",
            offset: startOffset
          )
        }
        if maxVal < minVal {
          throw RegexSyntaxError("Quantifier range out of order", offset: startOffset)
        }
      }
      return (minVal, maxVal)
    }

    mutating func readDecimal(startOffset: Int) throws -> Int? {
      let start = pos
      var value = 0
      while let cp = peek(), cp >= 0x30 && cp <= 0x39 {
        _ = try next()
        value = value * 10 + Int(cp - 0x30)
        if value > 0x7FFF_FFFF {
          throw RegexSyntaxError("Quantifier bound overflow", offset: startOffset)
        }
      }
      return pos == start ? nil : value
    }

    mutating func parseAtom() throws -> RegexNode {
      let atomOffset = pos
      let cp = try next()
      switch cp {
      case 0x5E:  // '^'
        return .anchor(.start)
      case 0x24:  // '$'
        return .anchor(.end)
      case 0x2E:  // '.'
        return .charSet(RegexSubset.dotRanges)
      case 0x5B:  // '['
        return try parseCharClass(startOffset: atomOffset)
      case 0x28:  // '('
        return try parseGroup(startOffset: atomOffset)
      case 0x5C:  // '\'
        return try parseAtomEscape(escOffset: atomOffset)
      case 0x2A, 0x2B, 0x3F, 0x7B:
        throw RegexSyntaxError("Unexpected quantifier without atom", offset: atomOffset)
      case 0x7D, 0x5D, 0x29:
        throw RegexSyntaxError("Unescaped closing bracket or parenthesis", offset: atomOffset)
      default:
        return .charSet([CodePointRange(start: cp, end: cp)])
      }
    }

    mutating func parseGroup(startOffset: Int) throws -> RegexNode {
      if !eat(0x3F) {
        let body = try parseDisjunction()
        guard eat(0x29) else {
          throw RegexSyntaxError("Unclosed group '('", offset: startOffset)
        }
        return .group(capturing: true, child: body)
      }
      guard let mod = peek(), mod == 0x3A || mod == 0x3D || mod == 0x21 else {
        throw RegexSyntaxError("Unsupported group extension", offset: startOffset)
      }
      if mod == 0x3A {
        _ = try next()
        let body = try parseDisjunction()
        guard eat(0x29) else {
          throw RegexSyntaxError("Unclosed group '('", offset: startOffset)
        }
        return .group(capturing: false, child: body)
      }
      guard lookaheadDepth == 0 else {
        throw RegexSyntaxError("Nested lookahead is not supported", offset: startOffset)
      }
      _ = try next()
      lookaheadDepth += 1
      defer { lookaheadDepth -= 1 }
      let body = try parseDisjunction()
      guard eat(0x29) else {
        throw RegexSyntaxError("Unclosed group '('", offset: startOffset)
      }
      return .lookahead(negated: mod == 0x21, child: body)
    }

    mutating func parseAtomEscape(escOffset: Int) throws -> RegexNode {
      guard !atEnd else {
        throw RegexSyntaxError("Trailing backslash at end of pattern", offset: escOffset)
      }
      let cp = try next()
      if cp == 0x62 { return .anchor(.wordBoundary) }  // 'b'
      if cp == 0x42 { return .anchor(.notWordBoundary) }  // 'B'
      if let ranges = classEscapeRanges(cp) {
        return .charSet(ranges)
      }
      if let scalar = try parseScalarEscape(cp, escOffset: escOffset) {
        return .charSet([CodePointRange(start: scalar, end: scalar)])
      }
      throw RegexSyntaxError("Unsupported escape sequence", offset: escOffset)
    }

    mutating func parseScalarEscape(_ cp: UInt32, escOffset: Int) throws -> UInt32? {
      switch cp {
      case 0x30:  // \0
        if let nextCp = peek(), nextCp >= 0x30 && nextCp <= 0x39 {
          throw RegexSyntaxError("Octal escape is not supported", offset: escOffset)
        }
        return 0x00
      case 0x74: return 0x09  // \t
      case 0x6E: return 0x0A  // \n
      case 0x72: return 0x0D  // \r
      case 0x66: return 0x0C  // \f
      case 0x76: return 0x0B  // \v
      case 0x78:  // \xHH
        return try readFixedHex(digits: 2, escOffset: escOffset)
      case 0x75:  // \uHHHH or \u{H..}
        if eat(0x7B) {
          return try readBracedHex(escOffset: escOffset)
        }
        let val = try readFixedHex(digits: 4, escOffset: escOffset)
        if val >= 0xD800 && val <= 0xDFFF {
          throw RegexSyntaxError("Lone surrogate in \\uHHHH escape", offset: escOffset)
        }
        return val
      default:
        if isSyntaxChar(cp) {
          return cp
        }
        return nil
      }
    }

    mutating func readFixedHex(digits: Int, escOffset: Int) throws -> UInt32 {
      var val: UInt32 = 0
      for _ in 0..<digits {
        guard let c = peek(), let d = hexDigitValue(c) else {
          throw RegexSyntaxError("Malformed hex escape", offset: escOffset)
        }
        _ = try next()
        val = (val << 4) | d
      }
      return val
    }

    mutating func readBracedHex(escOffset: Int) throws -> UInt32 {
      var val: UInt32 = 0
      var count = 0
      while let c = peek(), c != 0x7D {
        guard let d = hexDigitValue(c) else {
          throw RegexSyntaxError("Invalid hex digit in \\u{...} escape", offset: escOffset)
        }
        _ = try next()
        count += 1
        val = (val << 4) | d
        if val > RegexSubset.maxCodePoint {
          throw RegexSyntaxError("Unicode escape out of scalar range", offset: escOffset)
        }
      }
      guard count > 0, eat(0x7D) else {
        throw RegexSyntaxError("Malformed \\u{...} escape", offset: escOffset)
      }
      if val >= 0xD800 && val <= 0xDFFF {
        throw RegexSyntaxError("Unicode escape out of scalar range", offset: escOffset)
      }
      return val
    }

    mutating func parseCharClass(startOffset: Int) throws -> RegexNode {
      let negated = eat(0x5E)  // '^'
      if peek() == 0x5D {
        throw RegexSyntaxError("Empty character class is not allowed", offset: startOffset)
      }
      var ranges: [CodePointRange] = []
      while !atEnd && peek() != 0x5D {
        let firstAtom = try parseClassAtom()
        if peek() == 0x2D && peek(1) != 0x5D {
          let dashOffset = pos
          _ = try next()  // consume '-'
          if peek() == 0x2D {
            throw RegexSyntaxError(
              "Character class subtraction is not supported",
              offset: dashOffset
            )
          }
          if atEnd {
            throw RegexSyntaxError("Unclosed character class '['", offset: startOffset)
          }
          let secondAtom = try parseClassAtom()
          guard let lo = firstAtom.single, let hi = secondAtom.single else {
            throw RegexSyntaxError(
              "Character class range endpoint cannot be a shorthand class",
              offset: dashOffset
            )
          }
          if lo > hi {
            throw RegexSyntaxError("Character class range out of order", offset: dashOffset)
          }
          ranges.append(CodePointRange(start: lo, end: hi))
        } else {
          ranges.append(contentsOf: firstAtom.ranges)
        }
      }
      guard eat(0x5D) else {
        throw RegexSyntaxError("Unclosed character class '['", offset: startOffset)
      }
      let normalized =
        negated
        ? RegexSubset.complementRanges(ranges)
        : RegexSubset.normalizeRanges(ranges)
      return .charSet(normalized)
    }

    mutating func parseClassAtom() throws -> (single: UInt32?, ranges: [CodePointRange]) {
      let atomOffset = pos
      let cp = try next()
      if cp == 0x5B {  // '['
        throw RegexSyntaxError(
          "Nested character class or POSIX class is not supported",
          offset: atomOffset
        )
      }
      if cp == 0x26 && peek() == 0x26 {  // '&&'
        throw RegexSyntaxError(
          "Character class intersection is not supported",
          offset: atomOffset
        )
      }
      if cp == 0x5C {  // '\'
        guard !atEnd else {
          throw RegexSyntaxError("Trailing backslash in character class", offset: atomOffset)
        }
        let esc = try next()
        if esc == 0x62 {  // \b inside [...] -> U+0008
          return (0x08, [CodePointRange(start: 0x08, end: 0x08)])
        }
        if esc == 0x2D {  // \- inside [...] -> U+002D
          return (0x2D, [CodePointRange(start: 0x2D, end: 0x2D)])
        }
        if let classRanges = classEscapeRanges(esc) {
          return (nil, classRanges)
        }
        if let scalar = try parseScalarEscape(esc, escOffset: atomOffset) {
          return (scalar, [CodePointRange(start: scalar, end: scalar)])
        }
        throw RegexSyntaxError("Unsupported escape in character class", offset: atomOffset)
      }
      return (cp, [CodePointRange(start: cp, end: cp)])
    }

    func classEscapeRanges(_ cp: UInt32) -> [CodePointRange]? {
      switch cp {
      case 0x64: return RegexSubset.digitRanges  // \d
      case 0x44: return RegexSubset.nonDigitRanges  // \D
      case 0x77: return RegexSubset.wordRanges  // \w
      case 0x57: return RegexSubset.nonWordRanges  // \W
      case 0x73: return RegexSubset.spaceRanges  // \s
      case 0x53: return RegexSubset.nonSpaceRanges  // \S
      default: return nil
      }
    }

    func isQuantifierStart(_ cp: UInt32) -> Bool {
      cp == 0x2A || cp == 0x2B || cp == 0x3F || cp == 0x7B
    }

    func isSyntaxChar(_ cp: UInt32) -> Bool {
      switch cp {
      case 0x5E, 0x24, 0x5C, 0x2E, 0x2A, 0x2B, 0x3F,
        0x28, 0x29, 0x5B, 0x5D, 0x7B, 0x7D, 0x7C, 0x2F:
        return true
      default:
        return false
      }
    }

    func hexDigitValue(_ cp: UInt32) -> UInt32? {
      if cp >= 0x30 && cp <= 0x39 { return cp - 0x30 }
      if cp >= 0x41 && cp <= 0x46 { return cp - 0x41 + 10 }
      if cp >= 0x61 && cp <= 0x66 { return cp - 0x61 + 10 }
      return nil
    }
  }

  // MARK: - Static safety guard (Rules 1-4)

  public static func isNullable(_ node: RegexNode) -> Bool {
    switch node {
    case .empty, .anchor, .lookahead:
      return true
    case .charSet:
      return false
    case .group(_, let child):
      return isNullable(child)
    case .repeatNode(let child, let min, _, _):
      return min == 0 || isNullable(child)
    case .concat(let items):
      return items.allSatisfy(isNullable)
    case .alt(let branches):
      return branches.contains(where: isNullable)
    }
  }

  public static func firstSet(_ node: RegexNode) -> [CodePointRange] {
    switch node {
    case .empty, .anchor, .lookahead:
      return []
    case .charSet(let ranges):
      return ranges
    case .group(_, let child):
      return firstSet(child)
    case .repeatNode(let child, _, let max, _):
      return max == 0 ? [] : firstSet(child)
    case .concat(let items):
      var acc: [CodePointRange] = []
      for item in items {
        acc.append(contentsOf: firstSet(item))
        if !isNullable(item) { break }
      }
      return normalizeRanges(acc)
    case .alt(let branches):
      return normalizeRanges(branches.flatMap(firstSet))
    }
  }

  public static func charsSet(_ node: RegexNode) -> [CodePointRange] {
    switch node {
    case .empty, .anchor, .lookahead:
      return []
    case .charSet(let ranges):
      return ranges
    case .group(_, let child):
      return charsSet(child)
    case .repeatNode(let child, _, let max, _):
      return max == 0 ? [] : charsSet(child)
    case .concat(let items):
      return normalizeRanges(items.flatMap(charsSet))
    case .alt(let branches):
      return normalizeRanges(branches.flatMap(charsSet))
    }
  }

  private static func unwrap(_ node: RegexNode) -> RegexNode {
    var cur = node
    while case .group(_, let child) = cur {
      cur = child
    }
    return cur
  }

  private static func hasUnbounded(_ node: RegexNode) -> Bool {
    switch node {
    case .empty, .charSet, .anchor:
      return false
    case .group(_, let child), .lookahead(_, let child):
      return hasUnbounded(child)
    case .repeatNode(let child, _, let max, _):
      return max == nil || hasUnbounded(child)
    case .concat(let items):
      return items.contains(where: hasUnbounded)
    case .alt(let branches):
      return branches.contains(where: hasUnbounded)
    }
  }

  private static func lastSet(_ node: RegexNode) -> [CodePointRange] {
    switch node {
    case .empty, .anchor, .lookahead:
      return []
    case .charSet(let ranges):
      return ranges
    case .group(_, let child):
      return lastSet(child)
    case .repeatNode(let child, _, let max, _):
      return max == 0 ? [] : lastSet(child)
    case .alt(let branches):
      return normalizeRanges(branches.flatMap(lastSet))
    case .concat(let items):
      return concatLastSet(items)
    }
  }

  private static func concatLastSet(_ items: [RegexNode]) -> [CodePointRange] {
    var ranges: [CodePointRange] = []
    for item in items.reversed() {
      ranges.append(contentsOf: lastSet(item))
      if !isNullable(item) {
        break
      }
    }
    return normalizeRanges(ranges)
  }

  private static func saturatingAdd(_ lhs: Int, _ rhs: Int, limit: Int) -> Int {
    if lhs > limit || rhs > limit || lhs > limit - rhs {
      return limit + 1
    }
    return lhs + rhs
  }

  private static func saturatingMultiply(_ lhs: Int, _ rhs: Int, limit: Int) -> Int {
    if lhs == 0 || rhs == 0 {
      return 0
    }
    if lhs > limit || rhs > limit || lhs > limit / rhs {
      return limit + 1
    }
    return lhs * rhs
  }

  private static func saturatingPower(_ base: Int, _ exponent: Int, limit: Int) -> Int {
    if base <= 1 || exponent <= 0 {
      return 1
    }
    var result = 1
    var factor = base
    var power = exponent
    while power > 0 {
      if (power & 1) != 0 {
        result = saturatingMultiply(result, factor, limit: limit)
        if result > limit {
          return result
        }
      }
      power >>= 1
      if power > 0 {
        factor = saturatingMultiply(factor, factor, limit: limit)
      }
    }
    return result
  }

  private static func hasNestedLookahead(_ node: RegexNode, insideLookahead: Bool) -> Bool {
    switch node {
    case .empty, .charSet, .anchor:
      return false
    case .group(_, let child), .repeatNode(let child, _, _, _):
      return hasNestedLookahead(child, insideLookahead: insideLookahead)
    case .lookahead(_, let child):
      if insideLookahead {
        return true
      }
      return hasNestedLookahead(child, insideLookahead: true)
    case .concat(let items):
      return items.contains { hasNestedLookahead($0, insideLookahead: insideLookahead) }
    case .alt(let branches):
      return branches.contains { hasNestedLookahead($0, insideLookahead: insideLookahead) }
    }
  }

  private static func concatHasLeadingLookahead(_ items: [RegexNode]) -> Bool {
    for item in items {
      if hasLeadingLookahead(item) {
        return true
      }
      if !isNullable(item) {
        break
      }
    }
    return false
  }

  private static func hasLeadingLookahead(_ node: RegexNode) -> Bool {
    switch node {
    case .empty, .charSet, .anchor:
      return false
    case .lookahead:
      return true
    case .group(_, let child):
      return hasLeadingLookahead(child)
    case .repeatNode(let child, _, let max, _):
      return max != 0 && hasLeadingLookahead(child)
    case .alt(let branches):
      return branches.contains(where: hasLeadingLookahead)
    case .concat(let items):
      return concatHasLeadingLookahead(items)
    }
  }

  private static func concatHasStartAnchor(_ items: [RegexNode]) -> Bool {
    for item in items {
      if case .empty = item {
        continue
      }
      return hasStartAnchor(item)
    }
    return false
  }

  private static func hasStartAnchor(_ node: RegexNode) -> Bool {
    switch node {
    case .anchor(let kind):
      return kind == .start
    case .empty, .charSet, .lookahead:
      return false
    case .group(_, let child):
      return hasStartAnchor(child)
    case .repeatNode(let child, let min, _, _):
      return min > 0 && hasStartAnchor(child)
    case .alt(let branches):
      return branches.allSatisfy(hasStartAnchor)
    case .concat(let items):
      return concatHasStartAnchor(items)
    }
  }

  private static func isUnsafeRepeat(child: RegexNode, max: Int?) -> Bool {
    if let max, max <= 1 {
      return false
    }
    if hasUnbounded(child) {
      return true
    }
    let inner = unwrap(child)
    guard isNullable(inner) else {
      return false
    }
    if !firstSet(inner).isEmpty {
      return true
    }
    return max.map { $0 > maxZeroWidthRepeat } ?? true
  }

  private static func hasNestedQuantifier(_ node: RegexNode) -> Bool {
    switch node {
    case .empty, .charSet, .anchor:
      return false
    case .group(_, let child), .lookahead(_, let child):
      return hasNestedQuantifier(child)
    case .repeatNode(let child, _, let max, _):
      return isUnsafeRepeat(child: child, max: max) || hasNestedQuantifier(child)
    case .concat(let items):
      return items.contains(where: hasNestedQuantifier)
    case .alt(let branches):
      return branches.contains(where: hasNestedQuantifier)
    }
  }

  private static func branchesOverlap(_ branches: [RegexNode]) -> Bool {
    let firstSets = branches.map { firstSet(unwrap($0)) }
    for i in 0..<firstSets.count {
      for j in (i + 1)..<firstSets.count {
        if rangesOverlap(firstSets[i], firstSets[j]) {
          return true
        }
      }
    }
    return false
  }

  private static func altExceedsBranchBudget(
    branchCount: Int,
    repeatMultiplier: Int?
  ) -> Bool {
    guard let repeatMultiplier else {
      return true
    }
    return repeatMultiplier > 1
      && saturatingPower(branchCount, repeatMultiplier, limit: maxBoundedChoices)
        > maxBoundedChoices
  }

  private static func hasOverlappingAlternation(
    _ node: RegexNode,
    repeatMultiplier: Int?
  ) -> Bool {
    switch node {
    case .empty, .charSet, .anchor:
      return false
    case .group(_, let child), .lookahead(_, let child):
      return hasOverlappingAlternation(child, repeatMultiplier: repeatMultiplier)
    case .repeatNode(let child, _, let max, _):
      guard max != 0 else {
        return false
      }
      let nextMultiplier: Int?
      if let max, let repeatMultiplier {
        nextMultiplier = saturatingMultiply(repeatMultiplier, max, limit: maxBoundedChoices)
      } else {
        nextMultiplier = nil
      }
      return hasOverlappingAlternation(child, repeatMultiplier: nextMultiplier)
    case .concat(let items):
      return items.contains { hasOverlappingAlternation($0, repeatMultiplier: repeatMultiplier) }
    case .alt(let branches):
      if branchesOverlap(branches),
        altExceedsBranchBudget(branchCount: branches.count, repeatMultiplier: repeatMultiplier)
      {
        return true
      }
      return branches.contains {
        hasOverlappingAlternation($0, repeatMultiplier: repeatMultiplier)
      }
    }
  }

  private static func containsOverlappingAlt(_ node: RegexNode) -> Bool {
    switch node {
    case .empty, .charSet, .anchor:
      return false
    case .group(_, let child), .lookahead(_, let child), .repeatNode(let child, _, _, _):
      return containsOverlappingAlt(child)
    case .concat(let items):
      return items.contains(where: containsOverlappingAlt)
    case .alt(let branches):
      return branchesOverlap(branches) || branches.contains(where: containsOverlappingAlt)
    }
  }

  private struct WorkEstimate {
    let work: Int
    let backtrack: Int
    let boundedChoices: Int
    let ambiguousRepeat: Bool
    let singleQuantifierOverflow: RegexRejection?
    let unitSteps: Int?
  }

  private static let unitEstimate = WorkEstimate(
    work: 1,
    backtrack: 1,
    boundedChoices: 1,
    ambiguousRepeat: false,
    singleQuantifierOverflow: nil,
    unitSteps: 1
  )

  private static let zeroRepeatEstimate = WorkEstimate(
    work: 1,
    backtrack: 1,
    boundedChoices: 1,
    ambiguousRepeat: false,
    singleQuantifierOverflow: nil,
    unitSteps: 0
  )

  private static func analyzeAltAmbiguous(
    _ estimates: [WorkEstimate],
    ambiguousRepeat: Bool,
    singleOverflow: RegexRejection?
  ) -> WorkEstimate {
    var work = 0
    var backtrack = 0
    var boundedChoices = 0
    for estimate in estimates {
      work = saturatingAdd(work, estimate.work, limit: maxBacktrackWork)
      backtrack = saturatingAdd(backtrack, estimate.backtrack, limit: maxBacktrackWork)
      boundedChoices = saturatingAdd(
        boundedChoices,
        estimate.boundedChoices,
        limit: maxBoundedChoices
      )
    }
    return WorkEstimate(
      work: work,
      backtrack: backtrack,
      boundedChoices: boundedChoices,
      ambiguousRepeat: ambiguousRepeat,
      singleQuantifierOverflow: singleOverflow,
      unitSteps: nil
    )
  }

  private static func analyzeAltDisjoint(
    _ estimates: [WorkEstimate],
    ambiguousRepeat: Bool,
    singleOverflow: RegexRejection?
  ) -> WorkEstimate {
    var work = 1
    var backtrack = 1
    var boundedChoices = 1
    var allUnit = true
    var totalUnitSteps = 0
    for estimate in estimates {
      work = Swift.max(work, estimate.work)
      backtrack = Swift.max(backtrack, estimate.backtrack)
      boundedChoices = Swift.max(boundedChoices, estimate.boundedChoices)
      if let steps = estimate.unitSteps {
        totalUnitSteps += steps
      } else {
        allUnit = false
      }
    }
    return WorkEstimate(
      work: work,
      backtrack: backtrack,
      boundedChoices: boundedChoices,
      ambiguousRepeat: ambiguousRepeat,
      singleQuantifierOverflow: singleOverflow,
      unitSteps: allUnit ? totalUnitSteps : nil
    )
  }

  private static func analyzeAltWork(
    branches: [RegexNode],
    node: RegexNode,
    follow: [CodePointRange],
    followHasLookahead: Bool
  ) -> WorkEstimate {
    let estimates = branches.map {
      analyzeWork($0, follow: follow, followHasLookahead: followHasLookahead)
    }
    var nullableCount = 0
    for branch in branches where isNullable(branch) {
      nullableCount += 1
    }
    let ambiguousRepeat = estimates.contains { $0.ambiguousRepeat }
    let singleOverflow = estimates.lazy.compactMap(\.singleQuantifierOverflow).first
    let ambiguous =
      branchesOverlap(branches) || nullableCount > 1
      || (nullableCount > 0 && (rangesOverlap(firstSet(node), follow) || followHasLookahead))
    if ambiguous {
      return analyzeAltAmbiguous(
        estimates,
        ambiguousRepeat: ambiguousRepeat,
        singleOverflow: singleOverflow
      )
    }
    return analyzeAltDisjoint(
      estimates,
      ambiguousRepeat: ambiguousRepeat,
      singleOverflow: singleOverflow
    )
  }

  private static func mergeRanges(
    _ lhs: [CodePointRange],
    _ rhs: [CodePointRange]
  ) -> [CodePointRange] {
    if lhs.isEmpty { return rhs }
    if rhs.isEmpty { return lhs }
    return normalizeRanges(lhs + rhs)
  }

  private static func computeConcatFollows(
    _ items: [RegexNode],
    follow: [CodePointRange],
    followHasLookahead: Bool
  ) -> (follows: [[CodePointRange]], lookaheads: [Bool]) {
    let count = items.count
    var itemFollows = Array(repeating: [CodePointRange](), count: count)
    var itemLookaheads = Array(repeating: false, count: count)
    var suffixFirst: [CodePointRange] = []
    var suffixNullable = true
    var suffixHasLookahead = false
    for index in items.indices.reversed() {
      let item = items[index]
      itemFollows[index] = suffixNullable ? mergeRanges(suffixFirst, follow) : suffixFirst
      itemLookaheads[index] = suffixHasLookahead || (suffixNullable && followHasLookahead)
      let itemHasLookahead = hasLeadingLookahead(item)
      if isNullable(item) {
        suffixFirst = mergeRanges(firstSet(item), suffixFirst)
        suffixHasLookahead = itemHasLookahead || suffixHasLookahead
      } else {
        suffixFirst = firstSet(item)
        suffixNullable = false
        suffixHasLookahead = itemHasLookahead
      }
    }
    return (itemFollows, itemLookaheads)
  }

  private static func unitRunWork(_ unitRunLength: Int, prefixBacktrack: Int) -> Int {
    if unitRunLength == 0 {
      return 0
    }
    let chunks = unitRunLength / unitLiteralRunChunk
    return chunks > 0 ? saturatingMultiply(prefixBacktrack, chunks, limit: maxBacktrackWork) : 1
  }

  private static func analyzeConcatWork(
    _ items: [RegexNode],
    follow: [CodePointRange],
    followHasLookahead: Bool
  ) -> WorkEstimate {
    let (itemFollows, itemLookaheads) = computeConcatFollows(
      items,
      follow: follow,
      followHasLookahead: followHasLookahead
    )
    var totalWork = 0
    var prefixBacktrack = 1
    var boundedChoices = 1
    var ambiguousRepeat = false
    var singleOverflow: RegexRejection?
    var unitRunLength = 0
    var allUnit = true
    var totalUnitSteps = 0
    for index in items.indices {
      let estimate = analyzeWork(
        items[index],
        follow: itemFollows[index],
        followHasLookahead: itemLookaheads[index]
      )
      if let steps = estimate.unitSteps {
        unitRunLength += steps
        totalUnitSteps += steps
        continue
      }
      allUnit = false
      totalWork = saturatingAdd(
        totalWork,
        unitRunWork(unitRunLength, prefixBacktrack: prefixBacktrack),
        limit: maxBacktrackWork
      )
      unitRunLength = 0
      totalWork = saturatingAdd(
        totalWork,
        saturatingMultiply(prefixBacktrack, estimate.work, limit: maxBacktrackWork),
        limit: maxBacktrackWork
      )
      prefixBacktrack = saturatingMultiply(
        prefixBacktrack,
        estimate.backtrack,
        limit: maxBacktrackWork
      )
      boundedChoices = saturatingMultiply(
        boundedChoices,
        estimate.boundedChoices,
        limit: maxBoundedChoices
      )
      if estimate.ambiguousRepeat { ambiguousRepeat = true }
      if singleOverflow == nil { singleOverflow = estimate.singleQuantifierOverflow }
    }
    totalWork = saturatingAdd(
      totalWork,
      unitRunWork(unitRunLength, prefixBacktrack: prefixBacktrack),
      limit: maxBacktrackWork
    )
    return WorkEstimate(
      work: Swift.max(1, totalWork),
      backtrack: prefixBacktrack,
      boundedChoices: boundedChoices,
      ambiguousRepeat: ambiguousRepeat,
      singleQuantifierOverflow: singleOverflow,
      unitSteps: allUnit ? totalUnitSteps : nil
    )
  }

  private static func analyzeUnboundedRepeatWork(
    childEstimate: WorkEstimate,
    canBacktrackToSuffix: Bool
  ) -> WorkEstimate {
    if childEstimate.backtrack > 1 || childEstimate.boundedChoices > 1 {
      return WorkEstimate(
        work: maxBacktrackWork + 1,
        backtrack: maxBacktrackWork + 1,
        boundedChoices: maxBoundedChoices + 1,
        ambiguousRepeat: true,
        singleQuantifierOverflow: childEstimate.singleQuantifierOverflow,
        unitSteps: nil
      )
    }
    return WorkEstimate(
      work: saturatingMultiply(maxValueCodePoints, childEstimate.work, limit: maxBacktrackWork),
      backtrack: canBacktrackToSuffix ? maxValueCodePoints : 1,
      boundedChoices: canBacktrackToSuffix ? unboundedBoundedChoiceFactor : 1,
      ambiguousRepeat: childEstimate.ambiguousRepeat,
      singleQuantifierOverflow: childEstimate.singleQuantifierOverflow,
      unitSteps: nil
    )
  }

  private static func boundedRepeatSpan(min: Int, maxCount: Int, limit: Int) -> Int {
    guard min < maxCount else { return 1 }
    let diff = maxCount - min
    return diff >= limit ? limit : diff + 1
  }

  private static func analyzeBoundedRepeatWork(
    child: RegexNode,
    min: Int,
    maxCount: Int,
    childEstimate: WorkEstimate,
    canBacktrackToSuffix: Bool
  ) -> WorkEstimate {
    let repeatsMultiple = maxCount > 1
    let bodyBacktrack = saturatingPower(
      childEstimate.backtrack,
      maxCount,
      limit: maxBacktrackWork
    )
    let bodyBounded = saturatingPower(
      childEstimate.boundedChoices,
      maxCount,
      limit: maxBoundedChoices
    )
    let bodyWork =
      childEstimate.backtrack > 1
      ? saturatingMultiply(bodyBacktrack, childEstimate.work, limit: maxBacktrackWork)
      : saturatingMultiply(
        Swift.min(maxCount, maxValueCodePoints),
        childEstimate.work,
        limit: maxBacktrackWork
      )
    let span = boundedRepeatSpan(min: min, maxCount: maxCount, limit: maxValueCodePoints)
    let quantifierBacktrack = canBacktrackToSuffix ? span : 1
    let backtrack = saturatingMultiply(
      bodyBacktrack,
      quantifierBacktrack,
      limit: maxBacktrackWork
    )
    let boundedChoices = saturatingMultiply(
      bodyBounded,
      quantifierBacktrack,
      limit: maxBoundedChoices
    )
    let selfWork = Swift.max(bodyWork, backtrack)
    let selfAmbiguous =
      repeatsMultiple
      && (bodyBounded > maxBoundedChoices || bodyBacktrack > maxBacktrackWork)
    var singleOverflow = childEstimate.singleQuantifierOverflow
    if singleOverflow == nil,
      repeatsMultiple,
      childEstimate.boundedChoices <= maxBoundedChoices,
      childEstimate.work <= maxBacktrackWork,
      boundedChoices > maxBoundedChoices || selfWork > maxBacktrackWork
    {
      singleOverflow =
        containsOverlappingAlt(child) ? .overlappingAlternation : .nestedQuantifier
    }
    return WorkEstimate(
      work: selfWork,
      backtrack: backtrack,
      boundedChoices: boundedChoices,
      ambiguousRepeat: childEstimate.ambiguousRepeat || selfAmbiguous,
      singleQuantifierOverflow: singleOverflow,
      unitSteps: (min == 1 && maxCount == 1) ? childEstimate.unitSteps : nil
    )
  }

  private static func analyzeRepeatWork(
    child: RegexNode,
    min: Int,
    maxCount: Int?,
    follow: [CodePointRange],
    followHasLookahead: Bool
  ) -> WorkEstimate {
    guard maxCount != 0 else {
      return zeroRepeatEstimate
    }
    let repeatsMultiple = maxCount.map { $0 > 1 } ?? true
    let childFollow = repeatsMultiple ? mergeRanges(firstSet(child), follow) : follow
    let childFollowHasLookahead =
      (repeatsMultiple && hasLeadingLookahead(child)) || followHasLookahead
    let childEstimate = analyzeWork(
      child,
      follow: childFollow,
      followHasLookahead: childFollowHasLookahead
    )
    let canBacktrackToSuffix = rangesOverlap(charsSet(child), follow) || followHasLookahead
    guard let maxCount else {
      return analyzeUnboundedRepeatWork(
        childEstimate: childEstimate,
        canBacktrackToSuffix: canBacktrackToSuffix
      )
    }
    return analyzeBoundedRepeatWork(
      child: child,
      min: min,
      maxCount: maxCount,
      childEstimate: childEstimate,
      canBacktrackToSuffix: canBacktrackToSuffix
    )
  }

  private static func analyzeWork(
    _ node: RegexNode,
    follow: [CodePointRange],
    followHasLookahead: Bool
  ) -> WorkEstimate {
    switch node {
    case .empty, .anchor, .charSet:
      return unitEstimate
    case .group(_, let child):
      return analyzeWork(child, follow: follow, followHasLookahead: followHasLookahead)
    case .lookahead(_, let child):
      let inner = analyzeWork(child, follow: [], followHasLookahead: false)
      return WorkEstimate(
        work: inner.work,
        backtrack: 1,
        boundedChoices: inner.boundedChoices > maxBoundedChoices ? maxBoundedChoices + 1 : 1,
        ambiguousRepeat: inner.ambiguousRepeat,
        singleQuantifierOverflow: inner.singleQuantifierOverflow,
        unitSteps: nil
      )
    case .alt(let branches):
      return analyzeAltWork(
        branches: branches,
        node: node,
        follow: follow,
        followHasLookahead: followHasLookahead
      )
    case .concat(let items):
      return analyzeConcatWork(items, follow: follow, followHasLookahead: followHasLookahead)
    case .repeatNode(let child, let min, let max, _):
      return analyzeRepeatWork(
        child: child,
        min: min,
        maxCount: max,
        follow: follow,
        followHasLookahead: followHasLookahead
      )
    }
  }

  private enum EdgeDirection {
    case leading
    case trailing
  }

  private static func concatEdgeQuantifiedChars(
    _ items: [RegexNode],
    direction: EdgeDirection,
    extractRepeat: (Int, Int?, RegexNode) -> [CodePointRange]?
  ) -> [CodePointRange] {
    var ranges: [CodePointRange] = []
    let indices =
      direction == .leading
      ? stride(from: 0, to: items.count, by: 1)
      : stride(from: items.count - 1, to: -1, by: -1)
    for index in indices {
      let item = items[index]
      ranges.append(
        contentsOf: edgeQuantifiedChars(item, direction: direction, extractRepeat: extractRepeat)
      )
      if !isNullable(item) { break }
    }
    return normalizeRanges(ranges)
  }

  private static func edgeQuantifiedChars(
    _ node: RegexNode,
    direction: EdgeDirection,
    extractRepeat: (Int, Int?, RegexNode) -> [CodePointRange]?
  ) -> [CodePointRange] {
    switch node {
    case .empty, .charSet, .anchor, .lookahead:
      return []
    case .group(_, let child):
      return edgeQuantifiedChars(child, direction: direction, extractRepeat: extractRepeat)
    case .repeatNode(let child, let min, let max, _):
      if max == 0 {
        return []
      }
      if let extracted = extractRepeat(min, max, child) {
        return extracted
      }
      return edgeQuantifiedChars(child, direction: direction, extractRepeat: extractRepeat)
    case .alt(let branches):
      return normalizeRanges(
        branches.flatMap {
          edgeQuantifiedChars($0, direction: direction, extractRepeat: extractRepeat)
        }
      )
    case .concat(let items):
      return concatEdgeQuantifiedChars(items, direction: direction, extractRepeat: extractRepeat)
    }
  }

  private static func extractUnboundedChars(
    _ min: Int,
    _ max: Int?,
    _ child: RegexNode
  ) -> [CodePointRange]? {
    return max == nil ? charsSet(child) : nil
  }

  private static func extractLeadingLargeBoundedChars(
    _ min: Int,
    _ max: Int?,
    _ child: RegexNode
  ) -> [CodePointRange]? {
    guard let max else { return [] }
    return max - min > maxAdjacentBoundedSpan ? firstSet(child) : nil
  }

  private static func extractTrailingLargeBoundedChars(
    _ min: Int,
    _ max: Int?,
    _ child: RegexNode
  ) -> [CodePointRange]? {
    guard let max else { return [] }
    return max - min > maxAdjacentBoundedSpan ? lastSet(child) : nil
  }

  private static func itemOverlapsTrailing(
    trailingUnbounded: [CodePointRange],
    trailingLargeBounded: [CodePointRange],
    item: RegexNode
  ) -> Bool {
    let leadingUnbounded = edgeQuantifiedChars(
      item,
      direction: .leading,
      extractRepeat: extractUnboundedChars
    )
    if !trailingUnbounded.isEmpty {
      if !leadingUnbounded.isEmpty, rangesOverlap(trailingUnbounded, leadingUnbounded) {
        return true
      }
      let leadingLargeBounded = edgeQuantifiedChars(
        item,
        direction: .leading,
        extractRepeat: extractLeadingLargeBoundedChars
      )
      if !leadingLargeBounded.isEmpty,
        rangesOverlap(trailingUnbounded, leadingLargeBounded)
      {
        return true
      }
    }
    return !trailingLargeBounded.isEmpty && !leadingUnbounded.isEmpty
      && rangesOverlap(trailingLargeBounded, leadingUnbounded)
  }

  private static func tailHasAdjacentOverlap(
    trailingUnbounded: [CodePointRange],
    trailingLargeBounded: [CodePointRange],
    items: [RegexNode],
    startIndex: Int
  ) -> Bool {
    for index in startIndex..<items.count {
      if itemOverlapsTrailing(
        trailingUnbounded: trailingUnbounded,
        trailingLargeBounded: trailingLargeBounded,
        item: items[index]
      ) {
        return true
      }
      if !isNullable(items[index]) {
        break
      }
    }
    return false
  }

  private static func concatHasAdjacentOverlap(_ items: [RegexNode]) -> Bool {
    for index in items.indices {
      let trailingUnbounded = edgeQuantifiedChars(
        items[index],
        direction: .trailing,
        extractRepeat: extractUnboundedChars
      )
      let trailingLargeBounded = edgeQuantifiedChars(
        items[index],
        direction: .trailing,
        extractRepeat: extractTrailingLargeBoundedChars
      )
      if trailingUnbounded.isEmpty, trailingLargeBounded.isEmpty {
        continue
      }
      if tailHasAdjacentOverlap(
        trailingUnbounded: trailingUnbounded,
        trailingLargeBounded: trailingLargeBounded,
        items: items,
        startIndex: index + 1
      ) {
        return true
      }
    }
    return false
  }

  private static func hasAdjacentOverlap(_ node: RegexNode) -> Bool {
    switch node {
    case .empty, .charSet, .anchor:
      return false
    case .group(_, let child), .lookahead(_, let child), .repeatNode(let child, _, _, _):
      return hasAdjacentOverlap(child)
    case .alt(let branches):
      return branches.contains(where: hasAdjacentOverlap)
    case .concat(let items):
      return concatHasAdjacentOverlap(items) || items.contains(where: hasAdjacentOverlap)
    }
  }

  private static func hasAnyQuantifier(_ node: RegexNode) -> Bool {
    switch node {
    case .empty, .charSet, .anchor:
      return false
    case .group(_, let child), .lookahead(_, let child):
      return hasAnyQuantifier(child)
    case .repeatNode(let child, let min, let max, _):
      if max == 0 {
        return false
      }
      if min == 1, max == 1 {
        return hasAnyQuantifier(child)
      }
      return true
    case .concat(let items):
      return items.contains(where: hasAnyQuantifier)
    case .alt(let branches):
      return branches.contains(where: hasAnyQuantifier)
    }
  }

  private static func countConcatRepeats(_ items: [RegexNode]) -> (count: Int, child: RegexNode?) {
    var total = 0
    var found: RegexNode?
    for item in items {
      let childRepeats = countTopLevelRepeats(item)
      total += childRepeats.count
      if total > 1 {
        return (2, nil)
      }
      if let child = childRepeats.child {
        found = child
      }
    }
    return (total, found)
  }

  private static func countAltRepeats(_ branches: [RegexNode]) -> (count: Int, child: RegexNode?) {
    var maxCount = 0
    var candidate: RegexNode?
    for branch in branches {
      let branchRepeats = countTopLevelRepeats(branch)
      if branchRepeats.count > maxCount {
        maxCount = branchRepeats.count
        candidate = branchRepeats.child
      }
    }
    return (Swift.min(maxCount, 2), maxCount == 1 ? candidate : nil)
  }

  private static func countTopLevelRepeats(_ node: RegexNode) -> (count: Int, child: RegexNode?) {
    switch node {
    case .empty, .charSet, .anchor:
      return (0, nil)
    case .group(_, let child), .lookahead(_, let child):
      return countTopLevelRepeats(child)
    case .repeatNode(let child, let min, let max, _):
      if max == 0 {
        return (0, nil)
      }
      if min == 1, max == 1 {
        return countTopLevelRepeats(child)
      }
      return (1, child)
    case .concat(let items):
      return countConcatRepeats(items)
    case .alt(let branches):
      return countAltRepeats(branches)
    }
  }

  private static func singleQuantifierBudgetReason(_ node: RegexNode) -> RegexRejection? {
    let result = countTopLevelRepeats(node)
    guard result.count == 1, let child = result.child else {
      return nil
    }
    if containsOverlappingAlt(child) {
      return .overlappingAlternation
    }
    if hasAnyQuantifier(child) {
      return .nestedQuantifier
    }
    return nil
  }

  /// Evaluates the static safety rules on `pattern` and its parsed `tree`.
  public static func checkSafety(_ pattern: String, tree: RegexNode) -> RegexRejection? {
    if pattern.unicodeScalars.count > maxPatternCodePoints {
      return .patternTooLong
    }
    if hasNestedLookahead(tree, insideLookahead: false) {
      return .unsupportedSyntax
    }
    if hasNestedQuantifier(tree) {
      return .nestedQuantifier
    }
    if hasOverlappingAlternation(tree, repeatMultiplier: 1) {
      return .overlappingAlternation
    }
    let rootEstimate = analyzeWork(tree, follow: [], followHasLookahead: false)
    if rootEstimate.ambiguousRepeat {
      return .nestedQuantifier
    }
    if let overflow = rootEstimate.singleQuantifierOverflow {
      return overflow
    }
    if hasAdjacentOverlap(tree) {
      return .adjacentOverlap
    }
    let startFactor = hasStartAnchor(tree) ? 1 : maxValueCodePoints
    let totalWork = saturatingMultiply(startFactor, rootEstimate.work, limit: maxBacktrackWork)
    if rootEstimate.boundedChoices > maxBoundedChoices || totalWork > maxBacktrackWork {
      return singleQuantifierBudgetReason(tree) ?? .adjacentOverlap
    }
    return nil
  }

  /// Validates `pattern` against both the portable grammar and the static safety guard.
  public static func analyze(_ pattern: String) -> RegexAnalysisResult {
    if pattern.unicodeScalars.count > maxPatternCodePoints {
      return .rejected(
        .patternTooLong,
        detail: "Pattern exceeds \(maxPatternCodePoints) Unicode code points"
      )
    }
    let ast: RegexNode
    do {
      ast = try parse(pattern)
    } catch let err as RegexSyntaxError {
      return .rejected(.unsupportedSyntax, detail: err.message)
    } catch {
      return .rejected(.unsupportedSyntax, detail: "\(error)")
    }
    if let rejection = checkSafety(pattern, tree: ast) {
      return .rejected(rejection)
    }
    return .accepted(ast)
  }

  // MARK: - ICU Translation

  /// Translates a validated `RegexNode` AST into an ICU (`NSRegularExpression`)
  /// pattern with identical portable semantics.
  public static func translateToICU(_ tree: RegexNode) -> String {
    switch tree {
    case .empty:
      return ""
    case .anchor(let kind):
      switch kind {
      case .start:
        return "\\A"
      case .end:
        return "\\z"
      case .wordBoundary:
        return asciiWordBoundary
      case .notWordBoundary:
        return asciiNonWordBoundary
      }
    case .charSet(let ranges):
      return translateCharSetToICU(ranges)
    case .group(let capturing, let child):
      let inner = translateToICU(child)
      return capturing ? "(\(inner))" : "(?:\(inner))"
    case .lookahead(let negated, let child):
      let prefix = negated ? "(?!" : "(?="
      return "\(prefix)\(translateToICU(child)))"
    case .concat(let items):
      return items.map { item -> String in
        if case .alt = item {
          return "(?:\(translateToICU(item)))"
        }
        return translateToICU(item)
      }.joined()
    case .alt(let branches):
      return branches.map(translateToICU).joined(separator: "|")
    case .repeatNode(let child, let min, let max, let lazy):
      let atom: String
      switch child {
      case .concat, .alt, .repeatNode:
        atom = "(?:\(translateToICU(child)))"
      default:
        atom = translateToICU(child)
      }
      let suffix: String
      if min == 0 && max == nil {
        suffix = "*"
      } else if min == 1 && max == nil {
        suffix = "+"
      } else if min == 0 && max == 1 {
        suffix = "?"
      } else if let max, min == max {
        suffix = "{\(min)}"
      } else if let max {
        suffix = "{\(min),\(max)}"
      } else {
        suffix = "{\(min),}"
      }
      return "\(atom)\(suffix)\(lazy ? "?" : "")"
    }
  }

  private static func translateCharSetToICU(_ ranges: [CodePointRange]) -> String {
    var scalarRanges: [CodePointRange] = []
    for r in ranges {
      if r.start < 0xD800 {
        let hi = Swift.min(r.end, 0xD7FF)
        if r.start <= hi {
          scalarRanges.append(CodePointRange(start: r.start, end: hi))
        }
      }
      if r.end > 0xDFFF {
        let lo = Swift.max(r.start, 0xE000)
        if lo <= r.end {
          scalarRanges.append(CodePointRange(start: lo, end: r.end))
        }
      }
    }
    guard !scalarRanges.isEmpty else {
      return "[^\\x{0}-\\x{10FFFF}]"
    }
    var parts: [String] = ["["]
    for r in scalarRanges {
      if r.start == r.end {
        parts.append(encodeICUClassScalar(r.start))
      } else {
        parts.append("\(encodeICUClassScalar(r.start))-\(encodeICUClassScalar(r.end))")
      }
    }
    parts.append("]")
    return parts.joined()
  }

  private static func encodeICUClassScalar(_ cp: UInt32) -> String {
    if (cp >= 0x30 && cp <= 0x39)
      || (cp >= 0x41 && cp <= 0x5A)
      || (cp >= 0x61 && cp <= 0x7A)
      || cp == 0x5F
    {
      return String(UnicodeScalar(cp)!)
    }
    return String(format: "\\x{%X}", cp)
  }

  // MARK: - Cached compiler & evaluation

  private static let cacheLock = NSLock()
  private nonisolated(unsafe) static var cacheOrder: [String] = []
  private nonisolated(unsafe) static var cacheMap: [String: NSRegularExpression] = [:]

  /// Validates `pattern` against the portable regex subset and static safety guard,
  /// translates it to ICU syntax, and returns a cached `NSRegularExpression`.
  public static func compileGuarded(_ pattern: String) throws -> NSRegularExpression {
    cacheLock.lock()
    if let existing = cacheMap[pattern] {
      if let idx = cacheOrder.firstIndex(of: pattern) {
        cacheOrder.remove(at: idx)
      }
      cacheOrder.append(pattern)
      cacheLock.unlock()
      return existing
    }
    cacheLock.unlock()

    let analysis = analyze(pattern)
    guard analysis.ok, let ast = analysis.ast else {
      let token = analysis.reason?.rawValue ?? RegexRejection.unsupportedSyntax.rawValue
      let detail = analysis.detail.map { ": \($0)" } ?? ""
      throw FunctionError.executionFailed(
        name: "regex",
        message: "Invalid or unsafe regular expression '\(pattern)' [\(token)]\(detail)"
      )
    }

    let icuPattern = translateToICU(ast)
    let compiled: NSRegularExpression
    do {
      compiled = try NSRegularExpression(pattern: icuPattern, options: [])
    } catch {
      let token = RegexRejection.unsupportedSyntax.rawValue
      throw FunctionError.executionFailed(
        name: "regex",
        message: "Invalid regular expression '\(pattern)' [\(token)]: \(error)"
      )
    }

    cacheLock.lock()
    if cacheMap[pattern] == nil {
      if cacheOrder.count >= cacheCapacity, let oldest = cacheOrder.first {
        cacheOrder.removeFirst()
        cacheMap.removeValue(forKey: oldest)
      }
      cacheOrder.append(pattern)
      cacheMap[pattern] = compiled
    }
    cacheLock.unlock()
    return compiled
  }

  /// Evaluates `pattern` against `value` under the portable A2UI regex contract.
  ///
  /// Returns `nil` when `value` exceeds `maxValueCodePoints` (4,096) Unicode
  /// scalars, or a boolean indicating whether a match was found.
  public static func test(pattern: String, value: String) throws -> Bool? {
    let regex = try compileGuarded(pattern)
    if value.unicodeScalars.count > maxValueCodePoints {
      return nil
    }
    let nsRange = NSRange(value.startIndex..<value.endIndex, in: value)
    return regex.firstMatch(in: value, options: [], range: nsRange) != nil
  }
}

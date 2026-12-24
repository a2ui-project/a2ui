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

/// Portable A2UI regular expression subset parser, static safety guard, and
/// cached compiler.
library;

import 'dart:collection';
import 'dart:math' as math;

import 'errors.dart';

/// Maximum length of a regex pattern in Unicode code points.
const int maxRegexPatternCodePoints = 256;

/// Maximum length of an input value in Unicode code points for regex matching.
const int maxRegexValueCodePoints = 4096;

const int _maxCodePoint = 0x10FFFF;
const int _surrogateStart = 0xD800;
const int _surrogateEnd = 0xDFFF;
const int _maxQuantifierBound = 65535;
const int _compiledRegexCacheLimit = 256;

/// Maximum repetition count allowed on a zero-width body (e.g. `(?:){N}`).
const int _maxZeroWidthRepeat = 16;

/// Literal/anchor run length charged as one unit before scaling with backtrack.
const int _unitLiteralRunChunk = 16;

/// Maximum variable span (`max - min`) allowed next to an overlapping repeat.
const int _maxAdjacentBoundedSpan = 64;

/// Maximum cumulative bounded-only backtracking choice factor.
const int _maxBoundedChoices = maxRegexValueCodePoints;

/// Choice multiplier charged when an unbounded quantifier precedes bounded
/// ones.
const int _unboundedBoundedChoiceFactor = 16;

/// Maximum worst-case backtracking work budget (`4 * N^2`).
const int _maxBacktrackWork =
    4 * maxRegexValueCodePoints * maxRegexValueCodePoints;

/// Inclusive `[lo, hi]` Unicode code-point range (`0 <= lo <= hi <= 0x10FFFF`).
class CodePointRange {
  /// Creates an inclusive [lo]..[hi] code-point range.
  const CodePointRange(this.lo, this.hi);

  /// Lower bound code point (inclusive).
  final int lo;

  /// Upper bound code point (inclusive).
  final int hi;

  @override
  bool operator ==(Object other) =>
      identical(this, other) ||
      other is CodePointRange && other.lo == lo && other.hi == hi;

  @override
  int get hashCode => Object.hash(lo, hi);

  @override
  String toString() => 'CodePointRange($lo, $hi)';
}

/// Zero-width anchor kinds supported by the A2UI regex subset.
enum AnchorKind {
  /// Start of input (`^`).
  caret('^'),

  /// End of input (`$`).
  dollar(r'$'),

  /// ASCII word boundary (`\b`).
  wordBoundary(r'\b'),

  /// ASCII non-word boundary (`\B`).
  nonWordBoundary(r'\B');

  const AnchorKind(this.syntax);

  /// The source syntax token for this anchor.
  final String syntax;
}

/// AST node produced by [parseRegexSubset].
sealed class RegexNode {
  const RegexNode();
}

/// An empty sub-expression matching the zero-length string.
final class EmptyRegexNode extends RegexNode {
  /// Creates an [EmptyRegexNode].
  const EmptyRegexNode();
}

/// A set of Unicode code points represented as sorted, merged ranges.
final class CharSetRegexNode extends RegexNode {
  /// Creates a [CharSetRegexNode] with normalized [ranges].
  CharSetRegexNode(List<CodePointRange> ranges)
    : ranges = List<CodePointRange>.unmodifiable(ranges);

  /// Sorted, non-overlapping code-point ranges.
  final List<CodePointRange> ranges;
}

/// A capturing or non-capturing group (`(...)` or `(?:...)`).
final class GroupRegexNode extends RegexNode {
  /// Creates a [GroupRegexNode].
  const GroupRegexNode({required this.capturing, required this.body});

  /// Whether the group captures (`(...)` vs `(?:...)`).
  final bool capturing;

  /// The inner expression.
  final RegexNode body;
}

/// A positive or negative lookahead assertion (`(?=...)` or `(?!...)`).
final class LookaheadRegexNode extends RegexNode {
  /// Creates a [LookaheadRegexNode].
  const LookaheadRegexNode({required this.positive, required this.body});

  /// `true` for `(?=...)`, `false` for `(?!...)`.
  final bool positive;

  /// The inner assertion expression.
  final RegexNode body;
}

/// A zero-width anchor (`^`, `$`, `\b`, `\B`).
final class AnchorRegexNode extends RegexNode {
  /// Creates an [AnchorRegexNode].
  const AnchorRegexNode(this.anchor);

  /// Which anchor this node represents.
  final AnchorKind anchor;
}

/// A sequence of concatenated regex nodes.
final class ConcatRegexNode extends RegexNode {
  /// Creates a [ConcatRegexNode].
  ConcatRegexNode(List<RegexNode> items)
    : items = List<RegexNode>.unmodifiable(items);

  /// The concatenated items in order.
  final List<RegexNode> items;
}

/// An alternation of two or more branches (`a|b`).
final class AltRegexNode extends RegexNode {
  /// Creates an [AltRegexNode].
  AltRegexNode(List<RegexNode> branches)
    : branches = List<RegexNode>.unmodifiable(branches);

  /// The branches of the alternation.
  final List<RegexNode> branches;
}

/// A quantified atom (`*`, `+`, `?`, `{m}`, `{m,}`, `{m,n}`).
final class RepeatRegexNode extends RegexNode {
  /// Creates a [RepeatRegexNode]. An unbounded upper limit is represented by
  /// `max == null`.
  const RepeatRegexNode({
    required this.body,
    required this.min,
    required this.max,
    required this.lazy,
  });

  /// The quantified atom.
  final RegexNode body;

  /// Minimum repetition count (`0 <= min <= 256`).
  final int min;

  /// Maximum repetition count (`min <= max <= 256`), or `null` when unbounded.
  final int? max;

  /// Whether the quantifier is lazy (`*?`, `+?`, `??`, `{m,n}?`).
  final bool lazy;
}

/// Machine-readable reason token for a rejected regex pattern.
enum RegexRejection {
  /// Pattern exceeds [maxRegexPatternCodePoints] Unicode code points.
  patternTooLong('PATTERN_TOO_LONG'),

  /// Pattern uses syntax outside the portable A2UI regex subset.
  unsupportedSyntax('UNSUPPORTED_SYNTAX'),

  /// Pattern contains a quantifier nested inside another quantifier (Rule 2).
  nestedQuantifier('NESTED_QUANTIFIER'),

  /// Pattern contains an overlapping alternation inside a repetition (Rule 3).
  overlappingAlternation('OVERLAPPING_ALTERNATION'),

  /// Pattern contains adjacent unbounded quantifiers that overlap (Rule 4).
  adjacentOverlap('ADJACENT_OVERLAP');

  const RegexRejection(this.wireValue);

  /// The wire/diagnostic token string.
  final String wireValue;
}

/// Outcome of [analyzeRegex].
final class RegexAnalysisResult {
  /// Creates a successful [RegexAnalysisResult].
  const RegexAnalysisResult.ok(RegexNode this.ast)
    : ok = true,
      reason = null,
      detail = null;

  /// Creates a rejected [RegexAnalysisResult].
  const RegexAnalysisResult.rejected(this.reason, [this.detail])
    : ok = false,
      ast = null;

  /// Whether the pattern passed both syntax and static safety checks.
  final bool ok;

  /// Parsed AST when [ok] is `true`.
  final RegexNode? ast;

  /// Rejection token when [ok] is `false`.
  final RegexRejection? reason;

  /// Human-readable detail when [ok] is `false`.
  final String? detail;
}

/// Thrown by [parseRegexSubset] when a pattern violates the portable grammar.
class RegexSyntaxError implements Exception {
  /// Creates a [RegexSyntaxError] at code-point [offset].
  const RegexSyntaxError(this.message, this.offset);

  /// Description of the syntax violation.
  final String message;

  /// Code-point index where the violation occurred.
  final int offset;

  @override
  String toString() => 'RegexSyntaxError at $offset: $message';
}

// ---------------------------------------------------------------------------
// Character set operations
// ---------------------------------------------------------------------------

List<CodePointRange> _excludeSurrogates(CodePointRange r) {
  final int lo = math.max(0, r.lo);
  final int hi = math.min(_maxCodePoint, r.hi);
  if (lo > hi) return const <CodePointRange>[];
  if (hi < _surrogateStart || lo > _surrogateEnd) {
    return <CodePointRange>[CodePointRange(lo, hi)];
  }
  final out = <CodePointRange>[];
  if (lo < _surrogateStart) {
    out.add(CodePointRange(lo, _surrogateStart - 1));
  }
  if (hi > _surrogateEnd) {
    out.add(CodePointRange(_surrogateEnd + 1, hi));
  }
  return out;
}

List<CodePointRange> _normalizeRanges(Iterable<CodePointRange> ranges) {
  final nonEmpty = <CodePointRange>[
    for (final r in ranges) ..._excludeSurrogates(r),
  ];
  if (nonEmpty.isEmpty) return const <CodePointRange>[];
  nonEmpty.sort(
    (a, b) => a.lo != b.lo ? a.lo.compareTo(b.lo) : a.hi.compareTo(b.hi),
  );
  final out = <CodePointRange>[nonEmpty.first];
  for (var i = 1; i < nonEmpty.length; i++) {
    final CodePointRange cur = nonEmpty[i];
    final CodePointRange last = out.last;
    if (cur.lo <= last.hi + 1) {
      if (cur.hi > last.hi) {
        out[out.length - 1] = CodePointRange(last.lo, cur.hi);
      }
    } else {
      out.add(cur);
    }
  }
  return out;
}

List<CodePointRange> _complementRanges(List<CodePointRange> ranges) {
  final List<CodePointRange> norm = _normalizeRanges(<CodePointRange>[
    ...ranges,
    const CodePointRange(_surrogateStart, _surrogateEnd),
  ]);
  final out = <CodePointRange>[];
  var cursor = 0;
  for (final r in norm) {
    if (r.lo > cursor) {
      out.addAll(_excludeSurrogates(CodePointRange(cursor, r.lo - 1)));
    }
    cursor = r.hi + 1;
    if (cursor > _maxCodePoint) break;
  }
  if (cursor <= _maxCodePoint) {
    out.addAll(_excludeSurrogates(CodePointRange(cursor, _maxCodePoint)));
  }
  return out;
}

List<CodePointRange> _unionRanges(
  List<CodePointRange> a,
  List<CodePointRange> b,
) {
  if (a.isEmpty) return b;
  if (b.isEmpty) return a;
  return _normalizeRanges(<CodePointRange>[...a, ...b]);
}

bool _rangesIntersect(List<CodePointRange> a, List<CodePointRange> b) {
  var i = 0;
  var j = 0;
  while (i < a.length && j < b.length) {
    final CodePointRange ra = a[i];
    final CodePointRange rb = b[j];
    if (ra.lo <= rb.hi && rb.lo <= ra.hi) return true;
    if (ra.hi < rb.hi) {
      i++;
    } else {
      j++;
    }
  }
  return false;
}

final List<CodePointRange> _digitRanges = _normalizeRanges(const [
  CodePointRange(0x30, 0x39),
]);

final List<CodePointRange> _nonDigitRanges = _complementRanges(_digitRanges);

final List<CodePointRange> _wordRanges = _normalizeRanges(const [
  CodePointRange(0x30, 0x39),
  CodePointRange(0x41, 0x5A),
  CodePointRange(0x5F, 0x5F),
  CodePointRange(0x61, 0x7A),
]);

final List<CodePointRange> _nonWordRanges = _complementRanges(_wordRanges);

final List<CodePointRange> _spaceRanges = _normalizeRanges(const [
  CodePointRange(0x09, 0x0D),
  CodePointRange(0x20, 0x20),
  CodePointRange(0xA0, 0xA0),
  CodePointRange(0x1680, 0x1680),
  CodePointRange(0x2000, 0x200A),
  CodePointRange(0x2028, 0x2029),
  CodePointRange(0x202F, 0x202F),
  CodePointRange(0x205F, 0x205F),
  CodePointRange(0x3000, 0x3000),
  CodePointRange(0xFEFF, 0xFEFF),
]);

final List<CodePointRange> _nonSpaceRanges = _complementRanges(_spaceRanges);

final List<CodePointRange> _dotRanges = _normalizeRanges(const [
  CodePointRange(0x00, 0x09),
  CodePointRange(0x0B, 0x0C),
  CodePointRange(0x0E, 0x2027),
  CodePointRange(0x202A, _maxCodePoint),
]);

// ---------------------------------------------------------------------------
// Recursive-descent parser
// ---------------------------------------------------------------------------

/// Counts the number of Unicode code points in [input].
int countCodePoints(String input) => input.runes.length;

bool _isHexDigit(String ch) {
  final int cp = ch.codeUnitAt(0);
  return (cp >= 0x30 && cp <= 0x39) ||
      (cp >= 0x41 && cp <= 0x46) ||
      (cp >= 0x61 && cp <= 0x66);
}

bool _isAsciiDigit(String ch) {
  final int cp = ch.codeUnitAt(0);
  return cp >= 0x30 && cp <= 0x39;
}

const Set<String> _syntaxEscapeChars = <String>{
  '^',
  r'$',
  r'\',
  '.',
  '*',
  '+',
  '?',
  '(',
  ')',
  '[',
  ']',
  '{',
  '}',
  '|',
  '/',
};

const Map<String, int> _controlEscapes = <String, int>{
  't': 0x09,
  'n': 0x0A,
  'r': 0x0D,
  'f': 0x0C,
  'v': 0x0B,
};

final Map<String, List<CodePointRange>> _charClassEscapes =
    <String, List<CodePointRange>>{
      'd': _digitRanges,
      'D': _nonDigitRanges,
      'w': _wordRanges,
      'W': _nonWordRanges,
      's': _spaceRanges,
      'S': _nonSpaceRanges,
    };

class _Parser {
  _Parser(List<int> runes)
    : _cps = <String>[for (final int r in runes) String.fromCharCode(r)];

  final List<String> _cps;
  int _pos = 0;
  int _lookaheadDepth = 0;

  bool get atEnd => _pos >= _cps.length;

  int get pos => _pos;

  String? peek([int offset = 0]) {
    final int idx = _pos + offset;
    return idx >= 0 && idx < _cps.length ? _cps[idx] : null;
  }

  String next() {
    if (_pos >= _cps.length) {
      throw RegexSyntaxError('Unexpected end of pattern', _pos);
    }
    return _cps[_pos++];
  }

  RegexNode parsePattern() {
    final RegexNode node = _parseAlternation();
    if (!atEnd) {
      throw RegexSyntaxError("Unexpected token '${peek()}'", _pos);
    }
    return node;
  }

  RegexNode _parseAlternation() {
    final branches = <RegexNode>[_parseConcat()];
    while (peek() == '|') {
      next();
      branches.add(_parseConcat());
    }
    return branches.length == 1 ? branches.first : AltRegexNode(branches);
  }

  RegexNode _parseConcat() {
    final items = <RegexNode>[];
    while (!atEnd) {
      final String? ch = peek();
      if (ch == '|' || ch == ')') break;
      items.add(_parseQuantified());
    }
    if (items.isEmpty) return const EmptyRegexNode();
    if (items.length == 1) return items.first;
    return ConcatRegexNode(items);
  }

  RegexNode _parseQuantified() {
    final RegexNode atom = _parseAtom();
    final String? ch = peek();
    if (ch == '*' || ch == '+' || ch == '?' || ch == '{') {
      if (atom is AnchorRegexNode || atom is LookaheadRegexNode) {
        throw RegexSyntaxError(
          'Zero-width assertion cannot be quantified',
          _pos,
        );
      }
      final (:int min, :int? max) = _parseQuantifierBounds();
      var lazy = false;
      if (peek() == '?') {
        next();
        lazy = true;
      }
      final String? after = peek();
      if (after == '*' || after == '+' || after == '?' || after == '{') {
        throw RegexSyntaxError(
          'Possessive or chained quantifiers are not supported',
          _pos,
        );
      }
      return RepeatRegexNode(body: atom, min: min, max: max, lazy: lazy);
    }
    return atom;
  }

  ({int min, int? max}) _parseQuantifierBounds() {
    final String ch = next();
    if (ch == '*') return (min: 0, max: null);
    if (ch == '+') return (min: 1, max: null);
    if (ch == '?') return (min: 0, max: 1);

    final int startOffset = _pos - 1;
    final int? min = _readDecimal();
    if (min == null) {
      throw RegexSyntaxError(
        "Malformed quantifier: expected digits after '{'",
        startOffset,
      );
    }
    int? max = min;
    if (peek() == ',') {
      next();
      if (peek() == '}') {
        max = null;
      } else {
        final int? parsedMax = _readDecimal();
        if (parsedMax == null) {
          throw RegexSyntaxError(
            "Malformed quantifier: expected digits or '}' after ','",
            startOffset,
          );
        }
        max = parsedMax;
      }
    }
    if (peek() != '}') {
      throw RegexSyntaxError(
        "Unclosed or malformed '{m,n}' quantifier",
        startOffset,
      );
    }
    next();
    if (min > _maxQuantifierBound) {
      throw RegexSyntaxError(
        'Quantifier lower bound $min exceeds $_maxQuantifierBound',
        startOffset,
      );
    }
    if (max != null) {
      if (max > _maxQuantifierBound) {
        throw RegexSyntaxError(
          'Quantifier upper bound $max exceeds $_maxQuantifierBound',
          startOffset,
        );
      }
      if (max < min) {
        throw RegexSyntaxError(
          'Quantifier range {$min,$max} is out of order',
          startOffset,
        );
      }
    }
    return (min: min, max: max);
  }

  int? _readDecimal() {
    final int start = _pos;
    var value = 0;
    while (!atEnd && _isAsciiDigit(peek()!)) {
      final int digit = next().codeUnitAt(0) - 0x30;
      value = value * 10 + digit;
      if (value > 0x7FFFFFFF) {
        throw RegexSyntaxError('Quantifier bound overflow', start);
      }
    }
    return _pos == start ? null : value;
  }

  RegexNode _parseAtom() {
    final String? ch = peek();
    if (ch == null) {
      throw RegexSyntaxError('Unexpected end of pattern', _pos);
    }
    switch (ch) {
      case '^':
        next();
        return const AnchorRegexNode(AnchorKind.caret);
      case r'$':
        next();
        return const AnchorRegexNode(AnchorKind.dollar);
      case '.':
        next();
        return CharSetRegexNode(_dotRanges);
      case '(':
        return _parseGroup();
      case '[':
        return _parseCharClass();
      case r'\':
        return _parseAtomEscape();
      case '*':
      case '+':
      case '?':
      case '{':
        throw RegexSyntaxError(
          "Unexpected quantifier '$ch' without preceding atom",
          _pos,
        );
      case '}':
        throw RegexSyntaxError(
          "Unescaped '}' outside quantifier; escape as '\\}'",
          _pos,
        );
      case ']':
        throw RegexSyntaxError(
          "Unescaped ']' outside character class; escape as '\\]'",
          _pos,
        );
      case ')':
        throw RegexSyntaxError("Unmatched ')'", _pos);
      default:
        next();
        final int cp = ch.runes.first;
        return CharSetRegexNode(<CodePointRange>[CodePointRange(cp, cp)]);
    }
  }

  RegexNode _parseLookahead({
    required bool positive,
    required int startOffset,
  }) {
    if (_lookaheadDepth > 0) {
      throw RegexSyntaxError('Nested lookahead is not supported', startOffset);
    }
    next();
    _lookaheadDepth++;
    final RegexNode body;
    try {
      body = _parseAlternation();
    } finally {
      _lookaheadDepth--;
    }
    if (peek() != ')') {
      throw RegexSyntaxError("Unclosed lookahead '('", startOffset);
    }
    next();
    return LookaheadRegexNode(positive: positive, body: body);
  }

  RegexNode _parseGroup() {
    final int startOffset = _pos;
    next(); // consume '('
    if (peek() == '?') {
      next(); // consume '?'
      final String? mod = peek();
      if (mod == ':') {
        next();
        final RegexNode body = _parseAlternation();
        if (peek() != ')') {
          throw RegexSyntaxError("Unclosed group '('", startOffset);
        }
        next();
        return GroupRegexNode(capturing: false, body: body);
      }
      if (mod == '=' || mod == '!') {
        return _parseLookahead(positive: mod == '=', startOffset: startOffset);
      }
      throw RegexSyntaxError(
        "Unsupported group construct '(?${mod ?? ''}'",
        startOffset,
      );
    }
    final RegexNode body = _parseAlternation();
    if (peek() != ')') {
      throw RegexSyntaxError("Unclosed group '('", startOffset);
    }
    next();
    return GroupRegexNode(capturing: true, body: body);
  }

  RegexNode _parseAtomEscape() {
    final int escStart = _pos;
    next(); // consume '\'
    if (atEnd) {
      throw RegexSyntaxError(r"Trailing '\' at end of pattern", escStart);
    }
    final String ch = next();
    if (ch == 'b') return const AnchorRegexNode(AnchorKind.wordBoundary);
    if (ch == 'B') return const AnchorRegexNode(AnchorKind.nonWordBoundary);

    final List<CodePointRange>? classRanges = _charClassEscapes[ch];
    if (classRanges != null) {
      return CharSetRegexNode(classRanges);
    }

    final int? cp = _parseScalarEscape(ch, escStart);
    if (cp != null) {
      return CharSetRegexNode(<CodePointRange>[CodePointRange(cp, cp)]);
    }

    throw RegexSyntaxError("Unsupported escape sequence '\\$ch'", escStart);
  }

  int? _parseScalarEscape(String ch, int escStart) {
    final int? ctrl = _controlEscapes[ch];
    if (ctrl != null) return ctrl;
    if (ch == '0') {
      if (peek() != null && _isAsciiDigit(peek()!)) {
        throw RegexSyntaxError(
          r'Octal escape sequences are not supported',
          escStart,
        );
      }
      return 0x00;
    }
    if (_syntaxEscapeChars.contains(ch)) return ch.runes.first;
    if (ch == 'x') return _readFixedHex(2, escStart, r'\xHH');
    if (ch == 'u') {
      if (peek() == '{') {
        next(); // consume '{'
        var count = 0;
        var cp = 0;
        while (!atEnd && peek() != '}') {
          final String hc = next();
          if (!_isHexDigit(hc)) {
            throw RegexSyntaxError(
              r"Invalid hex digit in '\u{...}' escape",
              escStart,
            );
          }
          count++;
          cp = (cp << 4) | int.parse(hc, radix: 16);
          if (cp > _maxCodePoint) {
            throw RegexSyntaxError(
              'Unicode escape out of scalar range: 0x${cp.toRadixString(16)}',
              escStart,
            );
          }
        }
        if (peek() != '}' || count == 0) {
          throw RegexSyntaxError(
            r"Malformed '\u{...}' Unicode escape",
            escStart,
          );
        }
        next(); // consume '}'
        if (cp >= 0xD800 && cp <= 0xDFFF) {
          throw RegexSyntaxError(
            'Unicode escape out of scalar range: 0x${cp.toRadixString(16)}',
            escStart,
          );
        }
        return cp;
      }
      final int cp = _readFixedHex(4, escStart, r'\uHHHH');
      if (cp >= 0xD800 && cp <= 0xDFFF) {
        throw RegexSyntaxError(
          r'Lone surrogate code point in \uHHHH escape is not supported',
          escStart,
        );
      }
      return cp;
    }
    return null;
  }

  int _readFixedHex(int digits, int escStart, String label) {
    var hex = '';
    for (var i = 0; i < digits; i++) {
      final String? c = peek();
      if (c == null || !_isHexDigit(c)) {
        throw RegexSyntaxError("Malformed '$label' escape", escStart);
      }
      hex += next();
    }
    return int.parse(hex, radix: 16);
  }

  RegexNode _parseCharClass() {
    final int startOffset = _pos;
    next(); // consume '['
    var negated = false;
    if (peek() == '^') {
      next();
      negated = true;
    }
    if (peek() == ']') {
      throw RegexSyntaxError(
        'Empty character class is not allowed',
        startOffset,
      );
    }

    final ranges = <CodePointRange>[];

    while (!atEnd && peek() != ']') {
      if (peek() == '[' &&
          (peek(1) == ':' || peek(1) == '.' || peek(1) == '=')) {
        throw RegexSyntaxError(
          'POSIX character classes are not supported',
          _pos,
        );
      }
      final ({bool isSet, int? cp, List<CodePointRange>? setRanges, int offset})
      left = _parseClassAtom();

      if (peek() == '-' && peek(1) != ']') {
        final int dashOffset = _pos;
        next(); // consume '-'
        if (peek() == '-') {
          throw RegexSyntaxError(
            'Character class subtraction is not supported',
            dashOffset,
          );
        }
        if (atEnd) {
          throw RegexSyntaxError("Unclosed character class '['", startOffset);
        }
        final ({
          bool isSet,
          int? cp,
          List<CodePointRange>? setRanges,
          int offset,
        })
        right = _parseClassAtom();
        if (left.isSet || right.isSet) {
          throw RegexSyntaxError(
            'Character class range endpoint cannot be a multi-character '
            'shorthand',
            dashOffset,
          );
        }
        if (left.cp! > right.cp!) {
          throw RegexSyntaxError(
            'Character class range out of order (${left.cp} > ${right.cp})',
            dashOffset,
          );
        }
        ranges.add(CodePointRange(left.cp!, right.cp!));
      } else if (left.isSet) {
        ranges.addAll(left.setRanges!);
      } else {
        ranges.add(CodePointRange(left.cp!, left.cp!));
      }
    }

    if (peek() != ']') {
      throw RegexSyntaxError("Unclosed character class '['", startOffset);
    }
    next(); // consume ']'

    final List<CodePointRange> normalized = negated
        ? _complementRanges(ranges)
        : _normalizeRanges(ranges);
    return CharSetRegexNode(normalized);
  }

  ({bool isSet, int? cp, List<CodePointRange>? setRanges, int offset})
  _parseClassAtom() {
    final int atomOffset = _pos;
    final String ch = next();
    if (ch == '[') {
      throw RegexSyntaxError(
        "Unescaped '[' inside character class is not supported",
        atomOffset,
      );
    }
    if (ch == '&' && peek() == '&') {
      throw RegexSyntaxError(
        'Character class intersection is not supported',
        atomOffset,
      );
    }
    if (ch == r'\') {
      if (atEnd) {
        throw RegexSyntaxError(
          r"Trailing '\' inside character class",
          atomOffset,
        );
      }
      final String esc = next();
      if (esc == 'b') {
        return (isSet: false, cp: 0x08, setRanges: null, offset: atomOffset);
      }
      if (esc == '-') {
        return (isSet: false, cp: 0x2D, setRanges: null, offset: atomOffset);
      }
      final List<CodePointRange>? classRanges = _charClassEscapes[esc];
      if (classRanges != null) {
        return (
          isSet: true,
          cp: null,
          setRanges: classRanges,
          offset: atomOffset,
        );
      }
      final int? cp = _parseScalarEscape(esc, atomOffset);
      if (cp != null) {
        return (isSet: false, cp: cp, setRanges: null, offset: atomOffset);
      }
      throw RegexSyntaxError(
        "Unsupported escape '\\$esc' inside character class",
        atomOffset,
      );
    }
    return (
      isSet: false,
      cp: ch.runes.first,
      setRanges: null,
      offset: atomOffset,
    );
  }
}

/// Parses [pattern] under the portable A2UI regex subset grammar.
///
/// Throws [RegexSyntaxError] if [pattern] contains any construct outside the
/// portable subset.
RegexNode parseRegexSubset(String pattern) {
  final parser = _Parser(pattern.runes.toList());
  return parser.parsePattern();
}

// ---------------------------------------------------------------------------
// Static safety guard (Rules 1-4)
// ---------------------------------------------------------------------------

/// Returns whether [node] can match the empty string (`""`).
bool isNullable(RegexNode node) => switch (node) {
  EmptyRegexNode() || AnchorRegexNode() || LookaheadRegexNode() => true,
  CharSetRegexNode() => false,
  GroupRegexNode(:final RegexNode body) => isNullable(body),
  ConcatRegexNode(:final List<RegexNode> items) => items.every(isNullable),
  AltRegexNode(:final List<RegexNode> branches) => branches.any(isNullable),
  RepeatRegexNode(:final int min, :final RegexNode body) =>
    min == 0 || isNullable(body),
};

/// Returns the union of code points that can appear as the first consumed
/// character of a non-empty match of [node].
List<CodePointRange> firstSet(RegexNode node) => switch (node) {
  EmptyRegexNode() ||
  AnchorRegexNode() ||
  LookaheadRegexNode() => const <CodePointRange>[],
  CharSetRegexNode(:final List<CodePointRange> ranges) => ranges,
  GroupRegexNode(:final RegexNode body) => firstSet(body),
  AltRegexNode(:final List<RegexNode> branches) =>
    branches.fold<List<CodePointRange>>(
      const <CodePointRange>[],
      (acc, branch) => _unionRanges(acc, firstSet(branch)),
    ),
  RepeatRegexNode(:final int? max, :final RegexNode body) =>
    max == 0 ? const <CodePointRange>[] : firstSet(body),
  ConcatRegexNode(:final List<RegexNode> items) => _concatFirstSet(items),
};

List<CodePointRange> _concatFirstSet(List<RegexNode> items) {
  var acc = const <CodePointRange>[];
  for (final item in items) {
    acc = _unionRanges(acc, firstSet(item));
    if (!isNullable(item)) break;
  }
  return acc;
}

List<CodePointRange> _lastSet(RegexNode node) => switch (node) {
  EmptyRegexNode() ||
  AnchorRegexNode() ||
  LookaheadRegexNode() => const <CodePointRange>[],
  CharSetRegexNode(:final List<CodePointRange> ranges) => ranges,
  GroupRegexNode(:final RegexNode body) => _lastSet(body),
  AltRegexNode(:final List<RegexNode> branches) =>
    branches.fold<List<CodePointRange>>(
      const <CodePointRange>[],
      (acc, branch) => _unionRanges(acc, _lastSet(branch)),
    ),
  RepeatRegexNode(:final int? max, :final RegexNode body) =>
    max == 0 ? const <CodePointRange>[] : _lastSet(body),
  ConcatRegexNode(:final List<RegexNode> items) => _concatLastSet(items),
};

List<CodePointRange> _concatLastSet(List<RegexNode> items) {
  var acc = const <CodePointRange>[];
  for (int i = items.length - 1; i >= 0; i--) {
    acc = _unionRanges(acc, _lastSet(items[i]));
    if (!isNullable(items[i])) break;
  }
  return acc;
}

/// Returns the union of all code points consumed anywhere inside [node]
/// (ignoring lookahead assertions).
List<CodePointRange> charsSet(RegexNode node) => switch (node) {
  EmptyRegexNode() ||
  AnchorRegexNode() ||
  LookaheadRegexNode() => const <CodePointRange>[],
  CharSetRegexNode(:final List<CodePointRange> ranges) => ranges,
  GroupRegexNode(:final RegexNode body) => charsSet(body),
  ConcatRegexNode(:final List<RegexNode> items) =>
    items.fold<List<CodePointRange>>(
      const <CodePointRange>[],
      (acc, item) => _unionRanges(acc, charsSet(item)),
    ),
  AltRegexNode(:final List<RegexNode> branches) =>
    branches.fold<List<CodePointRange>>(
      const <CodePointRange>[],
      (acc, branch) => _unionRanges(acc, charsSet(branch)),
    ),
  RepeatRegexNode(:final int? max, :final RegexNode body) =>
    max == 0 ? const <CodePointRange>[] : charsSet(body),
};

bool _hasUnbounded(RegexNode node) => switch (node) {
  EmptyRegexNode() || CharSetRegexNode() || AnchorRegexNode() => false,
  GroupRegexNode(:final RegexNode body) ||
  LookaheadRegexNode(:final RegexNode body) => _hasUnbounded(body),
  ConcatRegexNode(:final List<RegexNode> items) => items.any(_hasUnbounded),
  AltRegexNode(:final List<RegexNode> branches) => branches.any(_hasUnbounded),
  RepeatRegexNode(:final int? max, :final RegexNode body) =>
    max == null || _hasUnbounded(body),
};

int _satAdd(int a, int b, int limit) {
  final int sum = a + b;
  return sum > limit ? limit + 1 : sum;
}

int _satMul(int a, int b, int limit) {
  if (a == 0 || b == 0) return 0;
  if (a > limit || b > limit || a > limit ~/ b) {
    return limit + 1;
  }
  return a * b;
}

int _satPow(int base, int exp, int limit) {
  if (base <= 1 || exp <= 0) return 1;
  var result = 1;
  var factor = base;
  var power = exp;
  while (power > 0) {
    if (power.isOdd) {
      result = _satMul(result, factor, limit);
      if (result > limit) return result;
    }
    power ~/= 2;
    if (power > 0) {
      factor = _satMul(factor, factor, limit);
    }
  }
  return result;
}

bool _hasNestedLookahead(RegexNode node, bool insideLookahead) =>
    switch (node) {
      EmptyRegexNode() || CharSetRegexNode() || AnchorRegexNode() => false,
      GroupRegexNode(:final RegexNode body) ||
      RepeatRegexNode(
        :final RegexNode body,
      ) => _hasNestedLookahead(body, insideLookahead),
      LookaheadRegexNode(:final RegexNode body) =>
        insideLookahead || _hasNestedLookahead(body, true),
      ConcatRegexNode(:final List<RegexNode> items) => items.any(
        (item) => _hasNestedLookahead(item, insideLookahead),
      ),
      AltRegexNode(:final List<RegexNode> branches) => branches.any(
        (branch) => _hasNestedLookahead(branch, insideLookahead),
      ),
    };

bool _concatHasLeadingLookahead(List<RegexNode> items) {
  for (final item in items) {
    if (_hasLeadingLookahead(item)) return true;
    if (!isNullable(item)) break;
  }
  return false;
}

bool _hasLeadingLookahead(RegexNode node) => switch (node) {
  EmptyRegexNode() || CharSetRegexNode() || AnchorRegexNode() => false,
  LookaheadRegexNode() => true,
  GroupRegexNode(:final RegexNode body) => _hasLeadingLookahead(body),
  RepeatRegexNode(:final int? max, :final RegexNode body) =>
    max != 0 && _hasLeadingLookahead(body),
  AltRegexNode(:final List<RegexNode> branches) => branches.any(
    _hasLeadingLookahead,
  ),
  ConcatRegexNode(:final List<RegexNode> items) => _concatHasLeadingLookahead(
    items,
  ),
};

bool _concatHasStartAnchor(List<RegexNode> items) {
  for (final item in items) {
    if (item is EmptyRegexNode) continue;
    return _hasStartAnchor(item);
  }
  return false;
}

bool _hasStartAnchor(RegexNode node) => switch (node) {
  AnchorRegexNode(:final AnchorKind anchor) => anchor == AnchorKind.caret,
  EmptyRegexNode() || CharSetRegexNode() || LookaheadRegexNode() => false,
  GroupRegexNode(:final RegexNode body) => _hasStartAnchor(body),
  RepeatRegexNode(:final int min, :final RegexNode body) =>
    min > 0 && _hasStartAnchor(body),
  AltRegexNode(:final List<RegexNode> branches) => branches.every(
    _hasStartAnchor,
  ),
  ConcatRegexNode(:final List<RegexNode> items) => _concatHasStartAnchor(items),
};

enum _EdgeDirection { leading, trailing }

enum _EdgeExtractor { unbounded, leadingLargeBounded, trailingLargeBounded }

/// Per-invocation memoization keyed by AST node identity.
final class _AnalysisCache {
  final Map<RegexNode, bool> _nullable = Map<RegexNode, bool>.identity();
  final Map<RegexNode, List<CodePointRange>> _first =
      Map<RegexNode, List<CodePointRange>>.identity();
  final Map<RegexNode, List<CodePointRange>> _last =
      Map<RegexNode, List<CodePointRange>>.identity();
  final Map<RegexNode, List<CodePointRange>> _chars =
      Map<RegexNode, List<CodePointRange>>.identity();
  final Map<RegexNode, bool> _leadingLookahead =
      Map<RegexNode, bool>.identity();
  final Map<(RegexNode, _EdgeDirection, _EdgeExtractor), List<CodePointRange>>
  _edgeChars =
      <(RegexNode, _EdgeDirection, _EdgeExtractor), List<CodePointRange>>{};

  bool isNullableNode(RegexNode node) =>
      _nullable.putIfAbsent(node, () => _computeNullable(node));

  bool _computeNullable(RegexNode node) => switch (node) {
    EmptyRegexNode() || AnchorRegexNode() || LookaheadRegexNode() => true,
    CharSetRegexNode() => false,
    GroupRegexNode(:final RegexNode body) => isNullableNode(body),
    ConcatRegexNode(:final List<RegexNode> items) => items.every(
      isNullableNode,
    ),
    AltRegexNode(:final List<RegexNode> branches) => branches.any(
      isNullableNode,
    ),
    RepeatRegexNode(:final int min, :final RegexNode body) =>
      min == 0 || isNullableNode(body),
  };

  List<CodePointRange> firstSetOf(RegexNode node) =>
      _first.putIfAbsent(node, () => _computeFirst(node));

  List<CodePointRange> _computeFirst(RegexNode node) => switch (node) {
    EmptyRegexNode() ||
    AnchorRegexNode() ||
    LookaheadRegexNode() => const <CodePointRange>[],
    CharSetRegexNode(:final List<CodePointRange> ranges) => ranges,
    GroupRegexNode(:final RegexNode body) => firstSetOf(body),
    RepeatRegexNode(:final int? max, :final RegexNode body) =>
      max == 0 ? const <CodePointRange>[] : firstSetOf(body),
    AltRegexNode(:final List<RegexNode> branches) =>
      branches.fold<List<CodePointRange>>(
        const <CodePointRange>[],
        (acc, b) => _unionRanges(acc, firstSetOf(b)),
      ),
    ConcatRegexNode(:final List<RegexNode> items) => _computeConcatFirst(items),
  };

  List<CodePointRange> _computeConcatFirst(List<RegexNode> items) {
    var acc = const <CodePointRange>[];
    for (final item in items) {
      acc = _unionRanges(acc, firstSetOf(item));
      if (!isNullableNode(item)) break;
    }
    return acc;
  }

  List<CodePointRange> lastSetOf(RegexNode node) =>
      _last.putIfAbsent(node, () => _computeLast(node));

  List<CodePointRange> _computeLast(RegexNode node) => switch (node) {
    EmptyRegexNode() ||
    AnchorRegexNode() ||
    LookaheadRegexNode() => const <CodePointRange>[],
    CharSetRegexNode(:final List<CodePointRange> ranges) => ranges,
    GroupRegexNode(:final RegexNode body) => lastSetOf(body),
    RepeatRegexNode(:final int? max, :final RegexNode body) =>
      max == 0 ? const <CodePointRange>[] : lastSetOf(body),
    AltRegexNode(:final List<RegexNode> branches) =>
      branches.fold<List<CodePointRange>>(
        const <CodePointRange>[],
        (acc, b) => _unionRanges(acc, lastSetOf(b)),
      ),
    ConcatRegexNode(:final List<RegexNode> items) => _computeConcatLast(items),
  };

  List<CodePointRange> _computeConcatLast(List<RegexNode> items) {
    var acc = const <CodePointRange>[];
    for (int i = items.length - 1; i >= 0; i--) {
      acc = _unionRanges(acc, lastSetOf(items[i]));
      if (!isNullableNode(items[i])) break;
    }
    return acc;
  }

  List<CodePointRange> charsSetOf(RegexNode node) =>
      _chars.putIfAbsent(node, () => _computeChars(node));

  List<CodePointRange> _computeChars(RegexNode node) => switch (node) {
    EmptyRegexNode() ||
    AnchorRegexNode() ||
    LookaheadRegexNode() => const <CodePointRange>[],
    CharSetRegexNode(:final List<CodePointRange> ranges) => ranges,
    GroupRegexNode(:final RegexNode body) => charsSetOf(body),
    RepeatRegexNode(:final int? max, :final RegexNode body) =>
      max == 0 ? const <CodePointRange>[] : charsSetOf(body),
    ConcatRegexNode(:final List<RegexNode> items) =>
      items.fold<List<CodePointRange>>(
        const <CodePointRange>[],
        (acc, item) => _unionRanges(acc, charsSetOf(item)),
      ),
    AltRegexNode(:final List<RegexNode> branches) =>
      branches.fold<List<CodePointRange>>(
        const <CodePointRange>[],
        (acc, branch) => _unionRanges(acc, charsSetOf(branch)),
      ),
  };

  bool hasLeadingLookahead(RegexNode node) =>
      _leadingLookahead.putIfAbsent(node, () => _computeLeadingLookahead(node));

  bool _computeLeadingLookahead(RegexNode node) => switch (node) {
    LookaheadRegexNode() => true,
    EmptyRegexNode() || CharSetRegexNode() || AnchorRegexNode() => false,
    GroupRegexNode(:final RegexNode body) => hasLeadingLookahead(body),
    RepeatRegexNode(:final int? max, :final RegexNode body) =>
      max != 0 && hasLeadingLookahead(body),
    AltRegexNode(:final List<RegexNode> branches) => branches.any(
      hasLeadingLookahead,
    ),
    ConcatRegexNode(:final List<RegexNode> items) =>
      _computeConcatLeadingLookahead(items),
  };

  bool _computeConcatLeadingLookahead(List<RegexNode> items) {
    for (final item in items) {
      if (hasLeadingLookahead(item)) return true;
      if (!isNullableNode(item)) break;
    }
    return false;
  }

  List<CodePointRange>? _extractRepeat(
    _EdgeExtractor extractor,
    int min,
    int? max,
    RegexNode body,
  ) => switch (extractor) {
    _EdgeExtractor.unbounded => max == null ? charsSetOf(body) : null,
    _EdgeExtractor.leadingLargeBounded =>
      max == null
          ? const <CodePointRange>[]
          : (max - min > _maxAdjacentBoundedSpan ? firstSetOf(body) : null),
    _EdgeExtractor.trailingLargeBounded =>
      max == null
          ? const <CodePointRange>[]
          : (max - min > _maxAdjacentBoundedSpan ? lastSetOf(body) : null),
  };

  List<CodePointRange> edgeQuantifiedChars(
    RegexNode node,
    _EdgeDirection direction,
    _EdgeExtractor extractor,
  ) {
    final key = (node, direction, extractor);
    final List<CodePointRange>? cached = _edgeChars[key];
    if (cached != null) return cached;
    final List<CodePointRange> res = _computeEdgeQuantifiedChars(
      node,
      direction,
      extractor,
    );
    _edgeChars[key] = res;
    return res;
  }

  List<CodePointRange> _computeEdgeQuantifiedChars(
    RegexNode node,
    _EdgeDirection direction,
    _EdgeExtractor extractor,
  ) => switch (node) {
    EmptyRegexNode() ||
    CharSetRegexNode() ||
    AnchorRegexNode() ||
    LookaheadRegexNode() => const <CodePointRange>[],
    GroupRegexNode(:final RegexNode body) => edgeQuantifiedChars(
      body,
      direction,
      extractor,
    ),
    RepeatRegexNode(:final int min, :final int? max, :final RegexNode body) =>
      max == 0
          ? const <CodePointRange>[]
          : (_extractRepeat(extractor, min, max, body) ??
                edgeQuantifiedChars(body, direction, extractor)),
    AltRegexNode(:final List<RegexNode> branches) =>
      branches.fold<List<CodePointRange>>(
        const <CodePointRange>[],
        (acc, branch) => _unionRanges(
          acc,
          edgeQuantifiedChars(branch, direction, extractor),
        ),
      ),
    ConcatRegexNode(:final List<RegexNode> items) =>
      _computeConcatEdgeQuantifiedChars(items, direction, extractor),
  };

  List<CodePointRange> _computeConcatEdgeQuantifiedChars(
    List<RegexNode> items,
    _EdgeDirection direction,
    _EdgeExtractor extractor,
  ) {
    var acc = const <CodePointRange>[];
    if (direction == _EdgeDirection.leading) {
      for (final item in items) {
        acc = _unionRanges(
          acc,
          edgeQuantifiedChars(item, direction, extractor),
        );
        if (!isNullableNode(item)) break;
      }
    } else {
      for (int i = items.length - 1; i >= 0; i--) {
        acc = _unionRanges(
          acc,
          edgeQuantifiedChars(items[i], direction, extractor),
        );
        if (!isNullableNode(items[i])) break;
      }
    }
    return acc;
  }
}

bool _isUnsafeRepeat(RepeatRegexNode node, _AnalysisCache cache) {
  final int? max = node.max;
  if (max != null && max <= 1) return false;
  if (_hasUnbounded(node.body)) return true;
  final RegexNode inner = _unwrapSingle(node.body);
  if (!cache.isNullableNode(inner)) return false;
  if (cache.firstSetOf(inner).isNotEmpty) return true;
  return max == null || max > _maxZeroWidthRepeat;
}

bool _hasNestedQuantifier(RegexNode node, _AnalysisCache cache) =>
    switch (node) {
      EmptyRegexNode() || CharSetRegexNode() || AnchorRegexNode() => false,
      GroupRegexNode(:final RegexNode body) ||
      LookaheadRegexNode(
        :final RegexNode body,
      ) => _hasNestedQuantifier(body, cache),
      ConcatRegexNode(:final List<RegexNode> items) => items.any(
        (item) => _hasNestedQuantifier(item, cache),
      ),
      AltRegexNode(:final List<RegexNode> branches) => branches.any(
        (branch) => _hasNestedQuantifier(branch, cache),
      ),
      RepeatRegexNode(:final RegexNode body) =>
        _isUnsafeRepeat(node, cache) || _hasNestedQuantifier(body, cache),
    };

RegexNode _unwrapSingle(RegexNode node) {
  var cur = node;
  while (cur is GroupRegexNode) {
    cur = cur.body;
  }
  return cur;
}

bool _branchesOverlap(List<RegexNode> branches, _AnalysisCache cache) {
  final firstSets = <List<CodePointRange>>[
    for (final b in branches) cache.firstSetOf(_unwrapSingle(b)),
  ];
  for (var i = 0; i < firstSets.length; i++) {
    for (int j = i + 1; j < firstSets.length; j++) {
      if (_rangesIntersect(firstSets[i], firstSets[j])) return true;
    }
  }
  return false;
}

bool _altExceedsBranchBudget(int branchCount, int? repeatMultiplier) {
  if (repeatMultiplier == null) return true;
  return repeatMultiplier > 1 &&
      _satPow(branchCount, repeatMultiplier, _maxBoundedChoices) >
          _maxBoundedChoices;
}

bool _hasOverlappingAlternationInRepeat(
  RegexNode node,
  int? repeatMultiplier,
  _AnalysisCache cache,
) => switch (node) {
  EmptyRegexNode() || CharSetRegexNode() || AnchorRegexNode() => false,
  GroupRegexNode(:final RegexNode body) ||
  LookaheadRegexNode(
    :final RegexNode body,
  ) => _hasOverlappingAlternationInRepeat(body, repeatMultiplier, cache),
  RepeatRegexNode(:final int? max, :final RegexNode body) =>
    max == 0
        ? false
        : _hasOverlappingAlternationInRepeat(
            body,
            (max == null || repeatMultiplier == null)
                ? null
                : _satMul(repeatMultiplier, max, _maxBoundedChoices),
            cache,
          ),
  ConcatRegexNode(:final List<RegexNode> items) => items.any(
    (item) => _hasOverlappingAlternationInRepeat(item, repeatMultiplier, cache),
  ),
  AltRegexNode(:final List<RegexNode> branches) =>
    (_branchesOverlap(branches, cache) &&
            _altExceedsBranchBudget(branches.length, repeatMultiplier)) ||
        branches.any(
          (branch) => _hasOverlappingAlternationInRepeat(
            branch,
            repeatMultiplier,
            cache,
          ),
        ),
};

bool _containsOverlappingAlt(RegexNode node, _AnalysisCache cache) =>
    switch (node) {
      EmptyRegexNode() || CharSetRegexNode() || AnchorRegexNode() => false,
      GroupRegexNode(:final RegexNode body) ||
      LookaheadRegexNode(:final RegexNode body) ||
      RepeatRegexNode(
        :final RegexNode body,
      ) => _containsOverlappingAlt(body, cache),
      ConcatRegexNode(:final List<RegexNode> items) => items.any(
        (item) => _containsOverlappingAlt(item, cache),
      ),
      AltRegexNode(:final List<RegexNode> branches) =>
        _branchesOverlap(branches, cache) ||
            branches.any((branch) => _containsOverlappingAlt(branch, cache)),
    };

final class _WorkEstimate {
  const _WorkEstimate({
    required this.work,
    required this.backtrack,
    required this.boundedChoices,
    required this.ambiguousRepeat,
    required this.singleQuantifierOverflow,
    required this.unitSteps,
  });

  /// Worst-case steps spent evaluating `node` once from a starting position.
  final int work;

  /// Distinct ending positions / retries `node` can feed into what follows it.
  final int backtrack;

  /// Bounded-only backtracking choice factor, saturated at
  /// `_maxBoundedChoices + 1`.
  final int boundedChoices;

  /// Whether a repeating quantifier amplifies backtracking choices in its body
  /// beyond the safe budget (e.g. `(a{1,2})+` or `(a{1,2}){30}`).
  final bool ambiguousRepeat;

  /// Rejection reason when a single repeating quantifier's own choice or span
  /// budget overflows (e.g. `^(?:a|ab){11,12}a$`).
  final RegexRejection? singleQuantifierOverflow;

  /// Exact step count for deterministic unit subexpressions (literals, anchors,
  /// empties, and deterministic groups/concats/disjoint alternations of them),
  /// or `null` otherwise.
  final int? unitSteps;
}

const _WorkEstimate _unitEstimate = _WorkEstimate(
  work: 1,
  backtrack: 1,
  boundedChoices: 1,
  ambiguousRepeat: false,
  singleQuantifierOverflow: null,
  unitSteps: 1,
);

const _WorkEstimate _zeroRepeatEstimate = _WorkEstimate(
  work: 1,
  backtrack: 1,
  boundedChoices: 1,
  ambiguousRepeat: false,
  singleQuantifierOverflow: null,
  unitSteps: 0,
);

RegexRejection? _firstOverflow(List<_WorkEstimate> estimates) {
  for (final est in estimates) {
    if (est.singleQuantifierOverflow != null) {
      return est.singleQuantifierOverflow;
    }
  }
  return null;
}

_WorkEstimate _analyzeAltAmbiguous(
  List<_WorkEstimate> estimates,
  bool ambiguousRepeat,
  RegexRejection? singleOverflow,
) {
  var work = 0;
  var backtrack = 0;
  var boundedChoices = 0;
  for (final est in estimates) {
    work = _satAdd(work, est.work, _maxBacktrackWork);
    backtrack = _satAdd(backtrack, est.backtrack, _maxBacktrackWork);
    boundedChoices = _satAdd(
      boundedChoices,
      est.boundedChoices,
      _maxBoundedChoices,
    );
  }
  return _WorkEstimate(
    work: work,
    backtrack: backtrack,
    boundedChoices: boundedChoices,
    ambiguousRepeat: ambiguousRepeat,
    singleQuantifierOverflow: singleOverflow,
    unitSteps: null,
  );
}

_WorkEstimate _analyzeAltDisjoint(
  List<_WorkEstimate> estimates,
  bool ambiguousRepeat,
  RegexRejection? singleOverflow,
) {
  var work = 1;
  var backtrack = 1;
  var boundedChoices = 1;
  var allUnit = true;
  var totalUnitSteps = 0;
  for (final est in estimates) {
    if (est.work > work) work = est.work;
    if (est.backtrack > backtrack) backtrack = est.backtrack;
    if (est.boundedChoices > boundedChoices) {
      boundedChoices = est.boundedChoices;
    }
    final int? steps = est.unitSteps;
    if (steps == null) {
      allUnit = false;
    } else {
      totalUnitSteps += steps;
    }
  }
  final int unitWork = _unitRunWork(totalUnitSteps, 1);
  return _WorkEstimate(
    work: unitWork > work ? unitWork : work,
    backtrack: backtrack,
    boundedChoices: boundedChoices,
    ambiguousRepeat: ambiguousRepeat,
    singleQuantifierOverflow: singleOverflow,
    unitSteps: allUnit ? totalUnitSteps : null,
  );
}

_WorkEstimate _analyzeAltWork(
  AltRegexNode node,
  List<CodePointRange> follow,
  bool followHasLookahead,
  _AnalysisCache cache,
) {
  final estimates = <_WorkEstimate>[
    for (final b in node.branches)
      _analyzeWork(b, follow, followHasLookahead, cache),
  ];
  var nullableCount = 0;
  for (final RegexNode b in node.branches) {
    if (cache.isNullableNode(b)) nullableCount++;
  }
  final bool ambiguousRepeat = estimates.any((e) => e.ambiguousRepeat);
  final RegexRejection? singleOverflow = _firstOverflow(estimates);
  final bool ambiguous =
      _branchesOverlap(node.branches, cache) ||
      nullableCount > 1 ||
      (nullableCount > 0 &&
          (_rangesIntersect(cache.firstSetOf(node), follow) ||
              followHasLookahead));
  if (ambiguous) {
    return _analyzeAltAmbiguous(estimates, ambiguousRepeat, singleOverflow);
  }
  return _analyzeAltDisjoint(estimates, ambiguousRepeat, singleOverflow);
}

({List<List<CodePointRange>> follows, List<bool> lookaheads})
_computeConcatFollows(
  List<RegexNode> items,
  List<CodePointRange> follow,
  bool followHasLookahead,
  _AnalysisCache cache,
) {
  final int len = items.length;
  final itemFollows = List<List<CodePointRange>>.filled(
    len,
    const <CodePointRange>[],
  );
  final itemLookaheads = List<bool>.filled(len, false);
  var suffixFirst = const <CodePointRange>[];
  var suffixNullable = true;
  var suffixHasLookahead = false;
  for (int i = len - 1; i >= 0; i--) {
    final RegexNode item = items[i];
    itemFollows[i] = suffixNullable
        ? _unionRanges(suffixFirst, follow)
        : suffixFirst;
    itemLookaheads[i] =
        suffixHasLookahead || (suffixNullable && followHasLookahead);
    final bool itemLook = cache.hasLeadingLookahead(item);
    if (cache.isNullableNode(item)) {
      suffixFirst = _unionRanges(cache.firstSetOf(item), suffixFirst);
      suffixHasLookahead = itemLook || suffixHasLookahead;
    } else {
      suffixFirst = cache.firstSetOf(item);
      suffixNullable = false;
      suffixHasLookahead = itemLook;
    }
  }
  return (follows: itemFollows, lookaheads: itemLookaheads);
}

int _unitRunWork(int unitRunLen, int prefixBacktrack) {
  if (unitRunLen == 0) return 0;
  final int chunks = unitRunLen ~/ _unitLiteralRunChunk;
  return chunks > 0 ? _satMul(prefixBacktrack, chunks, _maxBacktrackWork) : 1;
}

_WorkEstimate _analyzeConcatWork(
  ConcatRegexNode node,
  List<CodePointRange> follow,
  bool followHasLookahead,
  _AnalysisCache cache,
) {
  final (:List<List<CodePointRange>> follows, :List<bool> lookaheads) =
      _computeConcatFollows(node.items, follow, followHasLookahead, cache);
  var totalWork = 0;
  var prefixBacktrack = 1;
  var boundedChoices = 1;
  var ambiguousRepeat = false;
  RegexRejection? singleOverflow;
  var unitRunLen = 0;
  var allUnit = true;
  var totalUnitSteps = 0;
  for (var i = 0; i < node.items.length; i++) {
    final _WorkEstimate est = _analyzeWork(
      node.items[i],
      follows[i],
      lookaheads[i],
      cache,
    );
    if (est.unitSteps != null) {
      unitRunLen += est.unitSteps!;
      totalUnitSteps += est.unitSteps!;
      continue;
    }
    allUnit = false;
    totalWork = _satAdd(
      totalWork,
      _unitRunWork(unitRunLen, prefixBacktrack),
      _maxBacktrackWork,
    );
    unitRunLen = 0;
    totalWork = _satAdd(
      totalWork,
      _satMul(prefixBacktrack, est.work, _maxBacktrackWork),
      _maxBacktrackWork,
    );
    prefixBacktrack = _satMul(
      prefixBacktrack,
      est.backtrack,
      _maxBacktrackWork,
    );
    boundedChoices = _satMul(
      boundedChoices,
      est.boundedChoices,
      _maxBoundedChoices,
    );
    if (est.ambiguousRepeat) ambiguousRepeat = true;
    singleOverflow ??= est.singleQuantifierOverflow;
  }
  totalWork = _satAdd(
    totalWork,
    _unitRunWork(unitRunLen, prefixBacktrack),
    _maxBacktrackWork,
  );
  return _WorkEstimate(
    work: totalWork > 1 ? totalWork : 1,
    backtrack: prefixBacktrack,
    boundedChoices: boundedChoices,
    ambiguousRepeat: ambiguousRepeat,
    singleQuantifierOverflow: singleOverflow,
    unitSteps: allUnit ? totalUnitSteps : null,
  );
}

_WorkEstimate _analyzeUnboundedRepeatWork(
  _WorkEstimate childEst,
  bool canBacktrackToSuffix,
) {
  const int n = maxRegexValueCodePoints;
  if (childEst.backtrack > 1 || childEst.boundedChoices > 1) {
    return _WorkEstimate(
      work: _maxBacktrackWork + 1,
      backtrack: _maxBacktrackWork + 1,
      boundedChoices: _maxBoundedChoices + 1,
      ambiguousRepeat: true,
      singleQuantifierOverflow: childEst.singleQuantifierOverflow,
      unitSteps: null,
    );
  }
  return _WorkEstimate(
    work: _satMul(n, childEst.work, _maxBacktrackWork),
    backtrack: canBacktrackToSuffix ? n : 1,
    boundedChoices: canBacktrackToSuffix ? _unboundedBoundedChoiceFactor : 1,
    ambiguousRepeat: childEst.ambiguousRepeat,
    singleQuantifierOverflow: childEst.singleQuantifierOverflow,
    unitSteps: null,
  );
}

_WorkEstimate _analyzeBoundedRepeatWork(
  RepeatRegexNode node,
  int maxCount,
  _WorkEstimate childEst,
  bool canBacktrackToSuffix,
  _AnalysisCache cache,
) {
  const int n = maxRegexValueCodePoints;
  final bool repeatsMultiple = maxCount > 1;
  final int bodyBacktrack = _satPow(
    childEst.backtrack,
    maxCount,
    _maxBacktrackWork,
  );
  final int bodyBounded = _satPow(
    childEst.boundedChoices,
    maxCount,
    _maxBoundedChoices,
  );
  final int bodyWork = childEst.backtrack > 1
      ? _satMul(bodyBacktrack, childEst.work, _maxBacktrackWork)
      : _satMul(maxCount < n ? maxCount : n, childEst.work, _maxBacktrackWork);
  final int rawSpan = node.min < maxCount ? maxCount - node.min + 1 : 1;
  final span = rawSpan < n ? rawSpan : n;
  final quantBacktrack = canBacktrackToSuffix ? span : 1;
  final int backtrack = _satMul(
    bodyBacktrack,
    quantBacktrack,
    _maxBacktrackWork,
  );
  final int boundedChoices = _satMul(
    bodyBounded,
    quantBacktrack,
    _maxBoundedChoices,
  );
  final selfWork = bodyWork > backtrack ? bodyWork : backtrack;
  final bool selfAmbiguous =
      repeatsMultiple &&
      (bodyBounded > _maxBoundedChoices || bodyBacktrack > _maxBacktrackWork);
  RegexRejection? singleOverflow = childEst.singleQuantifierOverflow;
  if (singleOverflow == null &&
      repeatsMultiple &&
      childEst.boundedChoices <= _maxBoundedChoices &&
      childEst.work <= _maxBacktrackWork &&
      (boundedChoices > _maxBoundedChoices || selfWork > _maxBacktrackWork)) {
    singleOverflow = _containsOverlappingAlt(node.body, cache)
        ? RegexRejection.overlappingAlternation
        : RegexRejection.nestedQuantifier;
  }
  return _WorkEstimate(
    work: selfWork,
    backtrack: backtrack,
    boundedChoices: boundedChoices,
    ambiguousRepeat: childEst.ambiguousRepeat || selfAmbiguous,
    singleQuantifierOverflow: singleOverflow,
    unitSteps: (node.min == 1 && maxCount == 1) ? childEst.unitSteps : null,
  );
}

_WorkEstimate _analyzeRepeatWork(
  RepeatRegexNode node,
  List<CodePointRange> follow,
  bool followHasLookahead,
  _AnalysisCache cache,
) {
  final int? maxCount = node.max;
  if (maxCount == 0) return _zeroRepeatEstimate;
  final bool repeatsMultiple = maxCount == null || maxCount > 1;
  final List<CodePointRange> childFollow = repeatsMultiple
      ? _unionRanges(cache.firstSetOf(node.body), follow)
      : follow;
  final bool childFollowHasLookahead =
      (repeatsMultiple && cache.hasLeadingLookahead(node.body)) ||
      followHasLookahead;
  final _WorkEstimate childEst = _analyzeWork(
    node.body,
    childFollow,
    childFollowHasLookahead,
    cache,
  );
  final bool canBacktrackToSuffix =
      _rangesIntersect(cache.charsSetOf(node.body), follow) ||
      followHasLookahead;
  if (maxCount == null) {
    return _analyzeUnboundedRepeatWork(childEst, canBacktrackToSuffix);
  }
  return _analyzeBoundedRepeatWork(
    node,
    maxCount,
    childEst,
    canBacktrackToSuffix,
    cache,
  );
}

_WorkEstimate _analyzeWork(
  RegexNode node,
  List<CodePointRange> follow,
  bool followHasLookahead,
  _AnalysisCache cache,
) => switch (node) {
  EmptyRegexNode() || AnchorRegexNode() || CharSetRegexNode() => _unitEstimate,
  GroupRegexNode(:final RegexNode body) => _analyzeWork(
    body,
    follow,
    followHasLookahead,
    cache,
  ),
  LookaheadRegexNode(:final RegexNode body) => () {
    final _WorkEstimate inner = _analyzeWork(
      body,
      const <CodePointRange>[],
      false,
      cache,
    );
    return _WorkEstimate(
      work: inner.work,
      backtrack: 1,
      boundedChoices: inner.boundedChoices > _maxBoundedChoices
          ? _maxBoundedChoices + 1
          : 1,
      ambiguousRepeat: inner.ambiguousRepeat,
      singleQuantifierOverflow: inner.singleQuantifierOverflow,
      unitSteps: null,
    );
  }(),
  AltRegexNode() => _analyzeAltWork(node, follow, followHasLookahead, cache),
  ConcatRegexNode() => _analyzeConcatWork(
    node,
    follow,
    followHasLookahead,
    cache,
  ),
  RepeatRegexNode() => _analyzeRepeatWork(
    node,
    follow,
    followHasLookahead,
    cache,
  ),
};

bool _itemOverlapsTrailing(
  List<CodePointRange> xTrailUnbounded,
  List<CodePointRange> xTrailLargeBounded,
  RegexNode item,
  _AnalysisCache cache,
) {
  final List<CodePointRange> yLeadUnbounded = cache.edgeQuantifiedChars(
    item,
    _EdgeDirection.leading,
    _EdgeExtractor.unbounded,
  );
  if (xTrailUnbounded.isNotEmpty) {
    if (yLeadUnbounded.isNotEmpty &&
        _rangesIntersect(xTrailUnbounded, yLeadUnbounded)) {
      return true;
    }
    final List<CodePointRange> yLeadLargeBounded = cache.edgeQuantifiedChars(
      item,
      _EdgeDirection.leading,
      _EdgeExtractor.leadingLargeBounded,
    );
    if (yLeadLargeBounded.isNotEmpty &&
        _rangesIntersect(xTrailUnbounded, yLeadLargeBounded)) {
      return true;
    }
  }
  return xTrailLargeBounded.isNotEmpty &&
      yLeadUnbounded.isNotEmpty &&
      _rangesIntersect(xTrailLargeBounded, yLeadUnbounded);
}

bool _tailHasAdjacentOverlap(
  List<CodePointRange> xTrailUnbounded,
  List<CodePointRange> xTrailLargeBounded,
  List<RegexNode> items,
  int startIndex,
  _AnalysisCache cache,
) {
  for (var j = startIndex; j < items.length; j++) {
    if (_itemOverlapsTrailing(
      xTrailUnbounded,
      xTrailLargeBounded,
      items[j],
      cache,
    )) {
      return true;
    }
    if (!cache.isNullableNode(items[j])) break;
  }
  return false;
}

bool _concatHasAdjacentOverlap(List<RegexNode> items, _AnalysisCache cache) {
  for (var i = 0; i < items.length; i++) {
    final List<CodePointRange> xTrailUnbounded = cache.edgeQuantifiedChars(
      items[i],
      _EdgeDirection.trailing,
      _EdgeExtractor.unbounded,
    );
    final List<CodePointRange> xTrailLargeBounded = cache.edgeQuantifiedChars(
      items[i],
      _EdgeDirection.trailing,
      _EdgeExtractor.trailingLargeBounded,
    );
    if (xTrailUnbounded.isEmpty && xTrailLargeBounded.isEmpty) continue;
    if (_tailHasAdjacentOverlap(
      xTrailUnbounded,
      xTrailLargeBounded,
      items,
      i + 1,
      cache,
    )) {
      return true;
    }
  }
  return false;
}

bool _hasAdjacentOverlap(RegexNode node, _AnalysisCache cache) =>
    switch (node) {
      EmptyRegexNode() || CharSetRegexNode() || AnchorRegexNode() => false,
      GroupRegexNode(:final RegexNode body) ||
      LookaheadRegexNode(:final RegexNode body) ||
      RepeatRegexNode(
        :final RegexNode body,
      ) => _hasAdjacentOverlap(body, cache),
      AltRegexNode(:final List<RegexNode> branches) => branches.any(
        (branch) => _hasAdjacentOverlap(branch, cache),
      ),
      ConcatRegexNode(:final List<RegexNode> items) =>
        _concatHasAdjacentOverlap(items, cache) ||
            items.any((item) => _hasAdjacentOverlap(item, cache)),
    };

bool _hasAnyQuantifier(RegexNode node) => switch (node) {
  EmptyRegexNode() || CharSetRegexNode() || AnchorRegexNode() => false,
  GroupRegexNode(:final RegexNode body) ||
  LookaheadRegexNode(:final RegexNode body) => _hasAnyQuantifier(body),
  RepeatRegexNode(:final int min, :final int? max, :final RegexNode body) =>
    max == 0
        ? false
        : ((min == 1 && max == 1) ? _hasAnyQuantifier(body) : true),
  ConcatRegexNode(:final List<RegexNode> items) => items.any(_hasAnyQuantifier),
  AltRegexNode(:final List<RegexNode> branches) => branches.any(
    _hasAnyQuantifier,
  ),
};

({int count, RepeatRegexNode? repeat}) _countConcatRepeats(
  List<RegexNode> items,
) {
  var total = 0;
  RepeatRegexNode? found;
  for (final item in items) {
    final (:int count, :RepeatRegexNode? repeat) = _countTopLevelRepeats(item);
    total += count;
    if (total > 1) return (count: 2, repeat: null);
    if (repeat != null) found = repeat;
  }
  return (count: total, repeat: found);
}

({int count, RepeatRegexNode? repeat}) _countAltRepeats(
  List<RegexNode> branches,
) {
  var maxCount = 0;
  RepeatRegexNode? candidate;
  for (final branch in branches) {
    final (:int count, :RepeatRegexNode? repeat) = _countTopLevelRepeats(
      branch,
    );
    if (count > maxCount) {
      maxCount = count;
      candidate = repeat;
    }
  }
  return (
    count: maxCount > 2 ? 2 : maxCount,
    repeat: maxCount == 1 ? candidate : null,
  );
}

({int count, RepeatRegexNode? repeat}) _countTopLevelRepeats(
  RegexNode node,
) => switch (node) {
  EmptyRegexNode() ||
  CharSetRegexNode() ||
  AnchorRegexNode() => (count: 0, repeat: null),
  GroupRegexNode(:final RegexNode body) ||
  LookaheadRegexNode(:final RegexNode body) => _countTopLevelRepeats(body),
  RepeatRegexNode(:final int min, :final int? max, :final RegexNode body) =>
    max == 0
        ? (count: 0, repeat: null)
        : ((min == 1 && max == 1)
              ? _countTopLevelRepeats(body)
              : (count: 1, repeat: node)),
  ConcatRegexNode(:final List<RegexNode> items) => _countConcatRepeats(items),
  AltRegexNode(:final List<RegexNode> branches) => _countAltRepeats(branches),
};

RegexRejection? _singleQuantifierBudgetReason(
  RegexNode node,
  _AnalysisCache cache,
) {
  final (:int count, :RepeatRegexNode? repeat) = _countTopLevelRepeats(node);
  if (count != 1 || repeat == null) return null;
  if (_containsOverlappingAlt(repeat.body, cache)) {
    return RegexRejection.overlappingAlternation;
  }
  if (_hasAnyQuantifier(repeat.body)) {
    return RegexRejection.nestedQuantifier;
  }
  return null;
}

/// Checks the static safety rules against [pattern] and its parsed [tree].
///
/// Returns `null` when the pattern is safe, or the [RegexRejection] reason
/// token when rejected.
RegexRejection? checkRegexSafety(String pattern, RegexNode tree) {
  if (countCodePoints(pattern) > maxRegexPatternCodePoints) {
    return RegexRejection.patternTooLong;
  }
  if (_hasNestedLookahead(tree, false)) {
    return RegexRejection.unsupportedSyntax;
  }
  final cache = _AnalysisCache();
  if (_hasNestedQuantifier(tree, cache)) {
    return RegexRejection.nestedQuantifier;
  }
  if (_hasOverlappingAlternationInRepeat(tree, 1, cache)) {
    return RegexRejection.overlappingAlternation;
  }
  final _WorkEstimate rootEst = _analyzeWork(
    tree,
    const <CodePointRange>[],
    false,
    cache,
  );
  if (rootEst.ambiguousRepeat) {
    return RegexRejection.nestedQuantifier;
  }
  if (rootEst.singleQuantifierOverflow != null) {
    return rootEst.singleQuantifierOverflow;
  }
  if (_hasAdjacentOverlap(tree, cache)) {
    return RegexRejection.adjacentOverlap;
  }
  final int startFactor = _hasStartAnchor(tree) ? 1 : maxRegexValueCodePoints;
  final int totalWork = _satMul(startFactor, rootEst.work, _maxBacktrackWork);
  if (rootEst.boundedChoices > _maxBoundedChoices ||
      totalWork > _maxBacktrackWork) {
    return _singleQuantifierBudgetReason(tree, cache) ??
        RegexRejection.adjacentOverlap;
  }
  return null;
}

/// Validates [pattern] against both the portable grammar and the static safety
/// guard.
RegexAnalysisResult analyzeRegex(String pattern) {
  if (countCodePoints(pattern) > maxRegexPatternCodePoints) {
    return RegexAnalysisResult.rejected(
      RegexRejection.patternTooLong,
      'Pattern length (${countCodePoints(pattern)} code points) exceeds '
      'maximum of $maxRegexPatternCodePoints',
    );
  }
  final RegexNode ast;
  try {
    ast = parseRegexSubset(pattern);
  } on RegexSyntaxError catch (err) {
    return RegexAnalysisResult.rejected(
      RegexRejection.unsupportedSyntax,
      err.message,
    );
  }
  final RegexRejection? rejection = checkRegexSafety(pattern, ast);
  if (rejection != null) {
    return RegexAnalysisResult.rejected(rejection);
  }
  return RegexAnalysisResult.ok(ast);
}

// ---------------------------------------------------------------------------
// Guarded compiler + LRU cache
// ---------------------------------------------------------------------------

final LinkedHashMap<String, RegExp> _compiledRegexCache =
    LinkedHashMap<String, RegExp>();

/// Validates [pattern] against the A2UI portable regex subset and static
/// safety guard, then compiles it as a Unicode-mode [RegExp].
///
/// Successful compilations are cached in a 256-entry LRU cache. Throws
/// [A2uiExpressionError] whose message includes the rejection reason token if
/// the pattern is rejected.
RegExp compileGuarded(String pattern) {
  final RegExp? cached = _compiledRegexCache.remove(pattern);
  if (cached != null) {
    _compiledRegexCache[pattern] = cached;
    return cached;
  }

  final RegexAnalysisResult res = analyzeRegex(pattern);
  if (!res.ok) {
    final String token = res.reason!.wireValue;
    final detail = res.detail != null ? ': ${res.detail}' : '';
    throw A2uiExpressionError(
      'Invalid or unsafe regex pattern [$token]$detail',
      expression: 'regex',
      details: res.detail ?? token,
    );
  }

  final RegExp re;
  try {
    re = RegExp(pattern, unicode: true);
  } on FormatException catch (e) {
    throw A2uiExpressionError(
      'Invalid or unsafe regex pattern [UNSUPPORTED_SYNTAX]: ${e.message}',
      expression: 'regex',
      details: e.message,
    );
  }

  if (_compiledRegexCache.length >= _compiledRegexCacheLimit) {
    _compiledRegexCache.remove(_compiledRegexCache.keys.first);
  }
  _compiledRegexCache[pattern] = re;
  return re;
}

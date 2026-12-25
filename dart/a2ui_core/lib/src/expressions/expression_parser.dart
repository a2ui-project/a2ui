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

import 'dart:math' as math;

import '../primitives/errors.dart';
import '../primitives/uax31.dart';

/// An optional sign, a mantissa, and an optional exponent (`e` or `E`, an
/// optional sign, digits).
///
/// The mantissa is either digits with an optional decimal point and further
/// digits (`5`, `5.`, `5.25`), or a decimal point followed by digits (`.5`).
/// Every client implementation accepts a trailing point (`1.`) and none
/// accepts a second point (`1.2.3`), so the grammar is written to keep that.
///
/// Every engine checks the same pattern: `NUMBER_LITERAL` in TypeScript,
/// `_NUMBER_LITERAL` in Python, and `ExpressionParser.numberLiteralPattern` in
/// Swift.
final RegExp _numberLiteral = RegExp(
  r'^[+-]?(?:[0-9]+\.?[0-9]*|\.[0-9]+)(?:[eE][+-]?[0-9]+)?$',
);

/// A parser for A2UI expressions, supporting string interpolation
/// and function calls.
class ExpressionParser {
  /// The maximum nesting depth allowed in a single expression.
  ///
  /// Nesting comes from two sources: interpolations inside an interpolation
  /// (`${${...}}`) and function-call arguments that are themselves expressions
  /// (`f(a: g(b: ...))`). Both are counted, so the limit bounds the recursion
  /// this parser can be driven into by an agent-supplied template.
  static const int maxDepth = 100;

  /// The maximum allowed length for expression template strings.
  static const int maxTemplateLength = 10000;

  /// The maximum allowed number of parts in an expression template.
  static const int maxTemplateParts = 1000;

  /// Parses an input string into a list of components (literals or
  /// [Map] representations of expressions).
  List<Object?> parse(String input, [int depth = 0]) {
    if (depth > maxDepth) {
      throw A2uiExpressionError('Max recursion depth reached in parse');
    }
    if (input.length > maxTemplateLength) {
      throw A2uiExpressionError(
        'Expression template length (${input.length}) exceeds maximum limit '
        '($maxTemplateLength)',
      );
    }
    if (!input.contains('\${')) {
      return [input];
    }

    final parts = <Object?>[];
    final scanner = _Scanner(input);

    while (!scanner.isAtEnd) {
      if (parts.length >= maxTemplateParts) {
        throw A2uiExpressionError(
          'Expression parts count exceeds maximum limit ($maxTemplateParts)',
        );
      }
      if (scanner.matches('\${')) {
        scanner.advance(2);
        final String content = _extractInterpolationContent(scanner);
        final Object? parsed = parseExpression(content, depth + 1);
        if (parsed != null) {
          parts.add(parsed);
        }
      } else if (scanner.matches('\\\${')) {
        scanner.advance(1); // skip \
        final int start = scanner.pos;
        scanner.advance(2); // skip ${
        final String literal = scanner.substring(start, scanner.pos);
        if (parts.isNotEmpty && parts.last is String) {
          parts[parts.length - 1] = (parts.last as String) + literal;
        } else {
          parts.add(literal);
        }
      } else {
        final int start = scanner.pos;
        while (!scanner.isAtEnd) {
          if (scanner.matches('\${') || scanner.matches('\\\${')) {
            break;
          }
          scanner.advance();
        }
        final String literal = scanner.substring(start, scanner.pos);
        if (parts.isNotEmpty && parts.last is String) {
          parts[parts.length - 1] = (parts.last as String) + literal;
        } else {
          parts.add(literal);
        }
      }
    }
    return parts.where((p) => p != null && p != '').toList();
  }

  String _extractInterpolationContent(_Scanner scanner) {
    final int start = scanner.pos;
    var braceBalance = 1;

    while (!scanner.isAtEnd && braceBalance > 0) {
      final String char = scanner.advance();
      if (char == '{') {
        braceBalance++;
      } else if (char == '}') {
        braceBalance--;
      } else if (char == "'" || char == '"') {
        final quote = char;
        var closed = false;
        while (!scanner.isAtEnd) {
          final String c = scanner.advance();
          if (c == '\\') {
            if (scanner.isAtEnd) {
              throw A2uiExpressionError(
                'Unclosed string literal in unclosed interpolation: '
                'trailing backslash before end of input',
              );
            }
            scanner.advance();
          } else if (c == quote) {
            closed = true;
            break;
          }
        }
        if (!closed) {
          throw A2uiExpressionError(
            'Unclosed string literal in unclosed interpolation: '
            'missing $quote',
          );
        }
      }
    }

    if (braceBalance > 0) {
      throw A2uiExpressionError("Unclosed interpolation: missing '}'");
    }

    return scanner.input.substring(start, scanner.pos - 1);
  }

  /// Parses a single expression string into its DynamicValue representation.
  Object? parseExpression(String expr, [int depth = 0]) {
    final String trimmed = expr.trim();
    if (trimmed.isEmpty) return '';

    final scanner = _Scanner(trimmed);
    final Object? result = _parseExpressionInternal(scanner, depth);
    scanner.skipWhitespace();
    if (!scanner.isAtEnd) {
      throw A2uiExpressionError(
        'Unexpected characters at end of expression: '
        "'${scanner.input.substring(scanner.pos)}'",
      );
    }
    return result;
  }

  Object? _parseExpressionInternal(_Scanner scanner, int depth) {
    if (depth > maxDepth) {
      throw A2uiExpressionError('Max recursion depth reached in parse');
    }
    scanner.skipWhitespace();
    if (scanner.isAtEnd) return '';

    // Nested interpolation
    if (scanner.matches('\${')) {
      scanner.advance(2);
      final String content = _extractInterpolationContent(scanner);
      return parseExpression(content, depth + 1);
    }

    // Literals
    if (scanner.peek() == "'" || scanner.peek() == '"') {
      return _parseStringLiteral(scanner);
    }
    if (_isNumberStart(scanner)) {
      return _parseNumberLiteral(scanner);
    }
    if (scanner.matchesKeyword('true')) return true;
    if (scanner.matchesKeyword('false')) return false;
    if (scanner.matchesKeyword('null')) return null;

    // Identifiers (Function calls or Path starts)
    final String token = _scanPathOrIdentifier(scanner);
    scanner.skipWhitespace();

    if (scanner.peek() == '(') {
      return _parseFunctionCall(token, scanner, depth);
    } else {
      if (token.startsWith('@')) {
        throw A2uiExpressionError("Expected '(' after function name '$token'");
      }
      if (token.isEmpty) return '';
      return {'path': token};
    }
  }

  String _scanPathOrIdentifier(_Scanner scanner) {
    final int start = scanner.pos;
    if (scanner.peek() == '@') {
      final String next = scanner.peek(1);
      if (!_isAlpha(next) && next != '_') {
        throw A2uiExpressionError(
          "Invalid identifier starting with '@' in expression",
        );
      }
      scanner.advance();
      while (!scanner.isAtEnd) {
        final String c = scanner.peek();
        if (_isAlnum(c) || c == '_') {
          scanner.advance();
        } else {
          break;
        }
      }
      return scanner.input.substring(start, scanner.pos);
    }

    while (!scanner.isAtEnd) {
      final String c = scanner.peek();
      if (_isIdContinue(c) || c == '/' || c == '.' || c == '-') {
        scanner.advance();
      } else if (c == '~') {
        final String next = scanner.peek(1);
        if (next != '0' && next != '1') {
          throw A2uiExpressionError(
            "Invalid escape sequence '~${next.isEmpty ? '' : next}' in path: "
            "expected '~0' or '~1'",
          );
        }
        scanner.advance(2);
      } else {
        break;
      }
    }
    return scanner.input.substring(start, scanner.pos);
  }

  Object? _parseFunctionCall(String funcName, _Scanner scanner, int depth) {
    if (funcName.isNotEmpty &&
        !funcName.startsWith('@') &&
        !isValidUax31Identifier(funcName)) {
      throw A2uiExpressionError("Invalid function name '$funcName'");
    }
    scanner.match('(');
    scanner.skipWhitespace();

    final args = <String, dynamic>{};

    while (!scanner.isAtEnd && scanner.peek() != ')') {
      final String argName = _scanIdentifier(scanner);
      scanner.skipWhitespace();
      if (!scanner.match(':')) {
        throw A2uiExpressionError(
          "Expected ':' after argument name '$argName' in function '$funcName'",
        );
      }
      if (argName.isEmpty) {
        throw A2uiExpressionError(
          "Expected argument name before ':' in function '$funcName'",
        );
      }
      scanner.skipWhitespace();

      args[argName] = _parseExpressionInternal(scanner, depth + 1);

      scanner.skipWhitespace();
      if (scanner.peek() == ',') {
        scanner.advance();
        scanner.skipWhitespace();
      }
    }

    if (!scanner.match(')')) {
      throw A2uiExpressionError(
        "Expected ')' after function arguments for '$funcName'",
      );
    }

    return {'call': funcName, 'args': args, 'returnType': 'any'};
  }

  String _scanIdentifier(_Scanner scanner) {
    if (scanner.isAtEnd || !isValidUax31Identifier(scanner.peek())) {
      return '';
    }
    final int start = scanner.pos;
    scanner.advance();
    while (!scanner.isAtEnd && _isIdContinue(scanner.peek())) {
      scanner.advance();
    }
    return scanner.input.substring(start, scanner.pos);
  }

  String _parseStringLiteral(_Scanner scanner) {
    final String quote = scanner.advance();
    final result = StringBuffer();
    while (!scanner.isAtEnd) {
      final String c = scanner.advance();
      if (c == '\\') {
        if (scanner.isAtEnd) {
          throw A2uiExpressionError(
            'Unclosed string literal: trailing backslash before end of input',
          );
        }
        final String next = scanner.advance();
        if (next == 'n') {
          result.write('\n');
        } else if (next == 't') {
          result.write('\t');
        } else if (next == 'r') {
          result.write('\r');
        } else {
          result.write(next);
        }
      } else if (c == quote) {
        return result.toString();
      } else {
        result.write(c);
      }
    }
    throw A2uiExpressionError('Unclosed string literal: missing $quote');
  }

  /// Whether the scanner is at the start of a number literal: a digit, a `.`
  /// followed by a digit, or a `-` or `+` sign followed by either of those.
  ///
  /// The grammar has no arithmetic operators, so a sign here can only belong
  /// to a literal. A `-` or `.` inside a path such as `a-1` or `a.5` never
  /// reaches this check, because the path scanner consumes it as part of the
  /// token.
  bool _isNumberStart(_Scanner scanner) {
    final String first = scanner.peek();
    final offset = first == '-' || first == '+' ? 1 : 0;
    if (_isDigit(scanner.peek(offset))) return true;
    return scanner.peek(offset) == '.' && _isDigit(scanner.peek(offset + 1));
  }

  num _parseNumberLiteral(_Scanner scanner) {
    final int start = scanner.pos;
    if (scanner.peek() == '-' || scanner.peek() == '+') {
      scanner.advance();
    }
    // Consume every dot, so `_numberLiteral` reports `1.2.3` as an invalid
    // number literal rather than leaving `.3` as trailing characters.
    while (_isDigit(scanner.peek()) || scanner.peek() == '.') {
      scanner.advance();
    }
    _skipExponent(scanner);
    final String text = scanner.input.substring(start, scanner.pos);
    // The grammar is spelled out here rather than delegated to the platform's
    // number parser, so that every implementation accepts the same literals.
    if (!_numberLiteral.hasMatch(text)) {
      throw A2uiExpressionError("Invalid number literal: '$text'");
    }
    final num value = num.parse(text);
    if (!value.isFinite) {
      throw A2uiExpressionError("Number literal is out of range: '$text'");
    }
    return value;
  }

  /// Consumes an exponent suffix (`e` or `E`, an optional sign, then digits)
  /// if one is present.
  ///
  /// A malformed exponent such as `1e` or `1e+` is still consumed, so that
  /// [_parseNumberLiteral] reports it as an invalid literal instead of leaving
  /// trailing characters behind.
  void _skipExponent(_Scanner scanner) {
    if (scanner.peek() != 'e' && scanner.peek() != 'E') return;
    scanner.advance();
    if (scanner.peek() == '+' || scanner.peek() == '-') {
      scanner.advance();
    }
    while (_isDigit(scanner.peek())) {
      scanner.advance();
    }
  }

  bool _isAlpha(String c) {
    if (c.isEmpty) return false;
    final int u = c.codeUnitAt(0);
    return (u >= 0x41 && u <= 0x5A) || // A-Z
        (u >= 0x61 && u <= 0x7A); // a-z
  }

  bool _isAlnum(String c) {
    if (c.isEmpty) return false;
    final int u = c.codeUnitAt(0);
    return (u >= 0x30 && u <= 0x39) || // 0-9
        (u >= 0x41 && u <= 0x5A) || // A-Z
        (u >= 0x61 && u <= 0x7A); // a-z
  }

  bool _isDigit(String c) {
    if (c.isEmpty) return false;
    final int u = c.codeUnitAt(0);
    return u >= 0x30 && u <= 0x39;
  }
}

final RegExp _xidContinueRegex = RegExp(r'^\p{XID_Continue}$', unicode: true);

bool _isIdContinue(String char) {
  if (char.runes.length != 1) {
    return false;
  }

  return _xidContinueRegex.hasMatch(char);
}

class _Scanner {
  final String input;
  int pos = 0;

  _Scanner(this.input);

  bool get isAtEnd => pos >= input.length;

  // Unicode-safe peek: Returns a full String representation of the code point,
  // correctly handling surrogate pairs.
  String peek([int offset = 0]) {
    final int targetPos = pos + offset;
    if (targetPos >= input.length) return '';

    final int endPos = targetPos + 2 <= input.length
        ? targetPos + 2
        : input.length;

    // Safely extract the full 32-bit code point
    final int codePoint = input.substring(targetPos, endPos).runes.first;

    // Convert it back to a valid String
    return String.fromCharCode(codePoint);
  }

  String advance([int? count]) {
    final int step = count ?? (peek().isEmpty ? 1 : peek().length);
    final int start = math.min(pos, input.length);
    final int end = math.min(pos + step, input.length);
    pos = end;
    return input.substring(start, end);
  }

  bool match(String expected) {
    if (peek() == expected) {
      advance();
      return true;
    }
    return false;
  }

  bool matches(String expected) {
    return input.startsWith(expected, pos);
  }

  bool matchesKeyword(String keyword) {
    if (input.startsWith(keyword, pos)) {
      final String next = peek(keyword.length);
      if (next.isEmpty || !_isIdContinue(next)) {
        advance(keyword.length);
        return true;
      }
    }
    return false;
  }

  void skipWhitespace() {
    while (!isAtEnd && _isWhitespace(peek().codeUnitAt(0))) {
      advance();
    }
  }

  String substring(int start, [int? end]) {
    return input.substring(start, end);
  }

  static bool _isWhitespace(int u) {
    return u == 0x20 || u == 0x09 || u == 0x0A || u == 0x0D; // space/tab/LF/CR
  }
}

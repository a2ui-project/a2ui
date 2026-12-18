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

import 'package:a2ui_core/a2ui_core.dart';
import 'package:a2ui_core/src/primitives/regex_subset.dart'
    show countCodePoints;
import 'package:test/test.dart';

void main() {
  group('A2UI portable regex subset — grammar & parser', () {
    test('parses valid portable subset constructs', () {
      const validPatterns = <String>[
        '',
        'abc',
        '^abc\$',
        r'\bword\B',
        'a|b|c',
        '(abc)',
        '(?:abc)',
        '(?=abc)abc',
        '(?!abc)def',
        'a*b+c?d{2}e{2,}f{2,5}',
        'a*?b+?c??d{2,5}?',
        '[a-zA-Z0-9_-]',
        '[^0-9]',
        r'[\d\w\s\D\W\S]',
        r'\t\n\r\f\v',
        r'\^\$\\\.\*\+\?\(\)\[\]\{\}\|\/',
        r'\x41\u0042\u{43}\u{1F600}',
        r'\0',
        r'[\b]',
        'a{1,1000}',
        '[-a]',
        '[a-]',
        r'[\-a]',
        '.',
      ];
      for (final pattern in validPatterns) {
        final RegexAnalysisResult res = analyzeRegex(pattern);
        expect(res.ok, isTrue, reason: 'Expected valid: $pattern');
        expect(res.ast, isNotNull);
      }
    });

    test('rejects unsupported syntax with UNSUPPORTED_SYNTAX', () {
      const invalidPatterns = <String>[
        r'(a)\1',
        r'\1',
        r'(?<name>a)',
        r'(?<=a)b',
        r'(?<!a)b',
        r'(?i)abc',
        r'(?i:abc)',
        r'(?>abc)',
        r'a*+',
        r'a++',
        r'a?+',
        r'a{2,3}+',
        r'\p{L}',
        r'\P{N}',
        r'\k<name>',
        r'\A',
        r'\Z',
        r'\z',
        r'\a',
        r'\e',
        r'\cA',
        r'\01',
        r'\-',
        r'[[:alpha:]]',
        r'[a&&b]',
        r'[a[b]]',
        r'[]',
        r'[^]',
        r'[z-a]',
        r'[\d-z]',
        r'[a-\d]',
        r'a{65536}',
        r'a{1,65536}',
        r'a{5,3}',
        r'a{}',
        r'a{,3}',
        r'{2}',
        r'*',
        r'+',
        r'?',
        r'^*',
        r'(?=a)+',
        r'(abc',
        r'abc)',
        r'[abc',
        r'abc]',
        r'abc}',
        '\\',
        r'\x4',
        r'\xGG',
        r'\u004',
        r'\uD800',
        r'\u{D800}',
        r'\u{110000}',
        r'\u{}',
        r'(?=a(?=b))',
        r'(?=a(?!b))',
        r'(?!a(?=b))',
        r'(?!a(?!b))',
        r'^.*(?=a.*(?=a.*(?=a.*b)))$',
      ];
      for (final pattern in invalidPatterns) {
        final RegexAnalysisResult res = analyzeRegex(pattern);
        expect(res.ok, isFalse, reason: 'Expected rejected: $pattern');
        expect(res.reason, RegexRejection.unsupportedSyntax);
        expect(
          () => compileGuarded(pattern),
          throwsA(
            isA<A2uiExpressionError>().having(
              (e) => e.message,
              'message',
              contains('UNSUPPORTED_SYNTAX'),
            ),
          ),
        );
      }
    });
  });

  group('A2UI portable regex subset — static safety guard (Rules 1-4)', () {
    test('Rule 1: enforces 256 code-point limit (counting astral as 1)', () {
      expect(analyzeRegex('a' * 256).ok, isTrue);
      final RegexAnalysisResult tooLong = analyzeRegex('a' * 257);
      expect(tooLong.ok, isFalse);
      expect(tooLong.reason, RegexRejection.patternTooLong);

      final String emoji256 = '😀' * 256;
      expect(countCodePoints(emoji256), 256);
      expect(analyzeRegex(emoji256).ok, isTrue);

      final String emoji257 = '😀' * 257;
      final RegexAnalysisResult tooLongEmoji = analyzeRegex(emoji257);
      expect(tooLongEmoji.ok, isFalse);
      expect(tooLongEmoji.reason, RegexRejection.patternTooLong);
    });

    test('Rule 2: rejects nested quantifiers with NESTED_QUANTIFIER', () {
      const evilNested = <String>[
        '(a+)+',
        '(a*)*',
        '(a+)*',
        '(a*){2,5}',
        '(?:a+){2}',
        '([a-z]*)*',
        '(a|b+)+',
        '((?:a+))+',
        r'(\d+){2,}',
        // Repeated nullable bodies that can consume characters (bounded and
        // unbounded).
        '(a?){1000}a{1000}',
        '(a?){500}a{500}',
        '(?:a?){1000}a{1000}',
        '((a?)){1000}a{1000}',
        '(a?b?){100}a{1000}',
        '(a|b?){1000}a{1000}',
        '(a|){1000}a{1000}',
        '(a|){30}',
        '(a{0,2}){2}',
        '((?:a?){1}){2}',
        '(a?){1000,}a{1000}',
        '(a?){500,}a{500}',
        '(a?){19,}b',
        '(a?a?)+c',
        '(a{0,2})+b',
        '(a?)+',
        '(a?)*',
        // Excessive or unbounded zero-width repeats.
        '(?:){17}',
        '(?:){65535}',
        '(?:)+',
        // Variable-length bodies that overlap across iterations (exponential
        // backtracking).
        '(a{1,2})+',
        r'^(a{1,2}){30}$',
        r'^(?:a?a)+$',
        r'^(?:aa?)+$',
        r'^(?:a?ba?)+$',
        r'^(?:a?ba?){30}$',
        r'^(?:a?a?b)+$',
        r'^(?:a{1,2}|b)+$',
        r'^(?:a{1,2}b?){30}$',
        '((?:a{1,2}b){1,4})+',
        r'^(?:a{1,2}){11,12}a$',
        '(?:a{1,4}){6}b',
      ];
      for (final pattern in evilNested) {
        final RegexAnalysisResult res = analyzeRegex(pattern);
        expect(res.ok, isFalse, reason: 'Expected rejected: $pattern');
        expect(
          res.reason,
          RegexRejection.nestedQuantifier,
          reason: 'Expected nestedQuantifier for: $pattern',
        );
      }

      const safeQuantifiers = <String>[
        '(?:ab+)?c',
        '(a+){0,1}',
        r'(\d{1,3}){1,4}',
        r'(?:\d{2,4}){2}',
        '(?:ab?){3}c',
        '(?:ab?){0,2}',
        '(?:ab?)+c',
        '(?:a?b)+c',
        '(a|b){2,4}',
        '(a?){1}',
        '(a?){0,1}',
        '((?=a?)){2}',
        '(?:^^){2}',
        '(|){2}',
        '(?:){16}',
        r'[^\s\S]+',
        r'^(?:a{1,4}){6}b$',
        '(a{0}){2}',
        r'^(\d{1,3}\.){3}\d{1,3}$',
        r'^([0-9a-fA-F]{4}:){7}[0-9a-fA-F]{4}$',
        r'^([a-z0-9]{1,63}\.)+[a-z]{2,63}$',
      ];
      for (final pattern in safeQuantifiers) {
        expect(analyzeRegex(pattern).ok, isTrue, reason: pattern);
      }
    });

    test('Rule 3: rejects overlapping alternation inside repetition with '
        'OVERLAPPING_ALTERNATION', () {
      const evilAlt = <String>[
        '(a|ab)+',
        '(a|ab)*c',
        r'(\d|[0-5])+',
        r'(\w|\d)+',
        '([a-m]|[g-z])*',
        r'^(a|a){1,1000}$',
        r'^(a|a){30}$',
        '(a|aa){1000}b',
        '(a|ab){13}',
        r'^(x(a|a))+$',
        r'^(a(b|b)){30}$',
        r'^(?:a(?:b|bc)){30}$',
        r'^(?:a|ab){11,12}a$',
        r'^(?:a|ab|c){8}$',
        '(?:a|ab|ac|ad){6}a',
        '(?:a{1,5}b|a{1,5}c){11}',
      ];
      for (final pattern in evilAlt) {
        final RegexAnalysisResult res = analyzeRegex(pattern);
        expect(res.ok, isFalse, reason: 'Expected rejected: $pattern');
        expect(
          res.reason,
          RegexRejection.overlappingAlternation,
          reason: 'Expected overlappingAlternation for: $pattern',
        );
      }

      const safeAlt = <String>[
        '(a|b)*c',
        '(cat|dog)+',
        '(a|ab)',
        '(a|ab)?',
        r'(\d|[a-f])+',
        r'^(?:foo|bar|baz){1,5}$',
        r'^(?:ab|ac){1,2}$',
        r'^(?:a|ab){11,12}$',
        r'^(?:a|ab){11,12}c$',
        r'^(AL|AK|AZ|AR|CA|CO|CT|DE|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|'
            r'MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|'
            r'TX|UT|VT|VA|WA|WV|WI|WY)$',
        r'^(01|02|03|04|05|06|07|08|09|10|11|12|13|14|15|16|17|18|19|20|21|22|'
            r'23|24|25|26|27|28|29|30|31)$',
      ];
      for (final pattern in safeAlt) {
        expect(analyzeRegex(pattern).ok, isTrue, reason: pattern);
      }
    });

    test('Rule 4: rejects adjacent unbounded quantifiers with overlapping sets '
        'with ADJACENT_OVERLAP', () {
      final String sixtySixBranches = List<String>.generate(
        66,
        (i) => String.fromCharCode(0x00C0 + i),
      ).join('|');
      final evilAdj = <String>[
        r'\d+\d+',
        '.*.*',
        r'\d+\s*\d+',
        r'\w+\d+',
        'a+a+',
        '.*a*.*',
        r'\s*.*',
        r'(\d+)(\d+)',
        r'\d+\b\d+',
        // Grouped adjacent unbounded overlaps and large bounded-unbounded
        // overlaps.
        '(?:a+b?)(?:a+b?)c',
        '(?:x|a+)(?:y|a+)b',
        r'^(?:^a+)(?:a+$)',
        r'^a+(a{1,4096})?b$',
        r'^a+a{1,4096}b$',
        r'^a+a{0,65}b$',
        r'^a{1,4096}a+b$',
        r'^(?:x+|a{1,4096})a+b$',
        r'^(?:a{1,4096}x*)a+b$',
        r'^(?:x+|a{1,4096})(?:y+|a+)b$',
        r'^(?:ab)+(?:ab){0,100}c$',
        r'^(?:ab){0,100}(?:ab)+c$',
        r'^(?:[a-z]-?){0,65}[a-z]+$',
        // Chained overlapping unbounded quantifiers (O(n^3)+ polynomial
        // blowup).
        r'^.*a.*a.*a.*b$',
        '(?:.*a)(?:.*a)(?:.*a)b',
        r'^(?=.*a.*a.*a.*b).*$',
        r'^.*@.*\..*$',
        r'^a+aa+aa+b$',
        r'^a+aa+aa+$',
        // Unanchored O(n^2) patterns become O(n^3) across start offsets.
        '.*a.*b',
        '.*?a.*?b',
        '[ab]+a[ab]+c',
        'a+aa+b',
        'a{1,2000}a{1,2000}b',
        'a{1,64}a{1,64}a{1,64}b',
        '(?:a{1,64}){2}a{1,64}b',
        '(?=.*a.*b).*',
        '(?=.*a.*b)^',
        // Combined unbounded + bounded backtracking blowups.
        r'^.*a.*a{1,64}b$',
        r'^a+a{1,64}a{1,64}a{1,64}c$',
        '^.*a.*${'a?' * 12}ab\$',
        '^.*a.*${'(a|.)' * 11}b\$',
        r'^.*a.*(a{1,64}){2}b$',
        r'^.*a.*aa{1,4096}b$',
        r'^.*(?:a|aa){12}z$',
        r'^a+aa{1,4096}a{1,4096}b$',
        // Lookahead evaluated after a backtracking prefix (O(n^3)+).
        r'^.*(?=.*a.*b)a$',
        r'^.*(?=.*a.*b)$',
        r'^.*a.*(?=.*a.*b)a$',
        r'^.*(?=[a-z]+a[a-z]+c)a$',
        r'^.*(?=.*a.*\d)a$',
        r'^.*a.*(?=a{1,2000}a{1,2000}b)a$',
        // Chained optional / ambiguous sequential terms, unrolled suffix runs,
        // and large overlapping bounded runs.
        '^${'a?' * 25}${'a' * 25}\$',
        '^${'(a|.)' * 22}b\$',
        '^.*a.*${'(a|b)' * 45}\$',
        '.*${'(a|b)' * 45}\$',
        '^.*a.*${'(?:a|b)' * 30}\$',
        '^.*a.*${'(?=a)' * 45}\$',
        '^.*a.*${'a' * 240}\$',
        '.*${'a' * 240}\$',
        '^.*a.*${'(?:aaaaaaaaaaaaaaa)' * 12}\$',
        '^.*a.*(?=(?:$sixtySixBranches))\$',
        r'^a{1,2000}a{1,2000}a{1,2000}b$',
        r'^a{1,100}a{1,100}a{1,100}b$',
      ];
      for (final pattern in evilAdj) {
        final RegexAnalysisResult res = analyzeRegex(pattern);
        expect(res.ok, isFalse, reason: 'Expected rejected: $pattern');
        expect(
          res.reason,
          RegexRejection.adjacentOverlap,
          reason: 'Expected adjacentOverlap for: $pattern',
        );
      }

      const safeAdj = <String>[
        r'^\d+-\d+$',
        r'^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$',
        r'\d+[a-z]+\d+',
        r'\d{1,3}\d+',
        r'\w+\s+\w+',
        r'^[a-z]+@[a-z]+\.com$',
        r'^(?=.*\d).{8,}$',
        r'\d+-\d+',
        r'[a-z]+\d+',
        r'^https?:\/\/[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}(?:\/[^\s]*)?$',
        r'^https?:\/\/[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}(?:\/[^\s]{1,200})?$',
        r'^[0-9]+(?:\.[0-9]{1,20})?$',
        r'^[0-9]+(?:\.[0-9]{1,100})?$',
        r'^[a-z]+(?:-[a-z0-9]{1,100})?$',
        r'^(?:[a-z]{1,100}-)[a-z]+$',
        r'^(?:[a-z]{1,100}-){0,65}[a-z]+$',
        r'^a+(?:b.{1,100})?$',
        r'^a+(?:ba){0,65}$',
        r'^a+a{1,65}b$',
        r'^.*(?:foo|bar|baz){1,5}$',
        r'a+(?:a(?:a{0,100}){0})b',
        r'^.{1,4096}\.pdf$',
        r'^[^@\s]+@[^@\s]+\.[^@\s]+$',
        r'.*abcd',
        r'foo.*bar',
        r'^.*foo.*bar$',
        r'^.*foo.*(?=bar!)$',
        r'^.*foo.*(?=a|b|c|d)$',
        r'^.*foo.*(?:a)(?:b)(?:c)(?:d)$',
        r'^.*@.*\.com$',
        r'^https?:\/\/.*\/.*\.pdf$',
        r'^https?:\/\/[a-zA-Z0-9.-]+\.[a-zA-Z0-9.-]+\.com$',
        r'^(?=.*foo.*bar).*$',
        r'^(?=.*a.*b)(?=.*c.*d).*$',
        r'^\+?[0-9]{1,3}[-.\s]?\(?[0-9]{3}\)?[-.\s]?[0-9]{3}[-.\s]?[0-9]{4}$',
        r'^(?=.*[A-Z])(?=.*[a-z])(?=.*\d)(?=.*[@$!%*?&]).{8,}$',
      ];
      for (final pattern in safeAdj) {
        expect(analyzeRegex(pattern).ok, isTrue, reason: pattern);
      }
    });

    test(
      'checkRegexSafety rejects directly constructed nested lookahead AST',
      () {
        final nestedLookaheadTree = LookaheadRegexNode(
          positive: true,
          body: LookaheadRegexNode(
            positive: true,
            body: CharSetRegexNode(const <CodePointRange>[
              CodePointRange(0x61, 0x61),
            ]),
          ),
        );
        expect(
          checkRegexSafety('(?=a(?=a))', nestedLookaheadTree),
          RegexRejection.unsupportedSyntax,
        );
        expect(analyzeRegex('${'^(' * 83}^^${')' * 83}').ok, isTrue);
      },
    );
  });

  group('compileGuarded — Unicode semantics and LRU cache', () {
    test('compiles with Unicode mode so astral code points match as one', () {
      final RegExp re = compileGuarded('^.\$');
      expect(re.isUnicode, isTrue);
      expect(re.hasMatch('😀'), isTrue);
      expect(re.hasMatch('a\n'), isFalse);
      expect(compileGuarded(r'^\u{00000041}$').hasMatch('A'), isTrue);
    });

    test('returns cached RegExp on repeated compilation', () {
      final RegExp r1 = compileGuarded(r'^\d{3}-\d{2}-\d{4}$');
      final RegExp r2 = compileGuarded(r'^\d{3}-\d{2}-\d{4}$');
      expect(identical(r1, r2), isTrue);
    });
  });
}

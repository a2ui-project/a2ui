/*
 * Copyright 2024 Google LLC
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *      https://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import assert from 'node:assert';
import {describe, it} from 'node:test';

import {
  MAX_REGEX_PATTERN_CODE_POINTS,
  MAX_REGEX_VALUE_CODE_POINTS,
  RegexSyntaxError,
  analyzeRegex,
  chars,
  checkRegexSafety,
  complementRanges,
  countCodePoints,
  first,
  hasUnbounded,
  normalizeRanges,
  nullable,
  parseRegexSubset,
  rangesOverlap,
  unwrap,
} from './regex_subset.js';

describe('regex_subset', () => {
  it('exposes standard pattern and value length constants', () => {
    assert.strictEqual(MAX_REGEX_PATTERN_CODE_POINTS, 256);
    assert.strictEqual(MAX_REGEX_VALUE_CODE_POINTS, 4096);
  });

  describe('grammar acceptance', () => {
    const validPatterns = [
      '',
      'abc',
      '^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,}$',
      '^(?:cat|dog)s?$',
      '^(?=.*[A-Z])(?=.*\\d)[A-Za-z\\d]{8,}$',
      '^(?!.*\\s).+$',
      '^\\d{3}-\\d{4}$',
      '^[\\x20-\\x7E\\u00A0-\\u00FF]+$',
      '^\\u{1F600}+$',
      '\\bword\\b',
      '\\Binner\\B',
      '[\\b]',
      '\\0',
      '[\\0-\\x1F]',
      '[-a-z]',
      '[a-z-]',
      '[^0-9]',
      'a*?b+?c??d{1,3}?e{2,}?',
      '\\t\\n\\v\\f\\r',
      '\\^\\$\\\\\\.\\*\\+\\?\\(\\)\\[\\]\\{\\}\\|\\/',
      '[\\-]',
    ];

    for (const pattern of validPatterns) {
      it(`accepts valid dialect pattern: ${JSON.stringify(pattern)}`, () => {
        const res = analyzeRegex(pattern);
        assert.strictEqual(res.ok, true, `Expected ${pattern} to be accepted`);
      });
    }
  });

  describe('UNSUPPORTED_SYNTAX rejections', () => {
    const unsupportedPatterns = [
      '(a)\\1',
      '(a)(b)\\2',
      '\\k<id>',
      '(?<=a)b',
      '(?<!a)b',
      '(?<id>\\w+)',
      '(?i)abc',
      '(?m)^abc$',
      '\\p{L}',
      '\\P{N}',
      '\\cA',
      '\\01',
      '\\1',
      '\\a',
      '\\-',
      '[a&&b]',
      '[a--b]',
      '[[a-z]]',
      '[\\B]',
      'a{',
      'a{invalid}',
      'a{1,x}',
      '{',
      '}',
      ']',
      '^*',
      '$+',
      '\\b?',
      '(?=a)+',
      '(?!a)*',
      'a++',
      'a*+',
      '\\uD800',
      '\\u{DFFF}',
      '\uD800',
      '\uDC00',
      '(?=a(?=b))',
      '^.*(?=a.*(?=a.*(?=a.*b)))$',
    ];

    for (const pattern of unsupportedPatterns) {
      it(`rejects ${JSON.stringify(pattern)} with UNSUPPORTED_SYNTAX`, () => {
        const res = analyzeRegex(pattern);
        assert.strictEqual(res.ok, false);
        if (!res.ok) {
          assert.strictEqual(res.reason, 'UNSUPPORTED_SYNTAX');
        }
      });
    }
  });

  describe('SYNTAX rejections', () => {
    const syntaxErrorPatterns = [
      '[invalid(',
      '(unclosed',
      '(?:unclosed',
      'abc)',
      '[z-a]',
      '[\\d-z]',
      'a{5,2}',
      '*abc',
      '+abc',
      '?abc',
      'abc\\',
      '\\xGG',
      '\\u123G',
      '\\u{}',
      '\\u{110000}',
      'a{65536}',
      'a{0,65536}',
    ];

    for (const pattern of syntaxErrorPatterns) {
      it(`rejects malformed pattern ${JSON.stringify(pattern)} with UNSUPPORTED_SYNTAX`, () => {
        const res = analyzeRegex(pattern);
        assert.strictEqual(res.ok, false);
        if (!res.ok) {
          assert.strictEqual(res.reason, 'UNSUPPORTED_SYNTAX');
        }
        assert.throws(() => parseRegexSubset(pattern), RegexSyntaxError);
      });
    }
  });

  describe('Rule 1: PATTERN_TOO_LONG (256 code points)', () => {
    it('accepts a 256-code-point ASCII pattern and rejects 257', () => {
      assert.strictEqual(analyzeRegex('a'.repeat(256)).ok, true);
      const tooLong = analyzeRegex('a'.repeat(257));
      assert.strictEqual(tooLong.ok, false);
      if (!tooLong.ok) {
        assert.strictEqual(tooLong.reason, 'PATTERN_TOO_LONG');
      }
    });

    it('counts astral characters by code point rather than UTF-16 code unit', () => {
      const emoji256 = '😀'.repeat(256);
      assert.strictEqual(emoji256.length, 512);
      assert.strictEqual(countCodePoints(emoji256), 256);
      assert.strictEqual(analyzeRegex(emoji256).ok, true);

      const emoji257 = '😀'.repeat(257);
      const res = analyzeRegex(emoji257);
      assert.strictEqual(res.ok, false);
      if (!res.ok) {
        assert.strictEqual(res.reason, 'PATTERN_TOO_LONG');
      }
    });
  });

  describe('Rule 2: NESTED_QUANTIFIER', () => {
    const rejected = [
      '(a+)+',
      '(a*)*',
      '(a+)*',
      '(a*){2,5}',
      '(?:a+){2}',
      '([a-z]*)*',
      '(a|b+)+',
      '((?:a+))+',
      '(\\d+){2,}',
      // Repeated nullable bodies that can consume characters (bounded and unbounded).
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
      '(?:){65535}',
      '(?:)+',
      // Variable-length bodies that overlap across iterations (exponential backtracking).
      '(a{1,2})+',
      '^(a{1,2}){30}$',
      '^(?:a?a)+$',
      '^(?:aa?)+$',
      '^(?:a?ba?)+$',
      '^(?:a?ba?){30}$',
      '^(?:a?a?b)+$',
      '^(?:a{1,2}|b)+$',
      '^(?:a{1,2}b?){30}$',
      '((?:a{1,2}b){1,4})+',
      '^(?:a{1,2}){11,12}a$',
    ];
    for (const pattern of rejected) {
      it(`rejects ${pattern} with NESTED_QUANTIFIER`, () => {
        const res = analyzeRegex(pattern);
        assert.strictEqual(res.ok, false);
        if (!res.ok) {
          assert.strictEqual(res.reason, 'NESTED_QUANTIFIER');
        }
      });
    }

    const accepted = [
      '(?:ab+)?c',
      '(a+){0,1}',
      '(\\d{1,3}){1,4}',
      '(?:\\d{2,4}){2}',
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
      '(a{0}){2}',
      '^(\\d{1,3}\\.){3}\\d{1,3}$',
      '^([0-9a-fA-F]{4}:){7}[0-9a-fA-F]{4}$',
      '^([a-z0-9]{1,63}\\.)+[a-z]{2,63}$',
    ];
    for (const pattern of accepted) {
      it(`accepts ${pattern}`, () => {
        const res = analyzeRegex(pattern);
        assert.strictEqual(res.ok, true);
      });
    }
  });

  describe('Rule 3: OVERLAPPING_ALTERNATION', () => {
    const rejected = [
      '(a|ab)+',
      '(a|ab)*c',
      '(\\d|[0-5])+',
      '(\\w|\\d)+',
      '([a-m]|[g-z])*',
      '^(a|a){1,1000}$',
      '^(a|a){30}$',
      '(a|aa){1000}b',
      '(a|ab){13}',
      '^(x(a|a))+$',
      '^(a(b|b)){30}$',
      '^(?:a(?:b|bc)){30}$',
      '^(?:a|ab){11,12}a$',
      '^(?:a|ab|c){8}$',
      '(?:a|ab|ac|ad){6}a',
      '(?:a{1,5}b|a{1,5}c){11}',
    ];
    for (const pattern of rejected) {
      it(`rejects ${pattern} with OVERLAPPING_ALTERNATION`, () => {
        const res = analyzeRegex(pattern);
        assert.strictEqual(res.ok, false);
        if (!res.ok) {
          assert.strictEqual(res.reason, 'OVERLAPPING_ALTERNATION');
        }
      });
    }

    const accepted = [
      '(a|b)*c',
      '(cat|dog)+',
      '(a|ab)',
      '(a|ab)?',
      '(\\d|[a-f])+',
      '^(?:foo|bar|baz){1,5}$',
      '^(?:ab|ac){1,2}$',
      '^(?:a|ab){11,12}$',
      '^(?:a|ab){11,12}c$',
      '^(AL|AK|AZ|AR|CA|CO|CT|DE|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY)$',
      '^(01|02|03|04|05|06|07|08|09|10|11|12|13|14|15|16|17|18|19|20|21|22|23|24|25|26|27|28|29|30|31)$',
    ];
    for (const pattern of accepted) {
      it(`accepts ${pattern}`, () => {
        const res = analyzeRegex(pattern);
        assert.strictEqual(res.ok, true);
      });
    }
  });

  describe('Rule 4: ADJACENT_OVERLAP', () => {
    const rejected = [
      '\\d+\\d+',
      '.*.*',
      '\\d+\\s*\\d+',
      '\\w+\\d+',
      'a+a+',
      '.*a?.*',
      '\\s*.*',
      '(\\d+)(\\d+)',
      '\\d+\\b\\d+',
      // Grouped adjacent unbounded overlaps and large bounded-unbounded overlaps.
      '(?:a+b?)(?:a+b?)c',
      '(?:x|a+)(?:y|a+)b',
      '^(?:^a+)(?:a+$)',
      '^a+(a{1,4096})?b$',
      '^a+a{1,4096}b$',
      '^a+a{0,65}b$',
      '^a{1,4096}a+b$',
      '^(?:x+|a{1,4096})a+b$',
      '^(?:a{1,4096}x*)a+b$',
      '^(?:x+|a{1,4096})(?:y+|a+)b$',
      '^(?:ab)+(?:ab){0,100}c$',
      '^(?:ab){0,100}(?:ab)+c$',
      '^(?:[a-z]-?){0,65}[a-z]+$',
      // Chained overlapping unbounded quantifiers (O(n^3)+ polynomial blowup), including trailing
      // unbounded quantifiers that backtrack when `$` or a disjoint suffix fails.
      '^.*a.*a.*a.*b$',
      '(?:.*a)(?:.*a)(?:.*a)b',
      '^(?=.*a.*a.*a.*b).*$',
      '^.*@.*\\..*$',
      '^a+aa+aa+b$',
      '^a+aa+aa+$',
      // Unanchored O(n^2) patterns become O(n^3) across start offsets in RegExp.prototype.test.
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
      '^.*a.*a{1,64}b$',
      '^a+a{1,64}a{1,64}a{1,64}c$',
      `^.*a.*${'a?'.repeat(12)}ab$`,
      `^.*a.*${'(a|.)'.repeat(11)}b$`,
      '^.*a.*(a{1,64}){2}b$',
      '^.*a.*aa{1,4096}b$',
      '^.*(?:a|aa){12}z$',
      '^a+aa{1,4096}a{1,4096}b$',
      // Lookahead evaluated after a backtracking prefix (O(n^3)+).
      '^.*(?=.*a.*b)a$',
      '^.*(?=.*a.*b)$',
      '^.*a.*(?=.*a.*b)a$',
      '^.*(?=[a-z]+a[a-z]+c)a$',
      '^.*(?=.*a.*\\d)a$',
      '^.*a.*(?=a{1,2000}a{1,2000}b)a$',
      // Chained optional / ambiguous sequential terms, unrolled suffix runs, and large overlapping
      // bounded runs.
      `^${'a?'.repeat(25)}${'a'.repeat(25)}$`,
      `^${'(a|.)'.repeat(22)}b$`,
      `^.*a.*${'(a|b)'.repeat(45)}$`,
      `.*${'(a|b)'.repeat(45)}$`,
      `^.*a.*${'(?:a|b)'.repeat(30)}$`,
      `^.*a.*${'(?=a)'.repeat(45)}$`,
      `^.*a.*${'a'.repeat(240)}$`,
      `.*${'a'.repeat(240)}$`,
      `^.*a.*${'(?:aaaaaaaaaaaaaaa)'.repeat(12)}$`,
      '^a{1,2000}a{1,2000}a{1,2000}b$',
      '^a{1,100}a{1,100}a{1,100}b$',
    ];
    for (const pattern of rejected) {
      it(`rejects ${pattern} with ADJACENT_OVERLAP`, () => {
        const res = analyzeRegex(pattern);
        assert.strictEqual(res.ok, false);
        if (!res.ok) {
          assert.strictEqual(res.reason, 'ADJACENT_OVERLAP');
        }
      });
    }

    const accepted = [
      '\\w+\\s+\\w+',
      '^[a-z]+@[a-z]+\\.com$',
      '^(?=.*\\d).{8,}$',
      '\\d+-\\d+',
      '[a-z]+\\d+',
      '^https?:\\/\\/[a-zA-Z0-9.-]+\\.[a-zA-Z]{2,}(?:\\/[^\\s]*)?$',
      '^https?:\\/\\/[a-zA-Z0-9.-]+\\.[a-zA-Z]{2,}(?:\\/[^\\s]{1,200})?$',
      '^[0-9]+(?:\\.[0-9]{1,20})?$',
      '^[0-9]+(?:\\.[0-9]{1,100})?$',
      '^[a-z]+(?:-[a-z0-9]{1,100})?$',
      '^(?:[a-z]{1,100}-)[a-z]+$',
      '^(?:[a-z]{1,100}-){0,65}[a-z]+$',
      '^a+(?:b.{1,100})?$',
      '^a+(?:ba){0,65}$',
      '^a+a{1,65}b$',
      '^.*(?:foo|bar|baz){1,5}$',
      'a+(?:a(?:a{0,100}){0})b',
      '^.{1,4096}\\.pdf$',
      '^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$',
      '.*abcd',
      'foo.*bar',
      '^.*foo.*bar$',
      '^.*foo.*(?:a)(?:b)(?:c)(?:d)$',
      '^.*@.*\\.com$',
      '^https?:\\/\\/.*\\/.*\\.pdf$',
      '^https?:\\/\\/[a-zA-Z0-9.-]+\\.[a-zA-Z0-9.-]+\\.com$',
      '^(?=.*foo.*bar).*$',
      '^(?=.*a.*b)(?=.*c.*d).*$',
      '^\\+?[0-9]{1,3}[-.\\s]?\\(?[0-9]{3}\\)?[-.\\s]?[0-9]{3}[-.\\s]?[0-9]{4}$',
      '^(?=.*[A-Z])(?=.*[a-z])(?=.*\\d)(?=.*[@$!%*?&]).{8,}$',
    ];
    for (const pattern of accepted) {
      it(`accepts ${pattern}`, () => {
        const res = analyzeRegex(pattern);
        assert.strictEqual(res.ok, true);
      });
    }
  });

  describe('analysis helpers', () => {
    it('computes nullable, first, chars, unwrap, and hasUnbounded accurately', () => {
      const tree = parseRegexSubset('((?:a?b)+)(?=\\d+)');
      assert.strictEqual(nullable(tree), false);
      assert.deepStrictEqual(first(tree), [{start: 0x61, end: 0x62}]);
      // Lookahead is excluded from chars()
      assert.deepStrictEqual(chars(tree), [{start: 0x61, end: 0x62}]);
      assert.strictEqual(hasUnbounded(tree), true);

      const grouped = parseRegexSubset('(((a)))');
      assert.strictEqual(unwrap(grouped).kind, 'charSet');
      assert.strictEqual(checkRegexSafety('a', grouped), null);

      const nestedLookaheadTree = {
        kind: 'lookahead' as const,
        negated: false,
        child: {
          kind: 'lookahead' as const,
          negated: false,
          child: {kind: 'charSet' as const, ranges: [{start: 0x61, end: 0x61}]},
        },
      };
      assert.strictEqual(checkRegexSafety('(?=a(?=a))', nestedLookaheadTree), 'UNSUPPORTED_SYNTAX');
    });

    it('normalizes and complements ranges while excluding surrogates', () => {
      const merged = normalizeRanges([
        {start: 10, end: 5},
        {start: 0xd7fe, end: 0xe001},
        {start: 1, end: 3},
        {start: 4, end: 6},
      ]);
      assert.deepStrictEqual(merged, [
        {start: 1, end: 6},
        {start: 0xd7fe, end: 0xd7ff},
        {start: 0xe000, end: 0xe001},
      ]);

      const comp = complementRanges([{start: 0, end: 0x10ffff}]);
      assert.deepStrictEqual(comp, []);
      assert.strictEqual(rangesOverlap([{start: 1, end: 5}], [{start: 5, end: 9}]), true);
      assert.strictEqual(rangesOverlap([{start: 1, end: 4}], [{start: 5, end: 9}]), false);
    });
  });
});

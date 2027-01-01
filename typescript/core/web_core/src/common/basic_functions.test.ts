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

import {describe, it} from 'node:test';
import * as assert from 'node:assert';
import {
  coerceToString,
  validateRequired,
  validateRegex,
  validateLength,
  validateNumeric,
  validateEmail,
  executeAnd,
  executeOr,
  executeNot,
  executeFormatNumber,
  executeFormatCurrency,
  executeFormatDate,
  executePluralize,
  getCurrencyCodeFormat,
  getCurrencyFormat,
  getNumberFormat,
  isTruthyOrValid,
  parseTimestamp,
} from './basic_functions.js';

describe('Common Basic Functions', () => {
  describe('coerceToString', () => {
    it('handles primitives, nulls and objects', () => {
      assert.strictEqual(coerceToString(null), '');
      assert.strictEqual(coerceToString(undefined), '');
      assert.strictEqual(coerceToString(123), '123');
      assert.strictEqual(coerceToString(true), 'true');
      assert.strictEqual(coerceToString({a: 1}), '{"a":1}');
      assert.strictEqual(coerceToString([1, 2]), '[1,2]');
    });
  });

  describe('Validation Helpers', () => {
    it('validateRequired', () => {
      assert.strictEqual(validateRequired('hello').valid, true);
      assert.strictEqual(validateRequired('').valid, false);
      assert.strictEqual(validateRequired(null).valid, false);
      assert.strictEqual(validateRequired(undefined).valid, false);
      assert.strictEqual(validateRequired([]).valid, false);
      assert.strictEqual(validateRequired([1]).valid, true);
    });

    it('validateRegex', () => {
      assert.strictEqual(validateRegex('abc', '^[a-z]+$').valid, true);
      assert.strictEqual(validateRegex('123', '^[a-z]+$').valid, false);
      assert.strictEqual(validateRegex('😀', '^.$').valid, true);
      assert.strictEqual(validateRegex('a'.repeat(4096), '^a+$').valid, true);
      const overCap = validateRegex('a'.repeat(4097), '^a+$');
      assert.strictEqual(overCap.valid, false);
      assert.strictEqual(overCap.message, 'Value exceeds the maximum length for pattern matching.');
      assert.throws(() => validateRegex('aaaaaaaaaaaa!', '(a+)+b'), {
        name: 'A2uiExpressionError',
        message: /NESTED_QUANTIFIER/,
      });
      assert.throws(() => validateRegex('ab', '(a)\\1'), {
        name: 'A2uiExpressionError',
        message: /UNSUPPORTED_SYNTAX/,
      });
      assert.throws(() => validateRegex('a', 'a'.repeat(257)), {
        name: 'A2uiExpressionError',
        message: /PATTERN_TOO_LONG/,
      });
    });

    it('validateLength', () => {
      assert.strictEqual(validateLength('abc', 2, 5).valid, true);
      assert.strictEqual(validateLength('a', 2, 5).valid, false);
      assert.strictEqual(validateLength('abcdef', 2, 5).valid, false);
    });

    it('validateNumeric', () => {
      assert.strictEqual(validateNumeric(10, 5, 15).valid, true);
      assert.strictEqual(validateNumeric('10', 5, 15).valid, true);
      assert.strictEqual(validateNumeric(' 10.5 ', 5, 15).valid, true);
      assert.strictEqual(validateNumeric(2, 5, 15).valid, false);
      assert.strictEqual(validateNumeric(20, 5, 15).valid, false);
      assert.strictEqual(validateNumeric('not-a-number' as any).valid, false);
      assert.strictEqual(validateNumeric('', 0, 10).valid, false);
      assert.strictEqual(validateNumeric('   ', 0, 10).valid, false);
      assert.strictEqual(validateNumeric('0x10', 0, 100).valid, false);
      assert.strictEqual(validateNumeric('0b10', 0, 100).valid, false);
      assert.strictEqual(validateNumeric('0o10', 0, 100).valid, false);
      assert.strictEqual(validateNumeric('1_000', 0, 2000).valid, false);
      assert.strictEqual(validateNumeric('Infinity', 0).valid, false);
      assert.strictEqual(validateNumeric('-Infinity', undefined, 0).valid, false);
      assert.strictEqual(validateNumeric('NaN', 0).valid, false);
      assert.strictEqual(validateNumeric(null, 0, 10).valid, false);
      assert.strictEqual(validateNumeric(undefined, 0, 10).valid, false);
    });

    it('validateEmail', () => {
      assert.strictEqual(validateEmail('test@example.com').valid, true);
      assert.strictEqual(validateEmail('invalid-email').valid, false);
      assert.strictEqual(validateEmail(null).valid, false);
    });
  });

  describe('Logical Helpers', () => {
    it('executeAnd', () => {
      assert.strictEqual(executeAnd([true, true]), true);
      assert.strictEqual(executeAnd([true, false]), false);
      assert.throws(() => executeAnd([]), {name: 'A2uiExpressionError'});
      assert.throws(() => executeAnd([true]), {name: 'A2uiExpressionError'});
    });

    it('executeOr', () => {
      assert.strictEqual(executeOr([false, true]), true);
      assert.strictEqual(executeOr([false, false]), false);
      assert.throws(() => executeOr([]), {name: 'A2uiExpressionError'});
      assert.throws(() => executeOr([false]), {name: 'A2uiExpressionError'});
    });

    it('executeNot', () => {
      assert.strictEqual(executeNot(true), false);
      assert.strictEqual(executeNot(false), true);
      assert.strictEqual(executeNot(0), true);
      assert.strictEqual(executeNot('text'), true);
      assert.strictEqual(executeNot('True'), false);
    });

    it('coerces a {valid} object by its validity by default', () => {
      assert.strictEqual(executeNot({valid: false}), true);
      assert.strictEqual(executeAnd([{valid: false}, {valid: false}]), false);
      assert.strictEqual(executeAnd([{valid: true}, {valid: true}]), true);
    });

    it('coerces values with isTruthyOrValid according to DynamicBoolean rules', () => {
      assert.strictEqual(isTruthyOrValid({valid: true}), true);
      assert.strictEqual(isTruthyOrValid({valid: false, message: 'Required'}), false);
      assert.strictEqual(isTruthyOrValid({valid: 'yes'}), false);
      assert.strictEqual(isTruthyOrValid({other: 1}), false);
      assert.strictEqual(isTruthyOrValid([]), false);
      assert.strictEqual(isTruthyOrValid(''), false);
      assert.strictEqual(isTruthyOrValid('True'), true);
      assert.strictEqual(isTruthyOrValid('false'), false);
      assert.strictEqual(isTruthyOrValid(null), false);

      assert.strictEqual(executeNot({valid: false}, isTruthyOrValid), true);
      assert.strictEqual(executeAnd([{valid: true}, {valid: false}], isTruthyOrValid), false);
      assert.strictEqual(executeOr([{valid: false}, {valid: false}], isTruthyOrValid), false);
      assert.strictEqual(executeOr([{valid: false}, {valid: true}], isTruthyOrValid), true);
    });
  });

  describe('Formatting Helpers', () => {
    it('executeFormatNumber', () => {
      assert.strictEqual(executeFormatNumber(1234.56, 1, true, 'en-US'), '1,234.6');
      assert.strictEqual(executeFormatNumber('1234.5', 2, true, 'en-US'), '1,234.50');
      assert.strictEqual(executeFormatNumber('', 2, true, 'en-US'), '');
      assert.strictEqual(executeFormatNumber(NaN), '');
    });

    it('executeFormatCurrency', () => {
      assert.strictEqual(executeFormatCurrency(1234.5, 'USD', 2, true, 'en-US'), '$1,234.50');
      assert.strictEqual(executeFormatCurrency('1234.5', 'USD', 2, true, 'en-US'), '$1,234.50');
      assert.strictEqual(executeFormatCurrency('', 'USD', 2, true, 'en-US'), '');
      // Unknown currency code fallback
      assert.strictEqual(
        executeFormatCurrency(1234.56, 'INVALID-CURRENCY', 2, true, 'en-US'),
        'INVALID-CURRENCY\u00a01,234.56',
      );
    });

    it('evicts the oldest formatter once a formatter cache holds 256', () => {
      const getters = [
        (decimals: number) => getNumberFormat('en-US', decimals),
        (decimals: number) => getCurrencyFormat('en-US', 'EUR', decimals),
        (decimals: number) => getCurrencyCodeFormat('en-US', decimals),
      ];
      for (const get of getters) {
        const first = get(3);
        assert.strictEqual(get(3), first);
        // Intl floors fractional digits, so each of these is a new cache key.
        for (let i = 1; i <= 256; i++) get(3 + i / 1e6);
        assert.notStrictEqual(get(3), first);
      }
    });

    it('keeps a formatter that is used again while a formatter cache evicts', () => {
      const getters = [
        (decimals: number) => getNumberFormat('en-US', decimals),
        (decimals: number) => getCurrencyFormat('en-US', 'EUR', decimals),
        (decimals: number) => getCurrencyCodeFormat('en-US', decimals),
      ];
      for (const get of getters) {
        const first = get(4);
        for (let i = 1; i <= 255; i++) get(4 + i / 1e6);
        assert.strictEqual(get(4), first);
        get(4 + 256 / 1e6);
        assert.strictEqual(get(4), first);
      }
    });

    it('executeFormatDate', () => {
      assert.strictEqual(
        executeFormatDate('2025-01-01T12:00:00Z', 'yyyy-MM-dd', 'en-US'),
        '2025-01-01',
      );
      assert.strictEqual(
        executeFormatDate('2025-01-01T12:00:00Z', 'ISO', 'en-US'),
        '2025-01-01T12:00:00.000Z',
      );
      assert.strictEqual(executeFormatDate('invalid-date'), '');
    });

    it('executeFormatDate reads a number as milliseconds since the Unix epoch', () => {
      const noon = Date.UTC(2026, 6, 15, 12, 0, 0);
      assert.strictEqual(executeFormatDate(noon, 'yyyy-MM-dd', 'en-US'), '2026-07-15');
      assert.strictEqual(executeFormatDate(noon, 'ISO', 'en-US'), '2026-07-15T12:00:00.000Z');
      assert.strictEqual(
        executeFormatDate(Date.UTC(2026, 1, 1), 'dd/MM/yyyy', 'en-US'),
        '01/02/2026',
      );
      assert.strictEqual(executeFormatDate(-86_400_000, 'yyyy-MM-dd', 'en-US'), '1969-12-31');
      assert.strictEqual(executeFormatDate(0, 'yyyy-MM-dd', 'en-US'), '1970-01-01');
    });

    it('executeFormatDate formats an epoch number in UTC', () => {
      // A host-local reading would move 23:30 UTC to the next day east of UTC,
      // and 00:30 UTC to the previous day west of it.
      assert.strictEqual(
        executeFormatDate(Date.UTC(2026, 6, 15, 23, 30, 0), 'yyyy-MM-dd HH:mm', 'en-US'),
        '2026-07-15 23:30',
      );
      assert.strictEqual(
        executeFormatDate(Date.UTC(2026, 6, 15, 0, 30, 0), 'yyyy-MM-dd HH:mm', 'en-US'),
        '2026-07-15 00:30',
      );
    });

    it('executeFormatDate returns an empty string for an absent value', () => {
      assert.strictEqual(executeFormatDate(null, 'yyyy-MM-dd', 'en-US'), '');
      assert.strictEqual(executeFormatDate(undefined, 'yyyy-MM-dd', 'en-US'), '');
      assert.strictEqual(executeFormatDate('', 'yyyy-MM-dd', 'en-US'), '');
    });

    it('executeFormatDate returns an empty string for a number no Date can hold', () => {
      assert.strictEqual(executeFormatDate(Number.NaN, 'yyyy-MM-dd', 'en-US'), '');
      assert.strictEqual(executeFormatDate(Number.POSITIVE_INFINITY, 'yyyy-MM-dd', 'en-US'), '');
      assert.strictEqual(executeFormatDate(8.64e15 + 1, 'yyyy-MM-dd', 'en-US'), '');
    });

    it('parseTimestamp', () => {
      const parsed = parseTimestamp('2025-01-01T12:00:00+02:00');
      assert.ok(parsed);
      assert.strictEqual(parsed.instant.toISOString(), '2025-01-01T10:00:00.000Z');
    });

    it('rejects dates whose fields do not survive parsing', () => {
      // Date would roll these over to March 2 and January 2027.
      assert.strictEqual(parseTimestamp('2026-02-30'), null);
      assert.strictEqual(parseTimestamp('2026-02-30T12:00:00Z'), null);
      assert.strictEqual(parseTimestamp('2026-02-29T00:00:00-05:00'), null);
      assert.strictEqual(parseTimestamp('2026-13-01'), null);
      assert.strictEqual(executeFormatDate('2026-02-30', 'yyyy-MM-dd', 'en-US'), '');
      // Leap days and month ends that exist are unaffected.
      assert.strictEqual(executeFormatDate('2024-02-29', 'yyyy-MM-dd', 'en-US'), '2024-02-29');
      assert.strictEqual(
        executeFormatDate('2026-01-31T23:59:59Z', 'yyyy-MM-dd HH:mm:ss', 'en-US'),
        '2026-01-31 23:59:59',
      );
    });

    it('executePluralize', () => {
      const forms = {zero: '', one: 'apple', other: 'apples'};
      assert.strictEqual(executePluralize(1, forms, 'en-US'), 'apple');
      assert.strictEqual(executePluralize('1', forms, 'en-US'), 'apple');
      assert.strictEqual(executePluralize('3', forms, 'en-US'), 'apples');
      assert.strictEqual(executePluralize('', forms, 'en-US'), 'apples');
      assert.strictEqual(executePluralize(2, forms, 'en-US'), 'apples');
      // Zero explicitly preserved
      assert.strictEqual(executePluralize(0, forms, 'en-US'), '');
    });
  });
});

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

import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import {getValue} from '@a2ui/web_core/reactivity';

import {createFormatCurrencyImplementation} from './formatting.js';
import {createFunctionTestContext} from './testing/context.js';

describe('Foundation Catalog (v1) formatting functions', () => {
  it('evaluates formatString, formatNumber, formatCurrency, formatDate, and pluralize', () => {
    const {invoke, ctx} = createFunctionTestContext({count: 3, price: 1234.5});

    const strSig = ctx.resolveSignal({
      '@call': 'formatString',
      args: {value: '${/count} items'},
    });
    assert.equal(getValue(strSig), '3 items');

    assert.equal(invoke('formatNumber', {value: 1234.5, decimals: 2, grouping: true}), '1,234.50');
    assert.equal(
      invoke('formatCurrency', {value: 1234.5, currency: 'USD', decimals: 2}),
      '$1,234.50',
    );
    assert.equal(
      invoke('formatDate', {value: '2026-05-15', format: 'MMM dd, yyyy'}),
      'May 15, 2026',
    );
    assert.equal(invoke('pluralize', {value: 1, one: 'item', other: 'items'}), 'item');
    assert.equal(invoke('pluralize', {value: 3, one: 'item', other: 'items'}), 'items');
  });

  it('respects currency-native decimals, handles missing/invalid currency codes, and clamps decimals', () => {
    const {invoke, ctx} = createFunctionTestContext();

    assert.equal(invoke('formatCurrency', {value: 1000, currency: 'JPY'}), '¥1,000');
    assert.equal(invoke('formatCurrency', {value: 12.5, currency: 'KWD'}), 'KWD\u00a012.500');
    assert.equal(invoke('formatCurrency', {value: 12.5, currency: 'USD'}), '$12.50');
    assert.equal(
      invoke('formatCurrency', {value: 1000, currency: 'JPY', decimals: 2}),
      '¥1,000.00',
    );

    const formatCurrency = createFormatCurrencyImplementation();
    assert.equal(formatCurrency.execute({value: 12.5, currency: undefined}, ctx), '');
    assert.equal(formatCurrency.execute({value: 12.5, currency: null}, ctx), '');
    assert.equal(invoke('formatCurrency', {value: 12.5, currency: ''}), '');
    assert.equal(invoke('formatCurrency', {value: 12.5, currency: '   '}), '');
    assert.equal(
      invoke('formatCurrency', {value: 12.5, currency: 'INVALID'}),
      'INVALID\u00a012.50',
    );

    assert.equal(invoke('formatNumber', {value: 12.345, decimals: 99}), '12.34500000000000000000');
    assert.equal(invoke('formatNumber', {value: 12.345, decimals: -5}), '12');
    assert.equal(
      String(invoke('formatCurrency', {value: 12.3, currency: 'ZZZ', decimals: 99})).startsWith(
        'ZZZ',
      ),
      true,
    );
  });

  it('formats Safari-safe dates, space-separated datetimes, colonless offsets, TR35 literals, and epoch ms', () => {
    const {invoke} = createFunctionTestContext();

    assert.equal(invoke('formatDate', {value: '2026-05-15', format: 'yyyy-MM-dd'}), '2026-05-15');
    assert.equal(
      invoke('formatDate', {value: '2026-05-15 14:05:09', format: 'yyyy-MM-dd HH:mm'}),
      '2026-05-15 14:05',
    );
    assert.equal(
      invoke('formatDate', {value: '2026-06-15T10:30:00+0200', format: 'yyyy-MM-dd HH:mm'}),
      '2026-06-15 10:30',
    );
    assert.equal(
      invoke('formatDate', {value: '2026-06-15T10:30:00+0200', format: 'ISO'}),
      '2026-06-15T08:30:00.000Z',
    );
    assert.equal(
      invoke('formatDate', {value: '2026-06-15T10:30:00-0530', format: 'yyyy-MM-dd HH:mm'}),
      '2026-06-15 10:30',
    );
    assert.equal(
      invoke('formatDate', {value: '2026-06-15T10:30:00-0530', format: 'ISO'}),
      '2026-06-15T16:00:00.000Z',
    );
    assert.equal(
      invoke('formatDate', {value: '2026-05-15T14:05:09z', format: "EEE, MMM d, yyyy 'at' h:mm a"}),
      'Fri, May 15, 2026 at 2:05 PM',
    );
    assert.equal(
      invoke('formatDate', {value: Date.UTC(2026, 4, 15), format: 'yyyy-MM-dd'}),
      '2026-05-15',
    );
    assert.equal(invoke('formatDate', {value: '2026-02-30', format: 'yyyy-MM-dd'}), '');
  });

  it('honors explicit BCP 47 locale configuration', () => {
    const {invoke} = createFunctionTestContext({}, [], {locale: 'es-ES'});

    assert.equal(
      invoke('formatNumber', {value: 12345.6, decimals: 2, grouping: true}),
      '12.345,60',
    );
  });
});

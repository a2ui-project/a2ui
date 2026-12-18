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

import {Catalog} from '@a2ui/web_core/catalog';
import {MessageProcessor} from '@a2ui/web_core/processing';
import {getValue, isSignal, signal} from '@a2ui/web_core/reactivity';
import {DataContext} from '@a2ui/web_core/resolution';

import {FOUNDATION_V1_CATALOG_ID, foundationV1Catalog} from '../v1/index.js';
import {createFormatCurrencyImplementation, FormatStringImplementation} from './formatting.js';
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
    assert.equal(invoke('formatDate', {value: '2026-05-15Z', format: 'yyyy-MM-dd'}), '2026-05-15');
    assert.equal(
      invoke('formatDate', {value: '2026-05-15Z', format: 'ISO'}),
      '2026-05-15T00:00:00.000Z',
    );
    assert.equal(
      invoke('formatDate', {value: '2026-05-15+02:00', format: 'yyyy-MM-dd HH:mm'}),
      '2026-05-15 00:00',
    );
    assert.equal(
      invoke('formatDate', {value: '2026-05-15+02:00', format: 'ISO'}),
      '2026-05-14T22:00:00.000Z',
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

  it('rejects __proto__ arguments in formatString without polluting prototypes', () => {
    const {invokeExpectingError} = createFunctionTestContext();
    const {result, errors} = invokeExpectingError('formatString', {
      value: '${formatNumber(value: 1, __proto__: 2)}',
    });
    assert.equal(result, '');
    assert.ok(errors.length > 0);
    assert.equal(({} as Record<string, unknown>)['__proto__'], Object.prototype);
  });

  it('blocks agent function routing for unknown calls inside formatString', () => {
    const {surface, errors, ctx} = createFunctionTestContext();
    let agentCalls = 0;
    surface.agentFunctionCaller = async () => {
      agentCalls++;
      return 'from-agent';
    };

    const out = ctx.resolveDynamicValue({
      '@call': 'formatString',
      args: {value: 'Result: ${unknownFn()}'},
    });
    assert.equal(out, 'Result: ');
    assert.equal(agentCalls, 0);
    assert.ok(errors.length > 0);
  });

  it('propagates Foundation catalogId to nested calls inside formatString on other-catalog surfaces', () => {
    const otherCatalog = new Catalog('urn:example:other', '1.0', [], []);
    const processor = new MessageProcessor([otherCatalog, foundationV1Catalog]);
    processor.processMessages({
      version: '1.0',
      createSurface: {surfaceId: 'other-surface', catalogId: otherCatalog.id},
    });
    const surface = processor.model.getSurface('other-surface')!;
    const errors: unknown[] = [];
    surface.onError.subscribe(err => {
      errors.push(err);
    });

    const ctx = new DataContext(surface, '/');
    const out = ctx.resolveDynamicValue({
      '@call': 'formatString',
      catalogId: FOUNDATION_V1_CATALOG_ID,
      args: {value: 'Sum is ${add(a: 2, b: 3)}'},
    });
    assert.equal(out, 'Sum is 5');
    assert.deepEqual(errors, []);
  });

  it('handles unset, null, and numeric-string @path bindings through invoke()', () => {
    const {invoke} = createFunctionTestContext({
      nullVal: null,
      numStr: '1234.5',
      decStr: '2',
      dateStr: '2026-05-15',
      countStr: '1',
    });

    assert.equal(invoke('formatString', {value: {'@path': '/missing'}}), '');
    assert.equal(invoke('formatString', {value: {'@path': '/nullVal'}}), '');
    assert.equal(invoke('formatNumber', {value: {'@path': '/missing'}}), '');
    assert.equal(invoke('formatNumber', {value: {'@path': '/nullVal'}}), '');
    assert.equal(
      invoke('formatNumber', {value: {'@path': '/numStr'}, decimals: {'@path': '/decStr'}}),
      '1,234.50',
    );
    assert.equal(invoke('formatCurrency', {value: {'@path': '/missing'}, currency: 'USD'}), '');
    assert.equal(invoke('formatCurrency', {value: {'@path': '/nullVal'}, currency: 'USD'}), '');
    assert.equal(
      invoke('formatCurrency', {
        value: {'@path': '/numStr'},
        currency: 'USD',
        decimals: {'@path': '/decStr'},
      }),
      '$1,234.50',
    );
    assert.equal(invoke('formatDate', {value: {'@path': '/missing'}, format: 'yyyy-MM-dd'}), '');
    assert.equal(invoke('formatDate', {value: {'@path': '/nullVal'}, format: 'yyyy-MM-dd'}), '');
    assert.equal(
      invoke('formatDate', {value: {'@path': '/dateStr'}, format: 'yyyy-MM-dd'}),
      '2026-05-15',
    );
    assert.equal(
      invoke('pluralize', {value: {'@path': '/missing'}, one: 'item', other: 'items'}),
      'items',
    );
    assert.equal(
      invoke('pluralize', {value: {'@path': '/nullVal'}, one: 'item', other: 'items'}),
      'items',
    );
    assert.equal(
      invoke('pluralize', {value: {'@path': '/countStr'}, one: 'item', other: 'items'}),
      'item',
    );
  });

  it('unsubscribes inner part signals on dispose and when a later part throws', () => {
    const {ctx} = createFunctionTestContext({a: 'hi', b: 'world'});
    let unsubCount = 0;

    // Wrap DataContext.prototype.resolveSignal on a derived test context so we
    // can observe inner part subscriptions created by `FormatStringImplementation`.
    const trackedCtx = Object.create(ctx) as DataContext;
    trackedCtx.resolveSignal = (<T>(value: unknown) => {
      const inner = ctx.resolveSignal<T>(value);
      const orig = inner.unsubscribe?.bind(inner);
      inner.unsubscribe = () => {
        unsubCount++;
        orig?.();
      };
      return inner;
    }) as DataContext['resolveSignal'];

    const res = FormatStringImplementation.execute({value: '${/a} ${/b}!'}, trackedCtx);
    assert.ok(isSignal(res));
    assert.equal(getValue(res), 'hi world!');
    assert.equal(unsubCount, 0);

    res.unsubscribe?.();
    assert.equal(unsubCount, 2);

    // If a subsequent part throws during resolveSignal, earlier parts must still be cleaned up.
    let callIdx = 0;
    let throwPathUnsubCount = 0;
    const throwingCtx = Object.create(ctx) as DataContext;
    throwingCtx.resolveSignal = (<T>() => {
      callIdx++;
      if (callIdx === 2) {
        throw new Error('boom');
      }
      const s = signal('ok' as unknown as T);
      s.unsubscribe = () => {
        throwPathUnsubCount++;
      };
      return s;
    }) as DataContext['resolveSignal'];

    assert.throws(
      () => FormatStringImplementation.execute({value: '${/a} ${/b}'}, throwingCtx),
      /boom/,
    );
    assert.equal(throwPathUnsubCount, 1);
  });
});

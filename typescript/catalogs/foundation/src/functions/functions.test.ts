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

import {MessageProcessor, type ProcessableMessage} from '@a2ui/web_core/processing';
import {getValue} from '@a2ui/web_core/reactivity';
import {DataContext} from '@a2ui/web_core/resolution';

import {renderIconElement, resolveIconSizePx, setIconRenderer} from '../icons/icons.js';
import {FOUNDATION_V1_CATALOG_ID} from '../index.js';
import {
  ColumnComponentApi,
  FOUNDATION_V1_SCHEMA_CATALOG,
  TextFieldComponentApi,
} from '../v1/generated_apis.js';
import {
  AdjustValueImplementation,
  OpenUrlImplementation,
  SetValueImplementation,
  ToggleValueImplementation,
} from './actions.js';
import {ClampImplementation} from './arithmetic.js';
import {createFormatCurrencyImplementation} from './formatting.js';
import {FOUNDATION_FUNCTIONS} from './index.js';
import {CompareImplementation, EqualsImplementation} from './logic.js';
import {RegexImplementation} from './validation.js';

const testFunctionCatalog = FOUNDATION_V1_SCHEMA_CATALOG.withEntries(
  [ColumnComponentApi, TextFieldComponentApi],
  [...FOUNDATION_FUNCTIONS],
);

function createTestContext(data: Record<string, unknown> = {}, components: unknown[] = []) {
  const processor = new MessageProcessor([testFunctionCatalog]);
  const messages: ProcessableMessage[] = [
    {
      version: '1.0',
      createSurface: {surfaceId: 'fn-test', catalogId: FOUNDATION_V1_CATALOG_ID},
    },
    {
      version: '1.0',
      updateDataModel: {surfaceId: 'fn-test', path: '/', value: data},
    },
  ];
  if (components.length > 0) {
    messages.push({
      version: '1.0',
      updateComponents: {surfaceId: 'fn-test', components: components as never},
    });
  }
  processor.processMessages(messages);
  const surface = processor.model.getSurface('fn-test')!;
  return {
    processor,
    surface,
    ctx: new DataContext(surface, '/'),
    invoke: (name: string, args: Record<string, unknown>, userActivated = false) =>
      new DataContext(surface, '/').resolveDynamicValue({'@call': name, args}, 0, userActivated),
  };
}

describe('Foundation Catalog (v1) functions', () => {
  it('evaluates validation functions (required, regex, length, numeric, email)', () => {
    const {invoke} = createTestContext();

    assert.deepEqual(invoke('required', {value: 'abc'}), {valid: true});
    assert.deepEqual(invoke('required', {value: ''}), {
      valid: false,
      message: 'This field is required.',
    });

    assert.deepEqual(invoke('regex', {value: '123', pattern: '^\\d+$'}), {valid: true});
    assert.equal(
      (invoke('regex', {value: 'abc', pattern: '^\\d+$'}) as {valid: boolean}).valid,
      false,
    );

    assert.deepEqual(invoke('length', {value: 'abcd', min: 2, max: 5}), {valid: true});
    assert.equal((invoke('length', {value: 'a', min: 2}) as {valid: boolean}).valid, false);
    assert.equal((invoke('length', {value: 'abcdef', max: 5}) as {valid: boolean}).valid, false);

    assert.deepEqual(invoke('numeric', {value: 42, min: 10, max: 50}), {valid: true});
    assert.equal((invoke('numeric', {value: 5, min: 10}) as {valid: boolean}).valid, false);

    assert.deepEqual(invoke('email', {value: 'ada@example.com'}), {valid: true});
    assert.equal((invoke('email', {value: 'not-an-email'}) as {valid: boolean}).valid, false);
  });

  it('evaluates areComponentsValid reactively across surface components', () => {
    const {ctx, surface} = createTestContext({name: '', email: 'bad'}, [
      {
        id: 'root',
        component: 'Column',
        children: ['name_field', 'email_field'],
      },
      {
        id: 'name_field',
        component: 'TextField',
        '@checks': [{condition: {'@call': 'required', args: {value: {'@path': '/name'}}}}],
      },
      {
        id: 'email_field',
        component: 'TextField',
        '@checks': [{condition: {'@call': 'email', args: {value: {'@path': '/email'}}}}],
      },
    ]);

    const validSignal = ctx.resolveSignal({
      '@call': 'areComponentsValid',
      args: {componentIds: ['name_field', 'email_field']},
    });
    assert.equal(getValue(validSignal), false);

    surface.dataModel.set('/name', 'Ada');
    assert.equal(getValue(validSignal), false);

    surface.dataModel.set('/email', 'ada@example.com');
    assert.equal(getValue(validSignal), true);
  });

  it('evaluates formatting functions (formatString, formatNumber, formatCurrency, formatDate, pluralize)', () => {
    const {invoke, ctx} = createTestContext({count: 3, price: 1234.5});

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

  it('evaluates logical and comparison functions (and, or, not, equals, compare, select)', () => {
    const {invoke} = createTestContext();

    assert.equal(invoke('and', {values: [true, {valid: true}]}), true);
    assert.equal(invoke('and', {values: [true, {valid: false}]}), false);
    assert.equal(invoke('or', {values: [false, true]}), true);
    assert.equal(invoke('not', {value: {valid: false}}), true);

    assert.equal(invoke('equals', {a: {x: [1, 2]}, b: {x: [1, 2]}}), true);
    assert.equal(invoke('equals', {a: 1, b: 2}), false);

    assert.equal(invoke('compare', {a: 10, b: 5, op: 'gt'}), true);
    assert.equal(invoke('compare', {a: 5, b: 5, op: 'gte'}), true);
    assert.equal(invoke('compare', {a: 4, b: 5, op: 'lt'}), true);
    assert.equal(invoke('compare', {a: 5, b: 5, op: 'lte'}), true);
    assert.equal(invoke('compare', {a: 5, b: 5, op: 'eq'}), true);
    assert.equal(invoke('compare', {a: 4, b: 5, op: 'neq'}), true);

    assert.equal(invoke('select', {condition: true, then: 'yes', else: 'no'}), 'yes');
    assert.equal(invoke('select', {condition: false, then: 'yes', else: 'no'}), 'no');
  });

  it('evaluates arithmetic and aggregation functions (add, subtract, multiply, divide, round, clamp, aggregate)', () => {
    const {invoke} = createTestContext({
      items: [
        {unitPrice: 10, quantity: 2, selected: true},
        {unitPrice: 5, quantity: 4, selected: false},
        {unitPrice: 20, quantity: 1, selected: true},
      ],
    });

    assert.equal(invoke('add', {a: 4, b: 6}), 10);
    assert.equal(invoke('subtract', {a: 10, b: 3}), 7);
    assert.equal(invoke('multiply', {a: 3, b: 4}), 12);
    assert.equal(invoke('divide', {a: 10, b: 2}), 5);
    assert.equal(invoke('divide', {a: 10, b: 0}), 0);
    assert.equal(invoke('round', {value: 3.14159, decimals: 2}), 3.14);
    assert.equal(invoke('clamp', {value: 120, min: 0, max: 100}), 100);
    assert.equal(invoke('clamp', {value: -5, min: 0, max: 100}), 0);

    assert.equal(
      invoke('aggregate', {
        items: {'@path': '/items'},
        op: 'sum',
        field: 'unitPrice',
        weightField: 'quantity',
      }),
      60,
    );
    assert.equal(
      invoke('aggregate', {items: {'@path': '/items'}, op: 'count', field: 'selected'}),
      2,
    );
    assert.equal(
      invoke('aggregate', {items: {'@path': '/items'}, op: 'avg', field: 'unitPrice'}),
      35 / 3,
    );
    assert.equal(
      invoke('aggregate', {items: {'@path': '/items'}, op: 'min', field: 'unitPrice'}),
      5,
    );
    assert.equal(
      invoke('aggregate', {items: {'@path': '/items'}, op: 'max', field: 'unitPrice'}),
      20,
    );
    assert.equal(invoke('aggregate', {items: [], op: 'sum'}), 0);
  });

  it('evaluates date comparison functions (dateEquals, dateIsBefore, dateIsBeforeOrEqual)', () => {
    const {invoke} = createTestContext();

    assert.equal(invoke('dateEquals', {a: '2026-12-11', b: '2026-12-11'}), true);
    assert.equal(invoke('dateEquals', {a: '2026-12-11', b: '2026-12-12'}), false);
    assert.equal(invoke('dateIsBefore', {a: '2026-12-10', b: '2026-12-11'}), true);
    assert.equal(invoke('dateIsBefore', {a: '2026-12-11', b: '2026-12-11'}), false);
    assert.equal(invoke('dateIsBeforeOrEqual', {a: '2026-12-11', b: '2026-12-11'}), true);
    assert.equal(invoke('dateIsBeforeOrEqual', {a: '2026-12-12', b: '2026-12-11'}), false);
  });

  it('evaluates user-activated actions (setValue, toggleValue, adjustValue, openUrl)', () => {
    const {surface, invoke} = createTestContext({flag: false, count: 5, label: 'old'});

    invoke('setValue', {path: '/label', value: 'new'}, true);
    assert.equal(surface.dataModel.get('/label'), 'new');

    invoke('toggleValue', {path: '/flag'}, true);
    assert.equal(surface.dataModel.get('/flag'), true);

    invoke('adjustValue', {path: '/count', delta: 10, min: 0, max: 12}, true);
    assert.equal(surface.dataModel.get('/count'), 12);

    invoke('adjustValue', {path: '/count', delta: -20, min: 1, max: 12}, true);
    assert.equal(surface.dataModel.get('/count'), 1);

    // Missing, null, or empty paths are safe no-ops and do not create '/undefined' or '/null'.
    const actionCtx = new DataContext(surface, '/');
    for (const badPath of [undefined, null, '']) {
      SetValueImplementation.execute({path: badPath, value: 'oops'}, actionCtx);
      ToggleValueImplementation.execute({path: badPath}, actionCtx);
      AdjustValueImplementation.execute({path: badPath, delta: 1}, actionCtx);
    }
    assert.equal(surface.dataModel.get('/undefined'), undefined);
    assert.equal(surface.dataModel.get('/null'), undefined);

    const prevWindow = (globalThis as {window?: unknown}).window;
    let openedUrl: string | undefined;
    (globalThis as {window?: unknown}).window = {
      location: {href: 'https://a2ui.org/'},
      open: (url: string) => {
        openedUrl = url;
      },
    };
    try {
      invoke('openUrl', {url: 'https://a2ui.org/docs'}, true);
      assert.equal(openedUrl, 'https://a2ui.org/docs');

      // Blocks unsafe schemes, relative URLs, and protocol-relative URLs.
      for (const badUrl of [
        'javascript:alert(1)',
        'data:text/html,<h1>x</h1>',
        '/logout',
        '../admin',
        '//attacker.example/phish',
      ]) {
        openedUrl = undefined;
        assert.throws(() => OpenUrlImplementation.execute({url: badUrl}, createTestContext().ctx));
        assert.equal(openedUrl, undefined);
      }
    } finally {
      (globalThis as {window?: unknown}).window = prevWindow;
    }
  });

  it('handles security, ReDoS, Unicode, calendar rollover, and numeric edge cases', () => {
    const {invoke, ctx} = createTestContext(
      {
        items: [{a: 1}, {a: 2}],
        nullVal: null,
        emptyStr: '',
      },
      [
        {
          id: 'cyclic_a',
          component: 'TextField',
          '@checks': [
            {condition: {'@call': 'areComponentsValid', args: {componentIds: ['cyclic_a']}}},
          ],
        },
      ],
    );

    // Regex ReDoS rejection
    assert.throws(() =>
      RegexImplementation.execute({value: 'aaaaaaaaaa!', pattern: '(a+)+$'}, ctx),
    );

    // Unicode code-point counting and array length checks via canonical length() schema
    assert.deepEqual(invoke('length', {value: '😀', max: 1}), {valid: true});
    assert.equal((invoke('length', {value: '😀😀', max: 1}) as {valid: boolean}).valid, false);
    assert.deepEqual(invoke('length', {value: ['x', 'y'], min: 2, max: 3}), {valid: true});
    assert.equal((invoke('length', {value: ['x'], min: 2}) as {valid: boolean}).valid, false);
    assert.deepEqual(invoke('length', {value: {'@path': '/items'}, min: 2, max: 2}), {valid: true});
    assert.equal(
      (invoke('length', {value: {'@path': '/items'}, min: 3}) as {valid: boolean}).valid,
      false,
    );

    // Cycle guard in areComponentsValid prevents stack overflow
    assert.equal(
      getValue(
        ctx.resolveSignal({
          '@call': 'areComponentsValid',
          args: {componentIds: ['cyclic_a']},
        }),
      ),
      false,
    );

    // formatCurrency respects currency-native decimals when `decimals` is omitted (JPY=0, KWD=3, USD=2)
    assert.equal(invoke('formatCurrency', {value: 1000, currency: 'JPY'}), '¥1,000');
    assert.equal(invoke('formatCurrency', {value: 12.5, currency: 'KWD'}), 'KWD\u00a012.500');
    assert.equal(invoke('formatCurrency', {value: 12.5, currency: 'USD'}), '$12.50');
    assert.equal(
      invoke('formatCurrency', {value: 1000, currency: 'JPY', decimals: 2}),
      '¥1,000.00',
    );

    // formatCurrency returns '' for unresolved/empty currency and falls back cleanly on invalid codes
    const formatCurrency = createFormatCurrencyImplementation();
    assert.equal(formatCurrency.execute({value: 12.5, currency: undefined}, ctx), '');
    assert.equal(formatCurrency.execute({value: 12.5, currency: null}, ctx), '');
    assert.equal(invoke('formatCurrency', {value: 12.5, currency: ''}), '');
    assert.equal(invoke('formatCurrency', {value: 12.5, currency: '   '}), '');
    assert.equal(
      invoke('formatCurrency', {value: 12.5, currency: 'INVALID'}),
      'INVALID\u00a012.50',
    );

    // formatDate accepts Safari-safe date-only strings, space-separated datetimes, and colonless offsets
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

    // formatNumber / formatCurrency clamp out-of-range decimals without throwing RangeError
    assert.equal(invoke('formatNumber', {value: 12.345, decimals: 99}), '12.34500000000000000000');
    assert.equal(invoke('formatNumber', {value: 12.345, decimals: -5}), '12');
    assert.equal(
      String(invoke('formatCurrency', {value: 12.3, currency: 'ZZZ', decimals: 99})).startsWith(
        'ZZZ',
      ),
      true,
    );

    // formatDate preserves TR35 quoted literals, supports EEE/m/s, lowercase z, and epoch ms
    assert.equal(
      invoke('formatDate', {value: '2026-05-15T14:05:09z', format: "EEE, MMM d, yyyy 'at' h:mm a"}),
      'Fri, May 15, 2026 at 2:05 PM',
    );
    assert.equal(
      invoke('formatDate', {value: Date.UTC(2026, 4, 15), format: 'yyyy-MM-dd'}),
      '2026-05-15',
    );
    assert.equal(invoke('formatDate', {value: '2026-02-30', format: 'yyyy-MM-dd'}), '');

    // dates.ts rejects rolled-over invalid calendar dates and trailing garbage
    assert.equal(invoke('dateEquals', {a: '2026-02-30', b: '2026-02-30'}), false);
    assert.equal(invoke('dateIsBefore', {a: '2026-02-30', b: '2026-03-01'}), false);
    assert.equal(invoke('dateEquals', {a: '2026-05-15garbage', b: '2026-05-15'}), false);

    // aggregate blocks prototype traversal (e.g. 'toString')
    assert.equal(
      invoke('aggregate', {items: {'@path': '/items'}, op: 'count', field: 'toString'}),
      0,
    );

    // clamp, round, and compare handle null/empty/NaN safely without coercing to 0
    assert.equal(ClampImplementation.execute({value: 50, min: null, max: 100}, ctx), 50);
    assert.equal(invoke('round', {value: 3.14159, decimals: 500}), 3.14159);
    assert.equal(CompareImplementation.execute({a: null, b: 0, op: 'eq'}, ctx), false);
    assert.equal(CompareImplementation.execute({a: '', b: 0, op: 'eq'}, ctx), false);

    // equals compares Dates by timestamp and handles +0/-0
    assert.equal(EqualsImplementation.execute({a: new Date(0), b: new Date(1000)}, ctx), false);
    assert.equal(EqualsImplementation.execute({a: new Date(1000), b: new Date(1000)}, ctx), true);
    assert.equal(invoke('equals', {a: 0, b: -0}), true);

    // icon helpers resist prototype-property lookups and apply ARIA to custom renderers
    assert.equal(resolveIconSizePx('toString'), 24);
    assert.equal(resolveIconSizePx('constructor'), 24);
    const fakeAttrs = new Map<string, string>();
    const fakeDoc = {
      createElement: () => ({
        className: '',
        style: {fontSize: ''},
        textContent: '',
        hasAttribute: (k: string) => fakeAttrs.has(k),
        setAttribute: (k: string, v: string) => fakeAttrs.set(k, v),
      }),
    } as unknown as Document;
    const protoEl = renderIconElement(fakeDoc, 'toString', 20);
    assert.equal(protoEl.textContent, 'tostring');
    try {
      const customAttrs = new Map<string, string>();
      setIconRenderer(
        () =>
          ({
            hasAttribute: (k: string) => customAttrs.has(k),
            setAttribute: (k: string, v: string) => customAttrs.set(k, v),
          }) as unknown as Element,
      );
      renderIconElement(fakeDoc, 'sys-icon-home', 24, 'Go Home');
      assert.equal(customAttrs.get('role'), 'img');
      assert.equal(customAttrs.get('aria-label'), 'Go Home');
    } finally {
      setIconRenderer(undefined);
    }
  });
});

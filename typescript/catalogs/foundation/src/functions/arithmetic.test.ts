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

import {AggregateImplementation, ClampImplementation} from './arithmetic.js';
import {createFunctionTestContext} from './testing/context.js';

describe('Foundation Catalog (v1) arithmetic and aggregation functions', () => {
  it('evaluates add, subtract, multiply, divide, round, and clamp', () => {
    const {invoke, ctx} = createFunctionTestContext();

    assert.equal(invoke('add', {a: 4, b: 6}), 10);
    assert.equal(invoke('subtract', {a: 10, b: 3}), 7);
    assert.equal(invoke('multiply', {a: 3, b: 4}), 12);
    assert.equal(invoke('divide', {a: 10, b: 2}), 5);
    assert.equal(invoke('divide', {a: 10, b: 0}), 0);
    assert.equal(invoke('round', {value: 3.14159, decimals: 2}), 3.14);
    assert.equal(invoke('round', {value: 3.14159, decimals: 500}), 3.14159);
    assert.equal(invoke('clamp', {value: 120, min: 0, max: 100}), 100);
    assert.equal(invoke('clamp', {value: -5, min: 0, max: 100}), 0);
    assert.equal(ClampImplementation.execute({value: 50, min: null, max: 100}, ctx), 50);
  });

  it('evaluates aggregate across sum, count, avg, min, and max', () => {
    const {invoke} = createFunctionTestContext({
      items: [
        {unitPrice: 10, quantity: 2, selected: true},
        {unitPrice: 5, quantity: 4, selected: false},
        {unitPrice: 20, quantity: 1, selected: true},
      ],
      zeroWeighted: [
        {unitPrice: 10, quantity: 0, selected: false},
        {unitPrice: 20, quantity: 0, selected: false},
      ],
    });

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
    // Weighted average divides weighted sum by total weight (60 / (2 + 4 + 1)).
    assert.equal(
      invoke('aggregate', {
        items: {'@path': '/items'},
        op: 'avg',
        field: 'unitPrice',
        weightField: 'quantity',
      }),
      60 / 7,
    );
    // Boolean weightField acts as 1/0 filter weights: (10*1 + 5*0 + 20*1) / (1 + 0 + 1) = 15.
    assert.equal(
      invoke('aggregate', {
        items: {'@path': '/items'},
        op: 'avg',
        field: 'unitPrice',
        weightField: 'selected',
      }),
      15,
    );
    // Zero total weight returns 0 safely instead of NaN.
    assert.equal(
      invoke('aggregate', {
        items: {'@path': '/zeroWeighted'},
        op: 'avg',
        field: 'unitPrice',
        weightField: 'quantity',
      }),
      0,
    );
    assert.equal(
      invoke('aggregate', {items: {'@path': '/items'}, op: 'min', field: 'unitPrice'}),
      5,
    );
    assert.equal(
      invoke('aggregate', {items: {'@path': '/items'}, op: 'max', field: 'unitPrice'}),
      20,
    );
    // Zero-weighted items are excluded from min/max when weightField is set.
    assert.equal(
      invoke('aggregate', {
        items: {'@path': '/items'},
        op: 'min',
        field: 'unitPrice',
        weightField: 'selected',
      }),
      10,
    );
    assert.equal(
      invoke('aggregate', {
        items: [
          {delta: -10, selected: true},
          {delta: -5, selected: false},
          {delta: -20, selected: true},
        ],
        op: 'max',
        field: 'delta',
        weightField: 'selected',
      }),
      -10,
    );
    assert.equal(invoke('aggregate', {items: [], op: 'sum'}), 0);
  });

  it('blocks prototype traversal in aggregate field extraction', () => {
    const {invoke} = createFunctionTestContext({items: [{a: 1}, {a: 2}]});
    assert.equal(
      invoke('aggregate', {items: {'@path': '/items'}, op: 'count', field: 'toString'}),
      0,
    );
  });

  it('does not re-interpret already-resolved objects containing a path key in aggregate', () => {
    const {invoke, ctx} = createFunctionTestContext({
      items: [{a: 1}, {a: 2}],
      bindingShaped: {'@path': '/items'},
    });

    assert.equal(invoke('aggregate', {items: {'@path': '/bindingShaped'}, op: 'count'}), 0);
    assert.equal(AggregateImplementation.execute({items: {path: '/items'}, op: 'count'}, ctx), 0);
  });

  it('handles unset, null, and numeric-string @path bindings through invoke()', () => {
    const {invoke} = createFunctionTestContext({
      nullVal: null,
      aStr: '10',
      bStr: '2',
      valStr: '3.14159',
      decStr: '2',
      minStr: '0',
      maxStr: '5',
    });

    assert.equal(invoke('add', {a: {'@path': '/aStr'}, b: {'@path': '/bStr'}}), 12);
    assert.equal(Number.isNaN(invoke('add', {a: {'@path': '/missing'}, b: 5})), true);
    assert.equal(Number.isNaN(invoke('add', {a: {'@path': '/nullVal'}, b: 5})), true);

    assert.equal(invoke('subtract', {a: {'@path': '/aStr'}, b: {'@path': '/bStr'}}), 8);
    assert.equal(invoke('multiply', {a: {'@path': '/aStr'}, b: {'@path': '/bStr'}}), 20);
    assert.equal(invoke('divide', {a: {'@path': '/aStr'}, b: {'@path': '/bStr'}}), 5);
    assert.equal(invoke('divide', {a: {'@path': '/aStr'}, b: {'@path': '/nullVal'}}), 0);

    assert.equal(
      invoke('round', {value: {'@path': '/valStr'}, decimals: {'@path': '/decStr'}}),
      3.14,
    );
    assert.equal(invoke('round', {value: {'@path': '/missing'}}), 0);
    assert.equal(invoke('round', {value: {'@path': '/nullVal'}}), 0);

    assert.equal(
      invoke('clamp', {
        value: {'@path': '/aStr'},
        min: {'@path': '/minStr'},
        max: {'@path': '/maxStr'},
      }),
      5,
    );
    assert.equal(invoke('clamp', {value: {'@path': '/missing'}, min: 0, max: 10}), 0);
    assert.equal(invoke('clamp', {value: 5, min: {'@path': '/nullVal'}, max: 10}), 5);

    assert.equal(invoke('aggregate', {items: {'@path': '/missing'}, op: 'count'}), 0);
    assert.equal(invoke('aggregate', {items: {'@path': '/nullVal'}, op: 'sum'}), 0);
  });
});

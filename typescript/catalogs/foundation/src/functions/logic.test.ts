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

import {CompareImplementation, EqualsImplementation} from './logic.js';
import {createFunctionTestContext} from './testing/context.js';

describe('Foundation Catalog (v1) logic and comparison functions', () => {
  it('evaluates and, or, not, equals, compare, and select', () => {
    const {invoke} = createFunctionTestContext();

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

  it('handles null/empty compare guards, Date timestamp equality, and +0/-0', () => {
    const {invoke, ctx} = createFunctionTestContext();

    assert.equal(CompareImplementation.execute({a: null, b: 0, op: 'eq'}, ctx), false);
    assert.equal(CompareImplementation.execute({a: '', b: 0, op: 'eq'}, ctx), false);
    assert.equal(EqualsImplementation.execute({a: new Date(0), b: new Date(1000)}, ctx), false);
    assert.equal(EqualsImplementation.execute({a: new Date(1000), b: new Date(1000)}, ctx), true);
    assert.equal(invoke('equals', {a: 0, b: -0}), true);
  });

  it('handles unset, null, and numeric-string @path bindings through invoke()', () => {
    const {invoke} = createFunctionTestContext({
      nullVal: null,
      aStr: '10',
      bStr: '5',
      fallbackStr: 'none',
    });

    assert.equal(invoke('equals', {a: {'@path': '/missing'}, b: {'@path': '/missing'}}), true);
    assert.equal(invoke('equals', {a: {'@path': '/nullVal'}, b: null}), true);
    assert.equal(invoke('equals', {a: {'@path': '/nullVal'}, b: {'@path': '/missing'}}), false);

    assert.equal(invoke('compare', {a: {'@path': '/aStr'}, b: {'@path': '/bStr'}, op: 'gt'}), true);
    assert.equal(invoke('compare', {a: {'@path': '/missing'}, b: 0, op: 'eq'}), false);
    assert.equal(invoke('compare', {a: {'@path': '/nullVal'}, b: 0, op: 'eq'}), false);

    assert.equal(
      invoke('select', {
        condition: true,
        then: {'@path': '/missing'},
        else: {'@path': '/fallbackStr'},
      }),
      undefined,
    );
    assert.equal(
      invoke('select', {
        condition: false,
        then: 'yes',
        else: {'@path': '/nullVal'},
      }),
      null,
    );
  });
});

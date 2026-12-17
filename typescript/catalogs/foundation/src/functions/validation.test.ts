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

import {A2uiExpressionError} from '@a2ui/web_core/errors';
import {getValue} from '@a2ui/web_core/reactivity';

import {createFunctionTestContext} from './testing/context.js';
import {RegexImplementation} from './validation.js';

describe('Foundation Catalog (v1) validation functions', () => {
  it('evaluates required, regex, length, numeric, and email', () => {
    const {invoke} = createFunctionTestContext();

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

  it('rejects ReDoS patterns and non-string/null regex patterns', () => {
    const {ctx} = createFunctionTestContext();

    assert.throws(
      () => RegexImplementation.execute({value: 'aaaaaaaaaa!', pattern: '(a+)+$'}, ctx),
      A2uiExpressionError,
    );
    for (const badPattern of [null, undefined, 123]) {
      assert.throws(
        () => RegexImplementation.execute({value: 'null', pattern: badPattern}, ctx),
        A2uiExpressionError,
      );
    }
  });

  it('counts Unicode code points and array lengths via length()', () => {
    const {invoke} = createFunctionTestContext({items: [{a: 1}, {a: 2}]});

    assert.deepEqual(invoke('length', {value: '😀', max: 1}), {valid: true});
    assert.equal((invoke('length', {value: '😀😀', max: 1}) as {valid: boolean}).valid, false);
    assert.deepEqual(invoke('length', {value: ['x', 'y'], min: 2, max: 3}), {valid: true});
    assert.equal((invoke('length', {value: ['x'], min: 2}) as {valid: boolean}).valid, false);
    assert.deepEqual(invoke('length', {value: {'@path': '/items'}, min: 2, max: 2}), {valid: true});
    assert.equal(
      (invoke('length', {value: {'@path': '/items'}, min: 3}) as {valid: boolean}).valid,
      false,
    );
  });

  it('evaluates areComponentsValid reactively and guards against validation cycles', () => {
    const {ctx, surface} = createFunctionTestContext({name: '', email: 'bad'}, [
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
      {
        id: 'cyclic_a',
        component: 'TextField',
        '@checks': [
          {condition: {'@call': 'areComponentsValid', args: {componentIds: ['cyclic_a']}}},
        ],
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

    assert.equal(
      getValue(
        ctx.resolveSignal({
          '@call': 'areComponentsValid',
          args: {componentIds: ['cyclic_a']},
        }),
      ),
      false,
    );
  });
});

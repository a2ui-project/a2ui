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

import {MAX_REGEX_VALUE_CODE_POINTS} from '@a2ui/web_core';
import {A2uiExpressionError} from '@a2ui/web_core/errors';
import {getValue} from '@a2ui/web_core/reactivity';

import {createFunctionTestContext} from './testing/context.js';
import {
  AreComponentsValidImplementation,
  exceedsMaxRegexValueLength,
  RegexImplementation,
  tryCompileSafeRegex,
} from './validation.js';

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

  it('treats warning and info validation severities as passing in areComponentsValid', () => {
    const {ctx, surface} = createFunctionTestContext(
      {
        warnCheck: {valid: false, severity: 'warning', message: 'Weak password'},
        infoCheck: {valid: false, severity: 'info', message: 'Optional suggestion'},
        errCheck: {valid: false, severity: 'error', message: 'Explicit error'},
        defaultErrCheck: {valid: false, message: 'Omitted severity defaults to error'},
      },
      [
        {id: 'root', component: 'Column', children: ['warn_f', 'info_f', 'err_f', 'default_f']},
        {id: 'warn_f', component: 'TextField', '@checks': [{condition: {'@path': '/warnCheck'}}]},
        {id: 'info_f', component: 'TextField', '@checks': [{condition: {'@path': '/infoCheck'}}]},
        {id: 'err_f', component: 'TextField', '@checks': [{condition: {'@path': '/errCheck'}}]},
        {
          id: 'default_f',
          component: 'TextField',
          '@checks': [{condition: {'@path': '/defaultErrCheck'}}],
        },
      ],
    );

    const warnInfoSig = ctx.resolveSignal({
      '@call': 'areComponentsValid',
      args: {componentIds: ['warn_f', 'info_f']},
    });
    assert.equal(getValue(warnInfoSig), true);

    const errSig = ctx.resolveSignal({
      '@call': 'areComponentsValid',
      args: {componentIds: ['warn_f', 'err_f']},
    });
    assert.equal(getValue(errSig), false);

    const defaultErrSig = ctx.resolveSignal({
      '@call': 'areComponentsValid',
      args: {componentIds: ['info_f', 'default_f']},
    });
    assert.equal(getValue(defaultErrSig), false);

    surface.dataModel.set('/errCheck', {valid: true, severity: 'error'});
    assert.equal(getValue(errSig), true);

    warnInfoSig.unsubscribe?.();
    errSig.unsubscribe?.();
    defaultErrSig.unsubscribe?.();
  });

  it('does not re-subscribe rule signals on repeated data updates in areComponentsValid', () => {
    const {ctx, surface} = createFunctionTestContext({name: ''}, [
      {id: 'root', component: 'Column', children: ['name_field']},
      {
        id: 'name_field',
        component: 'TextField',
        '@checks': [{condition: {'@call': 'required', args: {value: {'@path': '/name'}}}}],
      },
    ]);

    let resolveSignalCalls = 0;
    const origResolveSignal = ctx.resolveSignal.bind(ctx);
    ctx.resolveSignal = ((...args: Parameters<typeof origResolveSignal>) => {
      resolveSignalCalls++;
      return origResolveSignal(...args);
    }) as typeof ctx.resolveSignal;

    const resultSig = AreComponentsValidImplementation.execute(
      {componentIds: ['name_field']},
      ctx,
    ) as ReturnType<typeof origResolveSignal>;
    assert.equal(resolveSignalCalls, 1);
    assert.equal(getValue(resultSig), false);

    surface.dataModel.set('/name', 'Ada');
    assert.equal(getValue(resultSig), true);
    surface.dataModel.set('/name', '');
    assert.equal(getValue(resultSig), false);
    assert.equal(resolveSignalCalls, 1);

    resultSig.unsubscribe?.();
  });

  it('ignores pre-1.0 bare checks properties in areComponentsValid', () => {
    const {ctx, surface} = createFunctionTestContext({name: ''}, [
      {id: 'root', component: 'Column', children: ['plain_field']},
      {id: 'plain_field', component: 'TextField'},
    ]);
    const comp = surface.componentsModel.get('plain_field')!;
    comp.properties['checks'] = [
      {condition: {'@call': 'required', args: {value: {'@path': '/name'}}}},
    ];

    const sig = ctx.resolveSignal({
      '@call': 'areComponentsValid',
      args: {componentIds: ['plain_field']},
    });
    assert.equal(getValue(sig), true);
    sig.unsubscribe?.();
  });

  it('provides zero-allocation regex length cap and safe regex compiler helpers', () => {
    assert.equal(exceedsMaxRegexValueLength('a'.repeat(MAX_REGEX_VALUE_CODE_POINTS)), false);
    assert.equal(exceedsMaxRegexValueLength('a'.repeat(MAX_REGEX_VALUE_CODE_POINTS + 1)), true);
    assert.equal(exceedsMaxRegexValueLength('😀'.repeat(MAX_REGEX_VALUE_CODE_POINTS)), false);
    assert.equal(exceedsMaxRegexValueLength('😀'.repeat(MAX_REGEX_VALUE_CODE_POINTS + 1)), true);
    assert.equal(exceedsMaxRegexValueLength('a'.repeat(MAX_REGEX_VALUE_CODE_POINTS * 2 + 1)), true);

    const safe = tryCompileSafeRegex('^\\d+$');
    assert.ok(safe instanceof RegExp);
    assert.equal(safe.test('12345'), true);
    assert.equal(tryCompileSafeRegex('(a+)+$'), undefined);
    assert.equal(tryCompileSafeRegex('[unclosed'), undefined);
  });

  it('handles unset, null, and numeric-string @path bindings through invoke()', () => {
    const {invoke} = createFunctionTestContext({
      nullVal: null,
      numStr: '42.5',
      emptyStr: '',
      emailStr: 'ada@example.com',
    });

    assert.equal(
      (invoke('required', {value: {'@path': '/missing'}}) as {valid: boolean}).valid,
      false,
    );
    assert.equal(
      (invoke('required', {value: {'@path': '/nullVal'}}) as {valid: boolean}).valid,
      false,
    );
    assert.equal(
      (invoke('regex', {value: {'@path': '/missing'}, pattern: '^\\d+$'}) as {valid: boolean})
        .valid,
      false,
    );
    assert.equal(
      (invoke('regex', {value: {'@path': '/nullVal'}, pattern: '^$'}) as {valid: boolean}).valid,
      true,
    );
    assert.equal(
      (invoke('length', {value: {'@path': '/missing'}, min: 1}) as {valid: boolean}).valid,
      false,
    );
    assert.equal(
      (invoke('length', {value: {'@path': '/nullVal'}, max: 5}) as {valid: boolean}).valid,
      true,
    );
    assert.equal(
      (invoke('numeric', {value: {'@path': '/missing'}, min: 0}) as {valid: boolean}).valid,
      false,
    );
    assert.equal(
      (invoke('numeric', {value: {'@path': '/nullVal'}, min: 0}) as {valid: boolean}).valid,
      false,
    );
    assert.deepEqual(invoke('numeric', {value: {'@path': '/numStr'}, min: 10, max: 50}), {
      valid: true,
    });
    assert.equal(
      (invoke('email', {value: {'@path': '/missing'}}) as {valid: boolean}).valid,
      false,
    );
    assert.equal(
      (invoke('email', {value: {'@path': '/nullVal'}}) as {valid: boolean}).valid,
      false,
    );
    assert.deepEqual(invoke('email', {value: {'@path': '/emailStr'}}), {valid: true});
  });
});

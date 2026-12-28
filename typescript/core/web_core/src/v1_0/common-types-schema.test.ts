/*
 * Copyright 2024 Google LLC
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     https://www.apache.org/licenses/LICENSE-2.0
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
  DataBindingSchema,
  DynamicValueSchema,
  FunctionCallSchema,
  IndexSystemFunctionSchema,
} from './schema/common-types.js';
import {
  DynamicValueSchema as V09DynamicValueSchema,
  FunctionCallSchema as V09FunctionCallSchema,
} from '../v0_9/schema/common-types.js';

/** Parses `value` and returns the parsed data, or undefined when rejected. */
function parsed(
  schema: {safeParse(value: unknown): {success: boolean; data?: unknown}},
  value: unknown,
) {
  const result = schema.safeParse(value);
  return result.success ? result.data : undefined;
}

describe('v1.0 common type schemas are closed', () => {
  it('FunctionCall accepts @call, catalogId and args and rejects any other key', () => {
    assert.deepStrictEqual(parsed(FunctionCallSchema, {'@call': 'x'}), {'@call': 'x'});
    const call = {'@call': 'x', catalogId: 'c', args: {a: 1}};
    assert.deepStrictEqual(parsed(FunctionCallSchema, call), call);
    assert.strictEqual(parsed(FunctionCallSchema, {'@call': 'x', bogus: 1}), undefined);
    assert.strictEqual(parsed(FunctionCallSchema, {'@call': 'x', '@path': '/a'}), undefined);
    assert.strictEqual(parsed(FunctionCallSchema, {catalogId: 'c'}), undefined);
  });

  it('FunctionCall rejects both @call and call', () => {
    assert.deepStrictEqual(parsed(FunctionCallSchema, {call: 'x'}), {call: 'x'});
    assert.strictEqual(parsed(FunctionCallSchema, {'@call': 'x', call: 'y'}), undefined);
  });

  it('DataBinding rejects a key beside the path', () => {
    assert.deepStrictEqual(parsed(DataBindingSchema, {'@path': '/a'}), {'@path': '/a'});
    assert.strictEqual(parsed(DataBindingSchema, {'@path': '/a', extra: 1}), undefined);
    assert.strictEqual(parsed(DataBindingSchema, {}), undefined);
  });

  it('DataBinding rejects both @path and path', () => {
    assert.deepStrictEqual(parsed(DataBindingSchema, {path: '/a'}), {path: '/a'});
    assert.strictEqual(parsed(DataBindingSchema, {'@path': '/a', path: '/b'}), undefined);
  });

  it('IndexSystemFunction requires @call to be @index and closes args', () => {
    assert.deepStrictEqual(parsed(IndexSystemFunctionSchema, {'@call': '@index'}), {
      '@call': '@index',
    });
    assert.deepStrictEqual(
      parsed(IndexSystemFunctionSchema, {'@call': '@index', args: {offset: 1}}),
      {
        '@call': '@index',
        args: {offset: 1},
      },
    );
    assert.strictEqual(parsed(IndexSystemFunctionSchema, {}), undefined);
    assert.strictEqual(parsed(IndexSystemFunctionSchema, {'@call': 'now'}), undefined);
    assert.strictEqual(
      parsed(IndexSystemFunctionSchema, {'@call': '@index', args: {offset: 1, step: 2}}),
      undefined,
    );
  });

  it('IndexSystemFunction rejects both @call and call', () => {
    assert.deepStrictEqual(parsed(IndexSystemFunctionSchema, {call: '@index'}), {call: '@index'});
    assert.strictEqual(
      parsed(IndexSystemFunctionSchema, {'@call': '@index', call: '@index'}),
      undefined,
    );
  });

  it('DynamicValue takes an object as a literal only when no key starts with a single @', () => {
    for (const literal of [{label: 'x'}, {path: '/a'}, {'@@path': '/a'}, {}]) {
      assert.deepStrictEqual(parsed(DynamicValueSchema, literal), literal);
    }
    assert.deepStrictEqual(parsed(DynamicValueSchema, {'@path': '/a'}), {'@path': '/a'});
    assert.deepStrictEqual(parsed(DynamicValueSchema, {'@call': 'now'}), {'@call': 'now'});
    for (const rejected of [
      {'@path': '/a', extra: 1},
      {'@call': 'now', '@path': '/a'},
      {'@call': 'now', '@path': '/a', extra: 1},
      {'@path': '/a', path: '/b'},
      {'@call': 'now', call: 'now'},
      {'@unknown': 1},
      {'@': 1},
    ]) {
      assert.strictEqual(parsed(DynamicValueSchema, rejected), undefined, JSON.stringify(rejected));
    }
  });
});

describe('v0.9 common type schemas are closed', () => {
  it('FunctionCall accepts call, args and returnType as written and rejects any other key', () => {
    assert.deepStrictEqual(parsed(V09FunctionCallSchema, {call: 'x'}), {call: 'x'});
    const call = {call: 'x', args: {a: 1}, returnType: 'string'};
    assert.deepStrictEqual(parsed(V09FunctionCallSchema, call), call);
    assert.strictEqual(parsed(V09FunctionCallSchema, {call: 'x', bogus: 1}), undefined);
  });

  it('DynamicValue rejects an object that is neither a binding nor a call, or mixes both', () => {
    assert.deepStrictEqual(parsed(V09DynamicValueSchema, {path: '/a'}), {path: '/a'});
    assert.deepStrictEqual(parsed(V09DynamicValueSchema, {call: 'now'}), {call: 'now'});
    for (const rejected of [{label: 'x'}, {call: 'now', path: '/a'}, {path: '/a', extra: 1}]) {
      assert.strictEqual(
        parsed(V09DynamicValueSchema, rejected),
        undefined,
        JSON.stringify(rejected),
      );
    }
  });
});

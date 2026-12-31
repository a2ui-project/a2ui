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

import * as assert from 'node:assert';
import {describe, it, beforeEach} from 'node:test';
import {DataModel, MAX_ARRAY_INDEX} from './data-model.js';
import {A2uiDataError} from '../errors.js';

describe('DataModel', () => {
  let model: DataModel;

  beforeEach(() => {
    model = new DataModel({
      user: {
        name: 'Alice',
        settings: {
          theme: 'dark',
        },
      },
      items: ['a', 'b', 'c'],
    });
  });

  it('removes keys when value is undefined', () => {
    model.set('/user/name', undefined);
    assert.strictEqual(model.get('/user/name'), undefined);
    assert.strictEqual(Object.keys(model.get('/user')).includes('name'), false);
  });

  it('removes keys when value is null unless preserveNull is set', () => {
    model.set('/user/name', null);
    assert.strictEqual(Object.keys(model.get('/user')).includes('name'), false);

    model.set('/user/nickname', null, true);
    assert.strictEqual(model.get('/user/nickname'), null);
    assert.strictEqual(Object.keys(model.get('/user')).includes('nickname'), true);

    model.set('/items/1', null, true);
    assert.deepStrictEqual(model.get('/items'), ['a', null, 'c']);
  });

  it('leaves a value returned earlier unchanged when a path below it is set', () => {
    const root = model.get('/');
    const user = model.get('/user');
    model.set('/user/settings/theme', 'light');
    assert.strictEqual(root.user.settings.theme, 'dark');
    assert.strictEqual(user.settings.theme, 'dark');
    assert.strictEqual(model.get('/user/settings/theme'), 'light');
  });

  it('keeps non-plain objects on the set path', () => {
    const date = new Date(0);
    model.set('/when', date);
    model.set('/when/label', 'epoch');
    assert.strictEqual(model.get('/when'), date);
    assert.strictEqual(model.get('/when/label'), 'epoch');
  });

  // --- Subscriptions (TS-specific Subscription API) ---

  it('returns a subscription object', () => {
    model.set('/a', 1);
    let updatedValue: number | undefined;
    const sub = model.subscribe<number>('/a', val => (updatedValue = val));
    assert.strictEqual(sub.value, 1);

    model.set('/a', 2);
    assert.strictEqual(sub.value, 2);
    assert.strictEqual(updatedValue, 2);

    sub.unsubscribe();
    // Verify listener removed
    model.set('/a', 3);
    assert.strictEqual(updatedValue, 2);
  });

  it('allows unsubscribing individual listeners', () => {
    let callCount1 = 0;
    let callCount2 = 0;

    const sub1 = model.subscribe('/user/name', () => callCount1++);
    const sub2 = model.subscribe('/user/name', () => callCount2++);

    sub1.unsubscribe();

    model.set('/user/name', 'Frank');

    assert.strictEqual(callCount1, 0); // sub1 was unsubscribed
    assert.strictEqual(callCount2, 1); // sub2 still active
    assert.strictEqual(sub2.value, 'Frank');

    sub2.unsubscribe(); // Should clear the internal map set
    model.set('/user/name', 'Grace');
    assert.strictEqual(callCount2, 1); // still 1
  });

  it('handles updates to undefined', () => {
    model.set('/foo', 'bar');
    let val: any = 'initial';
    const sub = model.subscribe('/foo', v => (val = v));

    model.set('/foo', undefined);
    assert.strictEqual(sub.value, undefined);
    assert.strictEqual(val, undefined);
  });

  it('throws when path is null or undefined', () => {
    assert.throws(() => model.get(null as any), /Path cannot be null or undefined/);
    assert.throws(() => model.get(undefined as any), /Path cannot be null or undefined/);
    assert.throws(() => model.set(null as any, 'value'), /Path cannot be null or undefined/);
    assert.throws(() => model.set(undefined as any, 'value'), /Path cannot be null or undefined/);
  });

  it('calculates descendants against root path', () => {
    // This explicitly hits an internal method branch where parentPath === "/"
    const isDescendant = (model as any).isDescendant.bind(model);
    assert.strictEqual(isDescendant('/user', '/'), true);
    assert.strictEqual(isDescendant('/', '/'), false);
  });

  // --- Security Tests: Prototype Pollution Protection on TS-specific APIs ---

  it('prevents prototype pollution via __proto__, constructor, and prototype in getSignal and subscribe', () => {
    for (const badPath of [
      '/__proto__/polluted',
      '/constructor/prototype/polluted',
      '/user/prototype/polluted',
    ]) {
      assert.throws(() => model.getSignal(badPath), A2uiDataError);
      assert.throws(() => model.subscribe(badPath, () => {}), A2uiDataError);
    }
    assert.strictEqual(({} as any).polluted, undefined);
  });

  it('notifies bound signals without unbounded array clone overhead', () => {
    let notifiedVal: any = null;
    const sub = model.subscribe<any[]>('/items', v => (notifiedVal = v));

    model.set('/items/500', 'test_val');
    assert.strictEqual(model.get('/items/500'), 'test_val');
    assert.ok(Array.isArray(notifiedVal));
    assert.strictEqual(notifiedVal[500], 'test_val');

    sub.unsubscribe();
  });

  it('keeps a JSON-parsed __proto__ key as an inert own property', () => {
    const model = new DataModel();
    model.set('/u', JSON.parse('{"name":"x","__proto__":{"isAdmin":true}}'));
    const stored = model.get('/u') as Record<string, unknown>;
    assert.strictEqual(Object.getPrototypeOf(stored), Object.prototype);
    assert.strictEqual((stored as {isAdmin?: unknown}).isAdmin, undefined);
    assert.ok(Object.hasOwn(stored, '__proto__'));
    assert.deepStrictEqual(Object.keys(stored), ['name', '__proto__']);
  });

  it('keeps a JSON-parsed __proto__ key in initial data inert', () => {
    const model = new DataModel(JSON.parse('{"__proto__":{"polluted":true}}'));
    const root = model.get('/') as Record<string, unknown>;
    assert.strictEqual((root as {polluted?: unknown}).polluted, undefined);
    assert.ok(Object.hasOwn(root, '__proto__'));
  });

  it('returns any from an untyped get, so an overloaded callee does not infer from it', () => {
    // The assertion is the build: if an untyped `get` infers its result type
    // from the context, `check` resolves to the first overload and
    // `.isFalse` does not exist on `Other`.
    interface Other {
      other: true;
    }
    function check(actual: Other): {isOther(): boolean};
    function check<T>(actual: T): {isFalse(): boolean};
    function check(actual: unknown) {
      return {isOther: () => true, isFalse: () => actual === false};
    }

    model.set('/flag', false);
    assert.strictEqual(check(model.get('/flag')).isFalse(), true);
    const typed: string = model.get<string>('/user/name');
    assert.strictEqual(typed, 'Alice');
  });

  // --- Atomic writes when path validation fails (#4628) ---

  // Regression cases that left partial mutations before detached subtree assembly.
  for (const {name, initial, path, value = 'x', preserveNull = false} of [
    {name: 'deep auto-vivified array', initial: {}, path: `/a/newArray/${MAX_ARRAY_INDEX + 1}`},
    {
      name: 'deep auto-vivified array with trailing segment',
      initial: {},
      path: `/a/newArray/${MAX_ARRAY_INDEX + 1}/field`,
    },
    {
      name: 'null intermediate object slot',
      initial: {user: null},
      path: `/user/items/${MAX_ARRAY_INDEX + 1}`,
    },
    {
      name: 'nested array past end of existing array',
      initial: {items: ['a']},
      path: `/items/5/nested/${MAX_ARRAY_INDEX + 1}`,
    },
    {
      name: 'null element in existing array',
      initial: {items: [null]},
      path: `/items/0/nested/${MAX_ARRAY_INDEX + 1}`,
    },
    {
      name: 'multi-dimensional auto-vivified arrays',
      initial: {},
      path: `/a/0/${MAX_ARRAY_INDEX + 1}`,
    },
    {
      name: 'preserveNull write on over-limit deep path',
      initial: {},
      path: `/a/newArray/${MAX_ARRAY_INDEX + 1}`,
      value: null,
      preserveNull: true,
    },
    {
      name: 'array root with nested over-limit array',
      initial: ['a'] as unknown as Record<string, unknown>,
      path: `/5/nested/${MAX_ARRAY_INDEX + 1}`,
    },
    {
      name: 'null root with nested over-limit array',
      initial: null as unknown as Record<string, unknown>,
      path: `/a/${MAX_ARRAY_INDEX + 1}`,
    },
  ] as Array<{
    name: string;
    initial: Record<string, unknown>;
    path: string;
    value?: unknown;
    preserveNull?: boolean;
  }>) {
    it(`leaves data unchanged and skips notifications on over-limit path (${name})`, () => {
      const dm = new DataModel(initial);
      const root = dm.get('/');
      let notifications = 0;
      const sub = dm.subscribe('/', () => notifications++);

      assert.throws(
        () => dm.set(path, value, preserveNull),
        (err: unknown) => err instanceof A2uiDataError && err.path === path,
      );

      assert.strictEqual(dm.get('/'), root);
      assert.deepStrictEqual(dm.get('/'), initial);
      if (Array.isArray(initial)) {
        assert.strictEqual((dm.get('/') as unknown[]).length, initial.length);
      } else if (initial !== null && Array.isArray(initial['items'])) {
        assert.strictEqual((dm.get('/items') as unknown[]).length, initial['items'].length);
      }
      assert.strictEqual(notifications, 0);
      sub.unsubscribe();
    });
  }

  // Behavior guards preserving existing semantics for numeric object keys,
  // boundary indices, inherited prototype names, and primitive traversal.
  it('allows numeric keys over MAX_ARRAY_INDEX on existing objects and absent roots, and exact MAX_ARRAY_INDEX on arrays', () => {
    const over = String(MAX_ARRAY_INDEX + 1);
    const dm = new DataModel({a: {}});

    dm.set(`/a/${over}`, 'nested');
    dm.set(`/${over}`, 'root');
    assert.strictEqual(dm.get(`/a/${over}`), 'nested');
    assert.strictEqual(dm.get(`/${over}`), 'root');

    dm.set(`/b/arr/${MAX_ARRAY_INDEX}`, 'boundary');
    assert.strictEqual(dm.get(`/b/arr/${MAX_ARRAY_INDEX}`), 'boundary');

    const nullRoot = new DataModel(null as unknown as Record<string, unknown>);
    nullRoot.set(`/${over}`, 'ok');
    assert.deepStrictEqual(nullRoot.get('/'), {[over]: 'ok'});
  });

  it('rejects invalid paths through numeric object keys, inherited prototype names, and primitives without mutating', () => {
    const over = MAX_ARRAY_INDEX + 1;
    const guards: Array<{initial: Record<string, unknown>; path: string}> = [
      {initial: {a: {[String(over)]: null}}, path: `/a/${over}/${over + 1}`},
      {initial: {}, path: `/toString/${over}`},
      {initial: {a: 'primitive'}, path: `/a/b/${over}`},
    ];

    for (const {initial, path} of guards) {
      const dm = new DataModel(initial);
      let notifications = 0;
      const sub = dm.subscribe('/', () => notifications++);

      assert.throws(
        () => dm.set(path, 'x'),
        (err: unknown) => err instanceof A2uiDataError && err.path === path,
      );
      assert.deepStrictEqual(dm.get('/'), initial);
      assert.strictEqual(Object.hasOwn(dm.get('/') as object, 'toString'), false);
      assert.strictEqual(notifications, 0);
      sub.unsubscribe();
    }
  });
});

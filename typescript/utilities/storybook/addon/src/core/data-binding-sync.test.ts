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

import {describe, expect, it} from 'vitest';

import {
  classifyMessageUpdate,
  computeBoundArgUpdates,
  extractRootPathBindings,
  jsonEqual,
  readJsonPointer,
} from './data-binding-sync.js';

describe('data-binding-sync', () => {
  it('reads A2UI data paths across root, nested objects, arrays, and escaped keys', () => {
    const doc = {
      checked: true,
      nested: {items: ['a', 'b']},
      'a/b': {'c~d': 42},
    };
    expect(readJsonPointer(doc, '')).toEqual(doc);
    expect(readJsonPointer(doc, '/')).toEqual(doc);
    expect(readJsonPointer(doc, '/checked')).toBe(true);
    expect(readJsonPointer(doc, '/nested/items/1')).toBe('b');
    expect(readJsonPointer(doc, '/a~1b/c~0d')).toBe(42);
    expect(readJsonPointer(doc, '/missing')).toBeUndefined();
    expect(readJsonPointer(doc, 'relative')).toBeUndefined();
  });

  it('extracts root component @path bindings and computes only changed known args', () => {
    const messages = [
      {
        version: '1.0',
        updateComponents: {
          surfaceId: 's',
          components: [
            {
              id: 'root',
              component: 'Checkbox',
              checked: {'@path': '/checked'},
              indeterminate: {'@path': '/indeterminate'},
              label: 'Accept terms',
            },
            {
              id: 'other',
              component: 'Text',
              text: {'@path': '/ignored'},
            },
          ],
        },
      },
    ];
    const bindings = extractRootPathBindings(messages);
    expect(bindings.get('checked')).toBe('/checked');
    expect(bindings.get('indeterminate')).toBe('/indeterminate');
    expect(bindings.has('label')).toBe(false);
    expect(bindings.has('text')).toBe(false);

    const updates = computeBoundArgUpdates(
      bindings,
      {checked: true, indeterminate: false},
      {checked: false, indeterminate: true},
    );
    expect(updates).toEqual({checked: true, indeterminate: false});

    // Returns undefined when live DataModel already matches story args.
    expect(
      computeBoundArgUpdates(
        bindings,
        {checked: true, indeterminate: false},
        {checked: true, indeterminate: false},
      ),
    ).toBeUndefined();

    // Explicit sync keys are allowed even when absent from initial story args.
    expect(
      computeBoundArgUpdates(
        new Map([['customArg', '/checked']]),
        {checked: true},
        {},
        new Set(['customArg']),
      ),
    ).toEqual({customArg: true});
  });

  it('classifies structural reloads vs data-model-only patches vs already-synced echoes', () => {
    const base = [
      {version: '1.0', createSurface: {surfaceId: 's', catalogId: 'c'}},
      {
        version: '1.0',
        updateComponents: {
          surfaceId: 's',
          components: [{id: 'root', component: 'Slider', value: {'@path': '/val'}}],
        },
      },
      {version: '1.0', updateDataModel: {surfaceId: 's', path: '/', value: {val: 35}}},
    ];

    const updatedData = [
      base[0],
      base[1],
      {version: '1.0', updateDataModel: {surfaceId: 's', path: '/', value: {val: 60}}},
    ];

    // Echo from live DataModel already at 60 -> noop-already-synced.
    expect(classifyMessageUpdate(base, updatedData, {val: 60})).toEqual({
      kind: 'noop-already-synced',
    });

    // External Controls edit while live DataModel is still at 35 -> data-model-only.
    expect(classifyMessageUpdate(base, updatedData, {val: 35})).toEqual({
      kind: 'data-model-only',
      dataModelMessages: [updatedData[2]],
    });

    // Structural change (component prop changed) -> full-reload.
    const structuralChange = [
      base[0],
      {
        version: '1.0',
        updateComponents: {
          surfaceId: 's',
          components: [
            {id: 'root', component: 'Slider', variant: 'discrete', value: {'@path': '/val'}},
          ],
        },
      },
      base[2],
    ];
    expect(classifyMessageUpdate(base, structuralChange, {val: 35})).toEqual({
      kind: 'full-reload',
    });

    // Removing a previously applied sub-path updateDataModel op falls back to full-reload.
    const twoPaths = [
      base[0],
      base[1],
      {version: '1.0', updateDataModel: {surfaceId: 's', path: '/a', value: 1}},
      {version: '1.0', updateDataModel: {surfaceId: 's', path: '/b', value: 2}},
    ];
    const onePath = [
      base[0],
      base[1],
      {version: '1.0', updateDataModel: {surfaceId: 's', path: '/a', value: 1}},
    ];
    expect(classifyMessageUpdate(twoPaths, onePath, {a: 1, b: 2})).toEqual({
      kind: 'full-reload',
    });
  });

  it('compares objects regardless of key order, handles Date instances, and rejects invalid RFC 6901 array indices', () => {
    expect(jsonEqual({a: 1, b: 2}, {b: 2, a: 1})).toBe(true);
    expect(jsonEqual([undefined], [null])).toBe(false);
    expect(jsonEqual(new Date(0), new Date(1000))).toBe(false);
    expect(jsonEqual(new Date(1000), new Date(1000))).toBe(true);
    expect(readJsonPointer(['first', 'second'], '/0')).toBe('first');
    expect(readJsonPointer(['first', 'second'], '//')).toBeUndefined();
    expect(readJsonPointer(['first', 'second'], '/01')).toBeUndefined();
    expect(readJsonPointer(['first', 'second'], '/ 0 ')).toBeUndefined();
  });
});

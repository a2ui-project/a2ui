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

import {createFunctionTestContext} from './testing/context.js';

describe('Foundation Catalog (v1) date comparison functions', () => {
  it('evaluates dateEquals, dateIsBefore, and dateIsBeforeOrEqual', () => {
    const {invoke} = createFunctionTestContext();

    assert.equal(invoke('dateEquals', {a: '2026-12-11', b: '2026-12-11'}), true);
    assert.equal(invoke('dateEquals', {a: '2026-12-11', b: '2026-12-12'}), false);
    assert.equal(invoke('dateIsBefore', {a: '2026-12-10', b: '2026-12-11'}), true);
    assert.equal(invoke('dateIsBefore', {a: '2026-12-11', b: '2026-12-11'}), false);
    assert.equal(invoke('dateIsBeforeOrEqual', {a: '2026-12-11', b: '2026-12-11'}), true);
    assert.equal(invoke('dateIsBeforeOrEqual', {a: '2026-12-12', b: '2026-12-11'}), false);
  });

  it('rejects rolled-over invalid calendar dates and trailing garbage', () => {
    const {invoke} = createFunctionTestContext();

    assert.equal(invoke('dateEquals', {a: '2026-02-30', b: '2026-02-30'}), false);
    assert.equal(invoke('dateIsBefore', {a: '2026-02-30', b: '2026-03-01'}), false);
    assert.equal(invoke('dateEquals', {a: '2026-05-15garbage', b: '2026-05-15'}), false);
  });

  it('handles unset and null @path bindings through invoke()', () => {
    const {invoke} = createFunctionTestContext({
      nullVal: null,
      start: '2026-05-10',
      end: '2026-05-15',
    });

    assert.equal(invoke('dateEquals', {a: {'@path': '/missing'}, b: {'@path': '/end'}}), false);
    assert.equal(invoke('dateEquals', {a: {'@path': '/nullVal'}, b: {'@path': '/end'}}), false);
    assert.equal(invoke('dateIsBefore', {a: {'@path': '/missing'}, b: {'@path': '/end'}}), false);
    assert.equal(
      invoke('dateIsBeforeOrEqual', {a: {'@path': '/nullVal'}, b: {'@path': '/end'}}),
      false,
    );
    assert.equal(invoke('dateIsBefore', {a: {'@path': '/start'}, b: {'@path': '/end'}}), true);
  });
});

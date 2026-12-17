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

import {DataContext} from '@a2ui/web_core/resolution';

import {
  AdjustValueImplementation,
  OpenUrlImplementation,
  SetValueImplementation,
  ToggleValueImplementation,
} from './actions.js';
import {createFunctionTestContext} from './testing/context.js';

describe('Foundation Catalog (v1) action functions', () => {
  it('evaluates setValue, toggleValue, and adjustValue with bounds clamping', () => {
    const {surface, invoke} = createFunctionTestContext({flag: false, count: 5, label: 'old'});

    invoke('setValue', {path: '/label', value: 'new'}, true);
    assert.equal(surface.dataModel.get('/label'), 'new');

    invoke('toggleValue', {path: '/flag'}, true);
    assert.equal(surface.dataModel.get('/flag'), true);

    invoke('adjustValue', {path: '/count', delta: 10, min: 0, max: 12}, true);
    assert.equal(surface.dataModel.get('/count'), 12);

    invoke('adjustValue', {path: '/count', delta: -20, min: 1, max: 12}, true);
    assert.equal(surface.dataModel.get('/count'), 1);
  });

  it('ignores missing, null, or empty paths without mutating the data model', () => {
    const {surface} = createFunctionTestContext({});
    const actionCtx = new DataContext(surface, '/');
    for (const badPath of [undefined, null, '']) {
      SetValueImplementation.execute({path: badPath, value: 'oops'}, actionCtx);
      ToggleValueImplementation.execute({path: badPath}, actionCtx);
      AdjustValueImplementation.execute({path: badPath, delta: 1}, actionCtx);
    }
    assert.equal(surface.dataModel.get('/undefined'), undefined);
    assert.equal(surface.dataModel.get('/null'), undefined);
  });

  it('opens valid http/https URLs and blocks unsafe, relative, and protocol-relative URLs', () => {
    const {invoke} = createFunctionTestContext();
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

      for (const badUrl of [
        'javascript:alert(1)',
        'data:text/html,<h1>x</h1>',
        '/logout',
        '../admin',
        '//attacker.example/phish',
      ]) {
        openedUrl = undefined;
        assert.throws(() =>
          OpenUrlImplementation.execute({url: badUrl}, createFunctionTestContext().ctx),
        );
        assert.equal(openedUrl, undefined);
      }
    } finally {
      (globalThis as {window?: unknown}).window = prevWindow;
    }
  });
});

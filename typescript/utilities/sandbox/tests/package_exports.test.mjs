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

import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import * as nodeModule from 'node:module';
import {describe, it} from 'node:test';

const require = nodeModule.createRequire(import.meta.url);

describe('@a2ui/sandbox package exports', () => {
  it(
    'loads the root entry point without importing lit',
    {skip: typeof nodeModule.registerHooks !== 'function' && 'requires Node >= 22.15'},
    async () => {
      const loadedSpecifiers = [];
      const hooks = nodeModule.registerHooks({
        resolve(specifier, context, nextResolve) {
          loadedSpecifiers.push(specifier);
          return nextResolve(specifier, context);
        },
      });
      try {
        const root = await import('@a2ui/sandbox');
        assert.equal(typeof root.ComponentContextFrameHost, 'function');
        assert.equal(typeof root.DataModelSync, 'function');
        assert.equal(typeof root.FrameSizing, 'function');
        assert.equal(typeof root.configureSandbox, 'function');
        assert.equal(typeof root.listenForSandboxError, 'function');
        assert.equal(typeof root.listenForSandboxProxyReady, 'function');
        assert.equal(typeof root.readSandboxError, 'function');
        assert.equal(typeof root.startSandboxProxy, 'function');
        assert.equal(typeof root.validateMessagePayload, 'function');
        assert.equal(root.A2uiSandboxMessageType.SandboxError, 'a2ui_sandbox_error');
        assert.equal(root.ERROR_NOTIFICATION, 'ui/notifications/sandbox-error');
        assert.equal(root.SandboxErrorCode.InnerFrameNavigated, 'inner_frame_navigated');
        assert.equal(root.SandboxErrorCode.PolicyReloadRequired, 'policy_reload_required');
        assert.equal('buildProxyFramePolicy' in root, false);
        assert.equal('createSandboxErrorMessages' in root, false);
        assert.equal('SandboxedFrameElement' in root, false);
        assert.equal('SANDBOX_ERROR_EVENT' in root, false);
      } finally {
        hooks.deregister();
      }

      const litSpecifiers = loadedSpecifiers.filter(s => s === 'lit' || s.startsWith('lit/'));
      assert.deepEqual(
        litSpecifiers,
        [],
        `Expected @a2ui/sandbox root entry point to load zero lit modules, got: ${litSpecifiers.join(', ')}`,
      );
    },
  );

  it('exposes the lit entry point file', () => {
    const resolved = require.resolve('@a2ui/sandbox/lit');
    assert.ok(existsSync(resolved), `Expected ./lit entry point to exist at ${resolved}`);
  });

  it('exposes the testing entry point', async () => {
    const testing = await import('@a2ui/sandbox/testing');
    assert.equal(typeof testing.FakeFrameHost, 'function');
  });

  it('exposes the built sandbox proxy assets via ./sandbox/*', () => {
    for (const file of ['sandbox.html', 'sandbox-url.html', 'sandbox.js']) {
      const resolved = require.resolve(`@a2ui/sandbox/sandbox/${file}`);
      assert.ok(existsSync(resolved), `Expected ${file} to exist at ${resolved}`);
    }
  });
});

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
import {execFileSync} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterEach, beforeEach, describe, it} from 'node:test';
import {fileURLToPath} from 'node:url';

const SCRIPT = fileURLToPath(new URL('./prepare-publish.mjs', import.meta.url));

describe('prepare-publish script', () => {
  let tempDir;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'a2ui-prepare-publish-test-'));
  });

  afterEach(() => {
    rmSync(tempDir, {recursive: true, force: true});
  });

  function runPreparePublish(pkgJson, args = []) {
    writeFileSync(join(tempDir, 'package.json'), JSON.stringify(pkgJson, null, 2));
    execFileSync(process.execPath, [SCRIPT, ...args], {cwd: tempDir, stdio: 'pipe'});
    return JSON.parse(readFileSync(join(tempDir, 'dist', 'package.json'), 'utf8'));
  }

  it('strips ./dist/ prefixes from object-map bin entries', () => {
    const prepared = runPreparePublish({
      name: '@a2ui/test-pkg',
      version: '0.1.0',
      bin: {
        'a2ui-embed': './dist/builder/cli.js',
        'other-cli': './bin/other.js',
      },
    });

    assert.deepEqual(prepared.bin, {
      'a2ui-embed': './builder/cli.js',
      'other-cli': './bin/other.js',
    });
  });

  it('strips ./dist/ prefix from a string bin entry', () => {
    const prepared = runPreparePublish({
      name: '@a2ui/test-pkg',
      version: '0.1.0',
      bin: './dist/builder/cli.js',
    });

    assert.equal(prepared.bin, './builder/cli.js');
  });

  it('omits bin when absent from the source package.json', () => {
    const prepared = runPreparePublish({
      name: '@a2ui/test-pkg',
      version: '0.1.0',
    });

    assert.equal(Object.hasOwn(prepared, 'bin'), false);
  });

  it('preserves bin paths when --skip-path-adjustment is passed', () => {
    const prepared = runPreparePublish(
      {
        name: '@a2ui/test-pkg',
        version: '0.1.0',
        bin: {'a2ui-embed': './dist/builder/cli.js'},
      },
      ['--skip-path-adjustment'],
    );

    assert.deepEqual(prepared.bin, {'a2ui-embed': './dist/builder/cli.js'});
  });
});

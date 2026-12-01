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
import {dirname, join, resolve} from 'node:path';
import {afterEach, beforeEach, describe, it} from 'node:test';
import {fileURLToPath} from 'node:url';

const SCRIPT_PATH = resolve(dirname(fileURLToPath(import.meta.url)), 'prepare-publish.mjs');

describe('prepare-publish script', () => {
  let tempDir;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'a2ui-prepare-publish-'));
  });

  afterEach(() => {
    rmSync(tempDir, {recursive: true, force: true});
  });

  function runPreparePublish(sourcePkg, extraArgs = []) {
    const sourcePath = join(tempDir, 'package.json');
    const distDir = join(tempDir, 'dist');
    writeFileSync(sourcePath, JSON.stringify(sourcePkg, null, 2));

    execFileSync(
      process.execPath,
      [SCRIPT_PATH, '--source', sourcePath, '--dist', distDir, ...extraArgs],
      {
        cwd: tempDir,
        stdio: 'pipe',
      },
    );

    return JSON.parse(readFileSync(join(distDir, 'package.json'), 'utf8'));
  }

  it('strips ./dist/ prefixes recursively across conditional, subpath, array, and null exports', () => {
    const published = runPreparePublish({
      name: '@a2ui/test-pkg',
      version: '0.1.0',
      main: './dist/src/index.js',
      types: './dist/src/index.d.ts',
      exports: {
        '.': {
          browser: {
            types: './dist/src/browser.d.ts',
            default: './dist/src/browser.js',
          },
          default: {
            types: './dist/src/index.d.ts',
            default: './dist/src/index.js',
          },
        },
        './browser': {
          types: './dist/src/browser.d.ts',
          default: './dist/src/browser.js',
        },
        './dual': {
          import: {
            types: './dist/dual.d.ts',
            default: './dist/dual.js',
          },
          require: {
            types: './dist/dual.d.cts',
            default: './dist/dual.cjs',
          },
        },
        './fallback': ['./dist/a.js', './static/b.js'],
        './catalog.json': './dist/catalog.json',
        './schema.json': './schema.json',
        './internal/*': null,
        './restricted': {
          browser: null,
          default: './dist/src/node-only.js',
        },
      },
      scripts: {build: 'wireit'},
      devDependencies: {esbuild: '^0.28.1'},
    });

    assert.equal(published.main, './src/index.js');
    assert.equal(published.types, './src/index.d.ts');
    assert.deepEqual(published.exports, {
      '.': {
        browser: {
          types: './src/browser.d.ts',
          default: './src/browser.js',
        },
        default: {
          types: './src/index.d.ts',
          default: './src/index.js',
        },
      },
      './browser': {
        types: './src/browser.d.ts',
        default: './src/browser.js',
      },
      './dual': {
        import: {
          types: './dual.d.ts',
          default: './dual.js',
        },
        require: {
          types: './dual.d.cts',
          default: './dual.cjs',
        },
      },
      './fallback': ['./a.js', './static/b.js'],
      './catalog.json': './catalog.json',
      './schema.json': './schema.json',
      './internal/*': null,
      './restricted': {
        browser: null,
        default: './src/node-only.js',
      },
    });
    assert.equal(published.scripts, undefined);
    assert.equal(published.devDependencies, undefined);
  });

  it('preserves ./dist/ prefixes when --skip-path-adjustment is passed', () => {
    const published = runPreparePublish(
      {
        name: '@a2ui/test-pkg',
        version: '0.1.0',
        main: './dist/src/index.js',
        types: './dist/src/index.d.ts',
        exports: {
          '.': {
            browser: {
              types: './dist/src/browser.d.ts',
              default: './dist/src/browser.js',
            },
            default: {
              types: './dist/src/index.d.ts',
              default: './dist/src/index.js',
            },
          },
        },
      },
      ['--skip-path-adjustment'],
    );

    assert.equal(published.main, './dist/src/index.js');
    assert.equal(published.types, './dist/src/index.d.ts');
    assert.deepEqual(published.exports, {
      '.': {
        browser: {
          types: './dist/src/browser.d.ts',
          default: './dist/src/browser.js',
        },
        default: {
          types: './dist/src/index.d.ts',
          default: './dist/src/index.js',
        },
      },
    });
  });
});

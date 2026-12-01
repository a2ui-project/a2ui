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

import {execFileSync} from 'node:child_process';
import {dirname, resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

import {describe, expect, it} from 'vitest';

import * as root from '../dist/index.js';
import * as v08 from '../dist/v0_8/index.js';
import * as v09 from '../dist/v0_9/index.js';

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

interface LitProbeResult {
  exportType: string;
  litHtmlVersions: unknown;
  litElementVersions: unknown;
  reactiveElementVersions: unknown;
}

function probeEntryInFreshNode(
  mode: 'esm' | 'cjs',
  relativeDistPath: string,
  expectedExport: string,
): LitProbeResult {
  const entryPath = resolve(PACKAGE_ROOT, relativeDistPath);
  const entrySpecifier = mode === 'esm' ? pathToFileURL(entryPath).href : entryPath;
  const script =
    mode === 'esm'
      ? `
        const mod = await import(process.env.A2UI_TEST_ENTRY);
        console.log(JSON.stringify({
          exportType: typeof mod[process.env.A2UI_TEST_EXPORT],
          litHtmlVersions: globalThis.litHtmlVersions ?? null,
          litElementVersions: globalThis.litElementVersions ?? null,
          reactiveElementVersions: globalThis.reactiveElementVersions ?? null,
        }));
      `
      : `
        const mod = require(process.env.A2UI_TEST_ENTRY);
        console.log(JSON.stringify({
          exportType: typeof mod[process.env.A2UI_TEST_EXPORT],
          litHtmlVersions: globalThis.litHtmlVersions ?? null,
          litElementVersions: globalThis.litElementVersions ?? null,
          reactiveElementVersions: globalThis.reactiveElementVersions ?? null,
        }));
      `;

  const args = mode === 'esm' ? ['--input-type=module', '-e', script] : ['-e', script];
  const stdout = execFileSync(process.execPath, args, {
    cwd: PACKAGE_ROOT,
    env: {
      ...process.env,
      A2UI_TEST_ENTRY: entrySpecifier,
      A2UI_TEST_EXPORT: expectedExport,
    },
    encoding: 'utf8',
    timeout: 30_000,
  });

  const lastLine = stdout.trim().split('\n').at(-1) ?? '';
  return JSON.parse(lastLine) as LitProbeResult;
}

describe('React package exports', () => {
  it('re-exports runtime exports in v0_9 with identical identity', () => {
    const commonExports = [
      'A2uiSurface',
      'createBinderlessComponentImplementation',
      'createComponentImplementation',
      'MarkdownComponentContext',
      'MarkdownContext',
      'useMarkdownRenderer',
      'useSignalValue',
    ] as const;

    for (const name of commonExports) {
      expect(root).toHaveProperty(name);
      expect(v09).toHaveProperty(name);
      expect((root as Record<string, unknown>)[name]).toBe((v09 as Record<string, unknown>)[name]);
    }
  });

  it('isolates v0_8 from root runtime identity', () => {
    const runtimeExports = [
      'A2uiSurface',
      'createBinderlessComponentImplementation',
      'createComponentImplementation',
      'useNodeView',
      'useSignalValue',
    ];

    for (const name of runtimeExports) {
      expect(v08).not.toHaveProperty(name);
    }

    for (const key of Object.keys(v08)) {
      if (key in root) {
        expect((root as Record<string, unknown>)[key]).not.toBe(
          (v08 as Record<string, unknown>)[key],
        );
      }
    }
  });

  it.each([
    ['@a2ui/react (ESM)', 'esm', 'dist/index.js', 'A2uiSurface'],
    ['@a2ui/react/v0_9 (ESM)', 'esm', 'dist/v0_9/index.js', 'A2uiSurface'],
    ['@a2ui/react/v0_8 (ESM)', 'esm', 'dist/v0_8/index.js', 'A2UIProvider'],
    ['@a2ui/react (CJS)', 'cjs', 'dist/index.cjs', 'A2uiSurface'],
    ['@a2ui/react/v0_9 (CJS)', 'cjs', 'dist/v0_9/index.cjs', 'A2uiSurface'],
    ['@a2ui/react/v0_8 (CJS)', 'cjs', 'dist/v0_8/index.cjs', 'A2UIProvider'],
  ] as const)('loads %s without evaluating Lit', (_label, mode, distPath, expectedExport) => {
    const result = probeEntryInFreshNode(mode, distPath, expectedExport);
    expect(result).toEqual({
      exportType: 'function',
      litHtmlVersions: null,
      litElementVersions: null,
      reactiveElementVersions: null,
    });
  });
});

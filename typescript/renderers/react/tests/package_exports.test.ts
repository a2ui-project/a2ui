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
import {readFileSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

import {describe, expect, it} from 'vitest';

import * as root from '../dist/index.js';
import * as v08 from '../dist/v0_8/index.js';
import * as v09 from '../dist/v0_9/index.js';

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

interface ExportTarget {
  import?: {default: string} | string;
  require?: {default: string} | string;
}

interface PackageJson {
  name: string;
  exports: Record<string, ExportTarget>;
}

interface LitProbeResult {
  exportType?: string;
  litSpecifiers: string[];
  litHtmlVersions: unknown;
  litElementVersions: unknown;
  reactiveElementVersions: unknown;
}

const packageJson = JSON.parse(
  readFileSync(resolve(PACKAGE_ROOT, 'package.json'), 'utf8'),
) as PackageJson;

const EXPECTED_EXPORTS: Record<string, string> = {
  '.': 'A2uiSurface',
  './v0_9': 'A2uiSurface',
  './v0_8': 'A2UIProvider',
  './styles': 'injectStyles',
};

function resolveExportPath(target: {default: string} | string): string {
  return typeof target === 'string' ? target : target.default;
}

function toPackageSpecifier(subpath: string): string {
  return subpath === '.' ? packageJson.name : `${packageJson.name}/${subpath.slice(2)}`;
}

function probeEntryInFreshNode(
  mode: 'esm' | 'cjs',
  relativeDistPath: string,
  expectedExport?: string,
): LitProbeResult {
  const entryPath = resolve(PACKAGE_ROOT, relativeDistPath);
  const entrySpecifier = mode === 'esm' ? pathToFileURL(entryPath).href : entryPath;
  const script =
    mode === 'esm'
      ? `
        import module from 'node:module';
        const litRe = /^(?:lit|lit-html|lit-element|@lit)(?:\\/|$)/;
        const litSpecifiers = [];
        if (typeof module.registerHooks === 'function') {
          module.registerHooks({
            resolve(spec, context, nextResolve) {
              if (litRe.test(spec)) {
                litSpecifiers.push(spec);
              }
              return nextResolve(spec, context);
            },
          });
        }
        const mod = await import(process.env.A2UI_TEST_ENTRY);
        const expected = process.env.A2UI_TEST_EXPORT;
        console.log(JSON.stringify({
          ...(expected ? {exportType: typeof mod[expected]} : {}),
          litSpecifiers: [...new Set(litSpecifiers)].sort(),
          litHtmlVersions: globalThis.litHtmlVersions ?? null,
          litElementVersions: globalThis.litElementVersions ?? null,
          reactiveElementVersions: globalThis.reactiveElementVersions ?? null,
        }));
      `
      : `
        const module = require('node:module');
        const litRe = /^(?:lit|lit-html|lit-element|@lit)(?:\\/|$)/;
        const litSpecifiers = [];
        if (typeof module.registerHooks === 'function') {
          module.registerHooks({
            resolve(spec, context, nextResolve) {
              if (litRe.test(spec)) {
                litSpecifiers.push(spec);
              }
              return nextResolve(spec, context);
            },
          });
        }
        const mod = require(process.env.A2UI_TEST_ENTRY);
        const expected = process.env.A2UI_TEST_EXPORT;
        console.log(JSON.stringify({
          ...(expected ? {exportType: typeof mod[expected]} : {}),
          litSpecifiers: [...new Set(litSpecifiers)].sort(),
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
      A2UI_TEST_EXPORT: expectedExport ?? '',
    },
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'inherit'],
    timeout: 30_000,
  });

  const lastLine = stdout.trim().split('\n').at(-1) ?? '';
  return JSON.parse(lastLine) as LitProbeResult;
}

const packageExportEntries = Object.entries(packageJson.exports).flatMap(([subpath, target]) => {
  const cases: Array<readonly [string, 'esm' | 'cjs', string, string | undefined]> = [];
  const spec = toPackageSpecifier(subpath);
  const expectedExport = EXPECTED_EXPORTS[subpath];
  if (target.import) {
    cases.push([`${spec} (ESM)`, 'esm', resolveExportPath(target.import), expectedExport]);
  }
  if (target.require) {
    cases.push([`${spec} (CJS)`, 'cjs', resolveExportPath(target.require), expectedExport]);
  }
  return cases;
});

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

  it.each(packageExportEntries)(
    'loads %s without resolving or evaluating Lit',
    (_label, mode, distPath, expectedExport) => {
      const result = probeEntryInFreshNode(mode, distPath, expectedExport);
      expect(result).toEqual({
        ...(expectedExport ? {exportType: 'function'} : {}),
        litSpecifiers: [],
        litHtmlVersions: null,
        litElementVersions: null,
        reactiveElementVersions: null,
      });
    },
  );
});

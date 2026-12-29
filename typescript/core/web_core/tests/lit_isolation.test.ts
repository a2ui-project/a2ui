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
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {describe, it} from 'node:test';
import {fileURLToPath} from 'node:url';

const PACKAGE_ROOT = fileURLToPath(new URL('../..', import.meta.url));

/**
 * Entry points in `@a2ui/web_core` that intentionally expose Lit-backed
 * components, directives, or base classes. Every other entry point declared in
 * `package.json` `exports` (including any new entry point added in the future)
 * must load without resolving or evaluating Lit.
 *
 * Ratchet: if an entry point listed here is later decoupled from Lit, remove
 * it from this set so it stays Lit-free.
 */
const LIT_ALLOWED_EXPORTS = new Set([
  './catalogs/basic/v1',
  './universal',
  './v0_9',
  './v0_9/basic_catalog',
  './v0_9/universal',
  './v1_0',
]);

interface PackageJson {
  name: string;
  exports: Record<string, unknown>;
}

interface LitProbeResult {
  litSpecifiers: string[];
  litHtmlVersions: unknown;
  litElementVersions: unknown;
  reactiveElementVersions: unknown;
}

const packageJson = JSON.parse(
  readFileSync(join(PACKAGE_ROOT, 'package.json'), 'utf8'),
) as PackageJson;

const concreteExportSubpaths = Object.keys(packageJson.exports).filter(
  subpath => !subpath.includes('*'),
);

function toPackageSpecifier(subpath: string): string {
  return subpath === '.' ? packageJson.name : `${packageJson.name}/${subpath.slice(2)}`;
}

function probeSubpathInFreshNode(subpath: string): LitProbeResult {
  const specifier = toPackageSpecifier(subpath);
  const probe = `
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
    await import(process.env.A2UI_EXPORT_SPECIFIER);
    console.log(JSON.stringify({
      litSpecifiers: [...new Set(litSpecifiers)].sort(),
      litHtmlVersions: globalThis.litHtmlVersions ?? null,
      litElementVersions: globalThis.litElementVersions ?? null,
      reactiveElementVersions: globalThis.reactiveElementVersions ?? null,
    }));
  `;

  const stdout = execFileSync(process.execPath, ['--input-type=module', '-e', probe], {
    cwd: PACKAGE_ROOT,
    env: {...process.env, A2UI_EXPORT_SPECIFIER: specifier},
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'inherit'],
    timeout: 30_000,
  });

  const lastLine = stdout.trim().split('\n').at(-1) ?? '';
  return JSON.parse(lastLine) as LitProbeResult;
}

describe('@a2ui/web_core Lit isolation across package exports', () => {
  const litFreeSubpaths = concreteExportSubpaths.filter(
    subpath => !LIT_ALLOWED_EXPORTS.has(subpath),
  );

  it('discovers generic core entry points to verify', () => {
    assert.ok(litFreeSubpaths.includes('.'), 'Expected root "." export to be checked');
    assert.ok(
      litFreeSubpaths.includes('./universal/host'),
      'Expected "./universal/host" export to be checked',
    );
  });

  for (const subpath of litFreeSubpaths) {
    it(`loads ${toPackageSpecifier(subpath)} without resolving or evaluating Lit`, () => {
      const result = probeSubpathInFreshNode(subpath);
      assert.deepStrictEqual(result, {
        litSpecifiers: [],
        litHtmlVersions: null,
        litElementVersions: null,
        reactiveElementVersions: null,
      });
    });
  }

  for (const subpath of LIT_ALLOWED_EXPORTS) {
    it(`keeps ${subpath} in LIT_ALLOWED_EXPORTS only while it exists and still loads Lit`, () => {
      assert.ok(
        concreteExportSubpaths.includes(subpath),
        `${subpath} is in LIT_ALLOWED_EXPORTS but missing from package.json exports; remove it.`,
      );
      const result = probeSubpathInFreshNode(subpath);
      const loadedLit =
        result.litSpecifiers.length > 0 ||
        result.litHtmlVersions !== null ||
        result.litElementVersions !== null ||
        result.reactiveElementVersions !== null;
      assert.ok(
        loadedLit,
        `${subpath} no longer loads Lit; remove it from LIT_ALLOWED_EXPORTS to lock in the improvement.`,
      );
    });
  }
});

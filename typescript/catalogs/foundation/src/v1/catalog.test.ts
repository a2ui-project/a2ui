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
import {existsSync, readdirSync, readFileSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {describe, it} from 'node:test';
import {fileURLToPath} from 'node:url';

import {ICON_TOKENS} from '../icons/icons.js';
import {
  COLOR_TOKENS,
  CONTAINER_PADDING_TOKENS,
  SHAPE_TOKENS,
  SPACING_TOKENS,
  TYPOGRAPHY_TOKENS,
} from '../styles/tokens.js';

import {FOUNDATION_FUNCTIONS, FOUNDATION_V1_CATALOG_ID, foundationV1Catalog} from './index.js';
import {FOUNDATION_V1_SCHEMA_CATALOG} from './schema.js';

const testDir = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(testDir, '../..');

interface ZodDefLike {
  innerType?: ZodLike;
  shape?: () => Record<string, ZodLike>;
  schema?: ZodLike;
}

interface ZodLike {
  _def?: ZodDefLike;
  isOptional?: () => boolean;
}

function unwrapZodShape(schema: unknown): Record<string, ZodLike> {
  let cur = schema as ZodLike | undefined;
  for (let i = 0; i < 10 && cur?._def; i++) {
    if (typeof cur._def.shape === 'function') {
      return cur._def.shape();
    }
    cur = cur._def.schema ?? cur._def.innerType;
  }
  return {};
}

function collectAllFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir, {withFileTypes: true})) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectAllFiles(full));
    } else if (entry.isFile()) {
      results.push(full);
    }
  }
  return results;
}

describe('Foundation Catalog v1 parity and zero-Lit invariants', () => {
  it('matches canonical catalogs/foundation/v1/catalog.json ID, $defs token enums, and functions', () => {
    const canonicalPath = resolve(pkgRoot, '../../../catalogs/foundation/v1/catalog.json');
    const canonical = JSON.parse(readFileSync(canonicalPath, 'utf8')) as {
      catalogId: string;
      $defs: Record<string, {enum?: string[]}>;
      functions: Record<
        string,
        {
          returnType?: string;
          properties?: {
            args?: {
              properties?: Record<string, unknown>;
              required?: string[];
            };
          };
        }
      >;
    };

    assert.equal(foundationV1Catalog.id, canonical.catalogId);
    assert.equal(FOUNDATION_V1_CATALOG_ID, canonical.catalogId);

    assert.deepEqual([...COLOR_TOKENS], canonical.$defs['ColorToken']?.enum);
    assert.deepEqual([...TYPOGRAPHY_TOKENS], canonical.$defs['TypographyToken']?.enum);
    assert.deepEqual([...SHAPE_TOKENS], canonical.$defs['ShapeToken']?.enum);
    assert.deepEqual([...SPACING_TOKENS], canonical.$defs['Spacing']?.enum);
    assert.deepEqual([...CONTAINER_PADDING_TOKENS], canonical.$defs['ContainerPadding']?.enum);
    assert.deepEqual([...ICON_TOKENS], canonical.$defs['IconToken']?.enum);

    const expectedFunctions = Object.keys(canonical.functions).sort();
    const actualFunctions = Array.from(foundationV1Catalog.functions.keys()).sort();
    assert.deepEqual(actualFunctions, expectedFunctions);
    assert.equal(FOUNDATION_FUNCTIONS.length, 31);

    for (const [fnName, canonicalFn] of Object.entries(canonical.functions)) {
      const impl = foundationV1Catalog.functions.get(fnName);
      assert.ok(impl, `Missing implementation for function ${fnName}`);
      assert.equal(
        impl.returnType,
        canonicalFn.returnType,
        `returnType mismatch for function "${fnName}"`,
      );

      const expectedArgKeys = Object.keys(canonicalFn.properties?.args?.properties ?? {}).sort();
      const argShape = unwrapZodShape(impl.schema);
      const actualArgKeys = Object.keys(argShape).sort();
      assert.deepEqual(actualArgKeys, expectedArgKeys, `Arg key mismatch for function "${fnName}"`);

      const expectedRequiredArgs = [...(canonicalFn.properties?.args?.required ?? [])].sort();
      const actualRequiredArgs = Object.entries(argShape)
        .filter(([, field]) => !field.isOptional?.())
        .map(([k]) => k)
        .sort();
      assert.deepEqual(
        actualRequiredArgs,
        expectedRequiredArgs,
        `Required arg mismatch for function "${fnName}"`,
      );
    }
  });

  it('excludes test files from dist/ and has zero runtime dependency or import on lit or zod', () => {
    const pkgJson = JSON.parse(readFileSync(resolve(pkgRoot, 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>;
      exports?: Record<string, string | Record<string, string>>;
    };
    assert.equal(pkgJson.dependencies?.['lit'], undefined);
    assert.equal(pkgJson.dependencies?.['basecoat-css'], undefined);
    assert.equal(pkgJson.dependencies?.['lucide'], undefined);
    assert.equal(pkgJson.dependencies?.['zod'], undefined);

    for (const [subpath, target] of Object.entries(pkgJson.exports ?? {})) {
      const paths = typeof target === 'string' ? [target] : Object.values(target);
      for (const rel of paths) {
        assert.equal(
          existsSync(resolve(pkgRoot, rel)),
          true,
          `Export "${subpath}" target "${rel}" is missing from dist/`,
        );
      }
    }

    const allDistFiles = collectAllFiles(resolve(pkgRoot, 'dist'));
    assert.ok(allDistFiles.length > 0);
    const leakedTests = allDistFiles.filter(
      f => /\.test\.(js|d\.ts|js\.map|d\.ts\.map)$/.test(f) || f.includes('/testing/'),
    );
    assert.deepEqual(leakedTests, [], 'dist/ must not ship compiled test or testing helper files');

    const jsFiles = allDistFiles.filter(f => f.endsWith('.js'));
    for (const filePath of jsFiles) {
      const contents = readFileSync(filePath, 'utf8');
      assert.equal(
        /from\s+['"]lit(\/|['"])/.test(contents),
        false,
        `Unexpected lit import in ${filePath}`,
      );
      assert.equal(
        /from\s+['"]zod(\/|['"])/.test(contents),
        false,
        `Unexpected zod import in ${filePath}`,
      );
      assert.equal(
        /from\s+['"]lucide(\/|['"])/.test(contents),
        false,
        `Unexpected runtime lucide import in ${filePath}`,
      );
      assert.equal(
        /from\s+['"]@a2ui\/web_core\/(v1_0['"]|v0_9\/universal(\/|['"])|universal(\/index\.js)?['"]|catalogs\/basic)/.test(
          contents,
        ),
        false,
        `Unexpected Lit-bearing @a2ui/web_core import in ${filePath}`,
      );
      assert.equal(
        /\bGenericBinder\b/.test(contents),
        false,
        `Unexpected deprecated GenericBinder reference in ${filePath}`,
      );
    }

    // Fallback Shadow DOM CSS must be dynamically imported so Light DOM apps don't bundle it eagerly.
    const distInjectJs = readFileSync(resolve(pkgRoot, 'dist/styles/inject.js'), 'utf8');
    assert.equal(
      /from\s+['"]\.\/foundation_css\.js['"]/.test(distInjectJs),
      false,
      'dist/styles/inject.js must not statically import ./foundation_css.js',
    );
    assert.match(
      distInjectJs,
      /import\(['"]\.\/foundation_css\.js['"]\)/,
      'dist/styles/inject.js must lazy-load ./foundation_css.js via dynamic import()',
    );

    // dist/v1/catalog.json and FOUNDATION_V1_SCHEMA_CATALOG.toJson() preserve canonical prose verbatim.
    const distCatalogJson = readFileSync(resolve(pkgRoot, 'dist/v1/catalog.json'), 'utf8');
    const canonicalRaw = readFileSync(
      resolve(pkgRoot, '../../../catalogs/foundation/v1/catalog.json'),
      'utf8',
    );
    const canonicalParsed = JSON.parse(canonicalRaw) as Record<string, unknown>;
    assert.deepEqual(JSON.parse(distCatalogJson), canonicalParsed);
    assert.deepEqual(FOUNDATION_V1_SCHEMA_CATALOG.toJson(), canonicalParsed);
    assert.deepEqual(
      FOUNDATION_V1_SCHEMA_CATALOG.withEntries([], [...FOUNDATION_FUNCTIONS]).toJson()['functions'],
      canonicalParsed['functions'],
    );

    // Built-in Lucide icon shapes must preserve ISC attribution in dist/ and THIRD_PARTY_LICENSES.
    const distGeneratedIconsJs = readFileSync(
      resolve(pkgRoot, 'dist/icons/generated_icons.js'),
      'utf8',
    );
    assert.match(
      distGeneratedIconsJs,
      /@license lucide v[\d.]+ - ISC/,
      'dist/icons/generated_icons.js must preserve the Lucide @license header',
    );
    assert.ok(
      distGeneratedIconsJs.includes('https://github.com/lucide-icons/lucide/blob/main/LICENSE') &&
        distGeneratedIconsJs.includes('THIRD_PARTY_LICENSES'),
      'dist/icons/generated_icons.js must reference Lucide LICENSE and THIRD_PARTY_LICENSES',
    );
    const pkgThirdPartyLicenses = readFileSync(resolve(pkgRoot, 'THIRD_PARTY_LICENSES'), 'utf8');
    const distThirdPartyLicenses = readFileSync(
      resolve(pkgRoot, 'dist/THIRD_PARTY_LICENSES'),
      'utf8',
    );
    assert.equal(distThirdPartyLicenses, pkgThirdPartyLicenses);
    assert.ok(
      distThirdPartyLicenses.includes('ISC License') &&
        distThirdPartyLicenses.includes('Lucide Contributors') &&
        distThirdPartyLicenses.includes('Cole Bemis'),
      'dist/THIRD_PARTY_LICENSES must include Lucide ISC and Feather copyright notices',
    );

    const distCss = readFileSync(resolve(pkgRoot, 'dist/styles.css'), 'utf8');
    const distCssModule = readFileSync(resolve(pkgRoot, 'dist/styles/foundation_css.js'), 'utf8');
    assert.match(
      distCss,
      /@layer\s+a2ui-foundation\s*\{/,
      'dist/styles.css must wrap all rules inside @layer a2ui-foundation',
    );
    assert.match(
      distCssModule,
      /@layer\s+a2ui-foundation\s*\{/,
      'dist/styles/foundation_css.js must wrap all rules inside @layer a2ui-foundation',
    );
    assert.equal(
      /:where\(:root\)\s*\{\s*color-scheme:/.test(distCss),
      false,
      'styles.css must not globally override host :root color-scheme',
    );
    assert.ok(
      distCss.includes('.a2ui-f-option-check'),
      'styles.css must style .a2ui-f-option-check',
    );
    assert.match(
      distCss,
      /\.a2ui-f-progress-linear-bar\s*\{[^}]*display:\s*block;/,
      'styles.css must set display: block on .a2ui-f-progress-linear-bar so span bar renders width/height',
    );
    assert.match(
      distCss,
      /\.a2ui-f-segmented\s*\{[^}]*border-radius:\s*var\(--a2ui-segmented-radius,\s*var\(--a2ui-sys-shape-medium\)\);/,
      'styles.css must derive .a2ui-f-segmented border-radius from --a2ui-sys-shape-medium',
    );
    assert.ok(
      distCss.includes('var(--a2ui-host-radius,'),
      'styles.css must derive shape tokens from namespaced --a2ui-host-radius when present',
    );
    const unnamespacedHostVars = [
      ...new Set(
        [...distCss.matchAll(/var\(\s*(--[a-zA-Z0-9_-]+)/g)]
          .map(match => match[1]!)
          .filter(name => !name.startsWith('--a2ui-')),
      ),
    ];
    assert.deepEqual(
      unnamespacedHostVars,
      [],
      `styles.css must only read namespaced --a2ui-* custom properties (found: ${unnamespacedHostVars.join(', ')})`,
    );
    assert.match(
      distCss,
      /var\(\s*--a2ui-font-family-body,/,
      'styles.css must expose --a2ui-font-family-body for body text',
    );
    assert.match(
      distCss,
      /var\(\s*--a2ui-font-family-title,/,
      'styles.css must expose --a2ui-font-family-title for titles and headings',
    );
    assert.match(
      distCss,
      /var\(\s*--a2ui-font-family-monospace,/,
      'styles.css must expose --a2ui-font-family-monospace for code and monospace text',
    );
    assert.ok(
      distCss.includes('@media (prefers-contrast: more)'),
      'styles.css must react to prefers-contrast: more',
    );
    assert.ok(
      distCss.includes('.a2ui-medium-contrast') &&
        distCss.includes('.a2ui-high-contrast') &&
        distCss.includes('.a2ui-standard-contrast'),
      'styles.css must define .a2ui-standard-contrast, .a2ui-medium-contrast, and .a2ui-high-contrast',
    );
    assert.equal(
      /(?:^|[^\w-])\.(?:high-contrast|medium-contrast)\b/.test(distCss),
      false,
      'styles.css must not match bare .high-contrast or .medium-contrast classes',
    );
    assert.equal(
      /:where\([^)]*:host/.test(distCss),
      false,
      'styles.css must not reset :root tokens on :host inside Shadow DOM',
    );
    assert.match(
      distCss,
      /:where\(\*,\s*\*::before,\s*\*::after\)\s*\{\s*box-sizing:\s*border-box;/,
      'styles.css must apply box-sizing: border-box to descendants of foundation elements',
    );
    assert.match(
      distCss,
      /input\.a2ui-f-input-wrap\s*\{[^}]*outline:\s*none;/,
      'styles.css must normalize direct input.a2ui-f-input-wrap controls without double focus rings',
    );
    assert.match(
      distCss,
      /\.a2ui-f-select-control\s*\{[^}]*padding-inline:\s*0\.625rem\s+2\.25rem;/,
      'styles.css must use logical padding-inline on .a2ui-f-select-control for RTL support',
    );
  });
});

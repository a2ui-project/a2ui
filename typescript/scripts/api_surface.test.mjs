/*
 * Copyright 2026 Google LLC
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

// Tests for typescript/scripts/api_surface.mjs using the TypeScript Compiler API.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {describe, it} from 'node:test';
import {fileURLToPath} from 'node:url';

import {extractDtsSurface, resolveEntrypoints} from './api_surface.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

function byName(records) {
  return Object.fromEntries(records.map(r => [r.name, r]));
}

describe('ts api_surface extractor', () => {
  it('parses nested generics including linkCatalogs and block generic constraints', () => {
    const records = extractDtsSurface({
      files: {
        'src/index.d.ts': `
          export interface CatalogInterface<T> { id: T; }
          export declare function linkCatalogs<C extends CatalogInterface<string>>(c: C): C;
          export declare class Holder<T extends { id: string }> {
            get<U extends Array<T>>(key: string): U;
          }
        `,
      },
    });
    const map = byName(records);
    assert.equal(map.linkCatalogs.kind, 'function');
    assert.match(map.linkCatalogs.signature, /linkCatalogs/);
    assert.equal(map.Holder.kind, 'class');
    assert.equal(map['Holder.get'].kind, 'method');
  });

  it('resolves cross-file barrel re-exports with aliases and ignores non-entrypoint files', () => {
    const records = extractDtsSurface({
      files: {
        'dist/foo.d.ts': 'export declare class Foo { run(): void; }\n',
        'dist/internal.d.ts': 'export declare class HiddenInternal { secret(): void; }\n',
        'dist/index.d.ts': "export { Foo as PublicFoo } from './foo.js';\n",
      },
      packageJson: {
        exports: {
          '.': {types: './dist/index.d.ts'},
        },
      },
    });
    // Using package.json exports targets relative to dist/ works for both
    // bare index trees and normalized trees.
    const map = byName(records);
    assert.equal(map.PublicFoo?.kind, 'class');
    assert.equal(map['PublicFoo.run']?.kind, 'method');
    assert.equal(map.HiddenInternal, undefined);

    // Normalized paths (without dist/ prefix, as produced by api_surface.py)
    const normRecords = extractDtsSurface({
      files: {
        'foo.d.ts': 'export declare class Foo { run(): void; }\n',
        'internal.d.ts': 'export declare class HiddenInternal { secret(): void; }\n',
        'index.d.ts': "export { Foo as PublicFoo } from './foo.js';\n",
      },
    });
    const normMap = byName(normRecords);
    assert.equal(normMap.PublicFoo?.kind, 'class');
    assert.equal(normMap['PublicFoo.run']?.kind, 'method');
    assert.equal(normMap.HiddenInternal, undefined);
  });

  it('merges get/set accessors cleanly, preserves optional interface methods, and sorts 3+ overloads', () => {
    const records = extractDtsSurface({
      files: {
        'index.d.ts': `
          export declare class Store {
            get count(): number;
            set count(v: number);
            get readOnlyProp(): string;
          }
          export interface Hooks {
            onStart?(): void;
            onDone(): void;
          }
          export declare function parse(a: number): number;
          export declare function parse(a: string): string;
          export declare function parse(a: boolean): boolean;
        `,
      },
    });
    const map = byName(records);
    assert.equal(map['Store.count'].kind, 'property');
    assert.equal(map['Store.count'].readonly, false);
    assert.equal(map['Store.readOnlyProp'].readonly, true);
    assert.equal(map['Hooks.onStart'].optional, true);
    assert.equal(map['Hooks.onDone'].optional, false);
    assert.equal(map.parse.kind, 'function');
    assert.equal(map.parse.params, null);
    assert.equal(map.parse.signature.split(' ; ').length, 3);
  });

  it('extracts enums, subpath version prefixes, and Angular-style exports', () => {
    const records = extractDtsSurface({
      files: {
        'src/index.d.ts': 'export declare const ROOT_FLAG: boolean;\n',
        'src/v0_9/types.d.ts': 'export declare enum Status { Ok = "ok", Err = "err" }\n',
        'src/v1_0/types.d.ts': 'export interface Action { name: string; }\n',
      },
      packageJson: {
        exports: {
          '.': {types: './dist/src/index.d.ts'},
          './v0_9': {types: './dist/src/v0_9/types.d.ts'},
          './v1_0': {types: './dist/src/v1_0/types.d.ts'},
        },
      },
    });
    const map = byName(records);
    assert.equal(map.ROOT_FLAG.kind, 'const');
    assert.equal(map['v0_9:Status'].kind, 'enum');
    assert.equal(map['v0_9:Status.Ok'].kind, 'enum_member');
    assert.equal(map['v1_0:Action'].kind, 'interface');
    assert.equal(map['v1_0:Action.name'].kind, 'property');
  });

  it('matches package.json exports targets from disk if dist exists', () => {
    const webCorePkgPath = path.join(REPO_ROOT, 'typescript', 'core', 'web_core', 'package.json');
    const pkgJson = JSON.parse(fs.readFileSync(webCorePkgPath, 'utf8'));
    const entrypoints = resolveEntrypoints(pkgJson, [
      'src/index.d.ts',
      'src/v1_0/index.d.ts',
      'src/internal_only.d.ts',
    ]);
    assert.deepEqual(entrypoints, [
      {prefix: '', file: 'src/index.d.ts'},
      {prefix: 'v1_0', file: 'src/v1_0/index.d.ts'},
    ]);
  });
});

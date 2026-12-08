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

import {readdirSync, readFileSync} from 'fs';
import {dirname, join, resolve} from 'path';
import {fileURLToPath} from 'url';

import {describe, expect, it} from 'vitest';

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const PKG_ROOT = resolve(THIS_DIR, '..');
const SRC_ROOT = resolve(PKG_ROOT, 'src');

const FORBIDDEN_DEEP_IMPORT_RE =
  /from\s+['"](?:@a2ui\/agent\/(?:src|dist)\/|@a2ui\/web_core\/(?:src|dist)\/|\.\.\/\.\.\/a2ui_agent\/)/;

const FORBIDDEN_FRAMEWORK_DEPS = new Set([
  'express',
  'fastify',
  'koa',
  'hono',
  '@a2a-js/sdk',
  '@google/genai',
  'axios',
  'node-fetch',
  'undici',
]);

function collectTsFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir, {withFileTypes: true})) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectTsFiles(full));
    } else if (entry.isFile() && entry.name.endsWith('.ts')) {
      results.push(full);
    }
  }
  return results;
}

describe('@a2ui/agent-experimental public API boundary', () => {
  it('contains zero deep imports into @a2ui/agent or @a2ui/web_core internals', () => {
    const files = collectTsFiles(SRC_ROOT);
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const content = readFileSync(file, 'utf8');
      expect(content, `Deep internal import found in ${file}`).not.toMatch(
        FORBIDDEN_DEEP_IMPORT_RE,
      );
    }
  });

  it('declares zero HTTP or framework runtime dependencies and stays workspace-private', () => {
    const pkg = JSON.parse(readFileSync(resolve(PKG_ROOT, 'package.json'), 'utf8')) as {
      private?: boolean;
      dependencies?: Record<string, string>;
    };
    expect(pkg.private).toBe(true);
    const deps = Object.keys(pkg.dependencies ?? {});
    expect(deps.sort()).toEqual(['@a2ui/agent', '@a2ui/web_core']);
    for (const dep of deps) {
      expect(FORBIDDEN_FRAMEWORK_DEPS.has(dep)).toBe(false);
    }
  });
});

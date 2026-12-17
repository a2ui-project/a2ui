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

/**
 * @fileoverview Generates the zod3 subpath entry points (`src/zod3/**\/index.ts`).
 *
 * Each zod3 index re-exports only the schema constants and inferred types that
 * the matching default index re-exports from the generated schema modules, so
 * the two flavours stay name-for-name identical. It also mirrors the
 * hand-written v0.8 schema modules into the zod3 tree.
 *
 * Run after the schema and catalog generators: it reads the zod3 tree they emit.
 */

import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {mirrorToZod3} from './zod-generator-core.mjs';

const srcDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'src');

const HEADER = `/*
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

// AUTO-GENERATED FILE - DO NOT EDIT MANUALLY
// Generated from the default index of this directory via scripts/generate-zod3-indexes.mjs
`;

/** Parses `export [type] {a, type B, c as d} from '<spec>'` statements. */
function parseExports(source) {
  const statements = [];
  const re = /export\s+(type\s+)?\{([^}]*)\}\s+from\s+'([^']+)'/g;
  let m;
  while ((m = re.exec(source))) {
    const typeOnly = Boolean(m[1]);
    const entries = m[2]
      .split(',')
      .map(e => e.trim())
      .filter(Boolean)
      .map(text => {
        const isType = typeOnly || text.startsWith('type ');
        const name = text
          .replace(/^type\s+/, '')
          .split(/\s+as\s+/)[0]
          .trim();
        return {text, name, isType};
      });
    statements.push({typeOnly, entries, spec: m[3], text: m[0]});
  }
  return statements;
}

/** Names a generated module exports, constants and types alike. */
function exportedNames(path) {
  const names = new Set();
  const re =
    /^export\s+(?:declare\s+)?(?:const|let|function|type|interface|class)\s+([A-Za-z0-9_$]+)/gm;
  const source = readFileSync(path, 'utf8');
  let m;
  while ((m = re.exec(source))) names.add(m[1]);
  return names;
}

function writeIndex(relDir, body) {
  const out = join(srcDir, 'zod3', relDir, 'index.ts');
  mkdirSync(dirname(out), {recursive: true});
  writeFileSync(out, HEADER + body);
}

/** Root entry (`v1_0`, `v0_9`, `v0_8`): the statements that re-export the schema modules. */
function generateRootIndex(version) {
  const defaultIndex = readFileSync(join(srcDir, version, 'index.ts'), 'utf8');
  const statements = parseExports(defaultIndex).filter(s => /^\.\/schema\//.test(s.spec));
  if (statements.length === 0) throw new Error(`No schema re-exports found in ${version}/index.ts`);
  writeIndex(version, '\n' + statements.map(s => s.text + ';').join('\n') + '\n');
}

/**
 * Catalog entry: from each generated module, the names the default index
 * re-exports from anywhere (implementations and theme code are not in the
 * generated modules, so they drop out of the intersection).
 */
function generateCatalogIndex(relDir, modules, {wildcard = false} = {}) {
  let body = '\n';
  if (wildcard) {
    for (const mod of modules) body += `export * from '${mod}';\n`;
    writeIndex(relDir, body);
    return;
  }
  const statements = parseExports(readFileSync(join(srcDir, relDir, 'index.ts'), 'utf8'));
  const wanted = new Map();
  for (const s of statements) for (const e of s.entries) wanted.set(e.name, e);
  for (const mod of modules) {
    const path = join(srcDir, 'zod3', relDir, mod.replace(/\.js$/, '.ts'));
    const present = exportedNames(path);
    const entries = [...wanted.values()].filter(e => present.has(e.name));
    if (entries.length > 0) {
      body += `export {\n${entries.map(e => `  ${e.text},`).join('\n')}\n} from '${mod}';\n`;
    }
  }
  writeIndex(relDir, body);
}

mirrorToZod3(
  ['v0_8/schema/common-types.ts', 'v0_8/schema/server-to-client.ts'].filter(p =>
    existsSync(join(srcDir, p)),
  ),
);

generateRootIndex('v1_0');
generateRootIndex('v0_9');
generateRootIndex('v0_8');
generateCatalogIndex('catalogs/basic/v1', [
  './components/basic_components.js',
  './functions/basic_functions_api.js',
]);
generateCatalogIndex('v0_9/basic_catalog', [
  './components/basic_components.js',
  './functions/basic_functions_api.js',
]);
generateCatalogIndex('v0_8/basic_catalog', ['./components/basic_components.js'], {wildcard: true});

console.log('Successfully generated zod3 entry points.');

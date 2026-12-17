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

import {existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync} from 'node:fs';
import {dirname, join, relative, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {jsonSchemaToZod} from 'json-schema-to-zod';

const SRC_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'src');

/**
 * The two emit flavours of every generated schema module.
 *
 * - `zod4`: the default tree under `src/`, importing `zod/v4`.
 * - `zod3`: a mirror tree under `src/zod3/`, importing `zod/v3`, for hosts that
 *   author catalogs with zod 3 and embed web_core's schema constants in their
 *   own `z.object(...)`.
 */
export const FLAVOURS = ['zod4', 'zod3'];

let currentFlavour = 'zod4';

/**
 * Modules (relative to `src/`) that exist in both trees. A relative import that
 * resolves to one of these stays inside the zod3 tree when emitting the zod3
 * flavour; every other relative import (zod-agnostic helpers such as
 * `child-ref-helpers`, `uax31`, catalog types) is re-pointed at the default tree.
 */
const ZOD3_TREE_MODULES = [/^(v0_8|v0_9|v1_0)\/schema\//, /^types\/common-types\.(js|ts)$/];

/** The flavour the generators are currently emitting. */
export function getFlavour() {
  return currentFlavour;
}

/**
 * Runs `fn` once per flavour (default tree first, then the zod3 tree). The
 * zod-4-only syntax transforms are applied only while the flavour is `zod4`.
 *
 * @param {function(string): void} fn Generator body; receives the flavour name.
 */
export function forEachFlavour(fn) {
  try {
    for (const flavour of FLAVOURS) {
      currentFlavour = flavour;
      fn(flavour);
    }
  } finally {
    currentFlavour = 'zod4';
  }
}

/**
 * Maps a path in the default tree to its location in the zod3 tree.
 *
 * @param {string} path Absolute path under `src/`.
 * @return {string} Absolute path under `src/zod3/`.
 */
export function zod3PathOf(path) {
  return join(SRC_DIR, 'zod3', relative(SRC_DIR, path));
}

/** Maps a default-tree path to the location used by the current flavour. */
export function flavourPath(path) {
  return currentFlavour === 'zod3' ? zod3PathOf(path) : path;
}

/**
 * Rewrites a default-tree module's source for the zod3 tree: `zod/v4` becomes
 * `zod/v3` and relative imports are re-resolved from the new location.
 */
function toZod3Source(origPath, content) {
  const origDir = dirname(origPath);
  const newDir = dirname(zod3PathOf(origPath));
  return content
    .replace(/from 'zod\/v4'/g, "from 'zod/v3'")
    .replace(/from '(\.[^']*)'/g, (match, spec) => {
      const target = resolve(origDir, spec);
      const rel = relative(SRC_DIR, target);
      if (ZOD3_TREE_MODULES.some(re => re.test(rel))) return match;
      const next = relative(newDir, target).split('\\').join('/');
      return `from '${next.startsWith('.') ? next : './' + next}'`;
    });
}

function writeFileEnsuringDir(path, content) {
  mkdirSync(dirname(path), {recursive: true});
  writeFileSync(path, content);
}

/**
 * Writes a generated module for the current flavour. `path` is the default-tree
 * location; the zod3 flavour lands in the mirror tree.
 */
export function emitGeneratedFile(path, content) {
  if (currentFlavour === 'zod3') {
    writeFileEnsuringDir(zod3PathOf(path), toZod3Source(path, content));
  } else {
    writeFileEnsuringDir(path, content);
  }
}

/**
 * Writes a module whose text does not depend on the flavour (it carries no
 * json-schema-to-zod output) to both trees.
 */
export function emitBothFlavours(path, content) {
  writeFileEnsuringDir(path, content);
  writeFileEnsuringDir(zod3PathOf(path), toZod3Source(path, content));
}

const MIRROR_BANNER = `
// AUTO-GENERATED FILE - DO NOT EDIT MANUALLY
// Mirrored from the default tree by scripts/zod-generator-core.mjs: \`zod/v3\` in place of \`zod/v4\`.
`;

/**
 * Mirrors hand-written default-tree zod modules into the zod3 tree, so that the
 * zod3 schema indexes can re-export the same helpers.
 *
 * @param {string[]} relPaths Paths relative to `src/`.
 */
export function mirrorToZod3(relPaths) {
  for (const rel of relPaths) {
    const origPath = join(SRC_DIR, rel);
    const source = readFileSync(origPath, 'utf8');
    const end = source.indexOf('*/') + 2;
    const mirrored = source.slice(0, end) + '\n' + MIRROR_BANNER + source.slice(end);
    writeFileEnsuringDir(zod3PathOf(origPath), toZod3Source(origPath, mirrored));
  }
}

/**
 * Returns the standard Apache 2.0 file header for generated files.
 *
 * @param {string} version Specification version string (e.g. 'v0.9', 'v1.0').
 * @param {string} [generatorSource] Generator script name.
 * @return {string} File header comment block.
 */
export function getHeader(version, generatorSource = 'scripts/generate-zod-schemas.mjs') {
  return `/*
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
// Generated from specification/${version}/json/ via ${generatorSource}
`;
}

/**
 * Cleans generic syntax emitted by json-schema-to-zod.
 *
 * @param {string} code Raw JS string.
 * @return {string} Cleaned code.
 */
export function transformZodSyntax(code) {
  let clean = code;
  clean = clean.replace(
    /export const ([A-Za-z0-9_]+Schema): z\.ZodType<unknown> =/g,
    'export const $1 =',
  );
  clean = clean.replace(/z\.literal\("__REF__([^"]+)__"\)/g, '$1');
  clean = clean.replace(/z\.core\.\$ZodIssue/g, 'z.ZodIssue');
  if (currentFlavour === 'zod4') {
    // zod 4: issue codes are plain strings and `z.record` always takes a key type.
    clean = clean.replace(/z\.ZodIssueCode\.(\w+)/g, "'$1'");
    clean = addRecordKeyTypes(clean);
  }
  clean = clean.replace(/ctx\.addIssue\(([^;]+)\);/g, 'ctx.addIssue($1 as any);');
  clean = clean.replace(/== i\)/g, '=== i)');
  return clean;
}

/**
 * Rewrites single-argument `z.record(<value>)` calls to `z.record(z.string(), <value>)`.
 * Balanced-paren aware, so nested calls and string literals are left intact.
 *
 * @param {string} code Source text.
 * @return {string} Source text where every `z.record` has a key type.
 */
export function addRecordKeyTypes(code) {
  const re = /\bz\s*\.record\(/g;
  let out = '';
  let last = 0;
  let m;
  while ((m = re.exec(code))) {
    const open = m.index + m[0].length;
    let depth = 1;
    let commas = 0;
    let i = open;
    for (; i < code.length && depth > 0; i++) {
      const c = code[i];
      if (c === '"' || c === "'" || c === '`') {
        for (i++; i < code.length && code[i] !== c; i++) if (code[i] === '\\') i++;
      } else if (c === '(' || c === '[' || c === '{') depth++;
      else if (c === ')' || c === ']' || c === '}') depth--;
      else if (c === ',' && depth === 1 && code.slice(i + 1).trimStart()[0] !== ')') commas++;
    }
    out += code.slice(last, open);
    // `i - 1` is the closing paren; an empty argument list is left alone.
    if (commas === 0 && code.slice(open, i - 1).trim() !== '') out += 'z.string(), ';
    last = open;
  }
  return out + code.slice(last);
}

/**
 * Recursively extracts all #/$defs/ references for a given schema node.
 *
 * @param {object} node Schema node.
 * @param {Set<string>} deps Set of accumulated dependencies.
 * @return {Set<string>} The dependency set.
 */
export function getDependencies(node, deps = new Set(), parentDefName) {
  if (!node || typeof node !== 'object') return deps;
  if (Array.isArray(node)) {
    node.forEach(child => getDependencies(child, deps, parentDefName));
    return deps;
  }
  if (typeof node.$ref === 'string' && node.$ref.startsWith('#/$defs/')) {
    deps.add(node.$ref.replace('#/$defs/', ''));
  }
  for (const [key, val] of Object.entries(node)) {
    if (key === 'oneOf' && parentDefName === 'FunctionCall') {
      continue;
    }
    getDependencies(val, deps, parentDefName);
  }
  return deps;
}

/**
 * Analyzes the schema definition dependency graph, detects cycles using DFS,
 * and produces a valid topological ordering along with the set of cyclic/lazy edges.
 *
 * @param {Record<string, object>} defs Map of definition names to JSON Schema objects.
 * @return {{topologicalOrder: string[], lazyEdges: Set<string>}}
 */
export function analyzeDependencies(defs) {
  const graph = new Map();
  for (const [name, def] of Object.entries(defs)) {
    graph.set(name, getDependencies(def, new Set(), name));
  }

  const visiting = new Set();
  const visited = new Set();
  const topologicalOrder = [];
  const lazyEdges = new Set();

  function visit(node) {
    if (visited.has(node) || visiting.has(node)) return;

    visiting.add(node);
    for (const dep of graph.get(node) || []) {
      if (visiting.has(dep)) {
        // Cycle detected: dep must be lazily evaluated in node
        lazyEdges.add(`${node}->${dep}`);
      } else if (!visited.has(dep) && graph.has(dep)) {
        visit(dep);
      }
    }
    visiting.delete(node);
    visited.add(node);
    topologicalOrder.push(node);
  }

  for (const name of graph.keys()) {
    visit(name);
  }

  return {topologicalOrder, lazyEdges};
}

/**
 * Resolves a $ref pointer to an AST placeholder or Zod lazy wrapper.
 *
 * @param {string} refString The $ref pointer string.
 * @param {string} parentDefName The enclosing definition name.
 * @param {Set<string>} [lazyEdges] Set of detected cycle edges.
 * @param {string[]} [topologicalOrder] Topologically sorted definition names.
 * @return {object|null} Modified JSON Schema node or null.
 */
export function resolveRefTarget(refString, parentDefName, lazyEdges, topologicalOrder) {
  if (refString.startsWith('https://') || refString.startsWith('http://')) {
    return {type: 'object', additionalProperties: true};
  }
  if (refString === 'catalog.json#/$defs/theme') {
    return {};
  }
  if (refString.startsWith('catalog.json#/$defs/')) {
    return {type: 'object', additionalProperties: true};
  }
  const idx = refString.indexOf('#/$defs/');
  if (idx === -1) return null;
  const targetName = refString.substring(idx + 8);
  if (targetName === 'theme') {
    return {};
  }
  if (targetName === 'anyFunction' || targetName === 'anyComponent') {
    return {type: 'object', additionalProperties: true};
  }
  if (
    lazyEdges &&
    (lazyEdges.has(`${parentDefName}->${targetName}`) ||
      (topologicalOrder &&
        topologicalOrder.indexOf(targetName) > topologicalOrder.indexOf(parentDefName)))
  ) {
    return {enum: [`__REF__z.lazy(() => ${targetName}Schema)__`]};
  }
  if (targetName === 'ComponentId') {
    return {enum: ['__REF__ComponentIdSchema__']};
  }
  return {enum: ['__REF__' + targetName + 'Schema__']};
}

/**
 * Whether a schema only constrains which keys are present, such as
 * `{required: ['a'], not: {required: ['b']}}`.
 *
 * @param {unknown} branch Schema node.
 * @return {boolean} True for a key-presence-only schema.
 */
function isKeyPresenceSchema(branch) {
  if (!branch || typeof branch !== 'object' || Array.isArray(branch)) return false;
  if (!Object.keys(branch).every(k => k === 'required' || k === 'not')) return false;
  if (branch.required !== undefined && !Array.isArray(branch.required)) return false;
  if (branch.not === undefined) return Array.isArray(branch.required);
  // `not: {required: [a, b]}` means "not all of a and b", which a single
  // `false` per key cannot express, so only single-key exclusions qualify.
  const not = branch.not;
  return (
    not !== null &&
    typeof not === 'object' &&
    Object.keys(not).length === 1 &&
    Array.isArray(not.required) &&
    not.required.length === 1
  );
}

/**
 * Rewrites key-presence-only `oneOf`/`anyOf` branches into object schemas.
 *
 * json-schema-to-zod ignores `required` on schemas without `properties`, so
 * `not: {required: ['b']}` compiles to `!z.any().safeParse(value).success`,
 * which rejects every value. Each required key takes its schema from the
 * enclosing object's `properties`, and each excluded key becomes `false`,
 * which only passes when the key is absent. A branch that requires a key the
 * enclosing object does not declare is left as it is.
 *
 * @param {object} node Schema node.
 * @return {object} The node with rewritten branches.
 */
function expandKeyPresenceBranches(node) {
  if (!node.properties) return node;
  const rewrite = branches =>
    branches.map(branch => {
      if (!isKeyPresenceSchema(branch)) return branch;
      const required = branch.required ?? [];
      if (!required.every(key => node.properties[key])) return branch;
      const properties = {};
      for (const key of required) {
        const schema = {...node.properties[key]};
        delete schema.description;
        properties[key] = schema;
      }
      for (const key of branch.not?.required ?? []) properties[key] = false;
      return {type: 'object', properties, required};
    });
  const res = {...node};
  for (const k of ['oneOf', 'anyOf']) {
    if (Array.isArray(res[k])) res[k] = rewrite(res[k]);
  }
  return res;
}

/**
 * Recursively prepares JSON Schema nodes by resolving local/remote #/$defs references.
 *
 * @param {object} node Schema node.
 * @param {string} parentDefName Enclosing definition name.
 * @param {Set<string>} [lazyEdges] Set of detected cycle edges.
 * @param {string[]} [topologicalOrder] Topologically sorted definition names.
 * @return {object} Prepared schema node.
 */
export function prepareRef(node, parentDefName, lazyEdges, topologicalOrder) {
  if (!node || typeof node !== 'object') return node;
  if (Array.isArray(node)) {
    return node.map(n => prepareRef(n, parentDefName, lazyEdges, topologicalOrder));
  }
  if (typeof node.$ref === 'string') {
    const resolved = resolveRefTarget(node.$ref, parentDefName, lazyEdges, topologicalOrder);
    if (resolved) return resolved;
  }
  if (
    Array.isArray(node.allOf) &&
    node.allOf.length === 2 &&
    node.allOf.some(item => item.$ref && item.$ref.includes('FunctionCall')) &&
    node.allOf.some(item => item.properties && item.properties.returnType)
  ) {
    const fnRef = node.allOf.find(item => item.$ref && item.$ref.includes('FunctionCall'));
    return prepareRef(fnRef, parentDefName, lazyEdges, topologicalOrder);
  }
  const res = {};
  for (const [k, v] of Object.entries(expandKeyPresenceBranches(node))) {
    // Simplify oneOf to anyOf for union schemas so jsonSchemaToZod emits clean z.union([...])
    if (
      k === 'oneOf' &&
      Array.isArray(v) &&
      parentDefName !== 'FunctionCall' &&
      parentDefName !== 'FunctionResponse'
    ) {
      res['anyOf'] = v.map(n => prepareRef(n, parentDefName, lazyEdges, topologicalOrder));
    } else if (k === 'oneOf' && parentDefName === 'FunctionCall') {
      // Omit external catalog anyFunction hook from FunctionCall object definition
      continue;
    } else if (k === 'patternProperties' && parentDefName === 'Extensions') {
      continue;
    } else {
      res[k] = prepareRef(v, parentDefName, lazyEdges, topologicalOrder);
    }
  }
  if (parentDefName === 'Extensions' && !res.type) {
    res.type = 'object';
    res.additionalProperties = true;
  }
  if (res.properties && !res.type) {
    res.type = 'object';
  }
  if (node.const !== undefined && typeof node.const !== 'object' && !res.enum) {
    res.type = typeof node.const;
    res.enum = [node.const];
    delete res.const;
  }
  return res;
}

/**
 * Compiles a single schema definition into Zod TypeScript code.
 *
 * @param {object} rawDef JSON Schema definition object.
 * @param {string} name Definition identifier.
 * @param {object} [options] Options for compilation.
 * @param {Set<string>} [options.lazyEdges] Detected cyclic edges.
 * @param {string[]} [options.topologicalOrder] Topologically sorted definition names.
 * @param {function} [options.transformCode] Custom code transform callback.
 * @return {string} Generated TypeScript code string.
 */
export function compileDefToZod(rawDef, name, options = {}) {
  const prep = prepareRef(rawDef, name, options.lazyEdges, options.topologicalOrder);
  const zOptions = {
    module: 'esm',
    name: `${name}Schema`,
    noImport: true,
  };
  if (options.emitType !== false) {
    zOptions.type = options.type || name;
  }
  let code = jsonSchemaToZod(prep, zOptions);
  code = transformZodSyntax(code);
  if (options.transformCode) {
    code = options.transformCode(code, name);
  }
  return code;
}

/**
 * Generates an index.ts file re-exporting all .ts files in a directory.
 *
 * @param {string} destDir Target schema directory.
 * @param {string} version Version identifier.
 * @param {string} [generatorSource] Generator script name.
 */
export function writeIndexFile(destDir, version, generatorSource) {
  if (currentFlavour === 'zod3' && existsSync(join(destDir, 'helpers.ts'))) {
    mirrorToZod3([relative(SRC_DIR, join(destDir, 'helpers.ts'))]);
  }
  const generatedFiles = readdirSync(flavourPath(destDir))
    .filter(
      f => f.endsWith('.ts') && !f.endsWith('.test.ts') && f !== 'index.ts' && f !== 'helpers.ts',
    )
    .sort();

  let indexTs = getHeader(version, generatorSource);
  for (const file of generatedFiles) {
    indexTs += `export * from './${file.replace('.ts', '.js')}';\n`;
  }
  indexTs += `export * from './helpers.js';\n`;

  emitGeneratedFile(join(destDir, 'index.ts'), indexTs);
}

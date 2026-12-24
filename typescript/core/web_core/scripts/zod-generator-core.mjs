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

import {readdirSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {jsonSchemaToZod} from 'json-schema-to-zod';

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
  clean = clean.replace(/ctx\.addIssue\(([^;]+)\);/g, 'ctx.addIssue($1 as any);');
  clean = clean.replace(/== i\)/g, '=== i)');
  return clean;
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
    } else if (
      k === 'pattern' &&
      parentDefName === 'ComponentId' &&
      v === '^[\\p{XID_Start}_][\\p{XID_Continue}]*$'
    ) {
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

/** Keys that describe a value without constraining it. */
const ANNOTATION_KEYS = new Set(['$comment', 'deprecated', 'description', 'examples', 'title']);

/**
 * Collects the schemas of required properties that accept any value.
 *
 * json-schema-to-zod compiles such a schema to `z.any()`, and Zod lets a key be missing when
 * its schema accepts `undefined`, so the property would not be required.
 *
 * @param {unknown} node Prepared schema node.
 * @param {Set<object>} [found] The schemas collected so far.
 * @return {Set<object>} The schemas.
 */
function requiredAnyValueSchemas(node, found = new Set()) {
  if (!node || typeof node !== 'object') return found;
  if (node.properties && Array.isArray(node.required)) {
    for (const key of node.required) {
      const schema = node.properties[key];
      if (
        schema &&
        typeof schema === 'object' &&
        Object.keys(schema).every(k => ANNOTATION_KEYS.has(k))
      ) {
        found.add(schema);
      }
    }
  }
  for (const child of Object.values(node)) requiredAnyValueSchemas(child, found);
  return found;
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
  const requiredAnyValue = requiredAnyValueSchemas(prep);
  const zOptions = {
    module: 'esm',
    name: `${name}Schema`,
    noImport: true,
    // A required property that accepts any value rejects a missing key.
    parserOverride: schema =>
      requiredAnyValue.has(schema)
        ? "z.any().refine((value): value is NonNullable<unknown> | null => value !== undefined, 'Required')" +
          (schema.description ? `.describe(${JSON.stringify(schema.description)})` : '')
        : undefined,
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
  const generatedFiles = readdirSync(destDir)
    .filter(
      f => f.endsWith('.ts') && !f.endsWith('.test.ts') && f !== 'index.ts' && f !== 'helpers.ts',
    )
    .sort();

  let indexTs = getHeader(version, generatorSource);
  for (const file of generatedFiles) {
    indexTs += `export * from './${file.replace('.ts', '.js')}';\n`;
  }
  indexTs += `export * from './helpers.js';\n`;

  writeFileSync(join(destDir, 'index.ts'), indexTs);
}

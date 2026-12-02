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

import {z} from 'zod';

import {validateMetadata} from '../common/metadata.js';
import {isAtLeastVersion} from '../common/semver.js';
import {assertUax31Identifier} from '../common/uax31.js';
import {A2uiCatalogError} from '../errors.js';
import {CommonSchemas, ComponentCommonSchema} from '../types/common-types.js';
import {markStandardMixinSchema} from './component_envelope.js';
import {exclusiveUnion} from './exclusive_union.js';
import {JsonComponentApi, JsonFunctionApi} from './json_entries.js';
import {
  buildComponentUnion,
  buildFunctionUnion,
  deepCopyJson,
  deepFreeze,
} from './schema_serializer.js';
import type {CatalogDocumentOptions, ComponentApi, FunctionApi} from './types.js';

/**
 * The fields of a parsed catalog document: its ID, version and entries, and
 * the document-level fields a `Catalog` keeps so that `toJson` reproduces the
 * document.
 */
export interface ParsedCatalogSchema extends CatalogDocumentOptions {
  id: string;
  protocolVersion: string;
  components: ComponentApi[];
  functions: FunctionApi[];
  themeSchema?: z.ZodObject<z.ZodRawShape>;
}

/**
 * Result of collecting evaluated object keys for an instance under Draft 2020-12.
 */
interface EvaluatedObjectKeysResult {
  keys: Set<string>;
  evaluatesAll: boolean;
}

/**
 * Precompiled evaluator node for collecting evaluated keys under `unevaluatedProperties: false`.
 */
interface EvaluatedKeysNode {
  staticKeys: string[];
  patternRegexes: RegExp[];
  evaluatesAll: boolean;
  refTarget?: EvaluatedKeysNode;
  allOf: EvaluatedKeysNode[];
  conditional?: {
    ifZod: z.ZodTypeAny;
    ifNode: EvaluatedKeysNode;
    thenNode?: EvaluatedKeysNode;
    elseNode?: EvaluatedKeysNode;
  };
  anyOf: Array<{zod: z.ZodTypeAny; node: EvaluatedKeysNode}>;
  oneOf: Array<{zod: z.ZodTypeAny; node: EvaluatedKeysNode}>;
  dependentSchemas: Array<{trigger: string; zod: z.ZodTypeAny; node: EvaluatedKeysNode}>;
}

/**
 * Protocol version assumed for a catalog schema that does not declare one.
 *
 * Catalog schemas only began carrying `protocolVersion` at v1.0, so a schema
 * that omits it predates that field.
 */
export const DEFAULT_PROTOCOL_VERSION = '0.9';

/**
 * Resolves a JSON Pointer within a root JSON document.
 *
 * Follows RFC 6901 pointer unescaping (~1 -> /, ~0 -> ~).
 *
 * @param rootDoc Root JSON document to resolve within.
 * @param pointer RFC 6901 JSON pointer string.
 * @returns The resolved document subtree, or undefined if not found.
 */
function resolveJsonPointer(
  rootDoc: Record<string, unknown>,
  pointer: string,
): Record<string, unknown> | undefined {
  if (!pointer.startsWith('#/')) return undefined;
  const segments = pointer
    .slice(2)
    .split('/')
    .map(s => s.replace(/~1/g, '/').replace(/~0/g, '~'));

  let curr: unknown = rootDoc;
  for (const seg of segments) {
    if (curr && typeof curr === 'object' && seg in curr) {
      curr = (curr as Record<string, unknown>)[seg];
    } else {
      return undefined;
    }
  }
  return typeof curr === 'object' && curr !== null ? (curr as Record<string, unknown>) : undefined;
}

/**
 * Resolves a standard protocol `$ref` to its corresponding common type schema.
 *
 * @param ref JSON Schema reference string.
 * @returns The matching Zod schema, or undefined if not a known protocol definition.
 */
function resolveProtocolRef(ref: string): z.ZodTypeAny | undefined {
  const defName = ref.split(/#\/(?:\$defs|definitions)\//)[1];
  return defName && Object.hasOwn(CommonSchemas, defName)
    ? (CommonSchemas as Record<string, z.ZodTypeAny>)[defName]
    : undefined;
}

/**
 * Converts an array of JSON Schema enum values to a Zod schema.
 *
 * @param values Allowed enum values.
 * @returns Zod enum, literal, or union schema representing the allowed values.
 */
function convertEnumToZod(values: unknown[]): z.ZodTypeAny {
  if (values.length === 0) {
    return z.unknown();
  }
  if (values.every(v => typeof v === 'string')) {
    return z.enum(values as [string, ...string[]]);
  }
  if (values.length === 1) {
    return z.literal(values[0] as string | number | boolean);
  }
  return z.union(
    values.map(v => z.literal(v as string | number | boolean)) as unknown as [
      z.ZodTypeAny,
      z.ZodTypeAny,
      ...z.ZodTypeAny[],
    ],
  );
}

/**
 * Serializes a value to canonical JSON with deterministically sorted object keys.
 *
 * Produces identical strings for semantically equivalent values regardless of
 * object property insertion order.
 *
 * @param val Value to serialize.
 * @returns Deterministic JSON string representation.
 */
function canonicalJsonStringify(val: unknown): string {
  if (val === null || typeof val !== 'object') {
    return JSON.stringify(val);
  }
  if (Array.isArray(val)) {
    return `[${val.map(canonicalJsonStringify).join(',')}]`;
  }
  const keys = Object.keys(val as Record<string, unknown>).sort();
  const entries = keys.map(
    k => `${JSON.stringify(k)}:${canonicalJsonStringify((val as Record<string, unknown>)[k])}`,
  );
  return `{${entries.join(',')}}`;
}

/**
 * Applies JSON Schema conditional `if` / `then` / `else` validation to a Zod schema.
 *
 * Per JSON Schema Draft 2020-12:
 * - When `if` is absent, `then` and `else` have no effect.
 * - When `if` is present and validates the instance, `then` (if present) must also succeed.
 * - When `if` is present and fails on the instance, `else` (if present) must succeed.
 */
function applyConditionalSchemaConstraint(
  baseZod: z.ZodTypeAny,
  schema: Record<string, unknown>,
  docRoot?: Record<string, unknown>,
  activePointers = new Set<string>(),
  cache = new Map<string, z.ZodTypeAny>(),
): z.ZodTypeAny {
  if (typeof schema.if !== 'boolean' && !isPlainObject(schema.if)) {
    return baseZod;
  }
  const hasThenBranch = schema.then === false || isPlainObject(schema.then);
  const hasElseBranch = schema.else === false || isPlainObject(schema.else);
  if (!hasThenBranch && !hasElseBranch) {
    return baseZod;
  }

  const conditionSchema =
    typeof schema.if === 'boolean'
      ? schema.if
        ? z.any()
        : z.never()
      : convertPropertyToZod(schema.if, docRoot, new Set(activePointers), cache);
  const thenBranchSchema =
    schema.then === false
      ? z.never({message: 'Value matched conditional "if" schema with "then: false"'})
      : isPlainObject(schema.then)
        ? convertPropertyToZod(schema.then, docRoot, new Set(activePointers), cache)
        : undefined;
  const elseBranchSchema =
    schema.else === false
      ? z.never({message: 'Value failed conditional "if" schema with "else: false"'})
      : isPlainObject(schema.else)
        ? convertPropertyToZod(schema.else, docRoot, new Set(activePointers), cache)
        : undefined;

  return z.preprocess((val, ctx) => {
    const matched = conditionSchema.safeParse(val).success;
    const selectedBranch = matched ? thenBranchSchema : elseBranchSchema;
    if (!selectedBranch) {
      return val;
    }
    const parsed = selectedBranch.safeParse(val);
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: issue.message,
          path: issue.path,
        });
      }
    }
    return val;
  }, baseZod);
}

/**
 * Precompiles a lightweight evaluator tree for collecting evaluated object keys
 * at schema-load time so `applyUnevaluatedPropertiesConstraint` avoids building
 * `RegExp` instances and Zod schemas on every validation call.
 */
function compileEvaluatedKeysNode(
  schema: Record<string, unknown>,
  rootDoc?: Record<string, unknown>,
  visitedPointers = new Set<string>(),
  defCache = new Map<string, z.ZodTypeAny>(),
  nodeCache = new Map<Record<string, unknown>, EvaluatedKeysNode>(),
): EvaluatedKeysNode {
  const existingNode = nodeCache.get(schema);
  if (existingNode) {
    return existingNode;
  }

  const staticKeys = new Set<string>();
  const patternRegexes: RegExp[] = [];
  const evaluatesAll =
    schema.additionalProperties === true ||
    isPlainObject(schema.additionalProperties) ||
    schema.unevaluatedProperties === true ||
    isPlainObject(schema.unevaluatedProperties);

  if (typeof schema.$ref === 'string' && !(rootDoc && schema.$ref.startsWith('#/'))) {
    const protocolMirror = resolveProtocolRef(schema.$ref);
    if (protocolMirror) {
      for (const key of getDeclaredSchemaKeys(protocolMirror)) {
        staticKeys.add(key);
      }
    }
  }

  if (isPlainObject(schema.properties)) {
    for (const key of Object.keys(schema.properties)) {
      staticKeys.add(key);
    }
  }

  if (isPlainObject(schema.patternProperties)) {
    for (const pattern of Object.keys(schema.patternProperties)) {
      try {
        patternRegexes.push(new RegExp(pattern, 'u'));
      } catch {
        // ignore invalid regex
      }
    }
  }

  const node: EvaluatedKeysNode = {
    staticKeys: Array.from(staticKeys),
    patternRegexes,
    evaluatesAll,
    allOf: [],
    anyOf: [],
    oneOf: [],
    dependentSchemas: [],
  };
  nodeCache.set(schema, node);

  if (typeof schema.$ref === 'string' && rootDoc && schema.$ref.startsWith('#/')) {
    const target = resolveJsonPointer(rootDoc, schema.$ref);
    if (isPlainObject(target)) {
      const nextVisited = new Set(visitedPointers);
      nextVisited.add(schema.$ref);
      node.refTarget = compileEvaluatedKeysNode(target, rootDoc, nextVisited, defCache, nodeCache);
    }
  }

  if (Array.isArray(schema.allOf)) {
    for (const sub of schema.allOf) {
      if (isPlainObject(sub)) {
        node.allOf.push(
          compileEvaluatedKeysNode(sub, rootDoc, visitedPointers, defCache, nodeCache),
        );
      }
    }
  }

  if (typeof schema.if === 'boolean' || isPlainObject(schema.if)) {
    const emptyNode: EvaluatedKeysNode = {
      staticKeys: [],
      patternRegexes: [],
      evaluatesAll: false,
      allOf: [],
      anyOf: [],
      oneOf: [],
      dependentSchemas: [],
    };
    node.conditional = {
      ifZod:
        typeof schema.if === 'boolean'
          ? schema.if
            ? z.any()
            : z.never()
          : convertPropertyToZod(schema.if, rootDoc, new Set(visitedPointers), defCache),
      ifNode: isPlainObject(schema.if)
        ? compileEvaluatedKeysNode(schema.if, rootDoc, visitedPointers, defCache, nodeCache)
        : emptyNode,
      thenNode: isPlainObject(schema.then)
        ? compileEvaluatedKeysNode(schema.then, rootDoc, visitedPointers, defCache, nodeCache)
        : undefined,
      elseNode: isPlainObject(schema.else)
        ? compileEvaluatedKeysNode(schema.else, rootDoc, visitedPointers, defCache, nodeCache)
        : undefined,
    };
  }

  if (Array.isArray(schema.anyOf)) {
    for (const branch of schema.anyOf) {
      if (!isPlainObject(branch)) continue;
      node.anyOf.push({
        zod: convertPropertyToZod(branch, rootDoc, new Set(visitedPointers), defCache),
        node: compileEvaluatedKeysNode(branch, rootDoc, visitedPointers, defCache, nodeCache),
      });
    }
  }

  if (Array.isArray(schema.oneOf)) {
    for (const branch of schema.oneOf) {
      if (!isPlainObject(branch)) continue;
      node.oneOf.push({
        zod: convertPropertyToZod(branch, rootDoc, new Set(visitedPointers), defCache),
        node: compileEvaluatedKeysNode(branch, rootDoc, visitedPointers, defCache, nodeCache),
      });
    }
  }

  if (isPlainObject(schema.dependentSchemas)) {
    for (const [trigger, depSchema] of Object.entries(schema.dependentSchemas)) {
      if (!isPlainObject(depSchema)) continue;
      node.dependentSchemas.push({
        trigger,
        zod: convertPropertyToZod(depSchema, rootDoc, new Set(visitedPointers), defCache),
        node: compileEvaluatedKeysNode(depSchema, rootDoc, visitedPointers, defCache, nodeCache),
      });
    }
  }

  return node;
}

/**
 * Evaluates a precompiled `EvaluatedKeysNode` against a runtime object instance.
 */
function collectEvaluatedObjectKeys(
  node: EvaluatedKeysNode,
  val: Record<string, unknown>,
  instanceKeys: readonly string[],
  out: EvaluatedObjectKeysResult = {keys: new Set<string>(), evaluatesAll: false},
  visitedNodes = new Set<EvaluatedKeysNode>(),
): EvaluatedObjectKeysResult {
  if (visitedNodes.has(node)) {
    return out;
  }
  visitedNodes.add(node);

  for (const key of node.staticKeys) {
    out.keys.add(key);
  }

  for (const regex of node.patternRegexes) {
    for (const key of instanceKeys) {
      if (regex.test(key)) {
        out.keys.add(key);
      }
    }
  }

  if (node.evaluatesAll) {
    out.evaluatesAll = true;
  }

  if (node.refTarget) {
    collectEvaluatedObjectKeys(node.refTarget, val, instanceKeys, out, visitedNodes);
  }

  for (const subNode of node.allOf) {
    collectEvaluatedObjectKeys(subNode, val, instanceKeys, out, visitedNodes);
  }

  if (node.conditional) {
    if (node.conditional.ifZod.safeParse(val).success) {
      collectEvaluatedObjectKeys(node.conditional.ifNode, val, instanceKeys, out, visitedNodes);
      if (node.conditional.thenNode) {
        collectEvaluatedObjectKeys(node.conditional.thenNode, val, instanceKeys, out, visitedNodes);
      }
    } else if (node.conditional.elseNode) {
      collectEvaluatedObjectKeys(node.conditional.elseNode, val, instanceKeys, out, visitedNodes);
    }
  }

  for (const branch of node.anyOf) {
    if (branch.zod.safeParse(val).success) {
      collectEvaluatedObjectKeys(branch.node, val, instanceKeys, out, visitedNodes);
    }
  }

  if (node.oneOf.length > 0) {
    const matchingBranches: EvaluatedKeysNode[] = [];
    for (const branch of node.oneOf) {
      if (branch.zod.safeParse(val).success) {
        matchingBranches.push(branch.node);
      }
    }
    if (matchingBranches.length === 1) {
      collectEvaluatedObjectKeys(matchingBranches[0], val, instanceKeys, out, visitedNodes);
    }
  }

  for (const dep of node.dependentSchemas) {
    if (Object.prototype.hasOwnProperty.call(val, dep.trigger) && dep.zod.safeParse(val).success) {
      collectEvaluatedObjectKeys(dep.node, val, instanceKeys, out, visitedNodes);
    }
  }

  return out;
}

/**
 * Enforces `unevaluatedProperties: false` on a schema object by rejecting any
 * object key not evaluated by `schema` or its matching applicator branches.
 */
function applyUnevaluatedPropertiesConstraint(
  baseZod: z.ZodTypeAny,
  propSchema: Record<string, unknown>,
  rootDoc?: Record<string, unknown>,
  visitedPointers = new Set<string>(),
  defCache = new Map<string, z.ZodTypeAny>(),
): z.ZodTypeAny {
  const isFalse = propSchema.unevaluatedProperties === false;
  const unevalSchema = isPlainObject(propSchema.unevaluatedProperties)
    ? convertPropertyToZod(
        propSchema.unevaluatedProperties,
        rootDoc,
        new Set(visitedPointers),
        defCache,
      )
    : undefined;
  if (!isFalse && !unevalSchema) {
    return baseZod;
  }
  const compiledNode = compileEvaluatedKeysNode(
    {...propSchema, unevaluatedProperties: undefined},
    rootDoc,
    visitedPointers,
    defCache,
  );
  return z.preprocess((val, ctx) => {
    if (!isPlainObject(val)) return val;
    const instanceKeys = Object.keys(val);
    const evaluated = collectEvaluatedObjectKeys(compiledNode, val, instanceKeys);
    if (evaluated.evaluatesAll) return val;
    const unrecognized = instanceKeys.filter(k => !evaluated.keys.has(k));
    if (unrecognized.length === 0) return val;
    if (isFalse) {
      ctx.addIssue({code: z.ZodIssueCode.unrecognized_keys, keys: unrecognized});
    } else if (unevalSchema) {
      for (const key of unrecognized) {
        const res = unevalSchema.safeParse(val[key]);
        if (!res.success) {
          for (const issue of res.error.issues) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              message: issue.message,
              path: [key, ...issue.path],
            });
          }
        }
      }
    }
    return val;
  }, baseZod);
}

/**
 * Enforces JSON Schema `dependentSchemas` on plain object instances.
 *
 * When a trigger property is present on an object (even with value `undefined`
 * if the own property exists), the entire object must also validate against
 * the associated dependent subschema.
 */
function applyDependentSchemasConstraint(
  baseZod: z.ZodTypeAny,
  propSchema: Record<string, unknown>,
  rootDoc?: Record<string, unknown>,
  visitedPointers = new Set<string>(),
  defCache = new Map<string, z.ZodTypeAny>(),
): z.ZodTypeAny {
  if (!isPlainObject(propSchema.dependentSchemas)) {
    return baseZod;
  }
  const entries: Array<{trigger: string; schema: z.ZodTypeAny}> = [];
  for (const [trigger, depSchema] of Object.entries(propSchema.dependentSchemas)) {
    if (depSchema === false) {
      entries.push({
        trigger,
        schema: z.never({message: `Property '${trigger}' is not allowed`}),
      });
    } else if (isPlainObject(depSchema)) {
      entries.push({
        trigger,
        schema: convertPropertyToZod(depSchema, rootDoc, new Set(visitedPointers), defCache),
      });
    }
  }
  if (entries.length === 0) {
    return baseZod;
  }
  return z.preprocess((val, ctx) => {
    if (!isPlainObject(val)) return val;
    for (const {trigger, schema} of entries) {
      if (Object.prototype.hasOwnProperty.call(val, trigger)) {
        const res = schema.safeParse(val);
        if (!res.success) {
          for (const issue of res.error.issues) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              message: issue.message,
              path: issue.path,
            });
          }
        }
      }
    }
    return val;
  }, baseZod);
}

/**
 * Enforces object-level keywords (`properties`, `patternProperties`, `required`,
 * `additionalProperties: false`, `minProperties`, `maxProperties`, `dependentRequired`)
 * and explicit `type: 'object'` declared directly on a schema object that also carries
 * `oneOf`, `anyOf`, or `allOf`.
 */
function applyLocalObjectConstraints(
  baseZod: z.ZodTypeAny,
  propSchema: Record<string, unknown>,
  rootDoc?: Record<string, unknown>,
  visitedPointers = new Set<string>(),
  defCache = new Map<string, z.ZodTypeAny>(),
): z.ZodTypeAny {
  const hasLocalObjectKeywords =
    OBJECT_APPLICATOR_KEYWORDS.some(
      k => k !== 'unevaluatedProperties' && k !== 'dependentSchemas' && propSchema[k] !== undefined,
    ) || propSchema.type === 'object';
  if (!hasLocalObjectKeywords) {
    return baseZod;
  }
  const localValidator =
    propSchema.type === 'object'
      ? convertObjectSchemaToZod(propSchema, rootDoc, visitedPointers, defCache)
      : convertTypelessSchemaToZod(
          {
            ...propSchema,
            if: undefined,
            then: undefined,
            else: undefined,
            not: undefined,
            unevaluatedProperties: undefined,
            dependentSchemas: undefined,
          },
          rootDoc,
          visitedPointers,
          defCache,
        );
  return baseZod.superRefine((val, ctx) => {
    const res = localValidator.safeParse(val);
    if (!res.success) {
      for (const issue of res.error.issues) {
        ctx.addIssue({...issue} as z.IssueData);
      }
    }
  });
}

/**
 * Applies `not`, `default`, and `description` modifiers to a converted Zod schema.
 *
 * @param baseZod Base Zod schema before modifiers.
 * @param propSchema Raw property schema definition.
 * @param rootDoc Optional root schema document for resolving nested references.
 * @param visitedPointers Set of JSON pointer references currently being resolved.
 * @param defCache Cache of previously converted definition schemas.
 * @returns The modified Zod schema.
 */
function finalizePropertyZod(
  baseZod: z.ZodTypeAny,
  propSchema: Record<string, unknown>,
  rootDoc?: Record<string, unknown>,
  visitedPointers?: Set<string>,
  defCache?: Map<string, z.ZodTypeAny>,
): z.ZodTypeAny {
  let result = applyConditionalSchemaConstraint(
    baseZod,
    propSchema,
    rootDoc,
    visitedPointers,
    defCache,
  );
  result = applyDependentSchemasConstraint(result, propSchema, rootDoc, visitedPointers, defCache);
  result = applyUnevaluatedPropertiesConstraint(
    result,
    propSchema,
    rootDoc,
    visitedPointers,
    defCache,
  );
  if (propSchema.not === true || isPlainObject(propSchema.not)) {
    const notSchema =
      propSchema.not === true
        ? z.any()
        : convertPropertyToZod(
            propSchema.not as Record<string, unknown>,
            rootDoc,
            new Set(visitedPointers),
            defCache,
          );
    // Checks the value as written, before `baseZod` fills in the defaults of
    // its properties, which `not` must not see.
    result = z.preprocess((val, ctx) => {
      if (notSchema.safeParse(val).success) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'Value matched prohibited "not" schema',
        });
      }
      return val;
    }, result);
  }
  if (propSchema.default !== undefined) {
    result = result.default(propSchema.default);
  }
  if (typeof propSchema.description === 'string') {
    result = result.describe(propSchema.description);
  }
  return result;
}

/**
 * Converts a JSON Schema `$ref` pointer into a Zod schema.
 *
 * Resolves standard protocol definitions from common types, as well as local
 * `#/$defs/...` pointers within the root document. Handles recursive references
 * using `z.lazy` and caches resolved schemas to break cycles.
 *
 * @param ref JSON Schema reference string.
 * @param propSchema Property schema containing the reference.
 * @param rootDoc Root schema document containing definition targets.
 * @param visitedPointers Set of reference pointers currently on the resolution stack.
 * @param defCache Cache mapping reference strings to resolved Zod schemas.
 * @returns Converted Zod schema, or undefined if the reference cannot be resolved.
 */
function convertRefToZod(
  ref: string,
  propSchema: Record<string, unknown>,
  rootDoc: Record<string, unknown> | undefined,
  visitedPointers: Set<string>,
  defCache: Map<string, z.ZodTypeAny>,
): z.ZodTypeAny | undefined {
  const resolvedProtocol = resolveProtocolRef(ref);
  if (resolvedProtocol) {
    const defName = ref.split(/#\/(?:\$defs|definitions)\//)[1];
    const desc =
      typeof propSchema.description === 'string'
        ? `REF:common_types.json#/$defs/${defName}|${propSchema.description}`
        : resolvedProtocol.description;
    return desc ? resolvedProtocol.describe(desc) : resolvedProtocol;
  }

  if (rootDoc && ref.startsWith('#/')) {
    const localTarget = resolveJsonPointer(rootDoc, ref);
    if (!localTarget) {
      return z.unknown().superRefine((_val, ctx) => {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Unresolvable schema reference: '${ref}'`,
        });
      });
    }
    if (visitedPointers.has(ref)) {
      let cached = defCache.get(ref);
      return z.lazy(() => {
        if (!cached) {
          cached =
            defCache.get(ref) ??
            convertPropertyToZod(localTarget, rootDoc, new Set([ref]), defCache);
          defCache.set(ref, cached);
        }
        return cached;
      });
    }
    let zodType = defCache.get(ref);
    if (!zodType) {
      const nextVisited = new Set(visitedPointers);
      nextVisited.add(ref);
      zodType = convertPropertyToZod(localTarget, rootDoc, nextVisited, defCache);
      defCache.set(ref, zodType);
    }
    if (typeof propSchema.description === 'string') {
      zodType = zodType.describe(propSchema.description);
    }
    return zodType;
  }
  return undefined;
}

/**
 * Converts `oneOf` or `anyOf` JSON Schema unions into a Zod schema.
 *
 * Enforces mutual exclusivity for `oneOf` unions by verifying that valid values
 * match exactly one branch. Preserves metadata such as `default`, `description`,
 * and dynamic string annotations for enum/DataBinding unions.
 *
 * @param propSchema Schema containing `oneOf` or `anyOf` branches.
 * @param rootDoc Root schema document for resolving nested references.
 * @param visitedPointers Set of reference pointers currently on the resolution stack.
 * @param defCache Cache mapping reference strings to resolved Zod schemas.
 * @returns Converted Zod union schema, or undefined if no valid branches exist.
 */
function convertUnionToZod(
  propSchema: Record<string, unknown>,
  rootDoc: Record<string, unknown> | undefined,
  visitedPointers: Set<string>,
  defCache: Map<string, z.ZodTypeAny>,
): z.ZodTypeAny | undefined {
  const isOneOf = Array.isArray(propSchema.oneOf);
  const rawBranches = (propSchema.oneOf || propSchema.anyOf) as unknown[];
  const branches = rawBranches.filter(
    (b): b is Record<string, unknown> => typeof b === 'object' && b !== null,
  );
  if (branches.length === 0) return undefined;

  const enumBranch = branches.find(b => Array.isArray(b.enum));
  const hasBinding = branches.some(
    b => typeof b.$ref === 'string' && b.$ref.includes('DataBinding'),
  );
  const zodBranches = branches.map(b =>
    convertPropertyToZod(b, rootDoc, new Set(visitedPointers), defCache),
  );

  let unionZod: z.ZodTypeAny;
  if (zodBranches.length === 1) {
    unionZod = zodBranches[0];
  } else {
    const tuple = [zodBranches[0], zodBranches[1], ...zodBranches.slice(2)] as const;
    unionZod = isOneOf ? exclusiveUnion(tuple) : z.union(tuple);
  }

  let result = applyLocalObjectConstraints(
    unionZod,
    propSchema,
    rootDoc,
    visitedPointers,
    defCache,
  );
  const desc =
    (typeof propSchema.description === 'string' ? propSchema.description : undefined) ||
    (enumBranch && hasBinding ? 'REF:common_types.json#/$defs/DynamicString' : undefined);
  result = finalizePropertyZod(
    desc ? result.describe(desc) : result,
    propSchema,
    rootDoc,
    visitedPointers,
    defCache,
  );
  return result;
}

/**
 * Checks whether an `allOf` schema and all of its branches can safely be
 * flattened into a single `z.object(...)` without dropping constraints or
 * hoisting `additionalProperties: false` across sibling branches.
 */
function canFastPathMergeAllOf(
  schema: Record<string, unknown>,
  allOfBranches: ReadonlyArray<Record<string, unknown>>,
  docRoot: Record<string, unknown>,
  activePointers: Set<string>,
): boolean {
  const hasRootObjectRules =
    isPlainObject(schema.properties) ||
    isPlainObject(schema.patternProperties) ||
    schema.additionalProperties === false ||
    isPlainObject(schema.additionalProperties);
  if (hasRootObjectRules) {
    return false;
  }

  const declaredPropertyKeys = new Set<string>();

  const recordDeclaredKey = (propKey: string): boolean => {
    if (declaredPropertyKeys.has(propKey)) {
      return false;
    }
    declaredPropertyKeys.add(propKey);
    return true;
  };

  const isBranchPureObject = (
    fragment: Record<string, unknown>,
    seenRefs: Set<string>,
  ): boolean => {
    const hasUnsupportedKeyword =
      fragment.not !== undefined ||
      Array.isArray(fragment.oneOf) ||
      Array.isArray(fragment.anyOf) ||
      fragment.additionalProperties === false ||
      isPlainObject(fragment.additionalProperties) ||
      isPlainObject(fragment.dependentSchemas);
    if (hasUnsupportedKeyword) {
      return false;
    }

    const hasInlineProps = isPlainObject(fragment.properties);
    const hasRef = typeof fragment.$ref === 'string';
    const hasNestedAllOf = Array.isArray(fragment.allOf);

    if (hasInlineProps) {
      for (const propKey of Object.keys(fragment.properties as Record<string, unknown>)) {
        if (!recordDeclaredKey(propKey)) {
          return false;
        }
      }
    } else if (
      fragment.required !== undefined ||
      fragment.minProperties !== undefined ||
      fragment.maxProperties !== undefined ||
      fragment.dependentRequired !== undefined ||
      isPlainObject(fragment.patternProperties) ||
      isPlainObject(fragment.if) ||
      fragment.unevaluatedProperties !== undefined ||
      (!hasRef && !hasNestedAllOf)
    ) {
      return false;
    }

    if (hasRef) {
      const pointer = fragment.$ref as string;
      if (pointer.startsWith('#/')) {
        if (seenRefs.has(pointer)) {
          return false;
        }
        const resolved = resolveJsonPointer(docRoot, pointer);
        if (!isPlainObject(resolved)) {
          return false;
        }
        const nextRefs = new Set(seenRefs);
        nextRefs.add(pointer);
        if (!isBranchPureObject(resolved, nextRefs)) {
          return false;
        }
      } else {
        const protocolSchema = resolveProtocolRef(pointer);
        if (!protocolSchema) {
          return false;
        }
        for (const protocolKey of getDeclaredSchemaKeys(protocolSchema)) {
          if (!recordDeclaredKey(protocolKey)) {
            return false;
          }
        }
      }
    }

    if (hasNestedAllOf) {
      for (const child of fragment.allOf as unknown[]) {
        if (!isPlainObject(child) || !isBranchPureObject(child, seenRefs)) {
          return false;
        }
      }
    }

    return true;
  };

  return allOfBranches.every(branch => isBranchPureObject(branch, new Set(activePointers)));
}

/**
 * Converts an `allOf`-composed JSON Schema property or leaf `$defs` entry into a Zod schema.
 *
 * When all branches contribute object property definitions (inline or via `#/$defs/...`)
 * without top-level `properties` or branch-level `not`/`oneOf`/`anyOf`/`additionalProperties: false`,
 * merges their properties and required sets into a single `z.object(...)` respecting
 * `additionalProperties` / `unevaluatedProperties`. Otherwise, intersects the converted
 * branch schemas with `.and(...)`.
 */
function convertAllOfPropertyToZod(
  propSchema: Record<string, unknown>,
  rootDoc: Record<string, unknown> | undefined,
  visitedPointers: Set<string>,
  defCache: Map<string, z.ZodTypeAny>,
): z.ZodTypeAny | undefined {
  const rawBranches = propSchema.allOf as unknown[];
  const branches = rawBranches.filter(
    (b): b is Record<string, unknown> => typeof b === 'object' && b !== null,
  );
  if (branches.length === 0) return undefined;

  if (rootDoc && canFastPathMergeAllOf(propSchema, branches, rootDoc, visitedPointers)) {
    const branchSubSchemas = branches.map(branch =>
      collectComponentSubSchemas({allOf: [branch]}, rootDoc, new Set(visitedPointers), false),
    );
    const subSchemas = branchSubSchemas.flat();
    if (subSchemas.length > 0 && branchSubSchemas.every(group => group.length > 0)) {
      const requiredSet = new Set<string>();
      for (const s of subSchemas) {
        if (s.kind === 'json' && Array.isArray(s.schema.required)) {
          for (const r of s.schema.required) {
            if (typeof r === 'string') requiredSet.add(r);
          }
        }
      }
      if (Array.isArray(propSchema.required)) {
        for (const r of propSchema.required) {
          if (typeof r === 'string') requiredSet.add(r);
        }
      }
      const shape: Record<string, z.ZodTypeAny> = {};
      for (const s of subSchemas) {
        if (s.kind === 'zod') {
          Object.assign(shape, s.properties);
          continue;
        }
        const propShape = convertPropertiesToShape(
          (s.schema.properties as Record<string, unknown>) || {},
          requiredSet,
          false,
          rootDoc,
          new Set(visitedPointers),
          defCache,
        );
        Object.assign(shape, propShape);
      }
      const baseObj = z.object(shape);
      const forbidExtra = propSchema.additionalProperties === false;
      let obj = closeObjectSchema(
        baseObj,
        [
          propSchema,
          ...subSchemas.flatMap(s =>
            s.kind === 'json' && s.schema !== propSchema ? [s.schema] : [],
          ),
        ],
        forbidExtra,
        rootDoc,
        visitedPointers,
        defCache,
      );
      const omittedRequired = Array.from(requiredSet).filter(key => !Object.hasOwn(shape, key));
      obj = applyRequiredKeysConstraint(obj, omittedRequired);
      for (const s of subSchemas) {
        if (s.kind === 'json' && s.schema !== propSchema) {
          obj = applyConditionalSchemaConstraint(obj, s.schema, rootDoc, visitedPointers, defCache);
          obj = applyUnevaluatedPropertiesConstraint(
            obj,
            s.schema,
            rootDoc,
            visitedPointers,
            defCache,
          );
        }
      }
      return finalizePropertyZod(obj, propSchema, rootDoc, visitedPointers, defCache);
    }
  }

  const zodBranches = branches.map(b =>
    convertPropertyToZod(b, rootDoc, new Set(visitedPointers), defCache),
  );
  let intersected = zodBranches.at(0)!;
  for (let i = 1; i < zodBranches.length; i++) {
    intersected = intersected.and(zodBranches[i]);
  }
  const constrained = applyLocalObjectConstraints(
    intersected,
    propSchema,
    rootDoc,
    visitedPointers,
    defCache,
  );
  return finalizePropertyZod(constrained, propSchema, rootDoc, visitedPointers, defCache);
}

/**
 * Enforces that a plain object instance contains every key listed in `requiredKeys`.
 */
function applyRequiredKeysConstraint(
  baseSchema: z.ZodTypeAny,
  requiredKeys: ReadonlyArray<string>,
): z.ZodTypeAny {
  if (requiredKeys.length === 0) {
    return baseSchema;
  }
  return baseSchema.refine(
    (val: unknown) =>
      isPlainObject(val) &&
      requiredKeys.every(key => Object.prototype.hasOwnProperty.call(val, key)),
    {message: `Object is missing required properties: ${requiredKeys.join(', ')}`},
  );
}

/**
 * Converts an object-typed JSON Schema definition into a Zod schema.
 *
 * Builds a structured `z.object(...)` closed via `closeObjectSchema` whenever
 * `properties` or `patternProperties` is declared, or falls back to
 * `z.record(z.unknown())` constrained by `required`, `additionalProperties`,
 * `minProperties`, and `maxProperties` otherwise.
 */
function convertObjectSchemaToZod(
  propSchema: Record<string, unknown>,
  rootDoc?: Record<string, unknown>,
  visitedPointers = new Set<string>(),
  defCache = new Map<string, z.ZodTypeAny>(),
): z.ZodTypeAny {
  const props = propSchema.properties;
  const hasPatterns =
    typeof propSchema.patternProperties === 'object' && propSchema.patternProperties !== null;
  const requiredKeys = Array.isArray(propSchema.required)
    ? propSchema.required.filter((r): r is string => typeof r === 'string')
    : [];
  if ((typeof props === 'object' && props !== null) || hasPatterns) {
    const propsObj = (props ?? {}) as Record<string, unknown>;
    const required = new Set(requiredKeys);
    const baseObj = z.object(
      convertPropertiesToShape(propsObj, required, false, rootDoc, visitedPointers, defCache),
    );
    const forbidExtra = propSchema.additionalProperties === false;
    const closed = closeObjectSchema(
      baseObj,
      [propSchema],
      forbidExtra,
      rootDoc,
      visitedPointers,
      defCache,
    );
    const omittedRequired = requiredKeys.filter(key => !Object.hasOwn(propsObj, key));
    return applyRequiredKeysConstraint(closed, omittedRequired);
  }

  let base: z.ZodTypeAny = applyRequiredKeysConstraint(z.record(z.unknown()), requiredKeys);
  if (propSchema.additionalProperties === false) {
    base = base.refine((val: unknown) => isPlainObject(val) && Object.keys(val).length === 0, {
      message: 'Additional properties are not allowed',
    });
  } else if (isPlainObject(propSchema.additionalProperties)) {
    const addlSchema = convertPropertyToZod(
      propSchema.additionalProperties,
      rootDoc,
      new Set(visitedPointers),
      defCache,
    );
    base = base.superRefine((val: unknown, ctx) => {
      if (!isPlainObject(val)) return;
      for (const [key, entry] of Object.entries(val)) {
        const res = addlSchema.safeParse(entry);
        if (!res.success) {
          for (const issue of res.error.issues) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              message: issue.message,
              path: [key, ...issue.path],
            });
          }
        }
      }
    });
  }
  return applyDependentRequiredConstraints(applyObjectKeyCountConstraints(base, [propSchema]), [
    propSchema,
  ]);
}

function convertArraySchemaToZod(
  propSchema: Record<string, unknown>,
  rootDoc?: Record<string, unknown>,
  visitedPointers = new Set<string>(),
  defCache = new Map<string, z.ZodTypeAny>(),
): z.ZodTypeAny {
  const itemSchema =
    propSchema.items && typeof propSchema.items === 'object'
      ? convertPropertyToZod(
          propSchema.items as Record<string, unknown>,
          rootDoc,
          new Set(visitedPointers),
          defCache,
        )
      : z.unknown();
  let arr: z.ZodTypeAny = z.array(itemSchema);
  if (typeof propSchema.minItems === 'number') {
    arr = (arr as z.ZodArray<any>).min(propSchema.minItems);
  }
  if (typeof propSchema.maxItems === 'number') {
    arr = (arr as z.ZodArray<any>).max(propSchema.maxItems);
  }
  if (propSchema.uniqueItems === true) {
    arr = arr.refine(
      (items: unknown[]) => new Set(items.map(canonicalJsonStringify)).size === items.length,
      {message: 'Array items must be unique'},
    );
  }
  return arr;
}

function convertStringSchemaToZod(propSchema: Record<string, unknown>): z.ZodTypeAny {
  let s = z.string();
  if (typeof propSchema.minLength === 'number') {
    s = s.min(propSchema.minLength);
  }
  if (typeof propSchema.maxLength === 'number') {
    s = s.max(propSchema.maxLength);
  }
  if (typeof propSchema.pattern === 'string') {
    try {
      s = s.regex(new RegExp(propSchema.pattern, 'u'));
    } catch {
      // ignore regex compilation failure
    }
  }
  if (propSchema.format === 'uri') {
    return s.refine(v => v.trim().length > 0 && !/\s/.test(v.trim()), 'Invalid URI');
  }
  return s;
}

function convertNumberSchemaToZod(
  propSchema: Record<string, unknown>,
  integerOnly: boolean,
): z.ZodTypeAny {
  let n = integerOnly ? z.number().int() : z.number();
  if (typeof propSchema.minimum === 'number') {
    n = n.min(propSchema.minimum);
  }
  if (typeof propSchema.maximum === 'number') {
    n = n.max(propSchema.maximum);
  }
  if (typeof propSchema.exclusiveMinimum === 'number') {
    n = n.gt(propSchema.exclusiveMinimum);
  }
  if (typeof propSchema.exclusiveMaximum === 'number') {
    n = n.lt(propSchema.exclusiveMaximum);
  }
  if (typeof propSchema.multipleOf === 'number') {
    n = n.multipleOf(propSchema.multipleOf);
  }
  return n;
}

const OBJECT_APPLICATOR_KEYWORDS = [
  'properties',
  'patternProperties',
  'required',
  'minProperties',
  'maxProperties',
  'additionalProperties',
  'unevaluatedProperties',
  'dependentRequired',
  'dependentSchemas',
] as const;

/**
 * Converts a JSON Schema fragment that omits an explicit `type` keyword into a Zod schema
 * by inspecting type-specific keywords (such as `required`, `properties`, `minProperties`,
 * `maxProperties`, string bounds, numeric bounds, or array bounds).
 *
 * Per JSON Schema semantics, keywords only constrain instances of their applicable type
 * when `type` is omitted (e.g. `{"required": ["b"]}` constrains objects, `{"pattern": "^[0-9]+$"}`
 * constrains strings, and `{"minItems": 1}` constrains arrays while allowing other types
 * unless `type` is also specified).
 */
function convertTypelessSchemaToZod(
  schema: Record<string, unknown>,
  docRoot?: Record<string, unknown>,
  activePointers = new Set<string>(),
  cache = new Map<string, z.ZodTypeAny>(),
): z.ZodTypeAny {
  const checksObject =
    isPlainObject(schema.properties) ||
    isPlainObject(schema.patternProperties) ||
    typeof schema.additionalProperties === 'boolean' ||
    isPlainObject(schema.additionalProperties) ||
    Array.isArray(schema.required) ||
    typeof schema.minProperties === 'number' ||
    typeof schema.maxProperties === 'number' ||
    isPlainObject(schema.dependentRequired) ||
    isPlainObject(schema.dependentSchemas);

  const checksString =
    typeof schema.minLength === 'number' ||
    typeof schema.maxLength === 'number' ||
    typeof schema.pattern === 'string' ||
    typeof schema.format === 'string';

  const checksNumber =
    typeof schema.minimum === 'number' ||
    typeof schema.maximum === 'number' ||
    typeof schema.exclusiveMinimum === 'number' ||
    typeof schema.exclusiveMaximum === 'number' ||
    typeof schema.multipleOf === 'number';

  const checksArray =
    schema.items !== undefined ||
    typeof schema.minItems === 'number' ||
    typeof schema.maxItems === 'number' ||
    typeof schema.uniqueItems === 'boolean';

  let resultSchema: z.ZodTypeAny = z.any();

  if (checksObject || checksString || checksNumber || checksArray) {
    const objectCheck = checksObject
      ? convertObjectSchemaToZod(schema, docRoot, activePointers, cache)
      : undefined;
    const stringCheck = checksString ? convertStringSchemaToZod(schema) : undefined;
    const numberCheck = checksNumber ? convertNumberSchemaToZod(schema, false) : undefined;
    const arrayCheck = checksArray
      ? convertArraySchemaToZod(schema, docRoot, activePointers, cache)
      : undefined;

    resultSchema = z.any().superRefine((val, ctx) => {
      let parsed: z.SafeParseReturnType<unknown, unknown> | undefined;
      if (isPlainObject(val) && objectCheck) {
        parsed = objectCheck.safeParse(val);
      } else if (typeof val === 'string' && stringCheck) {
        parsed = stringCheck.safeParse(val);
      } else if (typeof val === 'number' && !Number.isNaN(val) && numberCheck) {
        parsed = numberCheck.safeParse(val);
      } else if (Array.isArray(val) && arrayCheck) {
        parsed = arrayCheck.safeParse(val);
      }
      if (parsed && !parsed.success) {
        for (const issue of parsed.error.issues) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: issue.message,
            path: issue.path,
          });
        }
      }
    });
  }

  return finalizePropertyZod(resultSchema, schema, docRoot, activePointers, cache);
}

/**
 * Converts a JSON Schema property definition into a runtime Zod schema.
 *
 * Handles `$ref` pointers, unions (`oneOf`, `anyOf`), enums, const values,
 * arrays with boundary constraints and uniqueness, strings with length and pattern
 * validations, numbers with minimum/maximum/multipleOf bounds, booleans, and nested
 * objects with property maps and additionalProperties constraints.
 *
 * @param propSchema Raw JSON Schema property definition.
 * @param rootDoc Optional root schema document for resolving references.
 * @param visitedPointers Set of reference pointers currently being resolved.
 * @param defCache Cache of resolved definition schemas to handle recursion and avoid duplicate work.
 * @returns Runtime Zod schema enforcing the declared JSON Schema constraints.
 */
function convertPropertyToZod(
  propSchema: Record<string, unknown> | boolean,
  rootDoc?: Record<string, unknown>,
  visitedPointers = new Set<string>(),
  defCache = new Map<string, z.ZodTypeAny>(),
): z.ZodTypeAny {
  if (propSchema === false) {
    return z.never({message: 'Value matched boolean "false" schema'});
  }
  if (propSchema === true) {
    return z.unknown();
  }
  if (!propSchema || typeof propSchema !== 'object') {
    return z.unknown();
  }
  if (propSchema instanceof z.ZodType) {
    return propSchema;
  }

  if (propSchema.$ref && typeof propSchema.$ref === 'string') {
    const resolvedRef = convertRefToZod(
      propSchema.$ref,
      propSchema,
      rootDoc,
      visitedPointers,
      defCache,
    );
    if (resolvedRef) {
      return finalizePropertyZod(
        resolvedRef,
        {...propSchema, description: undefined},
        rootDoc,
        visitedPointers,
        defCache,
      );
    }
  }

  // oneOf / anyOf inspection
  if (Array.isArray(propSchema.oneOf) || Array.isArray(propSchema.anyOf)) {
    const resolvedUnion = convertUnionToZod(propSchema, rootDoc, visitedPointers, defCache);
    if (resolvedUnion) return resolvedUnion;
  }

  // allOf inspection
  if (Array.isArray(propSchema.allOf) && propSchema.allOf.length > 0) {
    const resolvedAllOf = convertAllOfPropertyToZod(propSchema, rootDoc, visitedPointers, defCache);
    if (resolvedAllOf) return resolvedAllOf;
  }

  // Const literal
  if (propSchema.const !== undefined) {
    const constZod = z.literal(propSchema.const as string | number | boolean);
    return finalizePropertyZod(constZod, propSchema, rootDoc, visitedPointers, defCache);
  }

  // Enums
  if (Array.isArray(propSchema.enum) && propSchema.enum.length > 0) {
    const enumZod = convertEnumToZod(propSchema.enum);
    return finalizePropertyZod(enumZod, propSchema, rootDoc, visitedPointers, defCache);
  }

  // Arrays
  if (propSchema.type === 'array') {
    const arr = convertArraySchemaToZod(propSchema, rootDoc, visitedPointers, defCache);
    return finalizePropertyZod(arr, propSchema, rootDoc, visitedPointers, defCache);
  }

  // Primitives
  switch (propSchema.type) {
    case 'string': {
      return finalizePropertyZod(
        convertStringSchemaToZod(propSchema),
        propSchema,
        rootDoc,
        visitedPointers,
        defCache,
      );
    }
    case 'integer':
    case 'number': {
      return finalizePropertyZod(
        convertNumberSchemaToZod(propSchema, propSchema.type === 'integer'),
        propSchema,
        rootDoc,
        visitedPointers,
        defCache,
      );
    }
    case 'boolean': {
      return finalizePropertyZod(z.boolean(), propSchema, rootDoc, visitedPointers, defCache);
    }
    case 'object': {
      const obj = convertObjectSchemaToZod(propSchema, rootDoc, visitedPointers, defCache);
      return finalizePropertyZod(obj, propSchema, rootDoc, visitedPointers, defCache);
    }
    default: {
      return convertTypelessSchemaToZod(propSchema, rootDoc, visitedPointers, defCache);
    }
  }
}

/**
 * Whether a property name is one of the component envelope fields (`id`,
 * `component`, `@catalogId`), which route a component rather than configure it.
 * The validation schema leaves them out of a component for the same reason, and
 * `PayloadValidator` strips them before parsing a component.
 *
 * @param propName Property name to check.
 * @returns True if the property belongs to the envelope rather than the component.
 */
function isEnvelopeField(propName: string): boolean {
  // A bare `catalogId` a component declares is its own property: below v1.0
  // the protocol has no per-component catalog, and from v1.0 the envelope
  // field is `@catalogId`.
  return propName === 'id' || propName === 'component' || propName === '@catalogId';
}

/**
 * Whether a `properties` block declares `catalogId` or `metadata` as part of
 * an inlined `ComponentCommon`, as flattened validation schemas do: beside
 * `id`, and with the standard shape (a string `catalogId`, or a `metadata`
 * object whose only property is `extensions`). Such a property is the
 * standard mixin rather than a custom property of the same name.
 *
 * @param properties The `properties` block that declares the property.
 * @param propName The property's name.
 * @param propSchema The property's JSON Schema.
 * @returns Whether the property is the inlined standard mixin.
 */
function isInlineStandardMixinProperty(
  properties: Record<string, unknown>,
  propName: string,
  propSchema: unknown,
): boolean {
  if (!Object.hasOwn(properties, 'id') || !isPlainObject(propSchema)) return false;
  switch (propName) {
    case 'catalogId':
      return propSchema.type === 'string';
    case 'metadata': {
      const metadataProps = propSchema.properties;
      if (propSchema.type !== 'object' || !isPlainObject(metadataProps)) return false;
      const keys = Object.keys(metadataProps);
      return keys.length === 1 && keys[0] === 'extensions';
    }
    default:
      return false;
  }
}

/**
 * Converts a dictionary of property definitions into a Zod raw shape map.
 *
 * Marks fields as optional unless present in `requiredSet`.
 *
 * @param properties Property name to property schema mapping.
 * @param requiredSet Set of required property names.
 * @param omitEnvelopeFields Whether to omit component envelope fields (`id`, `component`, `@catalogId`).
 * @param rootDoc Optional root schema document for reference resolution.
 * @param visitedPointers Set of reference pointers currently on the resolution stack.
 * @param defCache Cache mapping reference strings to resolved Zod schemas.
 * @returns Map of property names to Zod schemas representing the shape.
 */
function convertPropertiesToShape(
  properties: Record<string, unknown>,
  requiredSet: Set<string>,
  omitEnvelopeFields = false,
  rootDoc?: Record<string, unknown>,
  visitedPointers?: Set<string>,
  defCache = new Map<string, z.ZodTypeAny>(),
): Record<string, z.ZodTypeAny> {
  const shape: Record<string, z.ZodTypeAny> = {};
  for (const [propName, propSchema] of Object.entries(properties)) {
    if (omitEnvelopeFields && isEnvelopeField(propName)) {
      continue;
    }
    const normalizedPropSchema =
      typeof propSchema === 'boolean' || (typeof propSchema === 'object' && propSchema !== null)
        ? (propSchema as Record<string, unknown> | boolean)
        : {};
    const zodField = convertPropertyToZod(
      normalizedPropSchema,
      rootDoc,
      visitedPointers ? new Set(visitedPointers) : new Set<string>(),
      defCache,
    );
    if (!requiredSet.has(propName)) {
      // A property with a `default` already accepts a missing value, and
      // `optional()` would skip the default. Leaving it unwrapped applies the
      // default on parse, as a `.default()` in a catalog defined in code does.
      shape[propName] = zodField instanceof z.ZodDefault ? zodField : zodField.optional();
      continue;
    }
    if (zodField.safeParse(undefined).success) {
      // A required property must be present. A schema that accepts any value,
      // such as `{}`, also accepts a missing key, and a `default` would stand
      // in for one, so a missing key is rejected before either applies.
      shape[propName] = z.preprocess((value, ctx) => {
        if (value === undefined) {
          ctx.addIssue({code: z.ZodIssueCode.custom, message: 'Required'});
        }
        return value;
      }, zodField);
    } else {
      shape[propName] = zodField;
    }
  }
  for (const [propName, propSchema] of Object.entries(properties)) {
    if (
      Object.hasOwn(shape, propName) &&
      isInlineStandardMixinProperty(properties, propName, propSchema)
    ) {
      markStandardMixinSchema(shape[propName]);
    }
  }
  return shape;
}

/**
 * Applies `minProperties` and `maxProperties` key-count constraints from one or
 * more JSON Schema object fragments onto a converted Zod object or record schema.
 *
 * When multiple pieces declare bounds (for example in an `allOf` composition),
 * the strictest lower and upper bounds across all pieces are enforced.
 *
 * @param baseSchema The Zod object or record schema to constrain.
 * @param pieces The JSON Schema fragments that may declare `minProperties` or `maxProperties`.
 * @returns The schema wrapped with key-count refinements when bounds are present.
 */
function applyObjectKeyCountConstraints(
  baseSchema: z.ZodTypeAny,
  pieces: ReadonlyArray<Record<string, unknown>>,
): z.ZodTypeAny {
  let minProps: number | undefined;
  let maxProps: number | undefined;

  for (const piece of new Set(pieces)) {
    if (typeof piece.minProperties === 'number') {
      minProps =
        minProps === undefined ? piece.minProperties : Math.max(minProps, piece.minProperties);
    }
    if (typeof piece.maxProperties === 'number') {
      maxProps =
        maxProps === undefined ? piece.maxProperties : Math.min(maxProps, piece.maxProperties);
    }
  }

  if (minProps === undefined && maxProps === undefined) {
    return baseSchema;
  }

  const requiredMin = minProps;
  const allowedMax = maxProps;

  return z.preprocess((val, ctx) => {
    if (!isPlainObject(val)) return val;
    const keyCount = Object.keys(val).length;
    if (requiredMin !== undefined && keyCount < requiredMin) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Object must have at least ${requiredMin} properties`,
      });
    }
    if (allowedMax !== undefined && keyCount > allowedMax) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Object must have at most ${allowedMax} properties`,
      });
    }
    return val;
  }, baseSchema);
}

/**
 * Applies `dependentRequired` constraints from one or more JSON Schema object
 * fragments onto a converted Zod object or record schema.
 *
 * When a trigger property is present on an object (with a defined value), all
 * dependent properties listed for that trigger must also be present.
 *
 * @param baseSchema The Zod object or record schema to constrain.
 * @param pieces The JSON Schema fragments that may declare `dependentRequired`.
 * @returns The schema wrapped with a `superRefine` enforcing `dependentRequired`.
 */
function applyDependentRequiredConstraints(
  baseSchema: z.ZodTypeAny,
  pieces: ReadonlyArray<Record<string, unknown>>,
): z.ZodTypeAny {
  const merged = new Map<string, Set<string>>();
  for (const piece of new Set(pieces)) {
    const raw = piece.dependentRequired;
    if (!isPlainObject(raw)) continue;
    for (const [trigger, deps] of Object.entries(raw)) {
      if (!Array.isArray(deps)) continue;
      let depSet = merged.get(trigger);
      if (!depSet) {
        depSet = new Set<string>();
        merged.set(trigger, depSet);
      }
      for (const dep of deps) {
        if (typeof dep === 'string') {
          depSet.add(dep);
        }
      }
    }
  }

  if (merged.size === 0) {
    return baseSchema;
  }

  const entries = Array.from(merged.entries()).map(([trigger, depSet]) => ({
    trigger,
    deps: Array.from(depSet),
  }));

  return z.preprocess((val, ctx) => {
    if (!isPlainObject(val)) return val;
    for (const {trigger, deps} of entries) {
      if (Object.prototype.hasOwnProperty.call(val, trigger) && val[trigger] !== undefined) {
        const missing = deps.filter(
          dep => !Object.prototype.hasOwnProperty.call(val, dep) || val[dep] === undefined,
        );
        if (missing.length > 0) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: `Property '${trigger}' requires dependent properties: ${missing.join(', ')}`,
          });
        }
      }
    }
    return val;
  }, baseSchema);
}

/**
 * Closes or opens a converted object schema, honoring the `patternProperties`
 * and schema-valued `additionalProperties` of the JSON Schema pieces it was built from.
 *
 * Without `patternProperties` or schema-valued `additionalProperties` this is
 * `.strict()` or `.passthrough()`. With them, a key the object doesn't declare
 * is checked against every matching `patternProperties` schema and, if none
 * match, against any schema-valued `additionalProperties` (or rejected when
 * `forbidExtra` is set).
 *
 * @param obj The object schema of the declared properties.
 * @param pieces The JSON Schema pieces whose `patternProperties` and `additionalProperties` apply.
 * @param forbidExtra Whether keys that are neither declared nor matched are rejected.
 * @param rootDoc Optional root schema document for reference resolution.
 * @param visitedPointers Set of reference pointers currently on the resolution stack.
 * @param defCache Cache mapping reference strings to resolved Zod schemas.
 * @returns The object schema, wrapped in a refinement when patterns or additionalProperties schemas apply.
 */
function closeObjectSchema(
  obj: z.AnyZodObject,
  pieces: ReadonlyArray<Record<string, unknown>>,
  forbidExtra: boolean,
  rootDoc?: Record<string, unknown>,
  visitedPointers?: Set<string>,
  defCache = new Map<string, z.ZodTypeAny>(),
): z.ZodTypeAny {
  const patterns: Array<{regex: RegExp; schema: z.ZodTypeAny}> = [];
  const additionalSchemas: z.ZodTypeAny[] = [];
  for (const piece of new Set(pieces)) {
    const raw = piece.patternProperties;
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      for (const [pattern, patternSchema] of Object.entries(raw as Record<string, unknown>)) {
        let regex: RegExp;
        try {
          regex = new RegExp(pattern, 'u');
        } catch {
          continue;
        }
        patterns.push({
          regex,
          schema: convertPropertyToZod(
            typeof patternSchema === 'object' && patternSchema !== null
              ? (patternSchema as Record<string, unknown>)
              : {},
            rootDoc,
            visitedPointers ? new Set(visitedPointers) : new Set<string>(),
            defCache,
          ),
        });
      }
    }
    if (isPlainObject(piece.additionalProperties)) {
      additionalSchemas.push(
        convertPropertyToZod(
          piece.additionalProperties,
          rootDoc,
          visitedPointers ? new Set(visitedPointers) : new Set<string>(),
          defCache,
        ),
      );
    }
  }
  if (patterns.length === 0 && additionalSchemas.length === 0) {
    const closed = forbidExtra ? obj.strict() : obj.passthrough();
    return applyDependentRequiredConstraints(
      applyObjectKeyCountConstraints(closed, pieces),
      pieces,
    );
  }
  const declared = new Set(Object.keys(obj.shape));
  const refined = obj.passthrough().superRefine((value, ctx) => {
    const unrecognized: string[] = [];
    for (const [key, entry] of Object.entries(value)) {
      if (declared.has(key)) continue;
      let matched = false;
      for (const {regex, schema} of patterns) {
        if (!regex.test(key)) continue;
        matched = true;
        const result = schema.safeParse(entry);
        if (!result.success) {
          for (const issue of result.error.issues) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              message: issue.message,
              path: [key, ...issue.path],
            });
          }
        }
      }
      if (!matched) {
        if (forbidExtra) {
          unrecognized.push(key);
        } else {
          for (const addlSchema of additionalSchemas) {
            const result = addlSchema.safeParse(entry);
            if (!result.success) {
              for (const issue of result.error.issues) {
                ctx.addIssue({
                  code: z.ZodIssueCode.custom,
                  message: issue.message,
                  path: [key, ...issue.path],
                });
              }
            }
          }
        }
      }
    }
    if (unrecognized.length > 0) {
      ctx.addIssue({code: z.ZodIssueCode.unrecognized_keys, keys: unrecognized});
    }
  });
  return applyDependentRequiredConstraints(applyObjectKeyCountConstraints(refined, pieces), pieces);
}

/**
 * A piece of a component definition gathered while flattening `allOf`.
 *
 * Most pieces are raw JSON Schema fragments taken from the catalog document. A piece that
 * comes from an external `$ref` into `common_types.json` cannot be read as JSON here, since
 * only the catalog document is loaded, so it arrives as the zod mirror of the canonical
 * type instead.
 */
type ComponentSubSchema =
  | {kind: 'json'; schema: Record<string, unknown>}
  | {kind: 'zod'; properties: Record<string, z.ZodTypeAny>};

/**
 * Returns the `ComponentCommon` properties a component schema that composes
 * `common_types.json#/$defs/ComponentCommon` inherits, marked as standard
 * mixin properties.
 *
 * The component's `id` and catalog are envelope fields rather than
 * properties, and below v1.0 `metadata` is not part of the protocol.
 *
 * @param isAtLeastV10 Whether the catalog targets protocol v1.0 or higher.
 * @returns The inherited property schemas, keyed by their wire names.
 */
function componentCommonMixinProperties(isAtLeastV10: boolean): Record<string, z.ZodTypeAny> {
  const properties: Record<string, z.ZodTypeAny> = {};
  for (const [key, schema] of Object.entries(ComponentCommonSchema.shape)) {
    if (!isAtLeastV10 && key.startsWith('@')) continue;
    const bareKey = key.replace(/^@/, '');
    if (bareKey === 'id' || bareKey === 'catalogId') continue;
    if (bareKey === 'metadata' && !isAtLeastV10) continue;
    properties[key] = markStandardMixinSchema(schema as z.ZodTypeAny);
  }
  return properties;
}

/**
 * Collects all property definitions and constraints from a component schema.
 *
 * Resolves local document `$defs` and canonical protocol references, including
 * external `common_types.json` mixins such as `Checkable`.
 *
 * The pieces are ordered from the most generic to the most specific, so that a
 * later piece overrides a property an earlier one declares: the standard
 * mixins first, then the local definitions the schema references, then its
 * inline `allOf` members, and the schema's own `properties` last. A component
 * that narrows a property it inherits keeps its narrowed schema, and the mixin
 * properties stay first in key order.
 *
 * @param schema Component schema definition.
 * @param rootDoc Root schema document containing definition targets.
 * @param visitedPointers Set of reference pointers currently being resolved to prevent cycles.
 * @param isAtLeastV10 Whether the catalog targets protocol v1.0 or higher.
 * @returns The pieces gathered from the schema and its `allOf` hierarchy, as JSON Schema
 *     fragments or zod mirrors of canonical types, least specific first.
 */
function collectComponentSubSchemas(
  schema: Record<string, unknown>,
  rootDoc: Record<string, unknown>,
  visitedPointers = new Set<string>(),
  isAtLeastV10 = false,
): ComponentSubSchema[] {
  if (!schema || typeof schema !== 'object') return [];
  const mixins: ComponentSubSchema[] = [];
  const local: ComponentSubSchema[] = [];
  const inline: ComponentSubSchema[] = [];

  if (Array.isArray(schema.allOf)) {
    for (const sub of schema.allOf) {
      if (!sub || typeof sub !== 'object') continue;

      if (typeof sub.$ref === 'string') {
        const ref = sub.$ref;
        if (ref.includes('common_types.json') && ref.includes('ComponentCommon')) {
          // Protocol common properties: accessibility attributes, and from
          // v1.0 also the component's metadata, under their bare or
          // `@`-prefixed names. `catalogId` is an envelope field, like `id`.
          mixins.push({kind: 'zod', properties: componentCommonMixinProperties(isAtLeastV10)});
        } else if (ref.startsWith('#/')) {
          if (!visitedPointers.has(ref)) {
            visitedPointers.add(ref);
            const target = resolveJsonPointer(rootDoc, ref);
            if (target) {
              local.push(
                ...collectComponentSubSchemas(target, rootDoc, visitedPointers, isAtLeastV10),
              );
            }
          }
        } else {
          // Any other external reference, such as common_types.json#/$defs/Checkable.
          // The referenced document is not loaded here, so fall back to the zod mirror of
          // the canonical type. Without this the mixin is dropped with no error, which is
          // how `checks` used to disappear from every Checkable component.
          const mirror = resolveProtocolRef(ref);
          if (mirror instanceof z.ZodObject) {
            const properties: Record<string, z.ZodTypeAny> = {};
            for (const [key, prop] of Object.entries(mirror.shape as z.ZodRawShape)) {
              if (!isAtLeastV10 && key.startsWith('@')) continue;
              properties[key] = markStandardMixinSchema(prop);
            }
            mixins.push({kind: 'zod', properties});
          }
        }
      } else {
        inline.push(...collectComponentSubSchemas(sub, rootDoc, visitedPointers, isAtLeastV10));
      }
    }
  }

  const result = [...mixins, ...local, ...inline];
  if (schema.properties) {
    result.push({kind: 'json', schema});
  }
  return result;
}

/**
 * Converts a raw component JSON schema definition into a Zod object schema.
 *
 * Merges sub-schemas from `allOf` compositions, applies required fields, and
 * respects `additionalProperties` and `unevaluatedProperties` constraints.
 *
 * @param rawSchema Raw component schema definition.
 * @param rootDoc Root schema document for resolving references.
 * @param omitEnvelopeFields Whether to omit envelope fields (`id`, `component`, `@catalogId`). Defaults to true.
 * @param defCache Cache mapping reference strings to resolved Zod schemas.
 * @param isAtLeastV10 Whether the catalog targets protocol v1.0 or higher.
 * @returns Zod object schema validating component properties.
 */
function convertComponentJsonSchemaToZod(
  rawSchema: Record<string, unknown>,
  rootDoc: Record<string, unknown>,
  omitEnvelopeFields = true,
  defCache = new Map<string, z.ZodTypeAny>(),
  isAtLeastV10 = false,
): z.ZodObject<z.ZodRawShape> {
  const shape: Record<string, z.ZodTypeAny> = {};
  const schemasToMerge = collectComponentSubSchemas(rawSchema, rootDoc, undefined, isAtLeastV10);

  const requiredSet = new Set<string>();
  for (const s of schemasToMerge) {
    if (s.kind === 'json' && Array.isArray(s.schema.required)) {
      s.schema.required.forEach((r: unknown) => {
        if (typeof r === 'string') requiredSet.add(r);
      });
    }
  }

  for (const s of schemasToMerge) {
    if (s.kind === 'zod') {
      for (const [propName, propSchema] of Object.entries(s.properties)) {
        if (omitEnvelopeFields && isEnvelopeField(propName)) {
          continue;
        }
        shape[propName] = propSchema;
      }
      continue;
    }
    const propShape = convertPropertiesToShape(
      (s.schema.properties as Record<string, unknown>) || {},
      requiredSet,
      omitEnvelopeFields,
      rootDoc,
      undefined,
      defCache,
    );
    Object.assign(shape, propShape);
  }

  const obj = z.object(shape);
  const allowExtra =
    rawSchema.unevaluatedProperties === true ||
    (typeof rawSchema.unevaluatedProperties === 'object' &&
      rawSchema.unevaluatedProperties !== null) ||
    rawSchema.additionalProperties === true ||
    (typeof rawSchema.additionalProperties === 'object' && rawSchema.additionalProperties !== null);
  return allowExtra ? obj.passthrough() : obj.strict();
}

// Typeless JSON Schema keywords whose values are objects or booleans (not arrays or primitives)
// and could otherwise be mistaken for a shorthand `{ paramName: subSchema }` map.
const SCHEMA_OBJECT_OR_BOOL_KEYWORDS = new Set([
  'const',
  'properties',
  'patternProperties',
  'additionalProperties',
  'unevaluatedProperties',
  'dependentRequired',
  'dependentSchemas',
  'dependencies',
  'propertyNames',
  'not',
  'if',
  'then',
  'else',
  'definitions',
]);

// JSON Schema keywords that take boolean values directly (not boolean subschemas), so a
// boolean value under one of these keys indicates a keyword fragment rather than a parameter.
const BOOLEAN_ONLY_SCHEMA_KEYWORDS = new Set([
  'uniqueItems',
  'readOnly',
  'writeOnly',
  'deprecated',
  'default',
]);

/**
 * Checks whether an object schema represents a shorthand parameter map (a map
 * of parameter names to subschemas), rather than a full JSON Schema object or
 * reference combinator.
 */
export function isShorthandParameterMap(schema: unknown): boolean {
  if (!isPlainObject(schema)) {
    return false;
  }
  const entries = Object.entries(schema);
  return (
    entries.length > 0 &&
    typeof schema.type !== 'string' &&
    entries.every(
      ([key, v]) =>
        !key.startsWith('$') &&
        !SCHEMA_OBJECT_OR_BOOL_KEYWORDS.has(key) &&
        v !== null &&
        !Array.isArray(v) &&
        (typeof v === 'object' ||
          (typeof v === 'boolean' && !BOOLEAN_ONLY_SCHEMA_KEYWORDS.has(key))),
    )
  );
}

/**
 * Checks whether an object schema explicitly permits additional or unevaluated properties.
 */
function isExplicitlyOpen(schema: Record<string, unknown>): boolean {
  return (
    schema.unevaluatedProperties === true ||
    (typeof schema.unevaluatedProperties === 'object' && schema.unevaluatedProperties !== null) ||
    schema.additionalProperties === true ||
    (typeof schema.additionalProperties === 'object' && schema.additionalProperties !== null)
  );
}

/**
 * Collects sub-schemas and references for function argument definitions.
 *
 * Resolves local document pointers (`#/`), recurses into `allOf` compositions,
 * and detects unresolvable references or open combiners (`oneOf`, `anyOf`, `if`/`then`/`else`).
 */
function collectArgSubSchemas(
  schema: Record<string, unknown>,
  rootDoc?: Record<string, unknown>,
  visited = new Set<string>(),
): {schemas: Record<string, unknown>[]; hasUnresolvable: boolean} {
  const result: {schemas: Record<string, unknown>[]; hasUnresolvable: boolean} = {
    schemas: [],
    hasUnresolvable: false,
  };

  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) {
    return result;
  }

  if (isShorthandParameterMap(schema)) {
    result.schemas.push({
      type: 'object',
      properties: schema,
    });
    return result;
  }

  if (typeof schema.$ref === 'string') {
    const ref = schema.$ref;
    if (ref.startsWith('#/')) {
      if (!rootDoc) {
        result.hasUnresolvable = true;
      } else if (!visited.has(ref)) {
        visited.add(ref);
        const target = resolveJsonPointer(rootDoc, ref);
        if (target) {
          const sub = collectArgSubSchemas(target, rootDoc, visited);
          result.schemas.push(...sub.schemas);
          if (sub.hasUnresolvable) {
            result.hasUnresolvable = true;
          }
        } else {
          result.hasUnresolvable = true;
        }
      }
    } else {
      result.hasUnresolvable = true;
    }
  }

  if (Array.isArray(schema.allOf)) {
    for (const sub of schema.allOf) {
      if (sub && typeof sub === 'object' && !Array.isArray(sub)) {
        const subResult = collectArgSubSchemas(sub as Record<string, unknown>, rootDoc, visited);
        result.schemas.push(...subResult.schemas);
        if (subResult.hasUnresolvable) {
          result.hasUnresolvable = true;
        }
      }
    }
  }

  const requiredDisjunction = extractRequiredDisjunction(schema.anyOf);
  const hasGeneralUnion =
    (Array.isArray(schema.anyOf) && !requiredDisjunction) || Array.isArray(schema.oneOf);
  const hasConditionalBranch =
    typeof schema.if === 'boolean' ||
    isPlainObject(schema.if) ||
    isPlainObject(schema.then) ||
    isPlainObject(schema.else) ||
    isPlainObject(schema.dependentSchemas);
  if (hasGeneralUnion || hasConditionalBranch) {
    result.hasUnresolvable = true;
  }

  if (
    schema.properties ||
    schema.required ||
    requiredDisjunction ||
    hasGeneralUnion ||
    schema.patternProperties ||
    schema.additionalProperties !== undefined ||
    schema.unevaluatedProperties !== undefined ||
    schema.minProperties !== undefined ||
    schema.maxProperties !== undefined ||
    schema.dependentRequired !== undefined ||
    isPlainObject(schema.dependentSchemas) ||
    typeof schema.if === 'boolean' ||
    isPlainObject(schema.if) ||
    schema.not === true ||
    isPlainObject(schema.not)
  ) {
    result.schemas.push(schema);
  }

  return result;
}

/**
 * If `branches` is a non-empty array of pure `{required: string[]}` objects
 * (such as `anyOf: [{required: ['min']}, {required: ['max']}]`), returns the
 * list of required-key groups. Otherwise returns `undefined`.
 */
function extractRequiredDisjunction(branches: unknown): string[][] | undefined {
  if (!Array.isArray(branches) || branches.length === 0) return undefined;
  const groups: string[][] = [];
  for (const branch of branches) {
    if (!isPlainObject(branch)) return undefined;
    const keys = Object.keys(branch);
    if (keys.length !== 1 || keys[0] !== 'required' || !Array.isArray(branch.required)) {
      return undefined;
    }
    const req = branch.required.filter((r): r is string => typeof r === 'string');
    if (req.length === 0 || req.length !== branch.required.length) return undefined;
    groups.push(req);
  }
  return groups;
}

/**
 * Intersects two property schemas from overlapping `allOf` branches without
 * failing Zod's intersection merge when one branch defines `.default(...)`
 * and another leaves the same optional property as `.optional()`.
 */
function mergeOverlappingArgProperty(first: z.ZodTypeAny, second: z.ZodTypeAny): z.ZodTypeAny {
  let preservedDescription = second.description ?? first.description;
  if (
    first.description?.startsWith('REF:') &&
    second.description !== undefined &&
    !second.description.startsWith('REF:')
  ) {
    const refPart = first.description.slice(4).split('|')[0];
    preservedDescription = `REF:${refPart}|${second.description}`;
  }
  let combined: z.ZodTypeAny;
  if (first instanceof z.ZodDefault && second instanceof z.ZodDefault) {
    combined = first._def.innerType.and(second._def.innerType).default(second._def.defaultValue());
  } else if (first instanceof z.ZodDefault && second instanceof z.ZodOptional) {
    combined = first._def.innerType.and(second.unwrap()).default(first._def.defaultValue());
  } else if (first instanceof z.ZodOptional && second instanceof z.ZodDefault) {
    combined = first.unwrap().and(second._def.innerType).default(second._def.defaultValue());
  } else if (first instanceof z.ZodOptional && second instanceof z.ZodOptional) {
    combined = first.unwrap().and(second.unwrap()).optional();
  } else {
    combined = first.and(second);
  }
  return preservedDescription !== undefined ? combined.describe(preservedDescription) : combined;
}

/**
 * Converts a function argument JSON schema definition into a Zod object schema.
 *
 * Maps function argument schemas to object properties, requiring fields listed in
 * `required` and applying strictness or passthrough based on `additionalProperties`,
 * `patternProperties` and reference resolution.
 *
 * @param rawSchema Raw function arguments schema.
 * @param rootDoc Optional root schema document for reference resolution.
 * @param defCache Cache mapping reference strings to resolved Zod schemas.
 * @returns Zod object schema validating function arguments, wrapped in a
 *     refinement when `patternProperties` apply.
 */
export function convertFunctionArgsJsonSchemaToZod(
  inputSchema: Record<string, unknown>,
  docRoot?: Record<string, unknown>,
  cache = new Map<string, z.ZodTypeAny>(),
): z.ZodTypeAny {
  const {schemas: subSchemas, hasUnresolvable} = collectArgSubSchemas(inputSchema, docRoot);

  if (subSchemas.length === 0) {
    if (hasUnresolvable) {
      return z.record(z.unknown());
    }
    const emptyBase = isExplicitlyOpen(inputSchema) ? z.record(z.unknown()) : z.object({}).strict();
    return applyDependentRequiredConstraints(
      applyObjectKeyCountConstraints(emptyBase, [inputSchema]),
      [inputSchema],
    );
  }

  const requiredKeys = new Set<string>();
  for (const sub of subSchemas) {
    if (Array.isArray(sub.required)) {
      for (const reqKey of sub.required) {
        if (typeof reqKey === 'string') {
          requiredKeys.add(reqKey);
        }
      }
    }
  }

  const propShapeMap: Record<string, z.ZodTypeAny> = {};
  for (const sub of subSchemas) {
    if (isPlainObject(sub.properties)) {
      const convertedProps = convertPropertiesToShape(
        sub.properties,
        requiredKeys,
        false,
        docRoot,
        undefined,
        cache,
      );
      for (const [key, fieldZod] of Object.entries(convertedProps)) {
        propShapeMap[key] = Object.hasOwn(propShapeMap, key)
          ? mergeOverlappingArgProperty(propShapeMap[key], fieldZod)
          : fieldZod;
      }
    }
  }

  const rootForbidsExtra = inputSchema.additionalProperties === false;
  const permitExtraKeys =
    !rootForbidsExtra &&
    (hasUnresolvable ||
      subSchemas.some(sub => isExplicitlyOpen(sub) || sub.unevaluatedProperties === false));

  const baseObjectZod = z.object(propShapeMap);
  const rootCloseFragment =
    subSchemas.length > 1 && isPlainObject(inputSchema.additionalProperties)
      ? {...inputSchema, additionalProperties: undefined}
      : inputSchema;
  const closeFragments: Record<string, unknown>[] = [rootCloseFragment];
  if (!rootForbidsExtra) {
    for (const sub of subSchemas) {
      if (sub !== inputSchema && isPlainObject(sub.patternProperties)) {
        closeFragments.push({patternProperties: sub.patternProperties});
      }
    }
  }

  let validatedZod: z.ZodTypeAny = closeObjectSchema(
    baseObjectZod,
    closeFragments,
    !permitExtraKeys,
    docRoot,
    undefined,
    cache,
  );

  const missingDeclaredRequired = Array.from(requiredKeys).filter(
    key => !Object.hasOwn(propShapeMap, key),
  );
  validatedZod = applyRequiredKeysConstraint(validatedZod, missingDeclaredRequired);

  const nonRootSchemas = subSchemas.filter(sub => sub !== inputSchema);
  validatedZod = applyDependentRequiredConstraints(
    applyObjectKeyCountConstraints(validatedZod, nonRootSchemas),
    nonRootSchemas,
  );

  for (const sub of subSchemas) {
    if (
      (sub !== inputSchema || subSchemas.length > 1) &&
      (sub.additionalProperties === false || isPlainObject(sub.additionalProperties))
    ) {
      validatedZod = applyLocalObjectConstraints(validatedZod, sub, docRoot, undefined, cache);
    }

    if (sub.not === true || isPlainObject(sub.not)) {
      const prohibitedSchema =
        sub.not === true
          ? z.any()
          : convertPropertyToZod(
              sub.not as Record<string, unknown>,
              docRoot,
              new Set<string>(),
              cache,
            );
      validatedZod = z.preprocess((val, ctx) => {
        if (prohibitedSchema.safeParse(val).success) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: 'Value matched prohibited "not" schema',
          });
        }
        return val;
      }, validatedZod);
    }

    if (typeof sub.if === 'boolean' || isPlainObject(sub.if)) {
      validatedZod = applyConditionalSchemaConstraint(
        validatedZod,
        sub,
        docRoot,
        new Set<string>(),
        cache,
      );
    }

    if (isPlainObject(sub.dependentSchemas)) {
      validatedZod = applyDependentSchemasConstraint(
        validatedZod,
        sub,
        docRoot,
        new Set<string>(),
        cache,
      );
    }

    if (sub.unevaluatedProperties !== undefined) {
      validatedZod = applyUnevaluatedPropertiesConstraint(
        validatedZod,
        sub,
        docRoot,
        new Set<string>(),
        cache,
      );
    }

    const reqDisjunctionGroups = extractRequiredDisjunction(sub.anyOf);
    if (reqDisjunctionGroups) {
      const formattedLabel = reqDisjunctionGroups
        .map(grp => grp.map(k => `'${k}'`).join('+'))
        .join(', ');
      validatedZod = z.preprocess((args, ctx) => {
        if (
          !isPlainObject(args) ||
          !reqDisjunctionGroups.some(grp =>
            grp.every(
              key => Object.prototype.hasOwnProperty.call(args, key) && args[key] !== undefined,
            ),
          )
        ) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: `At least one of ${formattedLabel} must be provided.`,
          });
        }
        return args;
      }, validatedZod);
    }

    const activeUnions: Array<'oneOf' | 'anyOf'> = [];
    if (Array.isArray(sub.oneOf)) activeUnions.push('oneOf');
    if (Array.isArray(sub.anyOf) && !reqDisjunctionGroups) activeUnions.push('anyOf');

    for (const unionKw of activeUnions) {
      const branches = sub[unionKw] as unknown[];
      const canMatchObjectOrFalse = branches.some(
        b =>
          b === false ||
          b === true ||
          (isPlainObject(b) &&
            (b.type === undefined ||
              b.type === 'object' ||
              (Array.isArray(b.type) && b.type.includes('object')))),
      );
      if (canMatchObjectOrFalse) {
        const unionZod = convertUnionToZod(
          unionKw === 'oneOf' ? {oneOf: sub.oneOf} : {anyOf: sub.anyOf},
          docRoot,
          new Set<string>(),
          cache,
        );
        if (unionZod) {
          validatedZod = z.preprocess((val, ctx) => {
            const parsed = unionZod.safeParse(val);
            if (!parsed.success) {
              for (const issue of parsed.error.issues) {
                ctx.addIssue({...issue} as z.IssueData);
              }
            }
            return val;
          }, validatedZod);
        }
      }
    }
  }

  return validatedZod;
}

/**
 * Whether a value is a Zod schema. Checked structurally so schemas built with
 * another copy of Zod are recognized.
 */
export function isZodSchema(value: unknown): value is z.ZodTypeAny {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as {safeParse?: unknown}).safeParse === 'function'
  );
}

/**
 * Collects every object property key a Zod schema declares.
 *
 * Unlike `getKnownSchemaKeys`, which answers which keys an object may have, it
 * also collects the keys of an open (`.passthrough()`) object, and of every
 * branch of a union. It traverses `ZodEffects`, `ZodOptional`, `ZodNullable`,
 * `ZodDefault`, `ZodCatch`, `ZodIntersection`, `ZodUnion`,
 * `ZodDiscriminatedUnion`, `ZodPipeline`, `ZodReadonly` and `ZodBranded`.
 *
 * @param schema Zod schema to inspect.
 * @returns The declared property names; empty when the schema declares none.
 */
export function getDeclaredSchemaKeys(schema: z.ZodTypeAny): Set<string> {
  const keys = new Set<string>();
  const visit = (node: any): void => {
    const def = node?._def;
    switch (def?.typeName) {
      case 'ZodObject': {
        const shape = typeof node.shape === 'function' ? node.shape() : node.shape;
        if (shape && typeof shape === 'object') {
          for (const key of Object.keys(shape)) keys.add(key);
        }
        return;
      }
      case 'ZodEffects':
        visit(def.schema);
        return;
      case 'ZodOptional':
      case 'ZodNullable':
      case 'ZodDefault':
      case 'ZodCatch':
      case 'ZodReadonly':
        visit(def.innerType);
        return;
      case 'ZodBranded':
        visit(def.type);
        return;
      case 'ZodPipeline':
        visit(def.in);
        visit(def.out);
        return;
      case 'ZodIntersection':
        visit(def.left);
        visit(def.right);
        return;
      case 'ZodUnion':
      case 'ZodDiscriminatedUnion':
        for (const option of def.options) visit(option);
        return;
      default:
        return;
    }
  };
  visit(schema);
  return keys;
}

/**
 * Extracts declared parameter names from a function's argument schema,
 * including those of `allOf`, `anyOf` and `oneOf` members and `$ref` targets.
 */
export function functionParameterNames(
  schema: unknown,
  rootDoc?: Record<string, unknown>,
): string[] {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) {
    return [];
  }
  const s = schema as Record<string, unknown>;
  const names: string[] = [];
  const visited = new Set<string>();

  const extractProperties = (node: unknown): void => {
    if (!node || typeof node !== 'object' || Array.isArray(node)) return;
    const n = node as Record<string, unknown>;
    if (typeof n.$ref === 'string' && rootDoc && n.$ref.startsWith('#/')) {
      if (!visited.has(n.$ref)) {
        visited.add(n.$ref);
        const target = resolveJsonPointer(rootDoc, n.$ref);
        if (target) {
          extractProperties(target);
        }
      }
    }
    if (
      n.properties &&
      typeof n.properties === 'object' &&
      n.properties !== null &&
      !Array.isArray(n.properties)
    ) {
      names.push(...Object.keys(n.properties as Record<string, unknown>));
    }
    for (const combinator of [n.allOf, n.anyOf, n.oneOf]) {
      if (Array.isArray(combinator)) {
        for (const member of combinator) {
          extractProperties(member);
        }
      }
    }
  };

  if (
    (s.properties &&
      typeof s.properties === 'object' &&
      s.properties !== null &&
      !Array.isArray(s.properties)) ||
    Array.isArray(s.allOf) ||
    Array.isArray(s.anyOf) ||
    Array.isArray(s.oneOf) ||
    typeof s.$ref === 'string'
  ) {
    extractProperties(s);
    return names;
  }

  if (isShorthandParameterMap(s)) {
    return Object.keys(s);
  }

  return [];
}

/**
 * Parses raw catalog function definitions into typed FunctionApi objects.
 *
 * Validates UAX #31 identifier requirements when targeting protocol v1.0 or higher,
 * filters against permitted function names, and converts parameter schemas to Zod validators.
 *
 * @param rawFunctions Raw function definitions from the catalog schema (array or dictionary).
 * @param rootDoc Optional root schema document for reference resolution.
 * @param permittedNames Optional set of allowed function names from `anyFunction.oneOf`.
 * @param atLeastV10 Whether the catalog targets protocol v1.0 or higher.
 * @returns Array of parsed FunctionApi objects.
 * @throws {A2uiCatalogError} If a function or argument identifier fails UAX #31 validation in v1.0+.
 */
function parseFunctionDefinitions(
  rawFunctions: unknown,
  rootDoc?: Record<string, unknown>,
  permittedNames?: Set<string>,
  atLeastV10 = false,
): FunctionApi[] {
  const result: FunctionApi[] = [];
  if (!rawFunctions) return result;
  const defCache = new Map<string, z.ZodTypeAny>();

  /** Validates a function's own name and its declared argument names. */
  const assertFunctionIdentifiers = (name: string, paramNames: string[]): void => {
    if (!atLeastV10) return;
    assertUax31Identifier(name, `function identifier: '${name}'`);
    for (const argName of paramNames) {
      assertUax31Identifier(argName, `argument identifier: '${argName}' in function '${name}'`);
    }
  };

  /**
   * Rejects requiresUserActivation=true with callers other than rendererOnly.
   * The rule exists only in the v1.0 catalog_definition.json.
   */
  const assertUserActivationCallers = (entry: FunctionApi): void => {
    if (!atLeastV10) return;
    if (
      entry.requiresUserActivation === true &&
      entry.allowedCallers !== undefined &&
      entry.allowedCallers !== 'rendererOnly'
    ) {
      throw new A2uiCatalogError(
        `Function '${entry.name}' declares requiresUserActivation=true with allowedCallers='${entry.allowedCallers}'; requiresUserActivation=true requires allowedCallers='rendererOnly'.`,
      );
    }
  };

  if (Array.isArray(rawFunctions)) {
    for (const fn of rawFunctions) {
      if (fn && typeof fn === 'object' && typeof fn.name === 'string') {
        const paramNames = functionParameterNames(fn.parameters, rootDoc);
        assertFunctionIdentifiers(fn.name, paramNames);
        const entry = new JsonFunctionApi(fn.name, fn as Record<string, unknown>, definition =>
          definition['parameters'] && typeof definition['parameters'] === 'object'
            ? convertFunctionArgsJsonSchemaToZod(
                definition['parameters'] as Record<string, unknown>,
                rootDoc,
                defCache,
              )
            : z.record(z.unknown()),
        );
        assertUserActivationCallers(entry);
        if (permittedNames && !permittedNames.has(fn.name)) {
          continue;
        }
        result.push(entry);
      }
    }
    return result;
  }

  if (typeof rawFunctions === 'object' && rawFunctions !== null) {
    for (const [name, defn] of Object.entries(rawFunctions)) {
      const rawDefn = defn && typeof defn === 'object' ? (defn as Record<string, unknown>) : {};
      const argsSchema = functionArgsSchema(rawDefn);
      const paramNames = functionParameterNames(argsSchema, rootDoc);
      assertFunctionIdentifiers(name, paramNames);
      if (!defn || typeof defn !== 'object') continue;
      const entry = new JsonFunctionApi(name, defn as Record<string, unknown>, definition => {
        const argsSchema = functionArgsSchema(definition);
        return argsSchema
          ? convertFunctionArgsJsonSchemaToZod(argsSchema, rootDoc, defCache)
          : z.record(z.unknown());
      });
      assertUserActivationCallers(entry);
      if (permittedNames && !permittedNames.has(name)) {
        continue;
      }
      result.push(entry);
    }
  }

  return result;
}

/**
 * Returns the schema of the arguments of a function a `functions` map
 * defines: its call schema's `args`, a bare map of argument schemas with the
 * object keywords beside it, or, for a definition that is not a call schema,
 * the definition itself.
 *
 * @param d The function's definition.
 */
function functionArgsSchema(
  d: Readonly<Record<string, unknown>>,
): Record<string, unknown> | undefined {
  let props =
    d.properties &&
    typeof d.properties === 'object' &&
    d.properties !== null &&
    !Array.isArray(d.properties)
      ? (d.properties as Record<string, unknown>)
      : undefined;
  if (!props?.args && Array.isArray(d.allOf)) {
    for (const member of d.allOf) {
      if (
        member &&
        typeof member === 'object' &&
        !Array.isArray(member) &&
        (member as Record<string, unknown>).properties &&
        typeof (member as Record<string, unknown>).properties === 'object' &&
        (member as Record<string, unknown>).properties !== null &&
        !Array.isArray((member as Record<string, unknown>).properties)
      ) {
        props = {
          ...props,
          ...((member as Record<string, unknown>).properties as Record<string, unknown>),
        };
      }
    }
  }
  let argsSchema = props?.args ?? d.args ?? d.parameters;
  if (!argsSchema && props && !('call' in props) && !('@call' in props) && !('function' in props)) {
    argsSchema = d;
  } else if (isShorthandParameterMap(argsSchema)) {
    argsSchema = {
      type: 'object',
      properties: argsSchema as Record<string, unknown>,
      required: d.required,
      additionalProperties: d.additionalProperties,
    };
  }
  return argsSchema && typeof argsSchema === 'object' && !Array.isArray(argsSchema)
    ? (argsSchema as Record<string, unknown>)
    : undefined;
}

/**
 * Extracts permitted definition names matching a reference prefix from a `oneOf` array.
 *
 * @param oneOf Array of reference schema objects from `anyComponent` or `anyFunction`.
 * @param prefix Prefix to match and strip, such as `#/components/` or `#/functions/`.
 * @returns Set of unescaped allowed names, or undefined if `oneOf` is not an array.
 */
function extractPermittedNames(oneOf: unknown, prefix: string): Set<string> | undefined {
  if (!Array.isArray(oneOf)) return undefined;
  const permitted = new Set<string>();
  for (const item of oneOf) {
    if (typeof item?.$ref === 'string' && item.$ref.startsWith(prefix)) {
      const rawName = item.$ref.slice(prefix.length);
      const unescapedName = rawName.replace(/~([01])/g, (_: string, p1: string) =>
        p1 === '1' ? '/' : '~',
      );
      permitted.add(unescapedName);
    }
  }
  return permitted;
}

/**
 * Parses raw catalog component schemas into typed ComponentApi definitions.
 *
 * Validates UAX #31 identifier requirements for v1.0+ specifications, filters
 * components if permitted names are specified, and transforms JSON schemas into
 * runtime Zod schemas.
 *
 * @param componentsMap Mapping of component name to raw component schema definition.
 * @param catalogSchema Enclosing raw catalog schema for resolving local references.
 * @param atLeastV10 Whether the catalog targets protocol v1.0 or higher.
 * @param permittedNames Optional set of allowed component names from anyComponent.oneOf.
 * @returns Array of parsed ComponentApi objects with validation schemas and hierarchy constraints.
 * @throws {A2uiCatalogError} If a component or property identifier fails UAX #31 validation in v1.0+.
 */
function parseCatalogComponents(
  componentsMap: Record<string, unknown>,
  catalogSchema: Record<string, unknown>,
  atLeastV10: boolean,
  permittedNames?: Set<string>,
): ComponentApi[] {
  const components: ComponentApi[] = [];
  const defCache = new Map<string, z.ZodTypeAny>();

  for (const [name, rawCompSchema] of Object.entries(componentsMap)) {
    const rawComp = (rawCompSchema as Record<string, unknown>) || {};
    if (atLeastV10) {
      assertUax31Identifier(name, `component identifier: '${name}'`);
      const props = rawComp.properties;
      if (props && typeof props === 'object') {
        for (const propName of Object.keys(props as Record<string, unknown>)) {
          assertUax31Identifier(
            propName,
            `property identifier: '${propName}' in component '${name}'`,
          );
        }
      }
      const rawMeta = rawComp.metadata;
      if (rawMeta !== undefined) {
        try {
          validateMetadata(rawMeta);
        } catch (err) {
          throw new A2uiCatalogError(err instanceof Error ? err.message : String(err));
        }
      }
    }
    if (permittedNames && !permittedNames.has(name)) {
      continue;
    }
    components.push(
      new JsonComponentApi(name, rawComp, definition =>
        convertComponentJsonSchemaToZod(
          definition as Record<string, unknown>,
          catalogSchema,
          true,
          defCache,
          atLeastV10,
        ),
      ),
    );
  }
  return components;
}

/**
 * Extracts and compiles the theme schema from a catalog definition if present.
 *
 * Checks top-level theme, themeSchema, styles, and $defs.theme definitions.
 *
 * @param catalogSchema Raw catalog schema or capabilities definition object.
 * @param defs Optional $defs mapping from the root schema.
 * @returns Compiled Zod object schema for theme tokens, or undefined if not declared.
 */
function parseThemeSchema(
  catalogSchema: Record<string, unknown>,
  defs?: Record<string, unknown>,
): z.ZodObject<z.ZodRawShape> | undefined {
  const rawTheme =
    catalogSchema.theme ??
    catalogSchema.themeSchema ??
    catalogSchema.styles ??
    (defs?.theme as Record<string, unknown> | undefined);
  if (rawTheme && typeof rawTheme === 'object') {
    const rawThemeObj = rawTheme as Record<string, unknown>;
    const normalizedThemeSchema =
      'properties' in rawThemeObj || 'allOf' in rawThemeObj || rawThemeObj.type === 'object'
        ? rawThemeObj
        : {type: 'object', properties: rawThemeObj};
    const themeZod = convertComponentJsonSchemaToZod(normalizedThemeSchema, catalogSchema, false);
    // Unlike a component, a theme is open unless its author closes it, as JSON
    // Schema itself defaults.
    const closed =
      normalizedThemeSchema.additionalProperties === false ||
      normalizedThemeSchema.unevaluatedProperties === false;
    return closed ? themeZod : themeZod.passthrough();
  }
  return undefined;
}

/**
 * Whether a v1.0 catalog may use `ref` as a `$ref` target.
 *
 * A v1.0 catalog may reference its own document, through a local reference
 * (`#/...`) or the `catalog.json` envelope placeholder, and `common_types.json`,
 * by a relative or absolute URI.
 *
 * @param ref The `$ref` value.
 * @returns Whether the reference is allowed.
 */
function isSupportedV10Ref(ref: string): boolean {
  if (ref.startsWith('#')) return true;
  const hashIndex = ref.indexOf('#');
  const documentPart = hashIndex === -1 ? ref : ref.slice(0, hashIndex);
  if (documentPart === 'catalog.json') return true;
  return documentPart.split('/').pop() === 'common_types.json';
}

/**
 * Escapes a key as an RFC 6901 JSON Pointer reference token.
 */
function escapeJsonPointerToken(token: string): string {
  return token.replace(/~/g, '~0').replace(/\//g, '~1');
}

/**
 * Checks that every `$ref` of a v1.0 catalog document targets the document
 * itself or `common_types.json`.
 *
 * Walks the whole document, including components, functions and `$defs`.
 * References are only inspected, never resolved or fetched.
 *
 * @param node The document, or a value nested in it.
 * @param pointer JSON Pointer of `node` within the document.
 * @throws {A2uiCatalogError} If a `$ref` targets any other document, such as
 *   another catalog.
 */
function assertSupportedV10Refs(node: unknown, pointer: string): void {
  if (Array.isArray(node)) {
    node.forEach((item, index) => assertSupportedV10Refs(item, `${pointer}/${index}`));
    return;
  }
  if (!isPlainObject(node)) return;
  for (const [key, value] of Object.entries(node)) {
    const childPointer = `${pointer}/${escapeJsonPointerToken(key)}`;
    if (key === '$ref' && typeof value === 'string' && !isSupportedV10Ref(value)) {
      throw new A2uiCatalogError(
        `Unsupported external $ref '${value}' at ${childPointer}: a v1.0 catalog may only ` +
          'reference its own components and functions (#/...) or common_types.json.',
      );
    }
    assertSupportedV10Refs(value, childPointer);
  }
}

/**
 * Parses a raw A2UI catalog schema into its typed component, function, and metadata fields.
 *
 * Parses component and function definitions, extracts hierarchy constraints (`allowedParents`,
 * `allowedChildren`), unescapes RFC 6901 JSON pointers, and builds runtime Zod validators.
 *
 * @param inputSchema Raw catalog schema or capabilities definition object. It
 *   is copied first and never referenced afterwards.
 * @param protocolVersion Protocol version of the catalog. When given, it takes
 *   precedence over the `protocolVersion` the schema declares and selects the
 *   version's loading rules; the declared version is still kept as written.
 *   Catalog schemas published before v1.0 omit `protocolVersion`; when
 *   neither the caller nor the schema supplies it, `DEFAULT_PROTOCOL_VERSION`
 *   applies.
 * @param catalogIdOverride Catalog ID to use instead of the one the schema
 *   declares. The schema itself is kept as written.
 * @returns Parsed catalog fields ready to construct a `Catalog` instance.
 * @throws {Error} If the catalog ID is missing or not a string.
 * @throws {A2uiCatalogError} If a v1.0+ catalog has a `$ref` to a document
 *   other than itself or `common_types.json`, such as another catalog.
 */
export function parseCatalogSchema(
  inputSchema: Record<string, unknown>,
  protocolVersion?: string,
  catalogIdOverride?: string,
): ParsedCatalogSchema {
  // Everything the catalog keeps, including what the Zod schemas close over,
  // comes from this copy, so mutating the input afterwards cannot change it.
  const catalogSchema = deepCopyJson(inputSchema);
  const catalogId =
    catalogIdOverride ?? catalogSchema.catalogId ?? catalogSchema.$id ?? catalogSchema.id;
  if (!catalogId || typeof catalogId !== 'string') {
    throw new Error("Catalog ID must be specified via catalog metadata ('catalogId' or '$id').");
  }

  // Filter permitted components via anyComponent.oneOf if declared
  const defs = catalogSchema.$defs as Record<string, unknown> | undefined;
  const anyComp = defs?.anyComponent as Record<string, unknown> | undefined;
  const permittedNames = extractPermittedNames(anyComp?.oneOf, '#/components/');

  const resolvedVersion =
    protocolVersion ??
    (catalogSchema.protocolVersion as string | undefined) ??
    DEFAULT_PROTOCOL_VERSION;
  const atLeastV10 = isAtLeastVersion(resolvedVersion, '1.0');
  if (atLeastV10) {
    // Before anything reads the entries, so no unsupported reference is ever
    // followed.
    assertSupportedV10Refs(catalogSchema, '');
  }

  const componentsMap = (catalogSchema.components as Record<string, unknown>) ?? {};
  const components = parseCatalogComponents(
    componentsMap,
    catalogSchema,
    atLeastV10,
    permittedNames,
  );

  // Filter permitted functions via anyFunction.oneOf if declared
  const anyFunc = defs?.anyFunction as Record<string, unknown> | undefined;
  const permittedFunctionNames = extractPermittedNames(anyFunc?.oneOf, '#/functions/');

  const functions = parseFunctionDefinitions(
    catalogSchema.functions,
    catalogSchema,
    permittedFunctionNames,
    atLeastV10,
  );

  const themeSchema = parseThemeSchema(catalogSchema, defs);

  // The copy is frozen: the entries' definitions and the document fields
  // refer into it.
  deepFreeze(catalogSchema);

  return {
    id: catalogId,
    protocolVersion: resolvedVersion,
    components,
    functions,
    themeSchema,
    ...readDocumentFields(catalogSchema, components, functions),
  };
}

/** Top-level keys of a catalog document that `CatalogDocumentOptions` models. */
const DOCUMENT_STRING_FIELDS = {
  '$schema': 'schemaUri',
  '$id': 'schemaId',
  'title': 'title',
  'description': 'description',
  'instructions': 'instructions',
} as const;

/** Top-level keys of a catalog document that `Catalog` models besides the string fields. */
const DOCUMENT_STRUCTURE_FIELDS = new Set(['protocolVersion', 'catalogId', 'components']);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Whether `actual` is the union a catalog computes, ignoring object key order.
 */
function isComputedUnion(actual: unknown, computed: Record<string, unknown>): boolean {
  return canonicalJsonStringify(actual) === canonicalJsonStringify(computed);
}

/**
 * Reads the document-level fields of a catalog document into the model fields
 * `Catalog` keeps.
 *
 * The `anyComponent` and `anyFunction` unions become flags when they list
 * exactly the loaded entries, in order, as `toJson` computes them; a union of
 * any other form stays in `defs` as written. Keys the model has no field for
 * are kept in `extensionFields`.
 *
 * @param document The frozen catalog document.
 * @param components The components loaded from it.
 * @param functions The functions loaded from it.
 */
function readDocumentFields(
  document: Readonly<Record<string, unknown>>,
  components: readonly ComponentApi[],
  functions: readonly FunctionApi[],
): CatalogDocumentOptions {
  const fields: CatalogDocumentOptions = {};
  const extensionFields: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(document)) {
    if (key in DOCUMENT_STRING_FIELDS && typeof value === 'string') {
      fields[DOCUMENT_STRING_FIELDS[key as keyof typeof DOCUMENT_STRING_FIELDS]] = value;
    } else if (key === 'protocolVersion' && typeof value === 'string') {
      fields.declaredProtocolVersion = value;
    } else if (key === 'functions' && (Array.isArray(value) || isPlainObject(value))) {
      fields.functionsLayout = Array.isArray(value) ? 'list' : 'map';
    } else if (key === '$defs' && isPlainObject(value)) {
      const anyComponent = isComputedUnion(
        value['anyComponent'],
        buildComponentUnion(components.map(c => c.name)),
      );
      const anyFunction = isComputedUnion(
        value['anyFunction'],
        buildFunctionUnion(functions.map(f => f.name)),
      );
      fields.unions = {anyComponent, anyFunction};
      const defs: Record<string, unknown> = {};
      for (const [name, def] of Object.entries(value)) {
        if ((name === 'anyComponent' && anyComponent) || (name === 'anyFunction' && anyFunction)) {
          continue;
        }
        defs[name] = def;
      }
      fields.defs = Object.freeze(defs);
    } else if (
      !DOCUMENT_STRUCTURE_FIELDS.has(key) ||
      (key === 'components' && !isPlainObject(value))
    ) {
      extensionFields[key] = value;
    }
  }
  fields.declaredProtocolVersion ??= null;
  fields.declaresCatalogId = typeof document['catalogId'] === 'string';
  fields.declaresComponents = isPlainObject(document['components']);
  fields.unions ??= {anyComponent: false, anyFunction: false};
  if (Object.keys(extensionFields).length > 0) {
    fields.extensionFields = Object.freeze(extensionFields);
  }
  return fields;
}

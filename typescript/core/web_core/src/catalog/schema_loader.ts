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
import {
  canZodSchemaYieldMarkedUrl,
  isUrlContextAnnotation,
  strictestUrlContext,
} from '../security/url_schema.js';
import type {UrlContextAnnotation} from '../security/url_security_policy.js';
import {CommonSchemas, ComponentCommonSchema} from '../types/common-types.js';
import {AT_COMPONENT_MIXIN_KEYS, markStandardMixinSchema} from './component_envelope.js';
import {exclusiveUnion} from './exclusive_union.js';
import {JsonComponentApi, JsonFunctionApi} from './json_entries.js';
import {
  buildComponentUnion,
  buildFunctionUnion,
  deepCopyJson,
  deepFreeze,
  THEME_DOCUMENT_KEYS,
} from './schema_serializer.js';
import {
  getSpecAnnotation,
  mergeUrlContext,
  readSpecUrlContext,
  spec,
  URL_CONTEXT_KEYWORD,
} from './spec_annotations.js';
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
 * @return The resolved document subtree, or undefined if not found.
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
 * @return The matching Zod schema, or undefined if not a known protocol definition.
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
 * @return Zod enum, literal, or union schema representing the allowed values.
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
 * @return Deterministic JSON string representation.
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

function attachUrlContext<T extends z.ZodTypeAny>(
  schema: T,
  propSchema: Record<string, unknown>,
): T {
  const incoming = propSchema[URL_CONTEXT_KEYWORD];
  // Non-string and unknown values are rejected at catalog load time by
  // `assertUrlMarksSupported`.
  if (typeof incoming !== 'string') return schema;
  const existing = readSpecUrlContext(schema._def, false);
  const merged = mergeUrlContext(existing, incoming);
  return merged !== undefined ? spec(schema, {keywords: {[URL_CONTEXT_KEYWORD]: merged}}) : schema;
}

/**
 * Copies a URL mark found under a wrapper (`optional`, `default`, a
 * preprocess) onto the schema itself, so that the schema of every property
 * carries its mark at the same depth.
 */
function hoistUrlContext<T extends z.ZodTypeAny>(schema: T): T {
  const context = readSpecUrlContext(schema._def, false);
  if (
    context === undefined ||
    getSpecAnnotation(schema)?.keywords?.[URL_CONTEXT_KEYWORD] === context
  ) {
    return schema;
  }
  return spec(schema, {keywords: {[URL_CONTEXT_KEYWORD]: context}});
}

function describePreservingSpec<T extends z.ZodTypeAny>(schema: T, description: string): T {
  const prevAnnotation = getSpecAnnotation(schema);
  const described = schema.describe(description) as T;
  return prevAnnotation ? spec(described, prevAnnotation) : described;
}

/**
 * Applies `not`, `default`, and `description` modifiers to a converted Zod schema.
 *
 * @param baseZod Base Zod schema before modifiers.
 * @param propSchema Raw property schema definition.
 * @param rootDoc Optional root schema document for resolving nested references.
 * @param visitedPointers Set of JSON pointer references currently being resolved.
 * @param defCache Cache of previously converted definition schemas.
 * @return The modified Zod schema.
 */
function finalizePropertyZod(
  baseZod: z.ZodTypeAny,
  propSchema: Record<string, unknown>,
  rootDoc?: Record<string, unknown>,
  visitedPointers?: Set<string>,
  defCache?: Map<string, z.ZodTypeAny>,
): z.ZodTypeAny {
  let result = baseZod;
  if (propSchema.not && typeof propSchema.not === 'object') {
    const notObj = propSchema.not as Record<string, unknown>;
    if (!Array.isArray(notObj) && Object.keys(notObj).length === 0) {
      result = z.never();
    } else {
      const notSchema = convertPropertyToZod(notObj, rootDoc, new Set(visitedPointers), defCache);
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
  }
  if (propSchema.default !== undefined) {
    result = result.default(propSchema.default);
  }
  if (typeof propSchema.description === 'string') {
    result = describePreservingSpec(result, propSchema.description);
  }
  return attachUrlContext(result, propSchema);
}

function normalizeSelfCatalogRef(ref: string): string {
  return ref.startsWith('catalog.json#') ? ref.slice('catalog.json'.length) : ref;
}

/**
 * Converts a JSON Schema `$ref` pointer into a Zod schema.
 *
 * Resolves standard protocol definitions from common types, as well as local
 * `#/$defs/...` pointers within the root document. Handles recursive references
 * using `z.lazy` and caches resolved schemas to break cycles.
 *
 * @param rawRef JSON Schema reference string.
 * @param propSchema Property schema containing the reference.
 * @param rootDoc Root schema document containing definition targets.
 * @param visitedPointers Set of reference pointers currently on the resolution stack.
 * @param defCache Cache mapping reference strings to resolved Zod schemas.
 * @return Converted Zod schema, or undefined if the reference cannot be resolved.
 */
function convertRefToZod(
  rawRef: string,
  propSchema: Record<string, unknown>,
  rootDoc: Record<string, unknown> | undefined,
  visitedPointers: Set<string>,
  defCache: Map<string, z.ZodTypeAny>,
): z.ZodTypeAny | undefined {
  const ref = normalizeSelfCatalogRef(rawRef);
  const localTargetForProtocol =
    rootDoc && ref.startsWith('#/') ? resolveJsonPointer(rootDoc, ref) : undefined;
  const protocolCandidate = resolveProtocolRef(ref);
  const localShadowsNonStringProtocol =
    localTargetForProtocol !== undefined &&
    protocolCandidate !== undefined &&
    !canZodSchemaYieldMarkedUrl(protocolCandidate) &&
    (collectLocalSchemaUrlContext(localTargetForProtocol, rootDoc!) !== undefined ||
      isUrlContextAnnotation(propSchema[URL_CONTEXT_KEYWORD]));
  const resolvedProtocol =
    localTargetForProtocol &&
    (hasMarkedObjectProperties(localTargetForProtocol, rootDoc!) || localShadowsNonStringProtocol)
      ? undefined
      : protocolCandidate;
  if (resolvedProtocol) {
    const defName = ref.split(/#\/(?:\$defs|definitions)\//)[1];
    const desc =
      typeof propSchema.description === 'string'
        ? `REF:common_types.json#/$defs/${defName}|${propSchema.description}`
        : resolvedProtocol.description;
    let base: z.ZodTypeAny = desc ? resolvedProtocol.describe(desc) : resolvedProtocol;
    // If a catalog defines a local `#/$defs/<ProtocolName>` carrying a URL
    // context mark (e.g. a marked local `DynamicString`), apply that mark too
    // while keeping the protocol `REF:` semantics for bundled catalogs.
    if (localTargetForProtocol && rootDoc) {
      const localCtx = collectLocalSchemaUrlContext(localTargetForProtocol, rootDoc);
      if (localCtx !== undefined) {
        base = attachUrlContext(base, {[URL_CONTEXT_KEYWORD]: localCtx});
      }
    }
    return attachUrlContext(base, propSchema);
  }

  if (rootDoc && ref.startsWith('#/')) {
    const localTarget = resolveJsonPointer(rootDoc, ref);
    if (!localTarget) {
      return attachUrlContext(
        z.unknown().superRefine((_val, ctx) => {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: `Unresolvable schema reference: '${ref}'`,
          });
        }),
        propSchema,
      );
    }
    if (visitedPointers.has(ref)) {
      let cached = defCache.get(ref);
      const lazy = z.lazy(() => {
        if (!cached) {
          cached =
            defCache.get(ref) ??
            convertPropertyToZod(localTarget, rootDoc, new Set([ref]), defCache);
          defCache.set(ref, cached);
        }
        return cached;
      });
      return attachUrlContext(lazy, propSchema);
    }
    let zodType = defCache.get(ref);
    if (!zodType) {
      const nextVisited = new Set(visitedPointers);
      nextVisited.add(ref);
      zodType = convertPropertyToZod(localTarget, rootDoc, nextVisited, defCache);
      defCache.set(ref, zodType);
    }
    if (typeof propSchema.description === 'string') {
      zodType = describePreservingSpec(zodType, propSchema.description);
    }
    return attachUrlContext(zodType, propSchema);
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
 * @return Converted Zod union schema, or undefined if no valid branches exist.
 */
function convertUnionToZod(
  propSchema: Record<string, unknown>,
  rootDoc: Record<string, unknown> | undefined,
  visitedPointers: Set<string>,
  defCache: Map<string, z.ZodTypeAny>,
): z.ZodTypeAny | undefined {
  const isOneOf = Array.isArray(propSchema.oneOf) && propSchema.oneOf.length > 0;
  const rawBranches = (isOneOf ? propSchema.oneOf : propSchema.anyOf) as unknown[];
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

  if (propSchema.default !== undefined) {
    unionZod = unionZod.default(propSchema.default);
  }
  const desc =
    (typeof propSchema.description === 'string' ? propSchema.description : undefined) ||
    (enumBranch && hasBinding ? 'REF:common_types.json#/$defs/DynamicString' : undefined);
  const described = desc ? describePreservingSpec(unionZod, desc) : unionZod;
  return attachUrlContext(described, propSchema);
}

function zodContainsUrlContext(schema: z.ZodTypeAny, seen = new Set<z.ZodTypeAny>()): boolean {
  if (!schema || typeof schema !== 'object' || seen.has(schema)) return false;
  seen.add(schema);
  if (readSpecUrlContext(schema._def, false) !== undefined) return true;
  const def = schema._def as Record<string, unknown> | undefined;
  const typeName = def?.typeName as string | undefined;
  if (typeName === 'ZodObject') {
    const shape = (schema as z.AnyZodObject).shape as Record<string, z.ZodTypeAny> | undefined;
    if (shape && Object.values(shape).some(v => zodContainsUrlContext(v, seen))) return true;
    const catchall = def?.catchall as z.ZodTypeAny | undefined;
    if (
      catchall &&
      catchall._def?.typeName !== 'ZodNever' &&
      zodContainsUrlContext(catchall, seen)
    ) {
      return true;
    }
    return false;
  }
  if (typeName === 'ZodArray') {
    return zodContainsUrlContext((schema as z.ZodArray<z.ZodTypeAny>).element, seen);
  }
  if (typeName === 'ZodRecord') {
    return zodContainsUrlContext(def?.valueType as z.ZodTypeAny, seen);
  }
  if (typeName === 'ZodUnion' || typeName === 'ZodDiscriminatedUnion') {
    const options = (def?.options as z.ZodTypeAny[] | undefined) ?? [];
    return options.some(o => zodContainsUrlContext(o, seen));
  }
  if (typeName === 'ZodIntersection') {
    return (
      zodContainsUrlContext(def?.left as z.ZodTypeAny, seen) ||
      zodContainsUrlContext(def?.right as z.ZodTypeAny, seen)
    );
  }
  if (typeName === 'ZodPipeline') {
    return (
      zodContainsUrlContext(def?.in as z.ZodTypeAny, seen) ||
      zodContainsUrlContext(def?.out as z.ZodTypeAny, seen)
    );
  }
  if (
    typeName === 'ZodOptional' ||
    typeName === 'ZodNullable' ||
    typeName === 'ZodDefault' ||
    typeName === 'ZodReadonly' ||
    typeName === 'ZodCatch' ||
    typeName === 'ZodBranded'
  ) {
    const inner = (def?.innerType ?? def?.type) as z.ZodTypeAny | undefined;
    return inner ? zodContainsUrlContext(inner, seen) : false;
  }
  if (typeName === 'ZodEffects') {
    return zodContainsUrlContext(def?.schema as z.ZodTypeAny, seen);
  }
  if (typeName === 'ZodLazy') {
    return true;
  }
  return false;
}

function unwrapOptionalOrDefault(schema: z.ZodTypeAny): {
  inner: z.ZodTypeAny;
  isOptional: boolean;
  hasDefault: boolean;
  defaultValue: () => unknown;
} {
  let inner = schema;
  let isOptional = false;
  let hasDefault = false;
  let defaultValue: () => unknown = () => undefined;
  while (inner._def?.typeName === 'ZodOptional' || inner._def?.typeName === 'ZodDefault') {
    if (inner._def.typeName === 'ZodOptional') {
      isOptional = true;
      inner = (inner as z.ZodOptional<z.ZodTypeAny>).unwrap();
    } else {
      hasDefault = true;
      defaultValue = (inner._def as {defaultValue: () => unknown}).defaultValue;
      inner = (inner._def as {innerType: z.ZodTypeAny}).innerType;
    }
  }
  return {inner, isOptional, hasDefault, defaultValue};
}

function mergePropertyZod(existing: z.ZodTypeAny, incoming: z.ZodTypeAny): z.ZodTypeAny {
  const existingCtx = readSpecUrlContext(existing._def, false);
  const incomingCtx = readSpecUrlContext(incoming._def, false);
  const mergedCtx = mergeUrlContext(existingCtx, incomingCtx);
  const leftInfo = unwrapOptionalOrDefault(existing);
  const rightInfo = unwrapOptionalOrDefault(incoming);
  const left = leftInfo.inner;
  const right = rightInfo.inner;
  const allowOmit =
    (leftInfo.isOptional || leftInfo.hasDefault) && (rightInfo.isOptional || rightInfo.hasDefault);
  const wrapMerged = (merged: z.ZodTypeAny): z.ZodTypeAny => {
    if (!allowOmit) return merged;
    if (rightInfo.hasDefault) return merged.default(rightInfo.defaultValue());
    if (leftInfo.hasDefault) return merged.default(leftInfo.defaultValue());
    return merged.optional();
  };
  let result = incoming;
  if (left._def?.typeName === 'ZodObject' && right._def?.typeName === 'ZodObject') {
    const leftCatchall = (left._def as {catchall?: z.ZodTypeAny}).catchall;
    const rightCatchall = (right._def as {catchall?: z.ZodTypeAny}).catchall;
    const hasLeftCatchall = Boolean(leftCatchall && leftCatchall._def?.typeName !== 'ZodNever');
    const hasRightCatchall = Boolean(rightCatchall && rightCatchall._def?.typeName !== 'ZodNever');
    if (hasLeftCatchall || hasRightCatchall) {
      // Preserve per-branch `additionalProperties` scoping under JSON Schema
      // `allOf`: a branch's catchall applies to keys declared only in the other
      // branch.
      result = wrapMerged(left.and(right));
    } else {
      const mergedShape: Record<string, z.ZodTypeAny> = {
        ...((left as z.AnyZodObject).shape as Record<string, z.ZodTypeAny>),
      };
      assignMergedShape(
        mergedShape,
        (right as z.AnyZodObject).shape as Record<string, z.ZodTypeAny>,
      );
      let mergedObj: z.AnyZodObject = z.object(mergedShape);
      const leftUnknown = (left._def as {unknownKeys?: string}).unknownKeys;
      const rightUnknown = (right._def as {unknownKeys?: string}).unknownKeys;
      if (leftUnknown === 'strict' || rightUnknown === 'strict') {
        mergedObj = mergedObj.strict();
      } else if (leftUnknown === 'passthrough' || rightUnknown === 'passthrough') {
        mergedObj = mergedObj.passthrough();
      }
      result = wrapMerged(mergedObj);
    }
  } else if (left._def?.typeName === 'ZodArray' && right._def?.typeName === 'ZodArray') {
    let mergedArr = z.array(
      mergePropertyZod(
        (left as z.ZodArray<z.ZodTypeAny>).element,
        (right as z.ZodArray<z.ZodTypeAny>).element,
      ),
    );
    const leftDef = left._def as {
      minLength?: {value: number} | null;
      maxLength?: {value: number} | null;
      exactLength?: {value: number} | null;
    };
    const rightDef = right._def as {
      minLength?: {value: number} | null;
      maxLength?: {value: number} | null;
      exactLength?: {value: number} | null;
    };
    const minValues = [
      leftDef.minLength?.value,
      rightDef.minLength?.value,
      leftDef.exactLength?.value,
      rightDef.exactLength?.value,
    ].filter((v): v is number => typeof v === 'number');
    const maxValues = [
      leftDef.maxLength?.value,
      rightDef.maxLength?.value,
      leftDef.exactLength?.value,
      rightDef.exactLength?.value,
    ].filter((v): v is number => typeof v === 'number');
    if (minValues.length > 0) mergedArr = mergedArr.min(Math.max(...minValues));
    if (maxValues.length > 0) mergedArr = mergedArr.max(Math.min(...maxValues));
    result = wrapMerged(mergedArr);
  } else if (left._def?.typeName === 'ZodRecord' && right._def?.typeName === 'ZodRecord') {
    const mergedRec = z.record(
      mergePropertyZod(
        (left._def as {valueType: z.ZodTypeAny}).valueType,
        (right._def as {valueType: z.ZodTypeAny}).valueType,
      ),
    );
    result = wrapMerged(mergedRec);
  } else if (right._def?.typeName === 'ZodUnknown') {
    result = wrapMerged(left);
  } else if (
    existingCtx !== undefined ||
    incomingCtx !== undefined ||
    zodContainsUrlContext(left) ||
    zodContainsUrlContext(right) ||
    leftInfo.hasDefault
  ) {
    result = wrapMerged(left.and(right));
  }
  if (mergedCtx !== undefined && readSpecUrlContext(result._def, false) !== mergedCtx) {
    return spec(result, {keywords: {[URL_CONTEXT_KEYWORD]: mergedCtx}});
  }
  return result;
}

function assignMergedShape(
  target: Record<string, z.ZodTypeAny>,
  incoming: Record<string, z.ZodTypeAny>,
): void {
  for (const [key, propSchema] of Object.entries(incoming)) {
    target[key] = Object.hasOwn(target, key)
      ? mergePropertyZod(target[key], propSchema)
      : propSchema;
  }
}

function branchNeedsIntersection(
  branch: Record<string, unknown>,
  rootDoc: Record<string, unknown>,
  visited = new Set<string>(),
): boolean {
  if (Array.isArray(branch.oneOf) || Array.isArray(branch.anyOf)) return true;
  if (Object.hasOwn(branch, URL_CONTEXT_KEYWORD)) return true;
  if (branch.type !== undefined && branch.type !== 'object') return true;
  if (
    typeof branch.additionalProperties === 'object' &&
    branch.additionalProperties !== null &&
    !Array.isArray(branch.additionalProperties)
  ) {
    return true;
  }
  if (typeof branch.items === 'object' && branch.items !== null && !Array.isArray(branch.items)) {
    return true;
  }
  if (Array.isArray(branch.allOf)) {
    for (const sub of branch.allOf) {
      if (
        sub &&
        typeof sub === 'object' &&
        branchNeedsIntersection(sub as Record<string, unknown>, rootDoc, visited)
      ) {
        return true;
      }
    }
  }
  if (typeof branch.$ref === 'string') {
    const ref = normalizeSelfCatalogRef(branch.$ref);
    if (ref.startsWith('#/') && !visited.has(ref)) {
      visited.add(ref);
      const target = resolveJsonPointer(rootDoc, ref);
      if (target && branchNeedsIntersection(target, rootDoc, visited)) return true;
    }
  }
  return false;
}

/**
 * Converts an `allOf`-composed JSON Schema property or leaf `$defs` entry into a Zod schema.
 *
 * When all branches contribute object property definitions (inline or via `#/$defs/...`),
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

  const hasSiblingAdditionalProps =
    typeof propSchema.additionalProperties === 'object' &&
    propSchema.additionalProperties !== null &&
    !Array.isArray(propSchema.additionalProperties);
  const hasSiblingItems =
    typeof propSchema.items === 'object' &&
    propSchema.items !== null &&
    !Array.isArray(propSchema.items);
  const hasSiblingProperties =
    typeof propSchema.properties === 'object' && propSchema.properties !== null;

  if (
    rootDoc &&
    !hasSiblingAdditionalProps &&
    !hasSiblingItems &&
    !branches.some(b => branchNeedsIntersection(b, rootDoc))
  ) {
    const subSchemas = collectComponentSubSchemas(
      propSchema,
      rootDoc,
      new Set(visitedPointers),
      false,
    );
    if (subSchemas.length > 0) {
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
          assignMergedShape(shape, s.properties);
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
        assignMergedShape(shape, propShape);
      }
      const baseObj = z.object(shape);
      const forbidExtra =
        propSchema.additionalProperties === false ||
        propSchema.unevaluatedProperties === false ||
        subSchemas.some(
          s =>
            s.kind === 'json' &&
            (s.schema.additionalProperties === false || s.schema.unevaluatedProperties === false),
        );
      const obj = closeObjectSchema(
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
      return finalizePropertyZod(obj, propSchema, rootDoc, visitedPointers, defCache);
    }
  }

  const zodBranches = branches.map(b =>
    convertPropertyToZod(b, rootDoc, new Set(visitedPointers), defCache),
  );
  let intersected = zodBranches[0];
  for (let i = 1; i < zodBranches.length; i++) {
    intersected = intersected.and(zodBranches[i]);
  }
  if (hasSiblingProperties || hasSiblingAdditionalProps || hasSiblingItems) {
    const rest: Record<string, unknown> = {...propSchema};
    delete rest.allOf;
    delete rest.default;
    delete rest.description;
    delete rest.not;
    delete rest[URL_CONTEXT_KEYWORD];
    const siblingZod = convertPropertyShapeToZod(rest, rootDoc, new Set(visitedPointers), defCache);
    intersected = siblingZod.and(intersected);
  }
  return finalizePropertyZod(intersected, propSchema, rootDoc, visitedPointers, defCache);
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
 * @return Runtime Zod schema enforcing the declared JSON Schema constraints.
 */
function convertPropertyToZod(
  propSchema: Record<string, unknown>,
  rootDoc?: Record<string, unknown>,
  visitedPointers = new Set<string>(),
  defCache = new Map<string, z.ZodTypeAny>(),
): z.ZodTypeAny {
  return convertPropertyShapeToZod(propSchema, rootDoc, visitedPointers, defCache);
}

/** Keywords whose value is a map from names or patterns to schemas. */
const SCHEMA_MAP_KEYWORDS = new Set([
  'properties',
  '$defs',
  'definitions',
  'dependentSchemas',
  'patternProperties',
]);
/** Keywords whose value is data, not a schema. */
const DATA_KEYWORDS = new Set(['const', 'enum', 'default', 'examples']);
/** Non-schema metadata keywords allowed alongside `$ref` without being flagged. */
const REF_SIBLING_METADATA_KEYWORDS = new Set([
  '$ref',
  URL_CONTEXT_KEYWORD,
  'description',
  'title',
  'default',
  '$comment',
  'examples',
]);

function resolveLocalDefTarget(
  schema: Record<string, unknown>,
  rootDoc?: Record<string, unknown>,
): Record<string, unknown> {
  let current = schema;
  const seen = new Set<string>();
  while (rootDoc && typeof current.$ref === 'string') {
    const normalized = normalizeSelfCatalogRef(current.$ref);
    if (
      (!normalized.startsWith('#/$defs/') && !normalized.startsWith('#/definitions/')) ||
      seen.has(normalized)
    ) {
      break;
    }
    seen.add(normalized);
    const target = resolveJsonPointer(rootDoc, normalized);
    if (!target) break;
    current = target;
  }
  return current;
}

function collectLocalSchemaUrlContext(
  node: unknown,
  rootDoc: Record<string, unknown>,
  seen = new Set<unknown>(),
): UrlContextAnnotation | undefined {
  if (!node || typeof node !== 'object' || seen.has(node)) return undefined;
  seen.add(node);
  if (Array.isArray(node)) {
    let best: UrlContextAnnotation | undefined;
    for (const item of node) {
      best = strictestUrlContext(best, collectLocalSchemaUrlContext(item, rootDoc, seen));
    }
    return best;
  }
  const rec = node as Record<string, unknown>;
  const raw = rec[URL_CONTEXT_KEYWORD];
  let best: UrlContextAnnotation | undefined = isUrlContextAnnotation(raw) ? raw : undefined;
  if (typeof rec.$ref === 'string') {
    const normalizedRef = normalizeSelfCatalogRef(rec.$ref);
    if (normalizedRef.startsWith('#/')) {
      const target = resolveJsonPointer(rootDoc, normalizedRef);
      if (target) {
        best = strictestUrlContext(best, collectLocalSchemaUrlContext(target, rootDoc, seen));
      }
    }
  }
  for (const key of ['allOf', 'oneOf', 'anyOf', 'items']) {
    if (rec[key] !== undefined) {
      best = strictestUrlContext(best, collectLocalSchemaUrlContext(rec[key], rootDoc, seen));
    }
  }
  return best;
}

function hasMarkedObjectProperties(
  node: unknown,
  rootDoc: Record<string, unknown>,
  seen = new Set<unknown>(),
): boolean {
  if (!node || typeof node !== 'object' || seen.has(node)) return false;
  seen.add(node);
  if (Array.isArray(node)) {
    return node.some(item => hasMarkedObjectProperties(item, rootDoc, seen));
  }
  const rec = node as Record<string, unknown>;
  if (typeof rec.$ref === 'string') {
    const normalizedRef = normalizeSelfCatalogRef(rec.$ref);
    if (normalizedRef.startsWith('#/')) {
      const target = resolveJsonPointer(rootDoc, normalizedRef);
      if (target && hasMarkedObjectProperties(target, rootDoc, seen)) return true;
    }
  }
  if (rec.properties && typeof rec.properties === 'object' && !Array.isArray(rec.properties)) {
    for (const prop of Object.values(rec.properties as Record<string, unknown>)) {
      if (hasAnyNonNoneUrlMarkInNode(prop, rootDoc, new Set())) return true;
    }
  }
  if (
    rec.additionalProperties &&
    typeof rec.additionalProperties === 'object' &&
    !Array.isArray(rec.additionalProperties)
  ) {
    if (hasAnyNonNoneUrlMarkInNode(rec.additionalProperties, rootDoc, new Set())) return true;
  }
  if (rec.items && typeof rec.items === 'object' && !Array.isArray(rec.items)) {
    if (hasAnyNonNoneUrlMarkInNode(rec.items, rootDoc, new Set())) return true;
  }
  for (const key of ['allOf', 'oneOf', 'anyOf']) {
    if (rec[key] !== undefined && hasMarkedObjectProperties(rec[key], rootDoc, seen)) return true;
  }
  return false;
}

function hasAnyNonNoneUrlMarkInNode(
  node: unknown,
  rootDoc: Record<string, unknown>,
  seen: Set<unknown>,
): boolean {
  if (!node || typeof node !== 'object' || seen.has(node)) return false;
  seen.add(node);
  if (Array.isArray(node)) {
    return node.some(item => hasAnyNonNoneUrlMarkInNode(item, rootDoc, seen));
  }
  const rec = node as Record<string, unknown>;
  const raw = rec[URL_CONTEXT_KEYWORD];
  if (raw !== undefined && raw !== 'none') return true;
  if (typeof rec.$ref === 'string') {
    const normalizedRef = normalizeSelfCatalogRef(rec.$ref);
    if (normalizedRef.startsWith('#/')) {
      const target = resolveJsonPointer(rootDoc, normalizedRef);
      if (target && hasAnyNonNoneUrlMarkInNode(target, rootDoc, seen)) return true;
    }
  }
  return Object.values(rec).some(v => hasAnyNonNoneUrlMarkInNode(v, rootDoc, seen));
}

function hasAnyMarkedDef(rootDoc: Record<string, unknown> | undefined): boolean {
  if (!rootDoc) return false;
  return hasAnyNonNoneUrlMarkInNode(rootDoc, rootDoc, new Set());
}

function canJsonBranchYieldMarkedUrl(
  branch: unknown,
  where: string,
  rootDoc: Record<string, unknown> | undefined,
  seen: Set<unknown>,
  inArrayItems = false,
): boolean {
  if (!branch || typeof branch !== 'object' || Array.isArray(branch)) return false;
  try {
    assertMarkedSchemaTypeSupported(
      branch as Record<string, unknown>,
      where,
      rootDoc,
      new Set(seen),
      inArrayItems,
    );
    return true;
  } catch {
    return false;
  }
}

function hasDirectAllOfUrlMark(
  members: readonly unknown[],
  rootDoc: Record<string, unknown> | undefined,
  seen = new Set<unknown>(),
): boolean {
  for (const member of members) {
    if (!member || typeof member !== 'object' || Array.isArray(member) || seen.has(member)) {
      continue;
    }
    seen.add(member);
    const rec = member as Record<string, unknown>;
    const eff = resolveLocalDefTarget(rec, rootDoc);
    const raw = rec[URL_CONTEXT_KEYWORD] ?? eff[URL_CONTEXT_KEYWORD];
    if (isUrlContextAnnotation(raw) && raw !== 'none') return true;
    if (Array.isArray(eff.allOf) && hasDirectAllOfUrlMark(eff.allOf, rootDoc, seen)) {
      return true;
    }
  }
  return false;
}

function assertMarkedSchemaTypeSupported(
  schema: Record<string, unknown>,
  where: string,
  rootDoc?: Record<string, unknown>,
  seen = new Set<unknown>(),
  inArrayItems = false,
): void {
  const effective = resolveLocalDefTarget(schema, rootDoc);
  if (seen.has(effective)) return;
  seen.add(effective);
  if (typeof effective.$ref === 'string') {
    const protocolTarget = resolveProtocolRef(normalizeSelfCatalogRef(effective.$ref));
    if (protocolTarget && !canZodSchemaYieldMarkedUrl(protocolTarget)) {
      throw new A2uiCatalogError(
        `In ${where}, '${URL_CONTEXT_KEYWORD}' cannot be placed on a non-string protocol reference.`,
      );
    }
  }
  const declaredType = effective.type;
  if (declaredType === undefined) {
    if (effective.properties !== undefined || effective.additionalProperties !== undefined) {
      throw new A2uiCatalogError(
        `In ${where}, '${URL_CONTEXT_KEYWORD}' cannot be placed on an object schema.`,
      );
    }
    if (Array.isArray(effective.allOf) && effective.allOf.length > 0) {
      for (const member of effective.allOf) {
        if (member && typeof member === 'object' && !Array.isArray(member)) {
          const effMember = resolveLocalDefTarget(member as Record<string, unknown>, rootDoc);
          if (
            effMember.type !== undefined ||
            typeof effMember.$ref === 'string' ||
            Array.isArray(effMember.allOf) ||
            Array.isArray(effMember.oneOf) ||
            Array.isArray(effMember.anyOf)
          ) {
            assertMarkedSchemaTypeSupported(effMember, where, rootDoc, seen, inArrayItems);
          } else if (
            effMember.properties !== undefined ||
            effMember.additionalProperties !== undefined
          ) {
            throw new A2uiCatalogError(
              `In ${where}, '${URL_CONTEXT_KEYWORD}' cannot be placed on an object-only allOf schema.`,
            );
          }
        }
      }
    }
    const unionBranches = Array.isArray(effective.oneOf)
      ? effective.oneOf
      : Array.isArray(effective.anyOf)
        ? effective.anyOf
        : undefined;
    if (unionBranches && unionBranches.length > 0) {
      const hasSupportedBranch = unionBranches.some(branch =>
        canJsonBranchYieldMarkedUrl(branch, where, rootDoc, seen, inArrayItems),
      );
      if (!hasSupportedBranch) {
        throw new A2uiCatalogError(
          `In ${where}, '${URL_CONTEXT_KEYWORD}' requires at least one branch that can yield a string or string array.`,
        );
      }
    }
    return;
  }
  const types = Array.isArray(declaredType) ? declaredType : [declaredType];
  const hasString = types.includes('string');
  const hasArray = types.includes('array');
  if (inArrayItems) {
    if (!hasString) {
      throw new A2uiCatalogError(
        `In ${where}, '${URL_CONTEXT_KEYWORD}' on an array schema requires string items, not ${JSON.stringify(declaredType)}.`,
      );
    }
    return;
  }
  if (!hasString && !hasArray) {
    throw new A2uiCatalogError(
      `In ${where}, '${URL_CONTEXT_KEYWORD}' cannot be placed on a schema of type ${JSON.stringify(declaredType)}.`,
    );
  }
  if (hasArray && !hasString && effective.items !== undefined) {
    if (Array.isArray(effective.items)) {
      throw new A2uiCatalogError(
        `In ${where}, '${URL_CONTEXT_KEYWORD}' cannot be placed on a tuple-form array schema.`,
      );
    }
    if (effective.items && typeof effective.items === 'object') {
      assertMarkedSchemaTypeSupported(
        effective.items as Record<string, unknown>,
        where,
        rootDoc,
        seen,
        true,
      );
    }
  }
}

/**
 * Checks every `x-a2ui-url-context` annotation in a catalog schema using a
 * closed allow-list of supported placements: its value must be a known context,
 * its declared `type` must be able to yield strings, and every non-`none` mark
 * must sit only along supported schema paths (`properties`, nested
 * `additionalProperties`, single-schema `items`, `allOf`, non-root `oneOf`/
 * `anyOf`, and local `#/$defs/`/`#/definitions/` `$ref`s without sibling schema
 * keywords).
 *
 * @param node The JSON Schema to check.
 * @param where Where the schema is, for the error message.
 * @param rootDoc Root catalog document for resolving local `#/` `$ref`s.
 * @param unsupported Whether the current placement rejects non-`none` marks.
 * @param visitedRefs Local `$ref` pointers already visited on this path.
 * @param inComponentOrThemeRoot Whether `node` is a component/theme root (or
 *   its top-level `allOf` member), where `additionalProperties`, `oneOf`, and
 *   `anyOf` are not supported for URL marks.
 * @throws {A2uiCatalogError} If an annotation has an unknown value or sits in
 *   an unsupported placement.
 */
export function assertUrlMarksSupported(
  node: unknown,
  where: string,
  rootDoc?: Record<string, unknown>,
  unsupported = false,
  visitedRefs = new Set<string>(),
  inComponentOrThemeRoot = false,
  skipEnvelopeRefs = false,
): void {
  if (Array.isArray(node)) {
    for (const item of node) {
      assertUrlMarksSupported(
        item,
        where,
        rootDoc,
        unsupported,
        visitedRefs,
        inComponentOrThemeRoot,
        skipEnvelopeRefs,
      );
    }
    return;
  }
  if (!node || typeof node !== 'object') return;
  const schema = node as Record<string, unknown>;
  if (
    (typeof schema.$dynamicRef === 'string' || typeof schema.$recursiveRef === 'string') &&
    hasAnyMarkedDef(rootDoc)
  ) {
    throw new A2uiCatalogError(
      `In ${where}, '$dynamicRef' / '$recursiveRef' is not supported in catalogs carrying '${URL_CONTEXT_KEYWORD}' marks in definitions.`,
    );
  }
  const refStr = typeof schema.$ref === 'string' ? normalizeSelfCatalogRef(schema.$ref) : undefined;
  const hasRef = refStr !== undefined;
  if (
    refStr !== undefined &&
    refStr.startsWith('#') &&
    !refStr.startsWith('#/') &&
    hasAnyMarkedDef(rootDoc)
  ) {
    throw new A2uiCatalogError(
      `In ${where}, anchor '$ref' (${JSON.stringify(schema.$ref)}) is not supported in catalogs carrying '${URL_CONTEXT_KEYWORD}' marks in definitions.`,
    );
  }
  const isNonDefsLocalRef =
    hasRef &&
    refStr.startsWith('#') &&
    !refStr.startsWith('#/$defs/') &&
    !refStr.startsWith('#/definitions/');
  if (Object.hasOwn(schema, URL_CONTEXT_KEYWORD)) {
    const value = schema[URL_CONTEXT_KEYWORD];
    if (!isUrlContextAnnotation(value)) {
      throw new A2uiCatalogError(
        `In ${where}, '${URL_CONTEXT_KEYWORD}' must be 'media', 'navigation', 'embed' or ` +
          `'none', not ${JSON.stringify(value)}.`,
      );
    }
    if ((unsupported || isNonDefsLocalRef || inComponentOrThemeRoot) && value !== 'none') {
      throw new A2uiCatalogError(
        `In ${where}, '${URL_CONTEXT_KEYWORD}' cannot be used in this unsupported placement.`,
      );
    }
    if (value !== 'none') {
      assertMarkedSchemaTypeSupported(schema, where, rootDoc);
    }
  }
  if (
    Array.isArray(schema.allOf) &&
    schema.allOf.length > 0 &&
    !inComponentOrThemeRoot &&
    hasDirectAllOfUrlMark(schema.allOf, rootDoc)
  ) {
    assertMarkedSchemaTypeSupported(schema, where, rootDoc);
  }
  if (
    refStr !== undefined &&
    refStr.startsWith('#/') &&
    !(
      skipEnvelopeRefs &&
      (refStr.startsWith('#/components/') || refStr.startsWith('#/functions/'))
    ) &&
    rootDoc &&
    !visitedRefs.has(refStr)
  ) {
    const target = resolveJsonPointer(rootDoc, refStr);
    if (target) {
      const nextVisited = new Set(visitedRefs);
      nextVisited.add(refStr);
      assertUrlMarksSupported(
        target,
        where,
        rootDoc,
        unsupported || isNonDefsLocalRef,
        nextVisited,
        inComponentOrThemeRoot,
        skipEnvelopeRefs,
      );
    }
  }
  const hasAllOf = Array.isArray(schema.allOf);
  const hasConstOrEnum =
    schema.const !== undefined || (Array.isArray(schema.enum) && schema.enum.length > 0);
  for (const [keyword, child] of Object.entries(schema)) {
    if (DATA_KEYWORDS.has(keyword) || keyword === URL_CONTEXT_KEYWORD || keyword === '$ref') {
      continue;
    }
    // Closed allow-list: only keywords whose runtime Zod conversion and binder
    // traversal actually enforce URL marks stay supported. Any keyword beside
    // `$ref` (other than metadata), or beside `const`/`enum`, is rejected
    // because those forms short-circuit before walking sibling container keys.
    const declaredType = schema.type;
    const allowsObject =
      declaredType === undefined ||
      declaredType === 'object' ||
      (Array.isArray(declaredType) && declaredType.includes('object'));
    const allowsArray =
      declaredType === undefined ||
      declaredType === 'array' ||
      (Array.isArray(declaredType) && declaredType.includes('array'));
    let keywordSupported = false;
    if (!hasRef && !hasConstOrEnum) {
      if (keyword === 'properties') {
        keywordSupported = allowsObject;
      } else if (keyword === 'additionalProperties') {
        keywordSupported =
          allowsObject &&
          !inComponentOrThemeRoot &&
          !hasAllOf &&
          typeof child === 'object' &&
          child !== null &&
          !Array.isArray(child);
      } else if (keyword === 'items') {
        keywordSupported =
          allowsArray &&
          !inComponentOrThemeRoot &&
          typeof child === 'object' &&
          child !== null &&
          !Array.isArray(child);
      } else if (keyword === 'allOf') {
        keywordSupported = Array.isArray(child);
      } else if (keyword === 'oneOf' || keyword === 'anyOf') {
        keywordSupported = !inComponentOrThemeRoot && Array.isArray(child);
      }
    } else if (REF_SIBLING_METADATA_KEYWORDS.has(keyword)) {
      continue;
    }
    const childUnsupported = unsupported || !keywordSupported;
    const childInRoot = inComponentOrThemeRoot && keyword === 'allOf';
    if (
      SCHEMA_MAP_KEYWORDS.has(keyword) &&
      child &&
      typeof child === 'object' &&
      !Array.isArray(child)
    ) {
      const checkComponentEnvelope =
        keyword === 'properties' && inComponentOrThemeRoot && where.startsWith('component ');
      for (const [propName, value] of Object.entries(child)) {
        const isEnvelopeField =
          checkComponentEnvelope &&
          (propName === 'id' || propName === 'component' || propName === '@catalogId');
        assertUrlMarksSupported(
          value,
          where,
          rootDoc,
          childUnsupported || isEnvelopeField,
          visitedRefs,
          false,
          skipEnvelopeRefs,
        );
      }
    } else {
      assertUrlMarksSupported(
        child,
        where,
        rootDoc,
        childUnsupported,
        visitedRefs,
        childInRoot,
        skipEnvelopeRefs,
      );
    }
  }
}

/**
 * Converts a JSON Schema property definition into a runtime Zod schema,
 * ignoring its `x-a2ui-url-context` annotation. See {@link convertPropertyToZod}.
 */
function convertPropertyShapeToZod(
  propSchema: Record<string, unknown>,
  rootDoc?: Record<string, unknown>,
  visitedPointers = new Set<string>(),
  defCache = new Map<string, z.ZodTypeAny>(),
): z.ZodTypeAny {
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
    if (resolvedRef) return resolvedRef;
  }

  // oneOf / anyOf inspection. When combined with sibling `properties`,
  // `additionalProperties`, `items`, or `allOf`, intersect the union with the
  // sibling schema so sibling URL marks are never dropped.
  if (
    (Array.isArray(propSchema.oneOf) && propSchema.oneOf.length > 0) ||
    (Array.isArray(propSchema.anyOf) && propSchema.anyOf.length > 0)
  ) {
    const hasOneOf = Array.isArray(propSchema.oneOf) && propSchema.oneOf.length > 0;
    const hasAnyOf = Array.isArray(propSchema.anyOf) && propSchema.anyOf.length > 0;
    const resolvedUnion = convertUnionToZod(propSchema, rootDoc, visitedPointers, defCache);
    if (resolvedUnion) {
      const hasSiblingConstraints =
        (hasOneOf && hasAnyOf) ||
        (typeof propSchema.properties === 'object' && propSchema.properties !== null) ||
        (typeof propSchema.additionalProperties === 'object' &&
          propSchema.additionalProperties !== null &&
          !Array.isArray(propSchema.additionalProperties)) ||
        (typeof propSchema.items === 'object' &&
          propSchema.items !== null &&
          !Array.isArray(propSchema.items)) ||
        (Array.isArray(propSchema.allOf) && propSchema.allOf.length > 0);
      if (hasSiblingConstraints) {
        const rest: Record<string, unknown> = {...propSchema};
        if (hasOneOf) {
          delete rest.oneOf;
        } else {
          delete rest.anyOf;
        }
        delete rest.default;
        delete rest.description;
        delete rest.not;
        delete rest[URL_CONTEXT_KEYWORD];
        const siblingZod = convertPropertyShapeToZod(
          rest,
          rootDoc,
          new Set(visitedPointers),
          defCache,
        );
        return finalizePropertyZod(
          siblingZod.and(resolvedUnion),
          propSchema,
          rootDoc,
          visitedPointers,
          defCache,
        );
      }
      return resolvedUnion;
    }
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

  // Type arrays (e.g. `["string", "null"]`, `["object", "null"]`, `["array", "null"]`)
  if (Array.isArray(propSchema.type)) {
    const typeNames = propSchema.type.filter((t): t is string => typeof t === 'string');
    if (typeNames.length > 0) {
      const rest: Record<string, unknown> = {...propSchema};
      delete rest.default;
      delete rest.description;
      delete rest.not;
      delete rest[URL_CONTEXT_KEYWORD];
      const branches = typeNames.map(t =>
        convertPropertyShapeToZod({...rest, type: t}, rootDoc, new Set(visitedPointers), defCache),
      );
      const unionZod =
        branches.length === 1
          ? branches[0]
          : z.union(branches as [z.ZodTypeAny, z.ZodTypeAny, ...z.ZodTypeAny[]]);
      return finalizePropertyZod(unionZod, propSchema, rootDoc, visitedPointers, defCache);
    }
  }

  // Arrays
  if (propSchema.type === 'array') {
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
    return finalizePropertyZod(arr, propSchema, rootDoc, visitedPointers, defCache);
  }

  // Primitives
  switch (propSchema.type) {
    case 'string': {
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
        return finalizePropertyZod(
          s.refine(v => v.trim().length > 0 && !/\s/.test(v.trim()), 'Invalid URI'),
          propSchema,
          rootDoc,
          visitedPointers,
          defCache,
        );
      }
      return finalizePropertyZod(s, propSchema, rootDoc, visitedPointers, defCache);
    }
    case 'integer':
    case 'number': {
      let n = propSchema.type === 'integer' ? z.number().int() : z.number();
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
      return finalizePropertyZod(n, propSchema, rootDoc, visitedPointers, defCache);
    }
    case 'boolean': {
      return finalizePropertyZod(z.boolean(), propSchema, rootDoc, visitedPointers, defCache);
    }
    case 'null': {
      return finalizePropertyZod(z.null(), propSchema, rootDoc, visitedPointers, defCache);
    }
    case 'object': {
      // An inline object that declares its properties is converted structurally
      // rather than collapsed to an opaque record. Without this, a child
      // reference nested inside an array item is invisible to the reference map,
      // so the component graph would look as if it had no children there.
      const props = propSchema.properties;
      const hasPatterns =
        typeof propSchema.patternProperties === 'object' && propSchema.patternProperties !== null;
      let obj: z.ZodTypeAny;
      if ((typeof props === 'object' && props !== null) || hasPatterns) {
        const required = Array.isArray(propSchema.required)
          ? new Set(propSchema.required.filter((r): r is string => typeof r === 'string'))
          : new Set<string>();
        const baseObj = z.object(
          convertPropertiesToShape(
            (props ?? {}) as Record<string, unknown>,
            required,
            false,
            rootDoc,
            visitedPointers,
            defCache,
          ),
        );
        const additionalSchema =
          typeof propSchema.additionalProperties === 'object' &&
          propSchema.additionalProperties !== null &&
          !Array.isArray(propSchema.additionalProperties)
            ? convertPropertyToZod(
                propSchema.additionalProperties as Record<string, unknown>,
                rootDoc,
                visitedPointers,
                defCache,
              )
            : undefined;
        const baseObjWithCatchall = additionalSchema ? baseObj.catchall(additionalSchema) : baseObj;
        const forbidExtra =
          propSchema.additionalProperties === false || propSchema.unevaluatedProperties === false;
        obj = closeObjectSchema(
          baseObjWithCatchall,
          [propSchema],
          forbidExtra,
          rootDoc,
          visitedPointers,
          defCache,
        );
      } else if (
        typeof propSchema.additionalProperties === 'object' &&
        propSchema.additionalProperties !== null &&
        !Array.isArray(propSchema.additionalProperties)
      ) {
        obj = z.record(
          convertPropertyToZod(
            propSchema.additionalProperties as Record<string, unknown>,
            rootDoc,
            visitedPointers,
            defCache,
          ),
        );
      } else {
        obj = z.record(z.unknown());
      }
      return finalizePropertyZod(obj, propSchema, rootDoc, visitedPointers, defCache);
    }
    default: {
      if (propSchema.type === undefined) {
        const hasObjectKeywords =
          (typeof propSchema.properties === 'object' && propSchema.properties !== null) ||
          (typeof propSchema.additionalProperties === 'object' &&
            propSchema.additionalProperties !== null &&
            !Array.isArray(propSchema.additionalProperties));
        const hasArrayKeywords =
          typeof propSchema.items === 'object' &&
          propSchema.items !== null &&
          !Array.isArray(propSchema.items);
        if (hasObjectKeywords || hasArrayKeywords) {
          const rest: Record<string, unknown> = {...propSchema};
          delete rest.default;
          delete rest.description;
          delete rest.not;
          delete rest[URL_CONTEXT_KEYWORD];
          const objectBranch = hasObjectKeywords
            ? convertPropertyShapeToZod(
                {...rest, type: 'object'},
                rootDoc,
                new Set(visitedPointers),
                defCache,
              )
            : z.record(z.unknown());
          const arrayBranch = hasArrayKeywords
            ? convertPropertyShapeToZod(
                {...rest, type: 'array'},
                rootDoc,
                new Set(visitedPointers),
                defCache,
              )
            : z.array(z.unknown());
          const inferredUnion = z.union([
            objectBranch,
            arrayBranch,
            z.string(),
            z.number(),
            z.boolean(),
            z.null(),
          ]);
          return finalizePropertyZod(inferredUnion, propSchema, rootDoc, visitedPointers, defCache);
        }
      }
      return finalizePropertyZod(z.unknown(), propSchema, rootDoc, visitedPointers, defCache);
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
 * @return True if the property belongs to the envelope rather than the component.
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
 * @return Whether the property is the inlined standard mixin.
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
 * @return Map of property names to Zod schemas representing the shape.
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
    const zodField = convertPropertyToZod(
      typeof propSchema === 'object' && propSchema !== null
        ? (propSchema as Record<string, unknown>)
        : {},
      rootDoc,
      visitedPointers ? new Set(visitedPointers) : new Set<string>(),
      defCache,
    );
    if (!requiredSet.has(propName)) {
      // A property with a `default` already accepts a missing value, and
      // `optional()` would skip the default. Leaving it unwrapped applies the
      // default on parse, as a `.default()` in a catalog defined in code does.
      shape[propName] = hoistUrlContext(
        zodField instanceof z.ZodDefault ? zodField : zodField.optional(),
      );
      continue;
    }
    if (zodField.safeParse(undefined).success) {
      // A required property must be present. A schema that accepts any value,
      // such as `{}`, also accepts a missing key, and a `default` would stand
      // in for one, so a missing key is rejected before either applies.
      const wrapped = z.preprocess((value, ctx) => {
        if (value === undefined) {
          ctx.addIssue({code: z.ZodIssueCode.custom, message: 'Required'});
        }
        return value;
      }, zodField);
      const existing = getSpecAnnotation(zodField);
      shape[propName] = hoistUrlContext(existing ? spec(wrapped, existing) : wrapped);
    } else {
      shape[propName] = hoistUrlContext(zodField);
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
 * Closes or opens a converted object schema, honoring the `patternProperties`
 * of the JSON Schema pieces it was built from.
 *
 * Without `patternProperties` this is `.strict()` or `.passthrough()`. With
 * them, a key the object doesn't declare is checked against the schema of
 * every pattern it matches, and when `forbidExtra` is set, a key that matches
 * no pattern is rejected, as `additionalProperties: false` rejects it.
 *
 * @param obj The object schema of the declared properties.
 * @param pieces The JSON Schema pieces whose `patternProperties` apply.
 * @param forbidExtra Whether keys that are neither declared nor matched are rejected.
 * @param rootDoc Optional root schema document for reference resolution.
 * @param visitedPointers Set of reference pointers currently on the resolution stack.
 * @param defCache Cache mapping reference strings to resolved Zod schemas.
 * @return The object schema, wrapped in a refinement when patterns apply.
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
  for (const piece of new Set(pieces)) {
    const raw = piece.patternProperties;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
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
  if (patterns.length === 0) {
    return forbidExtra ? obj.strict() : obj.passthrough();
  }
  const declared = new Set(Object.keys(obj.shape));
  return obj.passthrough().superRefine((value, ctx) => {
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
      if (!matched && forbidExtra) unrecognized.push(key);
    }
    if (unrecognized.length > 0) {
      ctx.addIssue({code: z.ZodIssueCode.unrecognized_keys, keys: unrecognized});
    }
  });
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
 * @return The inherited property schemas, keyed by their wire names.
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
 * @return The pieces gathered from the schema and its `allOf` hierarchy, as JSON Schema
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

  if (typeof schema.$ref === 'string') {
    const ref = normalizeSelfCatalogRef(schema.$ref);
    if (ref.includes('common_types.json') && ref.includes('ComponentCommon')) {
      mixins.push({kind: 'zod', properties: componentCommonMixinProperties(isAtLeastV10)});
    } else if (ref.startsWith('#/')) {
      if (!visitedPointers.has(ref)) {
        visitedPointers.add(ref);
        const target = resolveJsonPointer(rootDoc, ref);
        if (target) {
          local.push(...collectComponentSubSchemas(target, rootDoc, visitedPointers, isAtLeastV10));
        }
      }
    } else {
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
  }

  if (Array.isArray(schema.allOf)) {
    for (const sub of schema.allOf) {
      if (!sub || typeof sub !== 'object') continue;

      if (typeof sub.$ref === 'string') {
        const ref = normalizeSelfCatalogRef(sub.$ref);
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
 * @return Zod object schema validating component properties.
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
        shape[propName] = Object.hasOwn(shape, propName)
          ? mergePropertyZod(shape[propName], propSchema)
          : propSchema;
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
    assignMergedShape(shape, propShape);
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

/**
 * Checks whether an object schema represents a shorthand parameter map (a map
 * of parameter names to subschemas), rather than a full JSON Schema object or
 * reference combinator.
 */
export function isShorthandParameterMap(schema: unknown): boolean {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) {
    return false;
  }
  const s = schema as Record<string, unknown>;
  return (
    Object.keys(s).length > 0 &&
    s.properties === undefined &&
    typeof s.type !== 'string' &&
    !('$ref' in s) &&
    !('allOf' in s) &&
    !('oneOf' in s) &&
    !('anyOf' in s) &&
    !('not' in s) &&
    Object.values(s).every(v => v !== null && (typeof v === 'object' || typeof v === 'boolean'))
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
 * and detects unresolvable references or open combiners (`oneOf`, `anyOf`).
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
    const ref = normalizeSelfCatalogRef(schema.$ref);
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
  if ((Array.isArray(schema.anyOf) && !requiredDisjunction) || Array.isArray(schema.oneOf)) {
    result.hasUnresolvable = true;
  }

  if (
    schema.properties ||
    schema.required ||
    requiredDisjunction ||
    schema.patternProperties ||
    schema.additionalProperties !== undefined ||
    schema.unevaluatedProperties !== undefined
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
 * Converts a function argument JSON schema definition into a Zod object schema.
 *
 * Maps function argument schemas to object properties, requiring fields listed in
 * `required` and applying strictness or passthrough based on `additionalProperties`,
 * `patternProperties` and reference resolution.
 *
 * @param rawSchema Raw function arguments schema.
 * @param rootDoc Optional root schema document for reference resolution.
 * @param defCache Cache mapping reference strings to resolved Zod schemas.
 * @return Zod object schema validating function arguments, wrapped in a
 *     refinement when `patternProperties` apply.
 */
export function convertFunctionArgsJsonSchemaToZod(
  rawSchema: Record<string, unknown>,
  rootDoc?: Record<string, unknown>,
  defCache = new Map<string, z.ZodTypeAny>(),
): z.ZodTypeAny {
  const collected = collectArgSubSchemas(rawSchema, rootDoc);
  const requiredSet = new Set<string>();
  for (const s of collected.schemas) {
    if (Array.isArray(s.required)) {
      for (const r of s.required) {
        if (typeof r === 'string') {
          requiredSet.add(r);
        }
      }
    }
  }

  const shape: Record<string, z.ZodTypeAny> = {};
  for (const s of collected.schemas) {
    if (s.properties && typeof s.properties === 'object' && !Array.isArray(s.properties)) {
      const propShape = convertPropertiesToShape(
        s.properties as Record<string, unknown>,
        requiredSet,
        false,
        rootDoc,
        undefined,
        defCache,
      );
      Object.assign(shape, propShape);
    }
  }

  const obj = z.object(shape);
  const allowExtra =
    collected.hasUnresolvable ||
    collected.schemas.some(isExplicitlyOpen) ||
    isExplicitlyOpen(rawSchema);
  const allSchemas = [rawSchema, ...collected.schemas.filter(s => s !== rawSchema)];
  let closed: z.ZodTypeAny = closeObjectSchema(
    obj,
    allSchemas,
    !allowExtra,
    rootDoc,
    undefined,
    defCache,
  );
  for (const s of allSchemas) {
    const groups = extractRequiredDisjunction(s.anyOf);
    if (groups) {
      const label = groups.map(g => g.map(k => `'${k}'`).join('+')).join(', ');
      closed = closed.refine(
        (args: unknown) =>
          isPlainObject(args) && groups.some(group => group.every(key => args[key] !== undefined)),
        {message: `At least one of ${label} must be provided.`},
      );
    }
  }
  return closed;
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
 * @return The declared property names; empty when the schema declares none.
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
 * @return Array of parsed FunctionApi objects.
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
 * @return Set of unescaped allowed names, or undefined if `oneOf` is not an array.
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
 * @return Array of parsed ComponentApi objects with validation schemas and hierarchy constraints.
 * @throws {A2uiCatalogError} If a component or property identifier fails UAX #31 validation in
 *     v1.0+. The `@`-prefixed envelope mixin keys are exempt.
 */
function parseCatalogComponents(
  componentsMap: Record<string, unknown>,
  catalogSchema: Record<string, unknown>,
  atLeastV10: boolean,
  permittedNames?: Set<string>,
): ComponentApi[] {
  const components: ComponentApi[] = [];
  const defCache = new Map<string, z.ZodTypeAny>();

  const hasTopLevelTheme =
    (catalogSchema.theme ?? catalogSchema.themeSchema ?? catalogSchema.styles) != null;
  const defsMap = catalogSchema['$defs'];
  if (defsMap && typeof defsMap === 'object' && !Array.isArray(defsMap)) {
    for (const [defName, defSchema] of Object.entries(defsMap)) {
      const isEnvelopeUnion = defName === 'anyComponent' || defName === 'anyFunction';
      const isUnsupportedDef =
        isEnvelopeUnion || (defName === 'theme' && (atLeastV10 || hasTopLevelTheme));
      assertUrlMarksSupported(
        defSchema,
        `catalog $defs.${defName}`,
        catalogSchema,
        isUnsupportedDef,
        new Set(),
        false,
        isEnvelopeUnion,
      );
    }
  }
  const definitionsMap = catalogSchema['definitions'];
  if (definitionsMap && typeof definitionsMap === 'object' && !Array.isArray(definitionsMap)) {
    for (const [defName, defSchema] of Object.entries(definitionsMap)) {
      const isEnvelopeUnion = defName === 'anyComponent' || defName === 'anyFunction';
      // `parseThemeSchema` only reads `$defs.theme`, never Draft-07 `definitions.theme`.
      const isUnsupportedDef = isEnvelopeUnion || defName === 'theme';
      assertUrlMarksSupported(
        defSchema,
        `catalog definitions.${defName}`,
        catalogSchema,
        isUnsupportedDef,
        new Set(),
        false,
        isEnvelopeUnion,
      );
    }
  }
  const rawFunctions = catalogSchema['functions'];
  if (Array.isArray(rawFunctions)) {
    assertUrlMarksSupported(rawFunctions, 'catalog functions', catalogSchema, true);
  } else if (rawFunctions && typeof rawFunctions === 'object') {
    for (const [fnName, fnSchema] of Object.entries(rawFunctions)) {
      assertUrlMarksSupported(fnSchema, `catalog function '${fnName}'`, catalogSchema, true);
    }
  }
  for (const [name, rawCompSchema] of Object.entries(componentsMap)) {
    const rawComp = (rawCompSchema as Record<string, unknown>) || {};
    assertUrlMarksSupported(rawComp, `component '${name}'`, catalogSchema, false, new Set(), true);
    if (atLeastV10) {
      assertUax31Identifier(name, `component identifier: '${name}'`);
      const props = rawComp.properties;
      if (props && typeof props === 'object') {
        for (const propName of Object.keys(props as Record<string, unknown>)) {
          // A flattened validation schema declares the envelope mixins as
          // properties under their wire names, which are not UAX #31
          // identifiers.
          if (AT_COMPONENT_MIXIN_KEYS.has(propName)) continue;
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
 * @return Compiled Zod object schema for theme tokens, or undefined if not declared.
 */
const THEME_SCHEMA_KEYWORDS = new Set([
  '$ref',
  '$dynamicRef',
  '$recursiveRef',
  'type',
  'properties',
  'additionalProperties',
  'unevaluatedProperties',
  'patternProperties',
  'allOf',
  'oneOf',
  'anyOf',
  'not',
  'if',
  'then',
  'else',
  'items',
  'prefixItems',
  'required',
  URL_CONTEXT_KEYWORD,
]);

/**
 * Normalizes a raw pre-v1.0 theme schema (either a JSON Schema object or a
 * bare property map like `styles`) into a JSON Schema object for validation.
 */
export function normalizeRawThemeJsonSchema(
  rawTheme: Record<string, unknown>,
): Record<string, unknown> {
  const hasSchemaKeyword = Object.keys(rawTheme).some(k => THEME_SCHEMA_KEYWORDS.has(k));
  return hasSchemaKeyword ? rawTheme : {type: 'object', properties: rawTheme};
}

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
    const normalizedThemeSchema = normalizeRawThemeJsonSchema(rawTheme as Record<string, unknown>);
    assertUrlMarksSupported(
      normalizedThemeSchema,
      'catalog theme',
      catalogSchema,
      false,
      new Set(),
      true,
    );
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
 * @return Whether the reference is allowed.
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
 * @return Parsed catalog fields ready to construct a `Catalog` instance.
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

  if (atLeastV10 && catalogSchema.metadata !== undefined) {
    try {
      validateMetadata(catalogSchema.metadata);
    } catch (err) {
      throw new A2uiCatalogError(err instanceof Error ? err.message : String(err));
    }
  }

  const themeSchema = atLeastV10 ? undefined : parseThemeSchema(catalogSchema, defs);

  // Reject invalid or stray URL context annotations outside the walked catalog
  // sections (document root, unknown top-level sections, or v1.0+ theme keys).
  if (Object.hasOwn(catalogSchema, URL_CONTEXT_KEYWORD)) {
    assertUrlMarksSupported(
      {[URL_CONTEXT_KEYWORD]: catalogSchema[URL_CONTEXT_KEYWORD]},
      'catalog root',
      catalogSchema,
      true,
    );
  }
  const consumedThemeKey = atLeastV10
    ? undefined
    : catalogSchema.theme != null
      ? 'theme'
      : catalogSchema.themeSchema != null
        ? 'themeSchema'
        : catalogSchema.styles != null
          ? 'styles'
          : undefined;
  const walkedTopLevel = new Set([
    'components',
    'functions',
    '$defs',
    'definitions',
    ...(consumedThemeKey ? [consumedThemeKey] : []),
  ]);
  for (const [key, value] of Object.entries(catalogSchema)) {
    if (walkedTopLevel.has(key) || key === URL_CONTEXT_KEYWORD) continue;
    assertUrlMarksSupported(value, `catalog.${key}`, catalogSchema, true);
  }

  // The copy is frozen: the entries' definitions and the document fields
  // refer into it.
  deepFreeze(catalogSchema);

  return {
    id: catalogId,
    protocolVersion: resolvedVersion,
    components,
    functions,
    themeSchema,
    ...readDocumentFields(catalogSchema, components, functions, atLeastV10),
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
  atLeastV10: boolean,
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
        if (
          (name === 'anyComponent' && anyComponent) ||
          (name === 'anyFunction' && anyFunction) ||
          (atLeastV10 && name === 'theme')
        ) {
          continue;
        }
        defs[name] = def;
      }
      fields.defs = Object.freeze(defs);
    } else if (
      (!DOCUMENT_STRUCTURE_FIELDS.has(key) || (key === 'components' && !isPlainObject(value))) &&
      !(atLeastV10 && (THEME_DOCUMENT_KEYS as readonly string[]).includes(key))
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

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
import type {PostProcessCallback} from 'zod-to-json-schema';

import {A2uiCatalogError} from '../errors.js';

/** The catalog JSON Schema keyword that marks a property as a URL. */
export const URL_CONTEXT_KEYWORD = 'x-a2ui-url-context';

const URL_CONTEXT_PRECEDENCE = new Map<string, number>([
  ['none', 0],
  ['media', 1],
  ['navigation', 2],
  ['embed', 3],
]);

/**
 * Combines two `x-a2ui-url-context` values using the spec's tie-breaking
 * precedence (`embed > navigation > media > none`). Unknown values outrank
 * known ones so invalid annotations are preserved for load-time rejection
 * rather than silently masked.
 */
export function mergeUrlContext(a: string | undefined, b: string | undefined): string | undefined {
  if (a === undefined) return b;
  if (b === undefined) return a;
  const rankA = URL_CONTEXT_PRECEDENCE.get(a) ?? 4;
  const rankB = URL_CONTEXT_PRECEDENCE.get(b) ?? 4;
  return rankB > rankA ? b : a;
}

/**
 * A JSON Schema object, as written in a catalog document.
 */
export type JsonSchemaObject = Readonly<Record<string, unknown>>;

/**
 * A mixin that a component's definition composes with `allOf`: the name of a
 * common type (`'ComponentCommon'`, `'Checkable'`), referenced in the
 * catalog's common types document, or a model named with {@link specDef},
 * which the catalog document declares under `$defs`.
 */
export type SpecMixin = string | z.ZodTypeAny;

/**
 * What a catalog document writes about a Zod schema that the schema itself
 * does not express. `Catalog.toJson` reads it when it computes the document
 * of a catalog defined in code; it never changes validation.
 */
export interface SpecAnnotation {
  /**
   * Schemas that follow the schema's own in an `allOf`, such as an
   * `if`/`then` format rule.
   */
  readonly allOf?: readonly JsonSchemaObject[];
  /**
   * Keywords the document writes beside the ones derived from the schema,
   * such as `format`, or an object's `anyOf` of `required` lists.
   */
  readonly keywords?: JsonSchemaObject;
  /**
   * The keyword that closes an object schema. By default a strict object is
   * closed with `additionalProperties`, and any other object is left open.
   * The value is `true` for a passthrough object and `false` otherwise.
   */
  readonly closure?: 'additionalProperties' | 'unevaluatedProperties' | 'none';
  /**
   * The order of an object's `required` list, when it is not the order of
   * the object's properties.
   */
  readonly required?: readonly string[];
  /**
   * The mixins a component's definition composes with `allOf`, in order.
   * Set on a component's schema, it marks the component as one whose
   * definition `Catalog.toJson` computes in the layout of the catalog's
   * protocol version; the schema's own properties are those no mixin
   * declares.
   */
  readonly mixins?: readonly SpecMixin[];
  /** The name under which a catalog document declares the model in `$defs`. */
  readonly defName?: string;
  /** The canonical model declared in `$defs` by {@link specDef}. */
  readonly defModel?: z.ZodTypeAny;
}

const annotations = new WeakMap<object, SpecAnnotation>();
const rawDescribeMethods = new WeakMap<object, (description: string) => z.ZodTypeAny>();

function cloneSchema<T extends z.ZodTypeAny>(
  schema: T,
  description: string | undefined = schema.description,
): T {
  const describeFn =
    rawDescribeMethods.get(schema) ?? z.ZodType?.prototype?.describe ?? schema.describe;
  return describeFn.call(schema, description as string) as T;
}

function cloneWithDefAnnotation<T extends z.ZodTypeAny>(
  schema: T,
  nextAnnotation: SpecAnnotation,
  description: string | undefined = schema.description,
): T {
  const copy = cloneSchema(schema, description);
  rawDescribeMethods.set(copy, z.ZodType?.prototype?.describe ?? copy.describe);
  annotations.set(copy, nextAnnotation);
  if (copy._def && typeof copy._def === 'object') {
    annotations.set(copy._def, nextAnnotation);
  }
  copy.describe = (nextDescription: string) =>
    cloneWithDefAnnotation(copy, annotations.get(copy) ?? nextAnnotation, nextDescription);
  return copy;
}

/**
 * Rejects an `x-a2ui-url-context` that is not a string. Such a value can't
 * name a context, and every serializer would otherwise write a different
 * result for it (or no mark at all), leaving a URL property unmarked.
 */
function assertUrlContextIsString(keywords: JsonSchemaObject | undefined): void {
  if (!keywords || !Object.hasOwn(keywords, URL_CONTEXT_KEYWORD)) return;
  const value = keywords[URL_CONTEXT_KEYWORD];
  if (typeof value !== 'string') {
    throw new A2uiCatalogError(
      `'${URL_CONTEXT_KEYWORD}' must be a string, got ${value === null ? 'null' : typeof value}.`,
    );
  }
}

export function mergeSpecKeywords(
  prev: JsonSchemaObject | undefined,
  next: JsonSchemaObject | undefined,
): JsonSchemaObject | undefined {
  if (!prev && !next) return undefined;
  const combined: Record<string, unknown> = {...prev, ...next};
  const prevRaw = prev?.[URL_CONTEXT_KEYWORD];
  const nextRaw = next?.[URL_CONTEXT_KEYWORD];
  if (prevRaw !== undefined && typeof prevRaw !== 'string') {
    combined[URL_CONTEXT_KEYWORD] = prevRaw;
  } else if (nextRaw !== undefined && typeof nextRaw !== 'string') {
    combined[URL_CONTEXT_KEYWORD] = nextRaw;
  } else {
    const mergedCtx = mergeUrlContext(prevRaw, nextRaw);
    if (mergedCtx !== undefined) {
      combined[URL_CONTEXT_KEYWORD] = mergedCtx;
    }
  }
  return combined;
}

function resolveLayeredKeywords(
  schema: z.ZodTypeAny,
  prev: SpecAnnotation | undefined,
  incomingKeywords: JsonSchemaObject | undefined,
): JsonSchemaObject | undefined {
  assertUrlContextIsString(incomingKeywords);
  const inheritedUrlCtx =
    incomingKeywords !== undefined ? readSpecUrlContext(schema._def, false, true) : undefined;
  const baseKeywords =
    inheritedUrlCtx !== undefined
      ? mergeSpecKeywords(prev?.keywords, {[URL_CONTEXT_KEYWORD]: inheritedUrlCtx})
      : prev?.keywords;
  return mergeSpecKeywords(baseKeywords, incomingKeywords);
}

/**
 * Returns a copy of a Zod schema that carries what a catalog document writes
 * about it beyond the schema itself.
 *
 * The copy validates exactly as `schema` does and has its type, so it can be
 * used wherever `schema` is. Annotating a copy keeps a shared schema, such as
 * a common type, free of the annotations of one of its uses.
 *
 * When layered over an existing annotation or wrapper, `keywords` objects
 * merge key-by-key, with `x-a2ui-url-context` resolved by precedence
 * (`embed > navigation > media > none`, preserving unknown values for
 * load-time rejection).
 *
 * Note: calling `.describe()` on a `spec()`-annotated schema returns a plain
 * unannotated copy (stripping `mixins` as well as `keywords`, including
 * `x-a2ui-url-context`). Always call `.describe()` before `spec()`, or use
 * {@link specDef} when annotations must survive `.describe()`.
 *
 * @param schema The schema to annotate.
 * @param annotation What the document writes about it.
 * @return An annotated copy of `schema`.
 * @throws {A2uiCatalogError} If `annotation.keywords` has an
 *     `x-a2ui-url-context` that is not a string.
 */
export function spec<T extends z.ZodTypeAny>(schema: T, annotation: SpecAnnotation): T {
  const prev = annotations.get(schema);
  const keywords = resolveLayeredKeywords(schema, prev, annotation.keywords);
  const copy = cloneSchema(schema, schema.description);
  const merged: SpecAnnotation = {
    ...prev,
    ...annotation,
    ...(keywords ? {keywords} : {}),
  };
  annotations.set(copy, merged);
  if (copy._def && typeof copy._def === 'object') {
    annotations.set(copy._def, merged);
  }
  return copy;
}

/**
 * Returns a copy of a Zod model that a catalog document declares under
 * `$defs` as `name`, such as the `CatalogComponentCommon` mixin of the v0.9
 * basic catalog or its `theme`. Layered `keywords` objects merge key-by-key,
 * with `x-a2ui-url-context` resolved by precedence (`embed > navigation >
 * media > none`, preserving invalid values).
 *
 * @param name The definition's name.
 * @param schema The definition's model.
 * @param annotation Anything else the document writes about the model.
 * @return An annotated copy of `schema`.
 * @throws {A2uiCatalogError} If `annotation.keywords` has an
 *     `x-a2ui-url-context` that is not a string.
 */
export function specDef<T extends z.ZodTypeAny>(
  name: string,
  schema: T,
  annotation: Omit<SpecAnnotation, 'defName' | 'defModel' | 'mixins'> = {},
): T {
  const prev = annotations.get(schema);
  const keywords = resolveLayeredKeywords(schema, prev, annotation.keywords);
  const copy = cloneWithDefAnnotation(schema, {
    ...prev,
    ...annotation,
    ...(keywords ? {keywords} : {}),
    defName: name,
  });
  const finalAnnotation: SpecAnnotation = {
    ...annotations.get(copy),
    defName: name,
    defModel: copy,
  };
  annotations.set(copy, finalAnnotation);
  if (copy._def && typeof copy._def === 'object') {
    annotations.set(copy._def, finalAnnotation);
  }
  return copy;
}

/**
 * Returns the annotation of a Zod schema itself, if any.
 *
 * @param schema A Zod schema.
 */
export function getSpecAnnotation(schema: unknown): SpecAnnotation | undefined {
  return typeof schema === 'object' && schema !== null ? annotations.get(schema) : undefined;
}

const WRAPPER_CHILD_KEY = new Map<string, 'innerType' | 'schema' | 'type'>([
  ['ZodOptional', 'innerType'],
  ['ZodDefault', 'innerType'],
  ['ZodReadonly', 'innerType'],
  ['ZodCatch', 'innerType'],
  ['ZodEffects', 'schema'],
  ['ZodBranded', 'type'],
]);

function unwrapChildDef(
  def: Record<string, unknown>,
  unwrapNullable: boolean,
): unknown | undefined {
  const typeName = typeof def.typeName === 'string' ? def.typeName : undefined;
  if (!typeName) return undefined;
  const key =
    unwrapNullable && typeName === 'ZodNullable' ? 'innerType' : WRAPPER_CHILD_KEY.get(typeName);
  const child = key ? (def[key] as {_def?: unknown} | undefined) : undefined;
  return child?._def;
}

/**
 * Reads `x-a2ui-url-context` from a Zod `_def` (or schema), optionally
 * unwrapping `ZodNullable`/`ZodUnion` wrappers that `zod-to-json-schema`
 * collapses without invoking `postProcess` on inner nodes.
 */
export function readSpecUrlContext(
  def: unknown,
  unwrapCollapsedUnions = true,
  unwrapNullable = unwrapCollapsedUnions,
): string | undefined {
  if (!def || typeof def !== 'object') return undefined;
  const rawKw = getSpecAnnotation(def)?.keywords?.[URL_CONTEXT_KEYWORD];
  let best = typeof rawKw === 'string' ? rawKw : undefined;
  const rec = def as Record<string, unknown>;
  const childDef = unwrapChildDef(rec, unwrapNullable);
  if (childDef) {
    return mergeUrlContext(
      best,
      readSpecUrlContext(childDef, unwrapCollapsedUnions, unwrapNullable),
    );
  }
  if (unwrapCollapsedUnions && rec.typeName === 'ZodUnion' && Array.isArray(rec.options)) {
    for (const option of rec.options as ReadonlyArray<{_def?: unknown}>) {
      best = mergeUrlContext(best, readSpecUrlContext(option?._def, true, true));
    }
  } else if (unwrapCollapsedUnions && rec.typeName === 'ZodIntersection') {
    best = mergeUrlContext(
      best,
      readSpecUrlContext((rec.left as {_def?: unknown} | undefined)?._def, true, true),
    );
    best = mergeUrlContext(
      best,
      readSpecUrlContext((rec.right as {_def?: unknown} | undefined)?._def, true, true),
    );
  }
  return best;
}

function ownUrlContext(def: unknown): string | undefined {
  const raw = getSpecAnnotation(def)?.keywords?.[URL_CONTEXT_KEYWORD];
  return typeof raw === 'string' ? raw : undefined;
}

function isOptionalAnyOf(schemaObj: Record<string, unknown>, def: unknown): boolean {
  if ((def as {typeName?: unknown}).typeName !== 'ZodOptional') return false;
  const anyOf = schemaObj.anyOf;
  if (!Array.isArray(anyOf) || anyOf.length !== 2) return false;
  const first: unknown = anyOf[0];
  if (typeof first !== 'object' || first === null) return false;
  const keys = Object.keys(first);
  const not: unknown = (first as Record<string, unknown>).not;
  return (
    keys.length === 1 &&
    keys[0] === 'not' &&
    typeof not === 'object' &&
    not !== null &&
    Object.keys(not).length === 0
  );
}

function findInnerRef(def: unknown): string | undefined {
  const visited = new Set<object>();
  let current: unknown = def;
  while (current && typeof current === 'object') {
    if (visited.has(current)) return undefined;
    visited.add(current);
    const d = current as {
      typeName?: string;
      description?: unknown;
      innerType?: {_def?: unknown};
      schema?: {_def?: unknown};
    };
    if (
      typeof d.description === 'string' &&
      d.description.startsWith('REF:') &&
      !hasDescendantWithSameRef(current, d.description)
    ) {
      const content = d.description.substring(4);
      const pipeIndex = content.indexOf('|');
      return pipeIndex === -1 ? content : content.substring(0, pipeIndex);
    }
    if (
      d.typeName === 'ZodOptional' ||
      d.typeName === 'ZodDefault' ||
      d.typeName === 'ZodReadonly' ||
      d.typeName === 'ZodCatch'
    ) {
      current = d.innerType?._def;
    } else if (d.typeName === 'ZodEffects') {
      current = d.schema?._def;
    } else {
      return undefined;
    }
  }
  return undefined;
}

function hasDescendantWithSameRef(
  def: unknown,
  targetDesc: string,
  seen = new Set<object>(),
): boolean {
  if (!def || typeof def !== 'object' || seen.has(def)) return false;
  seen.add(def);
  const d = def as Record<string, unknown>;
  const checkChild = (child: unknown): boolean => {
    const childDef = (child as {_def?: unknown} | undefined)?._def;
    if (!childDef || typeof childDef !== 'object') return false;
    if ((childDef as {description?: unknown}).description === targetDesc) return true;
    return hasDescendantWithSameRef(childDef, targetDesc, seen);
  };
  if (
    d.typeName === 'ZodOptional' ||
    d.typeName === 'ZodNullable' ||
    d.typeName === 'ZodDefault' ||
    d.typeName === 'ZodReadonly' ||
    d.typeName === 'ZodCatch'
  ) {
    return checkChild(d.innerType);
  }
  if (d.typeName === 'ZodEffects') return checkChild(d.schema);
  if (d.typeName === 'ZodBranded') return checkChild(d.type);
  if (d.typeName === 'ZodUnion' && Array.isArray(d.options)) {
    return (d.options as unknown[]).some(checkChild);
  }
  if (d.typeName === 'ZodIntersection') {
    return checkChild(d.left) || checkChild(d.right);
  }
  return false;
}

/**
 * `zod-to-json-schema` `postProcess` callback that writes `x-a2ui-url-context`
 * from `spec()` / `specDef()` annotations onto the serialized JSON Schema node,
 * and preserves an inner `REF:` pointer when a wrapper (such as `.optional()`)
 * carries a plain prose `.describe(...)`.
 */
export const specUrlContextPostProcess: PostProcessCallback = (jsonSchema, def) => {
  if (jsonSchema && def) {
    const schemaObj = jsonSchema as Record<string, unknown>;
    const isCollapsed =
      !('anyOf' in schemaObj) && !('oneOf' in schemaObj) && !('allOf' in schemaObj);
    const existing =
      typeof schemaObj[URL_CONTEXT_KEYWORD] === 'string'
        ? (schemaObj[URL_CONTEXT_KEYWORD] as string)
        : undefined;
    // Outside an object's properties, an optional schema is written as
    // `anyOf: [{not: {}}, inner]`. The inner node already carries its mark, so
    // only a mark set on the optional schema itself belongs on the `anyOf`.
    const defTypeName = (def as {typeName?: unknown}).typeName;
    // Zod v3 `.or()` and `.and()` copy the left branch's `description` (including
    // `REF:...`) onto the outer combinator (and any wrapper like `.optional()`
    // around it). When a descendant branch already carries that exact `REF:`
    // description and the serialized node is an `anyOf`/`allOf` combinator,
    // strip the copied description so `rewriteRefMarkers` rewrites only the
    // branch instead of collapsing the whole combinator to a bare `$ref`.
    const outerDesc = schemaObj.description;
    if (
      ('anyOf' in schemaObj || 'allOf' in schemaObj) &&
      typeof outerDesc === 'string' &&
      outerDesc.startsWith('REF:') &&
      hasDescendantWithSameRef(def, outerDesc)
    ) {
      delete schemaObj.description;
    }
    const isRefFlattenedCombinator =
      (defTypeName === 'ZodUnion' || defTypeName === 'ZodIntersection') &&
      typeof schemaObj.description === 'string' &&
      schemaObj.description.startsWith('REF:');
    const own = isOptionalAnyOf(schemaObj, def)
      ? ownUrlContext(def)
      : readSpecUrlContext(
          def,
          isCollapsed || isRefFlattenedCombinator,
          isCollapsed || isRefFlattenedCombinator,
        );
    const merged = mergeUrlContext(existing, own);
    if (merged !== undefined) {
      schemaObj[URL_CONTEXT_KEYWORD] = merged;
    }
    const desc = schemaObj.description;
    if (
      typeof desc === 'string' &&
      !desc.startsWith('REF:') &&
      !isOptionalAnyOf(schemaObj, def) &&
      (def as {typeName?: unknown}).typeName !== 'ZodNullable'
    ) {
      const innerRef = findInnerRef(def);
      if (innerRef !== undefined) {
        schemaObj.description = `REF:${innerRef}|${desc}`;
      }
    }
  }
  return jsonSchema;
};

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

/**
 * Returns a copy of a Zod schema that carries what a catalog document writes
 * about it beyond the schema itself.
 *
 * The copy validates exactly as `schema` does and has its type, so it can be
 * used wherever `schema` is. Annotating a copy keeps a shared schema, such as
 * a common type, free of the annotations of one of its uses.
 *
 * When layered over an existing annotation or wrapper, `x-a2ui-url-context`
 * merges by precedence (`embed > navigation > media > none`, preserving unknown
 * values for load-time rejection).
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
  assertUrlContextIsString(annotation.keywords);
  const prev = annotations.get(schema);
  const copy = cloneSchema(schema, schema.description);
  const inheritedUrlCtx =
    annotation.keywords !== undefined ? readSpecUrlContext(schema._def, false, true) : undefined;
  const baseKeywords =
    inheritedUrlCtx !== undefined
      ? mergeSpecKeywords(prev?.keywords, {[URL_CONTEXT_KEYWORD]: inheritedUrlCtx})
      : prev?.keywords;
  const keywords = mergeSpecKeywords(baseKeywords, annotation.keywords);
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
 * basic catalog or its `theme`. Layered `x-a2ui-url-context` values merge by
 * precedence (`embed > navigation > media > none`, preserving invalid values).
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
  assertUrlContextIsString(annotation.keywords);
  const prev = annotations.get(schema);
  const inheritedUrlCtx =
    annotation.keywords !== undefined ? readSpecUrlContext(schema._def, false, true) : undefined;
  const baseKeywords =
    inheritedUrlCtx !== undefined
      ? mergeSpecKeywords(prev?.keywords, {[URL_CONTEXT_KEYWORD]: inheritedUrlCtx})
      : prev?.keywords;
  const keywords = mergeSpecKeywords(baseKeywords, annotation.keywords);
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

/**
 * `zod-to-json-schema` `postProcess` callback that writes `x-a2ui-url-context`
 * from `spec()` / `specDef()` annotations onto the serialized JSON Schema node.
 */
export const specUrlContextPostProcess: PostProcessCallback = (jsonSchema, def) => {
  if (jsonSchema && def) {
    const schemaObj = jsonSchema as Record<string, unknown>;
    const isCollapsed = !('anyOf' in schemaObj) && !('oneOf' in schemaObj);
    const existing =
      typeof schemaObj[URL_CONTEXT_KEYWORD] === 'string'
        ? (schemaObj[URL_CONTEXT_KEYWORD] as string)
        : undefined;
    // Outside an object's properties, an optional schema is written as
    // `anyOf: [{not: {}}, inner]`. The inner node already carries its mark, so
    // only a mark set on the optional schema itself belongs on the `anyOf`.
    const own = isOptionalAnyOf(schemaObj, def)
      ? ownUrlContext(def)
      : readSpecUrlContext(def, isCollapsed);
    const merged = mergeUrlContext(existing, own);
    if (merged !== undefined) {
      schemaObj[URL_CONTEXT_KEYWORD] = merged;
    }
  }
  return jsonSchema;
};

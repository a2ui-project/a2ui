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

function mergeSpecKeywords(
  prev: JsonSchemaObject | undefined,
  next: JsonSchemaObject | undefined,
): JsonSchemaObject | undefined {
  if (!prev && !next) return undefined;
  const combined: Record<string, unknown> = {...prev, ...next};
  const prevCtx =
    typeof prev?.[URL_CONTEXT_KEYWORD] === 'string' ? prev[URL_CONTEXT_KEYWORD] : undefined;
  const nextCtx =
    typeof next?.[URL_CONTEXT_KEYWORD] === 'string' ? next[URL_CONTEXT_KEYWORD] : undefined;
  const mergedCtx = mergeUrlContext(prevCtx, nextCtx);
  if (mergedCtx !== undefined) {
    combined[URL_CONTEXT_KEYWORD] = mergedCtx;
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
 * Note: calling `.describe()` on a `spec()`-annotated schema returns a plain
 * unannotated copy (stripping `mixins` as well as `keywords`, including
 * `x-a2ui-url-context`). Always call `.describe()` before `spec()`, or use
 * {@link specDef} when annotations must survive `.describe()`.
 *
 * @param schema The schema to annotate.
 * @param annotation What the document writes about it.
 * @return An annotated copy of `schema`.
 */
export function spec<T extends z.ZodTypeAny>(schema: T, annotation: SpecAnnotation): T {
  const prev = annotations.get(schema);
  const copy = cloneSchema(schema, schema.description);
  const keywords = mergeSpecKeywords(prev?.keywords, annotation.keywords);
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
 * basic catalog or its `theme`.
 *
 * @param name The definition's name.
 * @param schema The definition's model.
 * @param annotation Anything else the document writes about the model.
 * @return An annotated copy of `schema`.
 */
export function specDef<T extends z.ZodTypeAny>(
  name: string,
  schema: T,
  annotation: Omit<SpecAnnotation, 'defName' | 'defModel' | 'mixins'> = {},
): T {
  const prev = annotations.get(schema);
  const keywords = mergeSpecKeywords(prev?.keywords, annotation.keywords);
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

/**
 * Reads `x-a2ui-url-context` from a Zod `_def` (or schema), optionally
 * unwrapping `ZodNullable`/`ZodUnion` wrappers that `zod-to-json-schema`
 * collapses without invoking `postProcess` on inner nodes.
 */
export function readSpecUrlContext(def: unknown, unwrapCollapsedUnions = true): string | undefined {
  if (!def || typeof def !== 'object') return undefined;
  const rawKw = getSpecAnnotation(def)?.keywords?.[URL_CONTEXT_KEYWORD];
  let best = typeof rawKw === 'string' ? rawKw : undefined;
  const typed = def as {
    typeName?: string;
    innerType?: {_def?: unknown};
    schema?: {_def?: unknown};
    type?: {_def?: unknown};
    options?: ReadonlyArray<{_def?: unknown}>;
  };
  if (
    (typed.typeName === 'ZodOptional' ||
      typed.typeName === 'ZodDefault' ||
      typed.typeName === 'ZodReadonly' ||
      typed.typeName === 'ZodCatch' ||
      (unwrapCollapsedUnions && typed.typeName === 'ZodNullable')) &&
    typed.innerType?._def
  ) {
    best = mergeUrlContext(best, readSpecUrlContext(typed.innerType._def, unwrapCollapsedUnions));
  } else if (typed.typeName === 'ZodEffects' && typed.schema?._def) {
    best = mergeUrlContext(best, readSpecUrlContext(typed.schema._def, unwrapCollapsedUnions));
  } else if (typed.typeName === 'ZodBranded' && typed.type?._def) {
    best = mergeUrlContext(best, readSpecUrlContext(typed.type._def, unwrapCollapsedUnions));
  } else if (
    unwrapCollapsedUnions &&
    typed.typeName === 'ZodUnion' &&
    Array.isArray(typed.options)
  ) {
    for (const option of typed.options) {
      best = mergeUrlContext(best, readSpecUrlContext(option?._def, true));
    }
  }
  return best;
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
    const merged = mergeUrlContext(existing, readSpecUrlContext(def, isCollapsed));
    if (merged !== undefined) {
      schemaObj[URL_CONTEXT_KEYWORD] = merged;
    }
  }
  return jsonSchema;
};

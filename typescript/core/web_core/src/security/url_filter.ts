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

/**
 * @fileoverview Orthogonal URL filter tree scraped from Zod schemas.
 *
 * Unlike `GenericBinder`'s `BehaviorNode` (which picks one mutually exclusive
 * reactive binding strategy per property), a `UrlFilterNode` allows scalar,
 * array, and object URL rules to coexist on the same node. Unions,
 * intersections, pipelines, catchalls, and recursive `$ref`s therefore compose
 * without tag collisions or double-wrapping.
 *
 * Package-internal to `@a2ui/web_core`.
 */

import {z} from 'zod';

import {getSpecAnnotation, URL_CONTEXT_KEYWORD} from '../catalog/spec_annotations.js';
import {isUrlContextAnnotation, stepZodWrapper, strictestUrlContext} from './url_schema.js';
import type {UrlContext, UrlContextAnnotation} from './url_security_policy.js';

/**
 * Orthogonal URL filtering rules for values conforming to a schema.
 *
 * A node with `lazy` set is a pure cycle-breaking placeholder whose resolved
 * rules come from invoking `lazy()`. All other nodes carry any combination of
 * `scalar`, `arrayElement`, and `object` rules.
 */
export interface UrlFilterNode {
  /** URL context for string values at this node. */
  readonly scalar?: UrlContextAnnotation;
  /** Filter applied to each element when the runtime value is an array. */
  readonly arrayElement?: UrlFilterNode;
  /** Filter applied to properties when the runtime value is a plain object. */
  readonly object?: {
    readonly shape: Readonly<Record<string, UrlFilterNode>>;
    readonly catchall?: UrlFilterNode;
  };
  /** Cycle-breaking resolver for recursive `ZodLazy` schemas. */
  readonly lazy?: (seen?: Set<UrlFilterNode>) => UrlFilterNode | undefined;
}

export type UrlSanitizeFn = (
  url: string,
  context: UrlContext,
  propertyName: string,
) => string | undefined;

export function isUrlContext(value: UrlContextAnnotation | undefined): value is UrlContext {
  return value === 'media' || value === 'navigation' || value === 'embed';
}

/**
 * Writes a property path as `UrlCheckInfo.propertyName` does: dotted, with
 * `[]` for list items, such as `items[].imageUrl`.
 */
export function propertyNameOf(path: readonly string[]): string {
  let name = '';
  for (const segment of path) {
    if (/^\d+$/.test(segment)) name += '[]';
    else name += name ? `.${segment}` : segment;
  }
  return name;
}

/**
 * Unwraps any chain of `lazy` cycle-breaking nodes, returning `undefined` on a
 * direct self-cycle.
 */
export function unwrapLazyUrlFilter(
  node: UrlFilterNode | undefined,
  seen = new Set<UrlFilterNode>(),
): UrlFilterNode | undefined {
  let current = node;
  let cycleFallback: UrlFilterNode | undefined;
  while (current?.lazy) {
    if (seen.has(current)) return cycleFallback;
    if (current.scalar !== undefined || current.arrayElement !== undefined) {
      cycleFallback = {
        ...(current.scalar !== undefined ? {scalar: current.scalar} : {}),
        ...(current.arrayElement !== undefined ? {arrayElement: current.arrayElement} : {}),
      };
    }
    seen.add(current);
    current = current.lazy(seen);
  }
  return current;
}

/**
 * Merges two `UrlFilterNode` trees conservatively (picking the strictest URL
 * context at every colliding scalar, array element, object property, or
 * catchall). Used uniformly for unions, intersections, and pipelines.
 */
function mergeUrlFilterNodes(
  left: UrlFilterNode | undefined,
  right: UrlFilterNode | undefined,
): UrlFilterNode | undefined {
  if (!left) return right;
  if (!right) return left;
  if (left === right) return left;
  if (left.lazy || right.lazy) {
    const merged: UrlFilterNode = {
      lazy: (seen = new Set()) => {
        seen.add(merged);
        const ra = left.lazy ? unwrapLazyUrlFilter(left, seen) : left;
        const rb = right.lazy ? unwrapLazyUrlFilter(right, seen) : right;
        return mergeUrlFilterNodes(ra, rb);
      },
    };
    return merged;
  }
  const scalar = strictestUrlContext(left.scalar, right.scalar);
  const arrayElement = mergeUrlFilterNodes(left.arrayElement, right.arrayElement);
  let object: UrlFilterNode['object'];
  if (left.object && right.object) {
    const allKeys = new Set<string>([
      ...Object.keys(left.object.shape),
      ...Object.keys(right.object.shape),
    ]);
    const shape = Object.create(null) as Record<string, UrlFilterNode>;
    for (const key of allKeys) {
      const leftProp = Object.hasOwn(left.object.shape, key)
        ? left.object.shape[key]
        : left.object.catchall;
      const rightProp = Object.hasOwn(right.object.shape, key)
        ? right.object.shape[key]
        : right.object.catchall;
      const mergedProp = mergeUrlFilterNodes(leftProp, rightProp);
      if (mergedProp) shape[key] = mergedProp;
    }
    const catchall = mergeUrlFilterNodes(left.object.catchall, right.object.catchall);
    if (Object.keys(shape).length > 0 || catchall) {
      object = catchall ? {shape, catchall} : {shape};
    }
  } else {
    object = left.object ?? right.object;
  }
  if (scalar === undefined && arrayElement === undefined && object === undefined) {
    return undefined;
  }
  return {
    ...(scalar !== undefined ? {scalar} : {}),
    ...(arrayElement !== undefined ? {arrayElement} : {}),
    ...(object !== undefined ? {object} : {}),
  };
}

function directUrlContextOf(schema: z.ZodTypeAny): UrlContextAnnotation | undefined {
  const raw = getSpecAnnotation(schema._def)?.keywords?.[URL_CONTEXT_KEYWORD];
  return isUrlContextAnnotation(raw) ? raw : undefined;
}

function refDefNameOf(schema: z.ZodTypeAny): string | undefined {
  const desc = schema.description;
  if (typeof desc !== 'string' || !desc.startsWith('REF:')) return undefined;
  const content = desc.substring(4);
  const pipe = content.indexOf('|');
  const ref = pipe === -1 ? content : content.substring(0, pipe);
  const match = /#\/(?:\$defs|definitions)\/([^/]+)$/.exec(ref);
  return match?.[1] ?? ref;
}

function isStructuralBindingObject(schema: z.ZodTypeAny): 'dataBinding' | 'functionCall' | false {
  const catchall = (schema._def as {catchall?: z.ZodTypeAny} | undefined)?.catchall;
  if (catchall && catchall._def?.typeName !== 'ZodNever') return false;
  const rawShape = (schema as z.AnyZodObject).shape as Record<string, unknown> | undefined;
  if (!rawShape) return false;
  const keys = Object.keys(rawShape);
  if (keys.length >= 1 && keys.every(k => k === 'path' || k === '@path')) {
    return 'dataBinding';
  }
  if (
    (Object.hasOwn(rawShape, 'call') || Object.hasOwn(rawShape, '@call')) &&
    Object.hasOwn(rawShape, 'args') &&
    keys.every(
      k => k === 'call' || k === '@call' || k === 'args' || k === 'returnType' || k === 'catalogId',
    )
  ) {
    return 'functionCall';
  }
  return false;
}

/**
 * Classifies whether a schema (possibly wrapped in `ZodEffects`, `ZodOptional`,
 * etc.) is a `DataBinding` or `FunctionCall` reference, and collects any URL
 * context annotations along its wrapper chain.
 */
function inspectDynamicBindingSchema(
  schema: z.ZodTypeAny,
  seen = new Set<z.ZodTypeAny>(),
): {kind: 'ref' | 'structural'; ownCtx: UrlContextAnnotation | undefined} | undefined {
  let current: z.ZodTypeAny | undefined = schema;
  let ownCtx: UrlContextAnnotation | undefined;
  let sawRef = false;
  while (current && typeof current === 'object' && !seen.has(current)) {
    seen.add(current);
    ownCtx = strictestUrlContext(ownCtx, directUrlContextOf(current));
    const refName = refDefNameOf(current);
    if (refName === 'DataBinding' || refName === 'FunctionCall') {
      sawRef = true;
    }
    const next = stepZodWrapper(current);
    if (next) {
      current = next;
      continue;
    }
    if (sawRef) return {kind: 'ref', ownCtx};
    if ((current._def as {typeName?: string} | undefined)?.typeName === 'ZodObject') {
      const structural = isStructuralBindingObject(current);
      if (structural) return {kind: 'structural', ownCtx};
    }
    return undefined;
  }
  return sawRef ? {kind: 'ref', ownCtx} : undefined;
}

function schemaContainsAnyUrlMark(
  schema: z.ZodTypeAny | undefined,
  seen = new Set<z.ZodTypeAny>(),
): boolean {
  if (!schema || typeof schema !== 'object' || seen.has(schema)) return false;
  seen.add(schema);
  if (directUrlContextOf(schema) !== undefined) return true;
  const def = schema._def as Record<string, unknown> | undefined;
  const typeName = def?.typeName as string | undefined;
  switch (typeName) {
    case 'ZodOptional':
    case 'ZodNullable':
    case 'ZodDefault':
    case 'ZodReadonly':
    case 'ZodCatch':
      return schemaContainsAnyUrlMark(def?.innerType as z.ZodTypeAny, seen);
    case 'ZodBranded':
    case 'ZodArray':
      return schemaContainsAnyUrlMark(def?.type as z.ZodTypeAny, seen);
    case 'ZodEffects':
      return schemaContainsAnyUrlMark(def?.schema as z.ZodTypeAny, seen);
    case 'ZodLazy':
      return typeof def?.getter === 'function'
        ? schemaContainsAnyUrlMark((def.getter as () => z.ZodTypeAny)(), seen)
        : false;
    case 'ZodRecord':
      return schemaContainsAnyUrlMark(def?.valueType as z.ZodTypeAny, seen);
    case 'ZodObject': {
      const shape = (schema as z.AnyZodObject).shape as Record<string, z.ZodTypeAny> | undefined;
      if (shape && Object.values(shape).some(prop => schemaContainsAnyUrlMark(prop, seen))) {
        return true;
      }
      const catchall = def?.catchall as z.ZodTypeAny | undefined;
      return Boolean(
        catchall &&
        catchall._def?.typeName !== 'ZodNever' &&
        schemaContainsAnyUrlMark(catchall, seen),
      );
    }
    case 'ZodUnion':
    case 'ZodDiscriminatedUnion':
      return ((def?.options as z.ZodTypeAny[] | undefined) ?? []).some(opt =>
        schemaContainsAnyUrlMark(opt, seen),
      );
    case 'ZodIntersection':
      return (
        schemaContainsAnyUrlMark(def?.left as z.ZodTypeAny, seen) ||
        schemaContainsAnyUrlMark(def?.right as z.ZodTypeAny, seen)
      );
    case 'ZodPipeline':
      return (
        schemaContainsAnyUrlMark(def?.in as z.ZodTypeAny, seen) ||
        schemaContainsAnyUrlMark(def?.out as z.ZodTypeAny, seen)
      );
    default:
      return false;
  }
}

function hasUnmarkedStructuralBindingShape(
  schema: z.ZodTypeAny,
  kind: 'dataBinding' | 'functionCall',
  visited: Set<z.ZodTypeAny>,
): boolean {
  const rawShape = (schema as z.AnyZodObject).shape as Record<string, z.ZodTypeAny> | undefined;
  if (!rawShape) return true;
  for (const [key, propSchema] of Object.entries(rawShape)) {
    if (kind === 'functionCall' && key === 'args') {
      if (schemaContainsAnyUrlMark(propSchema)) return false;
      continue;
    }
    if (scrapeUrlFilterInternal(propSchema, undefined, visited, undefined) !== undefined) {
      return false;
    }
  }
  return true;
}

function unwrapSchemaWrappers(schema: z.ZodTypeAny, seen = new Set<z.ZodTypeAny>()): z.ZodTypeAny {
  let current = schema;
  while (current && typeof current === 'object' && !seen.has(current)) {
    seen.add(current);
    const next = stepZodWrapper(current);
    if (!next) break;
    current = next;
  }
  return current;
}

/**
 * Reads an outer URL context from a bare `ZodUnknown` / `ZodAny` branch (such
 * as `{ 'x-a2ui-url-context': 'embed' }` inside an `allOf` intersection) so
 * that it can be propagated into sibling branches (including array/list schemas).
 */
function bareWildcardUrlContext(
  schema: z.ZodTypeAny,
  seen = new Set<z.ZodTypeAny>(),
): UrlContextAnnotation | undefined {
  let current = schema;
  let ctx: UrlContextAnnotation | undefined;
  while (current && typeof current === 'object' && !seen.has(current)) {
    seen.add(current);
    ctx = strictestUrlContext(ctx, directUrlContextOf(current));
    const next = stepZodWrapper(current);
    if (next) {
      current = next;
      continue;
    }
    const typeName = (current._def as {typeName?: string} | undefined)?.typeName;
    return typeName === 'ZodUnknown' || typeName === 'ZodAny' ? ctx : undefined;
  }
  return undefined;
}

const EMPTY_FILTER_NODE: UrlFilterNode = Object.freeze({});

const urlFilterCache = new WeakMap<z.ZodTypeAny, Map<string, UrlFilterNode | null>>();

function scrapeUrlFilterCached(
  schema: z.ZodTypeAny,
  inheritedDirectCtx?: UrlContextAnnotation,
  inheritedArrayCtx?: UrlContextAnnotation,
): UrlFilterNode | undefined {
  let perSchema = urlFilterCache.get(schema);
  const key = `${inheritedDirectCtx ?? ''}:${inheritedArrayCtx ?? ''}`;
  if (perSchema?.has(key)) {
    return perSchema.get(key) ?? undefined;
  }
  const computed = scrapeUrlFilterInternal(
    schema,
    inheritedDirectCtx,
    new Set(),
    inheritedArrayCtx,
  );
  if (!perSchema) {
    perSchema = new Map();
    urlFilterCache.set(schema, perSchema);
  }
  perSchema.set(key, computed ?? null);
  return computed;
}

function scrapeUrlFilterInternal(
  schema: z.ZodTypeAny | undefined,
  inheritedDirectCtx: UrlContextAnnotation | undefined,
  visited: Set<z.ZodTypeAny>,
  inheritedArrayCtx: UrlContextAnnotation | undefined = undefined,
): UrlFilterNode | undefined {
  if (!schema || typeof schema !== 'object') return undefined;
  const ownCtx = directUrlContextOf(schema);
  // Direct marks (on this node or a non-array ancestor) apply to both scalars
  // and arrays; an enclosing array's mark (`inheritedArrayCtx`) applies only to
  // direct string elements of that array and never leaks into nested arrays.
  const directCtx = strictestUrlContext(inheritedDirectCtx, ownCtx);
  const scalarCtx = strictestUrlContext(directCtx, inheritedArrayCtx);

  // Recognize REF-tagged DataBinding / FunctionCall before unwrapping
  // ZodEffects (e.g. v1.0 DataBindingSchema / CommonSchemas.FunctionCall).
  const refName = refDefNameOf(schema);
  if (refName === 'DataBinding' || refName === 'FunctionCall') {
    const bindingInfo = inspectDynamicBindingSchema(schema);
    const effectiveDirect = strictestUrlContext(directCtx, bindingInfo?.ownCtx);
    const effectiveScalar = strictestUrlContext(effectiveDirect, inheritedArrayCtx);
    if (effectiveScalar === undefined && effectiveDirect === undefined) return undefined;
    return isUrlContext(effectiveDirect)
      ? {scalar: effectiveScalar, arrayElement: {scalar: effectiveDirect}}
      : effectiveScalar !== undefined
        ? {scalar: effectiveScalar}
        : undefined;
  }

  if (visited.has(schema)) {
    const cycleFallback = isUrlContext(directCtx)
      ? {scalar: scalarCtx, arrayElement: {scalar: directCtx}}
      : scalarCtx !== undefined
        ? {scalar: scalarCtx}
        : undefined;
    return {
      ...cycleFallback,
      lazy: () => scrapeUrlFilterCached(schema, directCtx, inheritedArrayCtx),
    };
  }
  const nextVisited = new Set(visited);
  nextVisited.add(schema);

  const def = schema._def as Record<string, unknown> | undefined;
  const typeName = def?.typeName as string | undefined;

  switch (typeName) {
    case 'ZodOptional':
    case 'ZodNullable':
    case 'ZodDefault':
    case 'ZodReadonly':
    case 'ZodCatch':
      return scrapeUrlFilterInternal(
        def?.innerType as z.ZodTypeAny,
        directCtx,
        nextVisited,
        inheritedArrayCtx,
      );
    case 'ZodBranded':
      return scrapeUrlFilterInternal(
        def?.type as z.ZodTypeAny,
        directCtx,
        nextVisited,
        inheritedArrayCtx,
      );
    case 'ZodEffects':
      return scrapeUrlFilterInternal(
        def?.schema as z.ZodTypeAny,
        directCtx,
        nextVisited,
        inheritedArrayCtx,
      );
    case 'ZodLazy': {
      const target =
        typeof def?.getter === 'function' ? (def.getter as () => z.ZodTypeAny)() : undefined;
      return scrapeUrlFilterInternal(target, directCtx, nextVisited, inheritedArrayCtx);
    }

    case 'ZodString':
    case 'ZodLiteral':
    case 'ZodEnum':
    case 'ZodNativeEnum':
      return scalarCtx !== undefined ? {scalar: scalarCtx} : undefined;

    case 'ZodUnknown':
    case 'ZodAny':
      if (scalarCtx === undefined && directCtx === undefined) return undefined;
      return isUrlContext(directCtx)
        ? {scalar: scalarCtx, arrayElement: {scalar: directCtx}}
        : scalarCtx !== undefined
          ? {scalar: scalarCtx}
          : undefined;

    case 'ZodArray': {
      const element = def?.type as z.ZodTypeAny | undefined;
      const elemFilter = element
        ? scrapeUrlFilterInternal(element, undefined, nextVisited, directCtx)
        : directCtx !== undefined
          ? {scalar: directCtx}
          : undefined;
      return mergeUrlFilterNodes(
        inheritedArrayCtx !== undefined ? {scalar: inheritedArrayCtx} : undefined,
        elemFilter ? {arrayElement: elemFilter} : undefined,
      );
    }

    case 'ZodObject': {
      const structuralBinding = isStructuralBindingObject(schema);
      if (
        structuralBinding &&
        hasUnmarkedStructuralBindingShape(schema, structuralBinding, nextVisited)
      ) {
        if (scalarCtx === undefined && directCtx === undefined) return undefined;
        return isUrlContext(directCtx)
          ? {scalar: scalarCtx, arrayElement: {scalar: directCtx}}
          : scalarCtx !== undefined
            ? {scalar: scalarCtx}
            : undefined;
      }
      const rawShape = (schema as z.AnyZodObject).shape as Record<string, z.ZodTypeAny> | undefined;
      const rawCatchall = def?.catchall as z.ZodTypeAny | undefined;
      const catchall =
        rawCatchall && rawCatchall._def?.typeName !== 'ZodNever'
          ? scrapeUrlFilterInternal(rawCatchall, undefined, nextVisited, undefined)
          : undefined;
      const shape = Object.create(null) as Record<string, UrlFilterNode>;
      if (rawShape) {
        for (const [key, propSchema] of Object.entries(rawShape)) {
          const propFilter = scrapeUrlFilterInternal(propSchema, undefined, nextVisited, undefined);
          if (propFilter) {
            shape[key] = propFilter;
          } else if (catchall) {
            // Preserve unmarked properties explicitly declared on this object so
            // this object's own `additionalProperties` catchall does not apply
            // to them (per JSON Schema semantics).
            shape[key] = EMPTY_FILTER_NODE;
          }
        }
      }
      if (Object.keys(shape).length === 0 && !catchall) return undefined;
      return {object: catchall ? {shape, catchall} : {shape}};
    }

    case 'ZodRecord': {
      const valueFilter = scrapeUrlFilterInternal(
        def?.valueType as z.ZodTypeAny,
        undefined,
        nextVisited,
        undefined,
      );
      return valueFilter
        ? {
            object: {
              shape: Object.create(null) as Record<string, UrlFilterNode>,
              catchall: valueFilter,
            },
          }
        : undefined;
    }

    case 'ZodUnion':
    case 'ZodDiscriminatedUnion': {
      const rawOptions = (def?.options as z.ZodTypeAny[] | undefined) ?? [];
      const flattened: Array<{
        schema: z.ZodTypeAny;
        directCtx: UrlContextAnnotation | undefined;
        arrayCtx: UrlContextAnnotation | undefined;
      }> = [];
      const collectOptions = (
        opts: readonly z.ZodTypeAny[],
        inheritedDirect: UrlContextAnnotation | undefined,
        inheritedArr: UrlContextAnnotation | undefined,
        seenUnions: Set<z.ZodTypeAny>,
      ): void => {
        for (const opt of opts) {
          if (opt?._def?.typeName === 'ZodLazy') {
            flattened.push({schema: opt, directCtx: inheritedDirect, arrayCtx: inheritedArr});
            continue;
          }
          const optCore = unwrapSchemaWrappers(opt);
          const optType = optCore?._def?.typeName as string | undefined;
          if (
            (optType === 'ZodUnion' || optType === 'ZodDiscriminatedUnion') &&
            !seenUnions.has(optCore) &&
            !inspectDynamicBindingSchema(opt)
          ) {
            // Collect URL context marks across every wrapper between `opt` and `optCore`.
            let nestedOwn: UrlContextAnnotation | undefined;
            let cursor: z.ZodTypeAny | undefined = opt;
            const seenWrappers = new Set<z.ZodTypeAny>();
            while (cursor && typeof cursor === 'object' && !seenWrappers.has(cursor)) {
              seenWrappers.add(cursor);
              nestedOwn = strictestUrlContext(nestedOwn, directUrlContextOf(cursor));
              if (cursor === optCore) break;
              cursor = stepZodWrapper(cursor);
            }
            const nestedDirect = strictestUrlContext(inheritedDirect, nestedOwn);
            const nextSeen = new Set(seenUnions);
            nextSeen.add(optCore);
            const nestedOpts = (optCore._def?.options as z.ZodTypeAny[] | undefined) ?? [];
            collectOptions(nestedOpts, nestedDirect, inheritedArr, nextSeen);
            continue;
          }
          flattened.push({schema: opt, directCtx: inheritedDirect, arrayCtx: inheritedArr});
        }
      };
      collectOptions(rawOptions, directCtx, inheritedArrayCtx, new Set([schema]));

      let merged: UrlFilterNode | undefined;
      let hasExplicitUnmarkedString = false;
      let hasExplicitUnmarkedArray = false;
      const bindingOptions: Array<{
        schema: z.ZodTypeAny;
        directCtx: UrlContextAnnotation | undefined;
        arrayCtx: UrlContextAnnotation | undefined;
      }> = [];
      for (const entry of flattened) {
        const opt = entry.schema;
        const bindingInfo = inspectDynamicBindingSchema(opt);
        if (bindingInfo?.kind === 'ref') {
          bindingOptions.push(entry);
          continue;
        }
        if (bindingInfo?.kind === 'structural') {
          const optCore = unwrapSchemaWrappers(opt);
          const structuralKind = isStructuralBindingObject(optCore);
          if (
            structuralKind &&
            hasUnmarkedStructuralBindingShape(optCore, structuralKind, nextVisited)
          ) {
            bindingOptions.push(entry);
            continue;
          }
        }
        const optFilter = scrapeUrlFilterInternal(
          opt,
          entry.directCtx,
          nextVisited,
          entry.arrayCtx,
        );
        if (!optFilter) {
          const optCore = unwrapSchemaWrappers(opt);
          const optDef = optCore?._def as
            | {typeName?: string; value?: unknown; values?: Record<string, unknown>}
            | undefined;
          const optType = optDef?.typeName;
          if (
            optType === 'ZodString' ||
            optType === 'ZodEnum' ||
            (optType === 'ZodLiteral' && typeof optDef?.value === 'string') ||
            (optType === 'ZodNativeEnum' &&
              optDef?.values &&
              Object.values(optDef.values).some(v => typeof v === 'string'))
          ) {
            hasExplicitUnmarkedString = true;
          } else if (optType === 'ZodArray') {
            hasExplicitUnmarkedArray = true;
          }
        }
        merged = mergeUrlFilterNodes(merged, optFilter);
      }
      if (bindingOptions.length === 0) {
        return merged;
      }
      const applyBindingPromotion = (
        base: UrlFilterNode | undefined,
        seen?: Set<UrlFilterNode>,
      ): UrlFilterNode | undefined => {
        const resolved = base?.lazy ? unwrapLazyUrlFilter(base, seen) : base;
        let out = resolved;
        const listScalar = unwrapLazyUrlFilter(out?.arrayElement, seen)?.scalar;
        if (out?.scalar === undefined && listScalar === undefined) {
          for (const entry of bindingOptions) {
            out = mergeUrlFilterNodes(
              out,
              scrapeUrlFilterInternal(entry.schema, entry.directCtx, nextVisited, entry.arrayCtx),
            );
          }
        } else {
          // Still capture any explicit mark placed directly on a binding branch
          // (or scalar context introduced by a nested union wrapper like
          // `embedUrl(DynamicStringList)` without leaking `arrayElement` onto
          // an unmarked `z.array(z.string())` sibling).
          for (const entry of bindingOptions) {
            if (entry.directCtx !== undefined && entry.directCtx !== directCtx) {
              out = mergeUrlFilterNodes(out, {scalar: entry.directCtx});
            }
            out = mergeUrlFilterNodes(
              out,
              scrapeUrlFilterInternal(entry.schema, undefined, nextVisited, undefined),
            );
          }
          // A bound marked-list union (e.g. `oneOf: [array(media), DataBinding]`)
          // can resolve to a plain string from the DataModel; enforce the list's
          // URL context on scalar strings too unless an explicit unmarked string
          // branch is present.
          if (!hasExplicitUnmarkedString && out?.scalar === undefined && isUrlContext(listScalar)) {
            out = mergeUrlFilterNodes(out, {scalar: listScalar});
          }
          // Symmetrically, a bound marked-string union (e.g. `DynamicString`
          // with `media`) can resolve to a string array from the DataModel;
          // filter array elements under the scalar URL context unless an
          // explicit unmarked array branch is present.
          if (
            !hasExplicitUnmarkedArray &&
            out?.arrayElement === undefined &&
            isUrlContext(out?.scalar)
          ) {
            out = mergeUrlFilterNodes(out, {arrayElement: {scalar: out.scalar}});
          }
        }
        return out;
      };
      if (merged?.lazy || merged?.arrayElement?.lazy) {
        const baseLazy = merged;
        const promoted: UrlFilterNode = {
          lazy: (seen = new Set()) => {
            seen.add(promoted);
            return applyBindingPromotion(baseLazy, seen);
          },
        };
        return promoted;
      }
      return applyBindingPromotion(merged);
    }

    case 'ZodIntersection': {
      const left = def?.left as z.ZodTypeAny;
      const right = def?.right as z.ZodTypeAny;
      const bareCtx = strictestUrlContext(
        bareWildcardUrlContext(left),
        bareWildcardUrlContext(right),
      );
      const sharedDirect = strictestUrlContext(directCtx, bareCtx);
      return mergeUrlFilterNodes(
        scrapeUrlFilterInternal(left, sharedDirect, nextVisited, inheritedArrayCtx),
        scrapeUrlFilterInternal(right, sharedDirect, nextVisited, inheritedArrayCtx),
      );
    }

    case 'ZodPipeline': {
      const inSchema = def?.in as z.ZodTypeAny;
      const outSchema = def?.out as z.ZodTypeAny;
      const bareCtx = strictestUrlContext(
        bareWildcardUrlContext(inSchema),
        bareWildcardUrlContext(outSchema),
      );
      const sharedDirect = strictestUrlContext(directCtx, bareCtx);
      return mergeUrlFilterNodes(
        scrapeUrlFilterInternal(inSchema, sharedDirect, nextVisited, inheritedArrayCtx),
        scrapeUrlFilterInternal(outSchema, sharedDirect, nextVisited, inheritedArrayCtx),
      );
    }

    default:
      return undefined;
  }
}

/**
 * Scrapes and caches the orthogonal `UrlFilterNode` tree for a Zod schema.
 */
export function scrapeUrlFilter(schema: z.ZodTypeAny | undefined): UrlFilterNode | undefined {
  if (!schema || typeof schema !== 'object') return undefined;
  return scrapeUrlFilterCached(schema, undefined);
}

const COMPACTED_ARRAY_SOURCE_INDICES = new WeakMap<readonly unknown[], readonly number[]>();

/**
 * Returns the original payload indices of elements that survived URL compaction
 * in a resolved array, or `undefined` when no element was omitted.
 * Package-internal: used by `NodeResolver` to keep `WritableBinding` paths and
 * omitted-property pruning aligned with the source array.
 */
export function getCompactedArraySourceIndices(
  arr: readonly unknown[],
): readonly number[] | undefined {
  return COMPACTED_ARRAY_SOURCE_INDICES.get(arr);
}

/**
 * Copies compacted array source-index metadata onto a derived array copy.
 * Package-internal: used by `NodeResolver.pruneOmittedValue`.
 */
export function copyCompactedArraySourceIndices(
  from: readonly unknown[],
  to: readonly unknown[],
): void {
  const indices = COMPACTED_ARRAY_SOURCE_INDICES.get(from);
  if (indices) {
    COMPACTED_ARRAY_SOURCE_INDICES.set(to, indices);
  }
}

/**
 * Associates explicit original-payload source indices with a derived array.
 * Package-internal: used by `GenericBinder` and `NodeResolver`.
 */
export function setCompactedArraySourceIndices(
  arr: readonly unknown[],
  indices: readonly number[],
): void {
  COMPACTED_ARRAY_SOURCE_INDICES.set(arr, indices);
}

/**
 * Recursively filters URL values (scalars, arrays, and plain objects) against
 * a `UrlFilterNode`. Every URL is checked once; blocked scalar values become
 * `undefined` (or are deleted on objects when `deleteBlockedObjectProps` is
 * true), and blocked string items inside arrays are omitted.
 */
export function filterUrls(
  value: unknown,
  filter: UrlFilterNode | undefined,
  path: string[],
  sanitize: UrlSanitizeFn,
  deleteBlockedObjectProps = false,
): unknown {
  if (filter === undefined || value === undefined || value === null) return value;
  const resolved = unwrapLazyUrlFilter(filter);
  if (!resolved) return value;

  if (typeof value === 'string') {
    return isUrlContext(resolved.scalar)
      ? sanitize(value, resolved.scalar, propertyNameOf(path))
      : value;
  }

  if (Array.isArray(value)) {
    const elemFilter = unwrapLazyUrlFilter(resolved.arrayElement);
    if (!elemFilter) return value;
    const out: unknown[] = [];
    const sourceIndices: number[] = [];
    for (let index = 0; index < value.length; index++) {
      const item = value[index];
      const itemPath = [...path, String(index)];
      if (typeof item === 'string') {
        if (isUrlContext(elemFilter.scalar)) {
          const allowed = sanitize(item, elemFilter.scalar, propertyNameOf(itemPath));
          if (allowed !== undefined) {
            out.push(allowed);
            sourceIndices.push(index);
          }
        } else {
          out.push(item);
          sourceIndices.push(index);
        }
      } else {
        out.push(filterUrls(item, elemFilter, itemPath, sanitize, deleteBlockedObjectProps));
        sourceIndices.push(index);
      }
    }
    if (out.length !== value.length) {
      setCompactedArraySourceIndices(out, sourceIndices);
    }
    return out;
  }

  if (typeof value === 'object') {
    const objFilter = resolved.object;
    if (!objFilter) return value;
    const record = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(record)) {
      const propFilter = Object.hasOwn(objFilter.shape, key)
        ? objFilter.shape[key]
        : objFilter.catchall;
      const next = propFilter
        ? filterUrls(entry, propFilter, [...path, key], sanitize, deleteBlockedObjectProps)
        : entry;
      if (deleteBlockedObjectProps && next === undefined && entry !== undefined) {
        continue;
      }
      Object.defineProperty(out, key, {
        value: next,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    return out;
  }

  return value;
}

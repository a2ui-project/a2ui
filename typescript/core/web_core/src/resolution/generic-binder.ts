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

import {z} from 'zod';

import {componentMixinLayout} from '../catalog/component_envelope.js';
import {
  coerceDynamicBoolean,
  isDynamicBooleanSchema,
} from '../catalog/validation_result_coercion.js';
import {ActionDispatchOptions} from '../common/metadata.js';
import {isAtLeastVersion} from '../common/semver.js';
import {findFailedArgument, isThenable, settleDeep} from '../common/settle_deep.js';
import {effect, getValue, peekValue} from '../reactivity/signals.js';
import {
  strictestUrlContext,
  urlContextOf,
  type IsUrlString,
  type ResolveUrlBranches,
} from '../security/url_schema.js';
import type {
  UrlContext,
  UrlContextAnnotation,
  UrlPropertyMap,
} from '../security/url_security_policy.js';
import {type ChildRefKind} from '../types/child-ref-helpers.js';
import {
  AccessibilityAttributesSchema,
  Action,
  CheckRule,
  ChildList,
  DataBinding,
  FunctionCall,
} from '../types/common-types.js';
import {V08_CHILD_REF_OPTIONS} from '../v0_8/standard_defs.js';
import {V09_CHILD_REF_OPTIONS} from '../v0_9/standard_defs.js';
import type {Action as V1Action, CheckRule as V1CheckRule} from '../v1_0/schema/common-types.js';
import {V10_CHILD_REF_OPTIONS} from '../v1_0/standard_defs.js';
import {ComponentContext} from './component-context.js';
import {MAX_DYNAMIC_VALUE_DEPTH} from './data-context.js';
import {resolveSignalKeepingPending} from './data-context-internal.js';
import {
  type ChildRefAnalysisOptions,
  type UnwrappedZodField,
  canSchemaHoldListRef,
  canSchemaHoldObjectOrArray,
  extractRefFields,
  getUnionOptions,
  isSingleChildPropertySchema,
  isTemplateRefObject,
  unwrapZodField,
} from './ref-fields.js';

/** The outcome of one check rule. */
interface CheckRuleResult {
  valid: boolean;
  message: string;
  code?: string;
  severity: 'error' | 'warning' | 'info';
}

// --- Schema Scraping ---

/**
 * Represents the intended runtime behavior of a property parsed from its Zod
 * schema.
 *
 * - DYNAMIC: The property can be bound to the DataModel (e.g. DynamicString).
 *   The Binder will automatically subscribe to data changes and emit primitive
 *   values.
 * - ACTION: The property represents a user interaction (e.g. Action). The
 *   Binder will resolve deep payload bindings and output a ready-to-call () =>
 *   void closure.
 * - STRUCTURAL: The property dictates the rendering of child components (e.g.
 *   ChildList). The Binder outputs lists of objects containing { id, basePath }
 *   for structural layout.
 * - CHECKABLE: Special property for handling validation arrays (e.g. checks).
 *   The Binder will reactively evaluate the rules and inject isValid and
 *   validationErrors booleans into the parent object.
 * - STATIC: A primitive value that requires no reactive subscription or
 *   resolution.
 * - OBJECT / ARRAY: Recursive traversal nodes for complex nested schemas.
 *
 * A DYNAMIC, STATIC or ARRAY node may carry the `urlContext` its schema
 * declares (see `mediaUrl()`), in which case the binder passes every resolved
 * string value (for an ARRAY node, every item and a non-list value) through
 * the surface's URL security policy.
 */
export type BehaviorNode =
  | {
      type: 'DYNAMIC';
      isBoolean?: boolean;
      isString?: boolean;
      urlContext?: UrlContextAnnotation;
      nestedBehavior?: BehaviorNode;
    }
  | {type: 'ACTION'}
  | {type: 'STRUCTURAL'}
  | {type: 'CHECKABLE'}
  | {type: 'STATIC'; urlContext?: UrlContextAnnotation; nestedBehavior?: BehaviorNode}
  | {type: 'OBJECT'; shape: Record<string, BehaviorNode>; catchall?: BehaviorNode}
  | {
      type: 'ARRAY';
      element: BehaviorNode;
      templateFallback?: boolean;
      urlContext?: UrlContextAnnotation;
    };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function coerceDynamicString(value: unknown): unknown {
  if (typeof value === 'boolean') {
    return value ? 'true' : 'false';
  }
  if (typeof value === 'number') {
    return String(value);
  }
  if (Array.isArray(value) || isPlainObject(value)) {
    try {
      return JSON.stringify(value);
    } catch {
      return value;
    }
  }
  return value;
}

type ObjectBehaviorNode = Extract<BehaviorNode, {type: 'OBJECT'}>;

/**
 * Sentinel `STATIC` node for single-child component reference slots so composite
 * object merges with a dynamic `catchall` keep child IDs `STATIC` without
 * changing the external `{type: 'STATIC'}` node shape.
 */
const CHILD_REF_STATIC_NODE: BehaviorNode = Object.freeze({type: 'STATIC' as const});

function hasActiveBehavior(node: BehaviorNode): boolean {
  switch (node.type) {
    case 'STATIC':
      return isUrlContext(node.urlContext) || node.nestedBehavior !== undefined;
    case 'DYNAMIC':
    case 'ACTION':
    case 'STRUCTURAL':
    case 'CHECKABLE':
      return true;
    case 'ARRAY':
      return (
        Boolean(node.templateFallback) ||
        isUrlContext(node.urlContext) ||
        hasActiveBehavior(node.element)
      );
    case 'OBJECT':
      return (
        (node.catchall !== undefined && hasActiveBehavior(node.catchall)) ||
        Object.values(node.shape).some(hasActiveBehavior)
      );
  }
}

const DEFAULT_OPTIONS_CACHE_KEY = {};
const behaviorCache = new WeakMap<object, WeakMap<z.ZodTypeAny, BehaviorNode>>();
const componentBehaviorCache = new WeakMap<object, WeakMap<z.ZodTypeAny, BehaviorNode>>();

function getOptionsBehaviorCache(
  store: WeakMap<object, WeakMap<z.ZodTypeAny, BehaviorNode>>,
  options?: ChildRefAnalysisOptions,
): WeakMap<z.ZodTypeAny, BehaviorNode> {
  const key = options ?? DEFAULT_OPTIONS_CACHE_KEY;
  let map = store.get(key);
  if (!map) {
    map = new WeakMap<z.ZodTypeAny, BehaviorNode>();
    store.set(key, map);
  }
  return map;
}

function makeObjectBehavior(
  shape: Record<string, BehaviorNode>,
  catchall?: BehaviorNode,
): ObjectBehaviorNode {
  return catchall && hasActiveBehavior(catchall)
    ? {type: 'OBJECT', shape, catchall}
    : {type: 'OBJECT', shape};
}

function resolveChildRefOptions(
  protocolVersion: string | undefined,
): ChildRefAnalysisOptions | undefined {
  if (!protocolVersion) {
    return undefined;
  }
  if (isAtLeastVersion(protocolVersion, '1.0')) {
    return V10_CHILD_REF_OPTIONS;
  }
  if (isAtLeastVersion(protocolVersion, '0.9')) {
    return V09_CHILD_REF_OPTIONS;
  }
  return V08_CHILD_REF_OPTIONS;
}

function augmentRootObjectShape(
  schema: z.ZodTypeAny | undefined,
  baseShape: Record<string, BehaviorNode>,
  options?: ChildRefAnalysisOptions,
): Record<string, BehaviorNode> {
  const nextShape: Record<string, BehaviorNode> = {...baseShape};
  for (const [key, refKind] of extractRefFields(schema, options)) {
    if (refKind.kind === 'single') {
      if (nextShape[key]?.type === 'DYNAMIC') {
        nextShape[key] = CHILD_REF_STATIC_NODE;
      }
    } else if (refKind.kind === 'list' && nextShape[key]?.type !== 'STRUCTURAL') {
      const current = nextShape[key];
      nextShape[key] =
        current?.type === 'ARRAY' && hasActiveBehavior(current.element)
          ? {...current, templateFallback: true}
          : {type: 'STRUCTURAL'};
    } else if (
      refKind.kind === 'nested' &&
      (!Object.hasOwn(nextShape, key) || nextShape[key]?.type === 'STATIC')
    ) {
      nextShape[key] = {type: 'STRUCTURAL'};
    }
  }
  const accessibility = getFieldBehavior(AccessibilityAttributesSchema, new Set(), options);
  if (!Object.hasOwn(nextShape, 'accessibility')) {
    nextShape.accessibility = accessibility;
  }
  if (!Object.hasOwn(nextShape, AT_ACCESSIBILITY)) {
    nextShape[AT_ACCESSIBILITY] = accessibility;
  }
  if (!Object.hasOwn(nextShape, AT_CHECKS)) {
    nextShape[AT_CHECKS] = {type: 'CHECKABLE'};
  }
  return nextShape;
}

/** Key under which a v1.0 component stores its accessibility attributes. */
const AT_ACCESSIBILITY = '@accessibility';
/** Key under which a v1.0 component stores its check rules. */
const AT_CHECKS = '@checks';

/**
 * Traverses a Zod schema tree to build a `BehaviorNode` map.
 *
 * Enables GenericBinder to determine how to handle raw JSON properties
 * without hardcoding logic for specific component types.
 *
 * @param schema Zod schema to inspect.
 * @param options Optional child-reference analysis options forwarded to ref extraction.
 * @return Root BehaviorNode describing schema properties.
 */
export function scrapeSchemaBehavior(
  schema: z.ZodTypeAny | undefined,
  options?: ChildRefAnalysisOptions,
): BehaviorNode {
  if (!schema) {
    return {type: 'STATIC'};
  }
  const cache = getOptionsBehaviorCache(behaviorCache, options);
  const cached = cache.get(schema);
  if (cached) {
    return cached;
  }
  const behavior = getFieldBehavior(schema, new Set(), options);
  const result: BehaviorNode =
    behavior.type === 'OBJECT'
      ? makeObjectBehavior(
          augmentRootObjectShape(schema, behavior.shape, options),
          behavior.catchall,
        )
      : behavior;
  cache.set(schema, result);
  return result;
}

/**
 * Builds the root object `BehaviorNode` for a component's property map,
 * normalizing open non-object component schemas (`z.record(...)`, `z.any()`,
 * `z.unknown()`) into `{ type: 'OBJECT', shape }` with structural child-list
 * and `accessibility` behaviors attached.
 */
export function scrapeComponentBehavior(
  schema: z.ZodTypeAny | undefined,
  options?: ChildRefAnalysisOptions,
): BehaviorNode {
  if (!schema) {
    return makeObjectBehavior(augmentRootObjectShape(undefined, {}, options));
  }
  const cache = getOptionsBehaviorCache(componentBehaviorCache, options);
  const cached = cache.get(schema);
  if (cached) {
    return cached;
  }
  const scraped = scrapeSchemaBehavior(schema, options);
  const result: BehaviorNode =
    scraped.type === 'OBJECT'
      ? scraped
      : makeObjectBehavior(augmentRootObjectShape(schema, {}, options));
  cache.set(schema, result);
  return result;
}

/**
 * Extracts the definition name from a schema's REF: description, if present.
 * Walks wrapper and pipeline chains to locate the first `REF:` description.
 */
function getRefDefName(type: z.ZodTypeAny, visited = new Set<z.ZodTypeAny>()): string {
  const field = unwrapZodField(type);
  if (field.firstRefDefName) {
    return field.firstRefDefName;
  }
  for (const s of field.traversed) {
    if (visited.has(s)) {
      return '';
    }
  }
  if (field.schema?._def?.typeName === 'ZodPipeline') {
    const nextVisited = new Set(visited);
    for (const s of field.traversed) {
      nextVisited.add(s);
    }
    const def = field.schema._def as {in: z.ZodTypeAny; out: z.ZodTypeAny};
    const inRef = getRefDefName(def['in'], nextVisited);
    if (inRef) {
      return inRef;
    }
    if (!unwrapZodField(def['in']).hasTransform) {
      return getRefDefName(def['out'], nextVisited);
    }
  }
  return '';
}

function hasChildRefKind(
  type: z.ZodTypeAny,
  kind: ChildRefKind,
  visited = new Set<z.ZodTypeAny>(),
): boolean {
  const field = unwrapZodField(type);
  if (field.refs.has(kind)) {
    return true;
  }
  for (const s of field.traversed) {
    if (visited.has(s)) {
      return false;
    }
  }
  if (field.schema?._def?.typeName === 'ZodPipeline') {
    const nextVisited = new Set(visited);
    for (const s of field.traversed) {
      nextVisited.add(s);
    }
    const def = field.schema._def as {in: z.ZodTypeAny; out: z.ZodTypeAny};
    if (hasChildRefKind(def['in'], kind, nextVisited)) {
      return true;
    }
    if (!unwrapZodField(def['in']).hasTransform) {
      return hasChildRefKind(def['out'], kind, nextVisited);
    }
  }
  return false;
}

function somePipelineLeaf(
  schema: z.ZodTypeAny,
  predicate: (leaf: z.ZodTypeAny) => boolean,
  visited = new Set<z.ZodTypeAny>(),
): boolean {
  const field = unwrapZodField(schema);
  for (const s of field.traversed) {
    if (visited.has(s)) {
      return false;
    }
  }
  if (field.schema?._def?.typeName === 'ZodPipeline') {
    const nextVisited = new Set(visited);
    for (const s of field.traversed) {
      nextVisited.add(s);
    }
    const def = field.schema._def as {in: z.ZodTypeAny; out: z.ZodTypeAny};
    if (somePipelineLeaf(def['in'], predicate, nextVisited)) {
      return true;
    }
    const inField = unwrapZodField(def['in']);
    if (!inField.hasTransform || canSchemaHoldObjectOrArray(def['in'])) {
      return somePipelineLeaf(def['out'], predicate, nextVisited);
    }
    return false;
  }
  return predicate(field.schema);
}

function isSingleChildField(prop: z.ZodTypeAny, options?: ChildRefAnalysisOptions): boolean {
  if (hasChildRefKind(prop, 'component-id')) return true;
  const refDef = getRefDefName(prop);
  return (
    refDef === 'ComponentId' ||
    refDef === 'Child' ||
    Boolean(refDef && options?.childRefNames?.has(refDef))
  );
}

/**
 * Checks whether a schema represents a checkable validation rule or list of rules.
 */
function isCheckableField(type: z.ZodTypeAny, unwrapped?: UnwrappedZodField): boolean {
  const defName = unwrapped?.firstRefDefName || getRefDefName(type);
  if (defName === 'Checkable' || defName === 'CheckRule') {
    return true;
  }

  return somePipelineLeaf(type, leaf => {
    if (leaf?._def?.typeName === 'ZodArray') {
      return getRefDefName(leaf._def.type as z.ZodTypeAny) === 'CheckRule';
    }
    return false;
  });
}

function isActionOption(option: z.ZodTypeAny): boolean {
  if (getRefDefName(option) === 'Action') return true;
  return somePipelineLeaf(option, current => {
    if (current?._def?.typeName !== 'ZodObject') return false;
    // Like each branch of the spec's `Action`, an inline action object has
    // `event` or `functionCall` as its only key.
    const shape = (current as z.AnyZodObject).shape as Record<string, z.ZodTypeAny>;
    const keys = Object.keys(shape);
    return keys.length === 1 && (keys[0] === 'event' || keys[0] === 'functionCall');
  });
}

function isDynamicOption(option: z.ZodTypeAny, options?: ChildRefAnalysisOptions): boolean {
  const refDef = getRefDefName(option);
  if (refDef === 'DataBinding' || refDef === 'FunctionCall' || refDef.startsWith('Dynamic')) {
    return true;
  }
  return somePipelineLeaf(option, current => {
    if (current?._def?.typeName !== 'ZodObject') return false;
    const shape = (current as z.AnyZodObject).shape as Record<string, z.ZodTypeAny>;
    const hasComponentId =
      isTemplateRefObject(current) ||
      Object.values(shape).some(prop => isSingleChildField(prop, options));
    return (
      (Object.hasOwn(shape, '@path') ||
        Object.hasOwn(shape, 'path') ||
        Object.hasOwn(shape, '@call') ||
        Object.hasOwn(shape, 'call')) &&
      !hasComponentId
    );
  });
}

function isChildListOption(option: z.ZodTypeAny, options?: ChildRefAnalysisOptions): boolean {
  const refDef = getRefDefName(option);
  if (
    hasChildRefKind(option, 'child-list') ||
    refDef === 'ChildList' ||
    Boolean(refDef && options?.childListRefNames?.has(refDef))
  ) {
    return true;
  }
  return somePipelineLeaf(option, current => isTemplateRefObject(current));
}

function isArrayOption(option: z.ZodTypeAny): boolean {
  return somePipelineLeaf(option, current => current?._def?.typeName === 'ZodArray');
}

function hasSingleChildObjectField(
  option: z.ZodTypeAny,
  options?: ChildRefAnalysisOptions,
): boolean {
  return somePipelineLeaf(option, current => {
    if (current?._def?.typeName !== 'ZodObject') return false;
    const shape = (current as z.AnyZodObject).shape as Record<string, z.ZodTypeAny>;
    return Object.values(shape).some(prop => isSingleChildField(prop, options));
  });
}

function isDynamicDef(defName: string, typeName?: string): boolean {
  if (defName === 'DataBinding' || defName === 'FunctionCall') {
    return true;
  }
  return defName.startsWith('Dynamic') && typeName !== 'ZodObject' && typeName !== 'ZodArray';
}

function isBooleanOrNullishOption(option: z.ZodTypeAny): boolean {
  return somePipelineLeaf(option, leaf => {
    const typeName = leaf?._def?.typeName as string | undefined;
    return typeName === 'ZodBoolean' || typeName === 'ZodNull' || typeName === 'ZodUndefined';
  });
}

function isStringOrNullishOption(option: z.ZodTypeAny): boolean {
  return somePipelineLeaf(option, leaf => {
    const typeName = leaf?._def?.typeName as string | undefined;
    return typeName === 'ZodString' || typeName === 'ZodNull' || typeName === 'ZodUndefined';
  });
}

function flattenUnionOptions(
  unionOptions: readonly z.ZodTypeAny[],
  visited = new Set<z.ZodTypeAny>(),
): z.ZodTypeAny[] {
  const result: z.ZodTypeAny[] = [];
  for (const opt of unionOptions) {
    const unwrapped = unwrapZodField(opt);
    let seen = false;
    for (const s of unwrapped.traversed) {
      if (visited.has(s)) {
        seen = true;
        break;
      }
    }
    if (seen) {
      continue;
    }
    const nextVisited = new Set(visited);
    for (const s of unwrapped.traversed) {
      nextVisited.add(s);
    }
    if (!unwrapped.firstRefDefName && unwrapped.refs.size === 0) {
      const nested = getUnionOptions(unwrapped.schema);
      if (nested) {
        result.push(...flattenUnionOptions(nested, nextVisited));
        continue;
      }
      if (unwrapped.schema?._def?.typeName === 'ZodPipeline') {
        const def = unwrapped.schema._def as {in: z.ZodTypeAny; out: z.ZodTypeAny};
        const inField = unwrapZodField(def['in']);
        const inTypeName = inField.schema?._def?.typeName as string | undefined;
        if (!inField.hasTransform && (inTypeName === 'ZodAny' || inTypeName === 'ZodUnknown')) {
          result.push(...flattenUnionOptions([def['out']], nextVisited));
          continue;
        }
      }
    }
    result.push(opt);
  }
  return result;
}

function hasBooleanLeaf(option: z.ZodTypeAny): boolean {
  return somePipelineLeaf(
    option,
    leaf => (leaf?._def?.typeName as string | undefined) === 'ZodBoolean',
  );
}

function hasStringLeaf(option: z.ZodTypeAny): boolean {
  return somePipelineLeaf(
    option,
    leaf => (leaf?._def?.typeName as string | undefined) === 'ZodString',
  );
}

function matchUnionBehavior(
  unionOptions: z.ZodTypeAny[],
  visited: Set<z.ZodTypeAny>,
  options?: ChildRefAnalysisOptions,
): BehaviorNode | undefined {
  const flatOptions = flattenUnionOptions(unionOptions);
  if (flatOptions.some(isActionOption)) return {type: 'ACTION'};
  if (flatOptions.some(opt => isDynamicOption(opt, options))) {
    const dynamicOptions = flatOptions.filter(opt => isDynamicOption(opt, options));
    const literalOptions = flatOptions.filter(opt => !isDynamicOption(opt, options));
    const hasNonBooleanDynamic = dynamicOptions.some(opt => {
      const refDef = getRefDefName(opt);
      return refDef.startsWith('Dynamic') && refDef !== 'DynamicBoolean';
    });
    const hasBooleanSource =
      dynamicOptions.some(
        opt => getRefDefName(opt) === 'DynamicBoolean' || isDynamicBooleanSchema(opt),
      ) || literalOptions.some(hasBooleanLeaf);
    const isBoolean =
      !hasNonBooleanDynamic && hasBooleanSource && literalOptions.every(isBooleanOrNullishOption);
    if (isBoolean) return {type: 'DYNAMIC', isBoolean: true};
    const hasNonStringDynamic = dynamicOptions.some(opt => {
      const refDef = getRefDefName(opt);
      return refDef.startsWith('Dynamic') && refDef !== 'DynamicString';
    });
    const hasStringSource =
      dynamicOptions.some(opt => getRefDefName(opt) === 'DynamicString') ||
      literalOptions.some(hasStringLeaf);
    const isString =
      !hasNonStringDynamic && hasStringSource && literalOptions.every(isStringOrNullishOption);
    const nestedBehavior = mergeNestedUrlBehaviors(literalOptions, visited, options);
    if (nestedBehavior) {
      return isString
        ? {type: 'DYNAMIC', isString: true, nestedBehavior}
        : {type: 'DYNAMIC', nestedBehavior};
    }
    return isString ? {type: 'DYNAMIC', isString: true} : {type: 'DYNAMIC'};
  }
  if (
    flatOptions.some(opt => isChildListOption(opt, options)) ||
    (flatOptions.some(isArrayOption) &&
      flatOptions.some(opt => hasSingleChildObjectField(opt, options)))
  ) {
    return {type: 'STRUCTURAL'};
  }
  return undefined;
}

function mergePropertyWithCatchall(
  explicitVal: BehaviorNode,
  catchallVal: BehaviorNode,
): BehaviorNode {
  if (explicitVal === CHILD_REF_STATIC_NODE) {
    return CHILD_REF_STATIC_NODE;
  }
  if (explicitVal.type === 'STATIC') {
    return withUrlContext(catchallVal, explicitVal.urlContext);
  }
  if (
    explicitVal.type === 'OBJECT' ||
    explicitVal.type === 'ARRAY' ||
    explicitVal.type === 'DYNAMIC'
  ) {
    return mergeIntersectedBehaviors(explicitVal, catchallVal);
  }
  return explicitVal;
}

const BEHAVIOR_PRECEDENCE: Record<BehaviorNode['type'], number> = {
  ACTION: 5,
  CHECKABLE: 4,
  STRUCTURAL: 3,
  ARRAY: 2,
  OBJECT: 2,
  DYNAMIC: 1,
  STATIC: 0,
};

function mergeIntersectedBehaviors(left: BehaviorNode, right: BehaviorNode): BehaviorNode {
  return withUrlContext(
    mergeIntersectedBehaviorsIgnoringUrl(left, right),
    strictestUrlContext(urlContextOfNode(left), urlContextOfNode(right)),
  );
}

function mergeIntersectedBehaviorsIgnoringUrl(
  left: BehaviorNode,
  right: BehaviorNode,
): BehaviorNode {
  if (left.type === 'STATIC' && right.type === 'STATIC') {
    return left === CHILD_REF_STATIC_NODE || right === CHILD_REF_STATIC_NODE
      ? CHILD_REF_STATIC_NODE
      : {type: 'STATIC'};
  }
  if (left.type === 'STATIC') return right;
  if (right.type === 'STATIC') return left;
  if (left.type === 'OBJECT' && right.type === 'OBJECT') {
    const allKeys = new Set<string>([...Object.keys(left.shape), ...Object.keys(right.shape)]);
    const shape: Record<string, BehaviorNode> = {};
    for (const key of allKeys) {
      const hasLeft = Object.hasOwn(left.shape, key);
      const hasRight = Object.hasOwn(right.shape, key);
      let merged: BehaviorNode | undefined;
      if (hasLeft && hasRight) {
        merged = mergeIntersectedBehaviors(left.shape[key], right.shape[key]);
      } else if (hasLeft) {
        merged = right.catchall
          ? mergePropertyWithCatchall(left.shape[key], right.catchall)
          : left.shape[key];
      } else if (hasRight) {
        merged = left.catchall
          ? mergePropertyWithCatchall(right.shape[key], left.catchall)
          : right.shape[key];
      }
      if (merged !== undefined) {
        shape[key] = merged;
      }
    }
    const catchall =
      left.catchall && right.catchall
        ? mergeIntersectedBehaviors(left.catchall, right.catchall)
        : (left.catchall ?? right.catchall);
    return makeObjectBehavior(shape, catchall);
  }
  if (left.type === 'ARRAY' && right.type === 'ARRAY') {
    const element = mergeIntersectedBehaviors(left.element, right.element);
    return left.templateFallback && right.templateFallback
      ? {type: 'ARRAY', element, templateFallback: true}
      : {type: 'ARRAY', element};
  }
  if (left.type === 'DYNAMIC' && right.type === 'DYNAMIC') {
    const nestedBehavior = combineOptionalBehaviors(left.nestedBehavior, right.nestedBehavior);
    if (left.isBoolean || right.isBoolean) {
      return nestedBehavior
        ? {type: 'DYNAMIC', isBoolean: true, nestedBehavior}
        : {type: 'DYNAMIC', isBoolean: true};
    }
    if (left.isString || right.isString) {
      return nestedBehavior
        ? {type: 'DYNAMIC', isString: true, nestedBehavior}
        : {type: 'DYNAMIC', isString: true};
    }
    return nestedBehavior ? {type: 'DYNAMIC', nestedBehavior} : {type: 'DYNAMIC'};
  }
  if (!hasActiveBehavior(left) && hasActiveBehavior(right)) {
    return right;
  }
  if (!hasActiveBehavior(right) && hasActiveBehavior(left)) {
    return left;
  }
  return BEHAVIOR_PRECEDENCE[right.type] > BEHAVIOR_PRECEDENCE[left.type] ? right : left;
}

function mergeUnionPropertyBehaviors(left: BehaviorNode, right: BehaviorNode): BehaviorNode {
  return withUrlContext(
    mergeUnionPropertyBehaviorsIgnoringUrl(left, right),
    strictestUrlContext(urlContextOfNode(left), urlContextOfNode(right)),
  );
}

function mergeUnionPropertyBehaviorsIgnoringUrl(
  left: BehaviorNode,
  right: BehaviorNode,
): BehaviorNode {
  if (left.type === right.type) {
    if (left.type === 'OBJECT' && right.type === 'OBJECT') {
      return mergeUnionObjectBehaviors([left, right]);
    }
    if (left.type === 'ARRAY' && right.type === 'ARRAY') {
      const element = mergeUnionPropertyBehaviors(left.element, right.element);
      return left.templateFallback || right.templateFallback
        ? {type: 'ARRAY', element, templateFallback: true}
        : {type: 'ARRAY', element};
    }
    if (left.type === 'DYNAMIC' && right.type === 'DYNAMIC') {
      const nestedBehavior = combineOptionalBehaviors(left.nestedBehavior, right.nestedBehavior);
      if (left.isBoolean && right.isBoolean) {
        return nestedBehavior
          ? {type: 'DYNAMIC', isBoolean: true, nestedBehavior}
          : {type: 'DYNAMIC', isBoolean: true};
      }
      if (left.isString && right.isString) {
        return nestedBehavior
          ? {type: 'DYNAMIC', isString: true, nestedBehavior}
          : {type: 'DYNAMIC', isString: true};
      }
      return nestedBehavior ? {type: 'DYNAMIC', nestedBehavior} : {type: 'DYNAMIC'};
    }
    return left === CHILD_REF_STATIC_NODE || right === CHILD_REF_STATIC_NODE
      ? CHILD_REF_STATIC_NODE
      : left;
  }
  if (left.type === 'STRUCTURAL' && right.type === 'ARRAY') {
    return hasActiveBehavior(right.element)
      ? {type: 'ARRAY', element: right.element, templateFallback: true}
      : {type: 'STRUCTURAL'};
  }
  if (left.type === 'ARRAY' && right.type === 'STRUCTURAL') {
    return hasActiveBehavior(left.element)
      ? {type: 'ARRAY', element: left.element, templateFallback: true}
      : {type: 'STRUCTURAL'};
  }
  if (left.type === 'STATIC') {
    return right.type === 'DYNAMIC' ? {type: 'DYNAMIC'} : right;
  }
  if (right.type === 'STATIC') {
    return left.type === 'DYNAMIC' ? {type: 'DYNAMIC'} : left;
  }
  return {type: 'STATIC'};
}

function mergeUnionObjectBehaviors(objects: ObjectBehaviorNode[]): ObjectBehaviorNode {
  const allKeys = new Set<string>();
  for (const obj of objects) {
    for (const key of Object.keys(obj.shape)) {
      allKeys.add(key);
    }
  }
  const mergedShape: Record<string, BehaviorNode> = {};
  for (const key of allKeys) {
    let acc: BehaviorNode | undefined;
    let hasChildRef = false;
    for (const obj of objects) {
      if (Object.hasOwn(obj.shape, key)) {
        const candidate = obj.shape[key];
        if (candidate === CHILD_REF_STATIC_NODE) {
          hasChildRef = true;
        }
        acc = acc === undefined ? candidate : mergeUnionPropertyBehaviors(acc, candidate);
      }
    }
    if (acc !== undefined) {
      mergedShape[key] = acc.type === 'STATIC' && hasChildRef ? CHILD_REF_STATIC_NODE : acc;
    }
  }
  let mergedCatchall: BehaviorNode | undefined;
  if (objects.some(obj => obj.catchall !== undefined)) {
    for (const obj of objects) {
      const candidate = obj.catchall ?? {type: 'STATIC'};
      mergedCatchall =
        mergedCatchall === undefined
          ? candidate
          : mergeUnionPropertyBehaviors(mergedCatchall, candidate);
    }
  }
  return makeObjectBehavior(mergedShape, mergedCatchall);
}

function canObjectSchemaPassKey(
  schema: z.ZodTypeAny | undefined,
  key: string,
  visited = new Set<z.ZodTypeAny>(),
): boolean {
  if (!schema) {
    return true;
  }
  const unwrapped = unwrapZodField(schema);
  for (const s of unwrapped.traversed) {
    if (visited.has(s)) {
      return true;
    }
  }
  const nextVisited = new Set(visited);
  for (const s of unwrapped.traversed) {
    nextVisited.add(s);
  }
  const current = unwrapped.schema;
  const typeName = current?._def?.typeName as string | undefined;
  switch (typeName) {
    case 'ZodObject': {
      const shape = (current as z.AnyZodObject).shape as Record<string, z.ZodTypeAny>;
      if (Object.hasOwn(shape, key)) {
        return true;
      }
      const def = current._def as {unknownKeys?: string; catchall?: z.ZodTypeAny};
      if (def['unknownKeys'] === 'passthrough') {
        return true;
      }
      return Boolean(def['catchall'] && def['catchall']._def?.typeName !== 'ZodNever');
    }
    case 'ZodIntersection': {
      const def = current._def as {left: z.ZodTypeAny; right: z.ZodTypeAny};
      return (
        canObjectSchemaPassKey(def.left, key, nextVisited) &&
        canObjectSchemaPassKey(def.right, key, nextVisited)
      );
    }
    case 'ZodPipeline': {
      const def = current._def as {in: z.ZodTypeAny; out: z.ZodTypeAny};
      const inField = unwrapZodField(def['in']);
      if (inField.hasTransform) {
        const inIsObject = (inField.schema?._def?.typeName as string | undefined) === 'ZodObject';
        return (
          (!inIsObject || canObjectSchemaPassKey(def['in'], key, nextVisited)) &&
          canObjectSchemaPassKey(def['out'], key, nextVisited)
        );
      }
      return (
        canObjectSchemaPassKey(def['in'], key, nextVisited) &&
        canObjectSchemaPassKey(def['out'], key, nextVisited)
      );
    }
    case 'ZodUnion':
    case 'ZodDiscriminatedUnion': {
      const opts = getUnionOptions(current) ?? [];
      return opts.some(opt => canObjectSchemaPassKey(opt, key, nextVisited));
    }
    default:
      return true;
  }
}

function allowsUnknownObjectKeys(
  schema: z.ZodTypeAny | undefined,
  visited = new Set<z.ZodTypeAny>(),
): boolean {
  return canObjectSchemaPassKey(schema, '__a2ui_unknown_key_probe__', visited);
}

function getArrayElementSchema(schema: z.ZodTypeAny | undefined): z.ZodTypeAny | undefined {
  if (!schema) {
    return undefined;
  }
  const current = unwrapZodField(schema).schema;
  return (current?._def?.typeName as string | undefined) === 'ZodArray'
    ? (current._def.type as z.ZodTypeAny)
    : undefined;
}

function filterPipedBehavior(
  behavior: BehaviorNode,
  inSchema: z.ZodTypeAny | undefined,
  outSchema: z.ZodTypeAny | undefined,
  visited: Set<z.ZodTypeAny>,
  ignoreInConstraints = false,
): BehaviorNode {
  if (behavior.type === 'OBJECT') {
    const shape: Record<string, BehaviorNode> = {};
    for (const [key, propBehavior] of Object.entries(behavior.shape)) {
      if (
        (ignoreInConstraints || canObjectSchemaPassKey(inSchema, key, visited)) &&
        canObjectSchemaPassKey(outSchema, key, visited)
      ) {
        shape[key] = propBehavior;
      }
    }
    const catchall =
      behavior.catchall &&
      (ignoreInConstraints || allowsUnknownObjectKeys(inSchema, visited)) &&
      allowsUnknownObjectKeys(outSchema, visited)
        ? behavior.catchall
        : undefined;
    return makeObjectBehavior(shape, catchall);
  }
  if (behavior.type === 'ARRAY') {
    const element = filterPipedBehavior(
      behavior.element,
      getArrayElementSchema(inSchema),
      getArrayElementSchema(outSchema),
      visited,
      ignoreInConstraints,
    );
    return withUrlContext(
      behavior.templateFallback
        ? {type: 'ARRAY', element, templateFallback: true}
        : {type: 'ARRAY', element},
      behavior.urlContext,
    );
  }
  return behavior;
}

function pipeBehaviors(
  inSchema: z.ZodTypeAny,
  outSchema: z.ZodTypeAny,
  visited: Set<z.ZodTypeAny>,
  options?: ChildRefAnalysisOptions,
): BehaviorNode {
  const inField = unwrapZodField(inSchema);
  const inBehavior = getFieldBehavior(inSchema, visited, options);
  const outBehavior = getFieldBehavior(outSchema, visited, options);
  if (inField.hasTransform) {
    if (!canSchemaHoldObjectOrArray(inSchema) && !hasActiveBehavior(inBehavior)) {
      return inBehavior;
    }
    const combined =
      inBehavior.type === 'OBJECT' || inBehavior.type === 'ARRAY' || !hasActiveBehavior(inBehavior)
        ? mergeIntersectedBehaviors(inBehavior, outBehavior)
        : inBehavior;
    return filterPipedBehavior(combined, inSchema, outSchema, visited, true);
  }
  return filterPipedBehavior(
    mergeIntersectedBehaviors(inBehavior, outBehavior),
    inSchema,
    outSchema,
    visited,
  );
}

function matchObjectVariantUnionBehavior(
  unionOptions: z.ZodTypeAny[],
  visited: Set<z.ZodTypeAny>,
  options?: ChildRefAnalysisOptions,
): BehaviorNode {
  const nonNullish = flattenUnionOptions(unionOptions).filter(opt => {
    const typeName = unwrapZodField(opt).schema?._def?.typeName as string | undefined;
    return typeName !== 'ZodNull' && typeName !== 'ZodUndefined';
  });
  if (nonNullish.length === 0) {
    return {type: 'STATIC'};
  }
  const branchBehaviors = nonNullish.map(opt => getFieldBehavior(opt, visited, options));
  if (branchBehaviors.every((b): b is ObjectBehaviorNode => b.type === 'OBJECT')) {
    return mergeUnionObjectBehaviors(branchBehaviors);
  }
  const arrayBehaviors = branchBehaviors.filter(
    (b): b is Extract<BehaviorNode, {type: 'ARRAY'}> => b.type === 'ARRAY',
  );
  if (
    arrayBehaviors.length > 0 &&
    branchBehaviors.every(b => b.type === 'ARRAY' || b.type === 'STATIC')
  ) {
    const merged = arrayBehaviors
      .slice(1)
      .reduce<BehaviorNode>((acc, cur) => mergeUnionPropertyBehaviors(acc, cur), arrayBehaviors[0]);
    return hasActiveBehavior(merged) ? merged : {type: 'STATIC'};
  }
  const nestedBehavior = mergeContainerUrlBehaviors(branchBehaviors);
  if (nestedBehavior) {
    return {type: 'STATIC', nestedBehavior};
  }
  return {type: 'STATIC'};
}

function scrapeObjectShape(
  objShape: Record<string, z.ZodTypeAny>,
  visited: Set<z.ZodTypeAny>,
  options?: ChildRefAnalysisOptions,
): Record<string, BehaviorNode> {
  const shape: Record<string, BehaviorNode> = {};
  for (const [key, value] of Object.entries(objShape)) {
    const behavior = getFieldBehavior(value, visited, options);
    shape[key] =
      behavior.type === 'STATIC' && isSingleChildPropertySchema(key, value, options)
        ? CHILD_REF_STATIC_NODE
        : behavior;
  }
  return shape;
}

/**
 * Recursively maps a Zod schema to its corresponding BehaviorNode.
 *
 * @param type Zod schema to inspect.
 * @param visited Set of already visited schemas on the current branch for cycle detection.
 * @param options Optional child-reference analysis options.
 * @return Behavior node representing runtime handling for the schema.
 */
function getFieldBehavior(
  type: z.ZodTypeAny | undefined,
  visited = new Set<z.ZodTypeAny>(),
  options?: ChildRefAnalysisOptions,
  inArray = false,
): BehaviorNode {
  const behavior = getFieldBehaviorIgnoringUrl(type, visited, options, inArray);
  return withUrlContext(behavior, type ? urlContextOf(type) : undefined);
}

function getFieldBehaviorIgnoringUrl(
  type: z.ZodTypeAny | undefined,
  visited = new Set<z.ZodTypeAny>(),
  options?: ChildRefAnalysisOptions,
  inArray = false,
): BehaviorNode {
  if (!type) {
    return {type: 'STATIC'};
  }
  const field = unwrapZodField(type);
  for (const s of field.traversed) {
    if (visited.has(s)) {
      return {type: 'STATIC'};
    }
  }
  const nextVisited = new Set(visited);
  for (const s of field.traversed) {
    nextVisited.add(s);
  }

  const defName = field.firstRefDefName || getRefDefName(type);

  if (isCheckableField(type, field)) {
    return {type: 'CHECKABLE'};
  }

  if (defName === 'Action') {
    return {type: 'ACTION'};
  }

  const current = field.schema;
  if (!current?._def) {
    return {type: 'STATIC'};
  }

  const unionOptions = getUnionOptions(current);
  const marksOuterChildList =
    (field.refs.has('child-list') ||
      hasChildRefKind(type, 'child-list') ||
      defName === 'ChildList' ||
      Boolean(defName && options?.childListRefNames?.has(defName))) &&
    canSchemaHoldListRef(type, options);

  if (!unionOptions && marksOuterChildList) {
    return {type: 'STRUCTURAL'};
  }

  const typeName = current._def.typeName as string;

  if (isDynamicDef(defName, typeName)) {
    if (isDynamicBooleanSchema(type) || defName === 'DynamicBoolean') {
      return {type: 'DYNAMIC', isBoolean: true};
    }
    if (defName === 'DynamicString') {
      return {type: 'DYNAMIC', isString: true};
    }
    return {type: 'DYNAMIC'};
  }

  if (typeName === 'ZodPipeline') {
    const def = current._def as {in: z.ZodTypeAny; out: z.ZodTypeAny};
    const merged = pipeBehaviors(def['in'], def['out'], nextVisited, options);
    return merged.type === 'STRUCTURAL' && !canSchemaHoldListRef(current, options)
      ? {type: 'STATIC'}
      : merged;
  }

  if (typeName === 'ZodIntersection') {
    const def = current._def as {left: z.ZodTypeAny; right: z.ZodTypeAny};
    const merged = mergeIntersectedBehaviors(
      getFieldBehavior(def.left, nextVisited, options, inArray),
      getFieldBehavior(def.right, nextVisited, options, inArray),
    );
    return merged.type === 'STRUCTURAL' && !canSchemaHoldListRef(current, options)
      ? {type: 'STATIC'}
      : merged;
  }

  // Structural matching for A2UI primitives and variant unions using typeName to avoid dual-module instanceof issues
  if (unionOptions) {
    const unionBehavior =
      matchUnionBehavior(unionOptions, nextVisited, options) ??
      (marksOuterChildList ? ({type: 'STRUCTURAL'} as const) : undefined);
    if (unionBehavior) {
      if (unionBehavior.type === 'STRUCTURAL') {
        const flatOptions = flattenUnionOptions(unionOptions);
        let mergedElement: BehaviorNode | undefined;
        for (const opt of flatOptions) {
          if (!isChildListOption(opt, options) && isArrayOption(opt)) {
            const branchBehavior = getFieldBehavior(opt, nextVisited, options);
            if (branchBehavior.type === 'ARRAY') {
              mergedElement =
                mergedElement === undefined
                  ? branchBehavior.element
                  : mergeUnionPropertyBehaviors(mergedElement, branchBehavior.element);
            }
          }
        }
        if (mergedElement && hasActiveBehavior(mergedElement)) {
          return {type: 'ARRAY', element: mergedElement, templateFallback: true};
        }
      }
      return unionBehavior;
    }
    return matchObjectVariantUnionBehavior(unionOptions, nextVisited, options);
  }

  // Recursive array scraping
  if (typeName === 'ZodArray') {
    return {
      type: 'ARRAY',
      element: getFieldBehavior(current._def.type as z.ZodTypeAny, nextVisited, options, true),
    };
  }

  if (typeName === 'ZodRecord') {
    const valueType = (current._def as {valueType?: z.ZodTypeAny})['valueType'];
    return makeObjectBehavior(
      {},
      valueType ? getFieldBehavior(valueType, nextVisited, options) : undefined,
    );
  }

  // Recursive object scraping
  if (typeName === 'ZodObject') {
    if (!inArray && isTemplateRefObject(current)) {
      return {type: 'STRUCTURAL'};
    }
    const rawShape = (current as z.AnyZodObject).shape as Record<string, z.ZodTypeAny>;
    const rawCatchall = (current._def as {catchall?: z.ZodTypeAny})['catchall'];
    const catchall =
      rawCatchall && (rawCatchall._def?.typeName as string | undefined) !== 'ZodNever'
        ? getFieldBehavior(rawCatchall, nextVisited, options)
        : undefined;
    return makeObjectBehavior(scrapeObjectShape(rawShape, nextVisited, options), catchall);
  }

  // Fallback
  return {type: 'STATIC'};
}

/** Types recognized as dynamic data bindings or expression function calls. */
type DynamicTypes =
  | DataBinding
  | FunctionCall
  | {'@path': string}
  | {path: string}
  | {call: string; catalogId?: string; args?: Record<string, unknown>; returnType?: string}
  | {'@call': string; catalogId?: string; args?: Record<string, unknown>; returnType?: string};

/** Types recognized as user actions or function call events. */
type ActionLike =
  | Action
  // The v1.0 `FunctionCall` schema infers as `any`, so its action variant is
  // `{functionCall?: any}` and needs its own entry.
  | V1Action
  | {event: {name: string; context?: Record<string, unknown>}}
  | {functionCall: {call: string; catalogId?: string; args?: Record<string, unknown>}}
  | {functionCall: {'@call': string; catalogId?: string; args?: Record<string, unknown>}};

/**
 * Evaluates to true for object types with a string index signature, such as
 * `Record<string, unknown>`. Every object type is assignable to the weak
 * `{functionCall?: any}` member of `ActionLike`, so these are checked
 * separately: they carry data, not an action.
 */
type HasStringIndex<T> = string extends keyof T ? true : false;

/**
 * Strips `DynamicTypes` branches from `T` while keeping `any` and string-indexed
 * data objects such as `Record<string, unknown>` intact.
 */
type StripDynamic<T> = 0 extends 1 & T
  ? T
  : T extends unknown
    ? HasStringIndex<T> extends true
      ? T
      : T extends DynamicTypes
        ? never
        : T
    : never;

/**
 * Removes string-indexed object members such as `Record<string, unknown>` from
 * a union before checking whether any remaining branch is a dynamic binding.
 */
type StripStringIndex<T> = T extends unknown ? (HasStringIndex<T> extends true ? never : T) : never;

type IsDynamicShape<T> = [T] extends [never]
  ? false
  : ({path: string} extends T ? true : false) extends true
    ? true
    : ({'@path': string} extends T ? true : false) extends true
      ? true
      : ({call: string} extends T ? true : false) extends true
        ? true
        : ({'@call': string} extends T ? true : false) extends true
          ? true
          : DataBinding extends T
            ? true
            : FunctionCall extends T
              ? true
              : false;

/** Evaluates to true if type T can contain a dynamic binding. */
type IsDynamic<T> = 0 extends 1 & T
  ? true
  : unknown extends T
    ? false
    : IsDynamicShape<StripStringIndex<NonNullable<T>>>;

/**
 * Evaluates to true if type T is a child list, which can be a template as well as a list of
 * component ids. A plain list of strings is not one: the binder resolves only properties
 * declared as child lists.
 */
type IsChildList<T> = [NonNullable<T>] extends [ChildList]
  ? Extract<ChildList, {componentId: string}> extends NonNullable<T>
    ? true
    : false
  : false;

/**
 * Resolved reference to a child component with its unique identifier and data context path.
 */
export interface ResolvedChildRef {
  /** Unique identifier of the referenced child component. */
  id: string;
  /** Base data model path scoped to this child component instance. */
  basePath: string;
}

/**
 * Maps raw Zod inferred types to their resolved runtime equivalents.
 *
 * A property marked as a URL (see `mediaUrl()`) resolves to `string | undefined`,
 * since the URL security policy may block its value.
 *
 * For example, an `Action` object becomes a callable `() => Promise<void>` function. The
 * binder walks lists and objects, so an action, binding or child list inside them resolves
 * too, as at the top level.
 */
export type ResolveA2uiProp<T> = ResolveUrlBranches<ResolveNonUrlProp<T>>;

type ResolveNonUrlProp<T> = 0 extends 1 & T
  ? T
  : unknown extends T
    ? unknown
    : [NonNullable<T>] extends [ActionLike]
      ? HasStringIndex<NonNullable<T>> extends true
        ? StripDynamic<T>
        : ((options?: ActionDispatchOptions) => Promise<void>) | Extract<T, undefined>
      : IsChildList<T> extends true
        ? (string | ResolvedChildRef)[] | Extract<T, undefined>
        : IsDynamic<T> extends true
          ? [StripDynamic<NonNullable<T>>] extends [never]
            ? unknown
            : StripDynamic<T>
          : ResolveNested<T>;

/**
 * Resolves the items of a list and the properties of an object, as the binder does.
 *
 * A check rule or a list of them is left as it is, since the binder hands it on unresolved,
 * and so is an object with a string index signature, which carries data. A value bound to
 * the data model is not walked either: the binder hands on the value the model holds.
 */
type ResolveNested<T> = T extends CheckRule | V1CheckRule | readonly (CheckRule | V1CheckRule)[]
  ? T
  : T extends string
    ? T
    : T extends readonly (infer Item)[]
      ? IsUrlString<Item> extends true
        ? string[]
        : ResolveA2uiProp<Item>[]
      : T extends (...args: never[]) => unknown
        ? T
        : T extends object
          ? HasStringIndex<T> extends true
            ? T
            : {[K in keyof T]: ResolveA2uiProp<T[K]>} & GenerateSetters<T>
          : T;

/**
 * Generates two-way binding setters for dynamic properties.
 *
 * For example, a `value: DynamicString` property produces a `setValue(val: string)` setter.
 * A property declared as a binding with no literal branch has no such value type, so its setter
 * falls back to `unknown`.
 */
export type GenerateSetters<T> = {
  [K in keyof T as IsDynamic<T[K]> extends true ? `set${Capitalize<string & K>}` : never]-?: (
    value: [StripDynamic<NonNullable<T[K]>>] extends [never]
      ? unknown
      : StripDynamic<NonNullable<T[K]>>,
  ) => void;
};

/**
 * Fully resolved component properties, setters, and validation flags.
 *
 * Used by framework adapters (such as createReactComponent) to provide
 * strongly-typed props to component views.
 */
export type ResolveA2uiProps<T> = (T extends object
  ? {
      [K in keyof T]: ResolveA2uiProp<T[K]>;
    }
  : T) &
  GenerateSetters<T> & {
    isValid?: boolean;
    validationErrors?: string[];
    validationResults?: Array<{
      valid: boolean;
      message: string;
      code?: string;
      severity: 'error' | 'warning' | 'info';
    }>;
    accessibility?: ResolvedAccessibility;
    /** The v1.0 accessibility attributes, resolved. */
    '@accessibility'?: ResolvedAccessibility;
  };

/** Resolved accessibility attributes of a component. */
export interface ResolvedAccessibility {
  label?: string;
  description?: string;
  live?: 'off' | 'polite' | 'assertive';
  hidden?: boolean;
}

/**
 * Finalizes a component's resolved props: removes raw v1.0 `@checks` rules
 * (which the binder has already evaluated into `isValid`, `validationErrors`,
 * and `validationResults`) and, if `mirrorsAccessibility` is set, mirrors
 * `@accessibility` onto `accessibility`.
 *
 * @param resolved The resolved props, if any.
 * @param mirrorsAccessibility Whether the component's schema leaves
 *   `accessibility` free for the mirror, by declaring no custom property of
 *   that name.
 * @return The finalized resolved props.
 */
function finalizeResolvedProps(
  resolved: unknown,
  mirrorsAccessibility: boolean,
): Record<string, unknown> {
  if (!resolved || typeof resolved !== 'object') return {};
  const {[AT_CHECKS]: _checks, ...rest} = resolved as Record<string, unknown>;
  if (mirrorsAccessibility && AT_ACCESSIBILITY in rest) {
    rest['accessibility'] = rest[AT_ACCESSIBILITY];
  }
  return rest;
}

/**
 * The maximum number of children materialized by dynamic ChildList templates.
 * Prevents unbounded resource consumption (CWE-400) when bound to massive arrays.
 */
export const MAX_DYNAMIC_CHILD_LIST_SIZE = 10_000;

/**
 * Safely bounds array length for dynamic child lists to prevent unbounded memory allocation.
 * Returns an array of at most MAX_DYNAMIC_CHILD_LIST_SIZE items.
 */
export function getSafeChildList<T = unknown>(value: unknown): T[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return (
    value.length > MAX_DYNAMIC_CHILD_LIST_SIZE ? value.slice(0, MAX_DYNAMIC_CHILD_LIST_SIZE) : value
  ) as T[];
}

/**
 * Reactive property binder transforming raw A2UI component JSON into strongly-typed resolved props.
 *
 * Connects component properties to the data context, resolves dynamic bindings,
 * actions, structural templates, and validation checks.
 *
 * @template T Component property interface.
 */
export class GenericBinder<T> {
  private dataListeners: (() => void)[] = [];
  private propsListeners: ((props: T) => void)[] = [];
  /** Snapshot of currently resolved properties. */
  private currentProps: Partial<T> = {};
  private compUnsub?: () => void;
  private isConnected = false;

  private context: ComponentContext;
  private behaviorTree: BehaviorNode;
  /**
   * Whether `@accessibility` is mirrored onto `accessibility`. Decided by the
   * schema, not the payload, so that a custom `accessibility` property the
   * payload omits is not filled with the accessibility attributes.
   */
  private readonly mirrorsAccessibility: boolean;
  // Actions resolve to closures, which downstream value comparison cannot
  // inspect; reusing the closure while the raw payload is unchanged keeps
  // unchanged action props reference-identical across rebuilds.
  private actionClosures = new Map<
    string,
    {raw: unknown; closure: (options?: ActionDispatchOptions) => Promise<void>}
  >();
  private prevActionClosures?: Map<
    string,
    {raw: unknown; closure: (options?: ActionDispatchOptions) => Promise<void>}
  >;

  /**
   * Creates a new binder for the given component context and schema.
   *
   * @param context Component context providing state and event dispatching.
   * @param schema Zod schema defining the component properties.
   * @param options Optional child-reference analysis options overriding protocol-version defaults.
   */
  constructor(context: ComponentContext, schema: z.ZodTypeAny, options?: ChildRefAnalysisOptions) {
    this.context = context;
    const resolvedOptions =
      options ??
      resolveChildRefOptions(
        context.componentModel?.catalog?.protocolVersion ??
          context.dataContext?.surface?.protocolVersion ??
          context.dataContext?.surface?.defaultCatalog?.protocolVersion,
      );
    const behaviorTree = scrapeComponentBehavior(schema, resolvedOptions);
    this.behaviorTree =
      behaviorTree.type === 'OBJECT'
        ? withUrlPropertyOverrides(behaviorTree, context)
        : behaviorTree;
    this.mirrorsAccessibility = !componentMixinLayout(schema).customKeys.has('accessibility');
    this.resolveInitialProps();
  }

  private resolveInitialProps() {
    const props = this.context.componentModel.properties;
    const resolved = this.resolveAndBind(props, this.behaviorTree, [], true);
    this.currentProps = finalizeResolvedProps(resolved, this.mirrorsAccessibility) as Partial<T>;
  }

  private connect() {
    if (this.isConnected) return;
    this.isConnected = true;
    const sub = this.context.componentModel.onUpdated?.subscribe(() => {
      this.rebuildAllBindings();
    });
    this.compUnsub = sub ? () => sub.unsubscribe() : undefined;
    this.rebuildAllBindings();
  }

  private rebuildAllBindings() {
    this.dataListeners.forEach(l => l());
    this.dataListeners = [];

    const props = this.context.componentModel.properties;

    // Rebuild from an empty snapshot and a fresh action closure cache so
    // properties and actions omitted by the update are evicted.
    this.currentProps = {};
    this.prevActionClosures = this.actionClosures;
    this.actionClosures = new Map();
    let resolved: unknown;
    try {
      resolved = this.resolveAndBind(props, this.behaviorTree, [], false);
    } finally {
      this.prevActionClosures = undefined;
    }
    this.currentProps = finalizeResolvedProps(resolved, this.mirrorsAccessibility) as Partial<T>;

    this.notify();
  }

  private bindDynamicValue(
    value: unknown,
    path: string[],
    isSync: boolean,
    isBoolean?: boolean,
    isString?: boolean,
    urlContext?: UrlContextAnnotation,
    nestedBehavior?: BehaviorNode,
  ): unknown {
    const coerce = isBoolean
      ? coerceDynamicBoolean
      : isUrlContext(urlContext) || nestedBehavior !== undefined
        ? (v: unknown) => {
            let next = v;
            if (isUrlContext(urlContext)) {
              next = this.filterUrl(next, path, urlContext);
            }
            if (nestedBehavior !== undefined) {
              next = this.filterNestedUrls(next, path, nestedBehavior);
            }
            return next;
          }
        : isString
          ? coerceDynamicString
          : (v: unknown) => v;
    const bound = this.context.dataContext.subscribeDynamicValue(value, newVal => {
      this.updateDeepValue(path, coerce(newVal));
      this.notify();
    });

    if (!isSync) {
      this.dataListeners.push(() => bound.unsubscribe());
    } else {
      bound.unsubscribe();
    }
    return coerce(bound.value);
  }

  /**
   * Passes a resolved value of a URL property through the surface's URL
   * security policy. Components receive the result and don't check it again,
   * which keeps a rewritten URL (such as a proxy URL) from being checked
   * against the allowlist a second time.
   *
   * @param value The resolved value.
   * @param path Path of the property within the component's props.
   * @param urlContext How the component uses the URL.
   * @return The URL to use, or `undefined` when it is blocked. Blocked string
   *   elements inside an array are omitted. A value that is not a string (or
   *   array) is returned unchanged.
   */
  private filterUrl(value: unknown, path: string[], urlContext: UrlContext): unknown {
    if (value === undefined || value === null) return value;
    if (Array.isArray(value)) {
      const filtered: unknown[] = [];
      for (let index = 0; index < value.length; index++) {
        const item = value[index];
        if (typeof item === 'string') {
          const allowed = this.context.sanitizeUrl(item, urlContext, {
            propertyName: propertyNameOf([...path, String(index)]),
          });
          if (allowed !== undefined) filtered.push(allowed);
        } else {
          filtered.push(this.filterUrl(item, [...path, String(index)], urlContext));
        }
      }
      return filtered;
    }
    if (typeof value !== 'string') return value;
    return this.context.sanitizeUrl(value, urlContext, {propertyName: propertyNameOf(path)});
  }

  /**
   * Recursively filters URL properties inside a resolved container value
   * (array or object) against a scraped `BehaviorNode`. Used for container-level
   * unions combining a `DataBinding` or scalar with a marked array or object.
   */
  private filterNestedUrls(value: unknown, path: string[], behavior: BehaviorNode): unknown {
    if (value === undefined || value === null) return value;
    switch (behavior.type) {
      case 'DYNAMIC':
      case 'STATIC': {
        let next: unknown = value;
        if (isUrlContext(behavior.urlContext)) {
          next = this.filterUrl(next, path, behavior.urlContext);
        }
        if (behavior.nestedBehavior !== undefined) {
          next = this.filterNestedUrls(next, path, behavior.nestedBehavior);
        }
        return next;
      }
      case 'ARRAY': {
        if (!Array.isArray(value)) {
          return isUrlContext(behavior.urlContext)
            ? this.filterUrl(value, path, behavior.urlContext)
            : value;
        }
        const elementUrlCtx =
          behavior.element.type === 'DYNAMIC' || behavior.element.type === 'STATIC'
            ? behavior.element.urlContext
            : undefined;
        if (isUrlContext(elementUrlCtx)) {
          const filtered: unknown[] = [];
          for (let index = 0; index < value.length; index++) {
            const item = value[index];
            if (typeof item === 'string') {
              const allowed = this.context.sanitizeUrl(item, elementUrlCtx, {
                propertyName: propertyNameOf([...path, String(index)]),
              });
              if (allowed !== undefined) filtered.push(allowed);
            } else {
              filtered.push(
                this.filterNestedUrls(item, [...path, String(index)], behavior.element),
              );
            }
          }
          return filtered;
        }
        return value.map((item, index) =>
          this.filterNestedUrls(item, [...path, String(index)], behavior.element),
        );
      }
      case 'OBJECT': {
        if (typeof value !== 'object' || Array.isArray(value)) return value;
        const record = value as Record<string, unknown>;
        const out: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(record)) {
          const propBehavior = Object.hasOwn(behavior.shape, k)
            ? behavior.shape[k]
            : behavior.catchall;
          out[k] = propBehavior ? this.filterNestedUrls(v, [...path, k], propBehavior) : v;
        }
        return out;
      }
      default:
        return value;
    }
  }

  /**
   * Synchronously evaluates dynamic expressions within a nested object tree.
   *
   * Traverses objects and arrays, resolving JSON pointer paths and function calls
   * against the current data context without creating persistent reactive subscriptions.
   *
   * @param val Raw value, nested object, or dynamic expression to evaluate.
   * @param depth Current recursion depth, bounded by MAX_DYNAMIC_VALUE_DEPTH.
   * @return Evaluated data structure with dynamic expressions resolved.
   */
  private resolveDeepSync(val: unknown, depth = 0): unknown {
    if (typeof val !== 'object' || val === null) return val;
    if (depth > MAX_DYNAMIC_VALUE_DEPTH) return undefined;

    if ('path' in val || 'call' in val || '@path' in val || '@call' in val) {
      return this.context.dataContext.resolveDynamicValue(val, depth);
    }
    if (Array.isArray(val)) return val.map(item => this.resolveDeepSync(item, depth + 1));
    const res: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val)) {
      res[k] = this.resolveDeepSync(v, depth + 1);
    }
    return res;
  }

  private bindAction(
    value: unknown,
    path: string[],
  ): (options?: ActionDispatchOptions) => Promise<void> {
    const cacheKey = path.join('/');
    const cached = this.actionClosures.get(cacheKey) ?? this.prevActionClosures?.get(cacheKey);
    if (cached && jsonEquals(cached.raw, value)) {
      this.actionClosures.set(cacheKey, cached);
      return cached.closure;
    }
    const closure = async (options?: ActionDispatchOptions) => {
      if (!value || typeof value !== 'object') {
        return;
      }
      const valObj = value as Record<string, unknown>;
      const isFunctionCall =
        Boolean(valObj.functionCall && typeof valObj.functionCall === 'object') ||
        'call' in valObj ||
        '@call' in valObj;
      if (isFunctionCall) {
        await this.context.dataContext.resolveAction(value as Action | Record<string, unknown>, {
          userActivation: true,
        });
        return;
      }
      let resolved = this.context.dataContext.resolveAction(
        value as Action | Record<string, unknown>,
        {userActivation: true},
      );
      // An event action whose entries wait on asynchronous calls resolves to
      // a Promise, which settles to `undefined` when an entry failed. A
      // synchronous one is dispatched without waiting.
      if (isThenable(resolved)) {
        resolved = await resolved;
      }
      if (resolved === undefined) {
        return;
      }
      await this.context.dispatchAction(resolved as Action, options?.metadata);
    };
    this.actionClosures.set(cacheKey, {raw: value, closure});
    return closure;
  }

  private mapTemplateChildren(
    rawArray: unknown,
    templateComponentId: string,
    templatePath: string,
  ): ResolvedChildRef[] {
    const arr = getSafeChildList(rawArray);
    const listContext = this.context.dataContext.nested(templatePath);
    return arr.map((_, i) => ({
      id: templateComponentId,
      basePath: listContext.nested(String(i)).path,
    }));
  }

  private bindStructuralTemplate(
    value: unknown,
    path: string[],
    isSync: boolean,
  ): ResolvedChildRef[] | unknown {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return value;
    }

    const templateObj = value as Record<string, unknown>;
    const templatePath = typeof templateObj.path === 'string' ? templateObj.path : undefined;
    const templateComponentId =
      typeof templateObj.componentId === 'string' ? templateObj.componentId : undefined;

    if (!templatePath || !templateComponentId) {
      return value;
    }

    const atLeastV10 = this.context.dataContext.atLeastV10;
    const binding = atLeastV10 ? {'@path': templatePath} : {path: templatePath};
    const bound = this.context.dataContext.subscribeDynamicValue(binding, newVal => {
      const resolvedChildren = this.mapTemplateChildren(newVal, templateComponentId, templatePath);
      this.updateDeepValue(path, resolvedChildren);
      this.notify();
    });

    if (!isSync) {
      this.dataListeners.push(() => bound.unsubscribe());
    } else {
      bound.unsubscribe();
    }

    return this.mapTemplateChildren(bound.value, templateComponentId, templatePath);
  }

  private extractValidationResult(
    val: unknown,
    explicitRuleMessage?: string,
    fallbackMessage = 'Validation failed',
  ): {valid: boolean; message: string; code?: string; severity: 'error' | 'warning' | 'info'} {
    if (typeof val === 'object' && val !== null && 'valid' in val) {
      const rec = val as {valid: unknown; message?: unknown; code?: unknown; severity?: unknown};
      const customMessage = rec.message;
      const severity =
        rec.severity === 'warning' || rec.severity === 'info' ? rec.severity : 'error';
      const code = typeof rec.code === 'string' ? rec.code : undefined;
      const message =
        explicitRuleMessage !== undefined
          ? explicitRuleMessage
          : customMessage !== undefined && customMessage !== null
            ? String(customMessage)
            : fallbackMessage;
      return {
        valid: rec.valid === true,
        message,
        ...(code !== undefined ? {code} : {}),
        severity,
      };
    }
    return {
      valid: Boolean(val),
      message: explicitRuleMessage ?? fallbackMessage,
      severity: 'error',
    };
  }

  private bindCheckable(
    value: unknown,
    path: string[],
    isSync: boolean,
    initialTarget?: Record<string, unknown>,
  ): unknown {
    const rules = Array.isArray(value) ? value : [];
    const ruleResults: {
      valid: boolean;
      message: string;
      code?: string;
      severity: 'error' | 'warning' | 'info';
    }[] = rules.map(() => ({
      valid: true,
      message: '',
      severity: 'error',
    }));

    const computeValidationState = () => {
      const errors = ruleResults
        .filter(r => !r.valid && r.severity === 'error')
        .map(r => r.message);
      const failedResults = ruleResults.filter(r => !r.valid);
      return {
        isValid: errors.length === 0,
        validationErrors: errors,
        validationResults: failedResults,
      };
    };
    const parentPath = path.slice(0, -1);
    const applyValidationState = () => {
      const state = computeValidationState();
      this.updateDeepValue([...parentPath, 'isValid'], state.isValid);
      this.updateDeepValue([...parentPath, 'validationErrors'], state.validationErrors);
      this.updateDeepValue([...parentPath, 'validationResults'], state.validationResults);
    };
    const updateValidationState = () => {
      applyValidationState();
      this.notify();
    };

    rules.forEach((rule: unknown, index: number) => {
      const ruleObj =
        typeof rule === 'object' && rule !== null ? (rule as Record<string, unknown>) : undefined;
      const condition = ruleObj && ruleObj.condition !== undefined ? ruleObj.condition : rule;
      const ruleMessage = typeof ruleObj?.message === 'string' ? ruleObj.message : undefined;
      // An explicit rule message overrides the message a condition function
      // returns. A path-bound check reads a result the agent or application
      // wrote, whose message carries the finding, so there the rule message
      // is only the fallback.
      const explicitMessage = this.isPathBoundCondition(condition) ? undefined : ruleMessage;
      const fallbackMessage = ruleMessage ?? 'Validation failed';
      ruleResults[index].message = fallbackMessage;

      if (this.context.dataContext.atLeastV10) {
        this.bindCheckCondition(
          condition,
          isSync,
          result => {
            ruleResults[index] = result;
          },
          updateValidationState,
          explicitMessage,
          fallbackMessage,
        );
        return;
      }

      const bound = this.context.dataContext.subscribeDynamicValue(condition, newVal => {
        ruleResults[index] = this.extractValidationResult(newVal, explicitMessage, fallbackMessage);
        updateValidationState();
      });

      if (!isSync) {
        this.dataListeners.push(() => bound.unsubscribe());
      } else {
        bound.unsubscribe();
      }

      ruleResults[index] = this.extractValidationResult(
        bound.value,
        explicitMessage,
        fallbackMessage,
      );
    });

    // Set initial state directly on the enclosing object being built so
    // rebuilding `this.currentProps` from `resolved` preserves validation
    // state at root, nested object, and array-element levels.
    if (initialTarget) {
      const state = computeValidationState();
      initialTarget.isValid = state.isValid;
      initialTarget.validationErrors = state.validationErrors;
      initialTarget.validationResults = state.validationResults;
    }

    return value;
  }

  /**
   * Binds the condition of one check rule on a v1.0 surface.
   *
   * While the condition waits on an asynchronous call, such as a function
   * call routed to the agent, the rule is pending and counts as valid. When
   * the call settles the rule is evaluated; if the call failed the rule is
   * invalid. Either way subscribers are notified.
   *
   * @param condition The rule's condition.
   * @param isSync Whether the binding is resolved once, without subscriptions.
   * @param setResult Stores the rule's result.
   * @param onUpdate Recomputes the validation state and notifies subscribers.
   * @param explicitMessage Message that overrides the one the condition returns.
   * @param fallbackMessage Message used when the condition returns none.
   */
  private bindCheckCondition(
    condition: unknown,
    isSync: boolean,
    setResult: (result: CheckRuleResult) => void,
    onUpdate: () => void,
    explicitMessage: string | undefined,
    fallbackMessage: string,
  ): void {
    const sig = resolveSignalKeepingPending(this.context.dataContext, condition);
    let active = !isSync;
    let current: unknown;
    const apply = (value: unknown, notify: boolean) => {
      current = value;
      const settled = settleDeep(value);
      if (isThenable(settled)) {
        setResult({valid: true, message: fallbackMessage, severity: 'error'});
        Promise.resolve(settled).then(
          settledValue => {
            if (!active || current !== value) return;
            setResult(this.checkResultOf(settledValue, explicitMessage, fallbackMessage));
            onUpdate();
          },
          () => {
            if (!active || current !== value) return;
            setResult({valid: false, message: fallbackMessage, severity: 'error'});
            onUpdate();
          },
        );
      } else {
        setResult(this.checkResultOf(settled, explicitMessage, fallbackMessage));
      }
      if (notify) onUpdate();
    };

    if (isSync) {
      apply(peekValue(sig), false);
      sig.unsubscribe?.();
      return;
    }
    let initial = true;
    const dispose = effect(() => {
      const value = getValue(sig);
      if (!initial) apply(value, true);
    });
    initial = false;
    apply(peekValue(sig), false);
    this.dataListeners.push(() => {
      active = false;
      dispose();
      sig.unsubscribe?.();
    });
  }

  /** The result of a check rule whose condition settled to `value`. */
  private checkResultOf(
    value: unknown,
    explicitMessage: string | undefined,
    fallbackMessage: string,
  ): CheckRuleResult {
    if (findFailedArgument(value)) {
      return {valid: false, message: fallbackMessage, severity: 'error'};
    }
    return this.extractValidationResult(value, explicitMessage, fallbackMessage);
  }

  /** Whether a check condition is a data binding rather than a function call. */
  private isPathBoundCondition(condition: unknown): boolean {
    if (typeof condition !== 'object' || condition === null) return false;
    const rec = condition as Record<string, unknown>;
    return this.context.dataContext.atLeastV10
      ? typeof rec['@path'] === 'string' && !('@call' in rec)
      : typeof rec['path'] === 'string' && !('call' in rec);
  }

  private getWritableBindingPath(rawPropValue: unknown): string | undefined {
    if (!rawPropValue || typeof rawPropValue !== 'object' || Array.isArray(rawPropValue)) {
      return undefined;
    }
    const rawObj = rawPropValue as Record<string, unknown>;
    const bindingKey = this.context.dataContext.atLeastV10 ? '@path' : 'path';
    const pathVal = rawObj[bindingKey];
    if (
      typeof pathVal === 'string' &&
      (this.context.dataContext.atLeastV10 || !Object.hasOwn(rawObj, 'componentId'))
    ) {
      return pathVal;
    }
    return undefined;
  }

  private bindObject(
    valObj: Record<string, unknown>,
    shape: Record<string, BehaviorNode>,
    path: string[],
    isSync: boolean,
    catchall?: BehaviorNode,
  ): Record<string, unknown> {
    const result: Record<string, unknown> = {};

    // 1. Resolve all provided properties
    for (const [k, v] of Object.entries(valObj)) {
      const childBehavior = Object.hasOwn(shape, k) ? shape[k] : (catchall ?? {type: 'STATIC'});
      result[k] = this.resolveAndBind(v, childBehavior, [...path, k], isSync, result);
    }

    // 2. Ensure all dynamic setters exist, even if the property wasn't provided in the payload
    for (const [k, childBehavior] of Object.entries(shape)) {
      if (childBehavior.type === 'DYNAMIC') {
        const setterName = `set${k.charAt(0).toUpperCase() + k.slice(1)}`;
        const rawPropValue = valObj[k];
        result[setterName] = (newValue: unknown) => {
          const pathVal = this.getWritableBindingPath(rawPropValue);
          if (pathVal !== undefined) {
            this.context.dataContext.set(pathVal, newValue);
          }
        };
      }
    }

    if (catchall?.type === 'DYNAMIC') {
      for (const [k, v] of Object.entries(valObj)) {
        if (!Object.hasOwn(shape, k) && k.length > 0) {
          const pathVal = this.getWritableBindingPath(v);
          if (pathVal !== undefined) {
            const setterName = `set${k.charAt(0).toUpperCase() + k.slice(1)}`;
            if (!Object.hasOwn(valObj, setterName)) {
              result[setterName] = (newValue: unknown) => {
                this.context.dataContext.set(pathVal, newValue);
              };
            }
          }
        }
      }
    }

    return result;
  }

  private resolveAndBind(
    value: unknown,
    behavior: BehaviorNode,
    path: string[],
    isSync: boolean,
    parentTarget?: Record<string, unknown>,
  ): unknown {
    if (
      value === undefined ||
      (value === null && !(behavior.type === 'DYNAMIC' && behavior.isBoolean))
    ) {
      return value;
    }

    switch (behavior.type) {
      case 'DYNAMIC':
        return this.bindDynamicValue(
          value,
          path,
          isSync,
          behavior.isBoolean,
          behavior.isString,
          behavior.urlContext,
          behavior.nestedBehavior,
        );

      case 'ACTION':
        if (typeof value !== 'object' || Array.isArray(value)) return value;
        return this.bindAction(value, path);

      case 'STRUCTURAL':
        return this.bindStructuralTemplate(value, path, isSync);

      case 'CHECKABLE':
        if (!Array.isArray(value)) return value;
        return this.bindCheckable(value, path, isSync, parentTarget);

      case 'STATIC': {
        let next: unknown = value;
        if (isUrlContext(behavior.urlContext)) {
          next = this.filterUrl(next, path, behavior.urlContext);
        }
        if (behavior.nestedBehavior !== undefined) {
          next = this.filterNestedUrls(next, path, behavior.nestedBehavior);
        }
        return next;
      }

      case 'ARRAY': {
        if (!Array.isArray(value)) {
          if (isUrlContext(behavior.urlContext)) {
            return this.filterUrl(value, path, behavior.urlContext);
          }
          return behavior.templateFallback
            ? this.bindStructuralTemplate(value, path, isSync)
            : value;
        }
        const elementIsMarkedStaticUrl =
          behavior.element.type === 'STATIC' && isUrlContext(behavior.element.urlContext);
        if (elementIsMarkedStaticUrl) {
          const out: unknown[] = [];
          for (let index = 0; index < value.length; index++) {
            const item = value[index];
            const resolved = this.resolveAndBind(
              item,
              behavior.element,
              [...path, index.toString()],
              isSync,
            );
            if (typeof item === 'string') {
              if (resolved !== undefined) out.push(resolved);
            } else {
              out.push(resolved);
            }
          }
          return out;
        }
        return value.map((item, index) =>
          this.resolveAndBind(item, behavior.element, [...path, index.toString()], isSync),
        );
      }

      case 'OBJECT':
        if (typeof value !== 'object' || Array.isArray(value)) return value;
        return this.bindObject(
          value as Record<string, unknown>,
          behavior.shape,
          path,
          isSync,
          behavior.catchall,
        );
    }
  }

  private updateDeepValue(path: string[], newValue: unknown) {
    const updated = this.cloneAndUpdate(this.currentProps, path, newValue) as Record<
      string,
      unknown
    >;
    if (this.mirrorsAccessibility && path[0] === AT_ACCESSIBILITY && AT_ACCESSIBILITY in updated) {
      updated['accessibility'] = updated[AT_ACCESSIBILITY];
    }
    this.currentProps = updated as Partial<T>;
  }

  private cloneAndUpdate(obj: unknown, path: string[], newValue: unknown): unknown {
    if (path.length === 0) return newValue;
    const [key, ...rest] = path;

    if (Array.isArray(obj)) {
      const newArr = [...obj];
      newArr[Number(key)] = this.cloneAndUpdate(newArr[Number(key)], rest, newValue);
      return newArr;
    } else {
      const record =
        typeof obj === 'object' && obj !== null ? (obj as Record<string, unknown>) : {};
      return {
        ...record,
        [key]: this.cloneAndUpdate(record[key], rest, newValue),
      };
    }
  }

  /**
   * Disposes all active data subscriptions and detaches component listeners.
   */
  dispose() {
    this.actionClosures.clear();
    if (!this.isConnected) return;
    this.isConnected = false;
    this.dataListeners.forEach(l => l());
    this.dataListeners = [];
    if (this.compUnsub) {
      this.compUnsub();
      this.compUnsub = undefined;
    }
  }

  private notify() {
    this.propsListeners.forEach(l => l(this.currentProps as T));
  }

  /**
   * Subscribes to prop change notifications.
   *
   * @param listener Callback invoked whenever resolved properties update.
   * @return A subscription object to unsubscribe.
   */
  subscribe(listener: (props: T) => void) {
    if (this.propsListeners.length === 0) {
      this.connect();
    }
    this.propsListeners.push(listener);

    return {
      unsubscribe: () => {
        this.propsListeners = this.propsListeners.filter(l => l !== listener);
        if (this.propsListeners.length === 0) {
          this.dispose();
        }
      },
    };
  }

  /**
   * Current snapshot of resolved component properties.
   */
  get snapshot() {
    return this.currentProps as T;
  }
}

/** Whether an annotation names a URL context, as opposed to `'none'` or nothing. */
function isUrlContext(annotation: UrlContextAnnotation | undefined): annotation is UrlContext {
  return annotation !== undefined && annotation !== 'none';
}

/** The URL context a behavior node carries, if any. */
function urlContextOfNode(node: BehaviorNode): UrlContextAnnotation | undefined {
  return node.type === 'DYNAMIC' || node.type === 'STATIC' || node.type === 'ARRAY'
    ? node.urlContext
    : undefined;
}

/** Whether any node in a behavior subtree carries a URL context check. */
function hasUrlContext(node: BehaviorNode): boolean {
  switch (node.type) {
    case 'DYNAMIC':
    case 'STATIC':
      return (
        isUrlContext(node.urlContext) ||
        (node.nestedBehavior !== undefined && hasUrlContext(node.nestedBehavior))
      );
    case 'ARRAY':
      return isUrlContext(node.urlContext) || hasUrlContext(node.element);
    case 'OBJECT':
      return (
        (node.catchall !== undefined && hasUrlContext(node.catchall)) ||
        Object.values(node.shape).some(hasUrlContext)
      );
    default:
      return false;
  }
}

function combineOptionalBehaviors(
  left: BehaviorNode | undefined,
  right: BehaviorNode | undefined,
): BehaviorNode | undefined {
  if (!left) return right;
  if (!right) return left;
  return mergeUnionPropertyBehaviors(left, right);
}

function mergeContainerUrlBehaviors(branches: readonly BehaviorNode[]): BehaviorNode | undefined {
  const objectBranches = branches.filter(
    (b): b is ObjectBehaviorNode => b.type === 'OBJECT' && hasUrlContext(b),
  );
  const arrayBranches = branches.filter(
    (b): b is Extract<BehaviorNode, {type: 'ARRAY'}> => b.type === 'ARRAY' && hasUrlContext(b),
  );
  const mergedObject =
    objectBranches.length > 0 ? mergeUnionObjectBehaviors(objectBranches) : undefined;
  const mergedArray =
    arrayBranches.length > 0
      ? arrayBranches
          .slice(1)
          .reduce<BehaviorNode>(
            (acc, cur) => mergeUnionPropertyBehaviors(acc, cur),
            arrayBranches[0],
          )
      : undefined;
  if (mergedObject && mergedArray) {
    return mergeUnionPropertyBehaviors(mergedObject, mergedArray);
  }
  return mergedObject ?? mergedArray;
}

function mergeNestedUrlBehaviors(
  literalOptions: readonly z.ZodTypeAny[],
  visited: Set<z.ZodTypeAny>,
  options?: ChildRefAnalysisOptions,
): BehaviorNode | undefined {
  const branches: BehaviorNode[] = [];
  for (const opt of literalOptions) {
    const typeName = unwrapZodField(opt).schema?._def?.typeName as string | undefined;
    if (
      typeName === 'ZodArray' ||
      typeName === 'ZodObject' ||
      typeName === 'ZodRecord' ||
      typeName === 'ZodIntersection' ||
      typeName === 'ZodPipeline'
    ) {
      const behavior = getFieldBehavior(opt, visited, options);
      if (hasUrlContext(behavior)) {
        branches.push(behavior);
      }
    }
  }
  return mergeContainerUrlBehaviors(branches);
}

/**
 * Attaches a URL context to a behavior node: to a DYNAMIC or STATIC leaf, and
 * to an ARRAY node and its items. Other nodes are returned unchanged.
 *
 * @param node The node.
 * @param urlContext The context to attach, if any.
 * @param replace Whether the context replaces one the node already has (a
 *   host override) instead of combining with it.
 */
function withUrlContext(
  node: BehaviorNode,
  urlContext: UrlContextAnnotation | undefined,
  replace = false,
): BehaviorNode {
  if (urlContext === undefined) return node;
  const current = urlContextOfNode(node);
  const next = replace ? urlContext : strictestUrlContext(current, urlContext);
  switch (node.type) {
    case 'DYNAMIC':
    case 'STATIC':
      return next === current ? node : {...node, urlContext: next};
    case 'ARRAY':
      return {
        ...node,
        urlContext: next,
        element: withUrlContext(node.element, urlContext, replace),
      };
    default:
      return node;
  }
}

/**
 * Writes a property path as `UrlCheckInfo.propertyName` does: dotted, with
 * `[]` for list items, such as `items[].imageUrl`.
 */
function propertyNameOf(path: readonly string[]): string {
  let name = '';
  for (const segment of path) {
    if (/^\d+$/.test(segment)) name += '[]';
    else name += name ? `.${segment}` : segment;
  }
  return name;
}

const warnedInvalidUrlProperties = new WeakMap<object, Set<string>>();

function warnInvalidUrlProperty(
  context: ComponentContext,
  catalogId: string,
  componentType: string,
  property: string,
  reason: string,
): void {
  const surface = context.dataContext.surface;
  if (!surface) return;
  let seen = warnedInvalidUrlProperties.get(surface);
  if (!seen) {
    seen = new Set<string>();
    warnedInvalidUrlProperties.set(surface, seen);
  }
  const key = `${catalogId}\0${componentType}\0${property}`;
  if (seen.has(key)) return;
  seen.add(key);
  surface.dispatchWarning({
    code: 'URL_PROPERTY_OVERRIDE_IGNORED',
    surfaceId: surface.id,
    message: `Ignored urlProperties entry '${property}' on ${componentType} (${catalogId}): ${reason}`,
  });
}

/**
 * Applies the host's `UrlSecurityPolicy.urlProperties` overrides to a
 * component's behavior tree. Entries can add or tighten checks on top-level
 * value properties (`DYNAMIC`, `STATIC`, or `ARRAY`), but never downgrade a
 * schema's URL mark to `'none'`. Entries that cannot be applied emit a
 * deduplicated local warning on the surface.
 *
 * @param tree The component's behavior tree.
 * @param context The component's context.
 * @return `tree` itself when nothing applies, or an updated copy.
 */
function withUrlPropertyOverrides(
  tree: Extract<BehaviorNode, {type: 'OBJECT'}>,
  context: ComponentContext,
): Extract<BehaviorNode, {type: 'OBJECT'}> {
  const catalogId = context.componentModel.catalog?.id;
  if (catalogId === undefined) return tree;
  const type = context.componentModel.type;
  const host = lookupUrlProperties(
    context.dataContext.surface?.urlSecurityPolicy?.urlProperties,
    catalogId,
    type,
  );
  if (!host) return tree;

  let shape: Record<string, BehaviorNode> | undefined;
  for (const [property, urlContext] of Object.entries(host)) {
    if (property.includes('.') || property.includes('[')) {
      warnInvalidUrlProperty(
        context,
        catalogId,
        type,
        property,
        'nested paths are not supported; only top-level properties can be overridden.',
      );
      continue;
    }
    const current = shape ?? tree.shape;
    const node = Object.hasOwn(current, property)
      ? current[property]
      : (tree.catchall ?? {type: 'STATIC'});
    if (node.type !== 'DYNAMIC' && node.type !== 'STATIC' && node.type !== 'ARRAY') {
      warnInvalidUrlProperty(
        context,
        catalogId,
        type,
        property,
        `property has ${node.type} schema behavior and cannot be marked as a top-level URL.`,
      );
      continue;
    }
    if (urlContext === 'none' && isUrlContext(urlContextOfNode(node))) {
      warnInvalidUrlProperty(
        context,
        catalogId,
        type,
        property,
        "cannot downgrade a schema-declared URL context to 'none'.",
      );
      continue;
    }
    shape ??= {...tree.shape};
    shape[property] = withUrlContext(node, urlContext, true);
  }
  return shape ? {...tree, shape} : tree;
}

/**
 * Returns the effective URL context annotation (`'media'`, `'navigation'`,
 * `'embed'`, `'none'`, or `undefined`) that the binder applies to a top-level
 * component property. Package-internal: used by universal basic elements to
 * tell whether the binder already ran the surface policy on a prop.
 */
export function resolvedUrlContextForProperty(
  context: ComponentContext,
  propertyName: string,
): UrlContextAnnotation | undefined {
  const model = context.componentModel;
  const api = model.catalog?.components.get(model.type);
  if (!api?.schema) return undefined;
  const childRefOptions = resolveChildRefOptions(model.catalog?.protocolVersion);
  const scraped = scrapeComponentBehavior(api.schema, childRefOptions);
  const tree =
    scraped.type === 'OBJECT'
      ? withUrlPropertyOverrides(scraped, context)
      : {type: 'OBJECT' as const, shape: {}};
  const node = Object.hasOwn(tree.shape, propertyName) ? tree.shape[propertyName] : tree.catchall;
  return node ? urlContextOfNode(node) : undefined;
}

function lookupUrlProperties(
  map: UrlPropertyMap | undefined,
  catalogId: string,
  componentType: string,
): Readonly<Record<string, UrlContextAnnotation>> | undefined {
  return map && Object.hasOwn(map, catalogId) && Object.hasOwn(map[catalogId], componentType)
    ? map[catalogId][componentType]
    : undefined;
}

/**
 * Evaluates structural equality between two JSON-compatible values.
 *
 * @param a First value to compare.
 * @param b Second value to compare.
 * @return Whether the two values are structurally equal.
 */
function jsonEquals(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) {
    return false;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
      return false;
    }
    return a.every((item, index) => jsonEquals(item, b[index]));
  }
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  if (aKeys.length !== bKeys.length) return false;
  return aKeys.every(
    key =>
      Object.prototype.hasOwnProperty.call(b, key) &&
      jsonEquals((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]),
  );
}

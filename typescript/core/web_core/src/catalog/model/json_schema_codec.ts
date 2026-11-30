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

import {isAtLeastVersion, toCanonicalVersion} from '../../common/semver.js';
import {isValidUax31Identifier} from '../../common/uax31.js';
import {A2uiCatalogError} from '../../errors.js';
import {
  CATALOG_DOCUMENT_FORMAT_VERSION,
  COMPONENT_ONLY_TYPE_KINDS,
  FORBIDDEN_COMPONENT_PARAM_NAMES,
  FUNCTION_RETURN_SHORTHANDS,
  type AllowedCallers,
  type CatalogMetadata,
  type CatalogModel,
  type ComponentDefinition,
  type ComponentParameterDefinition,
  type DataParameterDefinition,
  type DataTypeDefinition,
  type EnumPrimitiveValue,
  type EnumValueType,
  type FunctionDefinition,
  type FunctionReturnDefinition,
  type FunctionReturnShorthand,
  type ParameterDefinition,
  type SurfacePropertiesDefinition,
  type TypeDefinition,
  type TypeMeta,
} from './catalog_model.js';
import {isPlainRecord} from './format_validators.js';

const DEFAULT_JSON_SCHEMA_URI = 'https://json-schema.org/draft/2020-12/schema';
const DEFAULT_COMMON_TYPES_URI = 'common_types.json';
const COMMON_REF_RE =
  /(?:^|\/)common_types\.json#\/(?:\$defs|definitions)\/([A-Za-z_][A-Za-z0-9_]*)$/;
const LOCAL_DEF_REF_RE = /^#\/(?:\$defs|definitions)\/([A-Za-z_][A-Za-z0-9_]*)$/;

const SKIPPED_LOCAL_DEFS = new Set([
  'anyComponent',
  'anyFunction',
  'theme',
  'ComponentCommon',
  'Checkable',
]);
const COMMON_REF_KINDS: Readonly<Record<string, string>> = {
  dataBinding: 'DataBinding',
  functionCall: 'FunctionCall',
  childList: 'ChildList',
  action: 'Action',
  checkRule: 'CheckRule',
  accessibility: 'AccessibilityAttributes',
};

/** Internal helper returning a shallow copy omitting `undefined` entries. */
export function pickDefined<T extends Record<string, unknown>>(obj: T): Partial<T> {
  const out: Partial<T> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) (out as Record<string, unknown>)[k] = v;
  }
  return out;
}

const str = (v: unknown) => (typeof v === 'string' ? v : undefined);
const num = (v: unknown) => (typeof v === 'number' ? v : undefined);
const bool = (v: unknown) => (typeof v === 'boolean' ? v : undefined);
const cloneJson = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
const strList = (v: unknown): string[] | undefined =>
  Array.isArray(v) ? v.filter((s): s is string => typeof s === 'string') : undefined;
const commonRefName = (ref: unknown) =>
  typeof ref === 'string' ? COMMON_REF_RE.exec(ref)?.[1] : undefined;
const localDefName = (ref: unknown) =>
  typeof ref === 'string' ? LOCAL_DEF_REF_RE.exec(ref)?.[1] : undefined;

const extractMeta = (s: Record<string, unknown>): TypeMeta =>
  pickDefined({
    description: str(s['description']),
    deprecated: bool(s['deprecated']),
    deprecatedReason: str(s['deprecatedReason']),
  });

/** Returns true if `v` is a finite primitive valid in a canonical enum. */
export const isEnumPrimitive = (v: unknown): v is EnumPrimitiveValue =>
  typeof v === 'string' || (typeof v === 'number' && Number.isFinite(v)) || typeof v === 'boolean';

/** Infers a uniform primitive enum value type, if all entries share one JS type. */
export function inferEnumValueType(
  values: readonly EnumPrimitiveValue[],
): EnumValueType | undefined {
  if (!values.length) return undefined;
  const first = typeof values[0];
  return (first === 'string' || first === 'number' || first === 'boolean') &&
    values.every(v => typeof v === first)
    ? first
    : undefined;
}

function containsComponentOnlyType(typeDef: TypeDefinition): boolean {
  if (COMPONENT_ONLY_TYPE_KINDS.has(typeDef.type)) return true;
  if (typeDef.type === 'array')
    return Boolean(typeDef.items && containsComponentOnlyType(typeDef.items));
  if (typeDef.type === 'object') {
    const addl = typeDef.additionalProperties;
    return (
      Boolean(typeDef.properties?.some(containsComponentOnlyType)) ||
      (typeof addl === 'object' && containsComponentOnlyType(addl))
    );
  }
  return typeDef.type === 'union' && typeDef.variants.some(containsComponentOnlyType);
}

/** Child-ref naming options accepted by {@link jsonSchemaToTypeDef}. */
export interface JsonSchemaChildRefOptions {
  readonly childRefNames: ReadonlySet<string>;
  readonly childListRefNames: ReadonlySet<string>;
}

/** Options for {@link jsonSchemaToTypeDef}. */
export interface JsonSchemaToTypeDefOptions {
  readonly childRefOptions?: JsonSchemaChildRefOptions;
  readonly localDefs?: Readonly<Record<string, unknown>>;
  /** When true, `{type: 'object'}` without explicit `additionalProperties`/`unevaluatedProperties` defaults to closed (`false`). */
  readonly defaultClosedObjects?: boolean;
}

/** Extracts the trailing segment of a `$ref` fragment. */
export function refFragmentName(ref: unknown): string {
  if (typeof ref !== 'string' || !ref) return '';
  const hashIdx = ref.lastIndexOf('#');
  return (hashIdx !== -1 ? ref.slice(hashIdx + 1) : ref).split('/').filter(Boolean).pop() ?? '';
}

interface ConversionContext {
  readonly rawDefs: Readonly<Record<string, unknown>>;
  readonly localTypes: Map<string, DataTypeDefinition>;
  readonly convertingDefs: Set<string>;
  readonly childRefOptions?: JsonSchemaChildRefOptions;
  readonly defaultClosedObjects?: boolean;
}

const COMMON_REF_TO_TYPE: Readonly<Record<string, TypeDefinition>> = {
  DynamicString: {type: 'string', dynamic: true},
  DynamicNumber: {type: 'number', dynamic: true},
  DynamicBoolean: {type: 'boolean', dynamic: true},
  DynamicStringList: {type: 'array', items: {type: 'string'}, dynamic: true},
  DynamicValue: {type: 'any', dynamic: true, nullable: false},
  DataBinding: {type: 'dataBinding'},
  FunctionCall: {type: 'functionCall'},
  Child: {type: 'child'},
  ComponentId: {type: 'child'},
  ChildList: {type: 'childList'},
  TemplateChildList: {type: 'childList'},
  Action: {type: 'action'},
  CheckRule: {type: 'checkRule'},
  AccessibilityAttributes: {type: 'accessibility'},
};
const DYNAMIC_BASE_TYPES = new Set([
  'string',
  'number',
  'integer',
  'boolean',
  'enum',
  'array',
  'object',
]);
const UNTRANSLATABLE_KEYWORDS = [
  'patternProperties',
  'not',
  'dependentRequired',
  'dependentSchemas',
  'propertyNames',
];

/** Maps a standard `common_types.json` definition name to its canonical {@link TypeDefinition}. */
export const convertCommonRef = (defName: string, meta: TypeMeta): TypeDefinition | undefined => {
  const base = COMMON_REF_TO_TYPE[defName];
  return base ? ({...base, ...meta} as TypeDefinition) : undefined;
};

function extractFormatList(rawList: unknown): string[] | undefined {
  if (!Array.isArray(rawList) || !rawList.length) return undefined;
  const formats: string[] = [];
  for (const item of rawList) {
    if (!isPlainRecord(item) || typeof item['format'] !== 'string') return undefined;
    if (
      Object.keys(item).some(k => k !== 'format' && !(k === 'type' && item['type'] === 'string'))
    ) {
      return undefined;
    }
    formats.push(item['format']);
  }
  return formats;
}

/** Extracts conditional `if: {type: 'string'} / then: {format | oneOf}` formats. */
export function extractConditionalFormats(branch: Record<string, unknown>): string[] | undefined {
  const [ifObj, thenObj] = [branch['if'], branch['then']];
  if (!isPlainRecord(ifObj) || ifObj['type'] !== 'string' || !isPlainRecord(thenObj))
    return undefined;
  return typeof thenObj['format'] === 'string'
    ? [thenObj['format']]
    : extractFormatList(thenObj['oneOf'] ?? thenObj['anyOf']);
}

function isReturnTypeConstraintBranch(branch: Record<string, unknown>): boolean {
  const ret = isPlainRecord(branch['properties']) ? branch['properties']['returnType'] : undefined;
  return isPlainRecord(ret) && typeof ret['const'] === 'string';
}

/** Extracts a single `anyOf: [{required: [k]}...]` at-least-one-of property group. */
export function extractSingleAtLeastOneOfGroup(anyOf: unknown): string[] | undefined {
  if (!Array.isArray(anyOf) || !anyOf.length) return undefined;
  const group: string[] = [];
  for (const b of anyOf) {
    if (!isPlainRecord(b) || Object.keys(b).length !== 1) return undefined;
    const req = b['required'];
    if (!Array.isArray(req) || req.length !== 1 || typeof req[0] !== 'string') return undefined;
    group.push(req[0]);
  }
  return group;
}

function extractAtLeastOneOf(schema: Record<string, unknown>): string[][] | undefined {
  const groups: string[][] = [];
  const direct = extractSingleAtLeastOneOfGroup(schema['anyOf']);
  if (direct) groups.push(direct);
  if (Array.isArray(schema['allOf'])) {
    for (const b of schema['allOf']) {
      if (isPlainRecord(b) && Object.keys(b).length === 1 && Object.hasOwn(b, 'anyOf')) {
        const g = extractSingleAtLeastOneOfGroup(b['anyOf']);
        if (g) groups.push(g);
      }
    }
  }
  return groups.length ? groups : undefined;
}

function collapseDynamicUnion(
  variants: TypeDefinition[],
  meta: TypeMeta,
): TypeDefinition | undefined {
  const nonBinding = variants.filter(v => v.type !== 'dataBinding' && v.type !== 'functionCall');
  const hasBoth =
    variants.some(v => v.type === 'dataBinding') && variants.some(v => v.type === 'functionCall');
  return hasBoth && nonBinding.length === 1 && DYNAMIC_BASE_TYPES.has(nonBinding[0].type)
    ? ({...nonBinding[0], dynamic: true, ...meta} as TypeDefinition)
    : undefined;
}

const hasUntranslatableKeywords = (schema: Record<string, unknown>): boolean =>
  UNTRANSLATABLE_KEYWORDS.some(k => Object.hasOwn(schema, k));

function convertProps<T extends ComponentParameterDefinition>(
  entries: Iterable<[string, unknown]>,
  reqSet: ReadonlySet<string>,
  allowComp: boolean,
  ctx: ConversionContext,
): T[] {
  const out: T[] = [];
  for (const [name, propRaw] of entries) {
    out.push({
      name,
      ...(reqSet.has(name) ? {required: true} : {}),
      ...convertJsonSchemaNode(propRaw, allowComp, ctx),
    } as T);
  }
  return out;
}

function convertJsonSchemaNode(
  raw: unknown,
  allowComponentTypes: boolean,
  ctx: ConversionContext,
): TypeDefinition {
  if (!isPlainRecord(raw)) return {type: 'any', dynamic: true, nullable: true};
  const meta = extractMeta(raw);

  // Check custom childRefOptions $ref fragment before common/local $ref fallback.
  if (ctx.childRefOptions && typeof raw['$ref'] === 'string') {
    const frag = refFragmentName(raw['$ref']);
    if (frag && ctx.childRefOptions.childListRefNames.has(frag))
      return {type: 'childList', ...meta};
    if (frag && ctx.childRefOptions.childRefNames.has(frag)) return {type: 'child', ...meta};
  }

  const cRef = commonRefName(raw['$ref']);
  const commonMapped = cRef ? convertCommonRef(cRef, meta) : undefined;
  if (commonMapped) return commonMapped;

  // Check local #/$defs/<name> $ref
  const lRef = localDefName(raw['$ref']);
  if (lRef && Object.hasOwn(ctx.rawDefs, lRef)) {
    if (!SKIPPED_LOCAL_DEFS.has(lRef) && isValidUax31Identifier(lRef)) {
      const def = Object.hasOwn(raw, 'default') ? raw['default'] : undefined;
      const refNode: TypeDefinition = {
        type: 'ref',
        ref: lRef,
        ...pickDefined({default: def}),
        ...meta,
      };
      if (ctx.convertingDefs.has(lRef)) return refNode;
      if (!ctx.localTypes.has(lRef)) {
        ctx.convertingDefs.add(lRef);
        const converted = convertJsonSchemaNode(ctx.rawDefs[lRef], true, ctx);
        ctx.convertingDefs.delete(lRef);
        if (!containsComponentOnlyType(converted) && converted.type !== 'rawJsonSchema') {
          ctx.localTypes.set(lRef, converted as DataTypeDefinition);
        }
      }
      if (ctx.localTypes.has(lRef)) return refNode;
    }
    if (!ctx.convertingDefs.has(lRef)) {
      ctx.convertingDefs.add(lRef);
      const inline = convertJsonSchemaNode(ctx.rawDefs[lRef], allowComponentTypes, ctx);
      ctx.convertingDefs.delete(lRef);
      return {...inline, ...meta};
    }
  }

  // Handle allOf (e.g. DateTimeInput DynamicString + if/then format, v0.9 FunctionCall + returnType)
  if (Array.isArray(raw['allOf'])) {
    const branches = raw['allOf'].filter(isPlainRecord);
    if (branches.length === 2) {
      for (const [a, b] of [
        [branches[0], branches[1]],
        [branches[1], branches[0]],
      ] as const) {
        const refName = commonRefName(a['$ref']);
        const formats = refName === 'DynamicString' ? extractConditionalFormats(b) : undefined;
        if (formats) {
          return {
            type: 'string',
            dynamic: true,
            format: formats.length === 1 ? formats[0] : formats,
            ...meta,
          };
        }
        if (refName === 'FunctionCall' && isReturnTypeConstraintBranch(b)) {
          return {type: 'functionCall', ...meta};
        }
      }
    }
    if (branches.length === 1 && raw['type'] !== 'object' && !isPlainRecord(raw['properties'])) {
      return {...convertJsonSchemaNode(branches[0], allowComponentTypes, ctx), ...meta};
    }
    if (branches.length > 0 && !extractAtLeastOneOf(raw)) {
      const resolveLocal = (t: TypeDefinition): TypeDefinition | undefined => {
        let cur = t;
        const seen = new Set<string>();
        while (cur.type === 'ref') {
          if (ctx.convertingDefs.has(cur.ref) || seen.has(cur.ref)) return undefined;
          seen.add(cur.ref);
          const target = ctx.localTypes.get(cur.ref);
          if (!target) return cur;
          cur = target;
        }
        return cur;
      };
      const resolved = branches
        .map(b => resolveLocal(convertJsonSchemaNode(b, allowComponentTypes, ctx)))
        .filter((c): c is TypeDefinition => c !== undefined);
      let [direct, rank]: [TypeDefinition | undefined, number] = [undefined, 0];
      for (const c of resolved) {
        const isPath =
          c.type === 'object' &&
          c.properties?.length === 1 &&
          c.properties[0].name === '@path' &&
          Boolean(c.properties[0].required);
        const r =
          c.type === 'childList'
            ? 3
            : c.type === 'child'
              ? 2
              : c.type === 'dataBinding' ||
                  c.type === 'functionCall' ||
                  c.type === 'action' ||
                  isPath
                ? 1
                : 0;
        if (r > rank) [direct, rank] = [isPath ? {type: 'dataBinding'} : c, r];
      }
      if (direct) return {...direct, ...meta};
      if (isPlainRecord(raw['properties']))
        resolved.push(convertJsonSchemaNode({...raw, allOf: undefined}, allowComponentTypes, ctx));
      const mergedProps = new Map<string, ComponentParameterDefinition>();
      let mergedAddl: boolean | TypeDefinition | undefined;
      for (const c of resolved) {
        if (c.type !== 'object') continue;
        for (const prop of c.properties ?? []) mergedProps.set(prop.name, prop);
        if (c.additionalProperties === true) mergedAddl = true;
        else if (typeof c.additionalProperties === 'object' && mergedAddl !== true)
          mergedAddl = c.additionalProperties;
      }
      if (mergedProps.size || mergedAddl !== undefined) {
        return {
          type: 'object',
          ...(mergedProps.size ? {properties: [...mergedProps.values()]} : {}),
          additionalProperties: mergedAddl ?? false,
          ...meta,
        };
      }
      const firstConcrete = resolved.find(c => c.type !== 'any');
      if (firstConcrete) return {...firstConcrete, ...meta};
    }
  }

  if (hasUntranslatableKeywords(raw))
    return {type: 'rawJsonSchema', schema: cloneJson(raw), ...meta};
  if (Object.hasOwn(raw, 'const') && (raw['const'] === null || isEnumPrimitive(raw['const'])))
    return {type: 'const', value: raw['const'], ...meta};
  if (Array.isArray(raw['enum']) && raw['enum'].length) {
    const values = raw['enum'].filter(isEnumPrimitive);
    if (values.length === raw['enum'].length) {
      const valueType =
        raw['type'] === 'string' || raw['type'] === 'number' || raw['type'] === 'boolean'
          ? (raw['type'] as EnumValueType)
          : inferEnumValueType(values);
      return {
        type: 'enum',
        values,
        ...pickDefined({
          valueType,
          default: isEnumPrimitive(raw['default']) ? raw['default'] : undefined,
        }),
        ...meta,
      };
    }
  }

  const multiStringFormats =
    raw['type'] === 'string' ? extractFormatList(raw['oneOf'] ?? raw['anyOf']) : undefined;
  const unionKey = multiStringFormats
    ? undefined
    : Array.isArray(raw['oneOf'])
      ? 'oneOf'
      : Array.isArray(raw['anyOf']) && raw['type'] !== 'object' && !isPlainRecord(raw['properties'])
        ? 'anyOf'
        : undefined;
  if (unionKey) {
    const variants = (raw[unionKey] as unknown[]).map(item =>
      convertJsonSchemaNode(item, allowComponentTypes, ctx),
    );
    const collapsed = collapseDynamicUnion(variants, meta);
    if (collapsed) return collapsed;
    return {
      type: 'union',
      variants,
      exclusive: unionKey === 'oneOf',
      ...pickDefined({default: Object.hasOwn(raw, 'default') ? raw['default'] : undefined}),
      ...meta,
    } as TypeDefinition;
  }

  if (Array.isArray(raw['type'])) {
    const nonNull = (strList(raw['type']) ?? []).filter(item => item !== 'null');
    if (nonNull.length > 1) {
      const {description: _d, ...rest} = raw;
      return {
        type: 'union',
        variants: nonNull.map(t =>
          convertJsonSchemaNode({...rest, type: t}, allowComponentTypes, ctx),
        ),
        exclusive: true,
        ...meta,
      } as TypeDefinition;
    }
    if (nonNull.length === 1)
      return convertJsonSchemaNode({...raw, type: nonNull[0]}, allowComponentTypes, ctx);
  }

  const schemaType =
    str(raw['type']) ??
    (isPlainRecord(raw['properties']) || Object.hasOwn(raw, 'additionalProperties')
      ? 'object'
      : Object.hasOwn(raw, 'items')
        ? 'array'
        : undefined);

  switch (schemaType) {
    case 'string': {
      const format = multiStringFormats
        ? multiStringFormats.length === 1
          ? multiStringFormats[0]
          : multiStringFormats
        : str(raw['format']);
      return {
        type: 'string',
        ...pickDefined({
          format,
          pattern: str(raw['pattern']),
          minLength: num(raw['minLength']),
          maxLength: num(raw['maxLength']),
          default: str(raw['default']),
        }),
        ...meta,
      };
    }
    case 'number':
    case 'integer':
      return {
        type: schemaType,
        ...pickDefined({
          min: num(raw['minimum']),
          max: num(raw['maximum']),
          default: num(raw['default']),
        }),
        ...meta,
      };
    case 'boolean':
      return {type: 'boolean', ...pickDefined({default: bool(raw['default'])}), ...meta};
    case 'array':
      return {
        type: 'array',
        ...pickDefined({
          items:
            raw['items'] !== undefined
              ? convertJsonSchemaNode(raw['items'], allowComponentTypes, ctx)
              : undefined,
          minItems: num(raw['minItems']),
          maxItems: num(raw['maxItems']),
          uniqueItems: bool(raw['uniqueItems']),
          default: Array.isArray(raw['default']) ? [...raw['default']] : undefined,
        }),
        ...meta,
      } as TypeDefinition;
    case 'object': {
      const properties = isPlainRecord(raw['properties'])
        ? convertProps(
            Object.entries(raw['properties']),
            new Set(strList(raw['required']) ?? []),
            allowComponentTypes,
            ctx,
          )
        : undefined;
      const extraRule = Object.hasOwn(raw, 'additionalProperties')
        ? raw['additionalProperties']
        : raw['unevaluatedProperties'];
      const additionalProperties =
        typeof extraRule === 'boolean'
          ? extraRule
          : isPlainRecord(extraRule)
            ? convertJsonSchemaNode(extraRule, allowComponentTypes, ctx)
            : !ctx.defaultClosedObjects;
      return {
        type: 'object',
        ...pickDefined({
          properties,
          additionalProperties,
          atLeastOneOf: extractAtLeastOneOf(raw),
          default: isPlainRecord(raw['default']) ? raw['default'] : undefined,
        }),
        ...meta,
      } as TypeDefinition;
    }
    default:
      return {
        type: 'any',
        dynamic: true,
        nullable: true,
        ...pickDefined({default: Object.hasOwn(raw, 'default') ? raw['default'] : undefined}),
        ...meta,
      };
  }
}

/**
 * Converts a standalone raw JSON Schema fragment into a canonical {@link TypeDefinition}
 * and any referenced local `types`, without needing a full catalog wrapper.
 */
export function jsonSchemaToTypeDef(
  raw: unknown,
  options: JsonSchemaToTypeDefOptions = {},
): {
  readonly type: TypeDefinition;
  readonly types?: Readonly<Record<string, DataTypeDefinition>>;
} {
  const ctx: ConversionContext = {
    rawDefs: options.localDefs ?? {},
    localTypes: new Map(),
    convertingDefs: new Set(),
    childRefOptions: options.childRefOptions,
    defaultClosedObjects: options.defaultClosedObjects,
  };
  const type = convertJsonSchemaNode(raw, true, ctx);
  if (ctx.localTypes.size === 0) return {type};
  const types: Record<string, DataTypeDefinition> = {};
  for (const [k, v] of ctx.localTypes) types[k] = v;
  return {type, types};
}

function collectComponentSchemaParts(
  schema: Record<string, unknown>,
  rawDefs: Readonly<Record<string, unknown>>,
  visited: Set<unknown>,
) {
  let checkable = false;
  let description = typeof schema['description'] === 'string' ? schema['description'] : undefined;
  const properties = new Map<string, Record<string, unknown>>();
  const required = new Set<string>();
  const atLeastOneOf: string[][] = [];

  const visit = (node: unknown): void => {
    if (!isPlainRecord(node) || visited.has(node)) return;
    visited.add(node);
    const cRef = commonRefName(node['$ref']);
    if (cRef === 'Checkable') {
      checkable = true;
      return;
    }
    if (cRef === 'ComponentCommon') return;
    const lRef = localDefName(node['$ref']);
    if (lRef && Object.hasOwn(rawDefs, lRef)) {
      visit(rawDefs[lRef]);
      return;
    }
    if (description === undefined && typeof node['description'] === 'string') {
      description = node['description'];
    }
    if (isPlainRecord(node['properties'])) {
      const hasInlineId = Object.hasOwn(node['properties'], 'id');
      for (const [key, ps] of Object.entries(node['properties'])) {
        if (FORBIDDEN_COMPONENT_PARAM_NAMES.has(key)) {
          if (key === '@checks') checkable = true;
          continue;
        }
        if (!isPlainRecord(ps)) continue;
        if (hasInlineId && key === 'catalogId' && ps['type'] === 'string') continue;
        if (
          hasInlineId &&
          key === 'metadata' &&
          ps['type'] === 'object' &&
          isPlainRecord(ps['properties'])
        ) {
          const mk = Object.keys(ps['properties']);
          if (mk.length === 1 && mk[0] === 'extensions') continue;
        }
        if (
          key === 'checks' &&
          ps['type'] === 'array' &&
          isPlainRecord(ps['items']) &&
          commonRefName(ps['items']['$ref']) === 'CheckRule'
        ) {
          checkable = true;
          continue;
        }
        if (key === 'accessibility' && commonRefName(ps['$ref']) === 'AccessibilityAttributes')
          continue;
        if (!properties.has(key)) properties.set(key, ps);
      }
    }
    for (const r of strList(node['required']) ?? []) {
      if (!FORBIDDEN_COMPONENT_PARAM_NAMES.has(r)) required.add(r);
    }
    const extracted = extractSingleAtLeastOneOfGroup(node['anyOf']);
    if (extracted) atLeastOneOf.push(extracted);
    if (Array.isArray(node['allOf'])) {
      const rank = (sub: unknown) =>
        isPlainRecord(sub) &&
        isPlainRecord(sub['properties']) &&
        Object.hasOwn(sub['properties'], 'component')
          ? 0
          : isPlainRecord(sub) && typeof sub['$ref'] !== 'string'
            ? 1
            : 2;
      for (const sub of [...node['allOf']].sort((a, b) => rank(a) - rank(b))) visit(sub);
    }
  };

  visit(schema);
  return {checkable, description, properties, required, atLeastOneOf};
}

function convertComponentSchema(
  name: string,
  schema: Record<string, unknown>,
  ctx: ConversionContext,
): ComponentDefinition {
  const parts = collectComponentSchemaParts(schema, ctx.rawDefs, new Set());
  const parameters = convertProps(parts.properties, parts.required, true, ctx);
  return {
    name,
    ...pickDefined({
      description: parts.description,
      checkable: parts.checkable ? true : undefined,
      parameters: parameters.length ? parameters : undefined,
      atLeastOneOf: parts.atLeastOneOf.length ? parts.atLeastOneOf : undefined,
      allowedParents: strList(schema['allowedParents']),
      allowedChildren: strList(schema['allowedChildren']),
      metadata: isPlainRecord(schema['metadata'])
        ? (schema['metadata'] as CatalogMetadata)
        : undefined,
      deprecated: bool(schema['deprecated']),
      deprecatedReason: str(schema['deprecatedReason']),
    }),
  };
}

function convertFunctionSchema(
  name: string,
  rawFn: Record<string, unknown>,
  ctx: ConversionContext,
): FunctionDefinition {
  const fnProps = isPlainRecord(rawFn['properties']) ? rawFn['properties'] : undefined;
  const field = (k: string) =>
    rawFn[k] ?? (isPlainRecord(fnProps?.[k]) ? fnProps[k]['const'] : undefined);
  const rawReturn = field('returnType');
  const returnType: FunctionReturnDefinition =
    typeof rawReturn === 'string' && FUNCTION_RETURN_SHORTHANDS.has(rawReturn)
      ? (rawReturn as FunctionReturnShorthand)
      : isPlainRecord(rawReturn)
        ? (convertJsonSchemaNode(rawReturn, false, ctx) as DataTypeDefinition)
        : 'any';
  const rawCallers = field('allowedCallers');
  const allowedCallers: AllowedCallers | undefined =
    rawCallers === 'rendererOnly' || rawCallers === 'agentOnly' || rawCallers === 'rendererOrAgent'
      ? rawCallers
      : undefined;
  const argsSchema = isPlainRecord(fnProps?.['args'])
    ? fnProps['args']
    : isPlainRecord(rawFn['parameters'])
      ? rawFn['parameters']
      : undefined;
  const parameters =
    argsSchema && isPlainRecord(argsSchema['properties'])
      ? convertProps<DataParameterDefinition>(
          Object.entries(argsSchema['properties']),
          new Set(strList(argsSchema['required']) ?? []),
          false,
          ctx,
        )
      : undefined;
  const atLeastOneOf = argsSchema ? extractAtLeastOneOf(argsSchema) : undefined;
  const rawAddl = argsSchema?.['additionalProperties'];
  const additionalParameters =
    rawAddl === true
      ? true
      : isPlainRecord(rawAddl)
        ? (convertJsonSchemaNode(rawAddl, false, ctx) as DataTypeDefinition)
        : undefined;
  return {
    name,
    returnType,
    ...pickDefined({
      description: str(rawFn['description']),
      allowedCallers,
      requiresUserActivation: field('requiresUserActivation') === true ? true : undefined,
      parameters: parameters?.length ? parameters : undefined,
      atLeastOneOf: atLeastOneOf?.length ? atLeastOneOf : undefined,
      additionalParameters,
      deprecated: bool(rawFn['deprecated']),
      deprecatedReason: str(rawFn['deprecatedReason']),
    }),
  };
}

function convertThemeToSurfaceProperties(
  rawTheme: unknown,
  ctx: ConversionContext,
): SurfacePropertiesDefinition | undefined {
  if (!isPlainRecord(rawTheme)) return undefined;
  const description = str(rawTheme['description']);
  const isWrapper = rawTheme['type'] === 'object' || isPlainRecord(rawTheme['properties']);
  const propsObj = isWrapper
    ? isPlainRecord(rawTheme['properties'])
      ? rawTheme['properties']
      : {}
    : rawTheme;
  const properties = convertProps<DataParameterDefinition>(
    Object.entries(propsObj).filter(([n]) => isValidUax31Identifier(n)),
    new Set(isWrapper ? (strList(rawTheme['required']) ?? []) : []),
    false,
    ctx,
  );
  const rawAddl = isWrapper ? rawTheme['additionalProperties'] : undefined;
  const additionalProperties =
    typeof rawAddl === 'boolean'
      ? rawAddl
      : isPlainRecord(rawAddl)
        ? (convertJsonSchemaNode(rawAddl, false, ctx) as DataTypeDefinition)
        : undefined;
  if (!properties.length && additionalProperties === undefined && description === undefined)
    return undefined;
  return pickDefined({
    description,
    properties: properties.length ? properties : undefined,
    additionalProperties,
  });
}

/** Options for {@link jsonSchemaToModel}. */
export interface JsonSchemaToModelOptions {
  readonly protocolVersion?: string;
  readonly catalogId?: string;
}

/**
 * Converts a legacy A2UI JSON Schema catalog document (v0.8, v0.9, v0.9.1, v1.0)
 * into a canonical {@link CatalogModel} with zero Zod dependency.
 */
export function jsonSchemaToModel(
  rawDoc: Record<string, unknown>,
  options?: JsonSchemaToModelOptions,
): CatalogModel {
  if (!isPlainRecord(rawDoc)) {
    throw new A2uiCatalogError('Catalog JSON Schema document must be an object.');
  }
  const catalogId =
    options?.catalogId ??
    (typeof rawDoc['catalogId'] === 'string' && rawDoc['catalogId']
      ? rawDoc['catalogId']
      : typeof rawDoc['$id'] === 'string' && rawDoc['$id']
        ? rawDoc['$id']
        : undefined);
  if (!catalogId) {
    throw new A2uiCatalogError('Catalog JSON Schema document is missing catalogId.');
  }

  const protocolVersion =
    options?.protocolVersion ??
    (typeof rawDoc['protocolVersion'] === 'string' ? rawDoc['protocolVersion'] : '0.9');
  const rawDefs = isPlainRecord(rawDoc['$defs'])
    ? rawDoc['$defs']
    : isPlainRecord(rawDoc['definitions'])
      ? rawDoc['definitions']
      : {};

  const ctx: ConversionContext = {
    rawDefs,
    localTypes: new Map(),
    convertingDefs: new Set(),
  };

  const components = isPlainRecord(rawDoc['components'])
    ? Object.entries(rawDoc['components'])
        .filter(([n, r]) => n !== 'Surface' && isPlainRecord(r))
        .map(([n, r]) => convertComponentSchema(n, r as Record<string, unknown>, ctx))
    : [];
  const rawFnEntries: Array<[string, Record<string, unknown>]> = Array.isArray(rawDoc['functions'])
    ? rawDoc['functions']
        .filter(
          (r): r is Record<string, unknown> => isPlainRecord(r) && typeof r['name'] === 'string',
        )
        .map(r => [r['name'] as string, r])
    : isPlainRecord(rawDoc['functions'])
      ? Object.entries(rawDoc['functions']).filter((e): e is [string, Record<string, unknown>] =>
          isPlainRecord(e[1]),
        )
      : [];
  const functions = rawFnEntries.map(([n, r]) => convertFunctionSchema(n, r, ctx));

  const rawTheme = rawDefs['theme'] ?? rawDoc['theme'] ?? rawDoc['styles'];
  const surfaceProperties = convertThemeToSurfaceProperties(rawTheme, ctx);
  const types = ctx.localTypes.size ? Object.fromEntries(ctx.localTypes) : undefined;
  return {
    formatVersion: CATALOG_DOCUMENT_FORMAT_VERSION,
    catalogId,
    protocolVersion,
    ...pickDefined({
      title: str(rawDoc['title']),
      description: str(rawDoc['description']),
      instructions: str(rawDoc['instructions']),
      metadata: isPlainRecord(rawDoc['metadata'])
        ? (rawDoc['metadata'] as CatalogMetadata)
        : undefined,
      types,
      surfaceProperties,
      components: components.length ? components : undefined,
      functions: functions.length ? functions : undefined,
    }),
  };
}

/** Options controlling {@link modelToJsonSchema} output layout. */
export interface ModelToJsonSchemaOptions {
  /** Protocol version controlling `@call` vs `call`, `Child` vs `ComponentId`, etc. */
  readonly protocolVersion?: string;
  /** URI prefix for common types `$ref`s. Defaults to `'common_types.json'`. */
  readonly commonTypesUri?: string;
  /** `$schema` URI to emit. Defaults to JSON Schema draft 2020-12. */
  readonly schemaUri?: string;
  /** Optional `$id` URI to emit. */
  readonly schemaId?: string;
  /** Function serialization layout (`'map'` default for v1.0, `'list'` optional for v0.9). */
  readonly functionsLayout?: 'map' | 'list';
}

function attachMeta(target: Record<string, unknown>, meta: TypeMeta): Record<string, unknown> {
  return Object.assign(
    target,
    pickDefined({
      'description': meta.description,
      'deprecated': meta.deprecated,
      'deprecatedReason': meta.deprecatedReason,
    }),
  );
}

function applyAtLeastOneOf(
  target: Record<string, unknown>,
  groups: readonly (readonly string[])[] | undefined,
): void {
  if (!groups?.length) return;
  if (groups.length === 1) {
    target['anyOf'] = groups[0].map(k => ({'required': [k]}));
    return;
  }
  const branches = groups.map(g => ({'anyOf': g.map(k => ({'required': [k]}))}));
  if (Array.isArray(target['allOf'])) (target['allOf'] as unknown[]).push(...branches);
  else target['allOf'] = branches;
}

function buildObjectSchemaBody(
  properties: readonly ParameterDefinition[] | undefined,
  atLeastOneOf: readonly (readonly string[])[] | undefined,
  options: ModelToJsonSchemaOptions,
  opts: {
    readonly initialProps?: Record<string, unknown>;
    readonly initialRequired?: string[];
    readonly emitEmptyProps?: boolean;
    readonly additionalRule?: boolean | TypeDefinition;
    readonly defaultClosed?: boolean;
    readonly closedKeyword?: 'additionalProperties' | 'unevaluatedProperties';
  } = {},
): {readonly schema: Record<string, unknown>; readonly requiredCount: number} {
  const props: Record<string, unknown> = {...opts.initialProps};
  const required = [...(opts.initialRequired ?? [])];
  for (const param of properties ?? []) {
    props[param.name] = typeDefinitionToJsonSchema(param, options);
    if (param.required) required.push(param.name);
  }
  const hasProps = opts.emitEmptyProps || Object.keys(props).length > 0;
  const obj: Record<string, unknown> = {
    'type': 'object',
    ...(hasProps ? {'properties': props} : {}),
    ...(required.length ? {'required': required} : {}),
  };
  applyAtLeastOneOf(obj, atLeastOneOf);
  const closedKey = opts.closedKeyword ?? 'additionalProperties';
  if (opts.additionalRule === undefined) {
    if (opts.defaultClosed) obj[closedKey] = false;
  } else if (typeof opts.additionalRule === 'boolean') {
    if (!opts.additionalRule) obj[closedKey] = false;
    else if (hasProps) obj['additionalProperties'] = true;
  } else {
    obj['additionalProperties'] = typeDefinitionToJsonSchema(opts.additionalRule, options);
  }
  return {schema: obj, requiredCount: required.length};
}

/**
 * Serializes a canonical {@link SurfacePropertiesDefinition} into a JSON Schema
 * object (`$defs.theme` / v0.9 `theme`).
 */
export function surfacePropertiesToJsonSchema(
  surfaceProperties: SurfacePropertiesDefinition,
  options: ModelToJsonSchemaOptions = {},
): Record<string, unknown> {
  const {schema} = buildObjectSchemaBody(surfaceProperties.properties, undefined, options, {
    additionalRule: surfaceProperties.additionalProperties,
    defaultClosed: false,
  });
  if (surfaceProperties.description !== undefined) {
    schema['description'] = surfaceProperties.description;
  }
  return schema;
}

/**
 * Serializes a single canonical {@link TypeDefinition} into a JSON Schema Draft 2020-12 object.
 */
export function typeDefinitionToJsonSchema(
  t: TypeDefinition,
  options: ModelToJsonSchemaOptions = {},
): Record<string, unknown> {
  if (t.type === 'rawJsonSchema') return cloneJson(t.schema);
  const commonUri = options.commonTypesUri ?? DEFAULT_COMMON_TYPES_URI;
  const atLeastV10 = isAtLeastVersion(options.protocolVersion ?? '1.0', '1.0');
  const cRef = (name: string): Record<string, unknown> => ({'$ref': `${commonUri}#/$defs/${name}`});
  const emit = (lit: Record<string, unknown>, dynamic?: boolean) =>
    attachMeta(dynamic ? {'oneOf': [lit, cRef('DataBinding'), cRef('FunctionCall')]} : lit, t);

  if (COMMON_REF_KINDS[t.type]) return attachMeta(cRef(COMMON_REF_KINDS[t.type]), t);
  if (t.type === 'child') return attachMeta(cRef(atLeastV10 ? 'Child' : 'ComponentId'), t);

  switch (t.type) {
    case 'string': {
      const bare =
        t.pattern === undefined &&
        t.minLength === undefined &&
        t.maxLength === undefined &&
        t.default === undefined;
      if (t.dynamic && bare) {
        if (Array.isArray(t.format)) {
          return attachMeta(
            {
              'allOf': [
                cRef('DynamicString'),
                {'if': {'type': 'string'}, 'then': {'oneOf': t.format.map(f => ({'format': f}))}},
              ],
            },
            t,
          );
        }
        return t.format !== undefined
          ? emit({'type': 'string', 'format': t.format}, true)
          : attachMeta(cRef('DynamicString'), t);
      }
      return emit(
        {
          'type': 'string',
          ...(Array.isArray(t.format) ? {'oneOf': t.format.map(f => ({'format': f}))} : {}),
          ...pickDefined({
            'format': typeof t.format === 'string' ? t.format : undefined,
            'pattern': t.pattern,
            'minLength': t.minLength,
            'maxLength': t.maxLength,
            'default': t.default,
          }),
        },
        t.dynamic,
      );
    }
    case 'number':
    case 'integer':
      if (
        t.dynamic &&
        t.type === 'number' &&
        t.min === undefined &&
        t.max === undefined &&
        t.default === undefined
      )
        return attachMeta(cRef('DynamicNumber'), t);
      return emit(
        {
          'type': t.type,
          ...pickDefined({'minimum': t.min, 'maximum': t.max, 'default': t.default}),
        },
        t.dynamic,
      );
    case 'boolean':
      return t.dynamic && t.default === undefined
        ? attachMeta(cRef('DynamicBoolean'), t)
        : emit({'type': 'boolean', ...pickDefined({'default': t.default})}, t.dynamic);
    case 'enum':
      return emit(
        {
          ...pickDefined({'type': t.valueType ?? inferEnumValueType(t.values)}),
          'enum': [...t.values],
          ...pickDefined({'default': t.default}),
        },
        t.dynamic,
      );
    case 'const':
      return attachMeta({'const': t.value}, t);
    case 'any':
      return t.dynamic && t.nullable === false
        ? attachMeta(cRef('DynamicValue'), t)
        : attachMeta(pickDefined({'default': t.default}), t);
    case 'object': {
      const {schema: obj} = buildObjectSchemaBody(t.properties, t.atLeastOneOf, options, {
        additionalRule: t.additionalProperties,
        defaultClosed: true,
        closedKeyword: 'additionalProperties',
      });
      if (t.default !== undefined) obj['default'] = t.default;
      return emit(obj, t.dynamic);
    }
    case 'array': {
      const bare =
        t.minItems === undefined &&
        t.maxItems === undefined &&
        t.uniqueItems === undefined &&
        t.default === undefined;
      const it = t.items;
      const plainStr =
        it?.type === 'string' &&
        !it.dynamic &&
        !it.format &&
        !it.pattern &&
        it.minLength === undefined &&
        it.maxLength === undefined &&
        it.default === undefined;
      if (t.dynamic && bare && plainStr) return attachMeta(cRef('DynamicStringList'), t);
      return emit(
        {
          'type': 'array',
          ...pickDefined({
            'items': it !== undefined ? typeDefinitionToJsonSchema(it, options) : undefined,
            'minItems': t.minItems,
            'maxItems': t.maxItems,
            'uniqueItems': t.uniqueItems,
            'default': t.default,
          }),
        },
        t.dynamic,
      );
    }
    case 'union': {
      const variants = t.variants.map(v => typeDefinitionToJsonSchema(v, options));
      if (t.dynamic) variants.push(cRef('DataBinding'), cRef('FunctionCall'));
      return attachMeta(
        {
          [t.exclusive === false ? 'anyOf' : 'oneOf']: variants,
          ...pickDefined({'default': t.default}),
        },
        t,
      );
    }
    case 'ref':
      return attachMeta({'$ref': `#/$defs/${t.ref}`, ...pickDefined({'default': t.default})}, t);
    default:
      return attachMeta({}, t);
  }
}

/** Serializes a canonical {@link ComponentDefinition} to a JSON Schema component entry. */
export function componentDefinitionToJsonSchema(
  comp: ComponentDefinition,
  options: ModelToJsonSchemaOptions = {},
): Record<string, unknown> {
  const commonUri = options.commonTypesUri ?? DEFAULT_COMMON_TYPES_URI;
  const atLeastV10 = isAtLeastVersion(options.protocolVersion ?? '1.0', '1.0');
  const {schema: body} = buildObjectSchemaBody(comp.parameters, comp.atLeastOneOf, options, {
    initialProps: {'component': {'const': comp.name}},
    initialRequired: ['component'],
    emitEmptyProps: true,
  });
  const mixins: Array<Record<string, unknown>> = [];
  if (!atLeastV10) mixins.push({'$ref': `${commonUri}#/$defs/ComponentCommon`});
  if (comp.checkable) mixins.push({'$ref': `${commonUri}#/$defs/Checkable`});
  const out: Record<string, unknown> = mixins.length
    ? {'type': 'object', 'allOf': [...mixins, body]}
    : body;
  if (!atLeastV10) out['unevaluatedProperties'] = false;
  return Object.assign(
    out,
    pickDefined({
      'description': comp.description,
      'allowedParents': comp.allowedParents ? [...comp.allowedParents] : undefined,
      'allowedChildren': comp.allowedChildren ? [...comp.allowedChildren] : undefined,
      'metadata': comp.metadata ? cloneJson(comp.metadata) : undefined,
      'deprecated': comp.deprecated,
      'deprecatedReason': comp.deprecatedReason,
    }),
  );
}

/** Serializes a canonical {@link FunctionDefinition} to a JSON Schema function entry. */
export function functionDefinitionToJsonSchema(
  fn: FunctionDefinition,
  options: ModelToJsonSchemaOptions = {},
): Record<string, unknown> {
  const atLeastV10 = isAtLeastVersion(options.protocolVersion ?? '1.0', '1.0');
  const callKey = atLeastV10 ? '@call' : 'call';
  const {schema: argsObj, requiredCount} = buildObjectSchemaBody(
    fn.parameters,
    fn.atLeastOneOf,
    options,
    {
      emitEmptyProps: true,
      additionalRule: fn.additionalParameters,
      defaultClosed: true,
      closedKeyword: 'unevaluatedProperties',
    },
  );
  const returnTypeValue =
    typeof fn.returnType === 'string'
      ? fn.returnType
      : fn.returnType.type === 'void' || fn.returnType.type === 'validationResult'
        ? fn.returnType.type
        : typeDefinitionToJsonSchema(fn.returnType, options);

  const commonMeta = pickDefined({
    'description': fn.description,
    'allowedCallers': fn.allowedCallers,
    'requiresUserActivation': fn.requiresUserActivation ? true : undefined,
  });
  if (options.functionsLayout === 'list') {
    return {'name': fn.name, ...commonMeta, 'returnType': returnTypeValue, 'parameters': argsObj};
  }
  const argsRequired = requiredCount > 0 || (fn.atLeastOneOf?.length ?? 0) > 0;
  return {
    'type': 'object',
    ...commonMeta,
    ...pickDefined({'returnType': atLeastV10 ? returnTypeValue : undefined}),
    'properties': {
      [callKey]: {'const': fn.name},
      'args': argsObj,
      ...(!atLeastV10 ? {'returnType': {'const': returnTypeValue}} : {}),
    },
    'required': argsRequired ? [callKey, 'args'] : [callKey],
    ...(!atLeastV10 ? {'unevaluatedProperties': false} : {}),
    ...pickDefined({'deprecated': fn.deprecated, 'deprecatedReason': fn.deprecatedReason}),
  };
}

/**
 * Generates a JSON Schema Draft 2020-12 A2UI catalog document from a canonical
 * {@link CatalogModel} with zero Zod dependency.
 */
export function modelToJsonSchema(
  model: CatalogModel,
  options: ModelToJsonSchemaOptions = {},
): Record<string, unknown> {
  const protocolVersion =
    options.protocolVersion ??
    (model.protocolVersion
      ? (toCanonicalVersion(model.protocolVersion) ?? model.protocolVersion)
      : '1.0');
  const resolvedOpts: ModelToJsonSchemaOptions = {...options, protocolVersion};
  const out: Record<string, unknown> = {
    '$schema': options.schemaUri ?? DEFAULT_JSON_SCHEMA_URI,
    ...pickDefined({'$id': options.schemaId}),
    'protocolVersion': protocolVersion,
    ...pickDefined({'title': model.title, 'description': model.description}),
    'catalogId': model.catalogId,
    ...pickDefined({
      'instructions': model.instructions,
      'metadata': model.metadata ? cloneJson(model.metadata) : undefined,
    }),
  };
  const comps = model.components ?? [];
  out['components'] = Object.fromEntries(
    comps.map(c => [c.name, componentDefinitionToJsonSchema(c, resolvedOpts)]),
  );
  const componentRefs = comps.map(c => ({'$ref': `#/components/${c.name}`}));
  const fns = model.functions ?? [];
  const functionRefs =
    fns.length && options.functionsLayout !== 'list'
      ? fns.map(fn => ({'$ref': `#/functions/${fn.name}`}))
      : [];
  if (fns.length) {
    out['functions'] =
      options.functionsLayout === 'list'
        ? fns.map(fn => functionDefinitionToJsonSchema(fn, resolvedOpts))
        : Object.fromEntries(
            fns.map(fn => [fn.name, functionDefinitionToJsonSchema(fn, resolvedOpts)]),
          );
  }
  const defs: Record<string, unknown> = {
    'anyComponent': componentRefs.length
      ? {'oneOf': componentRefs, 'discriminator': {'propertyName': 'component'}}
      : {'not': {}},
    'anyFunction': functionRefs.length ? {'oneOf': functionRefs} : {'not': {}},
    ...Object.fromEntries(
      Object.entries(model.types ?? {}).map(([k, v]) => [
        k,
        typeDefinitionToJsonSchema(v, resolvedOpts),
      ]),
    ),
    ...(model.surfaceProperties
      ? {'theme': surfacePropertiesToJsonSchema(model.surfaceProperties, resolvedOpts)}
      : {}),
  };
  out['$defs'] = defs;
  return out;
}

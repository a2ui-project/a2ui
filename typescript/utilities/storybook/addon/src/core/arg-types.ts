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

import {
  type A2uiCatalogSchema,
  type CatalogJsonSchemaNode,
  collectComponentProperties,
  extractEnumValues,
  extractLocalDefName,
  resolveCommonTypesRef,
  resolveLocalRef,
} from './schema-resolver.js';

/** Standard Storybook control names supported in generated `argTypes`. */
export type StorybookControlType =
  | 'object'
  | 'boolean'
  | 'check'
  | 'inline-check'
  | 'radio'
  | 'inline-radio'
  | 'select'
  | 'multi-select'
  | 'number'
  | 'range'
  | 'file'
  | 'color'
  | 'date'
  | 'text';

/** Structural control specification compatible with Storybook's `InputType['control']`. */
export type StorybookControlConfig =
  | StorybookControlType
  | false
  | {
      type?: StorybookControlType;
      disable?: boolean;
      min?: number;
      max?: number;
      step?: number;
      accept?: string;
      presetColors?: string[];
      labels?: Record<string, string>;
      [key: string]: unknown;
    };

/** Structural conditional visibility rule compatible with Storybook's `InputType['if']`. */
export type StorybookArgConditional = ({arg: string} | {global: string}) &
  ({truthy?: boolean} | {exists: boolean} | {eq: unknown} | {neq: unknown});

/** Structural Docs table metadata compatible with Storybook's `InputType['table']`. */
export interface StorybookArgTable {
  category?: string;
  subcategory?: string;
  disable?: boolean;
  defaultValue?: {
    summary?: string | undefined;
    detail?: string | undefined;
  };
  type?: {
    summary?: string | undefined;
    detail?: string | undefined;
  };
  [key: string]: unknown;
}

/** Structural Storybook `InputType` shape without leaking `storybook/internal/types`. */
export interface StorybookArgType {
  name?: string;
  description?: string;
  control?: StorybookControlConfig;
  options?: readonly unknown[];
  mapping?: Record<string, unknown>;
  if?: StorybookArgConditional;
  table?: StorybookArgTable;
  defaultValue?: never;
  [key: string]: unknown;
}

/** Map of story argument names to structural Storybook `argTypes` definitions. */
export type StorybookArgTypes = Record<string, StorybookArgType>;

/** Default structural property names omitted from generated Storybook Controls. */
export const DEFAULT_OMIT_PROPS: ReadonlySet<string> = new Set([
  'component',
  'child',
  'children',
  'items',
  'options',
  '@checks',
  '@accessibility',
]);

const STRUCTURAL_COMMON_DEFS: ReadonlySet<string> = new Set(['Child', 'ChildList', 'ComponentId']);

/** Options configuring {@link argTypesFromCatalog}. */
export interface CatalogArgTypesOptions {
  /**
   * Property names omitted from generated `ArgTypes`.
   * Defaults to {@link DEFAULT_OMIT_PROPS}.
   */
  omitProps?: ReadonlySet<string>;
  /**
   * Optional control overrides keyed by property name, full `$ref`, or `$defs` name
   * (e.g. `'#/$defs/ColorValue'`, `'ColorValue'`, `'common_types.json#/$defs/Action'`, or `'color'`).
   */
  refOverrides?: Readonly<Record<string, Partial<StorybookArgType>>>;
  /**
   * Whether to include `''` as the first option on select controls for optional
   * properties that do not declare a schema `default`. Defaults to `true`.
   */
  includeEmptyOptionForOptionalSelect?: boolean;
  /**
   * Whether to emit controls for properties whose schema resolves to a structural
   * component-graph reference (`Child`, `ChildList`, `ComponentId`). Defaults to `false`.
   */
  includeStructuralRefs?: boolean;
}

function findOverride(
  propName: string,
  rawProp: CatalogJsonSchemaNode,
  commonDefName: string | undefined,
  overrides: Readonly<Record<string, Partial<StorybookArgType>>> | undefined,
): Partial<StorybookArgType> | undefined {
  if (!overrides) {
    return undefined;
  }
  if (overrides[propName]) {
    return overrides[propName];
  }
  if (rawProp.$ref && overrides[rawProp.$ref]) {
    return overrides[rawProp.$ref];
  }
  const localDef = extractLocalDefName(rawProp.$ref);
  if (localDef && overrides[localDef]) {
    return overrides[localDef];
  }
  if (commonDefName && overrides[commonDefName]) {
    return overrides[commonDefName];
  }
  return undefined;
}

function formatDefaultSummary(value: unknown): string {
  if (typeof value === 'string') {
    return `'${value}'`;
  }
  return JSON.stringify(value);
}

function primarySchemaType(schema: CatalogJsonSchemaNode): string | undefined {
  if (typeof schema.type === 'string') {
    return schema.type;
  }
  if (Array.isArray(schema.type)) {
    if (schema.type.includes('object') || schema.type.includes('array')) {
      return 'object';
    }
    return schema.type.find(t => t !== 'null') ?? schema.type[0];
  }
  return undefined;
}

function buildNumberControl(
  resolved: CatalogJsonSchemaNode,
  isInteger: boolean,
): {type: 'number'; min?: number; max?: number; step?: number} {
  const control: {type: 'number'; min?: number; max?: number; step?: number} = {
    type: 'number',
  };
  if (typeof resolved.minimum === 'number') {
    control.min = resolved.minimum;
  }
  if (typeof resolved.maximum === 'number') {
    control.max = resolved.maximum;
  }
  if (isInteger) {
    control.step = 1;
  }
  return control;
}

function buildBaseArgType(
  rawProp: CatalogJsonSchemaNode,
  defs: Readonly<Record<string, CatalogJsonSchemaNode>> | undefined,
  commonDefName: string | undefined,
  isRequired: boolean,
  includeEmptyForOptionalSelect: boolean,
): StorybookArgType {
  const resolved = resolveLocalRef(rawProp, defs);
  const description = rawProp.description ?? resolved.description;
  const defaultValue = rawProp.default !== undefined ? rawProp.default : resolved.default;
  const localDefName = extractLocalDefName(rawProp.$ref);

  const table: StorybookArgTable = {};
  if (defaultValue !== undefined) {
    table.defaultValue = {summary: formatDefaultSummary(defaultValue)};
  }

  // 1. Enum or enum-bearing union (e.g. ColorValue, DynamicIconValue, Basic Icon.name).
  const enumValues = extractEnumValues(rawProp, defs);
  if (enumValues && enumValues.length > 0) {
    const needsEmpty = includeEmptyForOptionalSelect && !isRequired && defaultValue === undefined;
    const options = needsEmpty && !enumValues.includes('') ? ['', ...enumValues] : [...enumValues];
    table.type = {summary: localDefName ?? enumValues.map(v => `'${v}'`).join(' | ')};
    return {
      ...(description !== undefined ? {description} : {}),
      control: {type: 'select'},
      options,
      table,
    };
  }

  // 2. Standard A2UI common_types.json#/$defs/* references.
  if (commonDefName) {
    table.type = {summary: localDefName ?? commonDefName};
    switch (commonDefName) {
      case 'DynamicString':
      case 'ComponentId':
      case 'Child':
        return {
          ...(description !== undefined ? {description} : {}),
          control: {type: 'text'},
          table,
        };
      case 'DynamicBoolean':
        return {
          ...(description !== undefined ? {description} : {}),
          control: {type: 'boolean'},
          table,
        };
      case 'DynamicNumber':
        return {
          ...(description !== undefined ? {description} : {}),
          control: buildNumberControl(resolved, false),
          table,
        };
      case 'DynamicStringList':
      case 'DynamicValue':
      case 'DataBinding':
      case 'FunctionCall':
        return {
          ...(description !== undefined ? {description} : {}),
          control: {type: 'object'},
          table,
        };
      case 'Action':
        table.category = 'Actions';
        return {
          ...(description !== undefined ? {description} : {}),
          control: {type: 'text'},
          table,
        };
      default:
        return {
          ...(description !== undefined ? {description} : {}),
          control: {type: 'object'},
          table,
        };
    }
  }

  // 3. Direct primitive, array, object, or union-of-array/object schemas.
  const schemaType = primarySchemaType(resolved);
  if (schemaType === 'string') {
    table.type = {summary: localDefName ?? 'string'};
    return {
      ...(description !== undefined ? {description} : {}),
      control: {type: 'text'},
      table,
    };
  }
  if (schemaType === 'boolean') {
    table.type = {summary: localDefName ?? 'boolean'};
    return {
      ...(description !== undefined ? {description} : {}),
      control: {type: 'boolean'},
      table,
    };
  }
  if (schemaType === 'number' || schemaType === 'integer') {
    table.type = {summary: localDefName ?? schemaType};
    return {
      ...(description !== undefined ? {description} : {}),
      control: buildNumberControl(resolved, schemaType === 'integer'),
      table,
    };
  }
  if (schemaType === 'array' || schemaType === 'object' || resolved.oneOf || resolved.anyOf) {
    const summaryType =
      localDefName ??
      (Array.isArray(resolved.type) ? resolved.type.join(' | ') : (schemaType ?? 'object'));
    table.type = {summary: summaryType};
    return {
      ...(description !== undefined ? {description} : {}),
      control: {type: 'object'},
      table,
    };
  }

  table.type = {summary: localDefName ?? 'unknown'};
  return {
    ...(description !== undefined ? {description} : {}),
    control: {type: 'object'},
    table,
  };
}

/**
 * Derives Storybook `ArgTypes` directly from an A2UI v1.0 `catalog.json`
 * component definition, resolving `#/$defs/*`, `allOf`/`oneOf`/`anyOf`, and
 * `common_types.json#/$defs/*` without catalog-specific hardcoding.
 */
export function argTypesFromCatalog(
  catalogJson: A2uiCatalogSchema,
  componentName: string,
  options?: CatalogArgTypesOptions,
): StorybookArgTypes {
  const componentSchema = catalogJson.components?.[componentName];
  if (!componentSchema) {
    throw new Error(
      `Component "${componentName}" not found in catalog "${catalogJson.catalogId ?? catalogJson.title ?? 'unknown'}".`,
    );
  }

  const omitProps = options?.omitProps ?? DEFAULT_OMIT_PROPS;
  const includeEmpty = options?.includeEmptyOptionForOptionalSelect ?? true;
  const includeStructuralRefs = options?.includeStructuralRefs ?? false;
  const defs = catalogJson.$defs;

  const {properties, required} = collectComponentProperties(componentSchema, defs);
  const argTypes: StorybookArgTypes = {};

  for (const [propName, rawProp] of Object.entries(properties)) {
    if (omitProps.has(propName)) {
      continue;
    }

    const commonDefName = resolveCommonTypesRef(rawProp, defs);
    const override = findOverride(propName, rawProp, commonDefName, options?.refOverrides);
    if (
      !includeStructuralRefs &&
      !override &&
      commonDefName &&
      STRUCTURAL_COMMON_DEFS.has(commonDefName)
    ) {
      continue;
    }

    const base = buildBaseArgType(
      rawProp,
      defs,
      commonDefName,
      required.has(propName),
      includeEmpty,
    );
    if (override) {
      argTypes[propName] = {
        ...base,
        ...override,
        table: {
          ...base.table,
          ...override.table,
        },
      };
    } else {
      argTypes[propName] = base;
    }
  }

  return argTypes;
}

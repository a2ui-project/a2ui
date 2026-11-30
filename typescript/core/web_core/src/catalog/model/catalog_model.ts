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

import type {A2uiMetadata} from '../../common/metadata.js';
import {isPlainRecord} from './format_validators.js';

/** Current Catalog Document format version discriminator. */
export const CATALOG_DOCUMENT_FORMAT_VERSION = '1.0' as const;

export type CatalogMetadata = A2uiMetadata;
export type AllowedCallers = 'rendererOnly' | 'agentOnly' | 'rendererOrAgent';
export type EnumPrimitiveValue = string | number | boolean;
export type EnumValueType = 'string' | 'number' | 'boolean';

/** Common documentation and deprecation metadata carried by every `TypeDefinition`. */
export interface TypeMeta {
  readonly description?: string;
  readonly deprecated?: boolean;
  readonly deprecatedReason?: string;
}

interface LeafTypeBase<K extends string> extends TypeMeta {
  readonly type: K;
}
interface NumericTypeBase<K extends 'number' | 'integer'> extends TypeMeta {
  readonly type: K;
  readonly dynamic?: boolean;
  readonly min?: number;
  readonly max?: number;
  readonly default?: number;
}
interface ObjectTypeBase<P, A> extends TypeMeta {
  readonly type: 'object';
  readonly dynamic?: boolean;
  readonly properties?: readonly P[];
  readonly additionalProperties?: boolean | A;
  readonly atLeastOneOf?: readonly (readonly string[])[];
  readonly default?: Readonly<Record<string, unknown>>;
}
interface ArrayTypeBase<I> extends TypeMeta {
  readonly type: 'array';
  readonly dynamic?: boolean;
  readonly items?: I;
  readonly minItems?: number;
  readonly maxItems?: number;
  readonly uniqueItems?: boolean;
  readonly default?: readonly unknown[];
}
interface UnionTypeBase<V> extends TypeMeta {
  readonly type: 'union';
  readonly variants: readonly V[];
  readonly exclusive?: boolean;
  readonly dynamic?: boolean;
  readonly default?: unknown;
}
interface ReturnObjBase<K extends 'void' | 'validationResult'> {
  readonly type: K;
  readonly description?: string;
}

export interface StringTypeDefinition extends TypeMeta {
  readonly type: 'string';
  readonly dynamic?: boolean;
  readonly format?: string | readonly string[];
  readonly pattern?: string;
  readonly minLength?: number;
  readonly maxLength?: number;
  readonly default?: string;
}
export type NumberTypeDefinition = NumericTypeBase<'number'>;
export type IntegerTypeDefinition = NumericTypeBase<'integer'>;
export interface BooleanTypeDefinition extends TypeMeta {
  readonly type: 'boolean';
  readonly dynamic?: boolean;
  readonly default?: boolean;
}
export interface EnumTypeDefinition extends TypeMeta {
  readonly type: 'enum';
  readonly values: readonly EnumPrimitiveValue[];
  readonly valueType?: EnumValueType;
  readonly dynamic?: boolean;
  readonly default?: EnumPrimitiveValue;
}
export interface ConstTypeDefinition extends TypeMeta {
  readonly type: 'const';
  readonly value: string | number | boolean | null;
}
export interface AnyTypeDefinition extends TypeMeta {
  readonly type: 'any';
  readonly dynamic?: boolean;
  readonly nullable?: boolean;
  readonly default?: unknown;
}
export interface RefTypeDefinition extends TypeMeta {
  readonly type: 'ref';
  readonly ref: string;
  readonly default?: unknown;
}
/** In-memory-only legacy escape hatch holding an untranslatable JSON Schema fragment. */
export interface RawJsonSchemaTypeDefinition extends TypeMeta {
  readonly type: 'rawJsonSchema';
  readonly schema: Readonly<Record<string, unknown>>;
}

export type DataBindingTypeDefinition = LeafTypeBase<'dataBinding'>;
export type FunctionCallTypeDefinition = LeafTypeBase<'functionCall'>;
export type ChildTypeDefinition = LeafTypeBase<'child'>;
export type ChildListTypeDefinition = LeafTypeBase<'childList'>;
export type ActionTypeDefinition = LeafTypeBase<'action'>;
export type CheckRuleTypeDefinition = LeafTypeBase<'checkRule'>;
export type AccessibilityTypeDefinition = LeafTypeBase<'accessibility'>;

export interface DataObjectTypeDefinition extends ObjectTypeBase<
  DataParameterDefinition,
  DataTypeDefinition
> {}
export interface DataArrayTypeDefinition extends ArrayTypeBase<DataTypeDefinition> {}
export interface DataUnionTypeDefinition extends UnionTypeBase<DataTypeDefinition> {}
export interface ComponentObjectTypeDefinition extends ObjectTypeBase<
  ComponentParameterDefinition,
  TypeDefinition
> {}
export interface ComponentArrayTypeDefinition extends ArrayTypeBase<TypeDefinition> {}
export interface ComponentUnionTypeDefinition extends UnionTypeBase<TypeDefinition> {}

export type ObjectTypeDefinition = DataObjectTypeDefinition | ComponentObjectTypeDefinition;
export type ArrayTypeDefinition = DataArrayTypeDefinition | ComponentArrayTypeDefinition;
export type UnionTypeDefinition = DataUnionTypeDefinition | ComponentUnionTypeDefinition;

type ScalarDataType =
  | StringTypeDefinition
  | NumberTypeDefinition
  | IntegerTypeDefinition
  | BooleanTypeDefinition
  | EnumTypeDefinition
  | ConstTypeDefinition
  | AnyTypeDefinition
  | DataBindingTypeDefinition
  | FunctionCallTypeDefinition
  | RefTypeDefinition
  | RawJsonSchemaTypeDefinition;

/** The 13 canonical data type variants plus the in-memory `rawJsonSchema` escape hatch. */
export type DataTypeDefinition =
  | ScalarDataType
  | DataObjectTypeDefinition
  | DataArrayTypeDefinition
  | DataUnionTypeDefinition;

/** The 5 component-only type variants. */
export type ComponentOnlyTypeDefinition =
  | ChildTypeDefinition
  | ChildListTypeDefinition
  | ActionTypeDefinition
  | CheckRuleTypeDefinition
  | AccessibilityTypeDefinition;

/** The 18 canonical type variants plus the in-memory `rawJsonSchema` escape hatch. */
export type TypeDefinition =
  | ScalarDataType
  | ComponentObjectTypeDefinition
  | ComponentArrayTypeDefinition
  | ComponentUnionTypeDefinition
  | ComponentOnlyTypeDefinition;

/** Named parameter fields flattened onto a `TypeDefinition`. */
export interface ParameterMeta {
  readonly name: string;
  readonly required?: boolean;
}
export type DataParameterDefinition = DataTypeDefinition & ParameterMeta;
export type ComponentParameterDefinition = TypeDefinition & ParameterMeta;
export type ParameterDefinition = ComponentParameterDefinition;

/** Shorthand string forms for a function's return type. */
export type FunctionReturnShorthand =
  | 'string'
  | 'number'
  | 'integer'
  | 'boolean'
  | 'array'
  | 'object'
  | 'validationResult'
  | 'any'
  | 'void';
export type VoidReturnDefinition = ReturnObjBase<'void'>;
export type ValidationResultReturnDefinition = ReturnObjBase<'validationResult'>;
export type FunctionReturnDefinition =
  | FunctionReturnShorthand
  | VoidReturnDefinition
  | ValidationResultReturnDefinition
  | DataTypeDefinition;

/** Canonical semantic definition of a catalog component. */
export interface ComponentDefinition {
  readonly name: string;
  readonly description?: string;
  readonly checkable?: boolean;
  readonly parameters?: readonly ComponentParameterDefinition[];
  readonly atLeastOneOf?: readonly (readonly string[])[];
  readonly allowedParents?: readonly string[];
  readonly allowedChildren?: readonly string[];
  readonly metadata?: CatalogMetadata;
  readonly deprecated?: boolean;
  readonly deprecatedReason?: string;
}

/** Canonical semantic definition of a catalog function. */
export interface FunctionDefinition {
  readonly name: string;
  readonly description?: string;
  readonly returnType: FunctionReturnDefinition;
  readonly allowedCallers?: AllowedCallers;
  readonly requiresUserActivation?: boolean;
  readonly parameters?: readonly DataParameterDefinition[];
  readonly atLeastOneOf?: readonly (readonly string[])[];
  readonly additionalParameters?: boolean | DataTypeDefinition;
  readonly deprecated?: boolean;
  readonly deprecatedReason?: string;
}

/** Canonical definition of customizable surface-level properties (v0.9 `theme`). */
export interface SurfacePropertiesDefinition {
  readonly description?: string;
  readonly properties?: readonly DataParameterDefinition[];
  readonly additionalProperties?: boolean | DataTypeDefinition;
}

/** Canonical immutable in-memory representation of an A2UI catalog. */
export interface CatalogModel {
  readonly $schema?: string;
  readonly formatVersion: typeof CATALOG_DOCUMENT_FORMAT_VERSION;
  readonly catalogId: string;
  readonly protocolVersion?: string;
  readonly title?: string;
  readonly description?: string;
  readonly instructions?: string;
  readonly metadata?: CatalogMetadata;
  readonly types?: Readonly<Record<string, DataTypeDefinition>>;
  readonly surfaceProperties?: SurfacePropertiesDefinition;
  readonly components?: readonly ComponentDefinition[];
  readonly functions?: readonly FunctionDefinition[];
}

const wset = (s: string): ReadonlySet<string> => new Set(s.split(' '));
export const DATA_TYPE_KINDS = wset(
  'string number integer boolean enum const any object array union dataBinding functionCall ref',
);
export const COMPONENT_ONLY_TYPE_KINDS = wset('child childList action checkRule accessibility');
export const FUNCTION_RETURN_SHORTHANDS = wset(
  'string number integer boolean array object validationResult any void',
);
export const FORBIDDEN_COMPONENT_PARAM_NAMES = wset(
  'component id @catalogId @accessibility @metadata @checks',
);

const COARSE_RETURN_KINDS = wset('string number boolean array object validationResult any void');

/** Extracts the coarse protocol return type identifier string from a {@link FunctionReturnDefinition}. */
export function functionReturnTypeName(returnType: FunctionReturnDefinition): string {
  if (typeof returnType === 'string') return returnType === 'integer' ? 'number' : returnType;
  if (COARSE_RETURN_KINDS.has(returnType.type)) return returnType.type;
  if (returnType.type === 'integer') return 'number';
  if (returnType.type === 'enum') {
    if (returnType.valueType) return returnType.valueType;
    if (!returnType.values.length) return 'string';
    const f = typeof returnType.values[0];
    return (f === 'string' || f === 'number' || f === 'boolean') &&
      returnType.values.every(v => typeof v === f)
      ? f
      : 'any';
  }
  if (returnType.type === 'const') {
    const t = typeof returnType.value;
    return t === 'string' || t === 'number' || t === 'boolean' ? t : 'any';
  }
  return 'any';
}

/** Type guard checking whether a value is a canonical {@link ComponentDefinition}. */
export function isComponentDefinition(value: unknown): value is ComponentDefinition {
  if (!isPlainRecord(value)) return false;
  const v = value as {
    name?: unknown;
    _def?: unknown;
    safeParse?: unknown;
    type?: unknown;
    schema?: unknown;
    definition?: unknown;
    returnType?: unknown;
    parameters?: unknown;
    checkable?: unknown;
  };
  return (
    typeof v.name === 'string' &&
    v.name.length > 0 &&
    v._def === undefined &&
    v.safeParse === undefined &&
    v.type === undefined &&
    v.schema === undefined &&
    v.definition === undefined &&
    v.returnType === undefined &&
    (v.parameters === undefined || Array.isArray(v.parameters)) &&
    (v.checkable === undefined || typeof v.checkable === 'boolean')
  );
}

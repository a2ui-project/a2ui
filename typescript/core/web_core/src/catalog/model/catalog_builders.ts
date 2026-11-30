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
  parseCatalogDocument,
  validateComponentDefinition,
  validateFunctionDefinition,
} from './catalog_document.js';
import {
  CATALOG_DOCUMENT_FORMAT_VERSION,
  type AccessibilityTypeDefinition,
  type ActionTypeDefinition,
  type AnyTypeDefinition,
  type BooleanTypeDefinition,
  type CatalogModel,
  type CheckRuleTypeDefinition,
  type ChildListTypeDefinition,
  type ChildTypeDefinition,
  type ComponentArrayTypeDefinition,
  type ComponentDefinition,
  type ComponentObjectTypeDefinition,
  type ComponentParameterDefinition,
  type ComponentUnionTypeDefinition,
  type DataBindingTypeDefinition,
  type DataParameterDefinition,
  type DataTypeDefinition,
  type EnumPrimitiveValue,
  type EnumTypeDefinition,
  type FunctionCallTypeDefinition,
  type FunctionDefinition,
  type IntegerTypeDefinition,
  type NumberTypeDefinition,
  type RefTypeDefinition,
  type StringTypeDefinition,
  type SurfacePropertiesDefinition,
  type TypeDefinition,
  type TypeMeta,
} from './catalog_model.js';

/** Options for `defineParameter` / `a2uiType.param`. */
export interface ParameterOptions<Req extends boolean = false> {
  readonly required?: Req;
}

type ParamResult<N extends string, T extends TypeDefinition, R extends boolean> = Readonly<
  {readonly name: N} & (R extends true ? {readonly required: true} : {readonly required?: false}) &
    T
>;

/** Combines a parameter name, optional `required` flag, and a {@link TypeDefinition}. */
export function defineParameter<
  const Name extends string,
  const TypeDef extends TypeDefinition,
  const Req extends boolean = false,
>(name: Name, typeDef: TypeDef, options?: ParameterOptions<Req>): ParamResult<Name, TypeDef, Req> {
  const req = options?.required !== undefined ? {required: options.required} : {};
  return Object.freeze({name, ...req, ...typeDef}) as ParamResult<Name, TypeDef, Req>;
}

type OptBuilder<K extends string, Def extends {readonly type: K}> = {
  (): Readonly<{readonly type: K}>;
  <const Opts extends Omit<Def, 'type'>>(options: Opts): Readonly<{readonly type: K} & Opts>;
};
type MetaBuilder<Def extends TypeMeta> = {
  (): Readonly<Def>;
  <const Opts extends TypeMeta>(options: Opts): Readonly<Def & Opts>;
};
type ReqArgBuilder<K extends string, Field extends string, Arg, OptsBase> = {
  <const V extends Arg>(value: V): Readonly<{readonly type: K} & {[P in Field]: V}>;
  <const V extends Arg, const Opts extends OptsBase>(
    value: V,
    options: Opts,
  ): Readonly<{readonly type: K} & {[P in Field]: V} & Opts>;
};
type OptArgBuilder<K extends string, Field extends string, Arg, OptsBase> = {
  (): Readonly<{readonly type: K}>;
  <const V extends Arg>(value: V): Readonly<{readonly type: K} & {[P in Field]: V}>;
  <const V extends Arg | undefined, const Opts extends OptsBase>(
    value: V,
    options: Opts,
  ): Readonly<
    {readonly type: K} & (V extends Arg ? {[P in Field]: V} : Record<never, never>) & Opts
  >;
};

/** Strongly typed builder surface for canonical A2UI {@link TypeDefinition} nodes. */
export interface A2uiTypeBuilders {
  readonly string: OptBuilder<'string', StringTypeDefinition>;
  readonly number: OptBuilder<'number', NumberTypeDefinition>;
  readonly integer: OptBuilder<'integer', IntegerTypeDefinition>;
  readonly boolean: OptBuilder<'boolean', BooleanTypeDefinition>;
  readonly any: OptBuilder<'any', AnyTypeDefinition>;
  readonly enum: ReqArgBuilder<
    'enum',
    'values',
    readonly [EnumPrimitiveValue, ...EnumPrimitiveValue[]],
    Omit<EnumTypeDefinition, 'type' | 'values'>
  >;
  readonly const: ReqArgBuilder<'const', 'value', string | number | boolean | null, TypeMeta>;
  readonly object: OptArgBuilder<
    'object',
    'properties',
    readonly ComponentParameterDefinition[],
    Omit<ComponentObjectTypeDefinition, 'type' | 'properties'>
  >;
  readonly array: OptArgBuilder<
    'array',
    'items',
    TypeDefinition,
    Omit<ComponentArrayTypeDefinition, 'type' | 'items'>
  >;
  readonly union: ReqArgBuilder<
    'union',
    'variants',
    readonly [TypeDefinition, ...TypeDefinition[]],
    Omit<ComponentUnionTypeDefinition, 'type' | 'variants'>
  >;
  readonly ref: ReqArgBuilder<'ref', 'ref', string, Omit<RefTypeDefinition, 'type' | 'ref'>>;
  readonly dataBinding: MetaBuilder<DataBindingTypeDefinition>;
  readonly functionCall: MetaBuilder<FunctionCallTypeDefinition>;
  readonly child: MetaBuilder<ChildTypeDefinition>;
  readonly childList: MetaBuilder<ChildListTypeDefinition>;
  readonly action: MetaBuilder<ActionTypeDefinition>;
  readonly checkRule: MetaBuilder<CheckRuleTypeDefinition>;
  readonly accessibility: MetaBuilder<AccessibilityTypeDefinition>;
  readonly param: typeof defineParameter;
}

const simple = (type: string) => (options?: Record<string, unknown>) =>
  Object.freeze({type, ...(options ?? {})});

/** Ergonomic zero-dependency builders for canonical A2UI {@link TypeDefinition} nodes. */
export const a2uiType: A2uiTypeBuilders = Object.freeze({
  string: simple('string'),
  number: simple('number'),
  integer: simple('integer'),
  boolean: simple('boolean'),
  any: simple('any'),
  dataBinding: simple('dataBinding'),
  functionCall: simple('functionCall'),
  child: simple('child'),
  childList: simple('childList'),
  action: simple('action'),
  checkRule: simple('checkRule'),
  accessibility: simple('accessibility'),
  enum: (values: readonly EnumPrimitiveValue[], opts?: Record<string, unknown>) =>
    Object.freeze({type: 'enum', values: Object.freeze([...values]), ...(opts ?? {})}),
  const: (value: string | number | boolean | null, opts?: TypeMeta) =>
    Object.freeze({type: 'const', value, ...(opts ?? {})}),
  object: (properties?: readonly ComponentParameterDefinition[], opts?: Record<string, unknown>) =>
    Object.freeze({
      type: 'object',
      ...(properties !== undefined ? {properties} : {}),
      ...(opts ?? {}),
    }),
  array: (items?: TypeDefinition, opts?: Record<string, unknown>) =>
    Object.freeze({type: 'array', ...(items !== undefined ? {items} : {}), ...(opts ?? {})}),
  union: (variants: readonly TypeDefinition[], opts?: Record<string, unknown>) =>
    Object.freeze({type: 'union', variants: Object.freeze([...variants]), ...(opts ?? {})}),
  ref: (ref: string, opts?: Record<string, unknown>) =>
    Object.freeze({type: 'ref', ref, ...(opts ?? {})}),
  param: defineParameter,
}) as unknown as A2uiTypeBuilders;

/** Short alias for {@link a2uiType}. */
export const t = a2uiType;

/** Defines and validates a canonical {@link ComponentDefinition} while preserving literal prop types. */
export function defineComponent<const Def extends ComponentDefinition>(def: Def): Def {
  validateComponentDefinition(def);
  return Object.freeze(def);
}

/** Defines and validates a canonical {@link FunctionDefinition} while preserving literal argument types. */
export function defineFunction<const Def extends FunctionDefinition>(def: Def): Def {
  validateFunctionDefinition(def);
  return Object.freeze(def);
}

/** Defines a canonical {@link SurfacePropertiesDefinition} (surface-level theme/properties). */
export function defineSurfaceProperties<
  const Def extends {
    readonly description?: string;
    readonly properties?: readonly DataParameterDefinition[];
    readonly additionalProperties?: boolean | DataTypeDefinition;
  },
>(def: Def): Def & SurfacePropertiesDefinition {
  return Object.freeze(def) as Def & SurfacePropertiesDefinition;
}

/** Input shape accepted by {@link defineCatalog} (`formatVersion` defaults to `'1.0'`). */
export type CatalogModelInput = Omit<CatalogModel, 'formatVersion'> & {
  readonly formatVersion?: typeof CATALOG_DOCUMENT_FORMAT_VERSION;
};

/** Defines, validates, and deeply freezes a canonical {@link CatalogModel}. */
export const defineCatalog = <const Input extends CatalogModelInput>(model: Input): CatalogModel =>
  parseCatalogDocument({
    ...model,
    formatVersion: model.formatVersion ?? CATALOG_DOCUMENT_FORMAT_VERSION,
  });

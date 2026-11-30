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

import type {ActionDispatchOptions} from '../../common/metadata.js';
import type {
  ComponentDefinition,
  ComponentParameterDefinition,
  DataParameterDefinition,
  DataTypeDefinition,
  FunctionDefinition,
  ParameterDefinition,
  TypeDefinition,
} from './catalog_model.js';

/** Resolved accessibility attributes produced by `GenericBinder`. */
export interface ModelResolvedAccessibility {
  label?: string;
  description?: string;
  live?: 'off' | 'polite' | 'assertive';
  hidden?: boolean;
}
/** Resolved child reference item produced by `GenericBinder` for `childList`. */
export interface ModelResolvedChildRef {
  id: string;
  basePath: string;
}
/** Structured check rule outcome produced by `GenericBinder` for `checkable` components. */
export interface ModelValidationResult {
  valid: boolean;
  message: string;
  code?: string;
  severity: 'error' | 'warning' | 'info';
}
/** Resolved check-rule properties attached by `GenericBinder`. */
export interface ModelCheckProps {
  isValid?: boolean;
  validationErrors?: string[];
  validationResults?: ModelValidationResult[];
}

type TypesMap = Readonly<Record<string, DataTypeDefinition>>;
type Prettify<T> = {[K in keyof T]: T[K]} & {};
type Next<D extends readonly unknown[]> = [...D, unknown];
type LeafValueMap = {
  string: string;
  number: number;
  integer: number;
  boolean: boolean;
  any: unknown;
  child: string;
  childList: (string | ModelResolvedChildRef)[];
  action: (options?: ActionDispatchOptions) => Promise<void>;
  accessibility: ModelResolvedAccessibility;
  checkRule: unknown;
  dataBinding: unknown;
  functionCall: unknown;
};

type InferParamMap<
  Params extends readonly ParameterDefinition[],
  Types extends TypesMap,
  D extends readonly unknown[] = [],
> = {
  [P in Params[number] as P['required'] extends true ? P['name'] : never]: InferTypeDefinitionValue<
    P,
    Types,
    D
  >;
} & {
  [P in Params[number] as P['required'] extends true
    ? never
    : P['name']]?: InferTypeDefinitionValue<P, Types, D>;
};

type InferObjectExtra<T, Types extends TypesMap, D extends readonly unknown[]> = T extends {
  readonly additionalProperties: true;
}
  ? Record<string, unknown>
  : T extends {readonly additionalProperties: infer Extra extends TypeDefinition}
    ? TypeDefinition extends Extra
      ? Record<never, never>
      : Record<string, InferTypeDefinitionValue<Extra, Types, D>>
    : Record<never, never>;

type IsDynamicDef<
  T extends TypeDefinition,
  Types extends TypesMap,
  D extends readonly unknown[] = [],
> = D['length'] extends 8
  ? false
  : TypeDefinition extends T
    ? false
    : DataTypeDefinition extends T
      ? false
      : T extends {readonly dynamic: true} | {readonly type: 'dataBinding' | 'functionCall'}
        ? true
        : T extends {readonly type: 'ref'; readonly ref: infer R extends string}
          ? R extends keyof Types
            ? IsDynamicDef<Types[R], Types, Next<D>>
            : false
          : T extends {
                readonly type: 'union';
                readonly variants: readonly (infer V extends TypeDefinition)[];
              }
            ? true extends IsDynamicDef<V, Types, Next<D>>
              ? true
              : false
            : false;

type InferObjVal<T, Types extends TypesMap, D extends readonly unknown[]> = T extends {
  readonly properties: infer Props extends readonly ComponentParameterDefinition[];
}
  ? T extends {readonly dynamic: true}
    ? Prettify<InferParamMap<Props, Types, D> & InferObjectExtra<T, Types, D>>
    : Prettify<
        InferParamMap<Props, Types, D> & GenSetters<Props, Types, D> & InferObjectExtra<T, Types, D>
      >
  : T extends {readonly additionalProperties: infer Extra extends TypeDefinition}
    ? TypeDefinition extends Extra
      ? Record<string, unknown>
      : Record<string, InferTypeDefinitionValue<Extra, Types, D>>
    : Record<string, unknown>;

/** Infers the resolved runtime TypeScript value type of a canonical {@link TypeDefinition}. */
export type InferTypeDefinitionValue<
  T extends TypeDefinition,
  Types extends TypesMap = Record<never, never>,
  D extends readonly unknown[] = [],
> = D['length'] extends 8
  ? unknown
  : TypeDefinition extends T
    ? unknown
    : DataTypeDefinition extends T
      ? unknown
      : T extends {readonly type: infer K extends keyof LeafValueMap}
        ? LeafValueMap[K]
        : T extends {readonly type: 'enum'; readonly values: readonly (infer V)[]}
          ? V
          : T extends {readonly type: 'const'; readonly value: infer V}
            ? V
            : T extends {readonly type: 'ref'; readonly ref: infer R extends string}
              ? R extends keyof Types
                ? InferTypeDefinitionValue<Types[R], Types, Next<D>>
                : unknown
              : T extends {readonly type: 'array'}
                ? T extends {readonly items: infer Item extends TypeDefinition}
                  ? TypeDefinition extends Item
                    ? unknown[]
                    : InferTypeDefinitionValue<Item, Types, Next<D>>[]
                  : unknown[]
                : T extends {readonly type: 'object'}
                  ? InferObjVal<T, Types, Next<D>>
                  : T extends {
                        readonly type: 'union';
                        readonly variants: readonly (infer V extends TypeDefinition)[];
                      }
                    ? InferTypeDefinitionValue<V, Types, Next<D>>
                    : unknown;

type GenSetters<
  Params extends readonly ComponentParameterDefinition[],
  Types extends TypesMap,
  D extends readonly unknown[] = [],
> = {
  [P in Params[number] as IsDynamicDef<P, Types, D> extends true
    ? `set${Capitalize<P['name']>}`
    : never]-?: (value: InferTypeDefinitionValue<P, Types, D>) => void;
};

/** Infers the resolved runtime prop map produced by `GenericBinder` for a {@link ComponentDefinition}. */
export type ResolveDefinitionProps<
  Def extends ComponentDefinition,
  Types extends TypesMap = Record<never, never>,
> = ComponentDefinition extends Def
  ? Record<string, unknown>
  : Prettify<
      (Def['parameters'] extends readonly ComponentParameterDefinition[]
        ? InferParamMap<Def['parameters'], Types> & GenSetters<Def['parameters'], Types>
        : Record<never, never>) &
        ModelCheckProps & {
          accessibility?: ModelResolvedAccessibility;
          '@accessibility'?: ModelResolvedAccessibility;
        }
    >;

/** Infers the runtime argument object type for a canonical {@link FunctionDefinition}. */
export type ResolveFunctionDefinitionArgs<
  Def extends FunctionDefinition,
  Types extends TypesMap = Record<never, never>,
> = FunctionDefinition extends Def
  ? Record<string, unknown>
  : Def extends {readonly parameters: infer Params extends readonly DataParameterDefinition[]}
    ? Def extends {readonly additionalParameters: true}
      ? Prettify<InferParamMap<Params, Types> & Record<string, unknown>>
      : Def extends {readonly additionalParameters: infer Extra extends DataTypeDefinition}
        ? DataTypeDefinition extends Extra
          ? Prettify<InferParamMap<Params, Types>>
          : Prettify<
              InferParamMap<Params, Types> & Record<string, InferTypeDefinitionValue<Extra, Types>>
            >
        : Prettify<InferParamMap<Params, Types>>
    : Record<string, unknown>;

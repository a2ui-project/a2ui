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

import type {
  ComponentDefinition,
  DataTypeDefinition,
  FunctionDefinition,
  SurfacePropertiesDefinition,
  TypeDefinition,
} from './model/catalog_model.js';
import type {ModelEnvelopeLayout} from './model/model_semantics.js';
import type {ValidationOutcome} from './model/model_validator.js';

/** Minimal child-reference options structural type (avoids importing versioned schema files). */
export interface LegacyChildRefOptions {
  readonly childRefNames?: ReadonlySet<string>;
  readonly childListRefNames?: ReadonlySet<string>;
  readonly childPropertyNames?: ReadonlySet<string>;
  readonly lenientIntersection?: boolean;
  readonly catchallDynamic?: boolean;
  readonly protocolVersion?: string;
}

/** Options when deriving a legacy runtime schema from canonical `CatalogModel` IR. */
export interface LegacyModelToSchemaOptions {
  readonly protocolVersion?: string;
  readonly rootDoc?: Readonly<Record<string, unknown>>;
  readonly defaultClosed?: boolean;
}

/** Result of converting a legacy schema into canonical {@link TypeDefinition} IR. */
export interface LegacyConvertedTypeModel {
  readonly type: TypeDefinition;
  readonly types?: Readonly<Record<string, DataTypeDefinition>>;
  readonly openEmptyStub?: boolean;
  readonly stripUnknown?: boolean;
}

type CompMeta = Pick<ComponentDefinition, 'allowedParents' | 'allowedChildren' | 'metadata'>;
type FnMeta = Pick<FunctionDefinition, 'description' | 'allowedCallers' | 'requiresUserActivation'>;
type Types = Readonly<Record<string, DataTypeDefinition>>;
type Opts = LegacyModelToSchemaOptions;
type Raw = Readonly<Record<string, unknown>>;
type DefRes = {readonly name: string; readonly type: DataTypeDefinition; readonly types?: Types};
type CompRes = {
  readonly definition: ComponentDefinition;
  readonly types?: Types;
  readonly mixinTypes?: Types;
};
type FnRes = {readonly definition: FunctionDefinition; readonly types?: Types};

/** Pluggable compatibility adapter bridging legacy schema-library entries into `CatalogModel` core. */
export interface LegacySchemaAdapter {
  isLegacySchema(value: unknown): boolean;
  validate(schema: unknown, value: unknown): ValidationOutcome;
  hasCustomValidation(schema: unknown): boolean;
  toTypeDefinition(schema: unknown, options?: LegacyChildRefOptions): LegacyConvertedTypeModel;
  toComponentEnvelopeLayout(schema: unknown): ModelEnvelopeLayout;
  themeSchemaToSurfaceProperties(schema: unknown): SurfacePropertiesDefinition | undefined;
  getDeclaredKeys(schema: unknown): Set<string>;
  defModelToTypeDef(defModel: unknown): DefRes;
  componentSchemaToDefinitionWithTypes(
    name: string,
    schema: unknown,
    meta?: CompMeta,
    options?: LegacyChildRefOptions,
  ): CompRes;
  functionSchemaToDefinitionWithTypes(
    name: string,
    returnType: string,
    schema: unknown,
    meta?: FnMeta,
  ): FnRes;
  componentDefinitionToLegacySchema(
    def: ComponentDefinition,
    types?: Types,
    options?: Opts,
  ): unknown;
  functionDefinitionToLegacySchema(def: FunctionDefinition, types?: Types, options?: Opts): unknown;
  surfacePropertiesToLegacySchema(
    sp: SurfacePropertiesDefinition,
    types?: Types,
    options?: Opts,
  ): unknown;
  rawJsonSchemaToLegacySchema(raw: Raw, rootDoc?: Raw, options?: Opts): unknown;
}

let activeAdapter: LegacySchemaAdapter | undefined;

/** Registers the active {@link LegacySchemaAdapter} for legacy schema-backed entries. */
export function registerLegacySchemaAdapter(adapter: LegacySchemaAdapter): void {
  activeAdapter = adapter;
}

/** Returns the currently registered {@link LegacySchemaAdapter}, or `undefined` in zero-dep mode. */
export const getLegacySchemaAdapter = (): LegacySchemaAdapter | undefined => activeAdapter;

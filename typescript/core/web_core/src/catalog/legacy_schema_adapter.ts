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
  /** Key-level intersection pruning for `extractRefFields` compatibility. */
  readonly lenientIntersection?: boolean;
  /** Promotes static one-sided keys intersected with a dynamic catchall for `GenericBinder`. */
  readonly catchallDynamic?: boolean;
}

/** Result of converting a legacy schema into canonical {@link TypeDefinition} IR. */
export interface LegacyConvertedTypeModel {
  readonly type: TypeDefinition;
  readonly types?: Readonly<Record<string, DataTypeDefinition>>;
  readonly openEmptyStub?: boolean;
}

/**
 * Pluggable compatibility adapter bridging legacy schema-library entries (such as
 * Zod schemas) into the zero-dependency canonical `CatalogModel` core runtime.
 *
 * Registered automatically by `@a2ui/web_core` and `@a2ui/web_core/zod`. Core
 * modules (`src/catalog/model/*`, `src/processing/*`, `src/validation/*`,
 * `src/resolution/*`) depend ONLY on this interface, establishing a strict
 * one-way boundary ready for extracting `@a2ui/zod`.
 */
export interface LegacySchemaAdapter {
  /** Returns whether `value` is a legacy schema instance managed by this adapter. */
  isLegacySchema(value: unknown): boolean;

  /** Validates `value` against a legacy schema (used for custom refinements/transforms). */
  validate(schema: unknown, value: unknown): ValidationOutcome;

  /** Returns whether `schema` carries custom validation/transform callbacks beyond `CatalogModel`. */
  hasCustomValidation(schema: unknown): boolean;

  /** Directly converts a legacy schema into canonical {@link TypeDefinition} IR (cached per options). */
  toTypeDefinition(schema: unknown, options?: LegacyChildRefOptions): LegacyConvertedTypeModel;

  /** Computes the envelope mixin layout of a legacy component schema. */
  toComponentEnvelopeLayout(schema: unknown): ModelEnvelopeLayout;

  /** Converts a legacy component schema into a canonical {@link ComponentDefinition}. */
  componentSchemaToDefinition(
    name: string,
    schema: unknown,
    meta?: Pick<ComponentDefinition, 'allowedParents' | 'allowedChildren' | 'metadata'>,
    options?: LegacyChildRefOptions,
  ): ComponentDefinition;

  /** Converts a legacy function schema into a canonical {@link FunctionDefinition}. */
  functionSchemaToDefinition(
    name: string,
    returnType: string,
    schema: unknown,
    meta?: Pick<FunctionDefinition, 'description' | 'allowedCallers' | 'requiresUserActivation'>,
  ): FunctionDefinition;

  /** Converts a legacy theme schema into a canonical {@link SurfacePropertiesDefinition}. */
  themeSchemaToSurfaceProperties(schema: unknown): SurfacePropertiesDefinition | undefined;
}

let activeAdapter: LegacySchemaAdapter | undefined;

/**
 * Registers the active {@link LegacySchemaAdapter} used when core encounters a
 * legacy schema-backed component, function, or theme without a canonical `definition`.
 */
export function registerLegacySchemaAdapter(adapter: LegacySchemaAdapter): void {
  activeAdapter = adapter;
}

/**
 * Returns the currently registered {@link LegacySchemaAdapter}, or `undefined`
 * when running in pure zero-dependency mode.
 */
export function getLegacySchemaAdapter(): LegacySchemaAdapter | undefined {
  return activeAdapter;
}

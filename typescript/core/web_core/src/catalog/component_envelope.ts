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
 * Component envelope mixins: the protocol fields a component object carries
 * beside its own properties (`ComponentCommon` and `Checkable`).
 *
 * Zero-Zod core module: canonical `ComponentDefinition` targets are analyzed
 * directly via `definitionEnvelopeLayout`, while legacy schema targets delegate
 * through the registered {@link LegacySchemaAdapter}.
 *
 * TODO(#4082): remove the legacy bare v1.0 mixin fallback. It only exists so
 * agents written before the `@` keys keep working during the transition.
 */

import {isAtLeastVersion} from '../common/semver.js';
import {A2uiValidationError} from '../errors.js';
import {getLegacySchemaAdapter} from './legacy_schema_adapter.js';
import {isComponentDefinition, type ComponentDefinition} from './model/catalog_model.js';
import {definitionEnvelopeLayout} from './model/model_semantics.js';

/** The bare names of the component envelope mixins. */
export const COMPONENT_MIXIN_KEYS = ['metadata', 'catalogId', 'accessibility', 'checks'] as const;

/** The bare name of a component envelope mixin. */
export type ComponentMixinKey = (typeof COMPONENT_MIXIN_KEYS)[number];

/** The v1.0 wire key of a component envelope mixin, such as `@metadata`. */
export type AtComponentMixinKey = `@${ComponentMixinKey}`;

/**
 * The v1.0 wire keys of the component envelope mixins, which are allowed as
 * single-`@` keys at the root of a component object and nowhere else.
 */
export const AT_COMPONENT_MIXIN_KEYS: ReadonlySet<string> = new Set(
  COMPONENT_MIXIN_KEYS.map(atMixinKey),
);

/** Returns the v1.0 wire key of a component envelope mixin. */
export function atMixinKey(key: ComponentMixinKey): AtComponentMixinKey {
  return `@${key}`;
}

/** Schemas stamped as standard `ComponentCommon` / `Checkable` mixin properties. */
const standardMixinSchemas = new WeakSet<object>();

/**
 * Marks a schema object as the standard `ComponentCommon` or `Checkable` schema
 * of a mixin property so that a component declaring it is not taken to declare
 * a custom property of the same name.
 */
export function markStandardMixinSchema<T extends object>(schema: T): T {
  standardMixinSchemas.add(schema);
  return schema;
}

/** Returns whether `schema` has been stamped with {@link markStandardMixinSchema}. */
export function isStandardMixinSchema(schema: unknown): boolean {
  return typeof schema === 'object' && schema !== null && standardMixinSchemas.has(schema);
}

/** How a component's schema declares the envelope mixins. */
export interface ComponentMixinLayout {
  readonly customKeys: ReadonlySet<ComponentMixinKey>;
  readonly schemaKeys: ReadonlyMap<ComponentMixinKey, string>;
}

const EMPTY_LAYOUT: ComponentMixinLayout = {customKeys: new Set(), schemaKeys: new Map()};

/** Target accepted by envelope-layout helpers: a canonical definition, a ComponentApi, or a legacy schema. */
export type ComponentEnvelopeTarget =
  | ComponentDefinition
  | {readonly definition?: ComponentDefinition; readonly schema?: unknown}
  | unknown;

/**
 * Describes how a component's definition or legacy schema declares the envelope mixins.
 */
export function componentMixinLayout(target: ComponentEnvelopeTarget): ComponentMixinLayout {
  if (!target || typeof target !== 'object') return EMPTY_LAYOUT;
  if (isComponentDefinition(target)) {
    return definitionEnvelopeLayout(target);
  }
  if ('definition' in target && (target as {definition?: ComponentDefinition}).definition) {
    return definitionEnvelopeLayout((target as {definition: ComponentDefinition}).definition);
  }
  const schema =
    'schema' in target && !('_def' in target) ? (target as {schema?: unknown}).schema : target;
  const adapter = getLegacySchemaAdapter();
  if (schema && adapter?.isLegacySchema(schema)) {
    return adapter.toComponentEnvelopeLayout(schema);
  }
  return EMPTY_LAYOUT;
}

/**
 * Adjusts a v1.0 component's mixin layout so that a legacy bare `catalogId`
 * routing the component is not also kept as one of its properties.
 */
export function routeLegacyCatalogId(
  layout: ComponentMixinLayout,
  comp: Readonly<Record<string, unknown>>,
  defaultCatalogSchema: ComponentEnvelopeTarget,
): ComponentMixinLayout {
  if (
    !layout.customKeys.has('catalogId') ||
    comp[atMixinKey('catalogId')] !== undefined ||
    comp['catalogId'] === undefined ||
    componentMixinLayout(defaultCatalogSchema).customKeys.has('catalogId')
  ) {
    return layout;
  }
  const customKeys = new Set(layout.customKeys);
  customKeys.delete('catalogId');
  return {customKeys, schemaKeys: layout.schemaKeys};
}

/** A component envelope mixin read from a v1.0 component object. */
export interface ComponentMixinValue {
  readonly value: unknown;
  readonly wireKey: string;
}

/** A v1.0 component object split into its envelope and its properties. */
export interface SplitComponent {
  readonly properties: Record<string, unknown>;
  readonly mixins: Partial<Record<ComponentMixinKey, ComponentMixinValue>>;
}

/**
 * Splits a v1.0 component object into its envelope mixins and its own properties.
 */
export function splitComponentEnvelope(
  comp: Readonly<Record<string, unknown>>,
  layout: ComponentMixinLayout,
): SplitComponent {
  const properties: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(comp)) {
    if (key === 'id' || key === 'component' || AT_COMPONENT_MIXIN_KEYS.has(key)) continue;
    properties[key] = value;
  }
  const mixins: Partial<Record<ComponentMixinKey, ComponentMixinValue>> = {};
  for (const key of COMPONENT_MIXIN_KEYS) {
    const atKey = atMixinKey(key);
    const hasAt = comp[atKey] !== undefined;
    const hasBare = comp[key] !== undefined;
    const custom = layout.customKeys.has(key);
    if (hasAt && hasBare && !custom) {
      const msg = `Component '${String(comp['id'])}' cannot specify both '${atKey}' and legacy '${key}'.`;
      throw new A2uiValidationError(
        msg,
        [{path: `/${atKey}`, code: 'invalid_value', message: msg}],
        'VALIDATION_ERROR',
        {path: `/${atKey}`},
      );
    }
    if (hasAt) {
      mixins[key] = {value: comp[atKey], wireKey: atKey};
    } else if (hasBare && !custom && (key !== 'checks' || layout.schemaKeys.has('checks'))) {
      mixins[key] = {value: comp[key], wireKey: key};
      delete properties[key];
    }
  }
  return {properties, mixins};
}

/** The state a component object stores in its `ComponentModel`. */
export interface ComponentPayloadState {
  readonly properties: Record<string, unknown>;
  readonly metadata: unknown;
}

/**
 * Reads the state a component object stores in its `ComponentModel`.
 */
export function componentPayloadState(
  comp: Readonly<Record<string, unknown>>,
  protocolVersion: string | undefined,
  schema: ComponentEnvelopeTarget,
  options?: {readonly defaultCatalogSchema: ComponentEnvelopeTarget},
): ComponentPayloadState {
  if (!isAtLeastVersion(protocolVersion, '1.0')) {
    const {id: _id, component: _component, ...properties} = comp;
    return {properties, metadata: undefined};
  }
  let layout = componentMixinLayout(schema);
  if (options) layout = routeLegacyCatalogId(layout, comp, options.defaultCatalogSchema);
  const {properties, mixins} = splitComponentEnvelope(comp, layout);
  if (mixins.accessibility) properties[atMixinKey('accessibility')] = mixins.accessibility.value;
  if (mixins.checks) properties[atMixinKey('checks')] = mixins.checks.value;
  return {properties, metadata: mixins.metadata?.value};
}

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

import type {ComponentApi} from '@a2ui/web_core';

import {
  argTypesFromCatalog,
  type CatalogArgTypesOptions,
  DEFAULT_OMIT_PROPS,
  type StorybookArgTypes,
} from './arg-types.js';
import {isPlainRecord} from './data-binding-sync.js';
import {
  type A2uiCatalogSchema,
  collectComponentProperties,
  extractEnumValues,
  primarySchemaType,
  resolveCommonTypesRef,
  resolveLocalRef,
  STRUCTURAL_COMMON_DEFS,
} from './schema-resolver.js';
import {
  type A2uiStoryParameters,
  a2uiStoryParameters,
  type A2uiStoryParametersOverrides,
} from './story-parameters.js';
import type {A2uiStoryRenderContext, RenderA2uiSurfaceOptions} from './story-runtime.js';
import type {A2uiActionHandler} from './surface-controller.js';

/** Structural match for an `@a2ui/web_core` `Catalog` instance exposing its schema JSON. */
export interface CatalogSchemaProvider {
  readonly id: string;
  toJson(): Record<string, unknown>;
}

/** Framework-specific surface renderer factory (e.g. `renderA2uiSurface`). */
export type A2uiSurfaceRenderer<TRenderResult = unknown> = (
  options: RenderA2uiSurfaceOptions<Record<string, unknown>, ComponentApi>,
) => (args: Record<string, unknown>, context: A2uiStoryRenderContext) => TRenderResult;

/** Options configuring {@link createCatalogStoryHelpers}. */
export interface CatalogStoryHelpersOptions<TRenderResult = unknown> {
  /** Optional `@a2ui/web_core` `Catalog` instance providing both `id` and `toJson()`. */
  catalog?: CatalogSchemaProvider;
  /** Optional raw A2UI v1.0 `catalog.json` schema. Derived from `catalog.toJson()` when omitted. */
  catalogSchema?: A2uiCatalogSchema;
  /** Optional catalog ID override (defaults to `catalog?.id ?? resolvedSchema.catalogId`). */
  catalogId?: string;
  /** Default `argTypesFromCatalog` options merged into every `argTypes()` / `componentMeta()` call. */
  defaultArgTypesOptions?: CatalogArgTypesOptions;
  /** Optional framework surface renderer required when calling `componentMeta()`. */
  renderSurface?: A2uiSurfaceRenderer<TRenderResult>;
}

/** Options configuring {@link CatalogStoryHelpers.pickProps}. */
export interface PickCatalogPropsOptions {
  /** Component property names to skip even when present in Storybook args. */
  exclude?: readonly string[];
  /**
   * Property names omitted from picked props. Defaults to
   * `defaultArgTypesOptions.omitProps` or {@link DEFAULT_OMIT_PROPS}.
   */
  omitProps?: ReadonlySet<string>;
  /**
   * Whether to pick properties whose schema resolves to a structural
   * component-graph reference (`Child`, `ChildList`, `ComponentId`).
   * Defaults to `defaultArgTypesOptions.includeStructuralRefs` or `false`.
   */
  includeStructuralRefs?: boolean;
}

/** Result returned by {@link CatalogComponentMetaOptions.build}. */
export interface CatalogComponentBuildResult {
  /** Additional or overriding props merged onto the root component (`undefined` deletes a key). */
  props?: Record<string, unknown>;
  /** Supporting child/sibling components appended after the root component. */
  extraComponents?: readonly unknown[];
  /** Optional initial DataModel root payload emitted as an `updateDataModel` message. */
  data?: Record<string, unknown>;
}

/** Options configuring {@link CatalogStoryHelpers.componentMeta}. */
export interface CatalogComponentMetaOptions {
  /**
   * Component name declared in `catalogSchema.components`.
   */
  component: string;
  /**
   * Optional story title. In Storybook CSF3 files, declare `title` and `tags`
   * directly on the default-export object literal so Storybook's static indexer
   * can read them, then spread `...helpers.componentMeta({component, ...})`.
   */
  title?: string;
  surfaceId?: string;
  tags?: string[];
  args?: Record<string, unknown>;
  argTypes?: CatalogArgTypesOptions;
  extraArgTypes?: StorybookArgTypes;
  parameters?: A2uiStoryParametersOverrides;
  syncDataToArgs?: false | Readonly<Record<string, string>>;
  onAction?: A2uiActionHandler<ComponentApi>;
  pickProps?: PickCatalogPropsOptions;
  build?: (
    args: Record<string, unknown>,
    picked: Record<string, unknown>,
  ) => CatalogComponentBuildResult;
  buildMessages?: (
    args: Record<string, unknown>,
    context: A2uiStoryRenderContext,
  ) => readonly unknown[];
}

/** Structural Storybook CSF3 `Meta` fields returned by {@link CatalogStoryHelpers.componentMeta}. */
export interface CatalogComponentMeta<TRenderResult = unknown> {
  title?: string;
  tags?: string[];
  argTypes: StorybookArgTypes;
  args?: Record<string, unknown>;
  parameters: A2uiStoryParameters;
  render: (args: Record<string, unknown>, context: A2uiStoryRenderContext) => TRenderResult;
}

/** Action event payload returned by {@link CatalogStoryHelpers.actionEvent}. */
export interface A2uiActionEventPayload {
  event: {
    name: string;
    context?: Record<string, unknown>;
  };
}

/** Schema-driven Storybook authoring helpers bound to a specific A2UI catalog. */
export interface CatalogStoryHelpers<TRenderResult = unknown> {
  readonly catalogId: string;
  readonly catalogSchema: A2uiCatalogSchema;
  wrapSurface(
    surfaceId: string,
    components: readonly unknown[],
    data?: Record<string, unknown>,
  ): unknown[];
  pickProps(
    componentName: string,
    args: Record<string, unknown>,
    options?: PickCatalogPropsOptions,
  ): Record<string, unknown>;
  actionEvent(
    actionName: unknown,
    context?: Record<string, unknown>,
  ): A2uiActionEventPayload | undefined;
  argTypes(componentName: string, options?: CatalogArgTypesOptions): StorybookArgTypes;
  componentDocs(
    componentName: string,
    descriptionOverride?: string,
  ): {docs: {description: {component: string}}};
  storyDocs(
    description: string,
    extraDocs?: Record<string, unknown>,
  ): {docs: Record<string, unknown>};
  componentMeta(options: CatalogComponentMetaOptions): CatalogComponentMeta<TRenderResult>;
}

function isDynamicBindingRecord(value: unknown): value is Record<string, unknown> {
  return (
    isPlainRecord(value) &&
    (Object.prototype.hasOwnProperty.call(value, '@path') ||
      Object.prototype.hasOwnProperty.call(value, '@call'))
  );
}

function toKebabCase(name: string): string {
  return name
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1-$2')
    .toLowerCase();
}

function mergeArgTypesOptions(
  defaults: CatalogArgTypesOptions | undefined,
  overrides: CatalogArgTypesOptions | undefined,
): CatalogArgTypesOptions | undefined {
  if (!defaults) {
    return overrides;
  }
  if (!overrides) {
    return defaults;
  }
  return {
    ...defaults,
    ...overrides,
    ...(defaults.refOverrides || overrides.refOverrides
      ? {
          refOverrides: {
            ...defaults.refOverrides,
            ...overrides.refOverrides,
          },
        }
      : {}),
  };
}

/**
 * Creates a cohesive set of schema-driven Storybook story helpers bound to a
 * single A2UI v1.0 catalog.
 */
export function createCatalogStoryHelpers<TRenderResult = unknown>(
  options: CatalogStoryHelpersOptions<TRenderResult>,
): CatalogStoryHelpers<TRenderResult> {
  const resolvedSchema: A2uiCatalogSchema | undefined =
    options.catalogSchema ??
    (options.catalog ? (options.catalog.toJson() as A2uiCatalogSchema) : undefined);

  if (!resolvedSchema) {
    throw new Error(
      'createCatalogStoryHelpers requires either `catalog` or `catalogSchema` to be provided.',
    );
  }

  const catalogId = options.catalogId ?? options.catalog?.id ?? resolvedSchema.catalogId ?? '';
  const defaultArgTypesOptions = options.defaultArgTypesOptions;
  const renderSurface = options.renderSurface;

  const actionEvent = (
    actionName: unknown,
    context?: Record<string, unknown>,
  ): A2uiActionEventPayload | undefined => {
    if (typeof actionName !== 'string') {
      return undefined;
    }
    const trimmed = actionName.trim();
    if (!trimmed) {
      return undefined;
    }
    return {
      event: context !== undefined ? {name: trimmed, context} : {name: trimmed},
    };
  };

  const wrapSurface = (
    surfaceId: string,
    components: readonly unknown[],
    data?: Record<string, unknown>,
  ): unknown[] => {
    if (!catalogId) {
      throw new Error(
        'Cannot wrap A2UI surface: catalogId is empty. Pass `catalog`, `catalogId`, or a schema with `catalogId`.',
      );
    }
    const messages: unknown[] = [
      {version: '1.0', createSurface: {surfaceId, catalogId}},
      {version: '1.0', updateComponents: {surfaceId, components: [...components]}},
    ];
    if (data && Object.keys(data).length > 0) {
      messages.push({version: '1.0', updateDataModel: {surfaceId, path: '/', value: data}});
    }
    return messages;
  };

  const pickProps = (
    componentName: string,
    args: Record<string, unknown>,
    pickOptions?: PickCatalogPropsOptions,
  ): Record<string, unknown> => {
    const componentSchema = resolvedSchema.components?.[componentName];
    if (!componentSchema) {
      throw new Error(
        `Component "${componentName}" not found in catalog "${catalogId || resolvedSchema.title || 'unknown'}".`,
      );
    }

    const defs = resolvedSchema.$defs;
    const {properties} = collectComponentProperties(componentSchema, defs);
    const omitProps =
      pickOptions?.omitProps ?? defaultArgTypesOptions?.omitProps ?? DEFAULT_OMIT_PROPS;
    const includeStructuralRefs =
      pickOptions?.includeStructuralRefs ?? defaultArgTypesOptions?.includeStructuralRefs ?? false;
    const excluded = pickOptions?.exclude ? new Set(pickOptions.exclude) : undefined;
    const picked: Record<string, unknown> = {};

    for (const [propName, rawProp] of Object.entries(properties)) {
      if (omitProps.has(propName) || excluded?.has(propName)) {
        continue;
      }
      if (!Object.prototype.hasOwnProperty.call(args, propName)) {
        continue;
      }
      const val = args[propName];
      if (val === undefined || val === null) {
        continue;
      }

      const commonDefName = resolveCommonTypesRef(rawProp, defs);
      if (!includeStructuralRefs && commonDefName && STRUCTURAL_COMMON_DEFS.has(commonDefName)) {
        continue;
      }

      if (commonDefName === 'Action') {
        if (typeof val === 'string') {
          const eventPayload = actionEvent(val);
          if (eventPayload) {
            picked[propName] = eventPayload;
          }
        } else if (isPlainRecord(val)) {
          picked[propName] = val;
        }
        continue;
      }

      const resolved = resolveLocalRef(rawProp, defs);
      const enumValues = extractEnumValues(rawProp, defs);
      const schemaType = primarySchemaType(resolved);
      const isUnion = Boolean(resolved.oneOf || resolved.anyOf);

      if (
        (enumValues && enumValues.length > 0) ||
        commonDefName === 'DynamicString' ||
        schemaType === 'string'
      ) {
        if (typeof val === 'string' && val !== '') {
          picked[propName] = val;
        } else if (
          (isUnion && isPlainRecord(val)) ||
          (commonDefName === 'DynamicString' && isDynamicBindingRecord(val))
        ) {
          picked[propName] = val;
        }
        continue;
      }

      if (
        commonDefName === 'DynamicNumber' ||
        schemaType === 'number' ||
        schemaType === 'integer'
      ) {
        if (typeof val === 'number' && Number.isFinite(val)) {
          picked[propName] = val;
        } else if (typeof val === 'string' && val.trim() !== '') {
          const parsed = Number(val);
          if (Number.isFinite(parsed)) {
            picked[propName] = parsed;
          }
        } else if (commonDefName === 'DynamicNumber' && isDynamicBindingRecord(val)) {
          picked[propName] = val;
        }
        continue;
      }

      if (commonDefName === 'DynamicBoolean' || schemaType === 'boolean') {
        if (typeof val === 'boolean') {
          picked[propName] = val;
        } else if (commonDefName === 'DynamicBoolean' && isDynamicBindingRecord(val)) {
          picked[propName] = val;
        }
        continue;
      }

      picked[propName] = val;
    }

    return picked;
  };

  const argTypes = (
    componentName: string,
    argTypesOptions?: CatalogArgTypesOptions,
  ): StorybookArgTypes =>
    argTypesFromCatalog(
      resolvedSchema,
      componentName,
      mergeArgTypesOptions(defaultArgTypesOptions, argTypesOptions),
    );

  const componentDocs = (
    componentName: string,
    descriptionOverride?: string,
  ): {docs: {description: {component: string}}} => {
    const rawSchema = resolvedSchema.components?.[componentName];
    const resolved = rawSchema ? resolveLocalRef(rawSchema, resolvedSchema.$defs) : undefined;
    const description =
      descriptionOverride ?? rawSchema?.description ?? resolved?.description ?? '';
    return {
      docs: {
        description: {
          component: description,
        },
      },
    };
  };

  const storyDocs = (
    description: string,
    extraDocs?: Record<string, unknown>,
  ): {docs: Record<string, unknown>} => {
    const existingDescription = isPlainRecord(extraDocs?.['description'])
      ? extraDocs['description']
      : undefined;
    return {
      docs: {
        ...extraDocs,
        description: {
          ...existingDescription,
          story: description,
        },
      },
    };
  };

  const componentMeta = (
    metaOptions: CatalogComponentMetaOptions,
  ): CatalogComponentMeta<TRenderResult> => {
    if (!renderSurface) {
      throw new Error(
        'componentMeta() requires `renderSurface` to be configured in createCatalogStoryHelpers().',
      );
    }

    const surfaceId = metaOptions.surfaceId ?? `${toKebabCase(metaOptions.component)}-story`;
    const mergedArgTypesOptions = mergeArgTypesOptions(
      defaultArgTypesOptions,
      metaOptions.argTypes,
    );
    const resolvedArgTypes: StorybookArgTypes = {
      ...argTypesFromCatalog(resolvedSchema, metaOptions.component, mergedArgTypesOptions),
      ...metaOptions.extraArgTypes,
    };
    const effectivePickOptions: PickCatalogPropsOptions | undefined =
      metaOptions.pickProps ||
      mergedArgTypesOptions?.omitProps !== undefined ||
      mergedArgTypesOptions?.includeStructuralRefs !== undefined
        ? {
            ...(mergedArgTypesOptions?.omitProps !== undefined
              ? {omitProps: mergedArgTypesOptions.omitProps}
              : {}),
            ...(mergedArgTypesOptions?.includeStructuralRefs !== undefined
              ? {includeStructuralRefs: mergedArgTypesOptions.includeStructuralRefs}
              : {}),
            ...metaOptions.pickProps,
          }
        : undefined;

    const baseDocs = componentDocs(metaOptions.component);
    const userDocs = isPlainRecord(metaOptions.parameters?.['docs'])
      ? metaOptions.parameters['docs']
      : undefined;
    const userDocsDescription = isPlainRecord(userDocs?.['description'])
      ? userDocs['description']
      : undefined;
    const userA2ui = isPlainRecord(metaOptions.parameters?.['a2ui'])
      ? metaOptions.parameters['a2ui']
      : undefined;

    const mergedParameters = a2uiStoryParameters({
      ...metaOptions.parameters,
      a2ui: {
        component: metaOptions.component,
        ...userA2ui,
      },
      docs: {
        ...baseDocs.docs,
        ...userDocs,
        description: {
          ...baseDocs.docs.description,
          ...userDocsDescription,
        },
      },
    });

    const buildMessages =
      metaOptions.buildMessages ??
      ((args: Record<string, unknown>): readonly unknown[] => {
        const picked = pickProps(metaOptions.component, args, effectivePickOptions);
        const built = metaOptions.build?.(args, picked);
        const mergedProps: Record<string, unknown> = {
          ...picked,
          ...(built?.props ?? {}),
        };
        const cleanedProps: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(mergedProps)) {
          if (value !== undefined) {
            cleanedProps[key] = value;
          }
        }
        const rootComponent: Record<string, unknown> = {
          id: 'root',
          component: metaOptions.component,
          ...cleanedProps,
        };
        const components: unknown[] = [rootComponent, ...(built?.extraComponents ?? [])];
        return wrapSurface(surfaceId, components, built?.data);
      });

    return {
      ...(metaOptions.title !== undefined ? {title: metaOptions.title} : {}),
      ...(metaOptions.tags !== undefined ? {tags: metaOptions.tags} : {}),
      argTypes: resolvedArgTypes,
      ...(metaOptions.args !== undefined ? {args: metaOptions.args} : {}),
      parameters: mergedParameters,
      render: renderSurface({
        buildMessages,
        ...(metaOptions.onAction !== undefined ? {onAction: metaOptions.onAction} : {}),
        ...(metaOptions.syncDataToArgs !== undefined
          ? {syncDataToArgs: metaOptions.syncDataToArgs}
          : {}),
      }),
    };
  };

  return {
    catalogId,
    catalogSchema: resolvedSchema,
    wrapSurface,
    pickProps,
    actionEvent,
    argTypes,
    componentDocs,
    storyDocs,
    componentMeta,
  };
}

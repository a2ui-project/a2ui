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

import {argTypesFromCatalog, DEFAULT_OMIT_PROPS} from '../core/arg-types.js';
import type {A2uiCatalogSchema} from '../core/schema-resolver.js';

/** Minimal CSF3 story module shape accepted by {@link assertCatalogStoryParity}. */
export interface CatalogStoryModule {
  default?: {
    title?: string;
    argTypes?: Record<string, unknown>;
    parameters?: {
      a2ui?: {
        component?: string;
      };
    };
  };
  [exportName: string]: unknown;
}

/** Options configuring {@link assertCatalogStoryParity}. */
export interface CatalogStoryParityOptions {
  /** Component names intentionally excluded from story parity checks. */
  ignoreComponents?: ReadonlySet<string>;
  /**
   * When story modules are supplied, verify that each component story's `argTypes`
   * covers every configurable schema property derived by `argTypesFromCatalog`.
   * Defaults to `true` when story modules are passed.
   */
  checkArgTypes?: boolean;
  /** Structural properties omitted when checking `argTypes` parity. */
  omitProps?: ReadonlySet<string>;
}

/** Result returned by {@link assertCatalogStoryParity}. */
export interface CatalogStoryParityResult {
  catalogComponents: string[];
  coveredComponents: string[];
  missingComponents: string[];
  missingArgTypes: Record<string, string[]>;
}

function extractComponentNameFromModule(mod: CatalogStoryModule): string | undefined {
  if (!mod || typeof mod !== 'object') {
    return undefined;
  }
  const explicit = mod.default?.parameters?.a2ui?.component;
  if (typeof explicit === 'string' && explicit.length > 0) {
    return explicit;
  }
  const title = mod.default?.title;
  if (typeof title === 'string' && title.length > 0) {
    const segments = title.split('/').map(s => s.trim());
    const last = segments.at(-1);
    if (last) {
      return last;
    }
  }
  return undefined;
}

/**
 * Verifies that every component declared in a catalog JSON schema has a
 * corresponding Storybook story entry (and, when story modules are passed,
 * that each component story exposes `argTypes` for all configurable schema properties).
 */
export function assertCatalogStoryParity(
  catalogJson: A2uiCatalogSchema,
  stories: Iterable<string> | Iterable<CatalogStoryModule> | Record<string, CatalogStoryModule>,
  options?: CatalogStoryParityOptions,
): CatalogStoryParityResult {
  const ignored = options?.ignoreComponents ?? new Set<string>();
  const catalogComponents = Object.keys(catalogJson.components ?? {}).filter(
    name => !ignored.has(name),
  );

  const modulesByComponent = new Map<string, CatalogStoryModule>();
  const coveredSet = new Set<string>();

  const entries: Iterable<string | CatalogStoryModule> =
    typeof stories === 'object' && stories !== null && Symbol.iterator in stories
      ? (stories as Iterable<string | CatalogStoryModule>)
      : Object.values(stories);

  for (const entry of entries) {
    if (typeof entry === 'string') {
      coveredSet.add(entry);
    } else {
      const name = extractComponentNameFromModule(entry);
      if (name) {
        coveredSet.add(name);
        modulesByComponent.set(name, entry);
      }
    }
  }

  const missingComponents = catalogComponents.filter(name => !coveredSet.has(name));
  const missingArgTypes: Record<string, string[]> = {};

  const shouldCheckArgTypes = options?.checkArgTypes ?? modulesByComponent.size > 0;
  if (shouldCheckArgTypes) {
    const omitProps = options?.omitProps ?? DEFAULT_OMIT_PROPS;
    for (const componentName of catalogComponents) {
      const mod = modulesByComponent.get(componentName);
      if (!mod) {
        continue;
      }
      const expected = Object.keys(argTypesFromCatalog(catalogJson, componentName, {omitProps}));
      const actual = new Set(Object.keys(mod.default?.argTypes ?? {}));
      const missing = expected.filter(prop => !actual.has(prop));
      if (missing.length > 0) {
        missingArgTypes[componentName] = missing;
      }
    }
  }

  const errors: string[] = [];
  if (missingComponents.length > 0) {
    errors.push(
      `Missing Storybook stories for catalog components: ${missingComponents.join(', ')}`,
    );
  }
  const propDriftEntries = Object.entries(missingArgTypes);
  if (propDriftEntries.length > 0) {
    const details = propDriftEntries
      .map(([comp, props]) => `${comp} (${props.join(', ')})`)
      .join('; ');
    errors.push(`Missing argTypes for schema properties: ${details}`);
  }
  if (errors.length > 0) {
    throw new Error(errors.join('\n'));
  }

  return {
    catalogComponents,
    coveredComponents: catalogComponents.filter(name => coveredSet.has(name)),
    missingComponents,
    missingArgTypes,
  };
}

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

import type {A2uiPreviewParameters} from '../viewports.js';
import {type A2uiDocsSourceContext, transformA2uiStorySource} from './story-source-registry.js';

/** Optional overrides merged onto {@link a2uiStoryParameters}. */
export interface A2uiStoryParametersOverrides {
  actions?: Record<string, unknown>;
  a2ui?: A2uiPreviewParameters;
  docs?: Record<string, unknown>;
  toolbar?: Record<string, unknown>;
  [key: string]: unknown;
}

/** Scoped Storybook `parameters` configured for an A2UI surface story. */
export interface A2uiStoryParameters {
  actions: {
    disable: boolean;
    [key: string]: unknown;
  };
  a2ui: A2uiPreviewParameters;
  docs: {
    canvas: {
      withToolbar: boolean;
      [key: string]: unknown;
    };
    source: {
      type: 'code';
      language: string;
      transform: (source: string, context: A2uiDocsSourceContext) => string;
      [key: string]: unknown;
    };
    [key: string]: unknown;
  };
  toolbar: {
    zoom: {
      hidden: boolean;
      [key: string]: unknown;
    };
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Returns `true` when `parameters.a2ui` explicitly disables the A2UI Inspector
 * panel and Docs Actions toolbar (`disable: true` or `enabled: false`).
 */
export function isA2uiDisabledForParameters(a2uiParam: unknown): boolean {
  if (!isPlainRecord(a2uiParam)) {
    return false;
  }
  return a2uiParam['disable'] === true || a2uiParam['enabled'] === false;
}

/**
 * Returns `true` when `parameters.a2ui` marks a story as an A2UI story
 * (`enabled: true` or a non-empty `component` name) and does not disable it.
 *
 * Project-level `parameters.a2ui.catalogs` alone does not activate the addon UI
 * on unrelated non-A2UI stories in a mixed Storybook.
 */
export function isA2uiEnabledForParameters(a2uiParam: unknown): boolean {
  if (!isPlainRecord(a2uiParam) || isA2uiDisabledForParameters(a2uiParam)) {
    return false;
  }
  return (
    a2uiParam['enabled'] === true ||
    (typeof a2uiParam['component'] === 'string' && a2uiParam['component'].length > 0)
  );
}

/**
 * Builds per-story Storybook `parameters` for an A2UI surface story without
 * affecting non-A2UI stories in mixed Storybooks.
 *
 * Sets `a2ui.enabled: true` (activating the A2UI Inspector panel and Docs
 * Actions toolbar), disables Storybook's redundant built-in Actions tab, hides
 * pixel zoom controls on both story and Docs primary previews, and configures
 * Docs "Show code" to display live A2UI wire JSON. Every default can be
 * overridden via `overrides`.
 */
export function a2uiStoryParameters(overrides?: A2uiStoryParametersOverrides): A2uiStoryParameters {
  const userActions = isPlainRecord(overrides?.actions) ? overrides.actions : undefined;
  const userA2ui = isPlainRecord(overrides?.a2ui) ? overrides.a2ui : undefined;
  const userDocs = isPlainRecord(overrides?.docs) ? overrides.docs : undefined;
  const userDocsCanvas = isPlainRecord(userDocs?.['canvas']) ? userDocs['canvas'] : undefined;
  const userDocsSource = isPlainRecord(userDocs?.['source']) ? userDocs['source'] : undefined;
  const userToolbar = isPlainRecord(overrides?.toolbar) ? overrides.toolbar : undefined;
  const userToolbarZoom = isPlainRecord(userToolbar?.['zoom']) ? userToolbar['zoom'] : undefined;

  const extraTopLevel: Record<string, unknown> = {};
  if (overrides) {
    for (const [key, value] of Object.entries(overrides)) {
      if (key !== 'actions' && key !== 'a2ui' && key !== 'docs' && key !== 'toolbar') {
        extraTopLevel[key] = value;
      }
    }
  }

  return {
    ...extraTopLevel,
    actions: {
      disable: true,
      ...userActions,
    },
    a2ui: {
      enabled: true,
      ...(userA2ui as A2uiPreviewParameters | undefined),
    },
    docs: {
      ...userDocs,
      canvas: {
        withToolbar: false,
        ...userDocsCanvas,
      },
      source: {
        type: 'code',
        language: 'json',
        transform: transformA2uiStorySource,
        ...userDocsSource,
      },
    },
    toolbar: {
      ...userToolbar,
      zoom: {
        hidden: true,
        ...userToolbarZoom,
      },
    },
  };
}

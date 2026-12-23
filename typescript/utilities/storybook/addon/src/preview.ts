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

import {addons, useEffect} from 'storybook/preview-api';
import type {ViewportMap} from 'storybook/viewport';

import {isA2uiDisabledForParameters, isA2uiEnabledForParameters} from './core/story-parameters.js';
import {
  type A2uiDocsSourceContext,
  transformA2uiStorySource,
} from './core/story-source-registry.js';
import {SNIPPET_RENDERED} from './storybook-internals-events.js';
import {waitForA2uiSurface} from './testing/play-harness.js';
import {A2UI_DEFAULT_VIEWPORTS, type A2uiPreviewParameters} from './viewports.js';

export {A2UI_DEFAULT_VIEWPORTS, type A2uiPreviewParameters};

const DEFAULT_HOST_SELECTOR = 'a2ui-story-host, [data-a2ui-story-host]';
const DEFAULT_HEALTH_CHECK_TIMEOUT_MS = 2000;

/** Storybook preview decorator signature for `@a2ui/storybook-addon`. */
export type A2uiPreviewDecorator = (
  storyFn: () => unknown,
  context: A2uiDocsSourceContext,
) => unknown;

/** Subset of Storybook's hook context passed to the addon's `afterEach` annotation. */
export interface A2uiAfterEachContext {
  id?: string;
  canvasElement?: ParentNode | null;
  parameters?: Record<string, unknown>;
  viewMode?: string;
}

/** Storybook preview `afterEach` hook signature for `@a2ui/storybook-addon`. */
export type A2uiPreviewAfterEach = (context: A2uiAfterEachContext) => Promise<void>;

/**
 * Shape of the non-invasive global `parameters` exported by
 * `@a2ui/storybook-addon/preview`. Per-story A2UI defaults (`actions.disable`,
 * `docs.source`, `docs.canvas.withToolbar`, `toolbar.zoom.hidden`) are applied
 * per story via `componentMeta()` or `a2uiStoryParameters()` so non-A2UI
 * stories in mixed Storybooks are left untouched.
 */
export interface A2uiAddonPreviewParameters {
  a2ui: A2uiPreviewParameters;
  viewport: {
    options: ViewportMap;
  };
}

function hasExplicitStaticCode(parameters: Record<string, unknown> | undefined): boolean {
  const docs = parameters?.['docs'];
  if (typeof docs !== 'object' || docs === null || Array.isArray(docs)) {
    return false;
  }
  const source = (docs as Record<string, unknown>)['source'];
  if (typeof source !== 'object' || source === null || Array.isArray(source)) {
    return false;
  }
  return (source as Record<string, unknown>)['code'] !== undefined;
}

/**
 * Emits formatted A2UI wire JSON to Storybook's Code panel and Docs source
 * container after `STORY_RENDERED` (via `useEffect`) so the manager's
 * `CodePanel` has already finished mounting and resetting for the active story.
 */
function a2uiSourceDecorator(storyFn: () => unknown, context: A2uiDocsSourceContext): unknown {
  const story = storyFn();
  useEffect(() => {
    if (
      !context.id ||
      context.parameters?.['__isPortableStory'] ||
      hasExplicitStaticCode(context.parameters)
    ) {
      return;
    }
    const source = transformA2uiStorySource('', context);
    if (!source) {
      return;
    }
    try {
      addons.getChannel().emit(SNIPPET_RENDERED, {
        id: context.id,
        source,
        args: context.unmappedArgs ?? context.args,
        language: 'json',
        format: false,
        previewOnly: true,
      });
    } catch {
      // Portable/unit story renders run without an active Storybook channel.
    }
  });
  return story;
}

function isAutomatedStoryTestRun(): boolean {
  if (typeof globalThis === 'undefined') {
    return false;
  }
  const globals = globalThis as Record<string, unknown>;
  return Boolean(globals['__vitest_worker__'] || globals['__vitest_browser__']);
}

function isA2uiHealthCheckDisabled(a2uiParam: unknown): boolean {
  if (isA2uiDisabledForParameters(a2uiParam)) {
    return true;
  }
  if (typeof a2uiParam !== 'object' || a2uiParam === null || Array.isArray(a2uiParam)) {
    return false;
  }
  return (a2uiParam as Record<string, unknown>)['test'] === 'off';
}

/**
 * Verifies that every rendered A2UI story mounts a non-empty surface without
 * wire or controller errors during automated Storybook Vitest runs, while
 * remaining a no-op during interactive Storybook browsing and on non-A2UI
 * stories in mixed Storybooks.
 */
async function a2uiAfterEach(context: A2uiAfterEachContext): Promise<void> {
  if (!isAutomatedStoryTestRun()) {
    return;
  }
  if (context.viewMode && context.viewMode !== 'story') {
    return;
  }
  const a2uiParam = context.parameters?.['a2ui'];
  if (isA2uiHealthCheckDisabled(a2uiParam)) {
    return;
  }
  const canvasElement = context.canvasElement;
  if (!canvasElement) {
    return;
  }

  const declaredA2ui = isA2uiEnabledForParameters(a2uiParam);
  const hasHostElement = canvasElement.querySelector(DEFAULT_HOST_SELECTOR) !== null;
  if (!declaredA2ui && !hasHostElement) {
    return;
  }

  const storyLabel = context.id ?? 'unknown story';
  let a2ui;
  try {
    a2ui = await waitForA2uiSurface(canvasElement, {
      timeoutMs: DEFAULT_HEALTH_CHECK_TIMEOUT_MS,
    });
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw new Error(`A2UI story "${storyLabel}" failed render health check: ${reason}`, {
      cause: err,
    });
  }

  const errorBanner = a2ui.query('[role="alert"][data-a2ui-story-error]');
  if (errorBanner) {
    throw new Error(
      `A2UI story "${storyLabel}" rendered an error alert: ${errorBanner.textContent?.trim() || 'unknown error'}`,
    );
  }

  const surfaceEl = a2ui.query('a2ui-surface');
  const renderedCount = surfaceEl ? surfaceEl.children.length : a2ui.host.children.length;
  if (renderedCount === 0) {
    throw new Error(`A2UI story "${storyLabel}" rendered an empty surface with no children.`);
  }
}

/** Default preview decorators loaded automatically by the addon preset. */
export const decorators: readonly A2uiPreviewDecorator[] = [a2uiSourceDecorator];

/** Default preview `afterEach` hook loaded automatically by the addon preset. */
export const afterEach: A2uiPreviewAfterEach = a2uiAfterEach;

/** Default preview annotations loaded automatically by the addon preset. */
export const parameters: A2uiAddonPreviewParameters = {
  a2ui: {
    catalogs: [],
  },
  viewport: {
    options: A2UI_DEFAULT_VIEWPORTS,
  },
};

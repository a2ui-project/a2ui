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

import {
  type A2uiDocsSourceContext,
  transformA2uiStorySource,
} from './core/story-source-registry.js';
import {SNIPPET_RENDERED} from './storybook-internals-events.js';
import {A2UI_DEFAULT_VIEWPORTS, type A2uiPreviewParameters} from './viewports.js';

export {A2UI_DEFAULT_VIEWPORTS, type A2uiPreviewParameters};

/** Storybook preview decorator signature for `@a2ui/storybook-addon`. */
export type A2uiPreviewDecorator = (
  storyFn: () => unknown,
  context: A2uiDocsSourceContext,
) => unknown;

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

/** Default preview decorators loaded automatically by the addon preset. */
export const decorators: readonly A2uiPreviewDecorator[] = [a2uiSourceDecorator];

/** Default preview annotations loaded automatically by the addon preset. */
export const parameters: A2uiAddonPreviewParameters = {
  a2ui: {
    catalogs: [],
  },
  viewport: {
    options: A2UI_DEFAULT_VIEWPORTS,
  },
};

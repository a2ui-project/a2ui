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

import {createStableDocsRenderer, type StorybookDocsRenderer} from './core/stable-docs-renderer.js';

/** Shape of the optional Docs preview parameters exported by `@a2ui/storybook-addon/preview-docs`. */
export interface A2uiDocsPreviewParameters {
  docs: {
    renderer: () => Promise<StorybookDocsRenderer>;
  };
}

/**
 * Optional preview parameters conditionally appended by `@a2ui/storybook-addon/preset`
 * when `@storybook/addon-docs` is active. Consumers can override `parameters.docs.renderer`
 * in `.storybook/preview.ts` or disable it via preset options `{stableDocsRenderer: false}`.
 */
export const parameters: A2uiDocsPreviewParameters = {
  docs: {
    renderer: createStableDocsRenderer(async () => {
      const {DocsRenderer} = await import('@storybook/addon-docs');
      return new DocsRenderer();
    }),
  },
};

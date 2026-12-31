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

import type {Catalog, ComponentApi} from '@a2ui/web_core';
import {MINIMAL_VIEWPORTS, type ViewportMap} from 'storybook/viewport';

import type {A2uiActionHandler} from './core/surface-controller.js';

/** Preview/story parameters configured under `parameters.a2ui`. */
export interface A2uiPreviewParameters<T extends ComponentApi = ComponentApi> {
  /**
   * Marks a story (or an A2UI-only preview) so the A2UI Inspector panel and
   * Docs Actions toolbar activate for it. Automatically set by
   * `componentMeta()` and `a2uiStoryParameters()`.
   */
  enabled?: boolean;
  /**
   * Disables the A2UI Inspector panel and Docs Actions toolbar for a story
   * (standard Storybook `paramKey` convention).
   */
  disable?: boolean;
  catalogs?: readonly Catalog<T>[];
  onAction?: A2uiActionHandler<T>;
  /** Optional component name override used by `assertCatalogStoryParity`. */
  component?: string;
  /**
   * Controls automatic A2UI render-health verification during automated
   * Storybook Vitest runs (`@storybook/addon-vitest`). Defaults to `'error'`
   * for A2UI stories; set `'off'` on stories that intentionally render wire or
   * catalog error banners.
   */
  test?: 'error' | 'off';
}

/**
 * Default viewport presets covering embedded A2UI host surfaces (chat bubble,
 * side panel) alongside mobile, tablet, and desktop breakpoints.
 */
export const A2UI_DEFAULT_VIEWPORTS: ViewportMap = {
  chatCompact: {
    name: 'Chat Compact (360px)',
    styles: {width: '360px', height: '640px'},
    type: 'mobile',
  },
  sidePanel: {
    name: 'Side Panel (480px)',
    styles: {width: '480px', height: '800px'},
    type: 'tablet',
  },
  ...MINIMAL_VIEWPORTS,
};

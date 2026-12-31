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

import {describe, expect, it} from 'vitest';

import {
  a2uiStoryParameters,
  isA2uiDisabledForParameters,
  isA2uiEnabledForParameters,
} from './story-parameters.js';
import {transformA2uiStorySource} from './story-source-registry.js';

describe('story-parameters', () => {
  it('builds scoped per-story A2UI defaults and deep-merges consumer overrides', () => {
    const defaults = a2uiStoryParameters();
    expect(defaults).toEqual({
      actions: {disable: true},
      a2ui: {enabled: true},
      docs: {
        canvas: {withToolbar: false},
        source: {
          type: 'code',
          language: 'json',
          transform: transformA2uiStorySource,
        },
      },
      toolbar: {
        zoom: {hidden: true},
      },
    });

    const overridden = a2uiStoryParameters({
      layout: 'centered',
      actions: {disable: false},
      a2ui: {component: 'Image'},
      docs: {
        description: {component: 'Displays an image.'},
        canvas: {withToolbar: true},
      },
      toolbar: {
        zoom: {hidden: false},
      },
    });

    expect(overridden['layout']).toBe('centered');
    expect(overridden.actions).toEqual({disable: false});
    expect(overridden.a2ui).toEqual({enabled: true, component: 'Image'});
    expect(overridden.docs).toEqual({
      description: {component: 'Displays an image.'},
      canvas: {withToolbar: true},
      source: {
        type: 'code',
        language: 'json',
        transform: transformA2uiStorySource,
      },
    });
    expect(overridden.toolbar).toEqual({zoom: {hidden: false}});
  });

  it('distinguishes A2UI stories from plain stories in mixed Storybooks', () => {
    // Plain non-A2UI stories (including those inheriting project-level catalogs) stay disabled.
    expect(isA2uiEnabledForParameters(undefined)).toBe(false);
    expect(isA2uiEnabledForParameters({})).toBe(false);
    expect(isA2uiEnabledForParameters({catalogs: []})).toBe(false);

    // Explicit opt-in or component declaration activates the addon UI.
    expect(isA2uiEnabledForParameters({enabled: true})).toBe(true);
    expect(isA2uiEnabledForParameters({component: 'Button'})).toBe(true);

    // Explicit opt-out always wins over enabled/component.
    expect(isA2uiDisabledForParameters({disable: true})).toBe(true);
    expect(isA2uiDisabledForParameters({enabled: false})).toBe(true);
    expect(isA2uiEnabledForParameters({enabled: true, disable: true})).toBe(false);
    expect(isA2uiEnabledForParameters({component: 'Button', enabled: false})).toBe(false);
  });
});

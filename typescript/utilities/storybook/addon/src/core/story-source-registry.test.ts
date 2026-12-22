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

import {afterEach, describe, expect, it} from 'vitest';

import {
  clearRecordedStoryMessages,
  recordStoryMessages,
  registerStoryMessageBuilder,
  transformA2uiStorySource,
} from './story-source-registry.js';

describe('story-source-registry', () => {
  afterEach(() => {
    clearRecordedStoryMessages();
  });

  it('transforms Docs source to formatted A2UI JSON from a registered render builder', () => {
    const fakeRenderFn = () => null;
    registerStoryMessageBuilder(fakeRenderFn, args => [
      {version: '1.0', updateComponents: {surfaceId: 's', components: [{id: 'root', ...args}]}},
    ]);

    const output = transformA2uiStorySource('<a2ui-story-host></a2ui-story-host>', {
      id: 'actions-button--default',
      args: {component: 'Button', labelText: 'Save'},
      originalStoryFn: fakeRenderFn,
    });

    expect(JSON.parse(output)).toEqual([
      {
        version: '1.0',
        updateComponents: {
          surfaceId: 's',
          components: [{id: 'root', component: 'Button', labelText: 'Save'}],
        },
      },
    ]);
  });

  it('falls back to recorded story messages by storyId and preserves non-A2UI stories', () => {
    recordStoryMessages('charts-vega--default', [
      {version: '1.0', deleteSurface: {surfaceId: 'x'}},
    ]);

    const fromId = transformA2uiStorySource('<a2ui-story-host></a2ui-story-host>', {
      id: 'charts-vega--default',
    });
    expect(JSON.parse(fromId)).toEqual([{version: '1.0', deleteSurface: {surfaceId: 'x'}}]);

    const nonA2ui = transformA2uiStorySource('<button>Plain HTML</button>', {
      id: 'plain-html--default',
    });
    expect(nonA2ui).toBe('<button>Plain HTML</button>');
  });
});

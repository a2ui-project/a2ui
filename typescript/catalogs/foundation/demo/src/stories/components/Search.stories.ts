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

import type {Meta, StoryObj} from '@storybook/web-components-vite';

import {foundationStories} from '../catalog-helpers.js';

const meta: Meta = {
  title: 'Inputs/Search',
  tags: ['autodocs'],
  ...foundationStories.componentMeta({
    component: 'Search',
    args: {
      inputText: '',
      supportingText: 'Search catalog components...',
      leadingIcon: 'sys-icon-search',
      trailingIcon: 'sys-icon-close',
      action: 'search_submitted',
      containerColor: '',
      containerShape: 'sys-shape-full',
      visible: true,
    },
    build: args => ({
      props: {
        inputText: {'@path': '/query'},
        action: foundationStories.actionEvent(args['action'], {query: {'@path': '/query'}}),
      },
      data: {query: String(args['inputText'] ?? '')},
    }),
  }),
};

export default meta;

export const Default: StoryObj = {
  parameters: foundationStories.storyDocs(
    'Empty pill-shaped search bar bound to `/query` with search and clear icons that dispatches `search_submitted`.',
  ),
};

export const VoiceSearch: StoryObj = {
  parameters: foundationStories.storyDocs(
    'Search bar customized with a microphone `trailingIcon` and voice-prompt `supportingText`.',
  ),
  args: {
    supportingText: 'Ask anything or speak to search...',
    trailingIcon: 'sys-icon-mic',
  },
};

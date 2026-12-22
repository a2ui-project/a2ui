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
  title: 'Layout/Divider',
  tags: ['autodocs'],
  ...foundationStories.componentMeta({
    component: 'Divider',
    args: {
      variant: 'full-width',
      vertical: false,
      dividerColor: '',
      visible: true,
    },
    buildMessages: args => {
      const vertical = args['vertical'] === true;
      return foundationStories.wrapSurface('divider-story', [
        {
          id: 'root',
          component: vertical ? 'Row' : 'Column',
          spacing: 'medium',
          children: ['d_before', 'div_main', 'd_after'],
        },
        {id: 'd_before', component: 'Text', text: 'Section A'},
        {
          id: 'div_main',
          component: 'Divider',
          ...foundationStories.pickProps('Divider', args),
        },
        {id: 'd_after', component: 'Text', text: 'Section B'},
      ]);
    },
  }),
};

export default meta;

export const Default: StoryObj = {
  parameters: foundationStories.storyDocs(
    'Horizontal `full-width` divider separating two text sections.',
  ),
};

export const Vertical: StoryObj = {
  parameters: foundationStories.storyDocs(
    'Vertical divider placed between two side-by-side text sections inside a row.',
  ),
  args: {
    vertical: true,
  },
};

export const CustomColor: StoryObj = {
  parameters: foundationStories.storyDocs(
    'Middle-inset (`middle-inset`) divider styled with the semantic `sys-color-brand` color token.',
  ),
  args: {
    variant: 'middle-inset',
    dividerColor: 'sys-color-brand',
  },
};

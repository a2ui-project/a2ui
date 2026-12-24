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
  title: 'Layout/Row',
  tags: ['autodocs'],
  ...foundationStories.componentMeta({
    component: 'Row',
    args: {
      justify: 'start',
      align: 'stretch',
      spacing: 'small',
      padding: 'none',
      overflow: 'wrap',
      visible: true,
    },
    build: () => ({
      props: {
        children: ['r1', 'r2', 'r3'],
      },
      extraComponents: [
        {id: 'r1', component: 'Button', labelText: 'Alpha', variant: 'tonal'},
        {id: 'r2', component: 'Button', labelText: 'Beta', variant: 'tonal'},
        {id: 'r3', component: 'Button', labelText: 'Gamma', variant: 'filled'},
      ],
    }),
  }),
};

export default meta;

export const Default: StoryObj = {
  parameters: foundationStories.storyDocs(
    'Horizontal row with `start` justification, stretched alignment, `small` spacing, and wrapping overflow.',
  ),
};

export const SpaceBetween: StoryObj = {
  parameters: foundationStories.storyDocs(
    'Distributes buttons across the row using `spaceBetween` justification and `center` alignment.',
  ),
  args: {
    justify: 'spaceBetween',
    align: 'center',
  },
};

export const StackOverflow: StoryObj = {
  parameters: foundationStories.storyDocs(
    'Stacks overflowing items vertically using `stack` overflow behavior with `medium` spacing and `compact` padding.',
  ),
  args: {
    overflow: 'stack',
    spacing: 'medium',
    padding: 'compact',
  },
};

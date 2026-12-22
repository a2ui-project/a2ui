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
  title: 'Actions/ButtonGroup',
  tags: ['autodocs'],
  ...foundationStories.componentMeta({
    component: 'ButtonGroup',
    args: {
      variant: 'connected',
      size: 'medium',
      visible: true,
    },
    build: () => ({
      props: {
        children: ['bg1', 'bg2', 'bg3'],
      },
      extraComponents: [
        {id: 'bg1', component: 'Button', labelText: 'Day', variant: 'outlined'},
        {id: 'bg2', component: 'Button', labelText: 'Week', variant: 'outlined'},
        {id: 'bg3', component: 'Button', labelText: 'Month', variant: 'filled'},
      ],
    }),
  }),
};

export default meta;

export const Default: StoryObj = {
  parameters: foundationStories.storyDocs(
    'Medium connected button group arranging Day, Week, and Month buttons into a unified bar.',
  ),
};

export const Standard: StoryObj = {
  parameters: foundationStories.storyDocs(
    'Standard (`standard`) variant spacing child buttons apart with uniform corner radii.',
  ),
  args: {
    variant: 'standard',
  },
};

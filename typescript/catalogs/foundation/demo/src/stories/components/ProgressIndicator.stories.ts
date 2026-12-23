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
  title: 'Content & Feedback/ProgressIndicator',
  tags: ['autodocs'],
  ...foundationStories.componentMeta({
    component: 'ProgressIndicator',
    argTypes: {
      refOverrides: {
        value: {
          control: {type: 'range', min: 0, max: 100, step: 1},
          if: {arg: 'behavior', eq: 'determinate'},
        },
      },
    },
    args: {
      variant: 'linear',
      behavior: 'determinate',
      value: 68,
      indicatorColor: 'sys-color-brand',
      visible: true,
    },
    build: args => ({
      props: {
        '@accessibility': {
          label: args['behavior'] === 'indeterminate' ? 'Loading content' : 'Upload progress',
        },
        ...(args['behavior'] === 'indeterminate' ? {value: undefined} : {}),
      },
    }),
  }),
};

export default meta;

export const Default: StoryObj = {
  parameters: foundationStories.storyDocs(
    'Determinate linear progress bar at 68% with `sys-color-brand` styling.',
  ),
};

export const Indeterminate: StoryObj = {
  parameters: foundationStories.storyDocs('Linear progress bar in `indeterminate` loading mode.'),
  args: {
    behavior: 'indeterminate',
  },
};

export const Circular: StoryObj = {
  parameters: foundationStories.storyDocs('Determinate circular progress indicator at 75%.'),
  args: {
    variant: 'circular',
    behavior: 'determinate',
    value: 75,
  },
};

export const CircularIndeterminate: StoryObj = {
  parameters: foundationStories.storyDocs(
    'Indeterminate circular spinner styled with the `sys-color-info` indicator color.',
  ),
  args: {
    variant: 'circular',
    behavior: 'indeterminate',
    indicatorColor: 'sys-color-info',
  },
};

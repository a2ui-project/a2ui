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

import {foundationStories, optionalString} from '../catalog-helpers.js';

const meta: Meta = {
  title: 'Content & Feedback/Icon',
  tags: ['autodocs'],
  ...foundationStories.componentMeta({
    component: 'Icon',
    args: {
      icon: 'sys-icon-sparkles',
      size: 'large',
      iconColor: 'sys-color-brand',
      visible: true,
    },
    build: args => ({
      props: {
        icon: optionalString(args['icon']) ?? 'sys-icon-sparkles',
      },
    }),
  }),
};

export default meta;

export const Default: StoryObj = {
  parameters: foundationStories.storyDocs(
    'Large sparkles icon tinted with the `sys-color-brand` token.',
  ),
};

export const DangerAlert: StoryObj = {
  parameters: foundationStories.storyDocs(
    'Medium error icon styled with the `sys-color-danger` token.',
  ),
  args: {
    icon: 'sys-icon-error',
    size: 'medium',
    iconColor: 'sys-color-danger',
  },
};

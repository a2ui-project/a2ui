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
  title: 'Actions/IconButton',
  tags: ['autodocs'],
  ...foundationStories.componentMeta({
    component: 'IconButton',
    args: {
      icon: 'sys-icon-heart',
      variant: 'tonal',
      size: 'medium',
      width: 'default',
      selected: true,
      disabled: false,
      tooltip: 'Toggle favorite',
      action: 'favorite_toggled',
      color: '',
      containerShape: '',
      visible: true,
    },
    build: args => {
      const isToggle = typeof args['selected'] === 'boolean';
      return {
        props: {
          icon: optionalString(args['icon']) ?? 'sys-icon-heart',
          selected: isToggle ? {'@path': '/liked'} : undefined,
          action: foundationStories.actionEvent(
            args['action'],
            isToggle ? {selected: {'@path': '/liked'}} : undefined,
          ),
        },
        data: isToggle ? {liked: args['selected'] === true} : undefined,
      };
    },
  }),
};

export default meta;

export const Default: StoryObj = {
  parameters: foundationStories.storyDocs(
    'Tonal toggle icon button bound to boolean surface state (`selected: true`) with a heart icon and tooltip.',
  ),
};

export const NonToggleAction: StoryObj = {
  parameters: foundationStories.storyDocs(
    'Standard stateless icon button without `selected` binding that fires an `open_settings` event.',
  ),
  args: {
    icon: 'sys-icon-settings',
    variant: 'standard',
    selected: undefined,
    tooltip: 'Open settings',
    action: 'open_settings',
  },
};

export const FilledWide: StoryObj = {
  parameters: foundationStories.storyDocs(
    'Filled icon button using the `wide` width preset for higher-emphasis actions.',
  ),
  args: {
    icon: 'sys-icon-plus',
    variant: 'filled',
    width: 'wide',
    selected: undefined,
    tooltip: 'Create item',
    action: 'create_item',
  },
};

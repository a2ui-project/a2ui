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
  title: 'Actions/Button',
  tags: ['autodocs'],
  ...foundationStories.componentMeta({
    component: 'Button',
    args: {
      variant: 'filled',
      size: 'medium',
      labelText: 'Continue',
      leadingIcon: 'sys-icon-arrow-right',
      selected: undefined,
      disabled: false,
      tooltip: 'Proceed to next step',
      action: 'button_click',
      color: '',
      containerShape: '',
      visible: true,
    },
    build: args => {
      const isToggle = typeof args['selected'] === 'boolean';
      return {
        props: {
          selected: isToggle ? {'@path': '/btnSelected'} : undefined,
          action: foundationStories.actionEvent(
            args['action'],
            isToggle ? {selected: {'@path': '/btnSelected'}} : undefined,
          ),
        },
        data: isToggle ? {btnSelected: args['selected'] === true} : undefined,
      };
    },
  }),
};

export default meta;

export const Default: StoryObj = {
  parameters: foundationStories.storyDocs(
    'Filled medium action button with a leading arrow icon, tooltip, and click event.',
  ),
};

export const OutlinedDestructive: StoryObj = {
  parameters: foundationStories.storyDocs(
    'Outlined destructive button styled with the semantic danger color token and delete icon.',
  ),
  args: {
    variant: 'outlined',
    color: 'sys-color-danger',
    labelText: 'Delete',
    leadingIcon: 'sys-icon-delete',
    tooltip: 'Delete item',
    action: 'delete_clicked',
  },
};

export const ToggleSelected: StoryObj = {
  parameters: foundationStories.storyDocs(
    'Tonal toggle button bound to boolean surface state with `selected` initialized to `true`.',
  ),
  args: {
    variant: 'tonal',
    labelText: 'Pin item',
    leadingIcon: 'sys-icon-bookmark',
    selected: true,
    tooltip: 'Toggle pin',
    action: 'pin_toggled',
  },
};

export const ElevatedLarge: StoryObj = {
  parameters: foundationStories.storyDocs(
    'Large elevated button with a leading sparkles icon for prominent primary calls to action.',
  ),
  args: {
    variant: 'elevated',
    size: 'large',
    labelText: 'Get Started',
    leadingIcon: 'sys-icon-sparkles',
  },
};

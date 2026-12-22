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
  title: 'Inputs/Switch',
  tags: ['autodocs'],
  ...foundationStories.componentMeta({
    component: 'Switch',
    args: {
      label: 'Enable automatic dark mode',
      checked: true,
      icon: 'sys-icon-moon',
      disabled: false,
      action: 'switch_toggled',
      selectionColor: '',
      visible: true,
    },
    build: args => ({
      props: {
        checked: {'@path': '/enabled'},
        action: foundationStories.actionEvent(args['action'], {checked: {'@path': '/enabled'}}),
      },
      data: {enabled: args['checked'] === true},
    }),
  }),
};

export default meta;

export const Default: StoryObj = {
  parameters: foundationStories.storyDocs(
    'Checked toggle switch with a moon icon and two-way data binding on `/enabled` that dispatches `switch_toggled` on change.',
  ),
};

export const Disabled: StoryObj = {
  parameters: foundationStories.storyDocs(
    'Checked switch with `disabled` set to `true`, preventing user toggles.',
  ),
  args: {
    label: 'Managed by organization policy',
    checked: true,
    disabled: true,
  },
};

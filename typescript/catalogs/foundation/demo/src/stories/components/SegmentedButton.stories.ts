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

import {foundationStories, parseStringList} from '../catalog-helpers.js';

const meta: Meta = {
  title: 'Actions/SegmentedButton',
  tags: ['autodocs'],
  ...foundationStories.componentMeta({
    component: 'SegmentedButton',
    argTypes: {
      refOverrides: {
        selectedValues: {
          control: {type: 'inline-check'},
          options: ['list', 'grid', 'chart'],
        },
      },
    },
    args: {
      multiSelect: false,
      selectedValues: ['grid'],
      disabled: false,
      action: 'view_changed',
      selectionColor: '',
      visible: true,
    },
    build: args => ({
      props: {
        selectedValues: {'@path': '/viewMode'},
        options: [
          {value: 'list', labelText: 'List', icon: 'sys-icon-list'},
          {value: 'grid', labelText: 'Grid', icon: 'sys-icon-grid'},
          {value: 'chart', labelText: 'Analytics', icon: 'sys-icon-trending-up'},
        ],
        action: foundationStories.actionEvent(args['action'], {
          selectedValues: {'@path': '/viewMode'},
        }),
      },
      data: {viewMode: parseStringList(args['selectedValues'])},
    }),
  }),
};

export default meta;

export const Default: StoryObj = {
  parameters: foundationStories.storyDocs(
    'Single-select segmented control bound to `/viewMode` with `grid` initially selected.',
  ),
};

export const MultiSelect: StoryObj = {
  parameters: foundationStories.storyDocs(
    'Multi-select mode (`multiSelect: true`) allowing multiple segments (`list` and `chart`) to be active simultaneously.',
  ),
  args: {
    multiSelect: true,
    selectedValues: ['list', 'chart'],
  },
};

export const Disabled: StoryObj = {
  parameters: foundationStories.storyDocs(
    'Disabled state (`disabled: true`) preventing segment selection changes.',
  ),
  args: {
    disabled: true,
  },
};

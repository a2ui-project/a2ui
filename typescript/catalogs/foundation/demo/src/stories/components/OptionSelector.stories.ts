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

const SDK_OPTIONS = [
  {label: 'TypeScript', value: 'ts'},
  {label: 'React', value: 'react'},
  {label: 'Angular', value: 'angular'},
  {label: 'Lit', value: 'lit'},
];

const meta: Meta = {
  title: 'Inputs/OptionSelector',
  tags: ['autodocs'],
  ...foundationStories.componentMeta({
    component: 'OptionSelector',
    argTypes: {
      refOverrides: {
        selectedValues: {
          control: {type: 'inline-check'},
          options: SDK_OPTIONS.map(option => option.value),
        },
      },
    },
    args: {
      label: 'Target SDK',
      multiSelect: false,
      selectedValues: ['ts'],
      placeholder: 'Choose SDK(s)',
      disabled: false,
      action: '',
      selectionColor: '',
      visible: true,
    },
    build: args => ({
      props: {
        selectedValues: {'@path': '/sdks'},
        action: foundationStories.actionEvent(args['action'], {
          selectedValues: {'@path': '/sdks'},
        }),
        options: SDK_OPTIONS,
      },
      data: {
        sdks: parseStringList(args['selectedValues']),
      },
    }),
  }),
};

export default meta;

export const Default: StoryObj = {
  parameters: foundationStories.storyDocs(
    'Single-select option selector with two-way data binding on `/sdks` and `ts` initially selected.',
  ),
};

export const MultiSelect: StoryObj = {
  parameters: foundationStories.storyDocs(
    'Multi-select mode with `multiSelect` enabled and multiple initial values selected.',
  ),
  args: {
    multiSelect: true,
    selectedValues: ['ts', 'react'],
  },
};

export const Disabled: StoryObj = {
  parameters: foundationStories.storyDocs(
    'Disabled option selector preventing changes to the current selection.',
  ),
  args: {
    disabled: true,
  },
};

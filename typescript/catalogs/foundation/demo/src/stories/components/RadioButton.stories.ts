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

const FREQUENCY_OPTIONS = [
  {label: 'Instant', value: 'instant'},
  {label: 'Daily summary', value: 'daily'},
  {label: 'Muted', value: 'muted'},
];

const meta: Meta = {
  title: 'Inputs/RadioButton',
  tags: ['autodocs'],
  ...foundationStories.componentMeta({
    component: 'RadioButton',
    argTypes: {
      refOverrides: {
        value: {
          control: {type: 'inline-radio'},
          options: FREQUENCY_OPTIONS.map(option => option.value),
        },
      },
    },
    args: {
      label: 'Notification Frequency',
      value: 'daily',
      disabled: false,
      action: 'radio_changed',
      selectionColor: '',
      visible: true,
    },
    build: args => ({
      props: {
        value: {'@path': '/freq'},
        action: foundationStories.actionEvent(args['action'], {
          value: {'@path': '/freq'},
        }),
        options: FREQUENCY_OPTIONS,
      },
      data: {
        freq: optionalString(args['value']) ?? 'daily',
      },
    }),
  }),
};

export default meta;

export const Default: StoryObj = {
  parameters: foundationStories.storyDocs(
    'Radio button group with two-way data binding on `/freq` and `daily` selected by default, dispatching `radio_changed` on selection changes.',
  ),
};

export const Disabled: StoryObj = {
  parameters: foundationStories.storyDocs(
    'Disabled radio button group preventing user selection changes.',
  ),
  args: {
    disabled: true,
  },
};

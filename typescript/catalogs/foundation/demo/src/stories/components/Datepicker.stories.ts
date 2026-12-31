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
  title: 'Inputs/Datepicker',
  tags: ['autodocs'],
  ...foundationStories.componentMeta({
    component: 'Datepicker',
    args: {
      variant: 'range-picker',
      label: 'Travel Window',
      value: '2026-12-15',
      endDate: '2026-12-22',
      placeholder: 'Select date',
      minDate: '',
      maxDate: '',
      disabled: false,
      action: '',
      selectionColor: '',
      visible: true,
    },
    build: args => {
      const variant = optionalString(args['variant']) ?? 'range-picker';
      const isRange = variant.startsWith('range-');

      return {
        props: {
          variant,
          value: {'@path': '/start'},
          endDate: isRange ? {'@path': '/end'} : undefined,
          action: foundationStories.actionEvent(args['action'], {
            value: {'@path': '/start'},
            ...(isRange ? {endDate: {'@path': '/end'}} : {}),
          }),
        },
        data: {
          start: typeof args['value'] === 'string' ? args['value'] : '',
          ...(isRange ? {end: typeof args['endDate'] === 'string' ? args['endDate'] : ''} : {}),
        },
      };
    },
  }),
};

export default meta;

export const Default: StoryObj = {
  parameters: foundationStories.storyDocs(
    'Calendar `range-picker` mode with two-way data binding on start and end dates at `/start` and `/end`.',
  ),
};

export const SinglePicker: StoryObj = {
  parameters: foundationStories.storyDocs(
    'Single-date `picker` mode bound to `/start` with the `endDate` control hidden.',
  ),
  argTypes: {
    endDate: {table: {disable: true}},
  },
  args: {
    variant: 'picker',
    label: 'Departure Date',
    value: '2026-12-15',
  },
};

export const TextInput: StoryObj = {
  parameters: foundationStories.storyDocs(
    'Direct text `input` mode with an empty initial value and `YYYY-MM-DD` placeholder text.',
  ),
  argTypes: {
    endDate: {table: {disable: true}},
  },
  args: {
    variant: 'input',
    label: 'Date of Birth',
    value: '',
    placeholder: 'YYYY-MM-DD',
  },
};

export const BoundedRangeInput: StoryObj = {
  parameters: foundationStories.storyDocs(
    'Range-input (`range-input`) mode bounded by `minDate` and `maxDate` that dispatches `date_changed` when updated.',
  ),
  args: {
    variant: 'range-input',
    label: 'Conference Dates',
    minDate: '2026-12-01',
    maxDate: '2026-12-31',
    action: 'date_changed',
  },
};

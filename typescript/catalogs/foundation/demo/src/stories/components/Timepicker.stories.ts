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
  title: 'Inputs/Timepicker',
  tags: ['autodocs'],
  ...foundationStories.componentMeta({
    component: 'Timepicker',
    args: {
      label: 'Standup Time',
      value: '09:30',
      placeholder: 'Select time',
      variant: 'dial',
      is24Hour: true,
      disabled: false,
      action: '',
      selectionColor: '',
      visible: true,
    },
    build: args => ({
      props: {
        value: {'@path': '/time'},
        action: foundationStories.actionEvent(args['action'], {value: {'@path': '/time'}}),
      },
      data: {time: String(args['value'] ?? '')},
    }),
  }),
};

export default meta;

export const Default: StoryObj = {
  parameters: foundationStories.storyDocs(
    '24-hour dial timepicker with two-way data binding on `/time` initialized to `09:30`.',
  ),
};

export const InputMode: StoryObj = {
  parameters: foundationStories.storyDocs(
    'Direct keyboard `input` mode with `HH:MM` placeholder text and an initial value of `14:45`.',
  ),
  args: {
    variant: 'input',
    label: 'Departure Time',
    value: '14:45',
    placeholder: 'HH:MM',
  },
};

export const TwelveHour: StoryObj = {
  parameters: foundationStories.storyDocs(
    '12-hour dial timepicker styled with `sys-color-brand` `selectionColor` that dispatches `time_changed` on change.',
  ),
  args: {
    is24Hour: false,
    label: 'Evening Reminder',
    value: '19:15',
    selectionColor: 'sys-color-brand',
    action: 'time_changed',
  },
};

export const Disabled: StoryObj = {
  parameters: foundationStories.storyDocs(
    'Disabled 24-hour timepicker preventing user changes to `08:00`.',
  ),
  args: {
    label: 'Locked Schedule',
    value: '08:00',
    disabled: true,
  },
};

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
  title: 'Inputs/TextField',
  tags: ['autodocs'],
  ...foundationStories.componentMeta({
    component: 'TextField',
    argTypes: {
      refOverrides: {
        rows: {if: {arg: 'multiline', truthy: true}},
        type: {if: {arg: 'multiline', truthy: false}},
      },
    },
    args: {
      label: 'Project Slug',
      value: 'foundation-catalog',
      placeholder: 'my-project',
      variant: 'outlined',
      type: 'text',
      multiline: false,
      showRequiredIndicator: true,
      leadingIcon: 'sys-icon-link',
      trailingIcon: '',
      prefixText: 'a2ui/',
      suffixText: '',
      helperText: 'Lowercase letters and hyphens only.',
      errorText: '',
      validationRegexp: '^[a-z0-9-]+$',
      disabled: false,
      readOnly: false,
      action: 'text_submitted',
      focusColor: '',
      containerShape: '',
      visible: true,
    },
    build: args => ({
      props: {
        value: {'@path': '/value'},
        action: foundationStories.actionEvent(args['action'], {value: {'@path': '/value'}}),
      },
      data: {value: String(args['value'] ?? '')},
    }),
  }),
};

export default meta;

export const Default: StoryObj = {
  parameters: foundationStories.storyDocs(
    'Outlined required text field bound to `/value` with `prefixText`, `helperText`, `validationRegexp` checks, and `text_submitted` action.',
  ),
};

export const Filled: StoryObj = {
  parameters: foundationStories.storyDocs(
    'Filled email input field with a mail `leadingIcon` and `helperText`.',
  ),
  args: {
    variant: 'filled',
    label: 'Contact Email',
    type: 'email',
    value: 'team@example.com',
    placeholder: 'name@example.com',
    leadingIcon: 'sys-icon-mail',
    prefixText: '',
    helperText: 'We will send confirmation updates here.',
    validationRegexp: '',
  },
};

export const Multiline: StoryObj = {
  parameters: foundationStories.storyDocs(
    'Multiline textarea configured with 4 visible `rows`, a 280-character `maxLength`, and no required indicator.',
  ),
  args: {
    label: 'Release Notes',
    value: 'Added Foundation catalog components and Storybook controls.',
    placeholder: 'Describe your changes...',
    multiline: true,
    rows: 4,
    maxLength: 280,
    showRequiredIndicator: false,
    leadingIcon: '',
    prefixText: '',
    helperText: 'Markdown is supported.',
    validationRegexp: '',
  },
};

export const WithError: StoryObj = {
  parameters: foundationStories.storyDocs(
    'Text field displaying an explicit `errorText` message for a value that violates validation rules.',
  ),
  args: {
    value: 'Invalid Slug!',
    errorText: 'Use lowercase letters, numbers, and hyphens only.',
    helperText: '',
  },
};

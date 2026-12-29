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

import {a2uiStoryParameters} from '@a2ui/storybook-addon';
import {waitForA2uiSurface} from '@a2ui/storybook-addon/testing';
import {renderA2uiSurface} from '@a2ui/storybook-addon-web-components';
import type {Meta, StoryObj} from '@storybook/web-components-vite';
import {expect, userEvent} from 'storybook/test';

import {foundationStories, parseStringList} from '../catalog-helpers.js';

const SIGNUP_COMPONENTS: readonly unknown[] = [
  {
    id: 'root',
    component: 'Card',
    title: 'Create Account',
    subtitle: 'Validation powered by required, email, length & areComponentsValid',
    variant: 'outlined',
    spacing: 'medium',
    padding: 'roomy',
    children: ['form_col'],
  },
  {
    id: 'form_col',
    component: 'Column',
    spacing: 'medium',
    children: [
      'name_field',
      'email_field',
      'role_select',
      'date_field',
      'terms_check',
      'form_actions',
    ],
  },
  {
    id: 'name_field',
    component: 'TextField',
    label: 'Full Name',
    showRequiredIndicator: true,
    placeholder: 'Ada Lovelace',
    value: {'@path': '/name'},
    '@checks': [
      {condition: {'@call': 'required', args: {value: {'@path': '/name'}}}},
      {condition: {'@call': 'length', args: {value: {'@path': '/name'}, min: 2}}},
    ],
  },
  {
    id: 'email_field',
    component: 'TextField',
    label: 'Work Email',
    type: 'email',
    showRequiredIndicator: true,
    placeholder: 'ada@example.com',
    value: {'@path': '/email'},
    '@checks': [
      {condition: {'@call': 'required', args: {value: {'@path': '/email'}}}},
      {condition: {'@call': 'email', args: {value: {'@path': '/email'}}}},
    ],
  },
  {
    id: 'role_select',
    component: 'OptionSelector',
    label: 'Department',
    options: [
      {label: 'Engineering', value: 'eng'},
      {label: 'Design', value: 'design'},
      {label: 'Product', value: 'pm'},
    ],
    selectedValues: {'@path': '/dept'},
  },
  {
    id: 'date_field',
    component: 'Datepicker',
    label: 'Start Date',
    value: {'@path': '/startDate'},
  },
  {
    id: 'terms_check',
    component: 'Checkbox',
    label: 'I agree to the workspace guidelines',
    checked: {'@path': '/agreed'},
    '@checks': [
      {
        condition: {'@path': '/agreed'},
        message: 'Please accept the guidelines to continue.',
      },
    ],
  },
  {
    id: 'form_actions',
    component: 'Row',
    justify: 'end',
    spacing: 'small',
    children: ['reset_btn', 'submit_btn'],
  },
  {
    id: 'reset_btn',
    component: 'Button',
    labelText: 'Clear Name',
    variant: 'outlined',
    action: {functionCall: {'@call': 'setValue', args: {path: '/name', value: ''}}},
  },
  {
    id: 'submit_btn',
    component: 'Button',
    labelText: 'Create Account',
    variant: 'filled',
    color: 'sys-color-brand',
    disabled: {
      '@call': 'not',
      args: {
        value: {
          '@call': 'areComponentsValid',
          args: {componentIds: ['name_field', 'email_field', 'terms_check']},
        },
      },
    },
    action: {
      event: {
        name: 'submit_signup',
        context: {
          name: {'@path': '/name'},
          email: {'@path': '/email'},
          dept: {'@path': '/dept'},
          startDate: {'@path': '/startDate'},
          agreed: {'@path': '/agreed'},
        },
      },
    },
  },
];

const meta: Meta = {
  title: 'Flows/Validated Signup Form',
  tags: ['autodocs'],
  parameters: a2uiStoryParameters({
    docs: {
      description: {
        component:
          'Demonstrates Form inputs with @checks (required, email, length), areComponentsValid disabling Submit, and setValue.',
      },
    },
  }),
  argTypes: {
    dept: {
      control: {
        type: 'inline-radio',
        labels: {eng: 'Engineering', design: 'Design', pm: 'Product'},
      },
      options: ['eng', 'design', 'pm'],
    },
  },
  args: {
    name: 'Ada',
    email: 'ada@example.com',
    dept: 'eng',
    startDate: '2026-12-15',
    agreed: true,
  },
  render: renderA2uiSurface({
    syncDataToArgs: {
      name: '/name',
      email: '/email',
      startDate: '/startDate',
      agreed: '/agreed',
    },
    buildMessages: args => {
      const dept = parseStringList(args['dept']);
      return foundationStories.wrapSurface('flow-signup', SIGNUP_COMPONENTS, {
        name: typeof args['name'] === 'string' ? args['name'] : 'Ada',
        email: typeof args['email'] === 'string' ? args['email'] : 'ada@example.com',
        dept: dept.length > 0 ? dept : ['eng'],
        startDate: typeof args['startDate'] === 'string' ? args['startDate'] : '2026-12-15',
        agreed: typeof args['agreed'] === 'boolean' ? args['agreed'] : true,
      });
    },
  }),
};

export default meta;

export const Default: StoryObj = {
  parameters: foundationStories.storyDocs(
    'Pre-filled valid signup form with Create Account enabled to submit all five fields.',
  ),
  play: async ({canvasElement}) => {
    const a2ui = await waitForA2uiSurface(canvasElement);
    await expect(a2ui.query('a2ui-foundation-card')).toBeTruthy();

    const inputs = a2ui.queryAll<HTMLInputElement>('a2ui-foundation-text-field input');
    await expect(inputs).toHaveLength(2);
    const nameInput = inputs[0]!;
    await userEvent.clear(nameInput);
    await userEvent.type(nameInput, 'Ada Lovelace');
    await a2ui.waitForData<{name?: string}>(d => d.name === 'Ada Lovelace');

    const submitBtn = a2ui
      .queryAll<HTMLButtonElement>('a2ui-foundation-button button')
      .find(btn => btn.textContent?.includes('Create Account'));
    await expect(submitBtn).toBeTruthy();
    await expect(submitBtn?.disabled).toBe(false);

    await userEvent.click(submitBtn!);
    const action = await a2ui.waitForAction('submit_signup');
    await expect(action.payload).toMatchObject({
      name: 'Ada Lovelace',
      email: 'ada@example.com',
      dept: ['eng'],
      startDate: '2026-12-15',
      agreed: true,
    });

    // Restore initial pre-filled values so the story preview stays at its default args.
    a2ui.controller.reset();
    await a2ui.flush();
  },
};

export const EmptyForm: StoryObj = {
  parameters: foundationStories.storyDocs(
    'Empty, unaccepted signup form where failing `required` and `email` checks disable Create Account.',
  ),
  args: {
    name: '',
    email: '',
    startDate: '',
    agreed: false,
  },
  play: async ({canvasElement}) => {
    const a2ui = await waitForA2uiSurface(canvasElement);
    const submitBtn = a2ui
      .queryAll<HTMLButtonElement>('a2ui-foundation-button button')
      .find(btn => btn.textContent?.includes('Create Account'));
    await expect(submitBtn).toBeTruthy();
    await expect(submitBtn?.disabled).toBe(true);
  },
};

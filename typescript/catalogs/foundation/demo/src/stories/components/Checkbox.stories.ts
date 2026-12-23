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

import {waitForA2uiSurface} from '@a2ui/storybook-addon/testing';
import type {Meta, StoryObj} from '@storybook/web-components-vite';
import {expect, userEvent} from 'storybook/test';

import {foundationStories, optionalString} from '../catalog-helpers.js';

const meta: Meta = {
  title: 'Inputs/Checkbox',
  tags: ['autodocs'],
  ...foundationStories.componentMeta({
    component: 'Checkbox',
    args: {
      label: 'Send weekly digest email',
      checked: false,
      indeterminate: false,
      disabled: false,
      action: 'checkbox_changed',
      selectionColor: '',
      visible: true,
    },
    build: args => ({
      props: {
        label: optionalString(args['label']) ?? 'Checkbox',
        checked: {'@path': '/checked'},
        indeterminate: {'@path': '/indeterminate'},
        action: foundationStories.actionEvent(args['action'], {
          checked: {'@path': '/checked'},
          indeterminate: {'@path': '/indeterminate'},
        }),
      },
      data: {
        checked: args['checked'] === true,
        indeterminate: args['indeterminate'] === true,
      },
    }),
  }),
};

export default meta;

export const Default: StoryObj = {
  parameters: foundationStories.storyDocs(
    'Unchecked checkbox with two-way data binding on `checked` and `indeterminate`, dispatching `checkbox_changed` on toggle.',
  ),
};

export const Indeterminate: StoryObj = {
  parameters: foundationStories.storyDocs(
    'Checkbox initialized in the `indeterminate` state, which clears upon user interaction.',
  ),
  args: {
    indeterminate: true,
  },
  play: async ({canvasElement}) => {
    const a2ui = await waitForA2uiSurface(canvasElement);
    const input = a2ui.query<HTMLInputElement>('a2ui-foundation-checkbox input[type="checkbox"]');
    await expect(input).toBeTruthy();
    await expect(input?.indeterminate).toBe(true);
    await expect(a2ui.dataModel<{indeterminate?: boolean}>().indeterminate).toBe(true);

    await userEvent.click(input!);
    await a2ui.waitForData<{checked?: boolean; indeterminate?: boolean}>(
      d => d.checked === true && d.indeterminate === false,
    );
    const action = await a2ui.waitForAction('checkbox_changed');
    await expect(action.payload).toMatchObject({checked: true, indeterminate: false});

    // Restore initial indeterminate state so the preview remains accurate.
    a2ui.controller.reset();
    await a2ui.flush();
    await expect(a2ui.dataModel<{indeterminate?: boolean}>().indeterminate).toBe(true);
  },
};

export const Disabled: StoryObj = {
  parameters: foundationStories.storyDocs(
    'Checked checkbox with `disabled` set to `true`, preventing user toggles.',
  ),
  args: {
    checked: true,
    disabled: true,
  },
};

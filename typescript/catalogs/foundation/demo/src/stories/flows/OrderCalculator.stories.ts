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

import {foundationStories, optionalNumber} from '../catalog-helpers.js';

const ORDER_CALCULATOR_COMPONENTS: readonly unknown[] = [
  {
    id: 'root',
    component: 'Card',
    title: 'Team License Order',
    subtitle: 'Live arithmetic & formatting functions',
    spacing: 'medium',
    padding: 'roomy',
    children: ['cart_col'],
  },
  {
    id: 'cart_col',
    component: 'Column',
    spacing: 'medium',
    children: ['seats_row', 'subtotal_text', 'progress_bar', 'checkout_btn'],
  },
  {
    id: 'seats_row',
    component: 'Row',
    align: 'center',
    justify: 'spaceBetween',
    children: ['seats_label', 'seat_controls'],
  },
  {
    id: 'seats_label',
    component: 'Text',
    textStyle: 'sys-typescale-title',
    text: {
      '@call': 'formatString',
      args: {
        value: '${/seats} ${pluralize(value:${/seats}, one:"seat", other:"seats")} @ $24/seat',
      },
    },
  },
  {
    id: 'seat_controls',
    component: 'ButtonGroup',
    variant: 'connected',
    children: ['dec_btn', 'inc_btn'],
  },
  {
    id: 'dec_btn',
    component: 'IconButton',
    icon: 'sys-icon-minus',
    variant: 'outlined',
    tooltip: 'Remove seat',
    action: {
      functionCall: {
        '@call': 'adjustValue',
        args: {path: '/seats', delta: -1, min: 1, max: 20},
      },
    },
  },
  {
    id: 'inc_btn',
    component: 'IconButton',
    icon: 'sys-icon-plus',
    variant: 'outlined',
    tooltip: 'Add seat',
    action: {
      functionCall: {
        '@call': 'adjustValue',
        args: {path: '/seats', delta: 1, min: 1, max: 20},
      },
    },
  },
  {
    id: 'subtotal_text',
    component: 'Text',
    textStyle: 'sys-typescale-headline',
    text: {
      '@call': 'formatCurrency',
      args: {
        value: {'@call': 'multiply', args: {a: {'@path': '/seats'}, b: 24}},
        currency: 'USD',
      },
    },
  },
  {
    id: 'progress_bar',
    component: 'ProgressIndicator',
    variant: 'linear',
    value: {'@call': 'multiply', args: {a: {'@path': '/seats'}, b: 5}},
    '@accessibility': {label: 'Enterprise tier progress'},
  },
  {
    id: 'checkout_btn',
    component: 'Button',
    labelText: {
      '@call': 'select',
      args: {
        condition: {'@call': 'compare', args: {a: {'@path': '/seats'}, b: 10, op: 'gte'}},
        then: 'Request Enterprise Quote',
        else: 'Checkout Now',
      },
    },
    leadingIcon: 'sys-icon-shopping-bag',
    action: {
      event: {
        name: 'checkout',
        context: {
          seats: {'@path': '/seats'},
          total: {'@call': 'multiply', args: {a: {'@path': '/seats'}, b: 24}},
        },
      },
    },
  },
];

const meta: Meta = {
  title: 'Flows/Order Calculator',
  tags: ['autodocs'],
  parameters: a2uiStoryParameters({
    docs: {
      description: {
        component:
          'Demonstrates multiply, adjustValue, formatCurrency, formatString, pluralize, compare, and select.',
      },
    },
  }),
  argTypes: {
    seats: {
      control: {type: 'range', min: 1, max: 20, step: 1},
    },
  },
  args: {
    seats: 3,
  },
  render: renderA2uiSurface({
    syncDataToArgs: {seats: '/seats'},
    buildMessages: args => {
      const seats = optionalNumber(args['seats']) ?? 3;
      return foundationStories.wrapSurface('flow-cart', ORDER_CALCULATOR_COMPONENTS, {seats});
    },
  }),
};

export default meta;

export const Default: StoryObj = {
  parameters: foundationStories.storyDocs(
    'Standard 3-seat order totaling $72.00 with the Checkout Now button label below the 10-seat threshold.',
  ),
  play: async ({canvasElement}) => {
    const a2ui = await waitForA2uiSurface(canvasElement);
    const incBtn = a2ui.query<HTMLButtonElement>('button[title="Add seat"]');
    const decBtn = a2ui.query<HTMLButtonElement>('button[title="Remove seat"]');
    await expect(incBtn).toBeTruthy();
    await expect(decBtn).toBeTruthy();

    await userEvent.click(incBtn!);
    await a2ui.waitForData<{seats?: number}>(d => d.seats === 4);
    await expect(a2ui.host.textContent).toContain('$96.00');

    const checkoutBtn = a2ui
      .queryAll<HTMLButtonElement>('a2ui-foundation-button button')
      .find(btn => btn.textContent?.includes('Checkout Now'));
    await expect(checkoutBtn).toBeTruthy();
    await userEvent.click(checkoutBtn!);

    const action = await a2ui.waitForAction('checkout');
    await expect(action.payload).toMatchObject({seats: 4, total: 96});

    // Restore initial seat count so the story preview remains at 3 seats.
    await userEvent.click(decBtn!);
    await a2ui.waitForData<{seats?: number}>(d => d.seats === 3);
  },
};

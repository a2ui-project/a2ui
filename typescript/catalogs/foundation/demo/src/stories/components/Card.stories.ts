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
  title: 'Surfaces & Overlays/Card',
  tags: ['autodocs'],
  ...foundationStories.componentMeta({
    component: 'Card',
    args: {
      variant: 'elevated',
      title: 'Foundation Card',
      subtitle: 'Foundation surface container',
      spacing: 'small',
      padding: 'compact',
      disabled: false,
      action: '',
      containerColor: '',
      containerShape: 'sys-shape-large',
      visible: true,
    },
    build: () => ({
      props: {
        children: ['card_txt', 'card_meta'],
      },
      extraComponents: [
        {
          id: 'card_txt',
          component: 'Text',
          text: 'Cards group text, actions, and inputs around one subject.',
        },
        {
          id: 'card_meta',
          component: 'Text',
          text: 'Adjust spacing and padding to control header-to-body gap, child gap, and inset.',
          textStyle: 'sys-typescale-caption',
        },
      ],
    }),
  }),
};

export default meta;

export const Default: StoryObj = {
  parameters: foundationStories.storyDocs(
    'Elevated card with title, subtitle, `small` child spacing, `compact` padding, and `sys-shape-large` corners.',
  ),
};

export const OutlinedInteractive: StoryObj = {
  parameters: {
    ...foundationStories.storyDocs(
      'Interactive outlined card with `roomy` padding that dispatches a `card_clicked` event when activated.',
    ),
    // TODO: re-enable strict a11y ('error') once @a2ui/catalog-foundation avoids
    // putting role="button" on <section> for clickable cards.
    a11y: {test: 'todo'},
  },
  args: {
    variant: 'outlined',
    title: 'Clickable Card',
    subtitle: 'Dispatches an action when activated',
    action: 'card_clicked',
    padding: 'roomy',
  },
};

export const FilledDisabled: StoryObj = {
  parameters: {
    ...foundationStories.storyDocs(
      'Disabled filled card (`disabled: true`) styled with `sys-color-surface-muted` for read-only content.',
    ),
    // TODO: re-enable strict a11y ('error') once @a2ui/catalog-foundation raises
    // muted subtitle/caption contrast on sys-color-surface-muted (4.34:1 vs 4.5:1).
    a11y: {test: 'todo'},
  },
  args: {
    variant: 'filled',
    title: 'Archived Project',
    subtitle: 'Read-only summary surface',
    disabled: true,
    containerColor: 'sys-color-surface-muted',
  },
};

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
  title: 'Surfaces & Overlays/List',
  tags: ['autodocs'],
  ...foundationStories.componentMeta({
    component: 'List',
    parameters: {
      // TODO: re-enable strict a11y ('error') once @a2ui/catalog-foundation raises
      // supporting/trailing text contrast on selected list rows (3.69:1 vs 4.5:1).
      a11y: {test: 'todo'},
    },
    args: {
      variant: 'standard',
      size: 'two-line',
      divider: true,
      containerColor: '',
      visible: true,
    },
    build: () => ({
      props: {
        items: [
          {
            headline: 'Design Review',
            supportingText:
              'Foundation catalog tokens, semantic CSS variables, and accessible Light DOM primitives ready for review across renderers.',
            leadingIcon: 'sys-icon-sparkles',
            badge: 'NEW',
            trailingIcon: 'sys-icon-chevron-right',
            action: {event: {name: 'select_item', context: {item: 'design'}}},
          },
          {
            headline: 'Conformance Suite',
            supportingText:
              'All 26 components and 31 catalog functions verified with Lit, React, and Angular universal Web Component hosts.',
            leadingIcon: 'sys-icon-check-circle',
            trailingSupportingText: '100%',
            selected: true,
          },
        ],
      },
    }),
  }),
};

export default meta;

export const Default: StoryObj = {
  parameters: foundationStories.storyDocs(
    'Standard two-line list with item dividers, leading icons, badges, trailing metadata, and selection state.',
  ),
};

export const Segmented: StoryObj = {
  parameters: foundationStories.storyDocs(
    "Segmented list variant (`variant: 'segmented'`) rendering items as separated cards with dividers disabled.",
  ),
  args: {
    variant: 'segmented',
    divider: false,
  },
};

export const OneLineCompact: StoryObj = {
  parameters: foundationStories.storyDocs(
    "Compact one-line list (`size: 'one-line'`) omitting dividers for dense item scanning.",
  ),
  args: {
    size: 'one-line',
    divider: false,
  },
};

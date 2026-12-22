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

const CHIP_OPTIONS_BY_VARIANT: Readonly<Record<string, readonly unknown[]>> = {
  'filter-single': [
    {label: 'All', value: 'all', icon: 'sys-icon-filter'},
    {label: 'Open', value: 'open'},
    {label: 'Merged', value: 'merged'},
    {label: 'Closed', value: 'closed'},
  ],
  'filter-multiple': [
    {label: 'TypeScript', value: 'ts', selected: {'@path': '/filters/ts'}},
    {label: 'React', value: 'react', selected: {'@path': '/filters/react'}},
    {label: 'Angular', value: 'angular', selected: {'@path': '/filters/angular'}},
    {label: 'Lit', value: 'lit', selected: {'@path': '/filters/lit'}},
  ],
  input: [
    {
      label: 'Ada Lovelace',
      value: 'ada',
      icon: 'sys-icon-user',
      trailingIcon: 'sys-icon-close',
      action: {event: {name: 'remove_chip', context: {value: 'ada'}}},
    },
    {
      label: 'Grace Hopper',
      value: 'grace',
      icon: 'sys-icon-user',
      trailingIcon: 'sys-icon-close',
      action: {event: {name: 'remove_chip', context: {value: 'grace'}}},
    },
    {
      label: 'Alan Turing',
      value: 'alan',
      icon: 'sys-icon-user',
      trailingIcon: 'sys-icon-close',
      action: {event: {name: 'remove_chip', context: {value: 'alan'}}},
    },
  ],
  assist: [
    {
      label: 'Add to calendar',
      value: 'calendar',
      icon: 'sys-icon-calendar',
      action: {event: {name: 'assist_action', context: {action: 'calendar'}}},
    },
    {
      label: 'Share link',
      value: 'share',
      icon: 'sys-icon-share',
      action: {event: {name: 'assist_action', context: {action: 'share'}}},
    },
    {
      label: 'Download',
      value: 'download',
      icon: 'sys-icon-download',
      action: {event: {name: 'assist_action', context: {action: 'download'}}},
    },
  ],
  suggestion: [
    {
      label: 'Summarize PR',
      value: 'summarize',
      icon: 'sys-icon-sparkles',
      action: {event: {name: 'suggestion_selected', context: {prompt: 'summarize'}}},
    },
    {
      label: 'Write unit tests',
      value: 'tests',
      icon: 'sys-icon-sparkles',
      action: {event: {name: 'suggestion_selected', context: {prompt: 'tests'}}},
    },
    {
      label: 'Check accessibility',
      value: 'a11y',
      icon: 'sys-icon-sparkles',
      action: {event: {name: 'suggestion_selected', context: {prompt: 'a11y'}}},
    },
  ],
};

const meta: Meta = {
  title: 'Inputs/Chips',
  tags: ['autodocs'],
  ...foundationStories.componentMeta({
    component: 'Chips',
    argTypes: {
      refOverrides: {
        value: {
          control: {type: 'inline-radio'},
          options: ['all', 'open', 'merged', 'closed'],
          if: {arg: 'variant', eq: 'filter-single'},
        },
      },
    },
    args: {
      variant: 'filter-single',
      value: 'open',
      selectionColor: '',
      containerShape: '',
      visible: true,
    },
    build: args => {
      const variant = optionalString(args['variant']) ?? 'filter-single';
      const selectedChip = typeof args['value'] === 'string' ? args['value'] : 'open';

      return {
        props: {
          variant,
          value: variant === 'filter-single' ? {'@path': '/selectedChip'} : undefined,
          options: CHIP_OPTIONS_BY_VARIANT[variant] ?? CHIP_OPTIONS_BY_VARIANT['filter-single'],
        },
        data:
          variant === 'filter-single'
            ? {selectedChip}
            : variant === 'filter-multiple'
              ? {filters: {ts: true, react: true, angular: false, lit: false}}
              : undefined,
      };
    },
  }),
};

export default meta;

export const Default: StoryObj = {
  parameters: foundationStories.storyDocs(
    'Single-select `filter-single` chip group bound to `/selectedChip` with the `open` option initially selected.',
  ),
};

export const FilterMultiple: StoryObj = {
  parameters: foundationStories.storyDocs(
    'Multi-select `filter-multiple` chip group binding each option `selected` state to its own path under `/filters`.',
  ),
  args: {
    variant: 'filter-multiple',
  },
};

export const InputChips: StoryObj = {
  parameters: foundationStories.storyDocs(
    'Input chip variant displaying user chips with leading icons and removable trailing close icons that dispatch `remove_chip`.',
  ),
  args: {
    variant: 'input',
  },
};

export const SuggestionChips: StoryObj = {
  parameters: foundationStories.storyDocs(
    'Suggestion chip variant presenting quick-prompt actions that dispatch `suggestion_selected` when clicked.',
  ),
  args: {
    variant: 'suggestion',
  },
};

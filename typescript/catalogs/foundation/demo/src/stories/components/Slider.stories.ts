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

import {foundationStories, optionalNumber} from '../catalog-helpers.js';

const meta: Meta = {
  title: 'Inputs/Slider',
  tags: ['autodocs'],
  ...foundationStories.componentMeta({
    component: 'Slider',
    argTypes: {
      refOverrides: {
        endValue: {
          if: {arg: 'variant', eq: 'range'},
        },
      },
    },
    args: {
      variant: 'standard',
      orientation: 'horizontal',
      size: 'extra-small',
      value: 35,
      endValue: 80,
      min: 0,
      max: 100,
      step: 5,
      leadingIcon: 'sys-icon-sliders',
      trailingIcon: '',
      leadingText: '',
      trailingText: '100%',
      disabled: false,
      action: '',
      activeTrackColor: '',
      visible: true,
    },
    build: args => {
      const isRange = args['variant'] === 'range';
      return {
        props: {
          ...(isRange ? {} : {'@accessibility': {label: 'Adjustment value'}}),
          value: {'@path': '/val'},
          endValue: isRange ? {'@path': '/endVal'} : undefined,
          action: foundationStories.actionEvent(args['action'], {
            value: {'@path': '/val'},
            ...(isRange ? {endValue: {'@path': '/endVal'}} : {}),
          }),
        },
        data: {
          val: optionalNumber(args['value']) ?? 35,
          ...(isRange ? {endVal: optionalNumber(args['endValue']) ?? 80} : {}),
        },
      };
    },
  }),
};

export default meta;

export const Default: StoryObj = {
  parameters: foundationStories.storyDocs(
    'Standard continuous horizontal slider bound to `/val` from 0 to 100 in steps of 5 with a leading icon and trailing label.',
  ),
};

export const Range: StoryObj = {
  parameters: foundationStories.storyDocs(
    'Dual-thumb range slider with two-way binding on `value` and `endValue` between 25% and 75%.',
  ),
  args: {
    variant: 'range',
    value: 25,
    endValue: 75,
    leadingIcon: '',
    leadingText: '25%',
    trailingText: '75%',
  },
};

export const Discrete: StoryObj = {
  parameters: foundationStories.storyDocs(
    'Medium-sized discrete slider snapping in step increments of 20 with a volume leading icon.',
  ),
  args: {
    variant: 'discrete',
    size: 'medium',
    value: 40,
    step: 20,
    leadingIcon: 'sys-icon-volume',
    trailingText: '100%',
  },
};

export const Centered: StoryObj = {
  parameters: foundationStories.storyDocs(
    'Centered slider spanning -50 to +50 with active track fill anchored from the zero midpoint.',
  ),
  args: {
    variant: 'centered',
    min: -50,
    max: 50,
    value: 15,
    step: 5,
    leadingIcon: '',
    leadingText: '-50',
    trailingText: '+50',
  },
};

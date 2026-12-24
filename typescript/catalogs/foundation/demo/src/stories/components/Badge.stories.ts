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
  title: 'Content & Feedback/Badge',
  tags: ['autodocs'],
  ...foundationStories.componentMeta({
    component: 'Badge',
    argTypes: {
      refOverrides: {
        text: {if: {arg: 'variant', neq: 'small'}},
        icon: {if: {arg: 'variant', neq: 'small'}},
      },
    },
    extraArgTypes: {
      anchored: {
        control: {type: 'boolean'},
        description: 'Anchors the badge to a bell icon when true.',
      },
    },
    args: {
      variant: 'large',
      text: '3',
      icon: '',
      containerColor: 'sys-color-danger',
      anchored: true,
      visible: true,
    },
    build: args => {
      const anchored = args['anchored'] === true;
      return anchored
        ? {
            props: {child: 'badge_target'},
            extraComponents: [
              {id: 'badge_target', component: 'Icon', icon: 'sys-icon-bell', size: 'large'},
            ],
          }
        : {};
    },
  }),
};

export default meta;

export const Default: StoryObj = {
  parameters: foundationStories.storyDocs(
    'Large numeric count badge anchored to a bell icon with `sys-color-danger` styling.',
  ),
};

export const SmallDot: StoryObj = {
  parameters: foundationStories.storyDocs(
    'Small dot indicator badge anchored to a bell icon without `text`.',
  ),
  args: {
    variant: 'small',
    text: '',
    containerColor: 'sys-color-danger',
    anchored: true,
  },
};

export const StatusLabel: StoryObj = {
  parameters: foundationStories.storyDocs(
    'Standalone label badge displaying a check-circle icon, approval text, and `sys-color-success` styling.',
  ),
  args: {
    variant: 'label',
    text: 'Approved',
    icon: 'sys-icon-check-circle',
    containerColor: 'sys-color-success',
    anchored: false,
  },
};

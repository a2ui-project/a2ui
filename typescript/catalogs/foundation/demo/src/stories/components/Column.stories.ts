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

import type {Decorator, Meta, StoryObj} from '@storybook/web-components-vite';

import {foundationStories} from '../catalog-helpers.js';

const stageByCanvas = new WeakMap<object, HTMLDivElement>();

const columnStageDecorator: Decorator = (story, context) => {
  const canvas = context?.canvasElement;
  let stage: HTMLDivElement | undefined;
  if (typeof canvas === 'object' && canvas !== null) {
    stage = stageByCanvas.get(canvas);
    if (!stage) {
      stage = document.createElement('div');
      stage.className = 'a2ui-column-story-stage';
      stageByCanvas.set(canvas, stage);
    }
  } else {
    stage = document.createElement('div');
    stage.className = 'a2ui-column-story-stage';
  }
  const content = story();
  if (content instanceof Node && (content.parentNode !== stage || stage.childNodes.length !== 1)) {
    stage.replaceChildren(content);
  }
  return stage;
};

const meta: Meta = {
  title: 'Layout/Column',
  tags: ['autodocs'],
  ...foundationStories.componentMeta({
    component: 'Column',
    args: {
      justify: 'start',
      align: 'stretch',
      spacing: 'small',
      padding: 'compact',
      visible: true,
    },
    build: () => ({
      props: {
        children: ['c1', 'c2', 'c3'],
      },
      extraComponents: [
        {
          id: 'c1',
          component: 'Badge',
          variant: 'label',
          text: 'First item',
          containerColor: 'sys-color-primary',
        },
        {
          id: 'c2',
          component: 'Badge',
          variant: 'label',
          text: 'Second item',
          containerColor: 'sys-color-info',
        },
        {
          id: 'c3',
          component: 'Badge',
          variant: 'label',
          text: 'Third item',
          containerColor: 'sys-color-success',
        },
      ],
    }),
  }),
  decorators: [columnStageDecorator],
};

export default meta;

export const Default: StoryObj = {
  parameters: foundationStories.storyDocs(
    'Vertical column with `start` justification, stretched children, `small` spacing, and `compact` padding.',
  ),
};

export const Centered: StoryObj = {
  parameters: foundationStories.storyDocs(
    'Centers children along both axes with `medium` spacing and `roomy` padding.',
  ),
  args: {
    justify: 'center',
    align: 'center',
    spacing: 'medium',
    padding: 'roomy',
  },
};

export const SpaceBetween: StoryObj = {
  parameters: foundationStories.storyDocs(
    'Distributes children evenly from start to end using `spaceBetween` justification.',
  ),
  args: {
    justify: 'spaceBetween',
    align: 'stretch',
    spacing: 'small',
    padding: 'compact',
  },
};

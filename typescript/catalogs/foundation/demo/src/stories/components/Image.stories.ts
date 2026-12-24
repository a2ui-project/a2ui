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
import {expect} from 'storybook/test';

import {foundationStories, optionalString, SAMPLE_IMAGE_URL} from '../catalog-helpers.js';

const meta: Meta = {
  title: 'Content & Feedback/Image',
  tags: ['autodocs'],
  ...foundationStories.componentMeta({
    component: 'Image',
    parameters: {
      // Demonstrates overriding @a2ui/storybook-addon's hoisted `actions.disable: true` default.
      actions: {
        disable: false,
      },
    },
    args: {
      url: SAMPLE_IMAGE_URL,
      altText: 'Abstract geometric landscape',
      size: 'medium',
      containerShape: 'sys-shape-large',
      visible: true,
    },
    build: args => ({
      props: {
        url: optionalString(args['url']) ?? SAMPLE_IMAGE_URL,
      },
    }),
  }),
};

export default meta;

export const Default: StoryObj = {
  // Demonstrates overriding @a2ui/storybook-addon's hoisted `docs.canvas.withToolbar: false` default
  // so only the Image Docs primary preview displays reload and zoom controls.
  parameters: foundationStories.storyDocs(
    'Medium image with `sys-shape-large` corner rounding and Docs canvas toolbar controls enabled.',
    {canvas: {withToolbar: true}},
  ),
  play: async ({canvasElement}) => {
    const a2ui = await waitForA2uiSurface(canvasElement);
    const img = a2ui.query<HTMLImageElement>('a2ui-foundation-image img');
    await expect(img?.getAttribute('src')).toBe(SAMPLE_IMAGE_URL);
  },
};

export const AvatarRounded: StoryObj = {
  parameters: foundationStories.storyDocs(
    'Small circular avatar image using `sys-shape-full` corner rounding.',
  ),
  args: {
    size: 'small',
    containerShape: 'sys-shape-full',
    altText: 'Circular profile avatar',
  },
};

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

import {foundationStories} from '../catalog-helpers.js';

const meta: Meta = {
  title: 'Content & Feedback/Text',
  tags: ['autodocs'],
  ...foundationStories.componentMeta({
    component: 'Text',
    args: {
      text: 'Foundation **Markdown** & _semantic_ typography.',
      textStyle: 'sys-typescale-title',
      textColor: '',
      visible: true,
    },
    build: args => ({
      props: {text: typeof args['text'] === 'string' ? args['text'] : ''},
    }),
  }),
};

export default meta;

export const Default: StoryObj = {
  parameters: foundationStories.storyDocs(
    'Renders Markdown-formatted text using the `sys-typescale-title` style.',
  ),
  play: async ({canvasElement}) => {
    const a2ui = await waitForA2uiSurface(canvasElement);
    await expect(a2ui.query('a2ui-foundation-text strong')?.textContent).toBe('Markdown');
    await expect(a2ui.query('a2ui-foundation-text .a2ui-f-text')?.className).toContain(
      'sys-typescale-title',
    );
  },
};

export const Caption: StoryObj = {
  parameters: foundationStories.storyDocs(
    'Shows inline code Markdown in `sys-typescale-caption` with muted foreground color.',
  ),
  args: {
    text: 'Supporting caption with `inline code`',
    textStyle: 'sys-typescale-caption',
    textColor: 'sys-color-foreground-muted',
  },
};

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

import type {StorybookConfig} from '@storybook/web-components-vite';

const config: StorybookConfig = {
  stories: ['../src/stories/**/*.stories.ts'],
  staticDirs: ['../public'],
  addons: [
    '@storybook/addon-docs',
    '@storybook/addon-a11y',
    '@storybook/addon-vitest',
    '@a2ui/storybook-addon',
  ],
  framework: '@storybook/web-components-vite',
  storySorts: [
    {
      order: [
        'Layout',
        ['Column', 'Row', 'Divider'],
        'Content & Feedback',
        ['Text', 'Icon', 'Image', 'Badge', 'ProgressIndicator'],
        'Actions',
        ['Button', 'ButtonGroup', 'IconButton', 'SegmentedButton'],
        'Surfaces & Overlays',
        ['Banner', 'Card', 'Dialog', 'List'],
        'Inputs',
        [
          'Checkbox',
          'Chips',
          'Datepicker',
          'OptionSelector',
          'RadioButton',
          'Search',
          'Slider',
          'Switch',
          'TextField',
          'Timepicker',
        ],
        'Flows',
        [
          'Validated Signup Form',
          'Order Calculator',
          'Schedule Meeting',
          'Workspace Settings',
          'Tokens & Theming',
        ],
        '*',
      ],
    },
  ],
  async viteFinal(viteConfig) {
    return {
      ...viteConfig,
      resolve: {
        ...viteConfig.resolve,
        dedupe: Array.from(new Set([...(viteConfig.resolve?.dedupe ?? []), 'lit'])),
      },
      build: {
        ...viteConfig.build,
        chunkSizeWarningLimit: 1800,
      },
    };
  },
};

export default config;

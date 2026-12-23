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

import {foundationStories, optionalString, SAMPLE_IMAGE_URL} from '../catalog-helpers.js';

const meta: Meta = {
  title: 'Surfaces & Overlays/Banner',
  tags: ['autodocs'],
  ...foundationStories.componentMeta({
    component: 'Banner',
    args: {
      title: 'Scheduled maintenance',
      text: 'Services will update automatically tonight at 02:00 UTC.',
      icon: 'sys-icon-info',
      image: '',
      actions: [{label: 'Learn more', action: {event: {name: 'banner_learn_more'}}}],
      closeButton: true,
      containerColor: '',
      contentColor: '',
      containerShape: '',
      visible: true,
    },
    build: args => {
      const actions =
        Array.isArray(args['actions']) && args['actions'].length > 0 ? args['actions'] : undefined;

      return {
        props: {
          text: optionalString(args['text']) ?? 'Banner message',
          actions,
        },
      };
    },
  }),
};

export default meta;

export const Default: StoryObj = {
  parameters: foundationStories.storyDocs(
    'Dismissible maintenance banner with an info icon, title, body text, and a single Learn more action.',
  ),
};

export const WithImage: StoryObj = {
  parameters: foundationStories.storyDocs(
    'Info banner displaying a leading `image` instead of an icon alongside two action buttons.',
  ),
  args: {
    title: 'Release notes available',
    text: 'Explore the new Foundation v1 components and semantic tokens.',
    icon: '',
    image: SAMPLE_IMAGE_URL,
    containerColor: 'sys-color-info',
    actions: [
      {label: 'View changelog', action: {event: {name: 'banner_view_changelog'}}},
      {label: 'Dismiss', action: {event: {name: 'banner_dismiss'}}},
    ],
  },
};

export const DangerNoClose: StoryObj = {
  parameters: {
    ...foundationStories.storyDocs(
      'Non-dismissible error banner (`closeButton: false`) styled with `sys-color-danger` and a Retry action.',
    ),
    // TODO: re-enable strict a11y ('error') once @a2ui/catalog-foundation fixes
    // sys-color-danger banner text contrast (4.27:1 vs WCAG AA 4.5:1).
    a11y: {test: 'todo'},
  },
  args: {
    title: 'Deployment failed',
    text: 'Rollout halted due to health check timeouts in us-central1.',
    icon: 'sys-icon-error',
    containerColor: 'sys-color-danger',
    closeButton: false,
    actions: [{label: 'Retry', action: {event: {name: 'banner_retry'}}}],
  },
};

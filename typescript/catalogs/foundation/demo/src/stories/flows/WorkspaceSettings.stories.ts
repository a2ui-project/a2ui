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

import {a2uiStoryParameters} from '@a2ui/storybook-addon';
import {waitForA2uiSurface} from '@a2ui/storybook-addon/testing';
import {renderA2uiSurface} from '@a2ui/storybook-addon-web-components';
import type {Meta, StoryObj} from '@storybook/web-components-vite';
import {expect, userEvent} from 'storybook/test';

import {foundationStories, optionalNumber, parseStringList} from '../catalog-helpers.js';

function settingSwitchRow(
  prefix: string,
  title: string,
  subtitle: string,
  switchProps: Record<string, unknown>,
): unknown[] {
  return [
    {
      id: `${prefix}_row`,
      component: 'Row',
      justify: 'spaceBetween',
      align: 'center',
      spacing: 'medium',
      children: [`${prefix}_col`, `${prefix}_switch`],
    },
    {
      id: `${prefix}_col`,
      component: 'Column',
      spacing: 'none',
      weight: 1,
      children: [`${prefix}_title`, `${prefix}_caption`],
    },
    {
      id: `${prefix}_title`,
      component: 'Text',
      text: title,
      textStyle: 'sys-typescale-label',
    },
    {
      id: `${prefix}_caption`,
      component: 'Text',
      text: subtitle,
      textStyle: 'sys-typescale-caption',
    },
    {
      id: `${prefix}_switch`,
      component: 'Switch',
      '@accessibility': {label: title},
      ...switchProps,
    },
  ];
}

const WORKSPACE_SETTINGS_COMPONENTS: readonly unknown[] = [
  {
    id: 'root',
    component: 'Column',
    spacing: 'large',
    children: ['notif_card', 'appear_card', 'privacy_card', 'settings_footer'],
  },
  {
    id: 'notif_card',
    component: 'Card',
    variant: 'outlined',
    title: 'Notifications',
    subtitle: 'Control how and when alerts reach you',
    spacing: 'medium',
    padding: 'roomy',
    children: ['notif_col'],
  },
  {
    id: 'notif_col',
    component: 'Column',
    spacing: 'medium',
    children: [
      'push_row',
      'notif_div_1',
      'digest_row',
      'notif_div_2',
      'mentions_row',
      'notif_div_3',
      'quiet_row',
    ],
  },
  {id: 'notif_div_1', component: 'Divider'},
  {id: 'notif_div_2', component: 'Divider'},
  {id: 'notif_div_3', component: 'Divider'},
  ...settingSwitchRow(
    'push',
    'Push notifications',
    'Real-time desktop & mobile banners for mentions and status changes',
    {
      icon: 'sys-icon-bell',
      selectionColor: 'sys-color-brand',
      checked: {'@path': '/settings/notifications/push'},
    },
  ),
  ...settingSwitchRow(
    'digest',
    'Weekly email digest',
    'Summary of unresolved comments and workspace activity',
    {
      icon: 'sys-icon-mail',
      checked: {'@path': '/settings/notifications/emailDigest'},
    },
  ),
  ...settingSwitchRow(
    'mentions',
    'Mentions & direct replies only',
    'Requires push notifications to be enabled',
    {
      checked: {'@path': '/settings/notifications/mentionsOnly'},
      disabled: {'@call': 'not', args: {value: {'@path': '/settings/notifications/push'}}},
    },
  ),
  ...settingSwitchRow('quiet', 'Quiet hours', 'Pause non-urgent pings outside working hours', {
    icon: 'sys-icon-moon',
    checked: {'@path': '/settings/notifications/quietHours'},
  }),
  {
    id: 'appear_card',
    component: 'Card',
    variant: 'outlined',
    title: 'Appearance',
    subtitle: 'Customize layout density, reading size, and motion',
    spacing: 'medium',
    padding: 'roomy',
    children: ['appear_col'],
  },
  {
    id: 'appear_col',
    component: 'Column',
    spacing: 'medium',
    children: ['density_col', 'appear_div_1', 'fontsize_col', 'appear_div_2', 'motion_row'],
  },
  {
    id: 'density_col',
    component: 'Column',
    spacing: 'small',
    align: 'start',
    children: ['density_header', 'density_seg'],
  },
  {
    id: 'density_header',
    component: 'Column',
    spacing: 'none',
    children: ['density_title', 'density_caption'],
  },
  {
    id: 'density_title',
    component: 'Text',
    text: 'Layout density',
    textStyle: 'sys-typescale-label',
  },
  {
    id: 'density_caption',
    component: 'Text',
    text: 'Adjust spacing between list rows and cards',
    textStyle: 'sys-typescale-caption',
  },
  {
    id: 'density_seg',
    component: 'SegmentedButton',
    selectedValues: {'@path': '/settings/appearance/density'},
    options: [
      {value: 'compact', labelText: 'Compact'},
      {value: 'comfortable', labelText: 'Comfortable'},
      {value: 'spacious', labelText: 'Spacious'},
    ],
  },
  {id: 'appear_div_1', component: 'Divider'},
  {
    id: 'fontsize_col',
    component: 'Column',
    spacing: 'small',
    children: ['fontsize_header', 'fontsize_slider'],
  },
  {
    id: 'fontsize_header',
    component: 'Row',
    justify: 'spaceBetween',
    align: 'center',
    children: ['fontsize_label', 'fontsize_value'],
  },
  {
    id: 'fontsize_label',
    component: 'Text',
    text: 'Base font size',
    textStyle: 'sys-typescale-label',
  },
  {
    id: 'fontsize_value',
    component: 'Text',
    text: {
      '@call': 'formatString',
      args: {value: '${/settings/appearance/fontSize}px'},
    },
    textStyle: 'sys-typescale-caption',
  },
  {
    id: 'fontsize_slider',
    component: 'Slider',
    variant: 'discrete',
    min: 12,
    max: 20,
    step: 1,
    value: {'@path': '/settings/appearance/fontSize'},
    leadingText: '12px',
    trailingText: '20px',
    '@accessibility': {label: 'Font size'},
  },
  {id: 'appear_div_2', component: 'Divider'},
  ...settingSwitchRow(
    'motion',
    'Reduce motion',
    'Minimize transition animations across dialogs and toggles',
    {
      checked: {'@path': '/settings/appearance/reduceMotion'},
    },
  ),
  {
    id: 'privacy_card',
    component: 'Card',
    variant: 'outlined',
    title: 'Privacy & Data',
    subtitle: 'Manage telemetry and profile visibility',
    spacing: 'medium',
    padding: 'roomy',
    children: ['privacy_col'],
  },
  {
    id: 'privacy_col',
    component: 'Column',
    spacing: 'medium',
    children: ['telemetry_row', 'privacy_div_1', 'profile_row'],
  },
  {id: 'privacy_div_1', component: 'Divider'},
  ...settingSwitchRow(
    'telemetry',
    'Usage diagnostics',
    'Share anonymous reliability metrics to improve performance',
    {
      icon: 'sys-icon-check',
      checked: {'@path': '/settings/privacy/telemetry'},
    },
  ),
  ...settingSwitchRow(
    'profile',
    'Public profile',
    'Allow members outside your organization to discover your handle',
    {
      icon: 'sys-icon-user',
      checked: {'@path': '/settings/privacy/publicProfile'},
    },
  ),
  {
    id: 'settings_footer',
    component: 'Row',
    justify: 'end',
    spacing: 'small',
    children: ['save_settings_btn'],
  },
  {
    id: 'save_settings_btn',
    component: 'Button',
    labelText: 'Save Settings',
    leadingIcon: 'sys-icon-check',
    variant: 'filled',
    color: 'sys-color-brand',
    action: {
      event: {
        name: 'save_settings',
        context: {
          notifications: {'@path': '/settings/notifications'},
          appearance: {'@path': '/settings/appearance'},
          privacy: {'@path': '/settings/privacy'},
        },
      },
    },
  },
];

const meta: Meta = {
  title: 'Flows/Workspace Settings',
  tags: ['autodocs'],
  parameters: a2uiStoryParameters({
    docs: {
      description: {
        component:
          'Multi-section settings panel with trailing Switch toggles, dependent disabled states, SegmentedButton density picker, discrete font-size Slider, and nested /settings data model.',
      },
    },
  }),
  argTypes: {
    density: {
      control: {
        type: 'inline-radio',
        labels: {compact: 'Compact', comfortable: 'Comfortable', spacious: 'Spacious'},
      },
      options: ['compact', 'comfortable', 'spacious'],
    },
    fontSize: {
      control: {type: 'range', min: 12, max: 20, step: 1},
    },
  },
  args: {
    push: true,
    emailDigest: true,
    mentionsOnly: false,
    quietHours: false,
    density: 'comfortable',
    fontSize: 15,
    reduceMotion: false,
    telemetry: true,
    publicProfile: false,
  },
  render: renderA2uiSurface({
    syncDataToArgs: {
      push: '/settings/notifications/push',
      emailDigest: '/settings/notifications/emailDigest',
      mentionsOnly: '/settings/notifications/mentionsOnly',
      quietHours: '/settings/notifications/quietHours',
      fontSize: '/settings/appearance/fontSize',
      reduceMotion: '/settings/appearance/reduceMotion',
      telemetry: '/settings/privacy/telemetry',
      publicProfile: '/settings/privacy/publicProfile',
    },
    buildMessages: args => {
      const fontSize = optionalNumber(args['fontSize']) ?? 15;
      const density = parseStringList(args['density']);
      return foundationStories.wrapSurface('flow-settings', WORKSPACE_SETTINGS_COMPONENTS, {
        settings: {
          notifications: {
            push: typeof args['push'] === 'boolean' ? args['push'] : true,
            emailDigest: typeof args['emailDigest'] === 'boolean' ? args['emailDigest'] : true,
            mentionsOnly: typeof args['mentionsOnly'] === 'boolean' ? args['mentionsOnly'] : false,
            quietHours: typeof args['quietHours'] === 'boolean' ? args['quietHours'] : false,
          },
          appearance: {
            density: density.length > 0 ? density : ['comfortable'],
            fontSize,
            reduceMotion: typeof args['reduceMotion'] === 'boolean' ? args['reduceMotion'] : false,
          },
          privacy: {
            telemetry: typeof args['telemetry'] === 'boolean' ? args['telemetry'] : true,
            publicProfile:
              typeof args['publicProfile'] === 'boolean' ? args['publicProfile'] : false,
          },
        },
      });
    },
  }),
};

export default meta;

export const Default: StoryObj = {
  parameters: foundationStories.storyDocs(
    'Default workspace preferences with push notifications enabled, comfortable layout density, and a 15px base font size.',
  ),
  play: async ({canvasElement}) => {
    const a2ui = await waitForA2uiSurface(canvasElement);
    await expect(a2ui.queryAll('a2ui-foundation-card')).toHaveLength(3);

    const pushSwitch = a2ui.query<HTMLInputElement>('[data-a2ui-instance-id="push_switch"] input');
    const mentionsSwitch = a2ui.query<HTMLInputElement>(
      '[data-a2ui-instance-id="mentions_switch"] input',
    );
    await expect(pushSwitch).toBeTruthy();
    await expect(mentionsSwitch).toBeTruthy();
    await expect(mentionsSwitch?.disabled).toBe(false);

    // Turning Push off disables the dependent Mentions-only switch.
    await userEvent.click(pushSwitch!);
    await a2ui.waitForData<{settings?: {notifications?: {push?: boolean}}}>(
      d => d.settings?.notifications?.push === false,
    );
    await expect(mentionsSwitch?.disabled).toBe(true);

    // Turn Push back on and save settings.
    await userEvent.click(pushSwitch!);
    await a2ui.waitForData<{settings?: {notifications?: {push?: boolean}}}>(
      d => d.settings?.notifications?.push === true,
    );
    await expect(mentionsSwitch?.disabled).toBe(false);

    const saveBtn = a2ui
      .queryAll<HTMLButtonElement>('a2ui-foundation-button button')
      .find(btn => btn.textContent?.includes('Save Settings'));
    await expect(saveBtn).toBeTruthy();
    await userEvent.click(saveBtn!);

    const action = await a2ui.waitForAction('save_settings');
    await expect(action.payload).toMatchObject({
      notifications: {push: true},
      appearance: {fontSize: 15},
      privacy: {telemetry: true},
    });
  },
};

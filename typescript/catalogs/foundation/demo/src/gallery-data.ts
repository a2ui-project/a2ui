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

import {
  COLOR_TOKENS,
  CONTAINER_PADDING_TOKENS,
  FOUNDATION_V1_CATALOG_ID,
  ICON_TOKENS,
  SHAPE_TOKENS,
  SPACING_TOKENS,
  TYPOGRAPHY_TOKENS,
} from '@a2ui/catalog-foundation/v1';

export type ControlDef =
  | {
      key: string;
      label: string;
      type: 'select';
      options: readonly string[];
      defaultValue: string;
    }
  | {
      key: string;
      label: string;
      type: 'boolean';
      defaultValue: boolean;
    }
  | {
      key: string;
      label: string;
      type: 'text';
      defaultValue: string;
    }
  | {
      key: string;
      label: string;
      type: 'number';
      defaultValue: number | '';
      min?: number;
      max?: number;
      step?: number;
      placeholder?: string;
    };

export interface GalleryEntry {
  id: string;
  title: string;
  category:
    | 'Composite Flows'
    | 'Layout'
    | 'Content & Feedback'
    | 'Surfaces & Overlays'
    | 'Actions'
    | 'Inputs';
  description: string;
  controls: ControlDef[];
  buildMessages: (values: Record<string, unknown>) => unknown[];
}

const SURFACE_ID = 'foundation-demo';
const COLOR_OPTIONS = ['', ...COLOR_TOKENS] as const;
const SHAPE_OPTIONS = ['', ...SHAPE_TOKENS] as const;
const SIZE_OPTIONS = ['extra-small', 'small', 'medium', 'large', 'extra-large'] as const;
const JUSTIFY_OPTIONS = [
  'start',
  'center',
  'end',
  'spaceBetween',
  'spaceAround',
  'spaceEvenly',
] as const;
const ICON_OPTIONS = ['', ...ICON_TOKENS] as const;

const SAMPLE_IMAGE_DATA_URI =
  'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" width="320" height="180" viewBox="0 0 320 180"%3E%3Crect width="320" height="180" fill="%232563eb"/%3E%3Ccircle cx="90" cy="70" r="36" fill="%2393c5fd"/%3E%3Cpath d="M20 160 L120 80 L200 135 L250 95 L310 160 Z" fill="%231d4ed8"/%3E%3C/svg%3E';

function optionalString(val: unknown): string | undefined {
  return typeof val === 'string' && val.length > 0 ? val : undefined;
}

function optionalNumber(val: unknown): number | undefined {
  if (typeof val === 'number' && Number.isFinite(val)) {
    return val;
  }
  if (typeof val === 'string' && val.trim() !== '') {
    const n = Number(val);
    if (Number.isFinite(n)) {
      return n;
    }
  }
  return undefined;
}

function parseStringList(val: unknown): string[] {
  if (Array.isArray(val)) {
    return val.map(String);
  }
  if (typeof val !== 'string') {
    return [];
  }
  return val
    .split(',')
    .map(s => s.trim())
    .filter(s => s.length > 0);
}

function commonProps(v: Record<string, unknown>): Record<string, unknown> {
  const weight = optionalNumber(v['weight']);
  return {
    ...(weight !== undefined ? {weight} : {}),
    visible: v['visible'] !== false,
  };
}

function layoutWeightVisibleControls(): ControlDef[] {
  return [
    {
      key: 'weight',
      label: 'weight',
      type: 'number',
      defaultValue: '',
      min: 0,
      step: 0.5,
      placeholder: 'none',
    },
    {key: 'visible', label: 'visible', type: 'boolean', defaultValue: true},
  ];
}

function wrapSurface(components: unknown[], data: Record<string, unknown> = {}): unknown[] {
  return [
    {
      version: '1.0',
      createSurface: {
        surfaceId: SURFACE_ID,
        catalogId: FOUNDATION_V1_CATALOG_ID,
      },
    },
    {
      version: '1.0',
      updateComponents: {
        surfaceId: SURFACE_ID,
        components,
      },
    },
    {
      version: '1.0',
      updateDataModel: {
        surfaceId: SURFACE_ID,
        path: '/',
        value: data,
      },
    },
  ];
}

function wrapSingle(
  component: Record<string, unknown>,
  data: Record<string, unknown> = {},
): unknown[] {
  return wrapSurface([{id: 'root', ...component}], data);
}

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

export const GALLERY_ENTRIES: GalleryEntry[] = [
  // Composite Flows
  {
    id: 'flow-signup',
    title: 'Validated Signup Form',
    category: 'Composite Flows',
    description:
      'Demonstrates Form inputs with @checks (required, email, length), areComponentsValid disabling Submit, and setValue.',
    controls: [],
    buildMessages: () =>
      wrapSurface(
        [
          {
            id: 'root',
            component: 'Card',
            title: 'Create Account',
            subtitle: 'Validation powered by required, email, length & areComponentsValid',
            variant: 'outlined',
            spacing: 'medium',
            padding: 'roomy',
            children: ['form_col'],
          },
          {
            id: 'form_col',
            component: 'Column',
            spacing: 'medium',
            children: [
              'name_field',
              'email_field',
              'role_select',
              'date_field',
              'terms_check',
              'form_actions',
            ],
          },
          {
            id: 'name_field',
            component: 'TextField',
            label: 'Full Name',
            showRequiredIndicator: true,
            placeholder: 'Ada Lovelace',
            value: {'@path': '/name'},
            '@checks': [
              {condition: {'@call': 'required', args: {value: {'@path': '/name'}}}},
              {condition: {'@call': 'length', args: {value: {'@path': '/name'}, min: 2}}},
            ],
          },
          {
            id: 'email_field',
            component: 'TextField',
            label: 'Work Email',
            type: 'email',
            showRequiredIndicator: true,
            placeholder: 'ada@example.com',
            value: {'@path': '/email'},
            '@checks': [
              {condition: {'@call': 'required', args: {value: {'@path': '/email'}}}},
              {condition: {'@call': 'email', args: {value: {'@path': '/email'}}}},
            ],
          },
          {
            id: 'role_select',
            component: 'OptionSelector',
            label: 'Department',
            options: [
              {label: 'Engineering', value: 'eng'},
              {label: 'Design', value: 'design'},
              {label: 'Product', value: 'pm'},
            ],
            selectedValues: {'@path': '/dept'},
          },
          {
            id: 'date_field',
            component: 'Datepicker',
            label: 'Start Date',
            value: {'@path': '/startDate'},
          },
          {
            id: 'terms_check',
            component: 'Checkbox',
            label: 'I agree to the workspace guidelines',
            checked: {'@path': '/agreed'},
            '@checks': [
              {
                condition: {'@path': '/agreed'},
                message: 'Please accept the guidelines to continue.',
              },
            ],
          },
          {
            id: 'form_actions',
            component: 'Row',
            justify: 'end',
            spacing: 'small',
            children: ['reset_btn', 'submit_btn'],
          },
          {
            id: 'reset_btn',
            component: 'Button',
            labelText: 'Clear Name',
            variant: 'outlined',
            action: {functionCall: {'@call': 'setValue', args: {path: '/name', value: ''}}},
          },
          {
            id: 'submit_btn',
            component: 'Button',
            labelText: 'Create Account',
            variant: 'filled',
            color: 'sys-color-brand',
            disabled: {
              '@call': 'not',
              args: {
                value: {
                  '@call': 'areComponentsValid',
                  args: {componentIds: ['name_field', 'email_field', 'terms_check']},
                },
              },
            },
            action: {
              event: {
                name: 'submit_signup',
                context: {name: {'@path': '/name'}, email: {'@path': '/email'}},
              },
            },
          },
        ],
        {
          name: 'Ada',
          email: 'ada@example.com',
          dept: ['eng'],
          startDate: '2026-12-15',
          agreed: true,
        },
      ),
  },
  {
    id: 'flow-cart',
    title: 'Order Calculator & Functions',
    category: 'Composite Flows',
    description:
      'Demonstrates multiply, adjustValue, formatCurrency, formatString, pluralize, compare, and select.',
    controls: [],
    buildMessages: () =>
      wrapSurface(
        [
          {
            id: 'root',
            component: 'Card',
            title: 'Team License Order',
            subtitle: 'Live arithmetic & formatting functions',
            spacing: 'medium',
            padding: 'roomy',
            children: ['cart_col'],
          },
          {
            id: 'cart_col',
            component: 'Column',
            spacing: 'medium',
            children: ['seats_row', 'subtotal_text', 'progress_bar', 'checkout_btn'],
          },
          {
            id: 'seats_row',
            component: 'Row',
            align: 'center',
            justify: 'spaceBetween',
            children: ['seats_label', 'seat_controls'],
          },
          {
            id: 'seats_label',
            component: 'Text',
            textStyle: 'sys-typescale-title',
            text: {
              '@call': 'formatString',
              args: {
                value:
                  '${/seats} ${pluralize(value:${/seats}, one:"seat", other:"seats")} @ $24/seat',
              },
            },
          },
          {
            id: 'seat_controls',
            component: 'ButtonGroup',
            variant: 'connected',
            children: ['dec_btn', 'inc_btn'],
          },
          {
            id: 'dec_btn',
            component: 'IconButton',
            icon: 'sys-icon-minus',
            variant: 'outlined',
            tooltip: 'Remove seat',
            action: {
              functionCall: {
                '@call': 'adjustValue',
                args: {path: '/seats', delta: -1, min: 1, max: 20},
              },
            },
          },
          {
            id: 'inc_btn',
            component: 'IconButton',
            icon: 'sys-icon-plus',
            variant: 'outlined',
            tooltip: 'Add seat',
            action: {
              functionCall: {
                '@call': 'adjustValue',
                args: {path: '/seats', delta: 1, min: 1, max: 20},
              },
            },
          },
          {
            id: 'subtotal_text',
            component: 'Text',
            textStyle: 'sys-typescale-headline',
            text: {
              '@call': 'formatCurrency',
              args: {
                value: {'@call': 'multiply', args: {a: {'@path': '/seats'}, b: 24}},
                currency: 'USD',
              },
            },
          },
          {
            id: 'progress_bar',
            component: 'ProgressIndicator',
            variant: 'linear',
            value: {'@call': 'multiply', args: {a: {'@path': '/seats'}, b: 5}},
          },
          {
            id: 'checkout_btn',
            component: 'Button',
            labelText: {
              '@call': 'select',
              args: {
                condition: {'@call': 'compare', args: {a: {'@path': '/seats'}, b: 10, op: 'gte'}},
                then: 'Request Enterprise Quote',
                else: 'Checkout Now',
              },
            },
            leadingIcon: 'sys-icon-shopping-bag',
            action: {event: {name: 'checkout', context: {seats: {'@path': '/seats'}}}},
          },
        ],
        {seats: 3},
      ),
  },
  {
    id: 'flow-schedule-meeting',
    title: 'Schedule Meeting (Date & Time)',
    category: 'Composite Flows',
    description:
      'Demonstrates side-by-side Datepicker and Timepicker in a responsive Row, structured /meeting data model, conditional visibility via Switch, and live schedule summary.',
    controls: [],
    buildMessages: () =>
      wrapSurface(
        [
          {
            id: 'root',
            component: 'Card',
            title: 'Schedule Meeting',
            subtitle: 'Choose a date, start time, duration, and timezone',
            variant: 'outlined',
            spacing: 'medium',
            padding: 'roomy',
            children: ['sched_col'],
          },
          {
            id: 'sched_col',
            component: 'Column',
            spacing: 'medium',
            children: [
              'meeting_title',
              'datetime_row',
              'options_row',
              'sched_divider',
              'sched_summary',
              'sched_actions',
            ],
          },
          {
            id: 'meeting_title',
            component: 'TextField',
            label: 'Event Title',
            showRequiredIndicator: true,
            placeholder: 'Weekly sync',
            value: {'@path': '/meeting/title'},
            '@checks': [
              {condition: {'@call': 'required', args: {value: {'@path': '/meeting/title'}}}},
            ],
          },
          {
            id: 'datetime_row',
            component: 'Row',
            spacing: 'medium',
            overflow: 'stack',
            align: 'start',
            children: ['meeting_date', 'meeting_time', 'meeting_tz'],
          },
          {
            id: 'meeting_date',
            component: 'Datepicker',
            variant: 'picker',
            label: 'Date',
            value: {'@path': '/meeting/date'},
            weight: 1,
            '@checks': [
              {condition: {'@call': 'required', args: {value: {'@path': '/meeting/date'}}}},
            ],
          },
          {
            id: 'meeting_time',
            component: 'Timepicker',
            variant: 'dial',
            label: 'Start Time',
            value: {'@path': '/meeting/startTime'},
            is24Hour: true,
            weight: 1,
            visible: {'@call': 'not', args: {value: {'@path': '/meeting/allDay'}}},
          },
          {
            id: 'options_row',
            component: 'Row',
            spacing: 'medium',
            overflow: 'stack',
            align: 'center',
            justify: 'spaceBetween',
            children: ['meeting_all_day', 'duration_chips'],
          },
          {
            id: 'meeting_all_day',
            component: 'Switch',
            label: 'All-day event',
            checked: {'@path': '/meeting/allDay'},
          },
          {
            id: 'meeting_tz',
            component: 'OptionSelector',
            label: 'Timezone',
            selectedValues: {'@path': '/meeting/timezone'},
            weight: 1,
            visible: {'@call': 'not', args: {value: {'@path': '/meeting/allDay'}}},
            options: [
              {label: 'Pacific (PT)', value: 'America/Los_Angeles'},
              {label: 'Eastern (ET)', value: 'America/New_York'},
              {label: 'UTC', value: 'UTC'},
              {label: 'Central Europe (CET)', value: 'Europe/Berlin'},
            ],
          },
          {
            id: 'duration_chips',
            component: 'Chips',
            variant: 'filter-single',
            value: {'@path': '/meeting/duration'},
            visible: {'@call': 'not', args: {value: {'@path': '/meeting/allDay'}}},
            options: [
              {label: '15 min', value: '15m'},
              {label: '30 min', value: '30m'},
              {label: '45 min', value: '45m'},
              {label: '1 hour', value: '60m'},
            ],
          },
          {
            id: 'sched_divider',
            component: 'Divider',
          },
          {
            id: 'sched_summary',
            component: 'Text',
            textStyle: 'sys-typescale-body',
            text: {
              '@call': 'select',
              args: {
                condition: {'@path': '/meeting/allDay'},
                then: {
                  '@call': 'formatString',
                  args: {value: '**${/meeting/title}** · ${/meeting/date} (All day)'},
                },
                else: {
                  '@call': 'formatString',
                  args: {
                    value:
                      '**${/meeting/title}** · ${/meeting/date} at ${/meeting/startTime} (${/meeting/duration})',
                  },
                },
              },
            },
          },
          {
            id: 'sched_actions',
            component: 'Row',
            justify: 'end',
            spacing: 'small',
            children: ['sched_submit'],
          },
          {
            id: 'sched_submit',
            component: 'Button',
            labelText: 'Schedule Meeting',
            leadingIcon: 'sys-icon-calendar',
            variant: 'filled',
            color: 'sys-color-brand',
            disabled: {
              '@call': 'not',
              args: {
                value: {
                  '@call': 'areComponentsValid',
                  args: {componentIds: ['meeting_title', 'meeting_date']},
                },
              },
            },
            action: {
              event: {
                name: 'schedule_meeting',
                context: {
                  title: {'@path': '/meeting/title'},
                  date: {'@path': '/meeting/date'},
                  startTime: {'@path': '/meeting/startTime'},
                  duration: {'@path': '/meeting/duration'},
                  timezone: {'@path': '/meeting/timezone'},
                  allDay: {'@path': '/meeting/allDay'},
                },
              },
            },
          },
        ],
        {
          meeting: {
            title: 'Design Review',
            date: '2026-12-18',
            startTime: '10:00',
            duration: '30m',
            timezone: ['America/Los_Angeles'],
            allDay: false,
          },
        },
      ),
  },
  {
    id: 'flow-settings',
    title: 'Workspace Settings Panel',
    category: 'Composite Flows',
    description:
      'Multi-section settings panel with trailing Switch toggles, dependent disabled states, SegmentedButton density picker, discrete font-size Slider, and nested /settings data model.',
    controls: [],
    buildMessages: () =>
      wrapSurface(
        [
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
          ...settingSwitchRow(
            'quiet',
            'Quiet hours',
            'Pause non-urgent pings outside working hours',
            {
              icon: 'sys-icon-moon',
              checked: {'@path': '/settings/notifications/quietHours'},
            },
          ),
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
        ],
        {
          settings: {
            notifications: {
              push: true,
              emailDigest: true,
              mentionsOnly: false,
              quietHours: false,
            },
            appearance: {
              density: ['comfortable'],
              fontSize: 15,
              reduceMotion: false,
            },
            privacy: {
              telemetry: true,
              publicProfile: false,
            },
          },
        },
      ),
  },
  {
    id: 'flow-tokens-theming',
    title: 'Tokens & Theming',
    category: 'Composite Flows',
    description:
      'A2UI-driven host theming controls (style presets, separate title/body fonts, corner radii, Dark mode, High contrast) paired with live typography, semantic token, and CustomColor specimens.',
    controls: [],
    buildMessages: () => {
      const themeTokenContext = {
        titleFont: {'@path': '/theming/titleFont'},
        bodyFont: {'@path': '/theming/bodyFont'},
        monoFont: {'@path': '/theming/monoFont'},
        radius: {'@path': '/theming/radius'},
        darkMode: {'@path': '/theming/darkMode'},
        highContrast: {'@path': '/theming/highContrast'},
      };
      const customVioletAccent = {
        lightMode: '#6d28d9',
        darkMode: '#c4b5fd',
        mediumContrastLightMode: '#5b21b6',
        mediumContrastDarkMode: '#ddd6fe',
        highContrastLightMode: '#2e1065',
        highContrastDarkMode: '#f5f3ff',
      };
      const customSurfaceTint = {
        lightMode: '#f5f3ff',
        darkMode: '#1e1b4b',
        mediumContrastLightMode: '#ede9fe',
        mediumContrastDarkMode: '#1e1b4b',
        highContrastLightMode: '#ffffff',
        highContrastDarkMode: '#000000',
      };

      return wrapSurface(
        [
          {
            id: 'root',
            component: 'Column',
            spacing: 'large',
            children: ['controls_card', 'type_card', 'semantic_card', 'custom_color_card'],
          },
          // 1. A2UI-driven host theming controls
          {
            id: 'controls_card',
            component: 'Card',
            variant: 'outlined',
            title: 'Host Theme Controls (A2UI)',
            subtitle:
              'These Foundation components dispatch A2UI actions that update host CSS custom properties and mode classes.',
            spacing: 'medium',
            padding: 'roomy',
            children: ['controls_col'],
          },
          {
            id: 'controls_col',
            component: 'Column',
            spacing: 'medium',
            children: ['preset_col', 'fonts_row', 'radius_col', 'modes_div', 'modes_row'],
          },
          {
            id: 'preset_col',
            component: 'Column',
            spacing: 'extra-small',
            align: 'start',
            children: ['preset_label', 'preset_seg'],
          },
          {
            id: 'preset_label',
            component: 'Text',
            text: 'Style preset',
            textStyle: 'sys-typescale-label',
          },
          {
            id: 'preset_seg',
            component: 'SegmentedButton',
            options: [
              {value: 'default', labelText: 'Default'},
              {value: 'editorial', labelText: 'Editorial'},
              {value: 'ocean', labelText: 'Ocean'},
              {value: 'brutalist', labelText: 'Brutalist'},
            ],
            selectedValues: {'@path': '/theming/preset'},
            action: {
              event: {
                name: 'apply_theme_preset',
                context: {preset: {'@path': '/theming/preset'}},
              },
            },
          },
          {
            id: 'fonts_row',
            component: 'Row',
            spacing: 'medium',
            align: 'start',
            children: ['title_font_sel', 'body_font_sel', 'mono_font_sel'],
          },
          {
            id: 'title_font_sel',
            component: 'OptionSelector',
            label: 'Title font',
            weight: 1,
            options: [
              {label: 'Sans', value: 'sans'},
              {label: 'Condensed', value: 'condensed'},
              {label: 'Serif', value: 'serif'},
              {label: 'Monospace', value: 'mono'},
              {label: 'Match Body', value: 'inherit'},
            ],
            selectedValues: {'@path': '/theming/titleFont'},
            action: {
              event: {
                name: 'apply_theme_tokens',
                context: themeTokenContext,
              },
            },
          },
          {
            id: 'body_font_sel',
            component: 'OptionSelector',
            label: 'Body font',
            weight: 1,
            options: [
              {label: 'Sans', value: 'sans'},
              {label: 'Condensed', value: 'condensed'},
              {label: 'Serif', value: 'serif'},
              {label: 'Monospace', value: 'mono'},
            ],
            selectedValues: {'@path': '/theming/bodyFont'},
            action: {
              event: {
                name: 'apply_theme_tokens',
                context: themeTokenContext,
              },
            },
          },
          {
            id: 'mono_font_sel',
            component: 'OptionSelector',
            label: 'Code font',
            weight: 1,
            options: [
              {label: 'System Mono', value: 'mono'},
              {label: 'Courier', value: 'courier'},
              {label: 'Coding Mono', value: 'coding'},
            ],
            selectedValues: {'@path': '/theming/monoFont'},
            action: {
              event: {
                name: 'apply_theme_tokens',
                context: themeTokenContext,
              },
            },
          },
          {
            id: 'radius_col',
            component: 'Column',
            spacing: 'extra-small',
            align: 'start',
            children: ['radius_label', 'radius_seg'],
          },
          {
            id: 'radius_label',
            component: 'Text',
            text: 'Corner radius (--radius / --a2ui-sys-shape-*)',
            textStyle: 'sys-typescale-label',
          },
          {
            id: 'radius_seg',
            component: 'SegmentedButton',
            options: [
              {value: 'sharp', labelText: 'Sharp (0px)'},
              {value: 'default', labelText: 'Default'},
              {value: 'round', labelText: 'Round'},
            ],
            selectedValues: {'@path': '/theming/radius'},
            action: {
              event: {
                name: 'apply_theme_tokens',
                context: themeTokenContext,
              },
            },
          },
          {id: 'modes_div', component: 'Divider'},
          {
            id: 'modes_row',
            component: 'Row',
            spacing: 'extra-large',
            align: 'center',
            children: ['dark_switch', 'contrast_switch'],
          },
          {
            id: 'dark_switch',
            component: 'Switch',
            label: 'Dark mode',
            icon: 'sys-icon-moon',
            selectionColor: 'sys-color-brand',
            checked: {'@path': '/theming/darkMode'},
            action: {
              event: {
                name: 'apply_theme_tokens',
                context: themeTokenContext,
              },
            },
          },
          {
            id: 'contrast_switch',
            component: 'Switch',
            label: 'High contrast',
            icon: 'sys-icon-sliders',
            selectionColor: 'sys-color-primary',
            checked: {'@path': '/theming/highContrast'},
            action: {
              event: {
                name: 'apply_theme_tokens',
                context: themeTokenContext,
              },
            },
          },
          // 2. Typography specimen
          {
            id: 'type_card',
            component: 'Card',
            variant: 'elevated',
            title: 'Typography & Font Pairing',
            subtitle: 'Change Title, Body, or Code font above to test each role independently.',
            spacing: 'medium',
            padding: 'roomy',
            children: ['type_col'],
          },
          {
            id: 'type_col',
            component: 'Column',
            spacing: 'small',
            children: ['type_headline', 'type_title', 'type_body', 'type_label', 'type_caption'],
          },
          {
            id: 'type_headline',
            component: 'Text',
            text: 'Headline text reads `--a2ui-font-family-title` for page and hero headings.',
            textStyle: 'sys-typescale-headline',
          },
          {
            id: 'type_title',
            component: 'Text',
            text: 'Title text also reads `--a2ui-font-family-title` for cards, dialogs, and section headers.',
            textStyle: 'sys-typescale-title',
          },
          {
            id: 'type_body',
            component: 'Text',
            text: 'Body copy reads `--a2ui-font-family-body`, while inline code like `light-dark()` uses `--a2ui-font-family-monospace`.',
            textStyle: 'sys-typescale-body',
          },
          {
            id: 'type_label',
            component: 'Text',
            text: 'Label text reads `--a2ui-font-family-body` for form fields, buttons, and metadata.',
            textStyle: 'sys-typescale-label',
          },
          {
            id: 'type_caption',
            component: 'Text',
            text: 'Caption text reads `--a2ui-font-family-body` with `--a2ui-sys-color-foreground-muted` for helper notes.',
            textStyle: 'sys-typescale-caption',
          },
          // 3. Semantic color tokens
          {
            id: 'semantic_card',
            component: 'Card',
            variant: 'outlined',
            title: 'Semantic Color Tokens',
            subtitle:
              'Each --a2ui-sys-color-* token defines separate light, dark, and high-contrast values in CSS, and host themes can override them per preset.',
            spacing: 'medium',
            padding: 'roomy',
            children: ['semantic_col'],
          },
          {
            id: 'semantic_col',
            component: 'Column',
            spacing: 'medium',
            children: ['badges_row', 'buttons_row'],
          },
          {
            id: 'badges_row',
            component: 'Row',
            spacing: 'small',
            align: 'center',
            overflow: 'wrap',
            children: [
              'badge_primary',
              'badge_brand',
              'badge_info',
              'badge_success',
              'badge_warning',
              'badge_danger',
            ],
          },
          {
            id: 'badge_primary',
            component: 'Badge',
            variant: 'label',
            text: '--a2ui-sys-color-primary',
            containerColor: 'sys-color-primary',
          },
          {
            id: 'badge_brand',
            component: 'Badge',
            variant: 'label',
            text: '--a2ui-sys-color-brand',
            containerColor: 'sys-color-brand',
          },
          {
            id: 'badge_info',
            component: 'Badge',
            variant: 'label',
            text: '--a2ui-sys-color-info',
            containerColor: 'sys-color-info',
          },
          {
            id: 'badge_success',
            component: 'Badge',
            variant: 'label',
            text: '--a2ui-sys-color-success',
            containerColor: 'sys-color-success',
          },
          {
            id: 'badge_warning',
            component: 'Badge',
            variant: 'label',
            text: '--a2ui-sys-color-warning',
            containerColor: 'sys-color-warning',
          },
          {
            id: 'badge_danger',
            component: 'Badge',
            variant: 'label',
            text: '--a2ui-sys-color-danger',
            containerColor: 'sys-color-danger',
          },
          {
            id: 'buttons_row',
            component: 'Row',
            spacing: 'small',
            align: 'center',
            overflow: 'wrap',
            children: ['btn_primary', 'btn_brand', 'btn_tonal', 'btn_outlined'],
          },
          {
            id: 'btn_primary',
            component: 'Button',
            labelText: 'Primary',
            variant: 'filled',
            color: 'sys-color-primary',
            action: {event: {name: 'demo_token_action', context: {token: 'sys-color-primary'}}},
          },
          {
            id: 'btn_brand',
            component: 'Button',
            labelText: 'Brand',
            variant: 'filled',
            color: 'sys-color-brand',
            action: {event: {name: 'demo_token_action', context: {token: 'sys-color-brand'}}},
          },
          {
            id: 'btn_tonal',
            component: 'Button',
            labelText: 'Success',
            variant: 'tonal',
            color: 'sys-color-success',
            action: {event: {name: 'demo_token_action', context: {token: 'sys-color-success'}}},
          },
          {
            id: 'btn_outlined',
            component: 'Button',
            labelText: 'Danger',
            variant: 'outlined',
            color: 'sys-color-danger',
            action: {event: {name: 'demo_token_action', context: {token: 'sys-color-danger'}}},
          },
          // 4. CustomColor with light/dark/high-contrast tiers
          {
            id: 'custom_color_card',
            component: 'Card',
            variant: 'outlined',
            title: 'CustomColor (Light, Dark & High Contrast)',
            subtitle:
              'This violet accent is defined in JSON as a CustomColor object with hex values for light, dark, and high-contrast modes.',
            spacing: 'medium',
            padding: 'roomy',
            containerColor: customSurfaceTint,
            children: ['custom_col'],
          },
          {
            id: 'custom_col',
            component: 'Column',
            spacing: 'medium',
            children: ['custom_header_row', 'custom_div', 'custom_desc', 'custom_progress'],
          },
          {
            id: 'custom_header_row',
            component: 'Row',
            spacing: 'small',
            align: 'center',
            justify: 'spaceBetween',
            children: ['custom_title_row', 'custom_badge'],
          },
          {
            id: 'custom_title_row',
            component: 'Row',
            spacing: 'small',
            align: 'center',
            children: ['custom_icon', 'custom_heading'],
          },
          {
            id: 'custom_icon',
            component: 'Icon',
            icon: 'sys-icon-sparkles',
            size: 'medium',
            iconColor: customVioletAccent,
          },
          {
            id: 'custom_heading',
            component: 'Text',
            text: 'Custom Violet Accent',
            textStyle: 'sys-typescale-title',
            textColor: customVioletAccent,
          },
          {
            id: 'custom_badge',
            component: 'Badge',
            variant: 'label',
            text: 'CustomColor',
            containerColor: customVioletAccent,
          },
          {
            id: 'custom_div',
            component: 'Divider',
            dividerColor: customVioletAccent,
          },
          {
            id: 'custom_desc',
            component: 'Text',
            text: 'Toggle **Dark mode** or **High contrast** above to switch the icon, heading, badge, divider, and progress bar between `lightMode` (`#6d28d9`), `darkMode` (`#c4b5fd`), `highContrastLightMode` (`#2e1065`), and `highContrastDarkMode` (`#f5f3ff`).\n\nThe card surface uses a paired tint (`#f5f3ff` / `#1e1b4b`, or `#ffffff` / `#000000` in high contrast).',
            textStyle: 'sys-typescale-body',
          },
          {
            id: 'custom_progress',
            component: 'ProgressIndicator',
            variant: 'linear',
            behavior: 'indeterminate',
            indicatorColor: customVioletAccent,
          },
        ],
        {
          theming: {
            preset: ['default'],
            titleFont: ['sans'],
            bodyFont: ['sans'],
            monoFont: ['mono'],
            radius: ['default'],
            darkMode: false,
            highContrast: false,
          },
        },
      );
    },
  },
  // Layout (3)
  {
    id: 'comp-column',
    title: 'Column',
    category: 'Layout',
    description: 'Vertical flex container with semantic spacing, padding, justify, and align.',
    controls: [
      {
        key: 'justify',
        label: 'justify',
        type: 'select',
        options: JUSTIFY_OPTIONS,
        defaultValue: 'start',
      },
      {
        key: 'align',
        label: 'align',
        type: 'select',
        options: ['stretch', 'start', 'center', 'end'],
        defaultValue: 'stretch',
      },
      {
        key: 'spacing',
        label: 'spacing',
        type: 'select',
        options: SPACING_TOKENS,
        defaultValue: 'small',
      },
      {
        key: 'padding',
        label: 'padding',
        type: 'select',
        options: CONTAINER_PADDING_TOKENS,
        defaultValue: 'compact',
      },
      ...layoutWeightVisibleControls(),
    ],
    buildMessages: v =>
      wrapSurface([
        {
          id: 'root',
          component: 'Column',
          justify: v['justify'],
          align: v['align'],
          spacing: v['spacing'],
          padding: v['padding'],
          ...commonProps(v),
          children: ['c1', 'c2', 'c3'],
        },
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
      ]),
  },
  {
    id: 'comp-row',
    title: 'Row',
    category: 'Layout',
    description:
      'Horizontal flex container supporting spacing, padding, align, justify, and overflow.',
    controls: [
      {
        key: 'justify',
        label: 'justify',
        type: 'select',
        options: JUSTIFY_OPTIONS,
        defaultValue: 'start',
      },
      {
        key: 'align',
        label: 'align',
        type: 'select',
        options: ['stretch', 'start', 'center', 'end', 'baseline'],
        defaultValue: 'stretch',
      },
      {
        key: 'spacing',
        label: 'spacing',
        type: 'select',
        options: SPACING_TOKENS,
        defaultValue: 'small',
      },
      {
        key: 'padding',
        label: 'padding',
        type: 'select',
        options: CONTAINER_PADDING_TOKENS,
        defaultValue: 'none',
      },
      {
        key: 'overflow',
        label: 'overflow',
        type: 'select',
        options: ['none', 'wrap', 'scroll', 'stack'],
        defaultValue: 'wrap',
      },
      ...layoutWeightVisibleControls(),
    ],
    buildMessages: v =>
      wrapSurface([
        {
          id: 'root',
          component: 'Row',
          justify: v['justify'],
          align: v['align'],
          spacing: v['spacing'],
          padding: v['padding'],
          overflow: v['overflow'],
          ...commonProps(v),
          children: ['r1', 'r2', 'r3'],
        },
        {id: 'r1', component: 'Button', labelText: 'Alpha', variant: 'tonal'},
        {id: 'r2', component: 'Button', labelText: 'Beta', variant: 'tonal'},
        {id: 'r3', component: 'Button', labelText: 'Gamma', variant: 'filled'},
      ]),
  },
  {
    id: 'comp-divider',
    title: 'Divider',
    category: 'Layout',
    description: 'Horizontal or vertical hairline separator with inset variants.',
    controls: [
      {
        key: 'variant',
        label: 'variant',
        type: 'select',
        options: ['full-width', 'inset', 'middle-inset'],
        defaultValue: 'full-width',
      },
      {key: 'vertical', label: 'vertical', type: 'boolean', defaultValue: false},
      {
        key: 'dividerColor',
        label: 'dividerColor',
        type: 'select',
        options: COLOR_OPTIONS,
        defaultValue: '',
      },
      ...layoutWeightVisibleControls(),
    ],
    buildMessages: v =>
      wrapSurface([
        {
          id: 'root',
          component: v['vertical'] ? 'Row' : 'Column',
          spacing: 'medium',
          children: ['d_before', 'div_main', 'd_after'],
        },
        {id: 'd_before', component: 'Text', text: 'Section A'},
        {
          id: 'div_main',
          component: 'Divider',
          variant: v['variant'],
          vertical: v['vertical'],
          ...(optionalString(v['dividerColor']) ? {dividerColor: v['dividerColor']} : {}),
          ...commonProps(v),
        },
        {id: 'd_after', component: 'Text', text: 'Section B'},
      ]),
  },
  // Content & Feedback (5)
  {
    id: 'comp-text',
    title: 'Text',
    category: 'Content & Feedback',
    description: 'Plain and Markdown text with semantic typography tokens.',
    controls: [
      {
        key: 'text',
        label: 'text',
        type: 'text',
        defaultValue: 'Foundation **Markdown** & _semantic_ typography.',
      },
      {
        key: 'textStyle',
        label: 'textStyle',
        type: 'select',
        options: TYPOGRAPHY_TOKENS,
        defaultValue: 'sys-typescale-title',
      },
      {
        key: 'textColor',
        label: 'textColor',
        type: 'select',
        options: COLOR_OPTIONS,
        defaultValue: '',
      },
      ...layoutWeightVisibleControls(),
    ],
    buildMessages: v =>
      wrapSingle({
        component: 'Text',
        text: v['text'],
        textStyle: v['textStyle'],
        ...(optionalString(v['textColor']) ? {textColor: v['textColor']} : {}),
        ...commonProps(v),
      }),
  },
  {
    id: 'comp-icon',
    title: 'Icon',
    category: 'Content & Feedback',
    description: 'Inline SVG icons using curated sys-icon-* tokens and custom:<name> hooks.',
    controls: [
      {
        key: 'icon',
        label: 'icon',
        type: 'select',
        options: ICON_OPTIONS.filter(Boolean),
        defaultValue: 'sys-icon-sparkles',
      },
      {key: 'size', label: 'size', type: 'select', options: SIZE_OPTIONS, defaultValue: 'large'},
      {
        key: 'iconColor',
        label: 'iconColor',
        type: 'select',
        options: COLOR_OPTIONS,
        defaultValue: 'sys-color-brand',
      },
      ...layoutWeightVisibleControls(),
    ],
    buildMessages: v =>
      wrapSingle({
        component: 'Icon',
        icon: v['icon'],
        size: v['size'],
        ...(optionalString(v['iconColor']) ? {iconColor: v['iconColor']} : {}),
        ...commonProps(v),
      }),
  },
  {
    id: 'comp-image',
    title: 'Image',
    category: 'Content & Feedback',
    description: 'Aspect-ratio-preserving image with size presets and corner shapes.',
    controls: [
      {key: 'url', label: 'url', type: 'text', defaultValue: SAMPLE_IMAGE_DATA_URI},
      {
        key: 'altText',
        label: 'altText',
        type: 'text',
        defaultValue: 'Abstract geometric landscape',
      },
      {key: 'size', label: 'size', type: 'select', options: SIZE_OPTIONS, defaultValue: 'medium'},
      {
        key: 'containerShape',
        label: 'containerShape',
        type: 'select',
        options: SHAPE_OPTIONS,
        defaultValue: 'sys-shape-large',
      },
      ...layoutWeightVisibleControls(),
    ],
    buildMessages: v =>
      wrapSingle({
        component: 'Image',
        url: optionalString(v['url']) ?? SAMPLE_IMAGE_DATA_URI,
        ...(optionalString(v['altText']) ? {altText: v['altText']} : {}),
        size: v['size'],
        ...(optionalString(v['containerShape']) ? {containerShape: v['containerShape']} : {}),
        ...commonProps(v),
      }),
  },
  {
    id: 'comp-badge',
    title: 'Badge',
    category: 'Content & Feedback',
    description: 'Small dot, count badge, or inline status label optionally anchored to a child.',
    controls: [
      {
        key: 'variant',
        label: 'variant',
        type: 'select',
        options: ['small', 'large', 'label'],
        defaultValue: 'large',
      },
      {key: 'text', label: 'text', type: 'text', defaultValue: '3'},
      {
        key: 'icon',
        label: 'icon (label variant)',
        type: 'select',
        options: ICON_OPTIONS,
        defaultValue: '',
      },
      {
        key: 'containerColor',
        label: 'containerColor',
        type: 'select',
        options: COLOR_OPTIONS,
        defaultValue: 'sys-color-danger',
      },
      {key: 'child', label: 'child (anchor to Icon)', type: 'boolean', defaultValue: true},
      ...layoutWeightVisibleControls(),
    ],
    buildMessages: v =>
      wrapSurface([
        {
          id: 'root',
          component: 'Badge',
          variant: v['variant'],
          ...(optionalString(v['text']) ? {text: v['text']} : {}),
          ...(optionalString(v['icon']) ? {icon: v['icon']} : {}),
          ...(optionalString(v['containerColor']) ? {containerColor: v['containerColor']} : {}),
          ...(v['child'] ? {child: 'badge_target'} : {}),
          ...commonProps(v),
        },
        ...(v['child']
          ? [{id: 'badge_target', component: 'Icon', icon: 'sys-icon-bell', size: 'large'}]
          : []),
      ]),
  },
  {
    id: 'comp-progress',
    title: 'ProgressIndicator',
    category: 'Content & Feedback',
    description: 'Linear and circular progress indicators in determinate or indeterminate mode.',
    controls: [
      {
        key: 'variant',
        label: 'variant',
        type: 'select',
        options: ['linear', 'circular'],
        defaultValue: 'linear',
      },
      {
        key: 'behavior',
        label: 'behavior',
        type: 'select',
        options: ['determinate', 'indeterminate'],
        defaultValue: 'determinate',
      },
      {key: 'value', label: 'value', type: 'number', defaultValue: 68, min: 0, max: 100, step: 1},
      {
        key: 'indicatorColor',
        label: 'indicatorColor',
        type: 'select',
        options: COLOR_OPTIONS,
        defaultValue: 'sys-color-brand',
      },
      ...layoutWeightVisibleControls(),
    ],
    buildMessages: v =>
      wrapSingle({
        component: 'ProgressIndicator',
        variant: v['variant'],
        behavior: v['behavior'],
        ...(optionalNumber(v['value']) !== undefined ? {value: optionalNumber(v['value'])} : {}),
        ...(optionalString(v['indicatorColor']) ? {indicatorColor: v['indicatorColor']} : {}),
        ...commonProps(v),
      }),
  },
  // Surfaces & Overlays (4)
  {
    id: 'comp-banner',
    title: 'Banner',
    category: 'Surfaces & Overlays',
    description:
      'Prominent, non-blocking status banner with semantic colors, optional image/icon, actions, and close button.',
    controls: [
      {key: 'title', label: 'title', type: 'text', defaultValue: 'Scheduled maintenance'},
      {
        key: 'text',
        label: 'text',
        type: 'text',
        defaultValue: 'Services will update automatically tonight at 02:00 UTC.',
      },
      {
        key: 'icon',
        label: 'icon',
        type: 'select',
        options: ICON_OPTIONS,
        defaultValue: 'sys-icon-info',
      },
      {key: 'image', label: 'image', type: 'text', defaultValue: ''},
      {key: 'actions', label: 'actions', type: 'boolean', defaultValue: true},
      {key: 'closeButton', label: 'closeButton', type: 'boolean', defaultValue: true},
      {
        key: 'containerColor',
        label: 'containerColor',
        type: 'select',
        options: COLOR_OPTIONS,
        defaultValue: '',
      },
      {
        key: 'contentColor',
        label: 'contentColor',
        type: 'select',
        options: COLOR_OPTIONS,
        defaultValue: '',
      },
      {
        key: 'containerShape',
        label: 'containerShape',
        type: 'select',
        options: SHAPE_OPTIONS,
        defaultValue: '',
      },
      ...layoutWeightVisibleControls(),
    ],
    buildMessages: v =>
      wrapSingle({
        component: 'Banner',
        ...(optionalString(v['title']) ? {title: v['title']} : {}),
        text: optionalString(v['text']) ?? 'Banner message',
        ...(optionalString(v['icon']) ? {icon: v['icon']} : {}),
        ...(optionalString(v['image']) ? {image: v['image']} : {}),
        closeButton: v['closeButton'],
        ...(v['actions']
          ? {actions: [{label: 'Learn more', action: {event: {name: 'banner_learn_more'}}}]}
          : {}),
        ...(optionalString(v['containerColor']) ? {containerColor: v['containerColor']} : {}),
        ...(optionalString(v['contentColor']) ? {contentColor: v['contentColor']} : {}),
        ...(optionalString(v['containerShape']) ? {containerShape: v['containerShape']} : {}),
        ...commonProps(v),
      }),
  },
  {
    id: 'comp-card',
    title: 'Card',
    category: 'Surfaces & Overlays',
    description: 'Container for grouping related title, subtitle, and child components.',
    controls: [
      {
        key: 'variant',
        label: 'variant',
        type: 'select',
        options: ['elevated', 'filled', 'outlined'],
        defaultValue: 'elevated',
      },
      {key: 'title', label: 'title', type: 'text', defaultValue: 'Foundation Card'},
      {
        key: 'subtitle',
        label: 'subtitle',
        type: 'text',
        defaultValue: 'Foundation surface container',
      },
      {
        key: 'spacing',
        label: 'spacing',
        type: 'select',
        options: SPACING_TOKENS,
        defaultValue: 'small',
      },
      {
        key: 'padding',
        label: 'padding',
        type: 'select',
        options: CONTAINER_PADDING_TOKENS,
        defaultValue: 'compact',
      },
      {key: 'disabled', label: 'disabled', type: 'boolean', defaultValue: false},
      {key: 'action', label: 'action (clickable)', type: 'boolean', defaultValue: false},
      {
        key: 'containerColor',
        label: 'containerColor',
        type: 'select',
        options: COLOR_OPTIONS,
        defaultValue: '',
      },
      {
        key: 'containerShape',
        label: 'containerShape',
        type: 'select',
        options: SHAPE_OPTIONS,
        defaultValue: 'sys-shape-large',
      },
      ...layoutWeightVisibleControls(),
    ],
    buildMessages: v =>
      wrapSurface([
        {
          id: 'root',
          component: 'Card',
          variant: v['variant'],
          ...(optionalString(v['title']) ? {title: v['title']} : {}),
          ...(optionalString(v['subtitle']) ? {subtitle: v['subtitle']} : {}),
          ...(optionalString(v['spacing']) ? {spacing: v['spacing']} : {}),
          ...(optionalString(v['padding']) ? {padding: v['padding']} : {}),
          disabled: v['disabled'],
          ...(v['action'] ? {action: {event: {name: 'card_clicked'}}} : {}),
          ...(optionalString(v['containerColor']) ? {containerColor: v['containerColor']} : {}),
          ...(optionalString(v['containerShape']) ? {containerShape: v['containerShape']} : {}),
          ...commonProps(v),
          children: ['card_txt', 'card_meta'],
        },
        {
          id: 'card_txt',
          component: 'Text',
          text: 'Cards group text, actions, and inputs around one subject.',
        },
        {
          id: 'card_meta',
          component: 'Text',
          text: 'Adjust spacing and padding to control header-to-body gap, child gap, and inset.',
          textStyle: 'sys-typescale-caption',
        },
      ]),
  },
  {
    id: 'comp-dialog',
    title: 'Dialog',
    category: 'Surfaces & Overlays',
    description: 'Modal dialog driven by a two-way open binding and native <dialog> top-layer.',
    controls: [
      {
        key: 'variant',
        label: 'variant',
        type: 'select',
        options: ['basic', 'full-screen'],
        defaultValue: 'basic',
      },
      {key: 'title', label: 'title', type: 'text', defaultValue: 'Confirm Deployment'},
      {
        key: 'supportingText',
        label: 'supportingText',
        type: 'text',
        defaultValue: 'This will promote build #4728 to production.',
      },
      {
        key: 'icon',
        label: 'icon',
        type: 'select',
        options: ICON_OPTIONS,
        defaultValue: 'sys-icon-warning',
      },
      {key: 'open', label: 'open', type: 'boolean', defaultValue: false},
      {key: 'trigger', label: 'trigger button', type: 'boolean', defaultValue: true},
      {key: 'actions', label: 'actions footer', type: 'boolean', defaultValue: true},
      {
        key: 'containerColor',
        label: 'containerColor',
        type: 'select',
        options: COLOR_OPTIONS,
        defaultValue: '',
      },
      {
        key: 'containerShape',
        label: 'containerShape',
        type: 'select',
        options: SHAPE_OPTIONS,
        defaultValue: '',
      },
      ...layoutWeightVisibleControls(),
    ],
    buildMessages: v =>
      wrapSurface(
        [
          {
            id: 'root',
            component: 'Dialog',
            variant: v['variant'],
            ...(optionalString(v['title']) ? {title: v['title']} : {}),
            ...(optionalString(v['supportingText']) ? {supportingText: v['supportingText']} : {}),
            ...(optionalString(v['icon']) ? {icon: v['icon']} : {}),
            open: {'@path': '/dialogOpen'},
            ...(v['trigger'] ? {trigger: 'open_dialog_btn'} : {}),
            children: ['dlg_body'],
            ...(v['actions'] ? {actions: ['dlg_cancel', 'dlg_confirm']} : {}),
            ...(optionalString(v['containerColor']) ? {containerColor: v['containerColor']} : {}),
            ...(optionalString(v['containerShape']) ? {containerShape: v['containerShape']} : {}),
            ...commonProps(v),
          },
          ...(v['trigger']
            ? [
                {
                  id: 'open_dialog_btn',
                  component: 'Button',
                  labelText: 'Open Dialog',
                  variant: 'filled',
                },
              ]
            : []),
          {id: 'dlg_body', component: 'Text', text: 'Review release checklist before proceeding.'},
          ...(v['actions']
            ? [
                {
                  id: 'dlg_cancel',
                  component: 'Button',
                  labelText: 'Cancel',
                  variant: 'text',
                  action: {
                    functionCall: {'@call': 'setValue', args: {path: '/dialogOpen', value: false}},
                  },
                },
                {
                  id: 'dlg_confirm',
                  component: 'Button',
                  labelText: 'Deploy',
                  variant: 'filled',
                  action: {
                    event: {name: 'confirm_deployment', context: {build: 4728}},
                  },
                },
              ]
            : []),
        ],
        {dialogOpen: v['open'] === true},
      ),
  },
  {
    id: 'comp-list',
    title: 'List',
    category: 'Surfaces & Overlays',
    description: 'Vertical index of 1–3 line items with icons, badges, and selection state.',
    controls: [
      {
        key: 'variant',
        label: 'variant',
        type: 'select',
        options: ['standard', 'segmented'],
        defaultValue: 'standard',
      },
      {
        key: 'size',
        label: 'size',
        type: 'select',
        options: ['one-line', 'two-line', 'three-line'],
        defaultValue: 'two-line',
      },
      {key: 'divider', label: 'divider', type: 'boolean', defaultValue: true},
      {
        key: 'containerColor',
        label: 'containerColor',
        type: 'select',
        options: COLOR_OPTIONS,
        defaultValue: '',
      },
      ...layoutWeightVisibleControls(),
    ],
    buildMessages: v =>
      wrapSingle({
        component: 'List',
        variant: v['variant'],
        size: v['size'],
        divider: v['divider'],
        ...(optionalString(v['containerColor']) ? {containerColor: v['containerColor']} : {}),
        ...commonProps(v),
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
      }),
  },
  // Actions (4)
  {
    id: 'comp-button',
    title: 'Button',
    category: 'Actions',
    description:
      'Action and toggle buttons with visual variants, sizes, and optional selected state.',
    controls: [
      {
        key: 'variant',
        label: 'variant',
        type: 'select',
        options: ['filled', 'elevated', 'tonal', 'outlined', 'text'],
        defaultValue: 'filled',
      },
      {key: 'size', label: 'size', type: 'select', options: SIZE_OPTIONS, defaultValue: 'medium'},
      {key: 'labelText', label: 'labelText', type: 'text', defaultValue: 'Continue'},
      {
        key: 'leadingIcon',
        label: 'leadingIcon',
        type: 'select',
        options: ICON_OPTIONS,
        defaultValue: 'sys-icon-arrow-right',
      },
      {
        key: 'selected',
        label: 'selected',
        type: 'select',
        options: ['', 'false', 'true'],
        defaultValue: '',
      },
      {key: 'disabled', label: 'disabled', type: 'boolean', defaultValue: false},
      {key: 'tooltip', label: 'tooltip', type: 'text', defaultValue: 'Proceed to next step'},
      {key: 'action', label: 'action', type: 'boolean', defaultValue: true},
      {key: 'color', label: 'color', type: 'select', options: COLOR_OPTIONS, defaultValue: ''},
      {
        key: 'containerShape',
        label: 'containerShape',
        type: 'select',
        options: SHAPE_OPTIONS,
        defaultValue: '',
      },
      ...layoutWeightVisibleControls(),
    ],
    buildMessages: v => {
      const selectedOpt = optionalString(v['selected']);
      const isToggle = selectedOpt !== undefined;
      return wrapSingle(
        {
          component: 'Button',
          variant: v['variant'],
          size: v['size'],
          ...(optionalString(v['labelText']) ? {labelText: v['labelText']} : {}),
          ...(optionalString(v['leadingIcon']) ? {leadingIcon: v['leadingIcon']} : {}),
          ...(isToggle ? {selected: {'@path': '/btnSelected'}} : {}),
          disabled: v['disabled'],
          ...(optionalString(v['tooltip']) ? {tooltip: v['tooltip']} : {}),
          ...(v['action']
            ? {
                action: {
                  event: {
                    name: 'button_click',
                    ...(isToggle ? {context: {selected: {'@path': '/btnSelected'}}} : {}),
                  },
                },
              }
            : {}),
          ...(optionalString(v['color']) ? {color: v['color']} : {}),
          ...(optionalString(v['containerShape']) ? {containerShape: v['containerShape']} : {}),
          ...commonProps(v),
        },
        isToggle ? {btnSelected: selectedOpt === 'true'} : {},
      );
    },
  },
  {
    id: 'comp-button-group',
    title: 'ButtonGroup',
    category: 'Actions',
    description: 'Organizes related buttons in standard or connected layouts.',
    controls: [
      {
        key: 'variant',
        label: 'variant',
        type: 'select',
        options: ['standard', 'connected'],
        defaultValue: 'connected',
      },
      {key: 'size', label: 'size', type: 'select', options: SIZE_OPTIONS, defaultValue: 'medium'},
      ...layoutWeightVisibleControls(),
    ],
    buildMessages: v =>
      wrapSurface([
        {
          id: 'root',
          component: 'ButtonGroup',
          variant: v['variant'],
          size: v['size'],
          ...commonProps(v),
          children: ['bg1', 'bg2', 'bg3'],
        },
        {id: 'bg1', component: 'Button', labelText: 'Day', variant: 'outlined'},
        {id: 'bg2', component: 'Button', labelText: 'Week', variant: 'outlined'},
        {id: 'bg3', component: 'Button', labelText: 'Month', variant: 'filled'},
      ]),
  },
  {
    id: 'comp-icon-button',
    title: 'IconButton',
    category: 'Actions',
    description: 'Compact icon-only button supporting standard and toggle behaviors.',
    controls: [
      {
        key: 'icon',
        label: 'icon',
        type: 'select',
        options: ICON_OPTIONS.filter(Boolean),
        defaultValue: 'sys-icon-heart',
      },
      {
        key: 'variant',
        label: 'variant',
        type: 'select',
        options: ['standard', 'filled', 'tonal', 'outlined'],
        defaultValue: 'tonal',
      },
      {key: 'size', label: 'size', type: 'select', options: SIZE_OPTIONS, defaultValue: 'medium'},
      {
        key: 'width',
        label: 'width',
        type: 'select',
        options: ['narrow', 'default', 'wide'],
        defaultValue: 'default',
      },
      {
        key: 'selected',
        label: 'selected',
        type: 'select',
        options: ['', 'false', 'true'],
        defaultValue: 'true',
      },
      {key: 'disabled', label: 'disabled', type: 'boolean', defaultValue: false},
      {key: 'tooltip', label: 'tooltip', type: 'text', defaultValue: 'Toggle favorite'},
      {key: 'action', label: 'action', type: 'boolean', defaultValue: true},
      {key: 'color', label: 'color', type: 'select', options: COLOR_OPTIONS, defaultValue: ''},
      {
        key: 'containerShape',
        label: 'containerShape',
        type: 'select',
        options: SHAPE_OPTIONS,
        defaultValue: '',
      },
      ...layoutWeightVisibleControls(),
    ],
    buildMessages: v => {
      const selectedOpt = optionalString(v['selected']);
      const isToggle = selectedOpt !== undefined;
      return wrapSingle(
        {
          component: 'IconButton',
          icon: v['icon'],
          variant: v['variant'],
          size: v['size'],
          width: v['width'],
          ...(isToggle ? {selected: {'@path': '/liked'}} : {}),
          disabled: v['disabled'],
          ...(optionalString(v['tooltip']) ? {tooltip: v['tooltip']} : {}),
          ...(v['action']
            ? {
                action: {
                  event: {
                    name: 'favorite_toggled',
                    ...(isToggle ? {context: {selected: {'@path': '/liked'}}} : {}),
                  },
                },
              }
            : {}),
          ...(optionalString(v['color']) ? {color: v['color']} : {}),
          ...(optionalString(v['containerShape']) ? {containerShape: v['containerShape']} : {}),
          ...commonProps(v),
        },
        isToggle ? {liked: selectedOpt === 'true'} : {},
      );
    },
  },
  {
    id: 'comp-segmented-button',
    title: 'SegmentedButton',
    category: 'Actions',
    description: 'Single- or multi-select segmented option bar.',
    controls: [
      {key: 'multiSelect', label: 'multiSelect', type: 'boolean', defaultValue: false},
      {key: 'selectedValues', label: 'selectedValues (csv)', type: 'text', defaultValue: 'grid'},
      {key: 'disabled', label: 'disabled', type: 'boolean', defaultValue: false},
      {key: 'action', label: 'action', type: 'boolean', defaultValue: true},
      {
        key: 'selectionColor',
        label: 'selectionColor',
        type: 'select',
        options: COLOR_OPTIONS,
        defaultValue: '',
      },
      ...layoutWeightVisibleControls(),
    ],
    buildMessages: v =>
      wrapSingle(
        {
          component: 'SegmentedButton',
          multiSelect: v['multiSelect'],
          disabled: v['disabled'],
          ...(optionalString(v['selectionColor']) ? {selectionColor: v['selectionColor']} : {}),
          selectedValues: {'@path': '/viewMode'},
          options: [
            {value: 'list', labelText: 'List', icon: 'sys-icon-list'},
            {value: 'grid', labelText: 'Grid', icon: 'sys-icon-grid'},
            {value: 'chart', labelText: 'Analytics', icon: 'sys-icon-trending-up'},
          ],
          ...(v['action']
            ? {
                action: {
                  event: {
                    name: 'view_changed',
                    context: {selectedValues: {'@path': '/viewMode'}},
                  },
                },
              }
            : {}),
          ...commonProps(v),
        },
        {viewMode: parseStringList(v['selectedValues'])},
      ),
  },
  // Inputs (10)
  {
    id: 'comp-checkbox',
    title: 'Checkbox',
    category: 'Inputs',
    description: 'Binary or indeterminate checkable input.',
    controls: [
      {key: 'label', label: 'label', type: 'text', defaultValue: 'Send weekly digest email'},
      {key: 'checked', label: 'checked', type: 'boolean', defaultValue: true},
      {key: 'indeterminate', label: 'indeterminate', type: 'boolean', defaultValue: false},
      {key: 'disabled', label: 'disabled', type: 'boolean', defaultValue: false},
      {key: 'action', label: 'action', type: 'boolean', defaultValue: true},
      {
        key: 'selectionColor',
        label: 'selectionColor',
        type: 'select',
        options: COLOR_OPTIONS,
        defaultValue: '',
      },
      ...layoutWeightVisibleControls(),
    ],
    buildMessages: v =>
      wrapSingle(
        {
          component: 'Checkbox',
          label: optionalString(v['label']) ?? 'Checkbox',
          checked: {'@path': '/checked'},
          indeterminate: {'@path': '/indeterminate'},
          disabled: v['disabled'],
          ...(v['action']
            ? {
                action: {
                  event: {
                    name: 'checkbox_changed',
                    context: {checked: {'@path': '/checked'}},
                  },
                },
              }
            : {}),
          ...(optionalString(v['selectionColor']) ? {selectionColor: v['selectionColor']} : {}),
          ...commonProps(v),
        },
        {checked: v['checked'] === true, indeterminate: v['indeterminate'] === true},
      ),
  },
  {
    id: 'comp-chips',
    title: 'Chips',
    category: 'Inputs',
    description: 'Filter, input, assist, and suggestion chip sets.',
    controls: [
      {
        key: 'variant',
        label: 'variant',
        type: 'select',
        options: ['filter-single', 'filter-multiple', 'input', 'assist', 'suggestion'],
        defaultValue: 'filter-single',
      },
      {key: 'value', label: 'value (filter-single)', type: 'text', defaultValue: 'open'},
      {
        key: 'selectionColor',
        label: 'selectionColor',
        type: 'select',
        options: COLOR_OPTIONS,
        defaultValue: '',
      },
      {
        key: 'containerShape',
        label: 'containerShape',
        type: 'select',
        options: SHAPE_OPTIONS,
        defaultValue: '',
      },
      ...layoutWeightVisibleControls(),
    ],
    buildMessages: v => {
      const variant = String(v['variant'] ?? 'filter-single');
      const optionsByVariant: Record<string, unknown[]> = {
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
        'input': [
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
        'assist': [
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
        'suggestion': [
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

      return wrapSingle(
        {
          component: 'Chips',
          variant,
          value: {'@path': '/selectedChip'},
          ...(optionalString(v['selectionColor']) ? {selectionColor: v['selectionColor']} : {}),
          ...(optionalString(v['containerShape']) ? {containerShape: v['containerShape']} : {}),
          ...commonProps(v),
          options: optionsByVariant[variant] ?? optionsByVariant['filter-single'],
        },
        {
          selectedChip: String(v['value'] ?? 'open'),
          ...(variant === 'filter-multiple'
            ? {filters: {ts: true, react: true, angular: false, lit: false}}
            : {}),
        },
      );
    },
  },
  {
    id: 'comp-datepicker',
    title: 'Datepicker',
    category: 'Inputs',
    description: 'Date and date-range picker or formatted text input.',
    controls: [
      {
        key: 'variant',
        label: 'variant',
        type: 'select',
        options: ['picker', 'input', 'range-picker', 'range-input'],
        defaultValue: 'range-picker',
      },
      {key: 'label', label: 'label', type: 'text', defaultValue: 'Travel Window'},
      {key: 'value', label: 'value (YYYY-MM-DD)', type: 'text', defaultValue: '2026-12-15'},
      {key: 'endDate', label: 'endDate (YYYY-MM-DD)', type: 'text', defaultValue: '2026-12-22'},
      {key: 'placeholder', label: 'placeholder', type: 'text', defaultValue: 'Select date'},
      {key: 'minDate', label: 'minDate', type: 'text', defaultValue: ''},
      {key: 'maxDate', label: 'maxDate', type: 'text', defaultValue: ''},
      {key: 'disabled', label: 'disabled', type: 'boolean', defaultValue: false},
      {key: 'action', label: 'action', type: 'boolean', defaultValue: false},
      {
        key: 'selectionColor',
        label: 'selectionColor',
        type: 'select',
        options: COLOR_OPTIONS,
        defaultValue: '',
      },
      ...layoutWeightVisibleControls(),
    ],
    buildMessages: v =>
      wrapSingle(
        {
          component: 'Datepicker',
          variant: v['variant'],
          ...(optionalString(v['label']) ? {label: v['label']} : {}),
          value: {'@path': '/start'},
          endDate: {'@path': '/end'},
          ...(optionalString(v['placeholder']) ? {placeholder: v['placeholder']} : {}),
          ...(optionalString(v['minDate']) ? {minDate: v['minDate']} : {}),
          ...(optionalString(v['maxDate']) ? {maxDate: v['maxDate']} : {}),
          disabled: v['disabled'],
          ...(v['action']
            ? {
                action: {
                  event: {
                    name: 'date_changed',
                    context: {
                      value: {'@path': '/start'},
                      ...(String(v['variant']).startsWith('range-')
                        ? {endDate: {'@path': '/end'}}
                        : {}),
                    },
                  },
                },
              }
            : {}),
          ...(optionalString(v['selectionColor']) ? {selectionColor: v['selectionColor']} : {}),
          ...commonProps(v),
        },
        {start: String(v['value'] ?? ''), end: String(v['endDate'] ?? '')},
      ),
  },
  {
    id: 'comp-option-selector',
    title: 'OptionSelector',
    category: 'Inputs',
    description: 'Dropdown single-select or multi-select listbox.',
    controls: [
      {key: 'label', label: 'label', type: 'text', defaultValue: 'Target SDK'},
      {key: 'multiSelect', label: 'multiSelect', type: 'boolean', defaultValue: false},
      {key: 'selectedValues', label: 'selectedValues (csv)', type: 'text', defaultValue: 'ts'},
      {key: 'placeholder', label: 'placeholder', type: 'text', defaultValue: 'Choose SDK(s)'},
      {key: 'disabled', label: 'disabled', type: 'boolean', defaultValue: false},
      {key: 'action', label: 'action', type: 'boolean', defaultValue: false},
      {
        key: 'selectionColor',
        label: 'selectionColor',
        type: 'select',
        options: COLOR_OPTIONS,
        defaultValue: '',
      },
      ...layoutWeightVisibleControls(),
    ],
    buildMessages: v =>
      wrapSingle(
        {
          component: 'OptionSelector',
          ...(optionalString(v['label']) ? {label: v['label']} : {}),
          multiSelect: v['multiSelect'],
          selectedValues: {'@path': '/sdks'},
          ...(optionalString(v['placeholder']) ? {placeholder: v['placeholder']} : {}),
          disabled: v['disabled'],
          ...(v['action']
            ? {
                action: {
                  event: {
                    name: 'option_selected',
                    context: {selectedValues: {'@path': '/sdks'}},
                  },
                },
              }
            : {}),
          ...(optionalString(v['selectionColor']) ? {selectionColor: v['selectionColor']} : {}),
          ...commonProps(v),
          options: [
            {label: 'TypeScript', value: 'ts'},
            {label: 'React', value: 'react'},
            {label: 'Angular', value: 'angular'},
            {label: 'Lit', value: 'lit'},
          ],
        },
        {sdks: parseStringList(v['selectedValues'])},
      ),
  },
  {
    id: 'comp-radio-button',
    title: 'RadioButton',
    category: 'Inputs',
    description: 'Vertical radio group for mutually exclusive options.',
    controls: [
      {key: 'label', label: 'label', type: 'text', defaultValue: 'Notification Frequency'},
      {
        key: 'value',
        label: 'value',
        type: 'select',
        options: ['instant', 'daily', 'muted'],
        defaultValue: 'daily',
      },
      {key: 'disabled', label: 'disabled', type: 'boolean', defaultValue: false},
      {key: 'action', label: 'action', type: 'boolean', defaultValue: false},
      {
        key: 'selectionColor',
        label: 'selectionColor',
        type: 'select',
        options: COLOR_OPTIONS,
        defaultValue: '',
      },
      ...layoutWeightVisibleControls(),
    ],
    buildMessages: v =>
      wrapSingle(
        {
          component: 'RadioButton',
          ...(optionalString(v['label']) ? {label: v['label']} : {}),
          value: {'@path': '/freq'},
          disabled: v['disabled'],
          ...(v['action']
            ? {
                action: {
                  event: {
                    name: 'radio_changed',
                    context: {value: {'@path': '/freq'}},
                  },
                },
              }
            : {}),
          ...(optionalString(v['selectionColor']) ? {selectionColor: v['selectionColor']} : {}),
          ...commonProps(v),
          options: [
            {label: 'Instant', value: 'instant'},
            {label: 'Daily summary', value: 'daily'},
            {label: 'Muted', value: 'muted'},
          ],
        },
        {freq: String(v['value'] ?? 'daily')},
      ),
  },
  {
    id: 'comp-search',
    title: 'Search',
    category: 'Inputs',
    description: 'Search input bar with leading/trailing icons and Enter submission.',
    controls: [
      {key: 'inputText', label: 'inputText', type: 'text', defaultValue: ''},
      {
        key: 'supportingText',
        label: 'supportingText',
        type: 'text',
        defaultValue: 'Search catalog components...',
      },
      {
        key: 'leadingIcon',
        label: 'leadingIcon',
        type: 'select',
        options: ICON_OPTIONS,
        defaultValue: 'sys-icon-search',
      },
      {
        key: 'trailingIcon',
        label: 'trailingIcon',
        type: 'select',
        options: ICON_OPTIONS,
        defaultValue: 'sys-icon-close',
      },
      {key: 'action', label: 'action', type: 'boolean', defaultValue: true},
      {
        key: 'containerColor',
        label: 'containerColor',
        type: 'select',
        options: COLOR_OPTIONS,
        defaultValue: '',
      },
      {
        key: 'containerShape',
        label: 'containerShape',
        type: 'select',
        options: SHAPE_OPTIONS,
        defaultValue: 'sys-shape-full',
      },
      ...layoutWeightVisibleControls(),
    ],
    buildMessages: v =>
      wrapSingle(
        {
          component: 'Search',
          inputText: {'@path': '/query'},
          ...(optionalString(v['supportingText']) ? {supportingText: v['supportingText']} : {}),
          ...(optionalString(v['leadingIcon']) ? {leadingIcon: v['leadingIcon']} : {}),
          ...(optionalString(v['trailingIcon']) ? {trailingIcon: v['trailingIcon']} : {}),
          ...(v['action']
            ? {action: {event: {name: 'search_submitted', context: {query: {'@path': '/query'}}}}}
            : {}),
          ...(optionalString(v['containerColor']) ? {containerColor: v['containerColor']} : {}),
          ...(optionalString(v['containerShape']) ? {containerShape: v['containerShape']} : {}),
          ...commonProps(v),
        },
        {query: String(v['inputText'] ?? '')},
      ),
  },
  {
    id: 'comp-slider',
    title: 'Slider',
    category: 'Inputs',
    description: 'Continuous, discrete, centered, and two-thumb range sliders.',
    controls: [
      {
        key: 'variant',
        label: 'variant',
        type: 'select',
        options: ['standard', 'centered', 'range', 'discrete'],
        defaultValue: 'standard',
      },
      {
        key: 'orientation',
        label: 'orientation',
        type: 'select',
        options: ['horizontal', 'vertical'],
        defaultValue: 'horizontal',
      },
      {
        key: 'size',
        label: 'size',
        type: 'select',
        options: SIZE_OPTIONS,
        defaultValue: 'extra-small',
      },
      {key: 'value', label: 'value', type: 'number', defaultValue: 35, step: 1},
      {key: 'endValue', label: 'endValue', type: 'number', defaultValue: 80, step: 1},
      {key: 'min', label: 'min', type: 'number', defaultValue: 0, step: 1},
      {key: 'max', label: 'max', type: 'number', defaultValue: 100, step: 1},
      {key: 'step', label: 'step', type: 'number', defaultValue: 5, min: 1, step: 1},
      {
        key: 'leadingIcon',
        label: 'leadingIcon',
        type: 'select',
        options: ICON_OPTIONS,
        defaultValue: 'sys-icon-sliders',
      },
      {
        key: 'trailingIcon',
        label: 'trailingIcon',
        type: 'select',
        options: ICON_OPTIONS,
        defaultValue: '',
      },
      {key: 'leadingText', label: 'leadingText', type: 'text', defaultValue: ''},
      {key: 'trailingText', label: 'trailingText', type: 'text', defaultValue: '100%'},
      {key: 'disabled', label: 'disabled', type: 'boolean', defaultValue: false},
      {key: 'action', label: 'action', type: 'boolean', defaultValue: false},
      {
        key: 'activeTrackColor',
        label: 'activeTrackColor',
        type: 'select',
        options: COLOR_OPTIONS,
        defaultValue: '',
      },
      ...layoutWeightVisibleControls(),
    ],
    buildMessages: v =>
      wrapSingle(
        {
          component: 'Slider',
          variant: v['variant'],
          orientation: v['orientation'],
          size: v['size'],
          value: {'@path': '/val'},
          endValue: {'@path': '/endVal'},
          ...(optionalNumber(v['min']) !== undefined ? {min: optionalNumber(v['min'])} : {}),
          ...(optionalNumber(v['max']) !== undefined ? {max: optionalNumber(v['max'])} : {}),
          ...(optionalNumber(v['step']) !== undefined ? {step: optionalNumber(v['step'])} : {}),
          ...(optionalString(v['leadingIcon']) ? {leadingIcon: v['leadingIcon']} : {}),
          ...(optionalString(v['trailingIcon']) ? {trailingIcon: v['trailingIcon']} : {}),
          ...(optionalString(v['leadingText']) ? {leadingText: v['leadingText']} : {}),
          ...(optionalString(v['trailingText']) ? {trailingText: v['trailingText']} : {}),
          disabled: v['disabled'],
          ...(v['action']
            ? {
                action: {
                  event: {
                    name: 'slider_changed',
                    context: {
                      value: {'@path': '/val'},
                      ...(v['variant'] === 'range' ? {endValue: {'@path': '/endVal'}} : {}),
                    },
                  },
                },
              }
            : {}),
          ...(optionalString(v['activeTrackColor'])
            ? {activeTrackColor: v['activeTrackColor']}
            : {}),
          ...commonProps(v),
        },
        {
          val: optionalNumber(v['value']) ?? 35,
          endVal: optionalNumber(v['endValue']) ?? 80,
        },
      ),
  },
  {
    id: 'comp-switch',
    title: 'Switch',
    category: 'Inputs',
    description: 'Immediate binary toggle switch.',
    controls: [
      {key: 'label', label: 'label', type: 'text', defaultValue: 'Enable automatic dark mode'},
      {key: 'checked', label: 'checked', type: 'boolean', defaultValue: true},
      {
        key: 'icon',
        label: 'icon',
        type: 'select',
        options: ICON_OPTIONS,
        defaultValue: 'sys-icon-moon',
      },
      {key: 'disabled', label: 'disabled', type: 'boolean', defaultValue: false},
      {key: 'action', label: 'action', type: 'boolean', defaultValue: false},
      {
        key: 'selectionColor',
        label: 'selectionColor',
        type: 'select',
        options: COLOR_OPTIONS,
        defaultValue: '',
      },
      ...layoutWeightVisibleControls(),
    ],
    buildMessages: v =>
      wrapSingle(
        {
          component: 'Switch',
          ...(optionalString(v['label']) ? {label: v['label']} : {}),
          checked: {'@path': '/enabled'},
          ...(optionalString(v['icon']) ? {icon: v['icon']} : {}),
          disabled: v['disabled'],
          ...(v['action']
            ? {
                action: {
                  event: {
                    name: 'switch_toggled',
                    context: {checked: {'@path': '/enabled'}},
                  },
                },
              }
            : {}),
          ...(optionalString(v['selectionColor']) ? {selectionColor: v['selectionColor']} : {}),
          ...commonProps(v),
        },
        {enabled: v['checked'] === true},
      ),
  },
  {
    id: 'comp-text-field',
    title: 'TextField',
    category: 'Inputs',
    description:
      'Outlined or filled single-line or multi-line input with affixes, icons, and validation.',
    controls: [
      {key: 'label', label: 'label', type: 'text', defaultValue: 'Project Slug'},
      {key: 'value', label: 'value', type: 'text', defaultValue: 'foundation-catalog'},
      {key: 'placeholder', label: 'placeholder', type: 'text', defaultValue: 'my-project'},
      {
        key: 'variant',
        label: 'variant',
        type: 'select',
        options: ['outlined', 'filled'],
        defaultValue: 'outlined',
      },
      {
        key: 'type',
        label: 'type',
        type: 'select',
        options: ['text', 'email', 'number', 'tel', 'url'],
        defaultValue: 'text',
      },
      {key: 'multiline', label: 'multiline', type: 'boolean', defaultValue: false},
      {
        key: 'rows',
        label: 'rows',
        type: 'number',
        defaultValue: '',
        min: 1,
        max: 20,
        step: 1,
        placeholder: 'default',
      },
      {
        key: 'showRequiredIndicator',
        label: 'showRequiredIndicator',
        type: 'boolean',
        defaultValue: true,
      },
      {
        key: 'leadingIcon',
        label: 'leadingIcon',
        type: 'select',
        options: ICON_OPTIONS,
        defaultValue: 'sys-icon-link',
      },
      {
        key: 'trailingIcon',
        label: 'trailingIcon',
        type: 'select',
        options: ICON_OPTIONS,
        defaultValue: '',
      },
      {key: 'prefixText', label: 'prefixText', type: 'text', defaultValue: 'a2ui/'},
      {key: 'suffixText', label: 'suffixText', type: 'text', defaultValue: ''},
      {
        key: 'maxLength',
        label: 'maxLength',
        type: 'number',
        defaultValue: '',
        min: 1,
        step: 1,
        placeholder: 'none',
      },
      {
        key: 'helperText',
        label: 'helperText',
        type: 'text',
        defaultValue: 'Lowercase letters and hyphens only.',
      },
      {key: 'errorText', label: 'errorText', type: 'text', defaultValue: ''},
      {
        key: 'validationRegexp',
        label: 'validationRegexp',
        type: 'text',
        defaultValue: '^[a-z0-9-]+$',
      },
      {key: 'disabled', label: 'disabled', type: 'boolean', defaultValue: false},
      {key: 'readOnly', label: 'readOnly', type: 'boolean', defaultValue: false},
      {key: 'action', label: 'action (Enter)', type: 'boolean', defaultValue: true},
      {
        key: 'focusColor',
        label: 'focusColor',
        type: 'select',
        options: COLOR_OPTIONS,
        defaultValue: '',
      },
      {
        key: 'containerShape',
        label: 'containerShape',
        type: 'select',
        options: SHAPE_OPTIONS,
        defaultValue: '',
      },
      ...layoutWeightVisibleControls(),
    ],
    buildMessages: v =>
      wrapSingle(
        {
          component: 'TextField',
          ...(optionalString(v['label']) ? {label: v['label']} : {}),
          showRequiredIndicator: v['showRequiredIndicator'],
          value: {'@path': '/slug'},
          ...(optionalString(v['placeholder']) ? {placeholder: v['placeholder']} : {}),
          variant: v['variant'],
          type: v['type'],
          multiline: v['multiline'],
          ...(optionalNumber(v['rows']) !== undefined ? {rows: optionalNumber(v['rows'])} : {}),
          ...(optionalString(v['leadingIcon']) ? {leadingIcon: v['leadingIcon']} : {}),
          ...(optionalString(v['trailingIcon']) ? {trailingIcon: v['trailingIcon']} : {}),
          ...(optionalString(v['prefixText']) ? {prefixText: v['prefixText']} : {}),
          ...(optionalString(v['suffixText']) ? {suffixText: v['suffixText']} : {}),
          ...(optionalNumber(v['maxLength']) !== undefined
            ? {maxLength: optionalNumber(v['maxLength'])}
            : {}),
          ...(optionalString(v['helperText']) ? {helperText: v['helperText']} : {}),
          ...(optionalString(v['errorText']) ? {errorText: v['errorText']} : {}),
          disabled: v['disabled'],
          readOnly: v['readOnly'],
          ...(v['action']
            ? {action: {event: {name: 'text_submitted', context: {slug: {'@path': '/slug'}}}}}
            : {}),
          ...(optionalString(v['validationRegexp'])
            ? {validationRegexp: v['validationRegexp']}
            : {}),
          ...(optionalString(v['focusColor']) ? {focusColor: v['focusColor']} : {}),
          ...(optionalString(v['containerShape']) ? {containerShape: v['containerShape']} : {}),
          ...commonProps(v),
        },
        {slug: String(v['value'] ?? '')},
      ),
  },
  {
    id: 'comp-timepicker',
    title: 'Timepicker',
    category: 'Inputs',
    description: 'Time selection control in dial or text input mode.',
    controls: [
      {key: 'label', label: 'label', type: 'text', defaultValue: 'Standup Time'},
      {key: 'value', label: 'value (HH:MM)', type: 'text', defaultValue: '09:30'},
      {key: 'placeholder', label: 'placeholder', type: 'text', defaultValue: 'Select time'},
      {
        key: 'variant',
        label: 'variant',
        type: 'select',
        options: ['dial', 'input'],
        defaultValue: 'dial',
      },
      {key: 'is24Hour', label: 'is24Hour', type: 'boolean', defaultValue: true},
      {key: 'disabled', label: 'disabled', type: 'boolean', defaultValue: false},
      {key: 'action', label: 'action', type: 'boolean', defaultValue: false},
      {
        key: 'selectionColor',
        label: 'selectionColor',
        type: 'select',
        options: COLOR_OPTIONS,
        defaultValue: '',
      },
      ...layoutWeightVisibleControls(),
    ],
    buildMessages: v =>
      wrapSingle(
        {
          component: 'Timepicker',
          ...(optionalString(v['label']) ? {label: v['label']} : {}),
          value: {'@path': '/time'},
          ...(optionalString(v['placeholder']) ? {placeholder: v['placeholder']} : {}),
          variant: v['variant'],
          is24Hour: v['is24Hour'],
          disabled: v['disabled'],
          ...(v['action']
            ? {
                action: {
                  event: {
                    name: 'time_changed',
                    context: {value: {'@path': '/time'}},
                  },
                },
              }
            : {}),
          ...(optionalString(v['selectionColor']) ? {selectionColor: v['selectionColor']} : {}),
          ...commonProps(v),
        },
        {time: String(v['value'] ?? '')},
      ),
  },
];

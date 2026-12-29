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

import {foundationStories, parseStringList} from '../catalog-helpers.js';

const SCHEDULE_MEETING_COMPONENTS: readonly unknown[] = [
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
    '@checks': [{condition: {'@call': 'required', args: {value: {'@path': '/meeting/title'}}}}],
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
    '@checks': [{condition: {'@call': 'required', args: {value: {'@path': '/meeting/date'}}}}],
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
];

const meta: Meta = {
  title: 'Flows/Schedule Meeting',
  tags: ['autodocs'],
  parameters: a2uiStoryParameters({
    docs: {
      description: {
        component:
          'Demonstrates side-by-side Datepicker and Timepicker in a responsive Row, structured /meeting data model, conditional visibility via Switch, and live schedule summary.',
      },
    },
  }),
  argTypes: {
    startTime: {
      if: {arg: 'allDay', truthy: false},
    },
    duration: {
      if: {arg: 'allDay', truthy: false},
      control: {
        type: 'inline-radio',
        labels: {'15m': '15 min', '30m': '30 min', '45m': '45 min', '60m': '1 hour'},
      },
      options: ['15m', '30m', '45m', '60m'],
    },
    timezone: {
      if: {arg: 'allDay', truthy: false},
      control: {
        type: 'select',
        labels: {
          'America/Los_Angeles': 'Pacific (PT)',
          'America/New_York': 'Eastern (ET)',
          UTC: 'UTC',
          'Europe/Berlin': 'Central Europe (CET)',
        },
      },
      options: ['America/Los_Angeles', 'America/New_York', 'UTC', 'Europe/Berlin'],
    },
  },
  args: {
    title: 'Design Review',
    date: '2026-12-18',
    startTime: '10:00',
    duration: '30m',
    timezone: 'America/Los_Angeles',
    allDay: false,
  },
  render: renderA2uiSurface({
    syncDataToArgs: {
      title: '/meeting/title',
      date: '/meeting/date',
      startTime: '/meeting/startTime',
      duration: '/meeting/duration',
      allDay: '/meeting/allDay',
    },
    buildMessages: args => {
      const timezone = parseStringList(args['timezone']);
      return foundationStories.wrapSurface('flow-schedule-meeting', SCHEDULE_MEETING_COMPONENTS, {
        meeting: {
          title: typeof args['title'] === 'string' ? args['title'] : 'Design Review',
          date: typeof args['date'] === 'string' ? args['date'] : '2026-12-18',
          startTime: typeof args['startTime'] === 'string' ? args['startTime'] : '10:00',
          duration: typeof args['duration'] === 'string' ? args['duration'] : '30m',
          timezone: timezone.length > 0 ? timezone : ['America/Los_Angeles'],
          allDay: typeof args['allDay'] === 'boolean' ? args['allDay'] : false,
        },
      });
    },
  }),
};

export default meta;

export const Default: StoryObj = {
  parameters: foundationStories.storyDocs(
    'Timed meeting displaying the start time picker, timezone selector, duration chips, and timed schedule summary.',
  ),
  play: async ({canvasElement}) => {
    const a2ui = await waitForA2uiSurface(canvasElement);
    const timepickerEl = a2ui.query<HTMLElement>('a2ui-foundation-timepicker');
    const tzEl = a2ui.query<HTMLElement>('a2ui-foundation-option-selector');
    const allDaySwitch = a2ui.query<HTMLInputElement>('a2ui-foundation-switch input');
    await expect(timepickerEl).toBeTruthy();
    await expect(tzEl).toBeTruthy();
    await expect(allDaySwitch).toBeTruthy();
    await expect(timepickerEl?.hidden).toBe(false);
    await expect(tzEl?.hidden).toBe(false);

    await userEvent.click(allDaySwitch!);
    await a2ui.waitForData<{meeting?: {allDay?: boolean}}>(d => d.meeting?.allDay === true);
    await expect(timepickerEl?.hidden).toBe(true);
    await expect(tzEl?.hidden).toBe(true);
    await expect(a2ui.host.textContent).toContain('(All day)');

    // Toggle back to timed mode before submitting so the preview stays in its initial state.
    await userEvent.click(allDaySwitch!);
    await a2ui.waitForData<{meeting?: {allDay?: boolean}}>(d => d.meeting?.allDay === false);
    await expect(timepickerEl?.hidden).toBe(false);
    await expect(tzEl?.hidden).toBe(false);

    const submitBtn = a2ui
      .queryAll<HTMLButtonElement>('a2ui-foundation-button button')
      .find(btn => btn.textContent?.includes('Schedule Meeting'));
    await expect(submitBtn).toBeTruthy();
    await userEvent.click(submitBtn!);

    const action = await a2ui.waitForAction('schedule_meeting');
    await expect(action.payload).toMatchObject({
      title: 'Design Review',
      date: '2026-12-18',
      startTime: '10:00',
      duration: '30m',
      allDay: false,
    });
  },
};

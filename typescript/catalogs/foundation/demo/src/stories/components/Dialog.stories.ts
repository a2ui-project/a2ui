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
import type {ProcessableMessage} from '@a2ui/web_core';
import type {Meta, StoryObj} from '@storybook/web-components-vite';
import {expect, userEvent} from 'storybook/test';

import {foundationStories} from '../catalog-helpers.js';

const meta: Meta = {
  title: 'Surfaces & Overlays/Dialog',
  tags: ['autodocs'],
  ...foundationStories.componentMeta({
    component: 'Dialog',
    extraArgTypes: {
      destructive: {
        control: {type: 'boolean'},
        description:
          'Uses destructive confirmation copy, danger styling, and dispatches delete_workspace.',
      },
    },
    args: {
      variant: 'basic',
      title: 'Confirm Deployment',
      supportingText: 'This will promote build #4728 to production.',
      icon: 'sys-icon-warning',
      open: false,
      destructive: false,
      containerColor: '',
      containerShape: '',
      visible: true,
    },
    build: args => {
      const isDestructive = args['destructive'] === true;
      const triggerLabel =
        args['variant'] === 'full-screen'
          ? 'Open Full-Screen Dialog'
          : isDestructive
            ? 'Delete Workspace'
            : 'Open Dialog';

      return {
        props: {
          open: {'@path': '/dialogOpen'},
          trigger: 'open_dialog_btn',
          children: ['dlg_body'],
          actions: ['dlg_cancel', 'dlg_confirm'],
        },
        extraComponents: [
          {
            id: 'open_dialog_btn',
            component: 'Button',
            labelText: triggerLabel,
            variant: isDestructive ? 'outlined' : 'filled',
            ...(isDestructive ? {color: 'sys-color-danger', leadingIcon: 'sys-icon-delete'} : {}),
          },
          {
            id: 'dlg_body',
            component: 'Text',
            text: isDestructive
              ? 'This action cannot be undone and will remove all saved project files.'
              : 'Review release checklist before proceeding.',
          },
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
            labelText: isDestructive ? 'Delete' : 'Deploy',
            variant: 'filled',
            ...(isDestructive ? {color: 'sys-color-danger'} : {}),
            action: {
              event: isDestructive
                ? {name: 'delete_workspace', context: {workspace: 'staging'}}
                : {name: 'confirm_deployment', context: {build: 4728}},
            },
          },
        ],
        data: {dialogOpen: args['open'] === true},
      };
    },
    onAction: (payload, {processor, surface}) => {
      if (payload.name === 'confirm_deployment' || payload.name === 'delete_workspace') {
        processor.processMessages([
          {
            version: '1.0',
            updateDataModel: {surfaceId: surface.id, path: '/dialogOpen', value: false},
          },
        ] as ProcessableMessage[]);
      }
    },
  }),
};

export default meta;

export const Default: StoryObj = {
  parameters: foundationStories.storyDocs(
    'Basic confirmation dialog that starts closed (`open: false`), opens via its trigger button, and closes on Cancel or Deploy.',
  ),
  play: async ({canvasElement}) => {
    const a2ui = await waitForA2uiSurface(canvasElement);
    const dialog = a2ui.query<HTMLDialogElement>('a2ui-foundation-dialog dialog');
    await expect(dialog).toBeTruthy();
    await expect(dialog?.hasAttribute('open')).toBe(false);

    const trigger = a2ui
      .queryAll<HTMLButtonElement>('a2ui-foundation-button button')
      .find(btn => btn.textContent?.includes('Open Dialog'));
    await expect(trigger).toBeTruthy();
    await userEvent.click(trigger!);
    await a2ui.waitForData<{dialogOpen?: boolean}>(d => d.dialogOpen === true);
    await expect(dialog?.hasAttribute('open')).toBe(true);

    const cancelBtn = a2ui
      .queryAll<HTMLButtonElement>('.a2ui-f-dialog-footer a2ui-foundation-button button')
      .find(btn => btn.textContent?.includes('Cancel'));
    await expect(cancelBtn).toBeTruthy();
    await userEvent.click(cancelBtn!);
    await a2ui.waitForData<{dialogOpen?: boolean}>(d => d.dialogOpen === false);
    await expect(dialog?.hasAttribute('open')).toBe(false);

    await userEvent.click(trigger!);
    await a2ui.waitForData<{dialogOpen?: boolean}>(d => d.dialogOpen === true);
    await expect(dialog?.hasAttribute('open')).toBe(true);

    const deployBtn = a2ui
      .queryAll<HTMLButtonElement>('.a2ui-f-dialog-footer a2ui-foundation-button button')
      .find(btn => btn.textContent?.includes('Deploy'));
    await expect(deployBtn).toBeTruthy();
    await userEvent.click(deployBtn!);

    const action = await a2ui.waitForAction('confirm_deployment');
    await expect(action.payload).toMatchObject({build: 4728});
    await a2ui.waitForData<{dialogOpen?: boolean}>(d => d.dialogOpen === false);
    await expect(dialog?.hasAttribute('open')).toBe(false);
  },
};

export const DestructiveConfirmation: StoryObj = {
  parameters: foundationStories.storyDocs(
    'Destructive confirmation dialog starting closed that opens via its trigger button, dispatches `delete_workspace`, and closes.',
  ),
  args: {
    title: 'Delete Workspace',
    supportingText: 'Permanently delete the staging workspace and all drafts.',
    icon: 'sys-icon-delete',
    destructive: true,
  },
  play: async ({canvasElement}) => {
    const a2ui = await waitForA2uiSurface(canvasElement);
    const dialog = a2ui.query<HTMLDialogElement>('a2ui-foundation-dialog dialog');
    await expect(dialog).toBeTruthy();
    await expect(dialog?.hasAttribute('open')).toBe(false);

    const trigger = a2ui.query<HTMLButtonElement>(
      '.a2ui-f-dialog-trigger a2ui-foundation-button button',
    );
    await expect(trigger).toBeTruthy();
    await userEvent.click(trigger!);
    await a2ui.waitForData<{dialogOpen?: boolean}>(d => d.dialogOpen === true);
    await expect(dialog?.hasAttribute('open')).toBe(true);

    const deleteBtn = a2ui
      .queryAll<HTMLButtonElement>('.a2ui-f-dialog-footer a2ui-foundation-button button')
      .find(btn => btn.textContent?.includes('Delete'));
    await expect(deleteBtn).toBeTruthy();
    await userEvent.click(deleteBtn!);

    const action = await a2ui.waitForAction('delete_workspace');
    await expect(action.payload).toMatchObject({workspace: 'staging'});
    await a2ui.waitForData<{dialogOpen?: boolean}>(d => d.dialogOpen === false);
    await expect(dialog?.hasAttribute('open')).toBe(false);
  },
};

export const FullScreen: StoryObj = {
  parameters: foundationStories.storyDocs(
    "Full-screen dialog variant (`variant: 'full-screen'`) starting closed and opening via its trigger button for expansive review content.",
  ),
  args: {
    variant: 'full-screen',
    title: 'Edit Release Notes',
    supportingText: 'Full-screen dialog layout for detailed review.',
    icon: 'sys-icon-info',
  },
  play: async ({canvasElement}) => {
    const a2ui = await waitForA2uiSurface(canvasElement);
    const dialog = a2ui.query<HTMLDialogElement>('a2ui-foundation-dialog dialog');
    await expect(dialog).toBeTruthy();
    await expect(dialog?.hasAttribute('open')).toBe(false);
  },
};

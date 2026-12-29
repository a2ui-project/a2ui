/*
 * Copyright 2024 Google LLC
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     https://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import {FOUNDATION_V1_CATALOG_ID, foundationV1Catalog} from '@a2ui/catalog-foundation';
import {type ActionPayload, MessageProcessor} from '@a2ui/web_core';
import {act, render, waitFor} from '@testing-library/react';
import {describe, expect, it} from 'vitest';

import {A2uiSurface} from '../src/index';

describe('A2uiSurface + @a2ui/catalog-foundation (v1)', () => {
  it('mounts Foundation native Web Components, supports two-way bindings, and dispatches actions', async () => {
    const processor = new MessageProcessor([foundationV1Catalog]);
    try {
      processor.processMessages([
        {
          version: '1.0',
          createSurface: {
            surfaceId: 'react-foundation',
            catalogId: FOUNDATION_V1_CATALOG_ID,
          },
        },
        {
          version: '1.0',
          updateDataModel: {
            surfaceId: 'react-foundation',
            path: '/form',
            value: {
              title: 'Foundation in React',
              name: 'Grace',
              accepted: false,
            },
          },
        },
        {
          version: '1.0',
          updateComponents: {
            surfaceId: 'react-foundation',
            components: [
              {
                id: 'root',
                component: 'Column',
                spacing: 'medium',
                children: ['card1'],
              },
              {
                id: 'card1',
                component: 'Card',
                title: {'@path': '/form/title'},
                children: ['heading', 'name_input', 'agree_box', 'submit_btn'],
              },
              {
                id: 'heading',
                component: 'Text',
                text: {'@path': '/form/title'},
                textStyle: 'sys-typescale-title',
              },
              {
                id: 'name_input',
                component: 'TextField',
                label: 'Name',
                value: {'@path': '/form/name'},
              },
              {
                id: 'agree_box',
                component: 'Checkbox',
                label: 'Accept',
                checked: {'@path': '/form/accepted'},
              },
              {
                id: 'submit_btn',
                component: 'Button',
                labelText: 'Submit',
                action: {event: {name: 'submit_form', context: {name: {'@path': '/form/name'}}}},
              },
            ],
          },
        },
      ]);

      const surface = processor.model.getSurface('react-foundation')!;
      expect(surface).toBeDefined();

      const actions: ActionPayload[] = [];
      surface.onAction.subscribe(action => {
        actions.push(action);
      });

      const {container} = render(<A2uiSurface surface={surface} />);

      await waitFor(() => {
        expect(container.querySelector('a2ui-foundation-column')).toBeTruthy();
        expect(container.querySelector('a2ui-foundation-card')).toBeTruthy();
        expect(container.querySelector('a2ui-foundation-text')?.textContent).toContain(
          'Foundation in React',
        );
      });

      const inputEl = container.querySelector(
        'a2ui-foundation-text-field input',
      ) as HTMLInputElement;
      const checkboxEl = container.querySelector(
        'a2ui-foundation-checkbox input[type="checkbox"]',
      ) as HTMLInputElement;
      const submitBtn = container.querySelector(
        'a2ui-foundation-button button',
      ) as HTMLButtonElement;

      expect(inputEl.value).toBe('Grace');
      expect(checkboxEl.checked).toBe(false);

      await act(async () => {
        inputEl.value = 'Alan Turing';
        inputEl.dispatchEvent(new Event('input', {bubbles: true}));
        checkboxEl.checked = true;
        checkboxEl.dispatchEvent(new Event('change', {bubbles: true}));
        submitBtn.click();
        await new Promise(resolve => setTimeout(resolve, 20));
      });

      expect(surface.dataModel.get('/form/name')).toBe('Alan Turing');
      expect(surface.dataModel.get('/form/accepted')).toBe(true);
      expect(actions[0]?.name).toBe('submit_form');
      expect(actions[0]?.context).toEqual({name: 'Alan Turing'});

      await act(async () => {
        processor.processMessages([
          {
            version: '1.0',
            updateDataModel: {
              surfaceId: 'react-foundation',
              path: '/form/title',
              value: 'Updated via React',
            },
          },
        ]);
        await new Promise(resolve => setTimeout(resolve, 20));
      });

      await waitFor(() => {
        expect(container.querySelector('a2ui-foundation-text')?.textContent).toContain(
          'Updated via React',
        );
      });
    } finally {
      processor.dispose();
    }
  });
});

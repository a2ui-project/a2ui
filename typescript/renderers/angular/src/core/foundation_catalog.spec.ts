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

import { FOUNDATION_V1_CATALOG_ID, foundationV1Catalog } from '@a2ui/catalog-foundation';
import type { ActionPayload } from '@a2ui/web_core';
import { Component, inject } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';

import { A2UI_RENDERER_CONFIG, A2uiRendererService } from './a2ui-renderer.service';
import { SurfaceComponent } from './surface.component';

function flush(fixture: ComponentFixture<unknown>): void {
  TestBed.tick();
  fixture.detectChanges();
}

const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 20));

describe('Angular SurfaceComponent + @a2ui/catalog-foundation (v1)', () => {
  it('mounts Foundation native Web Components, supports two-way bindings, and dispatches actions', async () => {
    const actions: ActionPayload[] = [];

    @Component({
      selector: 'test-foundation-host',
      imports: [SurfaceComponent],
      providers: [
        {
          provide: A2UI_RENDERER_CONFIG,
          useValue: {
            catalogs: [foundationV1Catalog],
            actionHandler: (action: ActionPayload) => {
              actions.push(action);
            },
          },
        },
        A2uiRendererService,
      ],
      template: '<a2ui-v09-surface surfaceId="ng-foundation" />',
    })
    class TestFoundationHostComponent {
      readonly renderer = inject(A2uiRendererService);
    }

    TestBed.configureTestingModule({ imports: [TestFoundationHostComponent] });

    const fixture = TestBed.createComponent(TestFoundationHostComponent);
    document.body.appendChild(fixture.nativeElement);
    try {
      const { renderer } = fixture.componentInstance;
      renderer.processMessages([
        {
          version: '1.0',
          createSurface: {
            surfaceId: 'ng-foundation',
            catalogId: FOUNDATION_V1_CATALOG_ID,
          },
        },
        {
          version: '1.0',
          updateDataModel: {
            surfaceId: 'ng-foundation',
            path: '/form',
            value: {
              title: 'Foundation in Angular',
              name: 'Ada',
              accepted: false,
            },
          },
        },
        {
          version: '1.0',
          updateComponents: {
            surfaceId: 'ng-foundation',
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
                title: { '@path': '/form/title' },
                children: ['heading', 'name_input', 'agree_box', 'submit_btn'],
              },
              {
                id: 'heading',
                component: 'Text',
                text: { '@path': '/form/title' },
                textStyle: 'sys-typescale-title',
              },
              {
                id: 'name_input',
                component: 'TextField',
                label: 'Name',
                value: { '@path': '/form/name' },
              },
              {
                id: 'agree_box',
                component: 'Checkbox',
                label: 'Accept',
                checked: { '@path': '/form/accepted' },
              },
              {
                id: 'submit_btn',
                component: 'Button',
                labelText: 'Submit',
                action: {
                  event: { name: 'submit_form', context: { name: { '@path': '/form/name' } } },
                },
              },
            ],
          },
        },
      ]);

      flush(fixture);
      await settle();
      flush(fixture);

      const hostEl = fixture.nativeElement as HTMLElement;
      const columnEl = hostEl.querySelector('a2ui-foundation-column') as HTMLElement & {
        node?: unknown;
      };
      expect(columnEl).toBeTruthy();
      expect(columnEl.node).toBeDefined();
      expect(hostEl.querySelector('a2ui-foundation-card')).toBeTruthy();
      expect(hostEl.querySelector('a2ui-foundation-text')?.textContent).toContain(
        'Foundation in Angular',
      );

      const inputEl = hostEl.querySelector('a2ui-foundation-text-field input') as HTMLInputElement;
      const checkboxEl = hostEl.querySelector(
        'a2ui-foundation-checkbox input[type="checkbox"]',
      ) as HTMLInputElement;
      const submitBtn = hostEl.querySelector('a2ui-foundation-button button') as HTMLButtonElement;

      expect(inputEl.value).toBe('Ada');
      expect(checkboxEl.checked).toBe(false);

      inputEl.value = 'Grace Hopper';
      inputEl.dispatchEvent(new Event('input', { bubbles: true }));
      checkboxEl.checked = true;
      checkboxEl.dispatchEvent(new Event('change', { bubbles: true }));
      submitBtn.click();
      await settle();
      flush(fixture);

      const surface = renderer.surfaceGroup.getSurface('ng-foundation')!;
      expect(surface.dataModel.get('/form/name')).toBe('Grace Hopper');
      expect(surface.dataModel.get('/form/accepted')).toBe(true);
      expect(actions[0]?.name).toBe('submit_form');
      expect(actions[0]?.context).toEqual({ name: 'Grace Hopper' });

      renderer.processMessages([
        {
          version: '1.0',
          updateDataModel: {
            surfaceId: 'ng-foundation',
            path: '/form/title',
            value: 'Updated via Angular',
          },
        },
      ]);
      await settle();
      flush(fixture);

      expect(hostEl.querySelector('a2ui-foundation-text')?.textContent).toContain(
        'Updated via Angular',
      );
    } finally {
      fixture.destroy();
      fixture.nativeElement.remove();
    }
  });
});

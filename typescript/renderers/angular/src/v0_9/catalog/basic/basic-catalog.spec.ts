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

import {Component} from '@angular/core';
import {TestBed} from '@angular/core/testing';
import {
  CatalogComponent,
  createComponentImplementation,
  isAngularComponentImplementation,
} from '@a2ui/angular';
import {isWebComponentImplementation} from '@a2ui/web_core/universal';
import {A2uiText, TextApi} from '@a2ui/web_core/v0_9/basic_catalog';
import {
  BASIC_CATALOG_OPTIONS,
  BASIC_COMPONENTS,
  BASIC_FUNCTIONS,
  BasicCatalog,
  BasicCatalogBase,
} from './basic-catalog';

@Component({
  selector: 'test-override-text',
  template: '',
  standalone: true,
})
class TestOverrideTextComponent extends CatalogComponent<typeof TextApi> {}

describe('BasicCatalog', () => {
  it('should be created with default options when no token is provided', () => {
    TestBed.configureTestingModule({
      providers: [BasicCatalog],
    });

    const catalog = TestBed.inject(BasicCatalog);
    expect(catalog).toBeTruthy();
    expect(catalog.id).toBe('https://a2ui.org/specification/v0_9/catalogs/basic/catalog.json');
    expect(catalog.protocolVersion).toBe('0.9');
  });

  it('should register all 18 v0.9 basic catalog components as universal Web Components', () => {
    const catalog = new BasicCatalog();
    expect(catalog.components.size).toBe(18);
    expect(BASIC_COMPONENTS.length).toBe(18);
    expect(BASIC_FUNCTIONS.length).toBeGreaterThan(0);

    const expectedNames = [
      'Text',
      'Row',
      'Column',
      'Button',
      'TextField',
      'Image',
      'Icon',
      'Video',
      'AudioPlayer',
      'List',
      'Card',
      'Tabs',
      'Modal',
      'Divider',
      'CheckBox',
      'ChoicePicker',
      'Slider',
      'DateTimeInput',
    ];
    for (const name of expectedNames) {
      const impl = catalog.components.get(name);
      expect(impl).withContext(`Missing component ${name}`).toBeDefined();
      expect(isAngularComponentImplementation(impl)).toBeFalse();
      expect(isWebComponentImplementation(impl)).toBeTrue();
    }
  });

  it('should allow overriding individual components with custom Angular or Web Components', () => {
    const customText = createComponentImplementation(TextApi, TestOverrideTextComponent);
    const catalog = new BasicCatalogBase({
      components: {text: customText},
    });
    expect(catalog.components.get('Text')).toBe(customText);

    const wcCatalog = new BasicCatalogBase({
      components: {text: A2uiText},
    });
    const wcText = wcCatalog.components.get('Text');
    expect(wcText).toBe(A2uiText);
    expect(isAngularComponentImplementation(wcText)).toBeFalse();
    expect(isWebComponentImplementation(wcText) && wcText.tagName).toBe(A2uiText.tagName);
  });

  it('should be created with custom options when token is provided', () => {
    TestBed.configureTestingModule({
      providers: [
        BasicCatalog,
        {
          provide: BASIC_CATALOG_OPTIONS,
          useValue: {
            id: 'https://example.com/custom-catalog.json',
          },
        },
      ],
    });

    const catalog = TestBed.inject(BasicCatalog);
    expect(catalog).toBeTruthy();
    expect(catalog.id).toBe('https://example.com/custom-catalog.json');
  });
});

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
import {
  A2uiAudioPlayer,
  A2uiButton,
  A2uiCard,
  A2uiCheckBox,
  A2uiChoicePicker,
  A2uiColumn,
  A2uiDateTimeInput,
  A2uiDivider,
  A2uiIcon,
  A2uiImage,
  A2uiList,
  A2uiModal,
  A2uiRow,
  A2uiSlider,
  A2uiTabs,
  A2uiText,
  A2uiTextField,
  A2uiVideo,
  BasicCatalogThemeSchema,
  createBasicCatalogFunctions,
  TextApi,
} from '@a2ui/web_core/catalogs/basic/v1';
import {ComponentApi} from '@a2ui/web_core';
import {isWebComponentImplementation} from '@a2ui/web_core/universal';
import {z} from 'zod';
import {CatalogComponent} from '../core/catalog_component';
import {ɵcreateBasicCatalogFactory} from './basic_catalog_components';
import {createComponentImplementation} from './types';
import {UniversalOnlyComponent} from './universal_only.component';

@Component({
  selector: 'test-basic-override',
  template: '',
  standalone: true,
})
class TestBasicOverrideComponent extends CatalogComponent<typeof TextApi> {}

@Component({
  selector: 'test-basic-extra',
  template: '',
  standalone: true,
})
class TestBasicExtraComponent extends CatalogComponent<ComponentApi> {}

describe('ɵcreateBasicCatalogFactory', () => {
  const createFactory = () =>
    ɵcreateBasicCatalogFactory({
      defaultId: 'https://example.com/basic/catalog.json',
      protocolVersion: '1.0',
      components: {
        A2uiText,
        A2uiRow,
        A2uiColumn,
        A2uiButton,
        A2uiTextField,
        A2uiImage,
        A2uiIcon,
        A2uiVideo,
        A2uiAudioPlayer,
        A2uiList,
        A2uiCard,
        A2uiTabs,
        A2uiModal,
        A2uiDivider,
        A2uiCheckBox,
        A2uiChoicePicker,
        A2uiSlider,
        A2uiDateTimeInput,
      },
      createFunctions: createBasicCatalogFunctions,
      defaultThemeSchema: BasicCatalogThemeSchema,
    });

  it('builds an 18-component map keyed by camelCase basic catalog names', () => {
    const factory = createFactory();
    expect(Object.keys(factory.defaultComponents)).toEqual([
      'text',
      'row',
      'column',
      'button',
      'textField',
      'image',
      'icon',
      'video',
      'audioPlayer',
      'list',
      'card',
      'tabs',
      'modal',
      'divider',
      'checkBox',
      'choicePicker',
      'slider',
      'dateTimeInput',
    ]);
    const textEntry = factory.defaultComponents['text'];
    expect(textEntry.component).toBe(UniversalOnlyComponent);
    expect(isWebComponentImplementation(textEntry) && textEntry.tagName).toBe(A2uiText.tagName);
    const dateEntry = factory.defaultComponents['dateTimeInput'];
    expect(dateEntry.component).toBe(UniversalOnlyComponent);
    expect(isWebComponentImplementation(dateEntry) && dateEntry.tagName).toBe(
      A2uiDateTimeInput.tagName,
    );
  });

  it('resolves default catalog arguments and merges overrides and extra components', () => {
    const factory = createFactory();
    const overrideText = createComponentImplementation(TextApi, TestBasicOverrideComponent);
    const unnamedOverride = {
      name: '',
      schema: TextApi.schema,
      component: TestBasicOverrideComponent,
    };
    const extraComp = createComponentImplementation(
      {name: 'CustomBadge', schema: z.object({})},
      TestBasicExtraComponent,
    );

    const [id, version, components, functions, themeSchema] = factory.resolveCatalogArgs({
      id: 'https://example.com/override.json',
      components: {
        text: overrideText,
        row: unnamedOverride,
        button: A2uiButton,
      },
      extraComponents: [extraComp],
      locale: 'en-US',
    });

    expect(id).toBe('https://example.com/override.json');
    expect(version).toBe('1.0');
    expect(components.length).toBe(19);
    expect(components.find(c => c.name === 'Text')).toBe(overrideText);
    expect(components.find(c => c.name === 'Row')).toEqual(
      jasmine.objectContaining({name: 'Row', component: TestBasicOverrideComponent}),
    );
    expect(components.find(c => c.name === 'Button')).toBe(A2uiButton);
    expect(components.find(c => c.name === 'CustomBadge')).toBe(extraComp);
    expect(functions.length).toBeGreaterThan(0);
    expect(themeSchema).toBe(BasicCatalogThemeSchema);
  });
});

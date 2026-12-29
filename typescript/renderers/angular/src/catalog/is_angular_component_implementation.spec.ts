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
import {ComponentApi} from '@a2ui/web_core';
import {A2uiText} from '@a2ui/web_core/v0_9/basic_catalog';
import {z} from 'zod';

import {CatalogComponent} from '../core/catalog_component';
import {isAngularComponentImplementation} from './is_angular_component_implementation';
import {createComponentImplementation} from './types';

@Component({
  selector: 'test-guard-comp',
  template: '',
  standalone: true,
})
class TestGuardComponent extends CatalogComponent<ComponentApi> {}

describe('isAngularComponentImplementation', () => {
  it('returns true for entries created with createComponentImplementation', () => {
    const impl = createComponentImplementation(
      {name: 'GuardComp', schema: z.object({})},
      TestGuardComponent,
    );
    expect(isAngularComponentImplementation(impl)).toBeTrue();
  });

  it('returns true for plain object literals with a component constructor', () => {
    expect(
      isAngularComponentImplementation({
        name: 'PlainGuard',
        schema: z.object({}),
        component: TestGuardComponent,
      }),
    ).toBeTrue();
  });

  it('returns false for universal Web Component implementations without component', () => {
    expect(isAngularComponentImplementation(A2uiText)).toBeFalse();
  });

  it('returns false for non-objects and entries with non-function component fields', () => {
    expect(isAngularComponentImplementation(null)).toBeFalse();
    expect(isAngularComponentImplementation(undefined)).toBeFalse();
    expect(isAngularComponentImplementation('Text')).toBeFalse();
    expect(isAngularComponentImplementation({name: 'Bad', component: 'NotAClass'})).toBeFalse();
    expect(isAngularComponentImplementation({name: 'Missing'})).toBeFalse();
  });
});

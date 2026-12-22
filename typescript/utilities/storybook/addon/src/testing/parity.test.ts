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

import {describe, expect, it} from 'vitest';

import {argTypesFromCatalog} from '../core/arg-types.js';
import type {A2uiCatalogSchema} from '../core/schema-resolver.js';
import {assertCatalogStoryParity, type CatalogStoryModule} from './parity.js';

const SAMPLE_CATALOG: A2uiCatalogSchema = {
  catalogId: 'https://example.test/sample.json',
  components: {
    Button: {
      type: 'object',
      properties: {
        component: {const: 'Button'},
        label: {$ref: 'common_types.json#/$defs/DynamicString'},
        disabled: {$ref: 'common_types.json#/$defs/DynamicBoolean'},
      },
    },
    Badge: {
      type: 'object',
      properties: {
        component: {const: 'Badge'},
        text: {$ref: 'common_types.json#/$defs/DynamicString'},
      },
    },
  },
};

describe('assertCatalogStoryParity', () => {
  it('passes when string component names or story modules cover all catalog components and argTypes', () => {
    const byNames = assertCatalogStoryParity(SAMPLE_CATALOG, ['Button', 'Badge']);
    expect(byNames.coveredComponents).toEqual(['Button', 'Badge']);
    expect(byNames.missingComponents).toEqual([]);

    const modules: CatalogStoryModule[] = [
      {
        default: {
          title: 'Actions/Button',
          argTypes: argTypesFromCatalog(SAMPLE_CATALOG, 'Button'),
        },
      },
      {
        default: {
          title: 'Content/Custom Badge Title',
          parameters: {a2ui: {component: 'Badge'}},
          argTypes: argTypesFromCatalog(SAMPLE_CATALOG, 'Badge'),
        },
      },
    ];
    const byModules = assertCatalogStoryParity(SAMPLE_CATALOG, modules);
    expect(byModules.coveredComponents).toEqual(['Button', 'Badge']);
    expect(byModules.missingArgTypes).toEqual({});
  });

  it('throws on missing components or missing schema argTypes and respects ignoreComponents', () => {
    expect(() => assertCatalogStoryParity(SAMPLE_CATALOG, ['Button'])).toThrow(/Badge/);

    const withIgnore = assertCatalogStoryParity(SAMPLE_CATALOG, ['Button'], {
      ignoreComponents: new Set(['Badge']),
    });
    expect(withIgnore.coveredComponents).toEqual(['Button']);

    const incompleteModules: CatalogStoryModule[] = [
      {
        default: {
          title: 'Actions/Button',
          argTypes: {label: {control: {type: 'text'}}},
        },
      },
      {
        default: {
          title: 'Content/Badge',
          argTypes: argTypesFromCatalog(SAMPLE_CATALOG, 'Badge'),
        },
      },
    ];
    expect(() => assertCatalogStoryParity(SAMPLE_CATALOG, incompleteModules)).toThrow(
      /Button \(disabled\)/,
    );
  });

  it('supports single-use iterators and generators without dropping the first item', () => {
    function* componentNames(): Generator<string> {
      yield 'Button';
      yield 'Badge';
    }
    const result = assertCatalogStoryParity(SAMPLE_CATALOG, componentNames());
    expect(result.coveredComponents).toEqual(['Button', 'Badge']);
  });

  it('safely ignores null and non-object entries in story modules', () => {
    const entries = [
      null,
      undefined,
      42,
      {
        default: {
          title: 'Actions/Button',
          argTypes: argTypesFromCatalog(SAMPLE_CATALOG, 'Button'),
        },
      },
      {
        default: {
          title: 'Content/Badge',
          argTypes: argTypesFromCatalog(SAMPLE_CATALOG, 'Badge'),
        },
      },
    ] as unknown as CatalogStoryModule[];

    const result = assertCatalogStoryParity(SAMPLE_CATALOG, entries);
    expect(result.coveredComponents).toEqual(['Button', 'Badge']);
    expect(result.missingComponents).toEqual([]);
  });
});

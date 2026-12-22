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

import {readFileSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

import {describe, expect, it} from 'vitest';

import {argTypesFromCatalog} from './arg-types.js';
import type {A2uiCatalogSchema} from './schema-resolver.js';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../../..');

function loadCatalog(relativePath: string): A2uiCatalogSchema {
  return JSON.parse(readFileSync(resolve(REPO_ROOT, relativePath), 'utf8')) as A2uiCatalogSchema;
}

const FOUNDATION_CATALOG = loadCatalog('catalogs/foundation/v1/catalog.json');
const BASIC_CATALOG = loadCatalog('catalogs/basic/v1/catalog.json');
const MCP_CATALOG = loadCatalog('catalogs/mcp/v1/catalog.json');
const VEGACHART_CATALOG = loadCatalog('catalogs/vegachart/v1/catalog.json');

describe('argTypesFromCatalog', () => {
  it('resolves all 26 components in the Foundation v1 catalog schema', () => {
    const componentNames = Object.keys(FOUNDATION_CATALOG.components ?? {});
    expect(componentNames.length).toBe(26);

    for (const name of componentNames) {
      const argTypes = argTypesFromCatalog(FOUNDATION_CATALOG, name);
      expect(argTypes['component']).toBeUndefined();
      expect(argTypes['visible']?.control).toEqual({type: 'boolean'});
      expect(argTypes['visible']?.table?.defaultValue?.summary).toBe('true');
    }

    const buttonArgs = argTypesFromCatalog(FOUNDATION_CATALOG, 'Button');
    expect(buttonArgs['variant']?.control).toEqual({type: 'select'});
    expect(buttonArgs['variant']?.options).toEqual([
      'elevated',
      'filled',
      'tonal',
      'outlined',
      'text',
    ]);
    expect(buttonArgs['variant']?.table?.defaultValue?.summary).toBe("'filled'");
    const expectedColorCount = (FOUNDATION_CATALOG.$defs?.['ColorToken']?.enum ?? []).length;
    const expectedIconCount = (FOUNDATION_CATALOG.$defs?.['IconToken']?.enum ?? []).length;
    expect(buttonArgs['color']?.control).toEqual({type: 'select'});
    expect((buttonArgs['color']?.options as string[])[0]).toBe('');
    expect((buttonArgs['color']?.options as string[]).length).toBe(expectedColorCount + 1);
    expect(buttonArgs['leadingIcon']?.control).toEqual({type: 'select'});
    expect((buttonArgs['leadingIcon']?.options as string[])[0]).toBe('');
    expect((buttonArgs['leadingIcon']?.options as string[]).length).toBe(expectedIconCount + 1);
    expect(buttonArgs['action']?.control).toEqual({type: 'text'});
    expect(buttonArgs['action']?.table?.category).toBe('Actions');

    // Structural ComponentId / ChildList refs on Dialog are omitted automatically.
    const dialogArgs = argTypesFromCatalog(FOUNDATION_CATALOG, 'Dialog');
    expect(dialogArgs['trigger']).toBeUndefined();
    expect(dialogArgs['children']).toBeUndefined();
    expect(dialogArgs['actions']).toBeUndefined();
    expect(dialogArgs['open']?.control).toEqual({type: 'boolean'});

    // Non-structural object array on Banner.actions gets an object control.
    const bannerArgs = argTypesFromCatalog(FOUNDATION_CATALOG, 'Banner');
    expect(bannerArgs['actions']?.control).toEqual({type: 'object'});

    // Keyword-colliding property names on TextField resolve accurately.
    const textFieldArgs = argTypesFromCatalog(FOUNDATION_CATALOG, 'TextField');
    expect(textFieldArgs['type']?.control).toEqual({type: 'select'});
    expect(textFieldArgs['maxLength']?.control).toEqual({type: 'number'});
    expect(textFieldArgs['@checks']).toBeUndefined();
  });

  it('resolves all 18 components in the Basic v1 catalog schema including allOf and oneOf', () => {
    const componentNames = Object.keys(BASIC_CATALOG.components ?? {});
    expect(componentNames.length).toBe(18);

    for (const name of componentNames) {
      const argTypes = argTypesFromCatalog(BASIC_CATALOG, name);
      expect(argTypes['component']).toBeUndefined();
    }

    // Basic Icon.name mixes string enum, {svgPath}, and DataBinding in oneOf.
    const iconArgs = argTypesFromCatalog(BASIC_CATALOG, 'Icon');
    const basicIconEnumCount = (
      BASIC_CATALOG.components?.['Icon']?.properties?.['name']?.oneOf?.[0]?.enum ?? []
    ).length;
    expect(iconArgs['name']?.control).toEqual({type: 'select'});
    expect((iconArgs['name']?.options as string[]).length).toBe(basicIconEnumCount);
    expect(iconArgs['name']?.options).toContain('home');

    // Basic Slider defines properties inside an allOf branch with integer minimum.
    const sliderArgs = argTypesFromCatalog(BASIC_CATALOG, 'Slider');
    expect(sliderArgs['label']?.control).toEqual({type: 'text'});
    expect(sliderArgs['value']?.control).toEqual({type: 'number'});
    expect(sliderArgs['steps']?.control).toEqual({type: 'number', min: 1, step: 1});
    expect(sliderArgs['@checks']).toBeUndefined();

    // Basic DateTimeInput uses property-level allOf + if/then over DynamicString.
    const dateTimeArgs = argTypesFromCatalog(BASIC_CATALOG, 'DateTimeInput');
    expect(dateTimeArgs['min']?.control).toEqual({type: 'text'});
    expect(dateTimeArgs['max']?.control).toEqual({type: 'text'});
    expect(dateTimeArgs['enableDate']?.control).toEqual({type: 'boolean'});

    // Basic Modal structural Child refs are omitted automatically.
    const modalArgs = argTypesFromCatalog(BASIC_CATALOG, 'Modal');
    expect(modalArgs['trigger']).toBeUndefined();
    expect(modalArgs['content']).toBeUndefined();
    expect(modalArgs['weight']?.control).toEqual({type: 'number'});
  });

  it('resolves nested objects, arrays, and union types in the MCP v1 catalog schema', () => {
    const mcpArgs = argTypesFromCatalog(MCP_CATALOG, 'McpApp');
    expect(mcpArgs['htmlContent']?.control).toEqual({type: 'text'});
    expect(mcpArgs['title']?.control).toEqual({type: 'text'});
    expect(mcpArgs['allowedTools']?.control).toEqual({type: 'object'});
    expect(mcpArgs['allowedFunctions']?.control).toEqual({type: 'object'});
    expect(mcpArgs['data']?.control).toEqual({type: 'object'});
    expect(mcpArgs['csp']?.control).toEqual({type: 'object'});
    expect(mcpArgs['permissions']?.control).toEqual({type: 'object'});
  });

  it('resolves DynamicValue and DynamicNumber in the VegaChart v1 catalog schema', () => {
    const vegaArgs = argTypesFromCatalog(VEGACHART_CATALOG, 'VegaChart');
    expect(vegaArgs['spec']?.control).toEqual({type: 'object'});
    expect(vegaArgs['height']?.control).toEqual({type: 'number'});
  });

  it('supports refOverrides, omitProps, includeStructuralRefs, and circular $defs safely', () => {
    const customArgs = argTypesFromCatalog(FOUNDATION_CATALOG, 'Dialog', {
      includeStructuralRefs: true,
      omitProps: new Set(['component']),
      refOverrides: {
        '#/$defs/ColorValue': {control: {type: 'color'}},
      },
    });
    expect(customArgs['trigger']?.control).toEqual({type: 'text'});
    expect(customArgs['containerColor']?.control).toEqual({type: 'color'});

    const circularCatalog: A2uiCatalogSchema = {
      catalogId: 'https://example.test/circular.json',
      components: {
        Loop: {
          type: 'object',
          properties: {
            component: {const: 'Loop'},
            node: {$ref: '#/$defs/Self'},
          },
        },
      },
      $defs: {
        Self: {
          $ref: '#/$defs/Self',
        },
      },
    };
    const loopArgs = argTypesFromCatalog(circularCatalog, 'Loop');
    expect(loopArgs['node']?.control).toEqual({type: 'object'});

    expect(() => argTypesFromCatalog(FOUNDATION_CATALOG, 'NonExistent')).toThrow(/NonExistent/);

    // Nullable union types pick the non-null type, and refOverrides match allOf-wrapped common refs.
    const edgeCatalog: A2uiCatalogSchema = {
      catalogId: 'https://example.test/edge.json',
      components: {
        Edge: {
          type: 'object',
          properties: {
            component: {const: 'Edge'},
            nullableLabel: {type: ['null', 'string']},
            wrappedTitle: {allOf: [{$ref: 'common_types.json#/$defs/DynamicString'}]},
          },
        },
      },
    };
    const edgeArgs = argTypesFromCatalog(edgeCatalog, 'Edge', {
      refOverrides: {DynamicString: {control: {type: 'color'}}},
    });
    expect(edgeArgs['nullableLabel']?.control).toEqual({type: 'text'});
    expect(edgeArgs['wrappedTitle']?.control).toEqual({type: 'color'});
  });
});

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

import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {CatalogSchemaInspector, resolveDefaultCatalogId} from '../../src/experimental.js';
import {ExpressCompiler, InMemoryCatalogProvider} from '../../src/index.js';
import {
  resetExperimentalWarningsForTesting,
  SUPPRESS_EXPERIMENTAL_WARNINGS_ENV_VAR,
} from '../../src/utils/experimental-warning.js';

const MINIMAL_CATALOG_DOC = {
  catalogId: 'https://example.com/cat/unit/v1',
  protocolVersion: '1.0',
  components: {
    Text: {
      type: 'object',
      properties: {
        id: {type: 'string'},
        component: {const: 'Text'},
        text: {type: 'string'},
      },
      required: ['id', 'component', 'text'],
    },
  },
};

function makeCatalog() {
  return new InMemoryCatalogProvider(MINIMAL_CATALOG_DOC).load();
}

describe('experimental warnings and facade exports', () => {
  const originalEnvValue = process.env[SUPPRESS_EXPERIMENTAL_WARNINGS_ENV_VAR];

  beforeEach(() => {
    resetExperimentalWarningsForTesting();
    delete process.env[SUPPRESS_EXPERIMENTAL_WARNINGS_ENV_VAR];
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    resetExperimentalWarningsForTesting();
    if (originalEnvValue === undefined) {
      delete process.env[SUPPRESS_EXPERIMENTAL_WARNINGS_ENV_VAR];
    } else {
      process.env[SUPPRESS_EXPERIMENTAL_WARNINGS_ENV_VAR] = originalEnvValue;
    }
  });

  it('emits a one-time console.warn per experimental symbol', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const catalog = makeCatalog();

    new CatalogSchemaInspector(catalog);
    new CatalogSchemaInspector(catalog);
    CatalogSchemaInspector.forCatalogs([catalog]);

    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(warnSpy.mock.calls[0][0]).toContain('[EXPERIMENTAL] CatalogSchemaInspector:');

    resolveDefaultCatalogId([catalog]);
    resolveDefaultCatalogId([catalog]);

    expect(warnSpy).toHaveBeenCalledTimes(2);
    expect(warnSpy.mock.calls[1][0]).toContain('[EXPERIMENTAL] resolveDefaultCatalogId:');
  });

  it.each(['1', 'true', 'TRUE', 'yes', 'on', '  True  '])(
    'suppresses experimental warnings when A2UI_SUPPRESS_EXPERIMENTAL_FEATURE_WARNINGS=%j',
    value => {
      process.env[SUPPRESS_EXPERIMENTAL_WARNINGS_ENV_VAR] = value;
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const catalog = makeCatalog();

      new CatalogSchemaInspector(catalog);
      resolveDefaultCatalogId([catalog]);

      expect(warnSpy).not.toHaveBeenCalled();
    },
  );

  it('does not suppress warnings for falsy or unrecognized env values', () => {
    process.env[SUPPRESS_EXPERIMENTAL_WARNINGS_ENV_VAR] = 'false';
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    new CatalogSchemaInspector(makeCatalog());

    expect(warnSpy).toHaveBeenCalledTimes(1);
  });

  it('is browser/edge-safe when globalThis.process is undefined', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const catalog = makeCatalog();

    vi.stubGlobal('process', undefined);
    expect(() => new CatalogSchemaInspector(catalog)).not.toThrow();
    expect(warnSpy).toHaveBeenCalledTimes(1);
  });

  it('exports ExpressCompiler from the root @a2ui/agent facade', () => {
    const catalog = makeCatalog();
    const compiler = new ExpressCompiler(catalog);
    const messages = compiler.compile('root = Text(text="Hello")', 'custom_surface');

    expect(messages.length).toBeGreaterThan(0);
    const createSurface = messages.find(
      m => typeof m === 'object' && m !== null && 'createSurface' in m,
    ) as {createSurface?: {surfaceId?: string}} | undefined;
    expect(createSurface?.createSurface?.surfaceId).toBe('custom_surface');
  });

  it('classifies a top-level object with componentId and path as structured, not child_list', () => {
    process.env[SUPPRESS_EXPERIMENTAL_WARNINGS_ENV_VAR] = '1';
    const catalog = new InMemoryCatalogProvider({
      catalogId: 'https://example.com/cat/custom-obj/v1',
      protocolVersion: '1.0',
      components: {
        LinkTarget: {
          type: 'object',
          properties: {
            id: {type: 'string'},
            component: {const: 'LinkTarget'},
            target: {
              type: 'object',
              properties: {
                componentId: {type: 'string'},
                path: {type: 'string'},
              },
            },
          },
          required: ['id', 'component', 'target'],
        },
      },
    }).load();

    const inspector = new CatalogSchemaInspector(catalog);
    const info = inspector.propertyInfo('LinkTarget', 'target');

    expect(info.kind).toBe('structured');
    expect(info.valueType).toBe('object');
  });

  it('expands nested local #/$defs $refs inside combinators, array items, and cyclic schemas', () => {
    process.env[SUPPRESS_EXPERIMENTAL_WARNINGS_ENV_VAR] = '1';
    const catalog = new InMemoryCatalogProvider({
      catalogId: 'https://example.com/cat/nested-refs/v1',
      protocolVersion: '1.0',
      $defs: {
        StatusEnum: {
          type: 'string',
          enum: ['open', 'closed'],
        },
        PositiveInt: {
          type: 'integer',
          minimum: 1,
        },
        TabPanelId: {
          $ref: 'common_types.json#/$defs/ComponentId',
        },
        TabItem: {
          type: 'object',
          properties: {
            title: {type: 'string'},
            panel: {$ref: '#/$defs/TabPanelId'},
          },
          required: ['title', 'panel'],
        },
        ClickAction: {
          $ref: 'common_types.json#/$defs/Action',
        },
        CyclicNode: {
          type: 'object',
          properties: {
            next: {$ref: '#/$defs/CyclicNode'},
          },
          oneOf: [{$ref: '#/$defs/CyclicNode'}, {type: 'null'}],
        },
      },
      components: {
        Widget: {
          type: 'object',
          properties: {
            id: {type: 'string'},
            component: {const: 'Widget'},
            status: {
              oneOf: [{$ref: '#/$defs/StatusEnum'}, {type: 'null'}],
            },
            count: {
              allOf: [{$ref: '#/$defs/PositiveInt'}],
            },
            tabs: {
              type: 'array',
              items: {$ref: '#/$defs/TabItem'},
            },
            onPress: {
              oneOf: [{$ref: '#/$defs/ClickAction'}, {type: 'null'}],
            },
            cyclic: {
              $ref: '#/$defs/CyclicNode',
            },
          },
          required: ['id', 'component'],
        },
      },
    }).load();

    const inspector = new CatalogSchemaInspector(catalog);

    const status = inspector.propertyInfo('Widget', 'status');
    expect(status.kind).toBe('enum');
    expect(status.enumValues).toEqual(['open', 'closed']);

    const count = inspector.propertyInfo('Widget', 'count');
    expect(count.kind).toBe('literal');
    expect(count.valueType).toBe('number');
    expect(count.isInteger).toBe(true);

    const tabs = inspector.propertyInfo('Widget', 'tabs');
    expect(tabs.kind).toBe('named_child_array');
    expect(tabs.childIdKey).toBe('panel');
    expect(tabs.labelKey).toBe('title');

    const onPress = inspector.propertyInfo('Widget', 'onPress');
    expect(onPress.kind).toBe('action');

    const cyclic = inspector.propertyInfo('Widget', 'cyclic');
    expect(cyclic.kind).toBe('structured');
    expect(cyclic.valueType).toBe('object');
  });
});

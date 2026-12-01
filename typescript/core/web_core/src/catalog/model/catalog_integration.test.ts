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

import assert from 'node:assert';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {describe, it} from 'node:test';

import {
  MessageProcessor,
  validateAgentToRendererEnvelope,
  validateV10ActionMessage,
  validateV10ErrorMessage,
} from '../../processing/index.js';
import {ComponentContext} from '../../resolution/index.js';
import {PayloadValidator} from '../../validation/index.js';
import {
  Catalog,
  isCatalogDocument,
  type ComponentDefinition,
  type FunctionDefinition,
  type TypeDefinition,
} from '../index.js';

function readRepoJson(relativePath: string): Record<string, unknown> {
  return JSON.parse(readFileSync(resolve(process.cwd(), '../../..', relativePath), 'utf-8'));
}

function collectRawJsonSchemaPaths(
  def: TypeDefinition | undefined,
  path: string,
  out: string[],
): void {
  if (!def) return;
  if (def.type === 'rawJsonSchema') {
    out.push(path);
    return;
  }
  if (def.type === 'array') {
    collectRawJsonSchemaPaths(def.items, `${path}[]`, out);
  } else if (def.type === 'object') {
    for (const prop of def.properties ?? []) {
      collectRawJsonSchemaPaths(prop, `${path}.${prop.name}`, out);
    }
    if (typeof def.additionalProperties === 'object') {
      collectRawJsonSchemaPaths(def.additionalProperties, `${path}.*`, out);
    }
  } else if (def.type === 'union') {
    def.variants.forEach((v, i) => collectRawJsonSchemaPaths(v, `${path}|${i}`, out));
  }
}

function cyclicTreeDoc(protocolVersion: '1.0' | '0.9'): Record<string, unknown> {
  return {
    formatVersion: '1.0',
    catalogId: `https://example.com/cyclic-payload-validator-${protocolVersion}`,
    protocolVersion,
    types: {
      Node: {
        type: 'object',
        properties: [
          {name: 'label', type: 'string', dynamic: true, required: true},
          {name: 'next', type: 'ref', ref: 'Node'},
        ],
      },
    },
    components: [
      {name: 'Tree', parameters: [{name: 'root', type: 'ref', ref: 'Node', required: true}]},
    ],
    functions: [
      {name: 'makeText', returnType: 'string'},
      {name: 'makeNum', returnType: 'number'},
    ],
  };
}

describe('CatalogModel end-to-end integration and lossless round-trips', () => {
  for (const catalogPath of [
    'catalogs/basic/v1/catalog.json',
    'catalogs/mcp/v1/catalog.json',
    'catalogs/vegachart/v1/catalog.json',
  ]) {
    it(`round-trips ${catalogPath} through fromJson -> toDocument -> fromDocument -> toJson with zero rawJsonSchema nodes`, () => {
      const loaded = Catalog.fromJson(readRepoJson(catalogPath));
      const model = loaded.toModel();

      const rawNodes: string[] = [];
      for (const comp of model.components ?? []) {
        for (const param of comp.parameters ?? []) {
          collectRawJsonSchemaPaths(param, `components.${comp.name}.${param.name}`, rawNodes);
        }
      }
      for (const fn of model.functions ?? []) {
        for (const param of fn.parameters ?? []) {
          collectRawJsonSchemaPaths(param, `functions.${fn.name}.${param.name}`, rawNodes);
        }
      }
      for (const [typeName, typeDef] of Object.entries(model.types ?? {})) {
        collectRawJsonSchemaPaths(typeDef, `types.${typeName}`, rawNodes);
      }
      assert.deepStrictEqual(rawNodes, [], `Unexpected rawJsonSchema nodes in ${catalogPath}`);

      const doc = loaded.toDocument();
      assert.strictEqual(isCatalogDocument(doc), true);
      assert.strictEqual(doc['formatVersion'], '1.0');

      const reloaded = Catalog.fromDocument(doc);
      assert.strictEqual(reloaded.id, loaded.id);
      assert.deepStrictEqual(
        [...reloaded.components.keys()].sort(),
        [...loaded.components.keys()].sort(),
      );
      assert.deepStrictEqual(
        [...reloaded.functions.keys()].sort(),
        [...loaded.functions.keys()].sort(),
      );
      assert.deepStrictEqual(reloaded.toModel(), model);

      const fromReemitted = Catalog.fromJson(reloaded.toJson());
      assert.deepStrictEqual(
        [...fromReemitted.components.keys()].sort(),
        [...loaded.components.keys()].sort(),
      );
      assert.deepStrictEqual(
        [...fromReemitted.functions.keys()].sort(),
        [...loaded.functions.keys()].sort(),
      );

      if (catalogPath === 'catalogs/basic/v1/catalog.json') {
        assert.ok(model.types?.['Weight'], 'preserves local Weight type');
        const dateTime = (model.components ?? []).find(
          (c: ComponentDefinition) => c.name === 'DateTimeInput',
        );
        assert.ok(dateTime && dateTime.checkable === true);
        const minParam = dateTime.parameters?.find(p => p.name === 'min');
        assert.ok(minParam && minParam.type === 'string' && Array.isArray(minParam.format));
        const openUrl = (model.functions ?? []).find(
          (f: FunctionDefinition) => f.name === 'openUrl',
        );
        assert.strictEqual(openUrl?.requiresUserActivation, true);
        const lengthFn = (model.functions ?? []).find(
          (f: FunctionDefinition) => f.name === 'length',
        );
        assert.deepStrictEqual(lengthFn?.atLeastOneOf, [['min', 'max']]);
      }
    });
  }

  it('round-trips catalogs/basic/v0_9_1/catalog.json flattening CatalogComponentCommon and preserving theme', () => {
    const loaded = Catalog.fromJson(readRepoJson('catalogs/basic/v0_9_1/catalog.json'), '0.9.1');
    const reloaded = Catalog.fromDocument(loaded.toDocument());
    assert.strictEqual(reloaded.components.size, loaded.components.size);
    assert.strictEqual(reloaded.functions.size, loaded.functions.size);
    assert.ok(reloaded.surfaceProperties, 'theme converted to surfaceProperties');
    const textDef = reloaded.components.get('Text')?.definition;
    assert.ok(textDef?.parameters?.some(p => p.name === 'weight'));
  });

  it('validates cyclic ref types and nested function calls in PayloadValidator without stack overflow', () => {
    const v10 = new PayloadValidator(Catalog.fromDocument(cyclicTreeDoc('1.0')));
    assert.doesNotThrow(() =>
      v10.validateComponent({
        id: 't1',
        component: 'Tree',
        root: {label: {'@call': 'makeText'}, next: {label: 'leaf'}},
      }),
    );
    assert.throws(() =>
      v10.validateComponent({
        id: 't2',
        component: 'Tree',
        root: {label: 'root', next: {label: {'@call': 'makeText', args: {bogus: 1}}}},
      }),
    );
    assert.throws(() =>
      v10.validateComponent({
        id: 't3',
        component: 'Tree',
        root: {label: 'root', next: {label: 12345}},
      }),
    );

    // Pre-1.0 return-type checking on a cyclic ref exercises modelPropertyType + allowedReturnTypesForDefinition.
    const v09 = new PayloadValidator(Catalog.fromDocument(cyclicTreeDoc('0.9')));
    assert.throws(() =>
      v09.validateComponent({
        id: 't4',
        component: 'Tree',
        root: {label: 'root', next: {label: {call: 'makeNum'}}},
      }),
    );
  });

  it('enforces strict v1.0 wire envelope checks (RFC 3339 timestamp, error.code, updateDataModel.value, FunctionResponse.error, callFunction.args)', () => {
    const baseAction = {name: 'submit', surfaceId: 's1', sourceComponentId: 'btn', context: {}};
    assert.strictEqual(
      validateV10ActionMessage({
        version: '1.0',
        action: {...baseAction, timestamp: '2024-02-29T12:00:00Z'},
      }).success,
      true,
    );
    assert.strictEqual(
      validateV10ActionMessage({
        version: '1.0',
        action: {...baseAction, timestamp: '2024-02-31T12:00:00Z'},
      }).success,
      false,
    );
    assert.strictEqual(
      validateV10ErrorMessage({
        version: '1.0',
        error: {code: 123, message: 'bad', surfaceId: 's1'},
      }).success,
      false,
    );

    const envelopeCases: ReadonlyArray<readonly [string, Record<string, unknown>, boolean]> = [
      [
        'updateDataModel missing value',
        {version: '1.0', updateDataModel: {surfaceId: 's1'}},
        false,
      ],
      [
        'updateDataModel null value',
        {version: '1.0', updateDataModel: {surfaceId: 's1', path: '/a', value: null}},
        true,
      ],
      [
        'agentFunctionResponse undefined error',
        {version: '1.0', agentFunctionResponse: {functionCallId: 'f1', error: undefined}},
        false,
      ],
      [
        'callRendererFunction non-object args',
        {
          version: '1.0',
          callRendererFunction: {
            functionCallId: 'c1',
            callFunction: {'@call': 'ping', catalogId: 'cat', args: 'garbage'},
          },
        },
        false,
      ],
      [
        'callRendererFunction dual @call and call',
        {
          version: '1.0',
          callRendererFunction: {
            functionCallId: 'c2',
            callFunction: {'@call': 'ping', call: 'ping', catalogId: 'cat'},
          },
        },
        false,
      ],
    ];
    for (const [label, msg, expected] of envelopeCases) {
      assert.strictEqual(validateAgentToRendererEnvelope(msg, '1.0')?.success, expected, label);
    }
  });

  it('preserves metadata in toJson(), $schema in toDocument(), avoids eager lazy Zod getters, and validates routeToAgent against target catalog types', async () => {
    const docWithMeta = {
      $schema: 'https://a2ui.org/specification/v1_0/catalog_document.json',
      formatVersion: '1.0',
      catalogId: 'https://example.com/meta-cat',
      protocolVersion: '1.0',
      metadata: {extensions: {vendor_ext: {tier: 'gold'}}},
      types: {Status: {type: 'enum', values: ['open', 'closed']}},
      components: [
        {
          name: 'Ticket',
          parameters: [{name: 'status', type: 'ref', ref: 'Status', required: true}],
        },
      ],
      functions: [
        {
          name: 'updateTicket',
          returnType: 'boolean',
          parameters: [{name: 'status', type: 'ref', ref: 'Status', required: true}],
        },
      ],
    };

    const fromDoc = Catalog.fromDocument(docWithMeta);
    assert.strictEqual(fromDoc.toDocument()['$schema'], docWithMeta.$schema);
    assert.deepStrictEqual(fromDoc.toJson()['metadata'], docWithMeta.metadata);

    const fromJson = Catalog.fromJson(docWithMeta);
    assert.ok(Object.getOwnPropertyDescriptor(fromJson.components.get('Ticket')!, 'schema')?.get);
    assert.ok(
      Object.getOwnPropertyDescriptor(fromJson.functions.get('updateTicket')!, 'schema')?.get,
    );
    assert.deepStrictEqual(fromJson.toJson()['metadata'], docWithMeta.metadata);

    // routeToAgent validates against the non-default catalog's own `types`, not defaultCatalog.types.
    const defaultCat = Catalog.fromDocument({
      formatVersion: '1.0',
      catalogId: 'https://example.com/default-cat',
      protocolVersion: '1.0',
      components: [{name: 'Box'}],
    });
    const outbound: unknown[] = [];
    const processor = new MessageProcessor([defaultCat, fromDoc], undefined, {
      outboundListener: msg => {
        outbound.push(msg);
      },
    });
    processor.processMessages([
      {
        version: '1.0',
        createSurface: {
          surfaceId: 's-route',
          catalogId: defaultCat.id,
          components: [{id: 'root', component: 'Box'}],
        },
      },
    ]);
    const surface = processor.model.getSurface('s-route')!;
    const ctx = new ComponentContext(surface, 'root');
    const validCall = ctx.dataContext.resolveDynamicValue({
      '@call': 'updateTicket',
      catalogId: fromDoc.id,
      args: {status: 'open'},
    });
    assert.ok(validCall instanceof Promise);
    await new Promise(r => setTimeout(r, 0));
    assert.strictEqual(outbound.length, 1);

    const errors: unknown[] = [];
    surface.onError.subscribe(err => {
      errors.push(err);
    });
    ctx.dataContext.resolveDynamicValue({
      '@call': 'updateTicket',
      catalogId: fromDoc.id,
      args: {status: 'invalid-status'},
    });
    assert.strictEqual(errors.length, 1, 'expected validation error against target catalog Status');
    processor.dispose();
  });
});

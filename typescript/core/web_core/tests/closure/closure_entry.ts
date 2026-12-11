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

/**
 * Closure Compiler ADVANCED-mode verification entry point for `@a2ui/web_core`.
 *
 * Bundled together with `@a2ui/web_core` and compiled with Closure Compiler in
 * `ADVANCED` mode with ZERO A2UI wire-key externs. All `@a2ui/web_core` API
 * calls use normal TypeScript dot notation (so Closure renames internal class
 * methods and fields), while all wire JSON payloads and host hooks use
 * `JSON.parse` / bracket notation so wire keys are never protected by externs.
 */

import {z} from 'zod';

import {
  Catalog,
  type ComponentApi,
  createFunctionImplementation,
  type FunctionImplementation,
} from '../../src/catalog/types.js';
import {basicCatalog as v1BasicCatalog} from '../../src/catalogs/basic/v1/catalog.js';
import {
  BASIC_COMPONENTS as V1_BASIC_COMPONENTS,
  BASIC_FUNCTIONS as V1_BASIC_FUNCTIONS,
  BasicCatalogThemeSchema,
} from '../../src/catalogs/basic/v1/index.js';
import {A2uiRpcError} from '../../src/errors.js';
import {mapErrorToRendererMessage} from '../../src/processing/message-error-mapper.js';
import {MessageProcessor, STRICT_VALIDATION} from '../../src/processing/message-processor.js';
import {toOutboundActionMessage} from '../../src/processing/outbound-envelope.js';
import {getValue, setValue} from '../../src/reactivity/signals.js';
import {isComponentNode, type ComponentNode} from '../../src/resolution/component-node.js';
import {DataContext} from '../../src/resolution/data-context.js';
import {NodeResolver} from '../../src/resolution/node-resolver.js';
import {ResolvedBinding} from '../../src/resolution/resolved-binding.js';
import {RpcHandler} from '../../src/rpc/rpc-handler.js';
import type {ActionPayload} from '../../src/state/surface-model.js';
import {ComponentContext} from '../../src/resolution/component-context.js';
import {nodePropsToControllerProps} from '../../src/universal/a2ui-controller.js';
import type {A2uiWebComponentElement} from '../../src/universal/a2ui_web_component_element.js';
import {registerUniversalElement} from '../../src/universal/register_universal_element.js';
import {
  bindHostAccessibility,
  createAccessibilityTargets,
  resolveAccessibilityProps,
  setHostAccessibilityAttributes,
} from '../../src/universal/host_accessibility.js';
import {
  BASIC_COMPONENTS as V08_BASIC_COMPONENTS,
  ThemeSchema as V08_THEME_SCHEMA,
} from '../../src/v0_8/basic_catalog/index.js';
import {A2uiMessageProcessor as V08LegacyProcessor} from '../../src/v0_8/data/model-processor.js';
import {A2uiMessageSchema as V08_MESSAGE_SCHEMA} from '../../src/v0_8/schema/server-to-client.js';
import {basicCatalog as v09BasicCatalog} from '../../src/v0_9/basic_catalog/catalog.js';
import {
  BASIC_COMPONENTS as V09_BASIC_COMPONENTS,
  BASIC_FUNCTIONS as V09_BASIC_FUNCTIONS,
  ThemeSchema as V09_THEME_SCHEMA,
} from '../../src/v0_9/basic_catalog/index.js';
import type {
  AgentFunctionResponseMessage,
  CallRendererFunctionMessage,
} from '../../src/v1_0/schema/agent-to-renderer.js';
import type {FunctionCall} from '../../src/v1_0/schema/common-types.js';
import {PayloadValidator} from '../../src/validation/payload-validator.js';

interface NamedJsonFixture {
  readonly [key: string]: string;
}

interface ClosureTestHost {
  readonly [key: string]: unknown;
}

interface ClosureTestResult {
  readonly [key: string]: unknown;
}

function fail(message: string): never {
  throw new Error(message);
}

function assertOk(condition: unknown, message: string): asserts condition {
  if (!condition) {
    fail(message);
  }
}

function assertEq<T>(actual: T, expected: T, message: string): void {
  if (actual !== expected) {
    fail(`${message}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

function wireClone<T>(value: T): Record<string, unknown> {
  return JSON.parse(JSON.stringify(value)) as Record<string, unknown>;
}

function unwrapVal(val: unknown): unknown {
  return val instanceof ResolvedBinding ? val.value : val;
}

function parseJson(raw: string): unknown {
  return JSON.parse(raw);
}

function makeSentinel(val: number): {unquotedClosureSentinel: number} {
  return {unquotedClosureSentinel: val};
}

function walkComponentTree(
  node: ComponentNode,
  visited: Set<string>,
  stats: {nodes: number; childRefs: number},
): void {
  if (visited.has(node.id)) return;
  visited.add(node.id);
  stats.nodes++;
  const props = getValue(node.props);
  assertOk(props && typeof props === 'object', `Node ${node.id} missing props object`);

  const visitVal = (v: unknown) => {
    const unwrapped = unwrapVal(v);
    if (isComponentNode(unwrapped)) {
      stats.childRefs++;
      walkComponentTree(unwrapped, visited, stats);
    } else if (Array.isArray(unwrapped)) {
      for (const item of unwrapped) {
        visitVal(item);
      }
    } else if (unwrapped && typeof unwrapped === 'object') {
      for (const childVal of Object.values(unwrapped as Record<string, unknown>)) {
        visitVal(childVal);
      }
    }
  };

  for (const val of Object.values(props)) {
    visitVal(val);
  }
}

function normalizeSetArrays(node: unknown, key?: string): unknown {
  if (Array.isArray(node)) {
    const items = node.map(item => normalizeSetArrays(item));
    if (key === 'required' || key === 'enum') {
      return [...items].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
    }
    return items;
  }
  if (node && typeof node === 'object') {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(node as Record<string, unknown>).sort()) {
      out[k] = normalizeSetArrays((node as Record<string, unknown>)[k], k);
    }
    return out;
  }
  return node;
}

async function runSuites(host: ClosureTestHost): Promise<ClosureTestResult[]> {
  const results: ClosureTestResult[] = [];

  async function runCase(name: string, fn: () => void | Promise<void>): Promise<void> {
    try {
      await fn();
      results.push({'name': name, 'ok': true});
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.stack || err.message : String(err);
      results.push({'name': name, 'ok': false, 'error': msg});
    }
  }

  // 1. Renaming sentinel: proves Closure Compiler ADVANCED property renaming is active.
  await runCase('renaming sentinel proves Closure ADVANCED mangling is active', () => {
    const sentinelVal = Number(host['sentinelValue']);
    const sentinelKey = String(host['sentinelKey']);
    const obj = makeSentinel(sentinelVal);
    assertEq(obj.unquotedClosureSentinel, sentinelVal, 'dot access should match runtime value');
    const asRecord = obj as unknown as Record<string, unknown>;
    assertEq(
      asRecord[sentinelKey],
      undefined,
      'bracket access on unquoted property must be undefined under ADVANCED renaming',
    );
    assertOk(
      !Object.keys(asRecord).includes(sentinelKey),
      `expected renamed key, got ${Object.keys(asRecord).join(', ')}`,
    );
  });

  // 2. v0.8 wire messages, nested components, dataModelUpdate, and schema validation.
  await runCase(
    'v0.8 wire messages (beginRendering, surfaceUpdate, dataModelUpdate, deleteSurface)',
    () => {
      const v08Cat = new Catalog(
        'https://a2ui.org/specification/v0_8/standard_catalog_definition.json',
        'v0.8',
        V08_BASIC_COMPONENTS,
        [],
        V08_THEME_SCHEMA,
      );
      const msgs = parseJson(
        JSON.stringify([
          {
            'beginRendering': {
              'surfaceId': 's08',
              'catalogId': 'https://a2ui.org/specification/v0_8/standard_catalog_definition.json',
              'root': 'root',
              'styles': {'primaryColor': '#00BFFF', 'font': 'Roboto'},
            },
          },
          {
            'surfaceUpdate': {
              'surfaceId': 's08',
              'components': [
                {
                  'id': 'root',
                  'component': {
                    'Column': {'children': {'explicitList': ['greeting']}},
                  },
                },
                {
                  'id': 'greeting',
                  'component': {
                    'Text': {'text': {'path': '/user/greeting'}},
                  },
                },
              ],
            },
          },
          {
            'dataModelUpdate': {
              'surfaceId': 's08',
              'path': '/user',
              'contents': [
                {'key': 'greeting', 'valueString': 'Hello v0.8'},
                {'key': 'count', 'valueNumber': 42},
                {'key': 'active', 'valueBoolean': true},
                {
                  'key': 'nested',
                  'valueMap': [{'key': 'flag', 'valueString': 'ok'}],
                },
              ],
            },
          },
        ]),
      ) as unknown[];

      for (const msg of msgs) {
        const parsed = V08_MESSAGE_SCHEMA.safeParse(msg);
        assertOk(parsed.success, `v0.8 schema parse failed: ${JSON.stringify(parsed)}`);
      }

      const processor = new MessageProcessor([v08Cat]);
      processor.processMessages(msgs as never[]);
      const surface = processor.getSurfaces().get('s08');
      assertOk(surface, 'v0.8 surface should exist');
      assertEq(surface.dataModel.get('/user/greeting'), 'Hello v0.8', 'v0.8 valueString');
      assertEq(surface.dataModel.get('/user/count'), 42, 'v0.8 valueNumber');
      assertEq(surface.dataModel.get('/user/active'), true, 'v0.8 valueBoolean');
      assertEq(surface.dataModel.get('/user/nested/flag'), 'ok', 'v0.8 valueMap');

      const resolver = new NodeResolver(surface);
      const rootNode = getValue(resolver.rootNode);
      assertOk(rootNode, 'v0.8 root node should resolve');
      const childrenRef = unwrapVal(getValue(rootNode.props)['children']) as Record<
        string,
        unknown
      >;
      assertOk(
        childrenRef &&
          Array.isArray(childrenRef['explicitList']) &&
          childrenRef['explicitList'][0] === 'greeting',
        'v0.8 Column explicitList preserved',
      );
      const greetingComp = surface.componentsModel.get('greeting');
      assertOk(greetingComp, 'v0.8 greeting component registered');

      processor.processMessages([parseJson('{"deleteSurface":{"surfaceId":"s08"}}') as never]);
      assertEq(processor.getSurfaces().size, 0, 'v0.8 deleteSurface');

      // Legacy v0.8 A2uiMessageProcessor expands explicitList & dataModelUpdate
      const legacy = new V08LegacyProcessor();
      legacy.processMessages(msgs as never[]);
      const legacySurface = legacy.getSurfaces().get('s08');
      assertOk(legacySurface, 'v0.8 legacy surface created');
      assertEq(legacySurface.rootComponentId, 'root', 'v0.8 legacy rootComponentId');
      assertOk(legacySurface.componentTree, 'v0.8 legacy componentTree built');
      const treeProps = legacySurface.componentTree.properties as unknown as Record<
        string,
        unknown
      >;
      const legacyChildren = treeProps['children'] as Array<Record<string, unknown>>;
      assertOk(
        Array.isArray(legacyChildren) && legacyChildren.length === 1,
        'v0.8 legacy children',
      );
      assertEq(
        legacy.getData(legacySurface.componentTree, '/user/greeting', 's08'),
        'Hello v0.8',
        'v0.8 legacy getData',
      );
      legacy.processMessages([parseJson('{"deleteSurface":{"surfaceId":"s08"}}') as never]);
      assertEq(legacy.getSurfaces().size, 0, 'v0.8 legacy deleteSurface');
    },
  );

  // 3. v0.9 & v0.9.1 wire messages, outbound envelopes, capabilities, and functions.
  await runCase(
    'v0.9 & v0.9.1 wire messages, outbound envelopes, capabilities, and functions',
    () => {
      const v09Cat = new Catalog(
        'https://a2ui.org/specification/v0_9/catalogs/basic/catalog.json',
        'v0.9',
        V09_BASIC_COMPONENTS,
        V09_BASIC_FUNCTIONS,
        V09_THEME_SCHEMA,
      );
      const processor = new MessageProcessor([v09Cat], undefined, {
        validationConfig: STRICT_VALIDATION,
      });
      const wrapped = parseJson(
        JSON.stringify({
          'messages': [
            {
              'version': 'v0.9',
              'createSurface': {
                'surfaceId': 's09',
                'catalogId': 'https://a2ui.org/specification/v0_9/catalogs/basic/catalog.json',
                'theme': {'primaryColor': '#2563EB', 'agentDisplayName': 'Helper'},
                'sendDataModel': true,
              },
            },
            {
              'version': 'v0.9',
              'updateDataModel': {
                'surfaceId': 's09',
                'path': '/price',
                'value': 1234.5,
              },
            },
            {
              'version': 'v0.9',
              'updateComponents': {
                'surfaceId': 's09',
                'components': [
                  {
                    'id': 'root',
                    'component': 'Text',
                    'text': {
                      'call': 'formatCurrency',
                      'args': {'value': {'path': '/price'}, 'currency': 'USD', 'decimals': 2},
                    },
                  },
                ],
              },
            },
          ],
        }),
      );
      processor.processMessages(wrapped as never);
      const surface = processor.getSurfaces().get('s09');
      assertOk(surface, 'v0.9 surface created');

      const resolver = new NodeResolver(surface);
      const rootNode = getValue(resolver.rootNode);
      assertOk(rootNode, 'v0.9 root node resolved');
      assertEq(unwrapVal(getValue(rootNode.props)['text']), '$1,234.50', 'v0.9 formatCurrency');

      const dataModelEnvelope = wireClone(processor.getRendererDataModel('v0.9'));
      assertEq(dataModelEnvelope['version'], 'v0.9', 'v0.9 getRendererDataModel version');
      const surfacesMap = dataModelEnvelope['surfaces'] as Record<string, unknown>;
      assertEq(
        (surfacesMap['s09'] as Record<string, unknown>)['price'],
        1234.5,
        'v0.9 getRendererDataModel value',
      );

      const caps = wireClone(
        processor.getRendererCapabilities({versions: ['v0.9'], includeInlineCatalogs: true}),
      );
      const v09Caps = caps['v0.9'] as Record<string, unknown>;
      assertOk(Array.isArray(v09Caps['supportedCatalogIds']), 'v0.9 supportedCatalogIds');
      const inlineCatalogs = v09Caps['inlineCatalogs'] as Array<Record<string, unknown>>;
      assertOk(Array.isArray(inlineCatalogs) && inlineCatalogs.length === 1, 'v0.9 inlineCatalogs');
      assertEq(inlineCatalogs[0]['catalogId'], v09Cat.id, 'v0.9 inline catalogId');
      const inlineComps = inlineCatalogs[0]['components'] as Record<
        string,
        Record<string, unknown>
      >;
      assertOk(inlineComps && inlineComps['Text'], 'v0.9 inline Text component present');

      const actionPayload: ActionPayload = {
        name: 'submit',
        surfaceId: 's09',
        sourceComponentId: 'btn1',
        timestamp: '2026-01-01T00:00:00.000Z',
        context: {'ok': true},
      };
      const outbound09 = wireClone(toOutboundActionMessage(actionPayload, 'v0.9'));
      assertEq(outbound09['version'], 'v0.9', 'v0.9 outbound action version');
      const outboundBody = outbound09['action'] as Record<string, unknown>;
      assertEq(outboundBody['name'], 'submit', 'v0.9 outbound action name');
      assertEq(outboundBody['surfaceId'], 's09', 'v0.9 outbound action surfaceId');
      assertEq(outboundBody['sourceComponentId'], 'btn1', 'v0.9 outbound action sourceComponentId');

      // Exercise v0.9 basic & legacy functions directly through DataContext.
      const ctx = new DataContext(surface, '/');
      assertEq(
        ctx.resolveDynamicValue(parseJson('{"call":"add","args":{"a":4,"b":6}}')),
        10,
        'v0.9 legacy add',
      );
      assertEq(
        ctx.resolveDynamicValue(
          parseJson('{"call":"contains","args":{"string":"hello world","substring":"world"}}'),
        ),
        true,
        'v0.9 legacy contains',
      );
      assertEq(
        ctx.resolveDynamicValue(
          parseJson(
            '{"call":"formatDate","args":{"value":"2026-03-15T14:30:00Z","format":"yyyy-MM-dd"}}',
          ),
        ),
        '2026-03-15',
        'v0.9 formatDate',
      );
      assertEq(
        ctx.resolveDynamicValue(
          parseJson('{"call":"pluralize","args":{"value":1,"one":"1 item","other":"many"}}'),
        ),
        '1 item',
        'v0.9 pluralize',
      );
      assertEq(
        ctx.resolveDynamicValue(parseJson('{"call":"required","args":{"value":"abc"}}')),
        true,
        'v0.9 required',
      );
      assertEq(
        ctx.resolveDynamicValue(parseJson('{"call":"and","args":{"values":[true,true]}}')),
        true,
        'v0.9 and',
      );
    },
  );

  // 4. v1.0 wire messages, outbound envelopes, error mapping, and validation.
  await runCase('v1.0 wire messages, outbound envelopes, error mapping, and validation', () => {
    const v1Cat = new Catalog(
      'https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json',
      '1.0',
      V1_BASIC_COMPONENTS,
      V1_BASIC_FUNCTIONS,
      BasicCatalogThemeSchema,
    );
    const processor = new MessageProcessor([v1Cat], undefined, {
      validationConfig: STRICT_VALIDATION,
    });
    processor.processMessages(
      parseJson(
        JSON.stringify([
          {
            'version': '1.0',
            'createSurface': {
              'surfaceId': 's10',
              'catalogId': 'https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json',
              'sendDataModel': true,
              'metadata': {'extensions': {'traceId': 'abc-123'}},
              'dataModel': {'name': 'Ada', 'items': ['One', 'Two']},
              'components': [
                {
                  'id': 'root',
                  'component': 'Column',
                  'children': {'componentId': 'rowItem', 'path': '/items'},
                },
                {
                  'id': 'rowItem',
                  'component': 'Text',
                  'text': {
                    '@call': 'formatString',
                    'args': {'value': '${@index(offset: 1)}. ${.}'},
                  },
                },
              ],
            },
          },
        ]),
      ) as never[],
    );
    const surface = processor.getSurfaces().get('s10');
    assertOk(surface, 'v1.0 surface created');
    const resolver = new NodeResolver(surface);
    const rootNode = getValue(resolver.rootNode);
    assertOk(rootNode, 'v1.0 root node resolved');
    const items = unwrapVal(getValue(rootNode.props)['children']) as ComponentNode[];
    assertOk(Array.isArray(items) && items.length === 2, 'v1.0 template list expanded');
    assertEq(unwrapVal(getValue(items[0].props)['text']), '1. One', 'v1.0 @index offset item 0');
    assertEq(unwrapVal(getValue(items[1].props)['text']), '2. Two', 'v1.0 @index offset item 1');

    // Outbound v1.0 action envelope
    const outbound10 = wireClone(
      toOutboundActionMessage(
        {
          name: 'save',
          surfaceId: 's10',
          sourceComponentId: 'saveBtn',
          timestamp: '2026-01-01T00:00:00.000Z',
          context: {'id': 7},
          userMessage: 'Saved',
          catalogId: v1Cat.id,
          metadata: {'extensions': {'req': 'r1'}},
        },
        '1.0',
      ),
    );
    assertEq(outbound10['version'], '1.0', 'v1.0 outbound action version');
    const actBody = outbound10['action'] as Record<string, unknown>;
    assertEq(actBody['name'], 'save', 'v1.0 outbound action name');
    assertEq(actBody['userMessage'], 'Saved', 'v1.0 outbound action userMessage');
    assertEq(actBody['catalogId'], v1Cat.id, 'v1.0 outbound action catalogId');

    // Error envelope mapping
    const errMsg = wireClone(
      mapErrorToRendererMessage(new Error('bad payload'), {
        version: '1.0',
        surfaceId: 's10',
        actionType: 'updateComponents',
      }),
    );
    assertEq(errMsg['version'], '1.0', 'v1.0 error envelope version');
    const errBody = errMsg['error'] as Record<string, unknown>;
    assertEq(errBody['code'], 'INTERNAL_ERROR', 'v1.0 error code');
    assertEq(errBody['surfaceId'], 's10', 'v1.0 error surfaceId');
    assertEq(errBody['message'], 'bad payload', 'v1.0 error message');

    // PayloadValidator catches invalid component payloads
    const validator = new PayloadValidator(v1Cat);
    let threw = false;
    try {
      validator.validateComponent(
        parseJson('{"id":"bad","component":"Text"}') as Record<string, unknown>,
      );
    } catch {
      threw = true;
    }
    assertOk(threw, 'PayloadValidator must reject Text missing required text prop');

    // getRendererDataModel & getRendererCapabilities
    const rdm = wireClone(processor.getRendererDataModel('1.0'));
    assertEq(rdm['version'], '1.0', 'v1.0 getRendererDataModel version');
    const caps = wireClone(
      processor.getRendererCapabilities({versions: ['1.0'], includeInlineCatalogs: true}),
    );
    const v1Caps = caps['1.0'] as Record<string, unknown>;
    assertOk(Array.isArray(v1Caps['supportedCatalogIds']), 'v1.0 supportedCatalogIds');
  });

  // 5. bindHostAccessibility, setHostAccessibilityAttributes, and resolveAccessibilityProps.
  await runCase(
    'bindHostAccessibility (aria-live, aria-hidden, inert, label, description, validation)',
    () => {
      const v1Cat = new Catalog(
        'https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json',
        '1.0',
        V1_BASIC_COMPONENTS,
        V1_BASIC_FUNCTIONS,
        BasicCatalogThemeSchema,
      );
      const processor = new MessageProcessor([v1Cat], undefined, {
        validationConfig: STRICT_VALIDATION,
      });
      processor.processMessages(
        parseJson(
          JSON.stringify([
            {
              'version': '1.0',
              'createSurface': {
                'surfaceId': 'a11y',
                'catalogId': 'https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json',
                'dataModel': {'isHidden': false, 'fieldVal': ''},
                'components': [
                  {
                    'id': 'root',
                    'component': 'TextField',
                    'label': 'Email',
                    'value': {'@path': '/fieldVal'},
                    '@accessibility': {
                      'label': 'Status field',
                      'description': 'Announces status updates',
                      'live': 'polite',
                      'hidden': {'@path': '/isHidden'},
                    },
                    '@checks': [
                      {
                        'condition': {
                          '@call': 'required',
                          'args': {'value': {'@path': '/fieldVal'}},
                        },
                        'message': 'Field is required',
                      },
                    ],
                  },
                ],
              },
            },
          ]),
        ) as never[],
      );

      const surface = processor.getSurfaces().get('a11y');
      assertOk(surface, 'a11y surface created');
      const resolver = new NodeResolver(surface);
      const node = getValue(resolver.rootNode);
      assertOk(node, 'a11y root node resolved');

      const resolvedA11y = resolveAccessibilityProps(getValue(node.props));
      assertOk(resolvedA11y, 'resolveAccessibilityProps should find @accessibility');

      const hostEl = document.createElement('div');
      const targetEl = document.createElement('input');
      const errorsEl = document.createElement('div');
      const targets = createAccessibilityTargets();
      setValue(targets.target, targetEl);
      setValue(targets.errors, errorsEl);

      const cleanup = bindHostAccessibility(hostEl, node, targets);
      assertEq(hostEl.getAttribute('aria-live'), 'polite', 'initial aria-live');
      assertEq(hostEl.getAttribute('aria-hidden'), 'false', 'initial aria-hidden');
      assertEq(hostEl.hasAttribute('inert'), false, 'initial inert');
      assertEq(targetEl.getAttribute('aria-label'), 'Status field', 'initial aria-label');
      assertEq(
        targetEl.getAttribute('aria-description'),
        'Announces status updates',
        'initial aria-description',
      );
      assertEq(
        targetEl.getAttribute('aria-invalid'),
        'true',
        'initial aria-invalid when check fails',
      );
      assertEq(
        targetEl.getAttribute('aria-describedby'),
        `${node.id}-error`,
        'initial aria-describedby',
      );

      // Mutate data model reactively
      processor.processMessages(
        parseJson(
          JSON.stringify([
            {
              'version': '1.0',
              'updateComponents': {
                'surfaceId': 'a11y',
                'components': [
                  {
                    'id': 'root',
                    'component': 'TextField',
                    'label': 'Email',
                    'value': {'@path': '/fieldVal'},
                    '@accessibility': {
                      'label': 'Status field',
                      'description': 'Announces status updates',
                      'live': 'assertive',
                      'hidden': {'@path': '/isHidden'},
                    },
                    '@checks': [
                      {
                        'condition': {
                          '@call': 'required',
                          'args': {'value': {'@path': '/fieldVal'}},
                        },
                        'message': 'Field is required',
                      },
                    ],
                  },
                ],
              },
            },
            {
              'version': '1.0',
              'updateDataModel': {'surfaceId': 'a11y', 'path': '/isHidden', 'value': true},
            },
            {
              'version': '1.0',
              'updateDataModel': {'surfaceId': 'a11y', 'path': '/fieldVal', 'value': 'a@b.com'},
            },
          ]),
        ) as never[],
      );
      assertEq(hostEl.getAttribute('aria-live'), 'assertive', 'updated aria-live');
      assertEq(hostEl.getAttribute('aria-hidden'), 'true', 'updated aria-hidden');
      assertEq(hostEl.hasAttribute('inert'), true, 'updated inert');
      assertEq(
        targetEl.getAttribute('aria-invalid'),
        null,
        'cleared aria-invalid after valid value',
      );

      cleanup();
      assertEq(hostEl.getAttribute('aria-live'), null, 'cleanup removed aria-live');
      assertEq(targetEl.getAttribute('aria-label'), null, 'cleanup removed aria-label');

      // Direct setHostAccessibilityAttributes check with raw parsed JSON object
      const directEl = document.createElement('div');
      setHostAccessibilityAttributes(
        directEl,
        parseJson('{"live":"polite","hidden":true}') as never,
      );
      assertEq(directEl.getAttribute('aria-live'), 'polite', 'direct aria-live');
      assertEq(directEl.getAttribute('aria-hidden'), 'true', 'direct aria-hidden');
      assertEq(directEl.hasAttribute('inert'), true, 'direct inert');
    },
  );

  // 6. v1.0 RPC (callRendererFunction, agentFunctionResponse, callAgentFunction, reactive routing).
  await runCase(
    'v1.0 RPC (callRendererFunction, agentFunctionResponse, callAgentFunction)',
    async () => {
      const addNumsApi = {
        name: 'addNums',
        returnType: 'number' as const,
        allowedCallers: 'rendererOrAgent' as const,
        schema: z.object({'x': z.number(), 'y': z.number()}).strict(),
      };
      const addNumsImpl = createFunctionImplementation(addNumsApi, args => {
        const a = args as unknown as Record<string, unknown>;
        return Number(a['x']) + Number(a['y']);
      });

      const remoteGreetApi = {
        name: 'remoteGreet',
        returnType: 'string' as const,
        schema: z.object({'who': z.string()}).strict(),
      };
      const rpcCat = new Catalog('test:rpc', '1.0', V1_BASIC_COMPONENTS, [
        ...V1_BASIC_FUNCTIONS,
        addNumsImpl,
        remoteGreetApi,
      ]);
      const outbound: Array<Record<string, unknown>> = [];
      const processor = new MessageProcessor([rpcCat], undefined, {
        validationConfig: STRICT_VALIDATION,
        outboundListener: msg => {
          outbound.push(wireClone(msg));
        },
      });

      // Create surface + invoke callRendererFunction through MessageProcessor
      processor.processMessages(
        parseJson(
          JSON.stringify([
            {
              'version': '1.0',
              'createSurface': {
                'surfaceId': 'rpcSurf',
                'catalogId': 'test:rpc',
                'components': [
                  {
                    'id': 'root',
                    'component': 'Text',
                    'text': {
                      '@call': 'remoteGreet',
                      'args': {'who': 'Closure'},
                    },
                  },
                ],
              },
            },
            {
              'version': '1.0',
              'callRendererFunction': {
                'surfaceId': 'rpcSurf',
                'functionCallId': 'fc-add-1',
                'callFunction': {
                  '@call': 'addNums',
                  'catalogId': 'test:rpc',
                  'args': {'x': 17, 'y': 25},
                },
              },
            },
          ]),
        ) as never[],
      );

      // Wait microtasks for async RPC execution
      await new Promise(resolve => setTimeout(resolve, 20));

      const respMsg = outbound.find(m => 'rendererFunctionResponse' in m);
      assertOk(respMsg, `expected rendererFunctionResponse in ${JSON.stringify(outbound)}`);
      assertEq(respMsg['version'], '1.0', 'rendererFunctionResponse version');
      const respBody = respMsg['rendererFunctionResponse'] as Record<string, unknown>;
      assertEq(respBody['functionCallId'], 'fc-add-1', 'rendererFunctionResponse functionCallId');
      assertEq(respBody['value'], 42, 'rendererFunctionResponse value');

      // Trigger reactive UI binding to undeclared agent function (`remoteGreet`)
      const surface = processor.getSurfaces().get('rpcSurf');
      assertOk(surface, 'rpcSurf created');
      const resolver = new NodeResolver(surface);
      const rootNode = getValue(resolver.rootNode);
      assertOk(rootNode, 'rpcSurf root node resolved');
      // Touch props to initiate the agent function call
      void getValue(rootNode.props);
      await new Promise(resolve => setTimeout(resolve, 20));

      const callAgentMsg = outbound.find(m => 'callAgentFunction' in m);
      assertOk(callAgentMsg, `expected callAgentFunction in ${JSON.stringify(outbound)}`);
      assertEq(callAgentMsg['version'], '1.0', 'callAgentFunction version');
      const callBody = callAgentMsg['callAgentFunction'] as Record<string, unknown>;
      assertEq(callBody['surfaceId'], 'rpcSurf', 'callAgentFunction surfaceId');
      const cf = callBody['callFunction'] as Record<string, unknown>;
      assertEq(cf['@call'], 'remoteGreet', 'callAgentFunction @call');
      assertEq((cf['args'] as Record<string, unknown>)['who'], 'Closure', 'callAgentFunction args');
      const agentCallId = String(callBody['functionCallId']);

      // Feed agentFunctionResponse back through MessageProcessor
      processor.processMessages(
        parseJson(
          JSON.stringify([
            {
              'version': '1.0',
              'agentFunctionResponse': {
                'functionCallId': agentCallId,
                'value': 'Hello Closure!',
              },
            },
          ]),
        ) as never[],
      );
      await new Promise(resolve => setTimeout(resolve, 20));
      assertEq(
        unwrapVal(getValue(rootNode.props)['text']),
        'Hello Closure!',
        'reactive agent function response propagated to ComponentNode',
      );

      // Direct RpcHandler error path (agentFunctionResponse with error)
      const directOutbound: Array<Record<string, unknown>> = [];
      const handler = new RpcHandler(
        [rpcCat as unknown as Catalog<ComponentApi, FunctionImplementation>],
        msg => {
          directOutbound.push(wireClone(msg));
        },
      );
      const pendingErr = handler.callAgentFunction(
        'rpcSurf',
        parseJson('{"@call":"failingFn","args":{"k":1}}') as FunctionCall,
        {functionCallId: 'fc-err-1'},
      );
      handler.handleAgentFunctionResponse(
        parseJson(
          '{"version":"1.0","agentFunctionResponse":{"functionCallId":"fc-err-1","error":{"code":"EXECUTION_ERROR","message":"boom"}}}',
        ) as AgentFunctionResponseMessage,
      );
      let caughtErr: unknown;
      try {
        await pendingErr;
      } catch (e) {
        caughtErr = e;
      }
      assertOk(caughtErr instanceof A2uiRpcError, 'agent error rejects with A2uiRpcError');
      assertEq(caughtErr.code, 'EXECUTION_ERROR', 'agent error code');
      assertEq(caughtErr.rawMessage, 'boom', 'agent error rawMessage');

      // Direct RpcHandler handleCallRendererFunction error response (disallowed caller)
      const deniedResp = wireClone(
        await handler.handleCallRendererFunction(
          parseJson(
            '{"version":"1.0","callRendererFunction":{"surfaceId":"rpcSurf","functionCallId":"fc-deny","callFunction":{"@call":"formatString","catalogId":"test:rpc","args":{"value":"hi"}}}}',
          ) as CallRendererFunctionMessage,
          new DataContext(surface, '/'),
        ),
      );
      const deniedBody = deniedResp['rendererFunctionResponse'] as Record<string, unknown>;
      const deniedErr = deniedBody['error'] as Record<string, unknown>;
      assertEq(deniedErr['code'], 'INVALID_FUNCTION_CALL', 'denied caller error code');
    },
  );

  // 7. Catalog.fromJson() / Catalog.toJson() / validationSchema / BasicCatalogThemeSchema.
  await runCase(
    'Catalog.fromJson(), Catalog.toJson(), validationSchema, and BasicCatalogThemeSchema',
    () => {
      const catalogs = host['catalogs'] as NamedJsonFixture;
      const basicV1Raw = parseJson(catalogs['basic_v1']) as Record<string, unknown>;
      const loadedV1 = Catalog.fromJson(basicV1Raw);
      assertEq(loadedV1.id, basicV1Raw['catalogId'], 'v1 fromJson catalogId');
      assertEq(loadedV1.components.size, 18, 'v1 fromJson component count');
      assertOk(
        loadedV1.functions.size >= 14,
        `v1 fromJson function count (${loadedV1.functions.size})`,
      );
      assertOk(
        loadedV1.componentRefMap['Column']?.listRefs.has('children'),
        'v1 fromJson Column.children listRef detected',
      );
      assertOk(
        loadedV1.componentRefMap['Card']?.singleRefs.has('child'),
        'v1 fromJson Card.child singleRef detected',
      );

      // Published catalog parity: v1BasicCatalog.toJson() matches catalogs/basic/v1/catalog.json.
      const exportedV1 = wireClone(v1BasicCatalog.toJson());
      const normExported = JSON.stringify(normalizeSetArrays(exportedV1));
      const normPublished = JSON.stringify(normalizeSetArrays(basicV1Raw));
      assertEq(
        normExported,
        normPublished,
        'v1BasicCatalog.toJson() must match published catalog.json',
      );

      // Round-trip loadedV1 -> toJson() -> fromJson().
      const roundTrippedV1 = Catalog.fromJson(wireClone(loadedV1.toJson()));
      assertEq(roundTrippedV1.components.size, 18, 'v1 round-trip component count');

      // Load v0.9 basic, v0.9 minimal, and mcp v1 catalogs via fromJson().
      const basicV09Raw = parseJson(catalogs['basic_v0_9']) as Record<string, unknown>;
      const loadedV09 = Catalog.fromJson(basicV09Raw);
      assertEq(loadedV09.components.size, 18, 'v0.9 fromJson component count');
      const exportedV09 = wireClone(v09BasicCatalog.toJson());
      assertEq(exportedV09['catalogId'], basicV09Raw['catalogId'], 'v0.9 toJson catalogId');
      assertOk(
        Catalog.fromJson(exportedV09).components.size === 18,
        'v0.9 toJson round-trip component count',
      );

      const mcpV1Raw = parseJson(catalogs['mcp_v1']) as Record<string, unknown>;
      const loadedMcp = Catalog.fromJson(mcpV1Raw);
      assertOk(loadedMcp.components.size > 0, 'mcp v1 fromJson loaded components');

      // validationSchema retains JSON Schema keys
      const vSchema = wireClone(v1BasicCatalog.validationSchema);
      assertOk(typeof vSchema['$schema'] === 'string', 'validationSchema $schema');
      assertOk(vSchema['$defs'] && typeof vSchema['$defs'] === 'object', 'validationSchema $defs');

      // Custom code-defined Zod catalog (non-spec-annotated) toJson() & validationSchema
      const customCat = new Catalog(
        'https://example.com/custom.json',
        '1.0',
        [
          {
            name: 'Badge',
            schema: z.object({'label': z.string(), 'count': z.number().int().optional()}).strict(),
          },
        ],
        [],
      );
      const customDoc = wireClone(customCat.toJson());
      const badgeSchema = (customDoc['components'] as Record<string, Record<string, unknown>>)[
        'Badge'
      ];
      const badgeProps = badgeSchema?.['properties'] as
        | Record<string, Record<string, unknown>>
        | undefined;
      assertEq(badgeSchema?.['type'], 'object', 'custom Zod component type');
      assertEq(badgeProps?.['label']?.['type'], 'string', 'custom Zod component label.type');
      assertEq(badgeProps?.['count']?.['type'], 'integer', 'custom Zod component count.type');

      // BasicCatalogThemeSchema validates AND rejects bad primaryColor (despite .passthrough()).
      const validTheme = BasicCatalogThemeSchema.safeParse(
        parseJson(
          '{"primaryColor":"#00BFFF","iconUrl":"https://example.com/i.png","agentDisplayName":"Bot"}',
        ),
      );
      assertOk(validTheme.success, 'valid BasicCatalogThemeSchema');
      const invalidTheme = BasicCatalogThemeSchema.safeParse(
        parseJson('{"primaryColor":"not-a-valid-css-color"}'),
      );
      assertOk(!invalidTheme.success, 'BasicCatalogThemeSchema must reject invalid primaryColor');
    },
  );

  // 8. Basic Catalog v1 functions & validation result wire shapes.
  await runCase('Basic Catalog v1 functions (validation, formatting, logical, @index)', () => {
    const v1Cat = new Catalog(
      'https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json',
      '1.0',
      V1_BASIC_COMPONENTS,
      V1_BASIC_FUNCTIONS,
      BasicCatalogThemeSchema,
    );
    const processor = new MessageProcessor([v1Cat], undefined, {
      validationConfig: STRICT_VALIDATION,
    });
    processor.processMessages(
      parseJson(
        JSON.stringify([
          {
            'version': '1.0',
            'createSurface': {
              'surfaceId': 'fnSurf',
              'catalogId': v1Cat.id,
              'dataModel': {'user': 'Ada', 'amount': 1234.56},
            },
          },
        ]),
      ) as never[],
    );
    const surface = processor.getSurfaces().get('fnSurf')!;
    const ctx = new DataContext(surface, '/');

    const reqFail = wireClone(
      ctx.resolveDynamicValue(parseJson('{"@call":"required","args":{"value":""}}')),
    );
    assertEq(reqFail['valid'], false, 'required("") valid=false');
    assertOk(typeof reqFail['message'] === 'string', 'required("") has message');

    const emailFail = wireClone(
      ctx.resolveDynamicValue(parseJson('{"@call":"email","args":{"value":"bad-email"}}')),
    );
    assertEq(emailFail['valid'], false, 'email invalid');
    assertEq(emailFail['code'], 'INVALID_EMAIL', 'email error code');
    assertEq(emailFail['severity'], 'error', 'email error severity');

    const lenFail = wireClone(
      ctx.resolveDynamicValue(parseJson('{"@call":"length","args":{"value":"hi","min":5}}')),
    );
    assertEq(lenFail['valid'], false, 'length min fail');

    const numOk = wireClone(
      ctx.resolveDynamicValue(
        parseJson('{"@call":"numeric","args":{"value":"42","min":10,"max":100}}'),
      ),
    );
    assertEq(numOk['valid'], true, 'numeric with string value');

    const regexOk = wireClone(
      ctx.resolveDynamicValue(
        parseJson('{"@call":"regex","args":{"value":"abc123","pattern":"^[a-z]+[0-9]+$"}}'),
      ),
    );
    assertEq(regexOk['valid'], true, 'regex valid');

    assertEq(
      ctx.resolveDynamicValue(
        parseJson(
          '{"@call":"and","args":{"values":[{"@call":"required","args":{"value":"x"}},true]}}',
        ),
      ),
      true,
      'and coerces ValidationResult',
    );
    assertEq(
      ctx.resolveDynamicValue(
        parseJson(
          '{"@call":"or","args":{"values":[{"@call":"required","args":{"value":""}},true]}}',
        ),
      ),
      true,
      'or coerces ValidationResult',
    );
    assertEq(
      ctx.resolveDynamicValue(
        parseJson('{"@call":"not","args":{"value":{"@call":"required","args":{"value":""}}}}'),
      ),
      true,
      'not coerces ValidationResult',
    );
    assertEq(
      ctx.resolveDynamicValue(
        parseJson(
          '{"@call":"formatNumber","args":{"value":1234.567,"decimals":1,"grouping":true}}',
        ),
      ),
      '1,234.6',
      'formatNumber',
    );
    assertEq(
      ctx.resolveDynamicValue(
        parseJson('{"@call":"formatCurrency","args":{"value":99.5,"currency":"USD","decimals":2}}'),
      ),
      '$99.50',
      'formatCurrency',
    );
    assertEq(
      ctx.resolveDynamicValue(
        parseJson(
          '{"@call":"formatDate","args":{"value":"2026-07-04T09:05:00Z","format":"MMM d, yyyy"}}',
        ),
      ),
      'Jul 4, 2026',
      'formatDate',
    );
    assertEq(
      ctx.resolveDynamicValue(
        parseJson('{"@call":"pluralize","args":{"value":2,"one":"1 cat","other":"cats"}}'),
      ),
      'cats',
      'pluralize',
    );
    assertEq(
      ctx.resolveDynamicValue(
        parseJson('{"@call":"formatString","args":{"value":"Hi ${/user}!"}}'),
      ),
      'Hi Ada!',
      'formatString interpolation',
    );
  });

  // 9. ALL Basic Catalog v1 examples processed & resolved end-to-end.
  await runCase('all Basic Catalog v1 examples process & resolve under Closure ADVANCED', () => {
    const v1Examples = host['v1Examples'] as NamedJsonFixture;
    const names = Object.keys(v1Examples).sort();
    assertOk(names.length > 0, 'expected v1 examples');
    const v1Cat = new Catalog(
      'https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json',
      '1.0',
      V1_BASIC_COMPONENTS,
      V1_BASIC_FUNCTIONS,
      BasicCatalogThemeSchema,
    );

    let totalNodes = 0;
    let totalChildRefs = 0;
    for (const name of names) {
      const msgs = parseJson(v1Examples[name]) as unknown[];
      const processor = new MessageProcessor([v1Cat], undefined, {
        validationConfig: {
          ...STRICT_VALIDATION,
          allowOrphanComponents: true,
          allowDanglingReferences: true,
        },
      });
      processor.processMessages(msgs as never[]);
      const surfaces = Array.from(processor.getSurfaces().values());
      assertOk(surfaces.length > 0, `${name}: expected at least 1 surface`);
      for (const surface of surfaces) {
        const resolver = new NodeResolver(surface);
        const root = getValue(resolver.rootNode);
        assertOk(root, `${name}: root node did not resolve`);
        const stats = {nodes: 0, childRefs: 0};
        walkComponentTree(root, new Set(), stats);
        assertOk(stats.nodes >= 1, `${name}: expected resolved nodes`);
        // Exercise nodePropsToControllerProps as used by universal elements
        const controllerProps = nodePropsToControllerProps(root, getValue(root.props));
        assertOk(
          controllerProps && typeof controllerProps === 'object',
          `${name}: controllerProps failed`,
        );
        totalNodes += stats.nodes;
        totalChildRefs += stats.childRefs;
      }
    }
    assertOk(
      totalNodes > names.length,
      `expected >${names.length} resolved nodes, got ${totalNodes}`,
    );
    assertOk(
      totalChildRefs > 0,
      `expected resolved ComponentNode child refs, got ${totalChildRefs}`,
    );
  });

  // 10. ALL Basic Catalog v0.9 examples processed & resolved end-to-end.
  await runCase('all Basic Catalog v0.9 examples process & resolve under Closure ADVANCED', () => {
    const v09Examples = host['v09Examples'] as NamedJsonFixture;
    const names = Object.keys(v09Examples).sort();
    assertOk(names.length > 0, 'expected v0.9 examples');
    const v09Cat = new Catalog(
      'https://a2ui.org/specification/v0_9/catalogs/basic/catalog.json',
      'v0.9',
      V09_BASIC_COMPONENTS,
      V09_BASIC_FUNCTIONS,
      V09_THEME_SCHEMA,
    );

    let totalChildRefs = 0;
    for (const name of names) {
      const msgs = parseJson(v09Examples[name]) as unknown[];
      const processor = new MessageProcessor([v09Cat], undefined, {
        validationConfig: {
          ...STRICT_VALIDATION,
          allowOrphanComponents: true,
          allowDanglingReferences: true,
          allowUnknownElements: true,
        },
      });
      processor.processMessages(msgs as never[]);
      const surfaces = Array.from(processor.getSurfaces().values());
      assertOk(surfaces.length > 0, `${name}: expected at least 1 surface`);
      for (const surface of surfaces) {
        const resolver = new NodeResolver(surface);
        const root = getValue(resolver.rootNode);
        assertOk(root, `${name}: root node did not resolve`);
        const stats = {nodes: 0, childRefs: 0};
        walkComponentTree(root, new Set(), stats);
        totalChildRefs += stats.childRefs;
      }
    }
    assertOk(totalChildRefs > 0, `expected resolved v0.9 child refs, got ${totalChildRefs}`);
  });

  // 11. Universal Basic Catalog custom elements render under Closure ADVANCED.
  await runCase(
    'universal Basic Catalog custom elements render under Closure ADVANCED',
    async () => {
      v1BasicCatalog.components.forEach(c => registerUniversalElement(c));
      const processor = new MessageProcessor([v1BasicCatalog], undefined, {
        validationConfig: STRICT_VALIDATION,
      });
      processor.processMessages(
        parseJson(
          JSON.stringify([
            {
              'version': '1.0',
              'createSurface': {
                'surfaceId': 'univ',
                'catalogId': v1BasicCatalog.id,
                'dataModel': {'title': 'Universal OK', 'checked': true, 'selected': ['a']},
                'components': [
                  {
                    'id': 'root',
                    'component': 'Column',
                    'justify': 'center',
                    'align': 'stretch',
                    'children': ['card1', 'tf1', 'cp1', 'cb1'],
                  },
                  {
                    'id': 'card1',
                    'component': 'Card',
                    'child': 'txt1',
                  },
                  {
                    'id': 'txt1',
                    'component': 'Text',
                    'text': {'@path': '/title'},
                    'variant': 'caption',
                    '@accessibility': {'label': 'Heading label', 'live': 'polite'},
                  },
                  {
                    'id': 'tf1',
                    'component': 'TextField',
                    'label': 'Name',
                    'value': {'@path': '/title'},
                  },
                  {
                    'id': 'cp1',
                    'component': 'ChoicePicker',
                    'label': 'Pick',
                    'value': {'@path': '/selected'},
                    'options': [
                      {'label': 'Alpha', 'value': 'a'},
                      {'label': 'Beta', 'value': 'b'},
                    ],
                  },
                  {
                    'id': 'cb1',
                    'component': 'CheckBox',
                    'label': 'Accept',
                    'value': {'@path': '/checked'},
                  },
                ],
              },
            },
          ]),
        ) as never[],
      );
      const surface = processor.getSurfaces().get('univ');
      assertOk(surface, 'univ surface created');

      async function mountAndRender(
        tagName: string,
        componentId: string,
      ): Promise<A2uiWebComponentElement> {
        const el = document.createElement(tagName) as A2uiWebComponentElement;
        document.body.appendChild(el);
        el.context = new ComponentContext(surface!, componentId);
        const maybeLit = el as unknown as {updateComplete?: Promise<boolean>};
        if (maybeLit.updateComplete) {
          await maybeLit.updateComplete;
        }
        await new Promise(r => setTimeout(r, 0));
        return el;
      }

      const tagOf = (name: string): string => {
        const impl = v1BasicCatalog.components.get(name);
        assertOk(impl, `v1BasicCatalog missing ${name}`);
        return impl.tagName;
      };

      const txtEl = await mountAndRender(tagOf('Text'), 'txt1');
      assertOk(
        txtEl.textContent?.includes('Universal OK'),
        `Text should render Universal OK, got ${JSON.stringify(txtEl.innerHTML)}`,
      );
      assertEq(txtEl.getAttribute('aria-live'), 'polite', 'Text aria-live');
      txtEl.remove();

      const tfEl = await mountAndRender(tagOf('TextField'), 'tf1');
      assertOk(
        tfEl.innerHTML.includes('Name'),
        `TextField should render label Name, got ${JSON.stringify(tfEl.innerHTML)}`,
      );
      tfEl.remove();

      const cpEl = await mountAndRender(tagOf('ChoicePicker'), 'cp1');
      assertOk(
        cpEl.textContent?.includes('Alpha') && cpEl.textContent?.includes('Beta'),
        `ChoicePicker should render Alpha & Beta, got ${JSON.stringify(cpEl.textContent)}`,
      );
      cpEl.remove();

      const cbEl = await mountAndRender(tagOf('CheckBox'), 'cb1');
      assertOk(
        cbEl.textContent?.includes('Accept'),
        `CheckBox should render Accept, got ${JSON.stringify(cbEl.textContent)}`,
      );
      cbEl.remove();
    },
  );

  return results;
}

(globalThis as Record<string, unknown>)['__runA2uiClosureTests'] = runSuites;

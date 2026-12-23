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

import assert from 'node:assert/strict';
import {mkdtempSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {describe, it} from 'node:test';
import {basicCatalog} from '@a2ui/web_core/catalogs/basic/v1';
import type {AgentToRendererMessage} from '@a2ui/web_core/v1_0';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {z} from 'zod';
import {ACTION_TOOL_NAME, DEFAULT_RESOURCE_URI} from '../../contract/index.js';
import {createA2uiApp, type A2uiApp, type A2uiAppOptions} from './create_a2ui_app.js';

const CATALOG_SCHEMA = {
  catalogs: {[basicCatalog.id]: basicCatalog.validationSchema},
};

const HTML = '<!doctype html><title>A2UI</title>';

function kpiView(value: string, variant = 'body'): AgentToRendererMessage[] {
  return [
    {
      version: '1.0',
      createSurface: {
        surfaceId: 'main',
        catalogId: basicCatalog.id,
        components: [
          {id: 'root', component: 'Column', children: ['kpi_value']},
          {id: 'kpi_value', component: 'Text', text: value, variant},
        ],
      },
    },
  ] as AgentToRendererMessage[];
}

function kpiUpdate(value: string): AgentToRendererMessage[] {
  return [
    {
      version: '1.0',
      updateComponents: {
        surfaceId: 'main',
        components: [{id: 'kpi_value', component: 'Text', text: value}],
      },
    },
  ];
}

/** Creates a server with an A2UI app, lets `setUp` register tools, and connects a client. */
async function connect(
  setUp: (app: A2uiApp) => void = () => {},
  options: Partial<A2uiAppOptions> = {},
) {
  const server = new McpServer({name: 'test-server', version: '1.0.0'});
  const app = createA2uiApp(server, {
    html: {text: HTML},
    catalogSchema: CATALOG_SCHEMA,
    ...options,
  });
  setUp(app);
  const client = new Client({name: 'test-client', version: '1.0.0'});
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return {app, client};
}

function textOf(result: Record<string, unknown>): string {
  const [first] = result['content'] as Array<{type: string; text: string}>;
  return first.text;
}

function registerKpiTool(app: A2uiApp) {
  app.tool(
    'show_kpi',
    {
      title: 'Show KPI',
      description: 'Shows a KPI.',
      inputSchema: {value: z.string(), variant: z.string().optional()},
      annotations: {readOnlyHint: true},
    },
    ({value, variant}) => ({text: `The KPI is ${value}.`, a2ui: kpiView(value, variant)}),
  );
}

describe('createA2uiApp', () => {
  describe('resource', () => {
    it('serves the app HTML with the MCP Apps MIME type and CSP metadata', async () => {
      const {client} = await connect(() => {}, {
        csp: {
          resourceDomains: ['https://cdn.example.com'],
          connectDomains: ['https://api.example.com'],
        },
        prefersBorder: true,
      });
      const {resources} = await client.listResources();
      assert.equal(resources.length, 1);
      assert.equal(resources[0].uri, DEFAULT_RESOURCE_URI);
      assert.equal(resources[0].name, 'A2UI app');
      assert.equal(resources[0].mimeType, 'text/html;profile=mcp-app');

      const {contents} = await client.readResource({uri: DEFAULT_RESOURCE_URI});
      assert.deepEqual(contents, [
        {
          uri: DEFAULT_RESOURCE_URI,
          mimeType: 'text/html;profile=mcp-app',
          text: HTML,
          _meta: {
            ui: {
              csp: {
                resourceDomains: ['https://cdn.example.com'],
                connectDomains: ['https://api.example.com'],
              },
              prefersBorder: true,
            },
          },
        },
      ]);
    });

    it('declares an empty CSP by default', async () => {
      const {client} = await connect();
      const {contents} = await client.readResource({uri: DEFAULT_RESOURCE_URI});
      assert.deepEqual(contents[0]._meta, {ui: {csp: {}}});
    });

    it('uses the configured resource URI and name', async () => {
      const {app, client} = await connect(() => {}, {
        resourceUri: 'ui://sql/app.html',
        resourceName: 'SQL explorer',
      });
      assert.equal(app.resourceUri, 'ui://sql/app.html');
      const {resources} = await client.listResources();
      assert.deepEqual(
        resources.map(({uri, name}) => ({uri, name})),
        [{uri: 'ui://sql/app.html', name: 'SQL explorer'}],
      );
    });

    it('reads the HTML file again on every resource read', async () => {
      const path = join(mkdtempSync(join(tmpdir(), 'a2ui-embed-')), 'app.html');
      writeFileSync(path, '<p>v1</p>');
      const {client} = await connect(() => {}, {html: path});
      const read = async () =>
        ((await client.readResource({uri: DEFAULT_RESOURCE_URI})).contents[0] as {text: string})
          .text;
      assert.equal(await read(), '<p>v1</p>');
      writeFileSync(path, '<p>v2</p>');
      assert.equal(await read(), '<p>v2</p>');
    });

    it('rejects an invalid catalog schema when the app is created', () => {
      const server = new McpServer({name: 'test-server', version: '1.0.0'});
      assert.throws(
        () =>
          createA2uiApp(server, {
            html: {text: HTML},
            catalogSchema: {catalogs: {}},
          }),
        /has no catalogs/,
      );
    });
  });

  describe('tool', () => {
    it('links the tool to the app resource', async () => {
      const {client} = await connect(registerKpiTool);
      const {tools} = await client.listTools();
      assert.deepEqual(
        tools.map(tool => tool.name),
        ['show_kpi'],
      );
      const [tool] = tools;
      assert.equal(tool.title, 'Show KPI');
      assert.equal(tool.description, 'Shows a KPI.');
      assert.deepEqual(tool.annotations, {readOnlyHint: true});
      assert.deepEqual(tool._meta, {
        ui: {resourceUri: DEFAULT_RESOURCE_URI},
        'ui/resourceUri': DEFAULT_RESOURCE_URI,
      });
      assert.deepEqual(Object.keys(tool.inputSchema.properties ?? {}), ['value', 'variant']);
    });

    it('keeps the tool metadata it is given', async () => {
      const {client} = await connect(app =>
        app.tool(
          'show',
          {description: 'Shows.', _meta: {owner: 'sql', ui: {visibility: ['model', 'app']}}},
          () => ({text: 'Shown.'}),
        ),
      );
      const [tool] = (await client.listTools()).tools;
      assert.deepEqual(tool._meta, {
        owner: 'sql',
        ui: {visibility: ['model', 'app'], resourceUri: DEFAULT_RESOURCE_URI},
        'ui/resourceUri': DEFAULT_RESOURCE_URI,
      });
    });

    it('returns the summary as content and the A2UI as structured content', async () => {
      const {client} = await connect(registerKpiTool);
      const result = await client.callTool({name: 'show_kpi', arguments: {value: '42'}});
      assert.deepEqual(result.content, [{type: 'text', text: 'The KPI is 42.'}]);
      assert.equal(result.isError, undefined);
      assert.deepEqual(result.structuredContent, {
        a2ui: {messages: kpiView('42')},
      });
    });

    it('returns a text-only result when the handler returns no A2UI', async () => {
      const {client} = await connect(app =>
        app.tool('count', {description: 'Counts.'}, args => {
          // @ts-expect-error -- omitting inputSchema leaves args as an empty object shape.
          void args.typo;
          return {text: '3 rows.'};
        }),
      );
      const result = await client.callTool({name: 'count', arguments: {}});
      assert.deepEqual(result.content, [{type: 'text', text: '3 rows.'}]);
      assert.equal(result.structuredContent, undefined);
    });

    it('turns invalid A2UI into an error result naming the component and property', async () => {
      const {client} = await connect(registerKpiTool);
      const result = await client.callTool({
        name: 'show_kpi',
        arguments: {value: '42', variant: 'huge'},
      });
      assert.equal(result.isError, true);
      assert.equal(result.structuredContent, undefined);
      assert.equal(
        textOf(result),
        'Tool "show_kpi" returned invalid A2UI, so nothing was rendered:\n' +
          '- Component "kpi_value" (Text): property "variant" must be one of "caption", "body"',
      );
    });

    it('turns a handler exception into an error result', async () => {
      const {client} = await connect(app =>
        app.tool('fail', {description: 'Fails.'}, () => {
          throw new Error('no such table: sales');
        }),
      );
      const result = await client.callTool({name: 'fail', arguments: {}});
      assert.equal(result.isError, true);
      assert.equal(textOf(result), 'Tool "fail" failed: no such table: sales');
    });

    it('reserves the action tool name', async () => {
      await connect(app => {
        assert.throws(
          () => app.tool(ACTION_TOOL_NAME, {description: 'x'}, () => ({text: ''})),
          /reserved/,
        );
      });
    });
  });

  describe('actions', () => {
    function setUpActions(app: A2uiApp) {
      registerKpiTool(app);
      app.action(
        'refresh',
        {description: 'Refreshes the KPI.', argsSchema: {value: z.string()}},
        ({value}, {surfaceId, sourceComponentId}) => ({
          text: `Refreshed ${surfaceId} from ${sourceComponentId}.`,
          a2ui: kpiUpdate(value),
        }),
      );
      app.action('break', {argsSchema: {}}, () => ({
        a2ui: [
          {
            version: '1.0',
            updateComponents: {
              surfaceId: 'main',
              components: [{id: 'kpi_value', component: 'Text', text: 1}],
            },
          },
        ] as unknown as AgentToRendererMessage[],
      }));
      app.action(
        'breakdown',
        {argsSchema: {metric: z.string(), dimension: z.string()}},
        ({metric, dimension}) => ({
          userMessage: `Break down ${metric} by ${dimension}`,
        }),
      );
      app.action('refresh_and_reply', {argsSchema: {value: z.string()}}, ({value}) => ({
        a2ui: kpiUpdate(value),
        userMessage: `Updated KPI to ${value}. Explain the change.`,
      }));
      app.action(
        'long_notes',
        {argsSchema: {notes: z.string()}, maxUserMessageBytes: null},
        ({notes}) => ({userMessage: notes}),
      );
    }

    function callAction(client: Client, name: string, context: Record<string, unknown>) {
      return client.callTool({
        name: ACTION_TOOL_NAME,
        arguments: {name, surfaceId: 'main', sourceComponentId: 'refresh_button', context},
      });
    }

    it('registers one app-only action tool', async () => {
      const {client} = await connect(setUpActions);
      const {tools} = await client.listTools();
      assert.deepEqual(
        tools.map(tool => tool.name),
        ['show_kpi', ACTION_TOOL_NAME],
      );
      const actionTool = tools.find(tool => tool.name === ACTION_TOOL_NAME)!;
      assert.deepEqual(actionTool._meta, {ui: {visibility: ['app']}});
      assert.deepEqual(actionTool.inputSchema.required, ['name', 'surfaceId', 'context']);
    });

    it('does not register the action tool without actions', async () => {
      const {client} = await connect(registerKpiTool);
      const {tools} = await client.listTools();
      assert.equal(
        tools.some(tool => tool.name === ACTION_TOOL_NAME),
        false,
      );
    });

    it('dispatches an action and returns its messages to apply in place', async () => {
      const {client} = await connect(setUpActions);
      const result = await callAction(client, 'refresh', {value: '43'});
      assert.equal(result.isError, undefined);
      assert.deepEqual(result.content, [
        {type: 'text', text: 'Refreshed main from refresh_button.'},
      ]);
      assert.deepEqual(result.structuredContent, {
        a2ui: {messages: kpiUpdate('43')},
      });
    });

    it('validates action messages against the catalog of the surface', async () => {
      const {client} = await connect(setUpActions);
      await client.callTool({name: 'show_kpi', arguments: {value: '42'}});
      const result = await callAction(client, 'break', {});
      assert.equal(result.isError, true);
      assert.match(textOf(result), /Component "kpi_value" \(Text\): property "text" must be/);
    });

    it('returns a sanitized userMessage with no A2UI messages', async () => {
      const {client} = await connect(setUpActions);
      const result = await callAction(client, 'breakdown', {
        metric: 'revenue',
        dimension: 'country',
      });
      const text = 'Break down revenue by country';
      assert.deepEqual(result.content, [{type: 'text', text}]);
      assert.deepEqual(result.structuredContent, {
        a2ui: {messages: [], userMessage: {text}},
      });
    });

    it('supports returning both in-place a2ui updates and a userMessage', async () => {
      const {client} = await connect(setUpActions);
      const result = await callAction(client, 'refresh_and_reply', {value: '99'});
      assert.equal(result.isError, undefined);
      assert.deepEqual(result.structuredContent, {
        a2ui: {
          messages: kpiUpdate('99'),
          userMessage: {text: 'Updated KPI to 99. Explain the change.'},
        },
      });
    });

    it('strips control and bidi characters from userMessage while keeping normal newlines', async () => {
      const {client} = await connect(setUpActions);
      const result = await callAction(client, 'breakdown', {
        metric: 'revenue\u0000\u202e\nline2',
        dimension: 'country\u001b',
      });
      assert.equal(result.isError, undefined);
      assert.equal(textOf(result), 'Break down revenue\nline2 by country');
    });

    it('rejects a userMessage exceeding the 4 KiB default cap unless disabled with null', async () => {
      const {client} = await connect(setUpActions);
      const longText = 'x'.repeat(5000);
      const capped = await callAction(client, 'breakdown', {
        metric: longText,
        dimension: 'region',
      });
      assert.equal(capped.isError, true);
      assert.match(textOf(capped), /above the 4096-byte limit/);

      const uncapped = await callAction(client, 'long_notes', {notes: longText});
      assert.equal(uncapped.isError, undefined);
      assert.equal(textOf(uncapped), longText);
    });

    it('supports disabling the userMessage byte cap app-wide via createA2uiApp', async () => {
      const server = new McpServer({name: 'uncapped-test', version: '0.0.0'});
      const app = createA2uiApp(server, {
        html: {text: '<!doctype html>'},
        catalogSchema: CATALOG_SCHEMA,
        maxUserMessageBytes: null,
      });
      app.action('echo', {argsSchema: {body: z.string()}}, ({body}) => ({userMessage: body}));
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      const client = new Client({name: 'test-client', version: '0.0.0'});
      await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
      try {
        const big = 'z'.repeat(6000);
        const result = await callAction(client, 'echo', {body: big});
        assert.equal(result.isError, undefined);
        assert.equal(textOf(result), big);
      } finally {
        await Promise.all([client.close(), server.close()]);
      }
    });

    it('rejects an unknown action', async () => {
      const {client} = await connect(setUpActions);
      const result = await callAction(client, 'drop_tables', {});
      assert.equal(result.isError, true);
      assert.equal(textOf(result), 'Unknown action "drop_tables".');
    });

    it('rejects an inherited property name as an action', async () => {
      const {client} = await connect(setUpActions);
      const result = await callAction(client, 'constructor', {});
      assert.equal(result.isError, true);
    });

    it('rejects a context that does not match the arguments schema', async () => {
      const {client} = await connect(setUpActions);
      const result = await callAction(client, 'refresh', {value: 43});
      assert.equal(result.isError, true);
      assert.match(textOf(result), /^Invalid context for action "refresh": /);
      assert.doesNotMatch(textOf(result), /\n\s+at /);
    });

    it('rejects a malformed action call', async () => {
      const {client} = await connect(setUpActions);
      const result = await client.callTool({name: ACTION_TOOL_NAME, arguments: {name: 'refresh'}});
      assert.equal(result.isError, true);
    });

    it('turns an action handler exception into an error result', async () => {
      const {client} = await connect(app =>
        app.action('fail', {argsSchema: {}}, () => {
          throw new Error('database is locked');
        }),
      );
      const result = await callAction(client, 'fail', {});
      assert.equal(result.isError, true);
      assert.equal(textOf(result), 'Action "fail" failed: database is locked');
    });

    it('rejects duplicate action names', async () => {
      await connect(app => {
        app.action('refresh', {argsSchema: {}}, () => ({}));
        assert.throws(
          () => app.action('refresh', {argsSchema: {}}, () => ({})),
          /already registered/,
        );
      });
    });

    it('rejects an invalid maxUserMessageBytes', async () => {
      await connect(app => {
        assert.throws(
          () => app.action('f', {argsSchema: {}, maxUserMessageBytes: 0}, () => ({})),
          /must be a positive integer or null/,
        );
      });
    });

    it('leaves routes and tool registration untouched when registerTool throws', async () => {
      const server = new McpServer({name: 'test-server', version: '1.0.0'});
      const app = createA2uiApp(server, {
        html: {text: HTML},
        catalogSchema: CATALOG_SCHEMA,
      });
      const existing = server.registerTool(ACTION_TOOL_NAME, {description: 'taken'}, async () => ({
        content: [{type: 'text', text: 'taken'}],
      }));
      assert.throws(
        () => app.action('refresh', {argsSchema: {}}, () => ({text: 'ok'})),
        /already registered/,
      );
      existing.remove();

      app.action('refresh', {argsSchema: {}}, () => ({text: 'ok'}));
      const client = new Client({name: 'test-client', version: '0.0.0'});
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
      try {
        const result = await callAction(client, 'refresh', {});
        assert.equal(result.isError, undefined);
        assert.equal(textOf(result), 'ok');
      } finally {
        await Promise.all([client.close(), server.close()]);
      }
    });
  });

  describe('validate', () => {
    it('validates messages against the app catalogs', async () => {
      const {app} = await connect();
      assert.deepEqual(app.validate(kpiView('42')), {ok: true, errors: []});
      const result = app.validate(kpiView('42', 'huge'));
      assert.equal(result.ok, false);
      assert.equal(result.errors[0].componentId, 'kpi_value');
      assert.equal(result.errors[0].property, 'variant');
    });
  });
});

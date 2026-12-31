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

import {describe, it, afterEach, beforeEach} from 'node:test';
import * as assert from 'node:assert';
import {
  DataModel,
  DataContext,
  A2uiExpressionError,
  Catalog,
  MessageProcessor,
  createFunctionImplementation,
} from '@a2ui/web_core/v0_9';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {Server} from '@modelcontextprotocol/sdk/server/index.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
  type CallToolResult,
  type ListToolsResult,
  type ReadResourceResult,
} from '@modelcontextprotocol/sdk/types.js';
import {z} from 'zod';
import {MCP_CATALOG_ID} from '../catalog.js';
import {configureMcpCatalog, resetMcpCatalogConfig} from '../mcp_catalog_config.js';
import {
  A2UI_MIME_TYPE,
  CallMcpToolApi,
  CallMcpToolImplementation,
  MCP_APP_MIME_TYPE,
  createCallMcpToolImplementation,
  ensureMessageVersion,
  extractA2uiMessages,
  extractInlineMcpAppResources,
  extractMcpAppResourceLinkUris,
  extractToolResultContent,
  parseA2uiMessages,
  parseMcpAppResources,
  readUiResourceUris,
  type McpAppResourcePayload,
  type McpToolClient,
  type McpToolDataPayload,
} from './callMcpTool.js';
import mcpCatalogJson from '../catalog.json' with {type: 'json'};
import {TransformDataImplementation} from './transform_data.js';
import {RegexCaptureImplementation} from './regex_capture.js';
import {SplitImplementation} from './split.js';
import {UpdateDataModelImplementation} from './update_data_model.js';

const SURFACE_CATALOG_ID = 'https://a2ui.org/specification/v0_9/catalogs/basic/catalog.json';

/** The functions this package implements, as a host registers them. */
const mcpCatalog = new Catalog<any>(
  MCP_CATALOG_ID,
  '1.0',
  [],
  [
    CallMcpToolImplementation,
    TransformDataImplementation,
    UpdateDataModelImplementation,
    SplitImplementation,
    RegexCaptureImplementation,
  ],
);

/** A function that returns `{path: data}`, the shape a tool argument named `path` needs. */
const PathArgumentImplementation = createFunctionImplementation(
  {name: 'pathArgument', returnType: 'any', schema: z.object({data: z.any()})} as const,
  (args, context) => ({path: context.resolveDynamicValue(args['data'])}),
);
const UI_RESOURCE_URI = 'a2ui://sample-ui';
const SECOND_RESOURCE_URI = 'a2ui://sample-ui-2';

const sampleMessages = [
  {createSurface: {surfaceId: 'test-surface', catalogId: SURFACE_CATALOG_ID}},
  {
    updateComponents: {
      surfaceId: 'test-surface',
      components: [{id: 'root', component: 'Text', properties: {text: {literal: 'Hi'}}}],
    },
  },
];

const uiResource: ReadResourceResult = {
  contents: [
    {uri: UI_RESOURCE_URI, mimeType: A2UI_MIME_TYPE, text: JSON.stringify(sampleMessages)},
  ],
};

/** A second UI resource, for tools that name more than one. */
const secondUiResource: ReadResourceResult = {
  contents: [
    {
      uri: SECOND_RESOURCE_URI,
      mimeType: A2UI_MIME_TYPE,
      text: JSON.stringify([
        {createSurface: {surfaceId: 'second-surface', catalogId: SURFACE_CATALOG_ID}},
      ]),
    },
  ],
};

interface RecordedCall {
  toolName: string;
  args: Record<string, any>;
}

interface FakeClientOptions {
  /** Result returned from `tools/call`, or a factory over the request params. */
  result?: CallToolResult | ((toolName: string, args: Record<string, any>) => any);
  resource?: ReadResourceResult;
  /** Resources served by `resources/read`, keyed by URI. */
  resources?: Record<string, ReadResourceResult>;
  /** Tool descriptors served by `tools/list`. Pass `null` to omit the method. */
  tools?: Array<{name: string; _meta?: unknown}> | null;
  listToolsError?: Error;
}

/** Mock MCP client that records tool calls and resource reads. */
interface FakeClient {
  calls: RecordedCall[];
  reads: string[];
  listToolsCount: number;
  request(request: any): Promise<any>;
  readResource(params: {uri: string}): Promise<any>;
  listTools?(): Promise<{tools: any[]}>;
}

/** Casts a test client to `McpToolClient`. */
const asClient = (client: FakeClient | Client) => client as McpToolClient;

function createFakeClient(options: FakeClientOptions = {}): FakeClient {
  const calls: RecordedCall[] = [];
  const reads: string[] = [];

  const client: FakeClient = {
    calls,
    reads,
    listToolsCount: 0,
    async request(request: any) {
      assert.strictEqual(request.method, 'tools/call');
      const {name, arguments: args} = request.params;
      calls.push({toolName: name, args});
      const {result} = options;
      if (typeof result === 'function') {
        return result(name, args);
      }
      return (
        result ?? {content: [{type: 'text', text: `Result of ${name}: ${JSON.stringify(args)}`}]}
      );
    },
    async readResource({uri}) {
      reads.push(uri);
      return options.resources?.[uri] ?? options.resource ?? uiResource;
    },
  };

  if (options.tools !== null) {
    client.listTools = async () => {
      client.listToolsCount++;
      if (options.listToolsError) {
        throw options.listToolsError;
      }
      return {tools: options.tools ?? []};
    };
  }

  return client;
}

/** Connects an SDK client to an SDK server that answers `tools/list` with `listTools`. */
async function connectClient(listTools: (cursor?: string) => ListToolsResult): Promise<Client> {
  const server = new Server(
    {name: 'test-server', version: '1.0.0'},
    {capabilities: {tools: {}, resources: {}}},
  );
  server.setRequestHandler(ListToolsRequestSchema, ({params}) => listTools(params?.cursor));
  server.setRequestHandler(CallToolRequestSchema, () => ({content: []}));
  server.setRequestHandler(ReadResourceRequestSchema, () => uiResource);
  const client = new Client({name: 'test-client', version: '1.0.0'});
  const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return client;
}

const createTestDataContext = (
  model: DataModel,
  catalog: Catalog<any>,
  path = '/',
  protocolVersion?: string,
) => {
  const mockSurface = {
    dataModel: model,
    protocolVersion,
    defaultCatalog: {invoker: catalog.invoker},
    availableCatalogs: new Map(),
    dispatchError: () => {},
  } as any;
  return new DataContext(mockSurface, path);
};

describe('callMcpTool', () => {
  let processor: MessageProcessor<any>;

  /** Creates a test catalog bound to `client`. */
  const catalogFor = (client: FakeClient | Client) =>
    new Catalog<any>(
      MCP_CATALOG_ID,
      '0.9',
      [],
      [
        createCallMcpToolImplementation(() => ({
          defaultVersion: 'v0.9',
          getMcpClientForTool: () => asClient(client),
          processor,
        })),
      ],
    );

  /** Creates an inline A2UI resource content block. */
  const dataBlock = (value: Record<string, unknown>, surfaceId = 'test-surface') => ({
    type: 'resource' as const,
    resource: {
      uri: 'a2ui://inline-data',
      mimeType: A2UI_MIME_TYPE,
      text: JSON.stringify([{updateDataModel: {surfaceId, value}}]),
    },
  });

  const withUiResourceMeta = (content: unknown[] = []) =>
    ({_meta: {ui: {resourceUri: UI_RESOURCE_URI}}, content}) as CallToolResult;

  beforeEach(() => {
    processor = new MessageProcessor<any>(
      [new Catalog(SURFACE_CATALOG_ID, '0.9', [], [])],
      async () => {},
    );
  });

  describe('CallMcpToolApi Schema', () => {
    it('has correct metadata', () => {
      assert.strictEqual(CallMcpToolApi.name, 'callMcpTool');
      assert.strictEqual(CallMcpToolApi.returnType, 'any');
    });

    it('parses valid minimal arguments with default empty arguments object', () => {
      const parsed = CallMcpToolApi.schema.parse({name: 'get_time'});
      assert.deepStrictEqual(parsed, {name: 'get_time', arguments: {}});
    });

    it('parses arguments with arguments payload', () => {
      const parsed = CallMcpToolApi.schema.parse({
        name: 'fetch_weather',
        arguments: {location: 'Tokyo', units: 'celsius'},
      });
      assert.deepStrictEqual(parsed, {
        name: 'fetch_weather',
        arguments: {location: 'Tokyo', units: 'celsius'},
      });
    });

    it('parses dynamic data bindings in name and arguments', () => {
      const parsed = CallMcpToolApi.schema.parse({
        name: {'@path': '/selectedTool'},
        arguments: {city: {'@path': '/user/city'}, count: 10},
      });
      assert.deepStrictEqual(parsed, {
        name: {'@path': '/selectedTool'},
        arguments: {city: {'@path': '/user/city'}, count: 10},
      });
    });

    it('parses a function call as the whole arguments object', () => {
      const call = {call: 'transformData', args: {jmespath: '{path: @}', data: {path: '/dir'}}};
      const parsed = CallMcpToolApi.schema.parse({name: 'list_directory', arguments: call});
      assert.deepStrictEqual(parsed, {name: 'list_directory', arguments: call});
    });

    it('drops a server argument, since servers are resolved by the host', () => {
      const parsed = CallMcpToolApi.schema.parse({
        name: 'fetch_weather',
        server: 'weather-service',
      } as any);
      assert.deepStrictEqual(parsed, {name: 'fetch_weather', arguments: {}});
    });

    it('throws validation error when name is missing', () => {
      assert.throws(() => {
        CallMcpToolApi.schema.parse({});
      });
    });
  });

  describe('tool invocation', () => {
    it('issues tools/call on the resolved client and returns the tool data payload', async () => {
      const client = createFakeClient();
      const catalog = catalogFor(client);
      assert.strictEqual(catalog.id, MCP_CATALOG_ID);

      const context = createTestDataContext(new DataModel({}), catalog);
      const result = await catalog.invoker(
        'callMcpTool',
        {name: 'counter', arguments: {count: 5}},
        context,
      );

      assert.deepStrictEqual(client.calls, [{toolName: 'counter', args: {count: 5}}]);
      assert.deepStrictEqual(result, {
        toolName: 'counter',
        toolInput: {count: 5},
        toolResult: {content: [{type: 'text', text: 'Result of counter: {"count":5}'}]},
        text: 'Result of counter: {"count":5}',
      });
    });

    it('takes the result of a function call as the arguments, without resolving it again', async () => {
      const client = createFakeClient();
      const catalog = new Catalog<any>(
        MCP_CATALOG_ID,
        '0.9',
        [],
        [
          createCallMcpToolImplementation(() => ({
            defaultVersion: 'v0.9',
            getMcpClientForTool: () => asClient(client),
            processor,
          })),
          PathArgumentImplementation,
        ],
      );
      const context = createTestDataContext(new DataModel({dir: '/home'}), catalog);

      await catalog.invoker(
        'callMcpTool',
        {
          name: 'list_directory',
          arguments: {call: 'pathArgument', args: {data: {path: '/dir'}}},
        },
        context,
      );

      // `{path: '/home'}` is a tool argument named `path`, not a data binding.
      assert.deepStrictEqual(client.calls[0].args, {path: '/home'});
    });

    it('passes an empty arguments object when no arguments are supplied', async () => {
      const client = createFakeClient();
      const catalog = catalogFor(client);
      const context = createTestDataContext(new DataModel({}), catalog);

      await catalog.invoker('callMcpTool', {name: 'ping'}, context);

      assert.deepStrictEqual(client.calls[0].args, {});
    });

    it('resolves the client per tool name, so payloads never name a server', async () => {
      const weather = createFakeClient();
      const clock = createFakeClient();
      const catalog = new Catalog<any>(
        MCP_CATALOG_ID,
        '0.9',
        [],
        [
          createCallMcpToolImplementation(() => ({
            defaultVersion: 'v0.9',
            getMcpClientForTool: toolName => asClient(toolName === 'get_time' ? clock : weather),
            processor,
          })),
        ],
      );
      const context = createTestDataContext(new DataModel({}), catalog);

      await catalog.invoker('callMcpTool', {name: 'get_time'}, context);

      assert.strictEqual(clock.calls.length, 1);
      assert.strictEqual(weather.calls.length, 0);
    });

    it('awaits an async client resolver', async () => {
      const client = createFakeClient();
      const catalog = new Catalog<any>(
        MCP_CATALOG_ID,
        '0.9',
        [],
        [
          createCallMcpToolImplementation(() => ({
            defaultVersion: 'v0.9',
            getMcpClientForTool: async () => asClient(client),
            processor,
          })),
        ],
      );
      const context = createTestDataContext(new DataModel({}), catalog);

      await catalog.invoker('callMcpTool', {name: 'ping'}, context);

      assert.strictEqual(client.calls.length, 1);
    });

    it('throws A2uiExpressionError when the client cannot be resolved', async () => {
      const catalog = new Catalog<any>(
        MCP_CATALOG_ID,
        '0.9',
        [],
        [
          createCallMcpToolImplementation(() => ({
            defaultVersion: 'v0.9',
            getMcpClientForTool: () => {
              throw new Error('No MCP client connected');
            },
            processor,
          })),
        ],
      );
      const context = createTestDataContext(new DataModel({}), catalog);

      await assert.rejects(
        async () => {
          await catalog.invoker('callMcpTool', {name: 'tool'}, context);
        },
        (err: any) => {
          assert.ok(err instanceof A2uiExpressionError);
          assert.strictEqual(err.expression, 'callMcpTool');
          assert.ok(err.message.includes('No MCP client connected'));
          return true;
        },
      );
    });

    it('throws A2uiExpressionError when resolver returns null or undefined', async () => {
      const catalog = new Catalog<any>(
        MCP_CATALOG_ID,
        '0.9',
        [],
        [
          createCallMcpToolImplementation(() => ({
            defaultVersion: 'v0.9',
            getMcpClientForTool: () => undefined,
            processor,
          })),
        ],
      );
      const context = createTestDataContext(new DataModel({}), catalog);

      await assert.rejects(
        async () => {
          await catalog.invoker('callMcpTool', {name: 'missing_tool'}, context);
        },
        (err: any) => {
          assert.ok(err instanceof A2uiExpressionError);
          assert.strictEqual(err.expression, 'callMcpTool');
          assert.ok(
            err.message.includes("MCP client for tool 'missing_tool' could not be resolved."),
          );
          return true;
        },
      );
    });

    it('throws A2uiExpressionError when the result is flagged isError, applying nothing', async () => {
      const client = createFakeClient({
        result: {
          _meta: {ui: {resourceUri: UI_RESOURCE_URI}},
          isError: true,
          content: [{type: 'text', text: 'database connection failed'}],
        },
      });
      const catalog = catalogFor(client);
      const context = createTestDataContext(new DataModel({}), catalog);

      await assert.rejects(
        async () => {
          await catalog.invoker('callMcpTool', {name: 'failing_tool'}, context);
        },
        (err: any) => {
          assert.ok(err instanceof A2uiExpressionError);
          assert.ok(err.message.includes("MCP tool 'failing_tool' execution failed"));
          assert.ok(err.message.includes('database connection failed'));
          return true;
        },
      );
      assert.deepStrictEqual(client.reads, []);
    });

    it('throws A2uiExpressionError when the tool returns nothing', async () => {
      const catalog = catalogFor(createFakeClient({result: () => undefined}));
      const context = createTestDataContext(new DataModel({}), catalog);

      await assert.rejects(
        async () => {
          await catalog.invoker('callMcpTool', {name: 'tool'}, context);
        },
        (err: any) => {
          assert.ok(err instanceof A2uiExpressionError);
          assert.ok(err.message.includes("MCP tool 'tool' did not return a result."));
          return true;
        },
      );
    });

    it('throws A2uiExpressionError on invalid function arguments', async () => {
      const catalog = catalogFor(createFakeClient());
      const context = createTestDataContext(new DataModel({}), catalog);

      assert.throws(
        () => {
          catalog.invoker('callMcpTool', {} as any, context);
        },
        (err: any) => {
          assert.ok(err instanceof A2uiExpressionError);
          assert.strictEqual(err.expression, 'callMcpTool');
          assert.ok(err.message.includes('Validation failed'));
          return true;
        },
      );
    });
  });

  describe('result handling', () => {
    const invoke = (client: FakeClient | Client, toolName = 'get_sample_data') => {
      const catalog = catalogFor(client);
      return catalog.invoker(
        'callMcpTool',
        {name: toolName},
        createTestDataContext(new DataModel({}), catalog),
      );
    };

    it('reads the UI resource named by result._meta and applies its messages', async () => {
      const client = createFakeClient({result: withUiResourceMeta()});
      await invoke(client);

      assert.deepStrictEqual(client.reads, [UI_RESOURCE_URI]);
      assert.ok(processor.model.getSurface('test-surface'));
    });

    it('falls back to the UI resource a tool declares in tools/list', async () => {
      const client = createFakeClient({
        result: {content: [dataBlock({title: 'Discovered'})]},
        tools: [{name: 'get_sample_data', _meta: {ui: {resourceUri: UI_RESOURCE_URI}}}],
      });

      await invoke(client);

      assert.deepStrictEqual(client.reads, [UI_RESOURCE_URI]);
      assert.strictEqual(
        processor.model.getSurface('test-surface')!.dataModel.get('/title'),
        'Discovered',
      );
    });

    it('prefers the result _meta URI over the declared one', async () => {
      const client = createFakeClient({
        result: withUiResourceMeta(),
        tools: [{name: 'get_sample_data', _meta: {ui: {resourceUri: 'a2ui://declared'}}}],
      });

      await invoke(client);

      assert.deepStrictEqual(client.reads, [UI_RESOURCE_URI]);
    });

    it('reads every UI resource the result names, in order', async () => {
      const client = createFakeClient({
        result: {
          _meta: {ui: {resourceUri: [UI_RESOURCE_URI, SECOND_RESOURCE_URI, UI_RESOURCE_URI]}},
          content: [],
        } as CallToolResult,
        resources: {[UI_RESOURCE_URI]: uiResource, [SECOND_RESOURCE_URI]: secondUiResource},
      });

      await invoke(client);

      // The repeated URI is read once, and both surfaces are created.
      assert.deepStrictEqual(client.reads, [UI_RESOURCE_URI, SECOND_RESOURCE_URI]);
      assert.ok(processor.model.getSurface('test-surface'));
      assert.ok(processor.model.getSurface('second-surface'));
    });

    it('reads every UI resource a tool declares in tools/list', async () => {
      const client = createFakeClient({
        result: {content: []},
        tools: [
          {
            name: 'get_sample_data',
            _meta: {ui: {resourceUri: [UI_RESOURCE_URI, SECOND_RESOURCE_URI]}},
          },
        ],
        resources: {[UI_RESOURCE_URI]: uiResource, [SECOND_RESOURCE_URI]: secondUiResource},
      });

      await invoke(client);

      assert.deepStrictEqual(client.reads, [UI_RESOURCE_URI, SECOND_RESOURCE_URI]);
      assert.ok(processor.model.getSurface('test-surface'));
      assert.ok(processor.model.getSurface('second-surface'));
    });

    it('applies every inline A2UI resource of one result', async () => {
      // Distinct paths, so a later block cannot overwrite an earlier one.
      const pathBlock = (path: string, value: unknown) => ({
        type: 'resource' as const,
        resource: {
          uri: `a2ui://recipe-card${path}`,
          mimeType: A2UI_MIME_TYPE,
          text: JSON.stringify([{updateDataModel: {surfaceId: 'test-surface', path, value}}]),
        },
      });
      const client = createFakeClient({
        result: withUiResourceMeta([
          pathBlock('/title', 'First'),
          {type: 'text', text: 'prose between the payloads'},
          pathBlock('/subtitle', 'Second'),
        ]),
      });

      await invoke(client);

      const surface = processor.model.getSurface('test-surface')!;
      assert.strictEqual(surface.dataModel.get('/title'), 'First');
      assert.strictEqual(surface.dataModel.get('/subtitle'), 'Second');
    });

    it('ignores A2UI messages in a text block, which is prose for the model', async () => {
      const client = createFakeClient({
        result: withUiResourceMeta([
          {
            type: 'text',
            text: JSON.stringify([
              {updateDataModel: {surfaceId: 'test-surface', path: '/title', value: 'Smuggled'}},
            ]),
          },
        ]),
      });

      await invoke(client);

      assert.strictEqual(
        processor.model.getSurface('test-surface')!.dataModel.get('/title'),
        undefined,
      );
    });

    it('discovers declared UI resource URIs once per client', async () => {
      const client = createFakeClient({
        result: {content: []},
        tools: [{name: 'get_sample_data', _meta: {ui: {resourceUri: UI_RESOURCE_URI}}}],
      });
      const catalog = catalogFor(client);
      const context = createTestDataContext(new DataModel({}), catalog);

      await catalog.invoker('callMcpTool', {name: 'get_sample_data'}, context);
      await catalog.invoker('callMcpTool', {name: 'get_sample_data'}, context);

      assert.strictEqual(client.listToolsCount, 1);
    });

    it('finds a UI resource declared on a later tools/list page', async () => {
      const inputSchema = {type: 'object' as const};
      const declaringTool = {
        name: 'get_sample_data',
        inputSchema,
        _meta: {ui: {resourceUri: UI_RESOURCE_URI}},
      };
      const client = await connectClient(cursor =>
        cursor === 'page-2'
          ? {tools: [declaringTool]}
          : {
              tools: [{name: 'other_tool', inputSchema, outputSchema: {type: 'object'}}],
              nextCursor: 'page-2',
            },
      );

      await invoke(client);

      assert.ok(processor.model.getSurface('test-surface'));
      // The client still checks the output of a tool from the first page.
      await assert.rejects(
        client.callTool({name: 'other_tool'}),
        /has an output schema but did not return structured content/,
      );
    });

    it('keeps the UI resources it found when a later tools/list page fails', async t => {
      const warn = t.mock.method(console, 'warn', () => {});
      const client = await connectClient(cursor => {
        if (cursor !== undefined) {
          throw new Error('Tool list error');
        }
        return {
          tools: [
            {
              name: 'get_sample_data',
              inputSchema: {type: 'object'},
              _meta: {ui: {resourceUri: UI_RESOURCE_URI}},
            },
          ],
          nextCursor: 'page-2',
        };
      });

      await invoke(client);

      assert.ok(processor.model.getSurface('test-surface'));
      assert.strictEqual(warn.mock.callCount(), 1);
    });

    it('stops listing tools when a server repeats a cursor', async t => {
      const warn = t.mock.method(console, 'warn', () => {});
      const cursors: Array<string | undefined> = [];
      const client = await connectClient(cursor => {
        cursors.push(cursor);
        // Fails the listing instead of hanging the test run when nothing stops it.
        assert.ok(cursors.length < 5, 'tools/list was requested too many times');
        return {tools: [], nextCursor: cursor === '' ? 'b' : ''};
      });

      await invoke(client);

      assert.deepStrictEqual(cursors, [undefined, '', 'b']);
      assert.strictEqual(warn.mock.callCount(), 0);
    });

    it('stops listing tools after 100 pages when every cursor is new', async t => {
      const warn = t.mock.method(console, 'warn', () => {});
      let requests = 0;
      const client = await connectClient(() => {
        requests++;
        // Fails the listing instead of hanging the test run when nothing stops it.
        assert.ok(requests < 200, 'tools/list was requested too many times');
        return {tools: [], nextCursor: `page-${requests}`};
      });

      await invoke(client);

      assert.strictEqual(requests, 100);
      assert.deepStrictEqual(
        warn.mock.calls.map(call => call.arguments),
        [['Reached maximum of 100 tools/list pages; some tools may not be discovered.']],
      );
    });

    it('tolerates clients without tools/list and servers that fail it', async () => {
      const noListing = createFakeClient({result: {content: []}, tools: null});
      await invoke(noListing);
      assert.deepStrictEqual(noListing.reads, []);

      const failing = createFakeClient({
        result: {content: []},
        listToolsError: new Error('Tool list error'),
      });
      await invoke(failing);
      assert.deepStrictEqual(failing.reads, []);
    });

    it('caches messages per resource URI and reuses the surface they created', async () => {
      const client = createFakeClient({result: withUiResourceMeta([dataBlock({title: 'Second'})])});
      const catalog = catalogFor(client);
      const context = createTestDataContext(new DataModel({}), catalog);

      await catalog.invoker('callMcpTool', {name: 'get_sample_data'}, context);
      // Re-processing createSurface for a live surface would throw A2uiStateError.
      await catalog.invoker('callMcpTool', {name: 'get_sample_data'}, context);

      assert.deepStrictEqual(client.reads, [UI_RESOURCE_URI]);
      assert.strictEqual(
        processor.model.getSurface('test-surface')!.dataModel.get('/title'),
        'Second',
      );
    });

    it('applies data messages onto a surface the UI resource did not create', async () => {
      processor.processMessages([
        {version: 'v0.9', createSurface: {surfaceId: 'existing', catalogId: SURFACE_CATALOG_ID}},
      ] as any);
      const client = createFakeClient({
        result: {content: [dataBlock({greeting: 'hi'}, 'existing')]},
      });

      await invoke(client, 'greet');

      assert.strictEqual(processor.model.getSurface('existing')!.dataModel.get('/greeting'), 'hi');
    });

    it('renders nothing when the resource holds no A2UI, without failing', async () => {
      const client = createFakeClient({
        result: withUiResourceMeta(),
        resource: {contents: [{uri: UI_RESOURCE_URI, mimeType: 'text/plain', text: 'not a2ui'}]},
      });

      const result = await invoke(client);

      assert.deepStrictEqual(client.reads, [UI_RESOURCE_URI]);
      assert.strictEqual(processor.model.getSurface('test-surface'), undefined);
      assert.ok(result);
    });

    it('fails when a resource declares the A2UI MIME type but holds invalid JSON', async () => {
      const client = createFakeClient({
        result: withUiResourceMeta(),
        resource: {contents: [{uri: UI_RESOURCE_URI, mimeType: A2UI_MIME_TYPE, text: 'not json'}]},
      });

      await assert.rejects(
        () => invoke(client),
        /declares application\/a2ui\+json but does not hold valid JSON\./,
      );
    });
  });

  describe('tool data payload', () => {
    /** Calls `toolName` once, writing to `targetDataPath` when given, and returns the payload. */
    const invokeWithPath = async (
      client: FakeClient,
      dataModel: DataModel,
      targetDataPath?: string,
      toolName = 'get_data',
    ) => {
      const catalog = catalogFor(client);
      return (await catalog.invoker(
        'callMcpTool',
        {name: toolName, ...(targetDataPath ? {targetDataPath} : {})},
        createTestDataContext(dataModel, catalog),
      )) as McpToolDataPayload;
    };

    /** A promise with its resolve function, to control the order responses arrive in. */
    const deferred = <T>() => {
      let resolve!: (value: T) => void;
      const promise = new Promise<T>(res => {
        resolve = res;
      });
      return {promise, resolve};
    };

    it('passes structuredContent through unchanged', async () => {
      const structuredContent = {temperature: 21, unit: 'celsius'};
      const client = createFakeClient({
        result: {content: [{type: 'text', text: 'It is 21 °C.'}], structuredContent},
      });
      const dataModel = new DataModel({});

      const payload = await invokeWithPath(client, dataModel, '/weather');

      assert.deepStrictEqual(payload.structuredContent, structuredContent);
      assert.strictEqual(payload.text, 'It is 21 °C.');
      assert.strictEqual(payload.json, undefined);
      assert.deepStrictEqual(dataModel.get('/weather/structuredContent'), structuredContent);
    });

    it('parses JSON sent as text', async () => {
      const rows = [{id: 1}, {id: 2}];
      const client = createFakeClient({
        result: {content: [{type: 'text', text: `  ${JSON.stringify(rows)}\n`}]},
      });

      const payload = await invokeWithPath(client, new DataModel({}));

      assert.deepStrictEqual(payload.json, rows);
      assert.strictEqual(payload.structuredContent, undefined);
    });

    it('collects the JSON of several blocks, skipping a prose block', async () => {
      const client = createFakeClient({
        result: {
          content: [
            {type: 'text', text: 'Summarizer key: abc'},
            {type: 'text', text: '{"id":1}'},
            {type: 'text', text: '{"id":2}'},
          ],
        },
      });

      const payload = await invokeWithPath(client, new DataModel({}));

      assert.deepStrictEqual(payload.json, [{id: 1}, {id: 2}]);
      assert.strictEqual(payload.text, 'Summarizer key: abc\n{"id":1}\n{"id":2}');
    });

    it('keeps a JSON scalar as text only', async () => {
      const client = createFakeClient({result: {content: [{type: 'text', text: '42'}]}});

      const payload = await invokeWithPath(client, new DataModel({}));

      assert.strictEqual(payload.text, '42');
      assert.strictEqual(Object.hasOwn(payload, 'json'), false);
    });

    it('keeps plain text as text, with no json or structuredContent', async () => {
      const client = createFakeClient({
        result: {content: [{type: 'text', text: 'Prep time is 15 minutes.'}]},
      });
      const dataModel = new DataModel({});

      const payload = await invokeWithPath(client, dataModel, '/recipe');

      assert.deepStrictEqual(Object.keys(payload).sort(), [
        'text',
        'toolInput',
        'toolName',
        'toolResult',
      ]);
      assert.strictEqual(dataModel.get('/recipe/text'), 'Prep time is 15 minutes.');
    });

    it('merges the MCP App fields with structuredContent in one payload', async () => {
      const appUri = 'ui://server/chart';
      const client = createFakeClient({
        result: {
          content: [
            {type: 'text', text: 'Rendered the chart.'},
            {type: 'resource', resource: {uri: appUri, mimeType: MCP_APP_MIME_TYPE, text: '<p/>'}},
          ],
          structuredContent: {points: [1, 2, 3]},
        } as CallToolResult,
      });
      const dataModel = new DataModel({});

      const payload = await invokeWithPath(client, dataModel, '/chart', 'render_chart');

      assert.strictEqual(payload.resourceUri, appUri);
      assert.strictEqual(payload.html, '<p/>');
      assert.deepStrictEqual(payload.structuredContent, {points: [1, 2, 3]});
      assert.strictEqual(payload.toolName, 'render_chart');
      assert.deepStrictEqual(dataModel.get('/chart'), payload);
    });

    it('writes nothing when the result is flagged isError', async () => {
      const client = createFakeClient({
        result: {isError: true, content: [{type: 'text', text: 'boom'}]},
      });
      const dataModel = new DataModel({result: 'previous'});

      await assert.rejects(() => invokeWithPath(client, dataModel, '/result'));

      assert.strictEqual(dataModel.get('/result'), 'previous');
    });

    it('returns exactly the payload it writes, toolName included', async () => {
      const client = createFakeClient({result: {content: [{type: 'text', text: '{"a":1}'}]}});
      const dataModel = new DataModel({});

      const payload = await invokeWithPath(client, dataModel, '/out', 'get_a');

      assert.deepStrictEqual(dataModel.get('/out'), payload);
      assert.strictEqual(payload.toolName, 'get_a');
      assert.deepStrictEqual(payload.toolInput, {});
    });

    it('replaces the whole object at targetDataPath on each call', async () => {
      const client = createFakeClient({result: {content: [{type: 'text', text: 'plain'}]}});
      const dataModel = new DataModel({out: {json: {stale: true}, extra: 'old'}});

      await invokeWithPath(client, dataModel, '/out');

      assert.strictEqual(dataModel.get('/out/json'), undefined);
      assert.strictEqual(dataModel.get('/out/extra'), undefined);
      assert.strictEqual(dataModel.get('/out/text'), 'plain');
    });

    it('writes nothing without targetDataPath, and still returns the payload', async () => {
      const client = createFakeClient({result: {content: [{type: 'text', text: 'hello'}]}});
      const dataModel = new DataModel({});

      const payload = await invokeWithPath(client, dataModel);

      assert.deepStrictEqual(dataModel.get('/'), {});
      assert.strictEqual(payload.text, 'hello');
    });

    it('writes only the latest of two overlapping calls to the same targetDataPath', async () => {
      const first = deferred<CallToolResult>();
      const second = deferred<CallToolResult>();
      const pending = [first.promise, second.promise];
      const received: McpAppResourcePayload[] = [];
      const client = createFakeClient({result: () => pending.shift()});
      const catalog = new Catalog<any>(
        MCP_CATALOG_ID,
        '0.9',
        [],
        [
          createCallMcpToolImplementation(() => ({
            defaultVersion: 'v0.9',
            getMcpClientForTool: () => asClient(client),
            processor,
            onMcpAppResource: payload => received.push(payload),
          })),
        ],
      );
      const dataModel = new DataModel({});
      const context = createTestDataContext(dataModel, catalog);
      const appBlock = (html: string) => ({
        type: 'resource' as const,
        resource: {uri: 'ui://server/suggest', mimeType: MCP_APP_MIME_TYPE, text: html},
      });

      const firstCall = catalog.invoker(
        'callMcpTool',
        {name: 'suggest', arguments: {q: 'a'}, targetDataPath: '/suggestions'},
        context,
      );
      const secondCall = catalog.invoker(
        'callMcpTool',
        {name: 'suggest', arguments: {q: 'ab'}, targetDataPath: '/suggestions'},
        context,
      );
      second.resolve({content: [{type: 'text', text: '["ab"]'}, appBlock('<p>ab</p>')]});
      const secondPayload = (await secondCall) as McpToolDataPayload;
      first.resolve({content: [{type: 'text', text: '["a"]'}, appBlock('<p>a</p>')]});
      const firstPayload = (await firstCall) as McpToolDataPayload;

      assert.deepStrictEqual(dataModel.get('/suggestions/json'), ['ab']);
      assert.deepStrictEqual(dataModel.get('/suggestions'), secondPayload);
      // The superseded call still returns its own payload, but does not reach the host.
      assert.deepStrictEqual(firstPayload.json, ['a']);
      assert.deepStrictEqual(
        received.map(payload => payload.html),
        ['<p>ab</p>'],
      );
    });

    it('writes overlapping calls to different targetDataPaths', async () => {
      const first = deferred<CallToolResult>();
      const second = deferred<CallToolResult>();
      const pending = [first.promise, second.promise];
      const client = createFakeClient({result: () => pending.shift()});
      const catalog = catalogFor(client);
      const dataModel = new DataModel({});
      const context = createTestDataContext(dataModel, catalog);

      const firstCall = catalog.invoker(
        'callMcpTool',
        {name: 'get_a', targetDataPath: '/a'},
        context,
      );
      const secondCall = catalog.invoker(
        'callMcpTool',
        {name: 'get_b', targetDataPath: '/b'},
        context,
      );
      second.resolve({content: [{type: 'text', text: 'B'}]});
      await secondCall;
      first.resolve({content: [{type: 'text', text: 'A'}]});
      await firstCall;

      assert.strictEqual(dataModel.get('/a/text'), 'A');
      assert.strictEqual(dataModel.get('/b/text'), 'B');
    });

    it('lets transformData read the text of the returned payload', async () => {
      const client = createFakeClient({
        result: {content: [{type: 'text', text: 'Title: Foo\nURL: https://foo'}]},
      });
      const catalog = new Catalog<any>(
        MCP_CATALOG_ID,
        '0.9',
        [],
        [
          createCallMcpToolImplementation(() => ({
            defaultVersion: 'v0.9',
            getMcpClientForTool: () => asClient(client),
            processor,
          })),
          TransformDataImplementation,
        ],
      );
      const context = createTestDataContext(new DataModel({}), catalog);

      const text = await context.resolveDynamicValue({
        call: 'transformData',
        args: {jmespath: 'text', data: {call: 'callMcpTool', args: {name: 'search'}}},
        returnType: 'any',
      });

      assert.strictEqual(text, 'Title: Foo\nURL: https://foo');
    });
  });

  describe('dynamic values', () => {
    it('resolves dynamic data bindings for name and arguments via DataContext', async () => {
      const client = createFakeClient();
      const catalog = catalogFor(client);

      const dataModel = new DataModel({
        toolName: 'get_forecast',
        location: 'Paris',
        options: {days: 3},
      });
      const context = createTestDataContext(dataModel, catalog, '/', '1.0');

      await context.resolveDynamicValue({
        '@call': 'callMcpTool',
        'args': {
          name: {'@path': '/toolName'},
          arguments: {
            city: {'@path': '/location'},
            days: {'@path': '/options/days'},
            unit: 'metric',
          },
        },
      });

      assert.strictEqual(client.calls[0].toolName, 'get_forecast');
      assert.deepStrictEqual(client.calls[0].args, {city: 'Paris', days: 3, unit: 'metric'});
    });

    it('treats "path" and "call" argument keys as literal tool arguments', async () => {
      const client = createFakeClient();
      const catalog = catalogFor(client);
      const context = createTestDataContext(new DataModel({path: 'SHOULD_NOT_RESOLVE'}), catalog);

      await catalog.invoker(
        'callMcpTool',
        {name: 'read_file', arguments: {path: '/tmp/notes.txt', call: 'transcribe'}},
        context,
      );

      assert.deepStrictEqual(client.calls[0].args, {
        path: '/tmp/notes.txt',
        call: 'transcribe',
      });
    });

    it('passes literal objects that merely contain a path property through untouched', async () => {
      const client = createFakeClient();
      const impl = createCallMcpToolImplementation(() => ({
        defaultVersion: 'v0.9',
        getMcpClientForTool: () => asClient(client),
        processor,
      }));
      const catalog = new Catalog('test-literal-objects', '0.9', [], [impl]);
      const dataModel = new DataModel({docs: 'SHOULD_NOT_RESOLVE', city: 'Paris'});
      const context = createTestDataContext(dataModel, catalog);

      // Bypasses schema validation, which would strip the extra literal keys.
      await impl.execute(
        {
          name: 'search',
          arguments: {filter: {path: '/docs', recursive: true}, city: {path: '/city'}},
        },
        context,
      );

      assert.deepStrictEqual(client.calls[0].args, {
        filter: {path: '/docs', recursive: true},
        city: 'Paris',
      });
    });
  });

  describe('catalog.json Schema Verification', () => {
    it('loads schema into a valid Catalog using Catalog.fromJson', () => {
      const schemaCatalog = Catalog.fromJson(mcpCatalogJson);
      assert.strictEqual(schemaCatalog.id, MCP_CATALOG_ID);
      assert.strictEqual(schemaCatalog.functions.has('callMcpTool'), true);

      const fnApi = schemaCatalog.functions.get('callMcpTool');
      assert.ok(fnApi);
      assert.strictEqual(fnApi.name, 'callMcpTool');
      assert.strictEqual(fnApi.returnType, 'any');

      const valid = fnApi.schema.parse({name: 'read_resource', arguments: {uri: 'a2ui://form'}});
      assert.deepStrictEqual(valid, {name: 'read_resource', arguments: {uri: 'a2ui://form'}});
    });

    it('declares the supported arguments in the published schema', () => {
      const args = (mcpCatalogJson as any).functions.callMcpTool.properties.args;
      assert.deepStrictEqual(Object.keys(args.properties), ['name', 'arguments', 'targetDataPath']);
      // A server argument is not among them: the host resolves servers.
      assert.strictEqual(args.additionalProperties, false);
    });

    it('no longer publishes a result expression, which the data functions replace', () => {
      const args = (mcpCatalogJson as any).functions.callMcpTool.properties.args;
      assert.strictEqual(args.properties.dataModelUpdate, undefined);
      assert.strictEqual('dataModelUpdate' in CallMcpToolApi.schema.shape, false);
    });

    it('publishes every function a host registers', () => {
      // A function missing from the JSON is invisible to an agent writing a
      // payload, however well it works at runtime.
      const registered = [...mcpCatalog.functions.keys()];
      assert.deepStrictEqual(
        Object.keys((mcpCatalogJson as any).functions).sort(),
        registered.sort(),
      );
    });

    it('publishes the argument names and descriptions the schemas carry', () => {
      // The catalog JSON is what an agent reads before writing a payload, and
      // it is generated from these schemas. This catches it going stale.
      for (const api of mcpCatalog.functions.values()) {
        const published = (mcpCatalogJson as any).functions[api.name];
        assert.ok(published, `${api.name} is not published`);
        assert.strictEqual(published.returnType, api.returnType);

        const args = published.properties.args;
        const shape = (api.schema as z.ZodObject<Record<string, z.ZodTypeAny>>).shape;
        const fields = Object.keys(shape);
        assert.deepStrictEqual(Object.keys(args.properties), fields, `${api.name} arguments`);
        assert.deepStrictEqual(
          args.required,
          fields.filter(field => !shape[field].isOptional()),
          `${api.name} required arguments`,
        );
        assert.strictEqual(args.additionalProperties, false);

        for (const field of fields) {
          assert.strictEqual(
            args.properties[field].description,
            shape[field].description,
            `${api.name}.${field} description`,
          );
        }
      }
    });

    it('leaves pattern matching to the basic catalog rather than publishing its own', () => {
      assert.ok(!(mcpCatalogJson as any).functions.regexMatch, 'regexMatch is still published');
    });
  });

  describe('MessageProcessor Integration', () => {
    it('works seamlessly alongside another catalog in MessageProcessor', async () => {
      const client = createFakeClient();
      const mcpCatalog = catalogFor(client);
      processor = new MessageProcessor(
        [new Catalog(SURFACE_CATALOG_ID, '0.9', [], []), mcpCatalog],
        async () => {},
      );

      processor.processMessages([
        {version: 'v0.9', createSurface: {surfaceId: 'mcp-surface', catalogId: MCP_CATALOG_ID}},
      ]);

      const surface = processor.model.getSurface('mcp-surface');
      assert.ok(surface);
      assert.ok(surface.catalog);

      const result = await surface.catalog.invoker(
        'callMcpTool',
        {name: 'get_user', arguments: {id: '123'}},
        new DataContext(surface, '/'),
      );

      assert.deepStrictEqual(result, {
        toolName: 'get_user',
        toolInput: {id: '123'},
        toolResult: {content: [{type: 'text', text: 'Result of get_user: {"id":"123"}'}]},
        text: 'Result of get_user: {"id":"123"}',
      });
    });
  });
});

describe('message decoding', () => {
  describe('extractA2uiMessages', () => {
    /** An embedded resource block declaring the A2UI MIME type. */
    const a2uiBlock = (payload: unknown, uri = 'a2ui://data') => ({
      type: 'resource',
      resource: {uri, mimeType: A2UI_MIME_TYPE, text: JSON.stringify(payload)},
    });

    it('returns nothing for undefined, empty, and prose content', () => {
      assert.deepStrictEqual(extractA2uiMessages(undefined), []);
      assert.deepStrictEqual(extractA2uiMessages([]), []);
      assert.deepStrictEqual(extractA2uiMessages([{type: 'text', text: 'plain prose'}] as any), []);
    });

    it('ignores a text block, even one holding A2UI messages', () => {
      // Only the MIME type marks a payload as A2UI, so a text block is prose.
      const message = {updateDataModel: {surfaceId: 's', value: {a: 1}}};
      assert.deepStrictEqual(
        extractA2uiMessages([{type: 'text', text: JSON.stringify(message)}] as any),
        [],
      );
      assert.deepStrictEqual(
        extractA2uiMessages([{type: 'text', text: '{"temperature": 21}'}] as any),
        [],
      );
    });

    it('ignores an embedded resource that omits the A2UI MIME type', () => {
      const messages = [{updateDataModel: {surfaceId: 's', value: {calories: 500}}}];
      assert.deepStrictEqual(
        extractA2uiMessages([
          {type: 'resource', resource: {uri: 'a2ui://data', text: JSON.stringify(messages)}},
          {
            type: 'resource',
            resource: {
              uri: 'a2ui://data',
              mimeType: 'application/json',
              text: JSON.stringify(messages),
            },
          },
        ] as any),
        [],
      );
    });

    it('reads a message list out of an A2UI resource', () => {
      const messages = [{updateDataModel: {surfaceId: 's', value: {calories: 500}}}];
      assert.deepStrictEqual(extractA2uiMessages([a2uiBlock(messages)] as any), messages);
    });

    it('wraps a single message object in a list', () => {
      const message = {updateDataModel: {surfaceId: 's', value: {a: 1}}};
      assert.deepStrictEqual(extractA2uiMessages([a2uiBlock(message)] as any), [message]);
    });

    it('collects every A2UI resource in content order', () => {
      const first = {updateDataModel: {surfaceId: 's', value: {n: 1}}};
      const second = [{updateDataModel: {surfaceId: 's', value: {n: 2}}}];
      const third = {updateComponents: {surfaceId: 's', components: []}};

      const extracted = extractA2uiMessages([
        {type: 'text', text: 'prose'},
        a2uiBlock(first),
        {type: 'text', text: '{"unrelated": true}'},
        a2uiBlock(second),
        a2uiBlock(third),
      ] as any);

      assert.deepStrictEqual(extracted, [first, ...second, third]);
    });

    it('throws when a block declares the A2UI MIME type but holds invalid JSON', () => {
      assert.throws(
        () =>
          extractA2uiMessages([
            {
              type: 'resource',
              resource: {uri: 'a2ui://data', mimeType: A2UI_MIME_TYPE, text: 'not json'},
            },
          ] as any),
        /Resource a2ui:\/\/data declares application\/a2ui\+json but does not hold valid JSON\./,
      );
    });
  });

  describe('extractToolResultContent', () => {
    it('returns nothing for a result without text or structured content', () => {
      assert.deepStrictEqual(extractToolResultContent({content: []}), {});
    });

    it('ignores structuredContent that is not an object', () => {
      assert.deepStrictEqual(
        extractToolResultContent({content: [], structuredContent: 'text' as any}),
        {},
      );
    });

    it('joins the text blocks and parses them as one document when they form one', () => {
      assert.deepStrictEqual(
        extractToolResultContent({
          content: [
            {type: 'text', text: '{"rows":'},
            {type: 'image', data: 'AAAA', mimeType: 'image/png'},
            {type: 'text', text: '[1, 2]}'},
          ],
        }),
        {text: '{"rows":\n[1, 2]}', json: {rows: [1, 2]}},
      );
    });

    it('collects a single JSON block next to a header block as a one-element array', () => {
      assert.deepStrictEqual(
        extractToolResultContent({
          content: [
            {type: 'text', text: 'Found one row:'},
            {type: 'text', text: '{"id":1}'},
          ],
        }),
        {text: 'Found one row:\n{"id":1}', json: [{id: 1}]},
      );
    });

    it('returns no json when none of several blocks is JSON', () => {
      assert.deepStrictEqual(
        extractToolResultContent({
          content: [
            {type: 'text', text: 'Found no rows.'},
            {type: 'text', text: 'Try another query.'},
          ],
        }),
        {text: 'Found no rows.\nTry another query.'},
      );
    });
  });

  describe('readUiResourceUris', () => {
    it('reads _meta.ui.resourceUri from results and tool descriptors alike', () => {
      assert.deepStrictEqual(readUiResourceUris({_meta: {ui: {resourceUri: 'a2ui://t'}}}), [
        'a2ui://t',
      ]);
      assert.deepStrictEqual(readUiResourceUris({}), []);
      assert.deepStrictEqual(readUiResourceUris({_meta: {ui: {resourceUri: 7}}}), []);
      assert.deepStrictEqual(readUiResourceUris(undefined), []);
    });

    it('reads an array of URIs, dropping non-strings and duplicates', () => {
      const uris = readUiResourceUris({
        _meta: {ui: {resourceUri: ['a2ui://a', 'a2ui://b', 'a2ui://a', '', 7, null]}},
      });
      assert.deepStrictEqual(uris, ['a2ui://a', 'a2ui://b']);
    });
  });

  describe('parseA2uiMessages', () => {
    it('decodes the content block declaring the A2UI MIME type', () => {
      const messages = [{createSurface: {surfaceId: 's', catalogId: 'c'}}];
      const parsed = parseA2uiMessages(
        {
          contents: [
            {uri: 'a2ui://t', mimeType: 'text/plain', text: 'ignored'},
            {uri: 'a2ui://t', mimeType: A2UI_MIME_TYPE, text: JSON.stringify(messages)},
          ],
        } as any,
        'a2ui://t',
      );
      assert.deepStrictEqual(parsed, messages);
    });

    it('concatenates every A2UI block of one resource, in order', () => {
      const surface = [{createSurface: {surfaceId: 's', catalogId: 'c'}}];
      const data = {updateDataModel: {surfaceId: 's', value: {n: 1}}};
      const parsed = parseA2uiMessages(
        {
          contents: [
            {uri: 'a2ui://t', mimeType: A2UI_MIME_TYPE, text: JSON.stringify(surface)},
            {uri: 'a2ui://t', mimeType: 'text/plain', text: 'ignored'},
            {uri: 'a2ui://t', mimeType: A2UI_MIME_TYPE, text: JSON.stringify(data)},
          ],
        } as any,
        'a2ui://t',
      );
      assert.deepStrictEqual(parsed, [...surface, data]);
    });

    it('returns nothing when no block declares the A2UI MIME type', () => {
      assert.deepStrictEqual(
        parseA2uiMessages(
          {contents: [{uri: 'a2ui://t', mimeType: 'text/plain', text: 'nope'}]} as any,
          'a2ui://t',
        ),
        [],
      );
      assert.deepStrictEqual(parseA2uiMessages(undefined, 'a2ui://t'), []);
    });

    it('throws when a declared A2UI block holds invalid JSON', () => {
      assert.throws(
        () =>
          parseA2uiMessages(
            {contents: [{uri: 'a2ui://t', mimeType: A2UI_MIME_TYPE, text: 'not json'}]} as any,
            'a2ui://t',
          ),
        /Resource a2ui:\/\/t declares application\/a2ui\+json but does not hold valid JSON\./,
      );
    });
  });

  describe('ensureMessageVersion', () => {
    it('sets version to 1.0 when version property is missing', () => {
      const msg = {createSurface: {surfaceId: 's', catalogId: 'c'}} as any;
      assert.deepStrictEqual(ensureMessageVersion(msg), {
        version: '1.0',
        createSurface: {surfaceId: 's', catalogId: 'c'},
      });
    });

    it('sets version to 1.0 when version is null or undefined', () => {
      const msgNull = {version: null, createSurface: {surfaceId: 's', catalogId: 'c'}} as any;
      assert.deepStrictEqual(ensureMessageVersion(msgNull), {
        version: '1.0',
        createSurface: {surfaceId: 's', catalogId: 'c'},
      });

      const msgUndefined = {
        version: undefined,
        createSurface: {surfaceId: 's', catalogId: 'c'},
      } as any;
      assert.deepStrictEqual(ensureMessageVersion(msgUndefined), {
        version: '1.0',
        createSurface: {surfaceId: 's', catalogId: 'c'},
      });
    });

    it('preserves existing explicit version', () => {
      const msg1 = {version: '1.0', createSurface: {surfaceId: 's', catalogId: 'c'}} as any;
      assert.deepStrictEqual(ensureMessageVersion(msg1), msg1);

      const msg09 = {version: 'v0.9', createSurface: {surfaceId: 's', catalogId: 'c'}} as any;
      assert.deepStrictEqual(ensureMessageVersion(msg09), msg09);
    });

    it('returns primitive or non-object values as-is', () => {
      assert.strictEqual(ensureMessageVersion(null as any), null);
      assert.strictEqual(ensureMessageVersion(undefined as any), undefined);
      assert.strictEqual(ensureMessageVersion('test' as any), 'test');
    });

    it('sets the given default version when version property is missing', () => {
      const msg = {createSurface: {surfaceId: 's', catalogId: 'c'}} as any;
      assert.deepStrictEqual(ensureMessageVersion(msg, 'v0.9'), {
        version: 'v0.9',
        createSurface: {surfaceId: 's', catalogId: 'c'},
      });

      const msg1 = {version: '1.0', createSurface: {surfaceId: 's', catalogId: 'c'}} as any;
      assert.deepStrictEqual(ensureMessageVersion(msg1, 'v0.9'), msg1);
    });
  });
});

describe('createCallMcpToolImplementation defaultVersion option', () => {
  /** Processes every message through a processor that records the versions it receives. */
  const invokeWith = async (options?: {defaultVersion: string}) => {
    const versions: unknown[] = [];
    const processor = {
      processMessages(messages: unknown[]) {
        versions.push(...messages.map(message => (message as {version: unknown}).version));
      },
      model: {getSurface: () => undefined},
    } as unknown as MessageProcessor<any>;
    const client = createFakeClient({
      result: {
        content: [
          {
            type: 'resource',
            resource: {
              uri: 'a2ui://inline',
              mimeType: A2UI_MIME_TYPE,
              text: JSON.stringify([
                {updateDataModel: {surfaceId: 's', value: {}}},
                {version: 'v0.9', updateDataModel: {surfaceId: 's', value: {}}},
              ]),
            },
          },
        ],
      },
    });
    const catalog = new Catalog<any>(
      MCP_CATALOG_ID,
      '0.9',
      [],
      [
        createCallMcpToolImplementation(() => ({
          getMcpClientForTool: () => asClient(client),
          processor,
          ...options,
        })),
      ],
    );
    await catalog.invoker(
      'callMcpTool',
      {name: 'tool'},
      createTestDataContext(new DataModel({}), catalog),
    );
    return versions;
  };

  it('stamps 1.0 on messages without a version by default', async () => {
    assert.deepStrictEqual(await invokeWith(), ['1.0', 'v0.9']);
  });

  it('stamps the given version on messages without one and keeps explicit versions', async () => {
    assert.deepStrictEqual(await invokeWith({defaultVersion: 'v0.9'}), ['v0.9', 'v0.9']);
  });
});

describe('CallMcpToolImplementation', () => {
  const catalog = new Catalog<any>(MCP_CATALOG_ID, '0.9', [], [CallMcpToolImplementation]);

  afterEach(() => {
    resetMcpCatalogConfig();
  });

  it('fails with a message naming configureMcpCatalog until the host configures it', async () => {
    await assert.rejects(
      catalog.invoker(
        'callMcpTool',
        {name: 'ping'},
        createTestDataContext(new DataModel({}), catalog),
      ),
      (err: any) => {
        assert.ok(err instanceof A2uiExpressionError);
        assert.strictEqual(err.expression, 'callMcpTool');
        assert.ok(err.message.includes('configureMcpCatalog'));
        return true;
      },
    );
  });

  it('calls the client the host configured, reading the configuration on each call', async () => {
    const first = createFakeClient();
    const second = createFakeClient();
    const processor = new MessageProcessor([], async () => {});
    const context = createTestDataContext(new DataModel({}), catalog);

    configureMcpCatalog({getMcpClientForTool: () => asClient(first), processor});
    await catalog.invoker('callMcpTool', {name: 'ping'}, context);
    configureMcpCatalog({getMcpClientForTool: () => asClient(second)});
    await catalog.invoker('callMcpTool', {name: 'ping'}, context);

    assert.strictEqual(first.calls.length, 1);
    assert.strictEqual(second.calls.length, 1);
  });
});

describe('MCP App HTML resources in callMcpTool', () => {
  const APP_URI = 'ui://server/dashboard';
  const APP_HTML = '<!doctype html><div id="app">Dashboard</div>';

  it('extracts MCP App HTML from resources/read and writes it to targetDataPath and onMcpAppResource', async () => {
    const processor = new MessageProcessor([], async () => {});
    const client = createFakeClient({
      result: {
        content: [{type: 'text', text: 'Loaded dashboard'}],
        structuredContent: {total: 42},
        _meta: {ui: {resourceUri: APP_URI}},
      } as any,
      resources: {
        [APP_URI]: {
          contents: [
            {
              uri: APP_URI,
              mimeType: MCP_APP_MIME_TYPE,
              text: APP_HTML,
              _meta: {
                ui: {
                  csp: {connectDomains: ['https://api.example.com']},
                  permissions: {clipboardWrite: {}},
                },
              },
            } as any,
          ],
        },
      },
    });

    const received: McpAppResourcePayload[] = [];
    const impl = createCallMcpToolImplementation(() => ({
      defaultVersion: 'v0.9',
      getMcpClientForTool: () => asClient(client),
      processor,
      onMcpAppResource: payload => received.push(payload),
    }));
    const catalog = new Catalog(MCP_CATALOG_ID, '0.9', [], [impl]);
    const dataModel = new DataModel({});
    const context = createTestDataContext(dataModel, catalog);

    await catalog.invoker(
      'callMcpTool',
      {
        name: 'open_dashboard',
        arguments: {region: 'eu'},
        targetDataPath: '/mcpApp',
      },
      context,
    );

    assert.strictEqual(received.length, 1);
    assert.strictEqual(received[0].resourceUri, APP_URI);
    assert.strictEqual(received[0].html, APP_HTML);
    assert.deepStrictEqual(received[0].csp, {connectDomains: ['https://api.example.com']});
    assert.deepStrictEqual(received[0].permissions, {clipboardWrite: {}});
    assert.deepStrictEqual(received[0].toolInput, {region: 'eu'});
    assert.strictEqual((received[0].toolResult as any).structuredContent.total, 42);
    assert.deepStrictEqual(dataModel.get('/mcpApp'), received[0]);
  });

  it('resolves resource_link content blocks and inline MCP App resources', async () => {
    const processor = new MessageProcessor([], async () => {});
    const linkUri = 'ui://server/linked-widget';
    const inlineUri = 'ui://server/inline-widget';
    const client = createFakeClient({
      result: {
        content: [
          {type: 'resource_link', uri: linkUri, mimeType: MCP_APP_MIME_TYPE},
          {
            type: 'resource',
            resource: {
              uri: inlineUri,
              mimeType: MCP_APP_MIME_TYPE,
              blob: btoa('<p>Inline blob</p>'),
            },
          },
        ],
      } as any,
      resources: {
        [linkUri]: {
          contents: [{uri: linkUri, mimeType: MCP_APP_MIME_TYPE, text: '<p>Linked</p>'}],
        },
      },
    });

    const received: McpAppResourcePayload[] = [];
    const impl = createCallMcpToolImplementation(() => ({
      defaultVersion: 'v0.9',
      getMcpClientForTool: () => asClient(client),
      processor,
      onMcpAppResource: payload => received.push(payload),
    }));
    const catalog = new Catalog(MCP_CATALOG_ID, '0.9', [], [impl]);
    const context = createTestDataContext(new DataModel({}), catalog);

    await catalog.invoker('callMcpTool', {name: 'load_widgets'}, context);

    assert.strictEqual(received.length, 2);
    assert.strictEqual(received[0].resourceUri, linkUri);
    assert.strictEqual(received[0].html, '<p>Linked</p>');
    assert.strictEqual(received[1].resourceUri, inlineUri);
    assert.strictEqual(received[1].html, '<p>Inline blob</p>');
  });

  it('unit-tests extractMcpAppResourceLinkUris, extractInlineMcpAppResources, and parseMcpAppResources', () => {
    assert.deepStrictEqual(
      extractMcpAppResourceLinkUris([
        {type: 'resource_link', uri: 'ui://app/one', mimeType: 'text/html'},
        {type: 'resource_link', uri: 'https://example.com/app', mimeType: MCP_APP_MIME_TYPE},
        {type: 'resource_link', uri: 'a2ui://ignore', mimeType: A2UI_MIME_TYPE},
      ] as any),
      ['ui://app/one', 'https://example.com/app'],
    );

    assert.deepStrictEqual(
      extractInlineMcpAppResources([
        {
          type: 'resource',
          resource: {uri: 'ui://app/inline', mimeType: MCP_APP_MIME_TYPE, text: '<h1>Hi</h1>'},
        },
      ] as any),
      [{resourceUri: 'ui://app/inline', html: '<h1>Hi</h1>'}],
    );

    // RFC 2045 allows whitespace around the parameter separator; servers write both forms.
    assert.deepStrictEqual(
      extractInlineMcpAppResources([
        {
          type: 'resource',
          resource: {
            uri: 'ui://app/spaced',
            mimeType: 'text/html; profile=mcp-app',
            text: '<p>S</p>',
          },
        },
      ] as any),
      [{resourceUri: 'ui://app/spaced', html: '<p>S</p>'}],
    );

    assert.deepStrictEqual(
      parseMcpAppResources(
        {
          contents: [
            {uri: 'ui://app/read', mimeType: MCP_APP_MIME_TYPE, text: '<h1>Read</h1>'},
            {uri: 'ui://app/a2ui', mimeType: A2UI_MIME_TYPE, text: '[]'},
          ],
        } as any,
        'ui://app/read',
      ),
      [{resourceUri: 'ui://app/read', html: '<h1>Read</h1>'}],
    );
  });
});

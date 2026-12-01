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
import {describe, it} from 'node:test';

import {basicCatalog} from '@a2ui/web_core/catalogs/basic/v1';
import {Catalog, DynamicStringSchema, spec} from '@a2ui/web_core/v1_0';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import type {CallToolResult} from '@modelcontextprotocol/sdk/types.js';
import {z} from 'zod';

import {createCatalogSchemaFile} from '../../builder/catalog_schema.js';
import {ACTION_TOOL_NAME, readEmbedPayload} from '../../contract/index.js';
import {createA2uiApp} from '../server/create_a2ui_app.js';
import {registerExpressTools} from './register_express_tools.js';

const customCatalog = new Catalog(
  'https://example.com/catalogs/essentials/v1/catalog.json',
  '1.0',
  [
    {
      name: 'StatusBadge',
      schema: spec(
        z
          .object({
            text: DynamicStringSchema.describe('REF:#/$defs/DynamicString|Badge text.'),
            tone: z.enum(['neutral', 'info', 'success', 'warning', 'danger']).optional(),
          })
          .strict(),
        {mixins: [], required: ['text']},
      ),
    },
  ],
  [],
  {instructions: 'Use StatusBadge for compact status pills.'},
);

async function connectClient(
  server: McpServer,
): Promise<{client: Client; close: () => Promise<void>}> {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({name: 'express-test-client', version: '0.0.0'});
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return {
    client,
    close: async () => {
      await Promise.all([client.close(), server.close()]);
    },
  };
}

describe('registerExpressTools', () => {
  it('loads basicCatalog + custom catalog from catalogSchemaFile and compiles multi-catalog Express', async () => {
    const server = new McpServer({name: 'stage1-test', version: '1.0.0'});
    const catalogSchema = createCatalogSchemaFile([basicCatalog, customCatalog]);
    const app = createA2uiApp(server, {
      html: {text: '<!doctype html><title>Test</title>'},
      catalogSchema,
    });

    registerExpressTools(app, {allowSubmit: true});

    const {client, close} = await connectClient(server);
    try {
      const tools = await client.listTools();
      const guideTool = tools.tools.find(t => t.name === 'get_a2ui_guide');
      const renderTool = tools.tools.find(t => t.name === 'render_a2ui');
      assert.ok(guideTool, 'get_a2ui_guide should be registered');
      assert.ok(renderTool, 'render_a2ui should be registered');
      assert.equal(guideTool._meta, undefined, 'guide tool should be plain text without ui iframe');
      assert.equal(
        (renderTool._meta as Record<string, unknown> | undefined)?.['ui'] !== undefined,
        true,
        'render tool should carry MCP Apps ui metadata',
      );

      const guideResult = await client.callTool({name: 'get_a2ui_guide', arguments: {}});
      assert.equal(guideResult.isError, undefined);
      const guideText = (guideResult.content as Array<{text?: string}>)[0]?.text ?? '';
      assert.match(guideText, /StatusBadge/);
      assert.match(guideText, /Button/);
      assert.match(guideText, /`submit` \(follow-up\)/);
      assert.match(guideText, /Use StatusBadge for compact status pills\./);

      const renderResult = await client.callTool({
        name: 'render_a2ui',
        arguments: {
          express: [
            '```a2ui',
            '<a2ui>',
            'surface("decision_1")',
            '$/choice = "postgres"',
            'root = Column([',
            '  Text("### Pick a database"),',
            '  StatusBadge(text=formatString("Recommended: ${/choice}"), tone="success"),',
            '  Button(Text("Confirm"), action=Event("submit", {action: "pick_db", summary: $/choice}))',
            '])',
            '</a2ui>',
            '```',
          ].join('\n'),
          summary: 'Database selection card with PostgreSQL recommended.',
        },
      });
      assert.equal(renderResult.isError, undefined);
      const payload = readEmbedPayload(renderResult as CallToolResult);
      assert.equal(payload.ok, true);
      if (payload.ok) {
        const createSurface = (payload.payload.messages[0] as Record<string, unknown>)[
          'createSurface'
        ] as Record<string, unknown>;
        assert.equal(createSurface['surfaceId'], 'decision_1');
        assert.equal(createSurface['sendDataModel'], true);
        const components = createSurface['components'] as Array<Record<string, unknown>>;
        const badge = components.find(c => c['component'] === 'StatusBadge');
        assert.equal(badge?.['@catalogId'], customCatalog.id);
        assert.deepEqual(badge?.['text'], {
          '@call': 'formatString',
          catalogId: basicCatalog.id,
          args: {value: 'Recommended: ${/choice}'},
        });
      }

      // Built-in submit follow-up quotes both string and array payloads safely.
      const submitResult = await client.callTool({
        name: ACTION_TOOL_NAME,
        arguments: {
          name: 'submit',
          surfaceId: 'decision_1',
          context: {action: 'pick_db', summary: ['postgres', 'replica']},
        },
      });
      assert.equal(submitResult.isError, undefined);
      const submitPayload = readEmbedPayload(submitResult as CallToolResult);
      assert.equal(submitPayload.ok, true);
      if (submitPayload.ok) {
        assert.equal(
          submitPayload.payload.followUp?.text,
          'Submitted ("pick_db"): "[\\"postgres\\",\\"replica\\"]"',
        );
      }
    } finally {
      await close();
    }
  });

  it('supports Stage 2 dataRef authoritative merging, editableKeys, and component validation', async () => {
    const server = new McpServer({name: 'stage2-test', version: '1.0.0'});
    const catalogSchema = createCatalogSchemaFile([customCatalog]);
    const app = createA2uiApp(server, {
      html: {text: '<!doctype html><title>Domain</title>'},
      catalogSchema,
    });

    app.action(
      'flag_item',
      {description: 'Flags an item on the server.', argsSchema: {id: z.string()}},
      async ({id}) => ({text: `Flagged ${id}`}),
    );

    const resolvedSurfaceIds: string[] = [];
    registerExpressTools(app, {
      guideToolName: 'get_domain_guide',
      renderToolName: 'render_domain_view',
      examples: {
        status_pill: 'surface("ex")\nroot = StatusBadge(text="Live", tone="success")',
      },
      resolveDataRef: (ref, {surfaceId}) => {
        resolvedSurfaceIds.push(surfaceId);
        if (ref !== 'ref_42') return undefined;
        return {
          data: {
            authoritativePrice: '$925,000',
            selectedTab: 'overview',
          },
          editableKeys: ['selectedTab'],
          validateComponents: components =>
            components.some(c => c['tone'] === 'danger')
              ? ['Danger tone is forbidden for this data slice.']
              : undefined,
        };
      },
    });

    const {client, close} = await connectClient(server);
    try {
      const guide = await client.callTool({name: 'get_domain_guide', arguments: {}});
      const guideText = (guide.content as Array<{text?: string}>)[0]?.text ?? '';
      assert.match(guideText, /`flag_item` \(in-place action\)/);
      assert.match(guideText, /Authoritative `dataRef` injection/);
      assert.match(guideText, /#### status_pill/);

      // Authoritative key overrides model attempt; editableKey preserves model value.
      const okResult = await client.callTool({
        name: 'render_domain_view',
        arguments: {
          express: [
            'surface("listing_view")',
            '$/authoritativePrice = "$100"',
            '$/selectedTab = "mortgage"',
            'root = StatusBadge(text=$/authoritativePrice, tone="success")',
          ].join('\n'),
          summary: 'Shows authoritative listing price.',
          dataRef: 'ref_42',
        },
      });
      assert.equal(okResult.isError, undefined);
      assert.deepEqual(resolvedSurfaceIds, ['listing_view']);
      const payload = readEmbedPayload(okResult as CallToolResult);
      assert.equal(payload.ok, true);
      if (payload.ok) {
        const cs = (payload.payload.messages[0] as Record<string, unknown>)[
          'createSurface'
        ] as Record<string, unknown>;
        assert.deepEqual(cs['dataModel'], {
          authoritativePrice: '$925,000',
          selectedTab: 'mortgage',
        });
      }

      // Unknown dataRef fails with actionable error.
      const missingRef = await client.callTool({
        name: 'render_domain_view',
        arguments: {
          express: 'surface("x")\nroot = StatusBadge(text="Hi")',
          summary: 'Bad ref',
          dataRef: 'ref_missing',
        },
      });
      assert.equal(missingRef.isError, true);
      assert.match((missingRef.content as Array<{text?: string}>)[0]?.text ?? '', /ref_missing/);

      // Custom component guard rejects forbidden tone.
      const guarded = await client.callTool({
        name: 'render_domain_view',
        arguments: {
          express: 'surface("x")\nroot = StatusBadge(text="Hi", tone="danger")',
          summary: 'Guarded',
          dataRef: 'ref_42',
        },
      });
      assert.equal(guarded.isError, true);
      assert.match(
        (guarded.content as Array<{text?: string}>)[0]?.text ?? '',
        /Danger tone is forbidden/,
      );
    } finally {
      await close();
    }
  });

  it('returns actionable error diagnostics on unknown components and guides the model to retry', async () => {
    const server = new McpServer({name: 'error-test', version: '1.0.0'});
    const catalogSchema = createCatalogSchemaFile([customCatalog]);
    const app = createA2uiApp(server, {
      html: {text: '<!doctype html><title>Err</title>'},
      catalogSchema,
    });
    registerExpressTools(app);

    const {client, close} = await connectClient(server);
    try {
      const bad = await client.callTool({
        name: 'render_a2ui',
        arguments: {
          express: 'surface("bad")\nroot = NonExistentWidget(title="Oops")',
          summary: 'Broken card',
        },
      });
      assert.equal(bad.isError, true);
      const errText = (bad.content as Array<{text?: string}>)[0]?.text ?? '';
      assert.match(errText, /NonExistentWidget/);
      assert.match(errText, /StatusBadge/);
      assert.match(errText, /get_a2ui_guide/);
    } finally {
      await close();
    }
  });

  it('applies async transformMessages before validation and rendering', async () => {
    const server = new McpServer({name: 'transform-test', version: '1.0.0'});
    const catalogSchema = createCatalogSchemaFile([customCatalog]);
    const app = createA2uiApp(server, {
      html: {text: '<!doctype html><title>Transform</title>'},
      catalogSchema,
    });
    let observedSurfaceId = '';
    registerExpressTools(app, {
      transformMessages: async (messages, {surfaceId}) => {
        observedSurfaceId = surfaceId;
        const cloned = structuredClone(messages) as unknown as Array<Record<string, unknown>>;
        for (const msg of cloned) {
          const cs = msg['createSurface'] as Record<string, unknown> | undefined;
          const comps = cs?.['components'] as Array<Record<string, unknown>> | undefined;
          if (comps) {
            for (const comp of comps) {
              if (comp['component'] === 'StatusBadge') {
                comp['text'] = `${String(comp['text'])} (hydrated)`;
              }
            }
          }
        }
        return cloned as unknown as typeof messages;
      },
    });

    const {client, close} = await connectClient(server);
    try {
      const rendered = await client.callTool({
        name: 'render_a2ui',
        arguments: {
          express: 'surface("hydrated_card")\nroot = StatusBadge(text="Ready", tone="success")',
          summary: 'Hydrated badge',
        },
      });
      assert.equal(rendered.isError, undefined);
      assert.equal(observedSurfaceId, 'hydrated_card');
      const structured = rendered.structuredContent as {
        a2ui: {messages: Array<{createSurface?: {components?: Array<{text?: string}>}}>};
      };
      const badge = structured.a2ui.messages[0]?.createSurface?.components?.[0];
      assert.equal(badge?.text, 'Ready (hydrated)');
    } finally {
      await close();
    }
  });

  it('validates messages after transformMessages and supports catalog subsetting and defaultSendDataModel=false', async () => {
    const server = new McpServer({name: 'subset-test', version: '1.0.0'});
    const catalogSchema = createCatalogSchemaFile([basicCatalog, customCatalog]);
    const app = createA2uiApp(server, {
      html: {text: '<!doctype html><title>Subset</title>'},
      catalogSchema,
    });
    const handle = registerExpressTools(app, {
      defaultSendDataModel: false,
      transformMessages: messages => {
        const cloned = structuredClone(messages) as unknown as Array<Record<string, unknown>>;
        const cs = cloned[0]?.['createSurface'] as Record<string, unknown> | undefined;
        const comps = cs?.['components'] as Array<Record<string, unknown>> | undefined;
        if (comps?.[0]?.['text'] === 'corrupt') {
          comps[0]['tone'] = 'not_a_valid_tone';
        }
        return cloned as unknown as typeof messages;
      },
    });

    const customOnlyGuide = handle.getGuide([customCatalog.id]);
    assert.match(customOnlyGuide, /StatusBadge/);
    assert.throws(() => handle.getGuide(['https://example.com/unknown']), /Unknown catalog ID/);

    const compiled = handle.compile({
      express: 'surface("no_sdm")\nroot = StatusBadge(text="Static")',
    });
    const cs = (compiled.messages[0] as Record<string, unknown>)['createSurface'] as Record<
      string,
      unknown
    >;
    assert.equal(cs['sendDataModel'], undefined);

    const {client, close} = await connectClient(server);
    try {
      const invalidAfterTransform = await client.callTool({
        name: 'render_a2ui',
        arguments: {
          express: 'surface("bad_post")\nroot = StatusBadge(text="corrupt", tone="info")',
          summary: 'Should fail validation after transform',
        },
      });
      assert.equal(invalidAfterTransform.isError, true);
      assert.match(
        (invalidAfterTransform.content as Array<{text?: string}>)[0]?.text ?? '',
        /failed schema validation/i,
      );
    } finally {
      await close();
    }
  });
});

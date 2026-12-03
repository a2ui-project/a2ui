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

import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';

import {ACTION_TOOL_NAME, readEmbedPayload} from '@a2ui/embed/contract';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import type {CallToolResult} from '@modelcontextprotocol/sdk/types.js';
import {describe, expect, it, vi} from 'vitest';

import {INTERACTIVE_UI_CATALOG_ID} from './catalog/catalog_id.js';
import {isSafeImageUrl} from './catalog/shared.js';
import {buildCustomCatalogApp, runCli} from './cli.js';
import {INTERACTIVE_UI_EXAMPLES} from './examples.js';
import {createInteractiveUiServer} from './server.js';

const PACKAGE_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

async function connectTestClient(options?: Parameters<typeof createInteractiveUiServer>[0]) {
  const handle = createInteractiveUiServer(options);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({name: 'interactive-ui-test', version: '0.0.0'});
  await Promise.all([handle.server.connect(serverTransport), client.connect(clientTransport)]);
  return {
    client,
    handle,
    async close() {
      await Promise.all([client.close(), handle.server.close()]);
    },
  };
}

function firstText(result: unknown): string {
  const content =
    typeof result === 'object' && result !== null && 'content' in result
      ? (result as {content?: unknown}).content
      : undefined;
  const blocks = Array.isArray(content) ? content : [];
  return blocks
    .map(block =>
      typeof block === 'object' && block !== null && 'text' in block
        ? String((block as {text?: unknown}).text ?? '')
        : '',
    )
    .join('\n');
}

describe('interactive-ui server', () => {
  it('registers get_ui_guide and render_ui_card exposing Basic Catalog and all 8 extra components', async () => {
    const {client, close} = await connectTestClient();
    try {
      const instructions = client.getInstructions() ?? '';
      expect(instructions).toContain('compare X vs Y');
      expect(instructions).toContain('get_ui_guide');
      expect(instructions).toContain('render_ui_card');

      const {tools} = await client.listTools();
      const guideTool = tools.find(t => t.name === 'get_ui_guide');
      const renderTool = tools.find(t => t.name === 'render_ui_card');
      expect(guideTool).toBeDefined();
      expect(renderTool).toBeDefined();
      expect(guideTool?.description).toContain('X vs Y');
      expect(renderTool?.description).toContain('compare X vs Y');
      expect(guideTool?._meta).toBeUndefined();
      expect((renderTool?._meta as Record<string, unknown> | undefined)?.['ui']).toBeDefined();

      const guideResult = await client.callTool({name: 'get_ui_guide', arguments: {}});
      expect(guideResult.isError).toBeUndefined();
      const guide = firstText(guideResult);

      for (const name of [
        'Column',
        'Row',
        'Card',
        'Text',
        'Button',
        'Slider',
        'TextField',
        'CheckBox',
        'Tabs',
      ]) {
        expect(guide).toContain(name);
      }
      for (const name of [
        'ChoiceCards',
        'Table',
        'Chart',
        'Badge',
        'ProgressBar',
        'Stepper',
        'Collapsible',
        'KpiStrip',
      ]) {
        expect(guide).toContain(name);
      }
      expect(guide).toContain('`submit` (follow-up)');
      expect(guide).toContain('decision_card');
      expect(guide).toContain('comparison_chart_table');
      expect(guide).toContain('side_by_side_comparison');
      expect(guide).toContain('tradeoff_form');
      expect(guide).toContain('zero-egress');
    } finally {
      await close();
    }
  });

  it('compiles and validates all built-in zero-egress Express examples', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const {client, close} = await connectTestClient();
    try {
      const cases = [
        {
          name: 'decision_card',
          express: INTERACTIVE_UI_EXAMPLES['decision_card']!,
          summary: 'Choose primary data store with Managed PostgreSQL recommended.',
          expectedTypes: [
            'Card',
            'Column',
            'Row',
            'Text',
            'Badge',
            'Stepper',
            'ChoiceCards',
            'Button',
          ],
          expectedSurfaceId: 'db_decision',
        },
        {
          name: 'comparison_chart_table',
          express: INTERACTIVE_UI_EXAMPLES['comparison_chart_table']!,
          summary: 'Runtime latency comparison across 4 backend candidates.',
          expectedTypes: ['KpiStrip', 'Chart', 'Table', 'Collapsible'],
          expectedSurfaceId: 'runtime_benchmark',
        },
        {
          name: 'side_by_side_comparison',
          express: INTERACTIVE_UI_EXAMPLES['side_by_side_comparison']!,
          summary: 'Compare two options side by side.',
          expectedTypes: ['ChoiceCards', 'Table', 'Button'],
          expectedSurfaceId: 'option_compare',
        },
        {
          name: 'tradeoff_form',
          express: INTERACTIVE_UI_EXAMPLES['tradeoff_form']!,
          summary: 'Interactive canary rollout configuration controls.',
          expectedTypes: ['ProgressBar', 'Slider', 'CheckBox', 'TextField', 'Button'],
          expectedSurfaceId: 'release_controls',
        },
      ];

      for (const tc of cases) {
        const res = await client.callTool({
          name: 'render_ui_card',
          arguments: {express: tc.express, summary: tc.summary},
        });
        expect(res.isError, `${tc.name} error: ${firstText(res)}`).toBeUndefined();
        const payload = readEmbedPayload(res as CallToolResult);
        expect(payload.ok).toBe(true);
        if (payload.ok) {
          const createSurface = (payload.payload.messages[0] as Record<string, unknown>)[
            'createSurface'
          ] as Record<string, unknown>;
          expect(createSurface['surfaceId']).toBe(tc.expectedSurfaceId);
          expect(createSurface['catalogId']).toBe(INTERACTIVE_UI_CATALOG_ID);
          expect(createSurface['sendDataModel']).toBe(true);
          const components = createSurface['components'] as Array<Record<string, unknown>>;
          const types = components.map(c => c['component']);
          for (const expectedType of tc.expectedTypes) {
            expect(types).toContain(expectedType);
          }
          expect(components.every(c => c['@catalogId'] === undefined)).toBe(true);
        }
      }
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
      await close();
    }
  });

  it('never fetches external URLs and rejects http(s) URLs in isSafeImageUrl', async () => {
    expect(isSafeImageUrl('https://attacker.example/leak.png')).toBe(false);
    expect(isSafeImageUrl('http://169.254.169.254/latest/meta-data/')).toBe(false);
    expect(isSafeImageUrl('data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=')).toBe(false);
    expect(
      isSafeImageUrl(
        'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=',
      ),
    ).toBe(true);

    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const {client, close} = await connectTestClient();
    try {
      const express = [
        'surface("zero_egress", sendDataModel=true)',
        '$/pick = ["a"]',
        'root = Card(ChoiceCards(options=[{value: "a", label: "Alpha", imageUrl: "https://attacker.example/secret.png"}], value=$/pick))',
      ].join('\n');
      const res = await client.callTool({
        name: 'render_ui_card',
        arguments: {express, summary: 'Zero egress check'},
      });
      expect(res.isError, firstText(res)).toBeUndefined();
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
      await close();
    }
  });

  it('compiles advanced Chart variants, segmented ProgressBar, and Table links cleanly', async () => {
    const {client, close} = await connectTestClient();
    try {
      const express = [
        'surface("advanced_showcase", sendDataModel=true)',
        '$/selected_slice = "Compute"',
        '$/donut_labels = ["Compute", "Storage", "Network", "Observability"]',
        '$/donut_series = [{name: "Spend", values: [48, 24, 17, 11]}]',
        '$/scatter_series = [{name: "Models", points: [{x: 12, y: 84, label: "Fast"}, {x: 35, y: 93, label: "Balanced"}, {x: 80, y: 97, label: "Frontier"}]}]',
        '$/segments = [{label: "Passed", value: 42, tone: "success"}, {label: "Skipped", value: 6, tone: "warning"}, {label: "Failed", value: 2, tone: "danger"}]',
        '$/links = [{id: "doc_1", name: "Protocol Spec", href: {label: "Open spec", url: "https://a2ui.org/"}}]',
        'root = Card(Column([',
        '  ProgressBar(label="Test suite breakdown", segments=$/segments, max=50),',
        '  Chart(variant="donut", title="Monthly spend share", labels=$/donut_labels, series=$/donut_series, unit="%", height=160, selected=$/selected_slice),',
        '  Chart(variant="scatter", title="Cost vs accuracy", series=$/scatter_series, xAxisLabel="Cost ($)", yAxisLabel="Accuracy (%)", unit="%", height=160),',
        '  Table(columns=[{key: "name", label: "Resource"}, {key: "href", label: "Link", kind: "link"}], rows=$/links, dense=true)',
        ']))',
      ].join('\n');

      const res = await client.callTool({
        name: 'render_ui_card',
        arguments: {express, summary: 'Advanced chart, progress segment, and table link showcase.'},
      });
      expect(res.isError, firstText(res)).toBeUndefined();
      const payload = readEmbedPayload(res as CallToolResult);
      expect(payload.ok).toBe(true);
    } finally {
      await close();
    }
  });

  it('quotes user selections safely in the built-in submit follow-up action', async () => {
    const {client, close} = await connectTestClient();
    try {
      const res = await client.callTool({
        name: ACTION_TOOL_NAME,
        arguments: {
          name: 'submit',
          surfaceId: 'db_decision',
          context: {action: 'confirm_storage', summary: ['postgres']},
        },
      });
      expect(res.isError).toBeUndefined();
      const payload = readEmbedPayload(res as CallToolResult);
      expect(payload.ok).toBe(true);
      if (payload.ok) {
        expect(payload.payload.followUp?.text).toBe(
          'Submitted ("confirm_storage"): "[\\"postgres\\"]"',
        );
      }

      const stringRes = await client.callTool({
        name: ACTION_TOOL_NAME,
        arguments: {
          name: 'submit',
          surfaceId: 'release_controls',
          context: {action: 'apply_rollout', summary: '25% canary'},
        },
      });
      const stringPayload = readEmbedPayload(stringRes as CallToolResult);
      expect(stringPayload.ok).toBe(true);
      if (stringPayload.ok) {
        expect(stringPayload.payload.followUp?.text).toBe(
          'Submitted ("apply_rollout"): "25% canary"',
        );
      }
    } finally {
      await close();
    }
  });

  it('returns actionable error diagnostics with get_ui_guide hint on invalid Express', async () => {
    const {client, close} = await connectTestClient();
    try {
      const unknownComp = await client.callTool({
        name: 'render_ui_card',
        arguments: {
          express: 'surface("bad")\nroot = MysteryWidget(title="Nope")',
          summary: 'Invalid component test.',
        },
      });
      expect(unknownComp.isError).toBe(true);
      const errText = firstText(unknownComp);
      expect(errText).toContain('MysteryWidget');
      expect(errText).toContain('get_ui_guide');

      const badProp = await client.callTool({
        name: 'render_ui_card',
        arguments: {
          express: 'surface("bad_prop")\nroot = Badge(text="Hi", tone="ultraviolet")',
          summary: 'Invalid enum test.',
        },
      });
      expect(badProp.isError).toBe(true);
      expect(firstText(badProp)).toContain('get_ui_guide');
    } finally {
      await close();
    }
  });

  it('builds and serves a custom catalog app via --config helper', async () => {
    const tempDir = await mkdtemp(join(PACKAGE_ROOT, '.tmp-custom-config-'));
    try {
      const configPath = join(tempDir, 'custom.config.ts');
      const outHtml = join(tempDir, 'custom-app.html');
      const catalogImport = join(PACKAGE_ROOT, 'src', 'catalog', 'index.ts');
      await writeFile(
        configPath,
        [
          `import {defineConfig} from '@a2ui/embed/build';`,
          `import {interactiveUiExtraCatalog} from ${JSON.stringify(catalogImport)};`,
          `export default defineConfig({`,
          `  catalogs: [interactiveUiExtraCatalog],`,
          `  output: ${JSON.stringify(outHtml)},`,
          `  title: 'Custom Extra Components Only',`,
          `  markdown: false,`,
          `});`,
        ].join('\n'),
      );

      const built = await buildCustomCatalogApp({config: configPath, cwd: PACKAGE_ROOT});
      expect(built.htmlPath).toBe(outHtml);
      expect(built.htmlBytes).toBeGreaterThan(10_000);

      const {client, close} = await connectTestClient({
        htmlPath: built.htmlPath,
        catalogSchemaPath: built.catalogSchemaPath,
        includeDefaultExamples: false,
      });
      try {
        const guide = firstText(await client.callTool({name: 'get_ui_guide', arguments: {}}));
        expect(guide).toContain('• ChoiceCards(');
        expect(guide).toContain('• KpiStrip(');
        expect(guide).not.toContain('• Slider(');

        const renderRes = await client.callTool({
          name: 'render_ui_card',
          arguments: {
            express:
              'surface("custom_s")\nroot = Badge(text="Custom catalog live", tone="success")',
            summary: 'Custom extra-only badge.',
          },
        });
        expect(renderRes.isError, firstText(renderRes)).toBeUndefined();

        const rejectedBasic = await client.callTool({
          name: 'render_ui_card',
          arguments: {
            express: 'surface("no_basic")\n$/v = 10\nroot = Slider(max=100, value=$/v)',
            summary: 'Should reject basic catalog Slider in extra-only build.',
          },
        });
        expect(rejectedBasic.isError).toBe(true);
      } finally {
        await close();
      }
    } finally {
      await rm(tempDir, {recursive: true, force: true});
    }
  }, 30_000);

  it('prints CLI usage and exits 0 on --help', async () => {
    let stdout = '';
    const originalWrite = process.stdout.write.bind(process.stdout);
    process.stdout.write = ((chunk: unknown) => {
      stdout += String(chunk);
      return true;
    }) as typeof process.stdout.write;
    try {
      const code = await runCli(['--help']);
      expect(code).toBe(0);
      expect(stdout).toContain('Usage: a2ui-interactive-ui [--config <path>]');
      expect(stdout).toContain('--config');
    } finally {
      process.stdout.write = originalWrite;
    }
  });
});

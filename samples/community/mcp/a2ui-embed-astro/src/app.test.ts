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

import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import type {CallToolResult} from '@modelcontextprotocol/sdk/types.js';
import {describe, expect, it} from 'vitest';

import {createServer, SERVER_INSTRUCTIONS} from './app.js';
import {HARD_DATA_MODEL_LIMIT_BYTES} from './catalog/model.js';
import {writeTestAppFiles} from './testing/validation.js';
import {TAIL_HOIST_RULE} from './tools.js';

interface EmbedPayload {
  contractVersion: string;
  messages: Array<Record<string, unknown>>;
  followUp?: {text: string};
}

const TOOL_PREFIX = 'mcp_a2ui-astro_astro_';
const A2UI_IN_TEXT = /createSurface|updateComponents|updateDataModel|"@path"|"component"\s*:/;

function textOf(result: CallToolResult): string {
  return result.content.map(block => (block.type === 'text' ? block.text : '')).join('\n');
}

function payloadOf(result: CallToolResult): EmbedPayload | undefined {
  return (result.structuredContent as {a2ui?: EmbedPayload} | undefined)?.a2ui;
}

function componentTypesOf(result: CallToolResult): string[] {
  const messages = payloadOf(result)?.messages ?? [];
  const updateComp = messages.find(m => 'updateComponents' in m) as
    | {updateComponents: {components: Array<{component: string}>}}
    | undefined;
  return updateComp?.updateComponents.components.map(c => c.component) ?? [];
}

async function connect() {
  const client = new Client({name: 'astro-test', version: '1.0.0'});
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const {server, app} = createServer({
    env: {ASTRO_APP_HTML: writeTestAppFiles(), ASTRO_NO_AI: '1'},
  });
  await server.connect(serverTransport);
  await client.connect(clientTransport);

  async function call(name: string, args: Record<string, unknown>): Promise<CallToolResult> {
    const result = (await client.callTool({name, arguments: args})) as CallToolResult;
    expect(A2UI_IN_TEXT.test(textOf(result))).toBe(false);
    return result;
  }

  return {client, app, call};
}

describe('a2ui-embed-astro MCP server', () => {
  it('registers verify_celestial_discovery + app-only a2ui_action within <=64 chars, exposes describeActions(), and enforces TAIL_HOIST_RULE', async () => {
    const {client, app} = await connect();
    const {tools} = await client.listTools();
    expect(tools.map(t => t.name).sort()).toEqual(['a2ui_action', 'verify_celestial_discovery']);

    for (const tool of tools) {
      const fullName = `${TOOL_PREFIX}${tool.name}`;
      expect(fullName.length).toBeLessThanOrEqual(64);
      expect(fullName).toMatch(/^[a-zA-Z0-9_-]{1,64}$/);
    }
    expect(`${TOOL_PREFIX}verify_celestial_discovery`.length).toBe(47);

    expect(client.getInstructions()).toBe(SERVER_INSTRUCTIONS);
    expect(SERVER_INSTRUCTIONS).toContain(TAIL_HOIST_RULE);
    expect(tools.find(t => t.name === 'verify_celestial_discovery')?.description).toContain(
      TAIL_HOIST_RULE,
    );

    const described = app.describeActions();
    expect(described).toContain('lock_best_period');
    expect(described).toContain('set_verdict');
    expect(described).toContain('draft_discovery_report');
  });

  it('composes distinct evidence-driven widget sets across all 5 discovery categories within <= 12 KiB dataModel budget', async () => {
    const {call} = await connect();

    // 1. Variable / Eclipsing Binary (EMONT V1)
    const emont = await call('verify_celestial_discovery', {target: 'EMONT V1'});
    expect(emont.isError).toBeFalsy();
    expect(textOf(emont)).toContain('EMONT V1');
    expect(textOf(emont)).toContain(TAIL_HOIST_RULE);
    expect(componentTypesOf(emont)).toEqual([
      'ObservatoryShell',
      'PhaseFoldExplorer',
      'PeriodogramPlot',
      'CatalogSubmissionBar',
    ]);

    // 2. Transiting Exoplanet (TOI-6412 b)
    const toi = await call('verify_celestial_discovery', {target: 'TOI-6412 b'});
    expect(toi.isError).toBeFalsy();
    expect(componentTypesOf(toi)).toEqual([
      'ObservatoryShell',
      'PhaseFoldExplorer',
      'TransitVettingPanel',
      'RadialVelocityPlot',
      'CatalogSubmissionBar',
    ]);

    // 3. Moving Near-Earth Asteroid (2026 UX4) — SkyBlinkComparator ONLY!
    const neo = await call('verify_celestial_discovery', {target: '2026 UX4'});
    expect(neo.isError).toBeFalsy();
    expect(componentTypesOf(neo)).toEqual([
      'ObservatoryShell',
      'SkyBlinkComparator',
      'CatalogSubmissionBar',
    ]);

    // 4. Type Ia Supernova (SN 2026abx) — raw LC + Spectrum (or host diff when asked!)
    const sn = await call('verify_celestial_discovery', {target: 'SN 2026abx'});
    expect(sn.isError).toBeFalsy();
    expect(componentTypesOf(sn)).toEqual([
      'ObservatoryShell',
      'PhaseFoldExplorer',
      'SpectrumMatcher',
      'CatalogSubmissionBar',
    ]);

    const snHostDiff = await call('verify_celestial_discovery', {
      target: 'SN 2026abx',
      prompt: 'Check host galaxy offset and difference image subtraction',
    });
    expect(snHostDiff.isError).toBeFalsy();
    expect(componentTypesOf(snHostDiff)).toEqual([
      'ObservatoryShell',
      'SkyBlinkComparator',
      'SpectrumMatcher',
      'CatalogSubmissionBar',
    ]);

    // 5. High-Proper-Motion White Dwarf (WD J1914+4412) — HR + Proper Motion + Spectrum (no LC!)
    const wd = await call('verify_celestial_discovery', {target: 'WD J1914+4412'});
    expect(wd.isError).toBeFalsy();
    expect(componentTypesOf(wd)).toEqual([
      'ObservatoryShell',
      'HrDiagramPlot',
      'SkyBlinkComparator',
      'SpectrumMatcher',
      'CatalogSubmissionBar',
    ]);

    // Verify dataModel payloads fit strictly under 12 KiB
    for (const res of [emont, toi, neo, sn, wd]) {
      const dmMsg = payloadOf(res)!.messages.find(m => 'updateDataModel' in m) as {
        updateDataModel: {value: unknown};
      };
      expect(Buffer.byteLength(JSON.stringify(dmMsg.updateDataModel.value))).toBeLessThanOrEqual(
        HARD_DATA_MODEL_LIMIT_BYTES,
      );
    }
  });

  it('handles in-place lock_best_period, set_verdict, and draft_discovery_report follow-up routes cleanly', async () => {
    const {call} = await connect();
    const emont = await call('verify_celestial_discovery', {
      target: 'Gaia DR3 1977044403522784512',
    });
    const surfaceId = (
      payloadOf(emont)!.messages.find(m => 'createSurface' in m)!['createSurface'] as {
        surfaceId: string;
      }
    ).surfaceId;

    const lockRes = await call('a2ui_action', {
      name: 'lock_best_period',
      surfaceId,
      context: {targetId: 'emont_v1', trialPeriod: 11.1790985},
    });
    expect(lockRes.isError).toBeFalsy();
    expect(textOf(lockRes)).toContain('11.1790985');
    expect(textOf(lockRes)).toContain('EMONT V1');
    const lockMsgs = payloadOf(lockRes)!.messages;
    expect(lockMsgs).toHaveLength(2);

    const verdictRes = await call('a2ui_action', {
      name: 'set_verdict',
      surfaceId,
      context: {targetId: 'emont_v1', verdict: 'Needs Vetting', trialPeriod: 11.1791},
    });
    expect(verdictRes.isError).toBeFalsy();
    expect(textOf(verdictRes)).toContain('Needs Vetting');
    expect(textOf(verdictRes)).toContain('EMONT V1');

    const followUpRes = await call('a2ui_action', {
      name: 'draft_discovery_report',
      surfaceId,
      context: {
        designation: 'EMONT V1',
        catalogId: 'Gaia DR3 1977044403522784512',
        registryName: 'VSX',
        verdict: 'Confirmed',
      },
    });
    expect(followUpRes.isError).toBeFalsy();
    const followUpText = payloadOf(followUpRes)?.followUp?.text ?? '';
    expect(followUpText).toContain('"VSX"');
    expect(followUpText).toContain('"EMONT V1"');
    expect(followUpText).toContain('"Gaia DR3 1977044403522784512"');
    expect(followUpText).toContain('"Confirmed"');
  });

  it('ingests custom raw observational arrays and reports helpful text for unknown targets', async () => {
    const {call} = await connect();

    // Custom moving asteroid epochs
    const customNeo = await call('verify_celestial_discovery', {
      designation: 'CUSTOM-NEO-99',
      astrometry_epochs: [
        {mjd: 61100.1, ra_deg: 45.0, dec_deg: 12.0, mag: 19.0},
        {mjd: 61100.12, ra_deg: 45.005, dec_deg: 12.002, mag: 19.1},
        {mjd: 61100.14, ra_deg: 45.01, dec_deg: 12.004, mag: 19.0},
      ],
    });
    expect(customNeo.isError).toBeFalsy();
    expect(textOf(customNeo)).toContain('CUSTOM-NEO-99');
    expect(componentTypesOf(customNeo)).toEqual([
      'ObservatoryShell',
      'SkyBlinkComparator',
      'CatalogSubmissionBar',
    ]);

    // Unknown target string with no raw arrays returns helpful text listing curated targets
    const unknown = await call('verify_celestial_discovery', {target: 'UNKNOWN-GALAXY-9999'});
    expect(unknown.isError).toBeFalsy();
    expect(textOf(unknown)).toContain('No curated discovery matched');
    expect(textOf(unknown)).toContain('EMONT V1');
    expect(textOf(unknown)).toContain(TAIL_HOIST_RULE);
  });
});

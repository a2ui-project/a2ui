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

import {InMemoryCatalogProvider} from '@a2ui/agent';
import {createA2uiApp} from '@a2ui/embed/mcp/server';
import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {describe, expect, it} from 'vitest';

import {ASTRO_CATALOG_ID} from '../catalog/catalog_id.js';
import {CURATED_DISCOVERIES, type CuratedDiscoveryId} from '../domain/datasets.js';
import {catalogSchemaFile} from '../testing/validation.js';
import {
  ASTRO_EXPRESS_EXAMPLES,
  createAgentExpressComposer,
  createAstroExpressProcessor,
  finalizeExpressMessages,
  type ExpressGenerationRequest,
  type ExpressLlmClient,
} from './agent_express_composer.js';
import {prepareAstroDataModel} from './astro_composer.js';
import {ACTIONS, FOLLOW_UPS} from './events.js';

function makeAppWithActions() {
  const app = createA2uiApp(new McpServer({name: 'astro-express-test', version: '0.0.0'}), {
    html: {text: '<!doctype html>'},
    catalogSchema: catalogSchemaFile(),
  });
  app.action(
    'lock_best_period',
    {
      description: ACTIONS.lock_best_period.description,
      argsSchema: ACTIONS.lock_best_period.argsSchema,
    },
    async () => ({text: 'ok', a2ui: []}),
  );
  app.action(
    'set_verdict',
    {
      description: ACTIONS.set_verdict.description,
      argsSchema: ACTIONS.set_verdict.argsSchema,
    },
    async () => ({text: 'ok', a2ui: []}),
  );
  app.followUp('draft_discovery_report', {
    description: FOLLOW_UPS.draft_discovery_report.description,
    template: FOLLOW_UPS.draft_discovery_report.template,
    argsSchema: FOLLOW_UPS.draft_discovery_report.argsSchema,
    maxValueLength: FOLLOW_UPS.draft_discovery_report.maxValueLength,
  });
  return app;
}

describe('@a2ui/agent Express integration on astroCatalog', () => {
  it('loads schema directly with no manual protocolVersion override, injects app.describeActions(), and validates all 5 few-shot examples', () => {
    const schemaFile = catalogSchemaFile();
    const rawSchema = schemaFile.catalogs[ASTRO_CATALOG_ID] as Record<string, unknown>;

    // embed/4-build preserves protocolVersion & instructions, so InMemoryCatalogProvider(rawSchema).load() works directly!
    const loaded = new InMemoryCatalogProvider(rawSchema).load();
    expect(loaded.id).toBe(ASTRO_CATALOG_ID);

    const app = makeAppWithActions();
    const actionInstructions = app.describeActions();
    expect(actionInstructions).toContain('lock_best_period');
    expect(actionInstructions).toContain('set_verdict');
    expect(actionInstructions).toContain('draft_discovery_report');

    const processor = createAstroExpressProcessor(schemaFile, actionInstructions);
    expect(processor.promptSnippet).toContain('ObservatoryShell');
    expect(processor.promptSnippet).toContain('PhaseFoldExplorer');
    expect(processor.promptSnippet).toContain('SkyBlinkComparator');
    expect(processor.promptSnippet).toContain('foldPhotometry');
    expect(processor.promptSnippet).toContain('lock_best_period');
    expect(processor.promptSnippet).toContain('draft_discovery_report');

    const exampleToDiscovery: Record<string, CuratedDiscoveryId> = {
      eclipsing_binary_phase_fold: 'emont_v1',
      exoplanet_transit_vetting_rv: 'toi_6412_b',
      moving_asteroid_sky_blink: 'neo_2026_ux4',
      supernova_transient_spectrum: 'sn_2026abx',
      white_dwarf_compact_remnant: 'wd_j1914',
    };

    for (const [exampleName, expressBlock] of Object.entries(ASTRO_EXPRESS_EXAMPLES)) {
      const discoveryId = exampleToDiscovery[exampleName]!;
      const prepared = prepareAstroDataModel(CURATED_DISCOVERIES[discoveryId]);
      const parts = processor.parseResponse(expressBlock);
      const rawMessages = parts.flatMap(p => (p.type === 'a2ui' ? p.a2ui : []));
      expect(rawMessages.length, `Example ${exampleName} should compile`).toBeGreaterThan(0);

      const finalized = finalizeExpressMessages({
        rawMessages,
        targetSurfaceId: prepared.surfaceId,
        authoritativeDataModel: prepared.dataModel,
      });
      const check = app.validate(finalized.a2ui);
      expect(
        check.ok,
        `Example ${exampleName} failed validation: ${check.errors.map(e => e.message).join('; ')}`,
      ).toBe(true);
    }
  });

  it('merges authoritative observational dataModel, blocks hallucinated arrays/coords & path keys, and preserves safe UI overrides', async () => {
    const app = makeAppWithActions();
    const fakeLlm: ExpressLlmClient = {
      modelName: 'gemini-flash-test',
      async generateExpress(): Promise<string> {
        return `<a2ui>
surface("astro_sn_2026abx", sendDataModel=true)
$/photometry = {mjdOrigin: 0, points: [[0, 99.9, 0, 0]]}
$/meta = {designation: "HALLUCINATED SN"}
$/path = "illegal_key"
$/verdict = "Candidate"
$/templateName = "SN II"
$/statusNote = "Inspecting Si II and H-alpha contrast on SN 2026abx"
phase_explorer = PhaseFoldExplorer(photometry=$/photometry, folded=foldPhotometry($/photometry, $/trialPeriod, $/viewMode, $/activeBands), viewMode=$/viewMode, activeBands=$/activeBands, initialZoom="raw", title="SN 2026abx Light Curve")
spectrum_matcher = SpectrumMatcher(spectrum=$/spectrum, matched=matchSpectrumLines($/spectrum, $/trialZ, $/ejectaKms, $/templateName), trialZ=$/trialZ, ejectaKms=$/ejectaKms, templateName=$/templateName, title="DBSP Spectrum")
submission_bar = CatalogSubmissionBar(registryExport=formatRegistryExport($/meta, $/trialPeriod, $/trialZ, $/verdict), verdict=$/verdict, statusNote=$/statusNote, lockVerdictAction=Event("set_verdict", {targetId: $/id, verdict: $/verdict, trialZ: $/trialZ}), followUpLabel="Draft TNS Report", followUpAction=Event("draft_discovery_report", {designation: $/meta/designation, catalogId: $/meta/catalogId, registryName: $/meta/registryName, verdict: $/verdict}))
root = ObservatoryShell(meta=$/meta, verdict=$/verdict, subtitle="Type Ia Supernova", callout="Mounted raw light curve and optical spectrum matcher to inspect decline and Si II lines.", children=[phase_explorer, spectrum_matcher], footer=submission_bar)
</a2ui>`;
      },
    };

    const composer = createAgentExpressComposer({
      catalogSchemaFile: catalogSchemaFile(),
      actionInstructions: app.describeActions(),
      llm: fakeLlm,
    });

    const sn = CURATED_DISCOVERIES.sn_2026abx;
    const composed = await composer.composeDiscovery(
      sn,
      {prompt: 'Classify SN 2026abx light curve and spectrum'},
      msgs => app.validate(msgs),
    );

    expect(composed.compositionSource).toContain('@a2ui/agent Express (gemini-flash-test)');
    expect(composed.text).toContain('@a2ui/agent Express (gemini-flash-test)');

    const updateDataMsg = composed.a2ui.find(m => 'updateDataModel' in m) as {
      updateDataModel: {value: Record<string, unknown>};
    };
    const dm = updateDataMsg.updateDataModel.value;

    // Hallucinated meta, photometry, and illegal 'path' key must be discarded
    expect(dm['path']).toBeUndefined();
    expect((dm['meta'] as {designation: string}).designation).toBe('SN 2026abx');
    expect((dm['photometry'] as {points: unknown[]}).points).toHaveLength(
      sn.photometry!.points.length,
    );

    // Safe scalar UI overrides preserved
    expect(dm['verdict']).toBe('Candidate');
    expect(dm['templateName']).toBe('SN II');
    expect(dm['statusNote']).toBe('Inspecting Si II and H-alpha contrast on SN 2026abx');
  });

  it('rejects widgets referencing absent modalities and repairs cleanly on 1-shot retry', async () => {
    const app = makeAppWithActions();
    const promptsReceived: ExpressGenerationRequest[] = [];
    let attempt = 0;

    const repairingLlm: ExpressLlmClient = {
      modelName: 'gemini-flash-repair-test',
      async generateExpress(req): Promise<string> {
        promptsReceived.push(req);
        attempt += 1;
        if (attempt === 1) {
          // Illegal on neo_2026_ux4: hasPhotometry=false!
          return `<a2ui>
surface("astro_neo_2026_ux4", sendDataModel=true)
phase_explorer = PhaseFoldExplorer(photometry=$/photometry, folded=foldPhotometry($/photometry, $/trialPeriod, $/viewMode, $/activeBands), title="Invalid Light Curve")
sky_blink = SkyBlinkComparator(skyField=$/skyField, blinkEpochIdx=$/blinkEpochIdx, initialOverlay="blink", title="Sky Blinker")
submission_bar = CatalogSubmissionBar(registryExport=formatRegistryExport($/meta, $/trialPeriod, $/trialZ, $/verdict), verdict=$/verdict, statusNote=$/statusNote)
root = ObservatoryShell(meta=$/meta, verdict=$/verdict, children=[phase_explorer, sky_blink], footer=submission_bar)
</a2ui>`;
        }
        return ASTRO_EXPRESS_EXAMPLES['moving_asteroid_sky_blink']!;
      },
    };

    const composer = createAgentExpressComposer({
      catalogSchemaFile: catalogSchemaFile(),
      actionInstructions: app.describeActions(),
      llm: repairingLlm,
    });

    const neo = CURATED_DISCOVERIES.neo_2026_ux4;
    const repaired = await composer.composeDiscovery(
      neo,
      {prompt: 'Verify fast-moving asteroid 2026 UX4'},
      msgs => app.validate(msgs),
    );

    expect(promptsReceived).toHaveLength(2);
    expect(promptsReceived[1]?.prompt).toContain('hasPhotometry=false');
    expect(repaired.compositionSource).toContain('@a2ui/agent Express (gemini-flash-repair-test)');

    const updateComp = repaired.a2ui.find(
      (m): m is Extract<(typeof repaired.a2ui)[number], {updateComponents: unknown}> =>
        'updateComponents' in m,
    );
    const types = updateComp!.updateComponents.components.map(c => c.component);
    expect(types).toContain('SkyBlinkComparator');
    expect(types).not.toContain('PhaseFoldExplorer');
  });

  it('rejects compositions exceeding 3 body widgets and falls back cleanly on double failure or no-AI mode', async () => {
    const app = makeAppWithActions();
    const tooManyWidgetsLlm: ExpressLlmClient = {
      modelName: 'gemini-overcrowded',
      async generateExpress(): Promise<string> {
        // 4 body widgets on toi_6412_b exceeds the 3-widget compactness budget
        return `<a2ui>
surface("astro_toi_6412_b", sendDataModel=true)
p = PhaseFoldExplorer(photometry=$/photometry, folded=foldPhotometry($/photometry, $/trialPeriod, $/viewMode, $/activeBands), trialPeriod=$/trialPeriod)
per = PeriodogramPlot(periodogram=$/periodogram, trialPeriod=$/trialPeriod)
vet = TransitVettingPanel(vetting=$/vetting)
rv = RadialVelocityPlot(rv=$/rv, rvFit=evaluateRvFit($/rv, $/trialPeriod), trialPeriod=$/trialPeriod)
sub = CatalogSubmissionBar(registryExport=formatRegistryExport($/meta, $/trialPeriod, $/trialZ, $/verdict), verdict=$/verdict)
root = ObservatoryShell(meta=$/meta, verdict=$/verdict, children=[p, per, vet, rv], footer=sub)
</a2ui>`;
      },
    };

    const composer = createAgentExpressComposer({
      catalogSchemaFile: catalogSchemaFile(),
      actionInstructions: app.describeActions(),
      llm: tooManyWidgetsLlm,
    });

    const fallback = await composer.composeDiscovery(
      CURATED_DISCOVERIES.toi_6412_b,
      {prompt: 'Vet TOI-6412 b'},
      msgs => app.validate(msgs),
    );
    expect(fallback.compositionSource).toBe('deterministic fallback');

    // No-LLM deterministic mode across all 5 categories validates cleanly
    const noAiComposer = createAgentExpressComposer({
      catalogSchemaFile: catalogSchemaFile(),
      actionInstructions: app.describeActions(),
    });
    for (const id of Object.keys(CURATED_DISCOVERIES) as CuratedDiscoveryId[]) {
      const view = await noAiComposer.composeDiscovery(CURATED_DISCOVERIES[id], {}, msgs =>
        app.validate(msgs),
      );
      expect(view.compositionSource).toBe('deterministic fallback');
      expect(app.validate(view.a2ui).ok).toBe(true);
    }
  });
});

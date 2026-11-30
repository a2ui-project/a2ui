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
 * Evidence-driven LLM UI Composer powered by `@a2ui/agent`
 * (`InMemoryCatalogProvider` + `A2uiGenerator` + `ExpressFormatFactory`) and Gemini.
 *
 * Gemini inspects the discovery's available `modalities` flags, physical highlights,
 * and the observer's verification prompt, then composes ONLY the 1–3 highest-value
 * scientific widgets in A2UI Express DSL (`<a2ui>...</a2ui>`). The server enforces
 * strict modality guards (forbidding any widget or binding referencing an absent
 * data slice), merges its authoritative observational `dataModel` (blocking any
 * hallucinated coordinates/magnitudes/arrays), validates via `app.validate(...)`,
 * and runs 1 fast repair retry on compilation/validation errors before falling back.
 */

import {
  A2uiError,
  A2uiGenerator,
  CatalogConfig,
  ExpressFormatFactory,
  InMemoryCatalogProvider,
  type A2uiRequestProcessor,
} from '@a2ui/agent';
import type {CatalogSchemaFile} from '@a2ui/embed/contract';
import type {A2uiValidationResult} from '@a2ui/embed/mcp/server';
import {GoogleGenAI} from '@google/genai';

import {ASTRO_CATALOG_ID} from '../catalog/catalog_id.js';
import {
  DiscoveryVerdictSchema,
  HARD_DATA_MODEL_LIMIT_BYTES,
  type AstroDiscoveryData,
  type ModalityFlags,
} from '../catalog/model.js';
import {astroGeminiApiKey, astroModelName, DEFAULT_ASTRO_MODEL} from '../config.js';
import {createSurfaceMessages, jsonBytes, type A2uiComponent, type A2uiMessage} from './a2ui.js';
import {
  buildAstroSummaryText,
  composeAstroDiscoveryView,
  prepareAstroDataModel,
  type AstroServerDataModel,
  type ComposeAstroOptions,
  type ComposedAstroView,
} from './astro_composer.js';

const THINKING_BUDGET = 256;
const LLM_TIMEOUT_MS = 22_000;
const PRIMARY_PROBE_TIMEOUT_MS = 7_500;
const FALLBACK_FLASH_MODELS = ['gemini-3-flash-preview', 'gemini-flash-lite-latest'] as const;
const MAX_BODY_WIDGETS = 3;

export interface ExpressGenerationRequest {
  readonly system: string;
  readonly prompt: string;
  readonly signal?: AbortSignal;
}

export interface ExpressLlmClient {
  readonly modelName: string;
  generateExpress(request: ExpressGenerationRequest): Promise<string>;
}

function isTransientError(error: unknown): boolean {
  return /\b(429|503)\b|UNAVAILABLE|RESOURCE_EXHAUSTED|AbortError|TimeoutError|aborted/i.test(
    String(error),
  );
}

export class GeminiExpressLlmClient implements ExpressLlmClient {
  private readonly client: GoogleGenAI;
  private activeModelName: string;

  constructor(
    apiKey: string,
    readonly configuredModelName: string = DEFAULT_ASTRO_MODEL,
  ) {
    this.client = new GoogleGenAI({apiKey});
    this.activeModelName = configuredModelName;
  }

  get modelName(): string {
    return this.activeModelName;
  }

  private candidateModels(): string[] {
    if (this.activeModelName !== DEFAULT_ASTRO_MODEL) {
      return [this.activeModelName];
    }
    return [this.activeModelName, ...FALLBACK_FLASH_MODELS.filter(m => m !== this.activeModelName)];
  }

  async generateExpress({system, prompt, signal}: ExpressGenerationRequest): Promise<string> {
    const candidates = this.candidateModels();
    let lastError: unknown;

    for (let idx = 0; idx < candidates.length; idx++) {
      const model = candidates[idx]!;
      const hasMoreCandidates = idx < candidates.length - 1;
      const attemptSignal = hasMoreCandidates
        ? signal
          ? AbortSignal.any([signal, AbortSignal.timeout(PRIMARY_PROBE_TIMEOUT_MS)])
          : AbortSignal.timeout(PRIMARY_PROBE_TIMEOUT_MS)
        : signal;

      try {
        const response = await this.client.models.generateContent({
          model,
          contents: prompt,
          config: {
            systemInstruction: system,
            temperature: 0.2,
            thinkingConfig: {thinkingBudget: THINKING_BUDGET},
            ...(attemptSignal ? {abortSignal: attemptSignal} : {}),
          },
        });
        const text = response.text?.trim();
        if (!text) throw new Error(`Gemini (${model}) returned an empty Express response.`);
        this.activeModelName = model;
        return text;
      } catch (error) {
        lastError = error;
        if (signal?.aborted) throw error;
        if (hasMoreCandidates && isTransientError(error)) {
          // Primary rolling alias stalled or throttled; latch next healthy Flash model.
          continue;
        }
        throw error;
      }
    }

    throw lastError ?? new Error('Gemini Express generation failed.');
  }
}

export function createExpressLlmFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): ExpressLlmClient | undefined {
  const apiKey = astroGeminiApiKey(env);
  if (!apiKey) return undefined;
  return new GeminiExpressLlmClient(apiKey, astroModelName(env));
}

export const ASTRO_EXPRESS_CATALOG_INSTRUCTIONS = `## Astronomy Discovery Workbench — Adaptive Evidence-Driven Composition Rules

Output ONLY a single \`<a2ui>...</a2ui>\` block with zero prose outside it.
Always start inside \`<a2ui>\` with \`surface("<surfaceId>", sendDataModel=true)\`.
NEVER assign observational arrays or metadata (\`$/meta\`, \`$/photometry\`, \`$/periodogram\`, \`$/vetting\`, \`$/rv\`, \`$/spectrum\`, \`$/skyField\`, \`$/hrDiagram\`) — the server injects authoritative observational datasets automatically.
You may optionally set safe UI defaults (\`$/viewMode\`, \`$/verdict\`, \`$/templateName\`, \`$/blinkEpochIdx\`, \`$/statusNote\`).

### 1. Strict Modality Guard (CRITICAL)
NEVER mount a widget whose required data slice is \`false\` in \`modalities\`:
- \`PhaseFoldExplorer\` requires \`hasPhotometry=true\` (\`$/photometry\`)
- \`PeriodogramPlot\` requires \`hasPeriodogram=true\` (\`$/periodogram\`)
- \`TransitVettingPanel\` requires \`hasVetting=true\` (\`$/vetting\`)
- \`RadialVelocityPlot\` requires \`hasRv=true\` (\`$/rv\`)
- \`SpectrumMatcher\` requires \`hasSpectrum=true\` (\`$/spectrum\`)
- \`SkyBlinkComparator\` requires \`hasSkyField=true\` (\`$/skyField\`)
- \`HrDiagramPlot\` requires \`hasHrDiagram=true\` (\`$/hrDiagram\`)

### 2. Evidence-Driven Layout Selection (Keep Card Crisp & <= 720px Tall — Do NOT Mount Extra Unrequested Widgets!)
- **Variable Star / Eclipsing Binary** (\`photometry\` + \`periodogram\`):
  Mount **ONLY 2 body widgets** by default: \`PhaseFoldExplorer(initialZoom="two_cycle", lockPeriodAction=Event("lock_best_period", ...))\` + \`PeriodogramPlot\`. OMIT \`HrDiagramPlot\` unless the user prompt explicitly asks about stellar class, CMD, parallax, or Gaia HR placement.
- **Transiting Exoplanet** (\`photometry\` + \`vetting\` + \`rv\`):
  Mount **3 body widgets**: \`PhaseFoldExplorer(initialZoom="primary", showOddEven=true, lockPeriodAction=Event("lock_best_period", ...))\` + \`TransitVettingPanel\` + \`RadialVelocityPlot\`. OMIT \`PeriodogramPlot\` and \`HrDiagramPlot\` unless explicitly requested.
- **Moving Solar System Body / Asteroid** (\`skyField\` only):
  Mount **1 body widget**: \`SkyBlinkComparator(initialOverlay="blink")\` ONLY! Never add a light curve or periodogram.
- **Explosive Transient / Supernova** (non-periodic \`photometry\` + \`spectrum\` + \`skyField\` diff):
  Mount **ONLY 2 body widgets** by default: \`PhaseFoldExplorer(initialZoom="raw")\` (omit \`trialPeriod\` and \`lockPeriodAction\` when non-periodic) + \`SpectrumMatcher\`. OMIT \`SkyBlinkComparator\` unless the user prompt explicitly asks to inspect host-galaxy offset, subtraction, or difference imaging (in which case swap in \`SkyBlinkComparator(initialOverlay="diff")\` alongside \`SpectrumMatcher\`).
- **Compact Remnant / White Dwarf** (\`hrDiagram\` + \`skyField\` proper motion + \`spectrum\`):
  Mount **3 body widgets**: \`HrDiagramPlot\` + \`SkyBlinkComparator(initialOverlay="composite")\` + \`SpectrumMatcher\` (no light curve!).

### 3. ObservatoryShell Callout & Footer
- Assign \`root = ObservatoryShell(meta=$/meta, verdict=$/verdict, subtitle="...", callout="...", children=[...], footer=submission_bar)\`.
- Write a concise, domain-specific \`callout\` (1 crisp sentence) explaining WHY those exact verification widgets were selected for this target's evidence.
- Always include \`submission_bar = CatalogSubmissionBar(...)\` with \`registryExport=formatRegistryExport($/meta, $/trialPeriod, $/trialZ, $/verdict)\`, \`verdict=$/verdict\`, \`statusNote=$/statusNote\`, \`lockVerdictAction=Event("set_verdict", ...)\`, and \`followUpAction=Event("draft_discovery_report", ...)\`.
- Use \`″\` (Unicode double prime) or \`arcsec\` for arcseconds inside string literals — NEVER put an unescaped \`"\` inside a quoted Express string.`;

export const ASTRO_EXPRESS_EXAMPLES: Record<string, string> = {
  eclipsing_binary_phase_fold: `<a2ui>
surface("astro_emont_v1", sendDataModel=true)
phase_explorer = PhaseFoldExplorer(photometry=$/photometry, folded=foldPhotometry($/photometry, $/trialPeriod, $/viewMode, $/activeBands), trialPeriod=$/trialPeriod, viewMode=$/viewMode, activeBands=$/activeBands, initialZoom="two_cycle", lockPeriodAction=Event("lock_best_period", {targetId: $/id, trialPeriod: $/trialPeriod}), title="ZTF 7.5-Yr Multi-Band Phase Fold")
periodogram_plot = PeriodogramPlot(periodogram=$/periodogram, trialPeriod=$/trialPeriod, title="PDM Periodogram & Harmonic Aliases")
submission_bar = CatalogSubmissionBar(registryExport=formatRegistryExport($/meta, $/trialPeriod, $/trialZ, $/verdict), verdict=$/verdict, statusNote=$/statusNote, lockVerdictAction=Event("set_verdict", {targetId: $/id, verdict: $/verdict, trialPeriod: $/trialPeriod}), followUpLabel="Draft VSX Report", followUpAction=Event("draft_discovery_report", {designation: $/meta/designation, catalogId: $/meta/catalogId, registryName: $/meta/registryName, verdict: $/verdict}))
root = ObservatoryShell(meta=$/meta, verdict=$/verdict, subtitle="EA Eccentric Detached · P = 11.17910 d · ZTF g/r/i", callout="Selected 2-cycle phase fold and PDM periodogram to verify eccentric secondary eclipse alignment at phase 0.4325 and rule out P/2 aliases.", children=[phase_explorer, periodogram_plot], footer=submission_bar)
</a2ui>`,
  exoplanet_transit_vetting_rv: `<a2ui>
surface("astro_toi_6412_b", sendDataModel=true)
phase_explorer = PhaseFoldExplorer(photometry=$/photometry, folded=foldPhotometry($/photometry, $/trialPeriod, $/viewMode, $/activeBands), trialPeriod=$/trialPeriod, viewMode=$/viewMode, activeBands=$/activeBands, initialZoom="primary", showOddEven=true, lockPeriodAction=Event("lock_best_period", {targetId: $/id, trialPeriod: $/trialPeriod}), title="TESS Primary Transit Fold (Odd/Even)")
transit_vetting = TransitVettingPanel(vetting=$/vetting, title="Odd/Even Depth & Centroid Vetting")
rv_plot = RadialVelocityPlot(rv=$/rv, rvFit=evaluateRvFit($/rv, $/trialPeriod), trialPeriod=$/trialPeriod, title="HARPS Keplerian Radial Velocity Fit")
submission_bar = CatalogSubmissionBar(registryExport=formatRegistryExport($/meta, $/trialPeriod, $/trialZ, $/verdict), verdict=$/verdict, statusNote=$/statusNote, lockVerdictAction=Event("set_verdict", {targetId: $/id, verdict: $/verdict, trialPeriod: $/trialPeriod}), followUpLabel="Draft ExoFOP Report", followUpAction=Event("draft_discovery_report", {designation: $/meta/designation, catalogId: $/meta/catalogId, registryName: $/meta/registryName, verdict: $/verdict}))
root = ObservatoryShell(meta=$/meta, verdict=$/verdict, subtitle="Warm Sub-Jupiter · P = 4.82641 d · 0.68 M_Jup", callout="Selected zoomed odd/even transit fold, centroid vetting bullseye, and HARPS RV curve to confirm planetary mass and rule out blends.", children=[phase_explorer, transit_vetting, rv_plot], footer=submission_bar)
</a2ui>`,
  moving_asteroid_sky_blink: `<a2ui>
surface("astro_neo_2026_ux4", sendDataModel=true)
sky_blink = SkyBlinkComparator(skyField=$/skyField, blinkEpochIdx=$/blinkEpochIdx, initialOverlay="blink", title="5-Epoch ZTF Sky Plate Blinker (42.6 ″/hr)")
submission_bar = CatalogSubmissionBar(registryExport=formatRegistryExport($/meta, $/trialPeriod, $/trialZ, $/verdict), verdict=$/verdict, statusNote=$/statusNote, lockVerdictAction=Event("set_verdict", {targetId: $/id, verdict: $/verdict}), followUpLabel="Draft MPC ADES Report", followUpAction=Event("draft_discovery_report", {designation: $/meta/designation, catalogId: $/meta/catalogId, registryName: $/meta/registryName, verdict: $/verdict}))
root = ObservatoryShell(meta=$/meta, verdict=$/verdict, subtitle="Apollo NEO · 42.6 ″/hr @ PA 68.4° · 78 min arc", callout="Mounted sky blink comparator only because linear 5-epoch sky motion and 0.11″ O-C residuals fully verify this moving NEO for MPC ADES.", children=[sky_blink], footer=submission_bar)
</a2ui>`,
  supernova_transient_spectrum: `<a2ui>
surface("astro_sn_2026abx", sendDataModel=true)
phase_explorer = PhaseFoldExplorer(photometry=$/photometry, folded=foldPhotometry($/photometry, $/trialPeriod, $/viewMode, $/activeBands), viewMode=$/viewMode, activeBands=$/activeBands, initialZoom="raw", title="65-Day ZTF Explosive Light Curve")
spectrum_matcher = SpectrumMatcher(spectrum=$/spectrum, matched=matchSpectrumLines($/spectrum, $/trialZ, $/ejectaKms, $/templateName), trialZ=$/trialZ, ejectaKms=$/ejectaKms, templateName=$/templateName, title="Palomar DBSP Classification Spectrum")
submission_bar = CatalogSubmissionBar(registryExport=formatRegistryExport($/meta, $/trialPeriod, $/trialZ, $/verdict), verdict=$/verdict, statusNote=$/statusNote, lockVerdictAction=Event("set_verdict", {targetId: $/id, verdict: $/verdict, trialZ: $/trialZ}), followUpLabel="Draft TNS Report", followUpAction=Event("draft_discovery_report", {designation: $/meta/designation, catalogId: $/meta/catalogId, registryName: $/meta/registryName, verdict: $/verdict}))
root = ObservatoryShell(meta=$/meta, verdict=$/verdict, subtitle="Type Ia Supernova · z = 0.0342 · NGC 5412", callout="Selected raw multi-band light curve and optical spectrum matcher to inspect the Type Ia decline shoulder and blueshifted Si II 6355 absorption.", children=[phase_explorer, spectrum_matcher], footer=submission_bar)
</a2ui>`,
  white_dwarf_compact_remnant: `<a2ui>
surface("astro_wd_j1914", sendDataModel=true)
hr_plot = HrDiagramPlot(hrDiagram=$/hrDiagram, title="Gaia DR3 White Dwarf Cooling Sequence")
sky_blink = SkyBlinkComparator(skyField=$/skyField, blinkEpochIdx=$/blinkEpochIdx, initialOverlay="composite", title="10-Year Proper Motion Track (412 mas/yr)")
spectrum_matcher = SpectrumMatcher(spectrum=$/spectrum, matched=matchSpectrumLines($/spectrum, $/trialZ, $/ejectaKms, $/templateName), trialZ=$/trialZ, ejectaKms=$/ejectaKms, templateName=$/templateName, title="Keck LRIS Broad Balmer Spectrum")
submission_bar = CatalogSubmissionBar(registryExport=formatRegistryExport($/meta, $/trialPeriod, $/trialZ, $/verdict), verdict=$/verdict, statusNote=$/statusNote, lockVerdictAction=Event("set_verdict", {targetId: $/id, verdict: $/verdict, trialZ: $/trialZ}), followUpLabel="Draft Gaia DR3 Report", followUpAction=Event("draft_discovery_report", {designation: $/meta/designation, catalogId: $/meta/catalogId, registryName: $/meta/registryName, verdict: $/verdict}))
root = ObservatoryShell(meta=$/meta, verdict=$/verdict, subtitle="DA White Dwarf · 35.2 pc · 412 mas/yr", callout="Selected Gaia CMD cooling track, 10-year proper motion track, and Balmer line matcher — omitting photometry since no light curve is present.", children=[hr_plot, sky_blink, spectrum_matcher], footer=submission_bar)
</a2ui>`,
};

interface ModalityRequirement {
  readonly flag: keyof ModalityFlags;
  readonly sliceKey: string;
}

const COMPONENT_MODALITY_REQUIREMENTS: Record<string, ModalityRequirement> = {
  PhaseFoldExplorer: {flag: 'hasPhotometry', sliceKey: 'photometry'},
  PeriodogramPlot: {flag: 'hasPeriodogram', sliceKey: 'periodogram'},
  TransitVettingPanel: {flag: 'hasVetting', sliceKey: 'vetting'},
  RadialVelocityPlot: {flag: 'hasRv', sliceKey: 'rv'},
  SpectrumMatcher: {flag: 'hasSpectrum', sliceKey: 'spectrum'},
  SkyBlinkComparator: {flag: 'hasSkyField', sliceKey: 'skyField'},
  HrDiagramPlot: {flag: 'hasHrDiagram', sliceKey: 'hrDiagram'},
};

const FUNCTION_MODALITY_REQUIREMENTS: Record<string, ModalityRequirement> = {
  foldPhotometry: {flag: 'hasPhotometry', sliceKey: 'photometry'},
  evaluateRvFit: {flag: 'hasRv', sliceKey: 'rv'},
  matchSpectrumLines: {flag: 'hasSpectrum', sliceKey: 'spectrum'},
};

const SLICE_KEY_TO_FLAG: Record<string, keyof ModalityFlags> = {
  photometry: 'hasPhotometry',
  periodogram: 'hasPeriodogram',
  vetting: 'hasVetting',
  rv: 'hasRv',
  spectrum: 'hasSpectrum',
  skyField: 'hasSkyField',
  hrDiagram: 'hasHrDiagram',
};

function isPlainRecord(val: unknown): val is Record<string, unknown> {
  if (Array.isArray(val)) return false;
  return typeof val === 'object' && val !== null;
}

/**
 * Loads `catalogSchemaFile.catalogs[ASTRO_CATALOG_ID]` straight into
 * `new InMemoryCatalogProvider(rawSchema).load()` (relying on `embed/4-build`
 * preserving `protocolVersion` and `instructions`), appends `app.describeActions()`
 * plus adaptive scientific layout guidance via `copyWith({ instructions })`,
 * and creates an Express `A2uiRequestProcessor`.
 */
export function createAstroExpressProcessor(
  catalogSchemaFile: CatalogSchemaFile,
  actionInstructions = '',
): A2uiRequestProcessor {
  const rawSchema = catalogSchemaFile.catalogs[ASTRO_CATALOG_ID] as
    | Record<string, unknown>
    | undefined;
  if (!rawSchema) {
    throw new Error(`Missing catalog schema for ${ASTRO_CATALOG_ID}`);
  }
  const loadedCatalog = new InMemoryCatalogProvider(rawSchema).load();
  const combinedInstructions = [
    loadedCatalog.instructions,
    actionInstructions.trim(),
    ASTRO_EXPRESS_CATALOG_INSTRUCTIONS,
  ]
    .filter((section): section is string => Boolean(section && section.trim().length > 0))
    .join('\n\n');
  const catalogWithInstructions = loadedCatalog.copyWith({
    instructions: combinedInstructions,
  });
  const generator = new A2uiGenerator(
    [new CatalogConfig(catalogWithInstructions)],
    ASTRO_EXPRESS_EXAMPLES,
    new ExpressFormatFactory(),
  );
  return generator.createProcessor({
    '1.0': {supportedCatalogIds: [ASTRO_CATALOG_ID]},
  });
}

function assertValueBindingsRespectModalities(
  value: unknown,
  modalities: ModalityFlags,
  dataModel: Record<string, unknown>,
  ownerComponent: string,
): void {
  if (Array.isArray(value)) {
    for (const item of value) {
      assertValueBindingsRespectModalities(item, modalities, dataModel, ownerComponent);
    }
    return;
  }
  if (!isPlainRecord(value)) return;

  if (typeof value['@path'] === 'string') {
    const pointer = value['@path'];
    const rootSegment = pointer.startsWith('/') ? (pointer.slice(1).split('/')[0] ?? '') : '';
    const flag = SLICE_KEY_TO_FLAG[rootSegment];
    if (flag && (!modalities[flag] || dataModel[rootSegment] === undefined)) {
      throw new Error(
        `Component "${ownerComponent}" binds "${pointer}", but ${flag}=false and $/${rootSegment} is absent for this target.`,
      );
    }
  }

  if (typeof value['@call'] === 'string') {
    const fnName = value['@call'];
    const req = FUNCTION_MODALITY_REQUIREMENTS[fnName];
    if (req && (!modalities[req.flag] || dataModel[req.sliceKey] === undefined)) {
      throw new Error(
        `Component "${ownerComponent}" calls "${fnName}(...)", but ${req.flag}=false and $/${req.sliceKey} is absent for this target.`,
      );
    }
  }

  for (const nested of Object.values(value)) {
    assertValueBindingsRespectModalities(nested, modalities, dataModel, ownerComponent);
  }
}

/**
 * Extracts compiled components + safe scalar UI overrides (`viewMode`, `verdict`,
 * `templateName`, `blinkEpochIdx`, `statusNote`), enforces strict modality guards
 * and height-budget widget counts (1–3 body widgets), merges the authoritative
 * observational `AstroServerDataModel`, and checks the `<= 12 KiB` payload budget.
 */
export function finalizeExpressMessages(params: {
  readonly rawMessages: readonly unknown[];
  readonly targetSurfaceId: string;
  readonly authoritativeDataModel: AstroServerDataModel;
}): {
  readonly a2ui: A2uiMessage[];
  readonly components: A2uiComponent[];
} {
  const {rawMessages, targetSurfaceId, authoritativeDataModel} = params;
  const collectedComponents: A2uiComponent[] = [];
  const llmDataOverrides: Record<string, unknown> = {};

  for (const msg of rawMessages) {
    if (!isPlainRecord(msg)) continue;
    const cs = isPlainRecord(msg['createSurface']) ? msg['createSurface'] : undefined;
    if (cs) {
      if (Array.isArray(cs['components'])) {
        for (const comp of cs['components']) {
          if (
            isPlainRecord(comp) &&
            typeof comp['id'] === 'string' &&
            typeof comp['component'] === 'string'
          ) {
            collectedComponents.push({...comp} as A2uiComponent);
          }
        }
      }
      if (isPlainRecord(cs['dataModel'])) {
        Object.assign(llmDataOverrides, cs['dataModel']);
      }
    }
    const uc = isPlainRecord(msg['updateComponents']) ? msg['updateComponents'] : undefined;
    if (uc && Array.isArray(uc['components'])) {
      for (const comp of uc['components']) {
        if (
          isPlainRecord(comp) &&
          typeof comp['id'] === 'string' &&
          typeof comp['component'] === 'string'
        ) {
          collectedComponents.push({...comp} as A2uiComponent);
        }
      }
    }
    const udm = isPlainRecord(msg['updateDataModel']) ? msg['updateDataModel'] : undefined;
    if (udm) {
      const ptr = typeof udm['path'] === 'string' ? udm['path'] : undefined;
      if (!ptr || ptr === '/') {
        if (isPlainRecord(udm['value'])) {
          Object.assign(llmDataOverrides, udm['value']);
        }
      } else if (ptr.startsWith('/') && !ptr.slice(1).includes('/')) {
        llmDataOverrides[ptr.slice(1)] = udm['value'];
      }
    }
  }

  if (collectedComponents.length === 0) {
    throw new Error('Compiled Express block produced zero A2UI components.');
  }

  const rootComponent = collectedComponents.find(c => c.id === 'root');
  if (!rootComponent || rootComponent.component !== 'ObservatoryShell') {
    throw new Error(
      'Root component must be `root = ObservatoryShell(...)` wrapping the selected verification widgets.',
    );
  }

  const authRecord = authoritativeDataModel as unknown as Record<string, unknown>;
  const modalities = authoritativeDataModel.modalities;
  let bodyWidgetCount = 0;

  for (const comp of collectedComponents) {
    const req = COMPONENT_MODALITY_REQUIREMENTS[comp.component];
    if (req) {
      bodyWidgetCount += 1;
      if (!modalities[req.flag] || authRecord[req.sliceKey] === undefined) {
        const available = Object.entries(modalities)
          .filter(([, enabled]) => enabled)
          .map(([k]) => k)
          .join(', ');
        throw new Error(
          `Component "${comp.component}" requires $/${req.sliceKey}, which is absent for this target (${req.flag}=false). Available modalities: [${available}].`,
        );
      }
    }
    assertValueBindingsRespectModalities(comp, modalities, authRecord, comp.component);
  }

  if (bodyWidgetCount === 0) {
    throw new Error(
      'ObservatoryShell must mount at least 1 interactive scientific widget supported by modalities.',
    );
  }
  if (bodyWidgetCount > MAX_BODY_WIDGETS) {
    throw new Error(
      `Mounted ${bodyWidgetCount} body widgets; mount ONLY the 1–${MAX_BODY_WIDGETS} highest-value widgets so the card stays <= 720px tall.`,
    );
  }

  // Merge ONLY safe scalar UI overrides onto authoritative observational dataModel
  const mergedDataModel: Record<string, unknown> = structuredClone(authRecord);

  if (
    typeof llmDataOverrides['viewMode'] === 'string' &&
    authoritativeDataModel.modalities.hasPhotometry
  ) {
    const candidateMode = llmDataOverrides['viewMode'];
    if (candidateMode === 'raw') {
      mergedDataModel['viewMode'] = 'raw';
    } else if (candidateMode === 'folded' && authoritativeDataModel.trialPeriod !== null) {
      mergedDataModel['viewMode'] = 'folded';
    }
  }

  if (typeof llmDataOverrides['verdict'] === 'string') {
    const parsedVerdict = DiscoveryVerdictSchema.safeParse(llmDataOverrides['verdict']);
    if (parsedVerdict.success) {
      mergedDataModel['verdict'] = parsedVerdict.data;
    }
  }

  if (
    typeof llmDataOverrides['templateName'] === 'string' &&
    authoritativeDataModel.spectrum &&
    Object.hasOwn(authoritativeDataModel.spectrum.templates, llmDataOverrides['templateName'])
  ) {
    mergedDataModel['templateName'] = llmDataOverrides['templateName'];
  }

  if (
    typeof llmDataOverrides['blinkEpochIdx'] === 'number' &&
    Number.isInteger(llmDataOverrides['blinkEpochIdx']) &&
    authoritativeDataModel.skyField
  ) {
    const idx = llmDataOverrides['blinkEpochIdx'];
    if (idx >= 0 && idx < authoritativeDataModel.skyField.epochs.length) {
      mergedDataModel['blinkEpochIdx'] = idx;
    }
  }

  if (typeof llmDataOverrides['statusNote'] === 'string') {
    const cleanNote = llmDataOverrides['statusNote'].trim();
    if (cleanNote.length >= 4 && cleanNote.length <= 100 && !/[{}]/.test(cleanNote)) {
      mergedDataModel['statusNote'] = cleanNote;
    }
  }

  delete mergedDataModel['path'];
  const bytes = jsonBytes(mergedDataModel);
  if (bytes > HARD_DATA_MODEL_LIMIT_BYTES) {
    throw new Error(
      `Merged dataModel (${bytes}B) exceeded ${HARD_DATA_MODEL_LIMIT_BYTES}B budget.`,
    );
  }

  const a2ui = createSurfaceMessages({
    surfaceId: targetSurfaceId,
    sendDataModel: true,
    components: collectedComponents,
    dataModel: mergedDataModel,
  });

  return {a2ui, components: collectedComponents};
}

function compileAndValidateReply(params: {
  readonly processor: A2uiRequestProcessor;
  readonly validate: (messages: unknown) => A2uiValidationResult;
  readonly llmReply: string;
  readonly targetSurfaceId: string;
  readonly authoritativeDataModel: AstroServerDataModel;
}): {
  readonly a2ui: A2uiMessage[];
  readonly components: A2uiComponent[];
} {
  const parts = params.processor.parseResponse(params.llmReply);
  const rawMessages = parts.flatMap(part => (part.type === 'a2ui' ? part.a2ui : []));
  if (rawMessages.length === 0) {
    throw new Error(
      'Response contained no <a2ui>...</a2ui> block. Surround A2UI Express code with <a2ui> and </a2ui>.',
    );
  }
  const finalized = finalizeExpressMessages({
    rawMessages,
    targetSurfaceId: params.targetSurfaceId,
    authoritativeDataModel: params.authoritativeDataModel,
  });
  const check = params.validate(finalized.a2ui);
  if (!check.ok) {
    throw new Error(
      `A2UI validator rejected compiled surface: ${check.errors.map(e => e.message).join('; ')}`,
    );
  }
  return finalized;
}

function describeCompilerError(error: unknown): string {
  if (error instanceof A2uiError) {
    return `${error.name} (${error.code}): ${error.message}`;
  }
  return error instanceof Error ? error.message : String(error);
}

function buildEvidenceHighlights(discovery: AstroDiscoveryData): string[] {
  const lines: string[] = [];
  const {photometry, periodogram, vetting, rv, spectrum, skyField, hrDiagram} = discovery;
  if (photometry) {
    lines.push(
      `Photometry: ${photometry.baselineLabel}, ${photometry.points.length} pts, yMode=${photometry.yMode}, bestPeriodDays=${photometry.bestPeriodDays ?? 'null (non-periodic)'}, secondaryPhase=${photometry.secondaryPhase ?? 'null'}, hint="${photometry.phaseHint}".`,
    );
  }
  if (periodogram) {
    lines.push(
      `Periodogram: method=${periodogram.method}, bestPeriodDays=${periodogram.bestPeriodDays}, ${periodogram.fapLabel}.`,
    );
  }
  if (vetting) {
    lines.push(
      `Transit Vetting: ${vetting.shapeScore}, odd=${vetting.oddDepthPpm} ppm vs even=${vetting.evenDepthPpm} ppm (delta=${vetting.depthDeltaSigma} sigma), centroidOffset=${Math.hypot(vetting.centroidOffsetArcsec.dx, vetting.centroidOffsetArcsec.dy).toFixed(2)} arcsec (${vetting.centroidOffsetArcsec.sigma} sigma).`,
    );
  }
  if (rv) {
    lines.push(
      `Radial Velocity: ${rv.instrument}, ${rv.points.length} pts, K=${rv.semiAmplitudeMs} m/s, e=${rv.eccentricity}, minMass=${rv.minMassLabel}, rms=${rv.rmsMs} m/s.`,
    );
  }
  if (spectrum) {
    lines.push(
      `Spectrum: ${spectrum.instrument}, restZ=${spectrum.restZ}, ejectaVelocityKms=${spectrum.ejectaVelocityKms}, defaultTemplate="${spectrum.defaultTemplate}".`,
    );
  }
  if (skyField) {
    const cleanMotion = skyField.motionRateLabel.replaceAll('"', '″');
    lines.push(
      `SkyField: mode="${skyField.mode}", ${skyField.epochs.length} epochs, fov=${skyField.fovArcsec} arcsec, motion="${cleanMotion}" @ PA ${skyField.paDeg} deg, rms=${skyField.rmsArcsec} arcsec${skyField.hostGalaxy ? `, hostGalaxy="${skyField.hostGalaxy.label}"` : ''}.`,
    );
  }
  if (hrDiagram) {
    lines.push(
      `HR Diagram (Gaia DR3): region="${hrDiagram.regionLabel}", class="${hrDiagram.stellarClass}", BP-RP=${hrDiagram.bpRp}, M_G=${hrDiagram.absMagG}, distance=${hrDiagram.distancePc} pc.`,
    );
  }
  return lines;
}

function categoryLayoutDirective(category: AstroDiscoveryData['meta']['category']): string {
  switch (category) {
    case 'variable_binary':
      return 'Layout directive: Mount ONLY 2 body widgets (PhaseFoldExplorer(initialZoom="two_cycle") + PeriodogramPlot). OMIT HrDiagramPlot unless the user prompt explicitly asks about HR/CMD/Gaia/stellar class/parallax.';
    case 'exoplanet':
      return 'Layout directive: Mount 3 body widgets (PhaseFoldExplorer(initialZoom="primary", showOddEven=true) + TransitVettingPanel + RadialVelocityPlot). OMIT PeriodogramPlot and HrDiagramPlot unless explicitly requested.';
    case 'solar_system':
      return 'Layout directive: Mount ONLY 1 body widget: SkyBlinkComparator(initialOverlay="blink").';
    case 'transient':
      return 'Layout directive: Mount ONLY 2 body widgets (PhaseFoldExplorer(initialZoom="raw") + SpectrumMatcher). OMIT SkyBlinkComparator unless the user prompt explicitly asks about host-galaxy offset, subtraction, or difference imaging (in which case swap in SkyBlinkComparator(initialOverlay="diff") + SpectrumMatcher).';
    case 'compact_remnant':
      return 'Layout directive: Mount 3 body widgets (HrDiagramPlot + SkyBlinkComparator(initialOverlay="composite") + SpectrumMatcher). Never mount PhaseFoldExplorer.';
  }
}

export interface AgentExpressComposer {
  composeDiscovery(
    discovery: AstroDiscoveryData,
    options: ComposeAstroOptions,
    validate: (messages: unknown) => A2uiValidationResult,
  ): Promise<ComposedAstroView>;
}

export function createAgentExpressComposer(options: {
  readonly catalogSchemaFile: CatalogSchemaFile;
  readonly actionInstructions?: string;
  readonly llm?: ExpressLlmClient;
}): AgentExpressComposer {
  const processor = createAstroExpressProcessor(
    options.catalogSchemaFile,
    options.actionInstructions,
  );
  const systemPrompt = `${processor.promptSnippet}\n\nRemember: output ONLY a single valid <a2ui>...</a2ui> block. Mount ONLY 1–3 scientific widgets whose modality flag is true, use exact registered Event names, and write a concise scientific callout on ObservatoryShell.`;

  async function runWithRepairRetry(params: {
    readonly userPrompt: string;
    readonly targetSurfaceId: string;
    readonly authoritativeDataModel: AstroServerDataModel;
    readonly validate: (messages: unknown) => A2uiValidationResult;
  }): Promise<{readonly a2ui: A2uiMessage[]; readonly components: A2uiComponent[]} | undefined> {
    const llm = options.llm;
    if (!llm) return undefined;

    let firstReply = '';
    let firstError = '';
    try {
      firstReply = await llm.generateExpress({
        system: systemPrompt,
        prompt: params.userPrompt,
        signal: AbortSignal.timeout(LLM_TIMEOUT_MS),
      });
      return compileAndValidateReply({
        processor,
        validate: params.validate,
        llmReply: firstReply,
        targetSurfaceId: params.targetSurfaceId,
        authoritativeDataModel: params.authoritativeDataModel,
      });
    } catch (error) {
      firstError = describeCompilerError(error);
      if (!firstReply) {
        // Network or timeout failure on initial LLM call; fall back immediately
        return undefined;
      }
    }

    // 1 fast repair retry feeding compiler, modality-guard, or validator error back to Gemini
    try {
      const repairPrompt = [
        params.userPrompt,
        '',
        'Your previous A2UI Express attempt failed compilation or validation with this error:',
        firstError,
        '',
        'Previous attempt:',
        firstReply.slice(0, 2400),
        '',
        'Fix the error and output ONLY the corrected <a2ui>...</a2ui> block.',
      ].join('\n');

      const repairedReply = await llm.generateExpress({
        system: systemPrompt,
        prompt: repairPrompt,
        signal: AbortSignal.timeout(LLM_TIMEOUT_MS),
      });
      return compileAndValidateReply({
        processor,
        validate: params.validate,
        llmReply: repairedReply,
        targetSurfaceId: params.targetSurfaceId,
        authoritativeDataModel: params.authoritativeDataModel,
      });
    } catch {
      return undefined;
    }
  }

  return {
    async composeDiscovery(discovery, composeOpts, validate): Promise<ComposedAstroView> {
      const prepared = prepareAstroDataModel(discovery, composeOpts);
      if (!options.llm) {
        return composeAstroDiscoveryView(discovery, composeOpts);
      }

      const {meta, modalities} = prepared.discovery;
      const highlights = buildEvidenceHighlights(prepared.discovery);

      const llmTaskPrompt = [
        `Task: Compose an adaptive A2UI Express verification workbench for surface "${prepared.surfaceId}".`,
        `User verification prompt: ${JSON.stringify(composeOpts.prompt ?? `Verify ${meta.designation} (${meta.categoryLabel})`)}`,
        `Target metadata: id="${prepared.discovery.id}", designation="${meta.designation}", catalogId="${meta.catalogId}", category="${meta.category}" (${meta.categoryLabel}), subType="${meta.subType}", coords="${meta.raJ2000} ${meta.decJ2000}", registry="${meta.registryName}", verdict="${meta.verdict}".`,
        `EXACT available modalities (NEVER mount a widget whose flag is false!): ${JSON.stringify(modalities)}.`,
        `Key observational highlights:`,
        ...highlights.map(line => `- ${line}`),
        categoryLayoutDirective(meta.category),
        `Write a concise domain-specific callout on ObservatoryShell explaining your widget choice, and include CatalogSubmissionBar as footer.`,
      ].join('\n');

      const compiled = await runWithRepairRetry({
        userPrompt: llmTaskPrompt,
        targetSurfaceId: prepared.surfaceId,
        authoritativeDataModel: prepared.dataModel,
        validate,
      });

      if (!compiled) {
        return composeAstroDiscoveryView(discovery, composeOpts);
      }

      const componentTypes = compiled.components.map(c => c.component);
      const compositionSource = `@a2ui/agent Express (${options.llm.modelName}) -> [${[...new Set(componentTypes)].join(', ')}]`;

      return {
        surfaceId: prepared.surfaceId,
        compositionSource,
        text: buildAstroSummaryText(prepared.discovery, componentTypes, compositionSource),
        a2ui: compiled.a2ui,
      };
    },
  };
}

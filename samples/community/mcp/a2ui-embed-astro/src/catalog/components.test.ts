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

// @vitest-environment jsdom

import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';

import {afterEach, beforeAll, describe, expect, it, vi} from 'vitest';

import {
  type ActionPayload,
  type A2uiWebComponentElement,
  getValue,
  MessageProcessor,
  NodeResolver,
  registerUniversalElement,
  type WebComponentImplementation,
} from '@a2ui/web_core/v1_0';

import {buildInitialDataModel} from '../domain/analyzer.js';
import {CURATED_DISCOVERIES} from '../domain/datasets.js';
import {
  ASTRO_CATALOG_ID,
  ASTRO_CATALOG_INSTRUCTIONS,
  ASTRO_COMPONENTS,
  astroCatalog,
} from './index.js';

beforeAll(() => {
  for (const comp of ASTRO_COMPONENTS) {
    if (!customElements.get(comp.tagName)) {
      registerUniversalElement(comp);
    }
  }
});

afterEach(() => {
  document.body.innerHTML = '';
  vi.useRealTimers();
});

async function settle(container: HTMLElement, rounds = 4): Promise<void> {
  for (let i = 0; i < rounds; i++) {
    const els = [container, ...container.querySelectorAll('*')];
    const pending: Array<Promise<unknown>> = [];
    for (const el of els) {
      const uc = (el as {updateComplete?: Promise<unknown>}).updateComplete;
      if (uc) pending.push(uc);
    }
    if (pending.length > 0) await Promise.all(pending);
    await new Promise(r => setTimeout(r, 0));
  }
}

interface MountedSurface {
  readonly container: HTMLDivElement;
  readonly processor: MessageProcessor<WebComponentImplementation>;
  readonly actions: ActionPayload[];
  readonly getData: (path: string) => unknown;
  readonly setData: (path: string, value: unknown) => void;
}

async function mountAstroSurface(
  surfaceId: string,
  dataModel: object,
  components: Array<Record<string, unknown>>,
): Promise<MountedSurface> {
  const actions: ActionPayload[] = [];
  const processor = new MessageProcessor([astroCatalog], action => {
    actions.push(action);
  });

  processor.processMessages([
    {
      version: '1.0',
      createSurface: {
        surfaceId,
        catalogId: ASTRO_CATALOG_ID,
      },
    },
    {
      version: '1.0',
      updateDataModel: {
        surfaceId,
        value: dataModel,
      },
    },
    {
      version: '1.0',
      updateComponents: {
        surfaceId,
        components: components as never,
      },
    },
  ]);

  const surface = processor.model.getSurface(surfaceId);
  expect(surface).toBeDefined();
  const resolver = new NodeResolver(surface!);
  const rootNode = getValue(resolver.rootNode);
  expect(rootNode).toBeDefined();

  const container = document.createElement('div');
  document.body.appendChild(container);

  const rootEl = document.createElement('astro-observatory-shell') as A2uiWebComponentElement;
  rootEl.node = rootNode;
  container.appendChild(rootEl);
  await settle(container);

  return {
    container,
    processor,
    actions,
    getData: (path: string) => surface!.dataModel.get(path),
    setData: (path: string, value: unknown) => surface!.dataModel.set(path, value),
  };
}

describe('astroCatalog registration and built artifacts', () => {
  it('registers all 9 custom observatory components, 4 functions, protocolVersion 1.0, and instructions', () => {
    expect(astroCatalog.id).toBe(ASTRO_CATALOG_ID);
    expect(astroCatalog.protocolVersion).toBe('1.0');
    expect(astroCatalog.instructions).toBe(ASTRO_CATALOG_INSTRUCTIONS);

    const componentNames = [...astroCatalog.components.keys()].sort();
    expect(componentNames).toEqual([
      'CatalogSubmissionBar',
      'HrDiagramPlot',
      'ObservatoryShell',
      'PeriodogramPlot',
      'PhaseFoldExplorer',
      'RadialVelocityPlot',
      'SkyBlinkComparator',
      'SpectrumMatcher',
      'TransitVettingPanel',
    ]);

    for (const forbidden of ['Text', 'Button', 'Row', 'Column', 'Card', 'Icon', 'Slider', 'Tabs']) {
      expect(componentNames).not.toContain(forbidden);
    }

    expect([...astroCatalog.functions.keys()].sort()).toEqual([
      'evaluateRvFit',
      'foldPhotometry',
      'formatRegistryExport',
      'matchSpectrumLines',
    ]);
  });

  it('preserves protocolVersion 1.0 and instructions in dist/a2ui-app.catalog.json', () => {
    const schemaPath = resolve(process.cwd(), 'dist/a2ui-app.catalog.json');
    const htmlPath = resolve(process.cwd(), 'dist/a2ui-app.html');
    const schemaDoc = JSON.parse(readFileSync(schemaPath, 'utf8')) as {
      contractVersion: string;
      catalogs: Record<
        string,
        {
          protocolVersion?: string;
          instructions?: string;
          components: Record<string, unknown>;
          functions: Record<string, unknown>;
        }
      >;
    };

    const entry = schemaDoc.catalogs[ASTRO_CATALOG_ID];
    expect(entry).toBeDefined();
    expect(entry?.protocolVersion).toBe('1.0');
    expect(entry?.instructions).toBe(ASTRO_CATALOG_INSTRUCTIONS);
    expect(Object.keys(entry?.components ?? {}).sort()).toHaveLength(9);
    expect(Object.keys(entry?.functions ?? {}).sort()).toHaveLength(4);

    const htmlText = readFileSync(htmlPath, 'utf8');
    expect(htmlText).toContain('Astronomy Discovery Workbench');
    expect(htmlText).toContain('astro-phase-fold-explorer');
  });
});

const bind = (pointer: string) => ({'@path': pointer});
const callFn = (name: string, args: Record<string, unknown>) => ({'@call': name, args});

describe('EMONT V1 interactive workbench (ObservatoryShell + PhaseFoldExplorer + PeriodogramPlot + CatalogSubmissionBar)', () => {
  it('renders light curve, periodogram, and submission bar and syncs two-way period, band, viewMode, verdict, copy, and actions', async () => {
    const dataModel = {
      ...buildInitialDataModel(CURATED_DISCOVERIES.emont_v1),
      statusNote: 'Ready for VSX check',
    };

    const mounted = await mountAstroSurface('surf-emont', dataModel, [
      {
        id: 'root',
        component: 'ObservatoryShell',
        meta: bind('/meta'),
        verdict: bind('/verdict'),
        callout: 'Eccentric eclipsing binary: mounted PhaseFoldExplorer + PeriodogramPlot.',
        children: ['phase', 'pgram'],
        footer: 'footer',
      },
      {
        id: 'phase',
        component: 'PhaseFoldExplorer',
        photometry: bind('/photometry'),
        folded: callFn('foldPhotometry', {
          photometry: bind('/photometry'),
          trialPeriod: bind('/trialPeriod'),
          viewMode: bind('/viewMode'),
          activeBands: bind('/activeBands'),
        }),
        trialPeriod: bind('/trialPeriod'),
        viewMode: bind('/viewMode'),
        activeBands: bind('/activeBands'),
        initialZoom: 'two_cycle',
        lockPeriodAction: {
          event: {
            name: 'lock_best_period',
            context: {targetId: bind('/id'), trialPeriod: bind('/trialPeriod')},
          },
        },
      },
      {
        id: 'pgram',
        component: 'PeriodogramPlot',
        periodogram: bind('/periodogram'),
        trialPeriod: bind('/trialPeriod'),
      },
      {
        id: 'footer',
        component: 'CatalogSubmissionBar',
        registryExport: callFn('formatRegistryExport', {
          meta: bind('/meta'),
          trialPeriod: bind('/trialPeriod'),
          trialZ: bind('/trialZ'),
          verdict: bind('/verdict'),
        }),
        verdict: bind('/verdict'),
        statusNote: bind('/statusNote'),
        lockVerdictAction: {
          event: {
            name: 'set_verdict',
            context: {targetId: bind('/id'), verdict: bind('/verdict')},
          },
        },
        followUpLabel: 'Draft VSX Report',
        followUpAction: {
          event: {
            name: 'draft_discovery_report',
            context: {designation: 'EMONT V1'},
          },
        },
      },
    ]);

    const {container} = mounted;
    expect(container.textContent).toContain('EMONT V1');
    expect(container.textContent).toContain('Gaia DR3 1977044403522784512');
    expect(
      container.querySelectorAll('astro-phase-fold-explorer svg circle').length,
    ).toBeGreaterThan(100);
    expect(container.querySelector('[data-alignment]')?.textContent).toContain('95% aligned');

    // 1. Dragging Trial Period slider detunes /trialPeriod live and lowers alignment
    const slider = container.querySelector(
      'astro-phase-fold-explorer input[type="range"]',
    ) as HTMLInputElement;
    slider.value = '11.1806';
    slider.dispatchEvent(new Event('input', {bubbles: true}));
    await settle(container);
    expect(mounted.getData('/trialPeriod')).toBeCloseTo(11.1806, 4);
    expect(container.querySelector('[data-alignment]')?.textContent).not.toContain('95% aligned');

    // 2. Clicking P/2 peak chip in PeriodogramPlot updates /trialPeriod to harmonic P/2
    const halfPeakBtn = container.querySelector(
      'astro-periodogram-plot button[data-peak-period]',
    ) as HTMLButtonElement | null;
    expect(halfPeakBtn).not.toBeNull();
    halfPeakBtn!.click();
    await settle(container);
    expect(mounted.getData('/trialPeriod')).toBeCloseTo(11.1790985 / 2, 3);

    // 3. Clicking Lock Best snaps /trialPeriod to bestPeriodDays AND dispatches lock_best_period
    const lockBestBtn = Array.from(
      container.querySelectorAll('astro-phase-fold-explorer button'),
    ).find(b => b.textContent?.trim() === 'Lock Best') as HTMLButtonElement;
    lockBestBtn.click();
    await settle(container);
    expect(mounted.getData('/trialPeriod')).toBeCloseTo(11.1790985, 6);
    expect(mounted.actions.some(a => a.name === 'lock_best_period')).toBe(true);
    expect(container.querySelector('[data-alignment]')?.textContent).toContain('95% aligned');

    // 4. Switching to 7.5-Yr Raw updates /viewMode
    const rawBtn = Array.from(container.querySelectorAll('astro-phase-fold-explorer button')).find(
      b => b.textContent?.trim() === '7.5-Yr Raw',
    ) as HTMLButtonElement;
    rawBtn.click();
    await settle(container);
    expect(mounted.getData('/viewMode')).toBe('raw');

    // 5. Toggling ZTF g band updates /activeBands
    const gBandBtn = Array.from(
      container.querySelectorAll('astro-phase-fold-explorer button.apfe__band'),
    ).find(b => b.textContent?.includes('ZTF g')) as HTMLButtonElement;
    gBandBtn.click();
    await settle(container);
    expect(mounted.getData('/activeBands')).toEqual(['r', 'i']);

    // 6. Verdict chip updates /verdict + ObservatoryShell badge + actions + clipboard copy toast
    const candBtn = container.querySelector(
      'astro-catalog-submission-bar button[data-verdict-opt="Candidate"]',
    ) as HTMLButtonElement;
    candBtn.click();
    await settle(container);
    expect(mounted.getData('/verdict')).toBe('Candidate');
    expect(
      container
        .querySelector('astro-observatory-shell [data-verdict]')
        ?.getAttribute('data-verdict'),
    ).toBe('Candidate');

    (container.querySelector('[data-lock-verdict-btn]') as HTMLButtonElement).click();
    (container.querySelector('[data-followup-btn]') as HTMLButtonElement).click();
    await settle(container);
    expect(mounted.actions.map(a => a.name)).toContain('set_verdict');
    expect(mounted.actions.map(a => a.name)).toContain('draft_discovery_report');

    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {writeText},
    });
    const copyBtn = container.querySelector('[data-copy-btn]') as HTMLButtonElement;
    copyBtn.click();
    await settle(container);
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText.mock.calls[0]?.[0]).toContain('EMONT V1');
    expect(copyBtn.textContent).toContain('Copied!');
  });
});

describe('Exoplanet vetting & RV widgets (TransitVettingPanel + RadialVelocityPlot)', () => {
  it('renders odd/even curves, centroid bullseye, vetting checklist, and live Keplerian RV fit reacting to /trialPeriod', async () => {
    const dataModel = buildInitialDataModel(CURATED_DISCOVERIES.toi_6412_b);

    const mounted = await mountAstroSurface('surf-toi', dataModel, [
      {
        id: 'root',
        component: 'ObservatoryShell',
        meta: bind('/meta'),
        verdict: bind('/verdict'),
        children: ['vet', 'rv'],
      },
      {
        id: 'vet',
        component: 'TransitVettingPanel',
        vetting: bind('/vetting'),
      },
      {
        id: 'rv',
        component: 'RadialVelocityPlot',
        rv: bind('/rv'),
        rvFit: callFn('evaluateRvFit', {rv: bind('/rv'), trialPeriod: bind('/trialPeriod')}),
        trialPeriod: bind('/trialPeriod'),
      },
    ]);

    const {container} = mounted;
    expect(container.querySelectorAll('astro-transit-vetting-panel svg')).toHaveLength(2);
    expect(
      container.querySelectorAll('astro-transit-vetting-panel [role="listitem"]'),
    ).toHaveLength(4);
    expect(container.textContent).toContain('U-shaped (Planetary)');

    const lockedRmsText = container.querySelector('[data-rv-rms]')?.textContent ?? '';
    expect(lockedRmsText).toContain('RMS');
    const lockedMatch = /RMS\s+([\d.]+)/.exec(lockedRmsText);
    expect(Number(lockedMatch?.[1])).toBeLessThan(6);

    // Detuning /trialPeriod immediately raises RV RMS via reactive evaluateRvFit
    mounted.setData('/trialPeriod', 4.95);
    await settle(container);
    const detunedRmsText = container.querySelector('[data-rv-rms]')?.textContent ?? '';
    const detunedMatch = /RMS\s+([\d.]+)/.exec(detunedRmsText);
    expect(Number(detunedMatch?.[1])).toBeGreaterThan(20);
  });
});

describe('SkyBlinkComparator, SpectrumMatcher, and HrDiagramPlot widgets', () => {
  it('renders SkyBlinkComparator with Play/Pause timer cleanup, epoch stepping, and overlay switching', async () => {
    const dataModel = buildInitialDataModel(CURATED_DISCOVERIES.neo_2026_ux4);

    const mounted = await mountAstroSurface('surf-neo', dataModel, [
      {
        id: 'root',
        component: 'ObservatoryShell',
        meta: bind('/meta'),
        verdict: bind('/verdict'),
        children: ['sky'],
      },
      {
        id: 'sky',
        component: 'SkyBlinkComparator',
        skyField: bind('/skyField'),
        blinkEpochIdx: bind('/blinkEpochIdx'),
        initialOverlay: 'blink',
      },
    ]);

    vi.useFakeTimers();

    const {container} = mounted;
    expect(container.querySelector('astro-sky-blink-comparator svg')).not.toBeNull();
    expect(container.textContent).toContain('42.6 "/hr');

    // Step to epoch 0
    const ep0 = container.querySelector(
      'astro-sky-blink-comparator button[data-epoch-idx="0"]',
    ) as HTMLButtonElement;
    ep0.click();
    await Promise.resolve();
    expect(mounted.getData('/blinkEpochIdx')).toBe(0);

    // Start Play auto-blink (650 ms interval)
    const playBtn = container.querySelector('[data-blink-toggle]') as HTMLButtonElement;
    playBtn.click();
    vi.advanceTimersByTime(650);
    expect(mounted.getData('/blinkEpochIdx')).toBe(1);

    // Switch to Composite Track overlay
    const compBtn = container.querySelector(
      'astro-sky-blink-comparator button[data-overlay="composite"]',
    ) as HTMLButtonElement;
    compBtn.click();
    expect(compBtn.getAttribute('data-overlay')).toBe('composite');

    // Disconnecting cleans up interval timer so further ticks do not advance epoch
    container.remove();
    vi.advanceTimersByTime(2000);
    expect(mounted.getData('/blinkEpochIdx')).toBe(1);
  });

  it('renders SpectrumMatcher and HrDiagramPlot with reactive redshift, ejecta, template, and local A_V controls', async () => {
    const snModel = buildInitialDataModel(CURATED_DISCOVERIES.sn_2026abx);
    const wdModel = buildInitialDataModel(CURATED_DISCOVERIES.wd_j1914);
    const combinedModel = {
      ...snModel,
      hrDiagram: wdModel.hrDiagram,
    };

    const mounted = await mountAstroSurface('surf-spec-hr', combinedModel, [
      {
        id: 'root',
        component: 'ObservatoryShell',
        meta: bind('/meta'),
        verdict: bind('/verdict'),
        children: ['spec', 'hr'],
      },
      {
        id: 'spec',
        component: 'SpectrumMatcher',
        spectrum: bind('/spectrum'),
        matched: callFn('matchSpectrumLines', {
          spectrum: bind('/spectrum'),
          trialZ: bind('/trialZ'),
          ejectaKms: bind('/ejectaKms'),
          templateName: bind('/templateName'),
        }),
        trialZ: bind('/trialZ'),
        ejectaKms: bind('/ejectaKms'),
        templateName: bind('/templateName'),
      },
      {
        id: 'hr',
        component: 'HrDiagramPlot',
        hrDiagram: bind('/hrDiagram'),
      },
    ]);

    const {container} = mounted;
    expect(container.querySelector('[data-match-pct]')?.textContent).toContain('98%');

    // Switching template to WD DA drops SN Ia spectrum match cleanly
    const wdBtn = container.querySelector(
      'astro-spectrum-matcher button[data-template="WD DA"]',
    ) as HTMLButtonElement;
    wdBtn.click();
    await settle(container);
    expect(mounted.getData('/templateName')).toBe('WD DA');
    expect(container.querySelector('[data-match-pct]')?.textContent).toContain(
      'Weak / Mismatched Template',
    );

    // Switch back to SN Ia and drag redshift z slider
    const snBtn = container.querySelector(
      'astro-spectrum-matcher button[data-template="SN Ia"]',
    ) as HTMLButtonElement;
    snBtn.click();
    await settle(container);

    const zSlider = container.querySelector(
      'astro-spectrum-matcher input[aria-label="Redshift z"]',
    ) as HTMLInputElement;
    zSlider.value = '0.09';
    zSlider.dispatchEvent(new Event('input', {bubbles: true}));
    await settle(container);
    expect(mounted.getData('/trialZ')).toBeCloseTo(0.09, 3);

    const ejSlider = container.querySelector(
      'astro-spectrum-matcher input[aria-label="Ejecta velocity in km/s"]',
    ) as HTMLInputElement;
    ejSlider.value = '14000';
    ejSlider.dispatchEvent(new Event('input', {bubbles: true}));
    await settle(container);
    expect(mounted.getData('/ejectaKms')).toBe(14000);

    // HrDiagramPlot renders 5 locus polygons and updates local extinction A_V live
    expect(container.querySelectorAll('astro-hr-diagram-plot svg polygon')).toHaveLength(5);
    const avSlider = container.querySelector(
      'astro-hr-diagram-plot input[type="range"]',
    ) as HTMLInputElement;
    avSlider.value = '1.00';
    avSlider.dispatchEvent(new Event('input', {bubbles: true}));
    await settle(container);
    expect(container.querySelector('[data-extinction-av]')?.textContent).toContain('1.00 mag');
  });

  it('pairs 2 compact diagnostic panels side-by-side in 3-widget ObservatoryShell layouts and omits redundant subtitle', async () => {
    const wdModel = buildInitialDataModel(CURATED_DISCOVERIES.wd_j1914);

    const mounted = await mountAstroSurface('surf-wd-3', wdModel, [
      {
        id: 'root',
        component: 'ObservatoryShell',
        meta: bind('/meta'),
        verdict: bind('/verdict'),
        subtitle: 'DA White Dwarf',
        children: ['hr', 'sky', 'spec'],
      },
      {
        id: 'hr',
        component: 'HrDiagramPlot',
        hrDiagram: bind('/hrDiagram'),
      },
      {
        id: 'sky',
        component: 'SkyBlinkComparator',
        skyField: bind('/skyField'),
        blinkEpochIdx: bind('/blinkEpochIdx'),
        initialOverlay: 'composite',
      },
      {
        id: 'spec',
        component: 'SpectrumMatcher',
        spectrum: bind('/spectrum'),
        matched: callFn('matchSpectrumLines', {
          spectrum: bind('/spectrum'),
          trialZ: bind('/trialZ'),
          ejectaKms: bind('/ejectaKms'),
          templateName: bind('/templateName'),
        }),
        trialZ: bind('/trialZ'),
        ejectaKms: bind('/ejectaKms'),
        templateName: bind('/templateName'),
      },
    ]);

    const {container} = mounted;
    // Redundant subtitle matching meta.subType is suppressed
    expect(container.querySelector('.ashell__sub')).toBeNull();
    // HrDiagramPlot + SkyBlinkComparator are paired inside [data-compact-pair]
    const pair = container.querySelector('[data-compact-pair]');
    expect(pair).not.toBeNull();
    expect(pair?.querySelector('astro-hr-diagram-plot')).not.toBeNull();
    expect(pair?.querySelector('astro-sky-blink-comparator')).not.toBeNull();
    // SpectrumMatcher stays full-width outside the compact pair
    expect(pair?.querySelector('astro-spectrum-matcher')).toBeNull();
    expect(container.querySelector('astro-spectrum-matcher')).not.toBeNull();
  });
});

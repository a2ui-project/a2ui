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

import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

import {Catalog, DataContext, SurfaceModel} from '@a2ui/web_core/v1_0';
import {describe, expect, it} from 'vitest';

import {ASTRO_CATALOG_ID} from '../catalog/catalog_id.js';
import {
  ASTRO_FUNCTIONS,
  evaluateRvFit,
  foldPhotometry,
  formatRegistryExport,
  matchSpectrumLines,
} from '../catalog/functions.js';
import {
  AstroDiscoveryDataSchema,
  computeFoldedPhotometry,
  computeMatchedSpectrumLines,
  computeRegistryExport,
  computeRvFit,
  HARD_DATA_MODEL_LIMIT_BYTES,
  jsonByteLength,
  parseEvaluatedRvFitResult,
  parseFoldedPhotometryResult,
  parseMatchedSpectrumResult,
  parseRegistryRecord,
  type PhotometryPoint,
} from '../catalog/model.js';
import {
  appHtmlPath,
  astroGeminiApiKey,
  astroModelName,
  catalogSchemaPath,
  DEFAULT_ASTRO_MODEL,
  loadEnvFile,
} from '../config.js';

import {
  analyzeObservationInput,
  buildInitialDataModel,
  findBestPeriod,
  getCuratedDiscovery,
  listCuratedTargets,
} from './analyzer.js';
import {CURATED_DISCOVERIES, CURATED_DISCOVERY_IDS} from './datasets.js';

function collectPropertyKeys(value: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(value)) {
    for (const item of value) collectPropertyKeys(item, out);
    return out;
  }
  if (typeof value === 'object' && value !== null) {
    for (const [k, v] of Object.entries(value)) {
      out.add(k);
      collectPropertyKeys(v, out);
    }
  }
  return out;
}

function makeTestDataContext(): DataContext {
  const catalog = new Catalog(ASTRO_CATALOG_ID, '1.0', [], [...ASTRO_FUNCTIONS]);
  const surface = new SurfaceModel('astro-test', catalog);
  return new DataContext(surface, '/');
}

describe('curated astronomy discovery datasets', () => {
  it('validates all 5 curated datasets against Zod schemas, strict <= 12 KiB budgets, and forbids `path` keys', () => {
    expect(CURATED_DISCOVERY_IDS).toHaveLength(5);
    expect(listCuratedTargets()).toHaveLength(5);

    for (const id of CURATED_DISCOVERY_IDS) {
      const discovery = CURATED_DISCOVERIES[id];
      const parsed = AstroDiscoveryDataSchema.safeParse(discovery);
      expect(parsed.success, `Zod validation failed for ${id}`).toBe(true);

      const discoveryBytes = jsonByteLength(discovery);
      expect(discoveryBytes, `${id} discovery JSON exceeds 12 KiB`).toBeLessThanOrEqual(
        HARD_DATA_MODEL_LIMIT_BYTES,
      );

      const dataModel = buildInitialDataModel(discovery);
      const modelBytes = jsonByteLength(dataModel);
      expect(modelBytes, `${id} initial dataModel JSON exceeds 12 KiB`).toBeLessThanOrEqual(
        HARD_DATA_MODEL_LIMIT_BYTES,
      );

      const allKeys = collectPropertyKeys(dataModel);
      expect(allKeys.has('path'), `${id} dataModel must never contain a 'path' property`).toBe(
        false,
      );
    }
  });

  it('emont_v1 models eccentric detached EB at P=11.1790985 d with razor-sharp phase lock', () => {
    const emont = getCuratedDiscovery('emont_v1');
    expect(emont).not.toBeNull();
    expect(emont!.meta.designation).toBe('EMONT V1');
    expect(emont!.meta.catalogId).toBe('Gaia DR3 1977044403522784512');
    expect(emont!.meta.registryName).toBe('VSX');
    expect(emont!.modalities).toEqual({
      hasPhotometry: true,
      hasPeriodogram: true,
      hasVetting: false,
      hasRv: false,
      hasSpectrum: false,
      hasSkyField: false,
      hasHrDiagram: true,
    });

    const phot = emont!.photometry!;
    expect(phot.bestPeriodDays).toBeCloseTo(11.1790985, 7);
    expect(phot.secondaryPhase).toBeCloseTo(0.4325, 4);
    expect(phot.points.length).toBeGreaterThanOrEqual(240);
    expect(phot.points.length).toBeLessThanOrEqual(280);
    expect(phot.bands.map(b => b.key)).toEqual(['g', 'r', 'i']);

    const locked = computeFoldedPhotometry(phot, 11.1790985, 'folded');
    const smeared = computeFoldedPhotometry(phot, 11.1815, 'folded');
    expect(locked.alignmentPct).toBeGreaterThanOrEqual(85);
    expect(locked.scatterMag).toBeLessThan(smeared.scatterMag);
    expect(locked.alignmentPct).toBeGreaterThan(smeared.alignmentPct + 15);

    // Band filtering selects only ZTF r points
    const rOnly = computeFoldedPhotometry(phot, 11.1790985, 'folded', ['r']);
    expect(rOnly.activeBandKeys).toEqual(['r']);
    expect(rOnly.points.length).toBeGreaterThan(60);
    expect(rOnly.points.every(pt => pt[2] === 1)).toBe(true);

    // Raw mode preserves dtDays span (~7.5 years)
    const raw = computeFoldedPhotometry(phot, 11.1790985, 'raw');
    expect(raw.viewMode).toBe('raw');
    expect(raw.xMax - raw.xMin).toBeGreaterThan(2200);
  });

  it('toi_6412_b models U-shaped TESS transit, centroid/odd-even vetting, and phase-locked HARPS RV', () => {
    const toi = getCuratedDiscovery('TOI-6412 b');
    expect(toi).not.toBeNull();
    expect(toi!.id).toBe('toi_6412_b');
    expect(toi!.meta.catalogId).toBe('TIC 307210830');
    expect(toi!.modalities).toEqual({
      hasPhotometry: true,
      hasPeriodogram: true,
      hasVetting: true,
      hasRv: true,
      hasSpectrum: false,
      hasSkyField: false,
      hasHrDiagram: true,
    });

    const phot = toi!.photometry!;
    expect(phot.yMode).toBe('flux_ppm');
    expect(phot.points.length).toBe(220);
    expect(phot.points.some(p => p[3] === 0)).toBe(true);
    expect(phot.points.some(p => p[3] === 1)).toBe(true);

    const vet = toi!.vetting!;
    expect(vet.oddDepthPpm).toBe(2860);
    expect(vet.evenDepthPpm).toBe(2840);
    expect(vet.depthDeltaSigma).toBe(0.28);
    expect(vet.shapeScore).toBe('U-shaped (Planetary)');
    expect(vet.checks.every(c => c.status === 'pass')).toBe(true);

    const rvLocked = computeRvFit(toi!.rv!, 4.82641);
    const rvWrong = computeRvFit(toi!.rv!, 4.92);
    expect(rvLocked.foldedPoints).toHaveLength(22);
    expect(rvLocked.modelCurve.length).toBeGreaterThan(50);
    expect(rvLocked.rmsMs).toBeLessThan(6.0);
    expect(rvWrong.rmsMs).toBeGreaterThan(25.0);
    expect(rvLocked.fitQualityLabel).toContain('Phase-Locked');
  });

  it('neo_2026_ux4 exposes ONLY multi-epoch moving skyField astrometry and MPC ADES', () => {
    const neo = getCuratedDiscovery('2026 UX4');
    expect(neo).not.toBeNull();
    expect(neo!.modalities).toEqual({
      hasPhotometry: false,
      hasPeriodogram: false,
      hasVetting: false,
      hasRv: false,
      hasSpectrum: false,
      hasSkyField: true,
      hasHrDiagram: false,
    });
    expect(neo!.photometry).toBeUndefined();
    expect(neo!.periodogram).toBeUndefined();
    expect(neo!.spectrum).toBeUndefined();

    const sky = neo!.skyField!;
    expect(sky.mode).toBe('moving');
    expect(sky.epochs).toHaveLength(5);
    expect(sky.fieldStars).toHaveLength(24);
    expect(sky.epochs.every(e => e.oMinusCArcsec <= 0.18)).toBe(true);
    const spanMin = (sky.epochs[4]!.mjd - sky.epochs[0]!.mjd) * 1440;
    expect(spanMin).toBeCloseTo(78, 0);
  });

  it('sn_2026abx models non-periodic SN Ia LC, host diff image, and Si II optical spectrum', () => {
    const sn = getCuratedDiscovery('sn_2026abx');
    expect(sn).not.toBeNull();
    expect(sn!.modalities).toEqual({
      hasPhotometry: true,
      hasPeriodogram: false,
      hasVetting: false,
      hasRv: false,
      hasSpectrum: true,
      hasSkyField: true,
      hasHrDiagram: false,
    });
    expect(sn!.photometry!.bestPeriodDays).toBeNull();
    expect(sn!.photometry!.points.some(p => p[3] === 2)).toBe(true);
    expect(sn!.skyField!.mode).toBe('diff');
    expect(sn!.skyField!.hostGalaxy?.label).toContain('NGC 5412');

    const exactMatch = computeMatchedSpectrumLines(sn!.spectrum!, 0.0342, 11200, 'SN Ia');
    const wrongZ = computeMatchedSpectrumLines(sn!.spectrum!, 0.095, 11200, 'SN Ia');
    const wrongTemplate = computeMatchedSpectrumLines(sn!.spectrum!, 0.0342, 0, 'QSO');
    expect(exactMatch.matchPct).toBeGreaterThanOrEqual(82);
    expect(exactMatch.matchedCount).toBeGreaterThanOrEqual(4);
    expect(wrongZ.matchPct).toBeLessThan(exactMatch.matchPct - 30);
    expect(wrongTemplate.matchPct).toBeLessThan(exactMatch.matchPct - 30);
  });

  it('wd_j1914 models Gaia WD cooling track, 10-yr proper motion, and pressure-broadened Balmer lines', () => {
    const wd = getCuratedDiscovery('white dwarf');
    expect(wd).not.toBeNull();
    expect(wd!.id).toBe('wd_j1914');
    expect(wd!.modalities).toEqual({
      hasPhotometry: false,
      hasPeriodogram: false,
      hasVetting: false,
      hasRv: false,
      hasSpectrum: true,
      hasSkyField: true,
      hasHrDiagram: true,
    });
    expect(wd!.hrDiagram!.bpRp).toBeCloseTo(0.11, 2);
    expect(wd!.hrDiagram!.absMagG).toBeCloseTo(12.64, 2);
    expect(wd!.hrDiagram!.distancePc).toBeCloseTo(35.2, 1);
    expect(wd!.skyField!.mode).toBe('proper_motion');
    expect(wd!.skyField!.epochs).toHaveLength(4);

    const wdMatch = computeMatchedSpectrumLines(wd!.spectrum!, 0.0002, 0, 'WD DA');
    const wrongTemplate = computeMatchedSpectrumLines(wd!.spectrum!, 0.0002, 11000, 'SN Ia');
    expect(wdMatch.matchPct).toBeGreaterThanOrEqual(85);
    expect(wrongTemplate.matchPct).toBeLessThan(wdMatch.matchPct - 35);
  });
});

describe('custom user data analyzer & automatic period finding', () => {
  it('recovers true period automatically from raw user-supplied periodic photometry', () => {
    const truePeriod = 3.417;
    const rawPts: PhotometryPoint[] = [];
    for (let i = 0; i < 140; i++) {
      const dt = i * 0.43 + ((i * 17) % 10) * 0.02;
      const phase = (dt / truePeriod) % 1;
      const mag =
        15.4 +
        0.42 * Math.sin(2 * Math.PI * phase) +
        0.12 * Math.cos(4 * Math.PI * phase) +
        ((i % 5) - 2) * 0.012;
      rawPts.push([dt, mag, 0, 0]);
    }

    const search = findBestPeriod(rawPts);
    expect(search.isPeriodic).toBe(true);
    expect(search.bestPeriodDays).not.toBeNull();
    expect(Math.abs(search.bestPeriodDays! - truePeriod) / truePeriod).toBeLessThan(0.01);
    expect(search.periodogram).not.toBeNull();

    const analyzed = analyzeObservationInput({
      designation: 'MY-VAR-42',
      photometry_points: rawPts,
    });
    expect(analyzed.modalities.hasPhotometry).toBe(true);
    expect(analyzed.modalities.hasPeriodogram).toBe(true);
    expect(analyzed.meta.category).toBe('variable_binary');
    expect(Math.abs(analyzed.photometry!.bestPeriodDays! - truePeriod) / truePeriod).toBeLessThan(
      0.01,
    );
    expect(jsonByteLength(buildInitialDataModel(analyzed))).toBeLessThanOrEqual(
      HARD_DATA_MODEL_LIMIT_BYTES,
    );
  });

  it('ingests custom astrometry + Gaia parallax and classifies moving objects & white dwarfs', () => {
    const neoCustom = analyzeObservationInput({
      designation: 'CUSTOM-NEO-7',
      astrometry_epochs: [
        {mjd: 61000.1, ra_deg: 120.0, dec_deg: 10.0, mag: 19.1},
        {mjd: 61000.12, ra_deg: 120.004, dec_deg: 10.002, mag: 19.2},
        {mjd: 61000.14, ra_deg: 120.008, dec_deg: 10.004, mag: 19.0},
        {mjd: 61000.16, ra_deg: 120.012, dec_deg: 10.006, mag: 19.1},
      ],
    });
    expect(neoCustom.modalities.hasSkyField).toBe(true);
    expect(neoCustom.modalities.hasPhotometry).toBe(false);
    expect(neoCustom.meta.category).toBe('solar_system');
    expect(neoCustom.skyField!.mode).toBe('moving');
    expect(neoCustom.skyField!.rmsArcsec).toBeLessThan(0.05);

    const wdCustom = analyzeObservationInput({
      designation: 'CUSTOM-WD-9',
      gaia_params: {bp_rp: 0.05, g_mag: 15.1, parallax_mas: 32.0},
    });
    expect(wdCustom.modalities.hasHrDiagram).toBe(true);
    expect(wdCustom.meta.category).toBe('compact_remnant');
    expect(wdCustom.hrDiagram!.regionLabel).toBe('White Dwarf Cooling Track');
    expect(wdCustom.hrDiagram!.distancePc).toBeCloseTo(31.3, 1);
  });

  it('compacts oversized raw user datasets strictly <= 12 KiB while preserving modality integrity', () => {
    const hugePhot: Array<[number, number, number, number]> = [];
    for (let i = 0; i < 1200; i++) {
      const dt = i * 0.25;
      const phase = (dt / 5.25) % 1;
      const dip = phase < 0.05 ? 0.65 : 0;
      hugePhot.push([dt, 16.0 + dip, i % 2, 0]);
    }
    const hugeSpec: Array<[number, number]> = [];
    for (let i = 0; i < 360; i++) {
      hugeSpec.push([3800 + i * 12, 1.0 - 0.1 * Math.sin(i * 0.2)]);
    }

    const analyzed = analyzeObservationInput({
      designation: 'OVERSIZED-1',
      photometry_points: hugePhot,
      spectrum_points: hugeSpec,
      gaia_params: {bp_rp: 0.85, abs_mag_g: 4.9, parallax_mas: 5.0},
    });
    const model = buildInitialDataModel(analyzed);
    expect(jsonByteLength(model)).toBeLessThanOrEqual(HARD_DATA_MODEL_LIMIT_BYTES);
    expect(analyzed.photometry!.points.length).toBeLessThanOrEqual(260);
    // Extrema preservation: deep eclipse points survive compaction
    expect(Math.max(...analyzed.photometry!.points.map(p => p[1]))).toBeGreaterThan(16.5);
  });
});

describe('catalog FunctionImplementation wrappers & live registry formatting', () => {
  it('executes all 4 A2UI FunctionImplementation wrappers via DataContext', () => {
    const ctx = makeTestDataContext();
    expect(ASTRO_FUNCTIONS.map(f => f.name)).toEqual([
      'foldPhotometry',
      'evaluateRvFit',
      'matchSpectrumLines',
      'formatRegistryExport',
    ]);

    const emont = CURATED_DISCOVERIES.emont_v1;
    const foldedRaw = foldPhotometry.execute(
      {photometry: emont.photometry, trialPeriod: 11.1790985, viewMode: 'folded'},
      ctx,
    );
    const folded = parseFoldedPhotometryResult(foldedRaw);
    expect(folded).not.toBeNull();
    expect(folded!.alignmentPct).toBeGreaterThanOrEqual(85);

    const toi = CURATED_DISCOVERIES.toi_6412_b;
    const rvRaw = evaluateRvFit.execute({rv: toi.rv, trialPeriod: 4.82641}, ctx);
    const rvFit = parseEvaluatedRvFitResult(rvRaw);
    expect(rvFit).not.toBeNull();
    expect(rvFit!.rmsMs).toBeLessThan(6.0);

    const sn = CURATED_DISCOVERIES.sn_2026abx;
    const specRaw = matchSpectrumLines.execute(
      {spectrum: sn.spectrum, trialZ: 0.0342, ejectaKms: 11200, templateName: 'SN Ia'},
      ctx,
    );
    const matched = parseMatchedSpectrumResult(specRaw);
    expect(matched).not.toBeNull();
    expect(matched!.matchPct).toBeGreaterThanOrEqual(82);

    const exportRaw = formatRegistryExport.execute(
      {meta: emont.meta, trialPeriod: 11.1791234, verdict: 'Needs Vetting'},
      ctx,
    );
    const record = parseRegistryRecord(exportRaw);
    expect(record).not.toBeNull();
    expect(record!.verdict).toBe('Needs Vetting');
    expect(record!.copyText).toContain('11.1791234 d');
    expect(record!.copyText).toContain('Needs Vetting');

    const directSnExport = computeRegistryExport(sn.meta, undefined, 0.0355, 'Candidate');
    expect(directSnExport.copyText).toContain('0.0355');
    expect(directSnExport.verdict).toBe('Candidate');
  });
});

describe('config helpers', () => {
  it('resolves ASTRO_* environment overrides and loads .env without clobbering existing vars', () => {
    expect(astroModelName({})).toBe(DEFAULT_ASTRO_MODEL);
    expect(astroModelName({ASTRO_MODEL: 'gemini-2.5-pro'})).toBe('gemini-2.5-pro');
    expect(astroGeminiApiKey({GEMINI_API_KEY: 'test-key'})).toBe('test-key');
    expect(astroGeminiApiKey({GEMINI_API_KEY: 'test-key', ASTRO_NO_AI: '1'})).toBeUndefined();
    expect(appHtmlPath({ASTRO_APP_HTML: '/tmp/custom.html'})).toBe('/tmp/custom.html');
    expect(catalogSchemaPath({ASTRO_APP_HTML: '/tmp/custom.html'})).toBe(
      '/tmp/custom.catalog.json',
    );

    const dir = mkdtempSync(join(tmpdir(), 'astro-env-'));
    try {
      const envPath = join(dir, '.env');
      writeFileSync(envPath, 'GEMINI_API_KEY="from-file"\nASTRO_MODEL=gemini-custom\n');
      const env: NodeJS.ProcessEnv = {ASTRO_ENV_FILE: envPath, ASTRO_MODEL: 'already-set'};
      loadEnvFile(env);
      expect(env['GEMINI_API_KEY']).toBe('from-file');
      expect(env['ASTRO_MODEL']).toBe('already-set');
    } finally {
      rmSync(dir, {recursive: true, force: true});
    }
  });
});

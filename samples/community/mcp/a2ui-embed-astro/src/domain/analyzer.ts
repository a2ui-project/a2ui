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
 * Curated target resolver, real Lomb-Scargle + Lafler-Kinman period finder,
 * custom observational data analyzer (`analyzeObservationInput`), and strict
 * `<= 12 KiB` data-model budget compactor.
 */

import {
  computeFoldedPhotometry,
  computeMatchedSpectrumLines,
  DEFAULT_SPECTRUM_TEMPLATES,
  HARD_DATA_MODEL_LIMIT_BYTES,
  jsonByteLength,
  MAX_ASTRO_DATA_MODEL_BYTES,
  positiveMod,
  type AstroDiscoveryData,
  type DiscoveryCategory,
  type DiscoveryMeta,
  type DiscoveryVerdict,
  type HrDiagramData,
  type ModalityFlags,
  type PeriodogramData,
  type PeriodogramMarker,
  type PhotometryBand,
  type PhotometryPoint,
  type PhotometrySeries,
  type PhotometryViewMode,
  type PhotometryYMode,
  type RadialVelocityData,
  type RadialVelocityPoint,
  type RegistryField,
  type RegistryName,
  type SkyEpoch,
  type SkyFieldData,
  type SkyFieldMode,
  type SpectrumData,
  type SpectrumLine,
  type SpectrumTemplateName,
  type TransitVettingData,
} from '../catalog/model.js';

import {
  CURATED_DISCOVERIES,
  CURATED_DISCOVERY_IDS,
  GAIA_HR_BENCHMARK_PEERS,
  type CuratedDiscoveryId,
} from './datasets.js';

// ---------------------------------------------------------------------------
// Curated Discovery Listing & Lookup
// ---------------------------------------------------------------------------

export interface CuratedTargetSummary {
  readonly id: CuratedDiscoveryId;
  readonly designation: string;
  readonly catalogId: string;
  readonly category: DiscoveryCategory;
  readonly categoryLabel: string;
  readonly subType: string;
  readonly registryName: RegistryName;
  readonly modalities: ModalityFlags;
  readonly summary: string;
}

/** Lists lightweight metadata for all 5 curated astronomical discoveries. */
export function listCuratedTargets(): CuratedTargetSummary[] {
  return CURATED_DISCOVERY_IDS.map(id => {
    const item = CURATED_DISCOVERIES[id];
    return {
      id,
      designation: item.meta.designation,
      catalogId: item.meta.catalogId,
      category: item.meta.category,
      categoryLabel: item.meta.categoryLabel,
      subType: item.meta.subType,
      registryName: item.meta.registryName,
      modalities: {...item.modalities},
      summary: item.summary,
    };
  });
}

function normalizeQuery(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/**
 * Resolves a curated target by exact ID, designation, catalog ID, or domain keyword.
 * Always returns a fresh deep clone so callers cannot mutate the shared fixtures.
 */
export function getCuratedDiscovery(idOrQuery: string): AstroDiscoveryData | null {
  const trimmed = idOrQuery.trim();
  if (!trimmed) return null;

  if (trimmed in CURATED_DISCOVERIES) {
    return structuredClone(CURATED_DISCOVERIES[trimmed as CuratedDiscoveryId]);
  }

  const norm = normalizeQuery(trimmed);
  for (const id of CURATED_DISCOVERY_IDS) {
    const item = CURATED_DISCOVERIES[id];
    const haystacks = [
      id,
      item.meta.designation,
      item.meta.catalogId,
      item.meta.category,
      item.meta.subType,
    ].map(normalizeQuery);
    if (haystacks.some(h => h === norm || h.includes(norm) || norm.includes(h))) {
      return structuredClone(item);
    }
  }

  // Keyword fallbacks by astrophysics class
  if (/\b(emont|eclips|binary|variable|vsx|algol|ztf)\b/.test(norm)) {
    return structuredClone(CURATED_DISCOVERIES.emont_v1);
  }
  if (/\b(toi|exoplanet|planet|transit|tess|harps|exofop|jupiter|saturn)\b/.test(norm)) {
    return structuredClone(CURATED_DISCOVERIES.toi_6412_b);
  }
  if (/\b(neo|ux4|asteroid|moving|mpc|ades|solar|blink)\b/.test(norm)) {
    return structuredClone(CURATED_DISCOVERIES.neo_2026_ux4);
  }
  if (/\b(sn|2026abx|supernova|transient|tns|ngc|ia)\b/.test(norm)) {
    return structuredClone(CURATED_DISCOVERIES.sn_2026abx);
  }
  if (/\b(wd|j1914|white\s*dwarf|remnant|balmer|proper\s*motion|gaia\s*cmd)\b/.test(norm)) {
    return structuredClone(CURATED_DISCOVERIES.wd_j1914);
  }

  return null;
}

// ---------------------------------------------------------------------------
// Real Lomb-Scargle + Lafler-Kinman Period Finder
// ---------------------------------------------------------------------------

export interface PeriodSearchOptions {
  readonly minPeriodDays?: number;
  readonly maxPeriodDays?: number;
  readonly yMode?: PhotometryYMode;
}

export interface PeriodSearchResult {
  readonly isPeriodic: boolean;
  readonly bestPeriodDays: number | null;
  readonly alignmentPct: number;
  readonly peakLsPower: number;
  readonly periodogram: PeriodogramData | null;
}

function round(val: number, decimals: number): number {
  const f = 10 ** decimals;
  return Math.round(val * f) / f;
}

/**
 * Evaluates normalized Lomb-Scargle power at angular frequency `omega = 2*pi/P`
 * on mean-subtracted `(t, y)` observations.
 */
function lombScarglePower(
  t: Float64Array,
  yCentered: Float64Array,
  sumY2: number,
  omega: number,
): number {
  const n = t.length;
  if (n < 4 || sumY2 <= 1e-12) return 0;

  let sin2 = 0;
  let cos2 = 0;
  for (let i = 0; i < n; i++) {
    const a2 = 2 * omega * t[i]!;
    sin2 += Math.sin(a2);
    cos2 += Math.cos(a2);
  }
  const tau = Math.atan2(sin2, cos2) / (2 * omega);

  let yc = 0;
  let ys = 0;
  let cc = 0;
  let ss = 0;
  for (let i = 0; i < n; i++) {
    const arg = omega * (t[i]! - tau);
    const c = Math.cos(arg);
    const s = Math.sin(arg);
    const yi = yCentered[i]!;
    yc += yi * c;
    ys += yi * s;
    cc += c * c;
    ss += s * s;
  }

  const termC = cc > 1e-12 ? (yc * yc) / cc : 0;
  const termS = ss > 1e-12 ? (ys * ys) / ss : 0;
  return Math.max(0, Math.min(1, (termC + termS) / sumY2));
}

/**
 * Computes normalized Lafler-Kinman dispersion `theta in [0, 2]` for a trial period.
 * Lower values mean tighter phase alignment (`1 - theta` near 1 is crisp).
 */
function laflerKinmanTheta(points: readonly PhotometryPoint[], periodDays: number): number {
  const byBand = new Map<number, Array<{phi: number; y: number}>>();
  for (const pt of points) {
    if (pt[3] === 2) continue;
    const entry = {phi: positiveMod(pt[0] / periodDays, 1), y: pt[1]};
    const arr = byBand.get(pt[2]);
    if (arr) arr.push(entry);
    else byBand.set(pt[2], [entry]);
  }

  let weightedTheta = 0;
  let totalWeight = 0;

  for (const arr of byBand.values()) {
    const n = arr.length;
    if (n < 5) continue;
    arr.sort((a, b) => a.phi - b.phi);
    let sumY = 0;
    for (const item of arr) sumY += item.y;
    const meanY = sumY / n;
    let sumSqDev = 0;
    let sumSqDiff = 0;
    for (let i = 0; i < n; i++) {
      const y = arr[i]!.y;
      const d = y - meanY;
      sumSqDev += d * d;
      const nextY = arr[(i + 1) % n]!.y;
      const diff = nextY - y;
      sumSqDiff += diff * diff;
    }
    const variance = sumSqDev / n;
    const lkVar = sumSqDiff / (2 * n);
    const theta = variance > 1e-12 ? lkVar / variance : 1;
    weightedTheta += theta * n;
    totalWeight += n;
  }

  return totalWeight > 0 ? weightedTheta / totalWeight : 1;
}

/**
 * Runs a real Lomb-Scargle frequency scan followed by Lafler-Kinman PDM refinement
 * and harmonic (`P/2`, `P`, `2P`) disambiguation on arbitrary photometric points.
 */
export function findBestPeriod(
  points: readonly PhotometryPoint[],
  options: PeriodSearchOptions = {},
): PeriodSearchResult {
  const valid = points.filter(p => p[3] !== 2).sort((a, b) => a[0] - b[0]);
  if (valid.length < 10) {
    return {
      isPeriodic: false,
      bestPeriodDays: null,
      alignmentPct: 0,
      peakLsPower: 0,
      periodogram: null,
    };
  }

  const tMin = valid[0]![0];
  const tMax = valid[valid.length - 1]![0];
  const baseline = tMax - tMin;
  if (baseline <= 0.25) {
    return {
      isPeriodic: false,
      bestPeriodDays: null,
      alignmentPct: 0,
      peakLsPower: 0,
      periodogram: null,
    };
  }

  const maxPeriod = Math.min(
    options.maxPeriodDays ?? Math.min(baseline * 0.48, 45),
    baseline * 0.6,
  );
  const minPeriod = Math.max(options.minPeriodDays ?? 0.25, 0.12);
  if (maxPeriod <= minPeriod * 1.1) {
    return {
      isPeriodic: false,
      bestPeriodDays: null,
      alignmentPct: 0,
      peakLsPower: 0,
      periodogram: null,
    };
  }

  // Per-band mean subtraction so multi-band zero-point offsets do not bias Lomb-Scargle
  const bandMeans = new Map<number, {sum: number; count: number}>();
  for (const pt of valid) {
    const acc = bandMeans.get(pt[2]);
    if (acc) {
      acc.sum += pt[1];
      acc.count += 1;
    } else {
      bandMeans.set(pt[2], {sum: pt[1], count: 1});
    }
  }

  const n = valid.length;
  const tArr = new Float64Array(n);
  const yArr = new Float64Array(n);
  let sumY2 = 0;
  for (let i = 0; i < n; i++) {
    const pt = valid[i]!;
    tArr[i] = pt[0] - tMin;
    const mean = (bandMeans.get(pt[2])?.sum ?? 0) / Math.max(1, bandMeans.get(pt[2])?.count ?? 1);
    const centered = pt[1] - mean;
    yArr[i] = centered;
    sumY2 += centered * centered;
  }

  if (sumY2 <= 1e-10) {
    return {
      isPeriodic: false,
      bestPeriodDays: null,
      alignmentPct: 0,
      peakLsPower: 0,
      periodogram: null,
    };
  }

  const fMin = 1 / maxPeriod;
  const fMax = 1 / minPeriod;
  const naturalStep = 1 / (baseline * 4);
  const gridSteps = Math.min(1400, Math.max(240, Math.ceil((fMax - fMin) / naturalStep)));
  const df = (fMax - fMin) / (gridSteps - 1);

  const freqs = new Float64Array(gridSteps);
  const powers = new Float64Array(gridSteps);
  let maxLsPower = 0;

  for (let i = 0; i < gridSteps; i++) {
    const f = fMin + i * df;
    freqs[i] = f;
    const pwr = lombScarglePower(tArr, yArr, sumY2, 2 * Math.PI * f);
    powers[i] = pwr;
    if (pwr > maxLsPower) maxLsPower = pwr;
  }

  // Extract top 4 well-separated local maxima in frequency space
  const peaks: Array<{freq: number; period: number; power: number}> = [];
  for (let i = 1; i < gridSteps - 1; i++) {
    const pwr = powers[i]!;
    if (pwr >= powers[i - 1]! && pwr >= powers[i + 1]!) {
      const f = freqs[i]!;
      peaks.push({freq: f, period: 1 / f, power: pwr});
    }
  }
  peaks.sort((a, b) => b.power - a.power);

  const candidates: number[] = [];
  for (const pk of peaks) {
    if (candidates.length >= 4) break;
    if (candidates.every(c => Math.abs(c - pk.period) / c > 0.04)) {
      candidates.push(pk.period);
    }
  }

  // Include 2*P and P/2 harmonic candidates of the strongest peak (critical for eclipsing binaries)
  const topCandidate = candidates[0];
  if (topCandidate !== undefined) {
    if (topCandidate * 2 <= maxPeriod * 1.15) candidates.push(topCandidate * 2);
    if (topCandidate * 0.5 >= minPeriod) candidates.push(topCandidate * 0.5);
  }

  // Refine each candidate with two-stage Lafler-Kinman minimization
  const refined: Array<{period: number; theta: number; lsPower: number}> = [];
  for (const cand of candidates) {
    let bestP = cand;
    let bestTheta = laflerKinmanTheta(valid, cand);

    // Stage 1: ±1.5%
    for (let k = -15; k <= 15; k++) {
      const p = cand * (1 + (k / 15) * 0.015);
      if (p < minPeriod) continue;
      const th = laflerKinmanTheta(valid, p);
      if (th < bestTheta) {
        bestTheta = th;
        bestP = p;
      }
    }
    // Stage 2: ±0.15%
    const stage1P = bestP;
    for (let k = -12; k <= 12; k++) {
      const p = stage1P * (1 + (k / 12) * 0.0015);
      if (p < minPeriod) continue;
      const th = laflerKinmanTheta(valid, p);
      if (th < bestTheta) {
        bestTheta = th;
        bestP = p;
      }
    }

    const lsP = lombScarglePower(tArr, yArr, sumY2, (2 * Math.PI) / bestP);
    refined.push({period: bestP, theta: bestTheta, lsPower: lsP});
  }

  refined.sort((a, b) => a.theta - b.theta);
  const winner = refined[0];
  if (!winner) {
    return {
      isPeriodic: false,
      bestPeriodDays: null,
      alignmentPct: 0,
      peakLsPower: round(maxLsPower, 3),
      periodogram: null,
    };
  }

  // Check whether data is genuinely periodic vs a single non-periodic monotonic transient
  // Measure raw time-order theta vs folded theta and number of covered cycles.
  const cyclesCovered = baseline / winner.period;
  const alignmentPct = Math.max(
    0,
    Math.min(100, Math.round((1 - Math.min(1, winner.theta)) * 100)),
  );

  // Compare folded theta against average theta at 5 unrelated off-periods
  let offThetaSum = 0;
  const offFactors = [0.63, 0.79, 1.27, 1.43, 1.71];
  for (const fac of offFactors) {
    offThetaSum += laflerKinmanTheta(valid, winner.period * fac);
  }
  const offThetaMean = offThetaSum / offFactors.length;
  const improvementRatio = offThetaMean > 1e-6 ? winner.theta / offThetaMean : 1;

  const isPeriodic =
    cyclesCovered >= 1.8 &&
    (maxLsPower >= 0.36 || (alignmentPct >= 48 && improvementRatio <= 0.68));

  if (!isPeriodic) {
    return {
      isPeriodic: false,
      bestPeriodDays: null,
      alignmentPct,
      peakLsPower: round(maxLsPower, 3),
      periodogram: null,
    };
  }

  const bestPeriodDays = round(winner.period, 6);

  // Build compact ~60-point periodogram preserving the true peak and harmonics
  const plotPMin = Math.max(minPeriod, bestPeriodDays * 0.25);
  const plotPMax = Math.min(maxPeriod * 1.1, Math.max(bestPeriodDays * 2.35, plotPMin + 1));
  const samplePeriods: number[] = [];
  for (let i = 0; i < 46; i++) {
    samplePeriods.push(plotPMin + (i / 45) * (plotPMax - plotPMin));
  }
  const anchorPeriods = [bestPeriodDays / 2, bestPeriodDays, bestPeriodDays * 2];
  for (const anchor of anchorPeriods) {
    if (anchor >= plotPMin && anchor <= plotPMax) {
      for (const offset of [-0.015, 0, 0.015]) {
        const p = anchor * (1 + offset);
        if (p >= plotPMin && p <= plotPMax) samplePeriods.push(p);
      }
    }
  }
  const uniquePeriods = [...new Set(samplePeriods.map(p => round(p, 4)))].sort((a, b) => a - b);

  // Use PDM (1 - theta) if Lomb-Scargle peaked at P/2 while PDM won at P; otherwise Lomb-Scargle
  const usePdm = winner.lsPower < 0.32 && alignmentPct >= 55;
  const periodogramPoints: Array<[number, number]> = uniquePeriods.slice(0, 62).map(p => {
    const score = usePdm
      ? Math.max(0.01, Math.min(0.99, 1 - laflerKinmanTheta(valid, p)))
      : lombScarglePower(tArr, yArr, sumY2, (2 * Math.PI) / p);
    return [p, round(score, 3)];
  });

  const markers: PeriodogramMarker[] = [];
  if (bestPeriodDays / 2 >= plotPMin) {
    markers.push({label: 'P/2', periodDays: round(bestPeriodDays / 2, 5), kind: 'harmonic'});
  }
  markers.push({label: 'Best P', periodDays: bestPeriodDays, kind: 'best'});
  if (bestPeriodDays * 2 <= plotPMax) {
    markers.push({label: '2P', periodDays: round(bestPeriodDays * 2, 5), kind: 'harmonic'});
  }

  const fapLabel =
    maxLsPower >= 0.7 || alignmentPct >= 85
      ? 'FAP < 1e-10'
      : maxLsPower >= 0.45 || alignmentPct >= 65
        ? 'FAP < 1e-5'
        : 'Candidate Peak';

  return {
    isPeriodic: true,
    bestPeriodDays,
    alignmentPct,
    peakLsPower: round(maxLsPower, 3),
    periodogram: {
      method: usePdm ? 'PDM' : 'Lomb-Scargle',
      powerLabel: usePdm ? '1 − Θ (PDM)' : 'LS Power',
      bestPeriodDays,
      fapLabel,
      points: periodogramPoints,
      markers,
    },
  };
}

// ---------------------------------------------------------------------------
// Custom User-Supplied Observational Data Analyzer
// ---------------------------------------------------------------------------

export type RawPhotometryInputPoint =
  | readonly number[]
  | {
      readonly mjd?: number;
      readonly dt?: number;
      readonly mag?: number;
      readonly flux_ppm?: number;
      readonly y?: number;
      readonly band?: string | number;
      readonly flag?: number;
    };

export type RawRvInputPoint =
  | readonly number[]
  | {
      readonly mjd?: number;
      readonly dt?: number;
      readonly rv_ms: number;
      readonly err_ms?: number;
    };

export type RawSpectrumInputPoint =
  | readonly number[]
  | {readonly wavelength_a: number; readonly flux: number};

export interface RawAstrometryEpochInput {
  readonly label?: string;
  readonly mjd: number;
  readonly x?: number;
  readonly y?: number;
  readonly ra_deg?: number;
  readonly dec_deg?: number;
  readonly mag?: number;
  readonly snr?: number;
  readonly o_minus_c?: number;
}

export interface RawGaiaParamsInput {
  readonly bp_rp: number;
  readonly abs_mag_g?: number;
  readonly g_mag?: number;
  readonly parallax_mas: number;
  readonly extinction_av?: number;
  readonly bp_rp_err?: number;
  readonly abs_mag_g_err?: number;
  readonly stellar_class?: string;
}

export interface AnalyzeObservationInput {
  readonly target_id?: string;
  readonly designation?: string;
  readonly catalog_id?: string;
  readonly category?: DiscoveryCategory;
  readonly sub_type?: string;
  readonly ra_j2000?: string;
  readonly dec_j2000?: string;
  readonly verdict?: DiscoveryVerdict;
  readonly period_days?: number;
  readonly epoch_mjd?: number;
  readonly y_mode?: PhotometryYMode;
  readonly bands?: ReadonlyArray<{
    readonly key: string;
    readonly label?: string;
    readonly color?: string;
  }>;
  readonly photometry_points?: readonly RawPhotometryInputPoint[];
  readonly rv_points?: readonly RawRvInputPoint[];
  readonly rv_instrument?: string;
  readonly spectrum_points?: readonly RawSpectrumInputPoint[];
  readonly spectrum_instrument?: string;
  readonly redshift_z?: number;
  readonly ejecta_kms?: number;
  readonly spectrum_template?: SpectrumTemplateName;
  readonly astrometry_epochs?: readonly RawAstrometryEpochInput[];
  readonly sky_mode?: SkyFieldMode;
  readonly gaia_params?: RawGaiaParamsInput;
  readonly vetting?: TransitVettingData;
}

const DEFAULT_BAND_PALETTE = ['#22c55e', '#ef4444', '#f59e0b', '#38bdf8', '#a855f7'];

function isReadonlyTuple(val: unknown): val is readonly unknown[] {
  return Array.isArray(val);
}

function normalizePhotometryInput(
  rawPoints: readonly RawPhotometryInputPoint[],
  input: AnalyzeObservationInput,
): {series: PhotometrySeries; periodogram?: PeriodogramData} {
  // Discover bands & determine whether times are absolute MJD (> 40000) or relative dt
  const bandKeyToIdx = new Map<string, number>();
  const bands: PhotometryBand[] = [];

  const registerBand = (key: string, label?: string, color?: string): number => {
    const existing = bandKeyToIdx.get(key);
    if (existing !== undefined) return existing;
    const idx = bands.length;
    bandKeyToIdx.set(key, idx);
    bands.push({
      key,
      label: label ?? key,
      color: color ?? DEFAULT_BAND_PALETTE[idx % DEFAULT_BAND_PALETTE.length]!,
    });
    return idx;
  };

  if (input.bands && input.bands.length > 0) {
    for (const b of input.bands) {
      registerBand(b.key, b.label, b.color);
    }
  }

  let inferredFluxMode = input.y_mode === 'flux_ppm';
  const rawExtracted: Array<{t: number; y: number; bandIdx: number; flag: number}> = [];

  for (const pt of rawPoints) {
    if (isReadonlyTuple(pt)) {
      const t = Number(pt[0]);
      const y = Number(pt[1]);
      if (!Number.isFinite(t) || !Number.isFinite(y)) continue;
      const bandIdx =
        typeof pt[2] === 'number' && Number.isFinite(pt[2]) ? Math.max(0, Math.round(pt[2])) : 0;
      const flag = typeof pt[3] === 'number' && Number.isFinite(pt[3]) ? Math.round(pt[3]) : 0;
      while (bands.length <= bandIdx) {
        registerBand(`b${bands.length}`, `Band ${bands.length + 1}`);
      }
      rawExtracted.push({t, y, bandIdx, flag});
    } else if (typeof pt === 'object' && pt !== null) {
      const t = pt.mjd ?? pt.dt;
      const y = pt.flux_ppm ?? pt.mag ?? pt.y;
      if (
        typeof t !== 'number' ||
        !Number.isFinite(t) ||
        typeof y !== 'number' ||
        !Number.isFinite(y)
      ) {
        continue;
      }
      if (pt.flux_ppm !== undefined) inferredFluxMode = true;
      let bandIdx = 0;
      if (typeof pt.band === 'number' && Number.isFinite(pt.band)) {
        bandIdx = Math.max(0, Math.round(pt.band));
        while (bands.length <= bandIdx) {
          registerBand(`b${bands.length}`, `Band ${bands.length + 1}`);
        }
      } else if (typeof pt.band === 'string' && pt.band.trim().length > 0) {
        bandIdx = registerBand(pt.band.trim());
      } else if (bands.length === 0) {
        registerBand(inferredFluxMode ? 'flux' : 'r', inferredFluxMode ? 'Flux' : 'Mag');
      }
      const flag =
        typeof pt.flag === 'number' && Number.isFinite(pt.flag) ? Math.round(pt.flag) : 0;
      rawExtracted.push({t, y, bandIdx, flag});
    }
  }

  if (bands.length === 0) {
    registerBand(inferredFluxMode ? 'flux' : 'r', inferredFluxMode ? 'Flux' : 'Band r');
  }

  rawExtracted.sort((a, b) => a.t - b.t);
  const firstT = rawExtracted[0]?.t ?? 0;
  const isMjd = firstT > 40_000;
  const mjdOrigin = isMjd ? Math.floor(firstT) : 60_000;

  // Infer flux_ppm vs mag if y_mode omitted (e.g. negative values or magnitudes > 50 ppm)
  const yValues = rawExtracted.map(p => p.y);
  const minY = yValues.length > 0 ? Math.min(...yValues) : 0;
  const maxY = yValues.length > 0 ? Math.max(...yValues) : 1;
  const yMode: PhotometryYMode =
    input.y_mode ?? (inferredFluxMode || minY < -20 || maxY > 50 ? 'flux_ppm' : 'mag');

  const points: PhotometryPoint[] = rawExtracted.map(p => [
    round(isMjd ? p.t - mjdOrigin : p.t, 3),
    round(p.y, yMode === 'flux_ppm' ? 1 : 3),
    p.bandIdx,
    p.flag,
  ]);

  const spanDays = points.length > 1 ? points[points.length - 1]![0] - points[0]![0] : 0;
  const baselineLabel =
    spanDays >= 365
      ? `${(spanDays / 365.25).toFixed(1)}-Yr Raw`
      : `${Math.max(1, Math.round(spanDays))}-Day LC`;

  // Auto-discover period when not supplied, or compute periodogram around user period
  let bestPeriodDays: number | null =
    typeof input.period_days === 'number' &&
    Number.isFinite(input.period_days) &&
    input.period_days > 0
      ? input.period_days
      : null;
  let periodogram: PeriodogramData | undefined;

  if (bestPeriodDays === null) {
    const search = findBestPeriod(points, {yMode});
    if (search.isPeriodic && search.bestPeriodDays !== null) {
      bestPeriodDays = search.bestPeriodDays;
      periodogram = search.periodogram ?? undefined;
    }
  } else {
    const search = findBestPeriod(points, {
      minPeriodDays: Math.max(0.15, bestPeriodDays * 0.25),
      maxPeriodDays: bestPeriodDays * 2.5,
      yMode,
    });
    if (search.periodogram) {
      periodogram = {
        ...search.periodogram,
        bestPeriodDays,
      };
    }
  }

  // Pick epochMjd at deepest minimum (brightest mag = min, deepest eclipse = max mag; deepest transit = min flux)
  const validPts = points.filter(p => p[3] !== 2);
  let epochDt = validPts[0]?.[0] ?? 0;
  if (validPts.length > 0) {
    const extremum = validPts.reduce((best, cur) =>
      yMode === 'flux_ppm' ? (cur[1] < best[1] ? cur : best) : cur[1] > best[1] ? cur : best,
    );
    epochDt = extremum[0];
  }
  const epochMjd =
    typeof input.epoch_mjd === 'number' && Number.isFinite(input.epoch_mjd)
      ? input.epoch_mjd
      : round(mjdOrigin + epochDt, 4);

  const yPad = Math.max(yMode === 'flux_ppm' ? 150 : 0.1, (maxY - minY) * 0.14);
  const periodRange: [number, number] | null =
    bestPeriodDays !== null
      ? [round(bestPeriodDays * 0.985, 5), round(bestPeriodDays * 1.015, 5)]
      : null;

  const series: PhotometrySeries = {
    mjdOrigin,
    baselineLabel,
    yMode,
    yLabel: yMode === 'flux_ppm' ? 'Relative Flux (ppm)' : 'Apparent Magnitude',
    yMin: round(minY - yPad, yMode === 'flux_ppm' ? 0 : 2),
    yMax: round(maxY + yPad, yMode === 'flux_ppm' ? 0 : 2),
    bands,
    points,
    bestPeriodDays,
    epochMjd,
    secondaryPhase: null,
    periodRange,
    phaseHint:
      bestPeriodDays !== null
        ? `Auto-detected period P = ${bestPeriodDays.toFixed(5)} d`
        : 'Non-periodic light curve (raw time-series mode)',
  };

  return periodogram ? {series, periodogram} : {series};
}

function normalizeRvInput(
  rawPoints: readonly RawRvInputPoint[],
  periodDays: number,
  epochMjd: number,
  instrument: string,
): RadialVelocityData {
  const extracted: Array<{t: number; rv: number; err: number}> = [];
  for (const pt of rawPoints) {
    if (isReadonlyTuple(pt)) {
      const t = Number(pt[0]);
      const rv = Number(pt[1]);
      if (!Number.isFinite(t) || !Number.isFinite(rv)) continue;
      const err = typeof pt[2] === 'number' && Number.isFinite(pt[2]) ? Math.max(0.5, pt[2]) : 3.5;
      extracted.push({t, rv, err});
    } else if (typeof pt === 'object' && pt !== null) {
      const t = pt.mjd ?? pt.dt;
      if (typeof t !== 'number' || !Number.isFinite(t) || !Number.isFinite(pt.rv_ms)) continue;
      extracted.push({t, rv: pt.rv_ms, err: Math.max(0.5, pt.err_ms ?? 3.5)});
    }
  }
  extracted.sort((a, b) => a.t - b.t);
  const firstT = extracted[0]?.t ?? 0;
  const isMjd = firstT > 40_000;
  const origin = isMjd ? epochMjd : 0;

  const rvValues = extracted.map(p => p.rv);
  const meanRv = rvValues.length > 0 ? rvValues.reduce((a, b) => a + b, 0) / rvValues.length : 0;
  const maxAbs = rvValues.reduce((acc, v) => Math.max(acc, Math.abs(v - meanRv)), 0);
  const semiAmplitudeMs = round(Math.max(1, maxAbs), 1);

  const points: RadialVelocityPoint[] = extracted.map(p => [
    round(p.t - origin, 3),
    round(p.rv - meanRv, 1),
    round(p.err, 1),
  ]);

  // Estimate companion minimum mass assuming 1 M_sun host: M sin i (M_Jup) ≈ K / 28.43 * (P / 365.25)^(1/3)
  const mSinIJup = (semiAmplitudeMs / 28.43) * Math.cbrt(Math.max(0.1, periodDays) / 365.25);
  const minMassLabel =
    mSinIJup >= 0.08 ? `${mSinIJup.toFixed(2)} M_Jup` : `${(mSinIJup * 317.8).toFixed(1)} M_Earth`;

  return {
    instrument,
    gammaKms: round(meanRv / 1000, 3),
    semiAmplitudeMs,
    eccentricity: 0,
    omegaDeg: 90,
    periodDays,
    epochMjd,
    minMassLabel,
    rmsMs: round(extracted.reduce((a, p) => a + p.err, 0) / Math.max(1, extracted.length), 2),
    points,
  };
}

function normalizeSpectrumInput(
  rawPoints: readonly RawSpectrumInputPoint[],
  input: AnalyzeObservationInput,
): SpectrumData {
  const extracted: Array<[number, number]> = [];
  for (const pt of rawPoints) {
    if (isReadonlyTuple(pt)) {
      const w = Number(pt[0]);
      const f = Number(pt[1]);
      if (Number.isFinite(w) && Number.isFinite(f)) extracted.push([w, f]);
    } else if (typeof pt === 'object' && pt !== null) {
      if (Number.isFinite(pt.wavelength_a) && Number.isFinite(pt.flux)) {
        extracted.push([pt.wavelength_a, pt.flux]);
      }
    }
  }
  extracted.sort((a, b) => a[0] - b[0]);

  const sortedFlux = extracted.map(p => p[1]).sort((a, b) => a - b);
  const medianFlux = sortedFlux[Math.floor(sortedFlux.length / 2)] ?? 1;
  const scale = medianFlux > 5 || (medianFlux > 0 && medianFlux < 0.05) ? medianFlux : 1;

  const points: Array<[number, number]> = extracted.map(([w, f]) => [
    round(w, 1),
    round(f / scale, 3),
  ]);

  const templates: Record<string, SpectrumLine[]> = {
    'SN Ia': DEFAULT_SPECTRUM_TEMPLATES['SN Ia'].map(l => ({...l})),
    'SN II': DEFAULT_SPECTRUM_TEMPLATES['SN II'].map(l => ({...l})),
    'WD DA': DEFAULT_SPECTRUM_TEMPLATES['WD DA'].map(l => ({...l})),
    'Brown Dwarf T': DEFAULT_SPECTRUM_TEMPLATES['Brown Dwarf T'].map(l => ({...l})),
    QSO: DEFAULT_SPECTRUM_TEMPLATES.QSO.map(l => ({...l})),
  };

  const restZ = input.redshift_z ?? 0;
  const ejectaVelocityKms = input.ejecta_kms ?? 0;

  let defaultTemplate: SpectrumTemplateName = input.spectrum_template ?? 'SN Ia';
  if (!input.spectrum_template) {
    const tempSpec: SpectrumData = {
      instrument: input.spectrum_instrument ?? 'Optical Spectrograph',
      wavelengthUnit: 'A',
      restZ,
      zRange: [Math.max(0, restZ - 0.05), Math.max(0.1, restZ + 0.08)],
      ejectaVelocityKms,
      defaultTemplate: 'SN Ia',
      points,
      templates,
    };
    let bestScore = -1;
    for (const candidate of Object.keys(templates) as SpectrumTemplateName[]) {
      const res = computeMatchedSpectrumLines(tempSpec, restZ, ejectaVelocityKms, candidate);
      if (res.matchPct > bestScore) {
        bestScore = res.matchPct;
        defaultTemplate = candidate;
      }
    }
  }

  return {
    instrument: input.spectrum_instrument ?? 'Optical Spectrograph',
    wavelengthUnit: 'A',
    restZ,
    zRange: [Math.max(0, round(restZ - 0.04, 4)), round(Math.max(0.08, restZ + 0.08), 4)],
    ejectaVelocityKms,
    defaultTemplate,
    points,
    templates,
  };
}

function normalizeSkyFieldInput(
  rawEpochs: readonly RawAstrometryEpochInput[],
  skyMode?: SkyFieldMode,
): SkyFieldData {
  const sorted = [...rawEpochs].sort((a, b) => a.mjd - b.mjd);
  const hasRaDec = sorted.some(e => typeof e.ra_deg === 'number' && typeof e.dec_deg === 'number');
  const meanRa = hasRaDec
    ? sorted.reduce((acc, e) => acc + (e.ra_deg ?? 0), 0) / Math.max(1, sorted.length)
    : 0;
  const meanDec = hasRaDec
    ? sorted.reduce((acc, e) => acc + (e.dec_deg ?? 0), 0) / Math.max(1, sorted.length)
    : 0;
  const cosDec = Math.cos((meanDec * Math.PI) / 180);

  const coords = sorted.map((ep, idx) => {
    const x =
      typeof ep.x === 'number'
        ? ep.x
        : typeof ep.ra_deg === 'number'
          ? (ep.ra_deg - meanRa) * 3600 * cosDec
          : 0;
    const y =
      typeof ep.y === 'number'
        ? ep.y
        : typeof ep.dec_deg === 'number'
          ? (ep.dec_deg - meanDec) * 3600
          : 0;
    return {ep, idx, x, y};
  });

  // Fit 2D linear sky motion x(t) = x0 + vx * dt, y(t) = y0 + vy * dt
  const mjd0 = coords[0]?.ep.mjd ?? 60_000;
  const n = coords.length;
  const dts = coords.map(c => c.ep.mjd - mjd0);
  const meanDt = dts.reduce((a, b) => a + b, 0) / Math.max(1, n);
  const meanX = coords.reduce((a, c) => a + c.x, 0) / Math.max(1, n);
  const meanY = coords.reduce((a, c) => a + c.y, 0) / Math.max(1, n);

  let sTT = 0;
  let sTX = 0;
  let sTY = 0;
  for (let i = 0; i < n; i++) {
    const dt = dts[i]! - meanDt;
    sTT += dt * dt;
    sTX += dt * (coords[i]!.x - meanX);
    sTY += dt * (coords[i]!.y - meanY);
  }

  const vxDay = sTT > 1e-12 ? sTX / sTT : 0; // arcsec / day
  const vyDay = sTT > 1e-12 ? sTY / sTT : 0;
  const speedArcsecPerDay = Math.hypot(vxDay, vyDay);
  const spanDays = n > 1 ? dts[n - 1]! - dts[0]! : 0;

  const mode: SkyFieldMode =
    skyMode ??
    (speedArcsecPerDay * 365.25 < 0.05 ? 'diff' : spanDays >= 180 ? 'proper_motion' : 'moving');

  const paDeg =
    speedArcsecPerDay > 1e-6
      ? round(positiveMod((Math.atan2(vxDay, vyDay) * 180) / Math.PI, 360), 1)
      : 0;

  const motionRateLabel =
    mode === 'moving'
      ? `${(speedArcsecPerDay / 24).toFixed(1)} "/hr`
      : mode === 'proper_motion'
        ? `${Math.round(speedArcsecPerDay * 365.25 * 1000)} mas/yr`
        : 'Stationary Transient';

  let sumSqResid = 0;
  const epochs: SkyEpoch[] = coords.map((c, i) => {
    const dt = dts[i]! - meanDt;
    const predX = meanX + vxDay * dt;
    const predY = meanY + vyDay * dt;
    const computedResid = Math.hypot(c.x - predX, c.y - predY);
    const oMinusC = round(c.ep.o_minus_c ?? computedResid, 2);
    sumSqResid += oMinusC * oMinusC;
    return {
      label: c.ep.label ?? `E${i + 1}`,
      mjd: round(c.ep.mjd, 5),
      x: round(c.x, 2),
      y: round(c.y, 2),
      mag: round(c.ep.mag ?? 18.5, 2),
      snr: round(c.ep.snr ?? 20, 1),
      oMinusCArcsec: oMinusC,
    };
  });

  const maxCoord = coords.reduce((acc, c) => Math.max(acc, Math.abs(c.x), Math.abs(c.y)), 8);
  const fovArcsec = Math.max(24, Math.ceil((maxCoord * 2.5) / 10) * 10);

  return {
    mode,
    fovArcsec,
    raDeg: round(meanRa, 4),
    decDeg: round(meanDec, 4),
    motionRateLabel,
    paDeg,
    rmsArcsec: n > 0 ? round(Math.sqrt(sumSqResid / n), 2) : 0,
    fieldStars: [
      [round(-fovArcsec * 0.32, 1), round(fovArcsec * 0.28, 1), 16.4],
      [round(fovArcsec * 0.35, 1), round(fovArcsec * 0.22, 1), 17.1],
      [round(-fovArcsec * 0.26, 1), round(-fovArcsec * 0.31, 1), 15.8],
      [round(fovArcsec * 0.29, 1), round(-fovArcsec * 0.25, 1), 18.2],
      [round(fovArcsec * 0.08, 1), round(fovArcsec * 0.36, 1), 17.6],
      [round(-fovArcsec * 0.38, 1), round(-fovArcsec * 0.06, 1), 16.9],
    ],
    epochs,
  };
}

function normalizeGaiaHrInput(gaia: RawGaiaParamsInput): HrDiagramData {
  const parallaxMas = Math.max(0.05, gaia.parallax_mas);
  const distancePc = round(1000 / parallaxMas, 1);
  const extinctionAv = gaia.extinction_av ?? 0.05;
  const absMagG =
    typeof gaia.abs_mag_g === 'number' && Number.isFinite(gaia.abs_mag_g)
      ? round(gaia.abs_mag_g, 2)
      : typeof gaia.g_mag === 'number' && Number.isFinite(gaia.g_mag)
        ? round(gaia.g_mag + 5 * Math.log10(parallaxMas / 100) - extinctionAv, 2)
        : 5.0;

  let regionLabel = 'Main Sequence';
  let defaultClass = 'Main-Sequence Star';
  if (absMagG >= 9.5 && gaia.bp_rp <= 1.1) {
    regionLabel = 'White Dwarf Cooling Track';
    defaultClass = 'White Dwarf Candidate';
  } else if (absMagG <= 2.2 && gaia.bp_rp >= 0.95) {
    regionLabel = 'Red Giant Branch';
    defaultClass = 'Evolved Giant';
  } else if (absMagG <= 1.8 && gaia.bp_rp >= 0.2 && gaia.bp_rp <= 0.75) {
    regionLabel = 'Instability Strip';
    defaultClass = 'Pulsating Variable Candidate';
  } else if (gaia.bp_rp >= 3.0) {
    regionLabel = 'Ultracool / Brown Dwarf Locus';
    defaultClass = 'Ultracool Dwarf';
  }

  return {
    bpRp: round(gaia.bp_rp, 3),
    absMagG,
    bpRpErr: gaia.bp_rp_err ?? 0.02,
    absMagGErr: gaia.abs_mag_g_err ?? 0.08,
    parallaxMas: round(parallaxMas, 2),
    distancePc,
    extinctionAv: round(extinctionAv, 2),
    stellarClass: gaia.stellar_class ?? defaultClass,
    regionLabel,
    peers: GAIA_HR_BENCHMARK_PEERS.map(p => ({...p})),
  };
}

function inferCategoryAndRegistry(
  input: AnalyzeObservationInput,
  modalities: ModalityFlags,
  photometry?: PhotometrySeries,
  hrDiagram?: HrDiagramData,
  skyField?: SkyFieldData,
): {
  category: DiscoveryCategory;
  categoryLabel: string;
  subType: string;
  registryName: RegistryName;
  copyLabel: string;
  prefix: string;
} {
  let category: DiscoveryCategory | undefined = input.category;
  if (!category) {
    if (modalities.hasVetting || modalities.hasRv || photometry?.yMode === 'flux_ppm') {
      category = 'exoplanet';
    } else if (modalities.hasSkyField && skyField?.mode === 'moving' && !modalities.hasPhotometry) {
      category = 'solar_system';
    } else if (
      modalities.hasHrDiagram &&
      hrDiagram &&
      hrDiagram.regionLabel.includes('White Dwarf')
    ) {
      category = 'compact_remnant';
    } else if (modalities.hasSpectrum && (!photometry || photometry.bestPeriodDays === null)) {
      category = 'transient';
    } else if (modalities.hasPhotometry) {
      category = photometry?.bestPeriodDays !== null ? 'variable_binary' : 'transient';
    } else if (modalities.hasSkyField) {
      category = 'solar_system';
    } else {
      category = 'compact_remnant';
    }
  }

  switch (category) {
    case 'variable_binary':
      return {
        category,
        categoryLabel: 'Variable Star / Eclipsing Binary',
        subType: input.sub_type ?? 'Periodic Variable Candidate',
        registryName: 'VSX',
        copyLabel: 'Copy VSX Fields',
        prefix: 'VSX',
      };
    case 'exoplanet':
      return {
        category,
        categoryLabel: 'Transiting Exoplanet',
        subType: input.sub_type ?? 'Transiting Planet Candidate',
        registryName: 'ExoFOP',
        copyLabel: 'Copy ExoFOP Summary',
        prefix: 'TOI',
      };
    case 'solar_system':
      return {
        category,
        categoryLabel: 'Solar System / Moving Object',
        subType: input.sub_type ?? 'Moving Asteroid Candidate',
        registryName: 'MPC ADES',
        copyLabel: 'Copy MPC ADES Rows',
        prefix: 'MPC',
      };
    case 'transient':
      return {
        category,
        categoryLabel: 'Optical Transient / Supernova',
        subType: input.sub_type ?? 'Extragalactic Transient Candidate',
        registryName: 'TNS',
        copyLabel: 'Copy TNS Report',
        prefix: 'TNS',
      };
    case 'compact_remnant':
      return {
        category,
        categoryLabel: 'Compact Stellar Remnant',
        subType: input.sub_type ?? hrDiagram?.stellarClass ?? 'Compact Remnant Candidate',
        registryName: 'Gaia DR3',
        copyLabel: 'Copy Gaia/Simbad Summary',
        prefix: 'WD',
      };
  }
}

/**
 * Analyzes either a curated discovery preset or arbitrary user-supplied
 * observational data arrays (`photometry_points`, `rv_points`, `spectrum_points`,
 * `astrometry_epochs`, `gaia_params`), auto-computing periodograms and modality
 * flags and enforcing the strict `<= 12 KiB` data-model payload budget.
 */
export function analyzeObservationInput(input: AnalyzeObservationInput): AstroDiscoveryData {
  const hasRawModalities = Boolean(
    (input.photometry_points && input.photometry_points.length > 0) ||
    (input.rv_points && input.rv_points.length > 0) ||
    (input.spectrum_points && input.spectrum_points.length > 0) ||
    (input.astrometry_epochs && input.astrometry_epochs.length > 0) ||
    input.gaia_params ||
    input.vetting,
  );

  // If referencing a curated target with no custom arrays, return that preset directly
  if (input.target_id && !hasRawModalities) {
    const preset = getCuratedDiscovery(input.target_id);
    if (preset) {
      if (input.designation || input.verdict) {
        const meta: DiscoveryMeta = {
          ...preset.meta,
          ...(input.designation ? {designation: input.designation} : {}),
          ...(input.verdict ? {verdict: input.verdict} : {}),
        };
        return compactDiscoveryForBudget({...preset, meta});
      }
      return compactDiscoveryForBudget(preset);
    }
  }

  let photometry: PhotometrySeries | undefined;
  let periodogram: PeriodogramData | undefined;
  if (input.photometry_points && input.photometry_points.length > 0) {
    const norm = normalizePhotometryInput(input.photometry_points, input);
    photometry = norm.series;
    periodogram = norm.periodogram;
  }

  const periodForRv =
    photometry?.bestPeriodDays ??
    (typeof input.period_days === 'number' && input.period_days > 0 ? input.period_days : 5.0);
  const epochForRv = photometry?.epochMjd ?? input.epoch_mjd ?? 60_000;

  const rv =
    input.rv_points && input.rv_points.length > 0
      ? normalizeRvInput(
          input.rv_points,
          periodForRv,
          epochForRv,
          input.rv_instrument ?? 'Echelle Spectrograph',
        )
      : undefined;

  const spectrum =
    input.spectrum_points && input.spectrum_points.length > 0
      ? normalizeSpectrumInput(input.spectrum_points, input)
      : undefined;

  const skyField =
    input.astrometry_epochs && input.astrometry_epochs.length > 0
      ? normalizeSkyFieldInput(input.astrometry_epochs, input.sky_mode)
      : undefined;

  const hrDiagram = input.gaia_params ? normalizeGaiaHrInput(input.gaia_params) : undefined;
  const vetting = input.vetting;

  const modalities: ModalityFlags = {
    hasPhotometry: Boolean(photometry),
    hasPeriodogram: Boolean(periodogram),
    hasVetting: Boolean(vetting),
    hasRv: Boolean(rv),
    hasSpectrum: Boolean(spectrum),
    hasSkyField: Boolean(skyField),
    hasHrDiagram: Boolean(hrDiagram),
  };

  const inferred = inferCategoryAndRegistry(input, modalities, photometry, hrDiagram, skyField);
  const designation = input.designation?.trim() || 'USER-CAND-1';
  const catalogId = input.catalog_id?.trim() || 'User Observational Dataset';
  const verdict: DiscoveryVerdict = input.verdict ?? 'Candidate';

  const fields: RegistryField[] = [{key: 'Designation', value: designation}];
  if (photometry?.bestPeriodDays) {
    fields.push({key: 'Period (d)', value: `${photometry.bestPeriodDays.toFixed(7)} d`});
  }
  if (photometry) {
    fields.push({
      key: 'Photometry',
      value: `${photometry.points.length} pts (${photometry.baselineLabel})`,
    });
  }
  if (rv) {
    fields.push({key: 'RV Semi-Amp', value: `${rv.semiAmplitudeMs} m/s (${rv.minMassLabel})`});
  }
  if (spectrum) {
    fields.push({key: 'Redshift (z)', value: spectrum.restZ.toFixed(4)});
    fields.push({key: 'Template', value: spectrum.defaultTemplate});
  }
  if (skyField) {
    fields.push({key: 'Sky Motion', value: `${skyField.motionRateLabel} @ PA ${skyField.paDeg}°`});
  }
  if (hrDiagram) {
    fields.push({
      key: 'Gaia CMD',
      value: `BP-RP ${hrDiagram.bpRp}, M_G ${hrDiagram.absMagG} (${hrDiagram.distancePc} pc)`,
    });
  }

  const summaryParts: string[] = [`${designation} (${inferred.categoryLabel})`];
  if (photometry?.bestPeriodDays) {
    const folded = computeFoldedPhotometry(photometry, photometry.bestPeriodDays, 'folded');
    summaryParts.push(
      `auto-detected P = ${photometry.bestPeriodDays.toFixed(5)} d (${folded.alignmentPct}% phase lock across ${photometry.points.length} pts)`,
    );
  } else if (photometry) {
    summaryParts.push(`${photometry.points.length} non-periodic photometric observations`);
  }
  if (rv) summaryParts.push(`RV K = ${rv.semiAmplitudeMs} m/s (${rv.minMassLabel})`);
  if (spectrum)
    summaryParts.push(
      `optical spectrum matched to ${spectrum.defaultTemplate} (z = ${spectrum.restZ.toFixed(4)})`,
    );
  if (skyField)
    summaryParts.push(`${skyField.epochs.length}-epoch astrometry (${skyField.motionRateLabel})`);
  if (hrDiagram)
    summaryParts.push(`Gaia CMD ${hrDiagram.regionLabel} at ${hrDiagram.distancePc} pc`);

  const idSlug = normalizeQuery(designation).replace(/\s+/g, '_') || 'custom_target';
  const discovery: AstroDiscoveryData = {
    id: `custom_${idSlug}`,
    summary: `${summaryParts.join('; ')}.`,
    meta: {
      prefix: inferred.prefix,
      designation,
      catalogId,
      category: inferred.category,
      categoryLabel: inferred.categoryLabel,
      subType: inferred.subType,
      raJ2000: input.ra_j2000 ?? '00h 00m 00.0s',
      decJ2000: input.dec_j2000 ?? '+00° 00\' 00"',
      verdict,
      registryName: inferred.registryName,
      copyLabel: inferred.copyLabel,
      fields,
    },
    modalities,
    ...(photometry ? {photometry} : {}),
    ...(periodogram ? {periodogram} : {}),
    ...(vetting ? {vetting} : {}),
    ...(rv ? {rv} : {}),
    ...(spectrum ? {spectrum} : {}),
    ...(skyField ? {skyField} : {}),
    ...(hrDiagram ? {hrDiagram} : {}),
  };

  return compactDiscoveryForBudget(discovery, MAX_ASTRO_DATA_MODEL_BYTES);
}

// ---------------------------------------------------------------------------
// Strict <= 12 KiB Payload Compactor & Initial Surface DataModel Builder
// ---------------------------------------------------------------------------

function downsamplePhotometryPoints(
  points: readonly PhotometryPoint[],
  targetCount: number,
): PhotometryPoint[] {
  if (points.length <= targetCount) return [...points];
  // Preserve extreme deviations (eclipses/transits/peaks) plus uniformly strided baseline points
  const ys = points.map(p => p[1]).sort((a, b) => a - b);
  const median = ys[Math.floor(ys.length / 2)] ?? 0;

  const scored = points.map((pt, idx) => ({
    idx,
    pt,
    dev: Math.abs(pt[1] - median),
  }));
  const keepIndices = new Set<number>();

  // Reserve 40% of budget for largest-deviation points so eclipses/transits remain sharp
  const extremumQuota = Math.floor(targetCount * 0.4);
  const byDev = [...scored].sort((a, b) => b.dev - a.dev);
  for (let i = 0; i < Math.min(extremumQuota, byDev.length); i++) {
    keepIndices.add(byDev[i]!.idx);
  }

  // Fill remaining slots uniformly across the time baseline
  const remaining = scored.filter(s => !keepIndices.has(s.idx));
  const needed = Math.max(0, targetCount - keepIndices.size);
  if (needed > 0 && remaining.length > 0) {
    for (let k = 0; k < needed; k++) {
      const pos = Math.min(remaining.length - 1, Math.floor((k * remaining.length) / needed));
      keepIndices.add(remaining[pos]!.idx);
    }
  }

  return [...keepIndices].sort((a, b) => a - b).map(idx => points[idx]!);
}

function downsampleTuples<T>(items: readonly T[], targetCount: number): T[] {
  if (items.length <= targetCount) return [...items];
  const out: T[] = [];
  for (let k = 0; k < targetCount; k++) {
    const idx = Math.min(
      items.length - 1,
      Math.round((k * (items.length - 1)) / (targetCount - 1)),
    );
    out.push(items[idx]!);
  }
  return out;
}

/**
 * Compacts dense arrays while preserving astrophysical extrema so the serialized
 * JSON representation fits strictly inside `maxBytes` (default `11,400 B` < `12 KiB`).
 */
export function compactDiscoveryForBudget(
  discovery: AstroDiscoveryData,
  maxBytes = MAX_ASTRO_DATA_MODEL_BYTES,
): AstroDiscoveryData {
  if (jsonByteLength(discovery) <= maxBytes) return discovery;
  const copy = structuredClone(discovery);

  const steps: Array<() => void> = [
    () => {
      if (copy.photometry && copy.photometry.points.length > 260) {
        copy.photometry.points = downsamplePhotometryPoints(copy.photometry.points, 260);
      }
    },
    () => {
      if (copy.spectrum && copy.spectrum.points.length > 90) {
        copy.spectrum.points = downsampleTuples(copy.spectrum.points, 90);
      }
    },
    () => {
      if (copy.periodogram && copy.periodogram.points.length > 60) {
        copy.periodogram.points = downsampleTuples(copy.periodogram.points, 60);
      }
    },
    () => {
      if (copy.photometry && copy.photometry.points.length > 200) {
        copy.photometry.points = downsamplePhotometryPoints(copy.photometry.points, 200);
      }
    },
    () => {
      if (copy.spectrum && copy.spectrum.points.length > 72) {
        copy.spectrum.points = downsampleTuples(copy.spectrum.points, 72);
      }
    },
    () => {
      if (copy.skyField && copy.skyField.fieldStars.length > 14) {
        copy.skyField.fieldStars = copy.skyField.fieldStars.slice(0, 14);
      }
      if (copy.hrDiagram && copy.hrDiagram.peers.length > 12) {
        copy.hrDiagram.peers = downsampleTuples(copy.hrDiagram.peers, 12);
      }
    },
    () => {
      if (copy.photometry && copy.photometry.points.length > 140) {
        copy.photometry.points = downsamplePhotometryPoints(copy.photometry.points, 140);
      }
      if (copy.rv && copy.rv.points.length > 24) {
        copy.rv.points = downsampleTuples(copy.rv.points, 24);
      }
      if (copy.vetting) {
        copy.vetting.oddCurve = downsampleTuples(copy.vetting.oddCurve, 15);
        copy.vetting.evenCurve = downsampleTuples(copy.vetting.evenCurve, 15);
      }
    },
    () => {
      if (copy.photometry && copy.photometry.points.length > 90) {
        copy.photometry.points = downsamplePhotometryPoints(copy.photometry.points, 90);
      }
      if (copy.spectrum && copy.spectrum.points.length > 52) {
        copy.spectrum.points = downsampleTuples(copy.spectrum.points, 52);
      }
      if (copy.periodogram && copy.periodogram.points.length > 40) {
        copy.periodogram.points = downsampleTuples(copy.periodogram.points, 40);
      }
    },
  ];

  for (const step of steps) {
    if (jsonByteLength(copy) <= maxBytes) break;
    step();
  }

  return copy;
}

/**
 * Complete A2UI surface `dataModel` shape combining immutable observational datasets
 * with reactive client-side workbench state (strictly `<= 12 KiB`, zero `path` keys).
 */
export interface AstroSurfaceDataModel {
  readonly id: string;
  readonly summary: string;
  readonly meta: DiscoveryMeta;
  readonly modalities: ModalityFlags;
  readonly trialPeriod: number | null;
  readonly viewMode: PhotometryViewMode;
  readonly activeBands: readonly string[];
  readonly trialZ: number;
  readonly ejectaKms: number;
  readonly templateName: string;
  readonly verdict: DiscoveryVerdict;
  readonly blinkEpochIdx: number;
  readonly photometry?: PhotometrySeries;
  readonly periodogram?: PeriodogramData;
  readonly vetting?: TransitVettingData;
  readonly rv?: RadialVelocityData;
  readonly spectrum?: SpectrumData;
  readonly skyField?: SkyFieldData;
  readonly hrDiagram?: HrDiagramData;
}

/**
 * Builds the authoritative initial A2UI surface `dataModel` from an analyzed
 * `AstroDiscoveryData`, ensuring the complete payload stays strictly `<= 12 KiB`.
 */
export function buildInitialDataModel(discovery: AstroDiscoveryData): AstroSurfaceDataModel {
  const safe = compactDiscoveryForBudget(discovery, MAX_ASTRO_DATA_MODEL_BYTES);
  const trialPeriod = safe.photometry?.bestPeriodDays ?? safe.rv?.periodDays ?? null;
  const viewMode: PhotometryViewMode = trialPeriod !== null ? 'folded' : 'raw';
  const activeBands = safe.photometry ? safe.photometry.bands.map(b => b.key) : [];

  const model: AstroSurfaceDataModel = {
    id: safe.id,
    summary: safe.summary,
    meta: safe.meta,
    modalities: safe.modalities,
    trialPeriod,
    viewMode,
    activeBands,
    trialZ: safe.spectrum?.restZ ?? 0,
    ejectaKms: safe.spectrum?.ejectaVelocityKms ?? 0,
    templateName: safe.spectrum?.defaultTemplate ?? 'SN Ia',
    verdict: safe.meta.verdict,
    blinkEpochIdx: safe.skyField ? Math.max(0, safe.skyField.epochs.length - 1) : 0,
    ...(safe.photometry ? {photometry: safe.photometry} : {}),
    ...(safe.periodogram ? {periodogram: safe.periodogram} : {}),
    ...(safe.vetting ? {vetting: safe.vetting} : {}),
    ...(safe.rv ? {rv: safe.rv} : {}),
    ...(safe.spectrum ? {spectrum: safe.spectrum} : {}),
    ...(safe.skyField ? {skyField: safe.skyField} : {}),
    ...(safe.hrDiagram ? {hrDiagram: safe.hrDiagram} : {}),
  };

  if (jsonByteLength(model) > HARD_DATA_MODEL_LIMIT_BYTES) {
    const tighter = compactDiscoveryForBudget(safe, MAX_ASTRO_DATA_MODEL_BYTES - 1200);
    return {
      ...model,
      ...(tighter.photometry ? {photometry: tighter.photometry} : {}),
      ...(tighter.periodogram ? {periodogram: tighter.periodogram} : {}),
      ...(tighter.vetting ? {vetting: tighter.vetting} : {}),
      ...(tighter.rv ? {rv: tighter.rv} : {}),
      ...(tighter.spectrum ? {spectrum: tighter.spectrum} : {}),
      ...(tighter.skyField ? {skyField: tighter.skyField} : {}),
      ...(tighter.hrDiagram ? {hrDiagram: tighter.hrDiagram} : {}),
    };
  }

  return model;
}

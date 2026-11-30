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
 * Five physically realistic, deterministic-seed curated astronomical discovery
 * datasets spanning all 5 discovery classes:
 *  1. `emont_v1`     — Eccentric detached eclipsing binary (ZTF g/r/i + PDM + Gaia HR + VSX)
 *  2. `toi_6412_b`   — Transiting hot-Saturn exoplanet (TESS + BLS + Vetting + HARPS RV + HR + ExoFOP)
 *  3. `neo_2026_ux4` — Fast-moving near-Earth asteroid (5-epoch Sky Blinker + MPC ADES)
 *  4. `sn_2026abx`   — Type Ia supernova (65-day ZTF LC + Diff Image + Optical Spectrum + TNS)
 *  5. `wd_j1914`     — High-proper-motion DA white dwarf (Gaia HR + 10-yr PM Blinker + Balmer Spectrum)
 */

import {
  DEFAULT_SPECTRUM_TEMPLATES,
  keplerianRvMs,
  positiveMod,
  SPEED_OF_LIGHT_KMS,
  type AstroDiscoveryData,
  type HrPeer,
  type PeriodogramData,
  type PhotometryPoint,
  type RadialVelocityPoint,
  type SkyEpoch,
  type SpectrumLine,
  type SpectrumTemplateName,
} from '../catalog/model.js';

/** Curated discovery dataset identifiers. */
export type CuratedDiscoveryId =
  | 'emont_v1'
  | 'toi_6412_b'
  | 'neo_2026_ux4'
  | 'sn_2026abx'
  | 'wd_j1914';

// ---------------------------------------------------------------------------
// Deterministic PRNG & Math Helpers
// ---------------------------------------------------------------------------

function createRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gaussian(rng: () => number, sigma: number): number {
  const u1 = Math.max(1e-7, rng());
  const u2 = rng();
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2) * sigma;
}

function round(val: number, decimals: number): number {
  const f = 10 ** decimals;
  return Math.round(val * f) / f;
}

function phaseDistance(phase: number, center: number): number {
  const diff = Math.abs(phase - center);
  return Math.min(diff, 1 - diff);
}

function cloneTemplates(): Record<SpectrumTemplateName, SpectrumLine[]> {
  return {
    'SN Ia': DEFAULT_SPECTRUM_TEMPLATES['SN Ia'].map(l => ({...l})),
    'SN II': DEFAULT_SPECTRUM_TEMPLATES['SN II'].map(l => ({...l})),
    'WD DA': DEFAULT_SPECTRUM_TEMPLATES['WD DA'].map(l => ({...l})),
    'Brown Dwarf T': DEFAULT_SPECTRUM_TEMPLATES['Brown Dwarf T'].map(l => ({...l})),
    QSO: DEFAULT_SPECTRUM_TEMPLATES.QSO.map(l => ({...l})),
  };
}

/** Shared compact Gaia DR3 HR / Color-Magnitude Diagram benchmark population (18 peers). */
export const GAIA_HR_BENCHMARK_PEERS: readonly HrPeer[] = [
  // Main sequence locus
  {label: 'A0V', bpRp: 0.02, absMagG: 0.85, group: 'ms'},
  {label: 'F0V', bpRp: 0.38, absMagG: 2.75, group: 'ms'},
  {label: 'F8V', bpRp: 0.65, absMagG: 4.05, group: 'ms'},
  {label: 'G2V (Sun)', bpRp: 0.82, absMagG: 4.83, group: 'ms'},
  {label: 'K0V', bpRp: 1.04, absMagG: 5.85, group: 'ms'},
  {label: 'K5V', bpRp: 1.48, absMagG: 7.35, group: 'ms'},
  {label: 'M1V', bpRp: 2.05, absMagG: 9.25, group: 'ms'},
  {label: 'M4V', bpRp: 2.78, absMagG: 11.45, group: 'ms'},
  // Red giant branch & red clump
  {label: 'G8III', bpRp: 1.18, absMagG: 0.75, group: 'giant'},
  {label: 'K2III', bpRp: 1.44, absMagG: 0.15, group: 'giant'},
  {label: 'M0III', bpRp: 1.92, absMagG: -0.55, group: 'giant'},
  // Instability strip (RR Lyrae)
  {label: 'RR Lyr', bpRp: 0.46, absMagG: 0.62, group: 'rrlyr'},
  {label: 'RRc', bpRp: 0.34, absMagG: 0.72, group: 'rrlyr'},
  // White dwarf cooling sequence
  {label: 'Hot DA', bpRp: -0.26, absMagG: 10.65, group: 'wd'},
  {label: 'Mid DA', bpRp: 0.08, absMagG: 12.45, group: 'wd'},
  {label: 'Cool DC', bpRp: 0.56, absMagG: 14.35, group: 'wd'},
  // Ultracool / brown dwarf tail
  {label: 'M8V', bpRp: 3.45, absMagG: 14.1, group: 'bd'},
  {label: 'L2', bpRp: 3.95, absMagG: 16.2, group: 'bd'},
];

// ---------------------------------------------------------------------------
// 1. EMONT V1 — Eccentric Detached Eclipsing Binary (ZTF 7.5-Yr Photometry)
// ---------------------------------------------------------------------------

function buildEmontV1(): AstroDiscoveryData {
  const rng = createRng(20260101);
  const period = 11.1790985;
  const mjdOrigin = 58200.0;
  const epochMjd = 58204.3125;
  const epochOffset = epochMjd - mjdOrigin;
  const baselineDays = 2737; // 7.5 years
  const secondaryPhase = 0.4325;

  const bandOffsets = [0.04, 0.0, -0.04]; // g slightly fainter, r nominal, i slightly brighter
  const bandSigmas = [0.019, 0.015, 0.017];
  const primaryHalfWidth = 0.0235;
  const secondaryHalfWidth = 0.0215;

  const evaluateMag = (phase: number, bandIdx: number): number => {
    const base = 16.25 + (bandOffsets[bandIdx] ?? 0);
    // Tiny ellipsoidal variation out of eclipse
    const ellip = 0.006 * (1 - Math.cos(4 * Math.PI * phase));
    let eclipseDip = 0;

    const d1 = phaseDistance(phase, 0.0);
    if (d1 < primaryHalfWidth) {
      const u = d1 / primaryHalfWidth;
      eclipseDip = 0.71 * Math.pow(1 - u * u, 1.35);
    }

    const d2 = phaseDistance(phase, secondaryPhase);
    if (d2 < secondaryHalfWidth) {
      const u = d2 / secondaryHalfWidth;
      eclipseDip = Math.max(eclipseDip, 0.64 * Math.pow(1 - u * u, 1.35));
    }

    return base + ellip + eclipseDip + gaussian(rng, bandSigmas[bandIdx] ?? 0.016);
  };

  const pickBand = (): number => {
    const r = rng();
    if (r < 0.39) return 0; // ZTF g
    if (r < 0.84) return 1; // ZTF r
    return 2; // ZTF i
  };

  const points: PhotometryPoint[] = [];

  // 166 baseline points across 7.5 years (with seasonal observability gaps)
  for (let i = 0; i < 166; i++) {
    const year = Math.floor(rng() * 7.5);
    const dayInSeason = 35 + rng() * 285;
    const dt = Math.min(baselineDays, year * 365.25 + dayInSeason);
    const phase = positiveMod((dt - epochOffset) / period, 1);
    const bandIdx = pickBand();
    const mag = evaluateMag(phase, bandIdx);
    points.push([round(dt, 3), round(mag, 3), bandIdx, 0]);
  }

  // 48 primary eclipse points distributed across the full 7.5-year baseline (cycles 0..244)
  for (let i = 0; i < 48; i++) {
    const cycle = Math.floor((i / 48) * 244 + rng() * 4);
    const targetPhase = (rng() - 0.5) * 2 * (primaryHalfWidth * 1.18);
    const dt = epochOffset + (cycle + targetPhase) * period;
    if (dt < 0 || dt > baselineDays) continue;
    const phase = positiveMod((dt - epochOffset) / period, 1);
    const bandIdx = pickBand();
    const mag = evaluateMag(phase, bandIdx);
    points.push([round(dt, 3), round(mag, 3), bandIdx, 0]);
  }

  // 44 eccentric secondary eclipse points distributed across the full 7.5-year baseline
  for (let i = 0; i < 44; i++) {
    const cycle = Math.floor((i / 44) * 244 + rng() * 4);
    const targetPhase = secondaryPhase + (rng() - 0.5) * 2 * (secondaryHalfWidth * 1.18);
    const dt = epochOffset + (cycle + targetPhase) * period;
    if (dt < 0 || dt > baselineDays) continue;
    const phase = positiveMod((dt - epochOffset) / period, 1);
    const bandIdx = pickBand();
    const mag = evaluateMag(phase, bandIdx);
    points.push([round(dt, 3), round(mag, 3), bandIdx, 0]);
  }

  points.sort((a, b) => a[0] - b[0]);

  // Compute genuine PDM-style (1 - Lafler-Kinman theta) power curve around key periods & harmonics
  const gridPeriods: number[] = [];
  for (let i = 0; i < 44; i++) {
    const p = 2.0 + (i / 43) * 23.0;
    gridPeriods.push(p);
  }
  // Inject sharp resolution around P/2, P, 2P, and 1-day alias
  const peakCenters = [period / 2, period, period * 2, 1 / (1 / period + 1 / 365.25)];
  for (const center of peakCenters) {
    for (const delta of [-0.08, -0.02, 0, 0.02, 0.08]) {
      const p = center + delta;
      if (p >= 2.0 && p <= 25.0) gridPeriods.push(p);
    }
  }
  const uniquePeriods = [...new Set(gridPeriods.map(p => round(p, 4)))].sort((a, b) => a - b);

  // Score each grid period using actual Lafler-Kinman dispersion on the r+g points
  const rPts = points.filter(p => p[2] === 1);
  const meanR = rPts.reduce((acc, p) => acc + p[1], 0) / Math.max(1, rPts.length);
  const varR = rPts.reduce((acc, p) => acc + (p[1] - meanR) ** 2, 0) / Math.max(1, rPts.length);

  const rawPeriodogram: Array<[number, number]> = uniquePeriods.map(p => {
    const sorted = rPts
      .map(pt => ({phi: positiveMod((pt[0] - epochOffset) / p, 1), y: pt[1]}))
      .sort((a, b) => a.phi - b.phi);
    let sqDiff = 0;
    for (let i = 0; i < sorted.length; i++) {
      const curr = sorted[i]!.y;
      const next = sorted[(i + 1) % sorted.length]!.y;
      sqDiff += (next - curr) ** 2;
    }
    const lkVar = sqDiff / Math.max(1, 2 * sorted.length);
    const power = Math.max(0.02, Math.min(0.99, 1 - lkVar / Math.max(1e-9, varR)));
    return [p, round(power, 3)];
  });

  const periodogram: PeriodogramData = {
    method: 'PDM',
    powerLabel: '1 − Θ (PDM)',
    bestPeriodDays: period,
    fapLabel: 'FAP < 1e-12',
    points: rawPeriodogram.slice(0, 65),
    markers: [
      {label: 'P/2', periodDays: round(period / 2, 5), kind: 'harmonic'},
      {label: 'Best P', periodDays: period, kind: 'best'},
      {label: '2P', periodDays: round(period * 2, 4), kind: 'harmonic'},
    ],
  };

  return {
    id: 'emont_v1',
    summary:
      'EMONT V1 (Gaia DR3 1977044403522784512) is a detached eccentric eclipsing binary (EA) discovered in 7.5-year ZTF g/r/i photometry with P = 11.1790985 d, deep primary eclipses (16.96 mag), and an off-center secondary eclipse at phase 0.4325 (16.89 mag, |e cos ω| = 0.106).',
    meta: {
      prefix: 'EMONT',
      designation: 'EMONT V1',
      catalogId: 'Gaia DR3 1977044403522784512',
      category: 'variable_binary',
      categoryLabel: 'Variable Star / Eclipsing Binary',
      subType: 'EA (Eccentric Detached)',
      raJ2000: '21h 46m 18.42s',
      decJ2000: '+48° 12\' 34.8"',
      verdict: 'Confirmed',
      registryName: 'VSX',
      copyLabel: 'Copy VSX Fields',
      fields: [
        {key: 'Designation', value: 'EMONT V1'},
        {key: 'Gaia DR3 ID', value: '1977044403522784512'},
        {key: 'Var. Type', value: 'EA (Eccentric Detached)'},
        {key: 'Period (d)', value: '11.1790985 d'},
        {key: 'Epoch (MJD)', value: '58204.3125'},
        {key: 'Range (ZTF r)', value: '16.25 – 16.96 mag (Sec 16.89)'},
        {key: 'Secondary Phase', value: '0.4325 (e cos ω = -0.106)'},
        {key: 'Observations', value: `${points.length} ZTF g/r/i pts (7.5 yr)`},
      ],
    },
    modalities: {
      hasPhotometry: true,
      hasPeriodogram: true,
      hasVetting: false,
      hasRv: false,
      hasSpectrum: false,
      hasSkyField: false,
      hasHrDiagram: true,
    },
    photometry: {
      mjdOrigin,
      baselineLabel: '7.5-Yr Raw',
      yMode: 'mag',
      yLabel: 'Apparent Mag (ZTF)',
      yMin: 16.05,
      yMax: 17.15,
      bands: [
        {key: 'g', label: 'ZTF g', color: '#22c55e'},
        {key: 'r', label: 'ZTF r', color: '#ef4444'},
        {key: 'i', label: 'ZTF i', color: '#f59e0b'},
      ],
      points,
      bestPeriodDays: period,
      epochMjd,
      secondaryPhase,
      periodRange: [11.174, 11.184],
      phaseHint: 'Primary @ 0.00 & 1.00 | Eccentric Secondary @ 0.4325 & 1.4325',
    },
    periodogram,
    hrDiagram: {
      bpRp: 0.88,
      absMagG: 4.65,
      bpRpErr: 0.018,
      absMagGErr: 0.07,
      parallaxMas: 1.42,
      distancePc: 704,
      extinctionAv: 0.24,
      stellarClass: 'G6V + K0V Detached Pair',
      regionLabel: 'Main Sequence (Binary Sequence)',
      peers: GAIA_HR_BENCHMARK_PEERS.map(p => ({...p})),
    },
  };
}

// ---------------------------------------------------------------------------
// 2. TOI-6412 b — Transiting Warm Sub-Jupiter Exoplanet (TESS + HARPS RV)
// ---------------------------------------------------------------------------

function uShapedTransitPpm(dtHours: number, depthPpm: number): number {
  const halfDur = 1.71; // total duration 3.42 h
  const halfFlat = 1.3; // ingress/egress 0.41 h -> ingressRatio 0.12
  const ad = Math.abs(dtHours);
  if (ad >= halfDur) return 0;
  if (ad <= halfFlat) {
    // Mild limb darkening across flat bottom
    const mu = Math.sqrt(Math.max(0, 1 - 0.35 * (ad / halfFlat) ** 2));
    return -depthPpm * (0.94 + 0.06 * mu);
  }
  const u = (ad - halfFlat) / (halfDur - halfFlat);
  const smooth = 0.5 * (1 + Math.cos(Math.PI * u));
  return -depthPpm * 0.94 * smooth;
}

function buildToi6412b(): AstroDiscoveryData {
  const rng = createRng(20260202);
  const period = 4.82641;
  const mjdOrigin = 60340.0;
  const epochMjd = 60341.92;
  const epochOffset = epochMjd - mjdOrigin;
  const sectorDays = 27.4;

  const points: PhotometryPoint[] = [];

  // 110 out-of-transit baseline points across the 27.4-day TESS sector
  for (let i = 0; i < 110; i++) {
    const dt = (i / 109) * sectorDays;
    const cycles = (dt - epochOffset) / period;
    const cycleIdx = Math.round(cycles);
    const dtHours = (cycles - cycleIdx) * period * 24;
    const flag = positiveMod(cycleIdx, 2) === 0 ? 0 : 1; // 0=even, 1=odd
    const depth = flag === 1 ? 2860 : 2840;
    const flux = uShapedTransitPpm(dtHours, depth) + gaussian(rng, 215);
    points.push([round(dt, 3), Math.round(flux), 0, flag]);
  }

  // 110 dense in-transit and shoulder points across 5 transits (cycles 0..4)
  for (let cycle = 0; cycle < 5; cycle++) {
    const flag = cycle % 2 === 0 ? 0 : 1;
    const depth = flag === 1 ? 2860 : 2840;
    for (let k = 0; k < 22; k++) {
      const dtHours = -3.1 + (k / 21) * 6.2 + gaussian(rng, 0.06);
      const dt = epochOffset + cycle * period + dtHours / 24;
      if (dt < 0 || dt > sectorDays) continue;
      const flux = uShapedTransitPpm(dtHours, depth) + gaussian(rng, 190);
      points.push([round(dt, 3), Math.round(flux), 0, flag]);
    }
  }

  points.sort((a, b) => a[0] - b[0]);

  // BLS Periodogram (65 points)
  const blsPoints: Array<[number, number]> = [];
  for (let i = 0; i < 65; i++) {
    const p = 1.5 + (i / 64) * 9.5;
    let sde = 1.8 + rng() * 1.4;
    const dBest = Math.abs(p - period);
    const dHalf = Math.abs(p - period / 2);
    const dDouble = Math.abs(p - period * 2);
    if (dBest < 0.35) sde = Math.max(sde, 24.8 * Math.exp(-((dBest / 0.09) ** 2)));
    if (dHalf < 0.25) sde = Math.max(sde, 9.4 * Math.exp(-((dHalf / 0.08) ** 2)));
    if (dDouble < 0.4) sde = Math.max(sde, 15.2 * Math.exp(-((dDouble / 0.14) ** 2)));
    blsPoints.push([round(p, 4), round(sde, 2)]);
  }
  // Ensure exact peak sample is present
  const closestIdx = blsPoints.reduce(
    (bestIdx, pt, idx) =>
      Math.abs(pt[0] - period) < Math.abs(blsPoints[bestIdx]![0] - period) ? idx : bestIdx,
    0,
  );
  blsPoints[closestIdx] = [round(period, 4), 24.8];

  // Binned Odd & Even Transit Curves (23 pts each from -3.0 h to +3.0 h)
  const oddCurve: Array<[number, number]> = [];
  const evenCurve: Array<[number, number]> = [];
  for (let i = 0; i < 23; i++) {
    const h = round(-3.0 + (i / 22) * 6.0, 2);
    oddCurve.push([h, Math.round(uShapedTransitPpm(h, 2860) + gaussian(rng, 52))]);
    evenCurve.push([h, Math.round(uShapedTransitPpm(h, 2840) + gaussian(rng, 52))]);
  }

  // 22 HARPS Radial Velocity observations quadrature-locked to transit epoch
  const semiAmplitudeMs = 74.5;
  const eccentricity = 0.04;
  const omegaDeg = 90;
  const rvPoints: RadialVelocityPoint[] = [];
  for (let i = 0; i < 22; i++) {
    const cycle = Math.floor(i * 0.65);
    const targetPhase = positiveMod(i / 22 + 0.03 + gaussian(rng, 0.012), 1);
    const dtDays = round((cycle + targetPhase) * period, 3);
    const phase = positiveMod(dtDays / period, 1);
    const errMs = round(2.5 + rng() * 1.9, 1);
    const obsMs = round(
      keplerianRvMs(phase, semiAmplitudeMs, eccentricity, omegaDeg) + gaussian(rng, 3.2),
      1,
    );
    rvPoints.push([dtDays, obsMs, errMs]);
  }
  rvPoints.sort((a, b) => a[0] - b[0]);

  return {
    id: 'toi_6412_b',
    summary:
      'TOI-6412 b (TIC 307210830) is a confirmed warm sub-Jupiter transiting a bright G2V star every 4.82641 d with a flat-bottomed 2850 ppm U-shaped TESS transit (odd/even Δ = 0.28σ, centroid shift 0.11" = 0.6σ) confirmed by 22 HARPS RV measurements (K = 74.5 m/s, M sin i = 0.68 M_Jup).',
    meta: {
      prefix: 'TOI',
      designation: 'TOI-6412 b',
      catalogId: 'TIC 307210830',
      category: 'exoplanet',
      categoryLabel: 'Transiting Exoplanet',
      subType: 'Warm Sub-Jupiter (0.68 M_Jup)',
      raJ2000: '07h 18m 44.15s',
      decJ2000: '-24° 36\' 19.2"',
      verdict: 'Confirmed',
      registryName: 'ExoFOP',
      copyLabel: 'Copy ExoFOP Summary',
      fields: [
        {key: 'Target', value: 'TOI-6412 b (TIC 307210830)'},
        {key: 'Orbital Period', value: '4.8264100 d'},
        {key: 'Transit Epoch (MJD)', value: '60341.9200'},
        {key: 'Depth / Shape', value: '2850 ppm (U-shaped, 3.42 h)'},
        {key: 'Odd/Even Δ', value: '0.28σ (2860 vs 2840 ppm)'},
        {key: 'Centroid Shift', value: '0.11" (0.6σ, clear of 1.9" star)'},
        {key: 'HARPS RV Mass', value: '0.68 M_Jup (K = 74.5 m/s, e = 0.04)'},
        {key: 'Host Star', value: 'G2V (154 pc, BP-RP = 0.81)'},
      ],
    },
    modalities: {
      hasPhotometry: true,
      hasPeriodogram: true,
      hasVetting: true,
      hasRv: true,
      hasSpectrum: false,
      hasSkyField: false,
      hasHrDiagram: true,
    },
    photometry: {
      mjdOrigin,
      baselineLabel: '27-Day TESS',
      yMode: 'flux_ppm',
      yLabel: 'Relative Flux (ppm)',
      yMin: -3600,
      yMax: 800,
      bands: [{key: 'TESS', label: 'TESS', color: '#38bdf8'}],
      points,
      bestPeriodDays: period,
      epochMjd,
      secondaryPhase: null,
      periodRange: [4.805, 4.848],
      phaseHint: 'U-shaped Transit @ 0.00 | 2850 ppm | Odd/Even Δ = 0.28σ',
    },
    periodogram: {
      method: 'BLS',
      powerLabel: 'BLS SDE',
      bestPeriodDays: period,
      fapLabel: 'SDE 24.8 (FAP < 1e-14)',
      points: blsPoints,
      markers: [
        {label: 'P/2', periodDays: round(period / 2, 4), kind: 'harmonic'},
        {label: 'Best P', periodDays: period, kind: 'best'},
        {label: '2P', periodDays: round(period * 2, 4), kind: 'harmonic'},
      ],
    },
    vetting: {
      oddDepthPpm: 2860,
      evenDepthPpm: 2840,
      depthDeltaSigma: 0.28,
      shapeScore: 'U-shaped (Planetary)',
      durationHours: 3.42,
      ingressRatio: 0.12,
      oddCurve,
      evenCurve,
      centroidOffsetArcsec: {dx: 0.08, dy: -0.07, err: 0.18, sigma: 0.6},
      apertureArcsec: 21.0,
      neighbors: [
        {label: 'Gaia BG-1', dx: 1.7, dy: -0.85, deltaMag: 4.6},
        {label: 'TIC 307210834', dx: -6.8, dy: 3.1, deltaMag: 3.1},
        {label: 'TIC 307210819', dx: 9.2, dy: 10.8, deltaMag: 2.4},
      ],
      checks: [
        {name: 'Odd / Even Depth', status: 'pass', detail: '2860 vs 2840 ppm (Δ = 0.28σ)'},
        {name: 'Transit Geometry', status: 'pass', detail: 'U-shaped flat bottom (τ/T = 0.12)'},
        {name: 'Centroid Offset', status: 'pass', detail: '0.11" (0.6σ) — on target TIC star'},
        {name: 'Secondary Eclipse', status: 'pass', detail: '< 95 ppm upper limit @ phase 0.5'},
      ],
    },
    rv: {
      instrument: 'HARPS (3.6m La Silla)',
      gammaKms: 18.42,
      semiAmplitudeMs: semiAmplitudeMs,
      eccentricity,
      omegaDeg,
      periodDays: period,
      epochMjd,
      minMassLabel: '0.68 M_Jup',
      rmsMs: 3.6,
      points: rvPoints,
    },
    hrDiagram: {
      bpRp: 0.81,
      absMagG: 4.78,
      bpRpErr: 0.012,
      absMagGErr: 0.04,
      parallaxMas: 6.48,
      distancePc: 154,
      extinctionAv: 0.06,
      stellarClass: 'G2V Solar-Type Host',
      regionLabel: 'Main Sequence (Quiet Dwarf)',
      peers: GAIA_HR_BENCHMARK_PEERS.map(p => ({...p})),
    },
  };
}

// ---------------------------------------------------------------------------
// 3. 2026 UX4 — Fast-Moving Near-Earth Asteroid (Multi-Epoch Sky Blinker ONLY)
// ---------------------------------------------------------------------------

function buildNeo2026Ux4(): AstroDiscoveryData {
  const rng = createRng(20260303);
  const paDeg = 68.4;
  const paRad = (paDeg * Math.PI) / 180;
  const rateArcsecPerMin = 42.6 / 60; // 0.71 "/min
  const mjdStart = 61342.215;

  const minuteOffsets = [0, 19, 39, 58, 78];
  const epochs: SkyEpoch[] = minuteOffsets.map((mins, idx) => {
    const along = (mins - 39) * rateArcsecPerMin;
    const dxNoise = gaussian(rng, 0.08);
    const dyNoise = gaussian(rng, 0.08);
    const oMinusC = round(Math.min(0.18, Math.max(0.05, Math.hypot(dxNoise, dyNoise))), 2);
    return {
      label: `E${idx + 1} (+${mins}m)`,
      mjd: round(mjdStart + mins / 1440, 5),
      x: round(along * Math.sin(paRad) + dxNoise, 2),
      y: round(along * Math.cos(paRad) + dyNoise, 2),
      mag: round(18.68 + gaussian(rng, 0.06), 2),
      snr: round(21.4 + gaussian(rng, 1.8), 1),
      oMinusCArcsec: oMinusC,
    };
  });

  const fieldStars: Array<[number, number, number]> = [];
  for (let i = 0; i < 24; i++) {
    const x = round((rng() - 0.5) * 108, 1);
    const y = round((rng() - 0.5) * 108, 1);
    const mag = round(15.2 + rng() * 4.6, 1);
    fieldStars.push([x, y, mag]);
  }

  return {
    id: 'neo_2026_ux4',
    summary:
      '2026 UX4 (ZTF26-NEA4) is a fast-moving Near-Earth Asteroid tracked across 5 survey epochs over 78 minutes with linear sky motion of 42.6 "/hr at PA 68.4° and astrometric O-C residuals <= 0.18" (RMS 0.11"), ready for MPC ADES submission.',
    meta: {
      prefix: 'MPC',
      designation: '2026 UX4',
      catalogId: 'ZTF26-NEA4',
      category: 'solar_system',
      categoryLabel: 'Solar System / Near-Earth Asteroid',
      subType: 'Apollo NEO (H ≈ 22.8)',
      raJ2000: '02h 41m 09.84s',
      decJ2000: '+14° 52\' 11.6"',
      verdict: 'Confirmed',
      registryName: 'MPC ADES',
      copyLabel: 'Copy MPC ADES Rows',
      fields: [
        {key: 'Designation', value: '2026 UX4 (ZTF26-NEA4)'},
        {key: 'Obs. Code', value: 'I41 (ZTF Palomar 1.2m)'},
        {key: 'Arc Length', value: '78 min (5 detections)'},
        {key: 'Motion Rate', value: '42.6 "/hr @ PA 68.4°'},
        {key: 'Astrometric RMS', value: '0.11" (max O-C 0.18")'},
        {key: 'Mean Magnitude', value: '18.7 r-mag (SNR ~21)'},
        {key: 'Digest2 NEO Score', value: '96% (NEO Confirmation Page)'},
      ],
    },
    modalities: {
      hasPhotometry: false,
      hasPeriodogram: false,
      hasVetting: false,
      hasRv: false,
      hasSpectrum: false,
      hasSkyField: true,
      hasHrDiagram: false,
    },
    skyField: {
      mode: 'moving',
      fovArcsec: 120,
      raDeg: 40.291,
      decDeg: 14.8699,
      motionRateLabel: '42.6 "/hr',
      paDeg,
      rmsArcsec: 0.11,
      fieldStars,
      epochs,
    },
  };
}

// ---------------------------------------------------------------------------
// 4. SN 2026abx — Type Ia Supernova (65-Day LC + Diff Image + Optical Spectrum)
// ---------------------------------------------------------------------------

function snIaMag(daysFromPeak: number, bandIdx: number): number {
  if (daysFromPeak < -17.5) return 20.6;
  if (daysFromPeak < 0) {
    // Expanding fireball rise ~ (t - t_exp)^2
    const frac = Math.max(0.06, (daysFromPeak + 18) / 18);
    const rise = -2.5 * Math.log10(frac * frac);
    const peakMag = bandIdx === 0 ? 17.1 : bandIdx === 1 ? 17.15 : 17.45;
    return Math.min(20.6, peakMag + rise);
  }
  if (bandIdx === 0) {
    // ZTF g: Phillips Δm15 ≈ 1.08, then radioactive Co-56 tail
    const fast = Math.min(2.2, 0.072 * daysFromPeak + 0.0005 * daysFromPeak * daysFromPeak);
    const tail = daysFromPeak > 28 ? (daysFromPeak - 28) * 0.028 : 0;
    return 17.1 + Math.min(2.85, fast + tail);
  }
  if (bandIdx === 1) {
    // ZTF r: slower decline + gentle shoulder around +22 d
    const base = 17.15 + 0.056 * daysFromPeak;
    const shoulder = -0.24 * Math.exp(-(((daysFromPeak - 22) / 7.5) ** 2));
    return base + shoulder;
  }
  // ZTF i: iconic near-IR secondary maximum shoulder around +27 d post-peak
  const base = 17.45 + 0.052 * daysFromPeak;
  const secondMax = -0.58 * Math.exp(-(((daysFromPeak - 27) / 7.0) ** 2));
  return base + secondMax;
}

function buildSn2026abx(): AstroDiscoveryData {
  const rng = createRng(20260404);
  const mjdOrigin = 61280.0;
  const peakDay = 26.2;
  const epochMjd = mjdOrigin + peakDay;

  const points: PhotometryPoint[] = [];

  // 8 pre-explosion upper limits (days 0..7.5, flag = 2)
  for (let i = 0; i < 8; i++) {
    const dt = round(0.5 + i * 0.95 + rng() * 0.2, 2);
    const bandIdx = i % 2; // g, r
    const limitMag = round(20.45 + rng() * 0.45, 2);
    points.push([dt, limitMag, bandIdx, 2]);
  }

  // 84 multi-band detections from day 9 to day 65
  for (let day = 9.0; day <= 65.0; day += 1.95) {
    const daysFromPeak = day - peakDay;
    for (let bandIdx = 0; bandIdx < 3; bandIdx++) {
      if (bandIdx === 2 && day < 14) continue; // i-band follow-up starts near peak
      const dt = round(day + (rng() - 0.5) * 0.35, 2);
      const mag = round(snIaMag(daysFromPeak, bandIdx) + gaussian(rng, 0.045), 3);
      points.push([dt, mag, bandIdx, 0]);
    }
  }
  points.sort((a, b) => a[0] - b[0]);

  // Optical classification spectrum (95 points, 3800–8800 Å)
  const restZ = 0.0342;
  const ejectaVelocityKms = 11200;
  const shiftFactor = (1 + restZ) * (1 - ejectaVelocityKms / SPEED_OF_LIGHT_KMS);
  const snLines = DEFAULT_SPECTRUM_TEMPLATES['SN Ia'];

  const specDepths: Record<string, {depth: number; width: number}> = {
    'Ca II H&K': {depth: 0.48, width: 115},
    'Fe II 4924': {depth: 0.34, width: 130},
    'S II W-blue': {depth: 0.32, width: 75},
    'S II W-red': {depth: 0.36, width: 80},
    'Si II 6355': {depth: 0.62, width: 120},
    'Ca II IR': {depth: 0.45, width: 155},
  };

  const spectrumPoints: Array<[number, number]> = [];
  for (let i = 0; i < 95; i++) {
    const w = round(3800 + (i / 94) * 5000, 1);
    // Warm SN Ia pseudo-continuum peaking near ~4700 Å
    const normW = (w - 3600) / 5200;
    let flux = 0.55 + 0.52 * Math.exp(-(((normW - 0.22) / 0.45) ** 2)) - 0.14 * normW;
    for (const line of snLines) {
      const obsA = line.restA * shiftFactor;
      const spec = specDepths[line.name] ?? {depth: 0.3, width: 100};
      const dip = spec.depth * Math.exp(-(((w - obsA) / spec.width) ** 2));
      // Subtle P-Cygni redward emission shoulder
      const pCygni =
        0.09 * Math.exp(-(((w - (obsA + spec.width * 1.45)) / (spec.width * 0.9)) ** 2));
      flux = flux * (1 - dip) + pCygni;
    }
    flux = Math.max(0.08, flux + gaussian(rng, 0.014));
    spectrumPoints.push([w, round(flux, 3)]);
  }

  // Host galaxy difference-image field (6.4" NE of NGC 5412 nucleus)
  const fieldStars: Array<[number, number, number]> = [];
  for (let i = 0; i < 18; i++) {
    const x = round((rng() - 0.5) * 44, 1);
    const y = round((rng() - 0.5) * 44, 1);
    if (Math.hypot(x, y) < 3.5) continue;
    fieldStars.push([x, y, round(16.0 + rng() * 4.0, 1)]);
  }

  return {
    id: 'sn_2026abx',
    summary:
      'SN 2026abx (ZTF26aavrnk) is a normal Type Ia supernova offset 6.4" NE of NGC 5412 (z = 0.0342), peaking at 17.1 mag (Δm15(B) = 1.08) with a classic i-band secondary shoulder and prominent blueshifted Si II λ6355 absorption (v_ej = 11,200 km/s) in its Palomar DBSP spectrum.',
    meta: {
      prefix: 'TNS',
      designation: 'SN 2026abx',
      catalogId: 'ZTF26aavrnk',
      category: 'transient',
      categoryLabel: 'Extragalactic Supernova',
      subType: 'Type Ia (Normal, Δm15 = 1.08)',
      raJ2000: '14h 01m 22.71s',
      decJ2000: '+54° 19\' 48.3"',
      verdict: 'Confirmed',
      registryName: 'TNS',
      copyLabel: 'Copy TNS Report',
      fields: [
        {key: 'IAU Name', value: 'SN 2026abx (ZTF26aavrnk)'},
        {key: 'Type', value: 'SN Ia (Normal)'},
        {key: 'Redshift (z)', value: '0.0342'},
        {key: 'Si II Velocity', value: '11,200 km/s'},
        {key: 'Peak Mag / Decline', value: '17.10 g-mag (Δm15 = 1.08)'},
        {key: 'Host / Offset', value: 'NGC 5412 (6.4" NE)'},
        {key: 'Spectrum', value: 'Palomar 200" DBSP (3800–8800 Å)'},
      ],
    },
    modalities: {
      hasPhotometry: true,
      hasPeriodogram: false,
      hasVetting: false,
      hasRv: false,
      hasSpectrum: true,
      hasSkyField: true,
      hasHrDiagram: false,
    },
    photometry: {
      mjdOrigin,
      baselineLabel: '65-Day LC',
      yMode: 'mag',
      yLabel: 'Apparent Mag (ZTF)',
      yMin: 16.7,
      yMax: 21.2,
      bands: [
        {key: 'g', label: 'ZTF g', color: '#22c55e'},
        {key: 'r', label: 'ZTF r', color: '#ef4444'},
        {key: 'i', label: 'ZTF i', color: '#f59e0b'},
      ],
      points,
      bestPeriodDays: null,
      epochMjd,
      secondaryPhase: null,
      periodRange: null,
      phaseHint: 'Non-Periodic Explosive LC | Peak 17.1 mag | i-Band Shoulder @ +27d',
    },
    spectrum: {
      instrument: 'Palomar 200" DBSP',
      wavelengthUnit: 'A',
      restZ,
      zRange: [0.0, 0.12],
      ejectaVelocityKms,
      defaultTemplate: 'SN Ia',
      points: spectrumPoints,
      templates: cloneTemplates(),
    },
    skyField: {
      mode: 'diff',
      fovArcsec: 48,
      raDeg: 210.3446,
      decDeg: 54.3301,
      motionRateLabel: '6.4" NE of NGC 5412',
      paDeg: 41.2,
      rmsArcsec: 0.09,
      fieldStars,
      hostGalaxy: {
        x: -4.2,
        y: -4.8,
        rx: 11.5,
        ry: 5.4,
        angleDeg: 32,
        label: 'NGC 5412 (z=0.0342)',
      },
      epochs: [
        {
          label: 'Ref (-18d)',
          mjd: 61274.2,
          x: 0.0,
          y: 0.0,
          mag: 20.8,
          snr: 0.4,
          oMinusCArcsec: 0.0,
        },
        {
          label: 'Disc (+3d)',
          mjd: 61291.3,
          x: 0.05,
          y: -0.04,
          mag: 19.12,
          snr: 18.4,
          oMinusCArcsec: 0.06,
        },
        {
          label: 'Peak (+18d)',
          mjd: 61306.2,
          x: -0.03,
          y: 0.02,
          mag: 17.1,
          snr: 84.2,
          oMinusCArcsec: 0.04,
        },
      ],
    },
  };
}

// ---------------------------------------------------------------------------
// 5. WD J1914+4412 — High-Proper-Motion DA White Dwarf (HR + PM + Balmer Spec)
// ---------------------------------------------------------------------------

function buildWdJ1914(): AstroDiscoveryData {
  const rng = createRng(20260505);
  const restZ = 0.0002;
  const wdLines = DEFAULT_SPECTRUM_TEMPLATES['WD DA'];

  // 95-point Keck LRIS optical spectrum (3750–7050 Å) with Stark-broadened Balmer lines
  const spectrumPoints: Array<[number, number]> = [];
  const balmerSpecs: Record<string, {depth: number; gamma: number}> = {
    Hε: {depth: 0.42, gamma: 28},
    Hδ: {depth: 0.56, gamma: 36},
    Hγ: {depth: 0.64, gamma: 44},
    Hβ: {depth: 0.68, gamma: 52},
    Hα: {depth: 0.52, gamma: 48},
  };

  for (let i = 0; i < 95; i++) {
    const w = round(3750 + (i / 94) * 3300, 1);
    // Hot blue DA white dwarf continuum (~11,400 K, steeper in blue)
    let flux = 1.18 * Math.pow(4200 / w, 1.35);
    for (const line of wdLines) {
      const obsA = line.restA * (1 + restZ);
      const spec = balmerSpecs[line.name] ?? {depth: 0.5, gamma: 40};
      // Pressure-broadened Lorentzian wings + Gaussian core
      const d = w - obsA;
      const lorentz = 1 / (1 + (d / spec.gamma) ** 2);
      const gauss = Math.exp(-((d / (spec.gamma * 0.55)) ** 2));
      const profile = 0.55 * lorentz + 0.45 * gauss;
      flux *= 1 - spec.depth * profile;
    }
    flux = Math.max(0.12, flux + gaussian(rng, 0.011));
    spectrumPoints.push([w, round(flux, 3)]);
  }

  // 10-year Proper Motion Blinker (412 mas/yr @ PA 142.5° across 4 epochs)
  const paDeg = 142.5;
  const paRad = (paDeg * Math.PI) / 180;
  const pmArcsecPerYr = 0.412;
  const epochYears: Array<{label: string; year: number; mjd: number}> = [
    {label: '2016 PS1', year: 2016.2, mjd: 57460.0},
    {label: '2019 ZTF', year: 2019.5, mjd: 58665.0},
    {label: '2022 ZTF', year: 2022.8, mjd: 59870.0},
    {label: '2026 P200', year: 2026.2, mjd: 61112.0},
  ];
  const epochs: SkyEpoch[] = epochYears.map(ep => {
    const dtYr = ep.year - 2021.2;
    const dist = dtYr * pmArcsecPerYr;
    const nx = gaussian(rng, 0.025);
    const ny = gaussian(rng, 0.025);
    return {
      label: ep.label,
      mjd: ep.mjd,
      x: round(dist * Math.sin(paRad) + nx, 2),
      y: round(dist * Math.cos(paRad) + ny, 2),
      mag: round(15.38 + gaussian(rng, 0.02), 2),
      snr: round(108 + gaussian(rng, 8), 1),
      oMinusCArcsec: round(Math.max(0.01, Math.hypot(nx, ny)), 2),
    };
  });

  const fieldStars: Array<[number, number, number]> = [];
  for (let i = 0; i < 20; i++) {
    const x = round((rng() - 0.5) * 27, 1);
    const y = round((rng() - 0.5) * 27, 1);
    if (Math.hypot(x, y) < 2.8) continue;
    fieldStars.push([x, y, round(14.8 + rng() * 4.5, 1)]);
  }

  return {
    id: 'wd_j1914',
    summary:
      'WD J1914+4412 (Gaia DR3 2126894120471883264) is a nearby DA white dwarf at 35.2 pc (parallax 28.4 mas, M_G = 12.64, BP-RP = 0.11 on the WD cooling sequence), verified by 412 mas/yr proper motion over 10 years and broad pressure-broadened Hydrogen Balmer Hα–Hε absorption in its Keck LRIS spectrum.',
    meta: {
      prefix: 'WD',
      designation: 'WD J1914+4412',
      catalogId: 'Gaia DR3 2126894120471883264',
      category: 'compact_remnant',
      categoryLabel: 'Compact Stellar Remnant',
      subType: 'DA White Dwarf (Teff ≈ 11,400 K)',
      raJ2000: '19h 14m 08.33s',
      decJ2000: '+44° 12\' 51.4"',
      verdict: 'Confirmed',
      registryName: 'Gaia DR3',
      copyLabel: 'Copy Gaia/Simbad Summary',
      fields: [
        {key: 'Designation', value: 'WD J1914+4412'},
        {key: 'Gaia DR3 ID', value: '2126894120471883264'},
        {key: 'Spectral Class', value: 'DA (Hydrogen Balmer WD)'},
        {key: 'Parallax / Dist', value: '28.40 mas (35.2 pc)'},
        {key: 'Proper Motion', value: '412 mas/yr @ PA 142.5°'},
        {key: 'Gaia CMD', value: 'BP-RP = 0.11, M_G = 12.64'},
        {key: 'Redshift (z)', value: '0.0002'},
        {key: 'Atmosphere', value: 'Teff 11,400 K, log g 8.02'},
      ],
    },
    modalities: {
      hasPhotometry: false,
      hasPeriodogram: false,
      hasVetting: false,
      hasRv: false,
      hasSpectrum: true,
      hasSkyField: true,
      hasHrDiagram: true,
    },
    hrDiagram: {
      bpRp: 0.11,
      absMagG: 12.64,
      bpRpErr: 0.015,
      absMagGErr: 0.03,
      parallaxMas: 28.4,
      distancePc: 35.2,
      extinctionAv: 0.02,
      stellarClass: 'DA3.5 Hydrogen White Dwarf',
      regionLabel: 'White Dwarf Cooling Track',
      peers: GAIA_HR_BENCHMARK_PEERS.map(p => ({...p})),
    },
    skyField: {
      mode: 'proper_motion',
      fovArcsec: 30,
      raDeg: 288.5347,
      decDeg: 44.2143,
      motionRateLabel: '412 mas/yr',
      paDeg,
      rmsArcsec: 0.04,
      fieldStars,
      epochs,
    },
    spectrum: {
      instrument: 'Keck I LRIS',
      wavelengthUnit: 'A',
      restZ,
      zRange: [-0.002, 0.015],
      ejectaVelocityKms: 0,
      defaultTemplate: 'WD DA',
      points: spectrumPoints,
      templates: cloneTemplates(),
    },
  };
}

/** Deterministic curated discovery registry keyed by `CuratedDiscoveryId`. */
export const CURATED_DISCOVERIES: Record<CuratedDiscoveryId, AstroDiscoveryData> = {
  emont_v1: buildEmontV1(),
  toi_6412_b: buildToi6412b(),
  neo_2026_ux4: buildNeo2026Ux4(),
  sn_2026abx: buildSn2026abx(),
  wd_j1914: buildWdJ1914(),
};

/** Ordered list of curated discovery IDs across all 5 astronomy domains. */
export const CURATED_DISCOVERY_IDS: readonly CuratedDiscoveryId[] = [
  'emont_v1',
  'toi_6412_b',
  'neo_2026_ux4',
  'sn_2026abx',
  'wd_j1914',
];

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
 * Shared TypeScript contracts, Zod schemas, safe runtime parsers, and pure
 * 60 fps client-side astrophysics evaluators for the Astronomy Discoveries
 * custom A2UI v1.0 catalog.
 *
 * Note: No property in any data-model object is named `path`, avoiding
 * collisions with A2UI JSON-pointer binding detection.
 */

import {z} from 'zod';

/** Speed of light in km/s for Doppler / ejecta velocity line shifts. */
export const SPEED_OF_LIGHT_KMS = 299_792.458;

/** Safe surface data-model payload ceiling (strictly under 12 KiB = 12,288 B). */
export const MAX_ASTRO_DATA_MODEL_BYTES = 11_400;

/** Strict upper ceiling required by the MCP App payload budget. */
export const HARD_DATA_MODEL_LIMIT_BYTES = 12_288;

// ---------------------------------------------------------------------------
// 1. Photometry
// ---------------------------------------------------------------------------

export const PhotometryYModeSchema = z.enum(['mag', 'flux_ppm']);
export type PhotometryYMode = z.infer<typeof PhotometryYModeSchema>;

export const PhotometryViewModeSchema = z.enum(['folded', 'raw']);
export type PhotometryViewMode = z.infer<typeof PhotometryViewModeSchema>;

export const PhotometryBandSchema = z.object({
  key: z.string(),
  label: z.string(),
  color: z.string(),
});
export type PhotometryBand = z.infer<typeof PhotometryBandSchema>;

/** Compact photometric observation: `[dtDays, yVal, bandIdx, flag]` (`flag`: 0=normal/even, 1=odd, 2=upperLimit). */
export const PhotometryPointSchema = z.tuple([z.number(), z.number(), z.number(), z.number()]);
export type PhotometryPoint = z.infer<typeof PhotometryPointSchema>;

export const PhotometrySeriesSchema = z.object({
  mjdOrigin: z.number(),
  baselineLabel: z.string(),
  yMode: PhotometryYModeSchema,
  yLabel: z.string(),
  yMin: z.number(),
  yMax: z.number(),
  bands: z.array(PhotometryBandSchema),
  points: z.array(PhotometryPointSchema),
  bestPeriodDays: z.number().nullable(),
  epochMjd: z.number(),
  secondaryPhase: z.number().nullable(),
  periodRange: z.tuple([z.number(), z.number()]).nullable(),
  phaseHint: z.string(),
});
export type PhotometrySeries = z.infer<typeof PhotometrySeriesSchema>;

/** Binned summary point: `[xCenter, meanY, count]`. */
export type BinnedCurvePoint = readonly [number, number, number];

export interface FoldedPhotometryResult {
  readonly viewMode: PhotometryViewMode;
  readonly trialPeriod: number | null;
  readonly yMode: PhotometryYMode;
  readonly yLabel: string;
  readonly yMin: number;
  readonly yMax: number;
  readonly xMin: number;
  readonly xMax: number;
  readonly xLabel: string;
  readonly bands: readonly PhotometryBand[];
  readonly activeBandKeys: readonly string[];
  /** `[x, yVal, bandIdx, flag]` where `x` is phase in `[0, 1)` when folded, or `dtDays` when raw. */
  readonly points: readonly PhotometryPoint[];
  readonly binnedCurve: readonly BinnedCurvePoint[];
  readonly secondaryPhase: number | null;
  readonly phaseHint: string;
  readonly pointCount: number;
  readonly scatterMag: number;
  readonly scatterLabel: string;
  readonly alignmentPct: number;
}

// ---------------------------------------------------------------------------
// 2. Periodogram
// ---------------------------------------------------------------------------

export const PeriodogramMethodSchema = z.enum(['Lomb-Scargle', 'BLS', 'PDM']);
export type PeriodogramMethod = z.infer<typeof PeriodogramMethodSchema>;

export const PeriodogramMarkerKindSchema = z.enum(['best', 'harmonic', 'alias']);
export type PeriodogramMarkerKind = z.infer<typeof PeriodogramMarkerKindSchema>;

export const PeriodogramMarkerSchema = z.object({
  label: z.string(),
  periodDays: z.number(),
  kind: PeriodogramMarkerKindSchema,
});
export type PeriodogramMarker = z.infer<typeof PeriodogramMarkerSchema>;

export const PeriodogramDataSchema = z.object({
  method: PeriodogramMethodSchema,
  powerLabel: z.string(),
  bestPeriodDays: z.number(),
  fapLabel: z.string(),
  points: z.array(z.tuple([z.number(), z.number()])),
  markers: z.array(PeriodogramMarkerSchema),
});
export type PeriodogramData = z.infer<typeof PeriodogramDataSchema>;

// ---------------------------------------------------------------------------
// 3. Transit Vetting
// ---------------------------------------------------------------------------

export const TransitShapeScoreSchema = z.enum(['U-shaped (Planetary)', 'V-shaped (Grazing EB)']);
export type TransitShapeScore = z.infer<typeof TransitShapeScoreSchema>;

export const VettingCheckStatusSchema = z.enum(['pass', 'warn', 'fail']);
export type VettingCheckStatus = z.infer<typeof VettingCheckStatusSchema>;

export const CentroidOffsetSchema = z.object({
  dx: z.number(),
  dy: z.number(),
  err: z.number(),
  sigma: z.number(),
});
export type CentroidOffset = z.infer<typeof CentroidOffsetSchema>;

export const NeighborStarSchema = z.object({
  label: z.string(),
  dx: z.number(),
  dy: z.number(),
  deltaMag: z.number(),
});
export type NeighborStar = z.infer<typeof NeighborStarSchema>;

export const VettingCheckSchema = z.object({
  name: z.string(),
  status: VettingCheckStatusSchema,
  detail: z.string(),
});
export type VettingCheck = z.infer<typeof VettingCheckSchema>;

export const TransitVettingDataSchema = z.object({
  oddDepthPpm: z.number(),
  evenDepthPpm: z.number(),
  depthDeltaSigma: z.number(),
  shapeScore: TransitShapeScoreSchema,
  durationHours: z.number(),
  ingressRatio: z.number(),
  oddCurve: z.array(z.tuple([z.number(), z.number()])),
  evenCurve: z.array(z.tuple([z.number(), z.number()])),
  centroidOffsetArcsec: CentroidOffsetSchema,
  apertureArcsec: z.number(),
  neighbors: z.array(NeighborStarSchema),
  checks: z.array(VettingCheckSchema),
});
export type TransitVettingData = z.infer<typeof TransitVettingDataSchema>;

// ---------------------------------------------------------------------------
// 4. Radial Velocity
// ---------------------------------------------------------------------------

/** `[dtDays, rvMs, errMs]` */
export const RadialVelocityPointSchema = z.tuple([z.number(), z.number(), z.number()]);
export type RadialVelocityPoint = z.infer<typeof RadialVelocityPointSchema>;

export const RadialVelocityDataSchema = z.object({
  instrument: z.string(),
  gammaKms: z.number(),
  semiAmplitudeMs: z.number(),
  eccentricity: z.number(),
  omegaDeg: z.number(),
  periodDays: z.number(),
  epochMjd: z.number(),
  minMassLabel: z.string(),
  rmsMs: z.number(),
  points: z.array(RadialVelocityPointSchema),
});
export type RadialVelocityData = z.infer<typeof RadialVelocityDataSchema>;

export interface EvaluatedRvFitResult {
  readonly instrument: string;
  readonly trialPeriod: number;
  readonly gammaKms: number;
  readonly semiAmplitudeMs: number;
  readonly eccentricity: number;
  readonly omegaDeg: number;
  readonly minMassLabel: string;
  /** `[phase, rvMs, errMs]` sorted by orbital phase in `[0, 1)`. */
  readonly foldedPoints: readonly RadialVelocityPoint[];
  /** `[phase, modelRvMs]` theoretical Keplerian curve sampled across `[0, 1]`. */
  readonly modelCurve: readonly (readonly [number, number])[];
  /** `[phase, residualMs]` observed minus model. */
  readonly residuals: readonly (readonly [number, number])[];
  readonly rmsMs: number;
  readonly reducedChi2: number;
  readonly fitQualityLabel: string;
}

// ---------------------------------------------------------------------------
// 5. Spectrum
// ---------------------------------------------------------------------------

export const SpectrumTemplateNameSchema = z.enum([
  'SN Ia',
  'SN II',
  'WD DA',
  'Brown Dwarf T',
  'QSO',
]);
export type SpectrumTemplateName = z.infer<typeof SpectrumTemplateNameSchema>;

export const SpectrumLineKindSchema = z.enum(['absorption', 'emission']);
export type SpectrumLineKind = z.infer<typeof SpectrumLineKindSchema>;

export const SpectrumLineSchema = z.object({
  name: z.string(),
  restA: z.number(),
  kind: SpectrumLineKindSchema,
  note: z.string(),
});
export type SpectrumLine = z.infer<typeof SpectrumLineSchema>;

export const SpectrumDataSchema = z.object({
  instrument: z.string(),
  wavelengthUnit: z.literal('A'),
  restZ: z.number(),
  zRange: z.tuple([z.number(), z.number()]),
  ejectaVelocityKms: z.number(),
  defaultTemplate: SpectrumTemplateNameSchema,
  points: z.array(z.tuple([z.number(), z.number()])),
  templates: z.record(z.string(), z.array(SpectrumLineSchema)),
});
export type SpectrumData = z.infer<typeof SpectrumDataSchema>;

export interface MatchedSpectrumLine {
  readonly name: string;
  readonly restA: number;
  readonly observedA: number;
  readonly kind: SpectrumLineKind;
  readonly note: string;
  readonly inRange: boolean;
  readonly fluxAtLine: number;
  readonly contrast: number;
  readonly matched: boolean;
}

export interface MatchedSpectrumResult {
  readonly templateName: string;
  readonly availableTemplates: readonly string[];
  readonly trialZ: number;
  readonly ejectaKms: number;
  readonly matchPct: number;
  readonly matchedCount: number;
  readonly inRangeCount: number;
  readonly verdictLabel: string;
  readonly lines: readonly MatchedSpectrumLine[];
}

// ---------------------------------------------------------------------------
// 6. Sky Blink / Astrometry
// ---------------------------------------------------------------------------

export const SkyFieldModeSchema = z.enum(['moving', 'diff', 'proper_motion']);
export type SkyFieldMode = z.infer<typeof SkyFieldModeSchema>;

export const HostGalaxySchema = z.object({
  x: z.number(),
  y: z.number(),
  rx: z.number(),
  ry: z.number(),
  angleDeg: z.number(),
  label: z.string(),
});
export type HostGalaxy = z.infer<typeof HostGalaxySchema>;

export const SkyEpochSchema = z.object({
  label: z.string(),
  mjd: z.number(),
  x: z.number(),
  y: z.number(),
  mag: z.number(),
  snr: z.number(),
  oMinusCArcsec: z.number(),
});
export type SkyEpoch = z.infer<typeof SkyEpochSchema>;

export const SkyFieldDataSchema = z.object({
  mode: SkyFieldModeSchema,
  fovArcsec: z.number(),
  raDeg: z.number(),
  decDeg: z.number(),
  motionRateLabel: z.string(),
  paDeg: z.number(),
  rmsArcsec: z.number(),
  fieldStars: z.array(z.tuple([z.number(), z.number(), z.number()])),
  hostGalaxy: HostGalaxySchema.optional(),
  epochs: z.array(SkyEpochSchema),
});
export type SkyFieldData = z.infer<typeof SkyFieldDataSchema>;

// ---------------------------------------------------------------------------
// 7. Gaia HR / Color-Magnitude Diagram
// ---------------------------------------------------------------------------

export const HrPeerGroupSchema = z.enum(['ms', 'giant', 'wd', 'rrlyr', 'bd']);
export type HrPeerGroup = z.infer<typeof HrPeerGroupSchema>;

export const HrPeerSchema = z.object({
  label: z.string(),
  bpRp: z.number(),
  absMagG: z.number(),
  group: HrPeerGroupSchema,
});
export type HrPeer = z.infer<typeof HrPeerSchema>;

export const HrDiagramDataSchema = z.object({
  bpRp: z.number(),
  absMagG: z.number(),
  bpRpErr: z.number(),
  absMagGErr: z.number(),
  parallaxMas: z.number(),
  distancePc: z.number(),
  extinctionAv: z.number(),
  stellarClass: z.string(),
  regionLabel: z.string(),
  peers: z.array(HrPeerSchema),
});
export type HrDiagramData = z.infer<typeof HrDiagramDataSchema>;

// ---------------------------------------------------------------------------
// 8. Catalog / Submission State & Discovery Envelope
// ---------------------------------------------------------------------------

export const DiscoveryCategorySchema = z.enum([
  'variable_binary',
  'exoplanet',
  'solar_system',
  'transient',
  'compact_remnant',
]);
export type DiscoveryCategory = z.infer<typeof DiscoveryCategorySchema>;

export const DiscoveryVerdictSchema = z.enum(['Confirmed', 'Candidate', 'Needs Vetting']);
export type DiscoveryVerdict = z.infer<typeof DiscoveryVerdictSchema>;

export const RegistryNameSchema = z.enum(['VSX', 'ExoFOP', 'MPC ADES', 'TNS', 'Gaia DR3']);
export type RegistryName = z.infer<typeof RegistryNameSchema>;

export const RegistryFieldSchema = z.object({
  key: z.string(),
  value: z.string(),
});
export type RegistryField = z.infer<typeof RegistryFieldSchema>;

export const DiscoveryMetaSchema = z.object({
  prefix: z.string(),
  designation: z.string(),
  catalogId: z.string(),
  category: DiscoveryCategorySchema,
  categoryLabel: z.string(),
  subType: z.string(),
  raJ2000: z.string(),
  decJ2000: z.string(),
  verdict: DiscoveryVerdictSchema,
  registryName: RegistryNameSchema,
  copyLabel: z.string(),
  fields: z.array(RegistryFieldSchema),
});
export type DiscoveryMeta = z.infer<typeof DiscoveryMetaSchema>;

export const RegistryRecordSchema = z.object({
  registryName: RegistryNameSchema,
  designation: z.string(),
  catalogId: z.string(),
  verdict: DiscoveryVerdictSchema,
  copyLabel: z.string(),
  fields: z.array(RegistryFieldSchema),
  copyText: z.string(),
  summaryLine: z.string(),
});
export type RegistryRecord = z.infer<typeof RegistryRecordSchema>;

export const ModalityFlagsSchema = z.object({
  hasPhotometry: z.boolean(),
  hasPeriodogram: z.boolean(),
  hasVetting: z.boolean(),
  hasRv: z.boolean(),
  hasSpectrum: z.boolean(),
  hasSkyField: z.boolean(),
  hasHrDiagram: z.boolean(),
});
export type ModalityFlags = z.infer<typeof ModalityFlagsSchema>;

export const AstroDiscoveryDataSchema = z.object({
  id: z.string(),
  summary: z.string(),
  meta: DiscoveryMetaSchema,
  modalities: ModalityFlagsSchema,
  photometry: PhotometrySeriesSchema.optional(),
  periodogram: PeriodogramDataSchema.optional(),
  vetting: TransitVettingDataSchema.optional(),
  rv: RadialVelocityDataSchema.optional(),
  spectrum: SpectrumDataSchema.optional(),
  skyField: SkyFieldDataSchema.optional(),
  hrDiagram: HrDiagramDataSchema.optional(),
});
export type AstroDiscoveryData = z.infer<typeof AstroDiscoveryDataSchema>;

// ---------------------------------------------------------------------------
// 9. Standard Spectral Line Templates
// ---------------------------------------------------------------------------

/** Canonical diagnostic rest-frame spectral lines across 5 astrophysical classes. */
export const DEFAULT_SPECTRUM_TEMPLATES: Record<SpectrumTemplateName, SpectrumLine[]> = {
  'SN Ia': [
    {name: 'Ca II H&K', restA: 3945, kind: 'absorption', note: 'High-velocity Ca II doublet'},
    {name: 'Fe II 4924', restA: 4924, kind: 'absorption', note: 'Fe-group absorption blend'},
    {name: 'S II W-blue', restA: 5454, kind: 'absorption', note: 'S II W-feature blue'},
    {name: 'S II W-red', restA: 5640, kind: 'absorption', note: 'S II W-feature red'},
    {name: 'Si II 6355', restA: 6355, kind: 'absorption', note: 'Defining Type Ia Si II trough'},
    {name: 'Ca II IR', restA: 8542, kind: 'absorption', note: 'Ca II near-IR triplet'},
  ],
  'SN II': [
    {name: 'Hδ', restA: 4102, kind: 'emission', note: 'Hydrogen Balmer δ'},
    {name: 'Hγ', restA: 4340, kind: 'emission', note: 'Hydrogen Balmer γ'},
    {name: 'Hβ', restA: 4861, kind: 'emission', note: 'Broad Balmer β P-Cygni'},
    {name: 'He I / Na D', restA: 5876, kind: 'absorption', note: 'He I / Na I D trough'},
    {name: 'Hα', restA: 6563, kind: 'emission', note: 'Broad Hydrogen Balmer α'},
  ],
  'WD DA': [
    {name: 'Hε', restA: 3970, kind: 'absorption', note: 'Broad Balmer Hε'},
    {name: 'Hδ', restA: 4102, kind: 'absorption', note: 'Pressure-broadened Hδ'},
    {name: 'Hγ', restA: 4340, kind: 'absorption', note: 'Pressure-broadened Hγ'},
    {name: 'Hβ', restA: 4861, kind: 'absorption', note: 'Pressure-broadened Hβ'},
    {name: 'Hα', restA: 6563, kind: 'absorption', note: 'Pressure-broadened Hα'},
  ],
  'Brown Dwarf T': [
    {name: 'Na I D', restA: 5893, kind: 'absorption', note: 'Alkali Na I doublet'},
    {name: 'K I', restA: 7682, kind: 'absorption', note: 'Broad K I resonance'},
    {name: 'H2O', restA: 8150, kind: 'absorption', note: 'Steam H2O bandhead'},
    {name: 'Cs I', restA: 8521, kind: 'absorption', note: 'Alkali Cs I line'},
  ],
  QSO: [
    {name: '[O II]', restA: 3727, kind: 'emission', note: 'Narrow forbidden [O II]'},
    {name: 'Hβ', restA: 4861, kind: 'emission', note: 'Broad AGN Balmer Hβ'},
    {name: '[O III]', restA: 5007, kind: 'emission', note: 'Strong narrow [O III]'},
    {name: 'Hα', restA: 6563, kind: 'emission', note: 'Broad AGN Balmer Hα'},
  ],
};

// ---------------------------------------------------------------------------
// 10. Safe Runtime Helpers & Parsers
// ---------------------------------------------------------------------------

function isPlainRecord(val: unknown): val is Record<string, unknown> {
  if (Array.isArray(val)) return false;
  return typeof val === 'object' && val !== null;
}

function asFiniteNumber(val: unknown): number | null {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string' && val.trim().length > 0) {
    const parsed = Number(val);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function roundTo(val: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(val * factor) / factor;
}

/** True mathematical modulo always returning a value in `[0, m)`. */
export function positiveMod(value: number, modulus: number): number {
  if (!Number.isFinite(value) || !Number.isFinite(modulus) || modulus <= 0) return 0;
  const r = value % modulus;
  return r < 0 ? r + modulus : r;
}

/** Measures UTF-8 JSON serialized byte length (Node and browser safe). */
export function jsonByteLength(value: unknown): number {
  const encoded = JSON.stringify(value);
  return new TextEncoder().encode(encoded).byteLength;
}

export function parsePhotometrySeries(raw: unknown): PhotometrySeries | null {
  if (!isPlainRecord(raw)) return null;
  const res = PhotometrySeriesSchema.safeParse(raw);
  return res.success ? res.data : null;
}

export function parsePeriodogramData(raw: unknown): PeriodogramData | null {
  if (!isPlainRecord(raw)) return null;
  const res = PeriodogramDataSchema.safeParse(raw);
  return res.success ? res.data : null;
}

export function parseTransitVettingData(raw: unknown): TransitVettingData | null {
  if (!isPlainRecord(raw)) return null;
  const res = TransitVettingDataSchema.safeParse(raw);
  return res.success ? res.data : null;
}

export function parseRadialVelocityData(raw: unknown): RadialVelocityData | null {
  if (!isPlainRecord(raw)) return null;
  const res = RadialVelocityDataSchema.safeParse(raw);
  return res.success ? res.data : null;
}

export function parseSpectrumData(raw: unknown): SpectrumData | null {
  if (!isPlainRecord(raw)) return null;
  const res = SpectrumDataSchema.safeParse(raw);
  return res.success ? res.data : null;
}

export function parseSkyFieldData(raw: unknown): SkyFieldData | null {
  if (!isPlainRecord(raw)) return null;
  const res = SkyFieldDataSchema.safeParse(raw);
  return res.success ? res.data : null;
}

export function parseHrDiagramData(raw: unknown): HrDiagramData | null {
  if (!isPlainRecord(raw)) return null;
  const res = HrDiagramDataSchema.safeParse(raw);
  return res.success ? res.data : null;
}

export function parseDiscoveryMeta(raw: unknown): DiscoveryMeta | null {
  if (!isPlainRecord(raw)) return null;
  const res = DiscoveryMetaSchema.safeParse(raw);
  return res.success ? res.data : null;
}

export function parseRegistryRecord(raw: unknown): RegistryRecord | null {
  if (!isPlainRecord(raw)) return null;
  const res = RegistryRecordSchema.safeParse(raw);
  return res.success ? res.data : null;
}

export function parseFoldedPhotometryResult(raw: unknown): FoldedPhotometryResult | null {
  if (!isPlainRecord(raw)) return null;
  if (!Array.isArray(raw['points']) || !Array.isArray(raw['binnedCurve'])) return null;
  const yMode = raw['yMode'] === 'flux_ppm' ? 'flux_ppm' : 'mag';
  const viewMode: PhotometryViewMode = raw['viewMode'] === 'raw' ? 'raw' : 'folded';
  const bands = Array.isArray(raw['bands'])
    ? raw['bands']
        .map(b => PhotometryBandSchema.safeParse(b))
        .filter(r => r.success)
        .map(r => r.data)
    : [];
  const points = raw['points']
    .map(p => PhotometryPointSchema.safeParse(p))
    .filter(r => r.success)
    .map(r => r.data);
  const binnedCurve: BinnedCurvePoint[] = raw['binnedCurve']
    .filter(
      (b): b is [number, number, number] =>
        Array.isArray(b) &&
        b.length === 3 &&
        typeof b[0] === 'number' &&
        typeof b[1] === 'number' &&
        typeof b[2] === 'number',
    )
    .map(b => [b[0], b[1], b[2]]);
  const activeBandKeys = Array.isArray(raw['activeBandKeys'])
    ? raw['activeBandKeys'].filter((k): k is string => typeof k === 'string')
    : bands.map(b => b.key);
  return {
    viewMode,
    trialPeriod: asFiniteNumber(raw['trialPeriod']),
    yMode,
    yLabel: typeof raw['yLabel'] === 'string' ? raw['yLabel'] : '',
    yMin: asFiniteNumber(raw['yMin']) ?? 0,
    yMax: asFiniteNumber(raw['yMax']) ?? 1,
    xMin: asFiniteNumber(raw['xMin']) ?? 0,
    xMax: asFiniteNumber(raw['xMax']) ?? 1,
    xLabel: typeof raw['xLabel'] === 'string' ? raw['xLabel'] : 'Orbital Phase',
    bands,
    activeBandKeys,
    points,
    binnedCurve,
    secondaryPhase: asFiniteNumber(raw['secondaryPhase']),
    phaseHint: typeof raw['phaseHint'] === 'string' ? raw['phaseHint'] : '',
    pointCount: asFiniteNumber(raw['pointCount']) ?? points.length,
    scatterMag: asFiniteNumber(raw['scatterMag']) ?? 0,
    scatterLabel: typeof raw['scatterLabel'] === 'string' ? raw['scatterLabel'] : '',
    alignmentPct: asFiniteNumber(raw['alignmentPct']) ?? 0,
  };
}

export function parseEvaluatedRvFitResult(raw: unknown): EvaluatedRvFitResult | null {
  if (!isPlainRecord(raw)) return null;
  if (!Array.isArray(raw['foldedPoints']) || !Array.isArray(raw['modelCurve'])) return null;
  const foldedPoints = raw['foldedPoints']
    .map(p => RadialVelocityPointSchema.safeParse(p))
    .filter(r => r.success)
    .map(r => r.data);
  const modelCurve = raw['modelCurve']
    .filter(
      (p): p is [number, number] =>
        Array.isArray(p) && p.length === 2 && typeof p[0] === 'number' && typeof p[1] === 'number',
    )
    .map((p): readonly [number, number] => [p[0], p[1]]);
  const residuals = Array.isArray(raw['residuals'])
    ? raw['residuals']
        .filter(
          (p): p is [number, number] =>
            Array.isArray(p) &&
            p.length === 2 &&
            typeof p[0] === 'number' &&
            typeof p[1] === 'number',
        )
        .map((p): readonly [number, number] => [p[0], p[1]])
    : [];
  return {
    instrument: typeof raw['instrument'] === 'string' ? raw['instrument'] : '',
    trialPeriod: asFiniteNumber(raw['trialPeriod']) ?? 1,
    gammaKms: asFiniteNumber(raw['gammaKms']) ?? 0,
    semiAmplitudeMs: asFiniteNumber(raw['semiAmplitudeMs']) ?? 0,
    eccentricity: asFiniteNumber(raw['eccentricity']) ?? 0,
    omegaDeg: asFiniteNumber(raw['omegaDeg']) ?? 90,
    minMassLabel: typeof raw['minMassLabel'] === 'string' ? raw['minMassLabel'] : '',
    foldedPoints,
    modelCurve,
    residuals,
    rmsMs: asFiniteNumber(raw['rmsMs']) ?? 0,
    reducedChi2: asFiniteNumber(raw['reducedChi2']) ?? 0,
    fitQualityLabel: typeof raw['fitQualityLabel'] === 'string' ? raw['fitQualityLabel'] : '',
  };
}

export function parseMatchedSpectrumResult(raw: unknown): MatchedSpectrumResult | null {
  if (!isPlainRecord(raw)) return null;
  if (!Array.isArray(raw['lines'])) return null;
  const lines: MatchedSpectrumLine[] = [];
  for (const item of raw['lines']) {
    if (!isPlainRecord(item)) continue;
    const name = typeof item['name'] === 'string' ? item['name'] : '';
    if (!name) continue;
    lines.push({
      name,
      restA: asFiniteNumber(item['restA']) ?? 0,
      observedA: asFiniteNumber(item['observedA']) ?? 0,
      kind: item['kind'] === 'emission' ? 'emission' : 'absorption',
      note: typeof item['note'] === 'string' ? item['note'] : '',
      inRange: Boolean(item['inRange']),
      fluxAtLine: asFiniteNumber(item['fluxAtLine']) ?? 0,
      contrast: asFiniteNumber(item['contrast']) ?? 0,
      matched: Boolean(item['matched']),
    });
  }
  const availableTemplates = Array.isArray(raw['availableTemplates'])
    ? raw['availableTemplates'].filter((t): t is string => typeof t === 'string')
    : [];
  return {
    templateName: typeof raw['templateName'] === 'string' ? raw['templateName'] : 'SN Ia',
    availableTemplates,
    trialZ: asFiniteNumber(raw['trialZ']) ?? 0,
    ejectaKms: asFiniteNumber(raw['ejectaKms']) ?? 0,
    matchPct: asFiniteNumber(raw['matchPct']) ?? 0,
    matchedCount: asFiniteNumber(raw['matchedCount']) ?? 0,
    inRangeCount: asFiniteNumber(raw['inRangeCount']) ?? 0,
    verdictLabel: typeof raw['verdictLabel'] === 'string' ? raw['verdictLabel'] : '',
    lines,
  };
}

// ---------------------------------------------------------------------------
// 11. Pure Client-Side Astrophysics Evaluators
// ---------------------------------------------------------------------------

function resolveActiveBandSet(
  bands: readonly PhotometryBand[],
  rawActiveBands: unknown,
): Set<number> {
  if (rawActiveBands === undefined || rawActiveBands === null) {
    return new Set(bands.map((_, idx) => idx));
  }
  let keys: string[] | null = null;
  if (Array.isArray(rawActiveBands)) {
    keys = rawActiveBands.filter((item): item is string => typeof item === 'string');
  } else if (typeof rawActiveBands === 'string') {
    const trimmed = rawActiveBands.trim();
    if (trimmed.length === 0 || trimmed.toUpperCase() === 'ALL') {
      return new Set(bands.map((_, idx) => idx));
    }
    keys = trimmed
      .split(',')
      .map(s => s.trim())
      .filter(s => s.length > 0);
  } else if (isPlainRecord(rawActiveBands)) {
    keys = Object.entries(rawActiveBands)
      .filter(([, enabled]) => Boolean(enabled))
      .map(([k]) => k);
  }
  if (keys === null) {
    return new Set(bands.map((_, idx) => idx));
  }
  const keySet = new Set(keys);
  const active = new Set<number>();
  bands.forEach((b, idx) => {
    if (keySet.has(b.key) || keySet.has(b.label)) {
      active.add(idx);
    }
  });
  return active;
}

/**
 * Pure 60 fps photometric phase-folding and Lafler-Kinman alignment evaluator.
 */
export function computeFoldedPhotometry(
  rawPhotometry: unknown,
  rawTrialPeriod?: unknown,
  rawViewMode?: unknown,
  rawActiveBands?: unknown,
): FoldedPhotometryResult {
  const series = parsePhotometrySeries(rawPhotometry);
  if (!series) {
    return {
      viewMode: 'raw',
      trialPeriod: null,
      yMode: 'mag',
      yLabel: 'Magnitude',
      yMin: 0,
      yMax: 1,
      xMin: 0,
      xMax: 1,
      xLabel: 'Time (d)',
      bands: [],
      activeBandKeys: [],
      points: [],
      binnedCurve: [],
      secondaryPhase: null,
      phaseHint: '',
      pointCount: 0,
      scatterMag: 0,
      scatterLabel: '—',
      alignmentPct: 0,
    };
  }

  const parsedTrial = asFiniteNumber(rawTrialPeriod);
  const trialPeriod =
    parsedTrial !== null && parsedTrial > 0
      ? parsedTrial
      : series.bestPeriodDays !== null && series.bestPeriodDays > 0
        ? series.bestPeriodDays
        : null;

  const requestedMode: PhotometryViewMode =
    rawViewMode === 'raw'
      ? 'raw'
      : rawViewMode === 'folded'
        ? 'folded'
        : trialPeriod
          ? 'folded'
          : 'raw';
  const viewMode: PhotometryViewMode = requestedMode === 'folded' && trialPeriod ? 'folded' : 'raw';

  const activeIndices = resolveActiveBandSet(series.bands, rawActiveBands);
  const activeBandKeys = series.bands.filter((_, i) => activeIndices.has(i)).map(b => b.key);

  const epochOffset = series.epochMjd - series.mjdOrigin;
  const transformed: PhotometryPoint[] = [];

  for (const pt of series.points) {
    const [dtDays, yVal, bandIdx, flag] = pt;
    if (series.bands.length > 0 && !activeIndices.has(bandIdx)) continue;
    const x =
      viewMode === 'folded' && trialPeriod
        ? roundTo(positiveMod((dtDays - epochOffset) / trialPeriod, 1), 5)
        : roundTo(dtDays, 3);
    transformed.push([x, yVal, bandIdx, flag]);
  }

  transformed.sort((a, b) => a[0] - b[0]);

  let xMin = 0;
  let xMax = 1;
  if (viewMode === 'raw') {
    if (transformed.length > 0) {
      xMin = transformed[0]?.[0] ?? 0;
      xMax = transformed[transformed.length - 1]?.[0] ?? 1;
      if (xMax <= xMin) xMax = xMin + 1;
    } else {
      xMin = 0;
      xMax = 1;
    }
  }

  // Binned curve (excluding upper limits where flag === 2)
  const validPoints = transformed.filter(p => p[3] !== 2);
  const binCount = viewMode === 'folded' ? 48 : 36;
  const binSums = new Float64Array(binCount);
  const binCounts = new Uint32Array(binCount);
  const xSpan = Math.max(1e-9, xMax - xMin);

  for (const p of validPoints) {
    const norm = (p[0] - xMin) / xSpan;
    const idx = Math.min(binCount - 1, Math.max(0, Math.floor(norm * binCount)));
    binSums[idx] = (binSums[idx] ?? 0) + p[1];
    binCounts[idx] = (binCounts[idx] ?? 0) + 1;
  }

  const binnedCurve: BinnedCurvePoint[] = [];
  for (let i = 0; i < binCount; i++) {
    const count = binCounts[i] ?? 0;
    if (count === 0) continue;
    const center = roundTo(xMin + ((i + 0.5) / binCount) * xSpan, 4);
    const meanY = roundTo((binSums[i] ?? 0) / count, series.yMode === 'flux_ppm' ? 1 : 4);
    binnedCurve.push([center, meanY, count]);
  }

  // Per-band Lafler-Kinman phase-sorted dispersion (immune to inter-band color offsets)
  const byBand = new Map<number, PhotometryPoint[]>();
  for (const p of validPoints) {
    const arr = byBand.get(p[2]);
    if (arr) arr.push(p);
    else byBand.set(p[2], [p]);
  }

  let weightedLkVar = 0;
  let weightedTheta = 0;
  let totalWeight = 0;

  for (const bandPts of byBand.values()) {
    const n = bandPts.length;
    if (n < 4) continue;
    let sumY = 0;
    for (const p of bandPts) sumY += p[1];
    const meanY = sumY / n;

    let sumSqDev = 0;
    for (const p of bandPts) {
      const d = p[1] - meanY;
      sumSqDev += d * d;
    }
    const variance = sumSqDev / n;

    let sumSqDiff = 0;
    const pairCount = viewMode === 'folded' ? n : n - 1;
    for (let i = 0; i < pairCount; i++) {
      const curr = bandPts[i]![1];
      const next = bandPts[(i + 1) % n]![1];
      const diff = next - curr;
      sumSqDiff += diff * diff;
    }
    const lkVar = pairCount > 0 ? sumSqDiff / (2 * pairCount) : 0;
    const theta = variance > 1e-12 ? lkVar / variance : 1;

    weightedLkVar += lkVar * n;
    weightedTheta += theta * n;
    totalWeight += n;
  }

  const rawScatter = totalWeight > 0 ? Math.sqrt(weightedLkVar / totalWeight) : 0;
  const scatterMag = roundTo(rawScatter, series.yMode === 'flux_ppm' ? 1 : 4);
  const pdmTheta = totalWeight > 0 ? weightedTheta / totalWeight : 1;
  const alignmentPct =
    totalWeight > 0 ? Math.max(0, Math.min(100, Math.round((1 - Math.min(1, pdmTheta)) * 100))) : 0;

  const scatterLabel =
    series.yMode === 'flux_ppm' ? `${Math.round(scatterMag)} ppm` : `${scatterMag.toFixed(3)} mag`;

  return {
    viewMode,
    trialPeriod,
    yMode: series.yMode,
    yLabel: series.yLabel,
    yMin: series.yMin,
    yMax: series.yMax,
    xMin,
    xMax,
    xLabel: viewMode === 'folded' ? 'Orbital Phase' : series.baselineLabel,
    bands: series.bands,
    activeBandKeys,
    points: transformed,
    binnedCurve,
    secondaryPhase: series.secondaryPhase,
    phaseHint: series.phaseHint,
    pointCount: transformed.length,
    scatterMag,
    scatterLabel,
    alignmentPct,
  };
}

/**
 * Solves Kepler's equation `M = E - e sin(E)` via Newton-Raphson iteration.
 */
export function solveKeplerAnomaly(meanAnomalyRad: number, eccentricity: number): number {
  const e = Math.max(0, Math.min(0.95, eccentricity));
  let E = meanAnomalyRad + e * Math.sin(meanAnomalyRad);
  for (let iter = 0; iter < 6; iter++) {
    const f = E - e * Math.sin(E) - meanAnomalyRad;
    const fp = 1 - e * Math.cos(E);
    const step = f / fp;
    E -= step;
    if (Math.abs(step) < 1e-10) break;
  }
  return E;
}

/**
 * Evaluates exact Keplerian stellar radial velocity (m/s, systemic velocity subtracted)
 * at orbital phase `phase in [0, 1)` measured from primary transit / inferior conjunction.
 */
export function keplerianRvMs(
  phase: number,
  semiAmplitudeMs: number,
  eccentricity: number,
  omegaDeg: number,
): number {
  const e = Math.max(0, Math.min(0.95, eccentricity));
  const omega = (omegaDeg * Math.PI) / 180;
  // At transit (inferior conjunction of planet), true anomaly satisfies nu + omega = pi/2.
  const nuTransit = Math.PI / 2 - omega;
  const eTransit =
    2 *
    Math.atan2(
      Math.sqrt(1 - e) * Math.sin(nuTransit / 2),
      Math.sqrt(1 + e) * Math.cos(nuTransit / 2),
    );
  const mTransit = eTransit - e * Math.sin(eTransit);
  const M = mTransit + 2 * Math.PI * phase;
  const E = solveKeplerAnomaly(M, e);
  const nu = 2 * Math.atan2(Math.sqrt(1 + e) * Math.sin(E / 2), Math.sqrt(1 - e) * Math.cos(E / 2));
  return semiAmplitudeMs * (Math.cos(nu + omega) + e * Math.cos(omega));
}

/**
 * Pure 60 fps radial-velocity phase folder and live Keplerian RMS evaluator.
 */
export function computeRvFit(rawRv: unknown, rawTrialPeriod?: unknown): EvaluatedRvFitResult {
  const rv = parseRadialVelocityData(rawRv);
  if (!rv) {
    return {
      instrument: '',
      trialPeriod: 1,
      gammaKms: 0,
      semiAmplitudeMs: 0,
      eccentricity: 0,
      omegaDeg: 90,
      minMassLabel: '',
      foldedPoints: [],
      modelCurve: [],
      residuals: [],
      rmsMs: 0,
      reducedChi2: 0,
      fitQualityLabel: 'No Data',
    };
  }

  const parsedTrial = asFiniteNumber(rawTrialPeriod);
  const trialPeriod = parsedTrial !== null && parsedTrial > 0 ? parsedTrial : rv.periodDays;

  const foldedPoints: RadialVelocityPoint[] = rv.points
    .map(
      ([dtDays, rvMs, errMs]): RadialVelocityPoint => [
        roundTo(positiveMod(dtDays / trialPeriod, 1), 5),
        rvMs,
        errMs,
      ],
    )
    .sort((a, b) => a[0] - b[0]);

  const samples = 64;
  const modelCurve: Array<readonly [number, number]> = [];
  for (let i = 0; i <= samples; i++) {
    const phase = roundTo(i / samples, 4);
    const v = roundTo(keplerianRvMs(phase, rv.semiAmplitudeMs, rv.eccentricity, rv.omegaDeg), 2);
    modelCurve.push([phase, v]);
  }

  let sumSqRes = 0;
  let sumChi2 = 0;
  const residuals: Array<readonly [number, number]> = [];

  for (const [phase, obsMs, errMs] of foldedPoints) {
    const predMs = keplerianRvMs(phase, rv.semiAmplitudeMs, rv.eccentricity, rv.omegaDeg);
    const resid = obsMs - predMs;
    residuals.push([phase, roundTo(resid, 2)]);
    sumSqRes += resid * resid;
    const sigma = Math.max(0.5, errMs);
    sumChi2 += (resid / sigma) ** 2;
  }

  const n = foldedPoints.length;
  const rmsMs = n > 0 ? roundTo(Math.sqrt(sumSqRes / n), 2) : 0;
  const reducedChi2 = n > 1 ? roundTo(sumChi2 / (n - 1), 2) : 0;

  const fitQualityLabel =
    n === 0
      ? 'No Data'
      : reducedChi2 <= 2.2
        ? 'Phase-Locked Keplerian'
        : reducedChi2 <= 8
          ? 'Marginal Alignment'
          : 'Period Mismatch';

  return {
    instrument: rv.instrument,
    trialPeriod,
    gammaKms: rv.gammaKms,
    semiAmplitudeMs: rv.semiAmplitudeMs,
    eccentricity: rv.eccentricity,
    omegaDeg: rv.omegaDeg,
    minMassLabel: rv.minMassLabel,
    foldedPoints,
    modelCurve,
    residuals,
    rmsMs,
    reducedChi2,
    fitQualityLabel,
  };
}

function interpolateFlux(
  points: readonly (readonly [number, number])[],
  wavelengthA: number,
): number {
  if (points.length === 0) return 0;
  if (wavelengthA <= points[0]![0]) return points[0]![1];
  const last = points[points.length - 1]!;
  if (wavelengthA >= last[0]) return last[1];
  let lo = 0;
  let hi = points.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (points[mid]![0] <= wavelengthA) lo = mid;
    else hi = mid;
  }
  const [w0, f0] = points[lo]!;
  const [w1, f1] = points[hi]!;
  const t = w1 > w0 ? (wavelengthA - w0) / (w1 - w0) : 0;
  return f0 + t * (f1 - f0);
}

function localContinuumFlux(
  points: readonly (readonly [number, number])[],
  centerA: number,
): number {
  const leftVals: number[] = [];
  const rightVals: number[] = [];
  for (const [w, f] of points) {
    const d = w - centerA;
    if (d >= -420 && d <= -150) leftVals.push(f);
    else if (d >= 150 && d <= 420) rightVals.push(f);
  }
  const mean = (arr: number[]): number => arr.reduce((a, b) => a + b, 0) / arr.length;
  if (leftVals.length > 0 && rightVals.length > 0) {
    return 0.5 * (mean(leftVals) + mean(rightVals));
  }
  if (leftVals.length > 0) return mean(leftVals);
  if (rightVals.length > 0) return mean(rightVals);
  // Global fallback
  return points.length > 0 ? points.reduce((acc, p) => acc + p[1], 0) / points.length : 1;
}

/**
 * Pure 60 fps spectral redshift & ejecta-velocity line matcher.
 * Observed wavelength formula: `restA * (1 + trialZ) * (1 - ejectaKms / 299792.458)`.
 */
export function computeMatchedSpectrumLines(
  rawSpectrum: unknown,
  rawTrialZ?: unknown,
  rawEjectaKms?: unknown,
  rawTemplateName?: unknown,
): MatchedSpectrumResult {
  const spectrum = parseSpectrumData(rawSpectrum);
  if (!spectrum) {
    return {
      templateName: 'SN Ia',
      availableTemplates: Object.keys(DEFAULT_SPECTRUM_TEMPLATES),
      trialZ: 0,
      ejectaKms: 0,
      matchPct: 0,
      matchedCount: 0,
      inRangeCount: 0,
      verdictLabel: 'No Data',
      lines: [],
    };
  }

  const availableTemplates = Object.keys(spectrum.templates);
  const requestedTemplate =
    typeof rawTemplateName === 'string' && rawTemplateName in spectrum.templates
      ? rawTemplateName
      : spectrum.defaultTemplate in spectrum.templates
        ? spectrum.defaultTemplate
        : (availableTemplates[0] ?? 'SN Ia');

  const trialZ = asFiniteNumber(rawTrialZ) ?? spectrum.restZ;
  const ejectaKms = asFiniteNumber(rawEjectaKms) ?? spectrum.ejectaVelocityKms;
  const sortedPts = [...spectrum.points].sort((a, b) => a[0] - b[0]);
  const minW = sortedPts[0]?.[0] ?? 3800;
  const maxW = sortedPts[sortedPts.length - 1]?.[0] ?? 8800;

  const templateLines = spectrum.templates[requestedTemplate] ?? [];
  const shiftFactor = (1 + trialZ) * (1 - ejectaKms / SPEED_OF_LIGHT_KMS);

  const lines: MatchedSpectrumLine[] = [];
  let inRangeCount = 0;
  let matchedCount = 0;
  let scoreSum = 0;

  for (const line of templateLines) {
    const observedA = roundTo(line.restA * shiftFactor, 1);
    const inRange = observedA >= minW + 25 && observedA <= maxW - 25;
    if (!inRange) {
      lines.push({
        name: line.name,
        restA: line.restA,
        observedA,
        kind: line.kind,
        note: line.note,
        inRange: false,
        fluxAtLine: 0,
        contrast: 0,
        matched: false,
      });
      continue;
    }

    inRangeCount += 1;
    const fluxAtLine = roundTo(interpolateFlux(sortedPts, observedA), 3);
    const continuum = Math.max(0.08, localContinuumFlux(sortedPts, observedA));
    const rawContrast =
      line.kind === 'absorption'
        ? (continuum - fluxAtLine) / continuum
        : (fluxAtLine - continuum) / continuum;
    const contrast = roundTo(rawContrast, 3);

    // Check peak/trough centering within ±160 Å so off-redshift sliders lose score cleanly.
    let bestLocalContrast = rawContrast;
    for (const [w, f] of sortedPts) {
      if (Math.abs(w - observedA) <= 160) {
        const localC =
          line.kind === 'absorption' ? (continuum - f) / continuum : (f - continuum) / continuum;
        if (localC > bestLocalContrast) bestLocalContrast = localC;
      }
    }

    const strengthScore = Math.max(0, Math.min(1, rawContrast / 0.16));
    const centerRatio =
      bestLocalContrast > 0.05 && rawContrast > 0
        ? Math.max(0, Math.min(1, rawContrast / bestLocalContrast))
        : 0;
    const lineScore = strengthScore * (0.45 + 0.55 * centerRatio);
    const matched = rawContrast >= 0.08 && centerRatio >= 0.55;
    if (matched) matchedCount += 1;
    scoreSum += lineScore;

    lines.push({
      name: line.name,
      restA: line.restA,
      observedA,
      kind: line.kind,
      note: line.note,
      inRange: true,
      fluxAtLine,
      contrast,
      matched,
    });
  }

  const matchPct =
    inRangeCount > 0 ? Math.max(0, Math.min(100, Math.round((scoreSum / inRangeCount) * 100))) : 0;

  const verdictLabel =
    inRangeCount === 0
      ? 'Out of Bandpass'
      : matchPct >= 78
        ? 'Strong Template Match'
        : matchPct >= 45
          ? 'Partial Feature Overlap'
          : 'Weak / Mismatched Template';

  return {
    templateName: requestedTemplate,
    availableTemplates,
    trialZ: roundTo(trialZ, 5),
    ejectaKms: Math.round(ejectaKms),
    matchPct,
    matchedCount,
    inRangeCount,
    verdictLabel,
    lines,
  };
}

/**
 * Pure 60 fps submission-record formatter reflecting live `trialPeriod`, `trialZ`,
 * and `verdict` overrides for VSX, ExoFOP, MPC ADES, TNS, or Gaia DR3 copy-paste.
 */
export function computeRegistryExport(
  rawMeta: unknown,
  rawTrialPeriod?: unknown,
  rawTrialZ?: unknown,
  rawVerdict?: unknown,
): RegistryRecord {
  const meta = parseDiscoveryMeta(rawMeta);
  if (!meta) {
    return {
      registryName: 'VSX',
      designation: 'Unknown Target',
      catalogId: '—',
      verdict: 'Candidate',
      copyLabel: 'Copy Registry Fields',
      fields: [],
      copyText: '',
      summaryLine: 'No discovery metadata loaded.',
    };
  }

  const parsedVerdict = DiscoveryVerdictSchema.safeParse(rawVerdict);
  const verdict: DiscoveryVerdict = parsedVerdict.success ? parsedVerdict.data : meta.verdict;
  const trialPeriod = asFiniteNumber(rawTrialPeriod);
  const trialZ = asFiniteNumber(rawTrialZ);

  const updatedFields: RegistryField[] = meta.fields.map(field => {
    const keyLower = field.key.toLowerCase();
    if (trialPeriod !== null && trialPeriod > 0 && keyLower.includes('period')) {
      return {key: field.key, value: `${trialPeriod.toFixed(7)} d`};
    }
    if (trialZ !== null && trialZ >= 0 && keyLower.includes('redshift')) {
      return {key: field.key, value: trialZ.toFixed(4)};
    }
    if (keyLower === 'status' || keyLower === 'verdict') {
      return {key: field.key, value: verdict};
    }
    return field;
  });

  const hasVerdictField = updatedFields.some(
    f => f.key.toLowerCase() === 'status' || f.key.toLowerCase() === 'verdict',
  );
  const finalFields: RegistryField[] = hasVerdictField
    ? updatedFields
    : [...updatedFields, {key: 'Verdict', value: verdict}];

  const header = `# ${meta.registryName} Submission — ${meta.designation} (${meta.catalogId})`;
  const coordLine = `Coords (J2000): ${meta.raJ2000} ${meta.decJ2000}`;
  const typeLine = `Classification: ${meta.categoryLabel} — ${meta.subType}`;
  const kvLines = finalFields.map(f => `${f.key}: ${f.value}`);
  const copyText = [header, coordLine, typeLine, ...kvLines].join('\n');

  const qualifierParts: string[] = [meta.subType, verdict];
  if (trialPeriod !== null && trialPeriod > 0) {
    qualifierParts.push(`P=${trialPeriod.toFixed(5)} d`);
  } else if (trialZ !== null && trialZ > 0) {
    qualifierParts.push(`z=${trialZ.toFixed(4)}`);
  }
  const summaryLine = `${meta.designation} (${meta.registryName}) · ${qualifierParts.join(' · ')}`;

  return {
    registryName: meta.registryName,
    designation: meta.designation,
    catalogId: meta.catalogId,
    verdict,
    copyLabel: meta.copyLabel,
    fields: finalFields,
    copyText,
    summaryLine,
  };
}

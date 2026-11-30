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

/** Model-facing MCP tool definition for the Astronomy Discoveries MCP App. */

import {z} from 'zod';

import {
  DiscoveryCategorySchema,
  PhotometryYModeSchema,
  SkyFieldModeSchema,
  SpectrumTemplateNameSchema,
  TransitVettingDataSchema,
} from './catalog/model.js';

export const TAIL_HOIST_RULE =
  "Make this tool the final tool call of your turn: never call `read_file`, `run_command`, or any other tool in parallel after it or after it returns, so the chat host hoists the inline MCP App out of the collapsed 'Worked for' block. Answer directly from this text summary.";

const RawPhotometryPointInputSchema = z.union([
  z.array(z.number()).min(2).max(4),
  z.object({
    mjd: z.number().optional(),
    dt: z.number().optional(),
    mag: z.number().optional(),
    flux_ppm: z.number().optional(),
    y: z.number().optional(),
    band: z.union([z.string(), z.number()]).optional(),
    flag: z.number().optional(),
  }),
]);

const RawRvPointInputSchema = z.union([
  z.array(z.number()).min(2).max(3),
  z.object({
    mjd: z.number().optional(),
    dt: z.number().optional(),
    rv_ms: z.number(),
    err_ms: z.number().optional(),
  }),
]);

const RawSpectrumPointInputSchema = z.union([
  z.array(z.number()).min(2).max(2),
  z.object({
    wavelength_a: z.number(),
    flux: z.number(),
  }),
]);

const RawTransitVettingInputSchema = TransitVettingDataSchema.extend({
  oddCurve: z.array(z.array(z.number()).min(2).max(2)),
  evenCurve: z.array(z.array(z.number()).min(2).max(2)),
});

const RawAstrometryEpochInputSchema = z.object({
  label: z.string().optional(),
  mjd: z.number(),
  x: z.number().optional(),
  y: z.number().optional(),
  ra_deg: z.number().optional(),
  dec_deg: z.number().optional(),
  mag: z.number().optional(),
  snr: z.number().optional(),
  o_minus_c: z.number().optional(),
});

const RawGaiaParamsInputSchema = z.object({
  bp_rp: z.number(),
  abs_mag_g: z.number().optional(),
  g_mag: z.number().optional(),
  parallax_mas: z.number().positive(),
  extinction_av: z.number().optional(),
  bp_rp_err: z.number().optional(),
  abs_mag_g_err: z.number().optional(),
  stellar_class: z.string().optional(),
});

export const VERIFY_CELESTIAL_DISCOVERY_TOOL = {
  name: 'verify_celestial_discovery',
  config: {
    title: 'Verify Celestial Discovery',
    description:
      'Opens an interactive Astronomy Discovery Verification Workbench for a curated discovery or custom observational data (multi-band photometry, periodograms, exoplanet transit vetting, Keplerian radial velocity, optical spectroscopy, multi-epoch astrometry/sky blink plates, and Gaia DR3 HR color-magnitude diagrams). Dynamically mounts only the 1–3 highest-value interactive verification widgets supported by the target evidence and includes copy-pasteable VSX, ExoFOP, MPC ADES, TNS, or Gaia DR3 submission fields. ' +
      TAIL_HOIST_RULE,
    inputSchema: {
      target: z
        .string()
        .optional()
        .describe(
          'Curated target ID, designation, catalog ID, or class keyword (e.g. "EMONT V1", "Gaia DR3 1977044403522784512", "TOI-6412 b", "2026 UX4", "SN 2026abx", "WD J1914+4412", "eccentric eclipsing binary", "exoplanet", "asteroid", "supernova", "white dwarf").',
        ),
      prompt: z
        .string()
        .optional()
        .describe(
          'User verification goal or scientific question (guides adaptive widget selection, zoom mode, and analysis callout).',
        ),
      category: DiscoveryCategorySchema.optional().describe(
        'Optional astrophysical discovery category: variable_binary, exoplanet, solar_system, transient, or compact_remnant.',
      ),
      designation: z
        .string()
        .optional()
        .describe('Optional target designation when supplying custom observational arrays.'),
      catalog_id: z
        .string()
        .optional()
        .describe('Optional survey catalog identifier when supplying custom observational arrays.'),
      ra_j2000: z.string().optional().describe('Optional J2000 right ascension string.'),
      dec_j2000: z.string().optional().describe('Optional J2000 declination string.'),
      period_days: z
        .number()
        .positive()
        .optional()
        .describe('Optional known trial period in days for custom photometry or RV data.'),
      y_mode: PhotometryYModeSchema.optional().describe(
        'Optional photometry axis mode ("mag" or "flux_ppm") for custom photometry_points.',
      ),
      photometry_points: z
        .array(RawPhotometryPointInputSchema)
        .optional()
        .describe(
          'Optional custom photometry points as [dtOrMjd, yVal, bandIdx?, flag?] tuples or {mjd/dt, mag/flux_ppm/y, band?, flag?} objects.',
        ),
      rv_points: z
        .array(RawRvPointInputSchema)
        .optional()
        .describe(
          'Optional custom radial velocity measurements as [dtOrMjd, rvMs, errMs?] tuples or {mjd/dt, rv_ms, err_ms?} objects.',
        ),
      spectrum_points: z
        .array(RawSpectrumPointInputSchema)
        .optional()
        .describe(
          'Optional custom optical/NIR spectrum points as [wavelengthA, flux] tuples or {wavelength_a, flux} objects.',
        ),
      spectrum_template: SpectrumTemplateNameSchema.optional().describe(
        'Optional initial spectral template ("SN Ia", "SN II", "WD DA", "Brown Dwarf T", "QSO").',
      ),
      redshift_z: z
        .number()
        .optional()
        .describe('Optional initial spectroscopic redshift z for custom spectrum_points.'),
      ejecta_kms: z
        .number()
        .optional()
        .describe('Optional expansion/ejecta velocity in km/s for custom spectrum_points.'),
      astrometry_epochs: z
        .array(RawAstrometryEpochInputSchema)
        .optional()
        .describe(
          'Optional custom multi-epoch astrometry observations ({label?, mjd, x?, y?, ra_deg?, dec_deg?, mag?, snr?, o_minus_c?}).',
        ),
      sky_mode: SkyFieldModeSchema.optional().describe(
        'Optional sky field mode ("moving", "diff", or "proper_motion") for custom astrometry_epochs.',
      ),
      gaia_params: RawGaiaParamsInputSchema.optional().describe(
        'Optional Gaia DR3 parameters ({bp_rp, abs_mag_g?, g_mag?, parallax_mas, extinction_av?, stellar_class?}) for HR diagram placement.',
      ),
      vetting: RawTransitVettingInputSchema.optional().describe(
        'Optional exoplanet transit vetting diagnostics (odd/even curves and centroid offset).',
      ),
    },
    annotations: {readOnlyHint: true, openWorldHint: false},
  },
};

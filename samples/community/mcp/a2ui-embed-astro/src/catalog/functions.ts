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

/** Client-side reactive catalog functions for the Astronomy Discoveries custom catalog. */

import {z} from 'zod';

import {createFunctionImplementation, spec, type FunctionImplementation} from '@a2ui/web_core/v1_0';

import {
  computeFoldedPhotometry,
  computeMatchedSpectrumLines,
  computeRegistryExport,
  computeRvFit,
} from './model.js';

/**
 * `foldPhotometry(photometry, trialPeriod, viewMode, activeBands)`:
 * phase-folds photometric observations at 60 fps and computes the binned phase curve
 * plus live Lafler-Kinman alignment dispersion (`scatterMag`, `alignmentPct`).
 */
export const foldPhotometry = createFunctionImplementation(
  {
    name: 'foldPhotometry',
    returnType: 'object',
    description:
      'Phase-folds multi-band photometry onto trialPeriod (or returns raw time-series), filters by activeBands, bins the light curve, and evaluates live alignment quality.',
    schema: spec(
      z
        .object({
          photometry: z
            .unknown()
            .describe('REF:#/$defs/DynamicValue|PhotometrySeries object from the data model.'),
          trialPeriod: z
            .unknown()
            .describe('REF:#/$defs/DynamicNumber|Trial orbital/pulsation period in days.')
            .optional(),
          viewMode: z
            .unknown()
            .describe('REF:#/$defs/DynamicString|Display mode: "folded" or "raw".')
            .optional(),
          activeBands: z
            .unknown()
            .describe(
              'REF:#/$defs/DynamicValue|Enabled filter band keys (string array or comma-separated string).',
            )
            .optional(),
        })
        .strict(),
      {required: ['photometry'], closure: 'unevaluatedProperties'},
    ),
  },
  args =>
    computeFoldedPhotometry(
      args['photometry'],
      args['trialPeriod'],
      args['viewMode'],
      args['activeBands'],
    ) as unknown as Record<string, unknown>,
);

/**
 * `evaluateRvFit(rv, trialPeriod)`:
 * phase-folds radial-velocity points onto `trialPeriod`, computes the theoretical
 * Keplerian RV curve, and evaluates live RMS (m/s) and reduced chi-squared.
 */
export const evaluateRvFit = createFunctionImplementation(
  {
    name: 'evaluateRvFit',
    returnType: 'object',
    description:
      'Phase-folds radial velocity observations onto trialPeriod, synthesizes the Keplerian orbit curve, and computes live RMS residuals in m/s.',
    schema: spec(
      z
        .object({
          rv: z
            .unknown()
            .describe('REF:#/$defs/DynamicValue|RadialVelocityData object from the data model.'),
          trialPeriod: z
            .unknown()
            .describe('REF:#/$defs/DynamicNumber|Trial orbital period in days.')
            .optional(),
        })
        .strict(),
      {required: ['rv'], closure: 'unevaluatedProperties'},
    ),
  },
  args => computeRvFit(args['rv'], args['trialPeriod']) as unknown as Record<string, unknown>,
);

/**
 * `matchSpectrumLines(spectrum, trialZ, ejectaKms, templateName)`:
 * Doppler-shifts astrophysical spectral templates by `(1 + trialZ) * (1 - ejectaKms / c)`
 * and scores live feature alignment against observed absorption/emission features.
 */
export const matchSpectrumLines = createFunctionImplementation(
  {
    name: 'matchSpectrumLines',
    returnType: 'object',
    description:
      'Shifts rest-frame spectral template lines by redshift trialZ and ejecta velocity ejectaKms and computes live feature-match percentage against the observed spectrum.',
    schema: spec(
      z
        .object({
          spectrum: z
            .unknown()
            .describe('REF:#/$defs/DynamicValue|SpectrumData object from the data model.'),
          trialZ: z
            .unknown()
            .describe('REF:#/$defs/DynamicNumber|Trial spectroscopic redshift z.')
            .optional(),
          ejectaKms: z
            .unknown()
            .describe('REF:#/$defs/DynamicNumber|Expansion/ejecta velocity in km/s (blueshift).')
            .optional(),
          templateName: z
            .unknown()
            .describe(
              'REF:#/$defs/DynamicString|Template key ("SN Ia", "SN II", "WD DA", "Brown Dwarf T", "QSO").',
            )
            .optional(),
        })
        .strict(),
      {required: ['spectrum'], closure: 'unevaluatedProperties'},
    ),
  },
  args =>
    computeMatchedSpectrumLines(
      args['spectrum'],
      args['trialZ'],
      args['ejectaKms'],
      args['templateName'],
    ) as unknown as Record<string, unknown>,
);

/**
 * `formatRegistryExport(meta, trialPeriod, trialZ, verdict)`:
 * live-formats the copy-pasteable VSX / ExoFOP / MPC ADES / TNS / Gaia DR3 submission record
 * incorporating the observer's current fine-tuned period, redshift, and verdict.
 */
export const formatRegistryExport = createFunctionImplementation(
  {
    name: 'formatRegistryExport',
    returnType: 'object',
    description:
      'Formats the live astronomical registry submission record (VSX, ExoFOP, MPC ADES, TNS, Gaia DR3) reflecting current trialPeriod, trialZ, and verdict.',
    schema: spec(
      z
        .object({
          meta: z
            .unknown()
            .describe('REF:#/$defs/DynamicValue|DiscoveryMeta object from the data model.'),
          trialPeriod: z
            .unknown()
            .describe('REF:#/$defs/DynamicNumber|Current fine-tuned period in days.')
            .optional(),
          trialZ: z
            .unknown()
            .describe('REF:#/$defs/DynamicNumber|Current fine-tuned spectroscopic redshift z.')
            .optional(),
          verdict: z
            .unknown()
            .describe(
              'REF:#/$defs/DynamicString|Current vetting verdict ("Confirmed", "Candidate", "Needs Vetting").',
            )
            .optional(),
        })
        .strict(),
      {required: ['meta'], closure: 'unevaluatedProperties'},
    ),
  },
  args =>
    computeRegistryExport(
      args['meta'],
      args['trialPeriod'],
      args['trialZ'],
      args['verdict'],
    ) as unknown as Record<string, unknown>,
);

/** Ordered list of all reactive client-side catalog functions for `astroCatalog`. */
export const ASTRO_FUNCTIONS: readonly FunctionImplementation[] = [
  foldPhotometry,
  evaluateRvFit,
  matchSpectrumLines,
  formatRegistryExport,
];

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
 * Custom A2UI v1.0 catalog for the Astronomy Discoveries Observatory Workbench
 * (`https://a2ui.org/samples/astro_discovery/v1/catalog.json`).
 * Zero `basicCatalog` components — 9 bespoke scientific visualization widgets
 * paired with 4 client-side 60 fps astrophysics evaluators.
 */

import {Catalog} from '@a2ui/web_core/v1_0';
import type {WebComponentImplementation} from '@a2ui/web_core/universal';

import {ASTRO_CATALOG_ID} from './catalog_id.js';
import {A2uiCatalogSubmissionBar} from './catalog_submission_bar.js';
import {ASTRO_FUNCTIONS} from './functions.js';
import {A2uiHrDiagramPlot} from './hr_diagram_plot.js';
import {A2uiObservatoryShell} from './observatory_shell.js';
import {A2uiPeriodogramPlot} from './periodogram_plot.js';
import {A2uiPhaseFoldExplorer} from './phase_fold_explorer.js';
import {A2uiRadialVelocityPlot} from './radial_velocity_plot.js';
import {A2uiSkyBlinkComparator} from './sky_blink_comparator.js';
import {A2uiSpectrumMatcher} from './spectrum_matcher.js';
import {A2uiTransitVettingPanel} from './transit_vetting_panel.js';

export {ASTRO_CATALOG_ID} from './catalog_id.js';
export {
  ASTRO_FUNCTIONS,
  evaluateRvFit,
  foldPhotometry,
  formatRegistryExport,
  matchSpectrumLines,
} from './functions.js';
export {
  computeFoldedPhotometry,
  computeMatchedSpectrumLines,
  computeRegistryExport,
  computeRvFit,
  DEFAULT_SPECTRUM_TEMPLATES,
  HARD_DATA_MODEL_LIMIT_BYTES,
  jsonByteLength,
  keplerianRvMs,
  MAX_ASTRO_DATA_MODEL_BYTES,
  parseDiscoveryMeta,
  parseEvaluatedRvFitResult,
  parseFoldedPhotometryResult,
  parseHrDiagramData,
  parseMatchedSpectrumResult,
  parsePeriodogramData,
  parsePhotometrySeries,
  parseRadialVelocityData,
  parseRegistryRecord,
  parseSkyFieldData,
  parseSpectrumData,
  parseTransitVettingData,
  positiveMod,
  solveKeplerAnomaly,
  SPEED_OF_LIGHT_KMS,
  type AstroDiscoveryData,
  type BinnedCurvePoint,
  type CentroidOffset,
  type DiscoveryCategory,
  type DiscoveryMeta,
  type DiscoveryVerdict,
  type EvaluatedRvFitResult,
  type FoldedPhotometryResult,
  type HostGalaxy,
  type HrDiagramData,
  type HrPeer,
  type HrPeerGroup,
  type MatchedSpectrumLine,
  type MatchedSpectrumResult,
  type ModalityFlags,
  type NeighborStar,
  type PeriodogramData,
  type PeriodogramMarker,
  type PeriodogramMarkerKind,
  type PeriodogramMethod,
  type PhotometryBand,
  type PhotometryPoint,
  type PhotometrySeries,
  type PhotometryViewMode,
  type PhotometryYMode,
  type RadialVelocityData,
  type RadialVelocityPoint,
  type RegistryField,
  type RegistryName,
  type RegistryRecord,
  type SkyEpoch,
  type SkyFieldData,
  type SkyFieldMode,
  type SpectrumData,
  type SpectrumLine,
  type SpectrumLineKind,
  type SpectrumTemplateName,
  type TransitShapeScore,
  type TransitVettingData,
  type VettingCheck,
  type VettingCheckStatus,
} from './model.js';

export {A2uiCatalogSubmissionBar, CatalogSubmissionBarApi} from './catalog_submission_bar.js';
export {A2uiHrDiagramPlot, HrDiagramPlotApi} from './hr_diagram_plot.js';
export {A2uiObservatoryShell, ObservatoryShellApi} from './observatory_shell.js';
export {A2uiPeriodogramPlot, PeriodogramPlotApi} from './periodogram_plot.js';
export {A2uiPhaseFoldExplorer, PhaseFoldExplorerApi} from './phase_fold_explorer.js';
export {A2uiRadialVelocityPlot, RadialVelocityPlotApi} from './radial_velocity_plot.js';
export {A2uiSkyBlinkComparator, SkyBlinkComparatorApi} from './sky_blink_comparator.js';
export {A2uiSpectrumMatcher, SpectrumMatcherApi} from './spectrum_matcher.js';
export {A2uiTransitVettingPanel, TransitVettingPanelApi} from './transit_vetting_panel.js';

/** Ordered list of all 9 custom astronomy visualization components. */
export const ASTRO_COMPONENTS: readonly WebComponentImplementation[] = [
  A2uiObservatoryShell,
  A2uiPhaseFoldExplorer,
  A2uiPeriodogramPlot,
  A2uiTransitVettingPanel,
  A2uiRadialVelocityPlot,
  A2uiSpectrumMatcher,
  A2uiSkyBlinkComparator,
  A2uiHrDiagramPlot,
  A2uiCatalogSubmissionBar,
];

/** Authoritative catalog usage guidelines preserved into `dist/a2ui-app.catalog.json`. */
export const ASTRO_CATALOG_INSTRUCTIONS = [
  'Always root surfaces in ObservatoryShell (id="root") with a CatalogSubmissionBar footer bound to formatRegistryExport(/meta, /trialPeriod, /trialZ, /verdict).',
  'Only mount body widgets whose observational modality exists in /modalities: PhaseFoldExplorer requires /photometry, PeriodogramPlot requires /periodogram, TransitVettingPanel requires /vetting, RadialVelocityPlot requires /rv, SpectrumMatcher requires /spectrum, SkyBlinkComparator requires /skyField, HrDiagramPlot requires /hrDiagram.',
  'Select only the 1-3 highest-value body widgets for the target class and observer goal so the surface fits cleanly within 720px.',
  'Wire reactive catalog functions for 60 fps updates: foldPhotometry(/photometry, /trialPeriod, /viewMode, /activeBands), evaluateRvFit(/rv, /trialPeriod), matchSpectrumLines(/spectrum, /trialZ, /ejectaKms, /templateName), and formatRegistryExport(/meta, /trialPeriod, /trialZ, /verdict).',
].join(' ');

export const astroCatalog = new Catalog<WebComponentImplementation>(
  ASTRO_CATALOG_ID,
  '1.0',
  [...ASTRO_COMPONENTS],
  [...ASTRO_FUNCTIONS],
  {
    schemaUri: 'https://json-schema.org/draft/2020-12/schema',
    schemaId: ASTRO_CATALOG_ID,
    title: 'A2UI Astronomy Discovery Custom Catalog',
    description:
      'Custom A2UI v1.0 scientific observatory widgets and 60 fps astrophysics evaluators for verifying astronomical discoveries.',
    instructions: ASTRO_CATALOG_INSTRUCTIONS,
  },
);

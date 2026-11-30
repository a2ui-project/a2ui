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
 * Authoritative surface `dataModel` builder, model-facing text summary generator,
 * and evidence-driven deterministic fallback composer for Astronomy Discoveries.
 *
 * Guarantees every composed surface fits strictly under `12 KiB`, contains zero
 * `path` keys, and mounts ONLY widgets whose modality slices exist in the data.
 */

import {
  computeFoldedPhotometry,
  computeMatchedSpectrumLines,
  computeRvFit,
  HARD_DATA_MODEL_LIMIT_BYTES,
  jsonByteLength,
  MAX_ASTRO_DATA_MODEL_BYTES,
  type AstroDiscoveryData,
} from '../catalog/model.js';
import {
  buildInitialDataModel,
  compactDiscoveryForBudget,
  type AstroSurfaceDataModel,
} from '../domain/analyzer.js';
import {TAIL_HOIST_RULE} from '../tools.js';
import {
  bind,
  call,
  component,
  createSurfaceMessages,
  event,
  type A2uiComponent,
  type A2uiMessage,
} from './a2ui.js';

export interface ComposeAstroOptions {
  readonly surfaceId?: string;
  readonly prompt?: string;
}

export interface ComposedAstroView {
  readonly surfaceId: string;
  readonly compositionSource: string;
  readonly text: string;
  readonly a2ui: A2uiMessage[];
}

export type AstroServerDataModel = AstroSurfaceDataModel & {
  readonly statusNote: string;
};

export interface PreparedAstroData {
  readonly surfaceId: string;
  readonly discovery: AstroDiscoveryData;
  readonly dataModel: AstroServerDataModel;
}

export function defaultSurfaceIdFor(discovery: AstroDiscoveryData): string {
  const slug = discovery.id
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return `astro_${slug || 'target'}`;
}

export function buildDefaultStatusNote(discovery: AstroDiscoveryData): string {
  const {meta, photometry, spectrum, skyField, hrDiagram} = discovery;
  if (photometry?.bestPeriodDays) {
    return `${meta.registryName} ready · P = ${photometry.bestPeriodDays.toFixed(5)} d · Fine-tune or lock verdict`;
  }
  if (spectrum && skyField?.mode === 'diff') {
    return `${meta.registryName} ready · z = ${spectrum.restZ.toFixed(4)} (${spectrum.defaultTemplate}) · ${skyField.motionRateLabel}`;
  }
  if (skyField && !photometry && !hrDiagram) {
    return `${meta.registryName} ready · ${skyField.epochs.length} epochs · ${skyField.motionRateLabel} (RMS ${skyField.rmsArcsec}")`;
  }
  if (hrDiagram && spectrum) {
    return `${meta.registryName} ready · ${hrDiagram.regionLabel} (${hrDiagram.distancePc} pc) · ${spectrum.defaultTemplate}`;
  }
  return `${meta.registryName} submission ready · ${meta.subType} (${meta.verdict})`;
}

export function buildShellSubtitle(discovery: AstroDiscoveryData): string {
  const {meta, photometry, rv, spectrum, skyField, hrDiagram} = discovery;
  const parts: string[] = [meta.subType];
  if (photometry?.bestPeriodDays) {
    parts.push(`P = ${photometry.bestPeriodDays.toFixed(5)} d`);
  } else if (photometry) {
    parts.push(photometry.baselineLabel);
  }
  if (rv) {
    parts.push(`${rv.minMassLabel}`);
  }
  if (spectrum) {
    parts.push(`${spectrum.defaultTemplate} · z = ${spectrum.restZ.toFixed(4)}`);
  }
  if (skyField) {
    parts.push(skyField.motionRateLabel);
  }
  if (hrDiagram && parts.length < 3) {
    parts.push(`${hrDiagram.distancePc} pc`);
  }
  return parts.slice(0, 3).join(' · ');
}

/**
 * Builds the authoritative, `<= 12 KiB` surface `dataModel` (combining
 * `buildInitialDataModel(discovery)` with `statusNote`).
 */
export function prepareAstroDataModel(
  discovery: AstroDiscoveryData,
  options: ComposeAstroOptions = {},
): PreparedAstroData {
  const surfaceId = options.surfaceId ?? defaultSurfaceIdFor(discovery);
  const statusNote = buildDefaultStatusNote(discovery);

  let safeDiscovery = compactDiscoveryForBudget(discovery, MAX_ASTRO_DATA_MODEL_BYTES - 256);
  let base = buildInitialDataModel(safeDiscovery);
  let dataModel: AstroServerDataModel = {...base, statusNote};

  if (jsonByteLength(dataModel) > HARD_DATA_MODEL_LIMIT_BYTES) {
    safeDiscovery = compactDiscoveryForBudget(safeDiscovery, MAX_ASTRO_DATA_MODEL_BYTES - 1_400);
    base = buildInitialDataModel(safeDiscovery);
    dataModel = {...base, statusNote};
  }

  const finalBytes = jsonByteLength(dataModel);
  if (finalBytes > HARD_DATA_MODEL_LIMIT_BYTES) {
    throw new Error(
      `Astro dataModel (${finalBytes}B) exceeded ${HARD_DATA_MODEL_LIMIT_BYTES}B budget.`,
    );
  }

  return {surfaceId, discovery: safeDiscovery, dataModel};
}

/**
 * Formats a concise, accurate, model-facing text summary of the discovery and
 * rendered verification widgets (always ending with `TAIL_HOIST_RULE`).
 */
export function buildAstroSummaryText(
  discovery: AstroDiscoveryData,
  componentTypes: readonly string[],
  compositionSource = 'deterministic fallback',
): string {
  const {meta, modalities, photometry, periodogram, vetting, rv, spectrum, skyField, hrDiagram} =
    discovery;
  const uniqueComponents = [...new Set(componentTypes)].join(', ');
  const activeModalities = Object.entries(modalities)
    .filter(([, enabled]) => enabled)
    .map(([key]) => key.replace(/^has/, ''))
    .join(', ');

  const evidenceLines: string[] = [
    `- Target: ${meta.designation} (${meta.catalogId}) · ${meta.categoryLabel} — ${meta.subType} · J2000 ${meta.raJ2000} ${meta.decJ2000} · Verdict: ${meta.verdict}.`,
  ];

  if (photometry) {
    const folded = computeFoldedPhotometry(
      photometry,
      photometry.bestPeriodDays,
      photometry.bestPeriodDays ? 'folded' : 'raw',
    );
    if (photometry.bestPeriodDays) {
      evidenceLines.push(
        `- Photometry (${photometry.baselineLabel}, ${photometry.points.length} pts): P = ${photometry.bestPeriodDays.toFixed(7)} d (${folded.alignmentPct}% phase lock, scatter ${folded.scatterLabel}${photometry.secondaryPhase !== null ? `, eccentric secondary @ phase ${photometry.secondaryPhase}` : ''}).`,
      );
    } else {
      evidenceLines.push(
        `- Photometry (${photometry.baselineLabel}, ${photometry.points.length} pts): non-periodic light curve (${photometry.phaseHint}).`,
      );
    }
  }

  if (periodogram) {
    evidenceLines.push(
      `- Periodogram (${periodogram.method}): best peak P = ${periodogram.bestPeriodDays.toFixed(5)} d (${periodogram.fapLabel}).`,
    );
  }

  if (vetting) {
    evidenceLines.push(
      `- Transit Vetting: ${vetting.shapeScore}, odd ${vetting.oddDepthPpm} ppm vs even ${vetting.evenDepthPpm} ppm (Δ = ${vetting.depthDeltaSigma}σ), centroid offset ${Math.hypot(vetting.centroidOffsetArcsec.dx, vetting.centroidOffsetArcsec.dy).toFixed(2)}" (${vetting.centroidOffsetArcsec.sigma}σ).`,
    );
  }

  if (rv) {
    const fit = computeRvFit(rv, rv.periodDays);
    evidenceLines.push(
      `- Radial Velocity (${rv.instrument}, ${rv.points.length} pts): K = ${rv.semiAmplitudeMs} m/s, e = ${rv.eccentricity}, ${rv.minMassLabel}, RMS = ${fit.rmsMs} m/s (${fit.fitQualityLabel}).`,
    );
  }

  if (spectrum) {
    const match = computeMatchedSpectrumLines(
      spectrum,
      spectrum.restZ,
      spectrum.ejectaVelocityKms,
      spectrum.defaultTemplate,
    );
    evidenceLines.push(
      `- Spectroscopy (${spectrum.instrument}): matched ${match.templateName} at z = ${spectrum.restZ.toFixed(4)}${spectrum.ejectaVelocityKms > 0 ? `, v_ej = ${spectrum.ejectaVelocityKms} km/s` : ''} (${match.matchPct}% line match, ${match.matchedCount}/${match.inRangeCount} features).`,
    );
  }

  if (skyField) {
    evidenceLines.push(
      `- Astrometry / Sky Plate (${skyField.mode}, ${skyField.epochs.length} epochs, FOV ${skyField.fovArcsec}"): ${skyField.motionRateLabel} @ PA ${skyField.paDeg}°, RMS ${skyField.rmsArcsec}".`,
    );
  }

  if (hrDiagram) {
    evidenceLines.push(
      `- Gaia DR3 HR Diagram: ${hrDiagram.stellarClass} (${hrDiagram.regionLabel}), BP-RP = ${hrDiagram.bpRp}, M_G = ${hrDiagram.absMagG}, distance ${hrDiagram.distancePc} pc (ϖ = ${hrDiagram.parallaxMas} mas).`,
    );
  }

  return [
    `Rendered Astronomy Discovery Workbench for ${meta.designation} (${meta.catalogId}, ${meta.registryName}) using custom catalog components: ${uniqueComponents}.`,
    `Composition: ${compositionSource}.`,
    `Available evidence modalities: ${activeModalities}.`,
    discovery.summary,
    ...evidenceLines,
    TAIL_HOIST_RULE,
  ].join('\n');
}

function buildPhotometryComponent(
  id: string,
  discovery: AstroDiscoveryData,
  initialZoom: 'two_cycle' | 'primary' | 'secondary' | 'raw',
  showOddEven: boolean,
  title: string,
): A2uiComponent {
  const hasPeriod = discovery.photometry?.bestPeriodDays !== null;
  const props: Record<string, unknown> = {
    photometry: bind('/photometry'),
    folded: call('foldPhotometry', {
      photometry: bind('/photometry'),
      ...(hasPeriod ? {trialPeriod: bind('/trialPeriod')} : {}),
      viewMode: bind('/viewMode'),
      activeBands: bind('/activeBands'),
    }),
    viewMode: bind('/viewMode'),
    activeBands: bind('/activeBands'),
    initialZoom,
    title,
  };
  if (hasPeriod) {
    props['trialPeriod'] = bind('/trialPeriod');
    props['lockPeriodAction'] = event('lock_best_period', {
      targetId: bind('/id'),
      trialPeriod: bind('/trialPeriod'),
    });
  }
  if (showOddEven) {
    props['showOddEven'] = true;
  }
  return component(id, 'PhaseFoldExplorer', props);
}

function buildSubmissionBarComponent(discovery: AstroDiscoveryData): A2uiComponent {
  const hasPeriod = Boolean(discovery.photometry?.bestPeriodDays || discovery.rv?.periodDays);
  const hasSpectrum = discovery.modalities.hasSpectrum;
  return component('submission_bar', 'CatalogSubmissionBar', {
    registryExport: call('formatRegistryExport', {
      meta: bind('/meta'),
      ...(hasPeriod ? {trialPeriod: bind('/trialPeriod')} : {}),
      ...(hasSpectrum ? {trialZ: bind('/trialZ')} : {}),
      verdict: bind('/verdict'),
    }),
    verdict: bind('/verdict'),
    statusNote: bind('/statusNote'),
    lockVerdictAction: event('set_verdict', {
      targetId: bind('/id'),
      verdict: bind('/verdict'),
      ...(hasPeriod ? {trialPeriod: bind('/trialPeriod')} : {}),
      ...(hasSpectrum ? {trialZ: bind('/trialZ')} : {}),
    }),
    followUpLabel: `Draft ${discovery.meta.registryName} Report`,
    followUpAction: event('draft_discovery_report', {
      designation: bind('/meta/designation'),
      catalogId: bind('/meta/catalogId'),
      registryName: bind('/meta/registryName'),
      verdict: bind('/verdict'),
    }),
  });
}

/**
 * Deterministic evidence-driven fallback composer covering all 5 discovery classes
 * and arbitrary custom user-supplied observational modalities.
 */
export function composeAstroDiscoveryView(
  discovery: AstroDiscoveryData,
  options: ComposeAstroOptions = {},
): ComposedAstroView {
  const prepared = prepareAstroDataModel(discovery, options);
  const {surfaceId, discovery: safe, dataModel} = prepared;
  const {modalities, meta} = safe;
  const prompt = options.prompt ?? '';

  const askHr = /\b(hr|cmd|gaia|stellar\s+class|color[- ]?magnitude|parallax|distance)\b/i.test(
    prompt,
  );
  const askHostDiff = /\b(host|galaxy|offset|subtract|diff|blink|cutout|astrometr)\b/i.test(prompt);
  const askPeriodogram = /\b(periodogram|bls|lomb|pdm|alias|harmonic)\b/i.test(prompt);

  const bodyComponents: A2uiComponent[] = [];
  let callout = '';

  switch (meta.category) {
    case 'variable_binary': {
      if (modalities.hasPhotometry) {
        bodyComponents.push(
          buildPhotometryComponent(
            'phase_explorer',
            safe,
            safe.photometry?.bestPeriodDays ? 'two_cycle' : 'raw',
            false,
            `${safe.photometry?.baselineLabel ?? 'Photometry'} Phase-Folded Light Curve`,
          ),
        );
      }
      if (modalities.hasPeriodogram) {
        bodyComponents.push(
          component('periodogram_plot', 'PeriodogramPlot', {
            periodogram: bind('/periodogram'),
            trialPeriod: bind('/trialPeriod'),
            title: `${safe.periodogram?.method ?? 'Period'} Power Spectrum & Alias Check`,
          }),
        );
      }
      if (askHr && modalities.hasHrDiagram && bodyComponents.length < 3) {
        bodyComponents.push(
          component('hr_plot', 'HrDiagramPlot', {
            hrDiagram: bind('/hrDiagram'),
            title: 'Gaia DR3 Color-Magnitude Placement',
          }),
        );
      }
      callout =
        'Mounted 2-cycle phase fold and periodogram to verify eclipse sharpness, eccentric secondary offset, and harmonic aliases.';
      break;
    }

    case 'exoplanet': {
      if (modalities.hasPhotometry) {
        bodyComponents.push(
          buildPhotometryComponent(
            'phase_explorer',
            safe,
            'primary',
            true,
            `${safe.photometry?.baselineLabel ?? 'Transit'} Primary Fold (Odd/Even)`,
          ),
        );
      }
      if (modalities.hasVetting) {
        bodyComponents.push(
          component('transit_vetting', 'TransitVettingPanel', {
            vetting: bind('/vetting'),
            title: 'Odd/Even Depth & Centroid False-Positive Vetting',
          }),
        );
      }
      if (modalities.hasRv && bodyComponents.length < 3) {
        bodyComponents.push(
          component('rv_plot', 'RadialVelocityPlot', {
            rv: bind('/rv'),
            rvFit: call('evaluateRvFit', {
              rv: bind('/rv'),
              trialPeriod: bind('/trialPeriod'),
            }),
            trialPeriod: bind('/trialPeriod'),
            title: `${safe.rv?.instrument ?? 'Spectrograph'} Keplerian RV Confirmation`,
          }),
        );
      } else if (askPeriodogram && modalities.hasPeriodogram && bodyComponents.length < 3) {
        bodyComponents.push(
          component('periodogram_plot', 'PeriodogramPlot', {
            periodogram: bind('/periodogram'),
            trialPeriod: bind('/trialPeriod'),
            title: 'BLS Transit Search Periodogram',
          }),
        );
      }
      callout =
        'Mounted zoomed primary transit fold, odd/even centroid vetting, and Keplerian RV fit to confirm a planetary mass companion.';
      break;
    }

    case 'solar_system': {
      if (modalities.hasSkyField) {
        bodyComponents.push(
          component('sky_blink', 'SkyBlinkComparator', {
            skyField: bind('/skyField'),
            blinkEpochIdx: bind('/blinkEpochIdx'),
            initialOverlay: 'blink',
            title: `Multi-Epoch Sky Blinker (${safe.skyField?.motionRateLabel ?? 'Moving Target'})`,
          }),
        );
      }
      callout =
        'Mounted multi-epoch sky blink comparator only — linear sky motion and sub-arcsecond O-C residuals are the sole evidence required for MPC ADES.';
      break;
    }

    case 'transient': {
      if (askHostDiff && modalities.hasSkyField) {
        bodyComponents.push(
          component('sky_blink', 'SkyBlinkComparator', {
            skyField: bind('/skyField'),
            blinkEpochIdx: bind('/blinkEpochIdx'),
            initialOverlay: 'diff',
            title: 'Host Galaxy Difference-Image Subtraction',
          }),
        );
        if (modalities.hasSpectrum) {
          bodyComponents.push(
            component('spectrum_matcher', 'SpectrumMatcher', {
              spectrum: bind('/spectrum'),
              matched: call('matchSpectrumLines', {
                spectrum: bind('/spectrum'),
                trialZ: bind('/trialZ'),
                ejectaKms: bind('/ejectaKms'),
                templateName: bind('/templateName'),
              }),
              trialZ: bind('/trialZ'),
              ejectaKms: bind('/ejectaKms'),
              templateName: bind('/templateName'),
              title: `${safe.spectrum?.instrument ?? 'Optical'} Classification Spectrum`,
            }),
          );
        }
        callout =
          'Mounted host-galaxy difference image and optical spectrum to verify clean nuclear offset and Type Ia ejecta lines.';
      } else {
        if (modalities.hasPhotometry) {
          bodyComponents.push(
            buildPhotometryComponent(
              'phase_explorer',
              safe,
              'raw',
              false,
              `${safe.photometry?.baselineLabel ?? 'Explosive'} Multi-Band Light Curve`,
            ),
          );
        }
        if (modalities.hasSpectrum) {
          bodyComponents.push(
            component('spectrum_matcher', 'SpectrumMatcher', {
              spectrum: bind('/spectrum'),
              matched: call('matchSpectrumLines', {
                spectrum: bind('/spectrum'),
                trialZ: bind('/trialZ'),
                ejectaKms: bind('/ejectaKms'),
                templateName: bind('/templateName'),
              }),
              trialZ: bind('/trialZ'),
              ejectaKms: bind('/ejectaKms'),
              templateName: bind('/templateName'),
              title: `${safe.spectrum?.instrument ?? 'Optical'} Spectral Line Matcher`,
            }),
          );
        }
        callout =
          'Mounted raw explosive light curve and optical spectrum matcher to inspect rise/decline evolution and Doppler-shifted diagnostic lines.';
      }
      break;
    }

    case 'compact_remnant': {
      if (modalities.hasHrDiagram) {
        bodyComponents.push(
          component('hr_plot', 'HrDiagramPlot', {
            hrDiagram: bind('/hrDiagram'),
            title: 'Gaia DR3 Color-Magnitude Diagram',
          }),
        );
      }
      if (modalities.hasSkyField) {
        bodyComponents.push(
          component('sky_blink', 'SkyBlinkComparator', {
            skyField: bind('/skyField'),
            blinkEpochIdx: bind('/blinkEpochIdx'),
            initialOverlay: 'composite',
            title: 'Multi-Year Proper Motion Track',
          }),
        );
      }
      if (modalities.hasSpectrum) {
        bodyComponents.push(
          component('spectrum_matcher', 'SpectrumMatcher', {
            spectrum: bind('/spectrum'),
            matched: call('matchSpectrumLines', {
              spectrum: bind('/spectrum'),
              trialZ: bind('/trialZ'),
              ejectaKms: bind('/ejectaKms'),
              templateName: bind('/templateName'),
            }),
            trialZ: bind('/trialZ'),
            ejectaKms: bind('/ejectaKms'),
            templateName: bind('/templateName'),
            title: `${safe.spectrum?.instrument ?? 'Optical'} Atmospheric Line Verification`,
          }),
        );
      }
      callout =
        'Mounted Gaia HR cooling track, multi-year proper motion track, and atmospheric spectrum — omitting photometry since no light curve is needed.';
      break;
    }
  }

  // Generic safety fallback for arbitrary custom modality combinations that yielded 0 widgets
  if (bodyComponents.length === 0) {
    if (modalities.hasPhotometry) {
      bodyComponents.push(
        buildPhotometryComponent(
          'phase_explorer',
          safe,
          safe.photometry?.bestPeriodDays ? 'two_cycle' : 'raw',
          false,
          'Photometric Light Curve',
        ),
      );
    }
    if (modalities.hasSkyField && bodyComponents.length < 3) {
      bodyComponents.push(
        component('sky_blink', 'SkyBlinkComparator', {
          skyField: bind('/skyField'),
          blinkEpochIdx: bind('/blinkEpochIdx'),
          initialOverlay: safe.skyField?.mode === 'diff' ? 'diff' : 'blink',
          title: 'Multi-Epoch Sky Plate',
        }),
      );
    }
    if (modalities.hasSpectrum && bodyComponents.length < 3) {
      bodyComponents.push(
        component('spectrum_matcher', 'SpectrumMatcher', {
          spectrum: bind('/spectrum'),
          matched: call('matchSpectrumLines', {
            spectrum: bind('/spectrum'),
            trialZ: bind('/trialZ'),
            ejectaKms: bind('/ejectaKms'),
            templateName: bind('/templateName'),
          }),
          trialZ: bind('/trialZ'),
          ejectaKms: bind('/ejectaKms'),
          templateName: bind('/templateName'),
          title: 'Optical Spectrum Matcher',
        }),
      );
    }
    if (modalities.hasHrDiagram && bodyComponents.length < 3) {
      bodyComponents.push(
        component('hr_plot', 'HrDiagramPlot', {
          hrDiagram: bind('/hrDiagram'),
          title: 'Gaia DR3 HR Diagram',
        }),
      );
    }
    if (modalities.hasRv && bodyComponents.length < 3) {
      bodyComponents.push(
        component('rv_plot', 'RadialVelocityPlot', {
          rv: bind('/rv'),
          rvFit: call('evaluateRvFit', {
            rv: bind('/rv'),
            trialPeriod: bind('/trialPeriod'),
          }),
          trialPeriod: bind('/trialPeriod'),
          title: 'Radial Velocity Fit',
        }),
      );
    }
    callout =
      'Mounted evidence-backed verification panels matching the supplied observational data.';
  }

  const components: A2uiComponent[] = [
    component('root', 'ObservatoryShell', {
      meta: bind('/meta'),
      verdict: bind('/verdict'),
      subtitle: buildShellSubtitle(safe),
      callout,
      children: bodyComponents.map(c => c.id),
      footer: 'submission_bar',
    }),
    ...bodyComponents,
    buildSubmissionBarComponent(safe),
  ];

  const compositionSource = 'deterministic fallback';
  return {
    surfaceId,
    compositionSource,
    text: buildAstroSummaryText(
      safe,
      components.map(c => c.component),
      compositionSource,
    ),
    a2ui: createSurfaceMessages({
      surfaceId,
      sendDataModel: true,
      components,
      dataModel: dataModel as unknown as Record<string, unknown>,
    }),
  };
}

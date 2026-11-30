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
 * `RadialVelocityPlot`: phase-folded Keplerian spectroscopic radial-velocity curve
 * with m/s error bars, systemic velocity zero-line, quadrature markers (0.25 / 0.75),
 * and live telemetry (`K`, `e`, `M sin i`, live `RMS m/s`, `χ²_red`) reacting at 60 fps
 * to the shared `/trialPeriod`.
 */

import {css, html, nothing, svg} from 'lit';
import {z} from 'zod';

import {
  A2uiLitElement,
  type ComponentApi,
  DynamicNumberSchema,
  DynamicStringSchema,
  DynamicValueSchema,
  spec,
} from '@a2ui/web_core/v1_0';

import {
  computeRvFit,
  parseEvaluatedRvFitResult,
  parseRadialVelocityData,
  type EvaluatedRvFitResult,
} from './model.js';
import {
  asFiniteNum,
  ASTRO_SHARED_CSS,
  clamp,
  mapLinear,
  niceTicks,
  OBSERVATORY_AXIS_TEXT,
  OBSERVATORY_GRID,
} from './shared.js';

export const RadialVelocityPlotApi = {
  name: 'RadialVelocityPlot',
  schema: spec(
    z
      .object({
        rv: DynamicValueSchema.describe(
          'REF:#/$defs/DynamicValue|RadialVelocityData object from /rv.',
        ),
        rvFit: DynamicValueSchema.describe(
          'REF:#/$defs/DynamicValue|Reactive evaluateRvFit(rv, trialPeriod) output with foldedPoints, modelCurve, rmsMs, and reducedChi2.',
        ),
        trialPeriod: DynamicNumberSchema.describe(
          'REF:#/$defs/DynamicNumber|Shared trial orbital period in days bound to /trialPeriod.',
        ).optional(),
        title: DynamicStringSchema.describe(
          'REF:#/$defs/DynamicString|Optional heading override.',
        ).optional(),
      })
      .describe(
        'Phase-folded Keplerian radial-velocity orbit curve with m/s error bars, quadrature phase markers, and live RMS / reduced chi-squared telemetry.',
      )
      .strict(),
    {mixins: [], required: ['rv', 'rvFit']},
  ),
} satisfies ComponentApi;

const SVG_W = 640;
const SVG_H = 104;
const PAD_L = 44;
const PAD_R = 12;
const PAD_T = 12;
const PAD_B = 22;
const PLOT_W = SVG_W - PAD_L - PAD_R;
const PLOT_H = SVG_H - PAD_T - PAD_B;

export class A2uiRadialVelocityPlotElement extends A2uiLitElement<typeof RadialVelocityPlotApi> {
  static readonly tagName = 'astro-radial-velocity-plot';

  static override styles = [
    ASTRO_SHARED_CSS,
    css`
      .arv__metrics {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        flex-wrap: wrap;
      }
      .arv__chip {
        display: inline-flex;
        align-items: center;
        padding: 1px 6px;
        border-radius: 5px;
        font-size: 9.5px;
        font-weight: 700;
        background: light-dark(#f1f5f9, #101622);
        color: var(--astro-text);
        border: 1px solid var(--astro-panel-border);
        white-space: nowrap;
      }
    `,
  ];

  protected override readonly api = RadialVelocityPlotApi;

  override render() {
    const props = this.controller?.props as Record<string, unknown> | undefined;
    if (!props) return nothing;

    const rv = parseRadialVelocityData(props['rv']);
    if (!rv) return nothing;

    const parsedFit = parseEvaluatedRvFitResult(props['rvFit']);
    const boundPeriod = asFiniteNum(props['trialPeriod']);
    const fit: EvaluatedRvFitResult = parsedFit ?? computeRvFit(rv, boundPeriod);

    const compact = Boolean(this.closest('[data-compact-pair]'));
    const svgW = compact ? 336 : SVG_W;
    const svgH = compact ? 114 : SVG_H;
    const padL = compact ? 38 : PAD_L;
    const plotW = svgW - padL - PAD_R;
    const plotH = svgH - PAD_T - PAD_B;

    const title =
      typeof props['title'] === 'string' && props['title'].trim().length > 0
        ? props['title'].trim()
        : `Radial Velocity · ${rv.instrument}`;

    // Determine symmetric Y bounds covering both model curve and data ± error bars
    let absMax = Math.max(10, rv.semiAmplitudeMs * 1.25);
    for (const [, v, err] of fit.foldedPoints) {
      absMax = Math.max(absMax, Math.abs(v) + err + 6);
    }
    const yMin = -absMax;
    const yMax = absMax;

    const mapX = (phi: number): number => mapLinear(phi, 0, 1, padL, padL + plotW);
    const mapY = (v: number): number => mapLinear(v, yMax, yMin, PAD_T, PAD_T + plotH);

    const modelPath = fit.modelCurve
      .map(
        ([phi, v], idx) =>
          `${idx === 0 ? 'M' : 'L'}${mapX(phi).toFixed(1)},${clamp(mapY(v), PAD_T, PAD_T + plotH).toFixed(1)}`,
      )
      .join(' ');

    const yTicks = niceTicks(yMin, yMax, 4);
    const xTicks = [0, 0.25, 0.5, 0.75, 1.0];
    const fitTone = fit.reducedChi2 <= 2.2 ? 'green' : fit.reducedChi2 <= 8 ? 'amber' : 'rose';

    return html`
      <div class="astro-card" role="region" aria-label=${title}>
        <div class="astro-card__head">
          <div class="astro-card__title-wrap">
            <span class="astro-card__title">${title}</span>
          </div>
          <div class="arv__metrics">
            <span class="arv__chip astro-mono">K=${fit.semiAmplitudeMs.toFixed(1)} m/s</span>
            <span class="arv__chip astro-mono">e=${fit.eccentricity.toFixed(2)}</span>
            <span class="arv__chip astro-mono">
              γ=${rv.gammaKms >= 0 ? '+' : ''}${rv.gammaKms.toFixed(1)} km/s
            </span>
            ${fit.minMassLabel
              ? html`<span class="arv__chip astro-mono">M sin i=${fit.minMassLabel}</span>`
              : nothing}
            <span class="astro-badge astro-badge--${fitTone} astro-mono" data-rv-rms>
              RMS ${fit.rmsMs.toFixed(2)} m/s · χ²=${fit.reducedChi2.toFixed(2)}
            </span>
          </div>
        </div>

        <div class="astro-canvas-wrap">
          <svg
            class="astro-svg"
            viewBox="0 0 ${svgW} ${svgH}"
            role="img"
            aria-label=${`${title} Keplerian curve, RMS ${fit.rmsMs.toFixed(2)} m/s`}
          >
            ${yTicks.map(t => {
              const y = mapY(t);
              if (y < PAD_T - 1 || y > PAD_T + plotH + 1) return nothing;
              return svg`
                <line x1=${padL} y1=${y} x2=${padL + plotW} y2=${y} stroke=${OBSERVATORY_GRID} stroke-width="1" />
                <text x=${padL - 4} y=${y + 3} fill=${OBSERVATORY_AXIS_TEXT} font-size="8.5" font-family="ui-monospace, Menlo, monospace" text-anchor="end">${Math.round(t)}</text>
              `;
            })}
            ${xTicks.map(t => {
              const x = mapX(t);
              const isQuad = t === 0.25 || t === 0.75;
              return svg`
                <line
                  x1=${x}
                  y1=${PAD_T}
                  x2=${x}
                  y2=${PAD_T + plotH}
                  stroke=${isQuad ? '#38bdf8' : OBSERVATORY_GRID}
                  stroke-opacity=${isQuad ? '0.35' : '1'}
                  stroke-width="1"
                  stroke-dasharray=${isQuad ? '3 3' : ''}
                />
                <text x=${x} y=${PAD_T + plotH + 11} fill=${OBSERVATORY_AXIS_TEXT} font-size="8.5" font-family="ui-monospace, Menlo, monospace" text-anchor="middle">${t.toFixed(2)}</text>
              `;
            })}

            <!-- Zero systemic velocity dashed reference -->
            <line
              x1=${padL}
              y1=${mapY(0)}
              x2=${padL + plotW}
              y2=${mapY(0)}
              stroke="#475569"
              stroke-width="1"
              stroke-dasharray="4 3"
            />

            <!-- Keplerian model curve -->
            <path
              d=${modelPath}
              fill="none"
              stroke="#60a5fa"
              stroke-width="1.8"
              stroke-linejoin="round"
            />

            <!-- Observed RV measurements with ±error bars -->
            ${fit.foldedPoints.map(([phi, v, err]) => {
              const x = mapX(phi);
              const y = clamp(mapY(v), PAD_T, PAD_T + plotH);
              const yTop = clamp(mapY(v + err), PAD_T, PAD_T + plotH);
              const yBot = clamp(mapY(v - err), PAD_T, PAD_T + plotH);
              return svg`
                <g>
                  <line x1=${x} y1=${yTop} x2=${x} y2=${yBot} stroke="#94a3b8" stroke-width="1.1" />
                  <line x1=${x - 2.5} y1=${yTop} x2=${x + 2.5} y2=${yTop} stroke="#94a3b8" stroke-width="1" />
                  <line x1=${x - 2.5} y1=${yBot} x2=${x + 2.5} y2=${yBot} stroke="#94a3b8" stroke-width="1" />
                  <circle cx=${x.toFixed(1)} cy=${y.toFixed(1)} r="2.7" fill="#f472b6" stroke="#0d1017" stroke-width="0.7" />
                </g>
              `;
            })}

            <text
              x="10"
              y=${PAD_T + plotH / 2}
              fill=${OBSERVATORY_AXIS_TEXT}
              font-size="8"
              font-family="system-ui, sans-serif"
              text-anchor="middle"
              transform="rotate(-90 10 ${PAD_T + plotH / 2})"
            >
              RV (m/s)
            </text>
          </svg>
        </div>
      </div>
    `;
  }
}

export const A2uiRadialVelocityPlot = {
  ...RadialVelocityPlotApi,
  tagName: A2uiRadialVelocityPlotElement.tagName,
  element: A2uiRadialVelocityPlotElement,
};

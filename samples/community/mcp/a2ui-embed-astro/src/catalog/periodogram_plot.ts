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
 * `PeriodogramPlot`: compact Lomb-Scargle / BLS / PDM power spectrum chart with
 * clickable best-period, harmonic (`P/2`, `2P`), and alias markers plus a live
 * `/trialPeriod` cursor synced at 60 fps with `PhaseFoldExplorer` and `RadialVelocityPlot`.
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

import {parsePeriodogramData, type PeriodogramMarker} from './model.js';
import {
  asFiniteNum,
  ASTRO_SHARED_CSS,
  clamp,
  mapLinear,
  niceTicks,
  OBSERVATORY_AXIS_TEXT,
  OBSERVATORY_GRID,
  writeBoundProp,
} from './shared.js';

export const PeriodogramPlotApi = {
  name: 'PeriodogramPlot',
  schema: spec(
    z
      .object({
        periodogram: DynamicValueSchema.describe(
          'REF:#/$defs/DynamicValue|PeriodogramData object from /periodogram.',
        ),
        trialPeriod: DynamicNumberSchema.describe(
          'REF:#/$defs/DynamicNumber|Writable shared trial period in days bound to /trialPeriod.',
        ).optional(),
        title: DynamicStringSchema.describe(
          'REF:#/$defs/DynamicString|Optional heading override.',
        ).optional(),
      })
      .describe(
        'Compact Lomb-Scargle, BLS, or PDM power spectrum with clickable peak and harmonic markers that immediately re-fold light-curve and RV plots.',
      )
      .strict(),
    {mixins: [], required: ['periodogram']},
  ),
} satisfies ComponentApi;

const SVG_W = 640;
const SVG_H = 100;
const PAD_L = 42;
const PAD_R = 12;
const PAD_T = 13;
const PAD_B = 22;
const PLOT_W = SVG_W - PAD_L - PAD_R;
const PLOT_H = SVG_H - PAD_T - PAD_B;

function markerColor(kind: PeriodogramMarker['kind']): string {
  if (kind === 'best') return '#22c55e';
  if (kind === 'alias') return '#a855f7';
  return '#f59e0b';
}

export class A2uiPeriodogramPlotElement extends A2uiLitElement<typeof PeriodogramPlotApi> {
  static readonly tagName = 'astro-periodogram-plot';

  static override styles = [
    ASTRO_SHARED_CSS,
    css`
      .aper__peaks {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        flex-wrap: wrap;
      }
      .aper__peak {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        padding: 1.5px 6.5px;
        border-radius: 999px;
        border: 1px solid var(--astro-panel-border);
        background: light-dark(#f8fafc, #0f1520);
        color: var(--astro-text);
        font: inherit;
        font-size: 9.5px;
        font-weight: 700;
        cursor: pointer;
        white-space: nowrap;
        transition:
          border-color 110ms ease,
          background-color 110ms ease;
      }
      .aper__peak:hover {
        border-color: var(--astro-accent);
      }
      .aper__peak--active {
        background: light-dark(#dbeafe, rgba(56, 189, 248, 0.2));
        border-color: light-dark(#2563eb, #38bdf8);
        color: light-dark(#1d4ed8, #7dd3fc);
      }
      .aper__peak-dot {
        width: 6px;
        height: 6px;
        border-radius: 50%;
      }
      .aper__svg {
        cursor: pointer;
      }
    `,
  ];

  protected override readonly api = PeriodogramPlotApi;

  private selectPeriod(periodDays: number, props: Record<string, unknown>): void {
    if (!Number.isFinite(periodDays) || periodDays <= 0) return;
    writeBoundProp(this, props, 'setTrialPeriod', '/trialPeriod', periodDays);
    this.requestUpdate();
  }

  private handleCanvasClick(
    evt: MouseEvent,
    points: readonly (readonly [number, number])[],
    xMin: number,
    xMax: number,
    svgW: number,
    plotW: number,
    props: Record<string, unknown>,
  ): void {
    const svgEl = evt.currentTarget as SVGSVGElement | null;
    if (!svgEl || points.length === 0) return;
    const rect = svgEl.getBoundingClientRect();
    if (rect.width <= 0) return;
    const svgX = ((evt.clientX - rect.left) / rect.width) * svgW;
    if (svgX < PAD_L || svgX > PAD_L + plotW) return;
    const clickedP = mapLinear(svgX, PAD_L, PAD_L + plotW, xMin, xMax);
    let nearest = points[0]![0];
    let bestDist = Math.abs(nearest - clickedP);
    for (const [p] of points) {
      const d = Math.abs(p - clickedP);
      if (d < bestDist) {
        bestDist = d;
        nearest = p;
      }
    }
    this.selectPeriod(nearest, props);
  }

  override render() {
    const props = this.controller?.props as Record<string, unknown> | undefined;
    if (!props) return nothing;

    const data = parsePeriodogramData(props['periodogram']);
    if (!data || data.points.length === 0) return nothing;

    const compact = Boolean(this.closest('[data-compact-pair]'));
    const svgW = compact ? 340 : SVG_W;
    const svgH = compact ? 116 : SVG_H;
    const plotW = svgW - PAD_L - PAD_R;
    const plotH = svgH - PAD_T - PAD_B;

    const activePeriod = asFiniteNum(props['trialPeriod']) ?? data.bestPeriodDays;
    const title =
      typeof props['title'] === 'string' && props['title'].trim().length > 0
        ? props['title'].trim()
        : `${data.method} Periodogram`;

    const sorted = [...data.points].sort((a, b) => a[0] - b[0]);
    const xMin = sorted[0]![0];
    const xMax = Math.max(xMin + 0.1, sorted[sorted.length - 1]![0]);
    const yMin = 0;
    let yMax = 0;
    for (const [, pow] of sorted) {
      if (pow > yMax) yMax = pow;
    }
    yMax = yMax > 0 ? yMax * 1.12 : 1;

    const mapX = (p: number): number => mapLinear(p, xMin, xMax, PAD_L, PAD_L + plotW);
    const mapY = (pow: number): number => mapLinear(pow, yMax, yMin, PAD_T, PAD_T + plotH);

    const linePath = sorted
      .map(
        ([p, pow], idx) =>
          `${idx === 0 ? 'M' : 'L'}${mapX(p).toFixed(1)},${clamp(mapY(pow), PAD_T, PAD_T + plotH).toFixed(1)}`,
      )
      .join(' ');
    const areaPath = `${linePath} L${mapX(sorted[sorted.length - 1]![0]).toFixed(1)},${(PAD_T + plotH).toFixed(1)} L${mapX(sorted[0]![0]).toFixed(1)},${(PAD_T + plotH).toFixed(1)} Z`;

    const xTicks = niceTicks(xMin, xMax, compact ? 4 : 6);
    const yTicks = niceTicks(yMin, yMax, 3);
    const gradId = `${this.domId}-pgrad`;
    const activeInRange = activePeriod >= xMin && activePeriod <= xMax;

    return html`
      <div class="astro-card" role="region" aria-label=${title}>
        <div class="astro-card__head">
          <div class="astro-card__title-wrap">
            <span class="astro-card__title">${title}</span>
            <span class="astro-badge astro-badge--blue astro-mono">${data.fapLabel}</span>
          </div>
          <div class="aper__peaks" role="group" aria-label="Periodogram candidate peaks">
            ${data.markers.map(marker => {
              const isSelected =
                Math.abs(activePeriod - marker.periodDays) / Math.max(1e-6, marker.periodDays) <
                0.005;
              const col = markerColor(marker.kind);
              return html`
                <button
                  type="button"
                  class="aper__peak astro-mono ${isSelected ? 'aper__peak--active' : ''}"
                  aria-pressed=${isSelected ? 'true' : 'false'}
                  data-peak-period=${marker.periodDays}
                  @click=${() => this.selectPeriod(marker.periodDays, props)}
                >
                  <span class="aper__peak-dot" style="background:${col}" aria-hidden="true"></span>
                  ${marker.label}: ${marker.periodDays.toFixed(compact ? 2 : 4)}d
                </button>
              `;
            })}
          </div>
        </div>

        <div class="astro-canvas-wrap">
          <svg
            class="astro-svg aper__svg"
            viewBox="0 0 ${svgW} ${svgH}"
            role="img"
            aria-label=${`${title}, peak at ${data.bestPeriodDays} days`}
            @click=${(e: MouseEvent) =>
              this.handleCanvasClick(e, sorted, xMin, xMax, svgW, plotW, props)}
          >
            <defs>
              <linearGradient id=${gradId} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stop-color="#38bdf8" stop-opacity="0.34" />
                <stop offset="100%" stop-color="#38bdf8" stop-opacity="0.02" />
              </linearGradient>
            </defs>

            ${yTicks.map(t => {
              const y = mapY(t);
              if (y < PAD_T - 1 || y > PAD_T + plotH + 1) return nothing;
              const lbl = yMax <= 2 ? t.toFixed(1) : `${Math.round(t)}`;
              return svg`
                <line x1=${PAD_L} y1=${y} x2=${PAD_L + plotW} y2=${y} stroke=${OBSERVATORY_GRID} stroke-width="1" />
                <text x=${PAD_L - 5} y=${y + 3} fill=${OBSERVATORY_AXIS_TEXT} font-size="8.5" font-family="ui-monospace, Menlo, monospace" text-anchor="end">${lbl}</text>
              `;
            })}
            ${xTicks.map(t => {
              const x = mapX(t);
              if (x < PAD_L - 1 || x > PAD_L + plotW + 1) return nothing;
              return svg`
                <line x1=${x} y1=${PAD_T} x2=${x} y2=${PAD_T + plotH} stroke=${OBSERVATORY_GRID} stroke-width="1" />
                <text x=${x} y=${PAD_T + plotH + 11} fill=${OBSERVATORY_AXIS_TEXT} font-size="8.5" font-family="ui-monospace, Menlo, monospace" text-anchor="middle">${t.toFixed(1)}d</text>
              `;
            })}

            <path d=${areaPath} fill="url(#${gradId})" />
            <path
              d=${linePath}
              fill="none"
              stroke="#38bdf8"
              stroke-width="1.5"
              stroke-linejoin="round"
            />

            ${data.markers.map(marker => {
              if (marker.periodDays < xMin || marker.periodDays > xMax) return nothing;
              const x = mapX(marker.periodDays);
              const col = markerColor(marker.kind);
              return svg`
                <g
                  role="button"
                  tabindex="0"
                  aria-label=${`Select ${marker.label} period ${marker.periodDays} days`}
                  @click=${(e: Event) => {
                    e.stopPropagation();
                    this.selectPeriod(marker.periodDays, props);
                  }}
                >
                  <line x1=${x} y1=${PAD_T} x2=${x} y2=${PAD_T + plotH} stroke=${col} stroke-width="1.2" stroke-dasharray="3 2.5" />
                  <rect x=${x - 8} y=${PAD_T} width="16" height=${plotH} fill="transparent" />
                  <text x=${x} y=${PAD_T - 2.5} fill=${col} font-size="8.5" font-weight="700" font-family="ui-monospace, Menlo, monospace" text-anchor="middle">${marker.label}</text>
                </g>
              `;
            })}
            ${activeInRange
              ? svg`
                  <line
                    x1=${mapX(activePeriod)}
                    y1=${PAD_T}
                    x2=${mapX(activePeriod)}
                    y2=${PAD_T + plotH}
                    stroke="#f8fafc"
                    stroke-width="1.4"
                  />
                  <circle cx=${mapX(activePeriod)} cy=${PAD_T + 3} r="2.6" fill="#f8fafc" />
                `
              : nothing}

            <text
              x="10"
              y=${PAD_T + plotH / 2}
              fill=${OBSERVATORY_AXIS_TEXT}
              font-size="8"
              font-family="system-ui, sans-serif"
              text-anchor="middle"
              transform="rotate(-90 10 ${PAD_T + plotH / 2})"
            >
              ${data.powerLabel}
            </text>
          </svg>
        </div>
      </div>
    `;
  }
}

export const A2uiPeriodogramPlot = {
  ...PeriodogramPlotApi,
  tagName: A2uiPeriodogramPlotElement.tagName,
  element: A2uiPeriodogramPlotElement,
};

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
 * `TransitVettingPanel`: crisp 2-column exoplanet false-positive vetting diagnostic
 * comparing Odd vs. Even transit depths (left SVG) and Photocenter Centroid Shift
 * bullseye against background contaminant stars (right SVG), plus compact vetting checks.
 */

import {css, html, nothing, svg} from 'lit';
import {z} from 'zod';

import {
  A2uiLitElement,
  type ComponentApi,
  DynamicStringSchema,
  DynamicValueSchema,
  spec,
} from '@a2ui/web_core/v1_0';

import {parseTransitVettingData, type VettingCheckStatus} from './model.js';
import {
  ASTRO_SHARED_CSS,
  clamp,
  mapLinear,
  OBSERVATORY_AXIS_TEXT,
  OBSERVATORY_GRID,
} from './shared.js';

export const TransitVettingPanelApi = {
  name: 'TransitVettingPanel',
  schema: spec(
    z
      .object({
        vetting: DynamicValueSchema.describe(
          'REF:#/$defs/DynamicValue|TransitVettingData object from /vetting.',
        ),
        title: DynamicStringSchema.describe(
          'REF:#/$defs/DynamicString|Optional heading override.',
        ).optional(),
      })
      .describe(
        'Two-column exoplanet transit false-positive vetting panel: odd vs. even transit depth overlay, photocenter centroid shift bullseye, and vetting checklist pills.',
      )
      .strict(),
    {mixins: [], required: ['vetting']},
  ),
} satisfies ComponentApi;

const W = 304;
const H = 98;

function statusGlyph(status: VettingCheckStatus): string {
  if (status === 'pass') return '✓';
  if (status === 'warn') return '⚠';
  return '✕';
}

function statusTone(status: VettingCheckStatus): 'green' | 'amber' | 'rose' {
  if (status === 'pass') return 'green';
  if (status === 'warn') return 'amber';
  return 'rose';
}

export class A2uiTransitVettingPanelElement extends A2uiLitElement<typeof TransitVettingPanelApi> {
  static readonly tagName = 'astro-transit-vetting-panel';

  static override styles = [
    ASTRO_SHARED_CSS,
    css`
      .atvp__meta {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        flex-wrap: wrap;
      }
      .atvp__grid {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 7px;
      }
      @media (max-width: 560px) {
        .atvp__grid {
          grid-template-columns: 1fr;
        }
      }
      .atvp__subpanel {
        display: flex;
        flex-direction: column;
        gap: 3px;
        min-width: 0;
      }
      .atvp__subhead {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 4px;
        font-size: 9.5px;
        font-weight: 700;
        color: var(--astro-muted);
      }
      .atvp__checks {
        display: flex;
        align-items: center;
        gap: 3px;
        flex-wrap: wrap;
      }
      .atvp__check {
        display: inline-flex;
        align-items: center;
        gap: 3px;
        padding: 1px 5px;
        border-radius: 5px;
        font-size: 9px;
        font-weight: 600;
        border: 1px solid transparent;
        white-space: nowrap;
      }
      .atvp__check--green {
        background: light-dark(#dcfce7, rgba(34, 197, 94, 0.12));
        color: light-dark(#15803d, #86efac);
        border-color: light-dark(#bbf7d0, rgba(34, 197, 94, 0.28));
      }
      .atvp__check--amber {
        background: light-dark(#fef3c7, rgba(245, 158, 11, 0.14));
        color: light-dark(#b45309, #fcd34d);
        border-color: light-dark(#fde68a, rgba(245, 158, 11, 0.3));
      }
      .atvp__check--rose {
        background: light-dark(#fee2e2, rgba(239, 68, 68, 0.14));
        color: light-dark(#b91c1c, #fca5a5);
        border-color: light-dark(#fecaca, rgba(239, 68, 68, 0.3));
      }
    `,
  ];

  protected override readonly api = TransitVettingPanelApi;

  override render() {
    const props = this.controller?.props as Record<string, unknown> | undefined;
    if (!props) return nothing;

    const v = parseTransitVettingData(props['vetting']);
    if (!v) return nothing;

    const compact = Boolean(this.closest('[data-compact-pair]'));
    const svgW = compact ? 184 : W;
    const svgH = compact ? 92 : H;

    const title =
      typeof props['title'] === 'string' && props['title'].trim().length > 0
        ? props['title'].trim()
        : compact
          ? 'Transit Vetting'
          : 'Transit False-Positive Vetting';

    const isPlanetary = v.shapeScore.startsWith('U-shaped');
    const depthTone = v.depthDeltaSigma <= 2 ? 'green' : v.depthDeltaSigma <= 3 ? 'amber' : 'rose';

    // --- Left panel: Odd vs Even Transit Depth ---
    const padL = compact ? 30 : 36;
    const padR = 6;
    const padT = 10;
    const padB = 16;
    const pw = svgW - padL - padR;
    const ph = svgH - padT - padB;

    const allCurvePts = [...v.oddCurve, ...v.evenCurve];
    let xMin = -3;
    let xMax = 3;
    let yMin = -Math.max(v.oddDepthPpm, v.evenDepthPpm) * 1.2;
    let yMax = 550;
    if (allCurvePts.length > 0) {
      xMin = Math.min(...allCurvePts.map(p => p[0]));
      xMax = Math.max(...allCurvePts.map(p => p[0]));
      yMin = Math.min(yMin, ...allCurvePts.map(p => p[1])) - 180;
      yMax = Math.max(yMax, ...allCurvePts.map(p => p[1])) + 180;
    }
    const lx = (h: number): number => mapLinear(h, xMin, xMax, padL, padL + pw);
    const ly = (ppm: number): number => mapLinear(ppm, yMax, yMin, padT, padT + ph);

    const buildPath = (pts: readonly (readonly [number, number])[]): string =>
      pts
        .map(
          ([h, ppm], idx) =>
            `${idx === 0 ? 'M' : 'L'}${lx(h).toFixed(1)},${clamp(ly(ppm), padT, padT + ph).toFixed(1)}`,
        )
        .join(' ');

    const oddPath = buildPath(v.oddCurve);
    const evenPath = buildPath(v.evenCurve);

    // --- Right panel: Centroid Bullseye ---
    const cx = compact ? svgW * 0.42 : svgW * 0.44;
    const cy = svgH * 0.5;
    const maxR = Math.min(cx - 14, svgH / 2 - 9);
    const offsetR = Math.hypot(v.centroidOffsetArcsec.dx, v.centroidOffsetArcsec.dy);
    const fieldHalfArcsec = Math.max(2.3, v.centroidOffsetArcsec.err * 4.5, offsetR * 2.2);
    const scalePx = maxR / fieldHalfArcsec;
    const r1s = clamp(v.centroidOffsetArcsec.err * scalePx, 4, maxR * 0.85);
    const r3s = clamp(v.centroidOffsetArcsec.err * 3 * scalePx, 10, maxR * 0.96);
    const centX = cx + clamp(v.centroidOffsetArcsec.dx * scalePx, -maxR, maxR);
    const centY = cy - clamp(v.centroidOffsetArcsec.dy * scalePx, -maxR, maxR);
    const centroidColor = v.centroidOffsetArcsec.sigma <= 2.5 ? '#22c55e' : '#f59e0b';

    return html`
      <div class="astro-card" role="region" aria-label=${title}>
        <div class="astro-card__head">
          <div class="astro-card__title-wrap">
            <span class="astro-card__title">${title}</span>
            <span class="astro-badge astro-badge--${isPlanetary ? 'green' : 'amber'}">
              ${v.shapeScore}
            </span>
          </div>
          <div class="atvp__meta">
            <span class="astro-badge astro-badge--${depthTone} astro-mono">
              Δ=${v.depthDeltaSigma.toFixed(2)}σ
            </span>
            ${!compact
              ? html`
                  <span class="astro-badge astro-badge--neutral astro-mono">
                    T₁₄=${v.durationHours.toFixed(2)}h · τ/T=${v.ingressRatio.toFixed(2)}
                  </span>
                `
              : nothing}
          </div>
        </div>

        <div class="atvp__grid">
          <div class="atvp__subpanel">
            <div class="atvp__subhead">
              <span>${compact ? 'Odd/Even' : 'Odd vs. Even Transit Depth'}</span>
              <span class="astro-mono">
                <span style="color:#22d3ee">●${v.oddDepthPpm}</span>/<span style="color:#f59e0b"
                  >${v.evenDepthPpm}</span
                >
              </span>
            </div>
            <div class="astro-canvas-wrap">
              <svg
                class="astro-svg"
                viewBox="0 0 ${svgW} ${svgH}"
                role="img"
                aria-label="Odd versus even transit depth overlay"
              >
                <line
                  x1=${padL}
                  y1=${ly(0)}
                  x2=${padL + pw}
                  y2=${ly(0)}
                  stroke="#334155"
                  stroke-width="1"
                  stroke-dasharray="3 2.5"
                />
                <line
                  x1=${padL}
                  y1=${ly(-v.oddDepthPpm)}
                  x2=${padL + pw}
                  y2=${ly(-v.oddDepthPpm)}
                  stroke=${OBSERVATORY_GRID}
                  stroke-width="1"
                />
                <line
                  x1=${lx(0)}
                  y1=${padT}
                  x2=${lx(0)}
                  y2=${padT + ph}
                  stroke=${OBSERVATORY_GRID}
                  stroke-width="1"
                  stroke-dasharray="2 2"
                />

                <text
                  x=${padL - 3}
                  y=${ly(0) + 3}
                  fill=${OBSERVATORY_AXIS_TEXT}
                  font-size="8"
                  font-family="ui-monospace, Menlo, monospace"
                  text-anchor="end"
                >
                  0
                </text>
                <text
                  x=${padL - 3}
                  y=${ly(-v.oddDepthPpm) + 3}
                  fill=${OBSERVATORY_AXIS_TEXT}
                  font-size="8"
                  font-family="ui-monospace, Menlo, monospace"
                  text-anchor="end"
                >
                  -${v.oddDepthPpm}
                </text>

                ${[-2, 0, 2].map(hr =>
                  hr >= xMin && hr <= xMax
                    ? svg`
                        <text x=${lx(hr)} y=${svgH - 3} fill=${OBSERVATORY_AXIS_TEXT} font-size="8" font-family="ui-monospace, Menlo, monospace" text-anchor="middle">${hr > 0 ? `+${hr}h` : `${hr}h`}</text>
                      `
                    : nothing,
                )}

                <path
                  d=${oddPath}
                  fill="none"
                  stroke="#22d3ee"
                  stroke-width="1.6"
                  stroke-linejoin="round"
                />
                <path
                  d=${evenPath}
                  fill="none"
                  stroke="#f59e0b"
                  stroke-width="1.4"
                  stroke-dasharray="4 2"
                  stroke-linejoin="round"
                />
                ${v.oddCurve.map(
                  ([h, ppm]) => svg`
                    <circle cx=${lx(h).toFixed(1)} cy=${clamp(ly(ppm), padT, padT + ph).toFixed(1)} r="1.5" fill="#22d3ee" />
                  `,
                )}
                ${v.evenCurve.map(
                  ([h, ppm]) => svg`
                    <circle cx=${lx(h).toFixed(1)} cy=${clamp(ly(ppm), padT, padT + ph).toFixed(1)} r="1.3" fill="#f59e0b" />
                  `,
                )}
              </svg>
            </div>
          </div>

          <div class="atvp__subpanel">
            <div class="atvp__subhead">
              <span>${compact ? 'Centroid' : 'Photocenter Centroid Shift'}</span>
              <span class="astro-mono">
                ${offsetR.toFixed(2)}" (${v.centroidOffsetArcsec.sigma.toFixed(1)}σ)
              </span>
            </div>
            <div class="astro-canvas-wrap">
              <svg
                class="astro-svg"
                viewBox="0 0 ${svgW} ${svgH}"
                role="img"
                aria-label=${`Photocenter centroid shift ${offsetR.toFixed(2)} arcsec`}
              >
                <line
                  x1=${cx - maxR - 5}
                  y1=${cy}
                  x2=${cx + maxR + 5}
                  y2=${cy}
                  stroke=${OBSERVATORY_GRID}
                  stroke-width="1"
                />
                <line
                  x1=${cx}
                  y1=${cy - maxR - 4}
                  x2=${cx}
                  y2=${cy + maxR + 4}
                  stroke=${OBSERVATORY_GRID}
                  stroke-width="1"
                />
                <circle cx=${cx} cy=${cy} r=${maxR} fill="none" stroke="#1e293b" stroke-width="1" />
                <circle
                  cx=${cx}
                  cy=${cy}
                  r=${r3s}
                  fill="rgba(56, 189, 248, 0.05)"
                  stroke="#38bdf8"
                  stroke-opacity="0.45"
                  stroke-width="1"
                  stroke-dasharray="3 2.5"
                />
                <circle
                  cx=${cx}
                  cy=${cy}
                  r=${r1s}
                  fill="rgba(34, 197, 94, 0.09)"
                  stroke="#22c55e"
                  stroke-opacity="0.6"
                  stroke-width="1"
                  stroke-dasharray="2 2"
                />

                <text
                  x=${cx + r3s + 2}
                  y=${cy - 3}
                  fill="#38bdf8"
                  font-size="7.5"
                  font-family="ui-monospace, Menlo, monospace"
                >
                  3σ
                </text>
                <text
                  x=${cx + r1s + 2}
                  y=${cy + 8}
                  fill="#4ade80"
                  font-size="7.5"
                  font-family="ui-monospace, Menlo, monospace"
                >
                  1σ
                </text>

                <!-- Target star crosshair -->
                <line
                  x1=${cx - 5}
                  y1=${cy}
                  x2=${cx + 5}
                  y2=${cy}
                  stroke="#e2e8f0"
                  stroke-width="1.2"
                />
                <line
                  x1=${cx}
                  y1=${cy - 5}
                  x2=${cx}
                  y2=${cy + 5}
                  stroke="#e2e8f0"
                  stroke-width="1.2"
                />

                <!-- Background neighbor stars (scaled or edge-clamped directional indicator) -->
                ${v.neighbors.map(nb => {
                  const dist = Math.hypot(nb.dx, nb.dy);
                  const inside = dist <= fieldHalfArcsec * 0.96;
                  const angle = Math.atan2(-nb.dy, nb.dx);
                  const nx = inside ? cx + nb.dx * scalePx : cx + Math.cos(angle) * (maxR + 3);
                  const ny = inside ? cy - nb.dy * scalePx : cy + Math.sin(angle) * (maxR + 3);
                  return svg`
                    <g>
                      <circle cx=${nx.toFixed(1)} cy=${ny.toFixed(1)} r=${inside ? '2.2' : '1.8'} fill="#f472b6" fill-opacity=${inside ? '0.85' : '0.55'} />
                      ${
                        inside && !compact
                          ? svg`<text x=${nx + 4} y=${ny + 2.5} fill="#cbd5e1" font-size="7.5" font-family="ui-monospace, Menlo, monospace">${nb.label} (${dist.toFixed(1)}")</text>`
                          : nothing
                      }
                    </g>
                  `;
                })}

                <!-- Measured centroid offset dot & vector -->
                <line
                  x1=${cx}
                  y1=${cy}
                  x2=${centX}
                  y2=${centY}
                  stroke=${centroidColor}
                  stroke-width="1.4"
                />
                <circle
                  cx=${centX}
                  cy=${centY}
                  r="3.2"
                  fill=${centroidColor}
                  stroke="#0d1017"
                  stroke-width="1"
                />

                <!-- Right-side compact legend inside SVG -->
                <text
                  x=${svgW - 5}
                  y="14"
                  fill=${OBSERVATORY_AXIS_TEXT}
                  font-size="7.5"
                  font-family="ui-monospace, Menlo, monospace"
                  text-anchor="end"
                >
                  ±${fieldHalfArcsec.toFixed(1)}"
                </text>
                <text
                  x=${svgW - 5}
                  y="25"
                  fill="#94a3b8"
                  font-size="7.5"
                  font-family="ui-monospace, Menlo, monospace"
                  text-anchor="end"
                >
                  Ap ${v.apertureArcsec.toFixed(0)}"
                </text>
                <text
                  x=${svgW - 5}
                  y=${svgH - 6}
                  fill="#f472b6"
                  font-size="7.5"
                  font-family="ui-monospace, Menlo, monospace"
                  text-anchor="end"
                >
                  ● BG (${v.neighbors.length})
                </text>
              </svg>
            </div>
          </div>
        </div>

        ${v.checks.length > 0
          ? html`
              <div class="atvp__checks" role="list" aria-label="Vetting checklist">
                ${v.checks.map(chk => {
                  const tone = statusTone(chk.status);
                  return html`
                    <span
                      class="atvp__check atvp__check--${tone}"
                      role="listitem"
                      title=${chk.detail}
                    >
                      <span>${statusGlyph(chk.status)}</span>
                      <span>${chk.name}</span>
                    </span>
                  `;
                })}
              </div>
            `
          : nothing}
      </div>
    `;
  }
}

export const A2uiTransitVettingPanel = {
  ...TransitVettingPanelApi,
  tagName: A2uiTransitVettingPanelElement.tagName,
  element: A2uiTransitVettingPanelElement,
};

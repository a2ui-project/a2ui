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
 * `HrDiagramPlot`: Gaia DR3 Color-Magnitude Diagram (`M_G` inverted vs `BP - RP`)
 * featuring translucent Main Sequence, Giant Branch, RR Lyrae Instability Strip,
 * White Dwarf Cooling Track, and Brown Dwarf locus regions, benchmark peers, target
 * uncertainty crosshairs, and an interactive local Extinction `A_V` dereddening slider.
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

import {parseHrDiagramData, type HrPeerGroup} from './model.js';
import {
  ASTRO_SHARED_CSS,
  clamp,
  mapLinear,
  OBSERVATORY_AXIS_TEXT,
  OBSERVATORY_GRID,
} from './shared.js';

export const HrDiagramPlotApi = {
  name: 'HrDiagramPlot',
  schema: spec(
    z
      .object({
        hrDiagram: DynamicValueSchema.describe(
          'REF:#/$defs/DynamicValue|HrDiagramData object from /hrDiagram.',
        ),
        title: DynamicStringSchema.describe(
          'REF:#/$defs/DynamicString|Optional heading override.',
        ).optional(),
      })
      .describe(
        'Gaia DR3 Color-Magnitude (H-R) diagram plotting absolute magnitude M_G vs BP-RP color with astrophysical locus bands, benchmark peers, and interactive extinction A_V dereddening.',
      )
      .strict(),
    {mixins: [], required: ['hrDiagram']},
  ),
} satisfies ComponentApi;

const SVG_W = 640;
const SVG_H = 124;
const PAD_L = 40;
const PAD_R = 12;
const PAD_T = 10;
const PAD_B = 22;
const PLOT_W = SVG_W - PAD_L - PAD_R;
const PLOT_H = SVG_H - PAD_T - PAD_B;

const X_MIN = -0.5;
const X_MAX = 4.2;
const Y_MIN = -2.0; // Brightest at top
const Y_MAX = 17.0; // Faintest at bottom

// Gaia DR3 extinction coefficients (A_G / A_V and E(BP-RP) / A_V)
const GAIA_E_BPRP_PER_AV = 0.415;
const GAIA_AG_PER_AV = 0.859;

const ANCHOR_LABELS = new Set(['G2V (Sun)', 'K2III', 'RR Lyr', 'Mid DA', 'L2']);

function peerColor(group: HrPeerGroup): string {
  switch (group) {
    case 'ms':
      return '#60a5fa';
    case 'giant':
      return '#fbbf24';
    case 'rrlyr':
      return '#c084fc';
    case 'wd':
      return '#22d3ee';
    case 'bd':
      return '#fb7185';
  }
}

export class A2uiHrDiagramPlotElement extends A2uiLitElement<typeof HrDiagramPlotApi> {
  static readonly tagName = 'astro-hr-diagram-plot';

  static override styles = [
    ASTRO_SHARED_CSS,
    css`
      .ahr__right {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        flex-wrap: wrap;
      }
      .ahr__av-ctrl {
        display: inline-flex;
        align-items: center;
        gap: 5px;
      }
      .ahr__av-lbl {
        font-size: 9.5px;
        font-weight: 700;
        color: var(--astro-muted);
        white-space: nowrap;
      }
      .ahr__av-slider {
        width: 78px;
      }
      .ahr__av-val {
        font-size: 10px;
        font-weight: 700;
        color: light-dark(#1d4ed8, #7dd3fc);
        white-space: nowrap;
      }
    `,
  ];

  protected override readonly api = HrDiagramPlotApi;

  private avOverride: number | null = null;
  private lastTargetKey: string | null = null;

  override render() {
    const props = this.controller?.props as Record<string, unknown> | undefined;
    if (!props) return nothing;

    const hr = parseHrDiagramData(props['hrDiagram']);
    if (!hr) return nothing;

    const targetKey = `${hr.bpRp.toFixed(3)}:${hr.absMagG.toFixed(3)}:${hr.parallaxMas.toFixed(2)}`;
    if (this.lastTargetKey !== targetKey) {
      this.lastTargetKey = targetKey;
      this.avOverride = null;
    }

    const compact = Boolean(this.closest('[data-compact-pair]'));
    const svgW = compact ? 344 : SVG_W;
    const svgH = compact ? 132 : SVG_H;
    const padL = compact ? 34 : PAD_L;
    const plotW = svgW - padL - PAD_R;
    const plotH = svgH - PAD_T - PAD_B;

    const av = this.avOverride ?? hr.extinctionAv;
    const title =
      typeof props['title'] === 'string' && props['title'].trim().length > 0
        ? props['title'].trim()
        : compact
          ? 'Gaia DR3 CMD'
          : 'Gaia DR3 Color-Magnitude Diagram';

    const mapX = (bpRp: number): number => mapLinear(bpRp, X_MIN, X_MAX, padL, padL + plotW);
    const mapY = (mG: number): number => mapLinear(mG, Y_MIN, Y_MAX, PAD_T, PAD_T + plotH);
    const poly = (pts: ReadonlyArray<readonly [number, number]>): string =>
      pts.map(([x, y]) => `${mapX(x).toFixed(1)},${mapY(y).toFixed(1)}`).join(' ');

    // Translucent astrophysical locus bands in Gaia (BP-RP, M_G) space
    const msPoly = poly([
      [-0.18, -0.4],
      [0.2, 0.4],
      [1.15, 5.2],
      [2.25, 8.8],
      [3.15, 11.8],
      [2.85, 13.0],
      [1.85, 9.8],
      [0.85, 6.2],
      [-0.08, 1.8],
      [-0.28, 0.5],
    ]);
    const giantPoly = poly([
      [0.9, 2.2],
      [1.4, -0.7],
      [2.35, -1.6],
      [2.55, 0.3],
      [1.6, 1.8],
      [1.05, 3.0],
    ]);
    const rrPoly = poly([
      [0.24, -0.4],
      [0.64, -0.4],
      [0.64, 1.8],
      [0.24, 1.8],
    ]);
    const wdPoly = poly([
      [-0.4, 9.3],
      [0.05, 10.6],
      [0.78, 13.9],
      [0.62, 15.6],
      [-0.12, 12.6],
      [-0.44, 11.0],
    ]);
    const bdPoly = poly([
      [3.1, 13.0],
      [4.12, 15.2],
      [4.12, 16.9],
      [3.15, 15.4],
    ]);

    const obsX = clamp(mapX(hr.bpRp), padL + 3, padL + plotW - 3);
    const obsY = clamp(mapY(hr.absMagG), PAD_T + 3, PAD_T + plotH - 3);

    const deredBpRp = hr.bpRp - GAIA_E_BPRP_PER_AV * av;
    const deredMg = hr.absMagG - GAIA_AG_PER_AV * av;
    const tx = clamp(mapX(deredBpRp), padL + 3, padL + plotW - 3);
    const ty = clamp(mapY(deredMg), PAD_T + 3, PAD_T + plotH - 3);

    const errX = Math.max(4, Math.abs(mapX(deredBpRp + hr.bpRpErr) - mapX(deredBpRp)));
    const errY = Math.max(4, Math.abs(mapY(deredMg + hr.absMagGErr) - mapY(deredMg)));
    const showVector = Math.hypot(tx - obsX, ty - obsY) >= 2.5;

    const xTicks = [0, 1, 2, 3, 4];
    const yTicks = [0, 4, 8, 12, 16];

    return html`
      <div class="astro-card" role="region" aria-label=${title}>
        <div class="astro-card__head">
          <div class="astro-card__title-wrap">
            <span class="astro-card__title">${title}</span>
            ${!compact
              ? html`<span class="astro-badge astro-badge--blue">${hr.stellarClass}</span>`
              : nothing}
            <span class="astro-badge astro-badge--neutral astro-mono">
              ${hr.distancePc.toFixed(1)} pc · ϖ=${hr.parallaxMas.toFixed(1)} mas
            </span>
          </div>
          <div class="ahr__right">
            <div class="ahr__av-ctrl">
              <span class="ahr__av-lbl">A_V</span>
              <input
                type="range"
                class="astro-slider ahr__av-slider"
                aria-label="Interstellar extinction A_V in magnitudes"
                min="0"
                max="2"
                step="0.02"
                .value=${String(clamp(av, 0, 2))}
                @input=${(e: Event) => {
                  this.avOverride = Number((e.target as HTMLInputElement).value);
                  this.requestUpdate();
                }}
              />
              <span class="ahr__av-val astro-mono" data-extinction-av> ${av.toFixed(2)} mag </span>
            </div>
          </div>
        </div>

        <div class="astro-canvas-wrap">
          <svg
            class="astro-svg"
            viewBox="0 0 ${svgW} ${svgH}"
            role="img"
            aria-label=${`${title}: ${hr.regionLabel}, BP-RP ${deredBpRp.toFixed(2)}, M_G ${deredMg.toFixed(2)}`}
          >
            ${yTicks.map(t => {
              const y = mapY(t);
              return svg`
                <line x1=${padL} y1=${y} x2=${padL + plotW} y2=${y} stroke=${OBSERVATORY_GRID} stroke-width="1" />
                <text x=${padL - 4} y=${y + 3} fill=${OBSERVATORY_AXIS_TEXT} font-size="8.5" font-family="ui-monospace, Menlo, monospace" text-anchor="end">${t}</text>
              `;
            })}
            ${xTicks.map(t => {
              const x = mapX(t);
              return svg`
                <line x1=${x} y1=${PAD_T} x2=${x} y2=${PAD_T + plotH} stroke=${OBSERVATORY_GRID} stroke-width="1" />
                <text x=${x} y=${PAD_T + plotH + 11} fill=${OBSERVATORY_AXIS_TEXT} font-size="8.5" font-family="ui-monospace, Menlo, monospace" text-anchor="middle">${t.toFixed(1)}</text>
              `;
            })}

            <!-- Astrophysical locus regions -->
            <polygon
              points=${msPoly}
              fill="rgba(56, 189, 248, 0.11)"
              stroke="rgba(56, 189, 248, 0.25)"
              stroke-width="0.8"
            />
            <polygon
              points=${giantPoly}
              fill="rgba(245, 158, 11, 0.12)"
              stroke="rgba(245, 158, 11, 0.3)"
              stroke-width="0.8"
            />
            <polygon
              points=${rrPoly}
              fill="rgba(167, 139, 250, 0.14)"
              stroke="rgba(167, 139, 250, 0.35)"
              stroke-width="0.8"
              stroke-dasharray="2.5 2"
            />
            <polygon
              points=${wdPoly}
              fill="rgba(34, 211, 238, 0.14)"
              stroke="rgba(34, 211, 238, 0.35)"
              stroke-width="0.8"
            />
            <polygon
              points=${bdPoly}
              fill="rgba(244, 63, 94, 0.12)"
              stroke="rgba(244, 63, 94, 0.3)"
              stroke-width="0.8"
            />

            <!-- Locus captions -->
            <text
              x=${mapX(1.75)}
              y=${mapY(0.1)}
              fill="#fbbf24"
              opacity="0.82"
              font-size="7.5"
              font-family="system-ui, sans-serif"
              text-anchor="middle"
            >
              Giants
            </text>
            <text
              x=${mapX(0.44)}
              y=${mapY(-0.9)}
              fill="#c084fc"
              opacity="0.88"
              font-size="7"
              font-family="system-ui, sans-serif"
              text-anchor="middle"
            >
              RR Lyr
            </text>
            <text
              x=${mapX(1.78)}
              y=${mapY(7.4)}
              fill="#7dd3fc"
              opacity="0.78"
              font-size="7.5"
              font-family="system-ui, sans-serif"
              text-anchor="middle"
            >
              Main Seq.
            </text>
            <text
              x=${mapX(0.28)}
              y=${mapY(15.6)}
              fill="#22d3ee"
              opacity="0.85"
              font-size="7.5"
              font-family="system-ui, sans-serif"
              text-anchor="middle"
            >
              ${compact ? 'WD Track' : 'White Dwarf Cooling Track'}
            </text>
            <text
              x=${mapX(3.62)}
              y=${mapY(12.2)}
              fill="#fb7185"
              opacity="0.82"
              font-size="7"
              font-family="system-ui, sans-serif"
              text-anchor="middle"
            >
              BDs
            </text>

            <!-- Benchmark peer dots -->
            ${hr.peers.map(peer => {
              const px = mapX(peer.bpRp);
              const py = mapY(peer.absMagG);
              if (px < padL || px > padL + plotW || py < PAD_T || py > PAD_T + plotH) {
                return nothing;
              }
              return svg`
                <g>
                  <circle cx=${px.toFixed(1)} cy=${py.toFixed(1)} r="2.1" fill=${peerColor(peer.group)} fill-opacity="0.7" />
                  ${
                    ANCHOR_LABELS.has(peer.label) && !compact
                      ? svg`<text x=${(px + 4).toFixed(1)} y=${(py + 2.5).toFixed(1)} fill="#94a3b8" font-size="7" font-family="ui-monospace, Menlo, monospace">${peer.label}</text>`
                      : nothing
                  }
                </g>
              `;
            })}

            <!-- Extinction dereddening vector (observed -> intrinsic) -->
            ${showVector
              ? svg`
                  <circle cx=${obsX.toFixed(1)} cy=${obsY.toFixed(1)} r="2.8" fill="none" stroke="#94a3b8" stroke-width="1.1" stroke-dasharray="2 1.5" />
                  <line x1=${obsX.toFixed(1)} y1=${obsY.toFixed(1)} x2=${tx.toFixed(1)} y2=${ty.toFixed(1)} stroke="#f59e0b" stroke-width="1.3" stroke-dasharray="2.5 2" />
                `
              : nothing}

            <!-- Target star with uncertainty crosshairs -->
            <line
              x1=${tx - errX}
              y1=${ty}
              x2=${tx + errX}
              y2=${ty}
              stroke="#4ade80"
              stroke-width="1.2"
            />
            <line
              x1=${tx}
              y1=${ty - errY}
              x2=${tx}
              y2=${ty + errY}
              stroke="#4ade80"
              stroke-width="1.2"
            />
            <circle
              cx=${tx.toFixed(1)}
              cy=${ty.toFixed(1)}
              r="6.8"
              fill="rgba(34, 197, 94, 0.2)"
              stroke="#22c55e"
              stroke-width="1"
            />
            <circle
              cx=${tx.toFixed(1)}
              cy=${ty.toFixed(1)}
              r="3.2"
              fill="#22c55e"
              stroke="#ffffff"
              stroke-width="1"
            />

            <!-- Target live coordinate readout in top-right corner -->
            <text
              x=${padL + plotW - 4}
              y=${PAD_T + 10}
              fill="#e2e8f0"
              font-size="8"
              font-family="ui-monospace, Menlo, monospace"
              text-anchor="end"
            >
              ${compact
                ? `(BP−RP)₀=${deredBpRp.toFixed(2)} · M_G=${deredMg.toFixed(2)}`
                : `${hr.regionLabel} · (BP−RP)₀=${deredBpRp.toFixed(2)} · M_G,0=${deredMg.toFixed(2)}`}
            </text>

            <text
              x="9"
              y=${PAD_T + plotH / 2}
              fill=${OBSERVATORY_AXIS_TEXT}
              font-size="8"
              font-family="system-ui, sans-serif"
              text-anchor="middle"
              transform="rotate(-90 9 ${PAD_T + plotH / 2})"
            >
              M_G ↑
            </text>
            <text
              x=${padL + plotW / 2}
              y=${svgH - 3}
              fill=${OBSERVATORY_AXIS_TEXT}
              font-size="8"
              font-family="system-ui, sans-serif"
              text-anchor="middle"
            >
              Gaia BP − RP (mag)
            </text>
          </svg>
        </div>
      </div>
    `;
  }
}

export const A2uiHrDiagramPlot = {
  ...HrDiagramPlotApi,
  tagName: A2uiHrDiagramPlotElement.tagName,
  element: A2uiHrDiagramPlotElement,
};

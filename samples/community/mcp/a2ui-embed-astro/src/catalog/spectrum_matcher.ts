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
 * `SpectrumMatcher`: high-contrast optical/NIR spectroscopic classification workbench
 * with Doppler-shifted absorption/emission line overlays, live feature-match scoring,
 * template switcher pills (`SN Ia`, `SN II`, `WD DA`, `Brown Dwarf T`, `QSO`),
 * interactive Redshift `z` slider, and Ejecta Velocity `v_ej` slider.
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
  computeMatchedSpectrumLines,
  parseMatchedSpectrumResult,
  parseSpectrumData,
  type MatchedSpectrumResult,
} from './model.js';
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

export const SpectrumMatcherApi = {
  name: 'SpectrumMatcher',
  schema: spec(
    z
      .object({
        spectrum: DynamicValueSchema.describe(
          'REF:#/$defs/DynamicValue|SpectrumData object from /spectrum.',
        ),
        matched: DynamicValueSchema.describe(
          'REF:#/$defs/DynamicValue|Reactive matchSpectrumLines(...) output with Doppler-shifted lines and matchPct.',
        ),
        trialZ: DynamicNumberSchema.describe(
          'REF:#/$defs/DynamicNumber|Writable spectroscopic redshift z bound to /trialZ.',
        ).optional(),
        ejectaKms: DynamicNumberSchema.describe(
          'REF:#/$defs/DynamicNumber|Writable expansion/ejecta velocity in km/s bound to /ejectaKms.',
        ).optional(),
        templateName: DynamicStringSchema.describe(
          'REF:#/$defs/DynamicString|Writable active spectral template key bound to /templateName.',
        ).optional(),
        title: DynamicStringSchema.describe(
          'REF:#/$defs/DynamicString|Optional heading override.',
        ).optional(),
      })
      .describe(
        'Optical/NIR spectrum classification workbench with Doppler-shifted diagnostic lines, template switcher pills, and live Redshift z and Ejecta Velocity sliders.',
      )
      .strict(),
    {mixins: [], required: ['spectrum', 'matched']},
  ),
} satisfies ComponentApi;

const SVG_W = 640;
const SVG_H = 114;
const PAD_L = 40;
const PAD_R = 12;
const PAD_T = 20;
const PAD_B = 20;
const PLOT_W = SVG_W - PAD_L - PAD_R;
const PLOT_H = SVG_H - PAD_T - PAD_B;

export class A2uiSpectrumMatcherElement extends A2uiLitElement<typeof SpectrumMatcherApi> {
  static readonly tagName = 'astro-spectrum-matcher';

  static override styles = [
    ASTRO_SHARED_CSS,
    css`
      .aspec__sliders {
        display: flex;
        align-items: center;
        gap: 10px;
        flex-wrap: wrap;
      }
      .aspec__ctrl {
        display: flex;
        align-items: center;
        gap: 6px;
        flex: 1 1 210px;
        min-width: 190px;
      }
      .aspec__lbl {
        font-size: 10px;
        font-weight: 700;
        color: var(--astro-muted);
        white-space: nowrap;
      }
      .aspec__range {
        flex: 1;
        min-width: 90px;
      }
      .aspec__val {
        font-size: 10.5px;
        font-weight: 700;
        color: light-dark(#1d4ed8, #7dd3fc);
        white-space: nowrap;
      }
    `,
  ];

  protected override readonly api = SpectrumMatcherApi;

  override render() {
    const props = this.controller?.props as Record<string, unknown> | undefined;
    if (!props) return nothing;

    const specData = parseSpectrumData(props['spectrum']);
    if (!specData || specData.points.length === 0) return nothing;

    const boundZ = asFiniteNum(props['trialZ']);
    const boundEj = asFiniteNum(props['ejectaKms']);
    const boundTpl = typeof props['templateName'] === 'string' ? props['templateName'] : undefined;

    const parsedMatched = parseMatchedSpectrumResult(props['matched']);
    const matched: MatchedSpectrumResult =
      parsedMatched ?? computeMatchedSpectrumLines(specData, boundZ, boundEj, boundTpl);

    const activeZ = boundZ ?? matched.trialZ;
    const activeEj = boundEj ?? matched.ejectaKms;
    const activeTpl = boundTpl ?? matched.templateName;

    const title =
      typeof props['title'] === 'string' && props['title'].trim().length > 0
        ? props['title'].trim()
        : `Classification Spectrum · ${specData.instrument}`;

    const sortedPts = [...specData.points].sort((a, b) => a[0] - b[0]);
    const wMin = sortedPts[0]![0];
    const wMax = Math.max(wMin + 100, sortedPts[sortedPts.length - 1]![0]);
    let fMin = Infinity;
    let fMax = -Infinity;
    for (const [, f] of sortedPts) {
      if (f < fMin) fMin = f;
      if (f > fMax) fMax = f;
    }
    const fPad = Math.max(0.08, (fMax - fMin) * 0.14);
    const yMin = Math.max(0, fMin - fPad);
    const yMax = fMax + fPad;

    const mapX = (w: number): number => mapLinear(w, wMin, wMax, PAD_L, PAD_L + PLOT_W);
    const mapY = (f: number): number => mapLinear(f, yMax, yMin, PAD_T, PAD_T + PLOT_H);

    const specPath = sortedPts
      .map(
        ([w, f], idx) =>
          `${idx === 0 ? 'M' : 'L'}${mapX(w).toFixed(1)},${clamp(mapY(f), PAD_T, PAD_T + PLOT_H).toFixed(1)}`,
      )
      .join(' ');
    const areaPath = `${specPath} L${mapX(wMax).toFixed(1)},${(PAD_T + PLOT_H).toFixed(1)} L${mapX(wMin).toFixed(1)},${(PAD_T + PLOT_H).toFixed(1)} Z`;

    const xTicks = niceTicks(wMin, wMax, 6);
    const inRangeLines = matched.lines
      .filter(l => l.inRange)
      .sort((a, b) => a.observedA - b.observedA);

    // Stagger labels vertically whenever two lines sit within 54px horizontally
    let prevLabelX = -100;
    let prevRow = 0;
    const positionedLines = inRangeLines.map(line => {
      const sx = mapX(line.observedA);
      const row = sx - prevLabelX < 54 ? (prevRow === 0 ? 1 : 0) : 0;
      prevLabelX = sx;
      prevRow = row;
      return {...line, sx, labelY: row === 0 ? 9.5 : 18.5};
    });

    const showEjecta = specData.ejectaVelocityKms > 0 || activeTpl.startsWith('SN') || activeEj > 0;
    const zMin = specData.zRange[0];
    const zMax = Math.max(zMin + 0.005, specData.zRange[1]);
    const zStep = Math.max(0.0001, Number(((zMax - zMin) / 400).toPrecision(2)));

    const matchTone = matched.matchPct >= 78 ? 'green' : matched.matchPct >= 45 ? 'amber' : 'rose';
    const templates =
      matched.availableTemplates.length > 0
        ? matched.availableTemplates
        : Object.keys(specData.templates);

    const specGradId = `${this.domId}-sgrad`;
    const bandGradId = `${this.domId}-rainbow`;

    return html`
      <div class="astro-card" role="region" aria-label=${title}>
        <div class="astro-card__head">
          <div class="astro-card__title-wrap">
            <span class="astro-card__title">${title}</span>
            <span class="astro-badge astro-badge--${matchTone} astro-mono" data-match-pct>
              ${matched.matchPct}% (${matched.matchedCount}/${matched.inRangeCount}) ·
              ${matched.verdictLabel}
            </span>
          </div>
          <div class="astro-seg" role="group" aria-label="Spectral templates">
            ${templates.map(
              tpl => html`
                <button
                  type="button"
                  class="astro-seg__btn ${activeTpl === tpl ? 'astro-seg__btn--active' : ''}"
                  aria-pressed=${activeTpl === tpl ? 'true' : 'false'}
                  data-template=${tpl}
                  @click=${() => {
                    writeBoundProp(this, props, 'setTemplateName', '/templateName', tpl);
                    this.requestUpdate();
                  }}
                >
                  ${tpl}
                </button>
              `,
            )}
          </div>
        </div>

        <div class="astro-canvas-wrap">
          <svg
            class="astro-svg"
            viewBox="0 0 ${SVG_W} ${SVG_H}"
            role="img"
            aria-label=${`${title}, ${activeTpl} template match ${matched.matchPct}% at z=${activeZ.toFixed(4)}`}
          >
            <defs>
              <linearGradient id=${specGradId} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stop-color="#38bdf8" stop-opacity="0.24" />
                <stop offset="100%" stop-color="#38bdf8" stop-opacity="0.01" />
              </linearGradient>
              <linearGradient id=${bandGradId} x1="0" y1="0" x2="1" y2="0">
                <stop offset="0%" stop-color="#7c3aed" />
                <stop offset="22%" stop-color="#2563eb" />
                <stop offset="44%" stop-color="#10b981" />
                <stop offset="62%" stop-color="#eab308" />
                <stop offset="80%" stop-color="#ef4444" />
                <stop offset="100%" stop-color="#991b1b" />
              </linearGradient>
            </defs>

            ${xTicks.map(w => {
              const x = mapX(w);
              if (x < PAD_L - 1 || x > PAD_L + PLOT_W + 1) return nothing;
              return svg`
                <line x1=${x} y1=${PAD_T} x2=${x} y2=${PAD_T + PLOT_H} stroke=${OBSERVATORY_GRID} stroke-width="1" />
                <text x=${x} y=${PAD_T + PLOT_H + 14} fill=${OBSERVATORY_AXIS_TEXT} font-size="8.5" font-family="ui-monospace, Menlo, monospace" text-anchor="middle">${Math.round(w)} Å</text>
              `;
            })}

            <line
              x1=${PAD_L}
              y1=${PAD_T + PLOT_H / 2}
              x2=${PAD_L + PLOT_W}
              y2=${PAD_T + PLOT_H / 2}
              stroke=${OBSERVATORY_GRID}
              stroke-width="1"
            />
            <rect
              x=${PAD_L}
              y=${PAD_T + PLOT_H + 1}
              width=${PLOT_W}
              height="2.2"
              fill="url(#${bandGradId})"
              opacity="0.72"
            />

            <!-- Observed spectrum curve -->
            <path d=${areaPath} fill="url(#${specGradId})" />
            <path
              d=${specPath}
              fill="none"
              stroke="#e2e8f0"
              stroke-width="1.5"
              stroke-linejoin="round"
            />

            <!-- Doppler-shifted spectral diagnostic lines -->
            ${positionedLines.map(line => {
              const col = line.matched ? '#22c55e' : '#64748b';
              const fy = clamp(mapY(line.fluxAtLine), PAD_T, PAD_T + PLOT_H);
              return svg`
                <g>
                  <line
                    x1=${line.sx.toFixed(1)}
                    y1=${PAD_T}
                    x2=${line.sx.toFixed(1)}
                    y2=${PAD_T + PLOT_H}
                    stroke=${col}
                    stroke-width=${line.matched ? '1.3' : '1'}
                    stroke-opacity=${line.matched ? '0.9' : '0.55'}
                    stroke-dasharray="3 2.5"
                  />
                  <circle cx=${line.sx.toFixed(1)} cy=${fy.toFixed(1)} r=${line.matched ? '2.6' : '2'} fill=${col} />
                  <text
                    x=${clamp(line.sx, PAD_L + 22, PAD_L + PLOT_W - 22).toFixed(1)}
                    y=${line.labelY}
                    fill=${line.matched ? '#4ade80' : '#94a3b8'}
                    font-size="8"
                    font-weight=${line.matched ? '700' : '600'}
                    font-family="ui-monospace, Menlo, monospace"
                    text-anchor="middle"
                  >
                    ${line.name}
                  </text>
                </g>
              `;
            })}

            <text
              x="11"
              y=${PAD_T + PLOT_H / 2}
              fill=${OBSERVATORY_AXIS_TEXT}
              font-size="8"
              font-family="system-ui, sans-serif"
              text-anchor="middle"
              transform="rotate(-90 11 ${PAD_T + PLOT_H / 2})"
            >
              Norm. Flux
            </text>
          </svg>
        </div>

        <div class="aspec__sliders">
          <div class="aspec__ctrl">
            <span class="aspec__lbl">Redshift z</span>
            <input
              type="range"
              class="astro-slider aspec__range"
              aria-label="Redshift z"
              min=${zMin}
              max=${zMax}
              step=${zStep}
              .value=${String(clamp(activeZ, zMin, zMax))}
              @input=${(e: Event) => {
                const nextZ = Number((e.target as HTMLInputElement).value);
                writeBoundProp(this, props, 'setTrialZ', '/trialZ', Math.round(nextZ * 1e5) / 1e5);
                this.requestUpdate();
              }}
            />
            <span class="aspec__val astro-mono" data-trial-z>z = ${activeZ.toFixed(4)}</span>
            ${Math.abs(activeZ - specData.restZ) > 0.0005
              ? html`
                  <button
                    type="button"
                    class="astro-btn"
                    @click=${() => {
                      writeBoundProp(this, props, 'setTrialZ', '/trialZ', specData.restZ);
                      writeBoundProp(
                        this,
                        props,
                        'setEjectaKms',
                        '/ejectaKms',
                        specData.ejectaVelocityKms,
                      );
                      this.requestUpdate();
                    }}
                  >
                    Reset
                  </button>
                `
              : nothing}
          </div>

          ${showEjecta
            ? html`
                <div class="aspec__ctrl">
                  <span class="aspec__lbl">Ejecta v_ej</span>
                  <input
                    type="range"
                    class="astro-slider aspec__range"
                    aria-label="Ejecta velocity in km/s"
                    min="0"
                    max="22000"
                    step="200"
                    .value=${String(clamp(activeEj, 0, 22000))}
                    @input=${(e: Event) => {
                      const nextV = Number((e.target as HTMLInputElement).value);
                      writeBoundProp(this, props, 'setEjectaKms', '/ejectaKms', Math.round(nextV));
                      this.requestUpdate();
                    }}
                  />
                  <span class="aspec__val astro-mono" data-ejecta-kms>
                    ${Math.round(activeEj).toLocaleString('en-US')} km/s
                  </span>
                </div>
              `
            : nothing}
        </div>
      </div>
    `;
  }
}

export const A2uiSpectrumMatcher = {
  ...SpectrumMatcherApi,
  tagName: A2uiSpectrumMatcherElement.tagName,
  element: A2uiSpectrumMatcherElement,
};

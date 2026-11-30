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
 * `SkyBlinkComparator`: multi-epoch astrometric sky-plate blinker, composite proper-motion
 * track viewer, and host-galaxy difference-image comparator with N/E compass, arcsec scale
 * bar, glowing PSF stars, Play/Pause auto-blink timer (`650 ms`), epoch step pills, motion
 * vector telemetry, and per-epoch `O-C` residual sparkbar.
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

import {parseSkyFieldData, type SkyFieldData} from './model.js';
import {asFiniteNum, ASTRO_SHARED_CSS, clamp, mapLinear, writeBoundProp} from './shared.js';

type OverlayMode = 'blink' | 'composite' | 'diff';

export const SkyBlinkComparatorApi = {
  name: 'SkyBlinkComparator',
  schema: spec(
    z
      .object({
        skyField: DynamicValueSchema.describe(
          'REF:#/$defs/DynamicValue|SkyFieldData object from /skyField.',
        ),
        blinkEpochIdx: DynamicNumberSchema.describe(
          'REF:#/$defs/DynamicNumber|Writable active epoch index bound to /blinkEpochIdx.',
        ).optional(),
        initialOverlay: DynamicStringSchema.describe(
          'REF:#/$defs/DynamicString|Initial viewing mode: "blink", "composite", or "diff".',
        ).optional(),
        title: DynamicStringSchema.describe(
          'REF:#/$defs/DynamicString|Optional heading override.',
        ).optional(),
      })
      .describe(
        'Dark sky-plate astrometry blinker with Blink / Composite Track / Diff modes, Play/Pause auto-blink timer, sky-motion vector arrow, and O-C residual sparkbar.',
      )
      .strict(),
    {mixins: [], required: ['skyField']},
  ),
} satisfies ComponentApi;

const PLATE_W = 280;
const PLATE_H = 152;
const EPOCH_COLORS = ['#38bdf8', '#60a5fa', '#a78bfa', '#34d399', '#22c55e'] as const;

export class A2uiSkyBlinkComparatorElement extends A2uiLitElement<typeof SkyBlinkComparatorApi> {
  static readonly tagName = 'astro-sky-blink-comparator';

  static override styles = [
    ASTRO_SHARED_CSS,
    css`
      .asky__layout {
        display: grid;
        grid-template-columns: minmax(0, 1.15fr) minmax(205px, 1fr);
        gap: 8px;
        align-items: stretch;
      }
      .asky__layout--compact {
        grid-template-columns: minmax(124px, 0.92fr) minmax(0, 1.08fr);
        gap: 6px;
      }
      @media (max-width: 560px) {
        .asky__layout {
          grid-template-columns: 1fr;
        }
      }
      .asky__plate-wrap {
        background: #06090f;
        border: 1px solid #1e293b;
        border-radius: 7px;
        overflow: hidden;
      }
      .asky__side {
        display: flex;
        flex-direction: column;
        justify-content: space-between;
        gap: 6px;
        min-width: 0;
      }
      .asky__playback {
        display: flex;
        align-items: center;
        gap: 4px;
        flex-wrap: wrap;
      }
      .asky__ep-btn {
        padding: 2px 6px;
        border-radius: 5px;
        border: 1px solid var(--astro-panel-border);
        background: light-dark(#f8fafc, #0f1520);
        color: var(--astro-muted);
        font: inherit;
        font-size: 9.5px;
        font-weight: 700;
        cursor: pointer;
        white-space: nowrap;
      }
      .asky__ep-btn--active {
        background: light-dark(#dbeafe, rgba(56, 189, 248, 0.2));
        border-color: light-dark(#2563eb, #38bdf8);
        color: light-dark(#1d4ed8, #7dd3fc);
      }
      .asky__kpis {
        display: grid;
        grid-template-columns: repeat(3, minmax(0, 1fr));
        gap: 4px;
      }
      .asky__kpis--compact {
        grid-template-columns: minmax(0, 1.5fr) minmax(0, 0.95fr) minmax(0, 0.85fr);
        gap: 3px;
      }
      .asky__kpi {
        display: flex;
        flex-direction: column;
        gap: 1px;
        padding: 4px 6px;
        border-radius: 6px;
        background: light-dark(#f8fafc, #0d121b);
        border: 1px solid var(--astro-panel-border);
        min-width: 0;
      }
      .asky__kpis--compact .asky__kpi {
        padding: 3px 4.5px;
      }
      .asky__kpi-lbl {
        font-size: 8px;
        font-weight: 700;
        text-transform: uppercase;
        letter-spacing: 0.03em;
        color: var(--astro-muted);
      }
      .asky__kpi-val {
        font-size: 10.5px;
        font-weight: 700;
        color: var(--astro-text);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .asky__kpis--compact .asky__kpi-val {
        font-size: 9.5px;
        overflow: visible;
        text-overflow: clip;
      }
      .asky__ep-detail {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
        font-size: 9.5px;
        padding: 3px 6px;
        border-radius: 6px;
        background: light-dark(#f1f5f9, #101723);
        color: var(--astro-text);
        border: 1px solid var(--astro-panel-border);
      }
      .asky__spark {
        display: flex;
        flex-direction: column;
        gap: 3px;
        padding: 4px 6px;
        border-radius: 6px;
        background: light-dark(#f8fafc, #0d121b);
        border: 1px solid var(--astro-panel-border);
      }
      .asky__spark-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        font-size: 9px;
        font-weight: 700;
        color: var(--astro-muted);
      }
      .asky__spark-bars {
        display: flex;
        align-items: flex-end;
        gap: 5px;
        height: 26px;
      }
      .asky__spark-col {
        flex: 1;
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 2px;
        height: 100%;
        justify-content: flex-end;
      }
      .asky__spark-bar {
        width: 100%;
        max-width: 24px;
        border-radius: 3px 3px 1px 1px;
        background: #475569;
        transition: background-color 120ms ease;
      }
      .asky__spark-bar--active {
        background: #38bdf8;
      }
      .asky__spark-lbl {
        font-size: 8px;
        color: var(--astro-muted);
        line-height: 1;
      }
    `,
  ];

  protected override readonly api = SkyBlinkComparatorApi;

  private overlayMode: OverlayMode | null = null;
  private isPlaying = false;
  private blinkTimer: ReturnType<typeof setInterval> | null = null;
  private lastFieldKey: string | null = null;
  private localEpochIdx = 0;

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.stopBlink();
  }

  private stopBlink(): void {
    if (this.blinkTimer !== null) {
      clearInterval(this.blinkTimer);
      this.blinkTimer = null;
    }
    this.isPlaying = false;
  }

  private togglePlay(epochCount: number): void {
    if (this.isPlaying) {
      this.stopBlink();
      this.requestUpdate();
      return;
    }
    if (epochCount <= 1) return;
    this.isPlaying = true;
    this.blinkTimer = setInterval(() => {
      const props = this.controller?.props as Record<string, unknown> | undefined;
      if (!props) {
        this.stopBlink();
        return;
      }
      const field = parseSkyFieldData(props['skyField']);
      const count = field?.epochs.length ?? epochCount;
      if (count <= 1) {
        this.stopBlink();
        return;
      }
      const cur = asFiniteNum(props['blinkEpochIdx']) ?? this.localEpochIdx;
      const next = (Math.max(0, Math.round(cur)) + 1) % count;
      this.localEpochIdx = next;
      writeBoundProp(this, props, 'setBlinkEpochIdx', '/blinkEpochIdx', next);
      this.requestUpdate();
    }, 650);
    this.requestUpdate();
  }

  private resolveOverlay(field: SkyFieldData, initialOverlay: unknown): OverlayMode {
    const key = `${field.raDeg.toFixed(4)}:${field.decDeg.toFixed(4)}:${field.mode}`;
    if (this.lastFieldKey !== key) {
      this.lastFieldKey = key;
      this.overlayMode = null;
      this.stopBlink();
    }
    if (this.overlayMode) return this.overlayMode;
    if (initialOverlay === 'blink' || initialOverlay === 'composite' || initialOverlay === 'diff') {
      return initialOverlay;
    }
    if (field.mode === 'diff') return 'diff';
    if (field.mode === 'proper_motion') return 'composite';
    return 'blink';
  }

  override render() {
    const props = this.controller?.props as Record<string, unknown> | undefined;
    if (!props) return nothing;

    const field = parseSkyFieldData(props['skyField']);
    if (!field || field.epochs.length === 0) return nothing;

    const overlay = this.resolveOverlay(field, props['initialOverlay']);
    const rawIdx = asFiniteNum(props['blinkEpochIdx']) ?? this.localEpochIdx;
    const epochIdx = clamp(Math.round(rawIdx), 0, field.epochs.length - 1);
    const activeEpoch = field.epochs[epochIdx]!;

    const compact = Boolean(this.closest('[data-compact-pair]'));
    const plateW = compact ? 174 : PLATE_W;
    const plateH = compact ? 132 : PLATE_H;

    const title =
      typeof props['title'] === 'string' && props['title'].trim().length > 0
        ? props['title'].trim()
        : compact
          ? field.mode === 'diff'
            ? 'Diff Plate'
            : field.mode === 'proper_motion'
              ? 'Proper Motion'
              : 'Sky Blinker'
          : field.mode === 'diff'
            ? 'Difference-Image Sky Plate'
            : field.mode === 'proper_motion'
              ? 'Proper-Motion Astrometry Blinker'
              : 'Multi-Epoch Sky Plate Blinker';

    const halfFov = Math.max(5, field.fovArcsec / 2);
    const plateScale = Math.min(plateW - 18, plateH - 16) / (halfFov * 2);
    const cx = plateW / 2;
    const cy = plateH / 2;
    const sx = (xArc: number): number => cx + xArc * plateScale;
    const sy = (yArc: number): number => cy - yArc * plateScale;

    // Calibrated scale bar (nice round arcsec length ~22% of plate width)
    const rawBarArcsec = field.fovArcsec * 0.22;
    const barArcsec = rawBarArcsec >= 20 ? 20 : rawBarArcsec >= 10 ? 10 : 5;
    const barPx = barArcsec * plateScale;

    const starGradId = `${this.domId}-star`;
    const galGradId = `${this.domId}-gal`;
    const targetGradId = `${this.domId}-tgt`;

    const firstEp = field.epochs[0]!;
    const lastEp = field.epochs[field.epochs.length - 1]!;
    const trackPx = Math.hypot(lastEp.x - firstEp.x, lastEp.y - firstEp.y) * plateScale;
    const hasTrack = field.epochs.length >= 2 && trackPx >= 6;
    const tightTrack = hasTrack && trackPx / Math.max(1, field.epochs.length - 1) < 11;
    const maxResidual = Math.max(0.12, ...field.epochs.map(e => e.oMinusCArcsec));

    const selectEpoch = (idx: number): void => {
      this.localEpochIdx = idx;
      writeBoundProp(this, props, 'setBlinkEpochIdx', '/blinkEpochIdx', idx);
      this.requestUpdate();
    };

    return html`
      <div class="astro-card" role="region" aria-label=${title}>
        <div class="astro-card__head">
          <div class="astro-card__title-wrap">
            <span class="astro-card__title">${title}</span>
            ${!compact
              ? html`
                  <span class="astro-badge astro-badge--neutral astro-mono">
                    FOV ${field.fovArcsec}" · ${field.epochs.length} epochs
                  </span>
                `
              : nothing}
          </div>
          <div class="astro-seg" role="group" aria-label="Sky plate overlay mode">
            ${(
              [
                ['blink', 'Blink'],
                ['composite', compact ? 'Track' : 'Composite Track'],
                ['diff', 'Diff'],
              ] as const
            ).map(
              ([id, lbl]) => html`
                <button
                  type="button"
                  class="astro-seg__btn ${overlay === id ? 'astro-seg__btn--active' : ''}"
                  aria-pressed=${overlay === id ? 'true' : 'false'}
                  data-overlay=${id}
                  @click=${() => {
                    this.overlayMode = id;
                    this.requestUpdate();
                  }}
                >
                  ${lbl}
                </button>
              `,
            )}
          </div>
        </div>

        <div class="asky__layout ${compact ? 'asky__layout--compact' : ''}">
          <div class="asky__plate-wrap">
            <svg
              class="astro-svg"
              viewBox="0 0 ${plateW} ${plateH}"
              role="img"
              aria-label=${`${title} showing epoch ${activeEpoch.label} in ${overlay} mode`}
            >
              <defs>
                <radialGradient id=${starGradId}>
                  <stop offset="0%" stop-color="#ffffff" stop-opacity="1" />
                  <stop offset="40%" stop-color="#cbd5e1" stop-opacity="0.7" />
                  <stop offset="100%" stop-color="#94a3b8" stop-opacity="0" />
                </radialGradient>
                <radialGradient id=${targetGradId}>
                  <stop offset="0%" stop-color="#ffffff" stop-opacity="1" />
                  <stop offset="35%" stop-color="#38bdf8" stop-opacity="0.88" />
                  <stop offset="100%" stop-color="#38bdf8" stop-opacity="0" />
                </radialGradient>
                <radialGradient id=${galGradId}>
                  <stop offset="0%" stop-color="#fde68a" stop-opacity="0.85" />
                  <stop offset="45%" stop-color="#f59e0b" stop-opacity="0.32" />
                  <stop offset="100%" stop-color="#f59e0b" stop-opacity="0" />
                </radialGradient>
              </defs>

              <!-- Subtle astrometric reticle grid -->
              <line x1=${cx} y1="0" x2=${cx} y2=${plateH} stroke="#162032" stroke-width="0.8" />
              <line x1="0" y1=${cy} x2=${plateW} y2=${cy} stroke="#162032" stroke-width="0.8" />

              <!-- Background PSF field stars (dimmed in diff mode to emphasize subtraction) -->
              ${field.fieldStars.map(([fx, fy, mag]) => {
                const px = sx(fx);
                const py = sy(fy);
                if (px < 2 || px > plateW - 2 || py < 2 || py > plateH - 2) return nothing;
                const r = clamp(mapLinear(mag, 14.5, 20.5, 5.2, 1.8), 1.6, 5.4);
                const opacity =
                  overlay === 'diff'
                    ? 0.24
                    : clamp(mapLinear(mag, 14.5, 20.5, 0.95, 0.45), 0.35, 0.95);
                return svg`
                  <circle cx=${px.toFixed(1)} cy=${py.toFixed(1)} r=${r.toFixed(1)} fill="url(#${starGradId})" opacity=${opacity.toFixed(2)} />
                `;
              })}

              <!-- Optional Host Galaxy (elliptical halo in blink/composite; residual contour in diff) -->
              ${field.hostGalaxy
                ? svg`
                    <g transform="translate(${sx(field.hostGalaxy.x).toFixed(1)} ${sy(field.hostGalaxy.y).toFixed(1)}) rotate(${-field.hostGalaxy.angleDeg})">
                      ${
                        overlay === 'diff'
                          ? svg`
                            <ellipse cx="0" cy="0" rx=${(field.hostGalaxy.rx * plateScale).toFixed(1)} ry=${(field.hostGalaxy.ry * plateScale).toFixed(1)} fill="rgba(245, 158, 11, 0.06)" stroke="#f59e0b" stroke-opacity="0.5" stroke-width="1" stroke-dasharray="3 2.5" />
                            <line x1="-3" y1="0" x2="3" y2="0" stroke="#f59e0b" stroke-width="1" />
                            <line x1="0" y1="-3" x2="0" y2="3" stroke="#f59e0b" stroke-width="1" />
                          `
                          : svg`
                            <ellipse cx="0" cy="0" rx=${(field.hostGalaxy.rx * plateScale).toFixed(1)} ry=${(field.hostGalaxy.ry * plateScale).toFixed(1)} fill="url(#${galGradId})" />
                            <circle cx="0" cy="0" r="2.5" fill="#fef3c7" opacity="0.9" />
                          `
                      }
                    </g>
                    <line
                      x1=${sx(field.hostGalaxy.x).toFixed(1)}
                      y1=${sy(field.hostGalaxy.y).toFixed(1)}
                      x2=${sx(activeEpoch.x).toFixed(1)}
                      y2=${sy(activeEpoch.y).toFixed(1)}
                      stroke="#fbbf24"
                      stroke-opacity="0.65"
                      stroke-width="1"
                      stroke-dasharray="2.5 2"
                    />
                    <text
                      x=${clamp(sx(field.hostGalaxy.x), 42, plateW - 42).toFixed(1)}
                      y=${clamp(sy(field.hostGalaxy.y) + field.hostGalaxy.ry * plateScale + 10, 14, plateH - 6).toFixed(1)}
                      fill="#fcd34d"
                      font-size="7.5"
                      font-family="ui-monospace, Menlo, monospace"
                      text-anchor="middle"
                    >
                      ${field.hostGalaxy.label}
                    </text>
                  `
                : nothing}

              <!-- Composite track line & sky-motion vector arrow -->
              ${overlay === 'composite' && hasTrack
                ? svg`
                    <line
                      x1=${sx(firstEp.x).toFixed(1)}
                      y1=${sy(firstEp.y).toFixed(1)}
                      x2=${sx(lastEp.x).toFixed(1)}
                      y2=${sy(lastEp.y).toFixed(1)}
                      stroke="#38bdf8"
                      stroke-width="1.3"
                      stroke-dasharray="3 2"
                      stroke-opacity="0.85"
                    />
                  `
                : nothing}

              <!-- Epoch target detections -->
              ${field.epochs.map((ep, idx) => {
                const px = sx(ep.x);
                const py = sy(ep.y);
                const isActive = idx === epochIdx;
                const col = EPOCH_COLORS[idx % EPOCH_COLORS.length] ?? '#38bdf8';

                if (overlay === 'composite') {
                  const showLabel = !tightTrack || idx === 0 || idx === field.epochs.length - 1;
                  const lblDx = idx === 0 ? -14 : 7;
                  const lblDy = idx === 0 ? -6 : 9;
                  return svg`
                    <g>
                      <circle cx=${px.toFixed(1)} cy=${py.toFixed(1)} r=${isActive ? '7' : '4.5'} fill="url(#${targetGradId})" opacity=${isActive ? '0.95' : '0.72'} />
                      <circle cx=${px.toFixed(1)} cy=${py.toFixed(1)} r=${isActive ? '3.2' : '2.2'} fill=${col} stroke="#06090f" stroke-width="0.7" />
                      ${
                        isActive
                          ? svg`<circle cx=${px.toFixed(1)} cy=${py.toFixed(1)} r="8.5" fill="none" stroke="#22c55e" stroke-width="1.2" />`
                          : nothing
                      }
                      ${
                        showLabel
                          ? svg`<text x=${(px + lblDx).toFixed(1)} y=${(py + lblDy).toFixed(1)} fill=${isActive ? '#4ade80' : '#94a3b8'} font-size="7.5" font-family="ui-monospace, Menlo, monospace">E${idx + 1}</text>`
                          : nothing
                      }
                    </g>
                  `;
                }

                if (!isActive) {
                  return overlay === 'blink'
                    ? svg`<circle cx=${px.toFixed(1)} cy=${py.toFixed(1)} r="2" fill="none" stroke="#38bdf8" stroke-opacity="0.32" stroke-width="0.9" />`
                    : nothing;
                }

                const detected = ep.snr >= 2;
                return svg`
                  <g>
                    ${
                      detected
                        ? svg`
                          <circle cx=${px.toFixed(1)} cy=${py.toFixed(1)} r="8.5" fill="url(#${targetGradId})" />
                          <circle cx=${px.toFixed(1)} cy=${py.toFixed(1)} r="2.8" fill="#ffffff" />
                        `
                        : nothing
                    }
                    <circle
                      cx=${px.toFixed(1)}
                      cy=${py.toFixed(1)}
                      r="10.5"
                      fill="none"
                      stroke=${detected ? '#22c55e' : '#64748b'}
                      stroke-width="1.2"
                      stroke-dasharray=${detected ? '' : '2.5 2'}
                    />
                    <line x1=${px - 14} y1=${py} x2=${px - 8} y2=${py} stroke=${detected ? '#22c55e' : '#64748b'} stroke-width="1" />
                    <line x1=${px + 8} y1=${py} x2=${px + 14} y2=${py} stroke=${detected ? '#22c55e' : '#64748b'} stroke-width="1" />
                    <line x1=${px} y1=${py - 14} x2=${px} y2=${py - 8} stroke=${detected ? '#22c55e' : '#64748b'} stroke-width="1" />
                    <line x1=${px} y1=${py + 8} x2=${px} y2=${py + 14} stroke=${detected ? '#22c55e' : '#64748b'} stroke-width="1" />
                  </g>
                `;
              })}

              <!-- N / E Astronomical Compass -->
              <g transform="translate(16 26)">
                <line x1="0" y1="0" x2="0" y2="-14" stroke="#94a3b8" stroke-width="1.1" />
                <polygon points="0,-17 -2.1,-12 2.1,-12" fill="#94a3b8" />
                <text
                  x="0"
                  y="-18.5"
                  fill="#cbd5e1"
                  font-size="7.5"
                  font-weight="700"
                  font-family="ui-monospace, Menlo, monospace"
                  text-anchor="middle"
                >
                  N
                </text>
                <line x1="0" y1="0" x2="14" y2="0" stroke="#94a3b8" stroke-width="1.1" />
                <polygon points="17,0 12,-2.1 12,2.1" fill="#94a3b8" />
                <text
                  x="21"
                  y="2.5"
                  fill="#cbd5e1"
                  font-size="7.5"
                  font-weight="700"
                  font-family="ui-monospace, Menlo, monospace"
                  text-anchor="middle"
                >
                  E
                </text>
              </g>

              <!-- Active epoch watermark -->
              <text
                x=${plateW - 6}
                y="13"
                fill="#7dd3fc"
                font-size="7.5"
                font-weight="700"
                font-family="ui-monospace, Menlo, monospace"
                text-anchor="end"
              >
                ${compact
                  ? activeEpoch.label
                  : `${activeEpoch.label} · ${activeEpoch.snr < 2 ? 'No Source' : `${activeEpoch.mag.toFixed(2)} mag`}`}
              </text>

              <!-- Calibrated arcsec scale bar -->
              <g transform="translate(${(plateW - barPx - 8).toFixed(1)} ${plateH - 10})">
                <line
                  x1="0"
                  y1="0"
                  x2=${barPx.toFixed(1)}
                  y2="0"
                  stroke="#cbd5e1"
                  stroke-width="1.4"
                />
                <line x1="0" y1="-3" x2="0" y2="3" stroke="#cbd5e1" stroke-width="1.2" />
                <line
                  x1=${barPx.toFixed(1)}
                  y1="-3"
                  x2=${barPx.toFixed(1)}
                  y2="3"
                  stroke="#cbd5e1"
                  stroke-width="1.2"
                />
                <text
                  x=${(barPx / 2).toFixed(1)}
                  y="-4"
                  fill="#cbd5e1"
                  font-size="7.5"
                  font-family="ui-monospace, Menlo, monospace"
                  text-anchor="middle"
                >
                  ${barArcsec}"
                </text>
              </g>
            </svg>
          </div>

          <div class="asky__side">
            <div class="asky__playback">
              <button
                type="button"
                class="astro-btn ${this.isPlaying ? 'astro-btn--primary' : ''}"
                aria-pressed=${this.isPlaying ? 'true' : 'false'}
                data-blink-toggle
                @click=${() => this.togglePlay(field.epochs.length)}
              >
                ${this.isPlaying ? '❚❚' : '▶'}${compact ? '' : this.isPlaying ? ' Pause' : ' Play'}
              </button>
              ${field.epochs.map(
                (ep, idx) => html`
                  <button
                    type="button"
                    class="asky__ep-btn astro-mono ${idx === epochIdx
                      ? 'asky__ep-btn--active'
                      : ''}"
                    aria-pressed=${idx === epochIdx ? 'true' : 'false'}
                    data-epoch-idx=${idx}
                    title=${`${ep.label} (MJD ${ep.mjd})`}
                    @click=${() => selectEpoch(idx)}
                  >
                    ${compact ? `E${idx + 1}` : ep.label.split(' ')[0]}
                  </button>
                `,
              )}
            </div>

            <div class="asky__kpis ${compact ? 'asky__kpis--compact' : ''}">
              <div class="asky__kpi">
                <span class="asky__kpi-lbl">Motion</span>
                <span class="asky__kpi-val astro-mono" title=${field.motionRateLabel}>
                  ${field.motionRateLabel}
                </span>
              </div>
              <div class="asky__kpi">
                <span class="asky__kpi-lbl">PA</span>
                <span class="asky__kpi-val astro-mono">${field.paDeg.toFixed(1)}°</span>
              </div>
              <div class="asky__kpi">
                <span class="asky__kpi-lbl">RMS</span>
                <span class="asky__kpi-val astro-mono">${field.rmsArcsec.toFixed(2)}"</span>
              </div>
            </div>

            <div class="asky__ep-detail astro-mono" data-active-epoch>
              <span>${activeEpoch.label}</span>
              ${!compact ? html`<span>MJD ${activeEpoch.mjd.toFixed(3)}</span>` : nothing}
              <span>SNR ${activeEpoch.snr.toFixed(0)}</span>
            </div>

            <div class="asky__spark" aria-label="Per-epoch O-C astrometric residuals">
              <div class="asky__spark-head">
                <span>O−C (")</span>
                <span class="astro-mono">${activeEpoch.oMinusCArcsec.toFixed(2)}"</span>
              </div>
              <div class="asky__spark-bars">
                ${field.epochs.map((ep, idx) => {
                  const pct = clamp((ep.oMinusCArcsec / maxResidual) * 100, 12, 100);
                  return html`
                    <div
                      class="asky__spark-col"
                      title=${`${ep.label}: O-C = ${ep.oMinusCArcsec.toFixed(2)}"`}
                    >
                      <div
                        class="asky__spark-bar ${idx === epochIdx ? 'asky__spark-bar--active' : ''}"
                        style="height:${pct.toFixed(0)}%"
                      ></div>
                      <span class="asky__spark-lbl astro-mono">E${idx + 1}</span>
                    </div>
                  `;
                })}
              </div>
            </div>
          </div>
        </div>
      </div>
    `;
  }
}

export const A2uiSkyBlinkComparator = {
  ...SkyBlinkComparatorApi,
  tagName: A2uiSkyBlinkComparatorElement.tagName,
  element: A2uiSkyBlinkComparatorElement,
};

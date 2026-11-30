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
 * `PhaseFoldExplorer`: flagship multi-band interactive phase-folded & raw time-series
 * light-curve explorer inspired by the EMONT V1 ZTF/Gaia observatory workbench.
 * Supports 2-Cycle Orbit, Primary/Secondary eclipse zooms, raw baseline switching,
 * 60 fps Trial Period slider + ÷2/×2 alias testing + Lock Best action, live alignment
 * dispersion badge, odd/even cycle overlay, hover crosshair telemetry, and passband toggles.
 */

import {css, html, nothing, svg} from 'lit';
import {z} from 'zod';

import {
  A2uiLitElement,
  ActionSchema,
  type ComponentApi,
  DynamicBooleanSchema,
  DynamicNumberSchema,
  DynamicStringSchema,
  DynamicValueSchema,
  spec,
} from '@a2ui/web_core/v1_0';

import {
  computeFoldedPhotometry,
  parseFoldedPhotometryResult,
  parsePhotometrySeries,
  type BinnedCurvePoint,
  type FoldedPhotometryResult,
  type PhotometryBand,
  type PhotometryPoint,
  type PhotometrySeries,
} from './model.js';
import {
  asFiniteNum,
  ASTRO_SHARED_CSS,
  clamp,
  formatPeriodDays,
  mapLinear,
  niceTicks,
  OBSERVATORY_AXIS_TEXT,
  OBSERVATORY_GRID,
  writeBoundProp,
} from './shared.js';

type ZoomMode = 'two_cycle' | 'primary' | 'secondary' | 'raw';

interface PlottedDot {
  readonly x: number;
  readonly y: number;
  readonly svgX: number;
  readonly svgY: number;
  readonly bandIdx: number;
  readonly flag: number;
  readonly color: string;
  readonly bandLabel: string;
}

export const PhaseFoldExplorerApi = {
  name: 'PhaseFoldExplorer',
  schema: spec(
    z
      .object({
        photometry: DynamicValueSchema.describe(
          'REF:#/$defs/DynamicValue|PhotometrySeries object from /photometry.',
        ),
        folded: DynamicValueSchema.describe(
          'REF:#/$defs/DynamicValue|Reactive foldPhotometry(...) result containing folded/raw points, binnedCurve, scatterLabel, and alignmentPct.',
        ),
        trialPeriod: DynamicNumberSchema.describe(
          'REF:#/$defs/DynamicNumber|Writable trial orbital or pulsation period in days bound to /trialPeriod.',
        ).optional(),
        viewMode: DynamicStringSchema.describe(
          'REF:#/$defs/DynamicString|Writable display mode ("folded" or "raw") bound to /viewMode.',
        ).optional(),
        activeBands: DynamicValueSchema.describe(
          'REF:#/$defs/DynamicValue|Writable string[] of enabled passband keys bound to /activeBands.',
        ).optional(),
        initialZoom: DynamicStringSchema.describe(
          'REF:#/$defs/DynamicString|Initial plot window: "two_cycle", "primary", "secondary", or "raw".',
        ).optional(),
        showOddEven: DynamicBooleanSchema.describe(
          'REF:#/$defs/DynamicBoolean|When true, colors odd (cyan) vs even (amber) transit/eclipse cycles.',
        ).optional(),
        lockPeriodAction: ActionSchema.describe(
          'REF:#/$defs/Action|Optional server action dispatched after snapping /trialPeriod to bestPeriodDays.',
        ).optional(),
        title: DynamicStringSchema.describe(
          'REF:#/$defs/DynamicString|Optional card heading override.',
        ).optional(),
      })
      .describe(
        'Interactive multi-band phase-folded and raw light-curve explorer with zoom tabs, 60 fps Trial Period slider, harmonic ÷2/×2 controls, Lock Best action, hover crosshair, and passband filters.',
      )
      .strict(),
    {mixins: [], required: ['photometry', 'folded']},
  ),
} satisfies ComponentApi;

const SVG_W = 640;
const SVG_H = 148;
const PAD_L = 46;
const PAD_R = 12;
const PAD_T = 10;
const PAD_B = 28;
const PLOT_W = SVG_W - PAD_L - PAD_R;
const PLOT_H = SVG_H - PAD_T - PAD_B;

const ODD_COLOR = '#22d3ee';
const EVEN_COLOR = '#f59e0b';

export class A2uiPhaseFoldExplorerElement extends A2uiLitElement<typeof PhaseFoldExplorerApi> {
  static readonly tagName = 'astro-phase-fold-explorer';

  static override styles = [
    ASTRO_SHARED_CSS,
    css`
      .apfe__head-controls {
        display: flex;
        align-items: center;
        gap: 5px;
        flex-wrap: wrap;
      }
      .apfe__odd-btn {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        padding: 2px 7px;
        border-radius: 6px;
        border: 1px solid var(--astro-panel-border);
        background: transparent;
        color: var(--astro-muted);
        font: inherit;
        font-size: 10px;
        font-weight: 600;
        cursor: pointer;
        white-space: nowrap;
      }
      .apfe__odd-btn--active {
        background: rgba(34, 211, 238, 0.14);
        border-color: rgba(34, 211, 238, 0.45);
        color: light-dark(#0e7490, #67e8f9);
      }
      .apfe__controls {
        display: flex;
        flex-direction: column;
        gap: 4px;
      }
      .apfe__slider-row {
        display: flex;
        align-items: center;
        gap: 5px;
        flex-wrap: wrap;
      }
      .apfe__slider-lbl {
        font-size: 9.5px;
        font-weight: 700;
        color: var(--astro-muted);
        white-space: nowrap;
      }
      .apfe__range {
        flex: 1 1 95px;
        min-width: 85px;
      }
      .apfe__period-val {
        font-size: 10.5px;
        font-weight: 700;
        color: light-dark(#1d4ed8, #7dd3fc);
        white-space: nowrap;
      }
      .apfe__alias-group {
        display: inline-flex;
        align-items: center;
        gap: 3px;
      }
      .apfe__bottom-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
        flex-wrap: wrap;
      }
      .apfe__bands {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        flex-wrap: wrap;
      }
      .apfe__band {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        padding: 1.5px 7px;
        border-radius: 999px;
        border: 1px solid var(--astro-panel-border);
        background: light-dark(#f8fafc, #0f141e);
        color: var(--astro-text);
        font: inherit;
        font-size: 10px;
        font-weight: 600;
        cursor: pointer;
        white-space: nowrap;
        transition:
          opacity 110ms ease,
          border-color 110ms ease;
      }
      .apfe__band--off {
        opacity: 0.42;
      }
      .apfe__band-dot {
        width: 7px;
        height: 7px;
        border-radius: 50%;
        flex-shrink: 0;
      }
      .apfe__readout {
        font-size: 10px;
        color: var(--astro-muted);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        max-width: 100%;
      }
      .apfe__svg {
        cursor: crosshair;
      }
    `,
  ];

  protected override readonly api = PhaseFoldExplorerApi;

  private zoomMode: ZoomMode | null = null;
  private oddEvenOverride: boolean | null = null;
  private hovered: PlottedDot | null = null;
  private lastSeriesOrigin: number | null = null;

  private resolveZoomMode(
    series: PhotometrySeries,
    folded: FoldedPhotometryResult,
    initialZoomProp: unknown,
    viewModeProp: unknown,
  ): ZoomMode {
    if (this.lastSeriesOrigin !== series.mjdOrigin) {
      this.lastSeriesOrigin = series.mjdOrigin;
      this.zoomMode = null;
      this.oddEvenOverride = null;
      this.hovered = null;
    }

    if (series.bestPeriodDays === null) {
      return 'raw';
    }
    if (viewModeProp === 'raw' || folded.viewMode === 'raw') {
      return 'raw';
    }
    if (this.zoomMode && this.zoomMode !== 'raw') {
      if (this.zoomMode === 'secondary' && series.secondaryPhase === null) {
        return 'two_cycle';
      }
      return this.zoomMode;
    }
    if (
      initialZoomProp === 'primary' ||
      initialZoomProp === 'secondary' ||
      initialZoomProp === 'two_cycle' ||
      initialZoomProp === 'raw'
    ) {
      if (initialZoomProp === 'secondary' && series.secondaryPhase === null) {
        return 'two_cycle';
      }
      return initialZoomProp;
    }
    return 'two_cycle';
  }

  private setZoom(next: ZoomMode, props: Record<string, unknown>): void {
    this.zoomMode = next;
    this.hovered = null;
    const nextViewMode = next === 'raw' ? 'raw' : 'folded';
    writeBoundProp(this, props, 'setViewMode', '/viewMode', nextViewMode);
    this.requestUpdate();
  }

  private setTrialPeriod(nextPeriod: number, props: Record<string, unknown>): void {
    if (!Number.isFinite(nextPeriod) || nextPeriod <= 0) return;
    const rounded = Math.round(nextPeriod * 1e7) / 1e7;
    writeBoundProp(this, props, 'setTrialPeriod', '/trialPeriod', rounded);
    if (this.zoomMode === 'raw') {
      this.zoomMode = 'two_cycle';
      writeBoundProp(this, props, 'setViewMode', '/viewMode', 'folded');
    }
    this.requestUpdate();
  }

  private handleLockBest(series: PhotometrySeries, props: Record<string, unknown>): void {
    if (series.bestPeriodDays !== null) {
      writeBoundProp(this, props, 'setTrialPeriod', '/trialPeriod', series.bestPeriodDays);
      if (this.zoomMode === 'raw') {
        this.zoomMode = 'two_cycle';
      }
      writeBoundProp(this, props, 'setViewMode', '/viewMode', 'folded');
    }
    const lockAction = props['lockPeriodAction'];
    if (typeof lockAction === 'function') {
      (lockAction as () => void)();
    }
    this.requestUpdate();
  }

  private toggleBand(
    bandKey: string,
    bands: readonly PhotometryBand[],
    activeKeys: readonly string[],
    props: Record<string, unknown>,
  ): void {
    const activeSet = new Set(activeKeys);
    if (activeSet.has(bandKey)) {
      activeSet.delete(bandKey);
      if (activeSet.size === 0) {
        // Restore all bands instead of leaving an empty chart
        for (const b of bands) activeSet.add(b.key);
      }
    } else {
      activeSet.add(bandKey);
    }
    const nextKeys = bands.filter(b => activeSet.has(b.key)).map(b => b.key);
    writeBoundProp(this, props, 'setActiveBands', '/activeBands', nextKeys);
    this.requestUpdate();
  }

  private handlePlotMouseMove(evt: MouseEvent, dots: readonly PlottedDot[]): void {
    const svgEl = evt.currentTarget as SVGSVGElement | null;
    if (!svgEl || dots.length === 0) return;
    const rect = svgEl.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const mx = ((evt.clientX - rect.left) / rect.width) * SVG_W;
    const my = ((evt.clientY - rect.top) / rect.height) * SVG_H;
    let best: PlottedDot | null = null;
    let bestDistSq = 28 * 28;
    for (const d of dots) {
      const dx = d.svgX - mx;
      const dy = d.svgY - my;
      const distSq = dx * dx + dy * dy;
      if (distSq < bestDistSq) {
        bestDistSq = distSq;
        best = d;
      }
    }
    if (best !== this.hovered) {
      this.hovered = best;
      this.requestUpdate();
    }
  }

  private handlePlotMouseLeave(): void {
    if (this.hovered !== null) {
      this.hovered = null;
      this.requestUpdate();
    }
  }

  override render() {
    const props = this.controller?.props as Record<string, unknown> | undefined;
    if (!props) return nothing;

    const series = parsePhotometrySeries(props['photometry']);
    if (!series) return nothing;

    const parsedFolded = parseFoldedPhotometryResult(props['folded']);
    const boundPeriod = asFiniteNum(props['trialPeriod']);
    const folded: FoldedPhotometryResult =
      parsedFolded ??
      computeFoldedPhotometry(series, boundPeriod, props['viewMode'], props['activeBands']);

    const zoom = this.resolveZoomMode(series, folded, props['initialZoom'], props['viewMode']);
    const hasPeriodic = series.bestPeriodDays !== null;
    const currentPeriod = boundPeriod ?? folded.trialPeriod ?? series.bestPeriodDays;
    const hasOddFlag = series.points.some(p => p[3] === 1);
    const oddEvenActive = this.oddEvenOverride ?? Boolean(props['showOddEven']);
    const showOddEvenToggle = hasPeriodic && (hasOddFlag || Boolean(props['showOddEven']));

    const title =
      typeof props['title'] === 'string' && props['title'].trim().length > 0
        ? props['title'].trim()
        : hasPeriodic
          ? 'Phase-Folded Light Curve'
          : 'Multi-Band Light Curve';

    // Determine X domain
    let xMin = 0;
    let xMax = 2;
    if (zoom === 'raw') {
      xMin = folded.xMin;
      xMax = folded.xMax > folded.xMin ? folded.xMax : folded.xMin + 1;
    } else if (zoom === 'primary') {
      xMin = -0.12;
      xMax = 0.12;
    } else if (zoom === 'secondary' && series.secondaryPhase !== null) {
      xMin = series.secondaryPhase - 0.12;
      xMax = series.secondaryPhase + 0.12;
    } else {
      xMin = 0;
      xMax = 2.0;
    }

    const yMin = folded.yMin;
    const yMax = folded.yMax > folded.yMin ? folded.yMax : folded.yMin + 1;
    // Magnitude axis is inverted (brighter = smaller value at TOP)
    const mapY = (val: number): number =>
      folded.yMode === 'mag'
        ? mapLinear(val, yMin, yMax, PAD_T, PAD_T + PLOT_H)
        : mapLinear(val, yMax, yMin, PAD_T, PAD_T + PLOT_H);
    const mapX = (val: number): number => mapLinear(val, xMin, xMax, PAD_L, PAD_L + PLOT_W);

    // Build visible plotted dots
    const plottedDots: PlottedDot[] = [];
    const pushDot = (xVal: number, pt: PhotometryPoint): void => {
      if (xVal < xMin || xVal > xMax) return;
      const band = series.bands[pt[2]];
      const color = oddEvenActive
        ? pt[3] === 1
          ? ODD_COLOR
          : EVEN_COLOR
        : (band?.color ?? '#38bdf8');
      const bandLabel = oddEvenActive
        ? pt[3] === 1
          ? 'Odd cycle'
          : 'Even cycle'
        : (band?.label ?? 'Band');
      plottedDots.push({
        x: xVal,
        y: pt[1],
        svgX: mapX(xVal),
        svgY: clamp(mapY(pt[1]), PAD_T + 1, PAD_T + PLOT_H - 1),
        bandIdx: pt[2],
        flag: pt[3],
        color,
        bandLabel,
      });
    };

    for (const pt of folded.points) {
      if (zoom === 'raw') {
        pushDot(pt[0], pt);
      } else if (zoom === 'two_cycle') {
        pushDot(pt[0], pt);
        pushDot(pt[0] + 1, pt);
      } else if (zoom === 'primary') {
        const centered = pt[0] > 0.5 ? pt[0] - 1 : pt[0];
        pushDot(centered, pt);
      } else {
        pushDot(pt[0], pt);
      }
    }

    // Build binned curve segments: in zoomed primary/secondary windows compute fine local bins
    // directly across [xMin, xMax] so the curve tightly hugs U-shaped transit bottoms and narrow eclipses.
    const expandedBins: Array<{readonly x: number; readonly y: number}> = [];
    if (zoom === 'primary' || zoom === 'secondary') {
      const localBinCount = 26;
      const span = Math.max(1e-9, xMax - xMin);
      const sums = new Float64Array(localBinCount);
      const counts = new Uint32Array(localBinCount);
      for (const dot of plottedDots) {
        if (dot.flag === 2) continue;
        const norm = (dot.x - xMin) / span;
        const idx = clamp(Math.floor(norm * localBinCount), 0, localBinCount - 1);
        sums[idx] = (sums[idx] ?? 0) + dot.y;
        counts[idx] = (counts[idx] ?? 0) + 1;
      }
      for (let i = 0; i < localBinCount; i++) {
        const c = counts[i] ?? 0;
        if (c === 0) continue;
        expandedBins.push({
          x: xMin + ((i + 0.5) / localBinCount) * span,
          y: (sums[i] ?? 0) / c,
        });
      }
    } else {
      const addBin = (x: number, y: number): void => {
        if (x >= xMin && x <= xMax) expandedBins.push({x, y});
      };
      for (const bin of folded.binnedCurve as readonly BinnedCurvePoint[]) {
        if (zoom === 'raw') {
          addBin(bin[0], bin[1]);
        } else {
          addBin(bin[0], bin[1]);
          addBin(bin[0] + 1, bin[1]);
        }
      }
      expandedBins.sort((a, b) => a.x - b.x);
    }

    const maxGap = zoom === 'raw' ? (xMax - xMin) * 0.14 : zoom === 'two_cycle' ? 0.18 : 0.06;
    const binnedPaths: string[] = [];
    let currentSeg: string[] = [];
    for (let i = 0; i < expandedBins.length; i++) {
      const cur = expandedBins[i]!;
      const prev = i > 0 ? expandedBins[i - 1] : null;
      if (prev && cur.x - prev.x > maxGap) {
        if (currentSeg.length >= 2) binnedPaths.push(currentSeg.join(' '));
        currentSeg = [];
      }
      const cmd = currentSeg.length === 0 ? 'M' : 'L';
      currentSeg.push(
        `${cmd}${mapX(cur.x).toFixed(1)},${clamp(mapY(cur.y), PAD_T, PAD_T + PLOT_H).toFixed(1)}`,
      );
    }
    if (currentSeg.length >= 2) binnedPaths.push(currentSeg.join(' '));

    // Axis ticks
    const yTicks = niceTicks(yMin, yMax, 4);
    const xTicks =
      zoom === 'two_cycle'
        ? [0, 0.25, 0.5, 0.75, 1.0, 1.25, 1.5, 1.75, 2.0]
        : niceTicks(xMin, xMax, 5);

    // Reference phase guides
    const phaseGuides: Array<{readonly x: number; readonly label: string; readonly color: string}> =
      [];
    if (zoom !== 'raw') {
      const candidates = [
        {x: 0, label: 'Pri', color: '#38bdf8'},
        {x: 1, label: 'Pri', color: '#38bdf8'},
      ];
      if (series.secondaryPhase !== null) {
        candidates.push(
          {x: series.secondaryPhase, label: 'Sec', color: '#f59e0b'},
          {x: series.secondaryPhase + 1, label: 'Sec', color: '#f59e0b'},
        );
      }
      for (const c of candidates) {
        if (c.x >= xMin && c.x <= xMax) phaseGuides.push(c);
      }
    }

    // Slider range: preserve ultra-fine resolution around periodRange, or center around harmonic
    let sliderMin = series.periodRange?.[0] ?? (currentPeriod ? currentPeriod * 0.99 : 0.1);
    let sliderMax = series.periodRange?.[1] ?? (currentPeriod ? currentPeriod * 1.01 : 10);
    if (
      currentPeriod !== null &&
      (currentPeriod < sliderMin - 0.05 || currentPeriod > sliderMax + 0.05)
    ) {
      const half = Math.max(0.002, currentPeriod * 0.005);
      sliderMin = Math.max(0.01, currentPeriod - half);
      sliderMax = currentPeriod + half;
    }
    const sliderStep = Math.max(1e-7, Number(((sliderMax - sliderMin) / 1000).toPrecision(2)));

    const alignTone =
      folded.alignmentPct >= 85 ? 'green' : folded.alignmentPct >= 60 ? 'blue' : 'amber';
    const xCaption =
      zoom === 'raw'
        ? `Time Since MJD ${series.mjdOrigin.toFixed(1)} (days) · ${series.baselineLabel}`
        : series.phaseHint
          ? `Orbital Phase (${series.phaseHint})`
          : 'Orbital Phase';

    const hoveredReadout = this.hovered
      ? zoom === 'raw'
        ? `MJD ${(series.mjdOrigin + this.hovered.x).toFixed(2)} · ${
            folded.yMode === 'flux_ppm'
              ? `${Math.round(this.hovered.y)} ppm`
              : `${this.hovered.y.toFixed(3)} mag`
          } · ${this.hovered.bandLabel}${this.hovered.flag === 2 ? ' (limit)' : ''}`
        : `φ = ${this.hovered.x.toFixed(4)} · ${
            folded.yMode === 'flux_ppm'
              ? `${Math.round(this.hovered.y)} ppm`
              : `${this.hovered.y.toFixed(3)} mag`
          } · ${this.hovered.bandLabel}`
      : `${folded.pointCount} pts${hasPeriodic ? '' : ` · ${series.phaseHint}`}`;

    return html`
      <div class="astro-card" role="region" aria-label=${title}>
        <div class="astro-card__head">
          <div class="astro-card__title-wrap">
            <span class="astro-card__title">${title}</span>
          </div>
          <div class="apfe__head-controls">
            ${showOddEvenToggle
              ? html`
                  <button
                    type="button"
                    class="apfe__odd-btn ${oddEvenActive ? 'apfe__odd-btn--active' : ''}"
                    aria-pressed=${oddEvenActive ? 'true' : 'false'}
                    @click=${() => {
                      this.oddEvenOverride = !oddEvenActive;
                      this.requestUpdate();
                    }}
                  >
                    Odd / Even
                  </button>
                `
              : nothing}
            <div class="astro-seg" role="group" aria-label="Light curve view mode">
              ${hasPeriodic
                ? html`
                    <button
                      type="button"
                      class="astro-seg__btn ${zoom === 'two_cycle' ? 'astro-seg__btn--active' : ''}"
                      aria-pressed=${zoom === 'two_cycle' ? 'true' : 'false'}
                      @click=${() => this.setZoom('two_cycle', props)}
                    >
                      2-Cycle Orbit
                    </button>
                    <button
                      type="button"
                      class="astro-seg__btn ${zoom === 'primary' ? 'astro-seg__btn--active' : ''}"
                      aria-pressed=${zoom === 'primary' ? 'true' : 'false'}
                      @click=${() => this.setZoom('primary', props)}
                    >
                      Primary (0.00)
                    </button>
                    ${series.secondaryPhase !== null
                      ? html`
                          <button
                            type="button"
                            class="astro-seg__btn ${zoom === 'secondary'
                              ? 'astro-seg__btn--active'
                              : ''}"
                            aria-pressed=${zoom === 'secondary' ? 'true' : 'false'}
                            @click=${() => this.setZoom('secondary', props)}
                          >
                            Secondary (${series.secondaryPhase.toFixed(3)})
                          </button>
                        `
                      : nothing}
                  `
                : nothing}
              <button
                type="button"
                class="astro-seg__btn ${zoom === 'raw' ? 'astro-seg__btn--active' : ''}"
                aria-pressed=${zoom === 'raw' ? 'true' : 'false'}
                @click=${() => this.setZoom('raw', props)}
              >
                ${series.baselineLabel}
              </button>
            </div>
          </div>
        </div>

        <div class="astro-canvas-wrap">
          <svg
            class="astro-svg apfe__svg"
            viewBox="0 0 ${SVG_W} ${SVG_H}"
            role="img"
            aria-label=${`${title}: ${folded.pointCount} photometric observations`}
            @mousemove=${(e: MouseEvent) => this.handlePlotMouseMove(e, plottedDots)}
            @mouseleave=${() => this.handlePlotMouseLeave()}
          >
            ${yTicks.map(t => {
              const y = mapY(t);
              if (y < PAD_T - 2 || y > PAD_T + PLOT_H + 2) return nothing;
              const lbl = folded.yMode === 'flux_ppm' ? `${Math.round(t)}` : t.toFixed(2);
              return svg`
                <line x1=${PAD_L} y1=${y} x2=${PAD_L + PLOT_W} y2=${y} stroke=${OBSERVATORY_GRID} stroke-width="1" />
                <text x=${PAD_L - 6} y=${y + 3} fill=${OBSERVATORY_AXIS_TEXT} font-size="9" font-family="ui-monospace, Menlo, monospace" text-anchor="end">${lbl}</text>
              `;
            })}
            ${xTicks.map(t => {
              const x = mapX(t);
              if (x < PAD_L - 1 || x > PAD_L + PLOT_W + 1) return nothing;
              const lbl =
                zoom === 'raw'
                  ? `${Math.round(t)}d`
                  : zoom === 'two_cycle'
                    ? t.toFixed(2)
                    : t.toFixed(2);
              return svg`
                <line x1=${x} y1=${PAD_T} x2=${x} y2=${PAD_T + PLOT_H} stroke=${OBSERVATORY_GRID} stroke-width="1" />
                <text x=${x} y=${PAD_T + PLOT_H + 12} fill=${OBSERVATORY_AXIS_TEXT} font-size="9" font-family="ui-monospace, Menlo, monospace" text-anchor="middle">${lbl}</text>
              `;
            })}
            ${folded.yMode === 'flux_ppm'
              ? svg`<line x1=${PAD_L} y1=${mapY(0)} x2=${PAD_L + PLOT_W} y2=${mapY(0)} stroke="#334155" stroke-width="1" stroke-dasharray="3 3" />`
              : nothing}
            ${phaseGuides.map(
              g => svg`
                <line
                  x1=${mapX(g.x)}
                  y1=${PAD_T}
                  x2=${mapX(g.x)}
                  y2=${PAD_T + PLOT_H}
                  stroke=${g.color}
                  stroke-opacity="0.34"
                  stroke-width="1"
                  stroke-dasharray="3 3"
                />
              `,
            )}
            ${binnedPaths.map(
              d => svg`
                <path
                  d=${d}
                  fill="none"
                  stroke="#94a3b8"
                  stroke-width="1.5"
                  stroke-opacity="0.82"
                  stroke-linejoin="round"
                  stroke-linecap="round"
                />
              `,
            )}
            ${plottedDots.map(d =>
              d.flag === 2
                ? svg`
                    <polygon
                      points="${d.svgX},${d.svgY + 3.2} ${d.svgX - 2.8},${d.svgY - 2.2} ${d.svgX + 2.8},${d.svgY - 2.2}"
                      fill="none"
                      stroke=${d.color}
                      stroke-width="1.2"
                      opacity="0.85"
                    />
                  `
                : svg`
                    <circle
                      cx=${d.svgX.toFixed(1)}
                      cy=${d.svgY.toFixed(1)}
                      r="2.35"
                      fill=${d.color}
                      fill-opacity="0.88"
                    />
                  `,
            )}
            ${this.hovered
              ? svg`
                  <line x1=${this.hovered.svgX} y1=${PAD_T} x2=${this.hovered.svgX} y2=${PAD_T + PLOT_H} stroke="#7dd3fc" stroke-opacity="0.55" stroke-width="1" stroke-dasharray="2 2" />
                  <line x1=${PAD_L} y1=${this.hovered.svgY} x2=${PAD_L + PLOT_W} y2=${this.hovered.svgY} stroke="#7dd3fc" stroke-opacity="0.55" stroke-width="1" stroke-dasharray="2 2" />
                  <circle cx=${this.hovered.svgX} cy=${this.hovered.svgY} r="4.8" fill="none" stroke="#ffffff" stroke-width="1.4" />
                `
              : nothing}

            <text
              x="11"
              y=${PAD_T + PLOT_H / 2}
              fill=${OBSERVATORY_AXIS_TEXT}
              font-size="8.5"
              font-family="system-ui, sans-serif"
              text-anchor="middle"
              transform="rotate(-90 11 ${PAD_T + PLOT_H / 2})"
            >
              ${folded.yMode === 'mag' ? 'Mag (bright ↑)' : 'ΔFlux (ppm)'}
            </text>
            <text
              x=${PAD_L + PLOT_W / 2}
              y=${SVG_H - 5}
              fill="#94a3b8"
              font-size="9"
              font-family="system-ui, sans-serif"
              text-anchor="middle"
            >
              ${xCaption}
            </text>
          </svg>
        </div>

        <div class="apfe__controls">
          ${hasPeriodic && currentPeriod !== null
            ? html`
                <div class="apfe__slider-row">
                  <span class="apfe__slider-lbl">Trial Period</span>
                  <input
                    type="range"
                    class="astro-slider apfe__range"
                    aria-label="Trial Period in days"
                    min=${sliderMin}
                    max=${sliderMax}
                    step=${sliderStep}
                    .value=${String(clamp(currentPeriod, sliderMin, sliderMax))}
                    @input=${(e: Event) => {
                      const val = Number((e.target as HTMLInputElement).value);
                      this.setTrialPeriod(val, props);
                    }}
                  />
                  <span class="apfe__period-val astro-mono" data-trial-period>
                    ${formatPeriodDays(currentPeriod)}
                  </span>
                  <div class="apfe__alias-group" role="group" aria-label="Period harmonic tests">
                    <button
                      type="button"
                      class="astro-btn astro-mono"
                      title="Test half-period alias (P / 2)"
                      @click=${() => this.setTrialPeriod(currentPeriod / 2, props)}
                    >
                      ÷2
                    </button>
                    <button
                      type="button"
                      class="astro-btn astro-mono"
                      title="Test double-period alias (2 × P)"
                      @click=${() => this.setTrialPeriod(currentPeriod * 2, props)}
                    >
                      ×2
                    </button>
                    <button
                      type="button"
                      class="astro-btn astro-btn--primary"
                      @click=${() => this.handleLockBest(series, props)}
                    >
                      Lock Best
                    </button>
                  </div>
                  <span class="astro-badge astro-badge--${alignTone} astro-mono" data-alignment>
                    ${folded.alignmentPct}% aligned · σ=${folded.scatterLabel}
                  </span>
                </div>
              `
            : nothing}

          <div class="apfe__bottom-row">
            <div class="apfe__bands" role="group" aria-label="Survey passband filters">
              ${oddEvenActive
                ? html`
                    <span class="apfe__band">
                      <span class="apfe__band-dot" style="background:${ODD_COLOR}"></span>
                      Odd cycles
                    </span>
                    <span class="apfe__band">
                      <span class="apfe__band-dot" style="background:${EVEN_COLOR}"></span>
                      Even cycles
                    </span>
                  `
                : series.bands.map(band => {
                    const isOn = folded.activeBandKeys.includes(band.key);
                    return html`
                      <button
                        type="button"
                        class="apfe__band ${isOn ? '' : 'apfe__band--off'}"
                        aria-pressed=${isOn ? 'true' : 'false'}
                        @click=${() =>
                          this.toggleBand(band.key, series.bands, folded.activeBandKeys, props)}
                      >
                        <span
                          class="apfe__band-dot"
                          style="background:${band.color}"
                          aria-hidden="true"
                        ></span>
                        ${band.label}
                      </button>
                    `;
                  })}
            </div>
            <span class="apfe__readout astro-mono">${hoveredReadout}</span>
          </div>
        </div>
      </div>
    `;
  }
}

export const A2uiPhaseFoldExplorer = {
  ...PhaseFoldExplorerApi,
  tagName: A2uiPhaseFoldExplorerElement.tagName,
  element: A2uiPhaseFoldExplorerElement,
};

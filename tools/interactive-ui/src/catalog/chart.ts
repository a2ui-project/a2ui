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
 * `Chart`: lightweight zero-dependency inline-SVG interactive chart supporting
 * `bar`, `horizontal-bar`, `stacked-bar`, `line`, `area`, `donut`, and `scatter`
 * with hover telemetry, clickable datum selection, and light/dark theme parity.
 */

import {css, html, nothing, svg, type SVGTemplateResult} from 'lit';
import {z} from 'zod';

import {
  A2uiLitElement,
  type ComponentApi,
  DynamicStringSchema,
  DynamicValueSchema,
  spec,
} from '@a2ui/web_core/v1_0';

import {
  asFiniteNumber,
  asNonEmptyString,
  CHART_PALETTE,
  clamp,
  INTERACTIVE_UI_SHARED_CSS,
  formatCompactNumber,
  niceTicks,
  writeBoundProp,
} from './shared.js';

type ChartVariant =
  | 'bar'
  | 'horizontal-bar'
  | 'stacked-bar'
  | 'line'
  | 'area'
  | 'donut'
  | 'scatter';

interface ScatterPoint {
  readonly x: number;
  readonly y: number;
  readonly label?: string;
}

interface ChartSeries {
  readonly name: string;
  readonly values: readonly number[];
  readonly points: readonly ScatterPoint[];
  readonly color: string;
}

interface HoverInfo {
  readonly key: string;
  readonly title: string;
  readonly detail: string;
  readonly color: string;
}

export const ChartApi = {
  name: 'Chart',
  schema: spec(
    z
      .object({
        variant: z
          .enum(['bar', 'horizontal-bar', 'stacked-bar', 'line', 'area', 'donut', 'scatter'])
          .describe('Chart visualization variant.'),
        series: DynamicValueSchema.describe(
          'REF:#/$defs/DynamicValue|Array of series objects: [{name, values?: number[], points?: {x, y, label?}[], color?}].',
        ),
        labels: DynamicValueSchema.describe(
          'REF:#/$defs/DynamicValue|Category labels (string[]) for bar, horizontal-bar, stacked-bar, line, area, and donut charts.',
        ).optional(),
        title: DynamicStringSchema.describe(
          'REF:#/$defs/DynamicString|Optional chart title.',
        ).optional(),
        xAxisLabel: DynamicStringSchema.describe(
          'REF:#/$defs/DynamicString|Optional X-axis title.',
        ).optional(),
        yAxisLabel: DynamicStringSchema.describe(
          'REF:#/$defs/DynamicString|Optional Y-axis title.',
        ).optional(),
        unit: z
          .string()
          .describe('Optional unit suffix or currency prefix such as "ms", "%", or "$".')
          .optional(),
        height: z
          .number()
          .default(200)
          .describe('SVG chart height in pixels (clamped to 140..340, default: 200).')
          .optional(),
        showLegend: z
          .boolean()
          .describe(
            'Whether to display the series legend (defaults to true for multi-series/donut).',
          )
          .optional(),
        selected: DynamicStringSchema.describe(
          'REF:#/$defs/DynamicString|Optional writable binding updated when clicking a datum or slice.',
        ).optional(),
      })
      .describe(
        'Zero-dependency interactive inline-SVG chart (bar, horizontal-bar, stacked-bar, line, area, donut, scatter) with hover tooltips and click selection.',
      )
      .strict(),
    {mixins: [], required: ['variant', 'series']},
  ),
} satisfies ComponentApi;

function parseLabels(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((item, idx) =>
    typeof item === 'string' && item.trim().length > 0
      ? item.trim()
      : item !== null && item !== undefined
        ? String(item)
        : `#${idx + 1}`,
  );
}

function parseSeries(raw: unknown): ChartSeries[] {
  if (!Array.isArray(raw)) return [];
  const parsed: ChartSeries[] = [];
  raw.forEach((entry, index) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return;
    const rec = entry as Record<string, unknown>;
    const name = asNonEmptyString(rec['name']) ?? `Series ${index + 1}`;
    const color =
      asNonEmptyString(rec['color']) ?? CHART_PALETTE[index % CHART_PALETTE.length] ?? '#3b82f6';
    const values = Array.isArray(rec['values'])
      ? rec['values'].map(v => asFiniteNumber(v) ?? 0)
      : [];
    const points: ScatterPoint[] = [];
    if (Array.isArray(rec['points'])) {
      for (const pt of rec['points']) {
        if (!pt || typeof pt !== 'object' || Array.isArray(pt)) continue;
        const p = pt as Record<string, unknown>;
        const x = asFiniteNumber(p['x']);
        const y = asFiniteNumber(p['y']);
        if (x === null || y === null) continue;
        points.push({x, y, label: asNonEmptyString(p['label']) ?? undefined});
      }
    }
    parsed.push({name, values, points, color});
  });
  return parsed;
}

function truncateLabel(text: string, maxChars: number): string {
  return text.length > maxChars ? `${text.slice(0, maxChars - 1)}…` : text;
}

function describeArc(
  cx: number,
  cy: number,
  outerR: number,
  innerR: number,
  startAngle: number,
  endAngle: number,
): string {
  const sweep = Math.min(endAngle - startAngle, Math.PI * 1.999);
  const end = startAngle + sweep;
  const largeArc = sweep > Math.PI ? 1 : 0;
  const ox1 = cx + outerR * Math.cos(startAngle);
  const oy1 = cy + outerR * Math.sin(startAngle);
  const ox2 = cx + outerR * Math.cos(end);
  const oy2 = cy + outerR * Math.sin(end);
  const ix1 = cx + innerR * Math.cos(end);
  const iy1 = cy + innerR * Math.sin(end);
  const ix2 = cx + innerR * Math.cos(startAngle);
  const iy2 = cy + innerR * Math.sin(startAngle);
  return [
    `M ${ox1.toFixed(2)} ${oy1.toFixed(2)}`,
    `A ${outerR} ${outerR} 0 ${largeArc} 1 ${ox2.toFixed(2)} ${oy2.toFixed(2)}`,
    `L ${ix1.toFixed(2)} ${iy1.toFixed(2)}`,
    `A ${innerR} ${innerR} 0 ${largeArc} 0 ${ix2.toFixed(2)} ${iy2.toFixed(2)}`,
    'Z',
  ].join(' ');
}

const SVG_W = 600;

export class A2uiChartElement extends A2uiLitElement<typeof ChartApi> {
  static readonly tagName = 'a2ui-ui-chart';

  static override styles = [
    INTERACTIVE_UI_SHARED_CSS,
    css`
      .ui-chart {
        display: flex;
        flex-direction: column;
        gap: 6px;
        padding: 10px 12px;
        border-radius: var(--ui-radius);
        background: var(--ui-surface);
        border: 1px solid var(--ui-border);
        width: 100%;
        box-sizing: border-box;
      }
      .ui-chart__head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        flex-wrap: wrap;
        min-height: 20px;
      }
      .ui-chart__title {
        font-size: 13px;
        font-weight: 700;
        color: var(--ui-text);
      }
      .ui-chart__tooltip {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        padding: 2px 8px;
        border-radius: 999px;
        font-size: 11px;
        font-weight: 600;
        background: var(--ui-bg);
        border: 1px solid var(--ui-border);
        color: var(--ui-text);
        max-width: 100%;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .ui-chart__swatch {
        width: 8px;
        height: 8px;
        border-radius: 2px;
        flex-shrink: 0;
      }
      .ui-chart__svg {
        display: block;
        width: 100%;
        height: auto;
        overflow: visible;
        user-select: none;
      }
      .ui-chart__grid {
        stroke: var(--ui-border);
        stroke-width: 1;
        stroke-dasharray: 2 3;
        opacity: 0.7;
      }
      .ui-chart__axis {
        stroke: var(--ui-border);
        stroke-width: 1;
      }
      .ui-chart__tick {
        fill: var(--ui-muted);
        font-size: 10.5px;
        font-family: var(--ui-mono);
      }
      .ui-chart__cat {
        fill: var(--ui-muted);
        font-size: 10.5px;
      }
      .ui-chart__axis-title {
        fill: var(--ui-muted);
        font-size: 10px;
        font-weight: 600;
      }
      .ui-chart__datum {
        cursor: pointer;
        transition: opacity 110ms ease;
      }
      .ui-chart__datum:hover {
        opacity: 0.88;
      }
      .ui-chart__legend {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 6px 14px;
        font-size: 11px;
        color: var(--ui-muted);
      }
      .ui-chart__legend-item {
        display: inline-flex;
        align-items: center;
        gap: 5px;
      }
      .ui-chart__donut-wrap {
        display: flex;
        align-items: center;
        gap: 16px;
        flex-wrap: wrap;
      }
      .ui-chart__donut-svg {
        flex: 0 0 auto;
        display: block;
      }
      .ui-chart__donut-list {
        flex: 1 1 180px;
        display: flex;
        flex-direction: column;
        gap: 4px;
        min-width: 0;
      }
      .ui-chart__donut-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 4px 8px;
        border-radius: 6px;
        border: 1px solid transparent;
        background: transparent;
        color: var(--ui-text);
        font: inherit;
        font-size: 11.5px;
        cursor: pointer;
        text-align: left;
      }
      .ui-chart__donut-row:hover {
        background: var(--ui-surface-hover);
      }
      .ui-chart__donut-row--selected {
        border-color: var(--ui-accent);
        background: color-mix(in oklab, var(--ui-accent) 10%, var(--ui-bg));
      }
      .ui-chart__donut-left {
        display: inline-flex;
        align-items: center;
        gap: 7px;
        min-width: 0;
      }
      .ui-chart__donut-name {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .ui-chart__donut-val {
        color: var(--ui-muted);
        white-space: nowrap;
      }
      .ui-chart__empty {
        padding: 20px;
        text-align: center;
        font-size: 12px;
        color: var(--ui-muted);
      }
    `,
  ];

  protected override readonly api = ChartApi;

  private hovered: HoverInfo | null = null;
  private localSelected: string | null = null;

  private readSelected(props: Record<string, unknown>): string | null {
    if (typeof props['setSelected'] === 'function') {
      return typeof props['selected'] === 'string' ? props['selected'] : null;
    }
    return this.localSelected ?? (typeof props['selected'] === 'string' ? props['selected'] : null);
  }

  private selectDatum(key: string, props: Record<string, unknown>): void {
    const wrote = writeBoundProp(this, props, 'setSelected', null, key);
    if (!wrote) {
      this.localSelected = key;
      this.requestUpdate();
    }
  }

  private setHovered(info: HoverInfo | null): void {
    if (this.hovered?.key === info?.key) return;
    this.hovered = info;
    this.requestUpdate();
  }

  private renderVerticalBars(
    variant: 'bar' | 'stacked-bar',
    labels: readonly string[],
    series: readonly ChartSeries[],
    height: number,
    unit: string | undefined,
    xAxisLabel: string | null,
    yAxisLabel: string | null,
    selected: string | null,
    props: Record<string, unknown>,
  ): SVGTemplateResult {
    const padL = yAxisLabel ? 62 : 48;
    const padR = 14;
    const padT = 12;
    const padB = xAxisLabel ? 42 : 28;
    const plotW = SVG_W - padL - padR;
    const plotH = Math.max(60, height - padT - padB);
    const count = Math.max(labels.length, ...series.map(s => s.values.length), 1);

    let maxVal = 0;
    if (variant === 'stacked-bar') {
      for (let i = 0; i < count; i++) {
        const sum = series.reduce((acc, s) => acc + Math.max(0, s.values[i] ?? 0), 0);
        if (sum > maxVal) maxVal = sum;
      }
    } else {
      for (const s of series) {
        for (const v of s.values) {
          if (v > maxVal) maxVal = v;
        }
      }
    }
    const ticks = niceTicks(0, maxVal > 0 ? maxVal : 1, 5);
    const yMax = Math.max(ticks[ticks.length - 1] ?? 1, maxVal, 1);
    const groupW = plotW / count;
    const groupPad = Math.min(18, groupW * 0.22);
    const innerW = Math.max(8, groupW - groupPad);

    return svg`
      <svg class="ui-chart__svg" viewBox="0 0 ${SVG_W} ${height}" role="img" aria-label="Bar chart">
        ${ticks.map(t => {
          const y = padT + plotH - (t / yMax) * plotH;
          return svg`
            <line class="ui-chart__grid" x1=${padL} y1=${y} x2=${SVG_W - padR} y2=${y} />
            <text class="ui-chart__tick" x=${padL - 7} y=${y + 3.5} text-anchor="end">
              ${formatCompactNumber(t, unit)}
            </text>
          `;
        })}
        <line class="ui-chart__axis" x1=${padL} y1=${padT + plotH} x2=${SVG_W - padR} y2=${padT + plotH} />
        ${Array.from({length: count}, (_, i) => {
          const catLabel = labels[i] ?? `#${i + 1}`;
          const gx = padL + i * groupW + groupPad / 2;
          const cx = padL + (i + 0.5) * groupW;

          const bars =
            variant === 'stacked-bar'
              ? (() => {
                  let running = 0;
                  return series.map((s, si) => {
                    const val = Math.max(0, s.values[i] ?? 0);
                    const y0 = padT + plotH - (running / yMax) * plotH;
                    running += val;
                    const y1 = padT + plotH - (running / yMax) * plotH;
                    const bh = Math.max(0, y0 - y1);
                    const datumKey = series.length > 1 ? `${catLabel} · ${s.name}` : catLabel;
                    const isSel = selected === datumKey || selected === catLabel;
                    const isTop = si === series.length - 1;
                    return svg`
                      <rect
                        class="ui-chart__datum"
                        x=${gx}
                        y=${y1}
                        width=${innerW}
                        height=${bh}
                        rx=${isTop ? 3 : 0}
                        fill=${s.color}
                        stroke=${isSel ? 'var(--ui-text)' : 'var(--ui-surface)'}
                        stroke-width=${isSel ? 1.8 : 0.8}
                        data-datum=${datumKey}
                        data-selected=${String(isSel)}
                        @mouseenter=${() =>
                          this.setHovered({
                            key: datumKey,
                            title: datumKey,
                            detail: formatCompactNumber(val, unit),
                            color: s.color,
                          })}
                        @mouseleave=${() => this.setHovered(null)}
                        @click=${() => this.selectDatum(datumKey, props)}
                      />
                    `;
                  });
                })()
              : series.map((s, si) => {
                  const val = Math.max(0, s.values[i] ?? 0);
                  const gap = series.length > 1 ? 3 : 0;
                  const barW = Math.max(4, (innerW - gap * (series.length - 1)) / series.length);
                  const bx = gx + si * (barW + gap);
                  const bh = (val / yMax) * plotH;
                  const by = padT + plotH - bh;
                  const datumKey = series.length > 1 ? `${catLabel} · ${s.name}` : catLabel;
                  const isSel = selected === datumKey || selected === catLabel;
                  return svg`
                    <rect
                      class="ui-chart__datum"
                      x=${bx}
                      y=${by}
                      width=${barW}
                      height=${Math.max(1, bh)}
                      rx="3"
                      fill=${s.color}
                      stroke=${isSel ? 'var(--ui-text)' : 'none'}
                      stroke-width=${isSel ? 1.8 : 0}
                      data-datum=${datumKey}
                      data-selected=${String(isSel)}
                      @mouseenter=${() =>
                        this.setHovered({
                          key: datumKey,
                          title: datumKey,
                          detail: formatCompactNumber(val, unit),
                          color: s.color,
                        })}
                      @mouseleave=${() => this.setHovered(null)}
                      @click=${() => this.selectDatum(datumKey, props)}
                    />
                  `;
                });

          return svg`
            ${bars}
            <text class="ui-chart__cat" x=${cx} y=${padT + plotH + 15} text-anchor="middle">
              ${truncateLabel(catLabel, Math.max(6, Math.floor(groupW / 6.5)))}
            </text>
          `;
        })}
        ${
          xAxisLabel
            ? svg`<text class="ui-chart__axis-title" x=${padL + plotW / 2} y=${height - 4} text-anchor="middle">${xAxisLabel}</text>`
            : nothing
        }
        ${
          yAxisLabel
            ? svg`<text class="ui-chart__axis-title" x="12" y=${padT + plotH / 2} text-anchor="middle" transform="rotate(-90 12 ${padT + plotH / 2})">${yAxisLabel}</text>`
            : nothing
        }
      </svg>
    `;
  }

  private renderHorizontalBars(
    labels: readonly string[],
    series: readonly ChartSeries[],
    height: number,
    unit: string | undefined,
    xAxisLabel: string | null,
    selected: string | null,
    props: Record<string, unknown>,
  ): SVGTemplateResult {
    const padL = 128;
    const padR = 54;
    const padT = 8;
    const padB = xAxisLabel ? 36 : 22;
    const plotW = SVG_W - padL - padR;
    const plotH = Math.max(60, height - padT - padB);
    const count = Math.max(labels.length, ...series.map(s => s.values.length), 1);

    let maxVal = 0;
    for (const s of series) {
      for (const v of s.values) {
        if (v > maxVal) maxVal = v;
      }
    }
    const ticks = niceTicks(0, maxVal > 0 ? maxVal : 1, 5);
    const xMax = Math.max(ticks[ticks.length - 1] ?? 1, maxVal, 1);
    const rowH = plotH / count;
    const rowPad = Math.min(10, rowH * 0.22);
    const innerH = Math.max(6, rowH - rowPad);

    return svg`
      <svg class="ui-chart__svg" viewBox="0 0 ${SVG_W} ${height}" role="img" aria-label="Horizontal bar chart">
        ${ticks.map(t => {
          const x = padL + (t / xMax) * plotW;
          return svg`
            <line class="ui-chart__grid" x1=${x} y1=${padT} x2=${x} y2=${padT + plotH} />
            <text class="ui-chart__tick" x=${x} y=${padT + plotH + 14} text-anchor="middle">
              ${formatCompactNumber(t, unit)}
            </text>
          `;
        })}
        <line class="ui-chart__axis" x1=${padL} y1=${padT} x2=${padL} y2=${padT + plotH} />
        ${Array.from({length: count}, (_, i) => {
          const catLabel = labels[i] ?? `#${i + 1}`;
          const gy = padT + i * rowH + rowPad / 2;
          const cy = padT + (i + 0.5) * rowH;
          const gap = series.length > 1 ? 2 : 0;
          const barH = Math.max(4, (innerH - gap * (series.length - 1)) / series.length);

          return svg`
            <text class="ui-chart__cat" x=${padL - 8} y=${cy + 3.5} text-anchor="end">
              ${truncateLabel(catLabel, 18)}
            </text>
            ${series.map((s, si) => {
              const val = Math.max(0, s.values[i] ?? 0);
              const bw = (val / xMax) * plotW;
              const by = gy + si * (barH + gap);
              const datumKey = series.length > 1 ? `${catLabel} · ${s.name}` : catLabel;
              const isSel = selected === datumKey || selected === catLabel;
              return svg`
                <rect
                  class="ui-chart__datum"
                  x=${padL}
                  y=${by}
                  width=${Math.max(2, bw)}
                  height=${barH}
                  rx="3"
                  fill=${s.color}
                  stroke=${isSel ? 'var(--ui-text)' : 'none'}
                  stroke-width=${isSel ? 1.6 : 0}
                  data-datum=${datumKey}
                  data-selected=${String(isSel)}
                  @mouseenter=${() =>
                    this.setHovered({
                      key: datumKey,
                      title: datumKey,
                      detail: formatCompactNumber(val, unit),
                      color: s.color,
                    })}
                  @mouseleave=${() => this.setHovered(null)}
                  @click=${() => this.selectDatum(datumKey, props)}
                />
                ${
                  series.length === 1
                    ? svg`<text class="ui-chart__tick" x=${padL + bw + 6} y=${by + barH / 2 + 3.5}>
                      ${formatCompactNumber(val, unit)}
                    </text>`
                    : nothing
                }
              `;
            })}
          `;
        })}
        ${
          xAxisLabel
            ? svg`<text class="ui-chart__axis-title" x=${padL + plotW / 2} y=${height - 4} text-anchor="middle">${xAxisLabel}</text>`
            : nothing
        }
      </svg>
    `;
  }

  private renderLineOrArea(
    variant: 'line' | 'area',
    labels: readonly string[],
    series: readonly ChartSeries[],
    height: number,
    unit: string | undefined,
    xAxisLabel: string | null,
    yAxisLabel: string | null,
    selected: string | null,
    props: Record<string, unknown>,
  ): SVGTemplateResult {
    const padL = yAxisLabel ? 62 : 48;
    const padR = 16;
    const padT = 12;
    const padB = xAxisLabel ? 42 : 28;
    const plotW = SVG_W - padL - padR;
    const plotH = Math.max(60, height - padT - padB);
    const count = Math.max(labels.length, ...series.map(s => s.values.length), 1);

    let minVal = 0;
    let maxVal = 0;
    for (const s of series) {
      for (const v of s.values) {
        if (v < minVal) minVal = v;
        if (v > maxVal) maxVal = v;
      }
    }
    const ticks = niceTicks(minVal, maxVal > minVal ? maxVal : minVal + 1, 5);
    const yMin = Math.min(ticks[0] ?? 0, minVal);
    const yMax = Math.max(ticks[ticks.length - 1] ?? 1, maxVal, yMin + 1);
    const xAt = (i: number) => (count <= 1 ? padL + plotW / 2 : padL + (i / (count - 1)) * plotW);
    const yAt = (v: number) => padT + plotH - ((v - yMin) / (yMax - yMin)) * plotH;
    const baselineY = yAt(Math.max(0, yMin));

    return svg`
      <svg class="ui-chart__svg" viewBox="0 0 ${SVG_W} ${height}" role="img" aria-label="${variant} chart">
        ${ticks.map(t => {
          const y = yAt(t);
          return svg`
            <line class="ui-chart__grid" x1=${padL} y1=${y} x2=${SVG_W - padR} y2=${y} />
            <text class="ui-chart__tick" x=${padL - 7} y=${y + 3.5} text-anchor="end">
              ${formatCompactNumber(t, unit)}
            </text>
          `;
        })}
        <line class="ui-chart__axis" x1=${padL} y1=${padT + plotH} x2=${SVG_W - padR} y2=${padT + plotH} />
        ${series.map(s => {
          const coords = s.values.map((v, i) => ({x: xAt(i), y: yAt(v), v, i}));
          if (coords.length === 0) return nothing;
          const linePoints = coords.map(c => `${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(' ');
          const first = coords[0]!;
          const last = coords[coords.length - 1]!;
          const areaPath = `${linePoints} ${last.x.toFixed(1)},${baselineY.toFixed(1)} ${first.x.toFixed(1)},${baselineY.toFixed(1)}`;
          return svg`
            ${
              variant === 'area'
                ? svg`<polygon points=${areaPath} fill=${s.color} fill-opacity="0.18" />`
                : nothing
            }
            <polyline
              points=${linePoints}
              fill="none"
              stroke=${s.color}
              stroke-width="2.2"
              stroke-linecap="round"
              stroke-linejoin="round"
            />
            ${coords.map(c => {
              const catLabel = labels[c.i] ?? `#${c.i + 1}`;
              const datumKey = series.length > 1 ? `${catLabel} · ${s.name}` : catLabel;
              const isSel = selected === datumKey || selected === catLabel;
              const isHov = this.hovered?.key === datumKey;
              return svg`
                <circle
                  cx=${c.x}
                  cy=${c.y}
                  r=${isSel || isHov ? 5 : 3.4}
                  fill=${s.color}
                  stroke="var(--ui-surface)"
                  stroke-width="1.6"
                />
                <circle
                  class="ui-chart__datum"
                  cx=${c.x}
                  cy=${c.y}
                  r="11"
                  fill="transparent"
                  data-datum=${datumKey}
                  data-selected=${String(isSel)}
                  @mouseenter=${() =>
                    this.setHovered({
                      key: datumKey,
                      title: datumKey,
                      detail: formatCompactNumber(c.v, unit),
                      color: s.color,
                    })}
                  @mouseleave=${() => this.setHovered(null)}
                  @click=${() => this.selectDatum(datumKey, props)}
                />
              `;
            })}
          `;
        })}
        ${Array.from({length: count}, (_, i) => {
          const step = count > 8 ? Math.ceil(count / 7) : 1;
          if (i % step !== 0 && i !== count - 1) return nothing;
          const catLabel = labels[i] ?? `#${i + 1}`;
          return svg`
            <text class="ui-chart__cat" x=${xAt(i)} y=${padT + plotH + 15} text-anchor="middle">
              ${truncateLabel(catLabel, 10)}
            </text>
          `;
        })}
        ${
          xAxisLabel
            ? svg`<text class="ui-chart__axis-title" x=${padL + plotW / 2} y=${height - 4} text-anchor="middle">${xAxisLabel}</text>`
            : nothing
        }
        ${
          yAxisLabel
            ? svg`<text class="ui-chart__axis-title" x="12" y=${padT + plotH / 2} text-anchor="middle" transform="rotate(-90 12 ${padT + plotH / 2})">${yAxisLabel}</text>`
            : nothing
        }
      </svg>
    `;
  }

  private renderScatter(
    series: readonly ChartSeries[],
    height: number,
    unit: string | undefined,
    xAxisLabel: string | null,
    yAxisLabel: string | null,
    selected: string | null,
    props: Record<string, unknown>,
  ): SVGTemplateResult {
    const padL = yAxisLabel ? 62 : 48;
    const padR = 18;
    const padT = 14;
    const padB = xAxisLabel ? 42 : 28;
    const plotW = SVG_W - padL - padR;
    const plotH = Math.max(60, height - padT - padB);

    const allPoints = series.flatMap(s => s.points);
    if (allPoints.length === 0) {
      return svg`<svg class="ui-chart__svg" viewBox="0 0 ${SVG_W} ${height}"></svg>`;
    }
    const xs = allPoints.map(p => p.x);
    const ys = allPoints.map(p => p.y);
    const xTicks = niceTicks(Math.min(...xs), Math.max(...xs), 5);
    const yTicks = niceTicks(Math.min(...ys), Math.max(...ys), 5);
    const xMin = Math.min(xTicks[0] ?? 0, ...xs);
    const xMax = Math.max(xTicks[xTicks.length - 1] ?? 1, ...xs, xMin + 1);
    const yMin = Math.min(yTicks[0] ?? 0, ...ys);
    const yMax = Math.max(yTicks[yTicks.length - 1] ?? 1, ...ys, yMin + 1);
    const xAt = (x: number) => padL + ((x - xMin) / (xMax - xMin)) * plotW;
    const yAt = (y: number) => padT + plotH - ((y - yMin) / (yMax - yMin)) * plotH;

    return svg`
      <svg class="ui-chart__svg" viewBox="0 0 ${SVG_W} ${height}" role="img" aria-label="Scatter plot">
        ${yTicks.map(t => {
          const y = yAt(t);
          return svg`
            <line class="ui-chart__grid" x1=${padL} y1=${y} x2=${SVG_W - padR} y2=${y} />
            <text class="ui-chart__tick" x=${padL - 7} y=${y + 3.5} text-anchor="end">
              ${formatCompactNumber(t, unit)}
            </text>
          `;
        })}
        ${xTicks.map(t => {
          const x = xAt(t);
          return svg`
            <line class="ui-chart__grid" x1=${x} y1=${padT} x2=${x} y2=${padT + plotH} />
            <text class="ui-chart__tick" x=${x} y=${padT + plotH + 15} text-anchor="middle">
              ${formatCompactNumber(t)}
            </text>
          `;
        })}
        <line class="ui-chart__axis" x1=${padL} y1=${padT + plotH} x2=${SVG_W - padR} y2=${padT + plotH} />
        <line class="ui-chart__axis" x1=${padL} y1=${padT} x2=${padL} y2=${padT + plotH} />
        ${series.map(s =>
          s.points.map((pt, idx) => {
            const cx = xAt(pt.x);
            const cy = yAt(pt.y);
            const datumKey = pt.label ?? `${s.name} #${idx + 1}`;
            const isSel = selected === datumKey;
            const isHov = this.hovered?.key === datumKey;
            return svg`
              <circle
                class="ui-chart__datum"
                cx=${cx}
                cy=${cy}
                r=${isSel || isHov ? 6.5 : 5}
                fill=${s.color}
                fill-opacity="0.82"
                stroke=${isSel ? 'var(--ui-text)' : 'var(--ui-surface)'}
                stroke-width=${isSel ? 2 : 1.4}
                data-datum=${datumKey}
                data-selected=${String(isSel)}
                @mouseenter=${() =>
                  this.setHovered({
                    key: datumKey,
                    title: datumKey,
                    detail: `(${formatCompactNumber(pt.x)}, ${formatCompactNumber(pt.y, unit)})`,
                    color: s.color,
                  })}
                @mouseleave=${() => this.setHovered(null)}
                @click=${() => this.selectDatum(datumKey, props)}
              />
              ${
                pt.label
                  ? svg`<text class="ui-chart__cat" x=${cx + 7} y=${cy + 3}>${truncateLabel(pt.label, 14)}</text>`
                  : nothing
              }
            `;
          }),
        )}
        ${
          xAxisLabel
            ? svg`<text class="ui-chart__axis-title" x=${padL + plotW / 2} y=${height - 4} text-anchor="middle">${xAxisLabel}</text>`
            : nothing
        }
        ${
          yAxisLabel
            ? svg`<text class="ui-chart__axis-title" x="12" y=${padT + plotH / 2} text-anchor="middle" transform="rotate(-90 12 ${padT + plotH / 2})">${yAxisLabel}</text>`
            : nothing
        }
      </svg>
    `;
  }

  private renderDonut(
    labels: readonly string[],
    series: readonly ChartSeries[],
    height: number,
    unit: string | undefined,
    selected: string | null,
    props: Record<string, unknown>,
  ) {
    const first = series[0];
    const slices = (first?.values ?? []).map((val, idx) => ({
      label: labels[idx] ?? `Slice ${idx + 1}`,
      value: Math.max(0, val),
      color: CHART_PALETTE[idx % CHART_PALETTE.length] ?? '#3b82f6',
    }));
    const total = slices.reduce((acc, s) => acc + s.value, 0);
    if (slices.length === 0 || total <= 0) {
      return html`<div class="ui-chart__empty">No chart values to display.</div>`;
    }

    const size = clamp(height, 140, 210);
    const cx = size / 2;
    const cy = size / 2;
    const outerR = size * 0.44;
    const innerR = size * 0.27;
    let angle = -Math.PI / 2;
    const arcs = slices.map(slice => {
      const share = slice.value / total;
      const start = angle;
      const end = start + share * Math.PI * 2;
      angle = end;
      return {...slice, share, start, end};
    });

    const activeSlice =
      arcs.find(a => a.label === this.hovered?.key) ?? arcs.find(a => a.label === selected);
    const isAlreadyPercentTotal = unit === '%' && Math.abs(total - 100) < 0.01;
    const formatSliceDetail = (arc: {value: number; share: number}) =>
      isAlreadyPercentTotal
        ? `${Math.round(arc.share * 100)}%`
        : `${formatCompactNumber(arc.value, unit)} (${Math.round(arc.share * 100)}%)`;
    const formatLegendVal = (arc: {value: number; share: number}) =>
      isAlreadyPercentTotal
        ? `${Math.round(arc.share * 100)}%`
        : `${formatCompactNumber(arc.value, unit)} · ${Math.round(arc.share * 100)}%`;

    return html`
      <div class="ui-chart__donut-wrap">
        <svg
          class="ui-chart__donut-svg"
          width=${size}
          height=${size}
          viewBox="0 0 ${size} ${size}"
          role="img"
          aria-label="Donut chart"
        >
          ${arcs.map(arc => {
            const isSel = selected === arc.label;
            const path = describeArc(
              cx,
              cy,
              isSel ? outerR + 3 : outerR,
              innerR,
              arc.start,
              arc.end,
            );
            return svg`
              <path
                class="ui-chart__datum"
                d=${path}
                fill=${arc.color}
                stroke="var(--ui-surface)"
                stroke-width="1.5"
                data-datum=${arc.label}
                data-selected=${String(isSel)}
                @mouseenter=${() =>
                  this.setHovered({
                    key: arc.label,
                    title: arc.label,
                    detail: formatSliceDetail(arc),
                    color: arc.color,
                  })}
                @mouseleave=${() => this.setHovered(null)}
                @click=${() => this.selectDatum(arc.label, props)}
              />
            `;
          })}
          <text
            x=${cx}
            y=${cy - 3}
            text-anchor="middle"
            fill="var(--ui-text)"
            font-size="14"
            font-weight="700"
            class="ui-mono"
          >
            ${activeSlice
              ? `${Math.round(activeSlice.share * 100)}%`
              : formatCompactNumber(total, unit)}
          </text>
          <text x=${cx} y=${cy + 13} text-anchor="middle" fill="var(--ui-muted)" font-size="10">
            ${truncateLabel(activeSlice ? activeSlice.label : 'Total', 14)}
          </text>
        </svg>
        <div class="ui-chart__donut-list">
          ${arcs.map(arc => {
            const isSel = selected === arc.label;
            return html`
              <button
                type="button"
                class="ui-chart__donut-row ${isSel ? 'ui-chart__donut-row--selected' : ''}"
                @mouseenter=${() =>
                  this.setHovered({
                    key: arc.label,
                    title: arc.label,
                    detail: formatSliceDetail(arc),
                    color: arc.color,
                  })}
                @mouseleave=${() => this.setHovered(null)}
                @click=${() => this.selectDatum(arc.label, props)}
              >
                <span class="ui-chart__donut-left">
                  <span class="ui-chart__swatch" style="background:${arc.color}"></span>
                  <span class="ui-chart__donut-name">${arc.label}</span>
                </span>
                <span class="ui-chart__donut-val ui-mono"> ${formatLegendVal(arc)} </span>
              </button>
            `;
          })}
        </div>
      </div>
    `;
  }

  override render() {
    const props = this.controller?.props as Record<string, unknown> | undefined;
    if (!props) return nothing;

    const variant = (asNonEmptyString(props['variant']) ?? 'bar') as ChartVariant;
    const series = parseSeries(props['series']);
    const labels = parseLabels(props['labels']);
    const title = asNonEmptyString(props['title']);
    const xAxisLabel = asNonEmptyString(props['xAxisLabel']);
    const yAxisLabel = asNonEmptyString(props['yAxisLabel']);
    const unit = asNonEmptyString(props['unit']) ?? undefined;
    const height = clamp(asFiniteNumber(props['height']) ?? 200, 140, 340);
    const showLegend =
      typeof props['showLegend'] === 'boolean'
        ? props['showLegend']
        : variant !== 'donut' && series.length > 1;
    const selected = this.readSelected(props);

    const hasData =
      variant === 'scatter'
        ? series.some(s => s.points.length > 0)
        : series.some(s => s.values.length > 0);

    return html`
      <section class="ui-chart" aria-label=${title ?? `${variant} chart`}>
        ${title || this.hovered || selected
          ? html`
              <div class="ui-chart__head">
                <span class="ui-chart__title">${title ?? ''}</span>
                ${this.hovered
                  ? html`
                      <span class="ui-chart__tooltip">
                        <span
                          class="ui-chart__swatch"
                          style="background:${this.hovered.color}"
                        ></span>
                        <span>${this.hovered.title}:</span>
                        <span class="ui-mono">${this.hovered.detail}</span>
                      </span>
                    `
                  : selected
                    ? html`<span class="ui-pill ui-pill--info">Selected: ${selected}</span>`
                    : nothing}
              </div>
            `
          : nothing}
        ${!hasData
          ? html`<div class="ui-chart__empty">No chart data provided.</div>`
          : variant === 'donut'
            ? this.renderDonut(labels, series, height, unit, selected, props)
            : variant === 'horizontal-bar'
              ? this.renderHorizontalBars(labels, series, height, unit, xAxisLabel, selected, props)
              : variant === 'bar' || variant === 'stacked-bar'
                ? this.renderVerticalBars(
                    variant,
                    labels,
                    series,
                    height,
                    unit,
                    xAxisLabel,
                    yAxisLabel,
                    selected,
                    props,
                  )
                : variant === 'line' || variant === 'area'
                  ? this.renderLineOrArea(
                      variant,
                      labels,
                      series,
                      height,
                      unit,
                      xAxisLabel,
                      yAxisLabel,
                      selected,
                      props,
                    )
                  : this.renderScatter(
                      series,
                      height,
                      unit,
                      xAxisLabel,
                      yAxisLabel,
                      selected,
                      props,
                    )}
        ${showLegend && series.length > 0
          ? html`
              <div class="ui-chart__legend">
                ${series.map(
                  s => html`
                    <span class="ui-chart__legend-item">
                      <span class="ui-chart__swatch" style="background:${s.color}"></span>
                      <span>${s.name}</span>
                    </span>
                  `,
                )}
              </div>
            `
          : nothing}
      </section>
    `;
  }
}

export const A2uiChart = {
  ...ChartApi,
  tagName: A2uiChartElement.tagName,
  element: A2uiChartElement,
};

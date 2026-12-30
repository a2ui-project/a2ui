/*
 * Copyright 2026 Google LLC
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *      https://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import {css, html} from 'lit';
import {property} from 'lit/decorators.js';

import {A2uiLitElement} from '@a2ui/web_core/v1_0';

import type {LineChartApi} from '../v0_9/index.js';
import type {LineChartV1Api, PieChartV1Api} from '../v1/index.js';

/** Default chart height in pixels when `height` is not specified. */
export const DEFAULT_HEIGHT = 290;

/** One point of a `LineChart` series. */
export interface LineChartPoint {
  /** Horizontal position: a date string, a category label, or a number. */
  x: string | number;
  /** Vertical value. */
  y: number;
}

/** One named series of a `LineChart`. */
export interface LineChartSeries {
  /** Series name, shown in the legend. */
  name: string;
  /** Optional line color as a CSS color such as '#4285F4'. */
  color?: string;
  /** Points in display order. */
  points: LineChartPoint[];
}

/** One slice of a `PieChart`. */
export interface PieChartSlice {
  /** Slice name, shown in the legend and label. */
  name: string;
  /** Slice magnitude. Slice values together define the whole. */
  value: number;
  /** Optional slice color as a CSS color such as '#EA4335'. */
  color?: string;
}

/** How a `LineChart` interprets its horizontal axis values. */
export type LineChartXType = 'temporal' | 'ordinal' | 'quantitative';

/** Result returned by a Vega embed function. */
export interface VegaEmbedResult {
  view?: {
    finalize?: () => void;
  };
  finalize?: () => void;
}

/** Options passed to the Vega embed function. */
export interface VegaEmbedOptions {
  actions?: boolean | Record<string, boolean>;
  renderer?: 'canvas' | 'svg';
  [key: string]: unknown;
}

/**
 * Renders a Vega-Lite specification into a DOM element. `vega-embed` has
 * this signature; a sandboxed renderer or a test double can replace it.
 */
export type VegaEmbedFn = (
  el: HTMLElement,
  spec: Record<string, unknown>,
  options?: VegaEmbedOptions,
) => Promise<VegaEmbedResult | undefined>;

let cachedEmbedFn: VegaEmbedFn | undefined;

async function defaultVegaEmbed(
  el: HTMLElement,
  chartSpec: Record<string, unknown>,
  options?: VegaEmbedOptions,
): Promise<VegaEmbedResult | undefined> {
  if (!cachedEmbedFn) {
    const mod = (await import('vega-embed')) as unknown as {
      default?: VegaEmbedFn;
      embed?: VegaEmbedFn;
    };
    cachedEmbedFn = mod.default ?? mod.embed ?? (mod as unknown as VegaEmbedFn);
  }
  return cachedEmbedFn(el, chartSpec, options);
}

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null && !Array.isArray(val);
}

function asString(val: unknown): string | undefined {
  return typeof val === 'string' && val !== '' ? val : undefined;
}

function asFiniteNumber(val: unknown): number | undefined {
  return typeof val === 'number' && Number.isFinite(val) ? val : undefined;
}

function asBoolean(val: unknown): boolean | undefined {
  return typeof val === 'boolean' ? val : undefined;
}

function toLineSeries(val: unknown): LineChartSeries[] {
  if (!Array.isArray(val)) return [];
  const series: LineChartSeries[] = [];
  for (const item of val) {
    if (!isPlainObject(item) || typeof item['name'] !== 'string') continue;
    const points: LineChartPoint[] = [];
    if (Array.isArray(item['points'])) {
      for (const p of item['points']) {
        if (!isPlainObject(p)) continue;
        const x = p['x'];
        const y = asFiniteNumber(p['y']);
        if ((typeof x !== 'string' && typeof x !== 'number') || y === undefined) continue;
        points.push({x, y});
      }
    }
    const color = asString(item['color']);
    series.push(color ? {name: item['name'], color, points} : {name: item['name'], points});
  }
  return series;
}

function toPieSlices(val: unknown): PieChartSlice[] {
  if (!Array.isArray(val)) return [];
  const slices: PieChartSlice[] = [];
  for (const item of val) {
    if (!isPlainObject(item) || typeof item['name'] !== 'string') continue;
    const value = asFiniteNumber(item['value']);
    if (value === undefined || value < 0) continue;
    const color = asString(item['color']);
    slices.push(color ? {name: item['name'], value, color} : {name: item['name'], value});
  }
  return slices;
}

/**
 * Translates typed `LineChart` properties into a Vega-Lite specification.
 * Invalid points and series are dropped, so a renderer never hands Vega a
 * spec it cannot parse.
 */
export function lineChartToVegaSpec(props: Record<string, unknown>): Record<string, unknown> {
  const series = toLineSeries(props['series']);
  const values: Array<Record<string, unknown>> = [];
  for (const s of series) {
    for (const p of s.points) {
      const row: Record<string, unknown> = {x: p.x, y: p.y, series: s.name};
      if (s.color) row['color'] = s.color;
      values.push(row);
    }
  }
  const xType = props['xType'];
  const xFieldType =
    xType === 'ordinal' ? 'nominal' : xType === 'quantitative' ? 'quantitative' : 'temporal';
  const xDef: Record<string, unknown> = {field: 'x', type: xFieldType};
  const xTitle = asString(props['xLabel']);
  if (xTitle) xDef['title'] = xTitle;
  const yDef: Record<string, unknown> = {field: 'y', type: 'quantitative'};
  const yTitle = asString(props['yLabel']);
  if (yTitle) yDef['title'] = yTitle;
  const mark: string | Record<string, unknown> =
    asBoolean(props['showPoints']) === true ? {type: 'line', point: true} : 'line';
  const spec: Record<string, unknown> = {
    data: {values},
    mark,
    encoding: {
      x: xDef,
      y: yDef,
      color: {field: 'series', type: 'nominal'},
    },
  };
  const title = asString(props['title']);
  if (title) spec['title'] = title;
  if (series.length === 1 && series[0]?.color) {
    spec['encoding'] = {
      x: xDef,
      y: yDef,
      color: {value: series[0].color},
    };
  }
  return spec;
}

/**
 * Translates typed `PieChart` properties into a Vega-Lite specification.
 * Slices with invalid or negative values are dropped.
 */
export function pieChartToVegaSpec(props: Record<string, unknown>): Record<string, unknown> {
  const slices = toPieSlices(props['slices']);
  const mark: Record<string, unknown> = {type: 'arc'};
  if (asBoolean(props['donut']) === true) mark['innerRadius'] = 60;
  const encoding: Record<string, unknown> = {
    theta: {field: 'value', type: 'quantitative'},
    color: {field: 'name', type: 'nominal'},
  };
  if (asBoolean(props['showLabels']) !== false) {
    encoding['text'] = {
      field: 'value',
      type: 'quantitative',
      format: '.1%',
      aggregate: 'fraction',
    };
  }
  const spec: Record<string, unknown> = {
    data: {values: slices},
    mark,
    encoding,
  };
  const title = asString(props['title']);
  if (title) spec['title'] = title;
  return spec;
}

const chartStyles = css`
  :host {
    display: block;
    width: 100%;
  }

  .chart-container {
    width: 100%;
    position: relative;
    overflow: hidden;
  }

  .chart-container iframe {
    border: none;
    width: 100%;
    height: 100%;
  }
`;

/**
 * Shared embed plumbing for the typed chart elements: measures the
 * container, embeds the generated Vega-Lite spec with `vega-embed`, and
 * tears the view down on disconnect or re-render.
 */
abstract class A2uiChartElementBase extends A2uiLitElement<
  typeof LineChartApi | typeof LineChartV1Api | typeof PieChartV1Api
> {
  /** Height in pixels for standalone use; `controller.props.height` takes precedence. */
  @property({attribute: false}) height: number | null = DEFAULT_HEIGHT;

  /** Per-element embed function override. */
  @property({attribute: false}) embedFn?: VegaEmbedFn;

  static override styles = chartStyles;

  private embedResult?: VegaEmbedResult;
  private renderAbortController?: AbortController;

  /** Embed function used when an element does not set its own `embedFn`. */
  static defaultEmbedFn: VegaEmbedFn = defaultVegaEmbed;

  protected get resolvedHeight(): number {
    const raw =
      this.controller?.props?.height !== undefined ? this.controller.props.height : this.height;
    return typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_HEIGHT;
  }

  protected get chartContainer(): HTMLElement | null {
    return this.renderRoot.querySelector<HTMLElement>('#chart-container');
  }

  /** The Vega-Lite spec for the current properties, or null to render nothing. */
  protected abstract chartSpec(): Record<string, unknown> | null;

  /** Fallback accessible name when the surface provides none. */
  protected abstract fallbackLabel(): string;

  protected override updated() {
    void this.renderChart();
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    this.destroyChart();
  }

  protected override render() {
    const effectiveHeight = this.resolvedHeight;
    return html`
      <div
        id="chart-container"
        class="chart-container"
        style="height: ${effectiveHeight}px; min-height: ${effectiveHeight}px;"
      ></div>
    `;
  }

  private destroyChart() {
    this.renderAbortController?.abort();
    this.renderAbortController = undefined;
    this.embedResult?.finalize?.();
    this.embedResult?.view?.finalize?.();
    this.embedResult = undefined;
    this.chartContainer?.replaceChildren();
  }

  private async renderChart() {
    this.destroyChart();
    const spec = this.chartSpec();
    const container = this.chartContainer;
    if (!spec || !container) return;

    const abortController = new AbortController();
    this.renderAbortController = abortController;
    try {
      const wrapper = document.createElement('div');
      wrapper.style.width = '100%';
      wrapper.style.height = '100%';
      container.appendChild(wrapper);
      const embed =
        this.embedFn ?? (this.constructor as typeof A2uiChartElementBase).defaultEmbedFn;
      const result = await embed(wrapper, spec, {actions: false, renderer: 'svg'});
      if (abortController.signal.aborted) {
        result?.finalize?.();
        result?.view?.finalize?.();
        return;
      }
      this.embedResult = result;
      const iframe = wrapper.querySelector('iframe');
      if (iframe) {
        iframe.style.height = `${this.resolvedHeight}px`;
        const label = this.resolveAccessibleLabel(spec);
        if (!iframe.getAttribute('title')) iframe.setAttribute('title', label);
        if (!iframe.getAttribute('aria-label')) iframe.setAttribute('aria-label', label);
      }
    } catch (e) {
      if (!abortController.signal.aborted) {
        console.error('A2UI chart Error:', e);
      }
    }
  }

  private resolveAccessibleLabel(spec: Record<string, unknown>): string {
    const a11y = (this.controller?.props as {accessibility?: {label?: string}} | undefined)
      ?.accessibility;
    if (typeof a11y?.label === 'string' && a11y.label.trim() !== '') {
      return a11y.label;
    }
    const title = spec['title'];
    if (typeof title === 'string' && title.trim() !== '') return title;
    return this.fallbackLabel();
  }
}

/**
 * `<a2ui-line-chart>`: renders a typed `LineChart`. Inside a surface it
 * reads its properties from its controller; standalone it reads the
 * `series`, `title`, `xLabel`, `yLabel`, `xType`, `showPoints`, and
 * `height` properties directly.
 */
export class A2uiLineChartElement extends A2uiChartElementBase {
  static readonly tagName = 'a2ui-line-chart';

  @property({attribute: false}) series?: unknown;
  @property({attribute: false}) chartTitle?: string;
  @property({attribute: false}) xLabel?: string;
  @property({attribute: false}) yLabel?: string;
  @property({attribute: false}) xType?: LineChartXType;
  @property({attribute: false}) showPoints?: boolean;

  protected override chartSpec(): Record<string, unknown> | null {
    const controllerProps = this.controller?.props as Record<string, unknown> | undefined;
    const props: Record<string, unknown> = controllerProps ?? {
      series: this.series,
      title: this.chartTitle,
      xLabel: this.xLabel,
      yLabel: this.yLabel,
      xType: this.xType,
      showPoints: this.showPoints,
    };
    if (toLineSeries(props['series']).length === 0) return null;
    return lineChartToVegaSpec(props);
  }

  protected override fallbackLabel(): string {
    return 'Line chart';
  }
}

/**
 * `<a2ui-pie-chart>`: renders a typed `PieChart`. Inside a surface it reads
 * its properties from its controller; standalone it reads the `slices`,
 * `title`, `donut`, `showLabels`, and `height` properties directly.
 */
export class A2uiPieChartElement extends A2uiChartElementBase {
  static readonly tagName = 'a2ui-pie-chart';

  @property({attribute: false}) slices?: unknown;
  @property({attribute: false}) chartTitle?: string;
  @property({attribute: false}) donut?: boolean;
  @property({attribute: false}) showLabels?: boolean;

  protected override chartSpec(): Record<string, unknown> | null {
    const controllerProps = this.controller?.props as Record<string, unknown> | undefined;
    const props: Record<string, unknown> = controllerProps ?? {
      slices: this.slices,
      title: this.chartTitle,
      donut: this.donut,
      showLabels: this.showLabels,
    };
    if (toPieSlices(props['slices']).length === 0) return null;
    return pieChartToVegaSpec(props);
  }

  protected override fallbackLabel(): string {
    return 'Pie chart';
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'a2ui-line-chart': A2uiLineChartElement;
    'a2ui-pie-chart': A2uiPieChartElement;
  }
}

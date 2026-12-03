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
 * Shared design tokens, semantic tone styling, math helpers, and two-way A2UI
 * binding utilities for `interactiveUiCatalog` Lit Web Components.
 */

import {css} from 'lit';

export type UiTone = 'neutral' | 'info' | 'active' | 'success' | 'warning' | 'danger';

const VALID_TONES: ReadonlySet<string> = new Set([
  'neutral',
  'info',
  'active',
  'success',
  'warning',
  'danger',
]);

/** Accessible, light-and-dark-calibrated series palette for inline SVG charts. */
export const CHART_PALETTE: readonly string[] = [
  '#3b82f6',
  '#10b981',
  '#f59e0b',
  '#8b5cf6',
  '#ef4444',
  '#06b6d4',
  '#ec4899',
  '#84cc16',
];

/**
 * Shared CSS foundation using MCP Apps host CSS variables (`--color-*`, `--font-*`,
 * `--border-radius-*`) with calibrated `light-dark(...)` fallbacks so every component
 * blends cleanly into light and dark MCP Apps hosts.
 */
export const INTERACTIVE_UI_SHARED_CSS = css`
  :host {
    display: block;
    box-sizing: border-box;
    font-family: var(--font-sans, system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif);
    color: var(--color-text-primary, light-dark(#111827, #f1f5f9));
    --ui-bg: var(--color-background-primary, light-dark(#ffffff, #111622));
    --ui-surface: var(--color-background-secondary, light-dark(#f8fafc, #182030));
    --ui-surface-hover: var(--color-background-tertiary, light-dark(#eef2f7, #222d42));
    --ui-text: var(--color-text-primary, light-dark(#111827, #f1f5f9));
    --ui-muted: var(--color-text-secondary, light-dark(#4b5563, #94a3b8));
    --ui-border: var(--color-border-primary, light-dark(#d1d5db, #2a364c));
    --ui-accent: var(--color-ring-primary, light-dark(#2563eb, #3b82f6));
    --ui-radius: var(--border-radius-md, 10px);
    --ui-mono: var(--font-mono, ui-monospace, 'SFMono-Regular', Menlo, Monaco, Consolas, monospace);
    --ui-tone-neutral-bg: light-dark(#f1f5f9, rgba(148, 163, 184, 0.14));
    --ui-tone-neutral-fg: light-dark(#475569, #cbd5e1);
    --ui-tone-neutral-bd: light-dark(#cbd5e1, rgba(148, 163, 184, 0.3));
    --ui-tone-neutral-bar: light-dark(#64748b, #94a3b8);

    --ui-tone-info-bg: light-dark(#eff6ff, rgba(59, 130, 246, 0.16));
    --ui-tone-info-fg: light-dark(#1d4ed8, #93c5fd);
    --ui-tone-info-bd: light-dark(#bfdbfe, rgba(59, 130, 246, 0.38));
    --ui-tone-info-bar: light-dark(#2563eb, #3b82f6);

    --ui-tone-active-bg: light-dark(#eef2ff, rgba(99, 102, 241, 0.18));
    --ui-tone-active-fg: light-dark(#4338ca, #a5b4fc);
    --ui-tone-active-bd: light-dark(#c7d2fe, rgba(99, 102, 241, 0.42));
    --ui-tone-active-bar: light-dark(#4f46e5, #6366f1);

    --ui-tone-success-bg: light-dark(#ecfdf5, rgba(16, 185, 129, 0.16));
    --ui-tone-success-fg: light-dark(#047857, #34d399);
    --ui-tone-success-bd: light-dark(#a7f3d0, rgba(16, 185, 129, 0.38));
    --ui-tone-success-bar: light-dark(#059669, #10b981);

    --ui-tone-warning-bg: light-dark(#fffbeb, rgba(245, 158, 11, 0.16));
    --ui-tone-warning-fg: light-dark(#b45309, #fbbf24);
    --ui-tone-warning-bd: light-dark(#fde68a, rgba(245, 158, 11, 0.4));
    --ui-tone-warning-bar: light-dark(#d97706, #f59e0b);

    --ui-tone-danger-bg: light-dark(#fef2f2, rgba(239, 68, 68, 0.16));
    --ui-tone-danger-fg: light-dark(#b91c1c, #f87171);
    --ui-tone-danger-bd: light-dark(#fecaca, rgba(239, 68, 68, 0.4));
    --ui-tone-danger-bar: light-dark(#dc2626, #ef4444);
  }

  .ui-mono {
    font-family: var(--ui-mono);
    font-variant-numeric: tabular-nums;
  }

  .ui-pill {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 2px 8px;
    border-radius: 999px;
    font-size: 11px;
    font-weight: 600;
    line-height: 1.35;
    white-space: nowrap;
    border: 1px solid var(--ui-tone-neutral-bd);
    background: var(--ui-tone-neutral-bg);
    color: var(--ui-tone-neutral-fg);
  }
  .ui-pill--info {
    background: var(--ui-tone-info-bg);
    color: var(--ui-tone-info-fg);
    border-color: var(--ui-tone-info-bd);
  }
  .ui-pill--active {
    background: var(--ui-tone-active-bg);
    color: var(--ui-tone-active-fg);
    border-color: var(--ui-tone-active-bd);
  }
  .ui-pill--success {
    background: var(--ui-tone-success-bg);
    color: var(--ui-tone-success-fg);
    border-color: var(--ui-tone-success-bd);
  }
  .ui-pill--warning {
    background: var(--ui-tone-warning-bg);
    color: var(--ui-tone-warning-fg);
    border-color: var(--ui-tone-warning-bd);
  }
  .ui-pill--danger {
    background: var(--ui-tone-danger-bg);
    color: var(--ui-tone-danger-fg);
    border-color: var(--ui-tone-danger-bd);
  }
`;

/** Normalizes an arbitrary string to a valid {@link UiTone}. */
export function normalizeTone(value: unknown, fallback: UiTone = 'neutral'): UiTone {
  if (typeof value === 'string' && VALID_TONES.has(value)) {
    return value as UiTone;
  }
  return fallback;
}

interface BoundDataElement {
  readonly node?: {
    readonly context?: {readonly dataContext?: {set(path: string, value: unknown): void}};
  };
  readonly context?: {readonly dataContext?: {set(path: string, value: unknown): void}};
}

/**
 * Safely writes a two-way bound A2UI property via its generated setter.
 * Returns `true` if a bound setter or fallback path handled the write.
 */
export function writeBoundProp<T>(
  el: BoundDataElement,
  props: Record<string, unknown>,
  setterName: string,
  fallbackPath: string | null,
  value: T,
): boolean {
  const setter = props[setterName];
  if (typeof setter === 'function') {
    (setter as (next: T) => void)(value);
    return true;
  }
  const dataContext = el.node?.context?.dataContext ?? el.context?.dataContext;
  if (fallbackPath && dataContext) {
    dataContext.set(fallbackPath, value);
    return true;
  }
  return false;
}

/** Parses a finite number from unknown input. */
export function asFiniteNumber(val: unknown): number | null {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string' && val.trim().length > 0) {
    const n = Number(val);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

/** Returns a trimmed non-empty string or `null`. */
export function asNonEmptyString(val: unknown): string | null {
  if (typeof val !== 'string') return null;
  const trimmed = val.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/** Clamps a number to `[min, max]`. */
export function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

/** Returns `true` for safe openable external URLs (`http:`, `https:`, `mailto:`). */
export function isSafeHttpUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return (
      parsed.protocol === 'http:' || parsed.protocol === 'https:' || parsed.protocol === 'mailto:'
    );
  } catch {
    return false;
  }
}

const SAFE_RASTER_DATA_URI_RE =
  /^data:image\/(?:jpeg|jpg|png|webp|gif|avif);base64,[A-Za-z0-9+/=]+$/i;

/**
 * Returns `true` only for inline base64 raster data URIs (`data:image/*;base64,...`).
 * External `http:` and `https:` URLs are rejected to preserve the zero-egress sandbox.
 */
export function isSafeImageUrl(url: string): boolean {
  const trimmed = url.trim();
  return trimmed.length > 0 && SAFE_RASTER_DATA_URI_RE.test(trimmed);
}

/** Generates clean evenly-spaced axis ticks covering `[min, max]`. */
export function niceTicks(min: number, max: number, targetCount = 5): number[] {
  if (!Number.isFinite(min) || !Number.isFinite(max)) return [0];
  if (Math.abs(max - min) < 1e-12) return [min];
  const lo = Math.min(min, max);
  const hi = Math.max(min, max);
  const rawStep = (hi - lo) / Math.max(2, targetCount - 1);
  const mag = 10 ** Math.floor(Math.log10(rawStep));
  const norm = rawStep / mag;
  const niceNorm = norm <= 1.5 ? 1 : norm <= 3 ? 2 : norm <= 7 ? 5 : 10;
  const step = niceNorm * mag;
  const start = Math.floor(lo / step + 1e-9) * step;
  const ticks: number[] = [];
  for (let v = start; v <= hi + step * 0.5 && ticks.length < 12; v += step) {
    const rounded = Math.abs(v) < 1e-10 ? 0 : Number(v.toPrecision(10));
    ticks.push(rounded);
  }
  if (ticks.length < 2) return [lo, hi];
  return ticks;
}

/** Formats numeric readouts cleanly for axis labels and tooltips. */
export function formatCompactNumber(value: number, unit?: string): string {
  if (!Number.isFinite(value)) return '—';
  const abs = Math.abs(value);
  let num: string;
  if (abs >= 1_000_000) {
    num = `${(value / 1_000_000).toFixed(abs >= 10_000_000 ? 0 : 1)}M`;
  } else if (abs >= 10_000) {
    num = `${(value / 1_000).toFixed(abs >= 100_000 ? 0 : 1)}k`;
  } else if (Number.isInteger(value)) {
    num = value.toLocaleString('en-US');
  } else {
    num = Number(value.toFixed(abs < 10 ? 2 : 1)).toString();
  }
  if (!unit) return num;
  if (unit === '%' || unit === 'x') return `${num}${unit}`;
  if (unit === '$' || unit === '€' || unit === '£') return `${unit}${num}`;
  return `${num} ${unit}`;
}

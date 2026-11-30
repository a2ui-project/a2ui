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
 * Shared math, axis-tick, theme-token, and two-way A2UI binding helpers for the
 * Astronomy Discoveries custom Lit A2UI v1.0 catalog widgets.
 */

import {css, svg, type SVGTemplateResult} from 'lit';

import type {A2uiLitElement} from '@a2ui/web_core/v1_0';

export const OBSERVATORY_PLOT_BG = '#0d1017';
export const OBSERVATORY_GRID = '#1f2735';
export const OBSERVATORY_BORDER = '#243044';
export const OBSERVATORY_AXIS_TEXT = '#8494ab';

/**
 * Shared base typography, card chrome, and tactile observatory range-slider styles
 * adapting cleanly to light and dark MCP Apps host themes while preserving crisp
 * obsidian plot canvases.
 */
export const ASTRO_SHARED_CSS = css`
  :host {
    display: block;
    box-sizing: border-box;
    font-family: var(--font-sans, system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif);
    --astro-mono: var(
      --font-mono,
      ui-monospace,
      'SFMono-Regular',
      Menlo,
      Monaco,
      Consolas,
      monospace
    );
    --astro-panel-bg: var(--color-background-secondary, light-dark(#ffffff, #141923));
    --astro-panel-border: var(--color-border-primary, light-dark(#cbd5e1, #263144));
    --astro-text: var(--color-text-primary, light-dark(#0f172a, #e6edf7));
    --astro-muted: var(--color-text-secondary, light-dark(#475569, #8fa0b8));
    --astro-accent: var(--color-ring-primary, light-dark(#2563eb, #38bdf8));
    --astro-canvas-bg: #0d1017;
    --astro-canvas-border: #232d40;
  }
  .astro-card {
    display: flex;
    flex-direction: column;
    gap: 4px;
    padding: 6px 8px;
    border-radius: 9px;
    background: var(--astro-panel-bg);
    border: 1px solid var(--astro-panel-border);
    color: var(--astro-text);
    box-sizing: border-box;
    height: 100%;
  }
  .astro-card__head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    flex-wrap: wrap;
    min-height: 20px;
  }
  .astro-card__title-wrap {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
  }
  .astro-card__title {
    font-size: 11.5px;
    font-weight: 700;
    letter-spacing: -0.01em;
    color: var(--astro-text);
    white-space: nowrap;
  }
  .astro-mono {
    font-family: var(--astro-mono);
    font-variant-numeric: tabular-nums;
  }
  .astro-canvas-wrap {
    position: relative;
    width: 100%;
    border-radius: 7px;
    overflow: hidden;
    background: var(--astro-canvas-bg);
    border: 1px solid var(--astro-canvas-border);
  }
  .astro-svg {
    display: block;
    width: 100%;
    height: auto;
    user-select: none;
  }
  .astro-seg {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    padding: 2px;
    border-radius: 7px;
    background: light-dark(#eef2f7, #0b0f17);
    border: 1px solid var(--astro-panel-border);
  }
  .astro-seg__btn {
    padding: 2px 7px;
    border: none;
    border-radius: 5px;
    background: transparent;
    color: var(--astro-muted);
    font: inherit;
    font-size: 10px;
    font-weight: 600;
    cursor: pointer;
    white-space: nowrap;
    line-height: 1.35;
    transition:
      background-color 110ms ease,
      color 110ms ease;
  }
  .astro-seg__btn:hover {
    color: var(--astro-text);
  }
  .astro-seg__btn--active {
    background: light-dark(#2563eb, #1e3a5f);
    color: light-dark(#ffffff, #7dd3fc);
    font-weight: 700;
  }
  .astro-badge {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 1.5px 6.5px;
    border-radius: 999px;
    font-size: 10px;
    font-weight: 700;
    line-height: 1.3;
    white-space: nowrap;
    border: 1px solid transparent;
  }
  .astro-badge--green {
    background: light-dark(#dcfce7, rgba(34, 197, 94, 0.16));
    color: light-dark(#15803d, #4ade80);
    border-color: light-dark(#bbf7d0, rgba(34, 197, 94, 0.35));
  }
  .astro-badge--blue {
    background: light-dark(#dbeafe, rgba(56, 189, 248, 0.16));
    color: light-dark(#1d4ed8, #7dd3fc);
    border-color: light-dark(#bfdbfe, rgba(56, 189, 248, 0.35));
  }
  .astro-badge--amber {
    background: light-dark(#fef3c7, rgba(245, 158, 11, 0.16));
    color: light-dark(#b45309, #fbbf24);
    border-color: light-dark(#fde68a, rgba(245, 158, 11, 0.38));
  }
  .astro-badge--rose {
    background: light-dark(#fee2e2, rgba(239, 68, 68, 0.16));
    color: light-dark(#b91c1c, #f87171);
    border-color: light-dark(#fecaca, rgba(239, 68, 68, 0.38));
  }
  .astro-badge--neutral {
    background: light-dark(#f1f5f9, rgba(148, 163, 184, 0.12));
    color: var(--astro-muted);
    border-color: var(--astro-panel-border);
  }
  .astro-slider {
    -webkit-appearance: none;
    appearance: none;
    height: 4px;
    border-radius: 999px;
    background: light-dark(#cbd5e1, #263449);
    outline: none;
    cursor: pointer;
    accent-color: #3b82f6;
  }
  .astro-slider::-webkit-slider-thumb {
    -webkit-appearance: none;
    appearance: none;
    width: 12px;
    height: 12px;
    border-radius: 50%;
    background: #3b82f6;
    border: 2px solid light-dark(#ffffff, #e2e8f0);
    box-shadow: 0 0 0 1px rgba(59, 130, 246, 0.45);
    cursor: pointer;
  }
  .astro-slider::-moz-range-thumb {
    width: 12px;
    height: 12px;
    border-radius: 50%;
    background: #3b82f6;
    border: 2px solid light-dark(#ffffff, #e2e8f0);
    cursor: pointer;
  }
  .astro-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 4px;
    padding: 2.5px 7px;
    border-radius: 6px;
    border: 1px solid var(--astro-panel-border);
    background: light-dark(#f1f5f9, #1c2433);
    color: var(--astro-text);
    font: inherit;
    font-size: 10px;
    font-weight: 700;
    cursor: pointer;
    white-space: nowrap;
    line-height: 1.3;
    transition:
      background-color 110ms ease,
      border-color 110ms ease;
  }
  .astro-btn:hover {
    border-color: var(--astro-accent);
  }
  .astro-btn--primary {
    background: #2563eb;
    border-color: #3b82f6;
    color: #ffffff;
  }
  .astro-btn--primary:hover {
    background: #1d4ed8;
    border-color: #60a5fa;
  }
  .astro-btn--ghost {
    background: transparent;
    border-color: transparent;
    color: var(--astro-accent);
  }
  .astro-btn--ghost:hover {
    background: light-dark(#eff6ff, rgba(56, 189, 248, 0.12));
  }
`;

/** Safely writes a two-way bound A2UI property via its generated setter or DataContext fallback. */
export function writeBoundProp<T>(
  el: A2uiLitElement<any, any>,
  props: Record<string, unknown>,
  setterName: string,
  fallbackPath: string | null,
  value: T,
): void {
  const setter = props[setterName];
  if (typeof setter === 'function') {
    (setter as (next: T) => void)(value);
    return;
  }
  const dataContext = el.node?.context?.dataContext ?? el.context?.dataContext;
  if (fallbackPath && dataContext) {
    dataContext.set(fallbackPath, value);
  }
}

/** Parses a finite number from unknown controller prop input. */
export function asFiniteNum(val: unknown): number | null {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string' && val.trim().length > 0) {
    const n = Number(val);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

/** Clamps a numeric value to `[min, max]`. */
export function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

/** Linearly maps `v` from `[d0, d1]` to `[r0, r1]`. */
export function mapLinear(v: number, d0: number, d1: number, r0: number, r1: number): number {
  const span = d1 - d0;
  if (Math.abs(span) < 1e-12) return (r0 + r1) / 2;
  return r0 + ((v - d0) / span) * (r1 - r0);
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
  const start = Math.ceil(lo / step - 1e-9) * step;
  const ticks: number[] = [];
  for (let v = start; v <= hi + step * 1e-6 && ticks.length < 16; v += step) {
    const rounded = Math.abs(v) < 1e-10 ? 0 : Number(v.toPrecision(10));
    ticks.push(rounded);
  }
  if (ticks.length < 2) return [lo, hi];
  return ticks;
}

/** Formats a numeric period cleanly for tabular monospace readouts. */
export function formatPeriodDays(period: number): string {
  if (!Number.isFinite(period)) return '—';
  if (period >= 100) return `${period.toFixed(4)} d`;
  if (period >= 10) return `${period.toFixed(7)} d`;
  return `${period.toFixed(6)} d`;
}

/** Returns CSS modifier for a verdict badge (`Confirmed`, `Candidate`, `Needs Vetting`). */
export function verdictTone(verdict: string): 'green' | 'blue' | 'amber' {
  if (verdict === 'Confirmed') return 'green';
  if (verdict === 'Needs Vetting') return 'amber';
  return 'blue';
}

/** Compact inline SVG observatory dome / sparkle glyph (zero external assets). */
export function renderTelescopeGlyph(size = 13): SVGTemplateResult {
  return svg`
    <svg width=${size} height=${size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <circle cx="8" cy="8" r="6.2" stroke="currentColor" stroke-width="1.3" opacity="0.55" />
      <path d="M8 2.4v2.2M8 11.4v2.2M2.4 8h2.2M11.4 8h2.2" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" />
      <circle cx="8" cy="8" r="1.7" fill="currentColor" />
    </svg>
  `;
}

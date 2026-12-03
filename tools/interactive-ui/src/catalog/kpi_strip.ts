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

/** `KpiStrip`: compact horizontal grid of 2-4 KPI summary tiles. */

import {css, html, nothing} from 'lit';
import {z} from 'zod';

import {A2uiLitElement, type ComponentApi, DynamicValueSchema, spec} from '@a2ui/web_core/v1_0';

import {asNonEmptyString, INTERACTIVE_UI_SHARED_CSS, type UiTone, normalizeTone} from './shared.js';

interface KpiItem {
  readonly label: string;
  readonly value: string;
  readonly delta?: string;
  readonly tone: UiTone;
}

function parseKpiItems(raw: unknown): KpiItem[] {
  if (!Array.isArray(raw)) return [];
  const parsed: KpiItem[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const rec = entry as Record<string, unknown>;
    const label = asNonEmptyString(rec['label']);
    const rawVal = rec['value'];
    const value =
      typeof rawVal === 'string'
        ? rawVal.trim()
        : typeof rawVal === 'number' && Number.isFinite(rawVal)
          ? String(rawVal)
          : '';
    if (!label || !value) continue;
    const delta = asNonEmptyString(rec['delta']) ?? undefined;
    parsed.push({
      label,
      value,
      delta,
      tone: normalizeTone(rec['tone'], 'neutral'),
    });
  }
  return parsed;
}

export const KpiStripApi = {
  name: 'KpiStrip',
  schema: spec(
    z
      .object({
        items: DynamicValueSchema.describe(
          'REF:#/$defs/DynamicValue|Array of 2-4 KPI tiles: [{label, value, delta?, tone?}].',
        ),
      })
      .describe('Compact horizontal strip of 2-4 headline KPI metric tiles with optional deltas.')
      .strict(),
    {mixins: [], required: ['items']},
  ),
} satisfies ComponentApi;

export class A2uiKpiStripElement extends A2uiLitElement<typeof KpiStripApi> {
  static readonly tagName = 'a2ui-ui-kpi-strip';

  static override styles = [
    INTERACTIVE_UI_SHARED_CSS,
    css`
      .ui-kpi {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(128px, 1fr));
        gap: 8px;
        width: 100%;
      }
      .ui-kpi__tile {
        display: flex;
        flex-direction: column;
        gap: 4px;
        padding: 10px 12px;
        border-radius: var(--ui-radius);
        background: var(--ui-surface);
        border: 1px solid var(--ui-border);
        min-width: 0;
      }
      .ui-kpi__label {
        font-size: 11px;
        font-weight: 600;
        color: var(--ui-muted);
        letter-spacing: 0.01em;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .ui-kpi__row {
        display: flex;
        align-items: baseline;
        justify-content: space-between;
        gap: 6px;
        flex-wrap: wrap;
      }
      .ui-kpi__value {
        font-size: 18px;
        font-weight: 700;
        line-height: 1.15;
        letter-spacing: -0.02em;
        color: var(--ui-text);
      }
      .ui-kpi__delta {
        font-size: 11px;
        font-weight: 600;
        padding: 1px 6px;
        border-radius: 999px;
      }
    `,
  ];

  protected override readonly api = KpiStripApi;

  override render() {
    const props = this.controller?.props as Record<string, unknown> | undefined;
    if (!props) return nothing;
    const items = parseKpiItems(props['items']);
    if (items.length === 0) return nothing;

    return html`
      <div class="ui-kpi" role="list" aria-label="Key metrics">
        ${items.map(
          item => html`
            <div class="ui-kpi__tile" role="listitem">
              <span class="ui-kpi__label" title=${item.label}>${item.label}</span>
              <div class="ui-kpi__row">
                <span class="ui-kpi__value ui-mono">${item.value}</span>
                ${item.delta
                  ? html`<span class="ui-pill ui-pill--${item.tone} ui-kpi__delta"
                      >${item.delta}</span
                    >`
                  : nothing}
              </div>
            </div>
          `,
        )}
      </div>
    `;
  }
}

export const A2uiKpiStrip = {
  ...KpiStripApi,
  tagName: A2uiKpiStripElement.tagName,
  element: A2uiKpiStripElement,
};

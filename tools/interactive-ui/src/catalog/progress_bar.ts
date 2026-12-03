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

/** `ProgressBar`: clean horizontal single-value or multi-segment progress track. */

import {css, html, nothing} from 'lit';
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
  asFiniteNumber,
  asNonEmptyString,
  clamp,
  INTERACTIVE_UI_SHARED_CSS,
  type UiTone,
  normalizeTone,
} from './shared.js';

interface ProgressSegment {
  readonly label: string;
  readonly value: number;
  readonly tone: UiTone;
}

const DEFAULT_SEGMENT_TONES: readonly UiTone[] = [
  'info',
  'success',
  'warning',
  'active',
  'danger',
  'neutral',
];

function parseSegments(raw: unknown): ProgressSegment[] {
  if (!Array.isArray(raw)) return [];
  const result: ProgressSegment[] = [];
  raw.forEach((entry, index) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return;
    const rec = entry as Record<string, unknown>;
    const label = asNonEmptyString(rec['label']) ?? `Segment ${index + 1}`;
    const value = asFiniteNumber(rec['value']);
    if (value === null || value < 0) return;
    const fallbackTone = DEFAULT_SEGMENT_TONES[index % DEFAULT_SEGMENT_TONES.length] ?? 'info';
    result.push({label, value, tone: normalizeTone(rec['tone'], fallbackTone)});
  });
  return result;
}

export const ProgressBarApi = {
  name: 'ProgressBar',
  schema: spec(
    z
      .object({
        value: DynamicNumberSchema.describe(
          'REF:#/$defs/DynamicNumber|Current progress value between 0 and max.',
        ).optional(),
        max: z
          .number()
          .positive()
          .default(100)
          .describe('Maximum value for the progress bar (default: 100).')
          .optional(),
        label: DynamicStringSchema.describe(
          'REF:#/$defs/DynamicString|Optional title displayed above the left side of the track.',
        ).optional(),
        summary: DynamicStringSchema.describe(
          'REF:#/$defs/DynamicString|Optional right-aligned status or value readout.',
        ).optional(),
        tone: z
          .enum(['neutral', 'info', 'success', 'warning', 'danger'])
          .default('info')
          .describe('Color tone of the filled progress track.')
          .optional(),
        segments: DynamicValueSchema.describe(
          'REF:#/$defs/DynamicValue|Optional array of {label, value, tone?} for a multi-segment stacked bar.',
        ).optional(),
      })
      .describe(
        'Horizontal progress track supporting single-value progress or multi-segment composition bars.',
      )
      .strict(),
    {mixins: []},
  ),
} satisfies ComponentApi;

export class A2uiProgressBarElement extends A2uiLitElement<typeof ProgressBarApi> {
  static readonly tagName = 'a2ui-ui-progress-bar';

  static override styles = [
    INTERACTIVE_UI_SHARED_CSS,
    css`
      .ui-prog {
        display: flex;
        flex-direction: column;
        gap: 5px;
        width: 100%;
      }
      .ui-prog__head {
        display: flex;
        align-items: baseline;
        justify-content: space-between;
        gap: 8px;
      }
      .ui-prog__label {
        font-size: 12px;
        font-weight: 600;
        color: var(--ui-text);
      }
      .ui-prog__summary {
        font-size: 11.5px;
        font-weight: 600;
        color: var(--ui-muted);
        white-space: nowrap;
      }
      .ui-prog__track {
        display: flex;
        width: 100%;
        height: 8px;
        border-radius: 999px;
        overflow: hidden;
        background: var(--ui-surface-hover);
        border: 1px solid color-mix(in oklab, var(--ui-border) 55%, transparent);
      }
      .ui-prog__fill {
        height: 100%;
        transition: width 160ms ease;
      }
      .ui-prog__fill--neutral {
        background: var(--ui-tone-neutral-bar);
      }
      .ui-prog__fill--info {
        background: var(--ui-tone-info-bar);
      }
      .ui-prog__fill--active {
        background: var(--ui-tone-active-bar);
      }
      .ui-prog__fill--success {
        background: var(--ui-tone-success-bar);
      }
      .ui-prog__fill--warning {
        background: var(--ui-tone-warning-bar);
      }
      .ui-prog__fill--danger {
        background: var(--ui-tone-danger-bar);
      }
      .ui-prog__seg + .ui-prog__seg {
        border-left: 1px solid var(--ui-bg);
      }
      .ui-prog__legend {
        display: flex;
        flex-wrap: wrap;
        gap: 4px 12px;
        font-size: 11px;
        color: var(--ui-muted);
      }
      .ui-prog__legend-item {
        display: inline-flex;
        align-items: center;
        gap: 5px;
      }
      .ui-prog__swatch {
        width: 7px;
        height: 7px;
        border-radius: 2px;
        flex-shrink: 0;
      }
    `,
  ];

  protected override readonly api = ProgressBarApi;

  override render() {
    const props = this.controller?.props as Record<string, unknown> | undefined;
    if (!props) return nothing;

    const max = asFiniteNumber(props['max']) ?? 100;
    const safeMax = max > 0 ? max : 100;
    const label = asNonEmptyString(props['label']);
    const summaryProp = asNonEmptyString(props['summary']);
    const tone = normalizeTone(props['tone'], 'info');
    const segments = parseSegments(props['segments']);

    if (segments.length > 0) {
      const segTotal = segments.reduce((acc, s) => acc + s.value, 0);
      const denom = Math.max(segTotal, safeMax, 1);
      const summary = summaryProp ?? `${Math.round(segTotal)} / ${Math.round(denom)}`;
      return html`
        <div class="ui-prog">
          ${label || summary
            ? html`
                <div class="ui-prog__head">
                  <span class="ui-prog__label">${label ?? ''}</span>
                  <span class="ui-prog__summary ui-mono">${summary}</span>
                </div>
              `
            : nothing}
          <div
            class="ui-prog__track"
            role="progressbar"
            aria-label=${label ?? 'Progress'}
            aria-valuemin="0"
            aria-valuemax=${denom}
            aria-valuenow=${segTotal}
          >
            ${segments.map(seg => {
              const pct = clamp((seg.value / denom) * 100, 0, 100);
              return html`<div
                class="ui-prog__fill ui-prog__seg ui-prog__fill--${seg.tone}"
                style="width: ${pct.toFixed(2)}%"
                title="${seg.label}: ${seg.value}"
              ></div>`;
            })}
          </div>
          <div class="ui-prog__legend">
            ${segments.map(
              seg => html`
                <span class="ui-prog__legend-item">
                  <span class="ui-prog__swatch ui-prog__fill--${seg.tone}"></span>
                  <span>${seg.label}</span>
                  <span class="ui-mono">(${seg.value})</span>
                </span>
              `,
            )}
          </div>
        </div>
      `;
    }

    const value = clamp(asFiniteNumber(props['value']) ?? 0, 0, safeMax);
    const pct = clamp((value / safeMax) * 100, 0, 100);
    const summary = summaryProp ?? `${Math.round(pct)}%`;

    return html`
      <div class="ui-prog">
        ${label || summary
          ? html`
              <div class="ui-prog__head">
                <span class="ui-prog__label">${label ?? ''}</span>
                <span class="ui-prog__summary ui-mono">${summary}</span>
              </div>
            `
          : nothing}
        <div
          class="ui-prog__track"
          role="progressbar"
          aria-label=${label ?? 'Progress'}
          aria-valuemin="0"
          aria-valuemax=${safeMax}
          aria-valuenow=${value}
        >
          <div class="ui-prog__fill ui-prog__fill--${tone}" style="width: ${pct.toFixed(2)}%"></div>
        </div>
      </div>
    `;
  }
}

export const A2uiProgressBar = {
  ...ProgressBarApi,
  tagName: A2uiProgressBarElement.tagName,
  element: A2uiProgressBarElement,
};

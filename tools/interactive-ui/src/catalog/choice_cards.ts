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
 * `ChoiceCards`: interactive decision cards with two-way `DynamicStringList` binding,
 * optional semantic badges, descriptions, single or multi-select modes, and quiet
 * secondary options (such as "Defer").
 */

import {css, html, nothing, svg} from 'lit';
import {z} from 'zod';

import {
  A2uiLitElement,
  type ComponentApi,
  DynamicStringListSchema,
  spec,
} from '@a2ui/web_core/v1_0';

import {
  INTERACTIVE_UI_SHARED_CSS,
  type UiTone,
  isSafeImageUrl,
  normalizeTone,
  writeBoundProp,
} from './shared.js';

interface ChoiceOption {
  readonly value: string;
  readonly label: string;
  readonly description?: string;
  readonly badge?: string;
  readonly tone?: UiTone;
  readonly quiet?: boolean;
  readonly imageUrl?: string;
  readonly imageAlt?: string;
  readonly imageFit?: 'cover' | 'contain';
}

const ChoiceOptionSchema = spec(
  z
    .object({
      value: z.string().describe('Stable option value stored in the bound `value` array.'),
      label: z.string().describe('Primary option heading.'),
      description: z
        .string()
        .describe('Optional concise explanation or tradeoff summary.')
        .optional(),
      badge: z
        .string()
        .describe('Optional short badge pill such as "Recommended" or "Fastest".')
        .optional(),
      tone: z
        .enum(['neutral', 'info', 'success', 'warning', 'danger'])
        .describe('Optional semantic tone for the badge pill.')
        .optional(),
      quiet: z
        .boolean()
        .describe('When true, renders as a subtle footer toggle pill (e.g. "Defer").')
        .optional(),
      imageUrl: z
        .string()
        .describe(
          'Optional inline base64 raster data URI (`data:image/*;base64,...`). External HTTP(S) URLs are ignored under strict zero-egress CSP.',
        )
        .optional(),
      imageAlt: z
        .string()
        .describe('Optional accessibility text for the option image (defaults to `label`).')
        .optional(),
      imageFit: z
        .enum(['cover', 'contain'])
        .describe('Optional image fit inside the media frame (default: "cover").')
        .optional(),
    })
    .strict(),
  {closure: 'additionalProperties'},
);

export const ChoiceCardsApi = {
  name: 'ChoiceCards',
  schema: spec(
    z
      .object({
        options: z
          .array(ChoiceOptionSchema)
          .min(1)
          .describe('Ordered list of selectable decision options.'),
        value: DynamicStringListSchema.describe(
          'REF:#/$defs/DynamicStringList|Writable bound list of selected option values, e.g. $/choice.',
        ),
        variant: z
          .enum(['single', 'multiple'])
          .default('single')
          .describe('Selection mode: "single" replaces selection; "multiple" toggles values.')
          .optional(),
        direction: z
          .enum(['column', 'row'])
          .default('column')
          .describe('Layout direction for main option cards (default: "column").')
          .optional(),
      })
      .describe(
        'Interactive decision cards with descriptions, recommendation badges, quiet footer pills, and two-way selection binding.',
      )
      .strict(),
    {mixins: [], required: ['options', 'value']},
  ),
} satisfies ComponentApi;

function renderCheckGlyph() {
  return svg`
    <svg width="10" height="10" viewBox="0 0 12 12" fill="none" aria-hidden="true">
      <path
        d="M2.5 6.3L4.9 8.7L9.5 3.6"
        stroke="currentColor"
        stroke-width="2"
        stroke-linecap="round"
        stroke-linejoin="round"
      />
    </svg>
  `;
}

export class A2uiChoiceCardsElement extends A2uiLitElement<typeof ChoiceCardsApi> {
  static readonly tagName = 'a2ui-ui-choice-cards';

  static override styles = [
    INTERACTIVE_UI_SHARED_CSS,
    css`
      .ui-cc {
        display: flex;
        flex-direction: column;
        gap: 8px;
        width: 100%;
      }
      .ui-cc__list {
        display: flex;
        flex-direction: column;
        gap: 7px;
        width: 100%;
      }
      .ui-cc__list--row {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
        gap: 9px;
      }
      .ui-cc__card {
        display: flex;
        align-items: flex-start;
        gap: 10px;
        width: 100%;
        padding: 10px 12px;
        text-align: left;
        font: inherit;
        color: var(--ui-text);
        background: var(--ui-surface);
        border: 1.5px solid var(--ui-border);
        border-radius: var(--ui-radius);
        cursor: pointer;
        box-sizing: border-box;
        transition:
          border-color 120ms ease,
          background-color 120ms ease,
          box-shadow 120ms ease;
      }
      .ui-cc__card--row-media {
        flex-direction: column;
        gap: 8px;
        padding: 8px 10px 10px;
      }
      .ui-cc__media-stage {
        position: relative;
        width: 100%;
        height: 118px;
        border-radius: 7px;
        overflow: hidden;
        background: var(--ui-surface-hover);
        border: 1px solid color-mix(in oklab, var(--ui-border) 65%, transparent);
        flex-shrink: 0;
      }
      .ui-cc__media-stage--contain {
        background: light-dark(#f8fafc, #ffffff);
        padding: 6px;
        box-sizing: border-box;
      }
      .ui-cc__media-thumb {
        width: 66px;
        height: 50px;
        border-radius: 7px;
        overflow: hidden;
        background: var(--ui-surface-hover);
        border: 1px solid color-mix(in oklab, var(--ui-border) 65%, transparent);
        flex-shrink: 0;
      }
      .ui-cc__media-thumb--contain {
        background: light-dark(#f8fafc, #ffffff);
        padding: 3px;
        box-sizing: border-box;
      }
      .ui-cc__img {
        display: block;
        width: 100%;
        height: 100%;
        object-fit: cover;
      }
      .ui-cc__img--contain {
        object-fit: contain;
      }
      .ui-cc__body-row {
        display: flex;
        align-items: flex-start;
        gap: 8px;
        width: 100%;
        min-width: 0;
      }
      .ui-cc__card:hover {
        border-color: color-mix(in oklab, var(--ui-accent) 60%, var(--ui-border));
        background: var(--ui-surface-hover);
      }
      .ui-cc__card:focus-visible {
        outline: 2px solid var(--ui-accent);
        outline-offset: 1px;
      }
      .ui-cc__card--selected {
        border-color: var(--ui-accent);
        background: color-mix(in oklab, var(--ui-accent) 9%, var(--ui-surface));
        box-shadow: 0 0 0 1px color-mix(in oklab, var(--ui-accent) 28%, transparent);
      }
      .ui-cc__indicator {
        width: 17px;
        height: 17px;
        margin-top: 1px;
        flex-shrink: 0;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        border: 1.5px solid var(--ui-border);
        background: var(--ui-bg);
        color: #ffffff;
        transition:
          border-color 120ms ease,
          background-color 120ms ease;
      }
      .ui-cc__indicator--single {
        border-radius: 50%;
      }
      .ui-cc__indicator--multiple {
        border-radius: 5px;
      }
      .ui-cc__indicator--selected {
        border-color: var(--ui-accent);
        background: var(--ui-accent);
      }
      .ui-cc__radio-dot {
        width: 6px;
        height: 6px;
        border-radius: 50%;
        background: #ffffff;
      }
      .ui-cc__content {
        display: flex;
        flex-direction: column;
        gap: 3px;
        min-width: 0;
        flex: 1;
      }
      .ui-cc__head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        flex-wrap: wrap;
      }
      .ui-cc__label {
        font-size: 13px;
        font-weight: 600;
        line-height: 1.3;
        color: var(--ui-text);
      }
      .ui-cc__desc {
        font-size: 12px;
        line-height: 1.4;
        color: var(--ui-muted);
      }
      .ui-cc__quiet-row {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 6px;
      }
      .ui-cc__quiet-btn {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        padding: 4px 10px;
        border-radius: 999px;
        border: 1px solid var(--ui-border);
        background: transparent;
        color: var(--ui-muted);
        font: inherit;
        font-size: 11.5px;
        font-weight: 600;
        cursor: pointer;
        transition:
          border-color 120ms ease,
          background-color 120ms ease,
          color 120ms ease;
      }
      .ui-cc__quiet-btn:hover {
        color: var(--ui-text);
        background: var(--ui-surface);
      }
      .ui-cc__quiet-btn:focus-visible {
        outline: 2px solid var(--ui-accent);
        outline-offset: 1px;
      }
      .ui-cc__quiet-btn--selected {
        border-color: var(--ui-accent);
        background: color-mix(in oklab, var(--ui-accent) 12%, var(--ui-surface));
        color: var(--ui-text);
      }
    `,
  ];

  protected override readonly api = ChoiceCardsApi;

  private localSelection: string[] | null = null;
  private readonly failedImages = new Set<string>();

  private handleImageError(url: string): void {
    if (!this.failedImages.has(url)) {
      this.failedImages.add(url);
      this.requestUpdate();
    }
  }

  private readSelected(props: Record<string, unknown>): string[] {
    const raw = props['value'];
    const isBound = typeof props['setValue'] === 'function';
    if (!isBound && this.localSelection !== null) {
      return this.localSelection;
    }
    if (Array.isArray(raw)) {
      return raw.filter((item): item is string => typeof item === 'string');
    }
    if (typeof raw === 'string' && raw.length > 0) {
      return [raw];
    }
    return [];
  }

  private handleSelect(
    optionValue: string,
    isMultiple: boolean,
    selected: readonly string[],
    props: Record<string, unknown>,
  ): void {
    let next: string[];
    if (isMultiple) {
      next = selected.includes(optionValue)
        ? selected.filter(v => v !== optionValue)
        : [...selected, optionValue];
    } else {
      next = [optionValue];
    }
    const wrote = writeBoundProp(this, props, 'setValue', null, next);
    if (!wrote) {
      this.localSelection = next;
      this.requestUpdate();
    }
  }

  override render() {
    const props = this.controller?.props as Record<string, unknown> | undefined;
    if (!props) return nothing;

    const rawOptions = Array.isArray(props['options']) ? (props['options'] as ChoiceOption[]) : [];
    if (rawOptions.length === 0) return nothing;

    const isMultiple = props['variant'] === 'multiple';
    const isRow = props['direction'] === 'row';
    const selected = this.readSelected(props);
    const mainOptions = rawOptions.filter(opt => !opt.quiet);
    const quietOptions = rawOptions.filter(opt => Boolean(opt.quiet));

    return html`
      <div class="ui-cc" role=${isMultiple ? 'group' : 'radiogroup'} aria-label="Options">
        ${mainOptions.length > 0
          ? html`
              <div class="ui-cc__list ${isRow ? 'ui-cc__list--row' : ''}">
                ${mainOptions.map(opt => {
                  const isSelected = selected.includes(opt.value);
                  const tone = normalizeTone(opt.tone, 'info');
                  const rawImg = typeof opt.imageUrl === 'string' ? opt.imageUrl.trim() : '';
                  const safeImg =
                    rawImg && !this.failedImages.has(rawImg) && isSafeImageUrl(rawImg)
                      ? rawImg
                      : null;
                  const fitContain = opt.imageFit === 'contain';
                  const imgAlt = opt.imageAlt?.trim() || opt.label;
                  const useRowMedia = isRow && safeImg !== null;

                  const indicatorEl = html`
                    <span
                      class="ui-cc__indicator ${isMultiple
                        ? 'ui-cc__indicator--multiple'
                        : 'ui-cc__indicator--single'} ${isSelected
                        ? 'ui-cc__indicator--selected'
                        : ''}"
                      aria-hidden="true"
                    >
                      ${isSelected
                        ? isMultiple
                          ? renderCheckGlyph()
                          : html`<span class="ui-cc__radio-dot"></span>`
                        : nothing}
                    </span>
                  `;

                  const contentEl = html`
                    <span class="ui-cc__content">
                      <span class="ui-cc__head">
                        <span class="ui-cc__label">${opt.label}</span>
                        ${opt.badge
                          ? html`<span class="ui-pill ui-pill--${tone}">${opt.badge}</span>`
                          : nothing}
                      </span>
                      ${opt.description
                        ? html`<span class="ui-cc__desc">${opt.description}</span>`
                        : nothing}
                    </span>
                  `;

                  return html`
                    <button
                      type="button"
                      class="ui-cc__card ${isSelected ? 'ui-cc__card--selected' : ''} ${useRowMedia
                        ? 'ui-cc__card--row-media'
                        : ''}"
                      role=${isMultiple ? 'checkbox' : 'radio'}
                      aria-checked=${String(isSelected)}
                      data-value=${opt.value}
                      data-selected=${String(isSelected)}
                      @click=${() => this.handleSelect(opt.value, isMultiple, selected, props)}
                    >
                      ${useRowMedia
                        ? html`
                            <span
                              class="ui-cc__media-stage ${fitContain
                                ? 'ui-cc__media-stage--contain'
                                : ''}"
                            >
                              <img
                                class="ui-cc__img ${fitContain ? 'ui-cc__img--contain' : ''}"
                                src=${safeImg}
                                alt=${imgAlt}
                                loading="eager"
                                @error=${() => this.handleImageError(safeImg)}
                              />
                            </span>
                            <span class="ui-cc__body-row">${indicatorEl}${contentEl}</span>
                          `
                        : html`
                            ${indicatorEl}
                            ${safeImg
                              ? html`
                                  <span
                                    class="ui-cc__media-thumb ${fitContain
                                      ? 'ui-cc__media-thumb--contain'
                                      : ''}"
                                  >
                                    <img
                                      class="ui-cc__img ${fitContain ? 'ui-cc__img--contain' : ''}"
                                      src=${safeImg}
                                      alt=${imgAlt}
                                      loading="eager"
                                      @error=${() => this.handleImageError(safeImg)}
                                    />
                                  </span>
                                `
                              : nothing}
                            ${contentEl}
                          `}
                    </button>
                  `;
                })}
              </div>
            `
          : nothing}
        ${quietOptions.length > 0
          ? html`
              <div class="ui-cc__quiet-row">
                ${quietOptions.map(opt => {
                  const isSelected = selected.includes(opt.value);
                  return html`
                    <button
                      type="button"
                      class="ui-cc__quiet-btn ${isSelected ? 'ui-cc__quiet-btn--selected' : ''}"
                      role=${isMultiple ? 'checkbox' : 'radio'}
                      aria-checked=${String(isSelected)}
                      data-value=${opt.value}
                      data-quiet="true"
                      data-selected=${String(isSelected)}
                      @click=${() => this.handleSelect(opt.value, isMultiple, selected, props)}
                    >
                      <span>${opt.label}</span>
                      ${opt.badge ? html`<span class="ui-pill">${opt.badge}</span>` : nothing}
                    </button>
                  `;
                })}
              </div>
            `
          : nothing}
      </div>
    `;
  }
}

export const A2uiChoiceCards = {
  ...ChoiceCardsApi,
  tagName: A2uiChoiceCardsElement.tagName,
  element: A2uiChoiceCardsElement,
};

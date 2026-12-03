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

/** `Collapsible`: compact disclosure panel backed by native `<details>`/`<summary>`. */

import {css, html, nothing, svg} from 'lit';
import {z} from 'zod';

import {
  A2uiLitElement,
  type A2uiChildRef,
  ChildSchema,
  type ComponentApi,
  DynamicStringSchema,
  spec,
} from '@a2ui/web_core/v1_0';

import {asNonEmptyString, INTERACTIVE_UI_SHARED_CSS} from './shared.js';

export const CollapsibleApi = {
  name: 'Collapsible',
  schema: spec(
    z
      .object({
        title: DynamicStringSchema.describe('REF:#/$defs/DynamicString|Summary bar title text.'),
        child: ChildSchema.describe(
          'REF:#/$defs/Child|Single child component shown when the panel is expanded.',
        ),
        summary: DynamicStringSchema.describe(
          'REF:#/$defs/DynamicString|Optional concise preview text on the summary bar.',
        ).optional(),
        badge: DynamicStringSchema.describe(
          'REF:#/$defs/DynamicString|Optional count or status pill on the summary bar.',
        ).optional(),
        open: z
          .boolean()
          .default(false)
          .describe('Whether the collapsible starts expanded (default: false).')
          .optional(),
      })
      .describe(
        'Compact disclosure panel for secondary details, notes, or tables so inline cards stay concise.',
      )
      .strict(),
    {mixins: [], required: ['title', 'child']},
  ),
} satisfies ComponentApi;

function renderChevronIcon() {
  return svg`
    <svg class="ui-coll__chev" width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M6 4l4 4-4 4"
        stroke="currentColor"
        stroke-width="1.6"
        stroke-linecap="round"
        stroke-linejoin="round"
      />
    </svg>
  `;
}

export class A2uiCollapsibleElement extends A2uiLitElement<typeof CollapsibleApi> {
  static readonly tagName = 'a2ui-ui-collapsible';

  static override styles = [
    INTERACTIVE_UI_SHARED_CSS,
    css`
      .ui-coll {
        border-radius: var(--ui-radius);
        border: 1px solid var(--ui-border);
        background: var(--ui-surface);
        overflow: hidden;
      }
      .ui-coll__summary {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 9px 12px;
        cursor: pointer;
        list-style: none;
        user-select: none;
        font-size: 12.5px;
        font-weight: 600;
        color: var(--ui-text);
      }
      .ui-coll__summary::-webkit-details-marker {
        display: none;
      }
      .ui-coll__summary:hover {
        background: var(--ui-surface-hover);
      }
      .ui-coll__summary:focus-visible {
        outline: 2px solid var(--ui-accent);
        outline-offset: -2px;
      }
      .ui-coll__left {
        display: flex;
        align-items: center;
        gap: 6px;
        min-width: 0;
        flex: 1;
      }
      .ui-coll__chev {
        color: var(--ui-muted);
        flex-shrink: 0;
        transition: transform 140ms ease;
      }
      .ui-coll[open] .ui-coll__chev {
        transform: rotate(90deg);
      }
      .ui-coll__title {
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .ui-coll__right {
        display: inline-flex;
        align-items: center;
        gap: 8px;
        flex-shrink: 0;
      }
      .ui-coll__hint {
        font-size: 11.5px;
        font-weight: 400;
        color: var(--ui-muted);
        max-width: 240px;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .ui-coll__body {
        padding: 10px 12px;
        border-top: 1px solid var(--ui-border);
        background: var(--ui-bg);
      }
    `,
  ];

  protected override readonly api = CollapsibleApi;

  private userOpenOverride: boolean | null = null;

  private handleToggle(event: Event): void {
    const details = event.currentTarget as HTMLDetailsElement | null;
    if (!details) return;
    this.userOpenOverride = details.open;
  }

  override render() {
    const props = this.controller?.props as Record<string, unknown> | undefined;
    if (!props) return nothing;

    const title = asNonEmptyString(props['title']) ?? 'Details';
    const summary = asNonEmptyString(props['summary']);
    const badge = asNonEmptyString(props['badge']);
    const isOpen = this.userOpenOverride ?? Boolean(props['open']);
    const child = props['child'] as A2uiChildRef | undefined;
    const hasChild = child !== undefined && this.isChildResolved(child);

    return html`
      <details class="ui-coll" ?open=${isOpen} @toggle=${this.handleToggle}>
        <summary class="ui-coll__summary">
          <span class="ui-coll__left">
            ${renderChevronIcon()}
            <span class="ui-coll__title">${title}</span>
          </span>
          <span class="ui-coll__right">
            ${summary ? html`<span class="ui-coll__hint">${summary}</span>` : nothing}
            ${badge ? html`<span class="ui-pill">${badge}</span>` : nothing}
          </span>
        </summary>
        ${hasChild ? html`<div class="ui-coll__body">${this.renderNode(child)}</div>` : nothing}
      </details>
    `;
  }
}

export const A2uiCollapsible = {
  ...CollapsibleApi,
  tagName: A2uiCollapsibleElement.tagName,
  element: A2uiCollapsibleElement,
};

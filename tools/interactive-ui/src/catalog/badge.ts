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

/** `Badge`: compact semantic status pill with optional subtle pulse indicator. */

import {css, html, nothing} from 'lit';
import {z} from 'zod';

import {A2uiLitElement, type ComponentApi, DynamicStringSchema, spec} from '@a2ui/web_core/v1_0';

import {INTERACTIVE_UI_SHARED_CSS, normalizeTone} from './shared.js';

export const BadgeApi = {
  name: 'Badge',
  schema: spec(
    z
      .object({
        text: DynamicStringSchema.describe(
          'REF:#/$defs/DynamicString|Short status label displayed inside the pill.',
        ),
        tone: z
          .enum(['neutral', 'info', 'active', 'success', 'warning', 'danger'])
          .default('neutral')
          .describe('Semantic color tone of the badge.')
          .optional(),
        pulse: z
          .boolean()
          .default(false)
          .describe('When true, displays a subtle pulsing dot beside the label.')
          .optional(),
      })
      .describe('Compact semantic status pill for states, categories, or recommendation tags.')
      .strict(),
    {mixins: [], required: ['text']},
  ),
} satisfies ComponentApi;

export class A2uiBadgeElement extends A2uiLitElement<typeof BadgeApi> {
  static readonly tagName = 'a2ui-ui-badge';

  static override styles = [
    INTERACTIVE_UI_SHARED_CSS,
    css`
      :host {
        display: inline-flex;
        align-items: center;
      }
      .ui-badge__dot {
        width: 6px;
        height: 6px;
        border-radius: 50%;
        background: currentColor;
        flex-shrink: 0;
      }
      .ui-badge__dot--pulse {
        animation: ui-badge-pulse 1.8s ease-in-out infinite;
      }
      @keyframes ui-badge-pulse {
        0%,
        100% {
          opacity: 1;
          transform: scale(1);
        }
        50% {
          opacity: 0.4;
          transform: scale(0.82);
        }
      }
      @media (prefers-reduced-motion: reduce) {
        .ui-badge__dot--pulse {
          animation: none;
        }
      }
    `,
  ];

  protected override readonly api = BadgeApi;

  override render() {
    const props = this.controller?.props as Record<string, unknown> | undefined;
    if (!props) return nothing;
    const text = typeof props['text'] === 'string' ? props['text'].trim() : '';
    if (!text) return nothing;
    const tone = normalizeTone(props['tone'], 'neutral');
    const pulse = Boolean(props['pulse']);

    return html`
      <span class="ui-pill ui-pill--${tone}" data-tone=${tone}>
        ${pulse
          ? html`<span class="ui-badge__dot ui-badge__dot--pulse" aria-hidden="true"></span>`
          : nothing}
        <span>${text}</span>
      </span>
    `;
  }
}

export const A2uiBadge = {
  ...BadgeApi,
  tagName: A2uiBadgeElement.tagName,
  element: A2uiBadgeElement,
};

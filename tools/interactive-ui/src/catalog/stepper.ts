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

/** `Stepper`: ordered pipeline or lifecycle progress indicator with inline SVG checkmarks. */

import {css, html, nothing, svg} from 'lit';
import {z} from 'zod';

import {A2uiLitElement, type ComponentApi, DynamicStringSchema, spec} from '@a2ui/web_core/v1_0';

import {INTERACTIVE_UI_SHARED_CSS, normalizeTone} from './shared.js';

interface StepDef {
  readonly id: string;
  readonly label: string;
  readonly detail?: string;
}

const StepSchema = spec(
  z
    .object({
      id: z.string().describe('Unique step identifier matched against `current`.'),
      label: z.string().describe('Short step label.'),
      detail: z.string().describe('Optional short subtitle under the step label.').optional(),
    })
    .strict(),
  {closure: 'additionalProperties'},
);

export const StepperApi = {
  name: 'Stepper',
  schema: spec(
    z
      .object({
        steps: z.array(StepSchema).min(1).describe('Ordered list of lifecycle or workflow steps.'),
        current: DynamicStringSchema.describe(
          'REF:#/$defs/DynamicString|ID of the active step. Earlier steps render completed; later steps render upcoming.',
        ),
        tone: z
          .enum(['info', 'success', 'warning', 'danger'])
          .default('info')
          .describe('Accent tone for the active step.')
          .optional(),
      })
      .describe(
        'Compact horizontal lifecycle stepper showing completed, active, and upcoming stages.',
      )
      .strict(),
    {mixins: [], required: ['steps', 'current']},
  ),
} satisfies ComponentApi;

function renderCheckIcon() {
  return svg`
    <svg width="11" height="11" viewBox="0 0 12 12" fill="none" aria-hidden="true">
      <path
        d="M2.5 6.2L5 8.7L9.5 3.6"
        stroke="currentColor"
        stroke-width="1.8"
        stroke-linecap="round"
        stroke-linejoin="round"
      />
    </svg>
  `;
}

export class A2uiStepperElement extends A2uiLitElement<typeof StepperApi> {
  static readonly tagName = 'a2ui-ui-stepper';

  static override styles = [
    INTERACTIVE_UI_SHARED_CSS,
    css`
      .ui-stepper {
        display: flex;
        align-items: flex-start;
        width: 100%;
        margin: 0;
        padding: 8px 10px;
        list-style: none;
        border-radius: var(--ui-radius);
        background: var(--ui-surface);
        border: 1px solid var(--ui-border);
        box-sizing: border-box;
        gap: 0;
      }
      .ui-stepper__item {
        display: flex;
        flex-direction: column;
        align-items: center;
        flex: 1 1 0;
        min-width: 0;
        position: relative;
        text-align: center;
        gap: 4px;
      }
      .ui-stepper__row {
        display: flex;
        align-items: center;
        width: 100%;
      }
      .ui-stepper__line {
        flex: 1 1 0;
        height: 2px;
        background: var(--ui-border);
      }
      .ui-stepper__line--done {
        background: var(--ui-tone-success-bar);
      }
      .ui-stepper__line--hidden {
        background: transparent;
      }
      .ui-stepper__node {
        width: 22px;
        height: 22px;
        border-radius: 50%;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        font-size: 11px;
        font-weight: 700;
        flex-shrink: 0;
        border: 1.5px solid var(--ui-border);
        background: var(--ui-bg);
        color: var(--ui-muted);
      }
      .ui-stepper__node--done {
        background: var(--ui-tone-success-bar);
        border-color: var(--ui-tone-success-bar);
        color: #ffffff;
      }
      .ui-stepper__node--current-info {
        background: var(--ui-tone-info-bg);
        border-color: var(--ui-tone-info-bar);
        color: var(--ui-tone-info-fg);
        box-shadow: 0 0 0 3px color-mix(in oklab, var(--ui-tone-info-bar) 22%, transparent);
      }
      .ui-stepper__node--current-success {
        background: var(--ui-tone-success-bg);
        border-color: var(--ui-tone-success-bar);
        color: var(--ui-tone-success-fg);
        box-shadow: 0 0 0 3px color-mix(in oklab, var(--ui-tone-success-bar) 22%, transparent);
      }
      .ui-stepper__node--current-warning {
        background: var(--ui-tone-warning-bg);
        border-color: var(--ui-tone-warning-bar);
        color: var(--ui-tone-warning-fg);
        box-shadow: 0 0 0 3px color-mix(in oklab, var(--ui-tone-warning-bar) 22%, transparent);
      }
      .ui-stepper__node--current-danger {
        background: var(--ui-tone-danger-bg);
        border-color: var(--ui-tone-danger-bar);
        color: var(--ui-tone-danger-fg);
        box-shadow: 0 0 0 3px color-mix(in oklab, var(--ui-tone-danger-bar) 22%, transparent);
      }
      .ui-stepper__label {
        font-size: 11.5px;
        font-weight: 600;
        color: var(--ui-muted);
        padding-inline: 4px;
        max-width: 100%;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .ui-stepper__label--active,
      .ui-stepper__label--done {
        color: var(--ui-text);
      }
      .ui-stepper__detail {
        font-size: 10.5px;
        color: var(--ui-muted);
        padding-inline: 4px;
        max-width: 100%;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
    `,
  ];

  protected override readonly api = StepperApi;

  override render() {
    const props = this.controller?.props as Record<string, unknown> | undefined;
    if (!props) return nothing;

    const rawSteps = Array.isArray(props['steps']) ? (props['steps'] as StepDef[]) : [];
    if (rawSteps.length === 0) return nothing;
    const currentId = typeof props['current'] === 'string' ? props['current'] : '';
    const tone = normalizeTone(props['tone'], 'info');
    const currentIdx = rawSteps.findIndex(step => step.id === currentId);

    return html`
      <ol class="ui-stepper" aria-label="Progress steps">
        ${rawSteps.map((step, index) => {
          const isDone = currentIdx > -1 && index < currentIdx;
          const isCurrent = index === currentIdx;
          const leftDone = currentIdx > -1 && index <= currentIdx;
          const rightDone = currentIdx > -1 && index < currentIdx;
          const nodeClass = isDone
            ? 'ui-stepper__node ui-stepper__node--done'
            : isCurrent
              ? `ui-stepper__node ui-stepper__node--current-${tone}`
              : 'ui-stepper__node';
          const labelClass = isCurrent
            ? 'ui-stepper__label ui-stepper__label--active'
            : isDone
              ? 'ui-stepper__label ui-stepper__label--done'
              : 'ui-stepper__label';

          return html`
            <li
              class="ui-stepper__item"
              aria-current=${isCurrent ? 'step' : nothing}
              data-step-state=${isDone ? 'done' : isCurrent ? 'current' : 'upcoming'}
            >
              <div class="ui-stepper__row">
                <span
                  class="ui-stepper__line ${index === 0
                    ? 'ui-stepper__line--hidden'
                    : leftDone
                      ? 'ui-stepper__line--done'
                      : ''}"
                ></span>
                <span class=${nodeClass}>
                  ${isDone ? renderCheckIcon() : html`<span class="ui-mono">${index + 1}</span>`}
                </span>
                <span
                  class="ui-stepper__line ${index === rawSteps.length - 1
                    ? 'ui-stepper__line--hidden'
                    : rightDone
                      ? 'ui-stepper__line--done'
                      : ''}"
                ></span>
              </div>
              <span class=${labelClass} title=${step.label}>${step.label}</span>
              ${step.detail
                ? html`<span class="ui-stepper__detail" title=${step.detail}>${step.detail}</span>`
                : nothing}
            </li>
          `;
        })}
      </ol>
    `;
  }
}

export const A2uiStepper = {
  ...StepperApi,
  tagName: A2uiStepperElement.tagName,
  element: A2uiStepperElement,
};

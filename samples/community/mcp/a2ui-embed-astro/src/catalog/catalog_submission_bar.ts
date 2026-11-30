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
 * `CatalogSubmissionBar`: sticky compact astronomical registry submission footer with
 * interactive verdict chips (`Confirmed` / `Candidate` / `Needs Vetting`), live key-value
 * field chips from `formatRegistryExport(...)`, one-click `Copy <Registry> Fields` with
 * clipboard fallback + `"Copied!"` toast, `Lock Verdict` server action, and follow-up button.
 */

import {css, html, nothing} from 'lit';
import {z} from 'zod';

import {
  A2uiLitElement,
  ActionSchema,
  type ComponentApi,
  DynamicStringSchema,
  DynamicValueSchema,
  spec,
} from '@a2ui/web_core/v1_0';

import {parseRegistryRecord, type DiscoveryVerdict} from './model.js';
import {ASTRO_SHARED_CSS, writeBoundProp} from './shared.js';

export const CatalogSubmissionBarApi = {
  name: 'CatalogSubmissionBar',
  schema: spec(
    z
      .object({
        registryExport: DynamicValueSchema.describe(
          'REF:#/$defs/DynamicValue|Reactive formatRegistryExport(...) record with registryName, copyLabel, fields, and copyText.',
        ),
        verdict: DynamicStringSchema.describe(
          'REF:#/$defs/DynamicString|Writable vetting verdict ("Confirmed", "Candidate", or "Needs Vetting") bound to /verdict.',
        ).optional(),
        statusNote: DynamicStringSchema.describe(
          'REF:#/$defs/DynamicString|Optional live status confirmation note bound to /statusNote.',
        ).optional(),
        lockVerdictAction: ActionSchema.describe(
          'REF:#/$defs/Action|In-place server action (set_verdict) recording the verdict onto the discovery.',
        ).optional(),
        followUpLabel: DynamicStringSchema.describe(
          'REF:#/$defs/DynamicString|Optional label for the chat follow-up button (e.g. Draft Report).',
        ).optional(),
        followUpAction: ActionSchema.describe(
          'REF:#/$defs/Action|Optional follow-up action (draft_discovery_report) posting to the conversation.',
        ).optional(),
      })
      .describe(
        'Compact sticky catalog submission footer with verdict toggle chips, live registry key-value chips, clipboard copy with toast, Lock Verdict action, and report follow-up.',
      )
      .strict(),
    {mixins: [], required: ['registryExport']},
  ),
} satisfies ComponentApi;

const VERDICT_OPTIONS: readonly DiscoveryVerdict[] = ['Confirmed', 'Candidate', 'Needs Vetting'];

export class A2uiCatalogSubmissionBarElement extends A2uiLitElement<
  typeof CatalogSubmissionBarApi
> {
  static readonly tagName = 'astro-catalog-submission-bar';

  static override styles = [
    ASTRO_SHARED_CSS,
    css`
      .acsb {
        display: flex;
        flex-direction: column;
        gap: 4px;
      }
      .acsb__top {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 5px;
        flex-wrap: wrap;
      }
      .acsb__left {
        display: flex;
        align-items: center;
        gap: 5px;
        flex-wrap: wrap;
        min-width: 0;
        flex: 1 1 auto;
      }
      .acsb__verdict-chip {
        padding: 1.5px 6.5px;
        border-radius: 5px;
        border: none;
        background: transparent;
        color: var(--astro-muted);
        font: inherit;
        font-size: 9.5px;
        font-weight: 700;
        cursor: pointer;
        white-space: nowrap;
        transition:
          background-color 110ms ease,
          color 110ms ease;
      }
      .acsb__verdict-chip--confirmed {
        background: light-dark(#dcfce7, rgba(34, 197, 94, 0.22));
        color: light-dark(#15803d, #4ade80);
      }
      .acsb__verdict-chip--candidate {
        background: light-dark(#dbeafe, rgba(56, 189, 248, 0.22));
        color: light-dark(#1d4ed8, #7dd3fc);
      }
      .acsb__verdict-chip--needs {
        background: light-dark(#fef3c7, rgba(245, 158, 11, 0.22));
        color: light-dark(#b45309, #fbbf24);
      }
      .acsb__note {
        font-size: 9.5px;
        line-height: 1.25;
        color: var(--astro-muted);
      }
      .acsb__actions {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        flex-wrap: wrap;
        flex-shrink: 0;
      }
      .acsb__btn--copied {
        background: #16a34a;
        border-color: #22c55e;
        color: #ffffff;
      }
      .acsb__fields {
        display: flex;
        align-items: center;
        gap: 3px;
        flex-wrap: wrap;
      }
      .acsb__field {
        display: inline-flex;
        align-items: baseline;
        gap: 3px;
        padding: 1px 5px;
        border-radius: 4px;
        font-size: 9px;
        line-height: 1.3;
        background: var(--astro-panel-bg);
        border: 1px solid var(--astro-panel-border);
        white-space: nowrap;
        max-width: 100%;
      }
      .acsb__fkey {
        color: var(--astro-muted);
        font-weight: 600;
      }
      .acsb__fval {
        color: var(--astro-text);
        font-weight: 700;
      }
    `,
  ];

  protected override readonly api = CatalogSubmissionBarApi;

  private copied = false;
  private copyTimer: ReturnType<typeof setTimeout> | null = null;

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    if (this.copyTimer !== null) {
      clearTimeout(this.copyTimer);
      this.copyTimer = null;
    }
  }

  private async copyRegistryText(text: string): Promise<void> {
    if (!text) return;
    let ok = false;
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        ok = true;
      }
    } catch {
      ok = false;
    }
    if (!ok && typeof document !== 'undefined') {
      try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        ta.style.pointerEvents = 'none';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
        ok = true;
      } catch {
        ok = false;
      }
    }
    this.copied = true;
    this.requestUpdate();
    if (this.copyTimer !== null) clearTimeout(this.copyTimer);
    this.copyTimer = setTimeout(() => {
      this.copied = false;
      this.copyTimer = null;
      this.requestUpdate();
    }, 1800);
  }

  private activeVerdictClass(verdict: DiscoveryVerdict, active: string): string {
    if (verdict !== active) return '';
    if (verdict === 'Confirmed') return 'acsb__verdict-chip--confirmed';
    if (verdict === 'Needs Vetting') return 'acsb__verdict-chip--needs';
    return 'acsb__verdict-chip--candidate';
  }

  override render() {
    const props = this.controller?.props as Record<string, unknown> | undefined;
    if (!props) return nothing;

    const record = parseRegistryRecord(props['registryExport']);
    if (!record) return nothing;

    const activeVerdict =
      typeof props['verdict'] === 'string' && props['verdict'].trim().length > 0
        ? props['verdict'].trim()
        : record.verdict;
    const statusNote = typeof props['statusNote'] === 'string' ? props['statusNote'].trim() : '';
    const followUpLabel =
      typeof props['followUpLabel'] === 'string' && props['followUpLabel'].trim().length > 0
        ? props['followUpLabel'].trim()
        : `Draft ${record.registryName} Report`;
    const copyBtnLabel = record.copyLabel || `Copy ${record.registryName} Fields`;

    const lockVerdictFn = props['lockVerdictAction'];
    const followUpFn = props['followUpAction'];

    return html`
      <footer class="acsb" role="region" aria-label=${`${record.registryName} submission bar`}>
        <div class="acsb__top">
          <div class="acsb__left">
            <div class="astro-seg" role="group" aria-label="Discovery verdict">
              ${VERDICT_OPTIONS.map(
                opt => html`
                  <button
                    type="button"
                    class="acsb__verdict-chip ${this.activeVerdictClass(opt, activeVerdict)}"
                    aria-pressed=${activeVerdict === opt ? 'true' : 'false'}
                    data-verdict-opt=${opt}
                    @click=${() => {
                      writeBoundProp(this, props, 'setVerdict', '/verdict', opt);
                      this.requestUpdate();
                    }}
                  >
                    ${opt}
                  </button>
                `,
              )}
            </div>
          </div>

          <div class="acsb__actions">
            ${typeof followUpFn === 'function'
              ? html`
                  <button
                    type="button"
                    class="astro-btn astro-btn--ghost"
                    data-followup-btn
                    @click=${() => (followUpFn as () => void)()}
                  >
                    ${followUpLabel}
                  </button>
                `
              : nothing}
            ${typeof lockVerdictFn === 'function'
              ? html`
                  <button
                    type="button"
                    class="astro-btn"
                    data-lock-verdict-btn
                    @click=${() => (lockVerdictFn as () => void)()}
                  >
                    Lock Verdict
                  </button>
                `
              : nothing}
            <button
              type="button"
              class="astro-btn ${this.copied ? 'acsb__btn--copied' : 'astro-btn--primary'}"
              data-copy-btn
              @click=${() => void this.copyRegistryText(record.copyText)}
            >
              ${this.copied ? '✓ Copied!' : copyBtnLabel}
            </button>
          </div>
        </div>

        ${statusNote ? html`<div class="acsb__note astro-mono">${statusNote}</div>` : nothing}
        ${record.fields.length > 0
          ? html`
              <div class="acsb__fields" aria-label=${`${record.registryName} key fields`}>
                ${record.fields.slice(0, 6).map(
                  field => html`
                    <span class="acsb__field astro-mono">
                      <span class="acsb__fkey">${field.key}:</span>
                      <span class="acsb__fval">${field.value}</span>
                    </span>
                  `,
                )}
              </div>
            `
          : nothing}
      </footer>
    `;
  }
}

export const A2uiCatalogSubmissionBar = {
  ...CatalogSubmissionBarApi,
  tagName: A2uiCatalogSubmissionBarElement.tagName,
  element: A2uiCatalogSubmissionBarElement,
};

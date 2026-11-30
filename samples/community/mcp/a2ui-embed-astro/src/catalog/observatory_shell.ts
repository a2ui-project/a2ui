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
 * `ObservatoryShell`: top-level astronomical discovery verification frame with
 * designation prefix badge, catalog ID chip, classification subtype, J2000 coordinates,
 * live color-coded verdict badge, adaptive modality callout banner, body widget stack,
 * and sticky catalog submission footer slot.
 */

import {css, html, nothing} from 'lit';
import {repeat} from 'lit/directives/repeat.js';
import {z} from 'zod';

import {
  A2uiLitElement,
  type A2uiChildRef,
  ChildListSchema,
  ChildSchema,
  type ComponentApi,
  DynamicStringSchema,
  DynamicValueSchema,
  type ResolvedChildList,
  spec,
} from '@a2ui/web_core/v1_0';

import {parseDiscoveryMeta} from './model.js';
import {ASTRO_SHARED_CSS, renderTelescopeGlyph, verdictTone} from './shared.js';

function childKey(child: A2uiChildRef): string {
  return typeof child === 'object' && child !== null
    ? `${child.basePath}/${child.id}`
    : String(child);
}

function childComponentId(child: A2uiChildRef): string {
  return typeof child === 'object' && child !== null ? child.id : String(child);
}

/** Diagnostic widgets that pair cleanly side-by-side inside a 3+ widget layout. */
const COMPACT_PAIRABLE_TYPES = new Set([
  'PeriodogramPlot',
  'TransitVettingPanel',
  'RadialVelocityPlot',
  'HrDiagramPlot',
  'SkyBlinkComparator',
]);

type BodySlot =
  | {readonly kind: 'single'; readonly key: string; readonly child: A2uiChildRef}
  | {
      readonly kind: 'pair';
      readonly key: string;
      readonly left: A2uiChildRef;
      readonly right: A2uiChildRef;
    };

export const ObservatoryShellApi = {
  name: 'ObservatoryShell',
  schema: spec(
    z
      .object({
        meta: DynamicValueSchema.describe(
          'REF:#/$defs/DynamicValue|DiscoveryMeta object describing designation, catalog ID, classification, coordinates, and registry metadata.',
        ),
        verdict: DynamicStringSchema.describe(
          'REF:#/$defs/DynamicString|Live vetting verdict ("Confirmed", "Candidate", or "Needs Vetting") bound to /verdict.',
        ).optional(),
        subtitle: DynamicStringSchema.describe(
          'REF:#/$defs/DynamicString|Optional concise one-line discovery summary subtitle.',
        ).optional(),
        callout: DynamicStringSchema.describe(
          'REF:#/$defs/DynamicString|Optional 1-line domain-specific callout explaining why the mounted verification widgets match this observational evidence.',
        ).optional(),
        children: ChildListSchema.describe(
          'REF:#/$defs/ChildList|Ordered body visualization widgets tailored to the present observational modalities.',
        ),
        footer: ChildSchema.describe(
          'REF:#/$defs/Child|Optional sticky bottom CatalogSubmissionBar component.',
        ).optional(),
      })
      .describe(
        'Top-level astronomical observatory workbench shell with target header, J2000 coordinates, verdict badge, evidence callout, widget stack, and submission footer.',
      )
      .strict(),
    {mixins: [], required: ['meta', 'children']},
  ),
} satisfies ComponentApi;

export class A2uiObservatoryShellElement extends A2uiLitElement<typeof ObservatoryShellApi> {
  static readonly tagName = 'astro-observatory-shell';

  static override styles = [
    ASTRO_SHARED_CSS,
    css`
      .ashell {
        display: flex;
        flex-direction: column;
        gap: 5px;
        padding: 8px 10px;
        border-radius: var(--a2ui-border-radius, 12px);
        background: var(--color-background-primary, light-dark(#f8fafc, #0f131b));
        border: 1px solid var(--color-border-primary, light-dark(#cbd5e1, #243043));
        color: var(--color-text-primary, light-dark(#0f172a, #e6edf7));
        box-shadow: light-dark(0 1px 4px rgba(15, 23, 42, 0.08), 0 3px 12px rgba(0, 0, 0, 0.42));
      }
      .ashell__head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
        flex-wrap: wrap;
        padding-bottom: 5px;
        border-bottom: 1px solid var(--color-border-primary, light-dark(#e2e8f0, #1f2a3c));
      }
      .ashell__left {
        display: flex;
        flex-direction: column;
        gap: 2px;
        min-width: 0;
        flex: 1;
      }
      .ashell__id-row {
        display: flex;
        align-items: center;
        gap: 6px;
        flex-wrap: wrap;
      }
      .ashell__prefix {
        display: inline-flex;
        align-items: center;
        gap: 3px;
        padding: 1.5px 6px;
        border-radius: 5px;
        font-size: 9.5px;
        font-weight: 800;
        letter-spacing: 0.05em;
        text-transform: uppercase;
        background: light-dark(#1e293b, #17253d);
        color: light-dark(#7dd3fc, #7dd3fc);
        border: 1px solid light-dark(#334155, #274470);
      }
      .ashell__desig {
        font-size: 14.5px;
        font-weight: 800;
        letter-spacing: -0.02em;
        line-height: 1.15;
        color: var(--color-text-primary, light-dark(#0f172a, #f1f5f9));
      }
      .ashell__chip {
        display: inline-flex;
        align-items: center;
        padding: 1.5px 6px;
        border-radius: 5px;
        font-size: 10px;
        font-weight: 600;
        background: var(--color-background-secondary, light-dark(#eef2f7, #171e2b));
        color: var(--color-text-secondary, light-dark(#334155, #94a3b8));
        border: 1px solid var(--color-border-primary, light-dark(#d8e0ea, #263144));
        white-space: nowrap;
      }
      .ashell__subtype {
        display: inline-flex;
        align-items: center;
        padding: 1.5px 6.5px;
        border-radius: 999px;
        font-size: 10px;
        font-weight: 700;
        background: light-dark(#eff6ff, rgba(59, 130, 246, 0.14));
        color: light-dark(#1d4ed8, #93c5fd);
        border: 1px solid light-dark(#bfdbfe, rgba(59, 130, 246, 0.34));
        white-space: nowrap;
      }
      .ashell__right {
        display: flex;
        align-items: center;
        gap: 6px;
        flex-wrap: wrap;
        flex-shrink: 0;
      }
      .ashell__coords {
        font-size: 10px;
        font-weight: 600;
        color: var(--color-text-secondary, light-dark(#475569, #94a3b8));
        white-space: nowrap;
      }
      .ashell__dot {
        width: 6px;
        height: 6px;
        border-radius: 50%;
        background: currentColor;
      }
      .ashell__sub {
        font-size: 10.5px;
        line-height: 1.3;
        color: var(--color-text-secondary, light-dark(#475569, #94a3b8));
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .ashell__callout {
        display: flex;
        align-items: center;
        gap: 6px;
        padding: 3px 8px;
        border-radius: 6px;
        font-size: 10px;
        line-height: 1.3;
        background: light-dark(#eff6ff, rgba(30, 58, 95, 0.35));
        color: light-dark(#1e3a8a, #bae6fd);
        border: 1px solid light-dark(#bfdbfe, rgba(56, 189, 248, 0.25));
        border-left: 3px solid light-dark(#2563eb, #38bdf8);
      }
      .ashell__callout-icon {
        display: inline-flex;
        flex-shrink: 0;
        color: light-dark(#2563eb, #38bdf8);
      }
      .ashell__callout-text {
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .ashell__body {
        display: flex;
        flex-direction: column;
        gap: 5px;
      }
      .ashell__pair {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 6px;
        align-items: stretch;
      }
      .ashell__pair > * {
        min-width: 0;
        height: 100%;
      }
      @media (max-width: 560px) {
        .ashell__pair {
          grid-template-columns: 1fr;
        }
      }
      .ashell__footer {
        padding-top: 5px;
        border-top: 1px solid var(--color-border-primary, light-dark(#e2e8f0, #1f2a3c));
      }
    `,
  ];

  protected override readonly api = ObservatoryShellApi;

  private resolveChildType(child: A2uiChildRef): string | undefined {
    const surface = this.node?.context?.dataContext.surface ?? this.context?.dataContext.surface;
    return surface?.componentsModel?.get(childComponentId(child))?.type;
  }

  private buildBodySlots(children: ResolvedChildList): BodySlot[] {
    if (children.length < 3) {
      return children.map(child => ({kind: 'single', key: childKey(child), child}));
    }

    const pairableIndices: number[] = [];
    children.forEach((child, idx) => {
      const type = this.resolveChildType(child);
      if (type && COMPACT_PAIRABLE_TYPES.has(type)) {
        pairableIndices.push(idx);
      }
    });

    if (pairableIndices.length < 2) {
      return children.map(child => ({kind: 'single', key: childKey(child), child}));
    }

    const slots: BodySlot[] = [];
    const consumed = new Set<number>();

    // Pair the first two pairable diagnostic panels side-by-side (even if separated by a wide widget)
    const firstIdx = pairableIndices[0]!;
    const secondIdx = pairableIndices[1]!;

    for (let i = 0; i < children.length; i++) {
      if (consumed.has(i)) continue;
      if (i === firstIdx) {
        const left = children[firstIdx]!;
        const right = children[secondIdx]!;
        consumed.add(firstIdx);
        consumed.add(secondIdx);
        slots.push({
          kind: 'pair',
          key: `${childKey(left)}+${childKey(right)}`,
          left,
          right,
        });
        continue;
      }
      const child = children[i]!;
      slots.push({kind: 'single', key: childKey(child), child});
    }

    return slots;
  }

  override render() {
    const props = this.controller?.props;
    if (!props) return nothing;

    const meta = parseDiscoveryMeta(props['meta']);
    const liveVerdict =
      typeof props['verdict'] === 'string' && props['verdict'].trim().length > 0
        ? props['verdict'].trim()
        : (meta?.verdict ?? 'Candidate');
    const rawSubtitle = typeof props['subtitle'] === 'string' ? props['subtitle'].trim() : '';
    const subNorm = rawSubtitle.toLowerCase();
    const isRedundantSubtitle =
      subNorm.length > 0 &&
      ((meta?.subType && meta.subType.toLowerCase().includes(subNorm)) ||
        (meta?.categoryLabel && meta.categoryLabel.toLowerCase() === subNorm) ||
        (meta?.designation && meta.designation.toLowerCase() === subNorm));
    const subtitle = isRedundantSubtitle ? '' : rawSubtitle;
    const callout = typeof props['callout'] === 'string' ? props['callout'].trim() : '';

    const rawChildren = props['children'];
    const children: ResolvedChildList = Array.isArray(rawChildren)
      ? rawChildren.filter(child => this.isChildResolved(child))
      : [];
    const slots = this.buildBodySlots(children);
    const footer = props['footer'];
    const showFooter = footer !== undefined && this.isChildResolved(footer);

    const designation = meta?.designation ?? 'Celestial Target';
    const tone = verdictTone(liveVerdict);

    return html`
      <section
        class="ashell"
        role="region"
        aria-label=${`Astronomy Discovery Workbench: ${designation}`}
      >
        <header class="ashell__head">
          <div class="ashell__left">
            <div class="ashell__id-row">
              ${meta?.prefix
                ? html`<span class="ashell__prefix astro-mono">${meta.prefix}</span>`
                : nothing}
              <span class="ashell__desig">${designation}</span>
              ${meta?.catalogId
                ? html`<span class="ashell__chip astro-mono">${meta.catalogId}</span>`
                : nothing}
              ${meta?.subType
                ? html`
                    <span class="ashell__subtype" title=${meta.categoryLabel}>
                      ${meta.subType}
                    </span>
                  `
                : nothing}
            </div>
            ${subtitle
              ? html`<div class="ashell__sub" title=${subtitle}>${subtitle}</div>`
              : nothing}
          </div>

          <div class="ashell__right">
            ${meta?.raJ2000 && meta?.decJ2000
              ? html`
                  <span class="ashell__coords astro-mono" title="Equatorial J2000 coordinates">
                    J2000 ${meta.raJ2000} ${meta.decJ2000}
                  </span>
                `
              : nothing}
            <span class="astro-badge astro-badge--${tone}" data-verdict=${liveVerdict}>
              <span class="ashell__dot" aria-hidden="true"></span>
              ${liveVerdict}
            </span>
          </div>
        </header>

        ${callout
          ? html`
              <div class="ashell__callout" role="note" title=${callout}>
                <span class="ashell__callout-icon">${renderTelescopeGlyph(13)}</span>
                <span class="ashell__callout-text">${callout}</span>
              </div>
            `
          : nothing}

        <div class="ashell__body">
          ${repeat(
            slots,
            slot => slot.key,
            slot =>
              slot.kind === 'pair'
                ? html`
                    <div class="ashell__pair" data-compact-pair>
                      ${this.renderNode(slot.left)} ${this.renderNode(slot.right)}
                    </div>
                  `
                : html`${this.renderNode(slot.child)}`,
          )}
        </div>

        ${showFooter ? html`<div class="ashell__footer">${this.renderNode(footer)}</div>` : nothing}
      </section>
    `;
  }
}

export const A2uiObservatoryShell = {
  ...ObservatoryShellApi,
  tagName: A2uiObservatoryShellElement.tagName,
  element: A2uiObservatoryShellElement,
};

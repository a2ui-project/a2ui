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
 * `Table`: rich client-side sortable data table with typed cells (`text`, `number`,
 * `badge`, `progress`, `link`) and optional two-way row selection binding.
 */

import {css, html, nothing, svg, type TemplateResult} from 'lit';
import {z} from 'zod';

import {
  A2uiLitElement,
  type ComponentApi,
  DynamicStringSchema,
  DynamicValueSchema,
  spec,
} from '@a2ui/web_core/v1_0';

import {
  asFiniteNumber,
  asNonEmptyString,
  clamp,
  INTERACTIVE_UI_SHARED_CSS,
  isSafeHttpUrl,
  isSafeImageUrl,
  normalizeTone,
  writeBoundProp,
} from './shared.js';

type ColumnKind = 'text' | 'number' | 'badge' | 'progress' | 'link' | 'image';
type ColumnAlign = 'left' | 'right' | 'center';
type SortDirection = 'asc' | 'desc';

interface ColumnDef {
  readonly key: string;
  readonly label: string;
  readonly kind?: ColumnKind;
  readonly align?: ColumnAlign;
  readonly sortable?: boolean;
}

const ColumnDefSchema = spec(
  z
    .object({
      key: z.string().describe('Property name read from each row object.'),
      label: z.string().describe('Column header text.'),
      kind: z
        .enum(['text', 'number', 'badge', 'progress', 'link', 'image'])
        .describe('Typed cell renderer (default: "text").')
        .optional(),
      align: z.enum(['left', 'right', 'center']).describe('Horizontal cell alignment.').optional(),
      sortable: z
        .boolean()
        .describe('Whether clicking the header sorts this column (default: true).')
        .optional(),
    })
    .strict(),
  {closure: 'additionalProperties'},
);

export const TableApi = {
  name: 'Table',
  schema: spec(
    z
      .object({
        columns: z
          .array(ColumnDefSchema)
          .min(1)
          .describe('Ordered column definitions with keys, headers, and cell kinds.'),
        rows: DynamicValueSchema.describe(
          'REF:#/$defs/DynamicValue|Array of row objects matching the column keys.',
        ),
        caption: DynamicStringSchema.describe(
          'REF:#/$defs/DynamicString|Optional table caption displayed above the header.',
        ).optional(),
        dense: z
          .boolean()
          .default(false)
          .describe('Uses tighter cell padding for compact tables.')
          .optional(),
        selected: DynamicStringSchema.describe(
          'REF:#/$defs/DynamicString|Optional writable binding storing the clicked row key.',
        ).optional(),
        rowKey: z
          .string()
          .default('id')
          .describe('Row property used as the selection identifier (default: "id").')
          .optional(),
      })
      .describe(
        'Sortable structured data table with typed badge, progress, number, and link cells plus optional row selection.',
      )
      .strict(),
    {mixins: [], required: ['columns', 'rows']},
  ),
} satisfies ComponentApi;

function extractComparable(value: unknown, kind: ColumnKind): number | string {
  if (value === null || value === undefined) return '';
  if (kind === 'number') {
    const n = asFiniteNumber(value);
    if (n !== null) return n;
  }
  if (kind === 'progress') {
    if (typeof value === 'object' && !Array.isArray(value)) {
      const n = asFiniteNumber((value as Record<string, unknown>)['value']);
      if (n !== null) return n;
    }
    const n = asFiniteNumber(value);
    if (n !== null) return n;
  }
  if (kind === 'badge' && typeof value === 'object' && !Array.isArray(value)) {
    return String((value as Record<string, unknown>)['text'] ?? '');
  }
  if (kind === 'link' && typeof value === 'object' && !Array.isArray(value)) {
    const rec = value as Record<string, unknown>;
    return String(rec['label'] ?? rec['url'] ?? '');
  }
  const n = asFiniteNumber(value);
  if (n !== null && typeof value === 'number') return n;
  return String(value);
}

function compareValues(a: number | string, b: number | string): number {
  if (typeof a === 'number' && typeof b === 'number') {
    return a - b;
  }
  return String(a).localeCompare(String(b), undefined, {numeric: true, sensitivity: 'base'});
}

function renderSortIcon(activeDir: SortDirection | null) {
  return svg`
    <svg class="ui-tbl__sort-icon" width="11" height="11" viewBox="0 0 12 12" fill="none" aria-hidden="true">
      <path
        d="M3.5 4.5L6 2l2.5 2.5"
        stroke="currentColor"
        stroke-width="1.4"
        stroke-linecap="round"
        stroke-linejoin="round"
        opacity=${activeDir === 'asc' ? '1' : '0.32'}
      />
      <path
        d="M3.5 7.5L6 10l2.5-2.5"
        stroke="currentColor"
        stroke-width="1.4"
        stroke-linecap="round"
        stroke-linejoin="round"
        opacity=${activeDir === 'desc' ? '1' : '0.32'}
      />
    </svg>
  `;
}

export class A2uiTableElement extends A2uiLitElement<typeof TableApi> {
  static readonly tagName = 'a2ui-ui-table';

  static override styles = [
    INTERACTIVE_UI_SHARED_CSS,
    css`
      .ui-tbl-wrap {
        width: 100%;
        overflow-x: auto;
        border-radius: var(--ui-radius);
        border: 1px solid var(--ui-border);
        background: var(--ui-bg);
      }
      .ui-tbl__caption {
        padding: 8px 12px 6px;
        font-size: 12px;
        font-weight: 700;
        color: var(--ui-text);
        background: var(--ui-surface);
        border-bottom: 1px solid var(--ui-border);
      }
      .ui-tbl {
        width: 100%;
        border-collapse: collapse;
        font-size: 12.5px;
        line-height: 1.35;
      }
      .ui-tbl th {
        padding: 7px 10px;
        font-size: 11px;
        font-weight: 700;
        letter-spacing: 0.02em;
        color: var(--ui-muted);
        background: var(--ui-surface);
        border-bottom: 1px solid var(--ui-border);
        white-space: nowrap;
        text-align: left;
      }
      .ui-tbl td {
        padding: 8px 10px;
        border-bottom: 1px solid color-mix(in oklab, var(--ui-border) 55%, transparent);
        color: var(--ui-text);
        vertical-align: middle;
      }
      .ui-tbl--dense th {
        padding: 5px 8px;
      }
      .ui-tbl--dense td {
        padding: 5px 8px;
        font-size: 12px;
      }
      .ui-tbl tbody tr:last-child td {
        border-bottom: none;
      }
      .ui-tbl__row--selectable {
        cursor: pointer;
        transition: background-color 100ms ease;
      }
      .ui-tbl__row--selectable:hover {
        background: var(--ui-surface);
      }
      .ui-tbl__row--selectable:focus-visible {
        outline: 2px solid var(--ui-accent);
        outline-offset: -2px;
      }
      .ui-tbl__row--selected {
        background: color-mix(in oklab, var(--ui-accent) 10%, var(--ui-bg));
      }
      .ui-tbl__row--selected td:first-child {
        box-shadow: inset 3px 0 0 var(--ui-accent);
      }
      .ui-tbl th.ui-tbl__align-right,
      .ui-tbl td.ui-tbl__align-right {
        text-align: right;
      }
      .ui-tbl th.ui-tbl__align-center,
      .ui-tbl td.ui-tbl__align-center {
        text-align: center;
      }
      .ui-tbl__sort-btn {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        padding: 0;
        border: none;
        background: transparent;
        color: inherit;
        font: inherit;
        cursor: pointer;
        white-space: nowrap;
      }
      .ui-tbl__sort-btn:hover {
        color: var(--ui-text);
      }
      .ui-tbl__sort-btn:focus-visible {
        outline: 2px solid var(--ui-accent);
        outline-offset: 2px;
        border-radius: 3px;
      }
      .ui-tbl__sort-icon {
        flex-shrink: 0;
      }
      .ui-tbl__prog {
        display: inline-flex;
        align-items: center;
        gap: 7px;
        min-width: 92px;
      }
      .ui-tbl__prog-track {
        flex: 1 1 56px;
        height: 6px;
        border-radius: 999px;
        overflow: hidden;
        background: var(--ui-surface-hover);
      }
      .ui-tbl__prog-fill {
        height: 100%;
        border-radius: 999px;
        background: var(--ui-tone-info-bar);
      }
      .ui-tbl__prog-fill--success {
        background: var(--ui-tone-success-bar);
      }
      .ui-tbl__prog-fill--warning {
        background: var(--ui-tone-warning-bar);
      }
      .ui-tbl__prog-fill--danger {
        background: var(--ui-tone-danger-bar);
      }
      .ui-tbl__prog-fill--neutral {
        background: var(--ui-tone-neutral-bar);
      }
      .ui-tbl__prog-val {
        font-size: 11px;
        color: var(--ui-muted);
        min-width: 30px;
        text-align: right;
      }
      .ui-tbl__link {
        color: var(--ui-accent);
        text-decoration: none;
        font-weight: 500;
      }
      .ui-tbl__link:hover {
        text-decoration: underline;
      }
      .ui-tbl__img-cell {
        display: inline-flex;
        align-items: center;
        gap: 8px;
        min-width: 0;
      }
      .ui-tbl__thumb {
        width: 36px;
        height: 28px;
        border-radius: 5px;
        object-fit: cover;
        background: var(--ui-surface-hover);
        border: 1px solid var(--ui-border);
        flex-shrink: 0;
      }
      .ui-tbl__empty {
        padding: 14px 12px;
        text-align: center;
        color: var(--ui-muted);
        font-size: 12px;
      }
    `,
  ];

  protected override readonly api = TableApi;

  private sortKey: string | null = null;
  private sortDir: SortDirection | null = null;
  private localSelected: string | null = null;

  private toggleSort(key: string): void {
    if (this.sortKey !== key) {
      this.sortKey = key;
      this.sortDir = 'asc';
    } else if (this.sortDir === 'asc') {
      this.sortDir = 'desc';
    } else {
      this.sortKey = null;
      this.sortDir = null;
    }
    this.requestUpdate();
  }

  private getRowId(
    row: Record<string, unknown>,
    index: number,
    rowKey: string,
    firstColKey: string | undefined,
  ): string {
    const primary = row[rowKey];
    if (typeof primary === 'string' && primary.length > 0) return primary;
    if (typeof primary === 'number' && Number.isFinite(primary)) return String(primary);
    if (firstColKey) {
      const fallback = row[firstColKey];
      if (typeof fallback === 'string' && fallback.length > 0) return fallback;
      if (typeof fallback === 'number' && Number.isFinite(fallback)) return String(fallback);
    }
    return String(index);
  }

  private selectRow(rowId: string, props: Record<string, unknown>): void {
    const wrote = writeBoundProp(this, props, 'setSelected', null, rowId);
    if (!wrote) {
      this.localSelected = rowId;
      this.requestUpdate();
    }
  }

  private renderCell(value: unknown, col: ColumnDef): TemplateResult | typeof nothing {
    const kind: ColumnKind = col.kind ?? 'text';
    if (value === null || value === undefined || value === '') {
      return html`<span style="color: var(--ui-muted)">—</span>`;
    }

    if (kind === 'badge') {
      if (typeof value === 'object' && !Array.isArray(value)) {
        const rec = value as Record<string, unknown>;
        const text = asNonEmptyString(rec['text']) ?? '—';
        const tone = normalizeTone(rec['tone'], 'neutral');
        return html`<span class="ui-pill ui-pill--${tone}">${text}</span>`;
      }
      return html`<span class="ui-pill">${String(value)}</span>`;
    }

    if (kind === 'progress') {
      let num = asFiniteNumber(value);
      let max = 100;
      let tone = 'info';
      let label: string | null = null;
      if (typeof value === 'object' && !Array.isArray(value)) {
        const rec = value as Record<string, unknown>;
        num = asFiniteNumber(rec['value']);
        max = asFiniteNumber(rec['max']) ?? 100;
        tone = normalizeTone(rec['tone'], 'info');
        label = asNonEmptyString(rec['label']);
      }
      const safeMax = max > 0 ? max : 100;
      const pct = clamp(((num ?? 0) / safeMax) * 100, 0, 100);
      return html`
        <span class="ui-tbl__prog">
          <span class="ui-tbl__prog-track">
            <span
              class="ui-tbl__prog-fill ui-tbl__prog-fill--${tone}"
              style="display:block;width:${pct.toFixed(1)}%"
            ></span>
          </span>
          <span class="ui-tbl__prog-val ui-mono">${label ?? `${Math.round(pct)}%`}</span>
        </span>
      `;
    }

    if (kind === 'image') {
      let url = '';
      let label = '';
      let alt = '';
      if (typeof value === 'object' && !Array.isArray(value)) {
        const rec = value as Record<string, unknown>;
        url = typeof rec['url'] === 'string' ? rec['url'].trim() : '';
        label = asNonEmptyString(rec['label']) ?? '';
        alt = asNonEmptyString(rec['alt']) ?? label;
      } else if (typeof value === 'string') {
        url = value.trim();
      }
      const safe = url && isSafeImageUrl(url) ? url : '';
      return html`
        <span class="ui-tbl__img-cell">
          ${safe ? html`<img class="ui-tbl__thumb" src=${safe} alt=${alt} />` : nothing}
          ${label
            ? html`<span>${label}</span>`
            : safe
              ? nothing
              : html`<span style="color: var(--ui-muted)">—</span>`}
        </span>
      `;
    }

    if (kind === 'link') {
      let url = '';
      let label = '';
      if (typeof value === 'object' && !Array.isArray(value)) {
        const rec = value as Record<string, unknown>;
        url = typeof rec['url'] === 'string' ? rec['url'].trim() : '';
        label = asNonEmptyString(rec['label']) ?? url;
      } else if (typeof value === 'string') {
        url = value.trim();
        label = url;
      }
      if (url && isSafeHttpUrl(url)) {
        return html`<a class="ui-tbl__link" href=${url} rel="noopener noreferrer">${label}</a>`;
      }
      return html`<span>${label || '—'}</span>`;
    }

    if (kind === 'number') {
      return html`<span class="ui-mono">${String(value)}</span>`;
    }

    return html`<span>${String(value)}</span>`;
  }

  override render() {
    const props = this.controller?.props as Record<string, unknown> | undefined;
    if (!props) return nothing;

    const columns = Array.isArray(props['columns']) ? (props['columns'] as ColumnDef[]) : [];
    if (columns.length === 0) return nothing;

    const rawRows = Array.isArray(props['rows'])
      ? (props['rows'] as unknown[]).filter(
          (row): row is Record<string, unknown> =>
            typeof row === 'object' && row !== null && !Array.isArray(row),
        )
      : [];

    const caption = asNonEmptyString(props['caption']);
    const dense = Boolean(props['dense']);
    const rowKey = asNonEmptyString(props['rowKey']) ?? 'id';
    const isSelectable =
      typeof props['setSelected'] === 'function' || props['selected'] !== undefined;
    const activeSelected =
      typeof props['setSelected'] === 'function'
        ? typeof props['selected'] === 'string'
          ? props['selected']
          : null
        : (this.localSelected ??
          (typeof props['selected'] === 'string' ? props['selected'] : null));

    const firstColKey = columns[0]?.key;
    const indexedRows = rawRows.map((row, idx) => ({
      row,
      id: this.getRowId(row, idx, rowKey, firstColKey),
      idx,
    }));

    const sortCol = this.sortKey ? columns.find(c => c.key === this.sortKey) : undefined;
    const displayRows =
      sortCol && this.sortDir
        ? [...indexedRows].sort((a, b) => {
            const cmp = compareValues(
              extractComparable(a.row[sortCol.key], sortCol.kind ?? 'text'),
              extractComparable(b.row[sortCol.key], sortCol.kind ?? 'text'),
            );
            return this.sortDir === 'desc' ? -cmp : cmp;
          })
        : indexedRows;

    return html`
      <div class="ui-tbl-wrap">
        ${caption ? html`<div class="ui-tbl__caption">${caption}</div>` : nothing}
        <table class="ui-tbl ${dense ? 'ui-tbl--dense' : ''}" aria-label=${caption ?? 'Data table'}>
          <thead>
            <tr>
              ${columns.map(col => {
                const align: ColumnAlign = col.align ?? (col.kind === 'number' ? 'right' : 'left');
                const sortable = col.sortable !== false;
                const activeDir = this.sortKey === col.key ? this.sortDir : null;
                const ariaSort =
                  activeDir === 'asc'
                    ? 'ascending'
                    : activeDir === 'desc'
                      ? 'descending'
                      : sortable
                        ? 'none'
                        : undefined;
                const alignClass =
                  align === 'right'
                    ? 'ui-tbl__align-right'
                    : align === 'center'
                      ? 'ui-tbl__align-center'
                      : '';
                return html`
                  <th scope="col" class=${alignClass} aria-sort=${ariaSort ?? nothing}>
                    ${sortable
                      ? html`
                          <button
                            type="button"
                            class="ui-tbl__sort-btn"
                            data-sort-key=${col.key}
                            @click=${() => this.toggleSort(col.key)}
                          >
                            <span>${col.label}</span>
                            ${renderSortIcon(activeDir)}
                          </button>
                        `
                      : col.label}
                  </th>
                `;
              })}
            </tr>
          </thead>
          <tbody>
            ${displayRows.length === 0
              ? html`
                  <tr>
                    <td class="ui-tbl__empty" colspan=${columns.length}>No rows to display.</td>
                  </tr>
                `
              : displayRows.map(({row, id}) => {
                  const isSelected = isSelectable && activeSelected === id;
                  const onRowClick = (event: MouseEvent) => {
                    if (!isSelectable) return;
                    const target = event.target as HTMLElement | null;
                    if (target?.closest('a')) return;
                    this.selectRow(id, props);
                  };
                  const onRowKeyDown = (event: KeyboardEvent) => {
                    if (!isSelectable) return;
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault();
                      this.selectRow(id, props);
                    }
                  };
                  return html`
                    <tr
                      class="${isSelectable ? 'ui-tbl__row--selectable' : ''} ${isSelected
                        ? 'ui-tbl__row--selected'
                        : ''}"
                      tabindex=${isSelectable ? '0' : nothing}
                      aria-selected=${isSelectable ? String(isSelected) : nothing}
                      data-row-id=${id}
                      @click=${onRowClick}
                      @keydown=${onRowKeyDown}
                    >
                      ${columns.map(col => {
                        const align: ColumnAlign =
                          col.align ?? (col.kind === 'number' ? 'right' : 'left');
                        const alignClass =
                          align === 'right'
                            ? 'ui-tbl__align-right'
                            : align === 'center'
                              ? 'ui-tbl__align-center'
                              : '';
                        return html`<td class=${alignClass}>
                          ${this.renderCell(row[col.key], col)}
                        </td>`;
                      })}
                    </tr>
                  `;
                })}
          </tbody>
        </table>
      </div>
    `;
  }
}

export const A2uiTable = {
  ...TableApi,
  tagName: A2uiTableElement.tagName,
  element: A2uiTableElement,
};

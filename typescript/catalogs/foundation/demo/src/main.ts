/*
 * Copyright 2024 Google LLC
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *      https://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import './styles.css';

import {html, LitElement, nothing} from 'lit';
import {ifDefined} from 'lit/directives/if-defined.js';
import {live} from 'lit/directives/live.js';
import {repeat} from 'lit/directives/repeat.js';

import {foundationV1Catalog} from '@a2ui/catalog-foundation';
import '@a2ui/lit';
import {
  type ActionPayload,
  type ComponentApi,
  effect,
  getValue,
  MessageProcessor,
  type ProcessableMessage,
  type Subscription,
  type SurfaceModel,
} from '@a2ui/web_core';
import {type A2uiWebComponentElement, setMarkdownRenderer} from '@a2ui/web_core/universal/host';

import {type ControlDef, GALLERY_ENTRIES, type GalleryEntry} from './gallery-data.js';

let markdownLoadPromise: Promise<void> | undefined;

function ensureMarkdownRenderer(): Promise<void> {
  markdownLoadPromise ??= import('@a2ui/markdown-it')
    .then(({renderMarkdown}) => {
      setMarkdownRenderer(renderMarkdown);
    })
    .catch(err => {
      markdownLoadPromise = undefined;
      throw err;
    });
  return markdownLoadPromise;
}

const CATEGORIES: readonly GalleryEntry['category'][] = [
  'Layout',
  'Content & Feedback',
  'Surfaces & Overlays',
  'Actions',
  'Inputs',
  'Composite Flows',
];

type DemoContrastMode = 'standard' | 'high';

const CONTRAST_OPTIONS: readonly {
  value: DemoContrastMode;
  label: string;
}[] = [
  {value: 'standard', label: 'Standard'},
  {value: 'high', label: 'High'},
];

const THEME_OPTIONS: readonly {dark: boolean; label: string}[] = [
  {dark: false, label: 'Light'},
  {dark: true, label: 'Dark'},
];

const CHECK_ICON = html`
  <svg
    class="gallery-segmented-check"
    aria-hidden="true"
    width="13"
    height="13"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="2.5"
    stroke-linecap="round"
    stroke-linejoin="round"
  >
    <polyline points="20 6 9 17 4 12"></polyline>
  </svg>
`;

type ThemePreset = 'default' | 'editorial' | 'ocean' | 'brutalist';
type TitleFontKey = 'inherit' | 'sans' | 'condensed' | 'serif' | 'mono';
type BodyFontKey = 'sans' | 'condensed' | 'serif' | 'mono';
type MonoFontKey = 'mono' | 'courier' | 'coding';
type RadiusPreset = 'sharp' | 'default' | 'round';

const SANS_STACK = "ui-sans-serif, system-ui, -apple-system, 'Segoe UI', 'Roboto', sans-serif";
const CONDENSED_STACK =
  "'Roboto Condensed', 'DIN Condensed', 'Arial Narrow', 'Liberation Sans Narrow', 'Nimbus Sans Narrow', 'DejaVu Sans Condensed', ui-sans-serif, sans-serif";
const SERIF_STACK =
  "'Iowan Old Style', 'Georgia', 'Liberation Serif', 'DejaVu Serif', ui-serif, serif";
const MONO_STACK =
  "ui-monospace, 'SFMono-Regular', 'Noto Sans Mono', 'Liberation Mono', Menlo, monospace";

const TITLE_FONT_STACKS: Record<TitleFontKey, string | undefined> = {
  inherit: undefined,
  sans: SANS_STACK,
  condensed: CONDENSED_STACK,
  serif: SERIF_STACK,
  mono: MONO_STACK,
};

const BODY_FONT_STACKS: Record<BodyFontKey, string | undefined> = {
  sans: undefined,
  condensed: CONDENSED_STACK,
  serif: SERIF_STACK,
  mono: MONO_STACK,
};

const MONO_FONT_STACKS: Record<MonoFontKey, string | undefined> = {
  mono: undefined,
  courier: "'Courier New', Courier, 'Nimbus Mono PS', monospace",
  coding: "'Menlo', 'Consolas', 'DejaVu Sans Mono', 'Liberation Mono', monospace",
};

const THEME_PRESET_DEFAULTS: Record<
  ThemePreset,
  {titleFont: TitleFontKey; bodyFont: BodyFontKey; monoFont: MonoFontKey; radius: RadiusPreset}
> = {
  default: {titleFont: 'sans', bodyFont: 'sans', monoFont: 'mono', radius: 'default'},
  editorial: {titleFont: 'condensed', bodyFont: 'serif', monoFont: 'mono', radius: 'sharp'},
  ocean: {titleFont: 'serif', bodyFont: 'sans', monoFont: 'mono', radius: 'round'},
  brutalist: {titleFont: 'mono', bodyFont: 'mono', monoFont: 'courier', radius: 'sharp'},
};

function firstString(value: unknown): string | undefined {
  if (Array.isArray(value) && typeof value[0] === 'string') {
    return value[0];
  }
  return typeof value === 'string' ? value : undefined;
}

interface DataSyncField {
  dataKey: string;
  controlKey: string;
  kind: 'boolean' | 'boolean-string' | 'number' | 'string' | 'csv';
}

const ENTRY_DATA_TO_CONTROLS: Readonly<Record<string, readonly DataSyncField[]>> = {
  'comp-dialog': [{dataKey: 'dialogOpen', controlKey: 'open', kind: 'boolean'}],
  'comp-checkbox': [
    {dataKey: 'checked', controlKey: 'checked', kind: 'boolean'},
    {dataKey: 'indeterminate', controlKey: 'indeterminate', kind: 'boolean'},
  ],
  'comp-switch': [{dataKey: 'enabled', controlKey: 'checked', kind: 'boolean'}],
  'comp-slider': [
    {dataKey: 'val', controlKey: 'value', kind: 'number'},
    {dataKey: 'endVal', controlKey: 'endValue', kind: 'number'},
  ],
  'comp-text-field': [{dataKey: 'slug', controlKey: 'value', kind: 'string'}],
  'comp-search': [{dataKey: 'query', controlKey: 'inputText', kind: 'string'}],
  'comp-radio-button': [{dataKey: 'freq', controlKey: 'value', kind: 'string'}],
  'comp-option-selector': [{dataKey: 'sdks', controlKey: 'selectedValues', kind: 'csv'}],
  'comp-chips': [{dataKey: 'selectedChip', controlKey: 'value', kind: 'string'}],
  'comp-datepicker': [
    {dataKey: 'start', controlKey: 'value', kind: 'string'},
    {dataKey: 'end', controlKey: 'endDate', kind: 'string'},
  ],
  'comp-timepicker': [{dataKey: 'time', controlKey: 'value', kind: 'string'}],
  'comp-segmented-button': [{dataKey: 'viewMode', controlKey: 'selectedValues', kind: 'csv'}],
  'comp-button': [{dataKey: 'btnSelected', controlKey: 'selected', kind: 'boolean-string'}],
  'comp-icon-button': [{dataKey: 'liked', controlKey: 'selected', kind: 'boolean-string'}],
};

export class FoundationGalleryApp extends LitElement {
  static override properties = {
    selectedId: {state: true},
    darkMode: {state: true},
    contrastMode: {state: true},
    stageThemePreset: {state: true},
    stageTitleFont: {state: true},
    stageBodyFont: {state: true},
    stageMonoFont: {state: true},
    stageRadius: {state: true},
    filterText: {state: true},
    controlValues: {state: true},
    surface: {state: true},
    dataModelSnapshot: {state: true},
    actionLog: {state: true},
    errorMsg: {state: true},
  };

  private selectedId = GALLERY_ENTRIES[0].id;
  private darkMode = false;
  private contrastMode: DemoContrastMode = 'standard';
  private stageThemePreset: ThemePreset = 'default';
  private stageTitleFont: TitleFontKey = 'inherit';
  private stageBodyFont: BodyFontKey = 'sans';
  private stageMonoFont: MonoFontKey = 'mono';
  private stageRadius: RadiusPreset = 'default';
  private filterText = '';
  private controlValues: Record<string, unknown> = {};
  private surface: SurfaceModel<ComponentApi> | undefined;
  private jsonDraft = '';
  private dataModelSnapshot = '{}';
  private actionLog: string[] = [];
  private errorMsg = '';

  private processor?: MessageProcessor<ComponentApi>;
  private processorSubs: Subscription[] = [];
  private surfaceSubs: Subscription[] = [];
  private stopDataEffect?: () => void;

  override createRenderRoot(): HTMLElement {
    return this;
  }

  override connectedCallback(): void {
    super.connectedCallback();
    const win = this.ownerDocument.defaultView;
    const prefersDark = win?.matchMedia?.('(prefers-color-scheme: dark)')?.matches ?? false;
    const prefersHighContrast = win?.matchMedia?.('(prefers-contrast: more)')?.matches ?? false;
    this.setDarkMode(prefersDark, false);
    this.setContrastMode(prefersHighContrast ? 'high' : 'standard', false);
    this.selectEntry(this.selectedId);
    void ensureMarkdownRenderer()
      .then(() => {
        if (!this.isConnected) {
          return;
        }
        for (const textEl of this.querySelectorAll<A2uiWebComponentElement>(
          'a2ui-foundation-text',
        )) {
          const node = textEl.node;
          if (node) {
            textEl.node = undefined;
            textEl.node = node;
          }
        }
      })
      .catch(err => {
        console.error('Failed to load markdown renderer:', err);
      });
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.disposeProcessor();
  }

  private get currentEntry(): GalleryEntry {
    return GALLERY_ENTRIES.find(e => e.id === this.selectedId) ?? GALLERY_ENTRIES[0];
  }

  private resetStageTheme(): void {
    this.stageThemePreset = 'default';
    this.stageTitleFont = this.selectedId === 'flow-tokens-theming' ? 'sans' : 'inherit';
    this.stageBodyFont = 'sans';
    this.stageMonoFont = 'mono';
    this.stageRadius = 'default';
  }

  private selectEntry(id: string): void {
    this.selectedId = id;
    this.resetStageTheme();
    const entry = this.currentEntry;
    const defaults: Record<string, unknown> = {};
    for (const c of entry.controls) {
      defaults[c.key] = c.defaultValue;
    }
    this.controlValues = defaults;
    this.actionLog = [];
    this.loadMessages(entry.buildMessages(defaults));
  }

  private updateControl(key: string, value: unknown): void {
    const next = {...this.controlValues, [key]: value};
    this.controlValues = next;
    this.loadMessages(this.currentEntry.buildMessages(next));
  }

  private clearActiveSurface(): void {
    this.stopDataEffect?.();
    this.stopDataEffect = undefined;
    for (const sub of this.surfaceSubs) {
      sub.unsubscribe();
    }
    this.surfaceSubs = [];
    this.surface = undefined;
    this.dataModelSnapshot = '{}';
  }

  private disposeProcessor(): void {
    this.clearActiveSurface();
    for (const sub of this.processorSubs) {
      sub.unsubscribe();
    }
    this.processorSubs = [];
    this.processor?.dispose();
    this.processor = undefined;
  }

  private loadMessages(messages: unknown[], options?: {syncHostModes?: boolean}): void {
    this.disposeProcessor();
    this.errorMsg = '';
    this.jsonDraft = JSON.stringify(messages, null, 2);
    const jsonBox = this.querySelector<HTMLTextAreaElement>('textarea.gallery-json-box');
    if (jsonBox && jsonBox.value !== this.jsonDraft) {
      jsonBox.value = this.jsonDraft;
    }

    const processor = new MessageProcessor<ComponentApi>([foundationV1Catalog]);
    this.processor = processor;

    this.processorSubs.push(
      processor.onSurfaceCreated(surface => {
        this.clearActiveSurface();
        this.surface = surface;
        this.surfaceSubs.push(
          surface.onAction.subscribe((action: ActionPayload) => {
            const line = `[${new Date().toLocaleTimeString()}] ${action.name} (${action.sourceComponentId}) ${JSON.stringify(action.context)}`;
            this.actionLog = [line, ...this.actionLog].slice(0, 25);
            if (action.name === 'confirm_deployment') {
              processor.processMessages([
                {
                  version: '1.0',
                  updateDataModel: {
                    surfaceId: surface.id,
                    path: '/dialogOpen',
                    value: false,
                  },
                },
              ] as ProcessableMessage[]);
            } else if (action.name === 'apply_theme_preset') {
              const rawPreset = firstString(action.context['preset']);
              if (rawPreset && Object.hasOwn(THEME_PRESET_DEFAULTS, rawPreset)) {
                const preset = rawPreset as ThemePreset;
                const presetValues = THEME_PRESET_DEFAULTS[preset];
                this.stageThemePreset = preset;
                this.stageTitleFont = presetValues.titleFont;
                this.stageBodyFont = presetValues.bodyFont;
                this.stageMonoFont = presetValues.monoFont;
                this.stageRadius = presetValues.radius;
                processor.processMessages([
                  {
                    version: '1.0',
                    updateDataModel: {
                      surfaceId: surface.id,
                      path: '/theming/titleFont',
                      value: [presetValues.titleFont],
                    },
                  },
                  {
                    version: '1.0',
                    updateDataModel: {
                      surfaceId: surface.id,
                      path: '/theming/bodyFont',
                      value: [presetValues.bodyFont],
                    },
                  },
                  {
                    version: '1.0',
                    updateDataModel: {
                      surfaceId: surface.id,
                      path: '/theming/monoFont',
                      value: [presetValues.monoFont],
                    },
                  },
                  {
                    version: '1.0',
                    updateDataModel: {
                      surfaceId: surface.id,
                      path: '/theming/radius',
                      value: [presetValues.radius],
                    },
                  },
                ] as ProcessableMessage[]);
              }
            } else if (action.name === 'apply_theme_tokens') {
              const titleFont = firstString(action.context['titleFont']);
              if (titleFont && Object.hasOwn(TITLE_FONT_STACKS, titleFont)) {
                this.stageTitleFont = titleFont as TitleFontKey;
              }
              const bodyFont = firstString(action.context['bodyFont']);
              if (bodyFont && Object.hasOwn(BODY_FONT_STACKS, bodyFont)) {
                this.stageBodyFont = bodyFont as BodyFontKey;
              }
              const monoFont = firstString(action.context['monoFont']);
              if (monoFont && Object.hasOwn(MONO_FONT_STACKS, monoFont)) {
                this.stageMonoFont = monoFont as MonoFontKey;
              }
              const radius = firstString(action.context['radius']);
              if (radius === 'sharp' || radius === 'default' || radius === 'round') {
                this.stageRadius = radius;
              }
              const darkMode = action.context['darkMode'];
              if (typeof darkMode === 'boolean' && darkMode !== this.darkMode) {
                this.setDarkMode(darkMode, false);
              }
              const highContrast = action.context['highContrast'];
              if (typeof highContrast === 'boolean') {
                const target: DemoContrastMode = highContrast ? 'high' : 'standard';
                if (target !== this.contrastMode) {
                  this.setContrastMode(target, false);
                }
              }
            }
          }),
          surface.onError.subscribe(err => {
            this.errorMsg = err.message ?? String(err.code);
          }),
        );
        this.stopDataEffect = effect(() => {
          const data = getValue(surface.dataModel.getSignal('/'));
          this.dataModelSnapshot = JSON.stringify(data ?? {}, null, 2);
          this.syncDataToControls(data);
        });
      }),
      processor.onSurfaceDeleted(surfaceId => {
        if (this.surface?.id === surfaceId) {
          this.clearActiveSurface();
        }
      }),
    );

    try {
      processor.processMessages(structuredClone(messages) as ProcessableMessage[]);
      if (
        options?.syncHostModes !== false &&
        this.currentEntry.id === 'flow-tokens-theming' &&
        this.surface
      ) {
        this.syncThemingSurfaceModes();
      }
    } catch (err) {
      this.errorMsg = err instanceof Error ? err.message : String(err);
    }
  }

  private syncDataToControls(data: unknown): void {
    const fields = ENTRY_DATA_TO_CONTROLS[this.currentEntry.id];
    if (!fields || !data || typeof data !== 'object') {
      return;
    }
    const record = data as Record<string, unknown>;
    let next: Record<string, unknown> | undefined;
    for (const {dataKey, controlKey, kind} of fields) {
      const raw = record[dataKey];
      const cur = this.controlValues[controlKey];
      let mapped: unknown;
      if (kind === 'boolean') {
        if (typeof raw !== 'boolean' || cur === raw) continue;
        mapped = raw;
      } else if (kind === 'boolean-string') {
        if (typeof raw !== 'boolean') continue;
        const str = String(raw);
        if (cur === str) continue;
        mapped = str;
      } else if (kind === 'number') {
        if (typeof raw !== 'number' || !Number.isFinite(raw) || cur === raw) continue;
        mapped = raw;
      } else if (kind === 'string') {
        if (typeof raw !== 'string' || cur === raw) continue;
        mapped = raw;
      } else {
        if (!Array.isArray(raw)) continue;
        const nextList = raw.map(String);
        const curList =
          typeof cur === 'string'
            ? cur
                .split(',')
                .map(s => s.trim())
                .filter(Boolean)
            : [];
        if (curList.length === nextList.length && curList.every((v, i) => v === nextList[i])) {
          continue;
        }
        mapped = nextList.join(', ');
      }
      next ??= {...this.controlValues};
      next[controlKey] = mapped;
    }
    if (next) {
      this.controlValues = next;
    }
  }

  private syncThemingSurfaceModes(): void {
    if (this.currentEntry.id !== 'flow-tokens-theming' || !this.processor || !this.surface) {
      return;
    }
    const theming = getValue(this.surface.dataModel.getSignal('/theming'));
    if (!theming || typeof theming !== 'object') {
      return;
    }
    this.processor.processMessages([
      {
        version: '1.0',
        updateDataModel: {
          surfaceId: this.surface.id,
          path: '/theming/darkMode',
          value: this.darkMode,
        },
      },
      {
        version: '1.0',
        updateDataModel: {
          surfaceId: this.surface.id,
          path: '/theming/highContrast',
          value: this.contrastMode === 'high',
        },
      },
    ] as ProcessableMessage[]);
  }

  private applyJsonDraft(): void {
    const jsonBox = this.querySelector<HTMLTextAreaElement>('textarea.gallery-json-box');
    const raw = jsonBox ? jsonBox.value : this.jsonDraft;
    this.jsonDraft = raw;
    try {
      const parsed = JSON.parse(raw) as unknown[];
      if (!Array.isArray(parsed)) {
        throw new Error('Payload must be a JSON array of A2UI messages.');
      }
      this.loadMessages(parsed, {syncHostModes: false});
    } catch (err) {
      this.errorMsg = err instanceof Error ? err.message : String(err);
    }
  }

  private setDarkMode(dark: boolean, syncSurface = true): void {
    this.darkMode = dark;
    const cl = this.ownerDocument.documentElement.classList;
    cl.toggle('dark', dark);
    cl.toggle('a2ui-dark', dark);
    cl.toggle('a2ui-light', !dark);
    if (syncSurface) {
      this.syncThemingSurfaceModes();
    }
  }

  private setContrastMode(mode: DemoContrastMode, syncSurface = true): void {
    this.contrastMode = mode;
    const cl = this.ownerDocument.documentElement.classList;
    cl.toggle('a2ui-standard-contrast', mode === 'standard');
    cl.remove('a2ui-medium-contrast');
    cl.toggle('a2ui-high-contrast', mode === 'high');
    if (syncSurface) {
      this.syncThemingSurfaceModes();
    }
  }

  private buildStageInlineStyle(): string {
    const decls: string[] = [];
    const titleFont = TITLE_FONT_STACKS[this.stageTitleFont];
    if (titleFont) {
      decls.push(`--a2ui-font-family-title: ${titleFont}`);
    }
    const bodyFont = BODY_FONT_STACKS[this.stageBodyFont];
    if (bodyFont) {
      decls.push(`--a2ui-font-family-body: ${bodyFont}`);
    }
    const monoFont = MONO_FONT_STACKS[this.stageMonoFont];
    if (monoFont) {
      decls.push(`--a2ui-font-family-monospace: ${monoFont}`);
    }
    return decls.join('; ');
  }

  private handleNumberControlInput(
    ctrl: ControlDef,
    input: HTMLInputElement,
    commit: boolean,
  ): void {
    const raw = input.value;
    if (raw === '') {
      if (commit) {
        this.updateControl(ctrl.key, '');
      } else {
        this.controlValues = {...this.controlValues, [ctrl.key]: ''};
      }
      return;
    }
    const parsed = Number(raw);
    if (Number.isFinite(parsed) && this.controlValues[ctrl.key] !== parsed) {
      this.updateControl(ctrl.key, parsed);
    }
  }

  private renderControl(ctrl: ControlDef) {
    const current = this.controlValues[ctrl.key] ?? ctrl.defaultValue;
    const inputId = `ctrl-${this.currentEntry.id}-${ctrl.key}`;
    if (ctrl.type === 'boolean') {
      return html`
        <div class="gallery-control" data-control-key=${ctrl.key}>
          <span class="gallery-control-label">${ctrl.label}</span>
          <label class="label gap-2 cursor-pointer" for=${inputId}>
            <input
              id=${inputId}
              class="input"
              type="checkbox"
              aria-label=${ctrl.label}
              .checked=${live(Boolean(current))}
              @change=${(e: Event) =>
                this.updateControl(ctrl.key, (e.target as HTMLInputElement).checked)}
            />
            <span>${current ? 'true' : 'false'}</span>
          </label>
        </div>
      `;
    }
    if (ctrl.type === 'text') {
      return html`
        <div class="gallery-control" data-control-key=${ctrl.key}>
          <label for=${inputId}>${ctrl.label}</label>
          <input
            id=${inputId}
            type="text"
            class="input"
            .value=${live(String(current))}
            @input=${(e: Event) =>
              this.updateControl(ctrl.key, (e.target as HTMLInputElement).value)}
          />
        </div>
      `;
    }
    if (ctrl.type === 'number') {
      return html`
        <div class="gallery-control" data-control-key=${ctrl.key}>
          <label for=${inputId}>${ctrl.label}</label>
          <input
            id=${inputId}
            type="number"
            class="input"
            min=${ifDefined(ctrl.min)}
            max=${ifDefined(ctrl.max)}
            step=${ctrl.step ?? 'any'}
            placeholder=${ifDefined(ctrl.placeholder)}
            .value=${live(current === '' || current === undefined ? '' : String(current))}
            @input=${(e: Event) =>
              this.handleNumberControlInput(ctrl, e.target as HTMLInputElement, false)}
            @change=${(e: Event) =>
              this.handleNumberControlInput(ctrl, e.target as HTMLInputElement, true)}
            @blur=${(e: Event) => {
              const input = e.target as HTMLInputElement;
              if (input.validity?.badInput) {
                input.value = '';
                if (this.controlValues[ctrl.key] === '' && ctrl.defaultValue !== '') {
                  this.handleNumberControlInput(ctrl, input, true);
                }
              }
            }}
          />
        </div>
      `;
    }
    const selectedValue = String(current);
    return html`
      <div class="gallery-control" data-control-key=${ctrl.key}>
        <label for=${inputId}>${ctrl.label}</label>
        <select
          id=${inputId}
          class="select"
          .value=${live(selectedValue)}
          @change=${(e: Event) =>
            this.updateControl(ctrl.key, (e.target as HTMLSelectElement).value)}
        >
          ${ctrl.options.map(opt => {
            const label = opt === '' ? '(default)' : opt;
            return html`<option value=${opt} ?selected=${opt === selectedValue}>${label}</option>`;
          })}
        </select>
      </div>
    `;
  }

  override render() {
    const entry = this.currentEntry;
    const query = this.filterText.trim().toLowerCase();

    return html`
      <div class="gallery-shell">
        <aside class="gallery-sidebar" aria-label="Component gallery">
          <div class="gallery-brand">
            <h1>A2UI Foundation v1</h1>
            <span>Standard Web Components</span>
          </div>
          <input
            type="search"
            class="input"
            aria-label="Filter components"
            placeholder="Filter components..."
            .value=${this.filterText}
            @input=${(e: Event) => {
              this.filterText = (e.target as HTMLInputElement).value;
            }}
          />
          <nav aria-label="Components">
            ${CATEGORIES.map(category => {
              const items = GALLERY_ENTRIES.filter(
                e => e.category === category && (!query || e.title.toLowerCase().includes(query)),
              );
              if (items.length === 0) return nothing;
              return html`
                <div class="gallery-nav-group">
                  <div class="gallery-nav-title">${category}</div>
                  ${items.map(
                    item => html`
                      <button
                        type="button"
                        class="gallery-nav-btn"
                        aria-current=${item.id === this.selectedId ? 'page' : nothing}
                        @click=${() => this.selectEntry(item.id)}
                      >
                        <span>${item.title}</span>
                      </button>
                    `,
                  )}
                </div>
              `;
            })}
          </nav>
        </aside>

        <main class="gallery-main">
          <header class="gallery-topbar">
            <div>
              <strong>${entry.title}</strong>
              <span class="gallery-catalog-id" title=${foundationV1Catalog.id}
                >${foundationV1Catalog.title ?? foundationV1Catalog.id}</span
              >
            </div>
            <div class="gallery-topbar-actions">
              <div class="gallery-segmented-control">
                <span class="gallery-segmented-label">Contrast</span>
                <div class="gallery-segmented-group" role="group" aria-label="Contrast mode">
                  ${CONTRAST_OPTIONS.map(opt => {
                    const active = this.contrastMode === opt.value;
                    return html`
                      <button
                        type="button"
                        class="gallery-segmented-btn"
                        aria-pressed=${active ? 'true' : 'false'}
                        @click=${() => this.setContrastMode(opt.value)}
                      >
                        ${active ? CHECK_ICON : nothing}
                        <span>${opt.label}</span>
                      </button>
                    `;
                  })}
                </div>
              </div>
              <div class="gallery-segmented-control">
                <span class="gallery-segmented-label">Theme</span>
                <div class="gallery-segmented-group" role="group" aria-label="Color theme">
                  ${THEME_OPTIONS.map(opt => {
                    const active = this.darkMode === opt.dark;
                    return html`
                      <button
                        type="button"
                        class="gallery-segmented-btn"
                        aria-pressed=${active ? 'true' : 'false'}
                        @click=${() => this.setDarkMode(opt.dark)}
                      >
                        ${active ? CHECK_ICON : nothing}
                        <span>${opt.label}</span>
                      </button>
                    `;
                  })}
                </div>
              </div>
            </div>
          </header>

          <div class="gallery-content">
            <section class="gallery-panel" aria-label="Component preview">
              <div class="gallery-panel-header">
                <div>
                  <h2 class="gallery-panel-title">${entry.title}</h2>
                  <p class="gallery-panel-desc">${entry.description}</p>
                </div>
                <button
                  type="button"
                  class="btn"
                  data-variant="outline"
                  data-size="sm"
                  title="Reset controls, data model, and action log to defaults"
                  @click=${() => this.selectEntry(this.selectedId)}
                >
                  Reset example
                </button>
              </div>

              ${entry.controls.length > 0
                ? html`
                    <div class="gallery-controls-grid">
                      ${repeat(
                        entry.controls,
                        c => `${entry.id}:${c.key}`,
                        c => this.renderControl(c),
                      )}
                    </div>
                  `
                : nothing}
              ${this.errorMsg
                ? html`<div class="alert" role="alert" data-variant="destructive">
                    ${this.errorMsg}
                  </div>`
                : nothing}

              <div
                class="gallery-stage"
                data-entry-id=${entry.id}
                data-theme-preset=${this.stageThemePreset}
                data-radius-preset=${this.stageRadius}
                style=${this.buildStageInlineStyle()}
              >
                ${this.surface
                  ? html`<a2ui-surface .surface=${this.surface}></a2ui-surface>`
                  : nothing}
              </div>
            </section>

            <section class="gallery-panel" aria-label="Inspector">
              <div>
                <h2 class="gallery-inspector-heading">Live Data Model</h2>
                <pre class="gallery-log">${this.dataModelSnapshot}</pre>
              </div>

              <div>
                <h2 class="gallery-inspector-heading">Dispatched Actions</h2>
                <pre class="gallery-log" role="log" aria-live="polite">
${this.actionLog.length > 0
                    ? this.actionLog.join('\n')
                    : 'Interact with components to see actions...'}</pre
                >
              </div>

              <div>
                <div class="gallery-json-header">
                  <h2 class="gallery-inspector-heading">A2UI Payload JSON</h2>
                  <button
                    type="button"
                    class="btn"
                    data-variant="primary"
                    data-size="xs"
                    @click=${() => this.applyJsonDraft()}
                  >
                    Apply JSON
                  </button>
                </div>
                <textarea
                  class="textarea gallery-json-box"
                  aria-label="A2UI payload JSON"
                  .value=${this.jsonDraft}
                  @input=${(e: Event) => {
                    this.jsonDraft = (e.target as HTMLTextAreaElement).value;
                  }}
                ></textarea>
              </div>
            </section>
          </div>
        </main>
      </div>
    `;
  }
}

if (typeof customElements !== 'undefined' && !customElements.get('foundation-gallery-app')) {
  customElements.define('foundation-gallery-app', FoundationGalleryApp);
}

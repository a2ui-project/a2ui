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

import {SignalWatcher} from '@lit-labs/signals';
import {provide} from '@lit/context';
import {LitElement, css, html, nothing} from 'lit';
import {customElement, state} from 'lit/decorators.js';
import {repeat} from 'lit/directives/repeat.js';

import {Context, basicCatalog} from '@a2ui/lit/v0_9';
import {renderMarkdown} from '@a2ui/markdown-it';
import * as v0_9 from '@a2ui/web_core/v0_9';
import {
  Catalog as V1Catalog,
  injectBasicCatalogStyles,
  basicCatalog as v1BasicCatalog,
} from '@a2ui/web_core/v1_0';

import {A2UIClient} from './client.js';
import {playgroundConfig} from './configs/playground.js';
import type {AppConfig} from './configs/types.js';
import type {A2UIClientTurnResult, PlaygroundTurnTrace} from './types/inspector.js';
import './ui/inspector.js';

function makeRpcPredicateFunction(name: string, description: string) {
  return {
    type: 'object',
    description,
    returnType: 'boolean',
    allowedCallers: 'rendererOrAgent',
    properties: {
      '@call': {const: name},
      args: {
        type: 'object',
        properties: {
          value: {
            anyOf: [{type: 'string'}, {type: 'object'}],
          },
        },
        required: ['value'],
        unevaluatedProperties: false,
      },
    },
    required: ['@call', 'args'],
  };
}

const playgroundRpcCatalog = V1Catalog.fromJson({
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'https://a2ui.org/samples/decision_playground/rpc/v1',
  protocolVersion: '1.0',
  catalogId: 'https://a2ui.org/samples/decision_playground/rpc/v1',
  components: {},
  functions: {
    is_specific_bug_report: makeRpcPredicateFunction(
      'is_specific_bug_report',
      'Checks whether a bug report includes concrete reproduction steps.',
    ),
    is_polite_feedback: makeRpcPredicateFunction(
      'is_polite_feedback',
      'Checks whether product feedback is constructive and polite.',
    ),
    is_valid_refund_reason: makeRpcPredicateFunction(
      'is_valid_refund_reason',
      'Checks whether a refund request describes a concrete order issue.',
    ),
  },
});

type MarkdownRendererFn = (value: string, options?: Record<string, unknown>) => Promise<string>;

/**
 * Standalone Lit application element hosting the A2UI Decision Playground
 * and split-screen pipeline inspector.
 */
@customElement('a2ui-shell')
export class A2UILayoutEditor extends SignalWatcher(LitElement) {
  /** Markdown renderer callback provided via Lit context to child A2UI components. */
  @provide({context: Context.markdown})
  markdownRenderer: MarkdownRendererFn = (value: string, options?: Record<string, unknown>) => {
    return Promise.resolve(renderMarkdown(value, options));
  };

  @state()
  private _requesting = false;

  @state()
  private _lastMessages: unknown[] = [];

  /** Active application configuration (Decision Playground by default). */
  @state()
  config: AppConfig = playgroundConfig;

  @state()
  private _loadingTextIndex = 0;
  private _loadingInterval: number | undefined;

  @state()
  private _toastMessage = '';

  @state()
  private _toastType = 'info';

  @state()
  private _trace: PlaygroundTurnTrace | null = null;

  @state()
  private _inspectorOpen = true;

  @state()
  private _activeMode = 'cascade';

  @state()
  private _activeBackend = 'mock';

  private _toastTimeout: number | undefined;
  private _adoptedConfigSheet: CSSStyleSheet | null = null;

  static override styles = [
    css`
      * {
        box-sizing: border-box;
      }

      :host {
        display: block;
        max-width: 640px;
        margin: 0 auto;
        min-height: 100%;
        color: light-dark(var(--n-10), var(--n-90));
        font-family: var(--font-family);
      }

      :host([inspector-layout]) {
        max-width: 1480px;
        padding: 0 16px;
        -webkit-font-smoothing: antialiased;
        -moz-osx-font-smoothing: grayscale;
      }

      :host([inspector-layout]) #surfaces {
        padding: 20px 0;
      }

      :host([inspector-layout][inspector-collapsed]) {
        max-width: 720px;
      }

      .workspace-grid {
        display: grid;
        grid-template-columns: minmax(420px, 620px) minmax(440px, 1fr);
        gap: 20px;
        align-items: start;
        width: 100%;
      }

      .workspace-grid.inspector-collapsed {
        grid-template-columns: minmax(0, 1fr);
      }

      @media (max-width: 960px) {
        .workspace-grid {
          grid-template-columns: minmax(0, 1fr);
        }
      }

      .canvas-column {
        min-width: 0;
        display: flex;
        flex-direction: column;
      }

      .mode-explainer {
        margin-top: 20px;
        padding: 12px 14px;
        border-radius: 10px;
        background: light-dark(rgba(0, 0, 0, 0.03), rgba(255, 255, 255, 0.05));
        border: 1px solid light-dark(rgba(0, 0, 0, 0.08), rgba(255, 255, 255, 0.1));
        font-size: 13px;
        line-height: 1.5;
      }

      .mode-explainer-heading {
        font-size: 11px;
        font-weight: 700;
        letter-spacing: 0.04em;
        text-transform: uppercase;
        opacity: 0.65;
        margin-bottom: 4px;
      }

      .mode-explainer-title {
        font-size: 13px;
        font-weight: 600;
        margin-bottom: 4px;
      }

      .mode-explainer-body {
        margin: 0;
        opacity: 0.88;
      }

      .mode-controls {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 10px 16px;
        margin: 8px 0 4px;
        padding: 8px 12px;
        border-radius: 10px;
        background: light-dark(rgba(0, 0, 0, 0.03), rgba(255, 255, 255, 0.05));
        border: 1px solid light-dark(rgba(0, 0, 0, 0.08), rgba(255, 255, 255, 0.1));
      }

      .mode-control-group {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 6px;
      }

      .mode-control-label {
        font-size: 12px;
        font-weight: 600;
        opacity: 0.72;
        margin-right: 2px;
      }

      .mode-pill {
        appearance: none;
        border: 1px solid light-dark(rgba(0, 0, 0, 0.16), rgba(255, 255, 255, 0.2));
        background: transparent;
        color: inherit;
        border-radius: 999px;
        padding: 3px 10px;
        font-size: 12px;
        cursor: pointer;
        transition:
          background 0.15s ease,
          border-color 0.15s ease;
      }

      .mode-pill:hover:not(:disabled) {
        background: light-dark(rgba(0, 0, 0, 0.06), rgba(255, 255, 255, 0.1));
      }

      .mode-pill.active {
        background: light-dark(#1a73e8, #8ab4f8);
        color: light-dark(#ffffff, #111318);
        border-color: transparent;
        font-weight: 600;
      }

      .mode-pill:disabled {
        opacity: 0.5;
        cursor: default;
      }

      .inspector-column {
        min-width: 0;
        position: sticky;
        top: 16px;
        max-height: calc(100vh - 32px);
        overflow: auto;
      }

      .inspector-drawer-toggle {
        padding: 0 12px;
        margin: 0;
        border: 1px solid var(--p-60);
        display: inline-flex;
        align-items: center;
        gap: 6px;
        position: fixed;
        top: var(--bb-grid-size-3);
        right: calc(var(--bb-grid-size-4) + 56px);
        background: light-dark(var(--n-100), var(--n-10));
        border-radius: 999px;
        color: light-dark(var(--p-40), var(--n-90));
        cursor: pointer;
        height: 48px;
        font-family: inherit;
        font-size: 13px;
        font-weight: 500;
        z-index: 10;
      }

      #surfaces {
        width: 100%;
        max-width: 100svw;
        padding: var(--bb-grid-size-3);
        animation: fadeIn 1s cubic-bezier(0, 0, 0.3, 1) 0.3s backwards;

        &.instant {
          animation: none;
        }
      }

      form {
        display: flex;
        flex-direction: column;
        flex: 1;
        gap: 16px;
        align-items: center;
        padding: 16px 0;
        animation: fadeIn 1s cubic-bezier(0, 0, 0.3, 1) 1s backwards;

        &.compact {
          animation: none;
          padding: 16px 12px 8px;
        }

        & h1 {
          color: light-dark(var(--p-40), var(--n-90));
        }

        & > div {
          display: flex;
          flex: 1;
          gap: 16px;
          align-items: center;
          width: 100%;

          & > input {
            display: block;
            flex: 1;
            border-radius: 32px;
            padding: 16px 24px;
            border: 1px solid var(--p-60);
            background: light-dark(var(--n-100), var(--n-10));
            font-size: 16px;
          }

          & > button {
            display: flex;
            align-items: center;
            background: var(--p-40);
            color: var(--n-100);
            border: none;
            padding: 8px 16px;
            border-radius: 32px;
            opacity: 0.5;

            &:not([disabled]) {
              cursor: pointer;
              opacity: 1;
            }
          }
        }
      }

      .material-symbols {
        font-family: 'Material Symbols Outlined', sans-serif;
        font-variation-settings: 'FILL' 1;
        font-weight: normal;
        font-style: normal;
        font-size: 24px;
        line-height: 1;
        letter-spacing: normal;
        text-transform: none;
        display: inline-block;
        white-space: nowrap;
        word-wrap: normal;
        direction: ltr;
      }

      .rotate {
        animation: rotate 1s linear infinite;
      }

      .pending-inline {
        display: flex;
        align-items: center;
        justify-content: center;
        gap: 10px;
        padding: 6px 12px;
        font-size: 13px;
        opacity: 0.75;

        & .spinner {
          width: 16px;
          height: 16px;
          border-width: 2px;
        }
      }

      .quick-actions {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: center;
        gap: 8px;
        padding: 0 12px 12px;

        & .quick-actions-label {
          font-size: 12px;
          font-weight: 500;
          opacity: 0.75;
          margin-right: 4px;
        }

        & .quick-action-btn {
          border: 1px solid var(--p-60);
          background: light-dark(var(--n-100), var(--n-20));
          color: light-dark(var(--p-40), var(--n-90));
          border-radius: 999px;
          padding: 6px 12px;
          font-family: inherit;
          font-size: 13px;
          font-weight: 500;
          transition:
            background 0.15s ease,
            transform 0.1s ease;

          &:not([disabled]) {
            cursor: pointer;

            &:hover {
              background: light-dark(rgba(81, 84, 179, 0.1), rgba(160, 163, 255, 0.18));
            }

            &:active {
              transform: scale(0.98);
            }
          }

          &[disabled] {
            opacity: 0.5;
          }
        }
      }

      .pending {
        width: 100%;
        min-height: 200px;
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        animation: fadeIn 1s cubic-bezier(0, 0, 0.3, 1) 0.3s backwards;
        gap: 16px;
      }

      .spinner {
        width: 48px;
        height: 48px;
        border: 4px solid rgba(255, 255, 255, 0.1);
        border-left-color: var(--p-60);
        border-radius: 50%;
        animation: spin 1s linear infinite;
      }

      .theme-toggle {
        padding: 0;
        margin: 0;
        border: none;
        display: flex;
        align-items: center;
        justify-content: center;
        position: fixed;
        top: var(--bb-grid-size-3);
        right: var(--bb-grid-size-4);
        background: light-dark(var(--n-100), var(--n-0));
        border-radius: 50%;
        color: var(--p-30);
        cursor: pointer;
        width: 48px;
        height: 48px;
        font-size: 32px;

        & .material-symbols {
          font-family: 'Material Symbols Outlined';
          pointer-events: none;

          &::before {
            content: 'dark_mode';
          }
        }
      }

      @container style(--color-scheme: dark) {
        .theme-toggle .material-symbols::before {
          content: 'light_mode';
          color: var(--n-90);
        }
      }

      @keyframes spin {
        to {
          transform: rotate(360deg);
        }
      }

      @keyframes pulse {
        0% {
          opacity: 0.6;
        }
        50% {
          opacity: 1;
        }
        100% {
          opacity: 0.6;
        }
      }

      .app-error {
        color: var(--e-40);
        background-color: var(--e-95);
        border: 1px solid var(--e-80);
        padding: 16px;
        border-radius: 8px;
      }

      .custom-toast {
        position: fixed;
        bottom: 24px;
        left: 50%;
        transform: translateX(-50%);
        background: rgba(30, 32, 35, 0.92);
        border: 1px solid rgba(255, 255, 255, 0.12);
        backdrop-filter: blur(20px);
        -webkit-backdrop-filter: blur(20px);
        padding: 14px 28px;
        border-radius: 16px;
        display: flex;
        align-items: center;
        gap: 16px;
        box-shadow: 0 12px 40px rgba(0, 0, 0, 0.5);
        z-index: 2000;
        animation: slideUp 0.4s cubic-bezier(0, 0, 0.3, 1);
        max-width: 90vw;
        pointer-events: auto;
      }

      .custom-toast.error {
        background: rgba(190, 40, 40, 0.92);
        border-color: rgba(255, 255, 255, 0.2);
      }

      .toast-text {
        color: #ffffff;
        font-size: 14px;
        font-weight: 500;
      }

      .toast-close {
        background: transparent;
        border: none;
        cursor: pointer;
        color: #ffffff;
        opacity: 0.7;
        display: flex;
        align-items: center;
        padding: 2px;
        border-radius: 50%;
        transition:
          opacity 0.2s,
          background-color 0.2s;

        &:hover {
          opacity: 1;
          background: rgba(255, 255, 255, 0.15);
        }
      }

      @keyframes slideUp {
        from {
          transform: translate(-50%, 32px);
          opacity: 0;
        }
        to {
          transform: translate(-50%, 0);
          opacity: 1;
        }
      }

      @keyframes fadeIn {
        from {
          opacity: 0;
        }

        to {
          opacity: 1;
        }
      }

      @keyframes rotate {
        from {
          rotate: 0deg;
        }

        to {
          rotate: 360deg;
        }
      }
    `,
  ];

  // Create a Message Processor that uses the catalogs.
  private _processor = new v0_9.MessageProcessor<v0_9.ComponentApi>(
    [basicCatalog, v1BasicCatalog, playgroundRpcCatalog],
    async (action: v0_9.A2uiClientAction): Promise<void> => {
      console.debug('Handling action', action);

      const context: Record<string, unknown> = {...action.context};

      const message = {
        version: '1.0',
        action: {
          name: action.name,
          surfaceId: action.surfaceId,
          sourceComponentId: action.sourceComponentId,
          timestamp: new Date().toISOString(),
          context,
        },
      };

      await this.#sendAndProcessMessage(message);
    },
    {
      outboundListener: (message: unknown) => {
        void this.#sendOutboundRpc(message);
      },
    },
  );
  private _a2uiClient!: A2UIClient;

  private _error: string | undefined;

  /**
   * Renders an application-level error banner when `_error` is set.
   *
   * @return The error banner template, or `nothing`.
   */
  #maybeRenderError() {
    if (!this._error) return nothing;

    return html`<div class="app-error">${this._error}</div>`;
  }

  /**
   * Initializes catalog styles, adopts playground CSS overrides, and creates
   * the A2UI client targeting the Decision Playground backend.
   */
  override connectedCallback() {
    super.connectedCallback();
    injectBasicCatalogStyles();

    this.#adoptConfigStyles();
    document.title = this.config.title;

    // Initialize client with configured URL
    this._a2uiClient = new A2UIClient(this.config.serverUrl);
  }

  /**
   * Cancels active timers and removes adopted config styles on disconnect.
   */
  override disconnectedCallback() {
    this.#clearPendingRpcTimers();
    this.#stopLoadingAnimation();
    if (this._toastTimeout !== undefined) {
      window.clearTimeout(this._toastTimeout);
      this._toastTimeout = undefined;
    }
    this.#removeAdoptedConfigStyles();
    super.disconnectedCallback();
  }

  /**
   * Idempotently adopts `config.cssOverrides` onto both `document` and `this.shadowRoot`
   * so token overrides and Light DOM surface selectors apply inside `<a2ui-shell>`.
   */
  #adoptConfigStyles() {
    const sheet = this.config.cssOverrides ?? null;
    if (this._adoptedConfigSheet && this._adoptedConfigSheet !== sheet) {
      this.#removeAdoptedConfigStyles();
    }
    if (!sheet) return;
    this.#addAdoptedSheetTo(document, sheet);
    if (this.shadowRoot) {
      this.#addAdoptedSheetTo(this.shadowRoot, sheet);
    }
    this._adoptedConfigSheet = sheet;
  }

  /**
   * Removes the tracked config stylesheet from `document` and `this.shadowRoot`.
   */
  #removeAdoptedConfigStyles() {
    const previous = this._adoptedConfigSheet;
    if (!previous) return;
    this.#removeAdoptedSheetFrom(document, previous);
    if (this.shadowRoot) {
      this.#removeAdoptedSheetFrom(this.shadowRoot, previous);
    }
    this._adoptedConfigSheet = null;
  }

  #addAdoptedSheetTo(target: Document | ShadowRoot, sheet: CSSStyleSheet) {
    if (Array.isArray(target.adoptedStyleSheets) && !target.adoptedStyleSheets.includes(sheet)) {
      target.adoptedStyleSheets = [...target.adoptedStyleSheets, sheet];
    }
  }

  #removeAdoptedSheetFrom(target: Document | ShadowRoot, sheet: CSSStyleSheet) {
    if (Array.isArray(target.adoptedStyleSheets) && target.adoptedStyleSheets.includes(sheet)) {
      target.adoptedStyleSheets = target.adoptedStyleSheets.filter(s => s !== sheet);
    }
  }

  /**
   * Synchronizes host layout classes and attributes with the inspector state after each update.
   */
  protected override updated() {
    this.#adoptConfigStyles();
    const inspectorEnabled = this.#isInspectorEnabled();
    this.classList.toggle('inspector-layout', inspectorEnabled);
    this.classList.toggle('inspector-collapsed', inspectorEnabled && !this._inspectorOpen);
    this.toggleAttribute('inspector-layout', inspectorEnabled);
    this.toggleAttribute('inspector-collapsed', inspectorEnabled && !this._inspectorOpen);
  }

  /**
   * Checks whether the split-screen pipeline inspector is active for the current app.
   *
   * @return `true` when the active config enables the inspector.
   */
  #isInspectorEnabled(): boolean {
    return Boolean(this.config.inspector);
  }

  /**
   * Toggles the visibility of the split-screen inspector drawer.
   */
  #toggleInspector = () => {
    this._inspectorOpen = !this._inspectorOpen;
  };

  /**
   * Resets the A2A conversation session, clears all active surfaces, and resets the trace.
   */
  #resetSession = () => {
    this._sessionGeneration += 1;
    this._turnSequence += 1;
    this._activeRequests = 0;
    this.#clearPendingRpcTimers();
    this.#stopLoadingAnimation();
    this._requesting = false;
    this._activeMode = this.config.modeControls?.modes[0] ?? 'cascade';
    this._a2uiClient.resetSession();
    for (const surfaceId of Array.from(this._processor.model.surfacesMap.keys())) {
      this._processor.model.deleteSurface(surfaceId);
    }
    this._lastMessages = [];
    this._trace = null;
  };

  /**
   * Adopts the active config stylesheet once the shell shadow root is first rendered.
   */
  protected override firstUpdated() {
    this.#adoptConfigStyles();
  }

  /**
   * Renders the playground layout, including the split-screen pipeline inspector.
   *
   * @return The playground template array.
   */
  override render() {
    if (this.#isInspectorEnabled()) {
      return [
        this.#renderInspectorToggle(),
        this.#renderThemeToggle(),
        html`<div class="workspace-grid ${this._inspectorOpen ? '' : 'inspector-collapsed'}">
          <div class="canvas-column">
            ${this.#maybeRenderModeControls()} ${this.#maybeRenderForm()}
            ${this.#maybeRenderQuickActions()} ${this.#maybeRenderData()}
            ${this.#maybeRenderError()} ${this.#maybeRenderModeExplainer()}
          </div>
          ${this._inspectorOpen
            ? html`<aside class="inspector-column" aria-label="Pipeline Inspector">
                <playground-inspector
                  .trace=${this._trace}
                  .loading=${this._requesting}
                  @toggle-inspector=${this.#toggleInspector}
                  @reset-session=${this.#resetSession}
                ></playground-inspector>
              </aside>`
            : nothing}
        </div>`,
        this.#renderToast(),
      ];
    }

    return [
      this.#renderThemeToggle(),
      this.#maybeRenderForm(),
      this.#maybeRenderQuickActions(),
      this.#maybeRenderData(),
      this.#maybeRenderError(),
      this.#renderToast(),
    ];
  }

  /**
   * Renders the floating button to re-open the pipeline inspector when collapsed.
   *
   * @return The toggle button template, or `nothing` when the inspector is open.
   */
  #renderInspectorToggle() {
    if (this._inspectorOpen) {
      return nothing;
    }
    return html`<button
      type="button"
      class="inspector-drawer-toggle"
      @click=${this.#toggleInspector}
      aria-expanded="false"
      title="Show pipeline inspector"
    >
      <span class="material-symbols">visibility</span>
      <span>Show Inspector</span>
    </button>`;
  }

  /**
   * Renders the light/dark color-scheme toggle button.
   *
   * @return The theme toggle button template.
   */
  #renderThemeToggle() {
    return html` <div>
      <button
        @click=${(evt: Event) => {
          if (!(evt.target instanceof HTMLButtonElement)) return;
          const {colorScheme} = window.getComputedStyle(evt.target);
          if (colorScheme === 'dark') {
            document.body.classList.add('light');
            document.body.classList.remove('dark');
          } else {
            document.body.classList.add('dark');
            document.body.classList.remove('light');
          }
        }}
        class="theme-toggle"
      >
        <span class="material-symbols"></span>
      </button>
    </div>`;
  }

  /**
   * Renders the prompt input form.
   *
   * @return The form template, or `nothing` when hidden.
   */
  #maybeRenderForm() {
    const clearsSurfaces = this.config.clearSurfacesOnResponse ?? true;
    if ((this._requesting || this._lastMessages.length > 0) && clearsSurfaces) {
      return nothing;
    }

    const showHero = this.#shouldShowHero(clearsSurfaces);
    return html`<form
      class=${showHero ? '' : 'compact'}
      @submit=${(evt: Event) => this.#onFormSubmit(evt, clearsSurfaces)}
    >
      ${showHero ? html`<h1 class="app-title">${this.config.title}</h1>` : nothing}
      <div>
        <input
          required
          value=${clearsSurfaces ? this.config.placeholder : ''}
          placeholder=${clearsSurfaces ? '' : this.config.placeholder}
          autocomplete="off"
          id="body"
          name="body"
          type="text"
          ?disabled=${this._requesting}
        />
        <button type="submit" ?disabled=${this._requesting}>
          <span class="material-symbols">send</span>
        </button>
      </div>
    </form>`;
  }

  /**
   * Determines whether the full title should be shown above the prompt input.
   *
   * @param clearsSurfaces Whether the active app clears surfaces on every response.
   * @return `true` when the full title header should be displayed.
   */
  #shouldShowHero(clearsSurfaces: boolean): boolean {
    if (clearsSurfaces) return true;
    return (
      this._lastMessages.length === 0 &&
      this._trace === null &&
      this._processor.model.surfacesMap.size === 0
    );
  }

  /**
   * Handles prompt form submission and dispatches the user message to the A2UI server.
   *
   * @param evt The form submit event.
   * @param clearsSurfaces Whether the active app clears surfaces on each turn.
   */
  async #onFormSubmit(evt: Event, clearsSurfaces: boolean) {
    evt.preventDefault();
    if (!(evt.target instanceof HTMLFormElement)) return;
    const formEl = evt.target;
    const body = new FormData(formEl).get('body') ?? null;
    if (!body) return;
    if (!clearsSurfaces) {
      formEl.reset();
    }
    await this.#sendAndProcessMessage(body);
  }

  #maybeRenderModeExplainer() {
    const explainers = this.config.modeControls?.modeExplainers;
    if (!explainers) return nothing;
    const info = explainers[this._activeMode];
    if (!info) return nothing;
    return html`<aside
      class="mode-explainer"
      data-testid="mode-explainer"
      aria-label="Mode Explainer"
    >
      <div class="mode-explainer-heading">Explainer</div>
      <div class="mode-explainer-title">${info.title}</div>
      <p class="mode-explainer-body">${info.body}</p>
    </aside>`;
  }

  #maybeRenderModeControls() {
    const controls = this.config.modeControls;
    if (!controls) return nothing;
    return html`<div class="mode-controls" aria-label="Playground mode and backend controls">
      <div class="mode-control-group" role="group" aria-label="Mode">
        <span class="mode-control-label">Mode</span>
        ${controls.modes.map(
          mode =>
            html`<button
              type="button"
              class="mode-pill ${this._activeMode === mode ? 'active' : ''}"
              aria-pressed=${this._activeMode === mode ? 'true' : 'false'}
              data-mode=${mode}
              ?disabled=${this._requesting}
              @click=${() => this.#selectMode(mode)}
            >
              ${mode}
            </button>`,
        )}
      </div>
      <div class="mode-control-group" role="group" aria-label="Backend">
        <span class="mode-control-label">Backend</span>
        ${controls.backends.map(
          backend =>
            html`<button
              type="button"
              class="mode-pill ${this._activeBackend === backend ? 'active' : ''}"
              aria-pressed=${this._activeBackend === backend ? 'true' : 'false'}
              data-backend=${backend}
              ?disabled=${this._requesting}
              @click=${() => this.#selectBackend(backend)}
            >
              ${backend}
            </button>`,
        )}
      </div>
    </div>`;
  }

  async #selectMode(mode: string) {
    const generation = this._sessionGeneration;
    this.#clearPendingRpcTimers();
    const previous = this._activeMode;
    this._activeMode = mode;
    const result = await this.#sendAndProcessMessage(`/mode ${mode}`);
    if (generation !== this._sessionGeneration) return;
    if (
      (result.messages.length === 0 && result.trace === null) ||
      result.trace?.candidates[0]?.error
    ) {
      this._activeMode = previous;
    }
  }

  async #selectBackend(backend: string) {
    const generation = this._sessionGeneration;
    this.#clearPendingRpcTimers();
    const previous = this._activeBackend;
    this._activeBackend = backend;
    const result = await this.#sendAndProcessMessage(`/backend ${backend}`);
    if (generation !== this._sessionGeneration) return;
    if (
      (result.messages.length === 0 && result.trace === null) ||
      result.trace?.candidates[0]?.error
    ) {
      this._activeBackend = previous;
    }
  }

  #syncHeaderControlsFromTrace(trace: PlaygroundTurnTrace | null) {
    if (!trace) return;
    if (trace.activeMode) {
      this._activeMode = trace.activeMode;
    }
    const payload = trace.stage1?.block?.payload as Record<string, unknown> | undefined;
    const backendKind =
      trace.candidates[0]?.decisionInput?.backendKind ??
      (typeof payload?.backend === 'string' ? payload.backend : undefined);
    if (typeof backendKind === 'string' && backendKind.length > 0) {
      this._activeBackend = backendKind === 'systemone' ? 'jev' : backendKind;
    }
  }

  private _sessionGeneration = 0;
  private _turnSequence = 0;
  private _activeRequests = 0;
  private _rpcEpoch = 0;
  private _rpcTimers = new Map<string, {timer: number; message: unknown}>();
  private _rpcLastSent = new Map<string, number>();
  private _rpcSequence = new Map<string, number>();

  #clearPendingRpcTimers(surfaceId?: string) {
    if (surfaceId === undefined) {
      this._rpcEpoch += 1;
      for (const pending of this._rpcTimers.values()) {
        clearTimeout(pending.timer);
        this.#settleOutboundRpcError(pending.message, 'CANCELLED', 'Cancelled pending RPC call.');
      }
      this._rpcTimers.clear();
      this._rpcLastSent.clear();
      this._rpcSequence.clear();
      return;
    }
    const prefix = `${surfaceId}:`;
    for (const [key, pending] of Array.from(this._rpcTimers.entries())) {
      if (!key.startsWith(prefix)) continue;
      clearTimeout(pending.timer);
      this._rpcTimers.delete(key);
      this.#settleOutboundRpcError(pending.message, 'CANCELLED', 'Surface was removed.');
    }
    for (const key of Array.from(this._rpcLastSent.keys())) {
      if (key.startsWith(prefix)) {
        this._rpcLastSent.delete(key);
      }
    }
    for (const [key, seq] of Array.from(this._rpcSequence.entries())) {
      if (key.startsWith(prefix)) {
        this._rpcSequence.set(key, seq + 1);
      }
    }
  }

  #settleOutboundRpcError(
    message: unknown,
    code: 'CANCELLED' | 'EXECUTION_ERROR',
    errorMessage: string,
  ) {
    const call = (message as Record<string, unknown> | null)?.['callAgentFunction'] as
      | Record<string, unknown>
      | undefined;
    const callId = typeof call?.['functionCallId'] === 'string' ? call['functionCallId'] : null;
    if (!callId) return;
    const synthetic = [
      {
        version: '1.0',
        agentFunctionResponse: {
          functionCallId: callId,
          error: {code, message: errorMessage},
        },
      },
    ];
    this._processor.processMessages(
      synthetic as Parameters<typeof this._processor.processMessages>[0],
    );
  }

  #rpcDebounceKey(message: unknown): string | null {
    const call = (message as Record<string, unknown> | null)?.['callAgentFunction'] as
      | Record<string, unknown>
      | undefined;
    if (!call) return null;
    const fn = call['callFunction'] as Record<string, unknown> | undefined;
    const surfaceId = typeof call['surfaceId'] === 'string' ? call['surfaceId'] : '';
    const name = typeof fn?.['@call'] === 'string' ? fn['@call'] : '';
    return `${surfaceId}:${name}`;
  }

  async #dispatchOutboundRpc(message: unknown, key: string | null = null) {
    const generation = this._sessionGeneration;
    const rpcEpoch = this._rpcEpoch;
    let seq: number | null = null;
    if (key !== null) {
      seq = (this._rpcSequence.get(key) ?? 0) + 1;
      this._rpcSequence.set(key, seq);
    }
    try {
      const result = await this._a2uiClient.sendTurn(
        message,
        this._processor.getRendererCapabilities({versions: ['v0.9', '1.0']}),
        {inspector: Boolean(this.config.inspector)},
      );
      if (generation !== this._sessionGeneration || rpcEpoch !== this._rpcEpoch) {
        this.#settleOutboundRpcError(message, 'CANCELLED', 'Cancelled pending RPC call.');
        return;
      }
      if (key !== null && this._rpcSequence.get(key) !== seq) {
        this.#settleOutboundRpcError(message, 'CANCELLED', 'Superseded by newer RPC call.');
        return;
      }
      if (result.trace !== null) {
        this._trace = result.trace;
        this.#syncHeaderControlsFromTrace(result.trace);
      }
      if (result.messages.length === 0) {
        this.#settleOutboundRpcError(message, 'EXECUTION_ERROR', 'Agent returned no RPC response.');
        return;
      }
      const rateLimited = (result.messages as Array<Record<string, unknown>>).some(msg => {
        const resp = msg['agentFunctionResponse'] as Record<string, unknown> | undefined;
        const err = resp?.['error'] as Record<string, unknown> | undefined;
        return err?.['code'] === 'RATE_LIMITED';
      });
      if (rateLimited) {
        this.showToast(
          'Validation paused (rate limit reached); try again in a few seconds.',
          'info',
        );
      }
      this._processor.processMessages(
        result.messages as Parameters<typeof this._processor.processMessages>[0],
      );
    } catch (err) {
      console.error(err);
      if (generation !== this._sessionGeneration) return;
      if (rpcEpoch !== this._rpcEpoch) {
        this.#settleOutboundRpcError(message, 'CANCELLED', 'Cancelled pending RPC call.');
        return;
      }
      if (key !== null && this._rpcSequence.get(key) !== seq) {
        this.#settleOutboundRpcError(message, 'CANCELLED', 'Superseded by newer RPC call.');
        return;
      }
      this.showToast('Validation request failed. Check the agent server connection.', 'error');
      this.#settleOutboundRpcError(message, 'EXECUTION_ERROR', 'RPC transport failed.');
    }
  }

  #sendOutboundRpc(message: unknown) {
    const key = this.#rpcDebounceKey(message);
    if (!key) {
      void this.#dispatchOutboundRpc(message, null);
      return;
    }
    const existing = this._rpcTimers.get(key);
    if (existing !== undefined) {
      clearTimeout(existing.timer);
      this._rpcTimers.delete(key);
      this.#settleOutboundRpcError(existing.message, 'CANCELLED', 'Superseded by newer RPC call.');
    }
    const now = Date.now();
    const lastSent = this._rpcLastSent.get(key) ?? 0;
    const delayMs = 800;
    if (now - lastSent >= delayMs) {
      this._rpcLastSent.set(key, now);
      void this.#dispatchOutboundRpc(message, key);
      return;
    }
    const timer = window.setTimeout(() => {
      this._rpcTimers.delete(key);
      this._rpcLastSent.set(key, Date.now());
      void this.#dispatchOutboundRpc(message, key);
    }, delayMs);
    this._rpcTimers.set(key, {timer, message});
  }

  /**
   * Renders the quick-action pill buttons configured for the active app.
   *
   * @return The quick actions bar template, or `nothing`.
   */
  #maybeRenderQuickActions() {
    const actions = this.config.quickActions?.filter(
      action => !action.modes || action.modes.includes(this._activeMode),
    );
    if (!actions?.length) return nothing;
    const clearsSurfaces = this.config.clearSurfacesOnResponse ?? true;
    if (this._requesting && clearsSurfaces) return nothing;

    return html`<div class="quick-actions" aria-label="Playground examples">
      <span class="quick-actions-label">Examples:</span>
      ${actions.map(
        action =>
          html`<button
            type="button"
            class="quick-action-btn"
            title=${action.title ?? ''}
            ?disabled=${this._requesting}
            @click=${() => {
              this.#clearPendingRpcTimers();
              return this.#sendAndProcessMessage(action.message);
            }}
          >
            ${action.label}
          </button>`,
      )}
    </div>`;
  }

  /**
   * Starts cycling through `config.loadingText` entries while a request is pending.
   */
  #startLoadingAnimation() {
    this.#stopLoadingAnimation();
    const loadingText = this.config.loadingText;
    if (loadingText && loadingText.length > 1) {
      this._loadingTextIndex = 0;
      this._loadingInterval = window.setInterval(() => {
        this._loadingTextIndex = (this._loadingTextIndex + 1) % loadingText.length;
      }, 2000);
    }
  }

  /**
   * Stops the loading text rotation timer if one is active.
   */
  #stopLoadingAnimation() {
    if (this._loadingInterval !== undefined) {
      clearInterval(this._loadingInterval);
      this._loadingInterval = undefined;
    }
  }

  /**
   * Sends a single turn message to the A2UI backend while managing loading state.
   *
   * @param message User text or client action object to send.
   * @return The turn result containing A2UI wire messages and optional inspector trace.
   */
  async #sendMessage(message: unknown): Promise<A2UIClientTurnResult> {
    const generation = this._sessionGeneration;
    this._activeRequests += 1;
    this._requesting = true;
    if (this._activeRequests === 1) {
      this.#startLoadingAnimation();
    }
    try {
      // The catalogs that the processor renders, sent with every request.
      return await this._a2uiClient.sendTurn(
        message,
        this._processor.getRendererCapabilities({versions: ['v0.9', '1.0']}),
        {inspector: Boolean(this.config.inspector)},
      );
    } catch (err) {
      console.error(err);
      if (generation === this._sessionGeneration) {
        this.showToast('Request failed. Check the agent server connection.', 'error');
      }
    } finally {
      if (generation === this._sessionGeneration) {
        this._activeRequests = Math.max(0, this._activeRequests - 1);
        if (this._activeRequests === 0) {
          this._requesting = false;
          this.#stopLoadingAnimation();
        }
      }
    }

    return {messages: [], trace: null, contextId: null};
  }

  /**
   * Renders the active A2UI surfaces and loading spinner.
   *
   * @return The surface container template, or `nothing` when no surfaces exist.
   */
  #maybeRenderData() {
    const clearsSurfaces = this.config.clearSurfacesOnResponse ?? true;
    const surfaces = Array.from(this._processor.model.surfacesMap.entries());
    const text = this.config.loadingText
      ? this.config.loadingText[this._loadingTextIndex]
      : 'Awaiting an answer...';

    if (this._requesting && (clearsSurfaces || surfaces.length === 0)) {
      return html` <div class="pending">
        <div class="spinner"></div>
        <div class="loading-text">${text}</div>
      </div>`;
    }

    if (surfaces.length === 0) {
      return nothing;
    }
    console.debug('Rendering surfaces', surfaces);

    return html`
      ${this._requesting
        ? html`<div class="pending-inline">
            <div class="spinner"></div>
            <span>${text}</span>
          </div>`
        : nothing}
      <section id="surfaces" class=${clearsSurfaces ? '' : 'instant'}>
        ${repeat(
          surfaces,
          ([surfaceId]) => surfaceId,
          ([, surface]) => {
            return html`<a2ui-surface .surface=${surface}></a2ui-surface>`;
          },
        )}
      </section>
    `;
  }

  /**
   * Sends a turn request, updates the inspector trace, prunes superseded surfaces,
   * and feeds the incoming wire messages into the A2UI message processor.
   *
   * @param request User prompt string or client action payload.
   */
  async #sendAndProcessMessage(request: unknown): Promise<A2UIClientTurnResult> {
    const generation = this._sessionGeneration;
    const turnSeq = ++this._turnSequence;
    const result = await this.#sendMessage(request);
    if (generation !== this._sessionGeneration || turnSeq !== this._turnSequence) {
      return result;
    }
    const messages = result.messages as Parameters<typeof this._processor.processMessages>[0];
    console.debug('Received messages', messages);

    this._lastMessages = result.messages;
    if (result.trace !== null) {
      this._trace = result.trace;
      this.#syncHeaderControlsFromTrace(result.trace);
    }

    if (this.config.clearSurfacesOnResponse ?? true) {
      this.#deleteAllSurfaces();
    } else {
      this.#pruneTurnSurfacesBeforeBatch(result.messages);
    }

    try {
      this._processor.processMessages(messages);
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      console.error('Failed to process A2UI messages', err);
      this.showToast(`Failed to render A2UI messages: ${detail}`, 'error');
    }
    return result;
  }

  /**
   * Deletes all surfaces currently stored in the message processor model.
   */
  #deleteAllSurfaces() {
    this.#clearPendingRpcTimers();
    for (const surfaceId of Array.from(this._processor.model.surfacesMap.keys())) {
      this._processor.model.deleteSurface(surfaceId);
    }
  }

  /**
   * Checks whether a surface identifier belongs to a turn-scoped auxiliary card
   * (`-status`, `-footer`, or `-compare`) rather than a primary render surface.
   *
   * @param surfaceId Surface identifier to classify.
   * @return `true` when `surfaceId` uses an auxiliary turn suffix.
   */
  #isTurnAuxiliarySurface(surfaceId: string): boolean {
    return (
      surfaceId.endsWith('-status') ||
      surfaceId.endsWith('-footer') ||
      surfaceId.endsWith('-compare')
    );
  }

  /**
   * Extracts the target `surfaceId` from a surface-scoped A2UI wire message.
   *
   * @param msg Incoming A2UI wire message.
   * @return The target surface identifier, if present.
   */
  #getMessageSurfaceId(msg: unknown): unknown {
    if (typeof msg !== 'object' || msg === null) {
      return undefined;
    }
    const record = msg as {
      createSurface?: {surfaceId?: unknown};
      updateComponents?: {surfaceId?: unknown};
      updateDataModel?: {surfaceId?: unknown};
    };
    return (
      record.createSurface?.surfaceId ??
      record.updateComponents?.surfaceId ??
      record.updateDataModel?.surfaceId
    );
  }

  /**
   * Collects surface identifiers explicitly deleted by `deleteSurface` messages in a batch.
   *
   * @param messages Incoming A2UI wire message batch.
   * @return Set of deleted surface identifiers.
   */
  #collectDeletedSurfaceIds(messages: unknown[]): Set<string> {
    const deleted = new Set<string>();
    for (const msg of messages) {
      const deletedId = (msg as {deleteSurface?: {surfaceId?: unknown}})?.deleteSurface?.surfaceId;
      if (typeof deletedId === 'string') {
        deleted.add(deletedId);
      }
    }
    return deleted;
  }

  /**
   * Checks whether any message in a batch creates a turn-scoped render surface.
   *
   * @param messages Incoming A2UI wire message batch.
   * @return `true` if a `turn-*` render surface (not `-status`, `-footer`, or `-compare`) is created.
   */
  #createsTurnRenderSurface(messages: unknown[]): boolean {
    return messages.some(msg => {
      const id = (msg as {createSurface?: {surfaceId?: unknown}})?.createSurface?.surfaceId;
      return typeof id === 'string' && id.startsWith('turn-') && !this.#isTurnAuxiliarySurface(id);
    });
  }

  /**
   * Determines whether an existing `turn-*` surface should be pruned before applying a batch.
   *
   * @param surfaceId Existing surface identifier.
   * @param createsTurnRender Whether the batch creates a new `turn-*` render surface.
   * @param targetsMain Whether the batch creates or updates `'main'`.
   * @return `true` if the surface should be deleted before processing the batch.
   */
  #shouldPruneTurnSurface(
    surfaceId: string,
    createsTurnRender: boolean,
    targetsMain: boolean,
  ): boolean {
    if (!surfaceId.startsWith('turn-')) {
      return false;
    }
    return createsTurnRender || targetsMain || this.#isTurnAuxiliarySurface(surfaceId);
  }

  /**
   * Prunes previous turn-scoped surfaces, stale `'main'` surfaces when switching
   * to turn-scoped render surfaces, and re-created surfaces before applying a batch.
   *
   * @param messages Incoming A2UI wire message batch.
   */
  #pruneTurnSurfacesBeforeBatch(messages: unknown[]) {
    if (messages.length === 0) return;

    const deletedInBatch = this.#collectDeletedSurfaceIds(messages);
    const createsTurnRender = this.#createsTurnRenderSurface(messages);
    const targetsMain = messages.some(msg => this.#getMessageSurfaceId(msg) === 'main');

    if (createsTurnRender && this._processor.model.surfacesMap.has('main')) {
      this.#clearPendingRpcTimers('main');
      this._processor.model.deleteSurface('main');
    }

    for (const surfaceId of Array.from(this._processor.model.surfacesMap.keys())) {
      if (this.#shouldPruneTurnSurface(surfaceId, createsTurnRender, targetsMain)) {
        this.#clearPendingRpcTimers(surfaceId);
        this._processor.model.deleteSurface(surfaceId);
      }
    }

    for (const msg of messages) {
      const createdId = (msg as {createSurface?: {surfaceId?: unknown}})?.createSurface?.surfaceId;
      if (
        typeof createdId === 'string' &&
        !deletedInBatch.has(createdId) &&
        this._processor.model.surfacesMap.has(createdId)
      ) {
        this.#clearPendingRpcTimers(createdId);
        this._processor.model.deleteSurface(createdId);
      }
    }
  }

  /**
   * Renders the transient toast notification banner when `_toastMessage` is non-empty.
   *
   * @return The toast element template, or `nothing`.
   */
  #renderToast() {
    if (!this._toastMessage) return nothing;

    return html`
      <div class="custom-toast ${this._toastType}">
        <span class="toast-text">${this._toastMessage}</span>
        <button class="toast-close" @click=${() => (this._toastMessage = '')}>
          <span class="material-symbols">close</span>
        </button>
      </div>
    `;
  }

  /**
   * Displays a transient toast notification at the bottom of the viewport.
   *
   * @param msg Notification text to display.
   * @param type Visual style variant (`info` or `error`).
   */
  showToast(msg: string, type = 'info') {
    if (this._toastTimeout) {
      window.clearTimeout(this._toastTimeout);
    }
    this._toastMessage = msg;
    this._toastType = type;
    this._toastTimeout = window.setTimeout(() => {
      this._toastMessage = '';
      this._toastTimeout = undefined;
    }, 4000);
  }
}

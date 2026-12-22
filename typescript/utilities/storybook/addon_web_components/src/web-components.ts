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

import '@a2ui/lit';

import type {LitComponentApi} from '@a2ui/lit';
import {
  type A2uiActionHandler,
  type A2uiCatalogSchema,
  type A2uiStoryRenderContext,
  A2uiStoryRuntime,
  type A2uiSurfaceController,
  type CatalogArgTypesOptions,
  type CatalogSchemaProvider,
  type CatalogStoryHelpers,
  createCatalogStoryHelpers as createCoreCatalogStoryHelpers,
  recordStoryMessages,
  registerStoryMessageBuilder,
  type RenderA2uiSurfaceOptions,
} from '@a2ui/storybook-addon';
import type {Catalog, ComponentApi, SurfaceModel} from '@a2ui/web_core';

interface A2uiSurfaceElement extends HTMLElement {
  surface?: SurfaceModel<LitComponentApi>;
  updateComplete?: Promise<unknown>;
}

/**
 * Custom element hosting an A2UI story runtime, error banner, and `<a2ui-surface>`.
 *
 * @element a2ui-story-host
 */
export class A2uiStoryHostElement extends HTMLElement {
  private readonly runtime = new A2uiStoryRuntime({
    onStateChange: (surface, error) => this.renderState(surface, error),
    isConnected: () => this.isConnected,
  });

  private _catalogs: readonly Catalog<ComponentApi>[] = [];
  private _messages: readonly unknown[] = [];
  private _onAction: A2uiActionHandler<ComponentApi> | undefined;
  private _storyId: string | undefined;
  private _storyArgs: Readonly<Record<string, unknown>> = {};
  private _syncDataToArgs: false | Readonly<Record<string, string>> | undefined;

  private surfaceEl: A2uiSurfaceElement | undefined;
  private errorEl: HTMLDivElement | undefined;
  private syncScheduled = false;
  private syncPromise: Promise<void> | undefined;
  private syncEpoch = 0;

  /** Active A2UI surface controller managing the hosted surface. */
  get controller(): A2uiSurfaceController<ComponentApi> | undefined {
    return this.runtime.controller;
  }

  /** Catalogs passed to the story runtime. */
  get catalogs(): readonly Catalog<ComponentApi>[] {
    return this._catalogs;
  }

  set catalogs(value: readonly Catalog<ComponentApi>[]) {
    this._catalogs = value ?? [];
    this.scheduleSync();
  }

  /** A2UI wire messages to render on the hosted surface. */
  get messages(): readonly unknown[] {
    return this._messages;
  }

  set messages(value: readonly unknown[]) {
    this._messages = value ?? [];
    this.scheduleSync();
  }

  /** Optional action callback invoked when the hosted surface emits an action. */
  get onAction(): A2uiActionHandler<ComponentApi> | undefined {
    return this._onAction;
  }

  set onAction(value: A2uiActionHandler<ComponentApi> | undefined) {
    this._onAction = value;
    this.scheduleSync();
  }

  /** Storybook story ID for two-way DataModel-to-args synchronization. */
  get storyId(): string | undefined {
    return this._storyId;
  }

  set storyId(value: string | undefined) {
    this._storyId = value;
    this.scheduleSync();
  }

  /** Latest Storybook args used to diff two-way DataModel updates. */
  get storyArgs(): Readonly<Record<string, unknown>> {
    return this._storyArgs;
  }

  set storyArgs(value: Readonly<Record<string, unknown>>) {
    this._storyArgs = value ?? {};
    this.scheduleSync();
  }

  /** Two-way DataModel-to-args synchronization override (`false` or pointer map). */
  get syncDataToArgs(): false | Readonly<Record<string, string>> | undefined {
    return this._syncDataToArgs;
  }

  set syncDataToArgs(value: false | Readonly<Record<string, string>> | undefined) {
    this._syncDataToArgs = value;
    this.scheduleSync();
  }

  /**
   * Resolves `true` after any pending property sync and the child `<a2ui-surface>`
   * element's `updateComplete` promise have settled.
   */
  get updateComplete(): Promise<boolean> {
    return this.waitForUpdateComplete();
  }

  connectedCallback(): void {
    this.syncNow();
  }

  disconnectedCallback(): void {
    this.cancelPendingSync();
    this.runtime.dispose();
    this.clearDom();
  }

  private async waitForUpdateComplete(): Promise<boolean> {
    if (this.syncPromise) {
      await this.syncPromise;
    } else {
      await Promise.resolve();
    }
    await this.surfaceEl?.updateComplete;
    return true;
  }

  private scheduleSync(): void {
    if (!this.isConnected || this.syncScheduled) {
      return;
    }
    this.syncScheduled = true;
    const epoch = this.syncEpoch;
    this.syncPromise = Promise.resolve().then(() => {
      if (epoch !== this.syncEpoch) {
        return;
      }
      this.syncScheduled = false;
      this.syncPromise = undefined;
      if (this.isConnected) {
        this.syncNow();
      }
    });
  }

  private cancelPendingSync(): void {
    this.syncEpoch += 1;
    this.syncScheduled = false;
    this.syncPromise = undefined;
  }

  private syncNow(): void {
    this.cancelPendingSync();
    this.runtime.sync({
      catalogs: this._catalogs,
      messages: this._messages,
      onAction: this._onAction,
      storyId: this._storyId,
      storyArgs: this._storyArgs,
      syncDataToArgs: this._syncDataToArgs,
    });
  }

  private clearDom(): void {
    if (this.errorEl) {
      this.errorEl.remove();
      this.errorEl = undefined;
    }
    if (this.surfaceEl) {
      this.surfaceEl.surface = undefined;
      this.surfaceEl.remove();
      this.surfaceEl = undefined;
    }
  }

  private renderState(surface: SurfaceModel<ComponentApi> | undefined, errorMessage: string): void {
    if (errorMessage) {
      if (!this.errorEl) {
        this.errorEl = document.createElement('div');
        this.errorEl.setAttribute('role', 'alert');
        this.errorEl.setAttribute('data-a2ui-story-error', '');
      }
      this.errorEl.textContent = errorMessage;
      if (this.surfaceEl && this.surfaceEl.parentNode === this) {
        if (this.errorEl.parentNode !== this || this.errorEl.nextSibling !== this.surfaceEl) {
          this.insertBefore(this.errorEl, this.surfaceEl);
        }
      } else if (this.errorEl.parentNode !== this) {
        this.appendChild(this.errorEl);
      }
    } else if (this.errorEl) {
      this.errorEl.remove();
      this.errorEl = undefined;
    }

    if (surface) {
      if (!this.surfaceEl) {
        this.surfaceEl = document.createElement('a2ui-surface') as A2uiSurfaceElement;
        this.appendChild(this.surfaceEl);
      }
      this.surfaceEl.surface = surface as SurfaceModel<LitComponentApi>;
    } else if (this.surfaceEl) {
      this.surfaceEl.surface = undefined;
      this.surfaceEl.remove();
      this.surfaceEl = undefined;
    }
  }
}

if (typeof customElements !== 'undefined' && !customElements.get('a2ui-story-host')) {
  customElements.define('a2ui-story-host', A2uiStoryHostElement);
}

/**
 * Creates a Storybook Web Components `render` function that hosts an A2UI
 * surface inside `<a2ui-story-host>` and registers its message builder for
 * Storybook Docs code transformation.
 */
export function renderA2uiSurface<
  TArgs extends Record<string, unknown> = Record<string, unknown>,
  TComponent extends ComponentApi = ComponentApi,
>(
  options: RenderA2uiSurfaceOptions<TArgs, TComponent>,
): (args: TArgs, context: A2uiStoryRenderContext) => A2uiStoryHostElement {
  const hostsByCanvas = new WeakMap<object, A2uiStoryHostElement>();

  const renderFn = (args: TArgs, context: A2uiStoryRenderContext): A2uiStoryHostElement => {
    const catalogs = (options.catalogs ??
      context?.parameters?.a2ui?.catalogs ??
      []) as readonly Catalog<ComponentApi>[];
    const onAction = (options.onAction ?? context?.parameters?.a2ui?.onAction) as
      | A2uiActionHandler<ComponentApi>
      | undefined;

    const messages = options.buildMessages(args, context);
    recordStoryMessages(context?.id, messages);

    const canvas = context?.canvasElement;
    let host: A2uiStoryHostElement | undefined;
    if (typeof canvas === 'object' && canvas !== null) {
      host = hostsByCanvas.get(canvas);
      if (!host) {
        host = document.createElement('a2ui-story-host') as A2uiStoryHostElement;
        hostsByCanvas.set(canvas, host);
      }
    } else {
      host = document.createElement('a2ui-story-host') as A2uiStoryHostElement;
    }

    host.catalogs = catalogs;
    host.messages = messages;
    host.onAction = onAction;
    host.storyId = context?.id;
    host.storyArgs = args;
    host.syncDataToArgs = options.syncDataToArgs;

    return host;
  };

  registerStoryMessageBuilder(renderFn, (storyArgs, sourceContext) =>
    options.buildMessages(storyArgs as TArgs, sourceContext),
  );

  return renderFn;
}

/** Options configuring {@link createCatalogStoryHelpers} for Web Components stories. */
export interface WebComponentCatalogStoryHelpersOptions {
  /** Optional `@a2ui/web_core` `Catalog` instance providing both `id` and `toJson()`. */
  catalog?: CatalogSchemaProvider;
  /** Optional raw A2UI v1.0 `catalog.json` schema. Derived from `catalog.toJson()` when omitted. */
  catalogSchema?: A2uiCatalogSchema;
  /** Optional catalog ID override (defaults to `catalog?.id ?? resolvedSchema.catalogId`). */
  catalogId?: string;
  /** Default `argTypesFromCatalog` options merged into every `argTypes()` / `componentMeta()` call. */
  defaultArgTypesOptions?: CatalogArgTypesOptions;
}

/**
 * Creates schema-driven Storybook story helpers bound to a catalog and pre-wired
 * with {@link renderA2uiSurface} for Web Components stories.
 */
export function createCatalogStoryHelpers(
  options: WebComponentCatalogStoryHelpersOptions,
): CatalogStoryHelpers<A2uiStoryHostElement> {
  return createCoreCatalogStoryHelpers({
    ...options,
    renderSurface: renderA2uiSurface,
  });
}

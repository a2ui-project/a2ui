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

import type {Catalog, ComponentApi, SurfaceModel} from '@a2ui/web_core';
import {action} from 'storybook/actions';
import {addons} from 'storybook/preview-api';

import {UPDATE_STORY_ARGS} from '../storybook-internals-events.js';
import type {A2uiPreviewParameters} from '../viewports.js';
import {computeBoundArgUpdates, extractRootPathBindings} from './data-binding-sync.js';
import {
  type A2uiActionHandler,
  type A2uiStorybookChannel,
  A2uiSurfaceController,
} from './surface-controller.js';

/** Story context subset consumed by framework surface renderers. */
export interface A2uiStoryRenderContext {
  id?: string;
  args?: Record<string, unknown>;
  globals?: Record<string, unknown>;
  canvasElement?: unknown;
  parameters?: {
    a2ui?: A2uiPreviewParameters;
  };
}

/** Options configuring a framework surface renderer (e.g. `renderA2uiSurface`). */
export interface RenderA2uiSurfaceOptions<
  TArgs extends Record<string, unknown> = Record<string, unknown>,
  TComponent extends ComponentApi = ComponentApi,
> {
  /** Builds the A2UI v1.0 wire message array from Storybook args. */
  buildMessages: (args: TArgs, context: A2uiStoryRenderContext) => readonly unknown[];
  /** Optional story-specific catalogs overriding `parameters.a2ui.catalogs`. */
  catalogs?: readonly Catalog<TComponent>[];
  /** Optional story-specific action callback invoked after forwarding to Storybook Actions. */
  onAction?: A2uiActionHandler<TComponent>;
  /**
   * Controls two-way synchronization from A2UI DataModel changes back to
   * Storybook Controls & Docs JSON. By default, bindings are inferred
   * automatically from `{"@path": "/..."}` properties on the root component.
   * Pass `false` to disable, or an explicit `{argName: '/json/pointer'}` map.
   */
  syncDataToArgs?: false | Readonly<Record<string, string>>;
}

/** Host callbacks supplied to {@link A2uiStoryRuntime}. */
export interface A2uiStoryRuntimeCallbacks {
  /** Invoked whenever the active surface or error message changes. */
  onStateChange: (surface: SurfaceModel<ComponentApi> | undefined, errorMessage: string) => void;
  /** Optional liveness guard checked before flushing queued `UPDATE_STORY_ARGS`. */
  isConnected?: () => boolean;
}

/** Per-render synchronization payload passed to {@link A2uiStoryRuntime.sync}. */
export interface A2uiStoryRuntimeSyncOptions {
  catalogs: readonly Catalog<ComponentApi>[];
  messages: readonly unknown[];
  onAction?: A2uiActionHandler<ComponentApi>;
  storyId?: string;
  storyArgs?: Readonly<Record<string, unknown>>;
  syncDataToArgs?: false | Readonly<Record<string, string>>;
}

function getPreviewChannel(): A2uiStorybookChannel | undefined {
  try {
    return addons.getChannel();
  } catch {
    return undefined;
  }
}

function sameCatalogs(
  a: readonly Catalog<ComponentApi>[],
  b: readonly Catalog<ComponentApi>[],
): boolean {
  return a.length === b.length && a.every((cat, idx) => cat === b[idx]);
}

/**
 * Framework-agnostic story runtime managing an {@link A2uiSurfaceController},
 * Storybook action forwarding, and microtask-coalesced two-way DataModel sync.
 */
export class A2uiStoryRuntime {
  private readonly callbacks: A2uiStoryRuntimeCallbacks;
  private readonly emitAction = action('a2ui:action');

  private surfaceController: A2uiSurfaceController<ComponentApi> | undefined;
  private currentSurface: SurfaceModel<ComponentApi> | undefined;
  private currentErrorMessage = '';

  private activeCatalogs: readonly Catalog<ComponentApi>[] = [];
  private activeOnAction: A2uiActionHandler<ComponentApi> | undefined;
  private activeStoryId: string | undefined;

  private messages: readonly unknown[] = [];
  private lastSyncedMessages: readonly unknown[] | undefined;
  private storyArgs: Readonly<Record<string, unknown>> = {};
  private syncDataToArgs: false | Readonly<Record<string, string>> | undefined;

  private pendingArgUpdates: Record<string, unknown> | undefined;
  private flushScheduled = false;
  private flushEpoch = 0;

  constructor(callbacks: A2uiStoryRuntimeCallbacks) {
    this.callbacks = callbacks;
  }

  /** Active runtime controller managing the hosted A2UI surface. */
  get controller(): A2uiSurfaceController<ComponentApi> | undefined {
    return this.surfaceController;
  }

  /** Latest active A2UI surface model, if created. */
  get surface(): SurfaceModel<ComponentApi> | undefined {
    return this.currentSurface;
  }

  /** Latest error message reported by the controller, or an empty string. */
  get errorMessage(): string {
    return this.currentErrorMessage;
  }

  /**
   * Synchronizes the runtime with the latest story inputs, recreating the
   * underlying controller only when catalogs, action handler, or story ID change.
   */
  sync(options: A2uiStoryRuntimeSyncOptions): void {
    this.messages = options.messages;
    this.storyArgs = options.storyArgs ?? {};
    this.syncDataToArgs = options.syncDataToArgs;

    const catalogsChanged = !sameCatalogs(options.catalogs, this.activeCatalogs);
    const actionChanged = options.onAction !== this.activeOnAction;
    const storyChanged = options.storyId !== this.activeStoryId;

    if (!this.surfaceController || catalogsChanged || actionChanged || storyChanged) {
      this.cancelPendingFlush();
      this.disposeController();
      this.ensureController(options.catalogs, options.onAction, options.storyId);
      return;
    }

    if (options.messages !== this.lastSyncedMessages) {
      this.lastSyncedMessages = options.messages;
      this.surfaceController.syncMessages(options.messages);
    }
  }

  /** Disposes the active controller and cancels any pending arg sync flush. */
  dispose(): void {
    this.cancelPendingFlush();
    this.disposeController();
    this.messages = [];
    this.lastSyncedMessages = undefined;
    this.storyArgs = {};
    this.syncDataToArgs = undefined;
    this.updateState(undefined, '');
  }

  private cancelPendingFlush(): void {
    this.flushEpoch += 1;
    this.pendingArgUpdates = undefined;
    this.flushScheduled = false;
  }

  private updateState(surface: SurfaceModel<ComponentApi> | undefined, errorMessage: string): void {
    if (this.currentSurface === surface && this.currentErrorMessage === errorMessage) {
      return;
    }
    this.currentSurface = surface;
    this.currentErrorMessage = errorMessage;
    this.callbacks.onStateChange(surface, errorMessage);
  }

  private resolvePathBindings(): ReadonlyMap<string, string> {
    if (this.syncDataToArgs === false) {
      return new Map();
    }
    const bindings = extractRootPathBindings(this.messages);
    if (this.syncDataToArgs) {
      for (const [argKey, pointer] of Object.entries(this.syncDataToArgs)) {
        bindings.set(argKey, pointer);
      }
    }
    return bindings;
  }

  private handleLiveDataModelChange(data: unknown): void {
    if (!this.activeStoryId || this.syncDataToArgs === false) {
      return;
    }
    const bindings = this.resolvePathBindings();
    if (bindings.size === 0) {
      return;
    }
    const explicitArgKeys =
      this.syncDataToArgs && typeof this.syncDataToArgs === 'object'
        ? new Set(Object.keys(this.syncDataToArgs))
        : undefined;
    const updates = computeBoundArgUpdates(bindings, data, this.storyArgs, explicitArgKeys);
    if (!updates) {
      return;
    }

    // Update local storyArgs immediately so back-to-back mutations coalesce cleanly.
    this.storyArgs = {...this.storyArgs, ...updates};
    this.pendingArgUpdates = {...this.pendingArgUpdates, ...updates};

    if (!this.flushScheduled) {
      this.flushScheduled = true;
      const targetStoryId = this.activeStoryId;
      const epoch = this.flushEpoch;
      queueMicrotask(() => {
        if (epoch !== this.flushEpoch) {
          return;
        }
        this.flushScheduled = false;
        const batch = this.pendingArgUpdates;
        this.pendingArgUpdates = undefined;
        if (!batch || !targetStoryId || this.activeStoryId !== targetStoryId) {
          return;
        }
        if (this.callbacks.isConnected && !this.callbacks.isConnected()) {
          return;
        }
        getPreviewChannel()?.emit(UPDATE_STORY_ARGS, {
          storyId: targetStoryId,
          updatedArgs: batch,
        });
      });
    }
  }

  private ensureController(
    catalogs: readonly Catalog<ComponentApi>[],
    onAction: A2uiActionHandler<ComponentApi> | undefined,
    storyId: string | undefined,
  ): void {
    if (catalogs.length === 0) {
      this.updateState(undefined, '');
      return;
    }
    this.activeCatalogs = [...catalogs];
    this.activeOnAction = onAction;
    this.activeStoryId = storyId;
    this.surfaceController = new A2uiSurfaceController<ComponentApi>({
      catalogs: this.activeCatalogs,
      channel: getPreviewChannel(),
      onAction: this.activeOnAction,
      onActionEvent: payload => {
        this.emitAction(payload);
      },
      onStateChange: (surface, state) => {
        this.updateState(surface, state.error);
      },
      onDataModelChange: data => {
        this.handleLiveDataModelChange(data);
      },
    });
    if (this.messages.length > 0) {
      this.lastSyncedMessages = this.messages;
      this.surfaceController.loadMessages(this.messages);
    } else {
      this.lastSyncedMessages = undefined;
      this.updateState(undefined, '');
    }
  }

  private disposeController(): void {
    this.surfaceController?.dispose();
    this.surfaceController = undefined;
    this.activeCatalogs = [];
    this.activeOnAction = undefined;
    this.activeStoryId = undefined;
  }
}

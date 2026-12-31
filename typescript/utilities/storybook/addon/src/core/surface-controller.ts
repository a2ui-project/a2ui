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

import {
  type ActionPayload,
  type Catalog,
  type ComponentApi,
  effect,
  getValue,
  MessageProcessor,
  type ProcessableMessage,
  type Subscription,
  type SurfaceModel,
} from '@a2ui/web_core';

import {CHANNEL_EVENTS} from '../constants.js';
import {classifyMessageUpdate, jsonEqual} from './data-binding-sync.js';

/** Channel subset needed to synchronize inspector state with Storybook. */
export interface A2uiStorybookChannel {
  emit(eventName: string, ...args: unknown[]): void;
  on(eventName: string, listener: (...args: unknown[]) => void): void;
  off(eventName: string, listener: (...args: unknown[]) => void): void;
}

/** Single entry recorded in the inspector's action/error log. */
export interface A2uiActionLogEntry {
  id: number;
  timestamp: string;
  kind: 'action' | 'error';
  name: string;
  sourceComponentId?: string;
  payload: unknown;
}

/** Read-only metadata summarizing an active catalog for the Inspector panel. */
export interface A2uiCatalogSummary {
  id: string;
  title?: string;
  protocolVersion: string;
  componentCount: number;
  functions: string[];
}

/** Context passed to story- or preview-level action handlers. */
export interface A2uiActionContext<T extends ComponentApi = ComponentApi> {
  processor: MessageProcessor<T>;
  surface: SurfaceModel<T>;
  controller: A2uiSurfaceController<T>;
}

/** Callback invoked whenever an A2UI surface dispatches an action. */
export type A2uiActionHandler<T extends ComponentApi = ComponentApi> = (
  payload: ActionPayload,
  context: A2uiActionContext<T>,
) => void | Promise<void>;

/** Snapshot synchronized between preview surfaces and the A2UI Inspector panel. */
export interface A2uiInspectorState {
  wireJson: string;
  dataModelJson: string;
  error: string;
  catalogIds: string[];
  catalogs: A2uiCatalogSummary[];
  appliedCount: number;
  totalCount: number;
  actions: A2uiActionLogEntry[];
}

/** Listener notified when controller state changes. */
export type A2uiStateListener<T extends ComponentApi = ComponentApi> = (
  surface: SurfaceModel<T> | undefined,
  state: A2uiInspectorState,
) => void;

/** Configuration options for {@link A2uiSurfaceController}. */
export interface A2uiSurfaceControllerOptions<T extends ComponentApi = ComponentApi> {
  catalogs: readonly Catalog<T>[];
  channel?: A2uiStorybookChannel;
  onAction?: A2uiActionHandler<T>;
  onActionEvent?: (payload: ActionPayload) => void;
  onStateChange?: A2uiStateListener<T>;
  /**
   * Invoked when the live surface DataModel changes due to user interaction or
   * runtime actions (suppressed during initial story load and programmatic sync).
   */
  onDataModelChange?: (data: unknown) => void;
}

let globalNextActionId = 1;

function formatTimestamp(): string {
  const now = new Date();
  const pad2 = (n: number): string => String(n).padStart(2, '0');
  const pad3 = (n: number): string => String(n).padStart(3, '0');
  return `${pad2(now.getHours())}:${pad2(now.getMinutes())}:${pad2(now.getSeconds())}.${pad3(now.getMilliseconds())}`;
}

/**
 * Framework-agnostic runtime controller bridging `@a2ui/web_core`'s
 * `MessageProcessor` with Storybook renderer hosts and the A2UI Inspector.
 */
export class A2uiSurfaceController<T extends ComponentApi = ComponentApi> {
  private readonly catalogs: readonly Catalog<T>[];
  private readonly catalogIds: string[];
  private readonly catalogSummaries: A2uiCatalogSummary[];
  private readonly channel: A2uiStorybookChannel | undefined;
  private readonly onAction: A2uiActionHandler<T> | undefined;
  private readonly onActionEvent: ((payload: ActionPayload) => void) | undefined;
  private readonly onStateChange: A2uiStateListener<T> | undefined;
  private readonly onDataModelChange: ((data: unknown) => void) | undefined;
  private readonly channelBindings: ReadonlyArray<readonly [string, (...args: unknown[]) => void]>;

  private processor: MessageProcessor<T> | undefined;
  private activeSurface: SurfaceModel<T> | undefined;
  private processorSubs: Subscription[] = [];
  private surfaceSubs: Subscription[] = [];
  private stopDataEffect: (() => void) | undefined;

  private originalMessages: unknown[] = [];
  private activeMessages: unknown[] = [];
  private appliedCount = 0;
  private wireJson = '[]';
  private dataModelJson = '{}';
  private error = '';
  private actions: A2uiActionLogEntry[] = [];
  private suppressDataSync = false;
  private suppressPublish = false;
  private disposed = false;

  constructor(options: A2uiSurfaceControllerOptions<T>) {
    this.catalogs = options.catalogs;
    this.catalogIds = options.catalogs.map(c => c.id);
    this.catalogSummaries = options.catalogs.map(c => ({
      id: c.id,
      ...(c.title ? {title: c.title} : {}),
      protocolVersion: String(c.protocolVersion),
      componentCount: c.components.size,
      functions: [...c.functions.keys()].sort(),
    }));
    this.channel = options.channel;
    this.onAction = options.onAction;
    this.onActionEvent = options.onActionEvent;
    this.onStateChange = options.onStateChange;
    this.onDataModelChange = options.onDataModelChange;

    this.channelBindings = [
      [CHANNEL_EVENTS.REQUEST_STATE, () => this.publishState()],
      [
        CHANNEL_EVENTS.APPLY_JSON,
        rawJson => {
          if (typeof rawJson === 'string') {
            this.applyWireJson(rawJson);
          }
        },
      ],
      [CHANNEL_EVENTS.RESET, () => this.reset()],
      [CHANNEL_EVENTS.STEP_RESET, () => this.stepReset()],
      [CHANNEL_EVENTS.STEP_NEXT, () => this.stepNext()],
      [CHANNEL_EVENTS.APPLY_ALL, () => this.applyAll()],
      [
        CHANNEL_EVENTS.SET_DATA_MODEL,
        rawJson => {
          if (typeof rawJson === 'string') {
            this.setDataModelJson(rawJson);
          }
        },
      ],
      [CHANNEL_EVENTS.CLEAR_ACTIONS, () => this.clearActions()],
    ];

    if (this.channel) {
      for (const [eventName, handler] of this.channelBindings) {
        this.channel.on(eventName, handler);
      }
    }
  }

  /** Currently active A2UI surface, if created. */
  get surface(): SurfaceModel<T> | undefined {
    return this.activeSurface;
  }

  /** Underlying `MessageProcessor`, if initialized. */
  get messageProcessor(): MessageProcessor<T> | undefined {
    return this.processor;
  }

  /** Current serialized inspector state snapshot. */
  get state(): A2uiInspectorState {
    return {
      wireJson: this.wireJson,
      dataModelJson: this.dataModelJson,
      error: this.error,
      catalogIds: this.catalogIds,
      catalogs: this.catalogSummaries,
      appliedCount: this.appliedCount,
      totalCount: this.activeMessages.length,
      actions: this.actions,
    };
  }

  /** Loads a fresh sequence of A2UI wire messages and replays them onto a new processor. */
  loadMessages(messages: readonly unknown[], applyCount?: number): void {
    if (this.disposed) {
      return;
    }
    this.originalMessages = structuredClone([...messages]);
    this.loadSequence(this.originalMessages, applyCount);
  }

  /**
   * Reconciles incoming story messages with the active surface without tearing
   * down DOM focus/state when only DataModel values changed (or already match
   * the live DataModel after a 2-way Controls sync).
   */
  syncMessages(messages: readonly unknown[]): void {
    if (this.disposed) {
      return;
    }
    // Preserve active stepping state and manual Wire JSON edits across unrelated
    // Storybook re-renders (e.g., toolbar theme/preset changes) when the story's
    // own message payload has not changed.
    if (this.processor && jsonEqual(messages, this.originalMessages)) {
      return;
    }

    if (
      !this.processor ||
      !this.activeSurface ||
      this.error !== '' ||
      this.appliedCount !== this.activeMessages.length
    ) {
      this.loadMessages(messages);
      return;
    }

    const liveData = getValue(this.activeSurface.dataModel.getSignal('/'));
    const plan = classifyMessageUpdate(this.activeMessages, messages, liveData);

    if (plan.kind === 'full-reload') {
      this.loadMessages(messages);
      return;
    }

    const cloned = structuredClone([...messages]);
    this.originalMessages = cloned;
    this.activeMessages = structuredClone(cloned);
    this.wireJson = JSON.stringify(this.activeMessages, null, 2);
    this.appliedCount = this.activeMessages.length;

    if (plan.kind === 'data-model-only') {
      const processor = this.processor;
      this.runSuppressed(() => {
        processor.processMessages(
          structuredClone([...plan.dataModelMessages]) as ProcessableMessage[],
        );
      });
    }

    this.publishState();
  }

  /** Parses and replays edited wire JSON from the inspector. */
  applyWireJson(rawJson: string): void {
    if (this.disposed) {
      return;
    }
    this.wireJson = rawJson;
    try {
      const parsed: unknown = JSON.parse(rawJson);
      if (!Array.isArray(parsed)) {
        throw new Error('Wire payload must be a JSON array of A2UI messages.');
      }
      this.loadSequence(parsed);
    } catch (err) {
      this.error = err instanceof Error ? err.message : String(err);
      this.publishState();
    }
  }

  /** Resets the current message sequence to 0 applied messages for incremental stepping. */
  stepReset(): void {
    if (this.disposed) {
      return;
    }
    this.actions = [];
    this.loadSequence(this.activeMessages, 0);
  }

  /** Applies the next unapplied message in the active sequence. */
  stepNext(): void {
    if (this.disposed || !this.processor || this.appliedCount >= this.activeMessages.length) {
      return;
    }
    const processor = this.processor;
    this.runSuppressed(() => {
      this.error = '';
      this.applyMessagesStepwise(processor, this.appliedCount + 1);
    });
    this.publishState();
  }

  /** Applies all remaining messages in the active sequence. */
  applyAll(): void {
    if (this.disposed || !this.processor || this.appliedCount >= this.activeMessages.length) {
      return;
    }
    const processor = this.processor;
    this.runSuppressed(() => {
      this.error = '';
      this.applyMessagesStepwise(processor, this.activeMessages.length);
    });
    this.publishState();
  }

  /** Replaces the active surface's root data model from JSON text. */
  setDataModelJson(rawJson: string): void {
    if (this.disposed || !this.activeSurface) {
      return;
    }
    try {
      const parsed: unknown = JSON.parse(rawJson);
      this.error = '';
      this.suppressPublish = true;
      try {
        this.activeSurface.dataModel.set('/', parsed);
      } finally {
        this.suppressPublish = false;
      }
    } catch (err) {
      this.error = err instanceof Error ? err.message : String(err);
    }
    this.publishState();
  }

  /** Clears recorded action and error entries. */
  clearActions(): void {
    if (this.disposed) {
      return;
    }
    this.actions = [];
    this.publishState();
  }

  /** Replays the story's original args-generated wire messages. */
  reset(): void {
    if (this.disposed) {
      return;
    }
    this.actions = [];
    this.loadSequence(this.originalMessages);
  }

  /** Disposes subscriptions, reactive effects, channel listeners, and processor state. */
  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    if (this.channel) {
      for (const [eventName, handler] of this.channelBindings) {
        this.channel.off(eventName, handler);
      }
    }
    this.disposeProcessor();
  }

  private applyMessagesStepwise(processor: MessageProcessor<T>, targetCount: number): void {
    while (this.appliedCount < targetCount) {
      const nextMessage = this.activeMessages[this.appliedCount];
      processor.processMessages([structuredClone(nextMessage)] as ProcessableMessage[]);
      this.appliedCount += 1;
    }
  }

  private runSuppressed(fn: () => void): void {
    this.suppressDataSync = true;
    this.suppressPublish = true;
    try {
      fn();
    } catch (err) {
      this.error = err instanceof Error ? err.message : String(err);
    } finally {
      this.suppressDataSync = false;
      this.suppressPublish = false;
    }
  }

  private loadSequence(messages: readonly unknown[], applyCount?: number): void {
    if (this.disposed) {
      return;
    }
    this.disposeProcessor();
    this.activeMessages = structuredClone([...messages]);
    this.wireJson = JSON.stringify(this.activeMessages, null, 2);
    this.appliedCount = 0;
    this.error = '';

    const processor = new MessageProcessor<T>([...this.catalogs]);
    this.processor = processor;

    this.processorSubs.push(
      processor.onSurfaceCreated(surface => {
        this.clearActiveSurface();
        this.activeSurface = surface;
        this.surfaceSubs.push(
          surface.onAction.subscribe((payload: ActionPayload) => {
            this.recordLog({
              kind: 'action',
              name: payload.name,
              sourceComponentId: payload.sourceComponentId,
              payload: payload.context,
            });
            this.onActionEvent?.(payload);
            if (this.onAction) {
              Promise.resolve()
                .then(() => {
                  if (
                    this.disposed ||
                    this.processor !== processor ||
                    this.activeSurface !== surface
                  ) {
                    return;
                  }
                  return this.onAction?.(payload, {processor, surface, controller: this});
                })
                .catch(err => {
                  if (
                    this.disposed ||
                    this.processor !== processor ||
                    this.activeSurface !== surface
                  ) {
                    return;
                  }
                  const message = err instanceof Error ? err.message : String(err);
                  this.error = message;
                  this.recordLog({
                    kind: 'error',
                    name: payload.name,
                    sourceComponentId: payload.sourceComponentId,
                    payload: {message},
                  });
                });
            }
          }),
          surface.onError.subscribe(err => {
            const message = err.message ?? String(err.code);
            this.error = message;
            this.recordLog({
              kind: 'error',
              name: String(err.code),
              payload: err,
            });
          }),
        );
        this.stopDataEffect = effect(() => {
          const data = getValue(surface.dataModel.getSignal('/'));
          this.dataModelJson = JSON.stringify(data ?? {}, null, 2);
          this.publishState();
          if (!this.suppressDataSync) {
            this.onDataModelChange?.(data);
          }
        });
      }),
      processor.onSurfaceDeleted(surfaceId => {
        if (this.activeSurface?.id === surfaceId) {
          this.clearActiveSurface();
          this.publishState();
        }
      }),
    );

    const targetCount =
      applyCount === undefined
        ? this.activeMessages.length
        : Math.max(0, Math.min(applyCount, this.activeMessages.length));

    if (targetCount > 0) {
      this.runSuppressed(() => {
        this.applyMessagesStepwise(processor, targetCount);
      });
    }

    this.publishState();
  }

  private recordLog(entry: Omit<A2uiActionLogEntry, 'id' | 'timestamp'>): void {
    const fullEntry: A2uiActionLogEntry = {
      id: globalNextActionId++,
      timestamp: formatTimestamp(),
      ...entry,
    };
    this.actions = [fullEntry, ...this.actions].slice(0, 50);
    if (!this.disposed) {
      this.channel?.emit(CHANNEL_EVENTS.ACTION, fullEntry);
    }
    this.publishState();
  }

  private clearActiveSurface(): void {
    this.stopDataEffect?.();
    this.stopDataEffect = undefined;
    for (const sub of this.surfaceSubs) {
      sub.unsubscribe();
    }
    this.surfaceSubs = [];
    this.activeSurface = undefined;
    this.dataModelJson = '{}';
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

  private publishState(): void {
    if (this.disposed || this.suppressPublish) {
      return;
    }
    const snapshot = this.state;
    this.onStateChange?.(this.activeSurface, snapshot);
    this.channel?.emit(CHANNEL_EVENTS.STATE, snapshot);
  }
}

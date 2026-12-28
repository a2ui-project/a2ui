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

import {
  A2uiValidationError,
  MessageProcessor,
  type ActionPayload,
  type AgentToRendererMessage,
  type Catalog,
  type SurfaceModel,
} from '@a2ui/web_core/v1_0';
import type {ValidationConfig} from '@a2ui/web_core/validation';
import type {LitComponentApi} from '@a2ui/lit';
import type {SharedDataModel} from './model_context.js';

const ALLOWED_MESSAGE_KINDS = [
  'createSurface',
  'updateComponents',
  'updateDataModel',
  'deleteSurface',
] as const;

const ALLOWED_MESSAGE_KIND_SET: ReadonlySet<string> = new Set(ALLOWED_MESSAGE_KINDS);

/**
 * The validation rules for messages from a tool result.
 *
 * Components and functions must exist in their catalog and match its schema. The references
 * between components are checked once a whole batch is applied (see `assertComplete`), so a
 * batch may send a parent before its children. Only the four surface messages are allowed: the
 * app has no channel to answer `callRendererFunction`.
 */
const MESSAGE_VALIDATION: ValidationConfig = {
  allowUnknownElements: false,
  allowDanglingReferences: true,
  allowOrphanComponents: true,
  allowMissingRoot: true,
  allowedMessages: [...ALLOWED_MESSAGE_KINDS],
};

interface SurfaceSnapshot {
  /** `createSurface` payload without `components` or `dataModel` (stored below or read live). */
  readonly create: Record<string, unknown>;
  /** Latest raw component definition per component ID. */
  readonly components: Map<string, Record<string, unknown>>;
}

/**
 * The A2UI state of one tool result: a `MessageProcessor` and a compacted snapshot of the live
 * surfaces and components applied to it.
 *
 * Batches apply atomically. Each batch is validated on a scratch processor initialized from the
 * live surface snapshots and the live surface data models; only when that succeeds and leaves every
 * surface complete is it applied to the processor the surfaces render from. An invalid batch
 * therefore never shows partially.
 */
export class SurfaceSession {
  readonly processor: MessageProcessor<LitComponentApi>;
  /** Live structural state keyed by surface ID; keeps scratch replay bounded to active state. */
  private readonly liveSurfaces = new Map<string, SurfaceSnapshot>();
  private readonly sharedSurfaceIds = new Set<string>();
  /** True while `apply` runs messages whose data model changes the user did not cause. */
  private applyingServerChange = false;
  private deletedSharedSurface = false;

  /**
   * @param catalogs The catalogs used to validate and render surfaces.
   * @param onAction Called when a surface dispatches a user action.
   * @param onUserDataChange Called when the user changes the data model of a surface created
   *     with `sendDataModel: true`: directly, through the components, or through messages
   *     applied with `userCaused: true`.
   */
  constructor(
    private readonly catalogs: Catalog<LitComponentApi>[],
    onAction: (action: ActionPayload) => void,
    onUserDataChange: () => void = () => {},
  ) {
    this.processor = this.createProcessor(onAction);
    this.processor.onSurfaceCreated(surface => {
      if (!surface.sendDataModel) return;
      this.sharedSurfaceIds.add(surface.id);
      // Messages change the data model synchronously inside `apply`, so any other change comes
      // from the components, on the user's input. The surface's disposal ends the subscription.
      surface.dataModel.subscribe('/', () => {
        if (!this.applyingServerChange) onUserDataChange();
      });
    });
    this.processor.onSurfaceDeleted(id => {
      if (this.sharedSurfaceIds.delete(id)) {
        this.deletedSharedSurface = true;
      }
    });
  }

  /** The surfaces to render, in creation order. */
  get surfaces(): SurfaceModel<LitComponentApi>[] {
    return Array.from(this.processor.getSurfaces().values());
  }

  /** The data models of the surfaces created with `sendDataModel: true`, in creation order. */
  get sharedDataModels(): SharedDataModel[] {
    return this.surfaces
      .filter(surface => surface.sendDataModel)
      .map(surface => ({surfaceId: surface.id, dataModel: surface.dataModel.get('/')}));
  }

  /**
   * Applies `messages` if the whole batch is valid. When `userCaused` is true (as with the result
   * of an action the user triggered), resulting data model changes call `onUserDataChange`, like
   * the user's own edits.
   *
   * @return Whether the batch deleted any surface created with `sendDataModel: true`.
   * @throws The processing or validation error of the first invalid message. The session is left
   *     unchanged.
   */
  apply(
    messages: AgentToRendererMessage[],
    {userCaused = false} = {},
  ): {deletedSharedSurface: boolean} {
    assertAllowedEnvelopes(messages);
    const scratch = this.createProcessor();
    try {
      const replay = buildReplayMessages(this.liveSurfaces);
      if (replay.length > 0) {
        scratch.processMessages(replay);
      }
      // Copy live data models so validation reflects prior updates and direct user edits.
      for (const surface of this.processor.getSurfaces().values()) {
        scratch.getSurface(surface.id)?.dataModel.set('/', surface.dataModel.get('/'));
      }
      scratch.processMessages(structuredClone(messages));
      assertComplete(scratch);
    } finally {
      scratch.dispose();
    }
    this.applyingServerChange = !userCaused;
    this.deletedSharedSurface = false;
    try {
      this.processor.processMessages(structuredClone(messages));
    } finally {
      this.applyingServerChange = false;
    }
    recordStructuralState(this.liveSurfaces, messages);
    return {deletedSharedSurface: this.deletedSharedSurface};
  }

  dispose(): void {
    this.liveSurfaces.clear();
    this.processor.dispose();
  }

  private createProcessor(
    onAction?: (action: ActionPayload) => void,
  ): MessageProcessor<LitComponentApi> {
    return new MessageProcessor<LitComponentApi>(this.catalogs, onAction, {
      version: '1.0',
      validationConfig: MESSAGE_VALIDATION,
    });
  }
}

function buildReplayMessages(
  liveSurfaces: ReadonlyMap<string, SurfaceSnapshot>,
): AgentToRendererMessage[] {
  const replay: AgentToRendererMessage[] = [];
  for (const [surfaceId, snapshot] of liveSurfaces) {
    replay.push({
      version: '1.0',
      createSurface: structuredClone(snapshot.create),
    } as AgentToRendererMessage);
    if (snapshot.components.size > 0) {
      replay.push({
        version: '1.0',
        updateComponents: {
          surfaceId,
          components: Array.from(snapshot.components.values(), component =>
            structuredClone(component),
          ),
        },
      } as AgentToRendererMessage);
    }
  }
  return replay;
}

function recordStructuralState(
  liveSurfaces: Map<string, SurfaceSnapshot>,
  messages: readonly AgentToRendererMessage[],
): void {
  for (const message of messages) {
    if ('createSurface' in message) {
      const {components, dataModel: _dataModel, ...create} = message.createSurface;
      const snapshot: SurfaceSnapshot = {
        create: structuredClone(create) as Record<string, unknown>,
        components: new Map(),
      };
      if (Array.isArray(components)) {
        for (const component of components) {
          const record = component as Record<string, unknown>;
          snapshot.components.set(record['id'] as string, structuredClone(record));
        }
      }
      liveSurfaces.set(message.createSurface.surfaceId, snapshot);
    } else if ('updateComponents' in message) {
      const snapshot = liveSurfaces.get(message.updateComponents.surfaceId);
      if (!snapshot) continue;
      for (const component of message.updateComponents.components) {
        const record = component as Record<string, unknown>;
        snapshot.components.set(record['id'] as string, structuredClone(record));
      }
    } else if ('deleteSurface' in message) {
      liveSurfaces.delete(message.deleteSurface.surfaceId);
    }
  }
}

/**
 * Checks that every item is a v1.0 surface message envelope with only `version` and a single key
 * from {@link ALLOWED_MESSAGE_KINDS}.
 *
 * `MessageProcessor` dispatches `callRendererFunction` before checking `allowedMessages`, and
 * accepts nested `{messages}` wrappers and internal `{type}` operations, so envelopes must be
 * validated before calling `processMessages`.
 *
 * @throws {A2uiValidationError} For the first disallowed or malformed message envelope.
 */
function assertAllowedEnvelopes(messages: readonly unknown[]): void {
  for (let i = 0; i < messages.length; i++) {
    const message = messages[i];
    if (Array.isArray(message) || typeof message !== 'object' || message === null) {
      throw new A2uiValidationError(`Message ${i} must be an object.`);
    }
    const record = message as Record<string, unknown>;
    const keys = Object.keys(record);
    if (!keys.includes('version') || record['version'] !== '1.0') {
      throw new A2uiValidationError(`Message ${i} must have "version": "1.0".`);
    }
    const rest = keys.filter(key => key !== 'version');
    if (rest.length !== 1 || !ALLOWED_MESSAGE_KIND_SET.has(rest[0])) {
      const allowed = ALLOWED_MESSAGE_KINDS.map(kind => `"${kind}"`).join(', ');
      const found = rest.length === 0 ? 'no message kind' : rest.map(key => `"${key}"`).join(', ');
      throw new A2uiValidationError(
        `Message ${i} has ${found}; the app accepts only a single key from ${allowed}.`,
      );
    }
  }
}

/**
 * Checks that every surface with components has its root and no reference to a missing component.
 *
 * @throws {A2uiIntegrityError} For the first incomplete surface.
 */
function assertComplete(processor: MessageProcessor<LitComponentApi>): void {
  for (const surface of processor.getSurfaces().values()) {
    surface.componentsModel.validateTopology({
      rootId: surface.rootId,
      allowOrphanComponents: true,
    });
  }
}

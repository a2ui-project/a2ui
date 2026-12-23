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

import {Catalog, type ComponentApi, type SurfaceModel} from '@a2ui/web_core';
import {addons} from 'storybook/preview-api';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {UPDATE_STORY_ARGS} from '../storybook-internals-events.js';
import {A2uiStoryRuntime} from './story-runtime.js';

function createToggleCatalog(): Catalog<ComponentApi> {
  const schemaCatalog = Catalog.fromJson({
    catalogId: 'https://example.test/runtime-catalog.json',
    protocolVersion: '1.0',
    components: {
      Toggle: {
        type: 'object',
        properties: {
          component: {const: 'Toggle'},
          checked: {$ref: 'common_types.json#/$defs/DynamicBoolean'},
          indeterminate: {$ref: 'common_types.json#/$defs/DynamicBoolean'},
        },
      },
    },
  });
  return schemaCatalog.withEntries([...schemaCatalog.components.values()], []);
}

function buildToggleMessages(
  catalogId: string,
  checked: boolean,
  indeterminate: boolean,
): readonly unknown[] {
  return [
    {version: '1.0', createSurface: {surfaceId: 'sync-story', catalogId}},
    {
      version: '1.0',
      updateComponents: {
        surfaceId: 'sync-story',
        components: [
          {
            id: 'root',
            component: 'Toggle',
            checked: {'@path': '/checked'},
            indeterminate: {'@path': '/indeterminate'},
          },
        ],
      },
    },
    {
      version: '1.0',
      updateDataModel: {
        surfaceId: 'sync-story',
        path: '/',
        value: {checked, indeterminate},
      },
    },
  ];
}

describe('A2uiStoryRuntime', () => {
  let previousChannel: ReturnType<typeof addons.getChannel> | undefined;

  beforeEach(() => {
    try {
      previousChannel = addons.getChannel();
    } catch {
      previousChannel = undefined;
    }
  });

  afterEach(() => {
    if (previousChannel) {
      addons.setChannel(previousChannel);
    }
  });

  it('creates a controller, exposes surface and error state, and syncs message updates in place', () => {
    const catalog = createToggleCatalog();
    const stateChanges: Array<{surface: SurfaceModel<ComponentApi> | undefined; error: string}> =
      [];

    const runtime = new A2uiStoryRuntime({
      onStateChange: (surface, error) => {
        stateChanges.push({surface, error});
      },
    });

    runtime.sync({
      catalogs: [catalog],
      messages: buildToggleMessages(catalog.id, false, false),
      storyId: 'inputs-toggle--default',
      storyArgs: {checked: false, indeterminate: false},
    });

    const initialController = runtime.controller;
    const initialSurface = runtime.surface;
    expect(initialController).toBeDefined();
    expect(initialSurface?.id).toBe('sync-story');
    expect(runtime.errorMessage).toBe('');
    expect(stateChanges.at(-1)?.surface).toBe(initialSurface);

    // Updating only messages keeps the same controller and SurfaceModel instance.
    runtime.sync({
      catalogs: [catalog],
      messages: buildToggleMessages(catalog.id, true, false),
      storyId: 'inputs-toggle--default',
      storyArgs: {checked: true, indeterminate: false},
    });

    expect(runtime.controller).toBe(initialController);
    expect(runtime.surface).toBe(initialSurface);
    expect(JSON.parse(runtime.controller?.state.dataModelJson ?? '{}')).toEqual({
      checked: true,
      indeterminate: false,
    });

    runtime.dispose();
    expect(runtime.controller).toBeUndefined();
    expect(runtime.surface).toBeUndefined();
    expect(runtime.errorMessage).toBe('');
  });

  it('reports malformed message errors via errorMessage and onStateChange', () => {
    const catalog = new Catalog<ComponentApi>('https://example.test/err-cat.json', '1.0', [], []);
    const onStateChange = vi.fn();
    const runtime = new A2uiStoryRuntime({onStateChange});

    runtime.sync({
      catalogs: [catalog],
      messages: [{version: '1.0', unknownOp: {}}],
      storyId: 'sample--error',
    });

    expect(runtime.errorMessage.length).toBeGreaterThan(0);
    expect(onStateChange).toHaveBeenLastCalledWith(undefined, runtime.errorMessage);
    runtime.dispose();
  });

  it('recreates the controller when catalogs, onAction, or storyId change', () => {
    const catalogA = createToggleCatalog();
    const catalogB = new Catalog<ComponentApi>('https://example.test/other.json', '1.0', [], []);
    const onActionA = vi.fn();
    const onActionB = vi.fn();
    const runtime = new A2uiStoryRuntime({onStateChange: () => {}});

    runtime.sync({
      catalogs: [catalogA],
      messages: buildToggleMessages(catalogA.id, false, false),
      onAction: onActionA,
      storyId: 'story-a',
    });
    const controller1 = runtime.controller;

    // Changing onAction recreates the controller.
    runtime.sync({
      catalogs: [catalogA],
      messages: buildToggleMessages(catalogA.id, false, false),
      onAction: onActionB,
      storyId: 'story-a',
    });
    const controller2 = runtime.controller;
    expect(controller2).not.toBe(controller1);

    // Changing storyId recreates the controller.
    runtime.sync({
      catalogs: [catalogA],
      messages: buildToggleMessages(catalogA.id, false, false),
      onAction: onActionB,
      storyId: 'story-b',
    });
    const controller3 = runtime.controller;
    expect(controller3).not.toBe(controller2);

    // Changing catalogs recreates the controller.
    runtime.sync({
      catalogs: [catalogB],
      messages: [{version: '1.0', createSurface: {surfaceId: 'other', catalogId: catalogB.id}}],
      onAction: onActionB,
      storyId: 'story-b',
    });
    const controller4 = runtime.controller;
    expect(controller4).not.toBe(controller3);

    // Passing empty catalogs disposes the controller and clears state.
    runtime.sync({
      catalogs: [],
      messages: [],
      onAction: onActionB,
      storyId: 'story-b',
    });
    expect(runtime.controller).toBeUndefined();
    expect(runtime.surface).toBeUndefined();
  });

  it('coalesces DataModel mutations into UPDATE_STORY_ARGS and cancels flushes on story switch, dispose, or disconnect', async () => {
    const emitted: Array<{storyId: string; updatedArgs: Record<string, unknown>}> = [];
    const fakeChannel = {
      emit(eventName: string, payload: unknown) {
        if (eventName === UPDATE_STORY_ARGS) {
          emitted.push(payload as {storyId: string; updatedArgs: Record<string, unknown>});
        }
      },
      on() {},
      off() {},
    };
    addons.setChannel(fakeChannel as unknown as ReturnType<typeof addons.getChannel>);

    let connected = true;
    const catalog = createToggleCatalog();
    const runtime = new A2uiStoryRuntime({
      onStateChange: () => {},
      isConnected: () => connected,
    });

    runtime.sync({
      catalogs: [catalog],
      messages: buildToggleMessages(catalog.id, false, true),
      storyId: 'inputs-toggle--first',
      storyArgs: {checked: false, indeterminate: true},
    });

    // Synchronous back-to-back mutations coalesce into a single UPDATE_STORY_ARGS event.
    runtime.surface!.dataModel.set('/checked', true);
    runtime.surface!.dataModel.set('/indeterminate', false);
    await Promise.resolve();

    expect(emitted).toEqual([
      {
        storyId: 'inputs-toggle--first',
        updatedArgs: {checked: true, indeterminate: false},
      },
    ]);

    // Switching story cancels the previous story's pending flush and allows the new story to flush.
    emitted.length = 0;
    runtime.surface!.dataModel.set('/checked', false);
    runtime.sync({
      catalogs: [catalog],
      messages: buildToggleMessages(catalog.id, false, false),
      storyId: 'inputs-toggle--second',
      storyArgs: {checked: false, indeterminate: false},
    });
    runtime.surface!.dataModel.set('/checked', true);
    await Promise.resolve();

    expect(emitted).toEqual([
      {
        storyId: 'inputs-toggle--second',
        updatedArgs: {checked: true},
      },
    ]);

    // Disconnecting before the microtask runs suppresses UPDATE_STORY_ARGS.
    emitted.length = 0;
    runtime.surface!.dataModel.set('/checked', false);
    connected = false;
    await Promise.resolve();
    expect(emitted).toEqual([]);

    // Disposing before the microtask runs cancels the flush.
    connected = true;
    runtime.surface!.dataModel.set('/indeterminate', true);
    runtime.dispose();
    await Promise.resolve();
    expect(emitted).toEqual([]);
  });

  it('respects syncDataToArgs: false and explicit syncDataToArgs mappings', async () => {
    const emitted: Array<{storyId: string; updatedArgs: Record<string, unknown>}> = [];
    const fakeChannel = {
      emit(eventName: string, payload: unknown) {
        if (eventName === UPDATE_STORY_ARGS) {
          emitted.push(payload as {storyId: string; updatedArgs: Record<string, unknown>});
        }
      },
      on() {},
      off() {},
    };
    addons.setChannel(fakeChannel as unknown as ReturnType<typeof addons.getChannel>);

    const catalog = createToggleCatalog();
    const runtime = new A2uiStoryRuntime({onStateChange: () => {}});

    runtime.sync({
      catalogs: [catalog],
      messages: buildToggleMessages(catalog.id, false, false),
      storyId: 'inputs-toggle--disabled',
      storyArgs: {checked: false, indeterminate: false},
      syncDataToArgs: false,
    });
    runtime.surface!.dataModel.set('/checked', true);
    await Promise.resolve();
    expect(emitted).toEqual([]);

    runtime.sync({
      catalogs: [catalog],
      messages: buildToggleMessages(catalog.id, false, false),
      storyId: 'inputs-toggle--explicit',
      storyArgs: {customChecked: false},
      syncDataToArgs: {customChecked: '/checked'},
    });
    runtime.surface!.dataModel.set('/checked', true);
    await Promise.resolve();
    expect(emitted).toEqual([
      {
        storyId: 'inputs-toggle--explicit',
        updatedArgs: {customChecked: true},
      },
    ]);

    runtime.dispose();
  });
});

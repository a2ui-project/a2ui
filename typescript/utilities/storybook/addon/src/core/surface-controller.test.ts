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

import {Catalog, type ComponentApi, type FunctionImplementation} from '@a2ui/web_core';
import {afterEach, describe, expect, it} from 'vitest';

import {CHANNEL_EVENTS} from '../constants.js';
import {
  type A2uiInspectorState,
  type A2uiStorybookChannel,
  A2uiSurfaceController,
} from './surface-controller.js';

function createFakeChannel(): {
  channel: A2uiStorybookChannel;
  emitted: Array<{eventName: string; args: unknown[]}>;
  trigger: (eventName: string, ...args: unknown[]) => void;
} {
  const listeners = new Map<string, Set<(...args: unknown[]) => void>>();
  const emitted: Array<{eventName: string; args: unknown[]}> = [];

  return {
    emitted,
    channel: {
      emit(eventName, ...args) {
        emitted.push({eventName, args});
      },
      on(eventName, listener) {
        let set = listeners.get(eventName);
        if (!set) {
          set = new Set();
          listeners.set(eventName, set);
        }
        set.add(listener);
      },
      off(eventName, listener) {
        listeners.get(eventName)?.delete(listener);
      },
    },
    trigger(eventName, ...args) {
      for (const listener of listeners.get(eventName) ?? []) {
        listener(...args);
      }
    },
  };
}

function createTestCatalog(): Catalog<ComponentApi> {
  const schemaCatalog = Catalog.fromJson({
    catalogId: 'https://example.test/catalog.json',
    protocolVersion: '1.0',
    title: 'Test Catalog',
    components: {},
    functions: {
      echo: {
        description: 'Returns input text.',
        returnType: 'string',
        parameters: {
          type: 'object',
          properties: {
            text: {$ref: 'common_types.json#/$defs/DynamicString'},
          },
        },
      },
    },
  });
  const echoApi = schemaCatalog.functions.get('echo')!;
  const echoImpl: FunctionImplementation = {
    get name() {
      return echoApi.name;
    },
    get returnType() {
      return echoApi.returnType;
    },
    get schema() {
      return echoApi.schema;
    },
    execute: () => 'ok',
  };
  return schemaCatalog.withEntries([], [echoImpl]);
}

describe('A2uiSurfaceController', () => {
  const controllers: A2uiSurfaceController[] = [];

  afterEach(() => {
    for (const c of controllers.splice(0)) {
      c.dispose();
    }
  });

  it('loads messages, emits catalog summaries, and supports incremental stepping', () => {
    const catalog = createTestCatalog();
    const fake = createFakeChannel();
    const controller = new A2uiSurfaceController({
      catalogs: [catalog],
      channel: fake.channel,
    });
    controllers.push(controller);

    controller.loadMessages(
      [
        {
          version: '1.0',
          createSurface: {surfaceId: 'demo', catalogId: catalog.id},
        },
        {
          version: '1.0',
          updateDataModel: {surfaceId: 'demo', path: '/', value: {greeting: 'hello'}},
        },
      ],
      1,
    );

    expect(controller.state.error).toBe('');
    expect(controller.surface?.id).toBe('demo');
    expect(controller.state.appliedCount).toBe(1);
    expect(controller.state.totalCount).toBe(2);
    expect(controller.state.catalogs).toEqual([
      {
        id: 'https://example.test/catalog.json',
        title: 'Test Catalog',
        protocolVersion: '1.0',
        componentCount: 0,
        functions: ['echo'],
      },
    ]);

    fake.trigger(CHANNEL_EVENTS.STEP_NEXT);
    expect(controller.state.appliedCount).toBe(2);
    expect(JSON.parse(controller.state.dataModelJson)).toEqual({greeting: 'hello'});

    fake.trigger(CHANNEL_EVENTS.STEP_RESET);
    expect(controller.state.appliedCount).toBe(0);
    expect(controller.surface).toBeUndefined();

    fake.trigger(CHANNEL_EVENTS.APPLY_ALL);
    expect(controller.state.appliedCount).toBe(2);
    expect(controller.surface?.id).toBe('demo');
    expect(JSON.parse(controller.state.dataModelJson)).toEqual({greeting: 'hello'});
  });

  it('handles Wire JSON edits, validation errors, deleteSurface, and Reset', () => {
    const catalog = createTestCatalog();
    const fake = createFakeChannel();
    const controller = new A2uiSurfaceController({
      catalogs: [catalog],
      channel: fake.channel,
    });
    controllers.push(controller);

    controller.loadMessages([
      {version: '1.0', createSurface: {surfaceId: 'initial', catalogId: catalog.id}},
    ]);
    expect(controller.surface?.id).toBe('initial');

    // Invalid JSON syntax records an error without throwing.
    fake.trigger(CHANNEL_EVENTS.APPLY_JSON, '{bad json');
    expect(controller.state.error).not.toBe('');

    // Non-array JSON records an explicit error.
    fake.trigger(CHANNEL_EVENTS.APPLY_JSON, '{"version":"1.0"}');
    expect(controller.state.error).toContain('JSON array');

    // Empty array clears stale surface and error.
    fake.trigger(CHANNEL_EVENTS.APPLY_JSON, '[]');
    expect(controller.state.error).toBe('');
    expect(controller.surface).toBeUndefined();

    // deleteSurface clears the active surface and data model.
    fake.trigger(
      CHANNEL_EVENTS.APPLY_JSON,
      JSON.stringify([
        {version: '1.0', createSurface: {surfaceId: 'temp', catalogId: catalog.id}},
        {version: '1.0', updateDataModel: {surfaceId: 'temp', path: '/', value: {x: 1}}},
        {version: '1.0', deleteSurface: {surfaceId: 'temp'}},
      ]),
    );
    expect(controller.state.error).toBe('');
    expect(controller.surface).toBeUndefined();
    expect(controller.state.dataModelJson).toBe('{}');

    // Reset restores the original messages.
    fake.trigger(CHANNEL_EVENTS.RESET);
    expect(controller.surface?.id).toBe('initial');
  });

  it('supports live bidirectional Data Model editing and REQUEST_STATE sync', () => {
    const catalog = createTestCatalog();
    const fake = createFakeChannel();
    const controller = new A2uiSurfaceController({
      catalogs: [catalog],
      channel: fake.channel,
    });
    controllers.push(controller);

    controller.loadMessages([
      {version: '1.0', createSurface: {surfaceId: 'editable', catalogId: catalog.id}},
      {version: '1.0', updateDataModel: {surfaceId: 'editable', path: '/', value: {count: 1}}},
    ]);

    fake.trigger(CHANNEL_EVENTS.SET_DATA_MODEL, '{"count": 42}');
    expect(controller.state.error).toBe('');
    expect(JSON.parse(controller.state.dataModelJson)).toEqual({count: 42});

    fake.trigger(CHANNEL_EVENTS.SET_DATA_MODEL, '{invalid');
    expect(controller.state.error).not.toBe('');

    const beforeCount = fake.emitted.length;
    fake.trigger(CHANNEL_EVENTS.REQUEST_STATE);
    expect(fake.emitted.length).toBe(beforeCount + 1);
    const snapshot = fake.emitted.at(-1)?.args[0] as A2uiInspectorState;
    expect(snapshot.catalogIds).toEqual([catalog.id]);

    // After dispose, channel events are detached cleanly.
    controller.dispose();
    const afterDisposeCount = fake.emitted.length;
    fake.trigger(CHANNEL_EVENTS.REQUEST_STATE);
    expect(fake.emitted.length).toBe(afterDisposeCount);
  });

  it('records dispatched surface actions and clears them on CLEAR_ACTIONS', async () => {
    const catalog = createTestCatalog();
    const fake = createFakeChannel();
    const receivedActions: string[] = [];
    const controller = new A2uiSurfaceController({
      catalogs: [catalog],
      channel: fake.channel,
      onAction: payload => {
        receivedActions.push(payload.name);
      },
    });
    controllers.push(controller);

    controller.loadMessages([
      {version: '1.0', createSurface: {surfaceId: 'act', catalogId: catalog.id}},
    ]);

    await controller.surface!.dispatchAction(
      {
        name: 'save_item',
        context: {id: 7},
      },
      'btn_save',
    );

    expect(receivedActions).toEqual(['save_item']);
    expect(controller.state.actions.length).toBe(1);
    expect(controller.state.actions[0]?.name).toBe('save_item');
    expect(controller.state.actions[0]?.sourceComponentId).toBe('btn_save');

    fake.trigger(CHANNEL_EVENTS.CLEAR_ACTIONS);
    expect(controller.state.actions).toEqual([]);
  });

  it('reconciles data-model-only updates and echoes in place without recreating the surface', () => {
    const catalog = createTestCatalog();
    const observedChanges: unknown[] = [];
    const controller = new A2uiSurfaceController({
      catalogs: [catalog],
      onDataModelChange: data => {
        observedChanges.push(structuredClone(data));
      },
    });
    controllers.push(controller);

    const createMsg = {version: '1.0', createSurface: {surfaceId: 'sync', catalogId: catalog.id}};
    controller.loadMessages([
      createMsg,
      {version: '1.0', updateDataModel: {surfaceId: 'sync', path: '/', value: {val: 10}}},
    ]);

    const initialSurface = controller.surface;
    expect(initialSurface).toBeTruthy();
    // Initial load suppresses spurious onDataModelChange notifications.
    expect(observedChanges).toEqual([]);

    // User interaction mutates the live DataModel -> fires onDataModelChange.
    initialSurface!.dataModel.set('/val', 25);
    expect(observedChanges).toEqual([{val: 25}]);

    // Echoing back the updated args via syncMessages preserves the same surface instance.
    controller.syncMessages([
      createMsg,
      {version: '1.0', updateDataModel: {surfaceId: 'sync', path: '/', value: {val: 25}}},
    ]);
    expect(controller.surface).toBe(initialSurface);
    expect(controller.state.wireJson).toContain('"val": 25');

    // Controls editing only the DataModel applies in place without recreating the surface or echoing back.
    observedChanges.length = 0;
    controller.syncMessages([
      createMsg,
      {version: '1.0', updateDataModel: {surfaceId: 'sync', path: '/', value: {val: 50}}},
    ]);
    expect(controller.surface).toBe(initialSurface);
    expect(JSON.parse(controller.state.dataModelJson)).toEqual({val: 50});
    expect(observedChanges).toEqual([]);
  });

  it('emits exact per-step counts without stale snapshots, suppresses data sync while stepping, and preserves step position across identical re-renders', () => {
    const catalog = createTestCatalog();
    const fake = createFakeChannel();
    const observedDataChanges: unknown[] = [];
    const controller = new A2uiSurfaceController({
      catalogs: [catalog],
      channel: fake.channel,
      onDataModelChange: data => {
        observedDataChanges.push(structuredClone(data));
      },
    });
    controllers.push(controller);

    const messages = [
      {version: '1.0', createSurface: {surfaceId: 'step', catalogId: catalog.id}},
      {version: '1.0', updateDataModel: {surfaceId: 'step', path: '/', value: {step: 1}}},
      {version: '1.0', updateDataModel: {surfaceId: 'step', path: '/step', value: 2}},
    ];

    controller.loadMessages(messages);
    fake.emitted.length = 0;
    observedDataChanges.length = 0;

    fake.trigger(CHANNEL_EVENTS.STEP_RESET);
    expect(fake.emitted.map(e => (e.args[0] as A2uiInspectorState).appliedCount)).toEqual([0]);

    // Unrelated parent re-render with identical story messages keeps step position at 0.
    controller.syncMessages(structuredClone(messages));
    expect(controller.state.appliedCount).toBe(0);

    fake.emitted.length = 0;
    fake.trigger(CHANNEL_EVENTS.STEP_NEXT);
    expect(fake.emitted.map(e => (e.args[0] as A2uiInspectorState).appliedCount)).toEqual([1]);

    // Unrelated re-render at step 1 preserves step 1.
    controller.syncMessages(structuredClone(messages));
    expect(controller.state.appliedCount).toBe(1);

    fake.emitted.length = 0;
    fake.trigger(CHANNEL_EVENTS.STEP_NEXT);
    expect(fake.emitted.map(e => (e.args[0] as A2uiInspectorState).appliedCount)).toEqual([2]);
    expect(JSON.parse(controller.state.dataModelJson)).toEqual({step: 1});

    fake.emitted.length = 0;
    fake.trigger(CHANNEL_EVENTS.STEP_NEXT);
    expect(fake.emitted.map(e => (e.args[0] as A2uiInspectorState).appliedCount)).toEqual([3]);
    expect(JSON.parse(controller.state.dataModelJson)).toEqual({step: 2});

    // Stepping never triggers spurious onDataModelChange arg sync round-trips.
    expect(observedDataChanges).toEqual([]);
  });

  it('emits dedicated CHANNEL_EVENTS.ACTION events for actions and surface errors', async () => {
    const catalog = createTestCatalog();
    const fake = createFakeChannel();
    const controller = new A2uiSurfaceController({
      catalogs: [catalog],
      channel: fake.channel,
    });
    controllers.push(controller);

    controller.loadMessages([
      {version: '1.0', createSurface: {surfaceId: 'docs-events', catalogId: catalog.id}},
    ]);
    fake.emitted.length = 0;

    await controller.surface!.dispatchAction(
      {
        name: 'confirm_deployment',
        context: {build: 4728},
      },
      'dlg_confirm',
    );

    const actionEvents = fake.emitted.filter(e => e.eventName === CHANNEL_EVENTS.ACTION);
    expect(actionEvents).toHaveLength(1);
    expect(actionEvents[0]?.args[0]).toMatchObject({
      kind: 'action',
      name: 'confirm_deployment',
      sourceComponentId: 'dlg_confirm',
      payload: {build: 4728},
    });
    expect(typeof (actionEvents[0]?.args[0] as {id?: unknown}).id).toBe('number');
  });

  it('records async onAction rejections, clears errors on no-op DataModel edits, and ignores calls after dispose', async () => {
    const catalog = createTestCatalog();
    const fake = createFakeChannel();
    const controller = new A2uiSurfaceController({
      catalogs: [catalog],
      channel: fake.channel,
      onAction: async () => {
        throw new Error('async action boom');
      },
    });
    controllers.push(controller);

    controller.loadMessages([
      {version: '1.0', createSurface: {surfaceId: 'guard', catalogId: catalog.id}},
      {version: '1.0', updateDataModel: {surfaceId: 'guard', path: '/', value: {x: 1}}},
    ]);

    await controller.surface!.dispatchAction({name: 'fail_async', context: {}}, 'btn');
    await Promise.resolve();
    await Promise.resolve();

    expect(controller.state.error).toBe('async action boom');
    expect(controller.state.actions[0]).toMatchObject({
      kind: 'error',
      name: 'fail_async',
      sourceComponentId: 'btn',
    });

    // Submitting identical valid JSON clears the prior error and publishes clean state.
    controller.setDataModelJson('{"x": 1}');
    expect(controller.state.error).toBe('');

    // Calls after dispose() must not spin up a new MessageProcessor.
    controller.dispose();
    controller.loadMessages([
      {version: '1.0', createSurface: {surfaceId: 'zombie', catalogId: catalog.id}},
    ]);
    expect(controller.surface).toBeUndefined();
    expect(controller.messageProcessor).toBeUndefined();
  });

  it('assigns globally unique action IDs across multiple controllers and ignores stale async onAction rejections after reset', async () => {
    const catalog = createTestCatalog();
    const fake = createFakeChannel();
    let rejectSlowAction: ((err: Error) => void) | undefined;

    const c1 = new A2uiSurfaceController({
      catalogs: [catalog],
      channel: fake.channel,
      onAction: () =>
        new Promise<void>((_resolve, reject) => {
          rejectSlowAction = reject;
        }),
    });
    const c2 = new A2uiSurfaceController({
      catalogs: [catalog],
      channel: fake.channel,
    });
    controllers.push(c1, c2);

    c1.loadMessages([{version: '1.0', createSurface: {surfaceId: 's1', catalogId: catalog.id}}]);
    c2.loadMessages([{version: '1.0', createSurface: {surfaceId: 's2', catalogId: catalog.id}}]);

    await c1.surface!.dispatchAction({name: 'first', context: {}}, 'a');
    await c2.surface!.dispatchAction({name: 'second', context: {}}, 'b');

    expect(c1.state.actions[0]?.id).not.toBe(c2.state.actions[0]?.id);

    // Replacing c1's processor before the slow action rejects must NOT pollute the new surface.
    c1.reset();
    rejectSlowAction?.(new Error('stale rejection'));
    await Promise.resolve();
    await Promise.resolve();
    expect(c1.state.error).toBe('');
    expect(c1.state.actions).toEqual([]);
  });

  it('advances appliedCount per message on partial batch failure so Next does not replay createSurface', () => {
    const catalog = createTestCatalog();
    const fake = createFakeChannel();
    const controller = new A2uiSurfaceController({
      catalogs: [catalog],
      channel: fake.channel,
    });
    controllers.push(controller);

    const messages = [
      {version: '1.0', createSurface: {surfaceId: 'partial', catalogId: catalog.id}},
      // Invalid updateComponents payload causes message 1 to throw while message 0 already created the surface.
      {version: '1.0', updateComponents: {surfaceId: 'missing-surface', components: []}},
      {version: '1.0', updateDataModel: {surfaceId: 'partial', path: '/', value: {ok: true}}},
    ];

    controller.loadMessages(messages);
    expect(controller.surface?.id).toBe('partial');
    expect(controller.state.appliedCount).toBe(1);
    expect(controller.state.error).not.toBe('');

    // Rewinding and pressing Play All also stops at appliedCount === 1 rather than staying at 0.
    fake.trigger(CHANNEL_EVENTS.STEP_RESET);
    expect(controller.state.appliedCount).toBe(0);
    fake.trigger(CHANNEL_EVENTS.APPLY_ALL);
    expect(controller.surface?.id).toBe('partial');
    expect(controller.state.appliedCount).toBe(1);
    expect(controller.state.error).not.toBe('');
  });

  it('ignores in-flight async onAction callbacks after deleteSurface on the same MessageProcessor', async () => {
    const catalog = createTestCatalog();
    let rejectPending: ((err: Error) => void) | undefined;
    let invoked = 0;

    const controller = new A2uiSurfaceController({
      catalogs: [catalog],
      onAction: () => {
        invoked += 1;
        return new Promise<void>((_resolve, reject) => {
          rejectPending = reject;
        });
      },
    });
    controllers.push(controller);

    controller.loadMessages(
      [
        {version: '1.0', createSurface: {surfaceId: 'ephemeral', catalogId: catalog.id}},
        {version: '1.0', deleteSurface: {surfaceId: 'ephemeral'}},
      ],
      1,
    );

    // Dispatch action on the active surface; onAction runs in a microtask.
    const actionPromise = controller.surface!.dispatchAction({name: 'save', context: {}}, 'btn');
    // Delete the surface on the SAME MessageProcessor before the microtask resolves.
    controller.stepNext();
    expect(controller.surface).toBeUndefined();
    await actionPromise;
    await Promise.resolve();
    await Promise.resolve();

    // Microtask guard skipped invoking onAction because activeSurface changed.
    expect(invoked).toBe(0);

    // Now test an already-started async onAction whose rejection settles after deleteSurface.
    controller.loadMessages(
      [
        {version: '1.0', createSurface: {surfaceId: 'ephemeral-2', catalogId: catalog.id}},
        {version: '1.0', deleteSurface: {surfaceId: 'ephemeral-2'}},
      ],
      1,
    );
    await controller.surface!.dispatchAction({name: 'slow_save', context: {}}, 'btn');
    await Promise.resolve();
    expect(invoked).toBe(1);

    controller.stepNext();
    expect(controller.surface).toBeUndefined();
    const actionCountBeforeReject = controller.state.actions.length;

    rejectPending?.(new Error('stale surface error'));
    await Promise.resolve();
    await Promise.resolve();

    expect(controller.state.error).toBe('');
    expect(controller.state.actions).toHaveLength(actionCountBeforeReject);
  });
});

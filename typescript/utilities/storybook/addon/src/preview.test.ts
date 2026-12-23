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

import {addons, applyHooks, defaultDecorateStory, HooksContext} from 'storybook/preview-api';
import {afterEach, beforeEach, describe, expect, it} from 'vitest';

import {
  clearRecordedStoryMessages,
  registerStoryMessageBuilder,
} from './core/story-source-registry.js';
import type {A2uiSurfaceController} from './core/surface-controller.js';
import {afterEach as a2uiAfterEach, decorators, parameters} from './preview.js';
import {SNIPPET_RENDERED, STORY_RENDERED} from './storybook-internals-events.js';
import type {A2uiTestableHostElement} from './testing/play-harness.js';

interface RecordedSnippetEvent {
  id?: string;
  source?: string;
  args?: Record<string, unknown>;
  language?: string;
  format?: boolean;
  previewOnly?: boolean;
  warning?: string;
}

function createFakeChannel(): {
  channel: ReturnType<typeof addons.getChannel>;
  snippets: RecordedSnippetEvent[];
  emit: (eventName: string, payload: unknown) => void;
} {
  const listeners = new Map<string, Set<(...args: unknown[]) => void>>();
  const snippets: RecordedSnippetEvent[] = [];
  const channel = {
    emit(eventName: string, payload: unknown) {
      if (eventName === SNIPPET_RENDERED) {
        snippets.push(payload as RecordedSnippetEvent);
      }
      for (const listener of listeners.get(eventName) ?? []) {
        listener(payload);
      }
    },
    on(eventName: string, listener: (...args: unknown[]) => void) {
      let set = listeners.get(eventName);
      if (!set) {
        set = new Set();
        listeners.set(eventName, set);
      }
      set.add(listener);
    },
    off(eventName: string, listener: (...args: unknown[]) => void) {
      listeners.get(eventName)?.delete(listener);
    },
    removeListener(eventName: string, listener: (...args: unknown[]) => void) {
      listeners.get(eventName)?.delete(listener);
    },
  };
  return {
    channel: channel as unknown as ReturnType<typeof addons.getChannel>,
    snippets,
    emit: (eventName, payload) => channel.emit(eventName, payload),
  };
}

describe('preview annotations', () => {
  let previousChannel: ReturnType<typeof addons.getChannel> | undefined;

  beforeEach(() => {
    try {
      previousChannel = addons.getChannel();
    } catch {
      previousChannel = undefined;
    }
  });

  afterEach(() => {
    clearRecordedStoryMessages();
    if (previousChannel) {
      addons.setChannel(previousChannel);
    }
  });

  it('keeps global preview parameters non-invasive so non-A2UI stories are not clobbered', () => {
    const rawParams = parameters as unknown as Record<string, unknown>;
    expect(rawParams['actions']).toBeUndefined();
    expect(rawParams['docs']).toBeUndefined();
    expect(rawParams['toolbar']).toBeUndefined();
    expect(parameters.a2ui).toEqual({catalogs: []});
    expect(parameters.viewport.options['chatCompact']).toBeDefined();
    expect(parameters.viewport.options['sidePanel']).toBeDefined();
    expect(decorators).toHaveLength(1);
  });

  it('emits SNIPPET_RENDERED with formatted A2UI JSON only after STORY_RENDERED fires', () => {
    const {channel, snippets, emit} = createFakeChannel();
    addons.setChannel(channel);

    const storyFn = () => '<a2ui-story-host></a2ui-story-host>';
    registerStoryMessageBuilder(storyFn, args => [
      {version: '1.0', createSurface: {surfaceId: 'preview-test', catalogId: 'test'}},
      {
        version: '1.0',
        updateDataModel: {surfaceId: 'preview-test', path: '/', value: {checked: args['checked']}},
      },
    ]);

    const decorated = applyHooks(defaultDecorateStory)(
      storyFn,
      decorators as unknown as Parameters<ReturnType<typeof applyHooks>>[1],
    );
    const hooks = new HooksContext();

    decorated({
      id: 'inputs-checkbox--default',
      args: {checked: false},
      unmappedArgs: {checked: false},
      originalStoryFn: storyFn,
      parameters: {},
      hooks,
    } as unknown as Parameters<typeof decorated>[0]);

    // Nothing emitted prematurely before STORY_RENDERED.
    expect(snippets).toHaveLength(0);

    emit(STORY_RENDERED, 'inputs-checkbox--default');

    expect(snippets).toHaveLength(1);
    expect(snippets[0]).toMatchObject({
      id: 'inputs-checkbox--default',
      args: {checked: false},
      language: 'json',
      format: false,
      previewOnly: true,
    });
    expect(snippets[0]?.warning).toBeUndefined();
    expect(JSON.parse(snippets[0]?.source ?? '[]')).toEqual([
      {version: '1.0', createSurface: {surfaceId: 'preview-test', catalogId: 'test'}},
      {
        version: '1.0',
        updateDataModel: {surfaceId: 'preview-test', path: '/', value: {checked: false}},
      },
    ]);

    // Subsequent re-render with updated args emits the updated JSON after STORY_RENDERED.
    decorated({
      id: 'inputs-checkbox--default',
      args: {checked: true},
      unmappedArgs: {checked: true},
      originalStoryFn: storyFn,
      parameters: {},
      hooks,
    } as unknown as Parameters<typeof decorated>[0]);
    emit(STORY_RENDERED, 'inputs-checkbox--default');

    expect(snippets).toHaveLength(2);
    expect(JSON.parse(snippets[1]?.source ?? '[]')[1]).toEqual({
      version: '1.0',
      updateDataModel: {surfaceId: 'preview-test', path: '/', value: {checked: true}},
    });
  });

  it('skips emitting SNIPPET_RENDERED for non-A2UI stories, portable stories, and explicit static code', () => {
    const {channel, snippets, emit} = createFakeChannel();
    addons.setChannel(channel);

    const plainStoryFn = () => '<div>plain story</div>';
    const a2uiStoryFn = () => '<a2ui-story-host></a2ui-story-host>';
    registerStoryMessageBuilder(a2uiStoryFn, () => [{version: '1.0'}]);

    const cases = [
      {id: 'plain--default', fn: plainStoryFn, parameters: {}},
      {id: 'portable--default', fn: a2uiStoryFn, parameters: {__isPortableStory: true}},
      {
        id: 'static-code--default',
        fn: a2uiStoryFn,
        parameters: {docs: {source: {code: '{"custom": true}'}}},
      },
    ];

    for (const testCase of cases) {
      const decorated = applyHooks(defaultDecorateStory)(
        testCase.fn,
        decorators as unknown as Parameters<ReturnType<typeof applyHooks>>[1],
      );
      decorated({
        id: testCase.id,
        args: {},
        originalStoryFn: testCase.fn,
        parameters: testCase.parameters,
        hooks: new HooksContext(),
      } as unknown as Parameters<typeof decorated>[0]);
      emit(STORY_RENDERED, testCase.id);
    }

    expect(snippets).toHaveLength(0);
  });

  describe('afterEach render-health verification', () => {
    interface FakeHostOptions {
      error?: string;
      hasSurface?: boolean;
      renderSurfaceChild?: boolean;
      renderErrorAlert?: string;
    }

    function mountFakeA2uiCanvas(options?: FakeHostOptions): HTMLDivElement {
      const canvas = document.createElement('div');
      const host = document.createElement('a2ui-story-host') as A2uiTestableHostElement;
      const fakeController = {
        surface: options?.hasSurface === false ? undefined : {id: 'test-surface'},
        state: {
          wireJson: '[]',
          dataModelJson: '{}',
          error: options?.error ?? '',
          catalogIds: ['test'],
          catalogs: [],
          appliedCount: 1,
          totalCount: 1,
          actions: [],
        },
      } as unknown as A2uiSurfaceController;
      Object.defineProperty(host, 'controller', {
        value: fakeController,
        configurable: true,
      });

      if (options?.renderErrorAlert) {
        const alert = document.createElement('div');
        alert.setAttribute('role', 'alert');
        alert.setAttribute('data-a2ui-story-error', '');
        alert.textContent = options.renderErrorAlert;
        host.appendChild(alert);
      }

      const surface = document.createElement('a2ui-surface');
      if (options?.renderSurfaceChild !== false) {
        const child = document.createElement('button');
        child.textContent = 'Continue';
        surface.appendChild(child);
      }
      host.appendChild(surface);
      canvas.appendChild(host);
      return canvas;
    }

    it('passes for a healthy A2UI story with a mounted surface and rendered child', async () => {
      const canvas = mountFakeA2uiCanvas();
      await expect(
        a2uiAfterEach({
          id: 'actions-button--default',
          canvasElement: canvas,
          parameters: {a2ui: {enabled: true}},
          viewMode: 'story',
        }),
      ).resolves.toBeUndefined();
    });

    it('fails when the surface controller reports a wire or runtime error', async () => {
      const canvas = mountFakeA2uiCanvas({error: 'Unknown catalog "missing"'});
      await expect(
        a2uiAfterEach({
          id: 'actions-button--broken',
          canvasElement: canvas,
          parameters: {a2ui: {enabled: true}},
          viewMode: 'story',
        }),
      ).rejects.toThrow(/actions-button--broken.*Unknown catalog "missing"/);
    });

    it('fails when an inline A2UI error alert banner is rendered', async () => {
      const canvas = mountFakeA2uiCanvas({renderErrorAlert: 'Schema mismatch'});
      await expect(
        a2uiAfterEach({
          id: 'actions-button--alert',
          canvasElement: canvas,
          parameters: {a2ui: {enabled: true}},
          viewMode: 'story',
        }),
      ).rejects.toThrow(/actions-button--alert.*Schema mismatch/);
    });

    it('fails when <a2ui-surface> mounts with zero rendered children', async () => {
      const canvas = mountFakeA2uiCanvas({renderSurfaceChild: false});
      await expect(
        a2uiAfterEach({
          id: 'actions-button--empty',
          canvasElement: canvas,
          parameters: {a2ui: {enabled: true}},
          viewMode: 'story',
        }),
      ).rejects.toThrow(/actions-button--empty.*empty surface/);
    });

    it('skips non-A2UI stories, Docs mode, and stories with a2ui.test="off" or a2ui.disable=true', async () => {
      const plainCanvas = document.createElement('div');
      plainCanvas.innerHTML = '<button>Non-A2UI story</button>';
      await expect(
        a2uiAfterEach({
          id: 'legacy-button--default',
          canvasElement: plainCanvas,
          parameters: {},
          viewMode: 'story',
        }),
      ).resolves.toBeUndefined();

      const brokenCanvas = mountFakeA2uiCanvas({error: 'Intentional wire error'});
      await expect(
        a2uiAfterEach({
          id: 'errors-invalid--default',
          canvasElement: brokenCanvas,
          parameters: {a2ui: {enabled: true, test: 'off'}},
          viewMode: 'story',
        }),
      ).resolves.toBeUndefined();

      await expect(
        a2uiAfterEach({
          id: 'errors-disabled--default',
          canvasElement: brokenCanvas,
          parameters: {a2ui: {disable: true}},
          viewMode: 'story',
        }),
      ).resolves.toBeUndefined();

      await expect(
        a2uiAfterEach({
          id: 'errors-docs--default',
          canvasElement: brokenCanvas,
          parameters: {a2ui: {enabled: true}},
          viewMode: 'docs',
        }),
      ).resolves.toBeUndefined();
    });

    it('skips outside automated Vitest runs so interactive Storybook browsing is unaffected', async () => {
      const globals = globalThis as Record<string, unknown>;
      const prevWorker = globals['__vitest_worker__'];
      const prevBrowser = globals['__vitest_browser__'];
      delete globals['__vitest_worker__'];
      delete globals['__vitest_browser__'];
      try {
        const brokenCanvas = mountFakeA2uiCanvas({error: 'Interactive Inspector typo'});
        await expect(
          a2uiAfterEach({
            id: 'actions-button--interactive',
            canvasElement: brokenCanvas,
            parameters: {a2ui: {enabled: true}},
            viewMode: 'story',
          }),
        ).resolves.toBeUndefined();
      } finally {
        if (prevWorker !== undefined) {
          globals['__vitest_worker__'] = prevWorker;
        }
        if (prevBrowser !== undefined) {
          globals['__vitest_browser__'] = prevBrowser;
        }
      }
    });
  });
});

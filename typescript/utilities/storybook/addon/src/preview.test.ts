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
import {decorators, parameters} from './preview.js';
import {SNIPPET_RENDERED, STORY_RENDERED} from './storybook-internals-events.js';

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
});

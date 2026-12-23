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

import {act, render, screen, waitFor} from '@testing-library/react';
import {afterEach, beforeEach, expect, test, vi} from 'vitest';

import {ThinkingBox, ThinkingBoxController} from '../src/index.js';

let controller: ThinkingBoxController;

beforeEach(() => {
  controller = new ThinkingBoxController();
});

const box = () => document.querySelector('.thinking-box');
const ellipsis = () => screen.queryByRole('img', {name: 'Thinking'});

test('shows nothing while not visible', () => {
  const {container} = render(<ThinkingBox controller={controller} />);

  expect(container).toBeEmptyDOMElement();
});

test('stays hidden while not visible, even with thought', () => {
  const {container} = render(<ThinkingBox controller={controller} />);

  act(() => controller.addChunk('thinking about it'));

  expect(container).toBeEmptyDOMElement();
});

test('visible with no thought shows just the ellipsis', () => {
  render(<ThinkingBox controller={controller} />);

  act(() => {
    controller.isVisible = true;
  });

  expect(box()).not.toBeNull();
  expect(ellipsis()).not.toBeNull();
  expect(document.querySelector('.thinking-text')).toBeNull();
});

test('shows the thought once a chunk arrives', async () => {
  render(<ThinkingBox controller={controller} />);
  act(() => {
    controller.isVisible = true;
    controller.addChunk('thinking about it');
  });

  await screen.findByText('thinking about it');
  expect(ellipsis()).not.toBeNull();
});

test('chunks accumulate into one thought', async () => {
  render(<ThinkingBox controller={controller} />);
  act(() => {
    controller.isVisible = true;
    controller.addChunk('first ');
    controller.addChunk('second');
  });

  expect(controller.text).toBe('first second');
  await screen.findByText('first second');
});

test('clear falls back to the ellipsis, staying visible', async () => {
  render(<ThinkingBox controller={controller} />);
  act(() => {
    controller.isVisible = true;
    controller.addChunk('a thought');
  });
  await screen.findByText('a thought');

  act(() => controller.clear());

  expect(controller.isEmpty).toBe(true);
  await waitFor(() => expect(screen.queryByText('a thought')).toBeNull());
  expect(box()).not.toBeNull();
  expect(ellipsis()).not.toBeNull();
});

test('hiding removes the box', async () => {
  const {container} = render(<ThinkingBox controller={controller} />);
  act(() => {
    controller.isVisible = true;
    controller.addChunk('a thought');
  });
  await screen.findByText('a thought');

  act(() => {
    controller.isVisible = false;
  });

  expect(container).toBeEmptyDOMElement();
});

test('pausing keeps the box and its thought, without dots', async () => {
  render(<ThinkingBox controller={controller} />);
  act(() => {
    controller.isVisible = true;
    controller.addChunk('a thought');
  });

  act(() => {
    controller.isPaused = true;
  });

  expect(box()).not.toBeNull();
  await screen.findByText('a thought');
  expect(ellipsis()).toBeNull();

  act(() => {
    controller.isPaused = false;
  });
  expect(ellipsis()).not.toBeNull();
});

test('follows the newest thought once its Markdown has rendered', () => {
  // jsdom has no layout and no ResizeObserver, so the test stands in for
  // both.
  const observed: {element: Element; report: () => void}[] = [];
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(private readonly report: () => void) {}
      observe(element: Element) {
        observed.push({element, report: this.report});
      }
      disconnect() {}
    },
  );
  render(<ThinkingBox controller={controller} />);

  act(() => {
    controller.isVisible = true;
    controller.addChunk('Let me see');
  });
  const scroller = document.querySelector<HTMLElement>('.thinking-text')!;
  expect(observed.map(({element}) => element)).toEqual([scroller.firstElementChild]);

  // The rendered Markdown grows the content.
  Object.defineProperty(scroller, 'scrollHeight', {value: 500, configurable: true});
  observed[0].report();

  expect(scroller.scrollTop).toBe(500);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

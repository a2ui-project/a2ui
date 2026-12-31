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

import assert from 'node:assert/strict';
import {after, afterEach, before, describe, it} from 'node:test';

import {type FoundationTestEnv, flushTick, setupFoundationTestEnv} from '../testing/harness.js';

let env: FoundationTestEnv;

describe('Slider component', () => {
  before(async () => {
    env = await setupFoundationTestEnv();
  });

  afterEach(() => {
    env.cleanupAll();
  });

  after(() => {
    env.teardown();
  });

  it('renders standard variant, updates value via two-way binding, and dispatches action on change', async () => {
    const {rootEl, processor, surfaceId, actions, updateData} = env.mountSurface(
      [
        {
          id: 'root',
          component: 'Slider',
          min: 0,
          max: 100,
          value: {'@path': '/volume'},
          action: {event: {name: 'volume_changed'}},
        },
      ],
      {volume: 40},
    );

    const wrap = rootEl.querySelector('.a2ui-f-slider-wrap') as HTMLElement;
    const track = rootEl.querySelector('.a2ui-f-range-track') as HTMLElement;
    const inputs = rootEl.querySelectorAll('input[type="range"]');
    const startInput = inputs[0] as HTMLInputElement;
    const endInput = inputs[1] as HTMLInputElement;

    assert.equal(wrap.getAttribute('data-variant'), 'standard');
    assert.equal(wrap.getAttribute('data-orientation'), 'horizontal');
    assert.equal(wrap.getAttribute('data-f-size'), 'extra-small');
    assert.equal(track.hidden, true);
    assert.equal(endInput.hidden, true);
    assert.equal(startInput.value, '40');
    assert.equal(startInput.style.getPropertyValue('--a2ui-slider-fill-start'), '0%');
    assert.equal(
      startInput.style.getPropertyValue('--a2ui-slider-fill-end'),
      'calc(var(--a2ui-slider-thumb-s) / 2 + 0.4 * (100% - var(--a2ui-slider-thumb-s)))',
    );

    startInput.value = '75';
    startInput.dispatchEvent(new env.dom.window.Event('input'));
    assert.equal(processor.model.getSurface(surfaceId)!.dataModel.get('/volume'), 75);
    await flushTick();
    assert.equal(actions.length, 0);

    startInput.dispatchEvent(new env.dom.window.Event('change'));
    await flushTick();
    assert.equal(actions.length, 1);
    assert.equal(actions[0].name, 'volume_changed');

    updateData('/volume', 0);
    assert.equal(startInput.value, '0');
    assert.equal(startInput.style.getPropertyValue('--a2ui-slider-fill-end'), '0%');
    assert.equal(rootEl.querySelector('input[type="range"]'), startInput);
  });

  it('fills centered variant outward from 50% midpoint for values below and above 50', () => {
    const {rootEl, updateData} = env.mountSurface(
      [
        {
          id: 'root',
          component: 'Slider',
          variant: 'centered',
          min: 0,
          max: 100,
          value: {'@path': '/balance'},
        },
      ],
      {},
    );

    const startInput = rootEl.querySelector('input[type="range"]') as HTMLInputElement;
    assert.equal(startInput.value, '50');
    assert.equal(startInput.style.getPropertyValue('--a2ui-slider-fill-start'), '50%');
    assert.equal(startInput.style.getPropertyValue('--a2ui-slider-fill-end'), '50%');

    updateData('/balance', 20);
    assert.equal(
      startInput.style.getPropertyValue('--a2ui-slider-fill-start'),
      'calc(var(--a2ui-slider-thumb-s) / 2 + 0.2 * (100% - var(--a2ui-slider-thumb-s)))',
    );
    assert.equal(startInput.style.getPropertyValue('--a2ui-slider-fill-end'), '50%');

    updateData('/balance', 85);
    assert.equal(startInput.style.getPropertyValue('--a2ui-slider-fill-start'), '50%');
    assert.equal(
      startInput.style.getPropertyValue('--a2ui-slider-fill-end'),
      'calc(var(--a2ui-slider-thumb-s) / 2 + 0.85 * (100% - var(--a2ui-slider-thumb-s)))',
    );
  });

  it('sets --a2ui-slider-step-pct for discrete variant within tick bounds', () => {
    const {rootEl, updateComponents} = env.mountSurface([
      {id: 'root', component: 'Slider', variant: 'discrete', min: 0, max: 100},
    ]);

    const wrap = rootEl.querySelector('.a2ui-f-slider-wrap') as HTMLElement;
    const startInput = rootEl.querySelector('input[type="range"]') as HTMLInputElement;
    assert.equal(startInput.step, '10');
    assert.equal(wrap.style.getPropertyValue('--a2ui-slider-step-pct'), '10%');

    updateComponents([
      {id: 'root', component: 'Slider', variant: 'discrete', min: 0, max: 100, step: 25},
    ]);
    assert.equal(wrap.style.getPropertyValue('--a2ui-slider-step-pct'), '25%');

    // stepCount = 100 > 50 removes --a2ui-slider-step-pct
    updateComponents([
      {id: 'root', component: 'Slider', variant: 'discrete', min: 0, max: 100, step: 1},
    ]);
    assert.equal(wrap.style.getPropertyValue('--a2ui-slider-step-pct'), '');
  });

  it('renders range variant on shared track, clamps inverted initial values and crossover, and dispatches action', async () => {
    const {rootEl, processor, surfaceId, actions, updateData} = env.mountSurface(
      [
        {
          id: 'root',
          component: 'Slider',
          variant: 'range',
          min: 0,
          max: 100,
          value: {'@path': '/low'},
          endValue: {'@path': '/high'},
          action: {event: {name: 'range_changed'}},
        },
      ],
      {low: 80, high: 30},
    );

    const rangeBox = rootEl.querySelector('.a2ui-f-range-inputs') as HTMLElement;
    const track = rootEl.querySelector('.a2ui-f-range-track') as HTMLElement;
    const inputs = rootEl.querySelectorAll('input[type="range"]');
    const startInput = inputs[0] as HTMLInputElement;
    const endInput = inputs[1] as HTMLInputElement;

    assert.equal(track.hidden, false);
    assert.equal(endInput.hidden, false);
    assert.equal(startInput.getAttribute('aria-label'), 'Range start');
    assert.equal(endInput.getAttribute('aria-label'), 'Range end');

    // Inverted initial values (80 > 30) clamp to [30, 80]
    assert.equal(startInput.value, '30');
    assert.equal(endInput.value, '80');
    assert.equal(
      rangeBox.style.getPropertyValue('--a2ui-slider-fill-start'),
      'calc(var(--a2ui-slider-thumb-s) / 2 + 0.3 * (100% - var(--a2ui-slider-thumb-s)))',
    );
    assert.equal(
      rangeBox.style.getPropertyValue('--a2ui-slider-fill-end'),
      'calc(var(--a2ui-slider-thumb-s) / 2 + 0.8 * (100% - var(--a2ui-slider-thumb-s)))',
    );

    // Dragging startInput on an inverted initial range ({low: 80, high: 30}) normalizes both endpoints
    startInput.value = '35';
    startInput.dispatchEvent(new env.dom.window.Event('input'));
    assert.equal(processor.model.getSurface(surfaceId)!.dataModel.get('/low'), 35);
    assert.equal(processor.model.getSurface(surfaceId)!.dataModel.get('/high'), 80);
    assert.equal(startInput.value, '35');
    assert.equal(endInput.value, '80');

    // Normalize data model to [20, 70] then test crossover clamping in both directions
    updateData('/low', 20);
    updateData('/high', 70);

    startInput.value = '95';
    startInput.dispatchEvent(new env.dom.window.Event('input'));
    assert.equal(startInput.value, '70');
    assert.equal(processor.model.getSurface(surfaceId)!.dataModel.get('/low'), 70);

    endInput.value = '10';
    endInput.dispatchEvent(new env.dom.window.Event('input'));
    assert.equal(endInput.value, '70');
    assert.equal(processor.model.getSurface(surfaceId)!.dataModel.get('/high'), 70);

    endInput.dispatchEvent(new env.dom.window.Event('change'));
    await flushTick();
    assert.equal(actions.length, 1);
    assert.equal(actions[0].name, 'range_changed');
  });

  it('supports vertical orientation, size, affixes, activeTrackColor, and disabled', () => {
    const {rootEl, updateComponents} = env.mountSurface([
      {
        id: 'root',
        component: 'Slider',
        variant: 'range',
        orientation: 'vertical',
        size: 'large',
        leadingIcon: 'sys-icon-minus',
        leadingText: 'Min',
        trailingText: 'Max',
        trailingIcon: 'sys-icon-plus',
        activeTrackColor: 'sys-color-primary',
        disabled: true,
      },
    ]);

    const wrap = rootEl.querySelector('.a2ui-f-slider-wrap') as HTMLElement;
    const inputs = rootEl.querySelectorAll('input[type="range"]');
    const startInput = inputs[0] as HTMLInputElement;
    const endInput = inputs[1] as HTMLInputElement;
    const affixes = rootEl.querySelectorAll('.a2ui-f-affix');

    assert.equal(wrap.getAttribute('data-orientation'), 'vertical');
    assert.equal(wrap.getAttribute('data-f-size'), 'large');
    assert.equal(startInput.getAttribute('aria-orientation'), 'vertical');
    assert.equal(endInput.getAttribute('aria-orientation'), 'vertical');
    assert.equal(startInput.getAttribute('aria-label'), 'Range start');
    assert.equal(startInput.disabled, true);
    assert.equal(endInput.disabled, true);
    assert.equal(
      wrap.style.getPropertyValue('--a2ui-slider-color'),
      'var(--a2ui-sys-color-primary)',
    );

    assert.equal((affixes[0] as HTMLElement).hidden, false);
    assert.ok(affixes[0].querySelector('svg[data-icon-name="sys-icon-minus"]'));
    assert.equal(affixes[0].textContent, 'Min');

    assert.equal((affixes[1] as HTMLElement).hidden, false);
    assert.equal(affixes[1].textContent, 'Max');
    assert.ok(affixes[1].querySelector('svg[data-icon-name="sys-icon-plus"]'));

    updateComponents([
      {
        id: 'root',
        component: 'Slider',
        variant: 'standard',
        orientation: 'horizontal',
        activeTrackColor: {lightMode: '#112233', darkMode: '#abcdef'},
      },
    ]);

    assert.equal(wrap.getAttribute('data-orientation'), 'horizontal');
    assert.equal(startInput.hasAttribute('aria-orientation'), false);
    assert.equal(startInput.hasAttribute('aria-label'), false);
    assert.equal(startInput.disabled, false);
    assert.equal((affixes[0] as HTMLElement).hidden, true);
    assert.equal((affixes[1] as HTMLElement).hidden, true);
    assert.equal(
      wrap.style.getPropertyValue('--a2ui-slider-color'),
      'light-dark(#112233, #abcdef)',
    );
  });

  it('honors @accessibility label override and displays @checks validation errors', () => {
    const {rootEl, updateData} = env.mountSurface(
      [
        {
          id: 'root',
          component: 'Slider',
          variant: 'range',
          value: {'@path': '/val'},
          endValue: 100,
          '@accessibility': {label: 'Minimum threshold'},
          '@checks': [
            {
              condition: {'@call': 'numeric', args: {value: {'@path': '/val'}, min: 10, max: 100}},
              message: 'Must be at least 10',
            },
          ],
        },
      ],
      {val: 5},
    );

    const inputs = rootEl.querySelectorAll('input[type="range"]');
    const startInput = inputs[0] as HTMLInputElement;
    const endInput = inputs[1] as HTMLInputElement;
    const errorEl = rootEl.querySelector('.a2ui-f-error') as HTMLElement;

    assert.equal(startInput.getAttribute('aria-label'), 'Minimum threshold');
    assert.equal(errorEl.hidden, false);
    assert.equal(errorEl.textContent, 'Must be at least 10');
    assert.equal(startInput.getAttribute('aria-invalid'), 'true');
    assert.ok(startInput.getAttribute('aria-describedby')?.includes(errorEl.id));
    assert.equal(endInput.getAttribute('aria-invalid'), 'true');
    assert.equal(endInput.getAttribute('aria-describedby'), errorEl.id);

    updateData('/val', 25);
    assert.equal(errorEl.hidden, true);
    assert.equal(startInput.hasAttribute('aria-invalid'), false);
    assert.equal(startInput.hasAttribute('aria-describedby'), false);
    assert.equal(endInput.hasAttribute('aria-invalid'), false);
    assert.equal(endInput.hasAttribute('aria-describedby'), false);
  });

  it('normalizes inverted range endpoints when dragging endInput', () => {
    const {rootEl, processor, surfaceId} = env.mountSurface(
      [
        {
          id: 'root',
          component: 'Slider',
          variant: 'range',
          min: 0,
          max: 100,
          value: {'@path': '/low'},
          endValue: {'@path': '/high'},
        },
      ],
      {low: 80, high: 30},
    );

    const inputs = rootEl.querySelectorAll('input[type="range"]');
    const startInput = inputs[0] as HTMLInputElement;
    const endInput = inputs[1] as HTMLInputElement;
    const dm = processor.model.getSurface(surfaceId)!.dataModel;

    assert.equal(startInput.value, '30');
    assert.equal(endInput.value, '80');

    endInput.value = '75';
    endInput.dispatchEvent(new env.dom.window.Event('input'));
    assert.equal(dm.get('/low'), 30);
    assert.equal(dm.get('/high'), 75);
    assert.equal(startInput.value, '30');
    assert.equal(endInput.value, '75');
  });

  it('falls back safely when step <= 0 or min >= max', () => {
    const {rootEl, updateComponents} = env.mountSurface([
      {
        id: 'root',
        component: 'Slider',
        variant: 'discrete',
        min: 50,
        max: 50,
        step: 0,
      },
    ]);

    const wrap = rootEl.querySelector('.a2ui-f-slider-wrap') as HTMLElement;
    const startInput = rootEl.querySelector('input[type="range"]') as HTMLInputElement;
    assert.equal(startInput.step, '10');
    assert.equal(wrap.style.getPropertyValue('--a2ui-slider-step-pct'), '');
    assert.equal(startInput.style.getPropertyValue('--a2ui-slider-fill-end'), '0%');

    updateComponents([
      {
        id: 'root',
        component: 'Slider',
        variant: 'standard',
        min: 100,
        max: 20,
        step: -5,
      },
    ]);
    assert.equal(startInput.step, '1');
    assert.equal(startInput.style.getPropertyValue('--a2ui-slider-fill-end'), '0%');
  });

  it('picks a default step that fits the range', () => {
    const {rootEl, updateComponents} = env.mountSurface([{id: 'root', component: 'Slider'}]);
    const startInput = rootEl.querySelector('input[type="range"]') as HTMLInputElement;

    for (const {variant, min, max, step} of [
      {variant: 'standard', min: 0, max: 100, step: '1'},
      {variant: 'standard', min: 1, max: 5, step: '1'},
      {variant: 'standard', min: 0, max: 1, step: 'any'},
      {variant: 'range', min: 0, max: 2.5, step: 'any'},
      {variant: 'discrete', min: 0, max: 100, step: '10'},
      {variant: 'discrete', min: 1, max: 5, step: '1'},
      {variant: 'discrete', min: 0, max: 1, step: '0.1'},
      // Float error in max - min must not leak into the step.
      {variant: 'standard', min: 0.3, max: 2.3, step: '1'},
      {variant: 'discrete', min: 0.1, max: 0.4, step: '0.03'},
    ]) {
      updateComponents([{id: 'root', component: 'Slider', variant, min, max}]);
      assert.equal(startInput.step, step, `${variant} ${min}-${max}`);
    }
  });

  it('syncs data model on programmatic change event without a preceding input event before dispatching action', async () => {
    const {rootEl, processor, surfaceId, actions} = env.mountSurface(
      [
        {
          id: 'root',
          component: 'Slider',
          min: 0,
          max: 100,
          value: {'@path': '/volume'},
          action: {event: {name: 'volume_committed', context: {v: {'@path': '/volume'}}}},
        },
      ],
      {volume: 20},
    );

    const startInput = rootEl.querySelector('input[type="range"]') as HTMLInputElement;
    startInput.value = '65';
    startInput.dispatchEvent(new env.dom.window.Event('change'));
    await flushTick();

    assert.equal(processor.model.getSurface(surfaceId)!.dataModel.get('/volume'), 65);
    assert.equal(actions.length, 1);
    assert.equal(actions[0].name, 'volume_committed');
    assert.deepEqual(actions[0].context, {v: 65});
  });
});

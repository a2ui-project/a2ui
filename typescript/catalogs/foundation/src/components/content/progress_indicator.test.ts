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

import {type FoundationTestEnv, setupFoundationTestEnv} from '../testing/harness.js';

const CIRC_RADIUS = 14;
const CIRC_CIRCUMFERENCE = 2 * Math.PI * CIRC_RADIUS;

describe('ProgressIndicator (a2ui-foundation-progress-indicator)', () => {
  let env: FoundationTestEnv;

  before(async () => {
    env = await setupFoundationTestEnv();
  });

  afterEach(() => {
    env.cleanupAll();
  });

  after(() => {
    env.teardown();
  });

  it('renders linear determinate progress bar with clamped value, ARIA attributes, and reactive updates', () => {
    const {rootEl, updateData} = env.mountSurface(
      [{id: 'root', component: 'ProgressIndicator', value: {'@path': '/pct'}}],
      {pct: 42},
    );

    let track = rootEl.querySelector('.a2ui-f-progress-linear') as HTMLDivElement;
    let bar = rootEl.querySelector('.a2ui-f-progress-linear-bar') as HTMLSpanElement;
    assert.ok(track);
    assert.ok(bar);
    assert.equal(track.getAttribute('role'), 'progressbar');
    assert.equal(track.getAttribute('aria-valuemin'), '0');
    assert.equal(track.getAttribute('aria-valuemax'), '100');
    assert.equal(track.getAttribute('aria-valuenow'), '42');
    assert.equal(track.getAttribute('data-indeterminate'), 'false');
    assert.equal(bar.style.width, '42%');

    // Values below 0 clamp to 0%.
    updateData('/pct', -15);
    track = rootEl.querySelector('.a2ui-f-progress-linear') as HTMLDivElement;
    bar = rootEl.querySelector('.a2ui-f-progress-linear-bar') as HTMLSpanElement;
    assert.equal(track.getAttribute('aria-valuenow'), '0');
    assert.equal(bar.style.width, '0%');

    // Values above 100 clamp to 100%.
    updateData('/pct', 180);
    track = rootEl.querySelector('.a2ui-f-progress-linear') as HTMLDivElement;
    bar = rootEl.querySelector('.a2ui-f-progress-linear-bar') as HTMLSpanElement;
    assert.equal(track.getAttribute('aria-valuenow'), '100');
    assert.equal(bar.style.width, '100%');

    // Non-finite values fall back to 0%.
    updateData('/pct', Number.NaN);
    track = rootEl.querySelector('.a2ui-f-progress-linear') as HTMLDivElement;
    bar = rootEl.querySelector('.a2ui-f-progress-linear-bar') as HTMLSpanElement;
    assert.equal(track.getAttribute('aria-valuenow'), '0');
    assert.equal(bar.style.width, '0%');
  });

  it('renders linear indeterminate without aria-valuenow and sets data-indeterminate="true"', () => {
    const {rootEl} = env.mountSurface([
      {
        id: 'root',
        component: 'ProgressIndicator',
        variant: 'linear',
        behavior: 'indeterminate',
        value: 50,
      },
    ]);

    const track = rootEl.querySelector('.a2ui-f-progress-linear') as HTMLDivElement;
    const bar = rootEl.querySelector('.a2ui-f-progress-linear-bar') as HTMLSpanElement;
    assert.ok(track);
    assert.equal(track.getAttribute('role'), 'progressbar');
    assert.equal(track.getAttribute('data-indeterminate'), 'true');
    assert.equal(track.hasAttribute('aria-valuenow'), false);
    assert.equal(bar.style.width, '');
  });

  it('renders circular determinate SVG with stroke-dashoffset matching clamped value', () => {
    const {rootEl, updateData} = env.mountSurface(
      [
        {
          id: 'root',
          component: 'ProgressIndicator',
          variant: 'circular',
          behavior: 'determinate',
          value: {'@path': '/pct'},
        },
      ],
      {pct: 25},
    );

    const checkOffset = (expectedPct: number) => {
      const svg = rootEl.querySelector('svg.a2ui-f-progress-circular') as SVGSVGElement;
      assert.ok(svg);
      assert.equal(svg.getAttribute('role'), 'progressbar');
      assert.equal(svg.getAttribute('aria-valuemin'), '0');
      assert.equal(svg.getAttribute('aria-valuemax'), '100');
      assert.equal(svg.getAttribute('aria-valuenow'), String(expectedPct));
      assert.equal(svg.getAttribute('data-indeterminate'), 'false');

      const circles = svg.querySelectorAll('circle');
      assert.equal(circles.length, 2);
      const fgCircle = circles[1];
      assert.equal(fgCircle.getAttribute('stroke-dasharray'), String(CIRC_CIRCUMFERENCE));
      const expectedOffset = CIRC_CIRCUMFERENCE * (1 - expectedPct / 100);
      assert.ok(
        Math.abs(Number(fgCircle.getAttribute('stroke-dashoffset')) - expectedOffset) < 1e-6,
      );
    };

    checkOffset(25);
    updateData('/pct', 100);
    checkOffset(100);
    updateData('/pct', 150);
    checkOffset(100);
  });

  it('renders circular indeterminate spinner without aria-valuenow and 35% arc offset', () => {
    const {rootEl} = env.mountSurface([
      {
        id: 'root',
        component: 'ProgressIndicator',
        variant: 'circular',
        behavior: 'indeterminate',
      },
    ]);

    const svg = rootEl.querySelector('svg.a2ui-f-progress-circular') as SVGSVGElement;
    assert.ok(svg);
    assert.equal(svg.getAttribute('role'), 'progressbar');
    assert.equal(svg.getAttribute('data-indeterminate'), 'true');
    assert.equal(svg.hasAttribute('aria-valuenow'), false);

    const fgCircle = svg.querySelectorAll('circle')[1];
    const expectedOffset = CIRC_CIRCUMFERENCE * (1 - 35 / 100);
    assert.ok(Math.abs(Number(fgCircle.getAttribute('stroke-dashoffset')) - expectedOffset) < 1e-6);
  });

  it('sets and clears --a2ui-progress-color for semantic tokens and CustomColor', () => {
    const {rootEl, updateComponents} = env.mountSurface([
      {
        id: 'root',
        component: 'ProgressIndicator',
        value: 60,
        indicatorColor: 'sys-color-success',
      },
    ]);

    assert.equal(
      rootEl.style.getPropertyValue('--a2ui-progress-color'),
      'var(--a2ui-sys-color-success)',
    );

    updateComponents([
      {
        id: 'root',
        component: 'ProgressIndicator',
        value: 60,
        indicatorColor: {lightMode: '#ef4444', darkMode: '#f87171'},
      },
    ]);
    assert.equal(
      rootEl.style.getPropertyValue('--a2ui-progress-color'),
      'light-dark(#ef4444, #f87171)',
    );

    updateComponents([{id: 'root', component: 'ProgressIndicator', value: 60}]);
    assert.equal(rootEl.style.getPropertyValue('--a2ui-progress-color'), '');
  });

  it('forwards v1.0 @accessibility label to the progressbar element for both variants', () => {
    const {rootEl, updateComponents} = env.mountSurface([
      {
        id: 'root',
        component: 'ProgressIndicator',
        variant: 'linear',
        value: 40,
        '@accessibility': {label: 'Upload progress'},
      },
    ]);

    const linearBar = rootEl.querySelector('[role="progressbar"]') as HTMLElement;
    assert.equal(linearBar.getAttribute('aria-label'), 'Upload progress');

    updateComponents([
      {
        id: 'root',
        component: 'ProgressIndicator',
        variant: 'circular',
        behavior: 'indeterminate',
        '@accessibility': {label: 'Loading results'},
      },
    ]);

    const circularSvg = rootEl.querySelector('svg[role="progressbar"]') as SVGSVGElement;
    assert.equal(circularSvg.getAttribute('aria-label'), 'Loading results');
  });

  it('preserves DOM node identity across value updates for linear and circular variants', () => {
    const linear = env.mountSurface(
      [{id: 'root', component: 'ProgressIndicator', variant: 'linear', value: {'@path': '/pct'}}],
      {pct: 20},
    );
    const initialTrack = linear.rootEl.querySelector('.a2ui-f-progress-linear');
    const initialBar = linear.rootEl.querySelector('.a2ui-f-progress-linear-bar');
    linear.updateData('/pct', 75);
    assert.strictEqual(linear.rootEl.querySelector('.a2ui-f-progress-linear'), initialTrack);
    assert.strictEqual(linear.rootEl.querySelector('.a2ui-f-progress-linear-bar'), initialBar);
    assert.equal((initialBar as HTMLSpanElement).style.width, '75%');

    const circular = env.mountSurface(
      [{id: 'root', component: 'ProgressIndicator', variant: 'circular', value: {'@path': '/pct'}}],
      {pct: 30},
    );
    const initialSvg = circular.rootEl.querySelector('svg.a2ui-f-progress-circular');
    const initialFg = initialSvg?.querySelectorAll('circle')[1];
    circular.updateData('/pct', 80);
    assert.strictEqual(circular.rootEl.querySelector('svg.a2ui-f-progress-circular'), initialSvg);
    assert.strictEqual(initialSvg?.querySelectorAll('circle')[1], initialFg);
    assert.equal(initialSvg?.getAttribute('aria-valuenow'), '80');
  });
});

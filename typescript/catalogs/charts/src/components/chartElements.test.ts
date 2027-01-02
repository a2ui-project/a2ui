/*
 * Copyright 2026 Google LLC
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

import * as assert from 'node:assert';
import {describe, it} from 'node:test';

import {lineChartToVegaSpec, pieChartToVegaSpec} from './chartElements.js';

describe('lineChartToVegaSpec', () => {
  it('flattens series into long-form values with a temporal x axis', () => {
    const spec = lineChartToVegaSpec({
      title: 'Revenue',
      xLabel: 'Month',
      yLabel: 'MYR',
      series: [
        {
          name: '2026',
          points: [
            {x: '2026-01', y: 120},
            {x: '2026-02', y: 150},
          ],
        },
        {name: '2025', points: [{x: '2025-01', y: 90}]},
      ],
    });
    assert.strictEqual(spec['title'], 'Revenue');
    assert.deepStrictEqual(spec['data'], {
      values: [
        {x: '2026-01', y: 120, series: '2026'},
        {x: '2026-02', y: 150, series: '2026'},
        {x: '2025-01', y: 90, series: '2025'},
      ],
    });
    assert.strictEqual(spec['mark'], 'line');
    const encoding = spec['encoding'] as Record<string, Record<string, unknown>>;
    assert.deepStrictEqual(encoding['x'], {field: 'x', type: 'temporal', title: 'Month'});
    assert.deepStrictEqual(encoding['y'], {field: 'y', type: 'quantitative', title: 'MYR'});
    assert.deepStrictEqual(encoding['color'], {field: 'series', type: 'nominal'});
  });

  it('maps xType ordinal and quantitative', () => {
    const series = [{name: 's', points: [{x: 'A', y: 1}]}];
    const ordinal = lineChartToVegaSpec({series, xType: 'ordinal'});
    assert.strictEqual(
      (ordinal['encoding'] as Record<string, Record<string, unknown>>)['x']['type'],
      'nominal',
    );
    const quantitative = lineChartToVegaSpec({
      series: [{name: 's', points: [{x: 1, y: 2}]}],
      xType: 'quantitative',
    });
    assert.strictEqual(
      (quantitative['encoding'] as Record<string, Record<string, unknown>>)['x']['type'],
      'quantitative',
    );
  });

  it('draws points when showPoints is true and honors a single series color', () => {
    const spec = lineChartToVegaSpec({
      series: [{name: 's', color: '#FF0000', points: [{x: '2026-01', y: 1}]}],
      showPoints: true,
    });
    assert.deepStrictEqual(spec['mark'], {type: 'line', point: true});
    assert.deepStrictEqual((spec['encoding'] as Record<string, Record<string, unknown>>)['color'], {
      value: '#FF0000',
    });
  });

  it('drops invalid points and series', () => {
    const spec = lineChartToVegaSpec({
      series: [
        {name: 'ok', points: [{x: '2026-01', y: 1}, {x: 'bad', y: 'nope'}, {y: 2}]},
        {points: []},
        'garbage',
      ],
    });
    assert.deepStrictEqual(spec['data'], {values: [{x: '2026-01', y: 1, series: 'ok'}]});
  });
});

describe('pieChartToVegaSpec', () => {
  it('builds an arc mark with a theta encoding', () => {
    const spec = pieChartToVegaSpec({
      title: 'Spend',
      slices: [
        {name: 'Fuel', value: 42},
        {name: 'Labour', value: 35},
      ],
    });
    assert.strictEqual(spec['title'], 'Spend');
    assert.deepStrictEqual(spec['mark'], {type: 'arc'});
    const encoding = spec['encoding'] as Record<string, Record<string, unknown>>;
    assert.deepStrictEqual(encoding['theta'], {field: 'value', type: 'quantitative'});
    assert.deepStrictEqual(encoding['color'], {field: 'name', type: 'nominal'});
    assert.deepStrictEqual(encoding['text'], {
      field: 'value',
      type: 'quantitative',
      format: '.1%',
      aggregate: 'fraction',
    });
  });

  it('renders a donut when donut is true and drops labels when showLabels is false', () => {
    const spec = pieChartToVegaSpec({
      slices: [{name: 'A', value: 1}],
      donut: true,
      showLabels: false,
    });
    assert.deepStrictEqual(spec['mark'], {type: 'arc', innerRadius: 60});
    assert.strictEqual('text' in (spec['encoding'] as Record<string, unknown>), false);
  });

  it('drops invalid and negative slices', () => {
    const spec = pieChartToVegaSpec({
      slices: [{name: 'A', value: 1}, {name: 'B', value: -5}, {name: 'C'}, {value: 3}],
    });
    assert.deepStrictEqual(spec['data'], {values: [{name: 'A', value: 1}]});
  });
});

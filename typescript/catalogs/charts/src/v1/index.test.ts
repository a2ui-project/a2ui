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

import '../test/dom.js';

import * as assert from 'node:assert';
import {describe, it} from 'node:test';

import {Catalog} from '@a2ui/web_core/v1_0';

import catalogJson from './catalog.json' with {type: 'json'};
import {
  A2uiLineChartV1,
  A2uiPieChartV1,
  CHARTS_V1_CATALOG_ID,
  chartsV1Catalog,
  LineChartV1Api,
  PieChartV1Api,
} from './index.js';

describe('Charts v1.0 catalog', () => {
  it('serializes to the canonical catalogs/charts/v1/catalog.json', () => {
    assert.deepStrictEqual(chartsV1Catalog.toJson(), catalogJson);
  });

  it('round-trips the canonical schema through Catalog.fromJson', () => {
    const loaded = Catalog.fromJson(catalogJson);
    assert.strictEqual(loaded.id, CHARTS_V1_CATALOG_ID);
    assert.strictEqual(loaded.protocolVersion, '1.0');
    assert.deepStrictEqual(loaded.toJson(), catalogJson);
  });

  it('validates LineChart properties', () => {
    const parse = (props: unknown) => LineChartV1Api.schema.safeParse(props).success;
    assert.strictEqual(parse({series: [{name: 's', points: [{x: '2026-01', y: 1}]}]}), true);
    assert.strictEqual(parse({series: {'@path': '/revenue'}}), true);
    assert.strictEqual(parse({series: [], xType: 'temporal'}), true);
    assert.strictEqual(parse({}), false);
    assert.strictEqual(parse({series: 'nope'}), false);
    assert.strictEqual(parse({series: [], bogus: 1}), false);
  });

  it('validates PieChart properties', () => {
    const parse = (props: unknown) => PieChartV1Api.schema.safeParse(props).success;
    assert.strictEqual(parse({slices: [{name: 'A', value: 1}]}), true);
    assert.strictEqual(parse({slices: {'@path': '/spend'}, donut: true}), true);
    assert.strictEqual(parse({slices: [{name: 'A', value: -1}]}), false);
    assert.strictEqual(parse({}), false);
  });

  it('exposes the chart elements', () => {
    assert.strictEqual(A2uiLineChartV1.name, 'LineChart');
    assert.strictEqual(A2uiLineChartV1.tagName, 'a2ui-line-chart');
    assert.strictEqual(A2uiPieChartV1.name, 'PieChart');
    assert.strictEqual(A2uiPieChartV1.tagName, 'a2ui-pie-chart');
    assert.strictEqual(chartsV1Catalog.components.get('LineChart'), A2uiLineChartV1);
    assert.strictEqual(chartsV1Catalog.components.get('PieChart'), A2uiPieChartV1);
  });
});

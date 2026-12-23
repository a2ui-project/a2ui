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

import {vegachartV1Catalog} from '@a2ui/catalog-vegachart/v1';
import {waitForA2uiSurface} from '@a2ui/storybook-addon/testing';
import {createCatalogStoryHelpers} from '@a2ui/storybook-addon-web-components';
import type {Meta, StoryObj} from '@storybook/web-components-vite';
import {expect} from 'storybook/test';

import {
  CHANNEL_DONUT_SPEC,
  COMPUTE_AREA_SPEC,
  LATENCY_LINE_SPEC,
  MODEL_SCATTER_SPEC,
  REGIONAL_FACET_SPEC,
  REVENUE_BAR_SPEC,
  TRAFFIC_HEATMAP_SPEC,
} from './chart-specs.js';

const vegaStories = createCatalogStoryHelpers({catalog: vegachartV1Catalog});

const meta: Meta = {
  title: 'Charts/VegaChart',
  tags: ['autodocs'],
  ...vegaStories.componentMeta({
    component: 'VegaChart',
    surfaceId: 'vegachart-story',
    args: {spec: REVENUE_BAR_SPEC, height: 320},
  }),
};

export default meta;

export const BarChart: StoryObj = {
  parameters: vegaStories.storyDocs(
    'Grouped quarterly revenue bar chart with rounded top corners, formatted currency axis, and hover tooltips.',
  ),
  play: async ({canvasElement}) => {
    const a2ui = await waitForA2uiSurface(canvasElement);
    const svg = await a2ui.waitForElement<SVGSVGElement>('a2ui-vega-chart svg.marks');
    const rect = svg.getBoundingClientRect();
    await expect(rect.width).toBeGreaterThan(100);
    await expect(rect.height).toBeGreaterThan(100);
    await expect(svg.textContent).toContain('Quarterly Revenue by Region');
  },
};

export const MultiSeriesLine: StoryObj = {
  parameters: vegaStories.storyDocs(
    'Multi-year latency percentiles line chart showcasing automatic `%b` to `%b %Y` temporal axis rewriting and `-45°` labels.',
  ),
  args: {
    spec: LATENCY_LINE_SPEC,
    height: 320,
  },
  play: async ({canvasElement}) => {
    const a2ui = await waitForA2uiSurface(canvasElement);
    const svg = await a2ui.waitForElement<SVGSVGElement>('a2ui-vega-chart svg.marks');
    await expect(svg.textContent).toContain('2025');
    await expect(svg.textContent).toContain('2026');
  },
};

export const ScatterPlot: StoryObj = {
  parameters: vegaStories.storyDocs(
    'Model quality versus latency bubble chart encoding throughput as circle size and tier as color with multi-field tooltips.',
  ),
  args: {
    spec: MODEL_SCATTER_SPEC,
    height: 340,
  },
};

export const StackedArea: StoryObj = {
  parameters: vegaStories.storyDocs(
    'Smooth stacked area chart displaying monthly GPU compute hours broken down by workload category.',
  ),
  args: {
    spec: COMPUTE_AREA_SPEC,
    height: 320,
  },
};

export const Heatmap: StoryObj = {
  parameters: vegaStories.storyDocs(
    'Two-dimensional weekday-by-hour traffic heatmap using rounded rect marks and a sequential teal-blue color scale.',
  ),
  args: {
    spec: TRAFFIC_HEATMAP_SPEC,
    height: 300,
  },
};

export const DonutChart: StoryObj = {
  parameters: vegaStories.storyDocs(
    'Proportional donut chart rendered with arc marks, inner radius, padding angles, and interactive channel tooltips.',
  ),
  args: {
    spec: CHANNEL_DONUT_SPEC,
    height: 300,
  },
};

export const FacetedSmallMultiples: StoryObj = {
  parameters: vegaStories.storyDocs(
    'Three-column faceted regional bar chart demonstrating automatic subplot sizing (`autosize: pad`) for `encoding.facet` specs.',
  ),
  args: {
    spec: REGIONAL_FACET_SPEC,
    height: 220,
  },
  play: async ({canvasElement}) => {
    const a2ui = await waitForA2uiSurface(canvasElement);
    const svg = await a2ui.waitForElement<SVGSVGElement>('a2ui-vega-chart svg.marks');
    const rect = svg.getBoundingClientRect();
    await expect(rect.width).toBeGreaterThan(100);
    await expect(svg.textContent).toContain('Americas');
    await expect(svg.textContent).toContain('EMEA');
    await expect(svg.textContent).toContain('APAC');
  },
};

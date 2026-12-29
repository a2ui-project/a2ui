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

import {FOUNDATION_V1_CATALOG_ID} from '@a2ui/catalog-foundation';
import {VEGACHART_V1_CATALOG_ID} from '@a2ui/catalog-vegachart/v1';
import {a2uiStoryParameters} from '@a2ui/storybook-addon';
import {waitForA2uiSurface} from '@a2ui/storybook-addon/testing';
import {renderA2uiSurface} from '@a2ui/storybook-addon-web-components';
import type {Meta, StoryObj} from '@storybook/web-components-vite';
import {expect, userEvent} from 'storybook/test';

import {CHANNEL_DONUT_SPEC, LATENCY_LINE_SPEC, REVENUE_BAR_SPEC} from './chart-specs.js';

interface PresetOption {
  id: string;
  label: string;
  spec: Record<string, unknown>;
}

const CHART_PRESETS: readonly PresetOption[] = [
  {id: 'preset_bar', label: 'Revenue Bars', spec: REVENUE_BAR_SPEC},
  {id: 'preset_line', label: 'Latency Lines', spec: LATENCY_LINE_SPEC},
  {id: 'preset_donut', label: 'Traffic Donut', spec: CHANNEL_DONUT_SPEC},
];

const DASHBOARD_COMPONENTS: readonly unknown[] = [
  {
    id: 'root',
    component: 'Card',
    title: 'Live Telemetry Explorer',
    subtitle:
      'Multi-catalog v1.0 surface combining @a2ui/catalog-foundation controls with @a2ui/catalog-vegachart',
    variant: 'outlined',
    spacing: 'medium',
    padding: 'roomy',
    children: ['dashboard_col'],
  },
  {
    id: 'dashboard_col',
    component: 'Column',
    spacing: 'medium',
    children: ['controls_row', 'height_col', 'chart_view', 'footer_row'],
  },
  {
    id: 'controls_row',
    component: 'Row',
    justify: 'spaceBetween',
    align: 'center',
    spacing: 'medium',
    children: ['controls_label', 'chart_switcher'],
  },
  {
    id: 'controls_label',
    component: 'Text',
    text: 'Visualization',
    textStyle: 'sys-typescale-label',
  },
  {
    id: 'chart_switcher',
    component: 'ButtonGroup',
    variant: 'connected',
    children: CHART_PRESETS.map(preset => preset.id),
  },
  ...CHART_PRESETS.map(preset => ({
    id: preset.id,
    component: 'Button',
    labelText: preset.label,
    variant: 'outlined',
    selected: {
      '@call': 'equals',
      args: {a: {'@path': '/chartSpec/title'}, b: preset.spec['title']},
    },
    action: {
      functionCall: {
        '@call': 'setValue',
        args: {path: '/chartSpec', value: preset.spec},
      },
    },
  })),
  {
    id: 'height_col',
    component: 'Column',
    spacing: 'small',
    children: ['height_header', 'height_slider'],
  },
  {
    id: 'height_header',
    component: 'Row',
    justify: 'spaceBetween',
    align: 'center',
    children: ['height_label', 'height_value'],
  },
  {
    id: 'height_label',
    component: 'Text',
    text: 'Chart height',
    textStyle: 'sys-typescale-label',
  },
  {
    id: 'height_value',
    component: 'Text',
    text: {
      '@call': 'formatString',
      args: {value: '${/chartHeight}px'},
    },
    textStyle: 'sys-typescale-caption',
  },
  {
    id: 'height_slider',
    component: 'Slider',
    variant: 'discrete',
    min: 220,
    max: 460,
    step: 20,
    value: {'@path': '/chartHeight'},
    leadingText: '220px',
    trailingText: '460px',
    '@accessibility': {label: 'Chart height'},
  },
  {
    id: 'chart_view',
    component: 'VegaChart',
    catalogId: VEGACHART_V1_CATALOG_ID,
    spec: {'@path': '/chartSpec'},
    height: {'@path': '/chartHeight'},
  },
  {
    id: 'footer_row',
    component: 'Row',
    justify: 'end',
    children: ['export_btn'],
  },
  {
    id: 'export_btn',
    component: 'Button',
    labelText: 'Export Chart Spec',
    variant: 'filled',
    color: 'sys-color-brand',
    action: {
      event: {
        name: 'export_chart',
        context: {
          title: {'@path': '/chartSpec/title'},
          height: {'@path': '/chartHeight'},
          spec: {'@path': '/chartSpec'},
        },
      },
    },
  },
];

const PRESET_SPECS: Readonly<Record<string, Record<string, unknown>>> = {
  bar: REVENUE_BAR_SPEC,
  line: LATENCY_LINE_SPEC,
  donut: CHANNEL_DONUT_SPEC,
};

const meta: Meta = {
  title: 'Flows/Interactive Analytics Dashboard',
  tags: ['autodocs'],
  parameters: a2uiStoryParameters({
    docs: {
      description: {
        component:
          'Pure declarative multi-catalog A2UI v1.0 surface: Foundation ButtonGroup and Slider dynamically update VegaChart spec and height via the shared Data Model with zero custom host event glue.',
      },
    },
  }),
  argTypes: {
    chartPreset: {
      description: 'Initial visualization preset loaded into `/chartSpec`.',
      control: {
        type: 'inline-radio',
        labels: {bar: 'Revenue Bars', line: 'Latency Lines', donut: 'Traffic Donut'},
      },
      options: ['bar', 'line', 'donut'],
    },
    chartHeight: {
      description: 'Initial chart height in pixels bound to `/chartHeight`.',
      control: {type: 'range', min: 220, max: 460, step: 20},
    },
  },
  args: {
    chartPreset: 'bar',
    chartHeight: 320,
  },
  render: renderA2uiSurface({
    syncDataToArgs: {chartHeight: '/chartHeight'},
    buildMessages: args => {
      const rawHeight = args['chartHeight'];
      const chartHeight =
        typeof rawHeight === 'number' && Number.isFinite(rawHeight) && rawHeight > 0
          ? rawHeight
          : 320;
      const presetKey = typeof args['chartPreset'] === 'string' ? args['chartPreset'] : 'bar';
      const chartSpec = PRESET_SPECS[presetKey] ?? REVENUE_BAR_SPEC;

      return [
        {
          version: '1.0',
          createSurface: {
            surfaceId: 'vegachart-dashboard',
            catalogId: FOUNDATION_V1_CATALOG_ID,
          },
        },
        {
          version: '1.0',
          updateComponents: {
            surfaceId: 'vegachart-dashboard',
            components: [...DASHBOARD_COMPONENTS],
          },
        },
        {
          version: '1.0',
          updateDataModel: {
            surfaceId: 'vegachart-dashboard',
            path: '/',
            value: {chartSpec, chartHeight},
          },
        },
      ];
    },
  }),
};

export default meta;

export const Default: StoryObj = {
  parameters: {
    docs: {
      description: {
        story:
          'Starts on the quarterly revenue bar chart at 320px height; click preset buttons or drag the slider to update the chart live and dispatch `export_chart`.',
      },
    },
  },
  play: async ({canvasElement}) => {
    const a2ui = await waitForA2uiSurface(canvasElement);
    const initialSvg = await a2ui.waitForElement<SVGSVGElement>('a2ui-vega-chart svg.marks');
    await expect(initialSvg.textContent).toContain('Quarterly Revenue by Region');

    const latencyBtn = a2ui
      .queryAll<HTMLButtonElement>('a2ui-foundation-button button')
      .find(btn => btn.textContent?.includes('Latency Lines'));
    await expect(latencyBtn).toBeTruthy();
    await userEvent.click(latencyBtn!);
    await a2ui.waitForData<{chartSpec?: {title?: string}}>(
      d => d.chartSpec?.title === 'API Latency Percentiles (2025-2026)',
    );
    await a2ui.waitForElement<SVGSVGElement>('a2ui-vega-chart svg.marks');

    const sliderInput = a2ui.query<HTMLInputElement>('a2ui-foundation-slider input[type="range"]');
    await expect(sliderInput).toBeTruthy();
    sliderInput!.value = '420';
    sliderInput!.dispatchEvent(new Event('input', {bubbles: true}));
    await a2ui.waitForData<{chartHeight?: number}>(d => d.chartHeight === 420);

    const exportBtn = a2ui
      .queryAll<HTMLButtonElement>('a2ui-foundation-button button')
      .find(btn => btn.textContent?.includes('Export Chart Spec'));
    await expect(exportBtn).toBeTruthy();
    await userEvent.click(exportBtn!);

    const action = await a2ui.waitForAction('export_chart');
    await expect(action.payload).toMatchObject({
      title: 'API Latency Percentiles (2025-2026)',
      height: 420,
    });

    // Restore initial preset and height so the preview stays at its defaults.
    sliderInput!.value = '320';
    sliderInput!.dispatchEvent(new Event('input', {bubbles: true}));
    await a2ui.waitForData<{chartHeight?: number}>(d => d.chartHeight === 320);

    const revenueBtn = a2ui
      .queryAll<HTMLButtonElement>('a2ui-foundation-button button')
      .find(btn => btn.textContent?.includes('Revenue Bars'));
    await expect(revenueBtn).toBeTruthy();
    await userEvent.click(revenueBtn!);
    await a2ui.waitForData<{chartSpec?: {title?: string}}>(
      d => d.chartSpec?.title === 'Quarterly Revenue by Region',
    );
  },
};

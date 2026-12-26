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

/**
 * A2UI Charts catalog for protocol v1.0.
 *
 * Matches `catalogs/charts/v1/catalog.json`.
 */

import {z} from 'zod';

import {
  Catalog,
  type ComponentApi,
  DataBindingSchema,
  DynamicBooleanSchema,
  DynamicNumberSchema,
  DynamicStringSchema,
  spec,
} from '@a2ui/web_core/v1_0';

import {A2uiLineChartElement, A2uiPieChartElement} from '../components/chartElements.js';
import {
  CHART_DEF_MODELS,
  LineSeriesListSchema,
  PieSliceListSchema,
} from '../components/chartSchemas.js';

/** Catalog ID of the A2UI Charts catalog (protocol v1.0). */
export const CHARTS_V1_CATALOG_ID =
  'https://a2ui.org/specification/v1_0/catalogs/charts/catalog.json';

const INSTRUCTIONS =
  'Use LineChart for trends over an ordered axis (time or sequence) and PieChart for parts of a whole. Bind `series` or `slices` to a data-model path when the data will update in place; inline the arrays for fixed data. Every numeric value must be a finite number. For chart types beyond line and pie, or for fully custom encodings, use the VegaChart catalog instead.';

/** Component API for `LineChart` (protocol v1.0). */
export const LineChartV1Api = {
  name: 'LineChart',
  schema: spec(
    z
      .object({
        title: DynamicStringSchema.describe(
          'REF:#/$defs/DynamicString|Optional chart title.',
        ).optional(),
        xLabel: DynamicStringSchema.describe(
          'REF:#/$defs/DynamicString|Optional label for the horizontal axis.',
        ).optional(),
        yLabel: DynamicStringSchema.describe(
          'REF:#/$defs/DynamicString|Optional label for the vertical axis.',
        ).optional(),
        xType: z
          .enum(['temporal', 'ordinal', 'quantitative'])
          .default('temporal')
          .describe(
            'How the horizontal axis values are interpreted. `temporal` sorts points chronologically and formats labels as dates; `ordinal` keeps array order; `quantitative` treats values as numbers.',
          )
          .optional(),
        series: z
          .union([LineSeriesListSchema, DataBindingSchema])
          .describe(
            'One or more named data series, inline or bound to a data-model path holding an array of series objects.',
          ),
        showPoints: DynamicBooleanSchema.describe(
          'REF:#/$defs/DynamicBoolean|When true, draws a marker at every point. Defaults to false.',
        ).optional(),
        height: DynamicNumberSchema.describe(
          'REF:#/$defs/DynamicNumber|Optional height of the chart in pixels. Defaults to 290.',
        ).optional(),
      })
      .describe(
        'Displays one or more lines traced through ordered points. Points within a series are drawn in array order; renderers should sort by `x` when `xType` is temporal.',
      )
      .strict(),
    {mixins: [], required: ['series']},
  ),
} satisfies ComponentApi;

/** Component API for `PieChart` (protocol v1.0). */
export const PieChartV1Api = {
  name: 'PieChart',
  schema: spec(
    z
      .object({
        title: DynamicStringSchema.describe(
          'REF:#/$defs/DynamicString|Optional chart title.',
        ).optional(),
        slices: z
          .union([PieSliceListSchema, DataBindingSchema])
          .describe(
            'The slices to display, inline or bound to a data-model path holding an array of slice objects.',
          ),
        donut: DynamicBooleanSchema.describe(
          'REF:#/$defs/DynamicBoolean|When true, renders a donut chart with a hollow center. Defaults to false.',
        ).optional(),
        showLabels: DynamicBooleanSchema.describe(
          'REF:#/$defs/DynamicBoolean|When true, labels each slice with its name and percentage. Defaults to true.',
        ).optional(),
        height: DynamicNumberSchema.describe(
          'REF:#/$defs/DynamicNumber|Optional height of the chart in pixels. Defaults to 290.',
        ).optional(),
      })
      .describe(
        "Displays a pie chart, or a donut chart when `donut` is true. Slice sizes are proportional to each slice's `value`; negative values are invalid.",
      )
      .strict(),
    {mixins: [], required: ['slices']},
  ),
} satisfies ComponentApi;

/** `LineChart` web component implementation (protocol v1.0). */
export const A2uiLineChartV1 = {
  ...LineChartV1Api,
  tagName: A2uiLineChartElement.tagName,
  element: A2uiLineChartElement,
};

/** `PieChart` web component implementation (protocol v1.0). */
export const A2uiPieChartV1 = {
  ...PieChartV1Api,
  tagName: A2uiPieChartElement.tagName,
  element: A2uiPieChartElement,
};

/** A2UI v1.0 catalog containing the `LineChart` and `PieChart` components. */
export const chartsV1Catalog = new Catalog<typeof A2uiLineChartV1 | typeof A2uiPieChartV1>(
  CHARTS_V1_CATALOG_ID,
  '1.0',
  [A2uiLineChartV1, A2uiPieChartV1],
  [],
  {
    schemaUri: 'https://json-schema.org/draft/2020-12/schema',
    schemaId: CHARTS_V1_CATALOG_ID,
    declaredProtocolVersion: '1.0',
    title: 'A2UI Charts Catalog',
    description:
      'Catalog for typed line and pie charts in A2UI surfaces. Declares LineChart and PieChart components that bind structured series data, so agents do not need to author a chart specification language for common charts.',
    instructions: INSTRUCTIONS,
    defModels: CHART_DEF_MODELS,
  },
);

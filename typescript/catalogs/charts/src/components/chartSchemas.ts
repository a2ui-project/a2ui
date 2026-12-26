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

import {z} from 'zod';

import {
  DataBindingSchema,
  DynamicBooleanSchema,
  DynamicNumberSchema,
  DynamicStringSchema,
  spec,
  specDef,
} from '@a2ui/web_core/v1_0';

/** A single point on a line. */
export const LinePointSchema = specDef(
  'LinePoint',
  z
    .object({
      x: z
        .union([z.string(), z.number()])
        .describe(
          "Horizontal position of the point. A date string such as '2026-01-15' when the chart's xType is temporal, a category label when ordinal, or a number when quantitative.",
        ),
      y: z.number().describe('Vertical value of the point.'),
    })
    .describe(
      "A single point on a line. `x` is a date string such as '2026-01-15' when the chart's xType is temporal, a category label when ordinal, or a number when quantitative.",
    )
    .strict(),
);

/** A named series of points drawn as one line. */
export const LineSeriesSchema = specDef(
  'LineSeries',
  z
    .object({
      name: z.string().describe('Series name, shown in the legend.'),
      color: z
        .string()
        .describe("Optional line color as a CSS color such as '#4285F4'.")
        .optional(),
      points: z.array(LinePointSchema).describe('Points in display order.'),
    })
    .describe('A named series of points drawn as one line.')
    .strict(),
);

/** An array of line series. */
export const LineSeriesListSchema = specDef(
  'LineSeriesList',
  z.array(LineSeriesSchema).describe('An array of line series.'),
);

/** A single slice of a pie chart. */
export const PieSliceSchema = specDef(
  'PieSlice',
  z
    .object({
      name: z.string().describe('Slice name, shown in the legend and label.'),
      value: z
        .number()
        .min(0)
        .describe('Slice magnitude. All slice values together define the whole.'),
      color: z
        .string()
        .describe("Optional slice color as a CSS color such as '#EA4335'.")
        .optional(),
    })
    .describe('A single slice of a pie chart.')
    .strict(),
);

/** An array of pie slices. */
export const PieSliceListSchema = specDef(
  'PieSliceList',
  z.array(PieSliceSchema).describe('An array of pie slices.'),
);

export const CHART_DEF_MODELS = [
  LinePointSchema,
  LineSeriesSchema,
  LineSeriesListSchema,
  PieSliceSchema,
  PieSliceListSchema,
] as const;

export {DataBindingSchema, DynamicBooleanSchema, DynamicNumberSchema, DynamicStringSchema, spec};

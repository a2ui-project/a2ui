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
 * A2UI Charts catalog.
 *
 * Import `@a2ui/catalog-charts/v0_9` or `@a2ui/catalog-charts/v1` for a
 * single protocol version. This root entry re-exports both.
 */

export {
  A2uiLineChartElement,
  A2uiPieChartElement,
  DEFAULT_HEIGHT,
  lineChartToVegaSpec,
  pieChartToVegaSpec,
  type LineChartPoint,
  type LineChartSeries,
  type LineChartXType,
  type PieChartSlice,
  type VegaEmbedFn,
  type VegaEmbedOptions,
  type VegaEmbedResult,
} from './components/chartElements.js';
export {
  A2uiLineChart,
  A2uiPieChart,
  CHARTS_CATALOG_ID,
  chartsCatalog,
  LineChartApi,
  PieChartApi,
} from './v0_9/index.js';
export {
  A2uiLineChartV1,
  A2uiPieChartV1,
  CHARTS_V1_CATALOG_ID,
  chartsV1Catalog,
  LineChartV1Api,
  PieChartV1Api,
} from './v1/index.js';

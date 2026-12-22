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

const VEGA_LITE_SCHEMA = 'https://vega.github.io/schema/vega-lite/v5.json';

/** Grouped bar chart of quarterly revenue by region. */
export const REVENUE_BAR_SPEC: Record<string, unknown> = {
  $schema: VEGA_LITE_SCHEMA,
  title: 'Quarterly Revenue by Region',
  data: {
    values: [
      {quarter: 'Q1', region: 'Americas', revenue: 420},
      {quarter: 'Q1', region: 'EMEA', revenue: 310},
      {quarter: 'Q1', region: 'APAC', revenue: 245},
      {quarter: 'Q2', region: 'Americas', revenue: 485},
      {quarter: 'Q2', region: 'EMEA', revenue: 355},
      {quarter: 'Q2', region: 'APAC', revenue: 290},
      {quarter: 'Q3', region: 'Americas', revenue: 530},
      {quarter: 'Q3', region: 'EMEA', revenue: 390},
      {quarter: 'Q3', region: 'APAC', revenue: 340},
      {quarter: 'Q4', region: 'Americas', revenue: 615},
      {quarter: 'Q4', region: 'EMEA', revenue: 445},
      {quarter: 'Q4', region: 'APAC', revenue: 410},
    ],
  },
  mark: {type: 'bar', cornerRadiusTopLeft: 4, cornerRadiusTopRight: 4, tooltip: true},
  encoding: {
    x: {field: 'quarter', type: 'ordinal', title: 'Quarter', axis: {labelAngle: 0}},
    xOffset: {field: 'region'},
    y: {field: 'revenue', type: 'quantitative', title: 'Revenue ($k)', axis: {format: '$,.0f'}},
    color: {field: 'region', type: 'nominal', title: 'Region'},
  },
};

/** Multi-year monthly latency percentiles exercising automatic `%b` -> `%b %Y` temporal axis formatting. */
export const LATENCY_LINE_SPEC: Record<string, unknown> = {
  $schema: VEGA_LITE_SCHEMA,
  title: 'API Latency Percentiles (2025-2026)',
  data: {
    values: [
      {month: '2025-07-01', percentile: 'p50', ms: 44},
      {month: '2025-07-01', percentile: 'p95', ms: 132},
      {month: '2025-07-01', percentile: 'p99', ms: 245},
      {month: '2025-09-01', percentile: 'p50', ms: 41},
      {month: '2025-09-01', percentile: 'p95', ms: 121},
      {month: '2025-09-01', percentile: 'p99', ms: 218},
      {month: '2025-11-01', percentile: 'p50', ms: 39},
      {month: '2025-11-01', percentile: 'p95', ms: 114},
      {month: '2025-11-01', percentile: 'p99', ms: 198},
      {month: '2026-01-01', percentile: 'p50', ms: 36},
      {month: '2026-01-01', percentile: 'p95', ms: 102},
      {month: '2026-01-01', percentile: 'p99', ms: 184},
      {month: '2026-03-01', percentile: 'p50', ms: 33},
      {month: '2026-03-01', percentile: 'p95', ms: 94},
      {month: '2026-03-01', percentile: 'p99', ms: 166},
      {month: '2026-05-01', percentile: 'p50', ms: 31},
      {month: '2026-05-01', percentile: 'p95', ms: 88},
      {month: '2026-05-01', percentile: 'p99', ms: 151},
    ],
  },
  mark: {type: 'line', point: true, interpolate: 'monotone', strokeWidth: 2.5, tooltip: true},
  encoding: {
    x: {field: 'month', type: 'temporal', title: 'Month', axis: {format: '%b'}},
    y: {field: 'ms', type: 'quantitative', title: 'Latency (ms)'},
    color: {field: 'percentile', type: 'nominal', title: 'Percentile'},
  },
};

/** Scatter / bubble chart comparing model quality, latency, and throughput. */
export const MODEL_SCATTER_SPEC: Record<string, unknown> = {
  $schema: VEGA_LITE_SCHEMA,
  title: 'Model Quality vs. Latency',
  data: {
    values: [
      {model: 'Lite-S', tier: 'Fast', latencyMs: 110, quality: 76, throughput: 420},
      {model: 'Lite-M', tier: 'Fast', latencyMs: 165, quality: 82, throughput: 350},
      {model: 'Flash-1', tier: 'Balanced', latencyMs: 240, quality: 88, throughput: 270},
      {model: 'Flash-2', tier: 'Balanced', latencyMs: 310, quality: 91, throughput: 220},
      {model: 'Pro-Base', tier: 'Reasoning', latencyMs: 520, quality: 95, throughput: 120},
      {model: 'Pro-Deep', tier: 'Reasoning', latencyMs: 740, quality: 98, throughput: 75},
    ],
  },
  mark: {type: 'circle', opacity: 0.85},
  encoding: {
    x: {
      field: 'latencyMs',
      type: 'quantitative',
      title: 'Median Latency (ms)',
      scale: {zero: false},
    },
    y: {
      field: 'quality',
      type: 'quantitative',
      title: 'Eval Score (%)',
      scale: {domain: [70, 100]},
    },
    size: {
      field: 'throughput',
      type: 'quantitative',
      title: 'Tokens / sec',
      scale: {range: [120, 720]},
    },
    color: {field: 'tier', type: 'nominal', title: 'Tier'},
    tooltip: [
      {field: 'model', type: 'nominal', title: 'Model'},
      {field: 'tier', type: 'nominal', title: 'Tier'},
      {field: 'quality', type: 'quantitative', title: 'Eval Score (%)'},
      {field: 'latencyMs', type: 'quantitative', title: 'Latency (ms)'},
      {field: 'throughput', type: 'quantitative', title: 'Tokens / sec'},
    ],
  },
};

/** Stacked area chart of monthly compute hours by workload category. */
export const COMPUTE_AREA_SPEC: Record<string, unknown> = {
  $schema: VEGA_LITE_SCHEMA,
  title: 'Monthly Compute Hours by Workload',
  data: {
    values: [
      {month: '2026-01-01', workload: 'Inference', hours: 180},
      {month: '2026-01-01', workload: 'Evaluation', hours: 75},
      {month: '2026-01-01', workload: 'Fine-tuning', hours: 55},
      {month: '2026-02-01', workload: 'Inference', hours: 215},
      {month: '2026-02-01', workload: 'Evaluation', hours: 90},
      {month: '2026-02-01', workload: 'Fine-tuning', hours: 68},
      {month: '2026-03-01', workload: 'Inference', hours: 260},
      {month: '2026-03-01', workload: 'Evaluation', hours: 105},
      {month: '2026-03-01', workload: 'Fine-tuning', hours: 80},
      {month: '2026-04-01', workload: 'Inference', hours: 310},
      {month: '2026-04-01', workload: 'Evaluation', hours: 120},
      {month: '2026-04-01', workload: 'Fine-tuning', hours: 92},
      {month: '2026-05-01', workload: 'Inference', hours: 355},
      {month: '2026-05-01', workload: 'Evaluation', hours: 138},
      {month: '2026-05-01', workload: 'Fine-tuning', hours: 110},
      {month: '2026-06-01', workload: 'Inference', hours: 410},
      {month: '2026-06-01', workload: 'Evaluation', hours: 152},
      {month: '2026-06-01', workload: 'Fine-tuning', hours: 124},
    ],
  },
  mark: {type: 'area', interpolate: 'monotone', opacity: 0.85, line: true, tooltip: true},
  encoding: {
    x: {field: 'month', type: 'temporal', title: 'Month', axis: {format: '%b %Y'}},
    y: {field: 'hours', type: 'quantitative', title: 'GPU Hours', stack: 'zero'},
    color: {field: 'workload', type: 'nominal', title: 'Workload'},
  },
};

/** 2D heatmap of API traffic across weekdays and time windows. */
export const TRAFFIC_HEATMAP_SPEC: Record<string, unknown> = {
  $schema: VEGA_LITE_SCHEMA,
  title: 'Request Volume by Weekday & Time Window',
  data: {
    values: [
      {day: 'Mon', slot: '00-06', requests: 18},
      {day: 'Mon', slot: '06-12', requests: 76},
      {day: 'Mon', slot: '12-18', requests: 94},
      {day: 'Mon', slot: '18-24', requests: 52},
      {day: 'Tue', slot: '00-06', requests: 21},
      {day: 'Tue', slot: '06-12', requests: 88},
      {day: 'Tue', slot: '12-18', requests: 112},
      {day: 'Tue', slot: '18-24', requests: 61},
      {day: 'Wed', slot: '00-06', requests: 24},
      {day: 'Wed', slot: '06-12', requests: 95},
      {day: 'Wed', slot: '12-18', requests: 126},
      {day: 'Wed', slot: '18-24', requests: 68},
      {day: 'Thu', slot: '00-06', requests: 22},
      {day: 'Thu', slot: '06-12', requests: 91},
      {day: 'Thu', slot: '12-18', requests: 118},
      {day: 'Thu', slot: '18-24', requests: 64},
      {day: 'Fri', slot: '00-06', requests: 19},
      {day: 'Fri', slot: '06-12', requests: 80},
      {day: 'Fri', slot: '12-18', requests: 89},
      {day: 'Fri', slot: '18-24', requests: 43},
      {day: 'Sat', slot: '00-06', requests: 12},
      {day: 'Sat', slot: '06-12', requests: 34},
      {day: 'Sat', slot: '12-18', requests: 41},
      {day: 'Sat', slot: '18-24', requests: 29},
    ],
  },
  mark: {type: 'rect', cornerRadius: 3, tooltip: true},
  encoding: {
    x: {
      field: 'slot',
      type: 'ordinal',
      title: 'UTC Window',
      sort: ['00-06', '06-12', '12-18', '18-24'],
      axis: {labelAngle: 0},
    },
    y: {
      field: 'day',
      type: 'ordinal',
      title: 'Day',
      sort: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
    },
    color: {
      field: 'requests',
      type: 'quantitative',
      title: 'Req / min (k)',
      scale: {scheme: 'tealblues'},
    },
  },
};

/** Donut chart of traffic distribution by acquisition channel. */
export const CHANNEL_DONUT_SPEC: Record<string, unknown> = {
  $schema: VEGA_LITE_SCHEMA,
  title: 'Traffic Share by Channel',
  data: {
    values: [
      {channel: 'Web SDK', share: 42},
      {channel: 'Mobile App', share: 28},
      {channel: 'CLI & IDE', share: 19},
      {channel: 'API Direct', share: 11},
    ],
  },
  mark: {type: 'arc', innerRadius: 68, padAngle: 0.03, cornerRadius: 4, tooltip: true},
  encoding: {
    theta: {field: 'share', type: 'quantitative', stack: true},
    color: {field: 'channel', type: 'nominal', title: 'Channel'},
  },
};

/** Faceted small-multiples bar chart showcasing automatic subplot sizing (`autosize: pad`). */
export const REGIONAL_FACET_SPEC: Record<string, unknown> = {
  $schema: VEGA_LITE_SCHEMA,
  title: 'Quarterly Feature Adoption by Region',
  data: {
    values: [
      {region: 'Americas', quarter: 'Q1', adoption: 54},
      {region: 'Americas', quarter: 'Q2', adoption: 67},
      {region: 'Americas', quarter: 'Q3', adoption: 79},
      {region: 'Americas', quarter: 'Q4', adoption: 88},
      {region: 'EMEA', quarter: 'Q1', adoption: 48},
      {region: 'EMEA', quarter: 'Q2', adoption: 61},
      {region: 'EMEA', quarter: 'Q3', adoption: 74},
      {region: 'EMEA', quarter: 'Q4', adoption: 84},
      {region: 'APAC', quarter: 'Q1', adoption: 42},
      {region: 'APAC', quarter: 'Q2', adoption: 58},
      {region: 'APAC', quarter: 'Q3', adoption: 73},
      {region: 'APAC', quarter: 'Q4', adoption: 91},
    ],
  },
  mark: {type: 'bar', cornerRadiusEnd: 3, tooltip: true},
  encoding: {
    facet: {field: 'region', type: 'nominal', columns: 3, title: null},
    y: {field: 'quarter', type: 'ordinal', title: null},
    x: {field: 'adoption', type: 'quantitative', title: 'Adoption (%)', scale: {domain: [0, 100]}},
    color: {field: 'region', type: 'nominal', legend: null},
  },
};

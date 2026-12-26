# A2UI Charts Catalog

Catalog for typed line and pie charts in A2UI surfaces, so an agent can
request common charts with structured data instead of authoring a chart
specification language. For arbitrary chart types and custom encodings, use
the [VegaChart catalog](../vegachart/README.md).

## Schemas

| Directory | Protocol | Catalog ID                                                         |
| --------- | -------- | ------------------------------------------------------------------ |
| `v0_9/`   | v0.9     | `https://a2ui.org/specification/v0_9/catalogs/charts/catalog.json` |
| `v1/`     | v1.0     | `https://a2ui.org/specification/v1_0/catalogs/charts/catalog.json` |

Both schemas declare the same two components (`v0_9/` uses the v0.9
`{path}` data-binding shape and the `ComponentCommon` composition).

## `LineChart`

Draws one or more lines through ordered points.

| Property     | Type             | Required | Description                                         |
| ------------ | ---------------- | -------- | --------------------------------------------------- |
| `title`      | `DynamicString`  | no       | Chart title.                                        |
| `xLabel`     | `DynamicString`  | no       | Label for the horizontal axis.                      |
| `yLabel`     | `DynamicString`  | no       | Label for the vertical axis.                        |
| `xType`      | enum             | no       | `temporal` (default), `ordinal`, or `quantitative`. |
| `series`     | array or binding | yes      | Series objects `{name, color?, points: [{x, y}]}`.  |
| `showPoints` | `DynamicBoolean` | no       | Draw a marker at every point. Defaults to `false`.  |
| `height`     | `DynamicNumber`  | no       | Chart height in pixels. Defaults to `290`.          |

`x` is a date string (for example `2026-01-15`) when `xType` is `temporal`, a
category label when `ordinal`, or a number when `quantitative`. Points are
drawn in array order; renderers should sort by `x` when `xType` is `temporal`.

## `PieChart`

Draws a pie chart, or a donut when `donut` is true. Slice sizes are
proportional to `value`; negative values are invalid.

| Property     | Type             | Required | Description                                                        |
| ------------ | ---------------- | -------- | ------------------------------------------------------------------ |
| `title`      | `DynamicString`  | no       | Chart title.                                                       |
| `slices`     | array or binding | yes      | Slice objects `{name, value, color?}`.                             |
| `donut`      | `DynamicBoolean` | no       | Render a donut chart. Defaults to `false`.                         |
| `showLabels` | `DynamicBoolean` | no       | Label each slice with its name and percentage. Defaults to `true`. |
| `height`     | `DynamicNumber`  | no       | Chart height in pixels. Defaults to `290`.                         |

## Examples

Each version directory carries runnable message examples under `examples/`:
`line-chart.json`, `pie-chart.json`, and `donut-chart.json`.

## Language Packages

| Language   | Package                                                                                |
| ---------- | -------------------------------------------------------------------------------------- |
| TypeScript | [`@a2ui/catalog-charts`](../../typescript/catalogs/charts/)                            |
| Flutter    | `chartsCatalog` in [`a2ui_flutter`](../../dart/a2ui_flutter/) (see the package README) |

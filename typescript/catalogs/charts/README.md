# `@a2ui/catalog-charts`

<!-- disableFinding(LINK_RELATIVE_G3DOC) -->

TypeScript implementation of the
[A2UI Charts Catalog](../../../catalogs/charts/README.md): two typed chart
elements, `<a2ui-line-chart>` and `<a2ui-pie-chart>`, that translate
structured series data into Vega-Lite specifications and render them with
`vega-embed`. Unlike the
[VegaChart catalog](../vegachart/README.md), the agent never authors a Vega
specification — it binds series and slices as data.

## Entry Points

| Import path                              | Protocol | Exports                                                                                                              |
| ---------------------------------------- | -------- | -------------------------------------------------------------------------------------------------------------------- |
| `@a2ui/catalog-charts/v0_9`              | v0.9     | `chartsCatalog`, `LineChartApi`, `PieChartApi`, `A2uiLineChart`, `A2uiPieChart`, `CHARTS_CATALOG_ID`                 |
| `@a2ui/catalog-charts/v1`                | v1.0     | `chartsV1Catalog`, `LineChartV1Api`, `PieChartV1Api`, `A2uiLineChartV1`, `A2uiPieChartV1`, `CHARTS_V1_CATALOG_ID`    |
| `@a2ui/catalog-charts`                   | both     | Everything above plus `A2uiLineChartElement`, `A2uiPieChartElement`, `lineChartToVegaSpec`, and `pieChartToVegaSpec` |
| `@a2ui/catalog-charts/v0_9/catalog.json` | v0.9     | The canonical schema, copied from `catalogs/charts/v0_9/` at build time                                              |
| `@a2ui/catalog-charts/v1/catalog.json`   | v1.0     | The canonical schema, copied from `catalogs/charts/v1/` at build time                                                |

## Usage

Register the catalog alongside the basic catalog:

```ts
import {chartsV1Catalog} from '@a2ui/catalog-charts/v1';
import {basicCatalog} from '@a2ui/lit/v0_9';
import {MessageProcessor} from '@a2ui/web_core/v0_9';

const processor = new MessageProcessor([basicCatalog, chartsV1Catalog]);
```

Then reference the catalog from a surface:

```json
[
  {
    "version": "v1.0",
    "createSurface": {
      "surfaceId": "sales",
      "catalogId": "https://a2ui.org/specification/v1_0/catalogs/charts/catalog.json"
    }
  },
  {
    "version": "v1.0",
    "updateComponents": {
      "surfaceId": "sales",
      "components": [
        {
          "id": "trend",
          "component": "LineChart",
          "title": "Monthly revenue",
          "xType": "temporal",
          "series": {"@path": "/revenue"}
        }
      ]
    }
  }
]
```

### Rendering behavior

Each element translates its typed properties into a Vega-Lite specification
(`lineChartToVegaSpec` / `pieChartToVegaSpec`) and embeds it with
`vega-embed`, the same mechanism as the VegaChart catalog. Invalid points,
series, and slices are dropped before embedding, so a malformed payload
renders an empty chart instead of failing the surface. Set
`A2uiLineChartElement.defaultEmbedFn` (or `A2uiPieChartElement.defaultEmbedFn`)
to substitute a sandboxed embedder.

## Development

```sh
yarn workspace @a2ui/catalog-charts build
yarn workspace @a2ui/catalog-charts test
```

# `@a2ui/catalog-vegachart`

<!-- disableFinding(LINK_RELATIVE_G3DOC) -->

TypeScript implementation of the
[A2UI VegaChart Catalog](../../../catalogs/vegachart/README.md): a single
`<a2ui-vega-chart>` element that renders [Vega](https://vega.github.io/vega/)
and [Vega-Lite](https://vega.github.io/vega-lite/) specifications with
`vega-embed`.

## Entry Points

| Import path                                 | Protocol | Exports                                                                              |
| ------------------------------------------- | -------- | ------------------------------------------------------------------------------------ |
| `@a2ui/catalog-vegachart/v0_9`              | v0.9     | `vegachartCatalog`, `VegaChartApi`, `A2uiVegaChart`, `VEGACHART_CATALOG_ID`          |
| `@a2ui/catalog-vegachart/v1`                | v1.0     | `vegachartV1Catalog`, `VegaChartV1Api`, `A2uiVegaChartV1`, `VEGACHART_V1_CATALOG_ID` |
| `@a2ui/catalog-vegachart`                   | both     | Everything above plus `A2uiVegaChartElement` and `transformSpec`                     |
| `@a2ui/catalog-vegachart/v0_9/catalog.json` | v0.9     | The canonical schema, copied from `catalogs/vegachart/v0_9/` at build time           |
| `@a2ui/catalog-vegachart/v1/catalog.json`   | v1.0     | The canonical schema, copied from `catalogs/vegachart/v1/` at build time             |

## Usage

Register the catalog alongside the basic catalog:

```ts
import {vegachartCatalog} from '@a2ui/catalog-vegachart/v0_9';
import {basicCatalog} from '@a2ui/lit/v0_9';
import {MessageProcessor} from '@a2ui/web_core/v0_9';

const processor = new MessageProcessor([basicCatalog, vegachartCatalog]);
```

Then reference the catalog from a surface:

```json
[
  {
    "version": "v0.9",
    "createSurface": {
      "surfaceId": "sales",
      "catalogId": "https://a2ui.org/specification/v0_9/catalogs/vegachart/catalog.json"
    }
  },
  {
    "version": "v0.9",
    "updateComponents": {
      "surfaceId": "sales",
      "components": [
        {
          "id": "root",
          "component": "VegaChart",
          "height": 320,
          "spec": {
            "$schema": "https://vega.github.io/schema/vega-lite/v5.json",
            "data": {
              "values": [
                {"q": "Q1", "r": 120},
                {"q": "Q2", "r": 150}
              ]
            },
            "mark": "bar",
            "encoding": {
              "x": {"field": "q", "type": "ordinal"},
              "y": {"field": "r", "type": "quantitative"}
            }
          }
        }
      ]
    }
  }
]
```

See [`samples/vegachart/`](../../../samples/vegachart/) for a runnable example.

### Rendering behavior

The element measures its container with a `ResizeObserver` and calls
`transformSpec` before embedding. `transformSpec` returns a copy of the spec
that:

- merges a default theme under any user-provided `config`;
- sets `width` and `height` from the container (`autosize: fit`), or sizes
  each subplot of a faceted chart from its data (`autosize: pad`);
- rewrites temporal axes formatted with `%b` but no `%Y` to `%b %Y`.

### URL security policy

Resource URLs in a spec (`data.url`, image marks as `media`, and the `href`
channel as `navigation`) go through a Vega loader that applies the surface's URL
security policy (`urlSecurityPolicy` on the `MessageProcessor`) before Vega
fetches or opens them. A blocked URL is never requested or opened, and a URL
the policy rewrites (for example through a media proxy) is used in place of the
original. The built-in baseline checks always apply, so protocol-relative URLs
(`//host/data.csv`), SVG `data:` images, and `data:` URLs that aren't images,
audio or video are blocked even without a policy. A standalone element with no component context
applies only the baseline checks.

CSS `url(...)` and `image-set(...)` references written outside the loader (such
as `cursor` signals or SVG `fill`/`stroke` attributes) are scrubbed from the
chart DOM as best-effort defense in depth, keeping only same-document `#id`
paint references for Vega gradients and clip paths. Global cursor updates on
`document.body`, host-document `selector` listeners, and unrestricted `window`
event listeners are disabled. Parameter bindings keep only `'scales'`,
`'legend'`, validated legend bindings, and input bindings with a known `input`
type (`checkbox`, `radio`, `select`, `range`, `text`, `number`, `color`, `date`,
`time`, `datetime-local`, `month`, `week`, `search`, `email`, `url`, or `tel`).
An input binding keeps only `input`, `name`, `options`, `labels`, `min`, `max`,
`step`, `debounce`, `placeholder`, and `autocomplete`, since Vega copies other
keys (such as `onfocus` or `src`) onto the generated `<input>` as attributes.
Any other binding, including one with an external `element` target, is removed.
This applies to every binding in the spec (`params`, `signals`, `config`, and
the deprecated `selection`) and again to the compiled Vega spec, through a
`patch` embed option. Because synchronous layout reads in the same turn can
flush styles before the DOM observer runs, hosts should enforce an `img-src`
Content Security Policy for a strict no-fetch guarantee.

Tooltip images (the `image` field of an object tooltip, which `vega-tooltip`
renders as an `<img>` without going through the loader) are checked as `media`
too: a blocked image is left out of the tooltip. The chart also removes
`usermeta.embedOptions` from the spec, so a spec can't change the embed options,
for example to turn on the actions menu.

The loader, the tooltip options, and the binding patch are passed to the embed
function as `options.loader`, `options.tooltip`, and `options.patch`. A custom
embed function must pass all three on to `vega-embed` for the policy to apply.

A renderer that runs Vega in another frame cannot receive these functions, and
the host's DOM observer cannot inspect the iframe's document. It must apply the
policy inside the frame (or call back to the host) for `loader.sanitize`,
`loader.load`, and tooltip `image` URLs, patch compiled Vega bindings, and scrub
or restrict CSS `url()` references (for example with a strict frame CSP).

### Custom embed function

`A2uiVegaChartElement.defaultEmbedFn` is the function used to render; it
defaults to `vega-embed` with `{actions: false, renderer: 'svg'}`. Replace it to
use a sandboxed renderer, or set `embedFn` on an individual element:

```ts
import {A2uiVegaChartElement} from '@a2ui/catalog-vegachart';
import {embed} from './my-sandboxed-vega';

A2uiVegaChartElement.defaultEmbedFn = embed;
```

## Building and Testing

From the repository root:

```bash
yarn workspace @a2ui/catalog-vegachart build
yarn workspace @a2ui/catalog-vegachart test
```

# Changelog

## Unreleased

- **BREAKING CHANGE**: `VegaChart` checks spec URLs (`data.url`, image marks, `href`) against the surface's URL security policy through a Vega loader passed to the embed function as `options.loader`: `data.url` and image marks as `media`, the `href` channel as `navigation`. Blocked URLs are never fetched or opened, and the built-in baseline now blocks protocol-relative URLs, SVG `data:` images, and `data:` URLs that aren't images, audio or video even without a policy. Recommended migration: put chart data inline with `data.values`, and forward `options.loader` to Vega in a custom `VegaEmbedFn`. [#4117](https://github.com/a2ui-project/a2ui/pull/4117)
- **BREAKING CHANGE**: `VegaChart` checks tooltip images against the URL security policy through tooltip options passed to the embed function as `options.tooltip` (a blocked image is left out of the tooltip), removes `usermeta.embedOptions` from the spec (so a spec can no longer change the embed options), scrubs external CSS `url(...)` references from `cursor` and SVG paint attributes in the chart DOM, disables `globalCursor`, and keeps only known parameter bindings: `'scales'`, `'legend'`, legend bindings, and input bindings with a known `input` type, each limited to `input`, `name`, `options`, `labels`, `min`, `max`, `step`, `debounce`, `placeholder`, and `autocomplete`. Other bindings, including external `element` targets and `input: 'image'`, are removed, both in the spec (including `config` and the deprecated `selection`) and in the compiled Vega spec, through an `options.patch` passed to the embed function. Recommended migration: forward `options.tooltip` and `options.patch` to `vega-embed` in a custom `VegaEmbedFn`, set embed options in the host instead of the spec, and bind parameters only with the input types and keys listed above. [#4117](https://github.com/a2ui-project/a2ui/pull/4117)

## 0.1.0

- Initial release: the `<a2ui-vega-chart>` element, `VegaChart` component APIs,
  and catalog instances for A2UI v0.9 (`/v0_9`) and v1.0 (`/v1`).

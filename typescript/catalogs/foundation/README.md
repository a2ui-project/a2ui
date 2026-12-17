# `@a2ui/catalog-foundation`

Standard Web Component implementation of the **A2UI Foundation Catalog (`v1`, `1.0.0-alpha.12`)** for protocol v1.0, matching [`catalogs/foundation/v1/catalog.json`](../../../catalogs/foundation/v1/catalog.json).

Each component extends `HTMLElement` and implements `A2uiWebComponentElement` from `@a2ui/web_core/universal/host`, so the catalog runs in `@a2ui/react`, `@a2ui/lit`, and `@a2ui/angular`. The package ships its own stylesheet (`@a2ui/catalog-foundation/styles.css`) wrapped in `@layer a2ui-foundation` covering all 26 components, with built-in light/dark defaults and namespaced `--a2ui-host-*` tokens for bridging any host design system.

## Supported catalog version

`@a2ui/catalog-foundation` uses its own independent SemVer package version (`0.x` initially) so implementation fixes can ship without changing the catalog schema version. This release implements:

- **Catalog specification:** A2UI Foundation Catalog (`v1.0.0-alpha.12`) — [`catalogs/foundation/v1/catalog.json`](../../../catalogs/foundation/v1/catalog.json)
- **Catalog ID (`FOUNDATION_V1_CATALOG_ID`):** `https://a2ui.org/specification/v1_0/catalogs/foundation/v1alpha/catalog.json`
- **A2UI protocol version:** `v1.0`

You can also read the bundled catalog title and ID at runtime from `foundationV1Catalog.title` and `foundationV1Catalog.id`.

## Installation

Install the catalog alongside its peer dependency `@a2ui/web_core` and your A2UI renderer package (`@a2ui/react`, `@a2ui/lit`, or `@a2ui/angular`):

```bash
yarn add @a2ui/catalog-foundation @a2ui/web_core
```

Import the stylesheet once at your app entrypoint and register `foundationV1Catalog` with your `MessageProcessor` or renderer:

```ts
import '@a2ui/catalog-foundation/styles.css';
import {foundationV1Catalog} from '@a2ui/catalog-foundation';
```

To import versioned catalog entries, component/function collections, or design token constants, use the versioned subpath export:

```ts
import {
  FOUNDATION_V1_CATALOG_ID,
  createFoundationV1Catalog,
  foundationV1Catalog,
} from '@a2ui/catalog-foundation/v1';
```

## Framework integration

### React (`@a2ui/react`)

```tsx
import '@a2ui/catalog-foundation/styles.css';

import {FOUNDATION_V1_CATALOG_ID, foundationV1Catalog} from '@a2ui/catalog-foundation';
import {A2uiSurface} from '@a2ui/react';
import {MessageProcessor} from '@a2ui/web_core';

const processor = new MessageProcessor([foundationV1Catalog]);
processor.processMessages([
  {
    version: '1.0',
    createSurface: {surfaceId: 'main', catalogId: FOUNDATION_V1_CATALOG_ID},
  },
  {
    version: '1.0',
    updateComponents: {
      surfaceId: 'main',
      components: [
        {id: 'root', component: 'Column', children: ['heading', 'cta']},
        {id: 'heading', component: 'Text', text: 'Hello from Foundation'},
        {
          id: 'cta',
          component: 'Button',
          variant: 'filled',
          labelText: 'Continue',
          leadingIcon: 'sys-icon-arrow-right',
        },
      ],
    },
  },
]);

export function App() {
  const surface = processor.model.getSurface('main');
  return surface ? <A2uiSurface surface={surface} /> : null;
}
```

### Lit (`@a2ui/lit`)

```ts
import '@a2ui/catalog-foundation/styles.css';
import '@a2ui/lit';

import {FOUNDATION_V1_CATALOG_ID, foundationV1Catalog} from '@a2ui/catalog-foundation';
import {MessageProcessor} from '@a2ui/web_core';
import {html} from 'lit';

const processor = new MessageProcessor([foundationV1Catalog]);
processor.processMessages([
  {
    version: '1.0',
    createSurface: {surfaceId: 'main', catalogId: FOUNDATION_V1_CATALOG_ID},
  },
]);

const surface = processor.model.getSurface('main');
const template = surface ? html`<a2ui-surface .surface=${surface}></a2ui-surface>` : '';
```

### Angular (`@a2ui/angular`)

Import `@a2ui/catalog-foundation/styles.css` in your global stylesheet (or the `styles` array in `angular.json`), register `foundationV1Catalog` in `app.config.ts` with `provideA2Ui`, and render `<a2ui-v09-surface>`:

```ts
// app.config.ts
import {ApplicationConfig} from '@angular/core';
import {provideA2Ui} from '@a2ui/angular';
import {foundationV1Catalog} from '@a2ui/catalog-foundation';

export const appConfig: ApplicationConfig = {
  providers: [
    provideA2Ui({
      catalogs: [foundationV1Catalog],
      actionHandler: action => console.log('Action:', action.name, action.context),
    }),
  ],
};
```

```ts
// app.component.ts
import {Component, inject} from '@angular/core';
import {A2uiRendererService, SurfaceComponent} from '@a2ui/angular';
import {FOUNDATION_V1_CATALOG_ID} from '@a2ui/catalog-foundation';

@Component({
  selector: 'app-root',
  imports: [SurfaceComponent],
  template: '<a2ui-v09-surface surfaceId="main" />',
})
export class AppComponent {
  private readonly renderer = inject(A2uiRendererService);

  constructor() {
    this.renderer.processMessages([
      {
        version: '1.0',
        createSurface: {surfaceId: 'main', catalogId: FOUNDATION_V1_CATALOG_ID},
      },
    ]);
  }
}
```

## Styling and theming

Styling requires only `@a2ui/catalog-foundation/styles.css`. Every internal element uses scoped `a2ui-f-*` class names, and all rules are wrapped in `@layer a2ui-foundation` so unlayered host application stylesheets always win regardless of import order or `adoptedStyleSheets` cascade precedence.

> **Tailwind CSS v4 note:** Tailwind v4 wraps its Preflight reset in `@layer base`. Import `@a2ui/catalog-foundation/styles.css` **after** your Tailwind stylesheet (or declare `@layer base, a2ui-foundation;` at the top of your stylesheet) so Preflight does not override Foundation rules.

### Customizing tokens

Override `--a2ui-sys-*` and `--a2ui-font-family-*` CSS custom properties on `:root` or any ancestor container to customize colors, corner radii, spacing, and typography. Title typography (`sys-typescale-headline`, `sys-typescale-title`, Markdown headings, and `Card`, `Dialog`, and `Banner` titles) uses `--a2ui-font-family-title` separately from `--a2ui-font-family-body`:

```css
:root {
  --a2ui-sys-color-primary: #2563eb;
  --a2ui-sys-color-primary-foreground: #ffffff;
  --a2ui-sys-shape-medium: 0.375rem;
  --a2ui-font-family-title: 'Roboto Condensed', ui-sans-serif, sans-serif;
  --a2ui-font-family-body: 'Inter', ui-sans-serif, sans-serif;
}
```

### Bridging a host design system (`--a2ui-host-*`)

Foundation does not read un-namespaced variables such as `--background` or `--border` directly, preventing format collisions with frameworks that store raw channel triplets (for example, Tailwind v3 / shadcn v3 HSL variables like `0 0% 100%`). Instead, Foundation tokens read optional namespaced `--a2ui-host-*` variables first—still participating in automatic medium/high contrast blending—and fall back to built-in `light-dark()` values when absent:

| Foundation token                      | Host adapter variable                              | Built-in fallback                                              |
| ------------------------------------- | -------------------------------------------------- | -------------------------------------------------------------- |
| `--a2ui-sys-color-background`         | `--a2ui-host-background`                           | `light-dark(#ffffff, #0a0a0a)`                                 |
| `--a2ui-sys-color-foreground`         | `--a2ui-host-foreground`                           | `light-dark(#0a0a0a, #fafafa)`                                 |
| `--a2ui-sys-color-foreground-muted`   | `--a2ui-host-foreground-muted`                     | `light-dark(#737373, #a3a3a3)`                                 |
| `--a2ui-sys-color-surface`            | `--a2ui-host-surface`                              | `light-dark(#ffffff, #171717)`                                 |
| `--a2ui-sys-color-surface-muted`      | `--a2ui-host-surface-muted`                        | `light-dark(#f5f5f5, #262626)`                                 |
| `--a2ui-sys-color-primary`            | `--a2ui-host-primary`                              | `light-dark(#171717, #e5e5e5)`                                 |
| `--a2ui-sys-color-primary-foreground` | `--a2ui-host-primary-foreground`                   | `light-dark(#fafafa, #171717)`                                 |
| `--a2ui-sys-color-brand`              | `--a2ui-host-brand`                                | `light-dark(#2563eb, #60a5fa)`                                 |
| `--a2ui-sys-color-brand-foreground`   | `--a2ui-host-brand-foreground`                     | `light-dark(#ffffff, #09090b)`                                 |
| `--a2ui-sys-color-outline`            | `--a2ui-host-outline`                              | `light-dark(#e5e5e5, rgba(255, 255, 255, 0.14))`               |
| `--a2ui-sys-color-info`               | `--a2ui-host-info`                                 | `light-dark(#0369a1, #38bdf8)`                                 |
| `--a2ui-sys-color-info-foreground`    | `--a2ui-host-info-foreground`                      | `light-dark(#ffffff, #082f49)`                                 |
| `--a2ui-sys-color-success`            | `--a2ui-host-success`                              | `light-dark(#15803d, #4ade80)`                                 |
| `--a2ui-sys-color-success-foreground` | `--a2ui-host-success-foreground`                   | `light-dark(#ffffff, #052e16)`                                 |
| `--a2ui-sys-color-warning`            | `--a2ui-host-warning`                              | `light-dark(#b45309, #fbbf24)`                                 |
| `--a2ui-sys-color-warning-foreground` | `--a2ui-host-warning-foreground`                   | `light-dark(#ffffff, #451a03)`                                 |
| `--a2ui-sys-color-danger`             | `--a2ui-host-danger`                               | `light-dark(#dc2626, #f87171)`                                 |
| `--a2ui-sys-color-danger-foreground`  | `--a2ui-host-danger-foreground`                    | `light-dark(#ffffff, #450a0a)`                                 |
| `--a2ui-sys-shape-small`              | `--a2ui-host-radius-sm`, then `--a2ui-host-radius` | `max(0px, calc(var(--a2ui-host-radius, 0.625rem) - 0.25rem))`  |
| `--a2ui-sys-shape-medium`             | `--a2ui-host-radius-md`, then `--a2ui-host-radius` | `max(0px, calc(var(--a2ui-host-radius, 0.625rem) - 0.125rem))` |
| `--a2ui-sys-shape-large`              | `--a2ui-host-radius-xl`, then `--a2ui-host-radius` | `calc(var(--a2ui-host-radius, 0.625rem) + 0.25rem)`            |
| `--a2ui-font-family-body`             | `--a2ui-host-font-sans`                            | `ui-sans-serif, system-ui, -apple-system, sans-serif`          |
| `--a2ui-font-family-title`            | (inherits body font)                               | `inherit`                                                      |
| `--a2ui-font-family-monospace`        | `--a2ui-host-font-mono`                            | `ui-monospace, monospace`                                      |

Write a small host adapter stylesheet to connect your design system. For CSS color variables (such as Basecoat or shadcn/ui on Tailwind v4):

```css
:where(:root, .dark, .light, [data-theme]) {
  --a2ui-host-background: var(--background);
  --a2ui-host-foreground: var(--foreground);
  --a2ui-host-foreground-muted: var(--muted-foreground);
  --a2ui-host-surface: var(--card);
  --a2ui-host-surface-muted: var(--muted);
  --a2ui-host-primary: var(--primary);
  --a2ui-host-primary-foreground: var(--primary-foreground);
  --a2ui-host-outline: var(--border);
  --a2ui-host-danger: var(--destructive);
  --a2ui-host-danger-foreground: var(--destructive-foreground);
  --a2ui-host-radius: var(--radius);
  --a2ui-host-font-sans: var(--font-sans);
  --a2ui-host-font-mono: var(--font-mono);
}
```

For design systems that expose bare channel triplets (such as Tailwind v3 / shadcn v3), wrap each channel token in `hsl(...)`:

```css
:where(:root, .dark) {
  --a2ui-host-background: hsl(var(--background));
  --a2ui-host-foreground: hsl(var(--foreground));
  --a2ui-host-outline: hsl(var(--border));
}
```

### Shadow DOM style injection

When a Foundation element connects to a `Document` or a `ShadowRoot`, it calls `injectFoundationStyles(this.getRootNode())`. In Light DOM apps that already import `@a2ui/catalog-foundation/styles.css`, injection detects the loaded stylesheet (`--a2ui-foundation-styles-loaded`) and skips both DOM injection and loading the fallback CSS chunk—ensuring styles load before first paint, stay out of the main JS bundle, and work cleanly under strict `style-src` Content Security Policies. When injection is needed (such as inside a `ShadowRoot`), the fallback CSS module is lazy-loaded via dynamic `import()`, shared as a single Constructable Stylesheet via `adoptedStyleSheets` wrapped in `@layer a2ui-foundation` so unlayered host stylesheets always win, and falls back to `<style>` only in environments lacking `CSSStyleSheet.prototype.replaceSync`.

## Light, dark, and contrast modes

Foundation components inherit the host page's `color-scheme` and follow `@media (prefers-contrast: more)` automatically.

1. To follow the operating system color theme automatically, set `color-scheme: light dark` on `:root` or a wrapper container.
2. To control light or dark mode explicitly, toggle `.a2ui-dark` (or `.dark`) and `.a2ui-light` (or `.light`) on `<html>` or any ancestor element.
3. To control contrast explicitly, toggle `.a2ui-medium-contrast`, `.a2ui-high-contrast`, or `.a2ui-standard-contrast` on `<html>` or any ancestor element. These classes update both the built-in `--a2ui-sys-color-*` tokens and `CustomColor` hex overrides (`mediumContrastLightMode`, `mediumContrastDarkMode`, `highContrastLightMode`, `highContrastDarkMode`) live in CSS.

## Markdown, icons, and locale

### Markdown rendering in `Text`

`Text` renders plain text by default. To render Markdown, install `@a2ui/markdown-it` (or supply a compatible sanitizer-backed `MarkdownRenderer`) and register it once via `@a2ui/web_core/universal/host`:

```ts
import {renderMarkdown} from '@a2ui/markdown-it';
import {setMarkdownRenderer} from '@a2ui/web_core/universal/host';

setMarkdownRenderer(renderMarkdown);
```

### Built-in and custom icons

Icons render from a built-in inline SVG registry generated at build time from [Lucide](https://lucide.dev/) (ISC license; portions derived from Feather under the MIT license—see `THIRD_PARTY_LICENSES` in the published package) covering all 82 `sys-icon-*` tokens, constructed with `document.createElementNS` for Trusted Types compatibility. Call `setIconRenderer` to render `custom:<name>` icons or override built-in `sys-icon-*` tokens with an icon font or your own SVG sprite:

```ts
import {setIconRenderer} from '@a2ui/catalog-foundation';

setIconRenderer((name, sizePx, doc) => {
  if (name.startsWith('custom:')) {
    const span = doc.createElement('span');
    span.className = 'material-symbols-outlined';
    span.style.fontSize = `${sizePx}px`;
    span.textContent = name.slice('custom:'.length);
    return span;
  }
  return null;
});
```

Return `null` to fall back to the built-in `sys-icon-*` SVG renderer, and pass `undefined` to `setIconRenderer` to restore the default renderer. Foundation automatically adds the `a2ui-f-icon` class (styled at zero specificity via `:where(.a2ui-f-icon)` so host classes override cleanly) and `data-icon-name` when absent.

### Locale formatting

The default `foundationV1Catalog` formats numbers, currencies, dates, and plurals using `en-US`. Create a locale-specific catalog instance with `createFoundationV1Catalog`:

```ts
import {createFoundationV1Catalog} from '@a2ui/catalog-foundation';

const catalog = createFoundationV1Catalog({locale: 'de-DE'});
```

## Implemented scope

This package implements the [A2UI Foundation Catalog (`v1`, `1.0.0-alpha.12`) specification](../../../catalogs/foundation/v1/catalog.json) (overview in [`catalogs/foundation/README.md`](../../../catalogs/foundation/README.md)):

1. Layout (3): `Column`, `Row`, `Divider`.
2. Content and feedback (5): `Text`, `Icon`, `Image`, `Badge`, `ProgressIndicator`.
3. Surfaces and overlays (4): `Banner`, `Card`, `Dialog`, `List`.
4. Actions (4): `Button`, `ButtonGroup`, `IconButton`, `SegmentedButton`.
5. Inputs (10): `Checkbox`, `Chips`, `Datepicker`, `OptionSelector`, `RadioButton`, `Search`, `Slider`, `Switch`, `TextField`, `Timepicker`.
6. Functions (31): validation (`required`, `regex`, `length`, `numeric`, `email`, `areComponentsValid`), formatting (`formatString`, `formatNumber`, `formatCurrency`, `formatDate`, `pluralize`), boolean and comparison (`and`, `or`, `not`, `equals`, `compare`, `select`), arithmetic and aggregation (`add`, `subtract`, `multiply`, `divide`, `round`, `clamp`, `aggregate`), dates (`dateEquals`, `dateIsBefore`, `dateIsBeforeOrEqual`), and user-activated actions (`openUrl`, `setValue`, `toggleValue`, `adjustValue`).

## Interactive demo

Run the interactive component gallery in [`demo/`](demo/) (which also includes a reference Basecoat/Tailwind v4 token adapter in [`demo/src/basecoat.css`](demo/src/basecoat.css)):

```bash
yarn workspace @a2ui/catalog-foundation-demo dev
```

## Development

```bash
yarn workspace @a2ui/catalog-foundation build
yarn workspace @a2ui/catalog-foundation test
yarn workspace @a2ui/catalog-foundation lint
yarn workspace @a2ui/catalog-foundation format:check
```

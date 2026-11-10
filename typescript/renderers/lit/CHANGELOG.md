## 0.17.1

<!-- release-notes: lit 0.17.1 range npm/lit/v0.17.0..07ea4e39174f50bab880c41b097f6627da9735f2 -->

- Bump dependencies for compatibility with `@a2ui/web_core: ^0.18.0` and `@a2ui/markdown-it: ^0.2.6`.

- (v0_8) `<a2ui-surface>` renders the surface logo only when `styles.logoUrl` passes the built-in media URL checks, as `Image`, `Video`, and `AudioPlayer` do. All four now use the URL security baseline directly instead of the deprecated `sanitizeMediaUrl`, so a URL with leading or trailing whitespace is blocked instead of trimmed, as in the Angular and React v0.8 renderers. [#4115](https://github.com/a2ui-project/a2ui/pull/4115)
- **BREAKING CHANGE**: (v0_8) The `markdown` directive's `@a2ui/markdown-it` fallback now follows the A2UI Markdown subset, so `Text` renders links as their text and images as their alt text by default. Recommended migration: to keep links or images, pass a renderer from `createMarkdownRenderer({allowLinks: true, allowImages: true})` in `@a2ui/markdown-it`. [#4115](https://github.com/a2ui-project/a2ui/pull/4115)

## 0.17.0

- Bump dependencies for compatibility with `@a2ui/web_core: ^0.17.0`.
- (v0_8) Fix `Text` `additionalStyles` detection so complete 7-key and partial hinted style maps apply without requiring `h6`. A partial map that omits the active `usageHint` applies no inline styles ([#602](https://github.com/a2ui-project/a2ui/issues/602), [#4355](https://github.com/a2ui-project/a2ui/pull/4355)).
- `Modal` (from `@a2ui/web_core`) shows its overlay in a native `<dialog>` opened with `showModal()`, so it renders in the browser's top layer and is no longer covered by host UI when an ancestor of the surface creates a stacking context. It also closes on Escape. [#3807](https://github.com/a2ui-project/a2ui/issues/3807)

## 0.16.0

- (v0_9) Import `Catalog` and `ComponentApi` from `@a2ui/web_core` instead of `@a2ui/web_core/v0_9` in the v0.9 basic catalog barrel. [#4182](https://github.com/a2ui-project/a2ui/pull/4182)

## 0.15.0

- **BREAKING CHANGE**: `<a2ui-surface>` renders nothing until its root component arrives, instead of `Loading surface...`. Apps that relied on the built-in text should render their own loading state until the fallback API from [#2013](https://github.com/a2ui-project/a2ui/issues/2013) lands. [#3723](https://github.com/a2ui-project/a2ui/pull/3723)
- `<a2ui-surface>` tolerates a surface whose `componentsModel` has no `onCreated` or `onDeleted` event source, such as a partial test double, instead of throwing while subscribing to the root ([#3658](https://github.com/a2ui-project/a2ui/pull/3658)).
- `<a2ui-surface>` manages a per-surface `NodeResolver` and renders the resolved root `ComponentNode` via `renderA2uiNode`. [#3705](https://github.com/a2ui-project/a2ui/pull/3705)
- Add `A2uiSurface.rootNode` getter returning the resolved root `ComponentNode` when mounted. [#3583](https://github.com/a2ui-project/a2ui/pull/3583)

## 0.14.0

- Bump dependencies for compatibility with `@a2ui/web_core: ^0.14.0`.
- (v1_0) `<a2ui-surface>` renders a surface whose `createSurface` names no default catalog: the root resolves against its own catalog. `SurfaceModel.defaultCatalog` (and the deprecated `catalog` getter) from `@a2ui/web_core` may now be `undefined`, so code that reads `surface.defaultCatalog` must handle that case.
- `<a2ui-surface>` re-renders when the root component's model is replaced, as happens when an update changes the root's type or catalog. It used to stop listening once the root first appeared.
- Relocate package directory from `renderers/lit` to `typescript/renderers/lit`.
- **BREAKING CHANGE**: Render `<a2ui-surface>` into the Light DOM instead of a Shadow Root (removing the `loading` `<slot>`) so host and page stylesheets can target components inside a surface directly ([#3154](https://github.com/a2ui-project/a2ui/pull/3154)).

## 0.13.0

- Bump dependencies for compatibility with `@a2ui/web_core: ^0.13.0`.
- Promote version-agnostic `<a2ui-surface>`, `A2UIController`, `A2UILitElement`, `renderA2UINode`, and `BasicCatalog` to `@a2ui/lit` root package exports ([#2860](https://github.com/a2ui-project/a2ui/pull/2860)).
  - **BREAKING CHANGE**: The package root no longer exports legacy v0.8 UI custom elements or automatically registers them at import time (`v0_8` at package root now only re-exports the v0.8 core runtime to prevent custom element registration collisions). Consumers needing legacy v0.8 UI elements must import from `@a2ui/lit/v0_8`.
- Enable `<a2ui-surface>` to look up component implementations across multiple catalogs and render universal custom elements via `UniversalElementRegistry` ([#2860](https://github.com/a2ui-project/a2ui/pull/2860)).
- Re-export core runtime symbols and the v0.9 basic catalog from `@a2ui/lit/v0_9` for backward compatibility ([#2860](https://github.com/a2ui-project/a2ui/pull/2860)).
- (v0_8) Protect `TextField` against ReDoS vulnerabilities by safely validating regex patterns before evaluation ([#2366](https://github.com/a2ui-project/a2ui/pull/2366)).
- Enforce `noImplicitOverride: true` and forbid self-package imports ([#2878](https://github.com/a2ui-project/a2ui/pull/2878)).

## 0.12.0

- Bump dependencies for compatibility with `@a2ui/web_core: ^0.12.0`.
- (v0_9) Update internal Web Component imports to consume `@a2ui/web_core/v0_9/universal`. To upgrade to this version of `@a2ui/lit`, apps must also update to the latest version of `@a2ui/web_core`. [#2488](https://github.com/a2ui-project/a2ui/pull/2488)

## 0.11.0

- **BREAKING CHANGE**: (v0_9) Move universal basic catalog component implementations (`A2uiText`, `A2uiButton`, `A2uiCard`, etc.) to `@a2ui/web_core/v0_9/basic_catalog`. To upgrade to this version of `@a2ui/lit`, apps should also update to the latest version of `@a2ui/web_core`. [#2190](https://github.com/a2ui-project/a2ui/pull/2190)
- **BREAKING CHANGE**: (v0_9) Align Basic Catalog component DOM structures, behaviors, and styling contracts with the Angular reference implementation: [#2205](https://github.com/a2ui-project/a2ui/pull/2205)
  - `DateTimeInput`: Migrate from a single dynamic HTML5 input (`datetime-local`) to dual side-by-side date and time inputs (`.a2ui-date-time-inputs`), support overridable `--a2ui-datetimeinput-width`, and ensure time-only mode preserves time-only strings without invalid date concatenation.
  - `Modal`: Migrate from native `<dialog>` element to an overlay container (`.a2ui-modal-overlay`, `.a2ui-modal-content`) managed with explicit `@state() isOpen` lifecycle tracking, backdrop theming (`--a2ui-modal-backdrop-bg`), and accessible ARIA dialog roles.
  - `Image`: Remove default `width: 100%` constraint on `img` elements to preserve intrinsic aspect ratios and align `fit` default with container layouts.
  - `Button`: Replace hardcoded disabled button hex colors with `opacity: 0.5; cursor: not-allowed;` so disabled buttons react dynamically to theme backgrounds.
  - `TextField`: Render all validation error messages in `validationErrors` instead of only the first error, simplify input change handling, and support full-width container styling (`width: var(--a2ui-textfield-width, 100%)`, `box-sizing: border-box`).
  - `Column`: Add consistent flex layout distribution and strict alignment mappings.
  - `Row`, `Column`, `List`: Use Lit `repeat` directive with key extractors to ensure child elements are tracked by key and DOM nodes are preserved across reordering operations.
  - `Tabs`: Reset `activeIndex` to 0 in `willUpdate` when the `tabs` array changes dynamically and index is out of bounds.
  - `Text`: Directly render semantic HTML tags for non-markdown variants (`h1`-`h5`, `caption` wrapped in `<em>`) and add flex weight styling.
  - `Video`: Wrap video in `.a2ui-video-container` with fallback message for unsupported browsers.
  - `ChoicePicker`: Align DOM structures and CSS classes with the Angular reference implementation (`.a2ui-choice-picker`, `.a2ui-option-label`, `.a2ui-option-text`, `.a2ui-chip`, `type="button"`), scope radio input `name` attributes to surface and data context path to prevent cross-surface radio collisions in Light DOM, and omit `name` attributes on checkbox inputs.
- **BREAKING CHANGE**: (v0_9) Migrate Basic Catalog components and surface rendering from Shadow DOM to Light DOM. Recommended migration: query component elements directly using Light DOM selectors (e.g. `element.querySelector()`) rather than `element.shadowRoot`, and ensure global stylesheets do not unintentionally conflict with component internal class names. [#2204](https://github.com/a2ui-project/a2ui/pull/2204)

## 0.10.4

_This version was withdrawn because it inadvertently introduced a breaking change in a patch release. The following change was re-released as part of `0.11.0`._

- **BREAKING CHANGE**: (v0_9) Migrate Basic Catalog components and surface rendering from Shadow DOM to Light DOM. Recommended migration: query component elements directly using Light DOM selectors (e.g. `element.querySelector()`) rather than `element.shadowRoot`, and ensure global stylesheets do not unintentionally conflict with component internal class names. [#2204](https://github.com/a2ui-project/a2ui/pull/2204)

## 0.10.3

- Enable `inlineSources` in `tsconfig.json` to populate `sourcesContent` in sourcemaps.

## 0.10.2

- (v0_9) Normalize Safari placeholder text color for `DateTimeInput` by updating CSS selectors for `.a2ui-date-time-input`.

## 0.10.1

- (v0_9) Tighten resolved child list types in the basic catalog layout components.
- (v0_9) Narrow `A2uiChildRef` to the supported child reference shapes used by
  `renderNode`.
- (v0_9) Add missing CSS classes to the `Modal`, `Tabs` components to align with the Angular implementation and
  integration tests.
- (v0_9) Avoid rendering an `A2uiLitElement` when its surface is disposed of or the component is removed.
- (v0_9) Fix `DateTimeInput` to correctly render `datetime-local`, `date` and `time` input types.

## 0.10.0

- **BREAKING CHANGE**: (v0_9) Rename Icon `path` property to `svgPath` and update component to correctly render SVG elements.
- (v0_9) Wire up agent-provided primary color to basic catalog components.

## 0.9.1

- (v0_9) Re-style the v0_9 catalog components using the default theme from
  `web_core`. [#1079](https://github.com/a2ui-project/a2ui/pull/1079)
- (v0_9) Add missing features to ChoicePicker and CheckBox. [#1145](https://github.com/a2ui-project/a2ui/pull/1145)

## 0.9.0

- (v0_9) Modify Text widget from the basic catalog to support markdown.
- (v0_9) Add `Context.markdown` to the public API
- (CI) Fix post-build script. This pins the dependency on `@a2ui/web_core` to
  the latest available in the repo when publishing.

## 0.8.4

- Add a `v0_9` renderer. Import from `@a2ui/lit/v0_9`.

## 0.8.3

- Prepare to land a `v0_9` renderer.
  - Expose a `v0_8` entrypoint for the package. Users should prefer importing
    from `@a2ui/lit/v0_8`.
  - Mark the old `v0_8` namespace (from the root of the package) as deprecated.

## 0.8.2

- Handle `TextField.type` renamed to `TextField.textFieldType`.

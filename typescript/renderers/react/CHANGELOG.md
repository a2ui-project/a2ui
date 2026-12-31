## 0.17.4

<!-- release-notes: react 0.17.4 range npm/react/v0.17.3..935b228903a7bf0866abf0e72d038e17fac2ca1f -->

- Bump the `markdown-it` dependency to `^14.3.3` ([#4974](https://github.com/a2ui-project/a2ui/pull/4974)).

## 0.17.3

<!-- release-notes: react 0.17.3 range npm/react/v0.17.2..8a9b6594f24a6b98f9d99b4f83433f60e51fbd46 -->

- Fix the `zod` dependency and peer dependency ranges from `^4.6.6` back to `^3.25.76`, matching `@a2ui/web_core` `0.19.1` ([#4941](https://github.com/a2ui-project/a2ui/issues/4941), [#4942](https://github.com/a2ui-project/a2ui/pull/4942)).

## 0.17.2

<!-- release-notes: react 0.17.2 range npm/react/v0.17.1..05a4b86bff68923fd0e6d85e4b20fc6193147422 -->

- Set `data-a2ui-id` to `node.componentId` on rendered Web Component elements in `WebComponentNode` so tests, devtools, and agents can locate rendered components reliably ([#4445](https://github.com/a2ui-project/a2ui/pull/4445)).
- Bump dependencies for compatibility with `@a2ui/web_core: ^0.19.0` and `@a2ui/markdown-it: ^0.2.7`.

## 0.17.1

<!-- release-notes: react 0.17.1 range npm/react/v0.17.0..07ea4e39174f50bab880c41b097f6627da9735f2 -->

- Fix `@a2ui/react` and `@a2ui/react/v0_9` to import Web Component host and Markdown registration helpers from `@a2ui/web_core/universal/host` so importing React entry points no longer loads Lit when the Basic Catalog is not imported ([#4502](https://github.com/a2ui-project/a2ui/pull/4502)).
- Bump dependencies for compatibility with `@a2ui/web_core: ^0.18.0` and `@a2ui/markdown-it: ^0.2.6`.

## 0.17.0

- Bump dependencies for compatibility with `@a2ui/web_core: ^0.17.0`.

## 0.16.1

- (v0_9) Fix `@a2ui/react` throwing `ReferenceError: HTMLElement is not defined` when imported without a DOM (server-side rendering, plain Node). The host element base class is now chosen when the module loads, so the import no longer needs `HTMLElement`. Regression in 0.13.0. [#3158](https://github.com/a2ui-project/a2ui/issues/3158), [#3197](https://github.com/a2ui-project/a2ui/pull/3197)

## 0.16.0

- **BREAKING CHANGE**: Stop assigning `element.context` in `WebComponentNode`, and deprecate `ReactComponentImplementation.render`, `ReactRenderProps`, `ReactRenderProps.context`, `ReactA2uiComponentProps.context`, and `ReactWcHost.context`. Recommended migration: accept `node` on custom `A2uiWebComponentElement` classes, implement `view({node, buildChild})` (or read resolved `props` and `metadata` in `createComponentImplementation`), and obtain the `SurfaceModel` via `useA2uiSurface()`. [#3841](https://github.com/a2ui-project/a2ui/pull/3841)
- **BREAKING CHANGE**: `a2ui-react-<name>` host elements apply the component's `accessibility` attributes: `aria-live`, `aria-hidden`, and `inert` on the host, and `aria-label` and `aria-description` on the host with `role="group"` (unless the host already has a `role`). A component built with `createComponentImplementation` or `createBinderlessComponentImplementation` can pass the new `accessibilityRef` prop to an inner element to receive `aria-label` and `aria-description` instead, along with `aria-invalid="true"` while a check fails. The new `validationErrorsRef` prop marks the element that shows the validation errors; while there are errors, the `accessibilityRef` element gets `aria-describedby` pointing at it. Recommended migration: a component that already sets `aria-label` from `props.accessibility.label` on an inner element should pass `accessibilityRef` to that element, or the label is announced twice. [#3499](https://github.com/a2ui-project/a2ui/issues/3499), [#3869](https://github.com/a2ui-project/a2ui/pull/3869)
- Widen `react` and `react-dom` peer dependency ranges to `^17.0.0 || ^18.0.0 || ^19.0.0`, with internal fallbacks for `useSyncExternalStore` and `useId` when running on React 17. [#2372](https://github.com/a2ui-project/a2ui/issues/2372), [#3964](https://github.com/a2ui-project/a2ui/pull/3964)
- Import core and universal symbols from `@a2ui/web_core` and `@a2ui/web_core/universal` instead of `@a2ui/web_core/v0_9/*` in the `@a2ui/react` runtime so v1.0 bundles no longer pull in v0.9 schemas or v0.9 basic catalog custom elements ([#3423](https://github.com/a2ui-project/a2ui/issues/3423), [#4181](https://github.com/a2ui-project/a2ui/pull/4181)).

## 0.15.0

- **BREAKING CHANGE**: `createComponentImplementation` and `createBinderlessComponentImplementation` keep the `allowedParents` and `allowedChildren` of the `ComponentApi` they receive. The message processor now enforces them for custom React components, so a payload that breaks them is rejected with `UNALLOWED_PARENT` or `UNALLOWED_CHILD` (previously accepted). [#3533](https://github.com/a2ui-project/a2ui/issues/3533)
- **BREAKING CHANGE**: `A2uiSurface` no longer renders debug placeholders. A component that has not arrived, has an unknown type, or repeats one of its ancestors renders nothing, as does the surface until its root arrives (previously `[Loading id...]` or red text). An unresolved child reference also renders nothing and is still reported through the surface's `onError`. Apps that showed users the old placeholder should render their own loading state until the fallback API from [#2013](https://github.com/a2ui-project/a2ui/issues/2013) lands. [#3723](https://github.com/a2ui-project/a2ui/pull/3723)
- Add `useA2uiSurface()` hook to access the enclosing `SurfaceModel` (and its `metadataSignal`), export `useNodeView` from the package root, and include `metadata` in the object returned by `useNodeView(node, buildChild)` so custom React component views subscribe reactively to component and surface extension metadata. [#3469](https://github.com/a2ui-project/a2ui/issues/3469), [#3708](https://github.com/a2ui-project/a2ui/issues/3708), [#3757](https://github.com/a2ui-project/a2ui/pull/3757)
- Add `MarkdownComponentContext` and `MarkdownComponentProps`. `A2uiSurface` renders the Markdown of the basic catalog's `Text` through the React component the context holds, inside the app's React tree, so the component reads the app's context. It takes precedence over `MarkdownContext`. [#3597](https://github.com/a2ui-project/a2ui/issues/3597)
- `A2uiSurface` prepares component catalogs when new components arrive after initial mount and disposes detached custom-element controllers on unmount. [#3583](https://github.com/a2ui-project/a2ui/pull/3583)

## 0.14.0

- Bump dependencies for compatibility with `@a2ui/web_core: ^0.14.0`.
- (v1_0) `A2uiSurface` renders a surface whose `createSurface` names no default catalog: each component resolves against its own catalog. `SurfaceModel.defaultCatalog` (and the deprecated `catalog` getter) from `@a2ui/web_core` may now be `undefined`, so code that reads `surface.defaultCatalog` must handle that case.
- Relocate package directory from `renderers/react` to `typescript/renderers/react`.

## 0.13.0

- Bump dependencies for compatibility with `@a2ui/web_core: ^0.13.0`.
- Migrate package root `@a2ui/react` to export the version-agnostic renderer runtime (`A2uiSurface`, `createComponentImplementation`, `createBinderlessComponentImplementation`, `useSignalValue`, `MarkdownContext`, `useMarkdownRenderer`), while maintaining `@a2ui/react/v0_9` and `@a2ui/react/v0_8` secondary entry points.
  - **BREAKING CHANGE**: The package root no longer re-exports the v0.8 API (`export * from './v0_8/index'`). v0.8 consumers must import from `@a2ui/react/v0_8`.
- (v0_9) **BREAKING CHANGE**: `@a2ui/react/v0_9` no longer ships a React implementation of the basic catalog. Import `basicCatalog` and the individual components from `@a2ui/web_core/v0_9/basic_catalog` instead; they render as W3C Custom Elements. [#2630](https://github.com/a2ui-project/a2ui/pull/2630)
- (v0_9) **BREAKING CHANGE**: the basic catalog no longer server-renders, since custom elements produce no markup outside a browser. [#2630](https://github.com/a2ui-project/a2ui/pull/2630)
- **BREAKING CHANGE**: (v0_9) Every catalog component now renders inside a custom element (`<a2ui-react-<name>>`, `display: contents`). [#2849](https://github.com/a2ui-project/a2ui/pull/2849)
- (v0_9) `A2uiSurface` bridges the `MarkdownRenderer` from `MarkdownContext` to `@a2ui/web_core`'s `setMarkdownRenderer`, allowing universal Web Component text components to render markdown provided via React context ([#2910](https://github.com/a2ui-project/a2ui/pull/2910)).
- (v0_8) Protect `TextField` against ReDoS vulnerabilities by safely validating regex patterns before evaluation ([#2366](https://github.com/a2ui-project/a2ui/pull/2366)).
- Enforce `noImplicitOverride: true` and forbid self-package imports ([#2878](https://github.com/a2ui-project/a2ui/pull/2878)).

## 0.12.0

- Align with `@a2ui/web_core` multi-catalog and protocol versioning updates.
- Bump dependencies for compatibility with `@a2ui/web_core: ^0.12.0`.

## 0.11.1

- (v0_9) Fix `ChoicePicker` radio groups colliding across surfaces: the radio group `name` is now unique per rendered instance instead of derived from the surface-scoped component id ([#2447](https://github.com/a2ui-project/a2ui/issues/2447)).

## 0.11.0

- (v0_9) Component implementations may supply a `view` that renders from a resolved `ComponentNode` (see `NodeViewProps` and `useSignalValue`) ([#2077](https://github.com/a2ui-project/a2ui/pull/2077)).
- (v0_9) `A2uiSurface` renders through the node layer: each component re-renders only when its own data changes. Implementations without a `view` keep rendering through `render` ([#2393](https://github.com/a2ui-project/a2ui/pull/2393)).
- **BREAKING CHANGE**: (v0_9) On schema-marked references, `buildChild`'s `basePath` argument selects among the instances the payload creates; it no longer creates an instance at a caller-chosen path. The rendered notice for such a request names the paths where instances exist and reports `UNRESOLVED_CHILD_REFERENCE` through `onError` ([#2393](https://github.com/a2ui-project/a2ui/pull/2393)).
- **BREAKING CHANGE**: (v0_9) The raw-definition fallback and the `DeferredChild` export are removed. A child reference whose schema property carries no component-id marker renders an error notice naming the property and reports `UNRESOLVED_CHILD_REFERENCE` through `onError`, once per reference; mark the property with `componentId()` or `childList()`. The `ChildList` union is recognized by shape, and a plain array of component ids by its elements' markers ([#2393](https://github.com/a2ui-project/a2ui/pull/2393)).
- (v0_9) When a late child arrives, its parent re-renders once as the placeholder is replaced ([#2393](https://github.com/a2ui-project/a2ui/pull/2393)).
- (v0_9) The first render shows the loading state even for an already populated surface; content appears immediately after. Tests that assert on the very first render must wait for the next one ([#2393](https://github.com/a2ui-project/a2ui/pull/2393)).
- (v0_9) Subtrees `A2uiSurface` previously resolved at reveal time (a closed `Modal`'s content, inactive `Tabs` children) resolve with the rest of the tree, so their function calls run and their errors are reported at message-processing time ([#2393](https://github.com/a2ui-project/a2ui/pull/2393)).
- (v0_9) Unknown component types and cyclic references are reported through the surface's `onError`, once per component and data path while the condition persists; previously nothing was reported for them. The message for an unresolvable type now reads `Unknown component type: <type>` ([#2393](https://github.com/a2ui-project/a2ui/pull/2393)).

## 0.10.2

- (v0_9) Normalize Safari placeholder text color for `DateTimeInput` by injecting WebKit-specific styles via a global stylesheet and adding the `.a2ui-date-time-input` class.

## 0.10.1

- (v0_9) Tighten resolved child list types in the basic catalog layout components.
- (v0_9) Render known Text variants (h1–h5, caption) with declarative HTML instead of Markdown. [#1516](https://github.com/a2ui-project/a2ui/issues/1516)
- (v0_9) Add missing CSS classes to `Modal`, `Tabs`, `Card` and `ChoicePicker` to align with the
  Angular and Lit implementations and integration tests.
- (v0_9) Fix `DateTimeInput` to correctly render `datetime-local`, `date` and `time` input types.

## 0.10.0

- **BREAKING CHANGE**: (v0_9) Rename Icon `path` property to `svgPath` and update component to correctly render SVG elements.
- (v0_8) Exclude SVG elements and descendants from CSS reset to restore SVG rendering. [#1252](https://github.com/a2ui-project/a2ui/pull/1252)
- Added license.

## 0.9.1

- **BREAKING CHANGE**: Renamed `createReactComponent` to `createComponentImplementation`.
- **BREAKING CHANGE**: Renamed `createBinderlessComponent` to `createBinderlessComponentImplementation`.
- **BREAKING CHANGE**: Removed `minimalCatalog`.
- (v0_9) Re-style the v0_9 catalog components using the default theme from
  `web_core`. [#1205](https://github.com/a2ui-project/a2ui/pull/1205)

## 0.8.1

- Use the `InferredComponentApiSchemaType` from `web_core` in `createComponentImplementation`.
- Adjust internal type in `Tabs` widget.

## 0.8.0

- Initial release.

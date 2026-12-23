## 0.20.1

<!-- release-notes: angular 0.20.1 range npm/angular/v0.20.0..8a9b6594f24a6b98f9d99b4f83433f60e51fbd46 -->

- Bump dependencies for compatibility with `@a2ui/web_core` `0.19.1`, which fixes the `zod` runtime dependency range from `^4.6.6` back to `^3.25.76` so fresh npm installs resolve Zod 3 instead of Zod 4 and restore dynamic data binding and template list resolution ([#4941](https://github.com/a2ui-project/a2ui/issues/4941), [#4942](https://github.com/a2ui-project/a2ui/pull/4942)).

## 0.20.0

<!-- release-notes: angular 0.20.0 range npm/angular/v0.19.0..918498f292a16bbe205b2b3df3725002d46cf17b -->

- **BREAKING CHANGE**: `SurfaceComponent` (`@a2ui/angular`, `@a2ui/angular/v0_9`) now matches `<a2ui-surface>` in addition to `<a2ui-v09-surface>`, which stays as a deprecated alias with no runtime warning, so existing `<a2ui-v09-surface>` templates keep working. Migration: (1) `createComponent(SurfaceComponent)` without `hostElement` now creates an `<a2ui-surface>` host element, so update DOM queries, styles, and test assertions that rely on the inferred tag from `a2ui-v09-surface` -> `a2ui-surface`; (2) the new selector collides with the deprecated v0.8 `Surface` from `@a2ui/angular/v0_8` (`NG0300` in development mode when a component imports both), so move any v0.8 `Surface` usage into its own standalone wrapper component instead of importing it next to `SurfaceComponent` ([#4861](https://github.com/a2ui-project/a2ui/pull/4861)).
- Add the `<a2ui-component-host>` selector to `ComponentHostComponent` using the same dual-selector pattern as `SurfaceComponent`: `<a2ui-v09-component-host>` stays as a deprecated alias with no runtime warning, `createComponent(ComponentHostComponent)` without `hostElement` now creates an `<a2ui-component-host>` host element, and surfaces keep rendering `<a2ui-v09-component-host>` internally ([#4862](https://github.com/a2ui-project/a2ui/pull/4862)).

## 0.19.0

<!-- release-notes: angular 0.19.0 range npm/angular/v0.18.0..05a4b86bff68923fd0e6d85e4b20fc6193147422 -->

- **BREAKING CHANGE**: Remove `RendererConfiguration.useUniversalComponents`, `A2uiRendererService.useUniversalComponents`, and all 18 legacy native Angular v0.9 Basic Catalog component classes (`v0_9:AudioPlayerComponent`, `v0_9:ButtonComponent`, `v0_9:CardComponent`, `v0_9:CheckBoxComponent`, `v0_9:ChoicePickerComponent`, `v0_9:ColumnComponent`, `v0_9:DateTimeInputComponent`, `v0_9:DividerComponent`, `v0_9:IconComponent`, `v0_9:ImageComponent`, `v0_9:ListComponent`, `v0_9:ModalComponent`, `v0_9:RowComponent`, `v0_9:SliderComponent`, `v0_9:TabsComponent`, `v0_9:TextComponent`, `v0_9:TextFieldComponent`, `v0_9:VideoComponent`); both v1.0 and v0.9 `BasicCatalog` and `BASIC_COMPONENTS` now back every basic component with `@a2ui/web_core` universal Web Components. Migration: remove `useUniversalComponents` from `A2UI_RENDERER_CONFIG` / `provideA2Ui(...)`, replace imports of legacy native v0.9 basic component classes with `@a2ui/web_core` universal components (or custom `CatalogComponent` implementations), and continue mounting custom Angular components natively via `NgComponentOutlet` ([#4814](https://github.com/a2ui-project/a2ui/pull/4814)).
- **BREAKING CHANGE**: Remove `UniversalOnlyComponent` and the `WebComponentImplementation` passthrough overload from `createComponentImplementation` (and `v0_9:createComponentImplementation`), adding `AngularCatalogComponent` (`AngularComponentImplementation | AngularWebComponentImplementation`), `AngularWebComponentImplementation`, `OnElementConnectedCallback`, `isAngularComponentImplementation`, and `ComponentHostComponent.hasWebComponent`, and updating `AngularCatalog`, `BASIC_COMPONENTS` (now `WebComponentImplementation[]`), `BasicCatalogBase`, `BasicCatalogOptions` (`components`, `extraComponents`), `A2uiRendererService` (`processor`, `surfaceGroup`), `SurfaceNodeResolver.resolverFor`, `AngularComponentImplementation.onElementConnected`, and `ComponentHostComponent` to hold universal Web Components directly in catalogs. Migration: pass `WebComponentImplementation` entries directly to `AngularCatalog` / `BasicCatalogOptions` instead of wrapping them with `createComponentImplementation(wcImpl, UniversalOnlyComponent)` (`createComponentImplementation(A2uiText, UniversalOnlyComponent)` -> `A2uiText`), and narrow `AngularCatalogComponent` entries with `isAngularComponentImplementation(...)` where needed ([#4734](https://github.com/a2ui-project/a2ui/pull/4734)).
- Set `data-a2ui-id` to `node.componentId` in `ComponentHostComponent` (on `<a2ui-v09-component-host>` for Angular components and on the custom element itself for universal Web Components) so tests, devtools, and tools can locate rendered components reliably ([#4449](https://github.com/a2ui-project/a2ui/pull/4449)).
- Fix `ComponentHostComponent` to provide Angular's DI `MarkdownRenderer` per surface/subtree via Lit `Context.markdown` (`context-request`) instead of overwriting `@a2ui/web_core`'s process-global `setMarkdownRenderer(...)` singleton in `A2uiRendererService`, so concurrent surfaces with distinct `MarkdownRenderer` providers no longer clobber each other or a global fallback ([#4724](https://github.com/a2ui-project/a2ui/pull/4724)).
- Bump dependencies for compatibility with `@a2ui/web_core: ^0.19.0` and `@a2ui/markdown-it: ^0.2.7`.

## 0.18.0

<!-- release-notes: angular 0.18.0 range npm/angular/v0.17.0..07ea4e39174f50bab880c41b097f6627da9735f2 -->

- **BREAKING CHANGE**: `A2uiRendererService` now defaults `useUniversalComponents` to `true` instead of `false`, rendering catalog entries backed by universal Web Components as W3C Custom Elements by default (callers using v1.0 `provideA2UI(...)` are unaffected because it already defaulted `useUniversalComponents` to `true`). Migration: pass `useUniversalComponents: false` in `A2UI_RENDERER_CONFIG` or `provideA2Ui(...)` to keep using the native Angular v0.9 basic catalog ([#4695](https://github.com/a2ui-project/a2ui/pull/4695)).
- Bump dependencies for compatibility with `@a2ui/web_core: ^0.18.0` and `@a2ui/markdown-it: ^0.2.6` (see `@a2ui/web_core` 0.18.0 release notes for upstream breaking changes including `<a2ui-choicepicker>` width).

## 0.17.0

- **BREAKING CHANGE**: With `useUniversalComponents: true`, `ComponentHostComponent` mounts Angular-backed catalog entries directly via `NgComponentOutlet` instead of wrapping them in `<a2ui-ng-<name>>`, and `AngularWcHost` (`<a2ui-ng-<name>>`) appends the Angular component's own selector element as a child when hosted inside a universal Web Component container instead of replacing it with `<a2ui-ng-<name>>`. Recommended migration: query custom Angular components by their `@Component` selector rather than `a2ui-ng-<name>` unless targeting the universal container wrapper. [#4396](https://github.com/a2ui-project/a2ui/pull/4396)
- Prevent `AngularWcHost` (`<a2ui-ng-<name>>`) from throwing on re-entrant `disconnectedCallback` calls during DOM moves, and remove its child selector element on disconnect. [#4396](https://github.com/a2ui-project/a2ui/pull/4396)
- (v0_8) Fix `Text` `additionalStyles` detection so complete 7-key and partial hinted style maps apply without requiring `h6`. A partial map that omits the active `usageHint` applies no inline styles ([#602](https://github.com/a2ui-project/a2ui/issues/602), [#4355](https://github.com/a2ui-project/a2ui/pull/4355)).
- (v0_9) `Modal` shows its overlay in a native `<dialog>` opened with `showModal()`, so it renders in the browser's top layer: it is no longer covered by host UI when an ancestor of the surface creates a stacking context, and it closes on Escape and keeps focus inside the modal. The overlay's classes and `--a2ui-modal-*` variables are unchanged; the content element no longer carries `role="dialog"`/`aria-modal`, which the `<dialog>` now provides. [#3807](https://github.com/a2ui-project/a2ui/issues/3807)

## 0.16.0

- Migrate the Angular renderer stack to Angular 22. [#3405](https://github.com/a2ui-project/a2ui/issues/3405), [#3406](https://github.com/a2ui-project/a2ui/pull/3406)
  - **BREAKING CHANGE**: `peerDependencies` on `@angular/common`, `@angular/core`, and `@angular/platform-browser` move from `^21.2.5` to `^22.2.3`. Consumers must be on Angular 22.
  - Requires TypeScript `>=6.0 <6.1` (pulled in transitively by Angular 22's `@angular/compiler-cli`).

## 0.15.0

- **BREAKING CHANGE**: `ComponentBinder.bindNode` now extracts `BoundProperty.template` on `ChildList` properties strictly from the specification's `path` key (`{componentId, path}`) and ignores non-spec `'@path'` keys. Recommended migration: pass `{componentId, path}` on `ChildList` template objects. [#4274](https://github.com/a2ui-project/a2ui/pull/4274)
- **BREAKING CHANGE**: `ComponentHostComponent` no longer assigns `element.context` when mounting universal Web Components, and `ComponentBinder.bind(context)` and `AngularWcHost.context` are deprecated in favor of `ComponentBinder.bindNode(node)` and `AngularWcHost.node`. Recommended migration: implement `node` on custom `A2uiWebComponentElement` classes instead of `context`. [#3841](https://github.com/a2ui-project/a2ui/pull/3841)
- **BREAKING CHANGE**: The host element of an Angular catalog component (`<a2ui-v09-component-host>`, or `<a2ui-ng-<name>>` from `toWebComponent`) applies the component's `accessibility` attributes: `aria-live`, `aria-hidden`, and `inert` on the host, and `aria-label` and `aria-description` on the host with `role="group"` (unless the host already has a `role`). Add `AccessibilityTargetDirective` (`a2uiAccessibilityTarget`), which moves `aria-label` and `aria-description` to the element it marks and adds `aria-invalid="true"` there while a check fails, and `ValidationErrorsDirective` (`a2uiValidationErrors`), which marks the element showing the validation errors so the target gets `aria-describedby` pointing at it. The v0.9 native basic catalog marks the control of `Button`, `CheckBox`, `Slider`, `TextField`, `Image`, `AudioPlayer`, and `Video`, and wraps the error messages of `Slider` and `TextField` in `<div class="a2ui-validation-errors">`. Recommended migration: a component that already sets `aria-label` from `props().accessibility` on an inner element should mark that element with `a2uiAccessibilityTarget`, or the label is announced twice. [#3499](https://github.com/a2ui-project/a2ui/issues/3499), [#3869](https://github.com/a2ui-project/a2ui/pull/3869)
- **BREAKING CHANGE**: With `useUniversalComponents: true`, plain `{...api, component}` catalog entries now mount inside an `<a2ui-ng-<name>>` host element, as `createComponentImplementation` entries already do. Recommended migration: update styles and selectors that expect the component as a direct child of `<a2ui-v09-component-host>`. [#4129](https://github.com/a2ui-project/a2ui/pull/4129)
- `ListComponent` hides the item of a child that renders nothing, so it leaves no empty marker or gap. `<a2ui-v09-component-host>` carries `data-a2ui-empty` while it renders nothing. [#2013](https://github.com/a2ui-project/a2ui/issues/2013)
- Import core and universal symbols from `@a2ui/web_core` and `@a2ui/web_core/universal` instead of `@a2ui/web_core/v0_9/*` across `@a2ui/angular`'s version-agnostic `core/` and `catalog/` runtime, and strip both v0.9 (`{path}`, `{call}`) and v1.0 (`{'@path'}`, `{'@call'}`) dynamic AST branches in `ComponentApiToProps`. [#4182](https://github.com/a2ui-project/a2ui/pull/4182)
- `AngularCatalog` adds `tagName` and `element` to plain `{...api, component}` entries in place, keeping entry identity. Universal elements now resolve their Angular `Injector` from the nearest `ComponentHostComponent`, then from the `A2uiRendererService` owning their surface, so several renderers can share a page. [#4129](https://github.com/a2ui-project/a2ui/pull/4129)
- `provideA2Ui`, `A2uiRendererService`, and `ComponentBinder` now keep effects on the earliest live `EnvironmentInjector` and promote the next live injector when the current host is destroyed or throws `NG0205`, preventing destroyed-injector errors across multi-spec `TestBed` runs and multi-injector applications. [#3949](https://github.com/a2ui-project/a2ui/issues/3949), [#4244](https://github.com/a2ui-project/a2ui/pull/4244)
- Add the optional `onElementConnected(element, context, injector)` field to `AngularComponentImplementation`. The nearest `ComponentHostComponent` calls it once when a universal element rendering that entry first connects, whatever the element's base class, so hosts can decorate elements they do not own. [#4143](https://github.com/a2ui-project/a2ui/pull/4143)
- Fall back to `surface.defaultCatalog ?? surface.catalog` when reporting unresolved component types in `ComponentHostComponent`, allowing unit tests with partial `SurfaceModel` and `ComponentModel` stand-ins to mount without throwing. [#3829](https://github.com/a2ui-project/a2ui/pull/3829)

## 0.14.0

- Add `metadata` (`input<A2uiMetadata | undefined>()`) and `extensions` (`computed<Extensions | undefined>()`) signals on `CatalogComponent` and `CatalogComponentInstance`, bound reactively from `ComponentNode.metadata` in `ComponentHostComponent` and `ComponentBinder.bindNode`. [#3469](https://github.com/a2ui-project/a2ui/issues/3469), [#3708](https://github.com/a2ui-project/a2ui/issues/3708), [#3757](https://github.com/a2ui-project/a2ui/pull/3757)
- **BREAKING CHANGE**: `createComponentImplementation` and `toWebComponent` keep the `allowedParents`, `allowedChildren` and `metadata` of the component they receive. The message processor now enforces them for custom Angular components, so a payload that breaks them is rejected with `UNALLOWED_PARENT` or `UNALLOWED_CHILD` (previously accepted). [#3533](https://github.com/a2ui-project/a2ui/issues/3533)
- `new AngularCatalog(id, components?, functions?, themeSchema?, instructions?)` without a `protocolVersion` constructs a `'0.9'` catalog (deprecated overload), so catalogs written against 0.9.x keep constructing. `new AngularCatalog(id, protocolVersion, ...)` is unchanged ([#3658](https://github.com/a2ui-project/a2ui/pull/3658)).
- (v0_9) Re-export `DefaultMarkdownRenderer` from `@a2ui/angular/v0_9` ([#3658](https://github.com/a2ui-project/a2ui/pull/3658)).
- Hosted components bind from the resolved `ComponentNode` instead of re-resolving each property through the `DataContext`: child references (`Child`) now carry their `node`, `ComponentBinder.bindNode` and `ComponentBinder.unbind` are new public methods, `ComponentBinder.bind(context)` is deprecated, and `CheckProps.validationResults` (`CheckValidationResult`) is available on components with `checks`. `provideA2Ui` now initializes Angular reactivity before any surface or resolver signal is created. [#3706](https://github.com/a2ui-project/a2ui/pull/3706)

## 0.13.0

- Bump dependencies for compatibility with `@a2ui/web_core: ^0.14.0`.
- (v1_0) `ComponentHostComponent` renders components on a surface whose `createSurface` names no default catalog by resolving each against its own catalog. `SurfaceModel.defaultCatalog` (and the deprecated `catalog` getter) from `@a2ui/web_core` may now be `undefined`, so code that reads `surface.defaultCatalog` must handle that case.
- Relocate package directory from `renderers/angular` to `typescript/renderers/angular`.

## 0.12.0

- Bump dependencies for compatibility with `@a2ui/web_core: ^0.13.0`.
- Migrate package root `@a2ui/angular` to export version-agnostic core services (`A2uiRendererService`, `SurfaceComponent`, `ComponentHostComponent`, etc.) and the v1.0 `BasicCatalog`.
  - **BREAKING CHANGE**: The package root no longer re-exports the v0.8 API (`export * from './v0_8/public-api'`) or the `A2UI_ANGULAR_VERSION` constant. v0.8 consumers must import from `@a2ui/angular/v0_8`.
- Maintain `@a2ui/angular/v0_9` and `@a2ui/angular/v0_8` secondary entry points for version-specific components and catalogs.
- (v0_9) Fix `ComponentHostComponent` keeping the old component mounted after a component's type or catalog changes in place. [#2824](https://github.com/a2ui-project/a2ui/pull/2824)
- Provide `provideA2UI()` and `provideA2Ui()` standalone application configuration helper functions ([#2862](https://github.com/a2ui-project/a2ui/pull/2862)).
- (v0_9) Add input validation support to `TextField` and `Slider` basic catalog components ([#2862](https://github.com/a2ui-project/a2ui/pull/2862)).
- Enforce `noImplicitOverride: true` and forbid self-package imports ([#2878](https://github.com/a2ui-project/a2ui/pull/2878)).

## 0.11.0

- (v0_9) Support markdown in universal basic catalog:
  - When `useUniversalComponents` is enabled, `A2uiRendererService` bridges `MarkdownRenderer` from Angular DI to `@a2ui/web_core`'s global markdown renderer.
  - **BREAKING CHANGE**: Removed export of `MarkdownRendererOptions` from `@a2ui/angular/v0_9`. Consumers should now import `MarkdownRendererOptions` directly from `@a2ui/web_core/v0_9`. Additionally, `provideMarkdownRenderer` now accepts `MarkdownRenderer` from `@a2ui/web_core/v0_9` (where `tagClassMap` is typed as `Record<string, string[]>`). [#2604](https://github.com/a2ui-project/a2ui/pull/2604)
- (v0_9) Support universal Web Components in the v0.9 renderer:
  - Add the `useUniversalComponents` option to `RendererConfiguration`.
  - `AngularCatalog` now also accepts plain `WebComponentImplementation` entries (universal Web Components) next to native Angular components; they render when `useUniversalComponents` is enabled. `AngularComponentImplementation` is unchanged.
  - Entries from `createComponentImplementation` now also carry a Custom Element (`tagName`, `element`): the one of a `WebComponentImplementation` API, or the Angular component wrapped into an `a2ui-ng-<name>` element. Universal container components can always render them as children, and the renderer mounts the element when `useUniversalComponents` is enabled (detected with `isWebComponentImplementation`).
  - Update `A2uiRendererService` and `ComponentHostComponent` to render either universal Web Components or native Angular components depending on `useUniversalComponents`. [#2273](https://github.com/a2ui-project/a2ui/pull/2273)

## 0.10.7

- (v0_9) Fix `ChoicePicker` radio groups colliding across surfaces: the radio group `name` now combines the surface id, component id, and data context path instead of using the surface-scoped component id alone, and checkboxes no longer receive a `name`. [#2447](https://github.com/a2ui-project/a2ui/issues/2447)

## 0.10.6

- (v0_9) Implement `createComponentImplementation` helper and deprecate `extraComponents` and `functions` in `BasicCatalogOptions` to align with the core API. [#2060](https://github.com/a2ui-project/a2ui/pull/2060)

## 0.10.5

- Add standalone helper `provideA2Ui` configuration function. [#2061](https://github.com/a2ui-project/a2ui/pull/2061)
- Standardize package entry points to `index.ts` while maintaining `public-api.ts` wrappers for backward compatibility.
- (v0_8) Export `A2uiMessageSchema` in public API.

## 0.10.4

- (v0_9) Normalize Safari placeholder text color for `DateTimeInput` by updating CSS selectors for `.a2ui-date-time-input`. [#1795](https://github.com/a2ui-project/a2ui/pull/1795)
- (v0_9) Use quoted input names in `a2ui-v09-component-host` to help it survive closure compiler minification. [#1902](https://github.com/a2ui-project/a2ui/pull/1902)

## 0.10.3

- (v0_9) Export Angular test utilities under `@a2ui/angular/testing` and secondary entry point `@a2ui/angular/v0_9/testing`. [#1737](https://github.com/a2ui-project/a2ui/pull/1737)

## 0.10.2

- (v0_9) Align with signal implementation changes in `@a2ui/web_core`.

## 0.10.1

- (v0_8) Export `MarkdownRenderer` in public API of v0.8. [#1658](https://github.com/a2ui-project/a2ui/pull/1658)
- (v0_9) Fix null de-referencing TypeError in `ComponentBinder` when `children` property is null or undefined. [#1472](https://github.com/a2ui-project/a2ui/pull/1472)
- (v0_8) Fix Icon component to handle camelCase and TitleCase names by converting them to snake_case for `g-icon`.
- (v0_8) Fix Modal component styling and position fixed for overlay.
- (v0_9) Remove `placeholder` prop support from the `TextField` component, since it was not part of the v0_9 basic catalog schema. [#1372](https://github.com/a2ui-project/a2ui/pull/1372)
- (v0_9) Preserve `checks` property in `ExtendedProps` type. [#1523](https://github.com/a2ui-project/a2ui/pull/1523)

## 0.10.0

- **BREAKING CHANGE**: (v0_9) Rename Icon `path` property to `svgPath` to fix type collision and avoid forced casts.
- **BREAKING CHANGE**: `BoundProperty.raw` is now `unknown` instead of `any`. Recommended migration: replace `raw` access with typed sibling fields where available (e.g. use the new `template` field instead of `raw.componentId`/`raw.path`). [#1312](https://github.com/a2ui-project/a2ui/pull/1312)
- **BREAKING CHANGE**: `BoundProperty<T = unknown>`: the default generic is now `unknown` instead of `any`. Recommended migration: provide explicit type arguments (e.g. `BoundProperty<string>`) at usage sites that previously relied on the default. Code typed via `ComponentApiToProps<Api>` is unaffected. [#1312](https://github.com/a2ui-project/a2ui/pull/1312)
- `props()['children']?.value()` is now typed `Child[]` (was `Child`, despite runtime always returning an array). [#1312](https://github.com/a2ui-project/a2ui/pull/1312)
- (v0_9) Improve type safety of `props()` in Catalog components. Custom catalog
  components should extend the base class `CatalogComponent` from
  `import {CatalogComponent} from '@a2ui/web_core/v0_9/'` or implement the
  interface `CatalogComponentInstance`. [#1320](https://github.com/a2ui-project/a2ui/pull/1320)

## 0.9.1

- (v0_9) Re-style the v0_9 catalog components using the default theme from
  `web_core`. [#1166](https://github.com/a2ui-project/a2ui/pull/1166)

## 0.8.5

- Handle `TextField.type` renamed to `TextField.textFieldType`.

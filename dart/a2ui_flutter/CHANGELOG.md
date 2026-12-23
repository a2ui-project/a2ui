<!--
 Copyright 2024 Google LLC

 Licensed under the Apache License, Version 2.0 (the "License");
 you may not use this file except in compliance with the License.
 You may obtain a copy of the License at

     https://www.apache.org/licenses/LICENSE-2.0

 Unless required by applicable law or agreed to in writing, software
 distributed under the License is distributed on an "AS IS" BASIS,
 WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 See the License for the specific language governing permissions and
 limitations under the License.
-->

# [a2ui_flutter](https://pub.dev/packages/a2ui_flutter) Changelog

## 0.8.0

<!-- release-notes: dart-a2ui_flutter 0.8.0 range dart/a2ui_flutter/v0.7.0..05a4b86bff68923fd0e6d85e4b20fc6193147422 -->

- Breaking: Requires `a2ui_core` `^0.12.0` for compatibility with the breaking `a2ui_core` `0.12.0` release (see `dart-a2ui_core` `0.12.0` in upstream release notes). Migration: update your `a2ui_core` dependency constraint to `^0.12.0` and adapt to `a2ui_core` `0.12.0`'s breaking changes (`MessageProcessor.addCatalog` now propagates newly registered catalogs to existing protocol-compatible surfaces, and `ExpressionParser` now parses `null` as `null` instead of `''`).

## 0.7.0

<!-- release-notes: dart-a2ui_flutter 0.7.0 range dart/a2ui_flutter/v0.6.0..f247affbfb1aaa5e2adb3f57c8fa5102fbfa8701 -->

- Breaking: Requires `a2ui_core` `^0.11.0` (`a2ui_flutter` exposes `a2ui_core` types in its public API). Migration: update `a2ui_core: ^0.10.0` -> `a2ui_core: ^0.11.0` in `pubspec.yaml` and apply the `a2ui_core` `0.11.0` breaking changes.
- Breaking: Migrate from `package:flutter/material.dart` to the standalone `material_ui` package (`package:material_ui/material_ui.dart`, `^1.0.0`). Migration: replace `package:flutter/material.dart` imports with `package:material_ui/material_ui.dart` (`import 'package:flutter/material.dart';` -> `import 'package:material_ui/material_ui.dart';`), or wrap legacy `package:flutter/material.dart` subtrees with `MaterialUiCompatibilityBridge` during incremental migration. ([#4280](https://github.com/a2ui-project/a2ui/pull/4280))
- Breaking: Basic catalog `Text` without an enclosing `A2uiMarkdown` now renders simple Markdown (italic emphasis, bold strong text, strikethrough, monospace code spans, and for body text, styled headings and bulleted list items) instead of stripping Markdown markers. Migration: wrap the surface in `A2uiMarkdown` to supply custom Markdown rendering (`A2uiSurface(...)` -> `A2uiMarkdown(builder: ..., child: A2uiSurface(...))`). ([#4377](https://github.com/a2ui-project/a2ui/pull/4377))
- Add `A2uiFallbacks`, `A2uiPendingInfo`, `A2uiErrorInfo`, `A2uiFallbackError`, the optional `fallbacks` parameter on `A2uiSurface`, and `buildChildOrNull` so apps can render custom widgets for pending, unknown-type, or cyclic components. ([#3997](https://github.com/a2ui-project/a2ui/pull/3997))
- Support `data:` URLs with `image/*` MIME types (such as inline base64 PNGs) in the basic catalog `Image` component, showing the broken-image icon for non-image or undecodable data URLs. ([#3963](https://github.com/a2ui-project/a2ui/pull/3963))
- Fix `DateTimeInput` to retry text as a time only when it contains `:`, avoiding parsing plain numbers like `42` as hours. ([#4466](https://github.com/a2ui-project/a2ui/pull/4466))
- Fix `Slider` to treat infinite `min` or `max` bounds as absent instead of failing a Material assertion. ([#4108](https://github.com/a2ui-project/a2ui/pull/4108))
- Fix `NodeView` to scope the bare `accessibility` property fallback to pre-1.0 surfaces (and version-less standalone hosts) so v1.0 components can define custom object-valued `accessibility` properties without colliding with protocol semantics. ([#4712](https://github.com/a2ui-project/a2ui/pull/4712))

## 0.6.0

- **Breaking:** Requires `a2ui_core` `^0.10.0`, whose types this library
  re-exports.

## 0.5.0

- **Breaking:** Requires `a2ui_core` `^0.9.0`, whose types this library
  re-exports.

- **Breaking:** Raises the minimum Dart/Flutter SDK bounds from `sdk: ">=3.10.0 <4.0.0"` and `flutter: ">=3.38.0"` to `sdk: ">=3.13.0 <4.0.0"` and `flutter: ">=3.47.0"`. Upgrade to Flutter 3.47.0+ (Dart 3.13.0+) before updating to this release ([#4303](https://github.com/a2ui-project/a2ui/pull/4303)).
- `Slider` is named by its `label` and reads the value it shows, instead of a
  percentage. The value bubble is gone, since Flutter reads its text as the
  slider's name; the value stays on screen above the track
  ([#3411](https://github.com/a2ui-project/a2ui/pull/3411)).

## 0.4.0

- **Breaking:** Requires `a2ui_core` `^0.8.0`, whose types this library
  re-exports.

- `NodeView` reads `@accessibility` with a fallback to `accessibility` so v1.0 surfaces resolve `@`-prefixed accessibility attributes alongside custom `accessibility` component properties ([#1376](https://github.com/a2ui-project/a2ui/issues/1376), [#4037](https://github.com/a2ui-project/a2ui/pull/4037)).
- Add explicit type annotation in `example/lib/chat_session.dart` to satisfy the `specify_nonobvious_local_variable_types` analyzer lint on Dart 3.15+ ([#4233](https://github.com/a2ui-project/a2ui/pull/4233)).

## 0.3.0

- **Breaking:** Requires `a2ui_core` `^0.7.0`, whose types this library
  re-exports.

## 0.2.0

- **Breaking:** Requires `a2ui_core` `^0.6.0`, whose types this library
  re-exports.

## 0.1.0

- Requires `a2ui_core` `^0.5.0`.

- **Breaking:** a component that has not arrived, has an unknown type, or
  repeats one of its ancestors now renders nothing, as does the surface until
  its root arrives. Previously these showed a progress indicator or a red
  diagnostic. "Nothing" takes no layout space: Row, Column and List skip such
  children, so they get no gap and no flex share. Unknown types and cycles are
  still reported to the surface's error listeners. Apps that showed users the
  old indicator should render their own loading state until the fallback API
  from [#2013](https://github.com/a2ui-project/a2ui/issues/2013) lands
  ([#3714](https://github.com/a2ui-project/a2ui/pull/3714)).
- `TextField` (v0.9) compiles `validationRegexp` through `compileGuarded` from
  `package:a2ui_core/a2ui_core.dart`; when the portable regex subset guard
  rejects a pattern, the regex constraint is disabled and an `EXPRESSION_ERROR`
  is reported once on the surface error channel
  ([#3854](https://github.com/a2ui-project/a2ui/pull/3854)).
- Dynamic bindings in `accessibility` attributes (`label`, `description`,
  `live`, and `hidden`) now update `NodeView` semantics reactively
  ([#3583](https://github.com/a2ui-project/a2ui/pull/3583)).
- `NodeView` subscribes to `node.metadata` so custom `ComponentImplementation` widgets rebuild when component extension metadata changes, and `ComponentProps.action(key)` returns a `NodeAction?` accepting optional `ActionDispatchOptions(metadata: ...)` ([#3469](https://github.com/a2ui-project/a2ui/issues/3469), [#3708](https://github.com/a2ui-project/a2ui/issues/3708), [#3757](https://github.com/a2ui-project/a2ui/pull/3757)).
- `ComponentImplementation` takes `allowedParents` and `allowedChildren`, so a
  custom Flutter component can declare where it may appear. The message
  processor rejects a payload that breaks them with `UNALLOWED_PARENT` or
  `UNALLOWED_CHILD`. The basic catalog components keep the constraints of
  their catalog definition
  ([#3533](https://github.com/a2ui-project/a2ui/issues/3533)).
- `Image` keeps its `description` when it does not load: the broken-image icon
  is labelled with it, as an `alt` text is on the web
  ([#3412](https://github.com/a2ui-project/a2ui/pull/3412)).

## 0.0.1-wip003

- An `accessibility.live` of `polite` or `assertive` makes a component a live
  region, and an `accessibility.hidden` that is true excludes it and its
  subtree from semantics.
- `ComponentProps.asBoolean` reads a validation result as its validity.
- `ComponentProps.validationResults` holds the failing checks, and the basic
  inputs other than Button show one of `warning` or `info` severity as a
  hint.
- A Text that no `A2uiMarkdown` renders shows its text without common
  Markdown markers, and a body Text that is one Markdown heading line takes
  the style of its level.
- The v1.0 Video shows its `posterUrl` until playback starts.
- The v1.0 Slider moves in its `steps`.
- The v1.0 TextField shows its `placeholder`.
- The v1.0 TextField does not check `validationRegexp`, which v1.0 removed.
- **Breaking:** `package:a2ui_flutter/basic_catalog.dart` now implements the
  v1.0 basic catalog under the same names. v0.9 code that still imports it
  compiles, but registers the v1.0 catalog, which its v0.9 surfaces do not
  name.
- **Breaking:** The v0.9 basic catalog moved to
  `package:a2ui_flutter/v0_9/basic_catalog.dart`, under the same names.
- Error and warning listeners no longer run while an `A2uiSurface` builds, so
  they may call `setState` directly instead of deferring it to the next frame.
- Ignore `deprecated_member_use` warnings on `package:flutter/material.dart` imports on Flutter beta (#3235).
- Initial version.

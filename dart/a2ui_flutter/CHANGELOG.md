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

## Unreleased

- **Breaking:** A Text that no `A2uiMarkdown` renders now renders simple
  Markdown instead of only removing its markers: emphasis in italics, strong
  text in bold, strikethrough with a line through it, and code spans in a
  monospace font. A body Text also styles every heading line by its level and
  starts list items with a bullet, which screen readers skip. Wrap the surface
  in an `A2uiMarkdown` to render Markdown with a package of your choice
  ([#4377](https://github.com/a2ui-project/a2ui/pull/4377)).
- **Breaking:** Migrates from `package:flutter/material.dart` to the standalone `material_ui` package (`package:material_ui/material_ui.dart`, `^1.0.0`). Migrate your app to the standalone `material_ui` package following the [Flutter Material UI migration guide](https://docs.flutter.dev/release/breaking-changes/material-ui-and-cupertino-ui) (or wrap legacy `package:flutter/material.dart` subtrees with `MaterialUiCompatibilityBridge` during incremental migration) ([#3235](https://github.com/a2ui-project/a2ui/issues/3235), [#4280](https://github.com/a2ui-project/a2ui/pull/4280)).
- **Breaking:** `A2uiMarkdownBuilder` takes a fourth argument, an
  `A2uiMarkdownUrlSanitizer` bound to the Text and the surface's URL security
  policy. A builder that renders links or images passes each link target
  through it as `UrlContext.navigation` and each image source as
  `UrlContext.media`, and opens or loads only the URL it returns; a blocked
  URL returns null and is reported as a `URL_BLOCKED` warning. To migrate, add
  the parameter to your builder and route link and image URLs through it
  ([#4045](https://github.com/a2ui-project/a2ui/issues/4045),
  [#4120](https://github.com/a2ui-project/a2ui/pull/4120)).
- **Breaking:** `Image`, `Video` and `AudioPlayer` load the URLs the surface's
  URL security policy resolved, in place of their own `http`/`https` check.
  A URL the policy blocks (by default `javascript:`, `file:`, SVG and
  non-media `data:` URLs, and `http(s)` URLs without a host) resolves to no
  URL: `Image` renders nothing, where it used to show a broken-image icon,
  and `Video` and `AudioPlayer` show an idle player with playback disabled,
  as for a missing URL, where they used to show a failure icon. A player
  shows a failure for an allowed URL it can't stream, such as a `data:` or
  relative URL. Set `urlSecurityPolicy` on `MessageProcessor` to limit which
  hosts media loads from
  ([#4045](https://github.com/a2ui-project/a2ui/issues/4045),
  [#4120](https://github.com/a2ui-project/a2ui/pull/4120)).
- Adds `A2uiMediaImage`, which shows an image from a URL the policy allowed:
  it fetches an `http` or `https` URL, decodes a `data:` URL of an `image/*`
  type in memory, and builds its error widget for any other URL, such as a
  relative one, a `data:` URL that doesn't decode, or a URL the URL baseline
  blocks. `Image` and the `Video` poster use it. Use it in an
  `A2uiMarkdownBuilder` image builder so allowed `data:` images in markdown
  show too
  ([#4045](https://github.com/a2ui-project/a2ui/issues/4045),
  [#4120](https://github.com/a2ui-project/a2ui/pull/4120)).
- `Image` renders a `data:` URL of an `image/*` type, such as an inline
  base64 PNG, as the web renderers do since
  [#3108](https://github.com/a2ui-project/a2ui/pull/3108). The URL security
  policy blocks a `data:` URL of a type other than raster image, audio or
  video, which renders nothing; an allowed one that does not decode shows the
  broken-image icon ([#3963](https://github.com/a2ui-project/a2ui/pull/3963),
  [#4120](https://github.com/a2ui-project/a2ui/pull/4120)).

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

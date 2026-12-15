# A2UI Core (`a2ui_core`)

`a2ui_core` is the framework-agnostic Dart SDK for the A2UI protocol (v0.9, v0.9.1, and v1.0). It provides protocol envelopes, catalog schemas and function evaluation, reactive surface and data state models, payload validation, component tree resolution, and bidirectional RPC handling.

## Features

- Protocol message parsing and validation for v0.9, v0.9.1, and v1.0 envelopes (`createSurface`, `updateComponents`, `updateDataModel`, `deleteSurface`).
- Reactive state management built on `preact_signals` (`SurfaceGroupModel`, `SurfaceModel`, `SurfaceComponentsModel`, `DataModel`) and typed lifecycle notifications (`EventSource`, `EventNotifier`, `Subscription`).
- Built-in basic catalogs (`BasicCatalog.v0_9()` and `BasicCatalog.v1_0()`) implementing the 14 standard validation, formatting, and logic functions, plus `Catalog.fromJson` for custom JSON Schema catalogs.
- Reactive component resolution (`NodeResolver`, `ComponentNode`, `GenericBinder`, `DataContext`, `ComponentContext`) with `ResolvedBinding<T>` and `WritableBinding<T>` wrappers for framework adapters.
- Bidirectional RPC coordination (`RpcHandler`) for v1.0 agent-to-renderer and renderer-to-agent function calls, cancellation, and structured error reporting.

> [!IMPORTANT]
> `a2ui_core` targets A2UI protocol v0.9 and later (`v0.9`, `v0.9.1`, and `v1.0`). Legacy v0.8 payloads are not supported by the runtime processor.

## Architecture

```mermaid
graph TD
    MP["MessageProcessor"] -->|Applies operations| SGM["SurfaceGroupModel"]
    SGM -->|Manages surfaces| SM["SurfaceModel"]
    SM -->|Component graph| SCM["SurfaceComponentsModel"]
    SM -->|Reactive state| DM["DataModel"]
    SM --> NR["NodeResolver"]
    SCM --> GB["GenericBinder"]
    DM --> DC["DataContext"]
    DC --> GB
    GB --> NR
```

### Package Structure (`lib/src/`)

#### Core State & Catalogs (`lib/src/core/`)

`Catalog`, `ComponentApi`, `FunctionApi`, `FunctionImplementation`, `SurfaceGroupModel`, `SurfaceModel`, `SurfaceComponentsModel`, `ComponentModel`, `DataModel`, `CommonSchemas`, and `A2uiRendererCapabilities`.

#### Basic Catalog (`lib/src/basic_catalog/`)

`BasicCatalog.v0_9()` and `BasicCatalog.v1_0()` with evaluable implementations of `required`, `regex`, `length`, `numeric`, `email`, `formatString`, `formatNumber`, `formatCurrency`, `formatDate`, `pluralize`, `openUrl`, `and`, `or`, and `not`, plus standalone `FormatStringFunction`.

#### Message Processing (`lib/src/processing/`)

`MessageProcessor` and version adapters (`VersionAdapter`, `V0_9Adapter`, `V1_0Adapter`, `VersionAdapterRegistry`) that normalize wire envelopes into `InternalOperation` records.

#### Expressions (`lib/src/expressions/`)

`ExpressionParser` for `${...}` string interpolation, JSON Pointer path bindings, and nested function call expressions.

#### Resolution & Binding (`lib/src/resolution/`)

`DataContext`, `ComponentContext`, `GenericBinder`, `NodeResolver`, `ComponentNode`, `ResolvedBinding`, and `WritableBinding`.

#### Validation (`lib/src/validation/`)

`PayloadValidator`, `ValidationConfig`, `resolveSchemaRefs`, and `inlineLocalRefs` for JSON Schema Draft 2020-12 validation, topological graph checks, and composition constraints.

#### Bidirectional RPC (`lib/src/rpc/`)

`RpcHandler`, `CallOptions`, and `PendingAgentCall` for v1.0 remote function calls.

## Usage

### Processing Protocol Messages

Pass `outboundListener` with `unifiedOutbound: true` to receive every
renderer-to-agent message (`ActionMessage`, `ErrorMessage`,
`CallAgentFunctionMessage`, and `RendererFunctionResponseMessage`) through one
callback (`ErrorMessage`s from `processMessages`, `CallAgentFunctionMessage`s,
and `RendererFunctionResponseMessage`s are forwarded regardless of
`unifiedOutbound`, while runtime surface errors are emitted on
`processor.model.onError`):

```dart
import 'package:a2ui_core/a2ui_core.dart';

void main() {
  final catalog = BasicCatalog.v1_0();
  final processor = MessageProcessor(
    catalogs: [catalog],
    defaultVersion: A2uiProtocolVersion.v1_0,
    outboundListener: (RendererToAgentMessage message) {
      print('Outbound: ${message.toJson()}');
    },
    unifiedOutbound: true,
  );

  final Subscription sub = processor.model.onSurfaceCreated.subscribe((surface) {
    print('Created surface: ${surface.id}');
  });

  processor.processMessages([
    {
      'version': '1.0',
      'createSurface': {
        'surfaceId': 'main',
        'catalogId': BasicCatalog.v1_0Id,
      },
    },
    {
      'version': '1.0',
      'updateDataModel': {
        'surfaceId': 'main',
        'path': '/user/name',
        'value': 'Ada',
      },
    },
  ]);

  sub.unsubscribe();
  processor.dispose();
}
```

### Deriving a Catalog

`catalog.derive` returns a new catalog under its own id, built from entries of
`catalog` and new ones. `components` and `functions` name the entries to keep,
and `addComponents` and `addFunctions` add new ones. The new catalog does not
keep the source's `$id`, title, description or instructions, since the
instructions of the basic catalog, for example, name its id in their examples:

```dart
final chatCatalog = BasicCatalog.v1_0().derive(
  catalogId: 'https://example.com/catalogs/chat.json',
  components: ['Text', 'Image', 'Row', 'Column', 'Button'],
  addComponents: [carousel],
  functions: ['openUrl'],
  instructions: instructions,
);
```

### Resolving a Reactive Component Tree

```dart
import 'package:a2ui_core/a2ui_core.dart';

void bindSurface(SurfaceModel<ComponentApi> surface) {
  final resolver = NodeResolver(surface);
  final void Function() disposeSub =
      resolver.rootNode.subscribe((ComponentNode<ComponentApi>? root) {
    if (root == null) return;
    final Object? textProp = root.props.value['text'];
    if (textProp is ResolvedBinding) {
      print('Resolved text: ${textProp.value.value}');
    }
  });

  // Dispose when finished:
  disposeSub();
  resolver.dispose();
}
```

### Limiting URLs with a URL Security Policy

A URL security policy decides which URLs components and functions may load,
open, or embed. Set one on the processor; every surface it creates uses it.
Without one, `PermissiveUrlSecurityPolicy` applies a built-in baseline that
blocks script schemes, non-media `data:` URLs (and `data:image/svg+xml` unless
opted in via `allowedMediaDataTypes`), and URLs a parser could read as
a different host. The baseline still allows any `http(s)` host, so configure an
`AllowlistUrlSecurityPolicy` (which defaults to HTTPS-only and blocks relative
URLs and omitted contexts unless opted in) when limiting outbound hosts:

```dart
final processor = MessageProcessor(
  // Receives only URLs the policy allowed, for example to ask the user.
  catalogs: [BasicCatalog.v1_0(openUrl: launchUrl)],
  urlSecurityPolicy: AllowlistUrlSecurityPolicy(
    media: ['cdn.example.com', '*.googleusercontent.com'],
    navigation: ['*.example.com'],
  ),
);
```

The resolver checks the basic catalog's media props (`Image.url`, `Video.url`,
`Video.posterUrl`, `AudioPlayer.url`) and any custom prop marked with
`UrlSchema.media()`, `UrlSchema.navigation()`, or `UrlSchema.embed()`; a
blocked prop value resolves to null and is reported as a `URL_BLOCKED` warning
on `SurfaceModel.onWarning`, while a blocked `openUrl` call throws
`A2uiUrlBlockedError` and emits `URL_BLOCKED` on `SurfaceModel.onError`. Code
that builds its own URL calls `sanitizeUrl` on the `ComponentContext` or
`DataContext` it already has:

```dart
final String? src = context.sanitizeUrl(markdownImageUrl, UrlContext.media);
```

## Development & Testing

Run static analysis, formatting checks, and the unit and conformance test suites from `dart/a2ui_core`:

```bash
dart analyze --fatal-infos
dart format --output=none --set-exit-if-changed .
dart test
```

`dart test` skips the tests tagged `performance`, which time `processMessages` on surfaces of two sizes for `conformance/core/message_processor_scaling.yaml`, since a slow or loaded machine can fail them. Run them with `dart test -P performance`. CI runs them in a job of their own.

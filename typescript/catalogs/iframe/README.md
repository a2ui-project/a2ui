# @a2ui/catalog-iframe

The A2UI iframe catalog for web renderers. It runs untrusted web content, such as a model-generated
application or an external web app, inside a sandboxed frame that talks to the host page through
the `a2ui_*` message protocol defined in the
[WebApp iframe component specification](../../../catalogs/iframe/web_app_frame_specification.md).

The package contains:

- `iframeCatalog`, with the two universal components of the catalog (`WebAppFrameUrl` and
  `WebAppFrameSrcdoc`), `IFRAME_CATALOG_ID`, and the bundled `catalog.json` schema;
- sandbox configuration (`configureSandbox`, `resolveSandboxUrl`), `sendSandboxResourceReady`, and
  the `FrameHost` interface re-exported from [`@a2ui/sandbox`](../../utilities/sandbox/README.md);
- `WebAppFrameBridge`, the host side of the protocol: `MessagePort` handshake, two-way data model
  sync for `data.paths`, `allowedEvents`, `allowedFunctions` and `mutableData` allowlists with JSON
  Schema validation, function calls, resize requests and host context updates.

## Installation

```bash
yarn add @a2ui/catalog-iframe @a2ui/web_core lit
```

`@a2ui/web_core` and `lit` are peer dependencies: the components are universal components built on
`A2uiLitElement` from `@a2ui/web_core/v1_0`. The package also depends on `@a2ui/sandbox`, `zod`,
and `ajv`, and expects a browser environment.

## Usage

The components are custom elements that any renderer able to host universal components can render.
Register the catalog with the `MessageProcessor` next to the catalogs you already use, and serve the
sandbox asset (next section):

```ts
import {basicCatalog, MessageProcessor} from '@a2ui/web_core/v1_0';
import {iframeCatalog} from '@a2ui/catalog-iframe';

const processor = new MessageProcessor([basicCatalog, iframeCatalog]);
```

A surface resolves components through its default catalog, the `catalogId` of its `createSurface`
message, unless a component names another registered catalog with `@catalogId`. A payload that mixes
frames with basic components therefore creates the surface with the basic catalog id and marks the
frame component:

```json
{
  "id": "counter_app",
  "component": "WebAppFrameSrcdoc",
  "@catalogId": "https://a2ui.org/specification/v1_0/catalogs/iframe/catalog.json",
  "height": 160,
  "htmlContent": "..."
}
```

A frame's `allowedFunctions` resolve against the frame component's own catalog first and then the
surface default, so a frame on such a surface can call the basic catalog's functions.

## Components

Both components render one `<iframe>` in their light DOM that loads the sandbox proxy; the proxy
runs the content in an inner frame with `sandbox="allow-scripts allow-forms allow-modals"`, never
`allow-same-origin`. The proxy frame is titled with the component's `@accessibility.label` when it
has one, or "Embedded web application". They share these properties:

| Property                  | Type                                | Purpose                                                                                                 |
| ------------------------- | ----------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `height`                  | `DynamicNumber`                     | Height of the frame in CSS pixels. Without it, the element is 500px tall; see Styling.                  |
| `config`                  | object                              | Static configuration handed to the application in the `a2ui_app_frame_init` handshake.                  |
| `data.paths`              | map of key to JSON pointer          | Data model paths the application can read; their values are sent initially and whenever they change.    |
| `mutableData`             | map of key to JSON Schema           | The subset of `data.paths` keys the application may write, each with the schema its value must satisfy. |
| `allowedEvents`           | map of action name to JSON Schema   | Actions the application may dispatch, each with the schema of its payload. Anything else is dropped.    |
| `allowedFunctions`        | map of function name to JSON Schema | Catalog functions the application may call, each with the schema of its arguments.                      |
| `disableSchemaValidation` | boolean                             | Skips the JSON Schema checks; the allowlists still apply. For trusted first-party applications only.    |
| `@accessibility`          | `AccessibilityAttributes`           | `label` becomes the accessible name of the frame.                                                       |

`WebAppFrameSrcdoc` adds `htmlContent`, the HTML string to render, optionally prefixed with
`url_encoded:` when it was `encodeURIComponent`-encoded for transport. The host injects a strict
`Content-Security-Policy` meta tag into the markup (no network, no form submission, no nested
frames; an author policy is kept and can only narrow it) and a script that turns hyperlink clicks
into `open_url` actions instead of navigations. List `open_url` in `allowedEvents` to receive them.
An empty value loads nothing.

`WebAppFrameUrl` adds `url`, a `DynamicString` with the `http` or `https` URL of the application.
The host appends its own origin as the `origin` query parameter so the application can address its
messages to it; other schemes load nothing and are reported once with `console.warn`.

A message that renders a counter app sharing `/counter/count` with the surface (markup shortened):

```json
{
  "version": "1.0",
  "updateComponents": {
    "surfaceId": "shared-counter",
    "components": [
      {
        "id": "counter_app",
        "component": "WebAppFrameSrcdoc",
        "height": 160,
        "data": {"paths": {"count": "/counter/count", "label": "/counter/label"}},
        "mutableData": {"count": {"type": "integer", "minimum": 0}},
        "allowedEvents": {
          "counter_saved": {
            "type": "object",
            "properties": {"count": {"type": "integer"}},
            "required": ["count"],
            "additionalProperties": false
          }
        },
        "htmlContent": "<!doctype html><html><body><p id=\"status\"></p><script>...</script></body></html>"
      }
    ]
  }
}
```

The application inside receives `{count: 0, label: "clicks"}` in the handshake, writes `count` back
through `a2ui_data_model_change`, and dispatches `counter_saved`, which reaches the host as an
action of the `counter_app` component. Property changes are applied live: a new `htmlContent` or
`url` reloads the content and reconnects the bridge, and a new `height` resizes the element.

### Styling

The components are styled through CSS custom properties, which can be set on any ancestor:

| Property                               | Default                                                              | Purpose                                |
| -------------------------------------- | -------------------------------------------------------------------- | -------------------------------------- |
| `--a2ui-sandboxed-frame-height`        | `500px`                                                              | Height used when `height` is absent.   |
| `--a2ui-sandboxed-frame-border`        | `var(--a2ui-border-width, 1px) solid var(--a2ui-color-border, #ccc)` | Border around the frame.               |
| `--a2ui-sandboxed-frame-border-radius` | `var(--a2ui-border-radius, 8px)`                                     | Corner radius.                         |
| `--a2ui-sandboxed-frame-background`    | `#fff`                                                               | Background behind transparent content. |
| `--a2ui-sandboxed-frame-error-padding` | `var(--a2ui-spacing-m, 12px)`                                        | Padding around the error alert.        |
| `--a2ui-sandboxed-frame-error-color`   | `var(--a2ui-color-error, #b3261e)`                                   | Text color of the error alert.         |

An application that asks for a size through `a2ui_size_changed` resizes the frame and the element
within the limits of the bridge (100px to 2000px high); the next `height` property change takes
over again.

## Sandbox asset

Untrusted content never runs directly in the host page. The host embeds `sandbox.html`, an
un-sandboxed proxy page served from the host's own origin, and the proxy creates a strictly sandboxed
inner frame (`allow-scripts allow-forms allow-modals`, no `allow-same-origin`, no top navigation, no
popups, every sensitive permission denied unless delegated) for the actual content. This double
iframe keeps the outer frame reachable for developer tools and browser extensions, which crash with
`SecurityError` when they meet a sandboxed frame directly in the page, while the content runs in an
opaque origin with no access to the host's cookies, storage or DOM. The proxy checks the embedding
page's origin, relays messages between the host and the inner frame, and rejects everything else.

For inline HTML, the proxy also adds a `frame-src 'none'` policy to its own page so the browser
refuses navigations of the inner frame before requesting another document. If the inner frame loads
a second time or triggers a `frame-src` violation, the proxy drops the inner frame, stops relaying
in both directions, and sends an `a2ui_sandbox_error` message with code `inner_frame_navigated`. The
component disconnects the bridge, hides the frame behind a `role="alert"` message, and dispatches an
`a2ui-sandbox-error` custom event with `{code, message}` as `detail`. Setting a new `htmlContent` or
`url` clears the alert and reloads the proxy.

The proxy pages are shipped by the [`@a2ui/sandbox`](../../utilities/sandbox/README.md) dependency
in its `sandbox/` directory (`dist/sandbox/` in the repository):

| File               | Purpose                                                                                                                                 |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------- |
| `sandbox.html`     | Inline HTML content (`srcdoc`). Its CSP forbids plugins; the proxy adds `frame-src 'none'` on itself and injects a strict `<meta>` CSP. |
| `sandbox-url.html` | External URLs. Its CSP allows the inner frame to load any `http`, `https`, `blob:`, or `data:` URL.                                     |
| `sandbox.js`       | The proxy script, shared by both pages.                                                                                                 |

Copy that directory into your app's static assets so it is served at `/a2ui-sandbox/` on your
origin:

- Angular CLI: add an entry to the `assets` array of your build options in `angular.json`:

  ```json
  {
    "glob": "**/*",
    "input": "node_modules/@a2ui/sandbox/sandbox",
    "output": "a2ui-sandbox"
  }
  ```

- Vite: either copy the directory into `public/a2ui-sandbox/` (Vite serves `publicDir` as is), or use
  a static-copy plugin such as `vite-plugin-static-copy` with
  `{src: 'node_modules/@a2ui/sandbox/sandbox/*', dest: 'a2ui-sandbox'}`. In an ESM `vite.config.ts`
  (including under strict `node_modules` layouts such as pnpm or Yarn PnP where transitive
  dependencies are not hoisted to root `node_modules`), resolve the directory through
  `@a2ui/catalog-iframe`'s module context:

  ```ts
  import {createRequire} from 'node:module';
  import {dirname} from 'node:path';

  const fromRoot = createRequire(import.meta.url);
  const fromIframe = createRequire(fromRoot.resolve('@a2ui/catalog-iframe'));
  const sandboxDir = dirname(fromIframe.resolve('@a2ui/sandbox/sandbox/sandbox.html'));
  ```

- Plain static server: copy `node_modules/@a2ui/sandbox/sandbox` to `<web root>/a2ui-sandbox`. If
  you use a strict package manager (such as pnpm) and add `@a2ui/sandbox` as a direct dependency to
  access `node_modules/@a2ui/sandbox/sandbox`, pin a version range compatible with
  `@a2ui/catalog-iframe`'s `@a2ui/sandbox` dependency so only one copy is installed and
  `configureSandbox` state stays shared.

Any other catalog built on `@a2ui/sandbox` shares this same proxy, so an application that uses
multiple sandboxed catalogs serves the directory once.

The default proxy URL is `/a2ui-sandbox/sandbox.html` (and `/a2ui-sandbox/sandbox-url.html` for
external URLs), resolved against the document base URL. To serve the directory somewhere else, set
the base URL once at startup:

```ts
import {configureSandbox} from '@a2ui/catalog-iframe';

configureSandbox({baseUrl: '/static/frames/'});
```

`resolveSandboxUrl('html')` and `resolveSandboxUrl('url')` return the URLs the components load.

The proxy runs a self-test on startup: it fails unless it is isolated from the top window, which is
only the case when the proxy is served from another origin than the host page. On the default
same-origin deployment the test cannot pass, so the URL carries `disable_security_self_test=true`
automatically. To serve the proxy from a dedicated origin (the stronger isolation), point `baseUrl`
at it and list the host origin in the proxy page, which then keeps the self-test enabled:

```html
<meta name="a2ui-sandbox-host-origins" content="https://app.example.com" />
```

`configureSandbox({disableSecuritySelfTest: true | false})` overrides the automatic choice.

## Host bridge

The components own their bridge; this section is for hosts that embed a frame without the
components. `WebAppFrameBridge` connects one frame to the surface that renders it. It takes the
frame element, a `FrameHost` (five functions: read, write and subscribe to a data model path,
invoke a catalog function, dispatch an action), the origin the proxy is served from, and a function
that returns the component's current properties:

```ts
import {resolveSandboxUrl, sendSandboxResourceReady, WebAppFrameBridge} from '@a2ui/catalog-iframe';

const sandboxUrl = resolveSandboxUrl('html');
frame.src = sandboxUrl.href;

const bridge = new WebAppFrameBridge({
  frame,
  host,
  sandboxOrigin: sandboxUrl.origin,
  getProps: () => ({
    config: props.config,
    dataPaths: props.data?.paths,
    allowedEvents: props.allowedEvents,
    allowedFunctions: props.allowedFunctions,
    mutableData: props.mutableData,
    disableSchemaValidation: props.disableSchemaValidation,
  }),
  onSandboxProxyReady: () => {
    sendSandboxResourceReady({frame, sandboxOrigin: sandboxUrl.origin, protocol: 'a2ui', resource});
  },
});
bridge.start();
// Later, when the component is removed:
bridge.dispose();
```

Every message from the frame is checked for prototype pollution keys, nesting depth and size, parsed
against the wire schema, matched against the allowlist of its kind and validated against the JSON
Schema listed there, in that order. Anything that fails is dropped with a `console.warn`; function
calls get an error reply (`NOT_ALLOWED`, `VALIDATION_ERROR` or `EXECUTION_ERROR`).

## Writing another sandboxed frame component

Both components extend `SandboxedFrameElement` from `@a2ui/sandbox/lit` and adapt `ComponentContext`
through `ComponentContextFrameHost` from `@a2ui/sandbox`. Those helpers are published by
[`@a2ui/sandbox`](../../utilities/sandbox/README.md) rather than re-exported here, so another
catalog can add its own sandboxed frame component without depending on `@a2ui/catalog-iframe`:

```ts
import {ComponentContextFrameHost} from '@a2ui/sandbox';
import {frameHeightFromProp, frameTitleFromProps, SandboxedFrameElement} from '@a2ui/sandbox/lit';

class MyFrameElement extends SandboxedFrameElement<typeof MyFrameApi> {
  protected override readonly api = MyFrameApi;
  protected readonly sandboxMode = 'html' as const;
  protected readonly sandboxProtocol = 'a2ui' as const;

  protected resolveResource() {
    return {html: this.controller.props.markup};
  }
  protected resolveHeight() {
    return frameHeightFromProp(this.controller.props.height);
  }
  protected resolveTitle() {
    return frameTitleFromProps(this.controller.props.accessibility, 'My frame');
  }
  protected connectFrame(frame: HTMLIFrameElement, sandboxOrigin: string) {
    const bridge = new MyBridge({
      frame,
      sandboxOrigin,
      host: new ComponentContextFrameHost(this.context),
    });
    bridge.start();
    return () => bridge.dispose();
  }
}
```

Bridges that do not apply resize requests themselves can call the protected
`requestFrameSize(width, height)` of `SandboxedFrameElement`.

## Development

The package lives in the [A2UI monorepo](https://github.com/a2ui-project/a2ui) under
`typescript/catalogs/iframe`. The double-iframe sandbox proxy and the host helpers shared with
`@a2ui/catalog-mcp` live in [`@a2ui/sandbox`](../../utilities/sandbox/README.md)
(`typescript/utilities/sandbox`).

```bash
yarn install --immutable
yarn workspace @a2ui/catalog-iframe run build   # builds dependencies, copies catalog.json, and compiles
yarn workspace @a2ui/catalog-iframe run test    # type-checks the tests and runs them with Karma in headless Chrome
yarn workspace @a2ui/catalog-iframe run lint
```

## License

Apache 2.0

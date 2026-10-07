# `@a2ui/sandbox`

Double-iframe sandbox proxy and host-side helpers for A2UI web catalogs that embed untrusted HTML or web applications (such as [`@a2ui/catalog-mcp`](../../catalogs/mcp/README.md) and third-party or labs frame catalogs).

The MCP Apps specification requires web hosts to wrap embedded views in a sandbox proxy and recommends serving that proxy from a dedicated origin. This package implements that proxy once for every catalog package. The outer frame is the proxy page, embedded without a `sandbox` attribute because it checks who embeds it (`document.referrer`) and exchanges messages with the host by origin. The inner frame holds the untrusted content, omitting `allow-same-origin` by default and always stripping it for inline HTML (while allowing external `url` frames to opt in when configured by the host), and the proxy relays messages between the host and that inner frame. The [web app frame specification](../../../catalogs/iframe/web_app_frame_specification.md) and the [MCP App specification](../../../catalogs/mcp/v1/mcp_app_specification.md) define the controls.

By default the proxy is served from the host's own origin (`/a2ui-sandbox/`). That is convenient but gives no origin isolation beyond the sandboxed inner frame itself and disables the proxy's cross-origin self-test. Production hosts should serve the proxy from a dedicated origin by pointing `configureSandbox({baseUrl})` at it and listing the host origin in the proxy page's `a2ui-sandbox-host-origins` meta tag. Even when same-origin, the proxy still gives the content a controlled embedding document: `srcdoc` documents inherit the embedding document's CSP, so the proxy page sets only `object-src 'none'` and leaves `script-src`, `style-src` and the rest to the CSP `<meta>` the proxy injects into every inline document. Author CSP tags are kept, so the effective policy is the intersection of the proxy page's, the injected one and the author's; an author tag can narrow the policy but never widen it. The proxy also keeps a single code path regardless of where it is served.

The injected CSP binds only the document the proxy loads, so the proxy also keeps the inner frame on it. Before it loads inline HTML, the proxy adds a `frame-src` policy to its own page: `'none'`, or the resource's narrowed `frameDomains` (bare wildcards and scheme-only entries like `*`, `https:`, `data:`, and `blob:` are rejected). A page's `frame-src` applies to every navigation of its child frames, including ones the child starts itself, so a `location.href = …` to a network origin outside `frameDomains`, or to a `data:` or `blob:` document, is refused before the browser requests it. The `srcdoc` document inherits the policy, and its own `frame-src` has the same list, so nested frames work as before (note that origins in `frameDomains` are also reachable by inner-frame navigation, caught only after `load` completes). As a second line, every resource gets a fresh inner frame, and a second `load` of that frame or a `frame-src` violation counts as a navigation. The proxy then removes the frame, stops relaying in both directions, and reports `inner_frame_navigated` to the host in both framings: an `a2ui_sandbox_error` envelope and an MCP `ui/notifications/sandbox-error` notification. The proxy also drops inner-frame messages that try to spoof proxy ready or error notifications. Page CSP policies cannot be removed once added, so switching to a resource with different `frameDomains` or to an external URL requires the host to reload the outer proxy iframe (`SandboxedFrameElement` does this automatically; a custom host that skips the reload receives `policy_reload_required`). External URLs bring their own policies and network access, so they rely on the second-`load` check and strict origin pinning when `allow-same-origin` is set.

## Entry points

| Export                    | Contents                                                                                                                                                                                                      |
| :------------------------ | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `@a2ui/sandbox`           | Framework-agnostic proxy helpers, handshake and error utilities, payload validation, `DataModelSync`, `FrameSizing`, `configureSandbox`, `ComponentContextFrameHost`. Has no UI framework runtime dependency. |
| `@a2ui/sandbox/lit`       | `SandboxedFrameElement`, `SANDBOX_ERROR_EVENT`, `frameHeightFromProp`, and `frameTitleFromProps` (requires optional peer dependency `lit`).                                                                   |
| `@a2ui/sandbox/testing`   | `FakeFrameHost` for bridge and component unit tests.                                                                                                                                                          |
| `@a2ui/sandbox/sandbox/*` | Built static proxy assets (`sandbox.html`, `sandbox-url.html`, `sandbox.js`), shipped in `sandbox/` in the published package (`dist/sandbox/` in the repository).                                             |

## Serving the proxy assets

Copy the built proxy directory (`node_modules/@a2ui/sandbox/sandbox`, or resolve it programmatically in ESM with `path.dirname(createRequire(import.meta.url).resolve('@a2ui/sandbox/sandbox/sandbox.html'))`) into your app's static assets so it is served at `/a2ui-sandbox/` on your origin:

- **Angular CLI**: add an entry to the `assets` array in `angular.json`:

  ```json
  {
    "glob": "**/*",
    "input": "node_modules/@a2ui/sandbox/sandbox",
    "output": "a2ui-sandbox"
  }
  ```

- **Vite**: copy the directory into `public/a2ui-sandbox/`, or use `vite-plugin-static-copy` with `{src: 'node_modules/@a2ui/sandbox/sandbox/*', dest: 'a2ui-sandbox'}`.
- **Plain static server**: copy `node_modules/@a2ui/sandbox/sandbox` to `<web root>/a2ui-sandbox`.

To serve the directory from another path or a dedicated origin, call `configureSandbox({baseUrl})` once at startup.

## Module layout

### The proxy

| File                                       | Role                                                                                                                                                                                                                                                                                                                |
| :----------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `src/sandbox.html`, `src/sandbox-url.html` | The proxy pages: `sandbox.html` for inline HTML content (its CSP only forbids plugins, because `srcdoc` inherits it and the proxy injects the inner document's policy as a CSP `<meta>`) and `sandbox-url.html` for an external URL (its CSP allows the inner frame to load any `http(s)`, `blob:` or `data:` URL). |
| `src/sandbox.ts`                           | The proxy logic: origin and referrer checks, permissions policy merge, top navigation blocking, sandbox flags and CSP of the inner frame, the navigation lock of the inner frame, the ready and error notifications of both protocols and the `disable_security_self_test` parameter.                               |
| `src/sandbox_main.ts`                      | Entry point of the proxy bundle; calls `startSandboxProxy` with the real `window`.                                                                                                                                                                                                                                  |

`scripts/build-sandbox.mjs` bundles `src/sandbox_main.ts` with esbuild into `dist/sandbox/sandbox.js` and copies both HTML pages alongside it.

### Host-side helpers

| File                                  | Role                                                                                                                                                                       |
| :------------------------------------ | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/frame_host.ts`                   | `FrameHost`: what a bridge needs from the component that renders the frame (data paths, catalog functions, actions).                                                       |
| `src/sandbox_config.ts`               | Where the host serves the proxy pages: `configureSandbox`, `resolveSandboxUrl`.                                                                                            |
| `src/sandbox_bootstrap.ts`            | Host side of the proxy handshake: proxy-ready and error reports in, resource-ready out, with source window and origin checks.                                              |
| `src/payload_validation.ts`           | Structural limits of every payload that crosses the frame boundary: prototype pollution keys, nesting depth, serialized size.                                              |
| `src/data_model_sync.ts`              | Two-way sync of the `data.paths` bindings between the surface data model and the frame, with echo suppression.                                                             |
| `src/frame_sizing.ts`                 | Clamped and throttled resize requests from the app, and the container dimensions reported back to it.                                                                      |
| `src/sandboxed_frame_element.ts`      | Base class of the frame components (`@a2ui/sandbox/lit`): renders the proxy frame, applies `height`, runs the handshake, owns the bridge lifecycle and shows proxy errors. |
| `src/component_context_frame_host.ts` | `ComponentContextFrameHost`: the `FrameHost` over a universal component's `ComponentContext`.                                                                              |
| `src/testing/fake_frame_host.ts`      | `FakeFrameHost` (`@a2ui/sandbox/testing`) for bridge tests.                                                                                                                |

## Building and testing

```bash
# Build @a2ui/web_core first, then this package
yarn workspaces foreach -R --from @a2ui/sandbox --topological-dev run build

# Or, if @a2ui/web_core is already built
yarn workspace @a2ui/sandbox run build

# Run all tests (Node export checks + Karma browser suite)
yarn workspace @a2ui/sandbox run test
```

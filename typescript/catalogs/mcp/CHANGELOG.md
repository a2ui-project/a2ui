## Unreleased

- **BREAKING CHANGE**: `McpApp` now stops embedded apps that navigate or reload their own inner iframe (disconnecting the bridge, hiding the frame behind a `role="alert"` message styled with `--a2ui-sandboxed-frame-error-padding` and `--a2ui-sandboxed-frame-error-color`, and dispatching `a2ui-sandbox-error`). Recommended migration: manage in-app navigation via component state or `location.hash`, and use `ui/open-link` for external links instead of `location.href` or `location.reload()`. [#4479](https://github.com/a2ui-project/a2ui/pull/4479)
- **BREAKING CHANGE**: Extract the double-iframe sandbox proxy and host helpers into the standalone `@a2ui/sandbox` package and depend on it instead of bundling a copy in `@a2ui/catalog-mcp/sandbox/`; remove the `SandboxConfig` type re-export from `@a2ui/catalog-mcp`. Recommended migration: import `SandboxConfig` from `@a2ui/sandbox` if referenced directly, and update static-asset copy paths from `node_modules/@a2ui/catalog-mcp/sandbox` to `node_modules/@a2ui/sandbox/sandbox` (under strict `node_modules` layouts such as pnpm or Yarn PnP, resolve `@a2ui/sandbox/sandbox/sandbox.html` from `@a2ui/catalog-mcp`'s module context or add `@a2ui/sandbox` at a matching version). [#4503](https://github.com/a2ui-project/a2ui/pull/4503)
- `McpApp` caps the `_meta.ui.csp` lists by the surface's URL security policy: each source is checked through the component's `sanitizeUrl` (`connectDomains` and `resourceDomains` as `media`, `frameDomains` as `iframe`, `baseUriDomains` as `navigation`), and sources the policy doesn't allow are removed before the CSP is built. Sources with a scheme other than `http(s)`, `ws(s)`, `data` or `blob` are removed. [#4117](https://github.com/a2ui-project/a2ui/pull/4117)
- `ui/open-link` URLs are checked as `navigation` against the surface's URL security policy; a blocked URL fails the request and a rewritten one is opened instead. [#4117](https://github.com/a2ui-project/a2ui/pull/4117)

## 0.2.0

- Bump dependencies for compatibility with `@a2ui/web_core: ^0.17.0`.

## 0.1.1

- The shared sandbox proxy accepts messages from external `url` frames configured with `allow-same-origin` when `event.origin` matches the resolved URL origin, revokes prior cross-origin and same-origin URL allowances on later resource updates, and anchors `normalizeOrigin` to a hostname boundary. [#4329](https://github.com/a2ui-project/a2ui/pull/4329)

## 0.1.0

- **BREAKING CHANGE**: `regexCapture` now validates patterns with `analyzeRegex` from `@a2ui/web_core` and compiles them in Unicode mode (`new RegExp(pattern, 'u')`), converging on the A2UI regex dialect and static safety guard (allowing lookahead assertions while rejecting lookbehind, backreferences, named groups, `\p{...}`, inline flags, and patterns that risk catastrophic backtracking) and removing the `redos-detector` dependency. Recommended migration: rewrite `regexCapture` patterns that use constructs outside the A2UI portable regex subset or exceed 256 code points. [#3854](https://github.com/a2ui-project/a2ui/pull/3854)

## 0.0.3

- Remove the experimental status markers from the package metadata and README. [#3873](https://github.com/a2ui-project/a2ui/pull/3873)

## 0.0.2

- **BREAKING CHANGE**: `callMcpTool` returns a payload with `toolName`, `toolInput`, `toolResult`, `structuredContent`, `text` and `json` instead of the raw `CallToolResult`, and writes it to `targetDataPath` when set, where the latest call to a path wins. Recommended migration: read the raw result from the `toolResult` field of the returned payload. [#3728](https://github.com/a2ui-project/a2ui/pull/3728)
- The `transformData` (standard JMESPath) data function shapes the `callMcpTool` payload into data model updates, and `split` and `regexCapture` turn text results into records, with patterns limited to a portable regular expression subset. Their `*Api` and `*Implementation` are exported for hosts that register functions one by one. [#3736](https://github.com/a2ui-project/a2ui/pull/3736), [#3574](https://github.com/a2ui-project/a2ui/pull/3574)
- The shared sandbox proxy resets the inner iframe's `sandbox` to the default flags when a resource omits `sandbox`, instead of keeping the previous resource's flags, and keeps host-provided flags as is on `url` resources; `allow-same-origin` is still dropped for inline HTML. [#3432](https://github.com/a2ui-project/a2ui/issues/3432)

## 0.0.1-alpha.2

- Emit `'1.0'` as `version` on synthesized `createSurface` and `updateComponents` messages in `callMcpTool` when creating a standalone MCP App surface, matching the unified v1.0 protocol version wire format. [#3097](https://github.com/a2ui-project/a2ui/issues/3097)
- The published package contains only the runtime build output; test files and TypeScript build info are no longer included. [#3348](https://github.com/a2ui-project/a2ui/pull/3348)
- **BREAKING CHANGE**: Hosts set up the catalog once with `configureMcpCatalog`; `createCallMcpToolImplementation`, `CallMcpToolApi` and `A2UI_MIME_TYPE` are removed and `MCP_CATALOG_ID` now identifies the v1.0 catalog (`catalogs/mcp/v1/catalog.json`, bundled as `@a2ui/catalog-mcp/catalog.json`). `callMcpTool` now hands `ui://` MCP App resources to the host. [#3186](https://github.com/a2ui-project/a2ui/pull/3186)
- The `updateDataModel` data function writes key-value pairs to the surface data model; its `UpdateDataModelApi` and `UpdateDataModelImplementation` are exported for hosts that register functions one by one. [#3573](https://github.com/a2ui-project/a2ui/pull/3573)
- Add `mcpCatalog`, the v1.0 MCP catalog with the `McpApp` universal component (`A2uiMcpApp`) and `callMcpTool`, ready to hand to a `MessageProcessor`. `McpApp` renders an MCP App in the shared sandbox, binds host data through `data.paths` and dispatches the tools it is allowed to call as A2UI actions. [#2799](https://github.com/a2ui-project/a2ui/pull/2799)

## 0.0.1-alpha.1

- `@a2ui/catalog-mcp` provides `callMcpTool`: it runs a tool on a connected MCP server, returns the raw result, and applies the A2UI messages found in the result and in the UI resources it references to the host's `MessageProcessor`. [#3171](https://github.com/a2ui-project/a2ui/pull/3171)

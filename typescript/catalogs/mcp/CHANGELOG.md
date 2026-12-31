## 0.3.3

<!-- release-notes: catalog-mcp 0.3.3 range npm/catalog-mcp/v0.3.2..935b228903a7bf0866abf0e72d038e17fac2ca1f -->

- Bump the `@modelcontextprotocol/sdk` dependency to `^1.32.0` ([#4974](https://github.com/a2ui-project/a2ui/pull/4974)).

## 0.3.2

<!-- release-notes: catalog-mcp 0.3.2 range npm/catalog-mcp/v0.3.1..8a9b6594f24a6b98f9d99b4f83433f60e51fbd46 -->

- Fix the `zod` runtime dependency range from `^4.6.6` back to `^3.25.76`, matching `@a2ui/web_core` `0.19.1` ([#4941](https://github.com/a2ui-project/a2ui/issues/4941), [#4942](https://github.com/a2ui-project/a2ui/pull/4942)).

## 0.3.1

<!-- release-notes: catalog-mcp 0.3.1 range npm/catalog-mcp/v0.3.0..05a4b86bff68923fd0e6d85e4b20fc6193147422 -->

- Bump dependencies for compatibility with `@a2ui/web_core: ^0.19.0` and `@a2ui/sandbox: ^0.1.1`.

## 0.3.0

<!-- release-notes: catalog-mcp 0.3.0 range npm/catalog-mcp/v0.2.0..07ea4e39174f50bab880c41b097f6627da9735f2 -->

- **BREAKING CHANGE**: Extract the double-iframe sandbox proxy and host helpers into the standalone `@a2ui/sandbox` package and depend on it instead of bundling `@a2ui/catalog-mcp/sandbox/`, removing the `SandboxConfig` type re-export from `@a2ui/catalog-mcp`. Migration: import `SandboxConfig` from `@a2ui/sandbox` instead of `@a2ui/catalog-mcp` (under strict `node_modules` layouts such as pnpm or Yarn PnP, add `@a2ui/sandbox` directly at a matching version), and update static-asset copy paths from `node_modules/@a2ui/catalog-mcp/sandbox` to `node_modules/@a2ui/sandbox/sandbox` (resolving `@a2ui/sandbox/sandbox/sandbox.html` from `@a2ui/catalog-mcp`'s module context under strict layouts) ([#4503](https://github.com/a2ui-project/a2ui/pull/4503)).
- Bump peer dependency for compatibility with `@a2ui/web_core: ^0.18.0`.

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

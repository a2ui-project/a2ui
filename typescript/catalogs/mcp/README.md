# A2UI MCP catalog

The A2UI MCP catalog lets A2UI surfaces invoke [Model Context Protocol](https://modelcontextprotocol.io/) tools, shape what they return, and render [MCP Apps](https://github.com/modelcontextprotocol/ext-apps). It defines the `callMcpTool` function, four data functions (`transformData`, `updateDataModel`, `split` and `regexCapture`), and the `McpApp` component, allowing agents to emit declarative payloads whose controls and bindings interact with MCP servers directly.

## Overview

A2UI separates UI layout from backend logic through catalogs. This catalog provides:

- The host supplies one hook, `getMcpClientForTool(toolName)`. The catalog uses the returned client for tool execution, UI resource reads, and tool discovery.
- Tool results are processed automatically. The catalog fetches and caches UI resources referenced by results, then applies any A2UI messages embedded in the result content.
- Tool arguments support data bindings, allowing form state to pass directly into tool calls.
- `callMcpTool` returns the text, parsed JSON and structured content of each result, and can write them to `targetDataPath`. Four data functions shape them into data model updates, so a payload can render the JSON or plain text of a tool that knows nothing about A2UI.
- The `McpApp` component embeds MCP Apps in a sandboxed double-iframe and connects them to the host through `AppBridge`.
- The catalog works with any A2UI web renderer built on `MessageProcessor`.

## Catalog specification

The canonical schema lives at [`catalogs/mcp/v1/catalog.json`](../../../catalogs/mcp/v1/catalog.json) and is bundled into this package at build time as `@a2ui/catalog-mcp/catalog.json`. The catalog ID is `https://a2ui.org/specification/v1_0/catalogs/mcp/catalog.json`, available as `mcpCatalog.id`.

`callMcpTool` takes three arguments:

| Parameter        | Type            | Required          | Description                                                                                                |
| :--------------- | :-------------- | :---------------- | :--------------------------------------------------------------------------------------------------------- |
| `name`           | `DynamicString` | Yes               | The MCP tool to execute.                                                                                   |
| `arguments`      | `object`        | No (default `{}`) | Arguments passed to the tool: an object of dynamic values, or a function call that returns one.            |
| `targetDataPath` | `DynamicString` | No                | Optional JSON Pointer path on the surface data model where the payload of each successful call is written. |

Tools are addressed by name only. A2UI payloads never name a server, because multi-server routing is resolved by the host inside `getMcpClientForTool`.

The function returns a payload with these fields:

| Field               | Value                                                                                                                                                                                                                                                                |
| :------------------ | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `toolName`          | The name of the tool.                                                                                                                                                                                                                                                |
| `toolInput`         | The resolved arguments.                                                                                                                                                                                                                                              |
| `toolResult`        | The raw MCP `CallToolResult`.                                                                                                                                                                                                                                        |
| `structuredContent` | `toolResult.structuredContent`, unchanged, when the server sends one.                                                                                                                                                                                                |
| `text`              | The `text` content blocks, joined with `\n`.                                                                                                                                                                                                                         |
| `json`              | The parsed value of `text` when it is a JSON object or array. Otherwise, for a result with two or more text blocks, the array of the parsed values of the blocks that are JSON objects or arrays, one entry per block, skipping prose. Absent when no block is JSON. |

When the result has an MCP App resource, the payload also carries its `resourceUri`, `html`, `csp` and `permissions`. With `targetDataPath`, each call replaces the object at that path with its payload. A call whose response arrives after a newer call to the same path has started does not write, so out-of-order responses, such as autocomplete suggestions, never overwrite newer ones; it still returns its payload. The function throws an `A2uiExpressionError`, and writes nothing, if the client cannot be resolved, the call returns no result, or the result has `isError: true`.

Four data functions turn that payload into data model updates (see [Data functions](#data-functions)).

## Data functions

| Function          | Arguments                                         | Returns                                                                                                                                   |
| :---------------- | :------------------------------------------------ | :---------------------------------------------------------------------------------------------------------------------------------------- |
| `transformData`   | `jmespath: DynamicString`, `data: DynamicValue`   | The result of evaluating the [JMESPath](https://jmespath.org/specification.html) expression against `data`, or `null` for missing fields. |
| `updateDataModel` | `updates: DynamicValue`                           | Nothing. Writes each key-value pair in `updates` to the surface data model.                                                               |
| `split`           | `value: DynamicValue`, `separator: DynamicString` | Substrings of `value` split by the literal `separator`, or its characters if `separator` is empty.                                        |
| `regexCapture`    | `value: DynamicValue`, `pattern: DynamicString`   | The capture groups of the first match of `pattern`, or `null` if there is no match.                                                       |

Every argument is required, and a `null` or missing argument is rejected by validation. None of the functions evaluates `@path` or `@call` objects found inside its data: a tool result is data, not an expression.

`transformData` implements standard JMESPath, with no extensions. It throws an `A2uiExpressionError` for an expression that does not parse (`Invalid JMESPath expression: ...`) or fails to evaluate.

`updateDataModel` throws an `A2uiExpressionError` for `updates` that are not a non-null plain object, or for a key that is empty or contains a `__proto__`, `constructor` or `prototype` segment. It checks every key before it writes anything, so a rejected key leaves the data model unchanged. Keys starting with `/` are absolute paths and relative keys resolve against the calling data context, such as the current row of a template list.

`split` and `regexCapture` take a single string or an array of strings in `value`, and apply the operation to each element of an array. A `null` element reads as the empty string, and a capture group that did not take part in the match reads as the empty string too.

Patterns use the A2UI regex dialect: a portable subset of ECMAScript pattern syntax in Unicode mode (`u`) with no other flags (no lookbehind assertions `(?<=`, `(?<!`, backreferences `\1` to `\9` or `\k<name>`, named groups `(?<name>`, `\p{...}`, or inline flags). Patterns are validated with `analyzeRegex` from `@a2ui/web_core` (the same parser and static safety check as the basic catalog's `regex` function) to rule out unsupported syntax and catastrophic backtracking. A pattern outside the dialect, unsafe, or longer than 256 code points raises an `A2uiExpressionError`. To test whether a string matches a pattern, use the basic catalog's `regex` function.

### Why these four

The host app chooses which MCP servers to connect to, while A2UI payloads only refer to tools by name. These four functions let an A2UI payload parse tool output directly, so the host app does not need custom parsing code for each tool. This is most useful for general-purpose hosts (like chat apps or agent playgrounds) where users or admins configure which MCP servers to connect, and the host does not know every tool's output format in advance. If your app only connects to one or two MCP servers that you control, writing a custom function in your own catalog is usually simpler (see [Need a different function?](#need-a-different-function)).

The set is closed. Every function of the catalog has to be specified, tested and implemented in every renderer, so a function earns its place only when many MCP servers need it. A survey of 28 public MCP servers picked these four:

| Function          | Why it is included                                                                                                                                                           | Example                                                                     |
| :---------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :-------------------------------------------------------------------------- |
| `transformData`   | Selects, filters and renames fields of `json`, `structuredContent` or captured rows, and builds the `{path: value}` object `updateDataModel` writes. Every chain ends in it. | `transformData({jmespath: "json[?state == 'open'].title", data: ...})`      |
| `updateDataModel` | Writes the result of a chain to several data model paths at once.                                                                                                            | `updateDataModel({updates: {"/issues": ..., "/count": ...}})`               |
| `split`           | 13 of the 28 servers return list data only as text, such as git, Tavily, Context7 and Slack. `split` cuts that text into one string per record.                              | `split({value: transformData({jmespath: "text", ...}), separator: "\n\n"})` |
| `regexCapture`    | The most common text shape is a record of `Key: value` lines. Capture groups turn each record into fields.                                                                   | `regexCapture({value: ..., pattern: "^Title: (.*)\nURL: (.*)"})`            |

### Need a different function?

Define it in a catalog of your own instead of asking for it here. Write it with `createFunctionImplementation`, give its catalog an id of your own, and register that catalog next to `mcpCatalog`:

```typescript
import {
  Catalog,
  createFunctionImplementation,
  DynamicStringSchema,
  MessageProcessor,
  basicCatalog,
} from '@a2ui/web_core/v1_0';
import {mcpCatalog} from '@a2ui/catalog-mcp';
import {z} from 'zod';

const ParseCsvImplementation = createFunctionImplementation(
  {
    name: 'parseCsv',
    returnType: 'any',
    schema: z.object({value: DynamicStringSchema}),
    description: 'Splits CSV text into rows of cells.',
  },
  ({value}) =>
    String(value)
      .split('\n')
      .map(line => line.split(',')),
);

const myCatalog = new Catalog(
  'https://example.com/catalogs/parsers.json',
  '1.0',
  [],
  [ParseCsvImplementation],
);

const processor = new MessageProcessor([basicCatalog, mcpCatalog, myCatalog], undefined, {
  outboundListener: send,
  unifiedOutbound: true,
});
```

A payload calls it with that `catalogId`, and it composes with the MCP functions like any other call:

```json
{
  "@call": "parseCsv",
  "catalogId": "https://example.com/catalogs/parsers.json",
  "args": {
    "value": {
      "@call": "transformData",
      "catalogId": "https://a2ui.org/specification/v1_0/catalogs/mcp/catalog.json",
      "args": {"jmespath": "text", "data": {"@call": "callMcpTool", "...": "..."}}
    }
  }
}
```

The agent learns about the function from your catalog schema, the same way it learns about the MCP functions. A parser that several hosts share belongs in a package of its own.

## Installation

```bash
yarn add @a2ui/catalog-mcp @modelcontextprotocol/sdk @a2ui/web_core
```

## Quick start

### Connect an MCP client

```typescript
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {SSEClientTransport} from '@modelcontextprotocol/sdk/client/sse.js';

const client = new Client({name: 'my-a2ui-client', version: '1.0.0'});
await client.connect(new SSEClientTransport(new URL('http://127.0.0.1:8000/sse')));
```

### Register the catalog and configure the host

`mcpCatalog` holds the `McpApp` component and the `callMcpTool` function. Register it with the `MessageProcessor`, then tell the catalog how to reach your MCP servers with `configureMcpCatalog`. `callMcpTool` reads that configuration when it runs, so the order of the two calls does not matter as long as both happen before the first tool call:

```typescript
import {basicCatalog, MessageProcessor} from '@a2ui/web_core/v1_0';
import {configureMcpCatalog, mcpCatalog} from '@a2ui/catalog-mcp';

const processor = new MessageProcessor([basicCatalog, mcpCatalog], undefined, {
  outboundListener: send, // forward to your agent; feed its replies to processor.processMessages
  unifiedOutbound: true,
});

configureMcpCatalog({
  getMcpClientForTool: toolName => client,
  processor,
});
```

`processor` is where the catalog sends the A2UI messages it finds in tool results and UI resources. The configuration is module-level, like the sandbox configuration below: one per page, read on every call, and `configureMcpCatalog` can be called again to change a single field.

Push every catalog before the first message arrives, since `getClientCapabilities` reports whatever the array holds when it is called.

A surface resolves components and function calls through its default catalog, the `catalogId` of its `createSurface` message, unless the component or the `@call` object names another registered catalog with its own `catalogId`. A payload that mixes basic components with `McpApp` and the MCP functions therefore needs no composed catalog: it creates the surface with the basic catalog id and sets `"catalogId": "https://a2ui.org/specification/v1_0/catalogs/mcp/catalog.json"` on the `McpApp` component and on each MCP function call, as the [catalog examples](../../../catalogs/mcp/v1/examples) do.

Function calls inside `${...}` string expressions are the exception: they resolve through the surface's default catalog. A payload that calls `callMcpTool` that way next to basic components creates its surface with a catalog that carries both; build one under the id the agent uses (`mcpCatalog.id` is the canonical one):

```typescript
import {basicCatalog, Catalog, MessageProcessor} from '@a2ui/web_core/v1_0';
import {configureMcpCatalog, mcpCatalog} from '@a2ui/catalog-mcp';

const processor = new MessageProcessor(
  [
    new Catalog(
      mcpCatalog.id,
      '1.0',
      [...basicCatalog.components.values(), ...mcpCatalog.components.values()],
      [...basicCatalog.functions.values(), ...mcpCatalog.functions.values()],
    ),
  ],
  undefined,
  {outboundListener: send, unifiedOutbound: true},
);
configureMcpCatalog({getMcpClientForTool: () => client, processor});
```

A host that only wants some of the functions registers the `*Implementation` exports it needs (`CallMcpToolImplementation`, `TransformDataImplementation`, `UpdateDataModelImplementation`, `SplitImplementation`, `RegexCaptureImplementation`) in a catalog of its own instead of `mcpCatalog`.

For multi-server setups, keep a registry of which server advertises each tool, usually built from `listTools()` at connection time, and resolve it in the same hook:

```typescript
configureMcpCatalog({
  getMcpClientForTool: toolName => mcpClients.get(toolServers.get(toolName)) ?? defaultClient,
  processor,
});
```

Resolving once per invocation is what keeps resource URIs meaningful: the UI resource read and the tool call always happen on the same connection. The resolver may be async.

The resolver returns `McpToolClient`, which is `Pick<Client, 'request' | 'readResource' | 'listTools'>`. Signatures come from the MCP SDK, so they cannot drift, but the type is structural: pass the SDK's `Client`, a wrapper that adds retries or logging, or a test double.

`configureMcpCatalog` takes two more options: `defaultVersion`, the A2UI protocol version given to decoded messages that carry none (`'1.0'` unless set), and `onMcpAppResource`, called when a tool call resolves an MCP App resource (see [Trigger tools from A2UI payloads](#trigger-tools-from-a2ui-payloads)).

Without `configureMcpCatalog`, `callMcpTool` fails with an error that says so, and `McpApp` dispatches the tool calls it allows as A2UI actions instead of executing them.

### What a tool call does

On each invocation the catalog:

1. Resolves the client through `getMcpClientForTool(toolName)` and issues `tools/call`, with progress notifications resetting the request timeout.
2. Throws if the result is missing or flags `isError`.
3. Collects UI resource URIs from `result._meta.ui.resourceUri`. When the result names none, it falls back to the URIs the tool declared under the same field in `tools/list`, so result URIs override declared ones rather than adding to them. Either field holds one URI or an array, and duplicates are dropped. Discovery runs lazily, once per client, and a discovery failure is logged and read as no declared URIs.
4. Fetches each UI resource through `resources/read`, once per URI, and decodes every content block whose `mimeType` is `application/a2ui+json`. A resource carrying several such blocks contributes all of them, and one carrying none contributes nothing.
5. Processes each UI resource in the order its URI appeared, skipping any that would recreate a live surface.
6. Processes the A2UI messages inlined in `result.content`, in content order. Only an embedded resource block declaring `application/a2ui+json` counts: a text block is prose for the model, even when it holds a message.
7. Builds the payload, writes it to `targetDataPath` unless a newer call to that path has started, and returns it.

### Invoke a tool during bootstrap

A payload can declare the call that fills its first screen, which keeps the opening screen the payload's decision rather than the host's. Store the action in the data model and resolve it once the surface exists:

```typescript
import {DataContext} from '@a2ui/web_core/v0_9';

const context = new DataContext(surface, '/');
for (const action of surface.dataModel.get('/startup') ?? []) {
  await context.resolveDynamicValue(action);
}
```

A host with no surface at all evaluates the function directly against a scratch context instead. Literal arguments never touch the context, and both paths share one resource cache because they share one function instance.

```typescript
import {DataContext, DataModel} from '@a2ui/web_core/v0_9';
import {CallMcpToolImplementation} from '@a2ui/catalog-mcp';

const context = new DataContext({dataModel: new DataModel({}), catalog} as any, '/');
await CallMcpToolImplementation.execute(
  {name: 'get_recipe_form', arguments: {cuisine: 'italian'}},
  context,
);
```

### Trigger tools from A2UI payloads

A v1.0 payload calls `callMcpTool` from any surface whose host registered `mcpCatalog`, naming the catalog on the call. Arguments may be data bindings, which resolve against the calling surface, and `targetDataPath` writes the returned payload into the data model so components can bind to its fields (such as `/weather/json/temperature` or `/weather/text`):

```json
{
  "@call": "callMcpTool",
  "catalogId": "https://a2ui.org/specification/v1_0/catalogs/mcp/catalog.json",
  "args": {
    "name": "get_weather",
    "arguments": {"city": {"@path": "/form/city"}},
    "targetDataPath": "/weather"
  }
}
```

A surface created with the MCP catalog id as its default needs no `catalogId` on the call.

### Shape a headless tool result

Most MCP tools return plain `content` blocks rather than A2UI resources. The payload `callMcpTool` returns already holds their `text` and its `json` parse, so `transformData` reads it directly and builds an object of data model paths, and `updateDataModel` writes it. A button action that loads the open issues of a repository into `/issues`, from [mcp-json-tool-result.json](../../../catalogs/mcp/v1/examples/mcp-json-tool-result.json):

```json
{
  "functionCall": {
    "@call": "updateDataModel",
    "catalogId": "https://a2ui.org/specification/v1_0/catalogs/mcp/catalog.json",
    "args": {
      "updates": {
        "@call": "transformData",
        "catalogId": "https://a2ui.org/specification/v1_0/catalogs/mcp/catalog.json",
        "args": {
          "jmespath": "{\"/issues\": json[?state == 'open'].{number: to_string(number), title: title}}",
          "data": {
            "@call": "callMcpTool",
            "catalogId": "https://a2ui.org/specification/v1_0/catalogs/mcp/catalog.json",
            "args": {
              "name": "list_issues",
              "arguments": {"repository": {"@path": "/repository"}}
            }
          }
        }
      }
    }
  }
}
```

`callMcpTool` is asynchronous, so its result reaches the enclosing `transformData` as a pending Promise. The runtime awaits the pending arguments of a call before it validates them and runs the function, so each function in the chain returns a Promise in turn, which is why the action resolves to a Promise a host can await; with settled arguments the functions run synchronously, so a binding that uses them stays reactive.

When the data needs no reshaping, `targetDataPath` alone is enough: the same example's second button writes the payload to `/issueResponse`, and a list binds to `/issueResponse/structuredContent/issues`. Only writes to `targetDataPath` follow the latest-call rule, so bind autocomplete results there rather than writing them with `updateDataModel`.

A tool that answers in plain text goes through `split` and `regexCapture`. [mcp-text-tool-result.json](../../../catalogs/mcp/v1/examples/mcp-text-tool-result.json) runs a search whose tool, like Tavily, prints a header and then one `Title:`, `URL:` and `Content:` record per result, separated by blank lines:

```json
{
  "@call": "transformData",
  "catalogId": "https://a2ui.org/specification/v1_0/catalogs/mcp/catalog.json",
  "args": {
    "jmespath": "{\"/results\": [?@ != null].{title: [0], url: [1]}}",
    "data": {
      "@call": "regexCapture",
      "catalogId": "https://a2ui.org/specification/v1_0/catalogs/mcp/catalog.json",
      "args": {
        "pattern": "^Title: (.*)\nURL: (.*)",
        "value": {
          "@call": "split",
          "catalogId": "https://a2ui.org/specification/v1_0/catalogs/mcp/catalog.json",
          "args": {
            "separator": "\n\n",
            "value": {"...": "transformData(text) over callMcpTool(tavily-search)"}
          }
        }
      }
    }
  }
}
```

`split` cuts the `text` of the payload into records, and `regexCapture` maps over them, yielding `null` for a record that does not match, such as the header. The outer `transformData` drops those with `[?@ != null]` and names the fields, and `updateDataModel` writes `/results`.

## The `McpApp` component

`McpApp` renders an [MCP App](https://github.com/modelcontextprotocol/ext-apps) in a surface. The app is an HTML document the agent sends in the component's `htmlContent`; it runs in a sandboxed inner frame behind a proxy page served from the host's origin (see [Sandbox asset](#sandbox-asset)) and talks to the host with the MCP Apps JSON-RPC protocol over `postMessage`, using `AppBridge` from `@modelcontextprotocol/ext-apps` on the host side. An app written with the MCP Apps App SDK works as it is; the [catalog examples](../../../catalogs/mcp/v1/examples) show the raw protocol.

### Registration

The component is a custom element that any renderer able to host universal components can render. `mcpCatalog` holds the component and every function of the catalog under the MCP catalog id; register it next to the catalogs you already use:

```typescript
import {basicCatalog, MessageProcessor} from '@a2ui/web_core/v1_0';
import {mcpCatalog} from '@a2ui/catalog-mcp';

const processor = new MessageProcessor([basicCatalog, mcpCatalog]);
```

A surface resolves components through its default catalog (the `catalogId` of `createSurface`), and a component can name another registered catalog with its own `catalogId`. A payload that shows an app next to basic components creates the surface with the basic catalog id and marks the `McpApp` component, as the [3D geometry example](../../../catalogs/mcp/v1/examples/mcp-app-3d-geometry.json) does:

```json
{
  "id": "scene3d_app",
  "component": "McpApp",
  "catalogId": "https://a2ui.org/specification/v1_0/catalogs/mcp/catalog.json",
  "title": "3D Holographic Geometry Studio",
  "htmlContent": "..."
}
```

A surface whose default catalog is the MCP catalog renders `McpApp` without the marker, and can call the catalog's functions from expressions; it has no basic components unless the host composes a catalog that carries both (see [Quick start](#quick-start)).

Apps that call tools need the host configured with `configureMcpCatalog` (see [Quick start](#quick-start)); until then an allowed `tools/call` is dispatched as an A2UI action named after the tool.

### Properties

| Property           | Type                                | Purpose                                                                                                                                                                                      |
| :----------------- | :---------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `htmlContent`      | `DynamicString`, required           | The HTML document of the app, rendered through `srcdoc`. A value prefixed with `url_encoded:` is decoded with `decodeURIComponent` first. An empty value loads nothing.                      |
| `title`            | `DynamicString`                     | Accessible name of the frame, unless `accessibility.label` is set. Defaults to "MCP App".                                                                                                    |
| `allowedTools`     | array of tool names                 | The tools the app may call. A `tools/call` request for a listed tool is executed via `callTool` / `callMcpTool` (or dispatched as an A2UI action named after the tool); others are rejected. |
| `allowedFunctions` | map of function name to JSON Schema | Catalog functions the app may call through `ui/requests/function-call`, each with the schema of its arguments. Unlisted functions and invalid arguments are rejected.                        |
| `data.paths`       | map of key to JSON pointer          | Data model paths bound into the app. Supports `toolInput`, `toolResult`, `modelContext`, and custom A2UI keys.                                                                               |
| `csp`              | `McpAppCsp`                         | Per-resource Content Security Policy domain allowlists (`connectDomains`, `resourceDomains`, `frameDomains`, `baseUriDomains`) from `_meta.ui.csp`.                                          |
| `permissions`      | `McpAppPermissions`                 | Browser capability permissions (`camera`, `microphone`, `geolocation`, `clipboardWrite`) delegated to the inner sandboxed iframe from `_meta.ui.permissions`.                                |
| `accessibility`    | `AccessibilityAttributes`           | `label` becomes the accessible name of the frame.                                                                                                                                            |

An `updateComponents` message that renders a feedback form `McpApp`:

```json
{
  "version": "1.0",
  "updateComponents": {
    "surfaceId": "gallery-mcp-app-tool-call",
    "components": [
      {
        "id": "root",
        "component": "McpApp",
        "title": "Feedback form",
        "allowedTools": ["submit_feedback"],
        "htmlContent": "<!doctype html><html><body><button id=\"send\">Send feedback</button><script>...</script></body></html>"
      }
    ]
  }
}
```

The app inside sends `ui/initialize`, gets the host's capabilities back, and later calls the `submit_feedback` tool with the form values. When `callTool` (or `callMcpTool` in the surface catalog) is configured, the host executes the tool and returns the `CallToolResult`; otherwise the host answers the call with an empty result and dispatches an action named `submit_feedback` from the `root` component, with the arguments as its context. A tool that is not listed gets a JSON-RPC error (`-32602`).

### What the host does

For each `McpApp`, the host:

- answers `ui/initialize` with its capabilities (`openLinks`, `logging`, `serverTools`), its name and version (`DEFAULT_MCP_APP_HOST_INFO`), and the host context (`theme`, `displayMode`, `availableDisplayModes`, `locale`, `timeZone`, `platform`, `containerDimensions`), then sends `ui/notifications/host-context-changed` when the frame is resized or the color scheme changes;
- sends one `ui/notifications/data-model-update` per key of `data.paths` once the app reports `ui/notifications/initialized`, plus standard `ui/notifications/tool-input` and `ui/notifications/tool-result` notifications when `toolInput` or `toolResult` is bound, and updates whenever bound values change;
- writes `ui/notifications/data-model-change` notifications and `ui/update-model-context` requests (`structuredContent` and/or `content`) to the bound paths without echoing them back;
- executes allowed `tools/call` requests via `callTool` / `callMcpTool` (or dispatches them as A2UI actions), runs allowed `ui/requests/function-call` requests through the surface catalog, validates `http:`/`https:` URLs for `ui/open-link`, checks them as `navigation` against the surface's URL security policy, and opens the URL the policy returns, dispatches `ui/message` as an `a2ui.mcpAppMessage` action, answers `ui/request-display-mode` with `{mode: 'inline'}`, and applies `ui/notifications/size-changed` to the frame;
- logs `notifications/message` to the console.

### URL security policy

The `csp` lists come from the MCP server. When the host sets a URL security policy (`urlSecurityPolicy` on the `MessageProcessor`), the policy caps them: every source in the lists is checked through the component's `sanitizeUrl` before the CSP is built, and sources the policy doesn't allow are removed. The app's CSP is the overlap of what it asks for and what the host allows.

| List              | Checked as   |
| :---------------- | :----------- |
| `connectDomains`  | `media`      |
| `resourceDomains` | `media`      |
| `frameDomains`    | `embed`      |
| `baseUriDomains`  | `navigation` |

Each CSP source is checked as a URL:

1. A host source is checked with every URL scheme it can match in CSP: `https:` and `wss:` check `https`, while `http:`, `ws:`, and scheme-less hosts check both `http` and `https` (because CSP allows scheme upgrades and scheme-less hosts follow the frame origin), with the source's host, port and path (`/` when it has none).
2. A wildcard stays in the host: `https://*.example.com` is checked as `https://*.example.com/` (and `*.example.com` as both `http://*.example.com/` and `https://*.example.com/`). An `AllowlistUrlSecurityPolicy` only allows it when a wildcard entry covers it (`*.example.com`), not for an exact host such as `cdn.example.com`. `*`, `http:`, and `ws:` are checked as `http://*/` and `https://*/` (`https:` and `wss:` as `https://*/`). Custom policies receive `*` as a host label for CSP wildcards and must reject it unless they intend to allow every matching host.
3. A port wildcard (`:*`) passes only when the policy allows both the default port and another port.
4. `data:` and `blob:` are only allowed in `connectDomains` and `resourceDomains` (and `data:` is probed against the URL security policy so custom policies that disallow `data:` are honored); they are rejected in `frameDomains` and `baseUriDomains`. The sandbox proxy also drops `data:`, `blob:`, bare wildcards (`*`, `https://*`), and scheme-only entries (`https:`) from `frameDomains`.
5. A source the policy rewrites to another scheme or host, for example to route it through a proxy, is removed, because the app would still connect to the original host.

Sources that can't be mapped to a URL (`'self'`, other schemes) are removed. Without a policy, every source that passes the built-in baseline checks (subject to the `frameDomains` restrictions above) is kept.

Every payload from the app is checked for prototype pollution keys, nesting depth and size before it is used. Anything that fails is rejected with a JSON-RPC error (requests) or dropped with a `console.warn` (notifications). Property changes are applied live: a new `htmlContent` reloads the app and connects a fresh bridge, and the allowlists are read on every request.

### Styling

The component has no `height` property; it is 500px tall until the app asks for a size, and it is styled through CSS custom properties, which can be set on any ancestor:

| Property                               | Default                                                              | Purpose                                |
| :------------------------------------- | :------------------------------------------------------------------- | :------------------------------------- |
| `--a2ui-sandboxed-frame-height`        | `500px`                                                              | Height until the app asks for one.     |
| `--a2ui-sandboxed-frame-border`        | `var(--a2ui-border-width, 1px) solid var(--a2ui-color-border, #ccc)` | Border around the frame.               |
| `--a2ui-sandboxed-frame-border-radius` | `var(--a2ui-border-radius, 8px)`                                     | Corner radius.                         |
| `--a2ui-sandboxed-frame-background`    | `#fff`                                                               | Background behind transparent content. |
| `--a2ui-sandboxed-frame-error-padding` | `var(--a2ui-spacing-m, 12px)`                                        | Padding around the error alert.        |
| `--a2ui-sandboxed-frame-error-color`   | `var(--a2ui-color-error, #b3261e)`                                   | Text color of the error alert.         |

An app that asks for a size through `ui/notifications/size-changed` resizes the frame and the element within the limits of the bridge (100px to 2000px high, 200px to 3000px wide).

### Sandbox asset

Untrusted content never runs directly in the host page. The host embeds `sandbox.html`, an un-sandboxed proxy page served from the host's own origin, and the proxy creates a strictly sandboxed inner frame for the app: `sandbox="allow-scripts"` only, so no `allow-same-origin`, no forms, no modal dialogs, no top navigation, no popups, and every sensitive permission denied. This double iframe keeps the outer frame reachable for developer tools and browser extensions, which crash with `SecurityError` when they meet a sandboxed frame directly in the page, while the app runs in an opaque origin with no access to the host's cookies, storage or DOM. The proxy checks the embedding page's origin, relays messages between the host and the inner frame, and rejects everything else.

The proxy also keeps the inner frame on the app document. Before it loads the app, it adds a `frame-src` policy to its own page (`'none'`, or the app's narrowed `frameDomains`), so the browser refuses any navigation of the inner frame outside `frameDomains`, such as `location.href = …`, before it requests the new document. If the inner frame loads a second time or triggers a `frame-src` violation, the proxy removes the frame and stops relaying in both directions. It then reports `inner_frame_navigated` to the host via `ui/notifications/sandbox-error`. `McpApp` then disconnects the bridge, shows the error in place of the app and dispatches an `a2ui-sandbox-error` event (`detail: {code, message}`). New content starts a new session on a fresh proxy document. Note that origins listed in `frameDomains` are also reachable by inner-frame navigation (caught only after `load` completes), so list only trusted origins in `frameDomains`.

The proxy is shipped by the [`@a2ui/sandbox`](../../utilities/sandbox/README.md) dependency in its `sandbox/` directory (`dist/sandbox/` in the repository):

| File               | Purpose                                                                                  |
| :----------------- | :--------------------------------------------------------------------------------------- |
| `sandbox.html`     | The page `McpApp` loads. Its CSP keeps the inner frame from loading external URLs.       |
| `sandbox-url.html` | The same proxy for external URLs, used by URL frame catalogs. `McpApp` does not load it. |
| `sandbox.js`       | The proxy script, shared by both pages.                                                  |

Copy that directory into your app's static assets so it is served at `/a2ui-sandbox/` on your origin:

- Angular CLI: add an entry to the `assets` array of your build options in `angular.json`:

  ```json
  {
    "glob": "**/*",
    "input": "node_modules/@a2ui/sandbox/sandbox",
    "output": "a2ui-sandbox"
  }
  ```

- Vite: either copy the directory into `public/a2ui-sandbox/` (Vite serves `publicDir` as is), or use a static-copy plugin such as `vite-plugin-static-copy` with `{src: 'node_modules/@a2ui/sandbox/sandbox/*', dest: 'a2ui-sandbox'}`. In an ESM `vite.config.ts` (including under strict `node_modules` layouts such as pnpm or Yarn PnP where transitive dependencies are not hoisted to root `node_modules`), resolve the directory through `@a2ui/catalog-mcp`'s module context:

  ```ts
  import {createRequire} from 'node:module';
  import {dirname} from 'node:path';

  const fromRoot = createRequire(import.meta.url);
  const fromMcp = createRequire(fromRoot.resolve('@a2ui/catalog-mcp'));
  const sandboxDir = dirname(fromMcp.resolve('@a2ui/sandbox/sandbox/sandbox.html'));
  ```

- Plain static server: copy `node_modules/@a2ui/sandbox/sandbox` to `<web root>/a2ui-sandbox`. If you use a strict package manager (such as pnpm) and add `@a2ui/sandbox` as a direct dependency to access `node_modules/@a2ui/sandbox/sandbox`, pin a version range compatible with `@a2ui/catalog-mcp`'s `@a2ui/sandbox` dependency so only one copy is installed and `configureSandbox` state stays shared.

Any other catalog built on `@a2ui/sandbox` shares this same proxy, so an application that uses multiple sandboxed catalogs serves the directory once.

The default proxy URL is `/a2ui-sandbox/sandbox.html`, resolved against the document base URL. To serve the directory somewhere else, set the base URL once at startup, in the same call that configures the MCP client:

```typescript
import {configureMcpCatalog} from '@a2ui/catalog-mcp';

configureMcpCatalog({sandbox: {baseUrl: '/static/frames/'}});
```

The proxy runs a self-test on startup: it fails unless it is isolated from the top window, which is only the case when the proxy is served from another origin than the host page. On the default same-origin deployment the test cannot pass, so the URL carries `disable_security_self_test=true` automatically. To serve the proxy from a dedicated origin (the stronger isolation), point `baseUrl` at it and list the host origin in the proxy page, which then keeps the self-test enabled:

```html
<meta name="a2ui-sandbox-host-origins" content="https://app.example.com" />
```

`configureMcpCatalog({sandbox: {disableSecuritySelfTest: true | false}})` overrides the automatic choice.

### Host bridge

The component owns its bridge: `McpAppBridge` (`src/components/mcp_app_bridge.ts`) connects one frame to the surface that renders it, creating the `AppBridge` and its `PostMessageTransport` to the frame, subscribing to the bound paths and watching the frame's size. It is an implementation detail of `McpApp` and is not part of the package entry point.

## Module layout

| File                                   | Responsibility                                                                                                                                                                |
| :------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/catalog.json`                     | Copy of `catalogs/mcp/v1/catalog.json` made by the `copy-catalog` build step                                                                                                  |
| `src/index.ts`                         | Package entry: `mcpCatalog`, `A2uiMcpApp`, `configureMcpCatalog` and the `*Api` and `*Implementation` of every function                                                       |
| `src/catalog.ts`                       | `MCP_CATALOG_ID` and `mcpCatalog`: the `McpApp` component, `callMcpTool` and the data functions                                                                               |
| `src/mcp_catalog_config.ts`            | `configureMcpCatalog`: the host's MCP client resolver, message processor and sandbox location                                                                                 |
| `src/functions/callMcpTool.ts`         | MCP tool execution, the tool data payload, UI resource discovery, caching, and message decoding                                                                               |
| `src/functions/transform_data.ts`      | `transformData`                                                                                                                                                               |
| `src/functions/update_data_model.ts`   | `updateDataModel`                                                                                                                                                             |
| `src/functions/split.ts`               | `split`                                                                                                                                                                       |
| `src/functions/regex_capture.ts`       | `regexCapture`                                                                                                                                                                |
| `src/functions/regex_support.ts`       | `compileSafeRegex` (the cached Unicode compilation validated with `analyzeRegex` from `@a2ui/web_core`) and `mapTextValue`, the string-or-array mapping of the text functions |
| `src/dynamic-values.ts`                | Resolution of dynamic values nested in literal containers                                                                                                                     |
| `src/components/mcp_app.ts`            | The `McpApp` universal component and its API                                                                                                                                  |
| `src/components/mcp_app_bridge.ts`     | `McpAppBridge`: `AppBridge` setup, tool calls, function calls and data model sync                                                                                             |
| `src/components/payload_validation.ts` | JSON Schema validation of function call arguments against `allowedFunctions`                                                                                                  |

The double-iframe sandbox proxy, base element, host adapter, and shared helpers live in [`@a2ui/sandbox`](../../utilities/sandbox/README.md).

## Building

The package is `@a2ui/catalog-mcp`. It compiles to `dist/`, and consumers
import it by name rather than reaching into `src`:

```bash
# Builds @a2ui/web_core and @a2ui/sandbox first, then this package
yarn workspaces foreach -R --from @a2ui/catalog-mcp --topological-dev run build

# Or, if @a2ui/web_core and @a2ui/sandbox are already built
yarn workspace @a2ui/catalog-mcp build
```

## Running tests

The function tests run on Node's test runner with the `tsx` loader, directly against the TypeScript sources. The component and catalog tests run with Karma in headless Chrome against the real sandbox proxy from `@a2ui/sandbox` and a fixture app built on the MCP Apps App SDK. The `test` script runs both:

```bash
# Every test in the MCP catalog workspace
yarn workspace @a2ui/catalog-mcp test

# Only the Node tests, or only the browser tests
yarn workspace @a2ui/catalog-mcp test:node
yarn workspace @a2ui/catalog-mcp test:karma

# Or a single Node test file
node --import tsx --test typescript/catalogs/mcp/src/functions/callMcpTool.test.ts
```

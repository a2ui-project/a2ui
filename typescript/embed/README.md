# @a2ui/embed

> **Experimental.** This package is in early alpha for dogfooding. Breaking
> changes are expected (including `org.a2ui/ui` alignment). Pin an exact
> version without `^` (for example, `"@a2ui/embed": "0.0.1-alpha.1"`), because
> in npm semver `^0.0.1-alpha.1` also matches `0.0.1-alpha.2`.

Embed A2UI in [MCP Apps](https://github.com/modelcontextprotocol/ext-apps): an MCP server returns A2UI v1.0 messages from its tools, and a single-file app renders them in any MCP Apps host, so the host needs no A2UI support.

It provides the wire contract between the server and the app
(`@a2ui/embed/contract`), the server API including `app.registerExpressTools`
(`@a2ui/embed/mcp/server`), the bundled app runtime, and the
`@a2ui/embed/build` API that packages the app into a single HTML file.

## Contract

The server and the app follow the wire contract exported from `@a2ui/embed/contract`. A server written in any language can serve an `@a2ui/embed` app by following it.

Because MCP Apps hosts may cache `ui://` HTML resources keyed by `_meta.ui.resourceUri`, breaking wire or bundle updates should use a new `resourceUri` (for example `ui://a2ui/v2/app.html`) rather than reusing the old URI, so hosts automatically fetch the matching HTML bundle.

| Item                | Value                                                                                                                                                                                                                                                                                                                                                                |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Tool result         | `content: [{type: 'text', text}]` holds a text summary for the model, never the A2UI. `structuredContent.a2ui` (`A2UI_STRUCTURED_KEY`) holds an `EmbedPayload`, which MCP Apps hosts keep out of the model context.                                                                                                                                                  |
| `EmbedPayload`      | `{messages: AgentToRendererMessage[]; userMessage?: {text: string}}`. `messages` are A2UI v1.0 agent-to-renderer messages, applied in order. `userMessage.text` is posted to the conversation as a user turn via `ui/message`.                                                                                                                                       |
| App resource        | Default URI `ui://a2ui/app.html` (`DEFAULT_RESOURCE_URI`), MIME type `text/html;profile=mcp-app`. Tools link to it through `_meta.ui.resourceUri`. Bump the URI when publishing breaking wire changes so host caches do not serve stale HTML.                                                                                                                        |
| Action tool         | `a2ui_action` (`ACTION_TOOL_NAME`), visible to the app only (`_meta.ui.visibility: ['app']`). The app calls it for every A2UI action with an `ActionCall`: `{name: string; surfaceId: string; sourceComponentId?: string; context: Record<string, unknown>}`. It returns the same tool result shape, and an error result for an unknown action or invalid arguments. |
| Catalog schema file | `{catalogs: {[catalogId]: <catalog JSON schema>}}` (`CatalogSchemaFile`), written next to the app HTML as `*.catalog.json`. The server validates its components against it.                                                                                                                                                                                          |

Helpers:

- `toToolResult({text, payload})` builds a tool result in the contract's shape.
- `readEmbedPayload(toolResult)` reads `structuredContent.a2ui` from a tool result. It checks the payload shape and returns an error result (`missing` or `invalid`) instead of throwing.
- `EmbedPayloadSchema`, `ActionCallSchema` and `CatalogSchemaFileSchema` are the zod schemas of the contract types.

```ts
import {toToolResult} from '@a2ui/embed/contract';

return toToolResult({
  text: 'Revenue grew 12% in March.',
  payload: {messages},
});
```

## Server

`@a2ui/embed/mcp/server` serves an A2UI app from an MCP server built with the [MCP TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk). It runs in Node.js and needs `@modelcontextprotocol/sdk` as a peer dependency.

```ts
import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {createA2uiApp} from '@a2ui/embed/mcp/server';
import {z} from 'zod';

const server = new McpServer({name: 'sales', version: '1.0.0'});
const app = createA2uiApp(server, {
  html: new URL('./dist/a2ui-app.html', import.meta.url),
  catalogSchema: new URL('./dist/a2ui-app.catalog.json', import.meta.url),
});

app.tool(
  'show_revenue',
  {description: 'Shows the revenue of a month.', inputSchema: {month: z.string()}},
  async ({month}) => {
    const revenue = await getRevenue(month);
    return {text: `Revenue in ${month} was ${revenue}.`, a2ui: revenueView(month, revenue)};
  },
);
```

`createA2uiApp` registers the app HTML as the `ui://a2ui/app.html` resource. Each tool registered with `app.tool` links to it, so the host renders the tool result in the app.

A tool handler returns a text summary for the model and, optionally, the A2UI messages for the app. The library puts the summary in `content` and the messages in `structuredContent.a2ui`, so the model never reads the A2UI. Without `a2ui`, the result is text only.

### Options

```ts
createA2uiApp(server, {
  html: 'dist/a2ui-app.html', // Path, URL, or {text}
  catalogSchema: 'dist/a2ui-app.catalog.json', // Path, URL, or the parsed file
  resourceUri: 'ui://sales/app.html', // Optional (default: 'ui://a2ui/app.html')
  resourceName: 'Sales', // Optional (default: 'A2UI app')
  csp: {resourceDomains: ['https://cdn.example.com']}, // Optional (default: no origins)
  prefersBorder: true, // Optional (default: the host decides)
  maxUserMessageBytes: 4096, // Optional (default: 4096 bytes / 4 KiB; pass null to disable)
});
```

- The HTML file is read again on every resource read, so a rebuilt app is served without restarting the server.
- The catalog schema file is read and compiled once. `createA2uiApp` throws if it is invalid.
- Relative paths resolve against the working directory, which MCP hosts often set to something unexpected. Prefer a URL relative to `import.meta.url` or an absolute path.
- `csp` lists the origins the app may load resources from (`resourceDomains`) or connect to (`connectDomains`). The app built by `@a2ui/embed/build` inlines everything, so it needs none by default.

### Validation

Before a tool result is sent, its messages are validated:

- Each message must be an A2UI v1.0 server-to-client message.
- Each component must match the schema of its catalog: the `@catalogId` of the
  component, else the `catalogId` of its surface. Updates can target a surface
  created by an earlier tool call; when the app includes a single catalog,
  updates to a surface the server has not seen use it as the default.
- Component IDs, function names and argument names must be UAX #31 identifiers, as the app's renderer requires: `issue_body` is valid, `issue-body` is not.
- A message must not define the same component ID twice, and a data model `path` must be a JSON Pointer such as `/user/name`.
- Each surface the messages create needs a `root` component once all of them apply, and its components can only reference components it defines, without cycles. Surfaces created by earlier calls aren't checked this way.
- Only `createSurface`, `updateComponents`, `updateDataModel` and `deleteSurface` messages reach the app.

An invalid result becomes an error result that lists the problems, and nothing reaches the app:

```text
Tool "show_revenue" returned invalid A2UI, so nothing was rendered:
- Component "kpi_value" (Text): property "variant" must be one of "caption", "body"
```

`app.validate(messages)` runs the same checks and returns `{ok, errors}`. Each error has a `message` and, when known, the `messageIndex`, `surfaceId`, `componentId`, `component` type and `property`. Use it to check A2UI that a model composed before returning it.

A handler that throws also becomes an error result, with the error message.

### Actions

Every A2UI event in the app calls the `a2ui_action` tool, which only the app can see. The server routes the event by name to an action registered with `app.action`; any other name is rejected. The event's `context` is validated against the action's `argsSchema`.

An action handler receives the validated arguments and event context, and can return in-place `a2ui` updates, a `userMessage` posted to the conversation via `ui/message`, or both:

```ts
app.action('refresh', {argsSchema: {month: z.string()}}, async ({month}, {surfaceId}) => ({
  a2ui: revenueUpdate(surfaceId, await getRevenue(month)),
}));

app.action(
  'breakdown',
  {
    description: 'Asks for a revenue breakdown by dimension.',
    argsSchema: {month: z.string(), dimension: z.string()},
  },
  ({month, dimension}) => ({
    userMessage: `Break down the revenue of ${month} by ${dimension}.`,
  }),
);
```

`@a2ui/embed` strips unsafe control and bidirectional formatting characters from `userMessage` and caps its UTF-8 byte length at 4 KiB by default (`maxUserMessageBytes` on `createA2uiApp` or per `app.action`, pass `null` to disable the cap). Constrain untrusted fields tightly in `argsSchema` (enums, regexes, length limits) when interpolating them into `userMessage`.

### Host-authored Express

Call `app.registerExpressTools(options)` when you want the host model to author A2UI Express directly without running a server-side LLM. It registers a plain-text guide tool (`get_a2ui_guide` by default) and an MCP App render tool (`render_a2ui` by default) that compiles Express into validated A2UI v1.0 messages:

```ts
app.registerExpressTools({
  guideToolName: 'get_sales_ui_guide', // Optional (default: 'get_a2ui_guide')
  renderToolName: 'render_sales_view', // Optional (default: 'render_a2ui')
  allowSubmit: true, // Optional (default: false); registers built-in `submit` action
});
```

`@a2ui/embed/mcp/server` also exports `loadCatalogsFromSchemaFile(source)` (accepting a file path, `file:` URL, or parsed catalog schema object) for server-authored `@a2ui/agent` handlers.

## App runtime

The iframe runtime is bundled internally into the app HTML by `@a2ui/embed/build`. Inside the host's sandboxed iframe, it connects to the host with the [MCP Apps App SDK](https://github.com/modelcontextprotocol/ext-apps) and renders the A2UI payload of each tool result with the Lit renderer and the configured catalogs.

The app:

- Shows a loading state while the tool runs, then renders each surface of `structuredContent.a2ui`. A new tool result replaces the surfaces.
- Applies each batch of messages only if the whole batch is valid against the catalogs, so an invalid payload never renders partially. An invalid payload shows an error card instead. A text-only tool result, without `structuredContent.a2ui`, shows nothing, and the app reports a height of 0.
- Sends every A2UI action to the server's `a2ui_action` tool as an `ActionCall`, with at most four calls in flight. The messages in the result update the surfaces in place. A `userMessage.text` is posted to the conversation as a user message when the host supports `ui/message`, or shown in an inline fallback notice when the host omits or declines `ui/message`. A failed action shows a dismissible notice and keeps the surfaces.
- Reports its size to the host and follows the host theme: it applies the host's theme, style variables and fonts, and maps the standard MCP Apps variables onto the A2UI basic catalog theme.
- Shares the data model of each surface created with `sendDataModel: true` with the model, as described below.
- Renders the markdown of the basic catalog's body `Text` with the `markdown` renderer, as described below.
- Opens links through the host's `ui/open-link` request instead of following them in its frame. It only opens `http:`, `https:` and `mailto:` links, and shows a notice when the host does not open links.
- Runs under the default MCP Apps CSP (`default-src 'none'` with inline scripts and styles): it never evaluates code or makes network requests. Note that `basicCatalog`'s `openUrl` function calls `window.open` directly (blocked in sandboxed iframes without `allow-popups`) rather than routing through `ui/open-link`.

### Model context

When the user changes the data model of a surface created with `sendDataModel: true`, for example by typing in a text field, or triggers an action whose result changes it, the app sends the data model to the host with `ui/update-model-context`. The host adds it to the model's context with the user's next message, without starting a turn, so the model can answer questions about what the user entered.

- Only changes the user causes send an update: their own edits, and the data model changes of the result of an action they triggered, such as a status that turns to "applied" after they click Apply. The initial render and tool results never send one. An update waits until the changes stop for 300 ms.
- Each update replaces the previous one and holds one text block with the data model of every `sendDataModel` surface, as JSON: `A2UI surface "form" data model:` followed by `{"name":"Grace"}`.
- The JSON of one update is limited to 16 KiB. Above it, the largest data models
  are left out, largest first, and named with their size instead, so the model
  never reads partial JSON.
- A new tool result clears the shared context, and deleting a `sendDataModel` surface removes its data model from it.
- Nothing is sent when the host does not support `ui/update-model-context`.

### Markdown

The basic catalog renders body `Text` as markdown with the `markdown` renderer, which receives the text and returns HTML. Without one, the app shows the text as typed. The app HTML built by `@a2ui/embed/build` passes `renderMarkdown` from `@a2ui/markdown-it` unless the config sets `markdown: false`.

Tool results are untrusted, so the renderer must sanitize the HTML it returns. `renderMarkdown` does: it leaves raw HTML in the markdown as text, drops `javascript:` and other script links, and sanitizes the result with DOMPurify. Images still follow the host's content security policy, which by default only loads `data:` and `blob:` images.

### Theming

The app maps these host variables onto the A2UI theme. Each mapping falls back to the A2UI default when the host omits the variable.

| A2UI property                                                                                                 | Host variable                  |
| ------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| `--a2ui-color-background`                                                                                     | `--color-background-primary`   |
| `--a2ui-color-on-background`, `--a2ui-color-on-surface`, `--a2ui-color-on-secondary`, `--a2ui-color-on-input` | `--color-text-primary`         |
| `--a2ui-color-surface`                                                                                        | `--color-background-secondary` |
| `--a2ui-color-secondary`                                                                                      | `--color-background-tertiary`  |
| `--a2ui-color-input`                                                                                          | `--color-background-primary`   |
| `--a2ui-color-primary`                                                                                        | `--color-ring-primary`         |
| `--a2ui-color-border`                                                                                         | `--color-border-primary`       |
| `--a2ui-text-caption-color`                                                                                   | `--color-text-secondary`       |
| `--a2ui-border-radius`                                                                                        | `--border-radius-md`           |
| `--a2ui-border-width`                                                                                         | `--border-width-regular`       |
| `--a2ui-font-family-monospace`                                                                                | `--font-mono`                  |

The document text uses `--font-sans` and `--color-text-primary`. The app's rules have no specificity, so any rule on `.a2ui-embed` overrides them, including these app-level properties:

| Property                          | Default                     |
| --------------------------------- | --------------------------- |
| `--a2ui-embed-max-width`          | `960px`                     |
| `--a2ui-embed-padding`            | `0`                         |
| `--a2ui-embed-error-color`        | `--color-text-danger`       |
| `--a2ui-embed-error-background`   | `--color-background-danger` |
| `--a2ui-embed-error-border-color` | `--color-border-danger`     |

## Building the app HTML

`build()` from `@a2ui/embed/build` packages the app as one HTML file, with the
renderer, your catalogs, and their components inlined. The app loads nothing
from the network, so it runs under the default MCP Apps content security policy,
which only allows inline scripts and styles and `data:` or `blob:` media.

Describe the app in `a2ui-embed.config.ts` (or `.mts`, `.mjs`, `.js`) next to your `package.json`:

```ts
import {basicCatalog, defineConfig} from '@a2ui/embed/build';

import {salesCatalog} from './src/sales_catalog.js';

export default defineConfig({
  catalogs: [basicCatalog, salesCatalog],
  renderer: 'lit', // Optional (default: 'lit')
  output: 'dist/a2ui-app.html',
  title: 'Sales', // Optional (default: 'A2UI app')
  markdown: false, // Optional (default: true)
});
```

Call `build()` from a small build script (for example `scripts/build-app.mjs`):

```js
import {build} from '@a2ui/embed/build';

const result = await build();
for (const warning of result.warnings) {
  console.warn(warning);
}
```

Then run `node scripts/build-app.mjs` (or wire it into `"build"` in
`package.json`). The build writes two files, at paths relative to the config
file:

- `dist/a2ui-app.html`: the app. Serve it as the app resource of your MCP server.
- `dist/a2ui-app.catalog.json`: the catalog schema file, with the JSON schema, `protocolVersion`, and optional `instructions` of each catalog keyed by catalog ID. Your server validates the components it sends against it.

`catalogs` lists web_core `Catalog` objects for A2UI v1.x, with unique IDs. `basicCatalog` is the A2UI v1.0 basic catalog. Custom components can be Lit elements or plain Web Components.

`markdown` decides whether body `Text` renders markdown with `@a2ui/markdown-it`, as described in [Markdown](#markdown). Set it to `false` to show the text as typed; the app is then about 150 KiB smaller.

The build evaluates the config file in Node to write the catalog schema file, and bundles the same config file into the app, so the schema and the app always come from the same catalogs. As a result, the config file and the catalog modules it imports must load both in Node and in the browser: keep browser-only code, such as `document` access, inside component methods that run on render, and Node-only code, such as `node:fs`, out of the config file.

The build fails if the app would load a script, stylesheet, or other resource
from the network, and warns when the app is larger than 5 MiB, since hosts may
reject large resources. Pass `{config, cwd}` to `build()` to load a config file
from another path or directory; it returns the paths of the written files, the
HTML size in bytes, and any warnings.

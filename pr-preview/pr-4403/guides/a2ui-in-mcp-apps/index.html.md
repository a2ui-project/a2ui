# Render A2UI Inside an MCP App

> Package A2UI v1.0 catalogs into a single-file MCP App with @a2ui/embed so external MCP hosts can render interactive domain surfaces without native A2UI support.

Canonical URL: https://a2ui.org/guides/a2ui-in-mcp-apps/

The `@a2ui/embed` library packages an A2UI v1.0 [renderer](/concepts/glossary/#renderer) and your [catalogs](/concepts/glossary/#catalog) into a single-file **[MCP App](https://modelcontextprotocol.io/extensions/apps/overview)** View (`ui://` HTML resource with MIME type `text/html;profile=mcp-app`), so external [Model Context Protocol (MCP)](https://modelcontextprotocol.io/) Apps hosts such as Claude Desktop, VS Code, Cursor, Windsurf, Antigravity, Goose, or OpenAI Codex Desktop display interactive A2UI [surfaces](/concepts/glossary/#surface) without adding A2UI code to the host. If you own and control the host application, integrate an A2UI [Renderer SDK](/concepts/sdks/#renderer-sdk) natively instead of embedding an MCP App View.

How MCP Apps (SEP-1865) roles map to A2UI v1.0 concepts:

- **MCP Apps host**: The outer application (Claude Desktop, VS Code,
  Antigravity, or a mobile chat app) that owns the conversation, runs the host
  model, connects as an MCP client, and renders the View inside a sandboxed
  container (an iframe on web/desktop, or a WebView on native mobile).
- **MCP App View**: The single-file `ui://` HTML bundle built by
  `@a2ui/embed/build`, which runs the A2UI
  [renderer](/concepts/glossary/#renderer).
- **MCP server**: Your server process (`@a2ui/embed/mcp/server`), which serves
  the View bundle, compiles and validates A2UI messages, and handles inbound
  A2UI [events](/concepts/glossary/#event) (either from host-authored
  Express or from a backend A2UI [agent](/concepts/glossary/#agent)).

## Choose an authoring mode

Both modes build on the same `@a2ui/embed` MCP App View runtime,
`@a2ui/embed/build` API, and `structuredContent.a2ui` contract. They differ in
whether the outer host model or a backend agent authors the
[A2UI Express](/concepts/inference-formats/) layout:

| Mode                                                                | Packages                                 | Who authors A2UI  | Server LLM needed | Best fit                                                                                                                                                  |
| :------------------------------------------------------------------ | :--------------------------------------- | :---------------- | :---------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Host-authored rendering kit](#build-a-host-authored-rendering-kit) | `@a2ui/embed/mcp/server`                 | Host model        | No                | Specialized rendering kits for one narrow domain over data the host already has (`sendDataModel` + `submit`), with optional custom `app.action` handlers. |
| [Server-authored agent](#compose-surfaces-with-a-server-side-agent) | `@a2ui/embed/mcp/server` + `@a2ui/agent` | Server-side agent | Yes               | Hosted 1P or SaaS MCP servers that already run a backend agent, need single-turn latency, and keep A2UI invisible to the host model.                      |

The guide below starts with a host-authored rendering kit (requiring no backend LLM or API key), then shows how to add custom `app.action` handlers for in-place updates and `ui/message` chat turns, and finally shows how to compose surfaces with a server-side agent.

> **Note**
  See the [MCP Integration Overview](/guides/mcp-overview/) to compare all four MCP patterns. Use this
  guide when an external host supports MCP Apps (`ui://` HTML Views) rather than A2UI natively. For
  the inverse pattern (embedding third-party MCP App widgets inside your own A2UI host), see [Embed
  MCP Apps in A2UI Surfaces](/guides/mcp-apps-in-a2ui/). When both host and server support A2UI natively,
  see [Serve A2UI Layouts from an MCP Server](/guides/a2ui-over-mcp/) and [Call MCP Tools from
  A2UI](/guides/mcp-catalog/).

## Build a host-authored rendering kit

In this guide, a **rendering kit** means a host-authored MCP server that pairs custom Web Components with `app.registerExpressTools` from `@a2ui/embed/mcp/server` so the host model can render specialized interactive views for one narrow domain without running a backend LLM. A kit works over data the host model already gathered from local tools, web search, or other MCP servers, and can optionally register custom MCP server actions.

The steps below walk through a **flights** kit that displays and selects flight options. Flights is an illustrative domain example; replace the flights catalog, widgets, and tool names with your own domain.

### Step 1: Install dependencies

In a Node.js TypeScript project (`"type": "module"`), install `@a2ui/embed`, the A2UI web renderer, the MCP TypeScript SDK, and Zod. No LLM provider SDK or API key is required on the MCP server:

```bash
npm install @a2ui/embed @a2ui/web_core @a2ui/lit lit @modelcontextprotocol/sdk zod
```

`@a2ui/embed` exports three entry points:

- `@a2ui/embed/build`: builds your catalog and the bundled Lit renderer into a single-file HTML bundle and catalog schema file.
- `@a2ui/embed/mcp/server`: serves the app resource, registers host-authored Express tools (`app.registerExpressTools`), validates messages, and routes actions for in-place updates and `ui/message` chat turns.
- `@a2ui/embed/contract`: defines the `structuredContent.a2ui` wire schema and helper types.

### Step 2: Define a flights catalog and build the app HTML

Author your domain Web Components (see [Authoring Universal Web Components](/guides/authoring-universal-components/) and [How to Define a Catalog](/guides/defining-a-catalog/)) and register them in a catalog with authoring instructions:

```typescript
// src/flights_catalog.ts
import type {WebComponentImplementation} from '@a2ui/web_core/universal';
import {Catalog} from '@a2ui/web_core/v1_0';

import {FlightOptionCard} from './flight_option_card.js';

export const FLIGHTS_CATALOG_ID = 'https://example.com/catalogs/flights/v1/catalog.json';

export const flightsCatalog = new Catalog<WebComponentImplementation>(
  FLIGHTS_CATALOG_ID,
  '1.0',
  [FlightOptionCard],
  [],
  {
    instructions:
      'Use FlightOptionCard for each flight itinerary and wire the confirm button to Event("submit", ...).',
  },
);
```

Declare your catalogs in `a2ui-embed.config.ts` next to `package.json`. Pass `[basicCatalog, flightsCatalog]` to combine Basic catalog primitives (`Card`, `Column`, `Text`, `Button`, `Slider`) and built-in functions (`formatString`, `formatNumber`, `formatCurrency`) with your domain components, or pass `[flightsCatalog]` alone when your kit only needs custom widgets and you want to keep the host model's guide compact:

```typescript
// a2ui-embed.config.ts
import {basicCatalog, defineConfig} from '@a2ui/embed/build';

import {flightsCatalog} from './src/flights_catalog.js';

export default defineConfig({
  catalogs: [basicCatalog, flightsCatalog],
  output: 'dist/a2ui-app.html',
  title: 'Flights Kit', // Optional (default: 'A2UI app')
  markdown: true, // Optional (default: true; set false to trim ~150 KiB when plain text suffices)
});
```

Add a small script that calls `build()` from `@a2ui/embed/build`:

```javascript
// scripts/build-app.mjs
import {build} from '@a2ui/embed/build';

const result = await build();
for (const warning of result.warnings) {
  console.warn(warning);
}
```

Run it before starting your server:

```bash
node scripts/build-app.mjs
```

The build writes two files relative to `a2ui-embed.config.ts`:

- `dist/a2ui-app.html`, a self-contained HTML file with the Lit renderer, your catalog, and optional `@a2ui/markdown-it` support inlined so the app makes no network requests under the default MCP Apps Content Security Policy.
- `dist/a2ui-app.catalog.json`, the JSON Schemas, `protocolVersion`, and
  optional `instructions` of your bundled catalogs keyed by catalog ID, used by
  `@a2ui/embed/mcp/server` for validation, Express guide generation, and
  Express-to-JSON compilation in Node.js without importing browser component
  code.

Keep two rules in mind when building catalogs with `@a2ui/embed/build`:

- Component `id` values, function names, and function argument names in A2UI v1.0 must be valid Unicode UAX #31 identifiers (`flight_option_card`, not `flight-option-card`), whereas browser custom element tag names require a hyphen (`flights-option-card`).
- `build()` evaluates `a2ui-embed.config.ts` in Node.js to emit
  `dist/a2ui-app.catalog.json` and bundles the same module graph for the
  browser. Keep DOM globals (`document`, `window`) inside component lifecycle or
  `render()` methods, and keep Node-only imports (`node:fs`) out of config and
  catalog modules.

### Step 3: Serve the kit with `app.registerExpressTools`

Call `createA2uiApp` from `@a2ui/embed/mcp/server` to serve `dist/a2ui-app.html` as `ui://a2ui/app.html`, then call `app.registerExpressTools`:

- `app.registerExpressTools` registers two tools automatically: a plain-text
  guide tool (`get_flights_ui_guide`) returning your catalog signatures,
  registered actions, and optional Express examples, and an MCP App render tool
  (`render_flights_view`) that compiles host-authored Express format into A2UI
  v1.0 JSON format, enables `sendDataModel: true` by default, validates every
  message against `dist/a2ui-app.catalog.json`, and returns actionable repair
  diagnostics on error.
- Setting `allowSubmit: true` registers a built-in `submit` action (`Event("submit", {action: "...", summary: $/...})`) so interactive user selections post back into chat via `ui/message` without writing any backend database or API handlers.

Create `src/server.ts`. Pass `new URL(..., import.meta.url)` rather than
relative paths so the server finds `dist/` regardless of the working directory
chosen by the MCP host. `createA2uiApp` re-reads `html` on every
`resources/read` request so UI-only rebuilds take effect without restarting,
while `catalogSchema` is read and compiled once at startup and requires a
restart after schema or `instructions` changes:

```typescript
// src/server.ts
import {createA2uiApp} from '@a2ui/embed/mcp/server';
import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';

export function createFlightsKitServer(): McpServer {
  const server = new McpServer({name: 'flights-kit', version: '1.0.0'});

  const app = createA2uiApp(server, {
    html: new URL('../dist/a2ui-app.html', import.meta.url),
    catalogSchema: new URL('../dist/a2ui-app.catalog.json', import.meta.url),
  });

  app.registerExpressTools({
    guideToolName: 'get_flights_ui_guide', // Optional (default: 'get_a2ui_guide')
    renderToolName: 'render_flights_view', // Optional (default: 'render_a2ui')
    allowSubmit: true, // Optional (default: false); registers built-in `submit` action
    examples: {
      // Optional: few-shot Express templates for your main layouts
      flight_options: [
        'surface("flight_options", sendDataModel=true)',
        '$/route = "SFO to HND"',
        '$/selectedFlight = "NH 7 · $840 nonstop"',
        'root = Card(Column([',
        '  Text(formatString("### Flights: ${/route}")),',
        '  FlightOptionCard(flightNumber="NH 7", carrier="ANA", priceUsd=840, stops=0, duration="11h 15m"),',
        '  Button(Text("Select flight"), variant="primary", action=Event("submit", {action: "pick_flight", summary: $/selectedFlight}))',
        ']))',
      ].join('\n'),
    },
  });

  return server;
}
```

Passing `examples` is optional because `get_flights_ui_guide` already generates the Express grammar and every component signature automatically from `dist/a2ui-app.catalog.json`. To add 1 to 3 few-shot templates that steer the host model toward your preferred layouts, hand the output of `handle.getGuide()` (or `dist/a2ui-app.catalog.json`) to an AI coding assistant to draft Express snippets, or write them from [Inference Formats](/concepts/inference-formats/). Validate every template in unit tests with `handle.compile({express})` and `app.validate(messages)` (where `handle` is the `ExpressToolsHandle` returned by `app.registerExpressTools`) so examples stay valid as your catalog evolves.

<details>
<summary>View host-authored Express and compiled JSON wire payload</summary>

After gathering flight options from web search or another MCP tool and calling `get_flights_ui_guide` once per session, the host model calls `render_flights_view` with compact Express (shown below using Basic catalog primitives):

```text
surface("flight_options", sendDataModel=true)
$/flight = {route: "SFO to HND", flightNumber: "NH 7", price: "$840", duration: "11h 15m nonstop"}
heading = Text(formatString("### ${/flight/route}"))
summary = Text(formatString("**${/flight/flightNumber}:** ${/flight/price} (${/flight/duration})"))
submit_btn = Button(Text("Select flight"), variant="primary", action=Event("submit", {action: "pick_flight", summary: $/flight/flightNumber}))
root = Card(Column([heading, summary, submit_btn]))
```

`app.registerExpressTools` compiles that Express block into a v1.0 JSON `createSurface` message, validates the result against the catalog schema, and returns `structuredContent.a2ui`:

```json
[
  {
    "version": "1.0",
    "createSurface": {
      "surfaceId": "flight_options",
      "catalogId": "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json",
      "sendDataModel": true,
      "components": [
        {
          "id": "heading",
          "component": "Text",
          "text": {
            "@call": "formatString",
            "args": {"value": "### ${/flight/route}"}
          }
        },
        {
          "id": "summary",
          "component": "Text",
          "text": {
            "@call": "formatString",
            "args": {"value": "**${/flight/flightNumber}:** ${/flight/price} (${/flight/duration})"}
          }
        },
        {
          "id": "submit_btn",
          "component": "Button",
          "child": "submit_btn_child",
          "variant": "primary",
          "action": {
            "event": {
              "name": "submit",
              "context": {
                "action": "pick_flight",
                "summary": {"@path": "/flight/flightNumber"}
              }
            }
          }
        },
        {"id": "root", "component": "Card", "child": "root_child"},
        {"id": "submit_btn_child", "component": "Text", "text": "Select flight"},
        {
          "id": "root_child",
          "component": "Column",
          "children": ["heading", "summary", "submit_btn"]
        }
      ],
      "dataModel": {
        "flight": {
          "route": "SFO to HND",
          "flightNumber": "NH 7",
          "price": "$840",
          "duration": "11h 15m nonstop"
        }
      }
    }
  }
]
```

`app.registerExpressTools` wraps the validated messages in an MCP `CallToolResult` where `content` holds the short summary for the host model and `structuredContent.a2ui.messages` holds the A2UI JSON payload:

```json
{
  "content": [
    {
      "type": "text",
      "text": "SFO to HND: NH 7 nonstop for $840 (11h 15m)."
    }
  ],
  "structuredContent": {
    "a2ui": {
      "messages": []
    }
  }
}
```

</details>

### Step 4: Connect the server transport and host guidance

Create `src/index.ts` to connect over stdio, which desktop and IDE MCP hosts spawn directly:

```typescript
// src/index.ts
import {StdioServerTransport} from '@modelcontextprotocol/sdk/server/stdio.js';

import {createFlightsKitServer} from './server.js';

const server = createFlightsKitServer();
await server.connect(new StdioServerTransport());
```

Add `"build": "node scripts/build-app.mjs && tsc"` to `package.json`, run
`npm run build`, and register the server locally in your MCP Apps host (or
package it for end users as a self-contained `.mcpb` Desktop Extension,
Antigravity plugin, or host-specific bundle):

```json
{
  "mcpServers": {
    "flights-kit": {
      "command": "node",
      "args": ["/absolute/path/to/flights-kit-mcp/dist/index.js"]
    }
  }
}
```

For hosts that lazy-load MCP tool schemas or bundle plugins with skills and rules (such as Antigravity), pair your MCP server with a short companion skill or instruction file covering three workflow cues:

1. Gather domain data first using your existing workspace, search, or headless MCP tools.
2. Call `get_flights_ui_guide` once per session before authoring Express.
3. Call `render_flights_view` as the final tool call of the turn so the host keeps the interactive card hoisted inline above the assistant's reply instead of collapsing it inside intermediate tool steps.

Ask the host model to compare nonstop flights from SFO to Tokyo. The host model gathers the options, authors a compact Express layout over your flights catalog, displays the interactive card inline through the MCP App View, and receives your selection back through `sendDataModel` and `submit`.

### Handle custom actions

When a kit needs custom button behavior beyond the built-in `submit` action, register handlers with `app.action` before calling `app.registerExpressTools` (omitting `allowSubmit` when domain actions replace generic submission).

Every `app.action` handler processes inbound A2UI [`Event`](/concepts/glossary/#event) (`action.event`) messages routed through the app-only `a2ui_action` tool (`_meta.ui.visibility: ['app']`) and validates `event.context` against `argsSchema`. A single handler can return:

- **In-place surface updates (`a2ui`)**: Targeted [`updateDataModel`](/specification/v1.0/schemas/#agent_to_renderer.json/$defs/UpdateDataModelMessage) or component updates applied inside the MCP App View without starting a new model turn.
- **A chat turn (`userMessage`)**: Plain text constructed by your MCP server and posted back to the conversation via MCP Apps `ui/message` (you can return `a2ui` and `userMessage` together to update the card and advance the chat in one click). This server-returned `userMessage` is distinct from A2UI v1.0's renderer-side `Event.userMessage`, which `@a2ui/embed` ignores so untrusted Express cannot inject chat turns. `@a2ui/embed` strips unsafe control and bidirectional formatting characters and caps UTF-8 byte length at 4 KiB by default (`maxUserMessageBytes` on `createA2uiApp` or per `app.action`; pass `null` to disable the cap). Constrain untrusted fields tightly in `argsSchema` (enums, regexes, length limits) when interpolating them into `userMessage`. If a host does not advertise or declines `ui/message`, `@a2ui/embed` displays the text in an inline notice so the user can still copy or send it.

```typescript
// src/server.ts (custom action handlers)
import {z} from 'zod';

app.action(
  'swap_cabin',
  {
    description: 'Switches the displayed cabin class in place.',
    argsSchema: {cabin: z.enum(['economy', 'premium', 'business'])},
  },
  async ({cabin}, {surfaceId}) => ({
    text: `Switched to ${cabin} cabin.`,
    a2ui: [
      {
        version: '1.0',
        updateDataModel: {surfaceId, path: '/selectedCabin', value: cabin},
      },
    ],
  }),
);

app.action(
  'draft_itinerary_summary',
  {
    description: 'Asks the chat assistant to summarize the selected flight for a trip plan.',
    argsSchema: {
      flightNumber: z.string().regex(/^[A-Z0-9]{2}\s?\d{1,4}$/),
      date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    },
  },
  ({flightNumber, date}) => ({
    userMessage: `Summarize flight ${flightNumber} on ${date} for my trip plan.`,
  }),
);
```

`app.registerExpressTools` automatically documents every registered `app.action` contract in `get_flights_ui_guide` so the host model binds buttons only to events your MCP server accepts.

---

## Compose surfaces with a server-side agent

Hosted 1P or SaaS MCP servers that already run a backend agent, want single-turn
latency, and prefer to keep A2UI invisible to the outer host model can compose
surfaces on the server instead of calling `app.registerExpressTools`. Install
`@a2ui/agent`, initialize `CatalogConfig` and `A2uiGenerator` once at startup,
describe any registered `app.action` names in `catalog.instructions`, append a
server-owned `updateDataModel` message with your verified domain data, and call
the composer inside `app.tool(...)`:

```typescript
// src/composer.ts
import {A2uiGenerator, CatalogConfig} from '@a2ui/agent';
import {loadCatalogsFromSchemaFile} from '@a2ui/embed/mcp/server';
import type {AgentToRendererMessage} from '@a2ui/web_core/v1_0';

export function createFlightsComposer(
  callModel: (systemPrompt: string, userPrompt: string) => Promise<string>,
) {
  const catalogs = loadCatalogsFromSchemaFile(
    new URL('../dist/a2ui-app.catalog.json', import.meta.url),
  );
  const configs = catalogs.map(
    (catalog, index) =>
      new CatalogConfig(
        index === catalogs.length - 1
          ? catalog.copyWith({
              instructions: [
                catalog.instructions,
                'Start <a2ui> with surface("flight_options", sendDataModel=true) and bind itineraries to $/itineraries.',
                'Available events: Event("swap_cabin", {cabin}) and Event("draft_itinerary_summary", {flightNumber, date}).',
              ]
                .filter(Boolean)
                .join('\n\n'),
            })
          : catalog,
      ),
  );

  const processor = new A2uiGenerator(configs).createProcessor({
    '1.0': {supportedCatalogIds: catalogs.map(catalog => catalog.id)},
  });

  return async (
    prompt: string,
    itineraries: readonly Record<string, unknown>[],
  ): Promise<AgentToRendererMessage[]> => {
    const raw = await callModel(processor.promptSnippet, prompt);
    const messages = processor
      .parseResponse(raw)
      .flatMap(part => (part.type === 'a2ui' ? part.a2ui : []));

    return [
      ...messages,
      {
        version: '1.0',
        updateDataModel: {surfaceId: 'flight_options', path: '/itineraries', value: itineraries},
      },
    ];
  };
}
```

Create the composer once outside the handler and wire it into `app.tool(...)`,
which takes `inputSchema` and returns `{text, a2ui}` (`callModel` and
`searchFlights` represent your own model client and backend flight lookup):

```typescript
// src/server.ts (server-authored tool)
import {z} from 'zod';

import {createFlightsComposer} from './composer.js';

const composeFlights = createFlightsComposer(callModel);

app.tool(
  'search_flights',
  {
    description: 'Searches flights and displays interactive options.',
    inputSchema: {origin: z.string(), destination: z.string()},
  },
  async ({origin, destination}) => {
    const itineraries = await searchFlights(origin, destination);
    const a2ui = await composeFlights(
      `Compare flights from ${origin} to ${destination}.`,
      itineraries,
    );
    return {
      text: `Found ${itineraries.length} flights from ${origin} to ${destination}.`,
      a2ui,
    };
  },
);
```

---

## Additional topics

### Share surface state with the host model

Setting `sendDataModel: true` on [`createSurface`](/specification/v1.0/schemas/#agent_to_renderer.json/$defs/CreateSurfaceMessage) (`app.registerExpressTools` sets this by default) tells `@a2ui/embed` to share user-driven changes to the surface [data model](/concepts/data-binding/) with the outer host model.

Whenever the user edits a bound input or triggers an action whose response
mutates the surface data model, `@a2ui/embed` waits for 300 ms of inactivity and
sends `ui/update-model-context` to the host. Supporting hosts attach that JSON
snapshot to the user's next chat message without starting a new turn, so the
user can ask follow-up questions about their current selection without calling
another tool. Initial renders do not send a context update, and a new tool
result only clears any previously shared context. Updates are capped at 16 KiB
of JSON, omitting the largest surface data models by name if exceeded so the
model never receives truncated JSON.

### Serve the app bundle from Python or other languages

Any MCP server in Python, Go, Rust, or Java can serve an HTML file built with
`@a2ui/embed/build` by following the
[server and app contract](#server-and-app-contract-reference). Run
`node scripts/build-app.mjs` during your build step to produce
`dist/a2ui-app.html` and `dist/a2ui-app.catalog.json`, pair it with the matching
[Agent SDK](/concepts/sdks/#agent-sdk) (`a2ui-agent-sdk` in Python), and
implement three MCP wire rules:

1. Register `ui://a2ui/app.html` as an MCP resource with MIME type `text/html;profile=mcp-app`, returning the contents of `dist/a2ui-app.html`.
2. Attach `_meta: {"ui": {"resourceUri": "ui://a2ui/app.html"}}` to model-facing UI tools, and return a text summary in `content` plus `{"a2ui": {"messages": [...]}}` in `structuredContent`.
3. Register an app-only `a2ui_action` tool (`_meta: {"ui": {"visibility": ["app"]}}`) accepting `{name, surfaceId, sourceComponentId?, context}` to handle button clicks and `userMessage` chat turns.

In Python (`pip install "mcp>=1.20,<2" a2ui-agent-sdk`), compile Express format into A2UI v1.0 JSON from either the host model or a backend model with `A2uiGenerator` and wrap the resulting messages in `CallToolResult`:

```python
# Inside your MCP server's call_tool handler
from a2ui.core.basic_catalog import BasicCatalog
from a2ui.core.schema import ProtocolVersion
from a2ui.parser import A2uiPart
from a2ui.processor import A2uiGenerator, CatalogConfig
from mcp import types

catalog = BasicCatalog(ProtocolVersion.V1_0)
processor = A2uiGenerator([CatalogConfig(catalog=catalog)]).create_processor(
    {"1.0": {"supportedCatalogIds": [catalog.catalog_id]}}
)

messages = [
    msg.model_dump(by_alias=True, exclude_unset=True)
    for part in processor.parse_response(f"<a2ui>\n{express_source}\n</a2ui>")
    if isinstance(part, A2uiPart)
    for msg in part.a2ui
]
messages.append({
    "version": "1.0",
    "updateDataModel": {
        "surfaceId": "flight_options",
        "path": "/itineraries",
        "value": itineraries,
    },
})

return types.CallToolResult(
    content=[types.TextContent(type="text", text=f"Found {len(itineraries)} flights.")],
    structuredContent={"a2ui": {"messages": messages}},
)
```

### Configure Content Security Policy, images, theming, and tool names

MCP App Views run inside a sandboxed container (an iframe on web/desktop hosts, or a WebView on native mobile hosts) that defaults to `default-src 'none'` with inline `<script>` and `<style>` tags plus `data:` and `blob:` media. Wildcard origins such as `https:` are dropped by compliant hosts, and MCP servers should never fetch arbitrary LLM-authored URLs on the user's behalf (doing so creates a covert data-exfiltration channel via URL paths or query strings, defeating the MCP Apps no-egress sandbox). Choose one of three image strategies depending on where your images live:

- **Known domain CDN (`csp.resourceDomains`)**: For MCP servers backed by a
  predictable image host, allowlist those explicit origins on `createA2uiApp`.
  This applies only to URLs loaded at runtime (such as image URLs in tool
  results). `@a2ui/embed/build` rejects static external references in the bundle
  (`<link href>`, `@import`, and `url()` with external URLs), so static
  external font stylesheets fail the build; bundle local font files or use
  inline SVG icons instead.
- **Bundled static assets**: Import images (`.webp`, `.png`, `.jpg`, `.svg`) or
  fonts (`.woff`, `.woff2`, `.ttf`) inside your custom catalog components and
  let `@a2ui/embed/build` inline them as `data:` URIs in `dist/a2ui-app.html`
  with zero network requests and zero CSP changes.
- **Server-side `data:` URI hydration (`transformMessages`)**: When your MCP server hydrates partner image hosts across varying origins, pass a `transformMessages` hook to `app.registerExpressTools` that fetches and downscales **only server-owned or allowlisted URLs** with SSRF checks and inlines `data:` URIs into **component props** rather than `dataModel` so `sendDataModel` context stays below its 16 KiB limit.

`createA2uiApp` also accepts optional `csp.connectDomains`, `resourceUri` (default: `'ui://a2ui/app.html'`), `resourceName` (default: `'A2UI app'`), `prefersBorder` (default: host decides), and `maxUserMessageBytes` (default: `4096` bytes / 4 KiB; pass `null` to disable):

```typescript
const app = createA2uiApp(server, {
  html: new URL('../dist/a2ui-app.html', import.meta.url),
  catalogSchema: new URL('../dist/a2ui-app.catalog.json', import.meta.url),
  csp: {resourceDomains: ['https://images.example.com']}, // Optional (default: none)
});
```

Keep three additional host behaviors in mind:

- Clicking `http:`, `https:`, or `mailto:` links inside Markdown `Text` components dispatches `ui/open-link` to the host rather than navigating the sandboxed View container.
- `@a2ui/embed` syncs light and dark color schemes, fonts, and MCP Apps `--color-*` host style variables onto `--a2ui-*` Basic catalog CSS properties whenever `ui/notifications/host-context-changed` fires.
- Give model-facing tools clear domain names (`get_flights_ui_guide`, `render_flights_view`) because hosts that lazy-load MCP tool schemas select tools by name before reading descriptions, and keep full prefixed names (`mcp_<plugin>_<server>_<tool>`) within 64 characters.

<details>
<summary>Host CSS variable mappings and layout overrides</summary>

`@a2ui/embed` maps standard MCP Apps host variables onto Basic catalog tokens with `:where(.a2ui-embed)` rules (zero CSS specificity), falling back to Basic catalog defaults when a host omits a variable:

| A2UI CSS property                                                                                             | MCP Apps host variable         |
| :------------------------------------------------------------------------------------------------------------ | :----------------------------- |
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

Any rule targeting `.a2ui-embed` overrides these defaults as well as the container layout variables:

| App CSS property                  | Default                     |
| :-------------------------------- | :-------------------------- |
| `--a2ui-embed-max-width`          | `960px`                     |
| `--a2ui-embed-padding`            | `0`                         |
| `--a2ui-embed-error-color`        | `--color-text-danger`       |
| `--a2ui-embed-error-background`   | `--color-background-danger` |
| `--a2ui-embed-error-border-color` | `--color-border-danger`     |

</details>

---

## Server and app contract reference

`@a2ui/embed/contract` defines the wire contract between an MCP server and the MCP App View (A2UI renderer). Because MCP Apps hosts may prefetch and cache `ui://` HTML resources keyed by `_meta.ui.resourceUri` (and MCP `resources/read` has no cache TTL header), use a new `resourceUri` (for example `ui://a2ui/v2/app.html`) whenever you ship breaking wire or catalog changes so hosts fetch the matching bundle automatically instead of serving stale HTML.

| Contract element    | Value and shape                                                                                                                                                                                                         |
| :------------------ | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| App resource        | Default URI `ui://a2ui/app.html` (`DEFAULT_RESOURCE_URI`), MIME type `text/html;profile=mcp-app`. Tools reference it in `_meta.ui.resourceUri`. Bump the URI on breaking changes to bypass host HTML caches.            |
| Tool result         | `content: [{type: 'text', text}]` carries the model summary; `structuredContent.a2ui` (`A2UI_STRUCTURED_KEY`) carries `EmbedPayload`, kept out of model context by MCP Apps hosts.                                      |
| `EmbedPayload`      | `{messages: AgentToRendererMessage[]; userMessage?: {text: string}}` (`EmbedPayloadSchema`). Only `createSurface`, `updateComponents`, `updateDataModel`, and `deleteSurface` are delivered.                            |
| Action tool         | `a2ui_action` (`ACTION_TOOL_NAME`) with `_meta.ui.visibility: ['app']`. Called with `ActionCall` (`{name: string; surfaceId: string; sourceComponentId?: string; context: Record<string, unknown>}`).                   |
| Catalog schema file | `{catalogs: Record<string, Record<string, unknown>>}` (`CatalogSchemaFileSchema`), emitted next to the HTML bundle as `*.catalog.json` with each catalog's JSON Schema, `protocolVersion`, and optional `instructions`. |

TypeScript servers that assemble raw MCP `CallToolResult` objects directly (without `createA2uiApp`) can use `toToolResult` and `readEmbedPayload` from `@a2ui/embed/contract`:

```typescript
import {toToolResult} from '@a2ui/embed/contract';

return toToolResult({
  text: 'SFO to HND: NH 7 nonstop for $840 (11h 15m).',
  payload: {messages},
});
```

<details>
<summary>End-to-end MCP Apps sequence diagram (flights rendering kit)</summary>

```mermaid
sequenceDiagram
    participant Host as MCP Apps Host (Host Model)
    participant Server as Flights Kit MCP Server (@a2ui/embed)
    participant App as MCP App View (A2UI Renderer, ui://a2ui/app.html)

    Host->>Server: tools/call (get_flights_ui_guide, once per session)
    Server-->>Host: Catalog signatures + registered actions + optional examples
    Host->>Server: tools/call (render_flights_view with Express)
    Server->>Server: Compile Express to JSON, run transformMessages, validate
    Server-->>Host: CallToolResult (content summary + structuredContent.a2ui)
    Host->>Server: resources/read (ui://a2ui/app.html)
    Server-->>Host: Single-file HTML bundle
    Host->>App: Mount sandboxed View (iframe / WebView) + ui/initialize
    Host->>App: ui/notifications/tool-result (structuredContent.a2ui)
    App->>App: Validate batch and render <a2ui-surface>
    Note over App,Host: User clicks submit or a domain action button
    App->>Host: tools/call (a2ui_action with ActionCall)
    Host->>Server: tools/call (a2ui_action)
    Server-->>Host: CallToolResult (in-place updateDataModel and/or userMessage)
    Host-->>App: Tool result applied in place (or ui/message posted)
    Note over App,Host: User edits input on sendDataModel surface
    App->>Host: ui/update-model-context (debounced 300 ms, <= 16 KiB)
```

</details>

<span id="quick-start-run-the-sample"></span>

### Community editor sample

The `a2ui-in-mcpapps` sample has been removed from the A2UI repository, and you
can still read
[its last version](https://github.com/a2ui-project/a2ui/tree/f7f75d31e24660c5f2db87618772c207532a8818/samples/community/mcp/a2ui-in-mcpapps/).
It was an earlier standalone prototype with a Python MCP server, Angular
micro-apps (`v0.8`), and a local double-iframe test host for contextual text
editing.

<details>
<summary>Preview the community editor sample</summary>

<img
  src={`${baseUrl}/assets/editor.gif`}
  alt="Generative document editor demo showing selected text in an MCP App triggering contextual A2UI controls to revise content"
/>

</details>

---

## Next steps

- Learn how to stream surfaces, manage multi-turn `RendererState`, and configure agent-hosted functions in [How to Integrate A2UI into an Agent](/guides/agent-integration/).
- Compare A2UI Express against Direct JSON in [Inference Formats](/concepts/inference-formats/).
- Explore the inverse architecture (embedding `ui://` MCP App widgets inside a native A2UI host with `McpApp`) in [Embed MCP Apps in A2UI Surfaces](/guides/mcp-apps-in-a2ui/).
- Serve reusable `a2ui://` layout templates and `updateDataModel` tool results to native A2UI hosts in [Serve A2UI Layouts from an MCP Server](/guides/a2ui-over-mcp/).
- Connect web surfaces directly to headless MCP tools with `@a2ui/catalog-mcp` and `callMcpTool` in [Call MCP Tools from A2UI](/guides/mcp-catalog/).
- Share custom web components across Lit, React, and Angular in [Authoring Universal Web Components](/guides/authoring-universal-components/) and [How to Define a Catalog](/guides/defining-a-catalog/).

# Render A2UI Inside an MCP App

> Package A2UI v1.0 catalogs into a single-file MCP App with @a2ui/embed so external MCP hosts can render interactive domain surfaces without native A2UI support.

Canonical URL: https://a2ui.org/guides/a2ui-in-mcp-apps/

The `@a2ui/embed` library packages an A2UI v1.0 [renderer](/concepts/glossary/#renderer) and your [catalogs](/concepts/glossary/#catalog) into a single-file **[MCP App](https://modelcontextprotocol.io/extensions/apps/overview)** (`ui://` HTML resource with MIME type `text/html;profile=mcp-app`), so external [Model Context Protocol (MCP)](https://modelcontextprotocol.io/) Apps hosts such as Claude Desktop, VS Code, Cursor, Windsurf, Antigravity, Goose, or OpenAI Codex Desktop display interactive A2UI [surfaces](/concepts/glossary/#surface) without adding A2UI code to the host. If you own and control the host application, integrate an A2UI [Renderer SDK](/concepts/sdks/#renderer-sdk) natively instead of embedding an iframe.

## Choose a level

All three levels build on the same `@a2ui/embed` iframe runtime, `a2ui-embed build` CLI, and `structuredContent.a2ui` contract, adding complexity only when your workflow needs it. They differ in who authors the [A2UI Express](/concepts/inference-formats/) layout and who owns the component catalog:

| Level                                                                                     | Install / packages                                                                  | Who authors A2UI  | Catalog                                                         | Server LLM needed | Best fit                                                                                                                                                                      |
| :---------------------------------------------------------------------------------------- | :---------------------------------------------------------------------------------- | :---------------- | :-------------------------------------------------------------- | :---------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Level 1: Pass-through renderer](#level-1-add-interactive-ui-with-no-server-code)         | **Interactive UI** plugin (one-click install from IDE or desktop host plugin store) | Host model        | Prebuilt private superset of Basic Catalog (follows host theme) | No                | One-click install for adding interactive UI generation to an agent UI that already supports MCP Apps, with zero server code.                                                  |
| [Level 2: Domain rendering kit (backend optional)](#level-2-build-a-domain-rendering-kit) | `@a2ui/embed` + `@a2ui/embed/mcp/express`                                           | Host model        | Your domain catalog, templates, and companion skill             | No                | Specialized rendering kits for one narrow domain over data the host already has (`sendDataModel` + `submit`), with optional `dataRef` handles and `app.action` backend hooks. |
| [Level 3: Server-side agent](#level-3-compose-surfaces-with-a-server-side-agent)          | `@a2ui/embed/mcp/server` + `@a2ui/agent`                                            | Server-side agent | Your domain catalog                                             | Yes               | Hosted 1P or SaaS MCP servers that already run a backend agent, need single-turn latency, and keep A2UI invisible to the host model.                                          |

The guide below walks through each level in order of complexity, starting with a zero-code plugin install, then building a custom domain rendering kit with `@a2ui/embed`, and finally composing surfaces with a server-side agent.

> **Note**
  See the [MCP Integration Overview](/guides/mcp-overview/) to compare all four MCP patterns. Use this
  guide when an external host supports MCP Apps (`ui://` HTML iframes) rather than A2UI natively.
  For the inverse pattern (embedding third-party MCP App widgets inside your own A2UI host), see
  [Embed MCP Apps in A2UI Surfaces](/guides/mcp-apps-in-a2ui/). When both host and server support A2UI
  natively, see [Serve A2UI Layouts from an MCP Server](/guides/a2ui-over-mcp/) and [Call MCP Tools from
  A2UI](/guides/mcp-catalog/).

## Level 1: Add interactive UI with no server code

End users can add interactive UI generation to major desktop and IDE MCP Apps hosts without writing code or installing an npm package. Install the **Interactive UI** plugin with one click from your host's extension or plugin store:

- **VS Code, Cursor, and Windsurf**: distributed as a self-contained `.vsix` extension on the VS Code Marketplace and Open VSX that bundles the MCP server and HTML app and registers the server through `mcpServerDefinitionProviders`.
- **Claude Desktop, Goose, and registry-aware hosts**: distributed as a self-contained `.mcpb` Desktop Extension on GitHub Releases and listed in the Official MCP Registry.
- **Antigravity**: distributed as a Marketplace plugin bundling the server, HTML app, companion skill, and trigger rule.
- **OpenAI Codex Desktop**: distributed as an Agent Plugin (`plugin.json`) bundling the same local MCP server and HTML app.

Inside the bundle, the server uses `@a2ui/embed/mcp/express` (`registerExpressTools` with `allowSubmit: true`) and ships a prebuilt private superset of the Basic Catalog (`ChoiceCards`, sortable `Table`, inline-SVG `Chart`, `KpiStrip`, `Stepper`, `ProgressBar`, `Badge`, and `Collapsible` alongside standard Basic components and functions). The host model transforms chat context or results from existing headless MCP servers into interactive comparison cards, tables, charts, and sliders, while user selections flow back into chat via `sendDataModel` and `submit`.

By design, **Interactive UI** runs locally with zero outbound network requests (`default-src 'none'` in the iframe and no remote URL fetching in the server). Fetching arbitrary LLM-authored image URLs on the user's machine would create a covert data-exfiltration channel via URL paths or query strings, defeating the MCP Apps sandbox. Visuals at Level 1 rely on inline SVG charts, icons, and structured components. When your use case needs external or authoritative photos, move to [Level 2](#level-2-build-a-domain-rendering-kit), where a domain server controls its own CDN (`csp.resourceDomains`), bundles static assets with `a2ui-embed build`, or hydrates only server-owned `dataRef` URLs.

Visual styling adapts automatically to the host's light and dark theme variables. When you want to replace the general-purpose catalog with components tailored to a specific domain, build a custom rendering kit in [Level 2](#level-2-build-a-domain-rendering-kit).

---

## Level 2: Build a domain rendering kit

A domain rendering kit pairs custom Web Components with `@a2ui/embed/mcp/express` so the host model can render specialized interactive views for one narrow field without running a backend LLM. A kit works standalone over data the host already gathered from local tools, web search, or other MCP servers, and can optionally connect to your own backend data tools and server actions.

The steps below walk through a **flights** kit that displays and selects flight options. Flights is an illustrative domain example; replace the flights catalog, widgets, and tool names with your own domain.

### Step 1: Install dependencies

In a Node.js TypeScript project (`"type": "module"`), install `@a2ui/embed`, `@a2ui/agent`, the A2UI web renderer, the MCP TypeScript SDK, and Zod. No LLM provider SDK or API key is required on the server:

```bash
npm install @a2ui/embed @a2ui/agent @a2ui/web_core @a2ui/lit lit @modelcontextprotocol/sdk zod
```

`@a2ui/embed` exports five entry points:

- `@a2ui/embed/build`: builds your catalog and renderer into a single-file HTML bundle and catalog schema file.
- `@a2ui/embed/mcp/server`: serves the app resource, validates messages, and routes in-place actions and follow-ups.
- `@a2ui/embed/mcp/express`: generates catalog guides and transforms host-authored A2UI Express format into A2UI v1.0 JSON format.
- `@a2ui/embed/mcp`: runs the A2UI renderer inside the MCP App iframe.
- `@a2ui/embed/contract`: defines the versioned `structuredContent.a2ui` wire schema and helper types.

`@a2ui/agent` generates catalog-aware Express guides and transforms host-authored Express format into A2UI v1.0 JSON messages.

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

Declare your catalogs in `a2ui-embed.config.ts` next to `package.json`. Pass `[basicCatalog, flightsCatalog]` to combine Basic Catalog primitives (`Card`, `Column`, `Text`, `Button`, `Slider`) and built-in functions (`formatString`, `formatNumber`, `formatCurrency`) with your domain components, or pass `[flightsCatalog]` alone when your kit only needs custom widgets and you want to keep the host model's guide compact:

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

Run the builder before starting your server:

```bash
npx a2ui-embed build
```

The command writes two files relative to `a2ui-embed.config.ts`:

- `dist/a2ui-app.html`, a self-contained HTML file with the Lit renderer, your catalog, and optional `@a2ui/markdown-it` support inlined so the app makes no network requests under the default MCP Apps Content Security Policy.
- `dist/a2ui-app.catalog.json`, the JSON Schemas, `protocolVersion`, and optional `instructions` of your bundled catalogs keyed by catalog ID, used by `@a2ui/embed` for validation and by `@a2ui/embed/mcp/express` to generate guides and transform Express into JSON in Node.js without importing browser component code.

Keep two rules in mind when building catalogs with `a2ui-embed build`:

- Component `id` values, function names, and function argument names in A2UI v1.0 must be valid Unicode UAX #31 identifiers (`flight_option_card`, not `flight-option-card`), whereas browser custom element tag names require a hyphen (`flights-option-card`).
- `a2ui-embed build` evaluates `a2ui-embed.config.ts` in Node.js to emit `dist/a2ui-app.catalog.json` and bundles the same module graph for the browser. Keep DOM globals (`document`, `window`) inside component lifecycle or `render()` methods, and keep Node-only imports (`node:fs`) out of config and catalog modules.

### Step 3: Serve the kit with `registerExpressTools`

Call `createA2uiApp` to serve `dist/a2ui-app.html` as `ui://a2ui/app.html`, then call `registerExpressTools` from `@a2ui/embed/mcp/express`:

- `registerExpressTools` registers two tools automatically: a plain-text guide tool (`get_flights_ui_guide`) returning your catalog signatures, registered actions, and optional Express examples, and an MCP App render tool (`render_flights_view`) that transforms host-authored Express format into A2UI v1.0 JSON format, enables `sendDataModel: true` by default, validates every message against `dist/a2ui-app.catalog.json`, and returns actionable repair diagnostics on error.
- Setting `allowSubmit: true` registers a built-in `submit` follow-up action (`Event("submit", {action: "...", summary: $/...})`) so interactive user selections post back into chat via a sanitized, JSON-quoted `ui/message` without writing any backend database or API handlers.

Create `src/server.ts`. Pass `new URL(..., import.meta.url)` rather than relative paths so the server finds `dist/` regardless of the working directory chosen by the MCP host; `createA2uiApp` re-reads `html` on every `resources/read` request so rebuilding the bundle updates the app without restarting the server:

```typescript
// src/server.ts
import {registerExpressTools} from '@a2ui/embed/mcp/express';
import {createA2uiApp} from '@a2ui/embed/mcp/server';
import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';

export function createFlightsKitServer(): McpServer {
  const server = new McpServer({name: 'flights-kit', version: '1.0.0'});

  const app = createA2uiApp(server, {
    html: new URL('../dist/a2ui-app.html', import.meta.url),
    catalogSchema: new URL('../dist/a2ui-app.catalog.json', import.meta.url),
  });

  registerExpressTools(app, {
    guideToolName: 'get_flights_ui_guide', // Optional (default: 'get_a2ui_guide')
    renderToolName: 'render_flights_view', // Optional (default: 'render_a2ui')
    allowSubmit: true, // Optional (default: false); registers built-in `submit` follow-up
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

Passing `examples` is optional because `get_flights_ui_guide` already generates the Express grammar and every component signature automatically from `dist/a2ui-app.catalog.json`. To add 1 to 3 few-shot templates that steer the host model toward your preferred layouts, hand the output of `handle.getGuide()` (or `dist/a2ui-app.catalog.json`) to an AI coding assistant to draft Express snippets, or write them from [Inference Formats](/concepts/inference-formats/). Validate every template in unit tests with `handle.compile({express})` and `app.validate(messages)` (where `handle` is the `ExpressToolsHandle` returned by `registerExpressTools`) so examples stay valid as your catalog evolves.

<details>
<summary>View host-authored Express and transformed JSON wire payload</summary>

After gathering flight options from web search or another MCP tool and calling `get_flights_ui_guide` once per session, the host model calls `render_flights_view` with compact Express (shown below using Basic Catalog primitives):

```text
surface("flight_options", sendDataModel=true)
$/flight = {route: "SFO to HND", flightNumber: "NH 7", price: "$840", duration: "11h 15m nonstop"}
heading = Text(formatString("### ${/flight/route}"))
summary = Text(formatString("**${/flight/flightNumber}:** ${/flight/price} (${/flight/duration})"))
submit_btn = Button(Text("Select flight"), variant="primary", action=Event("submit", {action: "pick_flight", summary: $/flight/flightNumber}))
root = Card(Column([heading, summary, submit_btn]))
```

`registerExpressTools` transforms that Express block into a v1.0 JSON `createSurface` message, validates the result against the catalog schema, and returns `structuredContent.a2ui`:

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

`app.tool` wraps the validated messages in an MCP `CallToolResult` where `content` holds the short summary for the host model and `structuredContent.a2ui.messages` holds the A2UI JSON payload:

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
      "contractVersion": "1.0",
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

Add `"build": "a2ui-embed build && tsc"` to `package.json`, run `npm run build`, and register the server locally in your MCP Apps host (or package it for end users as a self-contained `.vsix` IDE extension, `.mcpb` Desktop Extension, Antigravity plugin, or OpenAI Codex Agent Plugin):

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

1. Gather domain data first using your existing workspace, search, or headless MCP tools (or this server's data tools if backend-connected).
2. Call `get_flights_ui_guide` once per session before authoring Express.
3. Call `render_flights_view` as the final tool call of the turn so the host keeps the interactive card hoisted inline above the assistant's reply instead of collapsing it inside intermediate tool steps.

Ask the host to compare nonstop flights from SFO to Tokyo. The host gathers the options, authors a compact Express layout over your flights catalog, displays the interactive card inline, and receives your selection back through `sendDataModel` and `submit`.

### Optional: Connect backend data tools and stateful actions

When your server owns backend APIs, databases, or authoritative records (such as live fares and booking links) that the host model should not copy or mutate, extend the same Level 2 server with three optional pieces:

- **Opaque `dataRef` handles (`resolveDataRef`)**: Return a compact text summary and an opaque `dataRef` handle from plain-text MCP data tools (`server.registerTool`). When the host passes `dataRef` to `render_flights_view`, `registerExpressTools` merges the authoritative server records directly into the surface [Data Model](/concepts/data-binding/), overriding non-editable keys so fares, flight numbers, and booking links cannot be hallucinated. List UI state fields (such as `selectedCabin`) in `editableKeys`, and optionally check component trees with `validateComponents`.
- **In-place server actions (`app.action`)**: Handle interactive clicks routed through the app-only `a2ui_action` tool (`_meta.ui.visibility: ['app']`), validating `event.context` against `argsSchema` and returning targeted [`updateDataModel`](/specification/v1.0/schemas/#agent_to_renderer.json/$defs/UpdateDataModelMessage) updates without starting a new model turn.
- **Templated follow-ups (`app.followUp`)**: Turn a button click into a user chat message via `ui/message`. Each `{placeholder}` token in `template` is sanitized, truncated (default: `80` characters, configurable with `maxValueLength`), and JSON-quoted so untrusted values cannot inject instructions.

Create `src/data_refs.ts` (`./flights_api.js` represents your application's own backend flight search client) and wire the data tool, `app.action`, `app.followUp`, and `resolveDataRef` into `src/server.ts` (omitting `allowSubmit` when domain actions replace generic submission):

```typescript
// src/data_refs.ts
import type {ExpressDataRefResult} from '@a2ui/embed/mcp/express';

import {searchLiveFlights} from './flights_api.js';

const searchRefs = new Map<string, {origin: string; destination: string; date: string}>();
let nextId = 1;

export function createFlightSearchRef(query: {
  origin: string;
  destination: string;
  date: string;
}): string {
  const ref = `flt_${nextId++}`;
  searchRefs.set(ref, query);
  return ref;
}

export async function resolveFlightSearchRef(
  dataRef: string,
): Promise<ExpressDataRefResult | undefined> {
  const query = searchRefs.get(dataRef);
  if (!query) return undefined;
  const itineraries = await searchLiveFlights(query);
  return {
    data: {query, itineraries, selectedCabin: 'economy'},
    editableKeys: ['selectedCabin'], // Optional: keys the host model may initialize in Express
  };
}
```

```typescript
// src/server.ts (backend-connected additions)
server.registerTool(
  'search_flights',
  {
    description: 'Fetches live flight options and returns a dataRef for render_flights_view.',
    inputSchema: {origin: z.string(), destination: z.string(), date: z.string()},
  },
  async ({origin, destination, date}) => {
    const itineraries = await searchLiveFlights({origin, destination, date});
    const dataRef = createFlightSearchRef({origin, destination, date});
    return {
      content: [
        {
          type: 'text',
          text: `Found ${itineraries.length} flights from ${origin} to ${destination} on ${date} (lowest: $${itineraries[0]?.priceUsd ?? 'N/A'}). dataRef="${dataRef}". Available paths: $/query, $/itineraries, $/selectedCabin.`,
        },
      ],
    };
  },
);

app.action(
  'swap_cabin',
  {
    description: 'Refreshes fares for another cabin in place.',
    argsSchema: {dataRef: z.string(), cabin: z.string()},
  },
  async ({dataRef, cabin}, {surfaceId}) => {
    const updated = await resolveFlightSearchRef(dataRef);
    return {
      text: `Updated fares for ${cabin} cabin.`,
      a2ui: [
        {
          version: '1.0',
          updateDataModel: {
            surfaceId,
            path: '/',
            value: {...updated?.data, selectedCabin: cabin},
          },
        },
      ],
    };
  },
);

app.followUp('draft_itinerary_summary', {
  description: 'Asks the chat assistant to summarize the selected flight for a trip plan.',
  template: 'Summarize flight {flightNumber} on {date} for my trip plan.',
  argsSchema: {flightNumber: z.string(), date: z.string()},
});

registerExpressTools(app, {
  guideToolName: 'get_flights_ui_guide',
  renderToolName: 'render_flights_view',
  resolveDataRef: dataRef => resolveFlightSearchRef(dataRef),
});
```

---

## Level 3: Compose surfaces with a server-side agent

Hosted 1P or SaaS MCP servers that already run a backend agent, want single-turn latency, and prefer to keep A2UI invisible to the outer host model can compose surfaces on the server instead of calling `registerExpressTools`. Invoke `@a2ui/agent` (`A2uiGenerator` + `CatalogConfig`) inside `app.tool(...)`, append `app.describeActions()` to `catalog.instructions`, and append a server-owned `updateDataModel` message with your verified domain data:

```typescript
// src/composer.ts
import {readFileSync} from 'node:fs';
import {A2uiGenerator, CatalogConfig} from '@a2ui/agent';
import type {CatalogSchemaFile} from '@a2ui/embed/contract';
import {loadCatalogsFromSchemaFile} from '@a2ui/embed/mcp/express';
import type {AgentToRendererMessage} from '@a2ui/web_core/v1_0';

export function createFlightsComposer(
  actionInstructions: string,
  callModel: (systemPrompt: string, userPrompt: string) => Promise<string>,
) {
  const catalogSchema = JSON.parse(
    readFileSync(new URL('../dist/a2ui-app.catalog.json', import.meta.url), 'utf8'),
  ) as CatalogSchemaFile;
  const catalogs = loadCatalogsFromSchemaFile(catalogSchema);
  const configs = catalogs.map(
    (catalog, index) =>
      new CatalogConfig(
        index === catalogs.length - 1
          ? catalog.copyWith({
              instructions: [
                catalog.instructions,
                actionInstructions,
                'Start <a2ui> with surface("flight_options", sendDataModel=true) and bind itineraries to $/itineraries.',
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

---

## Additional topics

### Share surface state with the host model

Setting `sendDataModel: true` on [`createSurface`](/specification/v1.0/schemas/#agent_to_renderer.json/$defs/CreateSurfaceMessage) (`registerExpressTools` sets this by default) tells `@a2ui/embed` to share user-driven changes to the surface [Data Model](/concepts/data-binding/) with the outer host model.

Whenever the user edits a bound input or triggers an action whose response mutates the surface Data Model, `@a2ui/embed` waits for 300 ms of inactivity and sends `ui/update-model-context` to the host. Supporting hosts attach that JSON snapshot to the user's next chat message without starting a new turn, so the user can ask follow-up questions about their current selection without calling another tool. Initial renders and new tool results do not trigger context updates, and updates default to a 16 KiB size cap (`modelContext.maxBytes`), omitting the largest surface data models by name if exceeded so the model never receives truncated JSON.

### Serve the app bundle from Python or other languages

Any MCP server in Python, Go, Rust, or Java can serve an HTML file built by `a2ui-embed build` by following the [server and app contract](#server-and-app-contract-reference). Run `npx a2ui-embed build` during your build step to produce `dist/a2ui-app.html` and `dist/a2ui-app.catalog.json`, pair it with the matching [Agent SDK](/concepts/sdks/#agent-sdk) (`a2ui-agent-sdk` in Python), and implement three MCP wire rules:

1. Register `ui://a2ui/app.html` as an MCP resource with MIME type `text/html;profile=mcp-app`, returning the contents of `dist/a2ui-app.html`.
2. Attach `_meta: {"ui": {"resourceUri": "ui://a2ui/app.html"}}` to model-facing UI tools, and return a text summary in `content` plus `{"a2ui": {"contractVersion": "1.0", "messages": [...]}}` in `structuredContent`.
3. Register an app-only `a2ui_action` tool (`_meta: {"ui": {"visibility": ["app"]}}`) accepting `{name, surfaceId, sourceComponentId?, context}` to handle button clicks and follow-ups.

In Python (`pip install "mcp>=1.20,<2" a2ui-agent-sdk`), transform Express format into A2UI v1.0 JSON from either the host model (Level 2) or a backend model (Level 3) with `A2uiGenerator` and wrap the resulting messages in `CallToolResult`:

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
    structuredContent={"a2ui": {"contractVersion": "1.0", "messages": messages}},
)
```

### Configure Content Security Policy, images, theming, and tool names

MCP Apps iframes default to `default-src 'none'` with inline `<script>` and `<style>` tags plus `data:` and `blob:` media. Wildcard origins such as `https:` are dropped by compliant hosts, so choose one of three image strategies depending on where your images live:

- **Known domain CDN (`csp.resourceDomains`)**: For Level 2 or Level 3 servers backed by a predictable image host, allowlist those explicit origins on `createA2uiApp` (also used for external font stylesheets such as `https://fonts.googleapis.com` and `https://fonts.gstatic.com` if you use the Basic Catalog `Icon` font rather than inline SVG icons).
- **Bundled static assets**: Import `.webp`, `.png`, `.jpg`, or `.svg` assets inside your custom catalog components and let `a2ui-embed build` inline them as `data:` URIs in `dist/a2ui-app.html` with zero network requests and zero CSP changes.
- **Server-side `data:` URI hydration (`transformMessages`)**: For Level 2 domain servers whose authoritative backend records (`dataRef`) reference partner image hosts across varying origins, pass a `transformMessages` hook to `registerExpressTools` that fetches and downscales **only server-owned URLs** (never arbitrary LLM-supplied URLs, which would bypass the iframe's no-egress guarantee and create a data-exfiltration channel) with SSRF checks and inlines `data:` URIs into **component props** rather than `dataModel` so `sendDataModel` context stays below its 16 KiB limit.

`createA2uiApp` also accepts optional `csp.connectDomains`, `resourceUri` (default: `'ui://a2ui/app.html'`), `resourceName` (default: `'A2UI app'`), and `prefersBorder` (default: host decides):

```typescript
const app = createA2uiApp(server, {
  html: new URL('../dist/a2ui-app.html', import.meta.url),
  catalogSchema: new URL('../dist/a2ui-app.catalog.json', import.meta.url),
  csp: {resourceDomains: ['https://images.example.com']}, // Optional (default: none)
});
```

Keep three additional host behaviors in mind:

- Clicking `http:`, `https:`, or `mailto:` links inside Markdown `Text` components dispatches `ui/open-link` to the host rather than navigating the sandboxed iframe.
- `@a2ui/embed` syncs light and dark color schemes, fonts, and MCP Apps `--color-*` host style variables onto `--a2ui-*` Basic Catalog CSS properties whenever `ui/notifications/host-context-changed` fires.
- Give model-facing tools clear domain names (`search_flights`, `render_flights_view`) because hosts that lazy-load MCP tool schemas select tools by name before reading descriptions, and keep full prefixed names (`mcp_<plugin>_<server>_<tool>`) within 64 characters.

<details>
<summary>Host CSS variable mappings and layout overrides</summary>

`@a2ui/embed` maps standard MCP Apps host variables onto Basic Catalog tokens with `:where(.a2ui-embed)` rules (zero CSS specificity), falling back to Basic Catalog defaults when a host omits a variable:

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

`@a2ui/embed/contract` defines the versioned interface between an MCP server and the embedded app iframe. Minor contract revisions (`major.minor`) only add optional fields; if a server sends a payload with a different major version, the app renders an error card instead of partially applying incompatible messages.

| Contract element    | Value and shape                                                                                                                                                                                                                                  |
| :------------------ | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Contract version    | `CONTRACT_VERSION` (`'1.0'`). Checked via `checkContractVersion(version)`.                                                                                                                                                                       |
| App resource        | Default URI `ui://a2ui/app.html` (`DEFAULT_RESOURCE_URI`), MIME type `text/html;profile=mcp-app`. Tools reference it in `_meta.ui.resourceUri`.                                                                                                  |
| Tool result         | `content: [{type: 'text', text}]` carries the model summary; `structuredContent.a2ui` (`A2UI_STRUCTURED_KEY`) carries `EmbedPayload`, kept out of model context by MCP Apps hosts.                                                               |
| `EmbedPayload`      | `{contractVersion: string; messages: AgentToRendererMessage[]; followUp?: {text: string}}` (`EmbedPayloadSchema`). Only `createSurface`, `updateComponents`, `updateDataModel`, and `deleteSurface` are delivered.                               |
| Action tool         | `a2ui_action` (`ACTION_TOOL_NAME`) with `_meta.ui.visibility: ['app']`. Called with `ActionCall` (`{name: string; surfaceId: string; sourceComponentId?: string; context: Record<string, unknown>}`).                                            |
| Catalog schema file | `{contractVersion: string; catalogs: Record<string, Record<string, unknown>>}` (`CatalogSchemaFileSchema`), emitted next to the HTML bundle as `*.catalog.json` with each catalog's JSON Schema, `protocolVersion`, and optional `instructions`. |

TypeScript servers that assemble raw MCP `CallToolResult` objects directly (without `createA2uiApp`) can use `toToolResult`, `readEmbedPayload`, and `checkContractVersion` from `@a2ui/embed/contract`:

```typescript
import {CONTRACT_VERSION, toToolResult} from '@a2ui/embed/contract';

return toToolResult({
  text: 'SFO to HND: NH 7 nonstop for $840 (11h 15m).',
  payload: {contractVersion: CONTRACT_VERSION, messages},
});
```

<details>
<summary>End-to-end MCP Apps sequence diagram (Level 2 flights rendering kit)</summary>

```mermaid
sequenceDiagram
    participant Host as MCP Apps Host (Host Model)
    participant Server as Flights Kit Server (@a2ui/embed)
    participant App as App Iframe (ui://a2ui/app.html)

    opt Backend-connected kit with dataRef
        Host->>Server: tools/call (search_flights)
        Server-->>Host: Summary + opaque dataRef + available $/... paths
    end
    Host->>Server: tools/call (get_flights_ui_guide, once per session)
    Server-->>Host: Catalog signatures + registered actions + optional examples
    Host->>Server: tools/call (render_flights_view with Express + optional dataRef)
    Server->>Server: Transform Express to JSON, merge dataRef, transformMessages, validate
    Server-->>Host: CallToolResult (content summary + structuredContent.a2ui)
    Host->>Server: resources/read (ui://a2ui/app.html)
    Server-->>Host: Single-file HTML bundle
    Host->>App: Mount sandboxed iframe + ui/initialize
    Host->>App: ui/notifications/tool-result (structuredContent.a2ui)
    App->>App: Validate batch and render <a2ui-surface>
    Note over App,Host: User clicks submit or a domain action button
    App->>Host: tools/call (a2ui_action with ActionCall)
    Host->>Server: tools/call (a2ui_action)
    Server-->>Host: CallToolResult (in-place updateDataModel or followUp)
    Host-->>App: Tool result applied in place (or ui/message posted)
    Note over App,Host: User edits input on sendDataModel surface
    App->>Host: ui/update-model-context (debounced 300 ms, <= 16 KiB)
```

</details>

<details>
<summary>Custom iframe entry point (@a2ui/embed/mcp)</summary>

`a2ui-embed build` generates the iframe entry point automatically. If you maintain a custom single-file HTML bundler, call `startEmbedApp` from `@a2ui/embed/mcp` inside your browser entry script (optional fields include `appInfo`, `root`, `modelContext.maxBytes`, and `markdown`):

```typescript
import {startEmbedApp} from '@a2ui/embed/mcp';
import {renderMarkdown} from '@a2ui/markdown-it';
import {basicCatalog} from '@a2ui/web_core/v1_0';

const handle = startEmbedApp({catalogs: [basicCatalog], markdown: renderMarkdown});
await handle.ready;
```

`startEmbedApp` returns `{app, ready, close}` where `app` is the underlying `@modelcontextprotocol/ext-apps` `App` instance.

</details>

<span id="quick-start-run-the-sample"></span>

### Community editor sample

The [`samples/community/mcp/a2ui-in-mcpapps`](https://github.com/a2ui-project/a2ui/tree/main/samples/community/mcp/a2ui-in-mcpapps) directory contains an earlier standalone prototype with a Python MCP server, Angular micro-apps (`v0.8`), and a local double-iframe test host for contextual text editing.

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

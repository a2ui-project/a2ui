# Serve A2UI Layouts from an MCP Server

> Serve reusable A2UI layout templates and per-call data updates from a Model Context Protocol (MCP) server.

Canonical URL: https://a2ui.org/guides/a2ui-over-mcp/

A **[Model Context Protocol (MCP)](https://modelcontextprotocol.io/)** server can deliver interactive A2UI surfaces by publishing static layout templates as `a2ui://` resources (`application/a2ui+json`) and returning per-call [`updateDataModel`](https://a2ui.org/specification/v1.0/schemas/#agent_to_renderer.json/$defs/UpdateDataModelMessage) messages from tools.

Instead of repeating the component tree on every tool invocation, the server sends the layout once through `resources/read` and returns only JSON values on `tools/call`. Clients cache the layout by URI and update the surface state whenever a tool runs.

> **Note**
  See the [MCP Integration Overview](https://a2ui.org/guides/mcp-overview/) to compare all four MCP patterns. To
  configure `@a2ui/catalog-mcp` and invoke MCP tools from Lit, React, or Angular surfaces, see [Call
  MCP Tools from A2UI](https://a2ui.org/guides/mcp-catalog/). If your MCP server ships a sandboxed HTML widget (`ui://`,
  `text/html;profile=mcp-app`) rather than A2UI JSON messages, see [Embed MCP Apps in A2UI
  Surfaces](https://a2ui.org/guides/mcp-apps-in-a2ui/). For the normative v1.0 wire specification, see the [MCP Extension
  Specification](https://a2ui.org/specification/v1.0-mcp-extension-specification/) (note: the runnable examples
  below use `_meta.ui.resourceUri` for compatibility with current `@a2ui/catalog-mcp` releases,
  while the v1.0 specification standardizes the vendor-prefixed `_meta["org.a2ui/ui"]` key).

<video
  width="100%"
  height="auto"
  controls
  playsinline
  style={{
    display: 'block',
    aspectRatio: '16 / 9',
    objectFit: 'cover',
    borderRadius: '8px',
    marginBottom: '24px',
  }}
>
  <source src={`${baseUrl}/assets/guides-a2ui-over-mcp-tour.mp4`} type="video/mp4" />
  Your browser does not support the video tag.
</video>

---

## Quick start: run the filesystem sample

The filesystem browser sample ([`samples/a2ui-over-mcp-filesystem/`](https://github.com/a2ui-project/labs/tree/main/samples/a2ui-over-mcp-filesystem) in [A2UI Labs](https://github.com/a2ui-project/labs)) renders an A2UI `v1.0` surface whose buttons call the tools of the reference [filesystem MCP server](https://github.com/modelcontextprotocol/servers/tree/main/src/filesystem) through `callMcpTool`. It shows the client side of this guide: a web renderer with `basicCatalog` and `mcpCatalog` that calls MCP tools and writes their results into the data model.

The filesystem server is a standard MCP server, so it publishes no `a2ui://` templates. The steps below build a server that does. The recipe sample, removed from the A2UI repository, implemented that server with Python and A2UI `v0.9` messages, and you can still read [its last version](https://github.com/a2ui-project/a2ui/tree/f7f75d31e24660c5f2db87618772c207532a8818/samples/community/mcp/a2ui-over-mcp-recipe/).

### Prerequisites

Install Node.js 22.12 or later with Corepack enabled (`corepack enable`), so `yarn` uses the version the sample pins. The sample installs the published `@a2ui/*` packages, so you don't need to build the A2UI repository first.

### Start the sample

From the root of a clone of the A2UI Labs repository, install the dependencies and start the sample:

```bash
cd samples/a2ui-over-mcp-filesystem
yarn install
yarn dev
```

`yarn dev` starts two processes. `mcp-proxy` runs the filesystem MCP server over the sample's `sample-files` folder and relays it over Streamable HTTP on `127.0.0.1:8787`. Vite serves the page on `http://localhost:5174` and proxies `/mcp` to the relay, so the page and the MCP server share one origin.

> **Note**
  While the sample runs, the page can call every filesystem tool, including `write_file`,
  `edit_file`, and `move_file`. The only boundary of the filesystem server is the folder it serves,
  which is `sample-files` unless you set `A2UI_FS_ROOT` to another folder. Stop the sample when you
  are done with it.

### Things to try in the browser

Open `http://localhost:5174`. The page opens on the `sample-files` folder:

1. Click a folder row. The button calls `list_directory_with_sizes`, and the catalog functions `split`, `regexCapture`, `transformData`, and `updateDataModel` turn the plain-text answer of the server into rows in the data model.
2. Click a file row. The button calls `read_text_file` and writes the result to `/currentFile` through `targetDataPath`, and the viewer on the right renders its text.
3. Enter a glob such as `**/*.md` in **Search in directory (glob)** and click **Search in directory**. The button calls `search_files` below the current folder.

---

## Separating layout templates from tool data

Delivering A2UI over MCP splits an interface into cached presentation resources and per-call data updates:

1. MCP resources (`resources/read`) publish static component layouts ([`createSurface`](https://a2ui.org/specification/v1.0/schemas/#agent_to_renderer.json/$defs/CreateSurfaceMessage) and [`updateComponents`](https://a2ui.org/specification/v1.0/schemas/#agent_to_renderer.json/$defs/UpdateComponentsMessage)) under `a2ui://` URIs with MIME type `application/a2ui+json`. Because component properties bind to JSON Pointers such as `/title` and `/cookTime` (see [Data Model and Data Binding](https://a2ui.org/concepts/data-binding/)) instead of hardcoded values, clients fetch each template once and reuse it across calls.
2. Tool metadata (`_meta.ui`) connects a tool to its layout resource by setting `resourceUri` (for example, `"a2ui://recipe-card"`) and `mimeType` (`"application/a2ui+json"`) on the tool descriptor in `tools/list`, on the `CallToolResult`, or on both. When a `CallToolResult` sets `_meta.ui.resourceUri`, its URI overrides any default URI declared on the tool descriptor.
3. Tool execution (`tools/call`) computes the values for the current request and returns an `EmbeddedResource` (`mimeType: "application/a2ui+json"`) containing an [`updateDataModel`](https://a2ui.org/specification/v1.0/schemas/#agent_to_renderer.json/$defs/UpdateDataModelMessage) message, paired with a plain `TextContent` summary for text-only MCP hosts.
4. Client hydration resolves `_meta.ui.resourceUri` from its local cache (calling `resources/read` only on a cache miss), initializes the surface if it is not already live, and applies the `updateDataModel` payload to update bound components.

The sequence diagram below traces how an MCP client and MCP server exchange these messages: the client invokes `tools/call` for `get_recipe_a2ui`, receives a `CallToolResult` carrying both `_meta.ui.resourceUri` and an inline `updateDataModel` resource, fetches `a2ui://recipe-card` via `resources/read` only when the template is not yet cached, and applies both payloads to its local `MessageProcessor`.

```mermaid
sequenceDiagram
  participant Client as MCP Client + A2UI Renderer
  participant Server as MCP Server

  Client->>Server: tools/call (get_recipe_a2ui)
  Server-->>Client: CallToolResult (updateDataModel + _meta.ui.resourceUri)
  opt Template not in local cache
    Client->>Server: resources/read (a2ui://recipe-card)
    Server-->>Client: TextResourceContents (createSurface + updateComponents)
  end
  Note over Client: Apply cached template (if surface is new) and updateDataModel
```

---

## Build an A2UI MCP server

The three steps below build a minimal recipe-card tool over MCP and connect it to a web renderer.

### Step 1: Expose a layout template as an MCP resource

Create a JSON array that initializes the `recipe-card` surface and declares its component tree with data bindings instead of literal values. The example below uses the Basic Catalog, though A2UI catalogs are domain-specific and your template can target any custom catalog your client supports (see [How to Define a Catalog](https://a2ui.org/guides/defining-a-catalog/)).

In `v1.0`, protocol messages set `"version": "1.0"`, data bindings use `{"@path": "..."}`, component IDs follow UAX #31 identifier syntax (such as `main_column`), and `Text` uses Markdown headings or `"variant": "body" | "caption"`. In `v0.9.1`, messages set `"version": "v0.9"`, data bindings use `{"path": "..."}`, and `Text.variant` includes heading variants such as `"h3"`.

#### v1.0

```json
[
  {
    "version": "1.0",
    "createSurface": {
      "surfaceId": "recipe-card",
      "catalogId": "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json"
    }
  },
  {
    "version": "1.0",
    "updateComponents": {
      "surfaceId": "recipe-card",
      "components": [
        {
          "id": "root",
          "component": "Card",
          "child": "main_column"
        },
        {
          "id": "main_column",
          "component": "Column",
          "children": ["recipe_title", "cook_time"]
        },
        {
          "id": "recipe_title",
          "component": "Text",
          "text": {"@path": "/title"}
        },
        {
          "id": "cook_time",
          "component": "Text",
          "text": {"@path": "/cookTime"},
          "variant": "caption"
        }
      ]
    }
  }
]
```

#### v0.9.1

```json
[
  {
    "version": "v0.9",
    "createSurface": {
      "surfaceId": "recipe-card",
      "catalogId": "https://a2ui.org/specification/v0_9/catalogs/basic/catalog.json"
    }
  },
  {
    "version": "v0.9",
    "updateComponents": {
      "surfaceId": "recipe-card",
      "components": [
        {
          "id": "root",
          "component": "Card",
          "child": "main-column"
        },
        {
          "id": "main-column",
          "component": "Column",
          "children": ["recipe-title", "cook-time"]
        },
        {
          "id": "recipe-title",
          "component": "Text",
          "text": {"path": "/title"},
          "variant": "h3"
        },
        {
          "id": "cook-time",
          "component": "Text",
          "text": {"path": "/cookTime"},
          "variant": "caption"
        }
      ]
    }
  }
]
```

Publish that JSON array from your MCP server under `a2ui://recipe-card` with MIME type `application/a2ui+json`:

#### TypeScript

```typescript
import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';

const A2UI_MIME_TYPE = 'application/a2ui+json';
const RECIPE_CARD_URI = 'a2ui://recipe-card';

const server = new McpServer({name: 'recipe-server', version: '1.0.0'});

server.registerResource(
  'Recipe Card',
  RECIPE_CARD_URI,
  {
    description: 'Static A2UI recipe card layout template.',
    mimeType: A2UI_MIME_TYPE,
  },
  async () => ({
    contents: [
      {
        uri: RECIPE_CARD_URI,
        mimeType: A2UI_MIME_TYPE,
        text: JSON.stringify(recipeCardTemplate),
      },
    ],
  }),
);
```

#### Python

```python
import json
from mcp import types
from mcp.server.lowlevel import Server
from mcp.server.lowlevel.helper_types import ReadResourceContents

A2UI_MIME_TYPE = "application/a2ui+json"
RECIPE_CARD_URI = "a2ui://recipe-card"

app = Server("recipe-server")

# Requires mcp<2 (pip install "mcp>=1.20,<2") for the 1.x low-level Server decorators.
@app.list_resources()
async def list_resources() -> list[types.Resource]:
    return [
        types.Resource(
            uri=RECIPE_CARD_URI,
            name="Recipe Card",
            mimeType=A2UI_MIME_TYPE,
            description="Static A2UI recipe card layout template.",
        )
    ]

@app.read_resource()
async def read_resource(uri: str) -> list[ReadResourceContents]:
    if str(uri) == RECIPE_CARD_URI:
        return [
            ReadResourceContents(
                content=json.dumps(recipe_card_template),
                mime_type=A2UI_MIME_TYPE,
            )
        ]
    raise ValueError(f"Unknown resource: {uri}")
```

### Step 2: Link a tool and return data model updates

Attach `_meta.ui` to the `get_recipe_a2ui` tool and return an `EmbeddedResource` (`mimeType: "application/a2ui+json"`) carrying an `updateDataModel` message for `"surfaceId": "recipe-card"`. Include a `TextContent` item in the same `content` array so MCP clients without an A2UI renderer still receive a readable summary.

Here is the `updateDataModel` payload encoded inside the tool's `EmbeddedResource.resource.text`:

#### v1.0

```json
[
  {
    "version": "1.0",
    "updateDataModel": {
      "surfaceId": "recipe-card",
      "path": "/",
      "value": {
        "title": "Herb-Crusted Baked Salmon",
        "cookTime": "18 mins"
      }
    }
  }
]
```

#### v0.9.1

```json
[
  {
    "version": "v0.9",
    "updateDataModel": {
      "surfaceId": "recipe-card",
      "path": "/",
      "value": {
        "title": "Herb-Crusted Baked Salmon",
        "cookTime": "18 mins"
      }
    }
  }
]
```

Register `get_recipe_a2ui` with `_meta.ui.resourceUri` and return the `CallToolResult`:

#### TypeScript

```typescript
import {z} from 'zod';

server.registerTool(
  'get_recipe_a2ui',
  {
    title: 'Get Recipe A2UI',
    description: 'Returns recipe data and links to the recipe-card template.',
    inputSchema: {
      cookingStyle: z.array(z.string()).optional(),
      protein: z.array(z.string()).optional(),
    },
    _meta: {
      ui: {
        resourceUri: RECIPE_CARD_URI,
        mimeType: A2UI_MIME_TYPE,
      },
    },
  },
  async ({cookingStyle, protein}) => {
    const style = cookingStyle?.[0] ?? 'Baked';
    const item = protein?.[0] ?? 'Salmon';
    const recipe = lookupRecipe(style, item);

    const dataModelUpdate = [
      {
        version: '1.0',
        updateDataModel: {
          surfaceId: 'recipe-card',
          path: '/',
          value: {
            title: recipe.title,
            cookTime: recipe.cookTime,
          },
        },
      },
    ];

    return {
      content: [
        {type: 'text', text: `Generated recipe: ${recipe.title}`},
        {
          type: 'resource',
          resource: {
            uri: `${RECIPE_CARD_URI}/data`,
            mimeType: A2UI_MIME_TYPE,
            text: JSON.stringify(dataModelUpdate),
          },
        },
      ],
      _meta: {
        ui: {
          resourceUri: RECIPE_CARD_URI,
          mimeType: A2UI_MIME_TYPE,
        },
      },
    };
  },
);
```

#### Python

```python
from typing import Any

@app.list_tools()
async def list_tools() -> list[types.Tool]:
    return [
        types.Tool(
            name="get_recipe_a2ui",
            title="Get Recipe A2UI",
            description="Returns recipe data and links to the recipe-card template.",
            inputSchema={
                "type": "object",
                "properties": {
                    "cookingStyle": {"type": "array", "items": {"type": "string"}},
                    "protein": {"type": "array", "items": {"type": "string"}},
                },
            },
            _meta={
                "ui": {
                    "resourceUri": RECIPE_CARD_URI,
                    "mimeType": A2UI_MIME_TYPE,
                }
            },
        )
    ]

@app.call_tool()
async def handle_call_tool(
    name: str, arguments: dict[str, Any]
) -> types.CallToolResult:
    if name != "get_recipe_a2ui":
        raise ValueError(f"Unknown tool: {name}")

    style = (arguments.get("cookingStyle") or ["Baked"])[0]
    protein = (arguments.get("protein") or ["Salmon"])[0]
    recipe = lookup_recipe(style, protein)

    data_model_update = [
        {
            "version": "1.0",
            "updateDataModel": {
                "surfaceId": "recipe-card",
                "path": "/",
                "value": {
                    "title": recipe["title"],
                    "cookTime": recipe["cookTime"],
                },
            },
        }
    ]

    return types.CallToolResult(
        content=[
            types.TextContent(
                type="text",
                text=f"Generated recipe: {recipe['title']}",
            ),
            types.EmbeddedResource(
                type="resource",
                resource=types.TextResourceContents(
                    uri=f"{RECIPE_CARD_URI}/data",
                    mimeType=A2UI_MIME_TYPE,
                    text=json.dumps(data_model_update),
                ),
            ),
        ],
        _meta={
            "ui": {
                "resourceUri": RECIPE_CARD_URI,
                "mimeType": A2UI_MIME_TYPE,
            }
        },
    )
```

### Step 3: Connect the client and hydrate the surface

On web clients, [`callMcpTool`](https://a2ui.org/guides/mcp-catalog/#mcp_catalog.json/functions/callMcpTool) in `@a2ui/catalog-mcp` handles template discovery, URI caching, and message forwarding automatically once you pass your `MessageProcessor` to `configureMcpCatalog`. In `v1.0`, register `mcpCatalog` alongside `basicCatalog`; in `v0.9.1` (where each surface binds to a single catalog), compose `CallMcpToolImplementation` into a `'0.9'` `Catalog` and pass `defaultVersion: 'v0.9'`:

#### v1.0

```typescript
import {configureMcpCatalog, mcpCatalog} from '@a2ui/catalog-mcp';
import {basicCatalog, MessageProcessor} from '@a2ui/web_core/v1_0';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';

const mcpClient = new Client({name: 'recipe-web-client', version: '1.0.0'});
// Connect mcpClient to your StreamableHTTPClientTransport or SSEClientTransport.

const processor = new MessageProcessor([basicCatalog, mcpCatalog]);
configureMcpCatalog({
  getMcpClientForTool: () => mcpClient,
  processor,
});
```

#### v0.9.1

```typescript
import {CallMcpToolImplementation, configureMcpCatalog} from '@a2ui/catalog-mcp';
import {basicCatalog, Catalog, MessageProcessor} from '@a2ui/web_core/v0_9';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';

const mcpClient = new Client({name: 'recipe-web-client', version: '1.0.0'});
// Connect mcpClient to your StreamableHTTPClientTransport or SSEClientTransport.

const v09Catalog = new Catalog(
  basicCatalog.id,
  '0.9',
  [...basicCatalog.components.values()],
  [...basicCatalog.functions.values(), CallMcpToolImplementation],
);
const processor = new MessageProcessor([v09Catalog]);
configureMcpCatalog({
  getMcpClientForTool: () => mcpClient,
  processor,
  defaultVersion: 'v0.9',
});
```

An interactive A2UI component (such as a **Get Recipe** button on another surface) can then invoke `get_recipe_a2ui` directly through `callMcpTool`:

#### v1.0

```json
{
  "id": "submit_button",
  "component": "Button",
  "child": "submit_button_text",
  "variant": "primary",
  "action": {
    "functionCall": {
      "@call": "callMcpTool",
      "catalogId": "https://a2ui.org/specification/v1_0/catalogs/mcp/catalog.json",
      "args": {
        "name": "get_recipe_a2ui",
        "arguments": {
          "cookingStyle": {"@path": "/cookingStyle"},
          "protein": {"@path": "/protein"}
        }
      }
    }
  }
}
```

#### v0.9.1

```json
{
  "id": "submit-button",
  "component": "Button",
  "child": "submit-button-text",
  "variant": "primary",
  "action": {
    "functionCall": {
      "call": "callMcpTool",
      "args": {
        "name": "get_recipe_a2ui",
        "arguments": {
          "cookingStyle": {"path": "/cookingStyle"},
          "protein": {"path": "/protein"}
        }
      }
    }
  }
}
```

When `callMcpTool` executes, it reads `_meta.ui.resourceUri`, fetches and caches `a2ui://recipe-card` on first use (skipping `createSurface` if `recipe-card` is already active), and forwards the inline `updateDataModel` messages to `processor`. For Lit, React, and Angular setup details, see [Call MCP Tools from A2UI](https://a2ui.org/guides/mcp-catalog/).

---

## Production server practices

### Validate server payloads with the Agent SDK

Before serving static templates or generated tool payloads from an MCP server, validate them against the target catalog with the A2UI Agent SDK. `validatePayload` (`validate_payload` in Python) checks message schemas, component properties, and surface tree topology (such as missing roots or unresolved child IDs) the same way a renderer does.

Swift (`A2UISwiftCore` and `A2UISwiftUI`) and Kotlin (`androidx.a2ui` and `androidx.a2ui.compose`) target client-side rendering rather than server-side agent generation, so Agent SDK validation is provided in TypeScript, Python, and Dart:

#### TypeScript

```typescript
import {validatePayload} from '@a2ui/agent';
import {basicCatalog} from '@a2ui/web_core/v1_0';

// Throws A2uiValidationError if a v1.0 renderer holding basicCatalog would reject the payload.
validatePayload([basicCatalog], a2uiPayload);
```

#### Python

```python
from a2ui.core.basic_catalog import BasicCatalog
from a2ui.utils import validate_payload

# Raises A2uiValidationError if a v1.0 renderer holding BasicCatalog would reject the payload.
validate_payload([BasicCatalog("1.0")], a2ui_payload)
```

#### Dart

```dart
import 'package:a2ui_agent/a2ui_agent.dart';
import 'package:a2ui_core/a2ui_core.dart';

// Throws A2uiValidationError if a v1.0 renderer holding BasicCatalog.v1_0() would reject the payload.
final parsed = AgentToRendererMessagePayload.fromJson(
  a2uiPayload,
  protocolVersion: A2uiProtocolVersion.v1_0,
);
validatePayload([BasicCatalog.v1_0()], parsed.messages);
```

For prompt generation, streaming parsers, and stateful validation across turns with `RendererState`, see [How to Integrate A2UI into an Agent](https://a2ui.org/guides/agent-integration/).

### Control LLM context visibility

When an LLM host orchestrates your MCP tool calls, attach MCP resource `annotations` (`audience`) to the `EmbeddedResource` to control whether the raw A2UI JSON enters the model's conversation context on subsequent turns:

#### TypeScript

```typescript
const uiResource = {
  type: 'resource' as const,
  resource: {
    uri: 'a2ui://recipe-card/data',
    mimeType: 'application/a2ui+json',
    text: JSON.stringify(dataModelUpdate),
  },
  // Render for the user while keeping raw A2UI JSON out of the LLM context window.
  annotations: {
    audience: ['user' as const],
  },
};
```

#### Python

```python
ui_resource = types.EmbeddedResource(
    type="resource",
    resource=types.TextResourceContents(
        uri="a2ui://recipe-card/data",
        mimeType="application/a2ui+json",
        text=json.dumps(data_model_update),
    ),
    # Render for the user while keeping raw A2UI JSON out of the LLM context window.
    annotations=types.Annotations(audience=["user"]),
)
```

| `audience` value | Advisory host behavior                                                                                           |
| ---------------- | ---------------------------------------------------------------------------------------------------------------- |
| _(omitted)_      | Visible to both the user's renderer and the LLM.                                                                 |
| `["user"]`       | Rendered for the user; LLM-orchestrating hosts should exclude the raw JSON from the model context window (hint). |
| `["assistant"]`  | Intended for LLM follow-up reasoning; host-level A2UI bridges should skip rendering on the client.               |

---

## Full bidirectional A2UI transport over MCP

In Steps 1 to 3 above, UI buttons invoke domain MCP tools (`get_recipe_a2ui`) directly through `callMcpTool`. When an application instead uses MCP as its sole agent-to-renderer transport (without a separate A2A or AG-UI channel), the client also advertises its supported catalogs to the server and forwards generic `action.event` and renderer error payloads through dedicated MCP tools.

### Negotiate supported catalogs

When an MCP server supports multiple catalogs or protocol versions, the client advertises which catalogs its renderer can display ([`renderer_capabilities.json`](https://a2ui.org/specification/v1.0/schemas/#renderer_capabilities.json) in `v1.0`, `client_capabilities.json` in `v0.9.1`). On web clients, `processor.getRendererCapabilities({versions: ['1.0']})` builds this capabilities object from the catalogs registered on `MessageProcessor`.

#### Stateful sessions via MCP initialization

Because MCP sessions are stateful by default, declare A2UI capabilities once in `params.capabilities.a2ui` during the `initialize` handshake and store them on the server for the session lifetime:

#### v1.0

```json
{
  "jsonrpc": "2.0",
  "method": "initialize",
  "id": "init-123",
  "params": {
    "protocolVersion": "2025-11-25",
    "clientInfo": {
      "name": "a2ui-enabled-client",
      "version": "1.0.0"
    },
    "capabilities": {
      "a2ui": {
        "rendererCapabilities": {
          "1.0": {
            "supportedCatalogIds": [
              "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json",
              "https://a2ui.org/specification/v1_0/catalogs/mcp/catalog.json"
            ]
          }
        }
      }
    }
  }
}
```

#### v0.9.1

[`client_capabilities.json`](https://a2ui.org/specification/v0.9.1/schemas/#client_capabilities.json) requires the `"v0.9.1"` entry. The `"v0.9"` entry is optional, and repeats the same capabilities for MCP servers that read only `"v0.9"`.

```json
{
  "jsonrpc": "2.0",
  "method": "initialize",
  "id": "init-123",
  "params": {
    "protocolVersion": "2025-11-25",
    "clientInfo": {
      "name": "a2ui-enabled-client",
      "version": "1.0.0"
    },
    "capabilities": {
      "a2ui": {
        "clientCapabilities": {
          "v0.9.1": {
            "supportedCatalogIds": [
              "https://a2ui.org/specification/v0_9/catalogs/basic/catalog.json"
            ]
          },
          "v0.9": {
            "supportedCatalogIds": [
              "https://a2ui.org/specification/v0_9/catalogs/basic/catalog.json"
            ]
          }
        }
      }
    }
  }
}
```

#### Stateless servers via per-call metadata

When an HTTP MCP server handles each request without session state, pass the same capabilities object in `params._meta.a2ui` on individual `tools/call` requests:

#### v1.0

```json
{
  "jsonrpc": "2.0",
  "method": "tools/call",
  "id": "call-123",
  "params": {
    "name": "generate_report",
    "arguments": {"date": "2026-03-01"},
    "_meta": {
      "a2ui": {
        "rendererCapabilities": {
          "1.0": {
            "supportedCatalogIds": [
              "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json"
            ]
          }
        }
      }
    }
  }
}
```

#### v0.9.1

As in the `initialize` request, the optional `"v0.9"` entry repeats the required `"v0.9.1"` entry for MCP servers that read only `"v0.9"`.

```json
{
  "jsonrpc": "2.0",
  "method": "tools/call",
  "id": "call-123",
  "params": {
    "name": "generate_report",
    "arguments": {"date": "2026-03-01"},
    "_meta": {
      "a2ui": {
        "clientCapabilities": {
          "v0.9.1": {
            "supportedCatalogIds": [
              "https://a2ui.org/specification/v0_9/catalogs/basic/catalog.json"
            ]
          },
          "v0.9": {
            "supportedCatalogIds": [
              "https://a2ui.org/specification/v0_9/catalogs/basic/catalog.json"
            ]
          }
        }
      }
    }
  }
}
```

### Forward user actions and client errors as MCP tools

When a component uses `functionCall` with `callMcpTool` (as in Step 3), the client calls the target MCP tool directly. Alternatively, components can emit an A2UI [`action`](https://a2ui.org/specification/v1.0/schemas/#renderer_to_agent.json/properties/action) event (see [Actions and Functions](https://a2ui.org/concepts/actions-and-functions/)), and the host application can forward both user actions and renderer [`error`](https://a2ui.org/specification/v1.0/schemas/#renderer_to_agent.json/properties/error) events to dedicated MCP tools on the server.

#### Forward `action.event` payloads to `a2ui_action`

Declare an `action.event` on a `Button` with data-bound `context` entries:

#### v1.0

```json
{
  "id": "confirm_button",
  "component": "Button",
  "child": "confirm_button_text",
  "action": {
    "event": {
      "name": "confirm_booking",
      "context": {
        "start": {"@path": "/dates/start"},
        "end": {"@path": "/dates/end"}
      }
    }
  }
}
```

#### v0.9.1

```json
{
  "id": "confirm-button",
  "component": "Button",
  "child": "confirm-button-text",
  "action": {
    "event": {
      "name": "confirm_booking",
      "context": {
        "start": {"path": "/dates/start"},
        "end": {"path": "/dates/end"}
      }
    }
  }
}
```

When clicked, the renderer resolves `/dates/start` and `/dates/end` against the surface `DataModel` and emits an action containing all five required fields (`name`, `surfaceId`, `sourceComponentId`, `timestamp`, and `context`). Your MCP client forwards those fields as arguments to an `a2ui_action` tool:

```json
{
  "jsonrpc": "2.0",
  "method": "tools/call",
  "id": "call-456",
  "params": {
    "name": "a2ui_action",
    "arguments": {
      "name": "confirm_booking",
      "surfaceId": "booking-surface",
      "sourceComponentId": "confirm_button",
      "timestamp": "2026-03-20T12:00:00Z",
      "context": {
        "start": "2026-03-20",
        "end": "2026-03-25"
      }
    }
  }
}
```

Declare all five required parameters (plus optional `userMessage` and `metadata`) in the server's `a2ui_action` tool schema so schema-validating MCP SDKs do not strip fields, and mark `visibility: ['app']` so hosts keep it hidden from language models:

#### TypeScript

```typescript
import {z} from 'zod';

server.registerTool(
  'a2ui_action',
  {
    title: 'A2UI Action',
    description: 'Handles user actions emitted by A2UI surfaces.',
    inputSchema: {
      name: z.string(),
      surfaceId: z.string(),
      sourceComponentId: z.string(),
      timestamp: z.string(),
      context: z.record(z.string(), z.unknown()),
      userMessage: z.string().optional(),
      metadata: z.record(z.string(), z.unknown()).optional(),
    },
    _meta: {
      'org.a2ui/ui': {visibility: ['app']},
      ui: {visibility: ['app']},
    },
  },
  async ({name, surfaceId, context}) => {
    if (name === 'confirm_booking') {
      return {
        content: [
          {
            type: 'text',
            text: `Booking confirmed on ${surfaceId}: ${String(context.start)} to ${String(context.end)}`,
          },
        ],
      };
    }
    throw new Error(`Unknown action: ${name}`);
  },
);
```

#### Python

```python
# In @app.list_tools(), declare the tool with every action field and keep it
# hidden from language models:
types.Tool(
    name="a2ui_action",
    title="A2UI Action",
    description="Handles user actions emitted by A2UI surfaces.",
    inputSchema={
        "type": "object",
        "properties": {
            "name": {"type": "string"},
            "surfaceId": {"type": "string"},
            "sourceComponentId": {"type": "string"},
            "timestamp": {"type": "string"},
            "context": {"type": "object"},
            "userMessage": {"type": "string"},
            "metadata": {"type": "object"},
        },
        "required": [
            "name",
            "surfaceId",
            "sourceComponentId",
            "timestamp",
            "context",
        ],
    },
    _meta={
        "org.a2ui/ui": {"visibility": ["app"]},
        "ui": {"visibility": ["app"]},
    },
)

# Then handle it in @app.call_tool():
if name == "a2ui_action":
    action_name = arguments["name"]
    surface_id = arguments["surfaceId"]
    context = arguments["context"]
    if action_name == "confirm_booking":
        return types.CallToolResult(
            content=[
                types.TextContent(
                    type="text",
                    text=(
                        f"Booking confirmed on {surface_id}:"
                        f" {context['start']} to {context['end']}"
                    ),
                )
            ]
        )
    raise ValueError(f"Unknown action: {action_name}")
```

#### Forward validation and runtime errors to `a2ui_error`

Pass an `errorHandler` in `MessageProcessorOptions` (or call `processor.processMessagesWithErrors`) for inbound validation failures and subscribe to `surface.onError` for runtime expression failures, forwarding the error fields to an `a2ui_error` tool so the server can log the failure or return a corrected payload:

```json
{
  "jsonrpc": "2.0",
  "method": "tools/call",
  "id": "call-789",
  "params": {
    "name": "a2ui_error",
    "arguments": {
      "code": "VALIDATION_FAILED",
      "surfaceId": "booking-surface",
      "path": "/components/0/text",
      "message": "Expected string or DynamicString for Text.text."
    }
  }
}
```

---

## Next steps

1. Configure `@a2ui/catalog-mcp`, `callMcpTool`, and client-side data functions (`transformData`, `split`, `regexCapture`) in [Call MCP Tools from A2UI](https://a2ui.org/guides/mcp-catalog/).
2. Embed sandboxed HTML MCP Apps (`ui://`) inside A2UI surfaces in [Embed MCP Apps in A2UI Surfaces](https://a2ui.org/guides/mcp-apps-in-a2ui/).
3. Render A2UI surfaces inside a standalone MCP App iframe in [Render A2UI Inside an MCP App](https://a2ui.org/guides/a2ui-in-mcp-apps/).
4. Explore runnable MCP samples in [A2UI Labs](https://github.com/a2ui-project/labs/tree/main/samples).

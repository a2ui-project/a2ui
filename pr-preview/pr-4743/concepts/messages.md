# Messages

> Asynchronous bidirectional JSON message types and transport metadata in A2UI.

Canonical URL: https://a2ui.org/concepts/messages/

A2UI agents and client renderers communicate by exchanging asynchronous JSON messages in both directions to manage UI surfaces and handle user interactions. These message types can be sent over a variety of transports, including [Agent-to-Agent (A2A)](https://a2a-protocol.org) and [Model Context Protocol (MCP)](https://modelcontextprotocol.io).

Alongside explicit A2UI messages, implementations can use [metadata](#metadata) to include renderer context in requests sent for other purposes. For example, when a user sends a text prompt, the renderer can attach its supported catalogs or synchronized surface state to the outgoing request.

---

## Agent-to-renderer messages

Agent-to-renderer messages construct surfaces, update component hierarchies and reactive data models, clean up surfaces, invoke client-side functions, and return results for agent-side function calls. Each wire message in either direction is a JSON object with a `"version"` field (`"1.0"` in v1.0, or `"v0.9"` / `"v0.9.1"` in v0.9.1) and a single message key.

<SchemaChips
  items={[
    {
      version: 'v1.0',
      label: 'agent_to_renderer.json',
      href: '/specification/v1.0/schemas/#agent_to_renderer.json',
      title: 'v1.0 Agent-to-Renderer Message Schema',
    },
    {
      version: 'v0.9.1',
      label: 'server_to_client.json',
      href: '/specification/v0.9.1/schemas/#server_to_client.json',
      title: 'v0.9.1 Server-to-Client Message Schema',
    },
  ]}
/>

### createSurface

<SchemaChips
  items={[
    {
      version: 'v1.0',
      label: 'agent_to_renderer.json#CreateSurfaceMessage',
      href: '/specification/v1.0/schemas/#agent_to_renderer.json/$defs/CreateSurfaceMessage',
    },
    {
      version: 'v0.9.1',
      label: 'server_to_client.json#CreateSurfaceMessage',
      href: '/specification/v0.9.1/schemas/#server_to_client.json/$defs/CreateSurfaceMessage',
    },
  ]}
/>

The `createSurface` message allocates a new UI surface identified by `surfaceId`. The `surfaceId` must be globally unique within the rendering context (the `MessageProcessor` instance on the renderer), which is typically a conversation. Creating a surface implicitly instantiates the reserved [`Surface`](/specification/v1.0/schemas/#common_types.json/$defs/Surface) container component with `child: "root"`. In v1.0, `createSurface` can also include optional surface-level custom extensions under `metadata.extensions` ([`Extensions`](/specification/v1.0/schemas/#common_types.json/$defs/Extensions)).

#### Properties

| Property        | Type    | Required                      | Description                                                                                                                                                                                                  |
| :-------------- | :------ | :---------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `surfaceId`     | string  | Yes                           | Unique identifier for the surface.                                                                                                                                                                           |
| `catalogId`     | string  | Optional (v1.0), Yes (v0.9.1) | Default catalog identifier for this surface (for example, `travel:flights`). In v1.0, individual components (`@catalogId`) and function calls (`catalogId`) can specify their own catalog when omitted here. |
| `sendDataModel` | boolean | Optional                      | When `true`, the renderer attaches the full surface data model in transport metadata (`a2uiRendererDataModel` in v1.0 / `a2uiClientDataModel` in v0.9.1) on every message to the creating agent.             |
| `components`    | array   | Optional (v1.0)               | Initial flat list of component definitions, allowing single-message surface creation.                                                                                                                        |
| `dataModel`     | object  | Optional (v1.0)               | Initial root data model JSON object for the surface.                                                                                                                                                         |
| `metadata`      | object  | Optional (v1.0)               | Surface-level extensions container with optional `extensions` ([`Extensions`](/specification/v1.0/schemas/#common_types.json/$defs/Extensions)).                                                        |

> **Note**
  In v1.0, `catalogId` is optional, `components` and `dataModel` can be passed inline to initialize
  a surface in a single message, and the v0.9.1 `theme` property is removed in favor of host
  application styling.

#### Example

Creating a `"flight_search"` surface:

#### v1.0

```json
{
  "version": "1.0",
  "createSurface": {
    "surfaceId": "flight_search",
    "catalogId": "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json",
    "sendDataModel": false,
    "components": [
      {
        "id": "root",
        "component": "Column",
        "children": ["title", "flight_card"]
      },
      {
        "id": "title",
        "component": "Text",
        "text": "Available Flights"
      },
      {
        "id": "flight_card",
        "component": "Card",
        "child": "flight_info"
      },
      {
        "id": "flight_info",
        "component": "Text",
        "text": {"@path": "/flights/0/summary"}
      }
    ],
    "dataModel": {
      "flights": [
        {"summary": "LH458 · BER -> SFO · $680", "price": 680}
      ]
    }
  }
}
```

#### v0.9.1

```json
{
  "version": "v0.9",
  "createSurface": {
    "surfaceId": "flight_search",
    "catalogId": "https://a2ui.org/specification/v0_9/catalogs/basic/catalog.json",
    "sendDataModel": false
  }
}
```

---

### updateComponents

<SchemaChips
  items={[
    {
      version: 'v1.0',
      label: 'agent_to_renderer.json#UpdateComponentsMessage',
      href: '/specification/v1.0/schemas/#agent_to_renderer.json/$defs/UpdateComponentsMessage',
    },
    {
      version: 'v0.9.1',
      label: 'server_to_client.json#UpdateComponentsMessage',
      href: '/specification/v0.9.1/schemas/#server_to_client.json/$defs/UpdateComponentsMessage',
    },
  ]}
/>

The `updateComponents` message adds or replaces component definitions in an existing surface. Relationships between components are expressed by ID references in a flat adjacency list rather than nested JSON trees, and one component in the surface must have `id: "root"`. In v1.0, individual component definitions in `components` can also carry optional component-level extensions via `@metadata.extensions` ([`ComponentCommon`](/specification/v1.0/schemas/#common_types.json/$defs/ComponentCommon)).

#### Properties

| Property     | Type   | Required | Description                                                                                                                   |
| :----------- | :----- | :------- | :---------------------------------------------------------------------------------------------------------------------------- |
| `surfaceId`  | string | Yes      | Identifier of the surface to update.                                                                                          |
| `components` | array  | Yes      | Non-empty flat array of component objects. Components whose `id` already exists in the surface replace the stored definition. |

#### Example

Populating a surface with a `Column`, header `Text`, and interactive `Button`:

#### v1.0

```json
{
  "version": "1.0",
  "updateComponents": {
    "surfaceId": "flight_search",
    "components": [
      {
        "id": "root",
        "component": "Column",
        "children": ["header", "btn_select_lh458"]
      },
      {
        "id": "header",
        "component": "Text",
        "text": "Outbound Flights"
      },
      {
        "id": "btn_select_label",
        "component": "Text",
        "text": "Select LH458 ($680)"
      },
      {
        "id": "btn_select_lh458",
        "component": "Button",
        "child": "btn_select_label",
        "variant": "primary",
        "action": {
          "event": {
            "name": "select_flight",
            "userMessage": "Selected flight LH458",
            "context": {
              "flightId": "LH458",
              "price": {"@path": "/flights/0/price"}
            }
          }
        }
      }
    ]
  }
}
```

#### v0.9.1

```json
{
  "version": "v0.9",
  "updateComponents": {
    "surfaceId": "flight_search",
    "components": [
      {
        "id": "root",
        "component": "Column",
        "children": ["header", "btn_select_lh458"]
      },
      {
        "id": "header",
        "component": "Text",
        "text": "Outbound Flights"
      },
      {
        "id": "btn_select_label",
        "component": "Text",
        "text": "Select LH458 ($680)"
      },
      {
        "id": "btn_select_lh458",
        "component": "Button",
        "child": "btn_select_label",
        "variant": "primary",
        "action": {
          "event": {
            "name": "select_flight",
            "context": {
              "flightId": "LH458",
              "price": {"path": "/flights/0/price"}
            }
          }
        }
      }
    ]
  }
}
```

---

### updateDataModel

<SchemaChips
  items={[
    {
      version: 'v1.0',
      label: 'agent_to_renderer.json#UpdateDataModelMessage',
      href: '/specification/v1.0/schemas/#agent_to_renderer.json/$defs/UpdateDataModelMessage',
    },
    {
      version: 'v0.9.1',
      label: 'server_to_client.json#UpdateDataModelMessage',
      href: '/specification/v0.9.1/schemas/#server_to_client.json/$defs/UpdateDataModelMessage',
    },
  ]}
/>

The `updateDataModel` message updates the surface data model at a targeted location using an [RFC 6901 JSON Pointer](https://datatracker.ietf.org/doc/html/rfc6901), allowing the agent to refresh bound values without resending component definitions.

#### Properties

| Property    | Type   | Required                      | Description                                                                                                                                                             |
| :---------- | :----- | :---------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `surfaceId` | string | Yes                           | Identifier of the target surface.                                                                                                                                       |
| `path`      | string | Optional                      | RFC 6901 JSON Pointer indicating where to apply the update (for example, `"/selectedFlight"`). When omitted or set to `"/"`, the update replaces the entire data model. |
| `value`     | any    | Yes (v1.0), Optional (v0.9.1) | Value to store at `path`.                                                                                                                                               |

> **Note**
  In **v1.0**, `value` is required; set `"value": null` to delete the key at `path`. In **v0.9.1**,
  `value` is optional, and omitting `value` removes the key at `path`.

#### Examples

#### v1.0

Updating `/selectedFlight`:

```json
{
  "version": "1.0",
  "updateDataModel": {
    "surfaceId": "flight_search",
    "path": "/selectedFlight",
    "value": {
      "flightId": "LH458",
      "status": "confirmed",
      "passengers": 2
    }
  }
}
```

Deleting `/selectedFlight` in v1.0 by setting `"value": null`:

```json
{
  "version": "1.0",
  "updateDataModel": {
    "surfaceId": "flight_search",
    "path": "/selectedFlight",
    "value": null
  }
}
```

#### v0.9.1

Updating `/selectedFlight`:

```json
{
  "version": "v0.9",
  "updateDataModel": {
    "surfaceId": "flight_search",
    "path": "/selectedFlight",
    "value": {
      "flightId": "LH458",
      "status": "confirmed",
      "passengers": 2
    }
  }
}
```

Deleting `/selectedFlight` in v0.9.1 by omitting `value`:

```json
{
  "version": "v0.9",
  "updateDataModel": {
    "surfaceId": "flight_search",
    "path": "/selectedFlight"
  }
}
```

---

### deleteSurface

<SchemaChips
  items={[
    {
      version: 'v1.0',
      label: 'agent_to_renderer.json#DeleteSurfaceMessage',
      href: '/specification/v1.0/schemas/#agent_to_renderer.json/$defs/DeleteSurfaceMessage',
    },
    {
      version: 'v0.9.1',
      label: 'server_to_client.json#DeleteSurfaceMessage',
      href: '/specification/v0.9.1/schemas/#server_to_client.json/$defs/DeleteSurfaceMessage',
    },
  ]}
/>

The `deleteSurface` message instructs the renderer to unmount the surface identified by `surfaceId` and release its component tree and data model state.

#### Properties

| Property    | Type   | Required | Description                        |
| :---------- | :----- | :------- | :--------------------------------- |
| `surfaceId` | string | Yes      | Identifier of the surface to drop. |

#### Example

Deleting the `"flight_search"` surface:

#### v1.0

```json
{
  "version": "1.0",
  "deleteSurface": {
    "surfaceId": "flight_search"
  }
}
```

#### v0.9.1

```json
{
  "version": "v0.9",
  "deleteSurface": {
    "surfaceId": "flight_search"
  }
}
```

---

### callRendererFunction (v1.0 only)

<SchemaChips
  items={[
    {
      version: 'v1.0',
      label: 'agent_to_renderer.json#CallRendererFunctionMessage',
      href: '/specification/v1.0/schemas/#agent_to_renderer.json/$defs/CallRendererFunctionMessage',
    },
  ]}
/>

The `callRendererFunction` message is an agent-initiated remote procedure call (RPC) that directs the renderer to execute a catalog function registered on the client (for example, reading device timezone or screen dimensions). Only catalog functions declaring `allowedCallers` as `"agentOnly"` or `"rendererOrAgent"` may be called by the agent.

> **Note**
  `callRendererFunction` is introduced in protocol v1.0. In v0.9.1, `server_to_client.json` does not
  define an agent-to-renderer function invocation message.

#### Properties

| Property         | Type   | Required | Description                                                                                                                                                       |
| :--------------- | :----- | :------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `functionCallId` | string | Yes      | Unique correlation identifier for this call, copied verbatim into [`rendererFunctionResponse`](#rendererfunctionresponse-v10-only).                               |
| `callFunction`   | object | Yes      | [`FunctionCall`](/specification/v1.0/schemas/#common_types.json/$defs/FunctionCall) object with required `@call`, required `catalogId`, and optional `args`. |
| `surfaceId`      | string | Optional | Surface ID whose data model provides the evaluation context. When omitted, the function executes in an isolated root context with `{}`.                           |

#### Example

Calling a client-side `getDeviceTimezone` function on the renderer:

```json
{
  "version": "1.0",
  "callRendererFunction": {
    "surfaceId": "flight_search",
    "functionCallId": "call_tz_101",
    "callFunction": {
      "@call": "getDeviceTimezone",
      "catalogId": "device:sensors",
      "args": {}
    }
  }
}
```

---

### agentFunctionResponse (v1.0 only)

<SchemaChips
  items={[
    {
      version: 'v1.0',
      label: 'agent_to_renderer.json#AgentFunctionResponseMessage',
      href: '/specification/v1.0/schemas/#agent_to_renderer.json/$defs/AgentFunctionResponseMessage',
    },
  ]}
/>

The `agentFunctionResponse` message returns the execution result or structured error for a preceding [`callAgentFunction`](#callagentfunction-v10-only) message sent by the renderer.

#### Properties

| Property         | Type   | Required    | Description                                                                                                                        |
| :--------------- | :----- | :---------- | :--------------------------------------------------------------------------------------------------------------------------------- |
| `functionCallId` | string | Yes         | Correlation identifier matching the initiating `callAgentFunction` message.                                                        |
| `value`          | any    | Conditional | Return value produced on success. Exactly one of `value` or `error` must be present.                                               |
| `error`          | object | Conditional | Error object with required `code` (`string`) and `message` (`string`) fields if execution failed. Mutually exclusive with `value`. |

#### Example

Returning baggage allowance data for an agent function call:

```json
{
  "version": "1.0",
  "agentFunctionResponse": {
    "functionCallId": "call_baggage_202",
    "value": {
      "allowedBags": 2,
      "maxWeightKg": 23,
      "feePerExtraBag": 75
    }
  }
}
```

---

## Renderer-to-agent messages

Renderer-to-agent messages report user interactions, invoke remote functions on the agent, and return results from agent-initiated client function calls.

<SchemaChips
  items={[
    {
      version: 'v1.0',
      label: 'renderer_to_agent.json',
      href: '/specification/v1.0/schemas/#renderer_to_agent.json',
      title: 'v1.0 Renderer-to-Agent Event Schema',
    },
    {
      version: 'v0.9.1',
      label: 'client_to_server.json',
      href: '/specification/v0.9.1/schemas/#client_to_server.json',
      title: 'v0.9.1 Client-to-Server Event Schema',
    },
  ]}
/>

### action

<SchemaChips
  items={[
    {
      version: 'v1.0',
      label: 'renderer_to_agent.json#action',
      href: '/specification/v1.0/schemas/#renderer_to_agent.json/properties/action',
    },
    {
      version: 'v0.9.1',
      label: 'client_to_server.json#action',
      href: '/specification/v0.9.1/schemas/#client_to_server.json/properties/action',
    },
  ]}
/>

The `action` message notifies the agent that the user triggered an event action on an interactive component (such as clicking a `Button` configured with `action.event`). Before dispatching the message, the renderer resolves any data bindings inside `action.event.context` and `action.event.userMessage` against the local data model. In v1.0, `action` can also include optional renderer-side custom extensions under `metadata.extensions` ([`Extensions`](/specification/v1.0/schemas/#common_types.json/$defs/Extensions)).

#### Properties

| Property            | Type   | Required        | Description                                                                                                                                          |
| :------------------ | :----- | :-------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`              | string | Yes             | Event name declared on the component's `action.event.name`.                                                                                          |
| `surfaceId`         | string | Yes             | Surface ID where the interaction originated.                                                                                                         |
| `sourceComponentId` | string | Yes             | Component `id` that triggered the action.                                                                                                            |
| `timestamp`         | string | Yes             | ISO 8601 date-time string indicating when the event occurred.                                                                                        |
| `context`           | object | Yes             | Resolved key-value dictionary from `action.event.context` with all data bindings evaluated to current values.                                        |
| `userMessage`       | string | Optional (v1.0) | Human-readable string resolved from `action.event.userMessage`, suitable for adding to LLM conversation history.                                     |
| `metadata`          | object | Optional (v1.0) | Action-level extensions container with optional `extensions` ([`Extensions`](/specification/v1.0/schemas/#common_types.json/$defs/Extensions)). |

#### Example

Reporting a `"select_flight"` button action with resolved context:

#### v1.0

```json
{
  "version": "1.0",
  "action": {
    "name": "select_flight",
    "surfaceId": "flight_search",
    "sourceComponentId": "btn_select_lh458",
    "timestamp": "2026-11-02T10:15:30.000Z",
    "userMessage": "Selected flight LH458",
    "context": {
      "flightId": "LH458",
      "price": 680
    }
  }
}
```

#### v0.9.1

```json
{
  "version": "v0.9",
  "action": {
    "name": "select_flight",
    "surfaceId": "flight_search",
    "sourceComponentId": "btn_select_lh458",
    "timestamp": "2026-11-02T10:15:30.000Z",
    "context": {
      "flightId": "LH458",
      "price": 680
    }
  }
}
```

---

### callAgentFunction (v1.0 only)

<SchemaChips
  items={[
    {
      version: 'v1.0',
      label: 'renderer_to_agent.json#callAgentFunction',
      href: '/specification/v1.0/schemas/#renderer_to_agent.json/properties/callAgentFunction',
    },
  ]}
/>

The `callAgentFunction` message is a renderer-initiated RPC requesting that the agent execute a function remotely (for example, checking live baggage rules or verifying a backend identifier).

#### Properties

| Property         | Type   | Required | Description                                                                                                                                                       |
| :--------------- | :----- | :------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `surfaceId`      | string | Yes      | Surface ID where the call originated.                                                                                                                             |
| `functionCallId` | string | Yes      | Unique correlation identifier for this call, copied verbatim into [`agentFunctionResponse`](#agentfunctionresponse-v10-only).                                     |
| `callFunction`   | object | Yes      | [`FunctionCall`](/specification/v1.0/schemas/#common_types.json/$defs/FunctionCall) object with required `@call`, optional `catalogId`, and optional `args`. |

#### Example

Invoking `getBaggageAllowance` on the agent from the renderer:

```json
{
  "version": "1.0",
  "callAgentFunction": {
    "surfaceId": "flight_search",
    "functionCallId": "call_baggage_202",
    "callFunction": {
      "@call": "getBaggageAllowance",
      "catalogId": "travel:flights",
      "args": {
        "flightId": "LH458",
        "cabin": "economy"
      }
    }
  }
}
```

---

### rendererFunctionResponse (v1.0 only)

<SchemaChips
  items={[
    {
      version: 'v1.0',
      label: 'renderer_to_agent.json#rendererFunctionResponse',
      href: '/specification/v1.0/schemas/#renderer_to_agent.json/properties/rendererFunctionResponse',
    },
  ]}
/>

The `rendererFunctionResponse` message delivers the renderer's return value or structured execution error for a preceding [`callRendererFunction`](#callrendererfunction-v10-only) message.

#### Properties

| Property         | Type   | Required    | Description                                                                                                                        |
| :--------------- | :----- | :---------- | :--------------------------------------------------------------------------------------------------------------------------------- |
| `functionCallId` | string | Yes         | Correlation identifier matching the initiating `callRendererFunction` message.                                                     |
| `value`          | any    | Conditional | Return value produced on success. Exactly one of `value` or `error` must be present.                                               |
| `error`          | object | Conditional | Error object with required `code` (`string`) and `message` (`string`) fields if execution failed. Mutually exclusive with `value`. |

#### Example

Returning the device timezone for a preceding `callRendererFunction` call:

```json
{
  "version": "1.0",
  "rendererFunctionResponse": {
    "functionCallId": "call_tz_101",
    "value": {
      "timeZone": "Europe/Berlin",
      "utcOffsetMinutes": 60
    }
  }
}
```

---

### Metadata

<SchemaChips
  items={[
    {
      version: 'v1.0',
      label: 'renderer_capabilities.json',
      href: '/specification/v1.0/schemas/#renderer_capabilities.json',
    },
    {
      version: 'v0.9.1',
      label: 'client_capabilities.json',
      href: '/specification/v0.9.1/schemas/#client_capabilities.json',
    },
    {
      version: 'v1.0',
      label: 'renderer_data_model.json',
      href: '/specification/v1.0/schemas/#renderer_data_model.json',
    },
    {
      version: 'v0.9.1',
      label: 'client_data_model.json',
      href: '/specification/v0.9.1/schemas/#client_data_model.json',
    },
  ]}
/>

Transport metadata lets the renderer attach A2UI context to outgoing requests sent for other purposes (such as user text prompts in A2A or request metadata in MCP), flowing from the renderer to the agent.

| Metadata key (v1.0)        | Metadata key (v0.9.1)    | Purpose                                                                                       |
| :------------------------- | :----------------------- | :-------------------------------------------------------------------------------------------- |
| `a2uiRendererCapabilities` | `a2uiClientCapabilities` | Advertises supported protocol versions, `supportedCatalogIds`, and optional `inlineCatalogs`. |
| `a2uiRendererDataModel`    | `a2uiClientDataModel`    | Sends full local data models for active surfaces created with `sendDataModel: true`.          |

Renderer capabilities (`a2uiRendererCapabilities` in v1.0 / `a2uiClientCapabilities` in v0.9.1) are an optional mechanism that loosely coupled systems can use to negotiate which protocol versions and catalogs can be used when they are not known in advance. Systems where the agent and client are owned by the same party may not need capability negotiation if the protocol version and catalogs are agreed in advance. Agents can also advertise their static catalog support ahead of time via [`agent_capabilities.json`](/specification/v1.0/schemas/#agent_capabilities.json) (v1.0) or [`server_capabilities.json`](/specification/v0.9.1/schemas/#server_capabilities.json) (v0.9.1), such as in an A2A Agent Card.

When any active surface was created with `sendDataModel: true`, the renderer attaches `a2uiRendererDataModel` (or `a2uiClientDataModel` in v0.9.1) on outgoing messages to that agent so local input state stays synchronized without embedding full data models inside `action` payloads.

#### Example

Attaching capabilities and synchronized surface state to an outgoing transport request:

#### v1.0

```json
{
  "metadata": {
    "a2uiRendererCapabilities": {
      "1.0": {
        "supportedCatalogIds": [
          "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json",
          "travel:flights"
        ]
      }
    },
    "a2uiRendererDataModel": {
      "version": "1.0",
      "surfaces": {
        "flight_search": {
          "selectedFlight": "LH458",
          "passengers": 2
        }
      }
    }
  }
}
```

#### v0.9.1

[`client_capabilities.json`](/specification/v0.9.1/schemas/#client_capabilities.json) requires the `"v0.9.1"` entry. The `"v0.9"` entry is optional, and repeats the same capabilities for agents that read only `"v0.9"`.

```json
{
  "metadata": {
    "a2uiClientCapabilities": {
      "v0.9.1": {
        "supportedCatalogIds": [
          "https://a2ui.org/specification/v0_9/catalogs/basic/catalog.json",
          "travel:flights"
        ]
      },
      "v0.9": {
        "supportedCatalogIds": [
          "https://a2ui.org/specification/v0_9/catalogs/basic/catalog.json",
          "travel:flights"
        ]
      }
    },
    "a2uiClientDataModel": {
      "version": "v0.9",
      "surfaces": {
        "flight_search": {
          "selectedFlight": "LH458",
          "passengers": 2
        }
      }
    }
  }
}
```

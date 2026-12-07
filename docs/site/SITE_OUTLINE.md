# A2UI Site Architecture & Content Outline (Meta-Document)

> **Internal Planning Blueprint — Not for Publication**  
> This document defines the architecture, page boundaries, URL routing contract, and source-of-truth pointers for implementing the `a2ui.org` developer site under `docs/site/`. It is written so multiple authoring subagents can implement pages in parallel with consistent structure, links, and zero overlapping content.

---

## Global Subagent Authoring & Routing Contract

Every agent authoring or editing pages under `docs/site/` must follow these global rules instead of repeating boilerplate per section:

1. **Mandatory Skills & Version Focus (`v1.0` Primary + `v0.9` / `v0.9.1` Parity)**:
    - Load and follow [`.agents/skills/public-documentation/SKILL.md`](../../.agents/skills/public-documentation/SKILL.md) for `v1.0` (primary) + `v0.9.1` (`syncKey="protocol-version"`) tabbing, concrete `v0.9` / `v0.9.1` samples alongside `v1.0` samples, multi-SDK tab ordering (`TypeScript` | `Python` | `Dart` | `Swift` | `Kotlin` with `syncKey="sdk-lang"`), multi-renderer tab ordering (`Flutter` | `Web` | `SwiftUI` | `Jetpack Compose`), single-source `--8<--` spec includes, and the hybrid diagram pattern (themed Mermaid for sequence/lifecycle flows; Astro/Tailwind components for structural/taxonomy visuals).
    - **Protocol Version Strings & Metadata Keys**: In `v1.0`, wire payloads use `"version": "1.0"` (no `"v"` prefix) and transport metadata keys `a2uiRendererCapabilities` (nested under `"1.0"`) and `a2uiRendererDataModel` (carrying `"version": "1.0"`). In `v0.9.1` (`specification/v0_9_1/`), wire payloads accept `"version": "v0.9"` or `"v0.9.1"` (standard examples and basic `catalogId` paths use `v0.9` / `v0_9`; each v0.9.1 schema declares its own `$id` under `https://a2ui.org/specification/v0_9_1/`, except `common_types.json`, which v0.9.1 shares unchanged with v0.9 and which keeps its `v0_9` `$id`), `a2uiClientCapabilities` is nested under `"v0.9.1"` (`v0.9.1` examples also include a `"v0.9"` entry beside `"v0.9.1"`, because `@a2ui/agent` and Dart `readRendererCapabilities` read only `"v0.9"`; `v0.9` uses `"v0.9"`), and `a2uiClientDataModel` carries `"version": "v0.9"` or `"v0.9.1"`.
    - Load and follow [`.agents/skills/natural-writing/SKILL.md`](../../.agents/skills/natural-writing/SKILL.md) for direct, neutral technical prose free of promotional buzzwords and AI-isms.
2. **Derive Code & Payloads from Live Sources of Truth**:
    - Never invent API signatures, package names, CLI commands, or JSON properties from memory, and match each language's actual casing/exports (e.g., camelCase in TypeScript/Dart/Swift/Kotlin vs. snake_case in Python). Inspect live schemas under [`specification/`](../../specification/) and [`catalogs/`](../../catalogs/), [`Package.swift`](../../Package.swift), SDK manifests and public exports under [`python/`](../../python/), [`typescript/`](../../typescript/), [`dart/`](../../dart/), and [`swift/`](../../swift/), the AndroidX repository (`https://android.googlesource.com/platform/frameworks/support` branch `androidx-main`, paths `a2ui` and `compose/material3/material3-a2ui`) for Kotlin and Jetpack Compose, runnable apps under [`samples/`](../../samples/), conformance suites under [`conformance/`](../../conformance/), and evaluation harnesses under [`eval/`](../../eval/).
3. **Shared Visual Components**:
    - Implement reusable Astro/Tailwind visual diagrams under `docs/site/src/components/docs/<ComponentName>.astro` and import them into `.mdx` pages. Respect Starlight light and dark theme variables (`--sl-color-*`).
4. **Canonical Topic Ownership (Anti-Overlap Rules)**:
    - Each core topic has a single canonical owner page. Other pages must summarize the concept in 1–2 sentences and link to the owner rather than repeating tables, benchmarks, or deep explanations:
        - **Wire message envelopes & v0.9.1 $\rightarrow$ v1.0 message renames**: Owned by [`Messages`](#messages) (`/concepts/messages/`).
        - **Official SDK inventories, Core SDK dependency, source links & registry links**: Owned by [`SDKs`](#sdks) (`/concepts/sdks/`).
        - **Inference format mechanics (Express, Direct JSON) & token/latency benchmark table**: Owned by [`Inference Formats`](#inference-formats) (`/concepts/inference-formats/`).
        - **Server-side `@macro` expansion & data baking**: Owned by [`Using Macros`](#macros) (`/guides/macros/`).
        - **Module blueprints & YAML conformance suites**: Owned by [`SDK Development`](#sdk-development) (`/guides/sdk-development/`).
        - **Agent SDK extension points and how to build an extension**: Owned by `How to Extend the A2UI Agent SDK` (`/guides/extending-the-agent-sdk/`).
        - **Inventory of published Agent SDK extensions and listing criteria**: Owned by `Agent SDK Extensions` (`/ecosystem/extensions/`).
        - **Decision-model strategies, `DecisionFormat` and decision latency figures**: Owned by `How to Use Decision Models with A2UI` (`/guides/decision-models/`).
5. **Specification JSON Schema Permalink Contract**:
    - Whenever any page links to a protocol or catalog JSON Schema definition, link to the human-browsable **JSON Schemas Explorer** route rather than raw `.json` files (where browsers ignore `#` fragments):
        - **Explorer Routes**: `/specification/v1.0/schemas/`, `/specification/v0.9.1/schemas/` (prefixed with `import.meta.env.BASE_URL` when constructing links in Astro components).
        - **Whole Schema File**: `/specification/<version>/schemas/#<schema-file>`
            - Examples: `/specification/v1.0/schemas/#agent_to_renderer.json`, `/specification/v0.9.1/schemas/#server_to_client.json`.
            - The reference Basic Catalog schema is presented at the end of the versioned Basic Catalog Guide: `/specification/<version>-basic-catalog-implementation-guide/#basic_catalog.json`.
            - The reference MCP Catalog schema is presented at the end of the MCP Catalog Guide: `/guides/mcp-catalog/#mcp_catalog.json`.
        - **Specific Definition / JSON Pointer**: `/specification/<version>/schemas/#<schema-file>/<json-pointer>`
            - Examples:
                - `/specification/v1.0/schemas/#agent_to_renderer.json/$defs/CreateSurfaceMessage`
                - `/specification/v0.9.1/schemas/#server_to_client.json/$defs/CreateSurfaceMessage`
                - `/specification/v1.0/schemas/#renderer_to_agent.json/properties/action` _(note: `renderer_to_agent.json` and `client_to_server.json` define messages under top-level `properties`, not `$defs`)_
                - `/specification/v1.0/schemas/#common_types.json/$defs/ChildList`
                - `/specification/v1.0-basic-catalog-implementation-guide/#basic_catalog.json/components/Button`
    - See [Section 4.2](#42-json-schemas-explorer--permalink-architecture) for how `<SchemaExplorer />` and `remark-a2ui-includes.mjs` implement and validate this contract.

### Canonical Site Route & Content File Map

All cross-page links must target these exact Starlight routes (with `docs/site/src/content/docs/` file paths matching the slugs below):

| Section           | Page Title                                     | Priority | Content File (`docs/site/src/...`)                                        | Canonical URL Route                                        |
| :---------------- | :--------------------------------------------- | :------- | :------------------------------------------------------------------------ | :--------------------------------------------------------- |
| **Landing**       | Landing Page                                   | **P1**   | `pages/index.astro`                                                       | `/`                                                        |
| **Getting Start** | Quick start                                    | **P1**   | `content/docs/quickstart.md`                                              | `/quickstart/`                                             |
| **Concepts**      | Overview: How A2UI Works                       | **P0**   | `content/docs/concepts/overview.mdx`                                      | `/concepts/overview/`                                      |
| **Concepts**      | Messages                                       | **P0**   | `content/docs/concepts/messages.mdx`                                      | `/concepts/messages/`                                      |
| **Concepts**      | Catalogs, Components and Functions             | **P0**   | `content/docs/concepts/catalogs.mdx`                                      | `/concepts/catalogs/`                                      |
| **Concepts**      | Data Model and Data Binding                    | **P0**   | `content/docs/concepts/data-binding.mdx`                                  | `/concepts/data-binding/`                                  |
| **Concepts**      | Actions and Functions                          | **P0**   | `content/docs/concepts/actions-and-functions.mdx`                         | `/concepts/actions-and-functions/`                         |
| **Concepts**      | Inference Formats                              | **P1**   | `content/docs/concepts/inference-formats.mdx`                             | `/concepts/inference-formats/`                             |
| **Concepts**      | SDKs                                           | **P1**   | `content/docs/concepts/sdks.mdx`                                          | `/concepts/sdks/`                                          |
| **Concepts**      | Security and Trust Boundaries                  | **P2**   | `content/docs/concepts/security.mdx`                                      | `/concepts/security/`                                      |
| **Concepts**      | Accessibility (A11y)                           | **P2**   | `content/docs/concepts/accessibility.mdx`                                 | `/concepts/accessibility/`                                 |
| **Concepts**      | Glossary                                       | **P2**   | `content/docs/concepts/glossary.mdx`                                      | `/concepts/glossary/`                                      |
| **Guides**        | How to Integrate A2UI into a Client            | **P1**   | `content/docs/guides/client-integration.mdx`                              | `/guides/client-integration/`                              |
| **Guides**        | How to Integrate A2UI into an Agent            | **P1**   | `content/docs/guides/agent-integration.mdx`                               | `/guides/agent-integration/`                               |
| **Guides**        | How to Define a Catalog                        | **P1**   | `content/docs/guides/defining-a-catalog.mdx`                              | `/guides/defining-a-catalog/`                              |
| **Guides**        | How to Restrict URLs                           | **P1**   | `content/docs/guides/url-security.mdx`                                    | `/guides/url-security/`                                    |
| **Guides**        | Using Macros                                   | **P2**   | `content/docs/guides/macros.mdx`                                          | `/guides/macros/`                                          |
| **Guides**        | Architecting an A2UI Integration               | **P2**   | `content/docs/guides/architecting-an-integration.mdx`                     | `/guides/architecting-an-integration/`                     |
| **Guides**        | How to Improve Latency                         | **P2**   | `content/docs/guides/improving-latency.mdx`                               | `/guides/improving-latency/`                               |
| **Guides**        | MCP Catalog                                    | **P1**   | `content/docs/guides/mcp-catalog.mdx`                                     | `/guides/mcp-catalog/`                                     |
| **Guides**        | A2UI over MCP                                  | **P1**   | `content/docs/guides/a2ui-over-mcp.md`                                    | `/guides/a2ui-over-mcp/`                                   |
| **Guides**        | MCP Apps in A2UI Surfaces                      | **P1**   | `content/docs/guides/mcp-apps-in-a2ui.mdx`                                | `/guides/mcp-apps-in-a2ui/`                                |
| **Guides**        | A2UI Dynamic Rendering within MCP Applications | **P1**   | `content/docs/guides/a2ui-in-mcp-apps.md`                                 | `/guides/a2ui-in-mcp-apps/`                                |
| **Guides**        | Authoring Universal Web Components             | **P1**   | `content/docs/guides/authoring-universal-components.md`                   | `/guides/authoring-universal-components/`                  |
| **Guides**        | SDK Development                                | **P2**   | `content/docs/guides/sdk-development.md`                                  | `/guides/sdk-development/`                                 |
| **Guides**        | How to Extend the A2UI Agent SDK               | **P1**   | `content/docs/guides/extending-the-agent-sdk.mdx`                         | `/guides/extending-the-agent-sdk/`                         |
| **Guides**        | How to Use Decision Models with A2UI           | **P2**   | `content/docs/guides/decision-models.mdx`                                 | `/guides/decision-models/`                                 |
| **Roadmap**       | Roadmap                                        | **P1**   | `content/docs/roadmap.mdx`                                                | `/roadmap/`                                                |
| **Ecosystem**     | Agent SDK Extensions                           | **P1**   | `content/docs/ecosystem/extensions.mdx`                                   | `/ecosystem/extensions/`                                   |
| **Ecosystem**     | Community Projects                             | **P1**   | `content/docs/ecosystem/renderers.mdx`                                    | `/ecosystem/renderers/`                                    |
| **Specification** | `<ver>` Protocol Specification                 | **P1**   | `content/docs/specification/<ver>-a2ui.md`                                | `/specification/<ver>-a2ui/`                               |
| **Specification** | `<ver>` Custom Functions Guide                 | **P1**   | `content/docs/specification/<ver>-custom-functions.md`                    | `/specification/<ver>-custom-functions/`                   |
| **Specification** | `<ver>` SDKs Specification                     | **P1**   | `content/docs/specification/<ver>-sdks.md`                                | `/specification/<ver>-sdks/`                               |
| **Specification** | `<ver>` JSON Schemas Explorer                  | **P1**   | `content/docs/specification/<ver>-schemas.mdx`                            | `/specification/<ver>/schemas/`                            |
| **Specification** | `<ver>` A2A Extension                          | **P1**   | `content/docs/specification/<ver>-a2ui-extension-specification.md`        | `/specification/<ver>-a2ui-extension-specification/`       |
| **Specification** | v1.0 MCP Extension                             | **P1**   | `content/docs/specification/v1.0-mcp-extension-specification.md`          | `/specification/v1.0-mcp-extension-specification/`         |
| **Specification** | `<ver>` Evolution Guide                        | **P1**   | `content/docs/specification/<ver>-evolution-guide.md`                     | `/specification/<ver>-evolution-guide/`                    |
| **Specification** | `<ver>` Basic Catalog Guide                    | **P1**   | `content/docs/specification/<ver>-basic-catalog-implementation-guide.mdx` | `/specification/<ver>-basic-catalog-implementation-guide/` |

_(Where `<ver>` is `v1.0` or `v0.9.1`.)_

- **Starlight `slug:` & Redirect Requirements**:
    - Every specification page whose filename contains dots or maps to a nested route (e.g. `v1.0-a2ui.md` $\rightarrow$ `slug: specification/v1.0-a2ui`, `v1.0-schemas.mdx` $\rightarrow$ `slug: specification/v1.0/schemas`) must declare an explicit `slug:` in YAML frontmatter, and [`remark-a2ui-includes.mjs`](src/plugins/remark-a2ui-includes.mjs) `mapSpecFilename` must be extended to cover `-custom-functions` and `-sdks`.
    - Configure `redirects` in [`astro.config.mjs`](astro.config.mjs) for renamed/consolidated legacy MkDocs routes (`/concepts/actions/` $\rightarrow$ `/concepts/actions-and-functions/`, `/concepts/transports/` $\rightarrow$ `/guides/architecting-an-integration/`, `/concepts/components/` $\rightarrow$ `/concepts/catalogs/`, `/concepts/data-flow/` $\rightarrow$ `/concepts/data-binding/`, `/guides/a2ui_over_mcp/` $\rightarrow$ `/guides/a2ui-over-mcp/`, `/guides/defining-your-own-catalog/` $\rightarrow$ `/guides/defining-a-catalog/`, `/guides/client-setup/` $\rightarrow$ `/guides/client-integration/`, `/guides/agent-development/` $\rightarrow$ `/guides/agent-integration/`) so external bookmarks and rewritten spec links continue to resolve.

---

## 1. Landing Page Outline (`src/pages/index.astro` — `/`) [P1]

### Part I: The Problem, The Spectrum & Real-World Adoption

1. **Hero: Give your agents UI on every surface**
    - Headline & value proposition: Chat is a great input, but walls of prose are a poor output. Give your agents stateful, interactive UI across mobile, desktop, and web.
    - Interactive visual aid (`HeroChatGeneration.astro`) showing an agent incrementally streaming declarative UI (A2UI Express) into a mobile chat thread over ~4.2 seconds, mounting a stateful native surface bound two-way to `dataModel`.
2. **The Generative UI Spectrum**
    - Interactive spectrum explorer showing how one A2UI environment spans:
        1. **Fully Controlled**: Deterministic server-driven UI & fixed schemas.
        2. **Controlled / Server Macros**: Predictable composite domain components chosen by the agent.
        3. **Declarative Generative UI**: Agent composes catalog primitives on demand for long-tail requests.
        4. **Open-Ended & MCP Apps**: Sandboxed `ui://` MCP App surfaces.
3. **Real Use Cases in Production**
    - **Logo Bar**: Alation, ByteDance (Lynx), Atlassian (Jira), Gemini Notebook, and Gemini Enterprise.
    - **Interactive Use-Case Tabs**: Switchable tabs with visual previews and architectural notes along the spectrum.

### Part II: Why A2UI? (Core Technical Differentiators)

4. **Express: Compact inference format (up to ~3x fewer output tokens and ~3x lower latency)**
    - Visual teaser contrasting compact Express DSL against wire JSON, linking to [Inference Formats](#inference-formats) (`/concepts/inference-formats/`).
5. **Macros: Give the model bigger words**
    - Teaser showing server-defined `@macro` calls expanding into standard wire primitives, linking to [Using Macros](#macros) (`/guides/macros/`).
6. **Multi-Platform Client Rendering**
    - Interactive 6-platform renderer switcher (Flutter, React, Angular, Lit Web Components, SwiftUI, Jetpack Compose), linking to [SDKs](#sdks) (`/concepts/sdks/#renderer-sdk`).

---

## 2. Docs Section Outline

<a id="quick-start"></a>

### Quick start (`/quickstart/`) [P1]

> **[TODO]**: Approach and structure to be decided later (e.g. interactive 5-minute sandbox, starter repository template, or CLI walkthrough).

### Concepts

<a id="overview-how-a2ui-works"></a>

#### Overview: How A2UI Works (`/concepts/overview/`) [P0]

- **Diagram Source of Truth**: Replicate **Slide 25** of the GenUI design presentation as a rich Astro/Tailwind component (`<ArchitecturePipelineOverview />`):
    - Demarcate **SERVER · YOUR AGENT** on the left and **CLIENT · YOUR APP** on the right.
    - **Boundary Rule**: The `A2UI AGENT SDK` container strictly encloses the **Skill generator** and **Compiler**. The `Agent` (e.g. Gemini Interactions API / LLM runtime) sits outside the SDK box as user application code that consumes domain skills + generated A2UI skills and feeds model output into the compiler.
    - Include cards for **Component schemas (your catalog)**, **Domain skills**, **A2UI Agent SDK**, **Agent**, **A2UI Protocol JSON** (`updateComponents`), and **Data sent separately** (`updateDataModel`), paired with the client phone mockup ("Berlin to San Francisco today, and two tickets back." and flight cards outlined with _"A2UI renderer draws this part"_).
- **Content Outline**:
    1. **Core Mental Model**: Introduce Component Schemas (`catalog.json`), the A2UI Agent SDK (linking to [SDKs](#sdks)), the Agent application runtime, decoupled layout (`updateComponents`) vs. state (`updateDataModel`) messages, and the Client App & Renderer SDK (linking to [SDKs](#sdks)).
    2. **End-to-End Architecture Walkthrough**: Place `<ArchitecturePipelineOverview />` near the top and walk through the 5 stages: (1) Catalog definition, (2) Skill generation, (3) Agent prompting & reasoning, (4) Parsing, compilation & validation, and (5) Incremental client rendering.
    3. **Capabilities & Catalog Negotiation**: Explain how the client advertises capabilities (`a2uiRendererCapabilities` in v1.0 / `a2uiClientCapabilities` in v0.9.1: `supportedCatalogIds`, `inlineCatalogs`) and how the agent selects the active catalog.

<a id="messages"></a>

#### Messages (`/concepts/messages/`) [P0]

- **Page-Specific Rules**:
    - Link every message to its canonical schema definition using the **JSON Schema Permalink Contract** (`/specification/v1.0/schemas/#...` and `/specification/v0.9.1/schemas/#...`).
    - Explicitly call out every message, wire `"version"` value (`"1.0"` vs. `"v0.9"` / `"v0.9.1"`), or envelope property renamed or restructured between `v0.9.1` and `v1.0`.
- **Content Outline**:
    1. **Protocol Architecture & Top-Level Envelope Rename**: Explain asynchronous bidirectional messaging over standard transports (AG-UI, A2A, MCP, plus custom SSE/WebSocket bindings), layout vs. state separation, and the v1.0 envelope rename from `server_to_client.json` / `client_to_server.json` (v0.9.1) to `agent_to_renderer.json` / `renderer_to_agent.json` (v1.0).
    2. **Agent-to-Renderer Messages** (derive details from [`specification/v1_0/json/agent_to_renderer.json`](../../specification/v1_0/json/agent_to_renderer.json) and [`specification/v0_9_1/json/server_to_client.json`](../../specification/v0_9_1/json/server_to_client.json)):
        - `createSurface`: Surface allocation, `sendDataModel` flag, and v0.9.1 $\rightarrow$ v1.0 changes (`theme` removed in v1.0, `catalogId` made optional, inline initial `components` and `dataModel` plus `metadata.extensions` added).
        - `updateComponents`: Flat component array updates and subtree replacement.
        - `updateDataModel`: JSON Pointer state updates; note the key-deletion version delta (`value: null` in v1.0 vs. omitting `value` in v0.9.1).
        - `deleteSurface`: Surface teardown and cleanup.
        - `callRendererFunction` (v1.0): Agent-initiated client RPC (new in v1.0—v0.9.1 `server_to_client.json` had no agent-to-renderer RPC, despite a stale note in `evolution_guide.md`; carries inner `callFunction` with required `catalogId` and pairs with `rendererFunctionResponse`).
        - `agentFunctionResponse` (v1.0): Agent response to `callAgentFunction` (new in v1.0).
    3. **Renderer-to-Agent Messages** (derive details from [`specification/v1_0/json/renderer_to_agent.json`](../../specification/v1_0/json/renderer_to_agent.json) and [`specification/v0_9_1/json/client_to_server.json`](../../specification/v0_9_1/json/client_to_server.json)):
        - `action`: User event dispatch with resolved `context` (note `userMessage` and `metadata.extensions` added in v1.0; when `createSurface` sets `sendDataModel: true`, the full surface data model travels alongside in transport metadata as `a2uiRendererDataModel` in v1.0 / `a2uiClientDataModel` in v0.9.1, not inside `action`).
        - `callAgentFunction` (v1.0): Client-initiated remote RPC (new in v1.0).
        - `rendererFunctionResponse` (v1.0): Client `value` / `error` response to `callRendererFunction` (new in v1.0).
        - `error` & Self-Correction Loop: Structured validation/runtime error codes (`UNALLOWED_PARENT`, `UNALLOWED_CHILD`, and `functionCallId` mutually exclusive with `surfaceId` are new in v1.0 alongside `VALIDATION_FAILED`) and how errors feed back into the LLM for automatic retry.
    4. **Flat Component Tree (Adjacency List) & ID Rules**: Explain why A2UI uses flat ID-referenced arrays instead of nested JSON trees, the single `id: "root"` rule, targeted node updates by ID, and normative v1.0 UAX #31 identifier requirements in `a2ui_protocol.md` (e.g. `btn_one` valid, `btn-1` invalid in v1.0 prose rules, though not regex-enforced in `common_types.json`).
    5. **End-to-End Flight Booking Sequence Diagram**: Include a themed Mermaid `sequenceDiagram` matching the Overview scenario: (1) user prompt $\rightarrow$ `createSurface`, (2) `updateComponents` + `updateDataModel`, (3) user clicks "Select" $\rightarrow$ `action` $\rightarrow$ `updateDataModel`, plus `opt`/`alt` blocks demonstrating `callAgentFunction`/`agentFunctionResponse`, `callRendererFunction`/`rendererFunctionResponse`, `error`, and `deleteSurface`.

<a id="catalogs-components-and-functions"></a>

#### Catalogs, Components and Functions (`/concepts/catalogs/`) [P0]

- **Content Outline**:
    1. **Catalog Anatomy Visual (`<CatalogAnatomy />`)**: Two-column Tailwind card showing a sample catalog URI (`components` chips with property/slot badges on the left; `functions` chips with caller badges on the right) plus a callout explaining `allowedCallers` (`rendererOnly` | `agentOnly` | `rendererOrAgent`) and `requiresUserActivation`.
    2. **Conceptual Foundations**: Define Catalogs (`catalogId` URI contract, `instructions`), Components (properties, `ChildList` slots, `checks`, `allowedParents` / `allowedChildren`), and Functions (local zero-latency renderer functions vs. remote `callAgentFunction` RPCs).
    3. **Using and Extending Catalogs Across SDKs**:
        - _Agent Side (`TypeScript` | `Python` | `Dart`)_: Show loading a `catalog.json` (`Catalog`, `CatalogConfig`), verified against `python/a2ui_agent/`, `typescript/agents/a2ui_agent/`, and `dart/a2ui_agent/`.
        - _Renderer Side (`Flutter` | `Web` | `SwiftUI` | `Jetpack Compose`)_: Show registering component adapters and local function implementations with `MessageProcessor`.
    4. **The Basic Catalog**: Explain [`catalogs/basic/v1/catalog.json`](../../catalogs/basic/v1/catalog.json) as an optional, styleable reference catalog that teams can use directly, replace with custom domain catalogs, reimplement with their own design system, or mix per component via `catalogId`.

<a id="data-model-and-data-binding"></a>

#### Data Model and Data Binding (`/concepts/data-binding/`) [P0]

- **Sources**: [`specification/v1_0/json/common_types.json`](../../specification/v1_0/json/common_types.json), [`specification/v0_9_1/json/common_types.json`](../../specification/v0_9_1/json/common_types.json), [`catalogs/basic/v1/examples/`](../../catalogs/basic/v1/examples/), and [`catalogs/basic/v0_9_1/examples/`](../../catalogs/basic/v0_9_1/examples/).
- **Content Outline**:
    1. **What is the Data Model?**: Per-surface reactive JSON state scoped to `surfaceId`, updated independently of the UI tree via `updateDataModel` JSON Pointers.
    2. **Populating the Data Model**: Contrast deterministic backend/tool data injection with LLM-generated initial `dataModel` or `updateDataModel` messages.
    3. **Visual Architecture (`<DataBindingAnatomy />`)**: Side-by-side card mapping a surface `dataModel` JSON object to bound widget properties via JSON Pointers.
    4. **Core Data Binding Patterns** (show synced `v1.0` `@path`/`@call` and `v0.9.1` `path`/`call` JSON tabs, linking to schema permalinks):
        1. _Two-Way Input Binding & Action Context_: Input widgets (`TextField`, `CheckBox`) mutating local `dataModel` paths and submit buttons resolving those paths in `action.event.context`.
        2. _Reactive Formatting & String Interpolation_: Binding properties to `@call` (e.g. `formatCurrency`) and `formatString` `${/path}` expressions.
        3. _Local Control-to-Control Binding_: Multiple widgets bound to the same path updating in lockstep locally with zero network round-trips.
        4. _Collection Scopes & Dynamic List Templates (`ChildList` & `@index`)_: Container templates (`{"path": "/items", "componentId": "itemCard"}`), scoped relative JSON Pointers (`{"@path": "title"}`), and `@index`. **Protocol Trap**: Note that `ChildList` in `common_types.json#/$defs/ChildList` uses `"path"` (not `"@path"`) in both v0.9.1 and v1.0.
    5. **Synchronizing State Back to the Agent**: Clarify that local two-way edits do not send per-keystroke messages; contrast explicit `action.event.context` resolution with full-surface transport metadata sync (`a2uiRendererDataModel` in v1.0 / `a2uiClientDataModel` in v0.9.1 when `createSurface` sets `sendDataModel: true`).

<a id="actions-and-functions"></a>

#### Actions and Functions (`/concepts/actions-and-functions/`) [P0]

- **Sources**: [`specification/v1_0/docs/a2ui_protocol.md`](../../specification/v1_0/docs/a2ui_protocol.md), [`specification/v1_0/docs/a2ui_custom_functions.md`](../../specification/v1_0/docs/a2ui_custom_functions.md), `common_types.json`, `agent_to_renderer.json`, and `renderer_to_agent.json`.
- **Content Outline**:
    1. **Disambiguating `Action`s, Events, and Functions**:
        - Define a component **`Action`** (`/specification/v1.0/schemas/#common_types.json/$defs/Action`) as an interaction handler slot on a widget (such as `Button.action`) that is a `oneOf` union: on user interaction, it either dispatches an **Event** (`action.event`) or invokes a **Function** (`action.functionCall`).
        - Contrast their roles: **Events** notify the agent of high-level user intent to advance a conversational turn or workflow, whereas **Functions** are typed catalog operations that compute values, validate inputs, or run discrete side effects across multiple places in the protocol.
    2. **Events (`action.event` $\rightarrow$ `action` Wire Message)**:
        - Triggered exclusively by user interaction on a component `Action` configured with `event` (gated by component `checks` when present) and handled by the agent.
        - Show (in `v1.0` and `v0.9.1` tabs) how the renderer evaluates dynamic bindings in `event.context` and `event.userMessage` (`DynamicString`, new in v1.0) against the local `dataModel`, sends the `action` renderer-to-agent message (plus `a2uiRendererDataModel` / `a2uiClientDataModel` transport metadata when `sendDataModel: true`), and receives incremental `updateDataModel` or `updateComponents` updates from the agent.
    3. **Functions (`@call` in v1.0 / `call` in v0.9.1)**:
        - **Where Functions Execute (2 Kinds)**:
            1. _Renderer-Side Functions_: Registered and executed locally on the client with zero network round-trip (e.g. `formatString`, `formatCurrency`, `required`, `regex`, `openUrl`). Supported in both `v0.9.1` and `v1.0`.
            2. _Agent-Side Functions (New in v1.0)_: Executed remotely on the agent via `callAgentFunction` $\rightarrow$ `agentFunctionResponse` (`value` / `error`), with async pending and error-recovery handling on the renderer (`v0.9.1` supported local renderer functions only).
            - _Implicit Fallback Routing Callout_ (`a2ui_protocol.md` `§callAgentFunction`): Any `FunctionCall` name not registered in the renderer's local table automatically routes over the network as `callAgentFunction`, so a typo in a local function name triggers a network call that fails with `UNKNOWN_FUNCTION`.
        - **How Functions Are Triggered (4 Contexts)**:
            1. _From Component `Action`s (`action.functionCall`)_: Triggered by a user gesture (e.g. clicking a button that calls `openUrl`).
            2. _From Dynamic Value Bindings (`DynamicString`, `DynamicNumber`, `DynamicBoolean`, `DynamicStringList`)_: Evaluated reactively to compute component properties whenever bound `dataModel` paths change.
            3. _From Validation Rules (`Checkable` `checks`)_: Evaluated in `checks[].condition` (returning a boolean or `ValidationResult`) to validate inputs and gate controls.
            4. _From Explicit Agent-to-Renderer Messages (`callRendererFunction` — New in v1.0)_: Sent directly by the agent mid-session to invoke a renderer-side function (e.g. querying device state) and receive `rendererFunctionResponse`.
        - **Caller & Gesture Constraints (`v1.0`)**: Summarize how `allowedCallers` (`rendererOnly` | `agentOnly` | `rendererOrAgent`) and `requiresUserActivation: true` govern which trigger contexts are permitted, linking to [`/concepts/security/`](#security-and-trust-boundaries).

<a id="sdks"></a>
<a id="agent-sdks"></a>
<a id="renderer-sdks"></a>

#### SDKs (`/concepts/sdks/`) [P1]

- **Canonical Owner & Framing Rules**:
    - Single source of truth for official Core SDKs, Agent SDKs, and Renderer SDKs.
    - Lead with the three-tiered SDK architecture (Core SDK, Agent SDK, and Renderer SDK), noting that split client-server deployments use two layers per side while single-language codebases handling both inference and rendering (e.g. TypeScript and Dart) can use all three layers together.
    - Walk through `Core SDK`, `Agent SDK`, and `Renderer SDK` in sequence, each with `Primary functions`, a clean 4-column `Packages` table (omitting package manager prefixes and avoiding noisy backticks), and unheaded follow-up links underneath.
    - Do **not** mention `60fps`, refer to **incremental updates** on the renderer rather than "streaming", and explain that framework adapters include a **built-in implementation of the Basic Catalog** and support **custom catalogs** via per-component rendering logic.

<a id="inference-formats"></a>
<a id="swappable-inference-formats"></a>

#### Inference Formats (`/concepts/inference-formats/`) [P1]

- **Canonical Owner & Sources**: Single conceptual home for inference formats and token/latency benchmarks. Grounded in [Fast and Reliable A2UI](https://developers.googleblog.com/fast-reliable-a2ui/), `python/a2ui_agent/src/a2ui/inference_formats/`, `typescript/agents/a2ui_agent/`, `dart/a2ui_agent/`, and `eval/`.
- **Content Outline**:
    1. **Wire Protocol vs. Generation Formats**: Standard A2UI JSON on the wire vs. decoupled LLM generation formats on the server: **Express** (`ExpressFormatFactory`, default compact positional DSL), **Direct JSON** (`DirectJsonFormatFactory`, incremental chunk healing), custom formats, and deterministic server/decision-model generation.
    2. **Inference Pipeline Visual (`<InferencePipeline />`)**: 3-stage Astro/Tailwind card (`Prompt Synthesis` $\rightarrow$ `Model Generation` $\rightarrow$ `Wire Compilation & Validation`).
    3. **Express vs. Wire JSON**: Side-by-side Express vs. compiled wire JSON example (`v1.0` and `v0.9.1`).
    4. **How Inference Formats Stay Swappable**: Catalog-agnostic prompt synthesis, bidirectional translation (`compile` / `decompile`), incremental stream compilation, and a concise illustrative multi-SDK (`TypeScript` | `Python` | `Dart`) snippet showing `InferenceFormatFactory` pluggability on `A2uiGenerator`.
    5. **Token and Latency Benchmarks**: Single authoritative benchmark table for the v1.0 eval suite.

<a id="security-and-trust-boundaries"></a>

#### Security and Trust Boundaries (`/concepts/security/`) [P2]

- **Sources**: [`specification/v1_0/docs/a2ui_protocol.md`](../../specification/v1_0/docs/a2ui_protocol.md) and [`specification/v1_0/docs/a2ui_custom_functions.md`](../../specification/v1_0/docs/a2ui_custom_functions.md).
- **Content Outline**:
    1. **Declarative Wire Protocol**: Zero executable JS, HTML `<script>`, or arbitrary CSS injection over the wire.
    2. **Catalog as Explicit Allowlist**: Strict registration of allowed components/functions and JSON Schema rejection of undeclared properties.
    3. **Function Caller & Gesture Gates**: `allowedCallers` (`rendererOnly`, `agentOnly`, `rendererOrAgent`) isolation and `requiresUserActivation: true` human-gesture enforcement (e.g. `openUrl`).
    4. **Data Model Privacy**: Per-surface `dataModel` isolation and restricting `sendDataModel: true` state payloads strictly to the creating agent.
    5. **Sandboxed Third-Party Micro-Apps**: Double-iframe isolation (omitting `allow-same-origin`) when embedding HTML MCP Apps, linking to [`/guides/mcp-apps-in-a2ui/`](#mcp-apps-in-a2ui-surfaces).

<a id="accessibility-a11y"></a>

#### Accessibility (A11y) (`/concepts/accessibility/`) [P2]

- **Sources**: [`specification/v1_0/docs/a2ui_protocol.md`](../../specification/v1_0/docs/a2ui_protocol.md) and `/specification/v1.0/schemas/#common_types.json/$defs/AccessibilityAttributes`.
- **Content Outline**:
    1. **Semantic Native Widget Trees**: Contrast accessible host widget trees (screen readers, switch control, keyboard focus) against canvas or screenshot UIs.
    2. **`AccessibilityAttributes` Schema**: Document `label` (`DynamicString`), `description` (`DynamicString`), `live` (`"off"` | `"polite"` | `"assertive"`), and `hidden` (`DynamicBoolean`) inherited via `ComponentCommon`.
    3. **Catalog & Renderer Guidance**: Accessible label requirements on interactive components, SDK schema linting, and recommended renderer debouncing of `live` region announcements during rapid incremental updates.
    4. **Framework Adapter Mappings**: Verified mappings across Flutter (`Semantics`), Web (WAI-ARIA), SwiftUI (`.accessibility*` modifiers), and Jetpack Compose (verified against [https://developer.android.com/develop/ui/compose/agentic](https://developer.android.com/develop/ui/compose/agentic)).

<a id="glossary"></a>

#### Glossary (`/concepts/glossary/`) [P2]

- Cover `v1.0` terminology (`agent_to_renderer`, `renderer_to_agent`, `@path`, `@call`, `callAgentFunction`, `callRendererFunction`).

### Guides

<a id="how-to-integrate-a2ui-into-a-client"></a>

#### How to Integrate A2UI into a Client (`/guides/client-integration/`) [P1]

- **Sources**: Link to [SDKs](#sdks) (`/concepts/sdks/#renderer-sdk`) for package coordinates; verify APIs against `dart/a2ui_flutter/`, `typescript/renderers/`, `swift/swiftui/`, `samples/client/`, and [https://developer.android.com/develop/ui/compose/agentic](https://developer.android.com/develop/ui/compose/agentic).
- **Content Outline** (tabbed across `Flutter` | `React` | `Lit` | `Angular` | `SwiftUI` | `Jetpack Compose`):
    1. **Overview**: Direct purpose statement linking to `/concepts/sdks/#renderer-sdk`, noting single-binary co-location via shared Core SDK data structures, and cross-linking to `/guides/agent-integration/` and `/guides/defining-a-catalog/`.
    2. **Step 1: Install Dependencies**: Tabbed install commands matching `/concepts/sdks/#renderer-sdk` (including `@a2ui/markdown-it` on Web).
    3. **Step 2: Initialize `MessageProcessor`**: Registering the built-in Basic Catalog (plus custom catalog pointer), configuring styles and sanitized Markdown on Web, and wiring `onAction` / `actionHandler` directly to transport.
    4. **Step 3: Mount Surface Views**: Verified surface widget/component mounting snippets per framework.
    5. **Step 4: Connect Transport and Handle Actions**: Applying incremental updates (`processMessages` / `processMessagesAsync` / `process(payload:)` / `processInput`) and sending outbound `action` messages without assuming hardcoded framing, plus collapsed `v1.0` and `v0.9.1` wire-format examples.
    6. **Step 5: Wire Everything at the App Entry Point**: Bootstrapping the shared session controller/service and mounted surface view at application startup.
    7. **Additional Steps**: Customizing Web Basic Catalog CSS custom properties (`--a2ui-*`), advertising renderer capabilities (`a2uiRendererCapabilities` in v1.0 / `a2uiClientCapabilities` in v0.9.1), and synchronizing client data models (`sendDataModel: true` via `a2uiRendererDataModel` / `a2uiClientDataModel`) alongside bidirectional function RPCs (`outboundListener`) and validation error reporting (`errorHandler`).

<a id="how-to-integrate-a2ui-into-an-agent"></a>

#### How to Integrate A2UI into an Agent (`/guides/agent-integration/`) [P1]

- **Sources**: Link to [SDKs](#sdks) (`/concepts/sdks/#agent-sdk`) for package coordinates; verify APIs against `python/a2ui_agent/`, `python/a2ui_adk/`, `python/a2ui_a2a/`, `typescript/agents/a2ui_agent/`, and `dart/a2ui_agent/`.
- **Content Outline** (tabbed across `TypeScript` | `Python` | `Dart`):
    1. **Overview**: Direct purpose statement linking to `/concepts/sdks/#agent-sdk`, noting single-binary co-location via shared Core SDK data structures, and cross-linking to `/guides/client-integration/`, `/guides/defining-a-catalog/`, and `/concepts/inference-formats/`.
    2. **Step 1: Install Dependencies**: Tabbed install commands matching `/concepts/sdks/#agent-sdk`.
    3. **Step 2: Initialize the A2UI Generator**: Registering the built-in Basic Catalog inside `CatalogConfig` (plus custom catalog pointer), injecting a model-streaming callback, and maintaining per-session `RendererState` with default `ExpressFormatFactory`.
    4. **Step 3: Build the System Prompt and Stream A2UI Messages**: Creating a per-turn `A2uiRequestProcessor` bound to `RendererState`, appending its generated prompt snippet to agent instructions, and streaming validated Core SDK `AgentToRendererMessage` structures, plus collapsed `v1.0` and `v0.9.1` wire-format examples.
    5. **Step 4: Process Messages from the Renderer**: Separating plain text prompts from A2UI `renderer_to_agent` envelopes and routing A2UI messages through `RendererToAgentMessageProcessor`, registering an action handler to prompt the model while deterministic logic handles `callAgentFunction` RPCs and client `error`s, plus collapsed `v1.0` and `v0.9.1` wire-format examples.
    6. **Step 5: Connect to a Transport**: Transport-agnostic guidance (SSE, WebSockets, AG-UI, A2A, MCP, or in-process Core SDK passing) plus a concrete HTTP SSE server example backed by a streaming LLM client.
    7. **Additional Steps**: Separate focused sections for negotiating client capabilities (`a2uiRendererCapabilities` in v1.0 / `a2uiClientCapabilities` in v0.9.1), registering agent-hosted functions (`AgentFunction`), calling renderer-side functions (`RendererFunctionCalls`), reading synchronized client data models (`sendDataModel: true` via `a2uiRendererDataModel` / `a2uiClientDataModel`), validating whole responses with `A2uiError` retry, and customizing catalogs and inference formats (`ComponentPruningTransformer`, `DirectJsonFormatFactory`, and Python `@macro` linking to `/guides/macros/`).
    8. **Connect to Agent Frameworks and Transports**: Consolidate Google ADK (`a2ui-adk` `A2uiProcessorStore`, `A2uiInstruction`, `SendA2uiToClientToolset`, and `a2ui-adk[a2a]` `a2ui_rpc_callback` / `A2uiEventConverter`), A2A (`a2ui-a2a` extension, part, and RPC helpers), and AG-UI (via CopilotKit) plus MCP cross-links.

<a id="how-to-define-a-catalog"></a>

#### How to Define a Catalog (`/guides/defining-a-catalog/`) [P1]

- **Sources**: `/specification/v1.0/schemas/#catalog_definition.json`, [`catalogs/basic/v1/catalog.json`](../../catalogs/basic/v1/catalog.json), and [`catalogs/basic/v0_9_1/catalog.json`](../../catalogs/basic/v0_9_1/catalog.json).
- **Content Outline**:
    1. **When You Need a Standalone `catalog.json`**: Sharing a language-agnostic contract across separate agent and client runtimes.
    2. **Catalog Schema Anatomy (`v1.0` vs. `v0.9.1` Tabs)**: Envelope metadata (`$schema`, `$id`, `catalogId` URI, `title`, `description`, plus v1.0-only `protocolVersion`, `metadata`, and `instructions`), top-level `components` and `functions` maps (direct component properties + `allowedParents`/`allowedChildren` + `Checkable` `checks` support and function `returnType`/`allowedCallers`/`requiresUserActivation` in v1.0 vs. `allOf` `ComponentCommon` wrappers in v0.9.1), and `$defs` (`anyComponent`, `anyFunction`).
    3. **Ingesting on the Agent SDK**: Verified multi-SDK snippets loading `catalog.json` into `Catalog` / `CatalogConfig`.
    4. **Registering on the Client Renderer**: Implementing per-`Component` UI widgets and local `functions` and binding the `catalogId` in `MessageProcessor`.
    5. **Client-Server Schema Parity Testing**:
        - > **[VERIFICATION REQUIREMENT FOR IMPLEMENTING AGENT]**: Compare normalized `Catalog.fromJson` / `Catalog.from_json` objects rather than raw JSON strings (inspect `dart/a2ui_core/test/catalog_json_test.dart` to see how SDKs normalize `protocolVersion`, `$ref`s, and function schemas across Python, TypeScript, Dart, Swift, and Kotlin).

<a id="how-to-restrict-urls"></a>

#### How to Restrict URLs (`/guides/url-security/`) [P1]

- **Sources**: [`specification/proposals/url_security_policy.md`](../../specification/proposals/url_security_policy.md), [`conformance/core/url_security_policy.yaml`](../../conformance/core/url_security_policy.yaml), and `typescript/core/web_core/src/security/`.
- **Content Outline**:
    1. **Overview**: Purpose statement and the exfiltration threat (a prompt-injected agent putting data-model values into an agent-supplied URL).
    2. **Core Path**: Set `urlSecurityPolicy` on `MessageProcessor` (`AllowlistUrlSecurityPolicy` per-context host lists), mark custom component URL props (`mediaUrl()` / `navigationUrl()` / `embedUrl()` and `x-a2ui-url-context` in catalog JSON, `none` opt-out), check URLs custom code builds with `sanitizeUrl` on `DataContext` / `ComponentContext`, and watch `URL_BLOCKED` warnings.
    3. **Additional Steps**: URL contexts and the baseline, allowlist host rules (wildcards, ports, `allowRelative`, `allowedMediaDataTypes`), `rewrite` hooks, custom `UrlSecurityPolicy` implementations, `catalog openUrl override`, the `urlProperties` map for catalogs the host can't edit, the agent payload check (`checkPayloadUrls` in `@a2ui/agent`), unmarked URL property warnings, limits (custom code fetching on its own, CSP as backstop), and per-SDK availability.

<a id="macros"></a>

#### Using Macros (`/guides/macros/`) [P2]

- **Canonical Owner & Sources**: Single home for server-side macros (currently implemented in the Python Agent SDK; mark Python support clearly). Grounded in [`python/a2ui_agent/src/a2ui/transformers/macros/README.md`](../../python/a2ui_agent/src/a2ui/transformers/macros/README.md) and [`samples/community/macros/README.md`](../../samples/community/macros/README.md).
- **Content Outline**:
    1. **What are Macros?**: Coarse-grained composite components defined on the server (`@macro`) and lowered into standard catalog primitives by `MacroExpander` before wire transmission (zero client binary changes).
    2. **Benefits & Nuances**: Server-side data baking and token reduction; key nuances around static literal baking vs. reactive `@path` data bindings, and per-invocation child component ID scoping.
    3. **3-Stage Walkthrough**: Verified code walkthrough showing (1) `@macro` definition, (2) compact Express invocation, and (3) expanded primitive wire components via `transform_to_transport`.
    4. **Wiring Macros into an Agent & Custom Catalogs**: Using `MacroExpander` around catalog and payload transforms (`transform_to_inference_catalog` / `transform_catalogs` and `transform_to_transport`) and running `a2ui codegen` to generate Python builder classes for custom catalogs.

<a id="architecting-an-a2ui-integration"></a>

#### Architecting an A2UI Integration (`/guides/architecting-an-integration/`) [P2]

- **Content Outline**:
    1. **Catalog Strategy (Basic vs. Custom vs. Hybrid & Macros)**: Compare off-the-shelf Basic Catalog, custom design-system catalogs, and hybrid composition, plus a 1-sentence trade-off linking to [`/guides/macros/`](#macros) (agile web client components vs. server macros avoiding mobile app-store release cycles).
    2. **Transport Selection**: Compare standardized agent protocols (**AG-UI** and **A2A**, linking to [`/guides/agent-integration/`](#how-to-integrate-a2ui-into-an-agent)) and **MCP** (`ui://` resources, linking to [`/guides/a2ui-over-mcp/`](#a2ui-over-mcp)) alongside custom transport patterns (**SSE + HTTP POST**, noting HTTP/1.1 connection limits vs. HTTP/2, and **WebSockets** for full-duplex RPCs).
    3. **Content Persistence & Session Replay**: Explain the **Wire-Only Replay Trap** (local two-way input bindings mutate `dataModel` without emitting wire messages, so replaying `agent_to_renderer` messages alone loses user form edits) and the recommended pattern (persisting per-surface `renderer_data_model.json` snapshots alongside messages, filtering transient `callRendererFunction` RPCs, and rendering historical turns read-only when appropriate) vs. static rendered snapshots.
    4. **Surface Scoping & Lifecycle**: Compare Conversation Scoping (single `MessageProcessor` per conversation enabling retroactive in-place updates) vs. Turn Scoping (isolated `MessageProcessor` per turn, requiring turn-prefixed unique `surfaceId`s like `turn_2_main` rather than reusing `"main"`).

<a id="how-to-improve-latency"></a>

#### How to Improve Latency (`/guides/improving-latency/`) [P2]

- **Content Outline**:
    1. **The Latency Equation**: Deconstruct Time-to-First-Meaningful-Render ($\text{TTFT} + \text{Output Tokens} \times \text{ITL} + \text{Transport} + \text{Client Render}$) and recommend emitting `root` early in `updateComponents`.
    2. **Lever 1 — Compact Inference Formats (Express)**: 1–2 sentence summary linking to [`/concepts/inference-formats/`](#inference-formats) for the canonical benchmark table.
    3. **Lever 2 — Component Granularity (Coarse Client Components vs. Server Macros)**: Contrast coarse client widgets with server `@macro` expansion, linking to [`/guides/macros/`](#macros).
    4. **Lever 3 — Right-Sizing the LLM**: Pairing catalog-generated skills with fast models (e.g. Flash / Flash-Lite tiers) for 2x–3x higher decode throughput.
    5. **Lever 4 — Tuning Thinking Budget**: Setting `thinking_budget = 0` for structured catalog UI generation to eliminate pre-first-token thinking delay.
    6. **Lever 5 — Unbuffered Transport Flushing**: Disabling proxy buffering and feeding messages incrementally into `MessageProcessor` (`processMessages` / `process_messages` / `process(message:)`).
    7. **Lever 6 — Decision Models (Experimental)**: 1–2 sentence summary linking to [`/guides/decision-models/`](#decision-models), which owns the decision latency figures.

<a id="mcp-catalog"></a>

#### MCP Catalog (`/guides/mcp-catalog/`) [P1]

- **Sources**: [`typescript/catalogs/mcp/README.md`](../../typescript/catalogs/mcp/README.md), [`catalogs/mcp/README.md`](../../catalogs/mcp/README.md), [`catalogs/mcp/v1/catalog.json`](../../catalogs/mcp/v1/catalog.json), [`catalogs/mcp/v1/examples/`](../../catalogs/mcp/v1/examples/), and `/specification/v1.0/schemas/#mcp_catalog.json`.
- **Content Outline**:
    1. **Overview & Quick Setup**: Installing `@a2ui/catalog-mcp`, connecting an MCP `Client` and registering `mcpCatalog` across Lit, React, and Angular (`configureMcpCatalog`), and sharing `catalog.json` with the agent.
    2. **Calling MCP Tools from UI Surfaces**: Storing output directly via `targetDataPath` (with response-object details and rapid-input protection in an expandable section), filtering JSON with `transformData` and `updateDataModel`, and parsing plain-text output with `split` and `regexCapture`.
    3. **Embedding Sandboxed `McpApp` Widgets & Advanced Config**: Serving `/a2ui-sandbox/`, adding and styling `McpApp`, and expandable sections for `McpApp` property reference, multi-server routing, custom parsers, and troubleshooting.

<a id="a2ui-over-mcp"></a>

#### A2UI over MCP (`/guides/a2ui-over-mcp/`) [P1]

- Reference [`samples/community/mcp/a2ui-over-mcp-recipe/`](../../samples/community/mcp/a2ui-over-mcp-recipe/).

<a id="mcp-apps-in-a2ui-surfaces"></a>

#### MCP Apps in A2UI Surfaces (`/guides/mcp-apps-in-a2ui/`) [P1]

- Companion runnable-samples and architecture guide in [`src/content/docs/guides/mcp-apps-in-a2ui.mdx`](src/content/docs/guides/mcp-apps-in-a2ui.mdx), leading with a quick start for the v1.0 Kanban showcase ([`samples/community/mcp/a2ui-kanban/`](../../samples/community/mcp/a2ui-kanban/)) followed by `McpApp` `sandbox="allow-scripts"` double-iframe isolation ([`catalogs/mcp/v1/mcp_app_specification.md`](../../catalogs/mcp/v1/mcp_app_specification.md)) and expandable JSON-RPC 2.0 channel details.

<a id="a2ui-dynamic-rendering-within-mcp-applications"></a>

#### A2UI Dynamic Rendering within MCP Applications (`/guides/a2ui-in-mcp-apps/`) [P1]

- Reference [`samples/community/mcp/a2ui-in-mcpapps/`](../../samples/community/mcp/a2ui-in-mcpapps/).

<a id="authoring-universal-web-components"></a>

#### Authoring Universal Web Components (`/guides/authoring-universal-components/`) [P1]

- Document `A2uiLitElement` from `@a2ui/web_core/v0_9/universal` or `@a2ui/lit/v0_9`, consumed across React, Angular, and Lit via `WebComponentImplementation`.

<a id="sdk-development"></a>

#### SDK Development (`/guides/sdk-development/`) [P2]

- **Canonical Owner**: Single home for Spec-Driven Development (SDD) blueprints and conformance testing.
- **Content Outline**:
    1. **Writing Your Own SDK**: Link to [`/concepts/sdks/`](#sdks) for official SDKs, and explain how to build custom SDKs (e.g. Rust, Go, C#, Vue, Svelte).
    2. **Module Blueprints**: Point to [`a2ui_core.blueprint.md`](../../blueprints/modules/a2ui_core.blueprint.md), [`a2ui_agent.blueprint.md`](../../blueprints/modules/a2ui_agent.blueprint.md), and [`a2ui_framework_adapter.blueprint.md`](../../blueprints/modules/a2ui_framework_adapter.blueprint.md).
    3. **YAML Conformance Suites**: Explain validating implementations against [`conformance/core/`](../../conformance/core/), [`conformance/agent/`](../../conformance/agent/), and [`conformance/README.md`](../../conformance/README.md).

<a id="decision-models"></a>

#### How to Use Decision Models with A2UI (`/guides/decision-models/`) [P2]

- **Canonical Owner & Sources**: Single home for the experimental `a2ui-agent-experimental` package (Python only, so code sections use `sdk-lang` tabs with TypeScript and Dart marked not available yet; `DecisionFormat`, `ToolPointerBinder`, `GatedTemplateEvaluator` and `ProseSurfaceUpgrader` require v1.0 catalogs, the predicate agent functions use v1.0 `callAgentFunction`, and only `DecisionCascadeRouter` accepts v0.9 and v0.9.1). Grounded in [`python/a2ui_agent_experimental/README.md`](../../python/a2ui_agent_experimental/README.md) and its `CHANGELOG.md`, the Typeahead and Card Dealer READMEs in `a2ui-project/labs`, and [`samples/agent/adk/decision_playground/`](../../samples/agent/adk/decision_playground/). Every Python block must run against the published package and print the output shown beside it.
- **Content Outline**:
    1. **Decisions You Can Delegate**: Surface decision, component selection, template selection, optional components, and data binding, with the SDK class that delegates each one to a decision model, how the strategies stack, and the Express fallback, followed by the interactive `DecisionDelegation` diagram (`src/components/docs/DecisionDelegation.astro`), which steps through the decisions one at a time and ends with `DecisionFormat`.
    2. **Combine the Strategies You Need**: A table from the reader's situation to the strategy and when it runs in a turn, followed by a Mermaid sequence that places each strategy in one turn, with each strategy in an optional `opt` block, and a note that decision models only choose among what you described in advance, so open-ended requests keep Express or its fallback.
    3. **Install the Package** and **Connect Your Decision Model**: `pip install a2ui-agent-experimental`, `ask()` with `MockDecisionModel`, and a runnable custom `DecisionModel` built with `answer_from_distribution()`, plus a pointer to the internal `tools/decision_adapters`.
    4. **Route Turns with `DecisionCascadeRouter`**: The router's questions and tiers.
    5. **Reuse Your Screen Layouts with `DecisionFormat`**: The `DecisionBlock`, `BASIC_CATALOG_PRESET`, which strategies it skips by default, the Express fallback settings and the async-caller note, then **When the Decision Model Is Not Sure**: the order of paths (verified by running each one), a Mermaid flowchart of every branch with its decision calls, and a table of each path with the messages it sends.
    6. **Add Cards to a Plain-Text Agent with `ProseSurfaceUpgrader`** and **Check Form Input with a Decision Predicate**: Each explains the strategy in plain words, shows its interactive diagram (`ProseUpgrade`, `PredicateCheck`) with a plain-language list of what it shows, then a runnable Python example with its output.
    7. **Run the Samples** and **Latency and Evaluation**: The Typeahead and Card Dealer samples, each with its README recording converted to MP4 and served from the `docs-assets` release through `DemoVideo` (`src/components/docs/DemoVideo.astro`), a numbered list of what happens in the recording (the Markdown bundle drops the video, so the list carries its meaning), and a table mapping each strategy to the sample file that calls it; the decision playground; per-batch latency quoted from the Typeahead README; and the evaluation framework's `decision` strategy.

Every section follows the same order: what the strategy does in plain words, its diagram if it has one, then `sdk-lang` tabs. All Python code, output and API details stay inside the Python tab, so the TypeScript and Dart tabs show only the not-available note.

<a id="roadmap"></a>

### Roadmap (`/roadmap/`) [P1]

- Organize the roadmap as the gen-UI lifecycle loop: build, configure, evaluate, distribute, and monitor.
- Open with the interactive `RoadmapLoop` component (`src/components/docs/RoadmapLoop.astro`), preceded by a text explanation of the loop.
- For each stage, list what is available today (linked to the relevant guide or source) and what is on the roadmap. Keep the component's stage summaries in sync with these sections.
- Describe how the A2UI CLI will cover each stage, and include the protocol version table from `specification/versions.json`.

---

## 3. Ecosystem Section Outline

<a id="ecosystem-renderers--tools-ecosystemrenderers"></a>

### Community Projects (`/ecosystem/renderers/`) [P1]

- **Content Outline**:
    1. **Introduction & Disclaimer**: Clarify community maintenance and link to [`/concepts/sdks/`](#sdks) for official first-party SDKs.
    2. **Unified Community Renderers Table**: Project/package name, target platform/framework, supported protocol versions (`v0.8`, `v0.9.1`, `v1.0`), maintenance status, and repo/registry links.
    3. **Agent-Side Libraries & Ecosystem Utilities**: Community server libraries, transports, and developer tools.
    4. **Submitting to the Ecosystem**: PR instructions against `a2ui-project/a2ui`.

### Agent SDK Extensions (`/ecosystem/extensions/`) [P1]

- **Content Outline**:
    1. **What an extension is**: A package built on the Agent SDK's public extension points. Agent-side only; renderers are unchanged.
    2. **Extensions by SDK**: `sdk-lang` tabs for Python, TypeScript and Dart, each with a table of package, maintainer, status, what it adds, and a link to its guide, or a note that none are listed yet. First Python row: `a2ui-agent-experimental`.
    3. **Build an extension**: One paragraph linking to `/guides/extending-the-agent-sdk/`.
    4. **List your extension**: Listing criteria and PR instructions.

---

## 4. Specifications Section Outline

### 4.1 Navigation & Version Hierarchy

Single-source specification markdown files directly from `specification/` and `catalogs/` via `--8<--` includes (omitting `v0.9`, as `v0.9.1` supersedes it with minor patch refinements):

- **v1.0 (Current)** `[Badge: Current]`
    - `v1.0 Protocol Specification`: [`specification/v1_0/docs/a2ui_protocol.md`](../../specification/v1_0/docs/a2ui_protocol.md)
    - `v1.0 Custom Functions Guide`: [`specification/v1_0/docs/a2ui_custom_functions.md`](../../specification/v1_0/docs/a2ui_custom_functions.md)
    - `v1.0 SDKs Specification`: [`specification/v1_0/docs/sdks_spec.md`](../../specification/v1_0/docs/sdks_spec.md)
    - `v1.0 JSON Schemas Explorer`: `/specification/v1.0/schemas/`
    - `v1.0 A2A Extension`: [`specification/v1_0/extensions/a2a/docs/a2ui_extension_specification.md`](../../specification/v1_0/extensions/a2a/docs/a2ui_extension_specification.md)
    - `v1.0 MCP Extension`: [`specification/v1_0/extensions/mcp/docs/a2ui_extension_specification.md`](../../specification/v1_0/extensions/mcp/docs/a2ui_extension_specification.md)
    - `v1.0 Evolution Guide`: [`specification/v1_0/docs/evolution_guide.md`](../../specification/v1_0/docs/evolution_guide.md)
    - `v1.0 Basic Catalog Guide`: [`catalogs/basic/v1/basic_catalog_implementation_guide.md`](../../catalogs/basic/v1/basic_catalog_implementation_guide.md)
- **v0.9.1** _(note briefly that v0.9.1 supersedes v0.9)_
    - `v0.9.1 Protocol Specification`: [`specification/v0_9_1/docs/a2ui_protocol.md`](../../specification/v0_9_1/docs/a2ui_protocol.md)
    - `v0.9.1 Custom Functions Guide`: [`specification/v0_9_1/docs/a2ui_custom_functions.md`](../../specification/v0_9_1/docs/a2ui_custom_functions.md)
    - `v0.9.1 SDKs Specification`: [`specification/v0_9_1/docs/sdks_spec.md`](../../specification/v0_9_1/docs/sdks_spec.md)
    - `v0.9.1 JSON Schemas Explorer`: `/specification/v0.9.1/schemas/`
    - `v0.9.1 A2A Extension`: [`specification/v0_9_1/docs/a2ui_extension_specification.md`](../../specification/v0_9_1/docs/a2ui_extension_specification.md)
    - `v0.9.1 Evolution Guide`: [`specification/v0_9_1/docs/evolution_guide.md`](../../specification/v0_9_1/docs/evolution_guide.md)
    - `v0.9.1 Basic Catalog Guide`: [`catalogs/basic/v0_9_1/basic_catalog_implementation_guide.md`](../../catalogs/basic/v0_9_1/basic_catalog_implementation_guide.md)

---

<a id="42-json-schemas-explorer--permalink-architecture"></a>

### 4.2 JSON Schemas Explorer & Permalink Architecture (`/specification/<ver>/schemas/`) [P1]

Each version's **JSON Schemas Explorer** (`/specification/<ver>/schemas/`, implemented via `<SchemaExplorer version="<ver>" />`) renders all canonical schemas for that version on one interactive page while fulfilling the **Specification JSON Schema Permalink Contract**:

1. **Categorized Schema Selector**:
    - **v1.0**:
        - _Wire Messages_: `agent_to_renderer.json`, `renderer_to_agent.json`
        - _Common Types_: `common_types.json`
        - _Catalog Definition & Data Model_: `catalog_definition.json`, `renderer_data_model.json`
        - _Capabilities_: `agent_capabilities.json`, `renderer_capabilities.json`
        - _Batching & Wrappers_: `agent_to_renderer_list.json`, `renderer_to_agent_list.json`, `agent_to_renderer_list_wrapper.json`, `renderer_to_agent_list_wrapper.json`
        - _Basic Catalog Schema_: Rendered at the end of the [`v1.0` Basic Catalog Guide](src/content/docs/specification/v1.0-basic-catalog-implementation-guide.mdx) (`/specification/v1.0-basic-catalog-implementation-guide/#basic_catalog.json`, sourced from [`catalogs/basic/v1/catalog.json`](../../catalogs/basic/v1/catalog.json)).
        - _MCP Catalog Schema_: Rendered at the end of the [MCP Catalog Guide](src/content/docs/guides/mcp-catalog.mdx) (`/guides/mcp-catalog/#mcp_catalog.json`, sourced from [`catalogs/mcp/v1/catalog.json`](../../catalogs/mcp/v1/catalog.json)).
    - **v0.9.1**:
        - _Wire Messages_: `server_to_client.json`, `client_to_server.json`
        - _Common Types_: `common_types.json`
        - _Data Model_: `client_data_model.json`
        - _Capabilities_: `server_capabilities.json`, `client_capabilities.json`
        - _Batching & Wrappers_: `server_to_client_list.json`, `client_to_server_list.json`, `server_to_client_list_wrapper.json`, `client_to_server_list_wrapper.json`
        - _Basic Catalog Schema_: Rendered at the end of the [`v0.9.1` Basic Catalog Guide](src/content/docs/specification/v0.9.1-basic-catalog-implementation-guide.mdx) (`/specification/v0.9.1-basic-catalog-implementation-guide/#basic_catalog.json`, sourced from [`catalogs/basic/v0_9_1/catalog.json`](../../catalogs/basic/v0_9_1/catalog.json)).
2. **Utility Bar per Schema**:
    - Displays the canonical `$id` URI with a 1-click **Copy `$id`** button when `$id` is present (omitted when a schema has no `$id`), a **Raw JSON** link pointing to the exact versioned static file staged in `public/specification/<version_dir>/` by [`prepare-spec-assets.mjs`](scripts/prepare-spec-assets.mjs), and a **Jump to Definition / Copy Permalink** dropdown.
3. **Permalink Contract Implementation**:
    - **Build-Time Pointer-to-Line Index**: At Astro build time, `<SchemaExplorer />` reads each canonical JSON file directly from disk (zero duplication) and parses a JSON AST to emit a `{ "<json-pointer>": [startLine, endLine] }` map indexing top-level keys plus `$defs/*`, `components/*`, `functions/*`, and `properties/*` alongside the Expressive Code block.
    - **Client-Side Fragment Resolution**: On `DOMContentLoaded` and `hashchange`, a client script parses `location.hash` (`#<schema-file>` or `#<schema-file>/<json-pointer>`), activates the matching schema panel, highlights lines `startLine..endLine` in Expressive Code, and scrolls the definition into view.
    - **Automatic Spec Link Rewriting**: Update [`remark-a2ui-includes.mjs`](src/plugins/remark-a2ui-includes.mjs) so relative links to `../json/<file>.json` or `../json/<file>.json#/$defs/...` inside single-sourced `specification/*/docs/*.md` files rewrite to `/specification/<ver>/schemas/#<file>.json/$defs/...` instead of raw `.json` endpoints.
    - **Build-Time Permalink Verification**: Provide a verification script checking every `/specification/<ver>/schemas/#...` link across `src/content/docs/` against the parsed JSON schemas so broken schema pointers fail CI.

---

### 4.3 Basic Catalog Guidance & Custom Catalog Cross-Linking

- Across all versioned Basic Catalog guides, add a callout clarifying that the Basic Catalog is an optional, styleable reference catalog included for convenience, linking developers to [How to Define a Catalog](#how-to-define-a-catalog) (`/guides/defining-a-catalog/`).

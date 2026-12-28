# Programmatic macros and type-safe catalog builders

Copied from go/a2ui-macros.

## **Draft PRs**

- [\#2425: feat(python): python builder API base classes and basic catalog fluent builders](https://github.com/a2ui-project/a2ui/pull/2425)
- [\#2519: feat(macros): add programmatic macro runtime and type coercion engine](https://github.com/a2ui-project/a2ui/pull/2519)
- [\#2520: feat(samples): add community macros demo server and interactive client](https://github.com/a2ui-project/a2ui/pull/2520)
- [\#2521: feat(cli): introduce Dart CLI code generator and conformance suite](https://github.com/a2ui-project/a2ui/pull/2521)

## **Problem**

Agent developers often want to output A2UI content that is all or partially predesigned and we do not provide an ergonomic way for them to do this.

Some developers are implementing highly domain-specific agents or MCP servers which can output predesigned UI, for example the “time off agent” in corp eng responding with a time off booking form similar to Workday. Currently, these kinds of agents could either encode JSON strings or object hierarchies and manually substitute in values ([1](https://source.corp.google.com/piper///depot/google3/corp/agent/googler_agent/agentic/task_assistant/todo_agent/server_a2ui/landing_ui.py?q=a2ui%20lang:py%20Row%20-f:third_party&sq=package:piper%20file:%2F%2Fdepot%2Fgoogle3%20-file:google3%2Fexperimental), [2](https://source.corp.google.com/piper///depot/google3/assistant/understanding/response_planners/homeverse/a2ui/a2ui_builder.py?q=a2ui%20lang:py%20Row%20-f:third_party&sq=package:piper%20file:%2F%2Fdepot%2Fgoogle3%20-file:google3%2Fexperimental)), or else create their own programmatic APIs to author payloads ([1](https://source.corp.google.com/piper///depot/google3/corp/marketing/agent/common/a2ui/basic_v08_catalog_builder.py?q=a2ui%20lang:py%20Row&ct=os&sq=package:piper%20file:%2F%2Fdepot%2Fgoogle3%20-file:google3%2Fexperimental), [2](https://source.corp.google.com/piper///depot/google3/corp/agent/a2ui/python/v0_8/nodes.py;bpv=1)). There is at least one [existing code generation utility](https://source.corp.google.com/piper///depot/google3/learning/agents/ui/a2ui/catalogs/tools/generate_schemas.py;rcl=973542958;l=1) to generate these APIs. The code to define A2UI this way is often verbose and difficult to read. The generated or manually maintained builder utilities are built quickly, varied, and may not support the full A2UI feature set.

Other developers want their agent to design UIs dynamically, but with some aspects of the data our layout injected by deterministic logic to decrease latency and prevent errors and hallucinations. For example an agent developer may want agents to instantiate a `ProductCard`, supplying a product ID, but then have that inflated to a hierarchy of several A2UI components, many of them with data injected into them using server side database lookups. There is currently no way to formally represent these predesigned fragments of UI, or register them with our existing inference utilities so that an LLM can compose a coarse grained tree, and then have it transformed to a finer-grained tree before being sent to the client.

See the problem statement and use cases in [A2UI Templates: Evaluation](https://docs.google.com/document/d/10HGwK9BlEXra2anmp87eoPSjAWdU4ovoKiPsv4SDE7Q/edit?tab=t.0#heading=h.fa10p1d0wkdb) for more details.

## **Solution overview**

## **Summary of codebase changes**

The implementation spans five areas of the repository:

| Component                      | Repository path                                                                | Description                                                                                                                                                 |
| :----------------------------- | :----------------------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Catalog schema ingestion**   | `renderers/web_core/src/v0_9/catalog/`                                         | Introduces `loadCatalogFromJson()` and `Catalog.fromJson()` to parse raw catalog JSON schemas into typed `ComponentApi` objects with Zod validation.        |
| **Code generation CLI**        | `dart/a2ui_cli/`                                                               | Implements the A2UI CLI in Dart with commands to analyze catalog schemas and emit single-file Python builder modules with prominent generated-code markers. |
| **Fluent builder foundation**  | `agent_sdks/python/a2ui_agent/src/a2ui/builder/`                               | Implements `ComponentBuilderNode`, data binding helpers, dynamic child lists, and tree flattening with automatic identifier assignment.                     |
| **Generated basic catalog**    | `agent_sdks/python/a2ui_agent/src/a2ui/builder/catalogs/basic/`                | Single-file Python builder classes generated from the standard A2UI basic catalog schema.                                                                   |
| **Macro inference engine**     | `agent_sdks/python/a2ui_agent/src/a2ui/inference_formats/experimental/macros/` | Implements the `@A2uiMacro` decorator, `MacroInferenceFormat`, and `MacroProcessor` to augment prompts, intercept macro calls, and expand trees.            |
| **Community demo application** | `samples/community/macros/`                                                    | Provides an end-to-end sample application with Python backend server and client UI demonstrating macro invocation and rendering.                            |

---

## **End-to-end developer experience**

The complete developer workflow consists of four steps: obtaining a catalog, generating type-safe Python builders, defining a macro function, and registering that macro with the agent.

### **Step 1: Obtain or author an A2UI catalog**

A catalog defines the components and functions supported by client renderers. Catalogs are stored as JSON files conforming to `catalog_definition.json`:

```json
{
  "catalogId": "https://example.com/catalogs/infrastructure.json",
  "components": {
    "ServerStatusBadge": {
      "description": "Displays host status with a badge indicator.",
      "properties": {
        "hostname": {"type": "string"},
        "status": {
          "type": "string",
          "enum": ["online", "degraded", "offline"],
          "default": "online"
        }
      },
      "required": ["hostname"]
    }
  }
}
```

### **Step 2: Run code generation via Dart CLI**

The developer runs the `a2ui` CLI to generate a single-file Python module containing typed builder classes:

```sh
a2ui codegen \
  --catalog ./catalogs/infrastructure.json \
  --out ./agent/builders/catalogs/infrastructure/infrastructure.py
```

Alternatively, when developing locally within the repository:

```sh
dart run bin/a2ui.dart codegen \
  --catalog ./catalogs/infrastructure.json \
  --out ./agent/builders/catalogs/infrastructure/infrastructure.py
```

The CLI outputs a complete Python module with dataclasses for each component, `Literal` type aliases for enums, and a clear auto-generated banner and `__a2ui_codegen__` marker at the top.

### **Step 3: Author a macro using the builder classes**

The developer defines a macro by decorating a standard Python function with `@A2uiMacro`. Inside the function, the developer uses the generated builder classes to construct the component tree:

```py
from a2ui.builder import Action, ComponentRef
from a2ui.builder.catalogs.basic import (
    Button,
    Card,
    Column,
    Row,
    Text,
)
from a2ui.inference_formats.experimental.macros import macro
from agent.builders.catalogs.infrastructure import ServerStatusBadge

@A2uiMacro
def HostManagementCard(hostname: DynamicString, region: DynamicString = "us-central1") -> Card:
    """Display host status with management actions.

    Args:
        hostname: Fully qualified domain name of the host.
        region: Cloud region where the instance is running.
    """
    # Server-side logic: fetch live status directly without exposing tokens to prompt
    current_status = "online"

    return Card(
        child=Column(
            children=[
                Text(text=f"Host: {hostname}", variant="h3"),
                Text(text=f"Region: {region}", variant="caption"),
                ServerStatusBadge(hostname=hostname, status=current_status),
                Row(
                    children=[
                        Button(
                            text="Restart",
                            action=Action(
                                event={
                                    "name": "restart_host",
                                    "payload": {"host": hostname},
                                }
                            ),
                        ),
                        Button(
                            text="View Logs",
                            action=Action(
                                event={
                                    "name": "open_logs",
                                    "payload": {"host": hostname},
                                }
                            ),
                        ),
                    ]
                ),
            ]
        )
    )
```

### **Step 4: Register the macro with `MacroInferenceFormat`**

The developer registers the macro with `MacroInferenceFormat`, wrapping their chosen base format (such as Express):

```py
from a2ui.inference_formats.experimental.macros import MacroInferenceFormat
from a2ui.inference_formats.express import ExpressInferenceFormat

# Wrap Express format with macro support
macro_format = MacroInferenceFormat(
    base_format=ExpressInferenceFormat(),
    macros=[HostManagementCard],
)

# Attach format to agent instructions or prompt generator
system_instructions = macro_format.get_system_prompt_rules()
```

When the language model generates UI, it emits a compact macro call:

```
@HostManagementCard(hostname="prod-db-01", region="us-east1")
```

The runtime intercepts this tag, executes `HostManagementCard()`, assigns sequential component identifiers, flattens the node tree, and sends standard A2UI `createSurface` and `updateComponents` payloads to the client renderer.

---

## **Component architecture and implementation details**

### **1\. Catalog schema ingestion (`renderers/web_core`)**

#### _Implementation details_

Historically, catalog schemas in `web_core` were manually declared TypeScript objects. To support external JSON catalogs, `renderers/web_core/src/v0_9/catalog/json_schema_loader.ts` introduces a JSON schema ingestion engine.

The module provides `loadCatalogFromJson(catalogJson)`:

- Validates `catalogId` metadata (reading `catalogId`, `$id`, or `id`).
- Inspects `$defs.anyComponent.oneOf` to filter permitted components when specified.
- Maps JSON Schema types (`string`, `integer`, `number`, `boolean`, `array`, `object`) into Zod validator schemas.
- Resolves standard references (`$ref`) against canonical common types (`DynamicString`, `ComponentId`, `Action`, `AccessibilityAttributes`).
- Merges `allOf` schema compositions with top-level properties and performs two-pass resolution for `required` fields.
- Parses function definitions from both array and dictionary formats.
- Returns a complete, schema-only `Catalog<ComponentApi, FunctionApi>` instance.

In `renderers/web_core/src/v0_9/catalog/types.ts`, `Catalog.fromJson` delegates directly to this loader:

```ts
static fromJson(catalogJson: Record<string, any>): Catalog<ComponentApi, FunctionApi> {
  return loadCatalogFromJson(catalogJson);
}
```

#### _Rationale_

- **Single source of truth:** Loading catalogs directly from JSON allows tools and renderers to consume official catalog files without maintaining separate hardcoded schema definitions.
- **Separation of concerns:** All JSON Schema parsing and AST transformation resides in `json_schema_loader.ts`. The `Catalog` class in `types.ts` remains a runtime container without leaking schema transformation details.
- **Encapsulation:** All internal AST helpers in `json_schema_loader.ts` remain module-private, exposing only `loadCatalogFromJson`.

---

### **2\. Dart code generation CLI (`dart/a2ui_cli`)**

#### _Implementation details_

The code generation CLI is implemented in Dart under `dart/a2ui_cli/`.

The generator consists of two stages:

- **Catalog analyzer (`lib/src/analyzer/catalog_analyzer.dart`):** Ingests raw catalog JSON schemas directly without external runtime dependencies. It parses component definitions, properties, default values, docstrings, enum variants, child slots, and required constraints into a normalized catalog model.
- **Python emitter (`lib/src/emitters/python/python_emitter.dart`):** Converts the analyzed catalog into a standalone Python file. It emits:
    - A clear banner comment identifying the file as auto-generated and displaying the catalog ID.
    - An auto-generated docstring note and `__a2ui_codegen__ = "dart/a2ui_cli"` constant.
    - `Literal[...]` type aliases for string enums.
    - Component builder classes decorated with `@dataclass(kw_only=True)` importing from `a2ui.builder.base`.
    - Function call factory helpers.
    - An explicit `__all__` symbol export list.

The command is executed as:

```sh
a2ui codegen --catalog <catalog_file> --out <output_path>
```

Or when running from source:

```sh
dart run bin/a2ui.dart codegen --catalog <catalog_file> --out <output_path>
```

#### _Rationale_

- **Build-time execution in Google monorepo:** Google's internal repository (Piper/Blaze) does not support Node-based systems well for build rules. Dart has native BUILD rule integration (`dart_binary`), allowing catalog code generation to run as a standard build-time step during Bazel/Blaze compilation.
- **Standalone binary distribution:** Dart compiles to self-contained native executables via AOT compilation (`dart compile exe`). Developers can download and run the CLI directly without needing Node.js, NPM, or the Dart SDK installed on their machines.
- **Straightforward cross-compilation on GitHub:** A standard GitHub Actions matrix workflow compiles native binaries across target operating systems (macOS x86_64/ARM64, Linux x86_64, Windows) using `dart compile exe`. Binaries are attached to GitHub Releases automatically.
- **Simple installation script:** An install script (such as `curl -fsSL https://raw.githubusercontent.com/a2ui-project/a2ui/main/scripts/install_cli.sh | sh`) inspects the host platform and architecture, fetches the corresponding binary archive from the latest GitHub Release, and places the executable into `~/.local/bin` or standard system paths.

---

### **3\. Python fluent builder API (`agent_sdks/python`)**

#### _Implementation details_

The fluent builder library resides in `agent_sdks/python/a2ui_agent/src/a2ui/builder/`:

- **`base.py`:** Defines the foundational classes:
    - `ComponentBuilderNode`: Base class for all component builders. Implements serialization, tree traversal, and child node identification.
    - `ExternalComponentBuilderNode`: Represents a component already existing on the surface, referenced by its string ID.
    - `DataBinding`: Encapsulates paths (`bind("/user/name")`).
    - `DynamicChildList`: Binds an array path to a template component node for repeating collections.
    - `Action`: Represents interactive events with name and payload dictionaries.
    - `Surface`: Container providing `.to_messages()` to produce `createSurface` and `updateComponents` protocol envelopes.
- **`catalogs/basic/`:** Houses the generated basic catalog classes:
    - `basic.py`: The single-file generated dataclasses and enums.
    - `__init__.py`: Re-exports all components for direct import from `a2ui.builder.catalogs.basic`.

#### _Automatic identifier assignment and tree flattening_

The A2UI protocol requires flat lists of components with explicit IDs, where parent containers reference children by string identifier. Manually managing IDs in nested Python code is verbose and error-prone.

The builder system automates this in two phases:

1. **ID assignment phase (`assign_ids`):** Recursively traverses the node tree. If a component has an explicit `id` set by the author, that ID is preserved. If omitted, sequential IDs (`comp_0`, `comp_1`, etc.) are assigned automatically.
2. **Serialization and flattening phase (`traverse_and_serialize`):** Serializes each node's properties. Any child `ComponentBuilderNode` referenced by a parent container is replaced by its assigned string ID in the parent's serialized dictionary. All serialized component dictionaries are collected into a flat list.

```py
# Authoring nested structures:
card = Card(child=Text(text="Hello"))

# Automatically serializes to flat A2UI protocol components:
# [
#   {"id": "comp_1", "component": "Text", "text": "Hello"},
#   {"id": "comp_0", "component": "Card", "child": "comp_1"}
# ]
```

#### _Rationale_

- **Decoupled architecture:** Moving the builder to `a2ui.builder` establishes it as a first-class SDK capability that can be used independently of macros or LLM inference formats.
- **Type safety and autocompletion:** Developers receive instant IDE validation for component property names and enum values.
- **Abstraction of protocol serialization:** Developers author nested UI trees in natural object notation without manually tracking string IDs or building flat component lists.

---

### **4\. Macro inference engine and execution lifecycle (`agent_sdks/python`)**

#### _Implementation details_

The macro execution engine resides in `agent_sdks/python/a2ui_agent/src/a2ui/inference_formats/experimental/macros/`:

- **`@A2uiMacro` decorator (`macro.py`):** Decorates Python functions. It uses `inspect.signature()` and parses docstrings to extract:
    - Macro identifier (function name).
    - Parameter names, types, and default values.
    - Parameter descriptions from docstrings.
    - Return type annotations.
- **`MacroInferenceFormat` (`format.py`):** Wraps an underlying format (such as `ExpressInferenceFormat`):
    - Appends macro signatures and docstrings to the system prompt rules.
    - Scans model output for macro calls (e.g. `@A2uiMacroName(arg="val")`).
    - Passes calls to `MacroProcessor`.
- **`MacroProcessor` (`processor.py`):** Manages registered macro functions:
    - Validates arguments against parameter signatures.
    - Invokes the Python function.
    - Converts the returned `ComponentBuilderNode` tree into A2UI `createSurface` and `updateComponents` messages.

#### _Rationale_

- **Token reduction:** Models output short macro tags instead of multi-line layout scaffolding, reducing generation latency and token usage.
- **Sensitive data isolation:** Backend functions can perform database queries and API calls on the server, injecting confidential data into the UI without placing those values into the model context.
- **Composable design:** `MacroInferenceFormat` wraps existing inference formats rather than replacing them, allowing macros to work alongside standard Express or direct JSON output.

---

### **5\. Community demo application (`samples/community/macros`)**

#### _Implementation details_

The sample application in `samples/community/macros/` provides an end-to-end demonstration:

- **`server.py`:** FastMCP server exposing macro definitions.
- **`macro_definitions.py`:** Defines concrete macros (`EconomicIndicatorCard`, `WeatherCard`, `ServerMetricSummary`) using the generated `a2ui.builder.catalogs.basic` catalog builder classes.
- **Web client:** Runs a client application with Lit and React renderers, verifying that macro expansions render correctly in the browser.

#### _Rationale_

- Provides a verifiable testbed for macro development.
- Serves as an executable reference implementation for developers building agents with A2UI macros.

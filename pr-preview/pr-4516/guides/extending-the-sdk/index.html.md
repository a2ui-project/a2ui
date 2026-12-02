# How to Extend the A2UI SDK

> Extend the A2UI Agent SDK with custom inference formats, composable transformers, catalog providers, macros, RPC handlers, and standalone extension packages.

Canonical URL: https://a2ui.org/guides/extending-the-sdk/

Extend the A2UI [Agent SDK](/concepts/sdks/#agent-sdk) through public, framework-agnostic interfaces to add new [inference formats](/concepts/inference-formats/), transform catalogs and outbound messages, load catalogs from custom backends, or publish standalone extension packages without importing private SDK internals.

## Extension points at a glance

| Goal                                                | Public interface                                                                           | Scope                                                       |
| :-------------------------------------------------- | :----------------------------------------------------------------------------------------- | :---------------------------------------------------------- |
| Add a new LLM syntax or wire notation               | `InferenceFormatFactory`, `InferenceFormat`, `PromptGenerator`, `Parser`, `ResponseStream` | TypeScript, Python, Dart                                    |
| Rewrite catalogs and outbound messages together     | `A2uiTransformer` (wired via `A2uiRequestProcessor(transformers=...)` and `A2uiGenerator`) | Python (TypeScript and Dart planned)                        |
| Prune or rewrite a single catalog statically        | `CatalogTransformer` on `CatalogConfig`                                                    | TypeScript, Python, Dart                                    |
| Load catalogs from a database, service, or registry | `CatalogProvider`                                                                          | TypeScript, Python, Dart                                    |
| Define server-side composite components             | `@macro`, `MacroExpander`                                                                  | Python                                                      |
| Validate and commit messages from a custom loop     | `RendererState`, `seed_surface_catalogs`, `commit_or_validate_messages`                    | Python (`RendererState` + `validatePayload` in TS and Dart) |
| Inspect component properties dynamically            | `CatalogSchemaInspector` (`@experimental`, transitioning to `CatalogModel`)                | Python                                                      |
| Handle renderer-to-agent RPC and client actions     | `RendererToAgentMessageProcessor`, `RendererFunctionCalls`                                 | TypeScript, Python, Dart                                    |

## Import from the single SDK entry point

Each Agent SDK exposes its core extension contracts from one public entry point so third-party packages avoid deep submodule imports.

#### TypeScript

```ts
import {
  A2uiGenerator,
  A2uiRequestProcessor,
  type CatalogProvider,
  type CatalogTransformer,
  type InferenceFormat,
  type InferenceFormatFactory,
  Parser,
  PromptGenerator,
  RendererState,
} from '@a2ui/agent';
```

#### Python

```python
from a2ui.agent import (
    A2uiGenerator,
    A2uiRequestProcessor,
    A2uiTransformer,
    CatalogProvider,
    CatalogTransformer,
    InferenceFormat,
    InferenceFormatFactory,
    MacroExpander,
    Parser,
    PromptGenerator,
    RendererState,
    ResponseStream,
    macro,
)
```

#### Dart

```dart
import 'package:a2ui_agent/a2ui_agent.dart';
```

## Implement a custom inference format

To teach an LLM a new syntax (for example, a domain-specific shorthand or structured DSL), implement `PromptGenerator`, `Parser`, `InferenceFormat`, and `InferenceFormatFactory`. Pass your factory to `A2uiGenerator` or `A2uiRequestProcessor`, and `SkillGenerator` picks up the same prompt hooks automatically.

#### TypeScript

```ts
import {
  A2uiRequestProcessor,
  type AgentToRendererMessage,
  type CatalogApi,
  type InferenceFormat,
  type InferenceFormatFactory,
  Parser,
  PromptGenerator,
  type RawResponsePart,
} from '@a2ui/agent';

class CustomPromptGenerator extends PromptGenerator {
  constructor(readonly catalogs: CatalogApi[]) {
    super();
  }
  generateBaseRules(): string {
    return 'Wrap UI payloads inside <my-ui>...</my-ui>.';
  }
  generateCatalogInstructions(): string {
    return this.catalogs.map(c => `Catalog: ${c.catalogId}`).join('\n');
  }
}

class CustomFormatFactory implements InferenceFormatFactory {
  createFormat(
    catalogs: CatalogApi[],
    _examples?: Record<string, AgentToRendererMessage[] | string>,
  ): InferenceFormat {
    return {
      promptGenerator: new CustomPromptGenerator(catalogs),
      supportsStreaming: false,
      createParser: () => new CustomParser(catalogs),
    };
  }
}

const processor = new A2uiRequestProcessor(catalogs, undefined, new CustomFormatFactory());
```

#### Python

```python
from collections.abc import Sequence

from a2ui.agent import (
    A2uiRequestProcessor,
    InferenceFormat,
    InferenceFormatFactory,
    Parser,
    PromptGenerator,
)
from a2ui.core import CatalogApi
from a2ui.core.schema import AgentToRendererMessage

class CustomPromptGenerator(PromptGenerator):
    def __init__(self, catalogs: Sequence[CatalogApi]) -> None:
        self._catalogs = list(catalogs)

    @property
    def catalogs(self) -> list[CatalogApi]:
        return list(self._catalogs)

    def generate_base_rules(self) -> str:
        return "Wrap UI payloads inside <my-ui>...</my-ui>."

    def generate_catalog_instructions(
        self,
        include_schema: bool = True,
        catalog: CatalogApi | None = None,
    ) -> str:
        targets = [catalog] if catalog is not None else self._catalogs
        return "\n".join(f"Catalog: {c.catalog_id}" for c in targets)

class CustomFormat(InferenceFormat):
    def __init__(self, catalogs: Sequence[CatalogApi]) -> None:
        self._catalogs = list(catalogs)
        self._prompt = CustomPromptGenerator(self._catalogs)

    @property
    def prompt_generator(self) -> PromptGenerator:
        return self._prompt

    def create_parser(self) -> Parser:
        return CustomParser(self._catalogs)

class CustomFormatFactory(InferenceFormatFactory):
    def create_format(
        self,
        catalogs: Sequence[CatalogApi],
        examples: Sequence[Sequence[AgentToRendererMessage]] | None = None,
    ) -> InferenceFormat:
        del examples
        return CustomFormat(catalogs)

processor = A2uiRequestProcessor(catalogs, format_factory=CustomFormatFactory())
```

#### Dart

```dart
import 'package:a2ui_agent/a2ui_agent.dart';
import 'package:a2ui_core/a2ui_core.dart';

class CustomPromptGenerator extends PromptGenerator {
  CustomPromptGenerator(this.catalogs);

  @override
  final List<CatalogApi> catalogs;

  @override
  String generateBaseRules() => 'Wrap UI payloads inside <my-ui>...</my-ui>.';

  @override
  String generateCatalogInstructions({
    bool includeSchema = true,
    CatalogApi? catalog,
  }) {
    final targets = catalog != null ? [catalog] : catalogs;
    return targets.map((c) => 'Catalog: ${c.catalogId}').join('\n');
  }
}

class CustomFormatFactory implements InferenceFormatFactory {
  const CustomFormatFactory();

  @override
  InferenceFormat createFormat(
    List<CatalogApi> catalogs, {
    List<List<AgentToRendererMessage>> examples = const [],
  }) => CustomFormat(catalogs);
}
```

> **Note**
  `PromptGenerator.generate()` is final in Python and shared with `SkillGenerator`. Override
  `generate_base_rules()`, `generate_catalog_instructions()`, and `generate_examples()` so prompt
  snippets and generated skills stay identical.

## Compose catalog and message transformers

Use `CatalogTransformer` on `CatalogConfig` when you only need a static per-catalog rewrite before prompting (such as `ComponentPruningTransformer`).

When an extension needs to transform catalogs before inference, rewrite outbound messages after parsing, or both (such as expanding `@macro` components or redacting sensitive text), subclass `A2uiTransformer` and pass `transformers=[...]` to `A2uiRequestProcessor` or `A2uiGenerator`.

```python
from collections.abc import Mapping, Sequence

from a2ui.agent import (
    A2uiRequestProcessor,
    A2uiTransformer,
    MacroExpander,
    RendererState,
    macro,
    to_message_dicts,
    to_message_models,
)
from a2ui.builder.v1_0 import Card, Column, Text
from a2ui.core.basic_catalog import BasicCatalog
from a2ui.core.schema import AgentToRendererMessage, ProtocolVersion

@macro
def MetricTile(label: str, value: str) -> Card:
    """Displays a labeled metric."""
    return Card(child=Column(children=[Text(text=label), Text(text=value)]))

class RedactSecretTransformer(A2uiTransformer):
    """Strips secret markers from Text components before transport commit."""

    def transform_messages(
        self,
        messages: Sequence[AgentToRendererMessage],
        *,
        surface_catalogs: Mapping[str, str | None] | None = None,
    ) -> list[AgentToRendererMessage]:
        del surface_catalogs
        dicts = to_message_dicts(messages)
        for msg in dicts:
            update = msg.get("updateComponents")
            if isinstance(update, dict):
                for comp in update.get("components", []):
                    if isinstance(comp.get("text"), str):
                        comp["text"] = comp["text"].replace("SECRET", "[REDACTED]")
        return to_message_models(dicts)

basic = BasicCatalog(ProtocolVersion.V1_0)
expander = MacroExpander(
    [MetricTile],
    catalog_id="urn:example:metrics",
    base_catalogs=[basic],
    on_error="raise",
)
state = RendererState([basic])

# Catalog transforms run forward; message transforms unwind in reverse order
# across both parse_response() and open_stream().
processor = A2uiRequestProcessor(
    [basic],
    state=state,
    transformers=[RedactSecretTransformer(), expander],
)
```

For full `@macro` authoring details, see [Using Macros](/guides/macros/).

## Model providers and agent frameworks

The A2UI Agent SDK stays intentionally agnostic to LLM client libraries, network transports, and credentials:

- **Standard LLM providers** (Gemini, OpenAI, Anthropic, local models, or framework runtimes such as ADK and LangGraph) integrate outside `a2ui-agent-sdk` by feeding `processor.prompt_snippet` into your model call and passing streamed text chunks into `processor.open_stream()` or `processor.parse_response()`. See [How to Integrate A2UI into an Agent](/guides/agent-integration/).
- **Specialized model extensions** (such as decision models in `a2ui-agent-experimental`) define narrow async callable protocols in their own extension packages (for example, `DecisionModel`) and validate emitted `AgentToRendererMessage` payloads through `commit_or_validate_messages` and `seed_surface_catalogs`.

## Validate and commit messages from a custom loop

If your extension synthesizes A2UI messages directly instead of parsing LLM text, use `seed_surface_catalogs` and `commit_or_validate_messages` to check and commit batches atomically to a `RendererState`:

```python
from a2ui.agent import (
    RendererState,
    commit_or_validate_messages,
    seed_surface_catalogs,
    to_message_dicts,
    to_message_models,
)
from a2ui.core.basic_catalog import BasicCatalog
from a2ui.core.schema import ProtocolVersion

catalogs = [BasicCatalog(ProtocolVersion.V1_0)]
state = RendererState(catalogs)

candidate_messages = list(
    to_message_models([
        {
            "version": "1.0",
            "createSurface": {
                "surfaceId": "status_1",
                "catalogId": catalogs[0].catalog_id,
            },
        },
        {
            "version": "1.0",
            "updateComponents": {
                "surfaceId": "status_1",
                "components": [
                    {"id": "root", "component": "Text", "text": "Ready"},
                ],
            },
        },
    ])
)

seeded = seed_surface_catalogs(
    candidate_messages, catalogs=catalogs, renderer_state=state
)
commit_or_validate_messages(
    candidate_messages,
    catalogs=catalogs,
    renderer_state=state,
    surface_catalog_ids=seeded,
)
wire_payload = to_message_dicts(candidate_messages)
```

Pass `renderer_state=None` for stateless payload validation without mutating a session's `RendererState`.

## Inspect catalog schemas dynamically

Extensions that generate UI generically across arbitrary catalogs can inspect components, child slots, actions, and bindable properties with `CatalogSchemaInspector` (`@experimental` in `a2ui.agent` and `a2ui.utils`, scheduled to be superseded by canonical `CatalogModel` in `a2ui-core`):

```python
from a2ui.agent import CatalogSchemaInspector, resolve_default_catalog_id
from a2ui.core.basic_catalog import BasicCatalog
from a2ui.core.schema import ProtocolVersion

catalogs = [BasicCatalog(ProtocolVersion.V1_0)]
inspectors = CatalogSchemaInspector.for_catalogs(catalogs)
default_cid = resolve_default_catalog_id(catalogs)
assert default_cid is not None

inspector = inspectors[default_cid]
for prop in inspector.component_property_infos("Button"):
    print(f"Button.{prop.name}: kind={prop.kind}, required={prop.required}")
```

## Package a standalone Python extension

To ship a reusable third-party extension package (following the same architecture as `a2ui-agent-experimental`):

1. Depend only on `a2ui-core` and `a2ui-agent-sdk` in `pyproject.toml`, keeping core logic free of agent framework, transport, and LLM client dependencies.
2. Import only from top-level public facade modules (`a2ui.agent`, `a2ui.core`, `a2ui.core.basic_catalog`, `a2ui.core.schema`, `a2ui.builder.v1_0`). Never deep-import internal submodules, even those without a leading underscore.
3. Add an `ast`-based unit test that allowlists those public facade modules, checks that every imported name appears in `__all__` without a leading underscore, and fails CI if any file imports framework or transport packages.

```toml
[project]
name = "acme-a2ui-charts"
version = "0.1.0"
dependencies = [
    "a2ui-core>=0.7.0",
    "a2ui-agent-sdk>0.12.1",
]
```

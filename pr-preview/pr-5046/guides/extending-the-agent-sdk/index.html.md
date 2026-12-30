# How to Extend the A2UI Agent SDK

> Extend the A2UI Agent SDK with custom inference formats, catalog transformers, catalog providers, macros, RPC handlers, and standalone extension packages.

Canonical URL: https://a2ui.org/guides/extending-the-agent-sdk/

Extend the A2UI [Agent SDK](https://a2ui.org/concepts/sdks/#agent-sdk) through public, framework-agnostic interfaces to add new [inference formats](https://a2ui.org/concepts/inference-formats/), transform catalogs, load catalogs from custom backends, or publish standalone extension packages without importing private SDK internals.

Published extensions are listed on [Agent SDK Extensions](https://a2ui.org/ecosystem/extensions/). The first one, `a2ui-agent-experimental`, uses these extension points to build screens with decision models; see [How to Use Decision Models with A2UI](https://a2ui.org/guides/decision-models/).

## Extension points at a glance

| Goal                                                   | Public interface                                                                                                                                                                                       | Scope                    |
| :----------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :----------------------- |
| Add a new LLM syntax or wire notation                  | `InferenceFormatFactory`, `InferenceFormat`, `PromptGenerator`, `Parser`, `ResponseStream`                                                                                                             | TypeScript, Python, Dart |
| Compile Express DSL templates directly                 | `ExpressCompiler` (root entry point in TypeScript and Dart; `a2ui.inference_formats.express` in Python)                                                                                                | TypeScript, Python, Dart |
| Prune or rewrite a catalog before prompting/validation | `CatalogTransformer` on `CatalogConfig`                                                                                                                                                                | TypeScript, Python, Dart |
| Load catalogs from a database, service, or registry    | `CatalogProvider`                                                                                                                                                                                      | TypeScript, Python, Dart |
| Define server-side composite components                | `@macro`, `MacroExpander`                                                                                                                                                                              | Python                   |
| Validate and commit messages from a custom loop        | `RendererState.commit`, `RendererState.surfaceCatalogs` (`surface_catalogs`), `validatePayload` (`validate_payload`)                                                                                   | TypeScript, Python, Dart |
| Inspect component properties dynamically               | `CatalogSchemaInspector`, `resolveDefaultCatalogId` (`@a2ui/agent/experimental`, `a2ui.utils.experimental`, `package:a2ui_agent/experimental.dart`, interim until `CatalogModel` lands in `a2ui-core`) | TypeScript, Python, Dart |
| Handle renderer-to-agent RPC and client actions        | `RendererToAgentMessageProcessor`, `RendererFunctionCalls`                                                                                                                                             | TypeScript, Python, Dart |

## Import from the single SDK entry point

Each Agent SDK exposes its core extension contracts from one public entry point so third-party packages avoid deep submodule imports.

#### TypeScript

```ts
import {
  A2uiGenerator,
  A2uiRequestProcessor,
  type CatalogProvider,
  type CatalogTransformer,
  ExpressCompiler,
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

To teach an LLM a new syntax (for example, a domain-specific shorthand or structured DSL), implement `PromptGenerator`, `Parser`, `InferenceFormat`, and `InferenceFormatFactory`. Pass your factory to `A2uiGenerator` or `A2uiRequestProcessor`, or pass the `InferenceFormat` your factory creates to `SkillGenerator` so generated skills reuse the same prompt hooks.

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
} from '@a2ui/agent';

// Implement Parser (compile, decompile, wrap, unwrap, etc.) for your syntax.
declare function createCustomParser(catalogs: CatalogApi[]): Parser;
declare const catalogs: CatalogApi[];

class CustomPromptGenerator extends PromptGenerator {
  constructor(catalogs: CatalogApi[]) {
    super(catalogs);
  }
  generateBaseRules(): string {
    return 'Wrap UI payloads inside <my-ui>...</my-ui>.';
  }
  protected renderCatalogInstructions(catalog: CatalogApi): string {
    return `Catalog: ${catalog.id}`;
  }
  protected renderExamples(_catalog: CatalogApi): string {
    return '';
  }
}

class CustomFormatFactory implements InferenceFormatFactory {
  createFormat(
    catalogs: CatalogApi[],
    _examples?: Record<string, AgentToRendererMessage[] | string>,
  ): InferenceFormat {
    return {
      promptGenerator: new CustomPromptGenerator(catalogs),
      createParser: () => createCustomParser(catalogs),
    };
  }
}

const processor = new A2uiRequestProcessor(catalogs, undefined, new CustomFormatFactory());
```

#### Python

```python
from collections.abc import Mapping, Sequence
from typing import Any

from a2ui.agent import (
    A2uiRequestProcessor,
    InferenceFormat,
    InferenceFormatFactory,
    Parser,
    PromptGenerator,
    RawResponsePart,
)
from a2ui.core import CatalogApi
from a2ui.core.basic_catalog import BasicCatalog
from a2ui.core.schema import AgentToRendererMessage, ProtocolVersion

class CustomParser(Parser):
    """Subclass Parser and implement its six abstract members."""

    def __init__(self, catalogs: Sequence[CatalogApi]) -> None:
        self._catalogs = list(catalogs)

    @property
    def catalogs(self) -> list[CatalogApi]:
        return list(self._catalogs)

    def has_format_content(self, content: str, complete: bool = False) -> bool:
        raise NotImplementedError()

    def wrap(self, blocks: Sequence[RawResponsePart]) -> str:
        raise NotImplementedError()

    def unwrap(self, content: str) -> list[RawResponsePart]:
        raise NotImplementedError()

    def compile(
        self, format_content: str, *, is_final: bool = True
    ) -> Sequence[AgentToRendererMessage | Mapping[str, Any]]:
        raise NotImplementedError()

    def decompile(self, a2ui_payload: Sequence[AgentToRendererMessage]) -> str:
        raise NotImplementedError()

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
        del include_schema
        targets = [catalog] if catalog is not None else self._catalogs
        return "\n".join(f"Catalog: {c.catalog_id}" for c in targets)

    def generate_examples(
        self,
        catalog: CatalogApi | None = None,
        validate: bool = False,
    ) -> str:
        del catalog, validate
        return ""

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

catalogs: list[CatalogApi] = [BasicCatalog(ProtocolVersion.V1_0)]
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
  String generateCatalogInstructions({CatalogApi? catalog}) {
    final targets = catalog != null ? [catalog] : catalogs;
    return targets.map((c) => 'Catalog: ${c.id}').join('\n');
  }

  @override
  String generateExamples({CatalogApi? catalog}) => '';
}

class CustomFormat implements InferenceFormat {
  CustomFormat(this.catalogs)
    : promptGenerator = CustomPromptGenerator(catalogs);

  final List<CatalogApi> catalogs;

  @override
  final PromptGenerator promptGenerator;

  @override
  Parser createParser() => throw UnimplementedError('Return your Parser');
}

class CustomFormatFactory implements InferenceFormatFactory {
  const CustomFormatFactory();

  @override
  InferenceFormat createFormat(
    List<CatalogApi> catalogs, {
    List<List<AgentToRendererMessage>> examples = const [],
  }) => CustomFormat(catalogs);
}

// Wire the factory into A2uiRequestProcessor:
// final processor = A2uiRequestProcessor(
//   activeCatalogs: catalogs,
//   formatFactory: const CustomFormatFactory(),
// );
```

> **Note**
  `SkillGenerator` calls the per-section prompt hooks directly, so overriding `generate()` diverges from generated skills:

- **TypeScript**: `generate()` is concrete; override `generateBaseRules()`, `renderCatalogInstructions(catalog)`, and `renderExamples(catalog)`.
- **Python**: `generate()` is `@final`; override `generate_base_rules()`, `generate_catalog_instructions()`, and `generate_examples()`.
- **Dart**: `generate()` is `@nonVirtual`; override `generateBaseRules()`, `generateCatalogInstructions()`, and `generateExamples()`.

## Transform catalogs and define macros

Use `CatalogTransformer` on `CatalogConfig` when you need to rewrite or prune a catalog at runtime before prompting and validation (such as `ComponentPruningTransformer` or `FunctionPruningTransformer`). The transformed catalog is computed once per `CatalogConfig` and reused across requests.

For server-side composite components authored with `@macro` and expanded with `MacroExpander`, see [Using Macros](https://a2ui.org/guides/macros/).

## Model providers and agent frameworks

The A2UI Agent SDK stays intentionally agnostic to LLM client libraries, network transports, and credentials:

- **Standard LLM providers** (Gemini, OpenAI, Anthropic, local models, or framework runtimes such as ADK and LangGraph) integrate outside `a2ui-agent-sdk` by feeding `processor.prompt_snippet` into your model call and feeding streamed text chunks into the `ResponseStream` returned by `processor.open_stream()` (or passing a complete response to `processor.parse_response()`). The snake_case names below follow the Python SDK; TypeScript and Dart expose camelCase equivalents. See [How to Integrate A2UI into an Agent](https://a2ui.org/guides/agent-integration/).
- **Specialized model extensions** (such as custom planner or decision-model packages) define narrow async callable protocols in their own extension packages and validate emitted `AgentToRendererMessage` payloads through `RendererState.commit` or `validate_payload` (`validatePayload` in TypeScript and Dart).

## Validate and commit messages from a custom loop

If your extension synthesizes A2UI messages directly (for example from a structured template or `ExpressCompiler`) instead of parsing LLM text, use `RendererState.commit` to validate and commit batches atomically and inspect tracked surfaces with `surfaceCatalogs` (`surface_catalogs` in Python). For stateless validation without mutating a session's `RendererState`, call `validatePayload` (`validate_payload` in Python).

#### TypeScript

```ts
import {
  type AgentToRendererMessage,
  type CatalogApi,
  ExpressCompiler,
  RendererState,
  validatePayload,
} from '@a2ui/agent';

declare const catalogs: CatalogApi[];

const compiler = new ExpressCompiler(catalogs);
const candidateMessages: AgentToRendererMessage[] = compiler.compile(
  'root = Text("Ready")',
  'status_1',
);

const state = new RendererState(catalogs);
const touched = state.commit(candidateMessages);
console.log(touched, state.surfaceCatalogs);

// Or validate statelessly without mutating state:
validatePayload(catalogs, candidateMessages);
```

#### Python

```python
from a2ui.agent import (
    RendererState,
    to_message_dicts,
    to_message_models,
    validate_payload,
)
from a2ui.core.basic_catalog import BasicCatalog
from a2ui.core.schema import ProtocolVersion

catalogs = [BasicCatalog(ProtocolVersion.V1_0)]
state = RendererState(catalogs)

candidate_messages = to_message_models([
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

touched = state.commit(candidate_messages)
print(touched, state.surface_catalogs)
wire_payload = to_message_dicts(candidate_messages)

# Or validate statelessly without mutating state:
validate_payload(catalogs, candidate_messages)
```

#### Dart

```dart
import 'package:a2ui_agent/a2ui_agent.dart';
import 'package:a2ui_core/a2ui_core.dart';

void commitStatus(List<CatalogApi> catalogs) {
  final compiler = ExpressCompiler(catalogs);
  final List<AgentToRendererMessage> candidateMessages = compiler.compile(
    'root = Text("Ready")',
    surfaceId: 'status_1',
  );

  final state = RendererState(catalogs);
  final List<String> touched = state.commit(candidateMessages);
  print('$touched ${state.surfaceCatalogs}');

  // Or validate statelessly without mutating state:
  validatePayload(catalogs, candidateMessages);
}
```

## Inspect catalog schemas dynamically

Extensions that generate UI generically across arbitrary catalogs can inspect components, child slots, actions, and bindable properties with `CatalogSchemaInspector` and `resolveDefaultCatalogId` (`resolve_default_catalog_id` in Python). These experimental helpers are exported from each SDK's opt-in experimental entry point and are interim APIs until canonical `CatalogModel` lands in `a2ui-core`.

#### TypeScript

```ts
import {type CatalogApi} from '@a2ui/agent';
import {CatalogSchemaInspector, resolveDefaultCatalogId} from '@a2ui/agent/experimental';

declare const catalogs: CatalogApi[];

const inspectors = CatalogSchemaInspector.forCatalogs(catalogs);
const defaultCid = resolveDefaultCatalogId(catalogs);
if (defaultCid !== null) {
  const inspector = inspectors.get(defaultCid)!;
  for (const prop of inspector.componentPropertyInfos('Button')) {
    console.log(`Button.${prop.name}: kind=${prop.kind}, required=${prop.required}`);
  }
}
```

#### Python

```python
from a2ui.core.basic_catalog import BasicCatalog
from a2ui.core.schema import ProtocolVersion
from a2ui.utils.experimental import CatalogSchemaInspector, resolve_default_catalog_id

catalogs = [BasicCatalog(ProtocolVersion.V1_0)]
inspectors = CatalogSchemaInspector.for_catalogs(catalogs)
default_cid = resolve_default_catalog_id(catalogs)
assert default_cid is not None

inspector = inspectors[default_cid]
for prop in inspector.component_property_infos("Button"):
    print(f"Button.{prop.name}: kind={prop.kind}, required={prop.required}")
```

#### Dart

```dart
import 'package:a2ui_agent/experimental.dart';
import 'package:a2ui_core/a2ui_core.dart';

void inspectButtons(List<CatalogApi> catalogs) {
  final Map<String, CatalogSchemaInspector> inspectors =
      CatalogSchemaInspector.forCatalogs(catalogs);
  final String? defaultCid = resolveDefaultCatalogId(catalogs);
  if (defaultCid != null) {
    final CatalogSchemaInspector inspector = inspectors[defaultCid]!;
    for (final PropertyInfo prop in inspector.componentPropertyInfos('Button')) {
      print('Button.${prop.name}: kind=${prop.kind.name}, required=${prop.required}');
    }
  }
}
```

## Package a standalone Python extension

To ship a reusable third-party extension package:

1. Depend only on `a2ui-core` and `a2ui-agent-sdk` in `pyproject.toml`, keeping core logic free of agent framework, transport, and LLM client dependencies.
2. Import only from top-level public facade modules (`a2ui.agent`, `a2ui.constants`, `a2ui.core`, `a2ui.core.basic_catalog`, `a2ui.core.schema`, `a2ui.builder.v1_0`, `a2ui.inference_formats.express`, and `a2ui.utils.experimental` for opt-in experimental schema inspection). Never deep-import internal submodules, even those without a leading underscore.
3. Enforce the boundary in CI with Ruff's `[tool.ruff.lint.flake8-tidy-imports.banned-api]` (banning internal `a2ui.*` submodules and any agent framework or transport imports in your core package).

```toml
[project]
name = "acme-a2ui-charts"
version = "0.1.0"
dependencies = [
    "a2ui-core>=0.8.0,<0.9.0",
    "a2ui-agent-sdk>=0.14.0,<0.15.0",
]
```

## List your extension

When your package is published, add it to [Agent SDK Extensions](https://a2ui.org/ecosystem/extensions/#list-your-extension) so other developers can find it.

---
name: a2ui_agent
type: module
description: Agent SDK specification for catalog management, prompt engineering, parsing, and payload validation.
---

# Agent SDK Development Guide

This document describes the architecture of an A2UI Agent SDK. The design separates concerns into distinct layers to follow a similar structure for consistency across languages, providing a streamlined developer experience for building AI agents that generate rich UI.

The Agent SDK is responsible for:

- **Catalog management**
- **Capability negotiation**
- **Prompt engineering**
- **Response parsing**
- **Payload validation**
- **Transport packaging**

It enables Large Language Models (LLMs) and autonomous agents to understand available UI capabilities and ensures that generated UI payloads conform strictly to negotiated specification contracts before transmission to client renderers.

---

## 1. Unified Architecture Overview

The Agent SDK architecture introduces a clear separation between **low-level single-responsibility primitives** and a **high-level application manager facade**:

```mermaid
graph TD
    Facade["High-Level Application Facade<br/>(A2uiGenerator / A2uiRequestProcessor)"]
    Transformers["Catalog Transformers<br/>(Component / Function Allowlist Rules)"]
    Formats["Inference Formats<br/>(DirectJson / Express / More to be added)"]
    Parsers["Parser Engine<br/>(wrap, unwrap, compile, decompile, parse_response, open_stream)"]
    CoreModels["Core Data Models & Validation<br/>(a2ui_core Catalog, MessageProcessor & PayloadValidator)"]

    Facade --> Transformers
    Facade --> Formats
    Facade --> Parsers
    Transformers --> CoreModels
    Formats --> CoreModels
    Parsers --> CoreModels
```

1. **Decoupled Primitive Layer**:
   - **Catalog Representation**: Directly uses canonical `Catalog` models from `a2ui_core`, as the schema-only `CatalogApi`.
   - **Catalog Transformers**: Standalone rule sets (`CatalogTransformer`, `ComponentPruningTransformer`, `FunctionPruningTransformer`) for filtering component definitions and function signatures from pristine catalogs.
   - **Inference Formats**: Strategy facades (`InferenceFormat`, `InferenceFormatFactory`) pairing format-specific prompt generators (`PromptGenerator`) and parsers (`Parser`). Supported strategies include `DirectJsonFormat` and `ExpressFormat`.
   - **Prompt Generators**: Format builders consuming transformed catalogs and prompt examples to generate system instruction snippets.
   - **Parsers**: Response extraction engines performing tag detection (`has_format_content`), tag unwrapping (`unwrap`) and wrapping (`wrap`), syntax compilation (`compile`) and decompilation (`decompile`). A format whose notation can be read incrementally also opens a `ResponseStream` that reads a response chunk by chunk (`open_stream`).
   - **Validation Layer**: Reaches `a2ui_core` validation through `MessageProcessor`, which holds every active catalog, resolves each item to the catalog it belongs to, and delegates the item to that catalog's `PayloadValidator`. Protocol version branching (`v0_8`, `v0_9`, `v0_9_1`, `v1_0`) is handled by the core version adapters.
2. **Encapsulated Application Processor**:
   - `CatalogConfig`: Configuration dataclass pairing a resolved `Catalog` with the custom transformers to apply to it. A `CatalogProvider` (`FileSystemCatalogProvider`, `InMemoryCatalogProvider`) is how a catalog document becomes that `Catalog`, but the config holds the result rather than the provider.
   - `A2uiGenerator`: Agent-level lifecycle manager holding supported `CatalogConfig`s, generating pre-negotiated `A2uiRequestProcessor` instances per renderer capability signature.
   - `A2uiRequestProcessor`: Central processor facade object unifying multi-catalog capability resolution (`resolve_catalogs`), system prompt snippet rendering, turn-scoped parser creation, and response validation.

---

## 2. Directory & Package Structure

All SDK implementations of `a2ui_agent` must maintain a standardized directory layout similar to the Python SDK under `python/a2ui_agent/`.

```
a2ui_agent/
├── processor/                 # High-level application facade package
│   ├── catalog_config         # CatalogConfig structure for catalog registration
│   ├── processor              # A2uiRequestProcessor facade implementation
│   ├── generator              # A2uiGenerator class
│   └── catalog_providers      # Catalog provider classes
├── inference_format           # Abstract InferenceFormat & InferenceFormatFactory facades
├── inference_formats/         # Concrete inference format strategy implementations
│   ├── direct_json/           # Self-contained Direct JSON format package
│   │   ├── format             # DirectJsonFormat, DirectJsonFormatFactory
│   │   ├── prompt_generator   # DirectJsonPromptGenerator
│   │   └── parser             # DirectJsonParser class, including open_stream streaming
│   └── express/               # Self-contained Express DSL format package
│       ├── format             # ExpressFormat, ExpressFormatFactory
│       ├── compiler           # ExpressCompiler class
│       ├── decompiler         # ExpressDecompiler class
│       ├── parser             # ExpressParser class
│       ├── response_stream    # ExpressResponseStream class
│       └── prompt_generator   # ExpressPromptGenerator class
├── parser/                    # Common Parser contracts and data structures
│   ├── parser                 # Abstract Parser base class
│   └── response_part          # RawResponsePart, RawA2uiPart, TextPart, A2uiPart data structures
├── prompt/                    # Prompt Generation contracts
│   └── generator              # Abstract PromptGenerator base class
├── catalog_transformers/      # Catalog and Protocol Transformers
│   ├── base                   # Abstract CatalogTransformer class
│   └── pruning                # ComponentPruningTransformer, FunctionPruningTransformer
└── utils/                     # Utility helpers layer
    ├── catalog_resolver       # resolve_catalogs capability resolution function
    ├── renderer_capabilities  # read_renderer_capabilities transport metadata helper
    └── renderer_state         # RendererState and validate_payload helpers
```

---

## 3. Interface Specification

### A. Catalog Representation & Catalog Transformers

The Agent SDK uses `a2ui.core.Catalog` directly as the canonical model representing component definitions, function signatures, and theme schemas.

An agent describes and validates renderer functions without running them, so every catalog it loads, negotiates, prompts with, or validates against is a [`CatalogApi`](a2ui_core.blueprint.md#catalogapi), the core name for `Catalog[ComponentApi, FunctionApi]` (whose `functions` may include `AgentFunction` entries with agent-side handlers when the optional [`agent_functions`](../features/agent_functions.blueprint.md) feature is implemented). Catalog transformers are the exception: they stay generic over the component and function types, so the same rules can also prune a catalog that carries implementations.

#### `CatalogTransformer`

Abstract base interface for transformation rules applied to catalog schemas prior to prompt engineering and payload validation.

```python
TComponent = TypeVar("TComponent", bound=ComponentApi)
TFunction = TypeVar("TFunction", bound=FunctionApi)

class CatalogTransformer(ABC):
    """Abstract base interface for transformation rules applied to catalog schemas."""

    @abstractmethod
    def transform(
        self, catalog: Catalog[TComponent, TFunction]
    ) -> Catalog[TComponent, TFunction]:
        """Transforms a Catalog into a modified Catalog of the same component and function types."""
        pass
```

#### `ComponentPruningTransformer`

Prunes catalog component definitions to an allowlist of allowed components.

```python
class ComponentPruningTransformer(CatalogTransformer):
    """Prunes catalog component definitions to an allowlist of allowed components."""

    def __init__(self, allowed_components: Sequence[str]):
        self.allowed_components = set(allowed_components)

    def transform(
        self, catalog: Catalog[TComponent, TFunction]
    ) -> Catalog[TComponent, TFunction]:
        """Returns a new Catalog filtered to only include components in allowed_components."""
        pass
```

#### `FunctionPruningTransformer`

Prunes catalog function definitions to an allowlist of allowed renderer-side validation rules and logic functions.

```python
class FunctionPruningTransformer(CatalogTransformer):
    """Prunes catalog function definitions to an allowlist of allowed functions."""

    def __init__(self, allowed_functions: Sequence[str]):
        self.allowed_functions = set(allowed_functions)

    def transform(
        self, catalog: Catalog[TComponent, TFunction]
    ) -> Catalog[TComponent, TFunction]:
        """Returns a new Catalog filtered to only include functions in allowed_functions."""
        pass
```

---

### B. Prompt Generation Layer (`a2ui.prompt`)

#### `PromptGenerator`

Abstract base class for constructing system prompt instruction snippets across inference formats.

Application code gets a prompt generator from `InferenceFormat.prompt_generator` and renders it with `generate()`. What a generator is built from (catalogs, examples, format-specific options) belongs to each format's constructor rather than to the shared interface.

A format implements the abstract `catalogs` property and three hooks, and never overrides `generate()`:

- `generate_base_rules()`: what every catalog shares, rendered once: the syntax contract, grammar and sentinel tags, plus any protocol schemas the format shows the model (Direct JSON's agent-to-renderer and common types schemas).
- `generate_catalog_instructions(include_schema, catalog)`: the component and function signatures or schemas of one catalog, or of every catalog in `catalogs` when `catalog` is omitted.
- `generate_examples(catalog, validate)`: the formatted example turns for one catalog, or for every catalog when `catalog` is omitted.

`generate()` is final and returns `assemble_instructions(self)`, the same function `SkillGenerator` builds a monolithic skill's body with, so a prompt snippet and a monolithic skill for the same catalogs have the same body. The per-format generator classes are not part of the public API: callers reach them through `InferenceFormat.prompt_generator`, and a third-party format subclasses `PromptGenerator` directly.

Every format's generator renders the prompt example turns it is given in the order given. Each turn is the list of `AgentToRendererMessage` objects making it up. An example carries no label of its own: what the model learns from it is the payload, so a description would be the prompt author's prose rather than part of the contract.

A generator lists only agent-callable functions as `callRendererFunction` targets (see [Agent-callable functions](#agent-callable-functions)).

```python
EXAMPLES_HEADING = "### Examples:\n\n"

class PromptGenerator(ABC):
    """Abstract base class for format-specific prompt generators."""

    @property
    @abstractmethod
    def catalogs(self) -> list[CatalogApi]:
        """The catalogs the generator describes, in order."""

    def generate_base_rules(self) -> str:
        """Renders what every catalog shares: syntax rules, sentinel tags, shared schemas."""
        return ""

    def generate_catalog_instructions(
        self, include_schema: bool = True, catalog: CatalogApi | None = None
    ) -> str:
        """Renders one catalog's signatures or schemas, or every catalog's when omitted."""
        return ""

    def generate_examples(
        self, catalog: CatalogApi | None = None, validate: bool = False
    ) -> str:
        """Renders one catalog's example turns, or every catalog's when omitted."""
        return ""

    @final
    def generate(self) -> str:
        """Renders the prompt snippet. The caller adds its own role and workflow text."""
        return assemble_instructions(self)


def assemble_instructions(
    generator: PromptGenerator, catalogs: Sequence[CatalogApi] | None = None
) -> str:
    """Joins the hooks' output for some catalogs (default: the generator's own).

    The text is the base rules, then the catalog instructions, then the examples
    under EXAMPLES_HEADING, separated by blank lines; sections that render nothing
    are left out.

    - For the generator's own catalogs, the catalog instructions and examples come
      from one call each with no catalog, so a format can render what its catalogs
      share once. The result is cached per generator, which is treated as
      immutable once built.
    - For any other catalogs, each catalog's instructions and examples are rendered
      on their own and joined, and examples a catalog repeats are added once.
    """
```

---

### C. Common Parser Package (`a2ui.parser`)

#### Response Part Structures

```python
@dataclass
class TextPart:
    """Represents extracted conversational text from an LLM response.

    Attributes:
        text: The conversational text content intended for user display.
    """
    text: str

@dataclass
class RawA2uiPart:
    """Represents an uncompiled A2UI format content block extracted from an LLM response.

    Attributes:
        a2ui_raw: The raw uncompiled format content string (e.g., raw XML/DSL/JSON).
    """
    a2ui_raw: str

@dataclass
class RawResponsePart:
    """Represents an uncompiled token from an LLM response stream.

    Attributes:
        part: The underlying content, either conversational TextPart or uncompiled RawA2uiPart.
        is_final: Whether this part is complete/closed (not truncated during streaming).
    """
    part: Union[TextPart, RawA2uiPart]
    is_final: bool = True

@dataclass
class A2uiPart:
    """Represents extracted and compiled A2UI payload messages.

    Attributes:
        a2ui: List of validated AgentToRendererMessage objects to deliver to client renderers.
    """
    a2ui: list[AgentToRendererMessage]

ResponsePart = Union[TextPart, A2uiPart]
```

#### `Parser`

Base interface for response parsers across all inference format strategies.

A parser knows only its own format. It reads its own sentinel tags and treats everything else in a response as conversational text, including a block in another format's tags: a model that shows the other notation in prose has written text, not a payload, and adding a format must not require changing the parsers of the existing ones.

```python
class Parser(ABC):
    """Abstract base class for response parsers.

    Responsible for tokenizing LLM output streams, unwrapping format tags, and compiling raw format
    expressions into standard A2UI payload messages.
    """

    @abstractmethod
    def has_format_content(self, content: str, complete: bool = False) -> bool:
        """Reports whether the content carries a block written in this format.

        A caller uses this to decide whether a response is this format's business at all,
        without paying for a parse. It tokenizes blocks without compiling. Another format's
        tags do not count. A block recovered by `unwrap` when its opening sentinel tag was
        omitted (closed by this format's closing tag) also counts as a complete block.

        Args:
            content: Raw string response emitted by the LLM, possibly partial.
            complete: Whether to require a closed block. False matches an opening tag on
                its own, which is what a streaming caller needs to know it has started
                receiving a payload.

        Returns:
            True when the content carries a block belonging to this format.
        """
        pass

    @abstractmethod
    def wrap(self, blocks: Sequence[RawResponsePart]) -> str:
        """Converts a sequence of RawResponseParts to a string, adding enclosing tags or markers around each raw A2UI section and concatenating conversational text parts."""
        pass

    @abstractmethod
    def unwrap(self, content: str) -> list[RawResponsePart]:
        """Tokenizes the LLM response into an ordered list of RawResponsePart objects, extracting raw format content between sentinel tags while preserving chronological order.

        Content outside this format's sentinel tags, including another format's tags, is a TextPart.
        Markdown fences and backticks wrapping inline-code sentinel tags are stripped from block
        edges, and a closing tag on a single-line comment line closes the block.
        If the model omits the opening sentinel tag but emits a closing sentinel tag after a fenced
        block or a line that begins a format payload, at most one such block is recovered in
        one-shot unwrapping (streaming parsers require the opening sentinel tag).

        Args:
            content: Raw string response emitted by the LLM.

        Returns:
            An ordered list of RawResponsePart objects representing alternating slices of
            conversational text and cleaned format payload blocks.
        """
        pass

    @abstractmethod
    def compile(self, format_content: str) -> list[AgentToRendererMessage]:
        """Compiles a raw format content string into a list of validated A2UI message structures.

        Compile-time repairs tolerate stray unescaped line breaks inside object keys,
        identifier/reference properties, at single-line string edges, and in data paths or
        split identifiers when the joined name resolves.

        Args:
            format_content: The uncompiled raw payload string (e.g. raw JSON or DSL expression).

        Returns:
            List of compiled AgentToRendererMessage objects.
        """
        pass

    @abstractmethod
    def decompile(self, a2ui_payload: Sequence[AgentToRendererMessage]) -> str:
        """Decompiles structured A2UI payload messages into this format's raw notation.

        Args:
            a2ui_payload: List of AgentToRendererMessage objects to convert to raw format text.

        Returns:
            Raw format content string representing the messages.
        """
        pass

    def parse_response(self, content: str, wrapped: bool = True) -> list[ResponsePart]:
        """Generic non-streaming response parsing. Unwraps raw LLM text and compiles valid A2UI payloads,
        preserving the exact chronological order of conversational text and A2UI payload blocks.

        Args:
            content: Complete raw text response emitted by the LLM.
            wrapped: Whether the output is expected to be wrapped inside format sentinel tags.

        Returns:
            List of ResponsePart objects (TextPart / A2uiPart).
        """
        if wrapped:
            parts = self.unwrap(content)
            result: list[ResponsePart] = []
            for raw_part in parts:
                if isinstance(raw_part.part, TextPart):
                    result.append(raw_part.part)
                elif isinstance(raw_part.part, RawA2uiPart):
                    compiled = self.compile(raw_part.part.a2ui_raw)
                    result.append(A2uiPart(a2ui=compiled))
            return result
        return [A2uiPart(a2ui=self.compile(content))]

    @property
    def supports_streaming(self) -> bool:
        """Whether this parser can read a response incrementally through open_stream.

        Direct JSON and Express both stream incrementally: Direct JSON heals partial JSON
        objects as they arrive, and Express compiles complete top-level statements and
        heals progressive string literals as chunks arrive. A parser that returns False
        here buffers the response and is parsed whole through parse_response.
        """
        return False

    def open_stream(
        self,
        *,
        wrapped: bool = True,
        state: Optional[RendererState] = None,
        after_rejected_block: Literal["end", "continue"] = "end",
    ) -> ResponseStream:
        """Opens a stream that reads one response chunk by chunk.

        Implemented only by parsers whose supports_streaming is True. The default refuses,
        so that a caller handed a non-streaming parser fails at the call rather than
        silently receiving nothing.

        Args:
            wrapped: False if the whole response is one block, without tags.
            state: The renderer state to check the messages against and apply them to. A
                new, empty state for this stream when None.
            after_rejected_block: What the stream does once it rejects a block. "end" ends
                the stream: feed or close raises. "continue" returns an ErrorPart in place
                of the block and reads on: the messages the block emitted before it was
                rejected stay, the rest of the block is skipped, and the text and blocks
                after it are read as usual. A block is rejected when it cannot be read or
                the state rejects one of its messages; any other error ends the stream
                either way.

        Raises:
            NotImplementedError: If this format does not support streaming.
        """
        raise NotImplementedError
```

#### `ResponseStream`

A stream reads one streamed response. It holds the text buffers of the response and the `RendererState` its messages are applied to. Each message it emits, whether `feed` and `close` return it or a raised error carries it in `partial_results`, has been applied to the state, in the order emitted, and no other message has, so the state mirrors what a renderer that received the emitted parts holds.

```python
@dataclass
class ErrorPart:
    """A block the stream rejected and read past, in place of the block.

    Only a stream opened with after_rejected_block="continue" returns one.
    """
    error: A2uiError

StreamPart = Union[TextPart, A2uiPart, ErrorPart]

class ResponseStream(ABC):
    """Reads one streamed model response, chunk by chunk."""

    @property
    @abstractmethod
    def state(self) -> RendererState:
        """The state the stream's messages are applied to."""

    @property
    @abstractmethod
    def is_in_block(self) -> bool:
        """Whether the response read so far ends inside a block.

        True after an opening tag and before its closing tag, and, for an unwrapped
        response, until the stream ends. Text held back because it could start a tag is
        not inside a block. False once the stream has ended. A caller that joins the chunks
        of a paused and resumed response reads it to tell whether it may add text between
        them, such as a space, which inside a block could break the block.
        """

    @abstractmethod
    def feed(self, chunk: str) -> list[StreamPart]:
        """Reads the next chunk and returns the parts that became ready.

        If it raises, the stream has ended, and the error's partial_results holds the parts
        the chunk made ready before the failure. They have been applied to the state like
        the parts of any earlier chunk, so the caller shows them too.
        """

    @abstractmethod
    def close(self) -> list[StreamPart]:
        """Ends the response and returns the parts still held back.

        Text that could still have started a tag is held until then, and an unwrapped
        response is checked as a whole only then. A block still open is rejected: the
        stream raises a parse error, or, reading past rejected blocks, returns an ErrorPart
        for it. A raised error carries partial_results, as for feed.
        """
```

An SDK whose type system can say so returns `ErrorPart` only from a stream opened with `after_rejected_block="continue"`, so that the code of a caller that never asks for one does not have to handle it.

The optional [`agent_renderer_app`](../features/agent_renderer_app.blueprint.md) feature adds `RendererState.of` and `StreamedAnswer`, for an app that is both the agent and the renderer. Such an app checks and applies each message once, on the renderer's own `MessageProcessor`, and reads a streamed answer into its text, surfaces and rejected blocks in the order the model wrote them.

---

### D. Validation Layer

Validation belongs to the `a2ui_core` package, and the Agent SDK does not maintain a
redundant validator wrapper. Core splits the work across two objects, and an agent
reaches validation through the first of them:

- **`MessageProcessor` (`a2ui.core.processing`)** is the entry point. It holds every
  active catalog, resolves each component and function call to the catalog it belongs to
  (the item's own `@catalogId` or function call `catalogId`, else the surface default, else
  `A2uiCatalogError`), and hands
  the item to that catalog's validator. It also owns the checks that need more than one
  item: surface lifecycle, component uniqueness, root reachability, cycles, recursion
  depth caps, and data binding JSON Pointer syntax. A surface whose components come from
  several catalogs can only be checked here, which is why this and not the validator is
  what an agent calls.
- **`PayloadValidator` (`a2ui.core.validation`)** is scoped to exactly one catalog and
  checks exactly one item against it, through `validate_component`, `validate_function`
  and `validate_theme`. It cannot see a whole payload and cannot know which catalog an
  item belongs to, so it never decides routing.

Wire envelope structure is checked before either of them, by the core version adapter for
the protocol version the message declares. That is also where version branching across
`v0_8`, `v0_9`, `v0_9_1` and `v1_0` lives, so neither object above is version-aware.

See [`a2ui_core.blueprint.md`](a2ui_core.blueprint.md) for the full validation contract
and its implementation matrix.

#### `RendererState` (`a2ui.utils`)

`RendererState` is the agent's mirror of the surfaces that one renderer holds. It owns one `MessageProcessor` for its whole life, created once with the linked active catalogs (or wrapped around an existing renderer processor via `RendererState.of(processor)` when an app is both the agent and the renderer), and runs the agent's outbound messages through it. A message is therefore checked against everything the renderer has already received: a reference resolves against the components earlier messages added, and a cycle is found across the whole surface. The renderer runs these same checks when the payload arrives, so an agent that runs them first catches a bad payload before sending it rather than after.

The state holds the surfaces as they now stand, not the messages that built them.

```python
class RendererState:
    """The agent's mirror of the surfaces a renderer holds."""

    def __init__(
        self,
        catalogs: Sequence[CatalogApi],
        *,
        assume_unknown_surfaces: bool = False,
        surface_catalog_ids: Optional[Mapping[str, Optional[str]]] = None,
    ):
        """Creates the empty state of a renderer that holds the catalogs.

        Args:
            catalogs: Active catalogs in priority order.
            assume_unknown_surfaces: When True, an update to a surface the state
                never saw created is assumed to exist on the renderer rather than
                rejected, and its tree is skipped by check_topology.
            surface_catalog_ids: Optional map from assumed surface id to the
                catalog id that earlier payloads created it with (or None).

        Raises:
            A2uiCatalogError: If no catalogs are given, or their messages state different
                versions, for example v0.9 and v1.0 catalogs.
        """
        pass

    @classmethod
    def of(cls, processor: MessageProcessor) -> "RendererState":
        """Wraps a live renderer MessageProcessor for an agent-and-renderer app.

        Optional: belongs to the `agent_renderer_app` feature (`F-AGT-38`).
        """
        pass

    @property
    def catalogs(self) -> list[CatalogApi]:
        """The active catalogs in priority order."""
        pass

    @property
    def surface_ids(self) -> list[str]:
        """The ids of the surfaces the renderer holds."""
        pass

    @property
    def surface_catalogs(self) -> dict[str, Optional[str]]:
        """A snapshot mapping each surface id to its default catalog id.

        The value is None for a v1.0 surface created without a default catalog. Creating
        a surface adds its entry and deleting one removes it. A rolled-back turn leaves the
        snapshot unchanged. TypeScript and Dart name it `surfaceCatalogs`.
        """
        pass

    def get_surface(self, surface_id: str) -> Optional[SurfaceModel]:
        """Returns the surface with the id, or None. Callers must not modify it."""
        pass

    def apply(self, payload: AgentToRendererMessagePayload) -> list[str]:
        """Checks the messages against the state and applies them.

        Each component and function call is checked against the catalog it resolves to,
        and component ids and cycles against the surface's components. References, the root
        and reachability are left to check_topology, since a component may name a child that
        a later message adds. The call is atomic: if a message is rejected, the state is left
        as it was before the call. Being atomic costs what the messages change, not the size
        of the surfaces they touch.

        Returns:
            The ids of the surfaces the messages create, update or delete, in the order the
            messages first name them.
        """
        pass

    def commit(self, payload: AgentToRendererMessagePayload) -> list[str]:
        """Applies the messages and checks the topology of what they touch, atomically.

        Equivalent to running `apply(payload)` and then `check_topology` on the ids it
        returns, inside one transaction. An empty payload returns an empty list and changes
        nothing.

        Returns:
            The ids of the surfaces the messages create, update or delete, in the order the
            messages first name them.

        Raises:
            A2uiValidationError: If a message or a resulting surface tree is invalid. The
                whole turn is rolled back, including created surfaces, component and data
                model edits, and `surface_catalogs`.
        """
        pass

    def transaction(self) -> ContextManager[RendererState]:
        """Applies everything inside the block atomically.

        If the block raises, the state is restored to what it was when the block started.
        Opening a transaction copies nothing, and undoing one costs what was applied inside
        it. Transactions nest: an inner transaction that fails restores the state to where
        the inner one started, and the outer one goes on.

        Languages without context managers take a callback instead, and return what the
        callback returns. The callback must be synchronous: a callback that returns a
        promise or future is rejected and what it applied is undone, since the state cannot
        keep a transaction open across an await while other code applies to it.
        """
        pass

    def check_topology(self, surface_ids: Iterable[str]) -> None:
        """Checks the whole tree of each surface.

        The surface must have its root, every reference must resolve, and every component
        added or replaced since the surface's tree was last checked must be reachable from
        the root, within the depth limit. A component that an update left unreachable, by
        rewriting its parent's children, is accepted: the protocol has no message that
        removes one component, so replacing part of a canvas always leaves such components
        behind. A surface with no components yet passes.

        Each id is checked once, however often it is listed. An id the state does not hold,
        a surface deleted since, and a surface the state assumes are skipped. Every id that
        is not assumed is then marked checked, as by mark_checked.
        """
        pass

    def mark_checked(self, surface_ids: Iterable[str]) -> None:
        """Marks the surfaces' trees as checked without checking them.

        A later check_topology then requires only the components added or replaced after
        this call to be reachable. parse_response calls it for the surfaces of a block that
        the end of the response cut off, and a stream calls it for the surfaces it had
        emitted to when it fails. Like any other change, it is undone when the transaction
        it was made in fails.
        """
        pass

    def drop_provisional_component(self, surface_id: str, component_id: str) -> None:
        """Reverts a component that a stream applied under a provisional id.

        An Express stream applies a statement under its variable name when it emits the
        statement before its `id=` argument arrives, and emits it again under the explicit
        id. This call puts `component_id` back to what it was before the current unchecked
        turn: removed if the turn created it, or the earlier component if the surface
        already had one. The change is recorded in the undo log like any other.
        """
        pass
```

The processor inside the state applies messages with references, a missing root and orphans allowed, and unknown components and functions still rejected; `check_topology` runs the graph checks the protocol requires once a response is complete.

Undoing costs what the undone messages changed, not the size of the surfaces they touched. A state keeps an undo log:

1. The processor checks a message whole before it changes a surface, so a rejected message changes nothing.
2. Each applied message records what it replaced: the components it added or replaced, with their positions, and the data model value at its path. A failed transaction or `apply` reverts those records in reverse order.
3. Core updates a component in place when a message names an existing id with the same type and catalog, so the record holds a copy of the component's previous properties, not a reference to the object the update then changes.
4. A deleted surface is the one change recorded whole. The state keeps the surface it removed and puts it back as it was, with each component's own `@catalogId`, so a v1.0 surface whose components come from several catalogs comes back unchanged. It is not replayed through the processor: the processor would check the surface again as one message, and could reject a surface that it accepted when many messages built it. The v0.8 updates buffered for the surface come back from their own records in the log.
5. The log also records the state's own bookkeeping: the components changed since the surface's tree was last checked (what `check_topology` holds a later turn to), the effect of `mark_checked`, the surfaces a payload state assumes, and the v0.8 updates buffered before `beginRendering`.
6. A transaction is a position in the log. A failed transaction reverts the log to its own position, so a failed inner transaction undoes only what was applied inside it, and the outer one goes on.

A state must not copy a surface each time a message is applied or a transaction opens. A stream applies each message on its own and reads each chunk inside a transaction, so such a copy makes a response of n messages to one surface take time that grows with the square of n.

An update to a surface the state never saw created is rejected, as the renderer would reject it, unless the state was created with `assume_unknown_surfaces=True`.

A v0.8 renderer buffers the `surfaceUpdate` and `dataModelUpdate` messages that arrive for a surface before its `beginRendering`, so a v0.8 state does the same. It is the one case where the state holds messages rather than surfaces:

1. An update to a surface that has not begun rendering is checked when it arrives against the catalog its components resolve to, chosen as for an assumed surface (see `validate_payload`), and buffered.
2. When `beginRendering` arrives, the buffered updates are checked again, in order, against the catalog it names, and the surface then holds them.
3. A second `beginRendering` for a surface that is rendering is rejected, as the core processor rejects it. The v0.8 specification does not say whether a renderer accepts one.
4. `check_topology` rejects a surface whose updates are still buffered when the response ends, so a v0.8 chat response that sends updates without `beginRendering` is rejected, as a v0.9 response that updates a surface it never created is. A payload state with `assume_unknown_surfaces=True` skips such a surface, as `validate_payload` describes.

#### `validate_payload` (`a2ui.utils`)

```python
def validate_payload(
    catalogs: Sequence[CatalogApi],
    payload: AgentToRendererMessagePayload,
    *,
    surface_catalog_ids: Optional[Mapping[str, Optional[str]]] = None,
) -> None:
    """Checks one payload the way a renderer holding the catalogs would."""
```

`validate_payload` checks one payload with no record of earlier ones, such as the argument of a tool call. The payload has any shape core's `AgentToRendererMessagePayload` accepts, including one message on its own. It builds one processor per call, not one per surface or candidate catalog, and runs on a short-lived `RendererState(catalogs, assume_unknown_surfaces=True, surface_catalog_ids=surface_catalog_ids)`:

1. A surface is assumed when the payload updates it before any message of the payload creates or deletes it. A surface an earlier message deleted is not assumed, and neither is one that a later message creates before any delete. A v0.8 surface is assumed until its `beginRendering`, since a v0.8 renderer buffers the updates before it.
2. When `surface_catalog_ids` names a catalog for the assumed surface, the surface is checked against that catalog only. Otherwise, the candidate catalogs are those that define every component type in the payload's updates to that surface, up to its next create or delete. A component that names its own `@catalogId` does not count. The candidates are tried in priority order, and the surface gets an empty placeholder on the first one that accepts the updates. When no catalog defines every type, the first catalog is used, so the error names a type it lacks.
3. Each component is still checked against the catalog it resolves to, but an assumed surface's tree is not, since the surface may already hold components the check never saw. A surface the payload creates is checked in full.

#### Chat and canvas

How long a state lives is the one difference between the two ways an agent shows UI, and the caller chooses it:

1. In a chat, each turn shows new UI. The agent passes no state, and each response is checked against a new, empty one, so a response that updates a surface it never created is rejected.
2. In a canvas, turns update the surfaces earlier turns created. The agent creates one state per conversation, typically with `A2uiRequestProcessor.create_state()`, and passes it on every turn, streamed or not. Before each turn it checks the state with `A2uiRequestProcessor.accepts_state`, and starts a new state when the client's catalogs have changed.

A whole response is applied inside a transaction. A streamed response applies each message as it is emitted, so the state matches what the client received even when the response fails part way.

#### Cost of a response

Parsing a response whole, and streaming it in chunks of a few tokens, take time in proportion to the response, in a chat turn on a new state and in a canvas turn alike. Streaming costs at most a fixed multiple of parsing the same response whole. The timing suites `conformance/agent/direct_json/scaling.yaml`, `conformance/agent/express/scaling.yaml` and `conformance/core/message_processor_scaling.yaml` check this, with one gap: `express/scaling.yaml` times only `compile`, which gets an Express block whole, so streaming Express is not timed yet.

Every SDK must meet three requirements for this to hold. Any one of them left out makes a response of n messages to one surface take time that grows with the square of n:

1. Core: under a `ValidationConfig` that defers the graph checks, the processor checks an `updateComponents` against the components it changes. It does not copy the surface's components or walk the whole surface for each message. It may fall back to a whole-surface check when what it recorded cannot show that an update passes, such as for the first update to a surface or after a state reverts a change, as long as the fallback does not run for every message of a response; see [`a2ui_core.blueprint.md`](a2ui_core.blueprint.md).
2. `RendererState`: `apply` and `transaction` cost what they change. The state keeps an undo log, as `RendererState` describes, and never copies a surface when a message is applied or a transaction opens.
3. `ResponseStream`: a stream reads each chunk once. The scan for the close tag and the read of the open block resume where the previous chunk left them, and the block text is not copied whole for each chunk. While a block is open, a message or statement that has closed is not read or checked again. A message that grows in place is checked for what it gains: an `updateComponents` for the components it adds, and an `updateDataModel` for the lists and maps its value gains.

Apart from the fallback in requirement 1, only `check_topology` walks a whole surface: once for a response parsed whole, and once for each block of a stream that touches the surface.

#### Agent-callable functions

A function is agent-callable when its catalog `allowedCallers` is `"agentOnly"` or `"rendererOrAgent"` (default `"rendererOnly"`). Prompt generators MUST list only agent-callable functions as targets of `callRendererFunction`. Parsers and `ResponseStream`, or the core `MessageProcessor` they delegate to, MUST reject a `callRendererFunction` that names a function that is not agent-callable in the negotiated catalogs with `A2uiValidationError`. `catalog_definition.json` already forbids `requiresUserActivation: true` on agent-callable functions; an SDK MAY also exclude activation-gated functions as a safeguard, as Dart does in [`prompt_generator.dart`](../../dart/a2ui_agent/lib/src/inference_formats/express/prompt_generator.dart).

---

### E. Inference Format Facades (`a2ui.inference_format`)

#### `InferenceFormatFactory` & `InferenceFormat`

```python
class InferenceFormatFactory(ABC):
    """Abstract interface for constructing InferenceFormat strategies bound to active catalogs."""

    @abstractmethod
    def create_format(
        self,
        catalogs: Sequence[CatalogApi],
        examples: Optional[Sequence[Sequence[AgentToRendererMessage]]] = None,
    ) -> "InferenceFormat":
        """Constructs an InferenceFormat instance bound to the provided active catalogs.

        Args:
            catalogs: List of active Catalog instances.
            examples: Optional list of few-shot example turns, each a list of messages.

        Returns:
            An InferenceFormat strategy instance.
        """
        pass

class InferenceFormat(ABC):
    """Coordinator facade pairing a prompt generator (input) and parser (output) for a format."""

    @property
    @abstractmethod
    def prompt_generator(self) -> PromptGenerator:
        """Returns the format prompt generator instance."""
        pass

    @abstractmethod
    def create_parser(self) -> Parser:
        """Creates a new parser instance bound to this format strategy."""
        pass
```

---

### F. High-Level Application Facade (`a2ui.processor`)

#### Catalog Providers

A provider can be constructed with a catalog id and a protocol version. Each is both a
default and an assertion: when the document states the same field, the two must agree or
the load fails; when the document states nothing, the provider's value is used, and the
resulting catalog is no different from one that carried its own.

Neither field has a fallback default. A load fails when nothing names the catalog, since
nothing could then address it in `supportedCatalogIds` or `createSurface`, and it fails
when nothing states a version, since a document read under the wrong version
mis-validates every payload written against it. This is what the notes below about
`catalog_id` being undefined in v0.8 and `protocol_version` being undefined before v1.0
imply: a provider value would otherwise be useless for exactly the documents that need it
most.

Every failure a provider raises is a catalog error, whether it comes from a file that is
not there, a document that is not JSON, a declaration conflicting with the document, or
an id or version nobody stated.

```python
class CatalogProvider(ABC):
    """Abstract base class for loading catalog definitions."""

    @abstractmethod
    def load(self) -> CatalogApi:
        """Loads and returns a Catalog definition instance."""
        pass

class FileSystemCatalogProvider(CatalogProvider):
    """Loads a catalog definition from a JSON file on the local filesystem."""

    def __init__(
        self,
        path: str,
        protocol_version: Optional[ProtocolVersion] = None,  # protocol_version is not defined before v1.0
        catalog_id: Optional[str] = None,        # catalog_id is not defined in v0.8
    ):
        """Initializes the filesystem catalog provider.

        Args:
            path: Absolute or relative filesystem path to the catalog JSON file.
            protocol_version: Optional expected A2ui protocol version for validation.
            catalog_id: Optional expected catalog ID for validation.
        """
        self.path = path
        self.protocol_version = protocol_version
        self.catalog_id = catalog_id

    def load(self) -> CatalogApi:
        """Reads the catalog JSON file and returns a Catalog instance.

        If self.protocol_version or self.catalog_id are defined and the loaded catalog
        has protocol_version or catalog_id specified, verify they match; if they conflict, raise an error.
        """
        pass

class InMemoryCatalogProvider(CatalogProvider):
    """Loads a catalog definition from an in-memory dictionary schema."""

    def __init__(
        self,
        catalog: Mapping[str, Any],
        protocol_version: Optional[ProtocolVersion] = None,  # protocol_version is not defined before v1.0
        catalog_id: Optional[str] = None,        # catalog_id is not defined in v0.8
    ):
        """Initializes the in-memory provider.

        Args:
            catalog: Raw catalog schema dictionary.
            protocol_version: Optional expected A2ui protocol version for validation.
            catalog_id: Optional expected catalog ID for validation.
        """
        self.catalog = catalog
        self.protocol_version = protocol_version
        self.catalog_id = catalog_id

    def load(self) -> CatalogApi:
        """Constructs and returns a Catalog instance from the raw schema dictionary.

        If self.protocol_version or self.catalog_id are defined and the loaded catalog
        has protocol_version or catalog_id specified, verify they match; if they conflict, raise an error.
        """
        pass
```

#### `CatalogConfig`

```python
@dataclass
class CatalogConfig:
    """Configuration model associating a component catalog definition with its transformations.

    Attributes:
        catalog: Base Catalog instance loaded via a CatalogProvider.
        transformers: Optional list of CatalogTransformer rules to apply sequentially.
    """
    catalog: CatalogApi
    transformers: Optional[Sequence[CatalogTransformer]] = None

    @property
    def transformed_catalog(self) -> CatalogApi:
        """Returns the Catalog after applying all configured transformers sequentially."""
        current = self.catalog
        if self.transformers:
            for t in self.transformers:
                current = t.transform(current)
        return current

    @classmethod
    def from_path(
        cls,
        catalog_path: str,
        transformers: Optional[Sequence[CatalogTransformer]] = None,
        protocol_version: Optional[ProtocolVersion] = None,
        catalog_id: Optional[str] = None,
    ) -> "CatalogConfig":
        """Factory method loading a Catalog from disk into a CatalogConfig.

        Args:
            catalog_path: Path to the catalog JSON file.
            transformers: Optional list of catalog transformers.
            protocol_version: Optional expected protocol version for validation.
            catalog_id: Optional expected catalog ID for validation.

        Returns:
            A CatalogConfig instance.
        """
        catalog = FileSystemCatalogProvider(
            catalog_path,
            protocol_version=protocol_version,
            catalog_id=catalog_id,
        ).load()
        return cls(catalog=catalog, transformers=transformers)
```

#### `A2uiGenerator`

```python
class A2uiGenerator:
    """Agent-level generator holding agent-supported catalogs and returning A2uiRequestProcessor instances per request renderer capabilities.

    Attributes:
        catalogs: Master list of CatalogConfig objects supported by the agent.
        examples: Optional list of few-shot example turns shared across sessions.
        factory: Default InferenceFormatFactory used when instantiating processors.
    """

    def __init__(
        self,
        catalogs: Sequence[CatalogConfig],
        examples: Optional[Sequence[Sequence[AgentToRendererMessage]]] = None,
        inference_format_factory: Optional[InferenceFormatFactory] = None,
        accepts_inline_catalogs: bool = False,
    ):
        """Initializes A2uiGenerator with supported catalog configurations and format factory.

        Args:
            catalogs: List of supported CatalogConfig configurations.
            examples: Optional list of prompt example turns.
            inference_format_factory: Optional default InferenceFormatFactory (defaults to ExpressFormatFactory).
            accepts_inline_catalogs: Passed to resolve_catalogs by create_processor, so a
                processor can activate the inline catalogs a renderer sends.
        """
        pass

    def create_processor(
        self,
        renderer_capabilities: A2uiRendererCapabilities,
        inference_format_factory: Optional[InferenceFormatFactory] = None,
        state: Optional[RendererState] = None,
    ) -> A2uiRequestProcessor:
        """Creates an A2uiRequestProcessor bound to the specified renderer capabilities.

        An agent creates one processor for each request, from the capabilities the client
        sent with it, since a client may change what it renders between requests.

        Args:
            renderer_capabilities: Capabilities sent by the client renderer. Must not be None:
                a processor is negotiated for one renderer, so a request without capabilities
                is a catalog error here, although resolve_catalogs accepts one. A language
                with non-nullable types enforces this in the signature.
            inference_format_factory: Optional override format factory for this processor.
            state: The renderer state a canvas agent keeps for the conversation, bound to the
                processor. The client may have changed its catalogs since the state was
                created, so an agent that is not sure the state still fits creates the
                processor without one, checks the state with accepts_state, and passes it to
                parse_response or open_stream (see the code example in section 5).

        Returns:
            Pre-negotiated client-bound A2uiRequestProcessor instance.

        Raises:
            A2uiCatalogError: If no catalog can be resolved, or `state` holds other catalogs
                than the resolved ones.
        """
        pass
```

#### `A2uiRequestProcessor`

```python
class A2uiRequestProcessor:
    """Central request processor facade unifying multi-catalog capability resolution, prompt rendering, parsing, and validation."""

    def __init__(
        self,
        catalogs: Sequence[CatalogApi],
        examples: Optional[Sequence[Sequence[AgentToRendererMessage]]] = None,
        format_factory: Optional[InferenceFormatFactory] = None,
        state: Optional[RendererState] = None,
    ):
        """Initializes A2uiRequestProcessor with the active catalogs and format strategy.

        Args:
            catalogs: List of active Catalog instances.
            examples: Optional list of prompt example turns, checked with validate_payload
                against the active catalogs.
            format_factory: Format factory for instantiating format strategies (defaults to
                ExpressFormatFactory).
            state: The renderer state a canvas agent keeps for the conversation.
                parse_response and open_stream use it when a call passes none.

        Raises:
            A2uiCatalogError: If no catalogs are given, or `state` holds other catalogs, in
                another order or of other versions, as accepts_state decides. The order
                matters because it is the priority order the state resolves catalogs in.
            A2uiValidationError: If an example is rejected by validate_payload.
        """
        pass

    @property
    def active_catalogs(self) -> list[CatalogApi]:
        """Returns the list of active negotiated Catalog instances for this processor."""
        pass

    @property
    def examples(self) -> Optional[list[list[AgentToRendererMessage]]]:
        """Returns the ordered list of prompt example turns."""
        pass

    @property
    def prompt_snippet(self) -> str:
        """Format-specific system prompt instruction snippet."""
        pass

    @property
    def parser(self) -> Parser:
        """The parser for the format, created once and reused."""
        pass

    @property
    def state(self) -> Optional[RendererState]:
        """The renderer state bound to this processor, if any."""
        pass

    def create_state(self) -> RendererState:
        """Creates an empty renderer state that holds the active catalogs."""
        pass

    def accepts_state(self, state: RendererState) -> bool:
        """Reports whether a renderer state holds this processor's catalogs.

        True when the state holds the same catalogs, by catalog id and protocol version, in
        the same order. Versions are compared as RendererState compares them, so v0.9 and
        v0.9.1 match. A processor raises A2uiCatalogError when it is bound to, or handed,
        a state for which this is False.

        A canvas agent creates a processor for each request, and the client may change its
        catalogs between requests. The agent calls this before binding the state it keeps
        for the conversation, and starts a new state with create_state when it returns
        False, since the surfaces the old state holds were built from other catalogs.
        """
        pass

    def parse_response(
        self,
        content: str,
        wrapped: bool = True,
        state: Optional[RendererState] = None,
    ) -> list[ResponsePart]:
        """Parses and validates a whole response, as Parser.parse_response does.

        `state` defaults to the bound state. With neither, the response is checked against
        a new state.
        """
        pass

    def open_stream(
        self,
        wrapped: bool = True,
        state: Optional[RendererState] = None,
        after_rejected_block: Literal["end", "continue"] = "end",
    ) -> ResponseStream:
        """Opens a stream that reads one response, as Parser.open_stream does.

        `state` defaults to the bound state, as for parse_response.
        """
        pass
```

---

### G. Utility Helpers (`a2ui.utils`)

#### `resolve_catalogs` (`a2ui.utils.catalog_resolver`)

Negotiates renderer capabilities against a registered sequence of catalogs (`Sequence[CatalogConfig]`) to select matching active schemas for a session.

`A2uiRendererCapabilities` comes from `a2ui_core` and is a multi-version union, the same way `AgentToRendererMessage` is: it covers each supported protocol version's capabilities shape, including the v0.9 `A2uiClientCapabilities`. An agent that supports more than one protocol version accepts any member of that union here and must not assume the v1.0 shape.

```python
def resolve_catalogs(
    catalogs: Sequence[CatalogConfig],
    renderer_capabilities: Optional[A2uiRendererCapabilities],
    accepts_inline_catalogs: bool = False,
) -> list[CatalogApi]:
    """Matches renderer capabilities against registered catalogs and returns active transformed Catalog objects.

    Resolution follows these rules:

    - `None`, for a request that carries no capabilities object, activates every
      registered catalog in registration order, since the renderer stated no
      preference. Where the language allows it, the argument stays required
      but nullable, so a caller passes `None` deliberately rather than by
      leaving it out.
    - A present but empty `supportedCatalogIds` with no inline catalogs raises a catalog
      error, because the renderer has said it can render nothing.
    - Active catalogs come back in the renderer's preference order rather than the
      agent's registration order, so the renderer's first choice is the first catalog
      the model reads about.

    The catalogs returned are the transformed ones, so a pruning transformer is visible
    both in the prompt snippet and in what the processor will later accept.
    """
    pass
```

#### `read_renderer_capabilities` (`a2ui.utils.renderer_capabilities`)

`read_renderer_capabilities(metadata, version)` (TypeScript and Dart `readRendererCapabilities`) is a transport-neutral helper that extracts and validates renderer capabilities from an inbound transport metadata mapping. Alongside it, the SDK exports the two transport metadata key constants:

- `A2UI_CLIENT_CAPABILITIES_KEY = "a2uiClientCapabilities"` (Dart `a2uiClientCapabilitiesKey`): transport metadata key for v0.8, v0.9, and v0.9.1 client capabilities.
- `A2UI_RENDERER_CAPABILITIES_KEY = "a2uiRendererCapabilities"` (Dart `a2uiRendererCapabilitiesKey`): transport metadata key for v1.0 and later renderer capabilities.

Extraction and validation follow these rules:

- For v1.0 and later, `read_renderer_capabilities` reads `a2uiRendererCapabilities` keyed by the canonical version string (`"1.0"`). For v0.9 and v0.9.1, it reads `a2uiClientCapabilities` keyed by `"v0.9"` (v0.9.1 reuses the `"v0.9"` capabilities key). Where an SDK supports deprecated v0.8, it reads `a2uiClientCapabilities` keyed by `"v0.8"` or normalizes a bare v0.8 entry (`{"supportedCatalogIds": [...]}`) to `{"v0.8": ...}`.
- When `metadata` is `None`/`null`, when the target version's metadata key or version entry is absent, or when the metadata key or version entry holds `null`, the helper returns `None` (`undefined` / `null`), indicating A2UI is off for the turn. Another protocol version's metadata key is ignored.
- Where the language allows untyped version arguments, the helper accepts `ProtocolVersion` or a version string, canonicalizes patch-zero SemVer strings (such as `"1.0.0"` to `"1.0"`), and raises `A2uiCatalogError` on unsupported or invalid version strings. It also raises `A2uiCatalogError` when `metadata`, the metadata key value, or the version entry is not a mapping / plain JSON object, when `supportedCatalogIds` is missing or not a list of strings, when the version entry contains unrecognized keys outside `supportedCatalogIds` and `inlineCatalogs`, or when `inlineCatalogs` is not a list of valid catalog documents with non-empty `catalogId` strings.
- The returned version-keyed capabilities structure (`{"1.0": ...}`, `{"v0.9": ...}`, or `A2uiRendererCapabilities`) is accepted unchanged by `resolve_catalogs` and `A2uiGenerator.create_processor`.

```python
A2UI_CLIENT_CAPABILITIES_KEY = "a2uiClientCapabilities"
A2UI_RENDERER_CAPABILITIES_KEY = "a2uiRendererCapabilities"

def read_renderer_capabilities(
    metadata: Optional[Mapping[str, Any]],
    version: ProtocolVersion | str = ProtocolVersion.V1_0,
) -> Optional[A2uiRendererCapabilities]:
    """Reads and validates renderer capabilities for the given protocol version from a transport metadata mapping."""
    pass
```

#### Experimental Utilities (`a2ui.utils.experimental` / `@a2ui/agent/experimental` / `package:a2ui_agent/experimental.dart`)

These interim read-only catalog schema inspection helpers are exported from each SDK's experimental entrypoint and are scheduled to be superseded by canonical `CatalogModel` and `ComponentDefinition` abstractions in `a2ui-core`:

- **`PropertyKind`**: Classification of a non-structural component property: `"child"`, `"child_list"`, `"named_child_array"`, `"action"`, `"enum"`, `"data_value"`, `"literal"`, or `"structured"`.
- **`PropertyValueType`**: Normalized JSON value type for a property: `"string"`, `"number"`, `"boolean"`, `"array"`, `"object"`, or `"any"`.
- **`PropertyInfo`**: Immutable descriptor for a single component property carrying `name`, `required`, `kind`, `value_type` (`valueType`), `is_integer` (`isInteger`), `description`, `enum_values` (`enumValues`), `child_id_key` (`childIdKey`), and `label_key` (`labelKey`).
- **`CatalogSchemaInspector`**: Read-only typed inspector over a single v0.9+ `CatalogApi` (rejecting deprecated v0.8 catalogs with `A2uiCatalogError`). Provides `for_catalogs` (`forCatalogs`) to validate and build an ordered read-only map of inspectors (rejecting empty lists, duplicate IDs, mixed release lines, and multi-catalog pre-v1.0 sets with `A2uiCatalogError`), plus `catalog_id` (`catalogId`), `protocol_version` (`protocolVersion`), `component_names()` (`componentNames()`), `component_description()` (`componentDescription()`), `component_properties()` (`componentProperties()`), `component_required()` (`componentRequired()`), `component_property_infos()` (`componentPropertyInfos()`), `property_info()` (`propertyInfo()`), `is_checkable()` (`isCheckable()`), `custom_envelope_properties()` (`customEnvelopeProperties()`), `allowed_parents()` (`allowedParents()`), and `allowed_children()` (`allowedChildren()`). Lookups for unknown components or properties raise a lookup error (`KeyError` in Python, `RangeError` in TypeScript, `ArgumentError` in Dart). Structural and standard envelope keys (`component`, `id`, `catalogId`, `checks`, `accessibility`, `metadata`, `@catalogId`, `@checks`, `@accessibility`, `@metadata`) are excluded from `component_properties()` and `component_required()` unless overridden as custom properties (`custom_envelope_properties()`).
- **`resolve_default_catalog_id(catalogs)` (TypeScript/Dart `resolveDefaultCatalogId`)**: Validates `catalogs` with the same compatibility rules as `for_catalogs`, returning the sole catalog's ID when a single catalog is active, or `None`/`null` when multiple v1.0 catalogs are active.

---

## 4. Inference Format Strategy Implementations

**Component envelope keys.** On v1.0 surfaces, every Agent SDK component writer (format compilers, typed builders, macro expanders, and streaming readers that emit or re-emit components) writes the optional component envelope mixins only as `@catalogId`, `@accessibility`, `@metadata`, and `@checks`, and never as the bare keys. A bare `catalogId`, `accessibility`, `metadata`, or `checks` on a v1.0 component is written only when the component schema declares it as its own property. Readers of existing payloads, such as the Express decompiler, also accept a legacy bare envelope key during the transition when the component schema does not declare a property of that name. Pre-1.0 output keeps bare `accessibility` and `checks`. See [Component Envelope Keys](a2ui_core.blueprint.md#component-envelope-keys) in the core blueprint.

### A. DIRECT_JSON Format (`a2ui.inference_formats.direct_json`)

Standard A2UI JSON payload format enclosed in `<a2ui-json>` sentinel tags.

```python
class DirectJsonFormatFactory(InferenceFormatFactory):
    """Factory for instantiating DirectJsonFormat strategies bound to active catalogs.

    `create_format` is called by the SDK with the catalogs of each request, so the
    options of the format are given to the factory and passed on to every format
    it creates.
    """

    def __init__(
        self,
        allowed_messages: Optional[Sequence[str]] = None,
        progressive_keys: frozenset[str] = frozenset(),
    ):
        """Initializes DirectJsonFormatFactory.

        Args:
            allowed_messages: Optional list of allowed payload envelope names.
            progressive_keys: String property keys whose partial values the parser
                heals while streaming. Empty turns healing off.
        """
        self.allowed_messages = allowed_messages
        self.progressive_keys = progressive_keys

    def create_format(
        self,
        catalogs: Sequence[CatalogApi],
        examples: Optional[Sequence[Sequence[AgentToRendererMessage]]] = None,
    ) -> InferenceFormat:
        """Constructs a DirectJsonFormat instance bound to the provided active catalogs.

        Args:
            catalogs: List of active Catalog instances.
            examples: Optional list of prompt example turns.

        Returns:
            DirectJsonFormat strategy instance.
        """
        return DirectJsonFormat(
            catalogs=catalogs,
            examples=examples,
            allowed_messages=self.allowed_messages,
            progressive_keys=self.progressive_keys,
        )

class DirectJsonFormat(InferenceFormat):
    """Coordinator facade pairing DirectJsonPromptGenerator and DirectJsonParser."""

    def __init__(
        self,
        catalogs: Sequence[CatalogApi],
        examples: Optional[Sequence[Sequence[AgentToRendererMessage]]] = None,
        allowed_messages: Optional[Sequence[str]] = None,
        progressive_keys: frozenset[str] = frozenset(),
    ):
        """Initializes DirectJsonFormat with active catalogs, examples, and format options.

        Args:
            catalogs: Active Catalog instances.
            examples: Optional list of prompt example turns.
            allowed_messages: Optional list of allowed payload envelope names.
            progressive_keys: String property keys each parser heals while streaming.
        """
        self._prompt_generator = DirectJsonPromptGenerator(
            catalogs, examples=examples, allowed_messages=allowed_messages
        )
        self._catalogs = catalogs
        self._progressive_keys = progressive_keys

    @property
    def prompt_generator(self) -> DirectJsonPromptGenerator:
        """Returns the DirectJsonPromptGenerator instance."""
        return self._prompt_generator

    def create_parser(self) -> DirectJsonParser:
        """Creates a fresh DirectJsonParser instance bound to active catalogs."""
        return DirectJsonParser(
            catalogs=self._catalogs, progressive_keys=self._progressive_keys
        )

class DirectJsonPromptGenerator(PromptGenerator):
    """Formats standard JSON schema system prompt instructions enclosed in <a2ui-json> tags."""

    def __init__(
        self,
        catalogs: Sequence[CatalogApi],
        examples: Optional[Sequence[Sequence[AgentToRendererMessage]]] = None,
        allowed_messages: Optional[Sequence[str]] = None,
    ):
        """Initializes DirectJsonPromptGenerator.

        Args:
            catalogs: Active Catalog instances.
            examples: Optional list of prompt example turns.
            allowed_messages: Optional list of allowed payload envelope names.
        """
        self.catalogs = catalogs
        self.examples = examples
        self.allowed_messages = allowed_messages

    def generate_base_rules(self) -> str:
        """Renders the <a2ui-json> output rules, then a schema block with the protocol schemas.

        The protocol schemas are the agent-to-renderer schema (pruned to
        `allowed_messages`) and the common types schema (pruned to what the
        catalogs and that schema use). They belong to the base rules, so text that
        combines several catalogs' instructions holds them once.
        """
        pass

    def generate_catalog_instructions(
        self, include_schema: bool = True, catalog: Optional[CatalogApi] = None
    ) -> str:
        """Renders one schema block per catalog, each holding only that catalog's schema."""
        pass

    def generate_examples(
        self, catalog: Optional[CatalogApi] = None, validate: bool = False
    ) -> str:
        """Renders each example turn as JSON inside <a2ui-json> tags."""
        pass

class DirectJsonParser(Parser):
    """Parser for standard A2UI JSON payload envelopes enclosed in <a2ui-json> sentinel tags."""

    def __init__(
        self,
        catalogs: Sequence[CatalogApi],
        progressive_keys: frozenset[str] = frozenset(),
    ):
        """Initializes DirectJsonParser.

        Args:
            catalogs: Active Catalog instances for validation.
            progressive_keys: String property keys whose partial values are healed
                while streaming. Which properties hold prose depends on the catalog,
                so there is no built-in set; empty turns healing off.
        """
        self.catalogs = catalogs
        self.progressive_keys = progressive_keys

    @property
    def supports_streaming(self) -> bool:
        """Direct JSON reads incrementally, so this parser implements open_stream."""
        return True

    def compile(self, format_content: str) -> list[AgentToRendererMessage]:
        """Parses and fixes JSON payload content string into AgentToRendererMessage objects.

        Args:
            format_content: Raw JSON string extracted from <a2ui-json> tags.

        Returns:
            List of compiled AgentToRendererMessage objects.
        """
        pass

    def decompile(self, a2ui_payload: Sequence[AgentToRendererMessage]) -> str:
        """Decompiles AgentToRendererMessage list into standard formatted A2UI JSON string.

        Args:
            a2ui_payload: List of AgentToRendererMessage objects.

        Returns:
            Formatted A2UI JSON string representation.
        """
        pass

    def open_stream(
        self,
        *,
        wrapped: bool = True,
        state: Optional[RendererState] = None,
        after_rejected_block: Literal["end", "continue"] = "end",
    ) -> ResponseStream:
        """Opens a stream that reads one response, auto-healing progressive_keys in real
        time. See Parser.open_stream."""
        pass
```

---

### B. EXPRESS Format (`a2ui.inference_formats.express`)

Compact functional DSL format designed to reduce output token consumption, enclosed in `<a2ui>` sentinel tags. For formal grammar and syntax specification, see [Express Specification](../../specification/proposals/express/a2ui_express.md) and [Express Grammar](../../specification/inference_formats/express/Express.g4).

The Express format package under `a2ui/inference_formats/express/` contains:

- `format`: `ExpressFormatFactory` (subclassing `InferenceFormatFactory`) and `ExpressFormat` (subclassing `InferenceFormat`).
- `prompt_generator`: `ExpressPromptGenerator` (subclassing `PromptGenerator`, internal to the package and reached through `ExpressFormat.prompt_generator`), rendering compact positional signatures for catalog components and functions into prompt instructions.
- `compiler`: `ExpressCompiler`, lexing and parsing the DSL expressions found between `<a2ui>` tags into standard `AgentToRendererMessage` list structures, both in single-shot mode and incrementally across streaming chunks.
- `decompiler`: `ExpressDecompiler`, converting `AgentToRendererMessage` payload lists back into Express DSL string format.
- `parser`: `ExpressParser` (subclassing `Parser`), delegating compilation and decompilation to `ExpressCompiler` and `ExpressDecompiler`, and opening `ExpressResponseStream` sessions via `open_stream()`.
- `response_stream`: `ExpressResponseStream` (subclassing `ResponseStream`), incrementally unwrapping `<a2ui>` blocks, scanning statement boundaries, healing progressive string properties, and emitting delta surface messages.

```python
DEFAULT_EXPRESS_PROGRESSIVE_KEYS: frozenset[str] = frozenset({"text"})

class ExpressFormatFactory(InferenceFormatFactory):
    """Factory for instantiating ExpressFormat strategies bound to active catalogs."""

    def __init__(
        self,
        allowed_messages: Optional[Sequence[str]] = None,
        progressive_keys: Optional[Set[str]] = DEFAULT_EXPRESS_PROGRESSIVE_KEYS,
    ):
        """Initializes ExpressFormatFactory.

        Args:
            allowed_messages: Optional list of allowed payload envelope names. The
                prompt teaches only the statements that compile to them.
            progressive_keys: String property keys whose partial values are healed
                while streaming (defaults to {"text"}).
        """
        self.allowed_messages = allowed_messages
        self.progressive_keys = progressive_keys
```

#### Incremental Streaming (`ExpressResponseStream`)

`ExpressFormat.supports_streaming` and `ExpressParser.supports_streaming` are `True`. Calling `ExpressParser.open_stream(wrapped=True, state=None)` returns an `ExpressResponseStream` that processes incoming token chunks under five rules:

1. **Statement-Level Boundary Scanning**: Inside an `<a2ui>` block, complete statements (assignments, `surface(...)`, `deleteSurface(...)`, and standalone function calls) are split at top-level statement boundaries outside strings, comments, and nested delimiters, and compiled as soon as they arrive.
2. **Progressive String Healing (`progressive_keys`)**: When the trailing incomplete fragment of an open `<a2ui>` block is inside an unclosed string literal for a component argument whose property name is in `progressive_keys` (such as `Text("partial...` or `Text(text="partial...`), or for a data path assignment whose last segment is in `progressive_keys` (such as `$/text = "partial...` or `$/items/0/text = "partial...`), the stream heals the unclosed string literal and parentheses on a scratch copy and emits the updated component or data path value immediately. The healed value is always a string prefix of the final value, and the full value replaces it when the string closes. Any other data path assignment waits for its statement to complete, as a Direct JSON value under a key outside `progressive_keys` does. URL prefixes (`http://`, `https://`, `data:`) are never closed early.
3. **Pre-`root` Gating on New Surfaces**: For a surface not yet present in `RendererState` (and without `update=true`), `$/path` assignments and bottom-up child component definitions appearing before `root = ...` are compiled into the scope session and held until `root = ...` arrives, then flushed together with `root` in the initial surface creation batch.
4. **Hybrid v1.0 Envelope & Delta Updates**: When an `<a2ui>` block opens and closes within a single `feed()` call, it emits the single-shot `createSurface(components, dataModel)` message. When a block spans multiple chunks, the first ready batch on a new surface emits `createSurface` (or in v0.9: `[createSurface, updateComponents, updateDataModel(path="/", value=...)]` in that chunk's `A2uiPart`), and subsequent chunks emit delta `updateComponents` (containing only newly compiled or mutated components) and per-path `updateDataModel` messages.
5. **Forward Component References vs. Value Variables**: Forward component ID references in `ComponentId` and `ChildList` slots emit immediately using the variable name as the provisional ID (re-emitting the parent component if the referenced child later declares an explicit `id="..."`). Components that reference an undefined value variable (`Event`, function call, `_template`, check, map, or primitive) wait until that variable is defined. At `</a2ui>`, any still-undefined reference or broken topology raises `A2uiCompilationValidationError` inside a `RendererState` transaction. Unlike one-shot `parse_response`, which checks topology after all blocks in the response have been applied and can recover a single block whose opening `<a2ui>` tag was omitted, `open_stream` requires the opening `<a2ui>` sentinel tag in `wrapped=True` mode, strips Markdown fences and inline backticks placed either inside or immediately outside `<a2ui>` and `</a2ui>`, and checks surface topology as each block closes.

For protocol v1.0 and later, `surface(...)` and every component call accept one reserved keyword argument, `extensions=`, that compiles to the envelope's metadata container: `createSurface.metadata: {extensions: ...}` for a surface and `@metadata: {extensions: ...}` (`ComponentCommon.@metadata`) for a component. The compiler validates each key as a UAX #31 identifier and rejects the block otherwise, and the decompiler emits `extensions=` back for any envelope that carries `extensions`, reading a component's `@metadata` (or, during the transition, a legacy bare `metadata` that the component schema does not declare). The keyword is catalog-agnostic and is never listed in the default prompt instructions, so an agent that does not use extensions spends no prompt tokens on it. There is no `metadata=` keyword for the envelope: a v1.0 component may declare its own `metadata` property, so `metadata=` is that property's ordinary argument when the schema declares it.

#### Data Model Compilation and Decompilation

`ExpressCompiler` distinguishes between surface creation scopes and surface update scopes when compiling data path assignments (`$/... = ...`):

- **Surface creation scopes** (`root` is assigned and `update=true` is not set): all `$/...` assignments in the scope are folded into `createSurface.dataModel` (or a single initial root `updateDataModel` message with `path: "/"` in v0.9). Path folding traverses existing lists and auto-vivifies lists when an unassigned segment is followed by a canonical non-negative integer segment (`0` through `10000`), so overriding a list element or nested item property within the same scope mutates the list in place rather than replacing it with a map. When a path segment already holds a map, a numeric next segment sets a string key on that map, and assigning past the end of a list pads intermediate slots with `null`.
- **Surface update scopes** (`root` is omitted or `surface(..., update=true)` is set): each `$/path = value` assignment emits its own `updateDataModel` message targeting `path: "/path"` in statement order, while `$/ = {...}` (or `$ = {...}`) targets `path: "/"` to replace the root data model. Assigning a non-map value to `$/` raises a validation error in both creation and update scopes. Re-assigning the same path within a scope replaces the earlier value at the later statement's position.
- **Decompilation**: `ExpressDecompiler` flattens `createSurface.dataModel` (and the v0.9 initial root `updateDataModel` coalesced into `createSurface`) into sorted per-leaf `$/... = ...` assignments, while standalone `updateDataModel` messages decompile directly as `{path} = {value}` (`$/ = {...}` at root) to preserve replace semantics. Numeric list index segments are accepted in data paths (`$/items/0 = ...`).

#### Grammar and parser generation

[`Express.g4`](../../specification/inference_formats/express/Express.g4) is the canonical grammar, and every SDK accepts exactly the language it defines. Generating the lexer and parser from it with [ANTLR](https://www.antlr.org/) is preferred, so that a change to the grammar reaches each SDK by regenerating rather than by reimplementing. The Python, TypeScript and Dart SDKs do this.

An SDK may write its parser by hand instead, for example when the language has no maintained ANTLR runtime or the SDK avoids third-party dependencies. It then says so where the parser is defined, and a change to the grammar has to be made in that parser too. `<format>/compiler.yaml` and the round-trip test below check that the parser still accepts the grammar's language.

---

## 5. Agent Workflow & Execution Walkthroughs

### Code Example

```python
# 1. Agent Startup: Initialize long-lived A2uiGenerator with agent catalogs.
#    Note: Prompt examples passed here are validated internally during processor creation
#    (create_processor) against active negotiated catalogs, raising A2uiValidationError if
#    any example uses components or structures not supported by the active catalog.
generator = A2uiGenerator(
    catalogs=[
        CatalogConfig(BasicCatalog("v1.0")),
        CatalogConfig.from_path("./catalogs/custom_catalog.json"),
    ],
    examples=load_examples("./prompts/examples/**")
)

# 2. In Request Handler: Negotiate this request's processor from the capabilities the client sent.
processor = generator.create_processor(renderer_capabilities)

#    A canvas agent keeps one RendererState for the conversation and passes it on every
#    turn; a chat agent passes none, so conversation_state stays None. The client may have
#    changed its catalogs since the state was created, and a state for other catalogs is
#    refused, so a canvas agent checks it and starts a new one when it no longer fits.
if is_canvas and (
    conversation_state is None or not processor.accepts_state(conversation_state)
):
    conversation_state = processor.create_state()

# 3. Invoke LLM to generate the output
llm_output_text = myagent.call_llm(processor.prompt_snippet, request_context)

# 4. Parse and validate output using the processor
response_parts = processor.parse_response(llm_output_text, state=conversation_state)

# 5. Deliver A2UI payloads to the renderer

# Streaming instead of step 4: each part is sent as soon as it is checked.
stream = processor.open_stream(state=conversation_state)
for chunk in myagent.stream_llm(processor.prompt_snippet, request_context):
    send(stream.feed(chunk))
send(stream.close())
```

---

## 6. Conformance Test Plan

To ensure behavioral parity across all SDK implementations (Python, Kotlin, etc.), the project maintains a language-agnostic conformance suite.

The suites covering this document live under `conformance/agent/`:

| Suite                                 | Covers                                                                                           |
| ------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `<format>/compiler.yaml`              | `Parser.compile`: what a block of that format means                                              |
| `<format>/decompiler.yaml`            | `Parser.decompile`: how messages are written back into that format                               |
| `<format>/response_parser.yaml`       | `Parser.wrap`, `unwrap` and `parse_response`: where a payload begins and ends                    |
| `<format>/prompt_generator.yaml`      | `PromptGenerator.generate`: what the system prompt snippet has to tell the model                 |
| `direct_json/response_streaming.yaml` | `Parser.open_stream` and `ResponseStream`, for incremental Direct JSON streaming                 |
| `express/response_streaming.yaml`     | `Parser.open_stream` and `ResponseStream`, for incremental Express DSL streaming                 |
| `catalog_provider.yaml`               | `CatalogProvider.load` and the checks it makes on a document                                     |
| `catalog_resolution.yaml`             | `resolve_catalogs`: capability matching, preference order, and inline catalog negotiation        |
| `catalog_transformer.yaml`            | `ComponentPruningTransformer` and `FunctionPruningTransformer` allowlist filtering               |
| `renderer_capabilities.yaml`          | `read_renderer_capabilities`: transport metadata extraction and entry validation across versions |
| `renderer_state.yaml`                 | `RendererState`: multi-turn stateful validation, `commit`, `surface_catalogs`, and rollback      |
| `experimental/catalog_inspector.yaml` | Experimental `CatalogSchemaInspector`, `PropertyInfo`, and `resolve_default_catalog_id`          |
| `request_processor.yaml`              | `InferenceFormatFactory.create_format`, `A2uiGenerator.create_processor` and `resolve_catalogs`  |

Suites under `conformance/agent/legacy/` describe the earlier interface of `kotlin/agent_sdk_legacy`, which runs them. `python/a2ui_agent` implements the current interface above and runs none of them. The TypeScript agent harness runs the subset of `legacy/parser.yaml` and `legacy/inference_format.yaml` that the current suites do not supersede ([`loader.ts`](../../typescript/agents/a2ui_agent/tests/conformance/loader.ts)).

Where a suite fixes something this document leaves open, the decision is stated in that suite's header rather than left for a reader to infer from the cases.

For complete setup instructions, test harness requirements, suite descriptions, and schema definitions, see [Conformance README](../../conformance/README.md).

### Format Round-Trip and Specification Example Testing

In addition to the per-format YAML suites, implementations of non-JSON inference formats (such as Express) should implement a systematic round-trip test against the full corpus of catalog golden example files (`catalogs/basic/v1/examples/*.json`).

Because Express notation is a compact, catalog-driven DSL, decompile-then-recompile round-trips against the full set of specification examples verify that:

1. Every standard component, property, data-binding, and check rule decompiles into clean notation without error.
2. Recompiling the decompiled DSL reproduces the original semantic surface envelope, components, and data model.

Refer to `python/a2ui_agent/tests/test_specification_roundtrip.py` for a reference implementation of this test.

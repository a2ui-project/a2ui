# A2A Agent Development Guide

This guide explains how to build AI agents that generate A2UI interfaces using
`agent_sdk`. The SDK simplifies schema management, prompt engineering, and
message validation for A2A (Agent-to-Agent/Agent-to-Client) communication.

## Core Concepts

The `agent_sdk` revolves around four main classes:

- **`Catalog`**: Represents a component catalog from `a2ui.core`, providing
  component and function schemas for validation and LLM instruction rendering.
- **`CatalogConfig`**: Wraps a `Catalog` with optional `CatalogTransformer`
  instances into `transformed_catalog`.
- **`A2uiGenerator`**: Holds the agent's supported `CatalogConfig` instances,
  optional few-shot example turns, and format factory, and negotiates an
  `A2uiRequestProcessor` for a client's renderer capabilities.
- **`A2uiRequestProcessor`**: Request-scoped facade that binds the catalogs
  negotiated for one request to an `InferenceFormat` (defaulting to
  `ExpressFormat`). It exposes `prompt_snippet` for the system prompt, and
  `parse_response()` and `open_stream()`, which parse and validate the model's
  response.

The agent creates its generators once. Each request gets its own processor,
negotiated from the capabilities that the client sent with the request, so the
prompt and validation use the catalogs that this client renders.

## Prerequisites

- Install the SDK: `pip install a2ui-agent-sdk`
- To serve A2UI over A2A, also install the A2A extension: `pip install a2ui-a2a`
- To use the ADK toolset and converters, also install the ADK extension: `pip install "a2ui-adk[a2a]"`

## Generating A2UI Messages

### Step 1: Set up the Generator and Request Processor

Load your catalogs into an `A2uiGenerator` when the agent starts. When a
request arrives, negotiate an `A2uiRequestProcessor` for the client's renderer
capabilities.

```python
from a2ui.core.basic_catalog import BasicCatalog
from a2ui.core.schema import ProtocolVersion
from a2ui.processor import A2uiGenerator, CatalogConfig

# At startup: the catalogs that the agent supports (basic or bring your own)
catalogs = [
    CatalogConfig(BasicCatalog(ProtocolVersion.V1_0)),
    CatalogConfig.from_path("path/to/catalog.json"),
]
# ExpressFormatFactory is the default and supports incremental streaming via
# processor.open_stream(); pass DirectJsonFormatFactory for JSON output or
# multi-catalog v0.9
generator = A2uiGenerator(catalogs)

# Per request: the capabilities that the client sent, keyed by protocol version
processor = generator.create_processor({
    "1.0": {"supportedCatalogIds": [BasicCatalog(ProtocolVersion.V1_0).catalog_id]}
})
```

The client sends its capabilities in the metadata of the A2A message, under
`a2uiRendererCapabilities` (`A2UI_RENDERER_CAPABILITIES_KEY` in `a2ui.constants`),
keyed by protocol version as above, so the agent passes them to
`create_processor` unchanged. For v0.8 and v0.9/v0.9.1, capabilities are sent
under `a2uiClientCapabilities` (`A2UI_CLIENT_CAPABILITIES_KEY`), and v0.8
capabilities may also be the entry itself, `{"supportedCatalogIds": [...]}`, as
the v0.8 specification defines them. A web client built on `@a2ui/web_core` can
get them from its renderer with `processor.getRendererCapabilities({versions:
['1.0']})`. `create_processor` raises an `A2uiError` if the client sent no
capabilities, or if they are malformed or name none of the agent's catalogs.

Notes:

- A processor needs at least one active catalog, and all of its catalogs must
  target compatible protocol versions. `processor.prompt_snippet` describes all
  of them.
- To shape a catalog, such as pruning components or functions, pass
  `transformers` to `CatalogConfig`. `transformed_catalog` applies them in order.
- When `examples` (a sequence of message turns) are passed to `A2uiGenerator`,
  each example turn is validated against `processor.active_catalogs` when a
  processor is created (raising `A2uiValidationError` if invalid) and rendered
  into `processor.prompt_snippet`.
- `A2uiRequestProcessor(catalogs)` can also be created directly from catalogs,
  for example in a script that prints the prompt for a set of catalogs.
- You can define one `A2uiGenerator` for each protocol version and select the
  one for the version that the request activates.
  See [Multiple Version Support](#3-multiple-version-support) for more details.

#### Choose an Inference Format

The inference format is the notation the model writes A2UI in. The generator's
format factory decides it, and every processor the generator creates uses it
for both the prompt snippet and the parser.

- **Express** (`ExpressFormatFactory`, the default): the model writes a compact
  notation inside `<a2ui>` tags, which the SDK compiles into A2UI messages. It
  needs far fewer output tokens than JSON, so responses arrive sooner, and it
  supports incremental streaming via `processor.open_stream()` as well as
  whole-response parsing via `processor.parse_response()`.
- **Direct JSON** (`DirectJsonFormatFactory`): the model writes A2UI messages
  as JSON inside `<a2ui-json>` tags. It also supports incremental streaming via
  `processor.open_stream()` (emitting an `updateComponents` or
  `updateDataModel` as soon as part of it reads, and again each time it grows,
  and any other message once its object closes; see
  [Option B](#option-b-incremental-streaming-parsing-advanced)) and supports
  multi-catalog v0.9 payloads.

```python
from a2ui.inference_formats import DirectJsonFormatFactory, ExpressFormatFactory

# The default, written out (compact notation, supports streaming).
generator = A2uiGenerator(catalogs, inference_format_factory=ExpressFormatFactory())

# Direct JSON, for raw JSON output or multi-catalog v0.9 (also supports streaming).
generator = A2uiGenerator(catalogs, inference_format_factory=DirectJsonFormatFactory())
```

`create_processor` also takes an `inference_format_factory` that overrides the
generator's for one request.

### Step 2: Generate System Prompt

Use the request's `processor.prompt_snippet` to produce the A2UI part of the
system prompt, and combine it with your agent's role and workflow
instructions. The snippet describes the format, the catalogs negotiated for
the request (including inline catalogs that the client sent, when the
generator was created with `accepts_inline_catalogs=True`), and the
generator's examples, so build the prompt per request.

```python
instruction = "\n\n".join([
    "You are a helpful assistant...",
    "# Workflow\nAnalyze the request and return UI...",
    processor.prompt_snippet,
])
```

Give few-shot examples to the generator, as message turns, rather than adding
them to the prompt yourself. Creating a processor checks each example against
the request's catalogs, and the snippet writes them in the format's notation,
so the same examples serve Direct JSON and Express.

```python
import json

from a2ui.inference_formats import to_message_models

with open("path/to/examples/contact_card.json", encoding="utf-8") as f:
    contact_card = to_message_models(json.load(f))

generator = A2uiGenerator(catalogs, examples=[contact_card])
```

To save tokens, shape what the snippet describes when you set up the
generator:

```python
from a2ui.catalog_transformers import ComponentPruningTransformer
from a2ui.inference_formats import ExpressFormatFactory
from a2ui.processor import A2uiGenerator, CatalogConfig

generator = A2uiGenerator(
    [
        # Keep only some components of the catalog.
        CatalogConfig(
            BasicCatalog(ProtocolVersion.V1_0),
            transformers=[ComponentPruningTransformer(["Text", "Button", "Column"])],
        )
    ],
    # Keep only some messages of the agent-to-renderer schema.
    inference_format_factory=ExpressFormatFactory(
        allowed_messages=["createSurface", "updateComponents"],
    ),
)
```

`DirectJsonFormatFactory` takes `allowed_messages` too.

### Step 3: Build an LLM Agent with the System Prompt

Configure your `LlmAgent` using the generated system instructions. This agent
serves as the core logic for interpreting user queries and deciding when to
generate rich UI responses.

Since the instruction belongs to the request, build the `LlmAgent` and its
`Runner` per request. Share one session service across the runners, so that a
conversation keeps its history from one request to the next.

```python
from google.adk.agents.llm_agent import LlmAgent
from google.adk.models.lite_llm import LiteLlm
from google.adk.runners import Runner
from google.adk.sessions import InMemorySessionService

# At startup
session_service = InMemorySessionService()

# Per request
agent = LlmAgent(
    model=LiteLlm(model=LITELLM_MODEL),
    name="Your agent name",
    description="Your agent description.",
    instruction=instruction,
    tools=[],  # Your tools
)
runner = Runner(app_name=APP_NAME, agent=agent, session_service=session_service)
```

An agent that uses the ADK `SendA2uiToClientToolset` can instead give the
toolset each request's processor; see
[Dynamic Schemas](#2-dynamic-schemas-context-aware).

### Step 4: Process Request and Stream UI

The final step is to build an executor (or a custom streaming handler) that
manages the runtime lifecycle of a request: running the LLM, validating the
generated JSON, and streaming parts to the client.

#### 4a. Build an Agent Executor

Build an agent executor that uses the agent to process requests.

```python
from a2a.server.agent_execution import AgentExecutor


class MyAgentExecutor(AgentExecutor):
  def __init__(self, agent: LlmAgent):
    self.agent = agent
    # ...


agent_executor = MyAgentExecutor(agent=agent)
```

#### 4b. A2UI Extension Version Negotiation

Before processing a request, negotiate which version of the A2UI extension to activate based on the client request and your agent's advertised capabilities.

```python
from a2ui.a2a import try_activate_a2ui_extension
from a2ui.constants import A2UI_RENDERER_CAPABILITIES_KEY

# In your request handler:
version = try_activate_a2ui_extension(context, agent_card)

if version:
    # Negotiate the request's processor with the generator of that version
    # (for v0.8/v0.9, read A2UI_CLIENT_CAPABILITIES_KEY instead)
    capabilities = (context.message.metadata or {}).get(A2UI_RENDERER_CAPABILITIES_KEY)
    processor = generators[version].create_processor(capabilities)
```

#### 4c. Select a Parsing Strategy

Depending on your latency requirements, choose between waiting for the full response or parsing text chunks incrementally.

##### Option A: Full-Response Parsing

Use this approach if you wait for the LLM to finish its entire response before processing and sending UI to the client. It is simpler to implement.

**1. Parse, Validate, and Fix**

`processor.parse_response(full_text)` parses, heals simple JSON formatting errors (e.g., trailing commas), and validates every A2UI block against `processor.active_catalogs` in a single call. It raises an `A2uiError`, such as `A2uiValidationError`, if a renderer holding the catalogs would reject the payload. Validation always runs; there is no option to skip it.

```python
from a2ui.parser import A2uiPart

# Parse and validate the full response into parts
response_parts = processor.parse_response(full_text)

for part in response_parts:
  if isinstance(part, A2uiPart):
    # part.a2ui contains the validated AgentToRendererMessage objects
    ...
```

**2. Convert to A2A Parts**

`to_a2a_parts` from `a2ui.a2a` turns the parts into A2A `Part` objects: a
`TextPart` for text and a `DataPart` with the A2UI MIME type for each message.
Catch the error to retry with a prompt that says what was wrong:

```python
from a2ui.a2a import to_a2a_parts
from a2ui.core import A2uiError

try:
    parts = to_a2a_parts(processor.parse_response(full_text), version=version)
except A2uiError as e:
    # Ask the model again, quoting the error.
    ...
else:
    yield {"is_task_complete": True, "parts": parts}
```

To wrap single messages yourself, use the `create_a2ui_part` helper. It takes a
message dictionary, so convert the models in `A2uiPart.a2ui` with
`to_message_dicts` from `a2ui.inference_formats` first. When you pass `version`
for v0.9 or later, a message without a `version` field gets the one that
version requires, so you give the version once.

##### Option B: Incremental Streaming Parsing (Advanced)

Use this approach for sub-second UI updates. Both `ExpressFormatFactory` (the default) and `DirectJsonFormatFactory` support incremental streaming via `processor.open_stream()`. The stream parses, heals, and checks output _incrementally_ as chunks arrive from the LLM. For Express, the stream compiles and emits each complete statement as it arrives and heals open progressive strings in place. For Direct JSON, it emits an `updateComponents` or `updateDataModel` (v0.8's `surfaceUpdate` or `dataModelUpdate`) as soon as part of it reads, by closing the open braces and brackets, and emits it again each time it grows. Any other message, such as `createSurface`, `deleteSurface` or `callRendererFunction`, waits until its object closes, and the messages after it wait with it. Each chunk is read once: the stream goes on from where the previous chunk left off and checks a growing message only for what it gains, so streaming a response takes time in proportion to its length. Open the stream with `processor.open_stream()`, so that it checks each message against `processor.active_catalogs`: each component is checked against the catalog its surface uses or, from v1.0 on, the catalog the component names.

A string still being written is emitted only for the format's progressive keys, whose open strings the stream closes where they stand. `ExpressFormatFactory()` heals `text` progressively by default (`DEFAULT_EXPRESS_PROGRESSIVE_KEYS` from `a2ui.agent`). By contrast, the default `DirectJsonFormatFactory()` has no progressive keys, so a message with an open string waits until the string closes; to show text as it is written in Direct JSON, pass `progressive_keys`, for example `DirectJsonFormatFactory(progressive_keys=DEFAULT_PROGRESSIVE_KEYS)` with `DEFAULT_PROGRESSIVE_KEYS` from `a2ui.constants`.

> [!IMPORTANT]
> **Prerequisite**: To use incremental streaming, your agent executor must support streaming mode. In ADK, enable this using `RunConfig`:
>
> ```python
> run_config=run_config.RunConfig(
>     streaming_mode=run_config.StreamingMode.SSE
> )
> ```
>
> In this mode, ADK sends a response's text in partial events (`event.partial` is `True`), and then the whole text again in a final event. Skip the text of a final event that follows partial events, or the stream reads the response twice. A response that arrives in one event, with no partial events before it, is fed to the stream as usual.

```python
from a2ui.a2a import to_a2a_parts

processor = generator.create_processor(capabilities)
# One stream per response.
stream = processor.open_stream()

# Inside your LLM stream loop:
for chunk in llm_response_stream:
    # Yield text and partial UI updates as soon as they are ready.
    if parts := to_a2a_parts(stream.feed(chunk.text), version=version):
        yield {"is_task_complete": False, "parts": parts}

# After the last chunk, close the stream. It emits the text still held back as a
# possible tag, and raises if a block was left open.
if parts := to_a2a_parts(stream.close(), version=version):
    yield {"is_task_complete": False, "parts": parts}
```

Always call `close()` after the last chunk: without it, trailing text that
could still have started a tag is never emitted, and a block the model left
open goes unreported.

`feed` and `close` raise an `A2uiError` when a message is invalid. The renderer
already has the messages emitted before the error, and they may leave a surface
incomplete: references and the root are checked only when a block closes. Read
the retry with `processor.open_stream(state=stream.state)`, so it is checked
against what the renderer holds.

`stream_response_to_parts` from `a2ui.a2a` runs the same loop, closes the
stream after the last token, and converts the parts to A2A parts:

```python
from a2ui.a2a import stream_response_to_parts
from a2ui.core import A2uiError

stream = processor.open_stream()
try:
    async for part in stream_response_to_parts(stream, token_stream, version=version):
        yield {"is_task_complete": False, "parts": [part]}
except A2uiError as e:
    # Ask the model again, quoting the error, and read the retry with
    # processor.open_stream(state=stream.state).
    ...
```

> [!TIP]
> The Direct JSON stream re-emits a message only when its content changes. Change detection is per message, so a growing `updateComponents` is re-sent with all of its components so far, not only the changed ones.

#### 4d. Chat and Canvas UIs

The processor checks each response against a `RendererState`, the agent's
mirror of the surfaces the renderer holds. How long that state lives is what
separates the two ways an agent shows UI.

In a chat, each turn shows new UI. Pass no state: each call checks the response
against an empty state, so from v0.9 on, a response that updates a surface it
did not create is rejected. (A v0.8 renderer buffers updates to a surface until
its `beginRendering`, so a v0.8 response may send updates before
`beginRendering`, but one that never sends it is rejected too.) An agent that
updates surfaces from earlier turns is a canvas.

```python
parts = processor.parse_response(text)
```

In a canvas, turns update the same surfaces. Keep one state for the whole
conversation and pass it every turn, streamed or not. A turn that refers to a
component no turn sent, or that creates a cycle with components from earlier
turns, is then rejected.

```python
state = processor.create_state()

# Turn 1, parsed whole: applied all or nothing.
parts = processor.parse_response(text, state=state)

# Turn 2, streamed: a new stream that applies what it emits to the same state.
stream = processor.open_stream(state=state)
for chunk in llm_response_stream:
    send(stream.feed(chunk.text))
send(stream.close())
```

A response parsed whole is applied to the state only if all of it is valid. A
streamed response cannot be undone, since the renderer has already received
what was emitted, so after a failure the state keeps the emitted messages. The
next turn is not required to make the components they added reachable, since
no message removes a component, but it must resolve their dangling references
and give the surface its root.

To avoid passing the state on every call, bind it when creating the
processor. Calls that pass no state then use it:

```python
processor = generator.create_processor(capabilities, state=state)
parts = processor.parse_response(text)
stream = processor.open_stream()
```

The state checks every component a turn adds or replaces: it must be reachable
from the root. A component that a turn leaves unreachable, by rewriting its
parent's children, is accepted, since the protocol has no message that removes
one component.

The state holds the surfaces as they now stand, not the messages that built
them, and lives in memory, so keep it with the conversation session, for
example in a dict keyed by session id. A state rejects an update to a surface
it never saw created, as the renderer would. Since the processor is created per
request, the state must hold the request's catalogs in the same order, or the
processor raises `A2uiCatalogError`. The active catalogs follow the order of
the client's `supportedCatalogIds`, so a client that reorders its list needs a
new state too. Check with `processor.accepts_state(state)`, and start a new
state with `processor.create_state()` when it returns False:

```python
state = states.get(session_id)
if state is None or not processor.accepts_state(state):
    state = states[session_id] = processor.create_state()
```

A sub-agent that updates a surface another agent created can make its state
with `RendererState(catalogs, assume_unknown_surfaces=True)`. That state
accepts updates to surfaces it never saw created, and still checks their
components. If several catalogs are active, pass the catalog of each of those
surfaces in `surface_catalog_ids`. Otherwise the state picks the first catalog
that fits and keeps it.

#### 4e. Showing the Model's Thinking

If your app shows the model's thinking to the user while the answer is on its
way, much of that thinking is about A2UI: the code the model plans to write,
its data model and the checks it runs. Pass each thought through
`remove_a2ui_thinking` from `a2ui-core` before showing it. The function
removes every sentence with inline code, a data path such as `$/form/name`, or
a protocol term such as A2UI, JSON or data model, and keeps the rest:

```python
from a2ui.core import remove_a2ui_thinking

shown = remove_a2ui_thinking(thought)
if shown.strip():
    show_thinking(shown)
```

The terms also match a sentence about the user's own code or JSON, so an agent
whose users ask about code should show the thinking unfiltered.

## Use Cases

### 1. Simple Agents with Static Schemas

For agents with a fixed set of catalogs, build the system instruction from the
request's `processor.prompt_snippet`, and the agent around it.

```python
# Per request
processor = generator.create_processor(capabilities)
instruction = "\n\n".join([
    "You are a helpful assistant...",
    "# Workflow\nAnalyze the request and return UI...",
    "# UI Description\nUse the following components...",
    processor.prompt_snippet,
])

# Use with your LLM framework (e.g., ADK)
agent = LlmAgent(model=..., name="...", instruction=instruction)
```

### 2. Dynamic Schemas (Context-Aware)

Some agents may need to attach different catalogs or examples depending on the
user's request, client capabilities, or conversational context. This is common
for dashboard-style agents that support multiple distinct visualization types (
e.g., Charts vs. Maps).

#### 2a. Negotiating a Processor per Request

In a dynamic scenario, the agent's instruction doesn't name a catalog. Instead,
you configure an `A2uiGenerator` once with `CatalogConfig(catalog)` and
`accepts_inline_catalogs=True`, and call `generator.create_processor(capabilities)`
for each request (e.g., during session preparation) to negotiate the active
catalogs. The processor holds the catalogs, the example turns and the
inference format.

Don't store the processor in ADK's session state. The database, SQLite and
Vertex AI session services save state as JSON, which a processor can't be
written as, and every session service copies the state each time it loads a
session, so a `RendererState` bound to a stored processor loses each turn's
changes. Put it in an `A2uiProcessorStore` instead, which keeps the processor
of each session's latest request in memory.

```python
from a2ui.a2a import try_activate_a2ui_extension
from a2ui.adk import A2uiProcessorStore
from a2ui.constants import A2UI_RENDERER_CAPABILITIES_KEY

processors = A2uiProcessorStore()


# In your AgentExecutor subclass
async def _prepare_session(self, context, run_request, runner):
  session = await super()._prepare_session(context, run_request, runner)

  processor = None
  if try_activate_a2ui_extension(context, self.agent_card):
    # 1. Determine renderer capabilities from metadata, keyed by protocol
    #    version, for example {"1.0": {"supportedCatalogIds": [...]}}
    #    (for v0.8/v0.9, read A2UI_CLIENT_CAPABILITIES_KEY instead)
    capabilities = (context.message.metadata or {}).get(A2UI_RENDERER_CAPABILITIES_KEY)

    # 2. Negotiate a request processor for the client capabilities
    processor = self.generator.create_processor(capabilities)

  # 3. Store it for the toolset and the converter. A request without A2UI
  #    clears the processor of an earlier one.
  processors.set(session.id, processor)
  return session
```

The store holds one processor per session and evicts nothing on its own, so
call `processors.remove(session_id)` when a session ends.

#### 2b. Reading the Processor

`SendA2uiToClientToolset` and `A2uiEventConverter` each take the request's
processor, or a **provider**: a callable that returns it from the current
context at runtime. `A2uiProcessorStore.get` is such a provider, and
`A2uiProcessorStore.is_enabled` tells the toolset whether the request has a
processor.

```python
from a2ui.adk import A2uiEventConverter, SendA2uiToClientToolset

ui_toolset = SendA2uiToClientToolset(
    a2ui_enabled=processors.is_enabled,
    a2ui_processor=processors.get,
)
config = A2aAgentExecutorConfig(
    event_converter=A2uiEventConverter(a2ui_processor=processors.get)
)
```

An agent whose catalogs don't depend on the request can pass one processor
instead: `SendA2uiToClientToolset(a2ui_enabled=True, a2ui_processor=processor)`
and `A2uiEventConverter(a2ui_processor=processor)`. That processor must not
have a `RendererState` bound to it, since every conversation would share the
state; both log a warning if it has one.

##### Canvas agents

A canvas agent checks each tool call and each text-based A2UI block against
the conversation's `RendererState`. Keep the states in memory, keyed by session
ID, and bind the session's state to the request's processor when the session
is prepared:

```python
renderer_states: dict[str, RendererState] = {}


# In your AgentExecutor subclass, after negotiating `processor` as above
state = renderer_states.get(session.id)
if state is None or not processor.accepts_state(state):
  # A new conversation, or the client's catalogs changed.
  state = renderer_states[session.id] = processor.create_state()
processors.set(
    session.id, self.generator.create_processor(capabilities, state=state)
)
```

The toolset and the converter both get this processor from the store, so the
changes from tool calls and from text-based A2UI are kept for the next turn.

#### 2c. Runtime Validation

When the LLM calls the UI tool, the toolset uses the request's processor
(whose inference format is Express unless the generator was given another
`inference_format_factory`) to:

1. **Generate Instructions**: Add the format's rules, the catalogs and the
   examples, written by the format's prompt generator, to the LLM's system
   prompt for that turn. A section the agent's system instruction already
   holds, such as when it includes `processor.prompt_snippet`, is not added
   again.
2. **Compile Payloads**: Compile the tool's `a2ui_payload` argument into A2UI
   messages with the format's parser.
3. **Validate Payloads**: Validate the messages against the `RendererState`
   bound to the processor (for Canvas UIs), or with
   `a2ui.utils.validate_payload` when there is none, and return them as A2UI
   JSON.

### 3. Multiple Version Support

To support multiple protocol versions (for example, v0.9 and v1.0), create one
`A2uiGenerator` for each version when the agent starts, and list each in the
agent card. At runtime, use `try_activate_a2ui_extension` to negotiate the
version, and create the request's processor with that version's generator.

```python
from a2ui.a2a import get_a2ui_agent_extension, try_activate_a2ui_extension
from a2ui.constants import A2UI_CLIENT_CAPABILITIES_KEY, A2UI_RENDERER_CAPABILITIES_KEY
from a2ui.core.basic_catalog import BasicCatalog
from a2ui.core.schema import ProtocolVersion
from a2ui.inference_formats import DirectJsonFormatFactory
from a2ui.processor import A2uiGenerator, CatalogConfig

# During initialization: one generator per supported version
generators = {
    ProtocolVersion.V1_0: A2uiGenerator(
        [CatalogConfig(BasicCatalog(ProtocolVersion.V1_0))],
    ),
    ProtocolVersion.V0_9: A2uiGenerator(
        [CatalogConfig(BasicCatalog(ProtocolVersion.V0_9))],
        inference_format_factory=DirectJsonFormatFactory(),
    ),
}
extensions = [
    get_a2ui_agent_extension(
        version,
        supported_catalog_ids=[
            c.transformed_catalog.catalog_id for c in generator.catalogs
        ],
    )
    for version, generator in generators.items()
]

# Per request: select the generator for the negotiated version
version = try_activate_a2ui_extension(context, self.agent_card)

if version:
    capabilities_key = (
        A2UI_RENDERER_CAPABILITIES_KEY
        if version == ProtocolVersion.V1_0
        else A2UI_CLIENT_CAPABILITIES_KEY
    )
    capabilities = (context.message.metadata or {}).get(capabilities_key)
    processor = generators[version].create_processor(capabilities)
    runner = build_runner(build_instruction(processor))
else:
    # Fall back to the text agent
    processor = None
    runner = text_runner
```

### 4. Orchestration and Delegation

Orchestrator agents delegate work to sub-agents. They often need to propagate UI
capabilities and handle cross-agent UI state.

The orchestrator inspects sub-agent capabilities and aggregates their supported
catalog IDs into its own `AgentCard`.

```python
# Aggregating capabilities from sub-agents
supported_catalog_ids = set()
for subagent in subagents:
  # ... fetch subagent_card ...
  for extension in subagent_card.capabilities.extensions:
    if extension.uri == get_a2ui_extension_uri(ProtocolVersion.V1_0):
      supported_catalog_ids.update(
        extension.params.get("supportedCatalogIds") or [])

# Creating the orchestrator's AgentCard
agent_card = AgentCard(
    capabilities=AgentCapabilities(
        extensions=[
            get_a2ui_agent_extension(
                version=ProtocolVersion.V1_0,  # Specify the version to advertise
                supported_catalog_ids=list(supported_catalog_ids),
            )
        ]
    )
)
```

#### Setting or Propagating Renderer Capabilities on Remote A2A Agents

When calling remote A2A agents (such as delegating to a sub-agent or proxying to a backend A2A stubby agent) via ADK `RemoteA2aAgent`, you must ensure that the remote agent receives the client's UI capabilities in the `metadata` field of the A2A `Message` under the key `a2uiRendererCapabilities` (or `a2uiClientCapabilities` for v0.8/v0.9).

You can configure an `A2aRemoteAgentConfig` with a `before_request` interceptor (`RequestInterceptor`) to inject this metadata. There are two common scenarios:

##### Scenario 1: Propagating Capabilities from Session State (Orchestrator)

When an orchestrator receives an A2A request from a client, it captures the renderer capabilities into session state. When calling a sub-agent via `RemoteA2aAgent`, the interceptor propagates those capabilities from `ctx.session.state`:

```python
from a2a.types import Message as A2AMessage
from a2ui.constants import A2UI_RENDERER_CAPABILITIES_KEY
from google.adk.a2a.agent.config import A2aRemoteAgentConfig, ParametersConfig, RequestInterceptor
from google.adk.agents.invocation_context import InvocationContext
from google.adk.agents.remote_a2a_agent import RemoteA2aAgent

async def propagate_capabilities_interceptor(
    ctx: InvocationContext,
    message: A2AMessage,
    params: ParametersConfig,
) -> tuple[A2AMessage, ParametersConfig]:
  # Retrieve capabilities saved earlier in session context state
  if ctx.session and ctx.session.state:
    renderer_capabilities = ctx.session.state.get("renderer_capabilities")
    if renderer_capabilities:
      if message.metadata is None:
        message.metadata = {}
      message.metadata[A2UI_RENDERER_CAPABILITIES_KEY] = renderer_capabilities
  return message, params

remote_agent_config = A2aRemoteAgentConfig(
    request_interceptors=[
        RequestInterceptor(before_request=propagate_capabilities_interceptor)
    ]
)

remote_a2a_agent = RemoteA2aAgent(
    name="subagent_name",
    agent_card=subagent_card,
    config=remote_agent_config,
    # ...
)
```

##### Scenario 2: Explicitly Setting Capabilities for Proxy Agents

When acting as a proxy connecting a non-A2A frontend (such as Orcas UI) to a remote A2A backend stubby agent, the incoming frontend request does not have A2A metadata. The proxy agent configures a `before_request` interceptor to explicitly construct and inject the supported renderer capabilities on outgoing requests:

```python
from a2a.types import Message as A2AMessage
from a2ui.constants import A2UI_RENDERER_CAPABILITIES_KEY
from google.adk.a2a.agent.config import A2aRemoteAgentConfig, ParametersConfig, RequestInterceptor
from google.adk.agents.invocation_context import InvocationContext
from google.adk.agents.remote_a2a_agent import RemoteA2aAgent

async def set_proxy_capabilities_interceptor(
    ctx: InvocationContext,
    message: A2AMessage,
    params: ParametersConfig,
) -> tuple[A2AMessage, ParametersConfig]:
  if message.metadata is None:
    message.metadata = {}

  # Explicitly define what the proxy or UI client supports
  message.metadata[A2UI_RENDERER_CAPABILITIES_KEY] = {
      "1.0": {
          "supportedCatalogIds": [
              "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json"
          ],
      },
  }
  return message, params

proxy_agent_config = A2aRemoteAgentConfig(
    request_interceptors=[
        RequestInterceptor(before_request=set_proxy_capabilities_interceptor)
    ]
)

remote_stubby_agent = RemoteA2aAgent(
    name="stubby_backend",
    agent_card=agent_card,
    config=proxy_agent_config,
    # ...
)
```

### 5. Agent Functions

From v1.0, a renderer that evaluates a function it has no implementation for
sends `callAgentFunction` to the agent, and the agent answers with
`agentFunctionResponse`. `RendererToAgentMessageProcessor` in `a2ui.rpc`
answers those calls, and is the entry point for the other messages a renderer
sends. In the other direction, the agent sends `callRendererFunction` with
`RendererFunctionCalls`, and the renderer answers with
`rendererFunctionResponse`. Neither depends on an agent framework.

#### 5a. Declaring Agent Functions

An agent function is a catalog function whose handler runs on the agent. Add
agent functions to the agent's copy of a catalog with
`copy_with(agent_functions=...)`, or, for a catalog built in code, list them in
its `functions`:

```python
from a2ui.core import AgentFunction, AgentFunctionContext
from a2ui.processor import A2uiGenerator, CatalogConfig


async def fetch_fx_rate(args: dict, context: AgentFunctionContext) -> str:
    rate = await rates_service.lookup(args["base"], args["target"])
    return f"1 {args['base']} = {rate} {args['target']}"


fx_rate = AgentFunction(
    "fetchFxRate",
    handler=fetch_fx_rate,
    return_type="string",
    schema={
        "type": "object",
        "properties": {
            "base": {"type": "string"},
            "target": {"type": "string", "default": "USD"},
        },
        "required": ["base"],
        "additionalProperties": False,
    },
    description="The current exchange rate from base to target, as text.",
)

catalog = CatalogConfig.from_path("path/to/catalog.json").catalog
generator = A2uiGenerator([CatalogConfig(catalog.copy_with(agent_functions=[fx_rate]))])
```

A handler takes the validated arguments, and, if it has a second parameter,
the call's `AgentFunctionContext`; `def handler(args)` is fine too. An agent
function needs a name of its own. If the catalog document already declares the
function (without an implementation), build it with
`AgentFunction.from_api(catalog.functions["fetchFxRate"], handler)` instead,
which keeps the declaration as written and replaces it.

Agent functions are ordinary entries of `catalog.functions`, so the prompt
describes them and validation accepts model output that calls them, while an
undeclared name is still rejected. The model writes a call to an agent
function the same way as any other call, such as
`{"@call": "fetchFxRate", "args": {"base": "EUR"}}`. The renderer shows a
pending value (null) until the response arrives, so if a function is slow or
shouldn't be used in places such as `checks`, say so in its `description`.

#### 5b. Processing Renderer Messages

Build a `RendererToAgentMessageProcessor` from the agent's catalogs and pass it
each message the renderer sends. `process_message` returns a `ProcessResult`
with the replies to send and whether the message was handled:

```python
from a2ui.rpc import RendererToAgentMessageProcessor

processor = RendererToAgentMessageProcessor(request_processor.active_catalogs)

result = await processor.process_message(message)
for reply in result.replies:
    await send_to_renderer(reply.model_dump(by_alias=True, exclude_unset=True))
if not result.handled:
    ...  # run the agent's turn
```

Serialize replies with `exclude_unset=True`, not `exclude_none=True`: a
handler that returns `None` sends `"value": null`, which the response must
carry. Parsed JSON must have `"version": "1.0"`; the v1.0 message classes,
which `a2ui.rpc` re-exports, are accepted as they are. The processor takes one
message at a time: to process a batch, call `process_message` for each, so you
choose whether they run one after another or concurrently and how a failing
message affects the others.

The processor handles each kind of message as follows:

1. `callAgentFunction` is always handled, with exactly one
   `agentFunctionResponse` in `replies`.
2. `action`, `error` and `rendererFunctionResponse` are handled by the
   `on_action`, `on_error` and `on_renderer_function_response` callbacks, if
   set. The processor validates the message against its v1.0 schema model,
   awaits the callback (sync or async) with the model, and replies with
   nothing. A callback that returns `False` declines the message, which is
   then not handled, so it can take some messages and leave the rest to the
   model's turn; returning `None` or `True` means handled. Without the
   callback, the message is left unhandled, without being validated, so a
   framework can pass it on to the model's turn.
3. Anything else, such as an unknown message, one with two message keys or
   one without `"version": "1.0"`, raises `A2uiValidationError`, as does a
   malformed message for a callback.
   An exception from a callback propagates.

It answers each `callAgentFunction` as follows:

1. It copies the call's `functionCallId` into the response. A call without one,
   or with an empty one, can't be answered and raises `A2uiValidationError`.
2. A call with an empty `surfaceId` or function name gets
   `INVALID_FUNCTION_CALL`.
3. A function or `catalogId` that the agent's catalogs don't have gets
   `UNKNOWN_FUNCTION`.
4. Arguments that fail the function's schema get `INVALID_FUNCTION_CALL`, with
   the validation error in the message. The handler receives the validated
   arguments, with the schema's defaults applied.
5. A handler that raises gets `EXECUTION_ERROR`, with the exception's message,
   even if it raises `TimeoutError`. The traceback is logged and not sent. To send another code, such as
   `PROVIDER_NOT_FOUND`, raise `A2uiRpcError(message, code=...)` from
   `a2ui.core`.
6. The handler's context, an `AgentFunctionContext`, gives the call's
   `catalog_id`, `surface_id` and `function_call_id`.

Async handlers run on the caller's event loop. Sync handlers run on a worker
thread through `asyncio.to_thread`, so a blocking handler doesn't stall the
loop; make sure a sync handler is safe to run on another thread.
`agent_function_timeout` (a finite positive number of seconds) cancels a
handler that takes too long and replies `EXECUTION_ERROR`. There's no default, because the renderer already
times out its calls. A sync handler can't be stopped: the reply is sent, but
its thread runs to the end. Cancelling a `process_message` call cancels its
handler and sends nothing.

The processor keeps nothing about a message once it has processed it, so one
processor can serve many conversations, or you can build one per request from
the active catalogs. Each catalog needs its own ID: two catalogs with one ID
raise `A2uiCatalogError`.

#### 5c. Calling Renderer Functions

`RendererFunctionCalls` sends `callRendererFunction` and matches up the
responses. Use one instance per conversation, and pass its `resolve` method as
the processor's `on_renderer_function_response` callback. `call` returns the
message to send and a future, without waiting:

```python
from a2ui.rpc import RendererFunctionCalls, RendererToAgentMessageProcessor

calls = RendererFunctionCalls(catalogs=request_processor.active_catalogs)
processor = RendererToAgentMessageProcessor(
    request_processor.active_catalogs,
    on_renderer_function_response=calls.resolve,
)

message, result = calls.call(
    catalog_id=CATALOG_ID, name="getLocation", args={}, surface_id="s1"
)
await send_to_renderer(message.model_dump(by_alias=True, exclude_unset=True))
location = await result  # settled when the processor gets the response
```

1. `call` always sets `catalogId`, which `callRendererFunction` requires,
   and generates the `functionCallId` unless you pass one. Before anything is
   built, registered or timed, it checks, in this order:
   1. `timeout`: anything but None or a finite positive number (a bool, NaN,
      infinity, zero or a negative number) raises `ValueError`;
   2. a disposed instance raises `A2uiRpcError` with code `DISPOSED`;
   3. an empty `function_call_id` raises with code `INVALID_FUNCTION_CALL`;
   4. an ID that is already pending raises with code `DUPLICATE`;
   5. `max_pending` reached raises with code `TOO_MANY_PENDING`;
   6. an empty `name`, then an empty `catalog_id`, raises with code
      `INVALID_FUNCTION_CALL`;
   7. a `name` that isn't a UAX #31 identifier or starts with `@` raises with
      code `INVALID_FUNCTION_CALL`;
   8. `args` that aren't a mapping with identifier keys and JSON values (null,
      booleans, strings, finite numbers, and lists and string-keyed mappings of
      these; NaN and infinity aren't JSON) raise with code
      `INVALID_FUNCTION_CALL`. Values aren't otherwise interpreted: a nested
      `@call` or `@path` object is just an object, which the renderer checks;
   9. last, the `catalogs` checks (item 7 below).

   An empty `surface_id` counts as none: the message leaves `surfaceId` out,
   and the renderer runs the function against an empty data model.

2. The instance belongs to the event loop where it is first used. `call` must
   run on that loop. `resolve` may be called from any thread.
3. A call fails with `A2uiRpcError` if the renderer answers with an error (with
   the renderer's code) or no answer arrives in time (code `TIMEOUT`). The
   timeout is 30 seconds by default; set `default_timeout` (None for no
   limit, which only the instance can set) or pass `timeout`
   to `call`.
4. Cancelling the future forgets the call. Responses to calls that are unknown,
   already answered, timed out or cancelled are logged at debug level and
   ignored. A malformed response is logged as a warning; if it names a pending
   call, that call fails at once with code `UNKNOWN_ERROR`.
5. `dispose(reason)` fails every pending call (code `CANCELLED`) and makes later
   `call`s raise. Dispose the instance when the conversation ends, or use it as
   `async with RendererFunctionCalls() as calls:`.
6. `max_pending` makes `call` raise instead of letting a looping model pile up
   calls that wait for an answer.
7. `catalogs`, such as `request_processor.active_catalogs`, makes `call` check
   the target before anything is registered or sent:
   - a `catalog_id` that names none of the catalogs, or a name that isn't one
     of that catalog's renderer functions (an agent function included, since
     it runs on the agent), raises `A2uiRpcError` with code
     `UNKNOWN_FUNCTION`;
   - a `rendererOnly` function (including one that leaves `allowedCallers`
     out), which the agent may not call, raises with code
     `INVALID_FUNCTION_CALL`;
   - a function that requires user activation raises with code
     `INVALID_FUNCTION_CALL`, since a call from the agent has no user
     gesture.

   The arguments aren't checked against the function's schema. Two catalogs
   with the same ID raise `A2uiCatalogError` when the instance is built.

8. `resolve` returns `True` when the response named a pending call and
   `False` for an unknown, late or duplicate one. As the processor's
   callback, it therefore declines responses it doesn't own, and
   `process_message` reports them as not handled. That matters because the
   inference formats also compile a function call the model writes on its
   own, such as `<a2ui>getLocation()</a2ui>`, into a `callRendererFunction`
   message that `RendererFunctionCalls` never saw: pass an unhandled response
   on to the model's turn. `is_pending(function_call_id)` checks a response
   without settling it.

The pending calls live in memory, so this suits a server that keeps a
conversation on one process, such as one holding a streaming connection. A
stateless server whose next request may reach another replica handles
`rendererFunctionResponse` in its own `on_renderer_function_response` callback
instead, for example by looking up saved state by `functionCallId`.

#### 5d. What Renderers Need

The renderer's catalog doesn't list the agent's functions, so how it treats a
payload that calls one depends on its validation settings:

1. Renderers that use the default validation need nothing. All v1.0 renderer
   cores accept functions they don't know by default, and route their calls
   to the agent.
2. A renderer with strict validation (`allowUnknownElements: false`) rejects
   the payload as calling an unrecognized function. It can either set
   `allowUnknownElements: true`, which keeps the other checks, or declare the
   agent functions it expects in its catalog without implementing them
   (schema-only), which keeps every check, including the argument schema, and
   still routes the calls. A strict renderer can take those declarations from
   the agent's catalog document: `catalog.to_json()` writes agent functions
   like any other function, without the handler.

#### 5e. With A2A and ADK

Over A2A, each A2UI message is one `DataPart` of the A2A message.
`a2ui-a2a` reads them with `get_a2ui_messages(message)` and wraps the
processor's replies with `create_a2ui_parts(replies)`, for an `AgentExecutor`
of your own.

With ADK and its `A2aAgentExecutor`, `a2ui-adk` answers agent function calls
for you. `a2ui_rpc_callback` returns a `before_agent_callback` that answers a
request holding only `callAgentFunction` messages, through a
`RendererToAgentMessageProcessor` built from the agent's catalogs, and skips
the agent. The renderer's other messages (`action`, `error`,
`rendererFunctionResponse`) go to the agent's turn:

```python
from a2ui.adk import a2ui_rpc_callback

agent = LlmAgent(..., before_agent_callback=a2ui_rpc_callback(catalogs=catalogs))
```

`catalogs` can also be a provider that returns the catalogs per context, such
as the session's `A2uiRequestProcessor.active_catalogs`. The agent function
calls and their replies stay in the session's events but not in the model's
prompt: `SendA2uiToClientToolset` removes them, and agents without it pass
`exclude_a2ui_rpc_from_prompt` as their `before_model_callback`.

To settle the agent's calls to renderer functions too, pass
`renderer_calls=A2uiRendererCallsStore().get`, which keeps one
`RendererFunctionCalls` per session, and add `a2ui_rpc_interceptor()` to the
executor's `execute_interceptors`, so a task whose request held only responses
ends `completed`. Only responses to pending calls are settled; any other
response goes to the agent's turn. See the
[`a2ui-adk` README](../a2ui_adk/README.md) for details.

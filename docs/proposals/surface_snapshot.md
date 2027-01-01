# Saving and rebuilding surfaces as messages

_Status: Draft_

_Created: 2026-12-16_

_Issue: [#4620](https://github.com/a2ui-project/a2ui/issues/4620). This document updates the [design draft](https://github.com/a2ui-project/a2ui/issues/4620#issuecomment-7741512730) that polina-c posted there, with the [suggestion](https://github.com/a2ui-project/a2ui/issues/4620#issuecomment-7762246031) by jacobsimionato to put the main logic in Core._

## Summary

The SDKs can turn messages into surfaces, but not surfaces back into messages. This proposal adds that direction, with no change to the protocol:

1. **Core**: `SurfaceModel.toMessages()` returns the messages that rebuild one surface.
2. **Agent SDK**: `RendererState.toMessages()` does the same for the surfaces of a state, and `RendererState.load()` reads the messages into a new state.

It covers v1.0 surfaces only. It changes the draft in the issue in five places:

| Topic          | Draft in the issue                                                                                  | This document                                                    | Why                                                                |
| :------------- | :-------------------------------------------------------------------------------------------------- | :--------------------------------------------------------------- | :----------------------------------------------------------------- |
| Where it lives | `RendererState`                                                                                     | `SurfaceModel` in Core, with a small call on `RendererState`     | Renderers need it too                                              |
| Message shape  | Not fixed: its script sends three messages, and the issue and a comment suggest one `createSurface` | `createSurface`, then `updateDataModel`, then `updateComponents` | A single `createSurface` can't carry every data model              |
| Loading        | Apply the messages to a new state                                                                   | A `load` call that applies them, then marks the surfaces checked | `commit` rejects a saved surface in which a component was replaced |
| Reconnecting   | Send the messages                                                                                   | Send `deleteSurface` first                                       | A renderer that still shows the surface rejects `createSurface`    |
| ADK            | The state in memory remains as a cache                                                              | Load the saved state in every turn                               | The memory of one instance misses the turns of the others          |

The results below come from the script in the [appendix](#appendix-the-script) (Python, `a2ui-agent-sdk` 0.14.1 and `a2ui-core` 0.9.0) and from the same cases in TypeScript (`@a2ui/agent` 0.4.0 and `@a2ui/web_core` 0.18.0). The Dart and Swift code was read, not run. The Python code that the script exercises in `RendererState` and `createSurface` is the same on `main`. Links to A2UI code point to commit `9b695fb3d`.

The statements about ADK were checked with `google-adk` 2.16.1 and `a2ui-adk` 0.5.0, whose code is the same on `main`. The check uses the real `Runner`, toolset and `DatabaseSessionService` on SQLite, with a scripted model ([output](#appendix-the-adk-checks)). `A2aAgentExecutor`, which calls `A2uiEventConverter`, was read, not run, and nothing ran on Agent Runtime or Cloud Run.

## Background

1. **`SurfaceModel`**. The Core class that holds one surface: its components, data model, catalogs and metadata. Renderers and the Agent SDK both use it. Swift calls it `SurfaceViewModel`.
2. **`RendererState`**. The Agent SDK's copy of the surfaces that a renderer holds. The agent checks each message against it before sending. An agent that updates surfaces across turns keeps one per conversation, in memory.
3. **Hosted agent**. An agent on a managed runtime, such as Agent Runtime or Cloud Run, where any instance can receive the next request.

## Problem

Three situations need the surfaces without the messages that built them:

1. **A hosted agent gets its next request on another instance.** The `RendererState` was in the memory of the first one. With an empty state, a valid update is rejected with "Surface not found". With `assume_unknown_surfaces`, a broken update is accepted too and reaches the renderer (steps 2 and 3 of the script). The session state of ADK does not help by itself: a `RendererState` written there is stored as its string representation, without an error.
2. **A renderer reconnects, reloads, or joins late.** The agent has to send what the renderer missed.
3. **A renderer wants to keep its own surfaces**, for example across a page reload. After 200 messages to a `MessageProcessor`, there is no compact form of the result.

There are two ways to do this today, and both have a cost:

1. **Keep every message and replay the log.** The log grows with the conversation and holds every old version of every component.
2. **Read the `SurfaceModel` and write the messages by hand.** It is easy to lose a field without an error: the obvious version drops the surface's `metadata` and each component's `@metadata`. The same mistake is possible inside the SDK. When a failed transaction restores a deleted surface, the Python SDK [copies it by hand](https://github.com/a2ui-project/a2ui/blob/9b695fb3d894fa4bb66870813ffcdb72686234d8/python/a2ui_agent/src/a2ui/utils/renderer_state.py#L1530-L1568) and loses both kinds of metadata (step 8, reported as [#4832](https://github.com/a2ui-project/a2ui/issues/4832)). The TypeScript SDK keeps them.

## Goals and non-goals

Goals:

- One implementation per language that knows how a surface maps back to messages.
- A defined round trip, checked by conformance tests.
- Saved data in an existing format: A2UI messages, which already state their protocol version.

Non-goals:

- A protocol change. In particular, renderers do not send their components to the agent. The draft rejects that option because every message would carry the whole surface, every renderer would have to implement it, and the agent would have to check components from a client it does not control.
- Restoring what the user did in hosts that store only the message stream. That is [#2932](https://github.com/a2ui-project/a2ui/issues/2932).
- v0.8 and v0.9 surfaces. The call throws for them.

## Proposal

### 1. Core: `SurfaceModel.toMessages()`

```ts
class SurfaceModel {
  /**
   * The messages that rebuild this surface in a processor that holds the same catalogs and
   * does not hold a surface with this id. The result shares no objects with the surface.
   */
  toMessages(): AgentToRendererMessage[];
}
```

`SurfaceModel` already holds everything that v1.0 messages can express:

| Message            | Field                                                          | Source                                                                  |
| :----------------- | :------------------------------------------------------------- | :---------------------------------------------------------------------- |
| `createSurface`    | `surfaceId`                                                    | `id`                                                                    |
|                    | `catalogId`                                                    | `defaultCatalog.id`; left out when the surface has no default           |
|                    | `sendDataModel`                                                | `sendDataModel`, when true                                              |
|                    | `metadata`                                                     | `metadata`, when set                                                    |
| `updateDataModel`  | `value`                                                        | `dataModel.get("/")`, with no `path`                                    |
| `updateComponents` | `id`, `component`, own properties, `@accessibility`, `@checks` | `id`, `type` and `properties` of each component, in the surface's order |
|                    | `@catalogId`                                                   | `catalog.id`, when it is not the surface's default catalog              |
|                    | `@metadata`                                                    | `metadata`, when set                                                    |

`updateComponents` is left out when the surface has no components, since the schema requires at least one. `theme` is not in the table because [v1.0 removed it](https://github.com/a2ui-project/a2ui/blob/9b695fb3d894fa4bb66870813ffcdb72686234d8/blueprints/modules/a2ui_core.blueprint.md?plain=1#L1374) from `createSurface`.

**Why not one `createSurface` with inline `components` and `dataModel`?** It is the more compact form, and the components are not a problem. The data model is:

| Data model                                | One `createSurface`                  | Separate `updateDataModel` |
| :---------------------------------------- | :----------------------------------- | :------------------------- |
| An object with no `null` at the top level | equal                                | equal                      |
| `{"a": null, "b": 1}`, set as a whole     | accepted, but `a` is lost            | equal                      |
| A list or a string at the root            | rejected: the schema wants an object | equal                      |

The second row is the important one, because it fails without an error. Core writes `createSurface.dataModel` [one key at a time](https://github.com/a2ui-project/a2ui/blob/9b695fb3d894fa4bb66870813ffcdb72686234d8/typescript/core/web_core/src/processing/message-processor.ts#L1323-L1340), and writing `null` to a path deletes it. Python does the same, and the Dart and Swift cores have the same loop.

The order of the three messages follows what `createSurface` does with inline fields: data first, then components. No component is created before the data it binds to.

### 2. Agent SDK: `RendererState.toMessages()` and `load()`

```ts
class RendererState {
  /** The messages that rebuild the given surfaces, or all of them. */
  toMessages(surfaceIds?: Iterable<string>): AgentToRendererMessage[];

  /** Applies messages from `toMessages` and marks their surfaces checked, or changes nothing. */
  load(messages: AgentToRendererMessage[]): string[];
}
```

`toMessages` calls `SurfaceModel.toMessages()` for each surface. It throws for a state that uses `assume_unknown_surfaces`, as the draft proposes: such a state also records placeholders and deleted surfaces, which messages can't express.

**Why `load` is needed.** When a turn replaces part of a surface, the old components stay in the state, unreachable from the root. No message removes a single component, so `check_topology` accepts them, and rejects only unreachable components that changed since the last check. In a new state, every component has just changed:

| How the saved messages are read     | Load     | Next valid update | Broken update |
| :---------------------------------- | :------- | :---------------- | :------------ |
| `commit(saved)`                     | rejected |                   |               |
| `apply(saved)`                      | accepted | rejected          | rejected      |
| `apply(saved)`, then `mark_checked` | accepted | accepted          | rejected      |

Both rejections name a component that the agent did not touch: `Component 'title' is not reachable from 'root'`. The last row behaves like the state that was kept in memory.

This is not a rare case. In [10 recorded conversations](https://github.com/a2ui-project/a2ui/issues/4620#issuecomment-7749660652) in which a model replaced a form after its Send action, `commit` rejected all 10 saved states, and `apply` with `mark_checked` loaded all 10. That is one model and one kind of request, but any turn that replaces a component has this effect. The two calls exist today, so `load` adds no new rule. It is proposed as one call because `commit` is the obvious choice and fails only after a replacement, which a simple test does not show.

**Why not expose the processor's model?** An agent can already reach it: `surfaceIds` and `getSurface()` are public and return the live `SurfaceModel`. Once Core has `toMessages()`, `state.getSurface(id).toMessages()` works with no further API. The call on `RendererState` adds the check for `assume_unknown_surfaces`. Exposing the model for writing would be a risk, because a change made around the state is [checked by nothing and can't be rolled back](https://github.com/a2ui-project/a2ui/blob/9b695fb3d894fa4bb66870813ffcdb72686234d8/typescript/agents/a2ui_agent/src/utils/renderer-state.ts#L230-L234).

### 3. What the round trip guarantees

Reading the messages into a new `RendererState` with `load`, or into a new `MessageProcessor`, gives a surface with the same catalog, `sendDataModel`, metadata, components in the same order, and data model. Values are compared as JSON. In TypeScript, a list entry that was removed is `undefined` in memory and `null` after the round trip.

The result does not contain:

- The catalogs. The reader must hold the same ones.
- Function calls that wait for an answer, and cached answers of agent functions.
- Which components changed since the last topology check. Save between turns, when there are none.

**Known limits.** `RendererState` checks each message on its own, so it can hold a data model, built by several messages, that it rejects as one message. The undo of `deleteSurface` [avoids messages for this reason](https://github.com/a2ui-project/a2ui/blob/9b695fb3d894fa4bb66870813ffcdb72686234d8/typescript/agents/a2ui_agent/src/utils/renderer-state.ts#L925-L927). Two such cases are known, and neither message shape avoids them:

| Data model                                                                                   | Error on `load`                      |
| :------------------------------------------------------------------------------------------- | :----------------------------------- |
| Deeper than the limit of 50 levels for one message, built with `path`                        | `Global recursion limit exceeded`    |
| A key named `path` whose text is not a valid pointer, such as `~/notes.txt`, set with `path` | `Invalid path syntax: '~/notes.txt'` |

A `MessageProcessor` without a validation config accepts both (tested in TypeScript), so these limits concern the agent and not a renderer that runs this way. This document proposes to accept the limits and to handle a failed `load` as a lost state: the agent sends `deleteSurface` and creates the surface again. It needs that path anyway, because `load` also fails when a new deployment changed a catalog, for example when it no longer has a component type that a saved surface uses.

## How it is used

### A hosted agent saves its state between turns

At the end of a turn, the agent stores `state.toMessages()` as JSON under the session id. At the start of the next turn, it calls `load` on a new state. The size follows what the surfaces hold, not the length of the conversation.

For ADK, the saved messages go into the session state. These details matter:

1. **Where they are written.** ADK stores an event together with its state delta, so the messages belong into the state delta of the event that carries the A2UI. That depends on how the agent sends it:
    - Through `SendA2uiToClientToolset`, it works: the tool can write the state delta, and one stored event then holds the A2UI and the saved surfaces.
    - In the model's text, it does not work today. `A2uiEventConverter` reads the text, but the [`Runner` stores an event before it passes it on](https://github.com/google/adk-python/blob/cac3311a4e3c4f7f496092a90d82aca65905cd07/src/google/adk/runners.py#L1537-L1567). What the converter writes into the state delta is lost. The text has to be read earlier, in a plugin's `on_event_callback`, which ADK describes as [the place to modify an event before it is persisted](https://github.com/google/adk-python/blob/cac3311a4e3c4f7f496092a90d82aca65905cd07/src/google/adk/plugins/base_plugin.py#L157-L160). The converter must then not apply the same messages again.
2. **No state in memory between turns.** Suppose instance A handles turn 1, B adds a component in turn 2, and A gets turn 3. The state in A's memory does not have the component. It rejects a valid update that uses it. An update that does not use it is accepted, but the state that A then saves no longer has the component of B. So the agent loads the saved state in every turn, and `A2uiProcessorStore` holds it only for that turn.
3. **An instance that stops.** The renderer and the saved state can then differ in both directions. Partial events are sent but not stored, so the renderer can be ahead. A complete event is stored before it is sent, so the saved state can be ahead. In both cases the agent can send `deleteSurface` and the saved messages, as described in the next section.
4. **Two requests of one conversation at the same time.** With `DatabaseSessionService`, the request whose session is out of date [fails with `StaleSessionError`](https://github.com/google/adk-python/blob/cac3311a4e3c4f7f496092a90d82aca65905cd07/src/google/adk/sessions/database_session_service.py#L1056-L1061), and the surfaces of the other one are kept. The client code of `VertexAiSessionService` [has no such check](https://github.com/google/adk-python/blob/cac3311a4e3c4f7f496092a90d82aca65905cd07/src/google/adk/sessions/vertex_ai_session_service.py#L447); whether the service itself rejects the write was not tested. Without a check, the save that finishes last wins, and the agent has to let one turn at a time change the state.
5. **A tool that waits for a renderer function.** The pending call is in memory. When the `rendererFunctionResponse` reaches another instance, the tool does not get it and times out, and the agent runs with the response as its input. So a hosted agent should not wait inside a request. The tool ends the turn and saves the `functionCallId` and the purpose of the call in the session state, and the response starts the next turn on any instance. The `a2ui_adk` README already [names the limit](https://github.com/a2ui-project/a2ui/blob/9b695fb3d894fa4bb66870813ffcdb72686234d8/python/a2ui_adk/README.md?plain=1#L162-L164). This is a separate change.
6. **Storage.** The session state holds the surfaces once, but each stored event keeps its own state delta. After one surface with two components and ten updates of a text, the session state held 403 bytes and the events 11 copies with 4,430 bytes. An agent with large surfaces should know this.

An agent without ADK uses the same calls with a store of its own.

### An agent brings a renderer up to date

The agent sends `deleteSurface` for each surface, followed by the messages, in one batch. It sends them to the renderer only, and does not apply them to its state.

The `deleteSurface` is needed because a renderer that still shows the surface rejects `createSurface` with `Surface s already exists`. The protocol now says that deleting an unknown surface is a no-op ([#4776](https://github.com/a2ui-project/a2ui/issues/4776)), so the same batch works for a renderer that shows the surface and for a new one. The agent does not have to know which it is talking to. `toMessages` does not add the `deleteSurface` itself, because the other uses don't need it.

The agent's data model holds the values that the agent sent. Text that the user typed and no action has sent yet is lost.

### A renderer saves its own surfaces

The renderer's data model includes what the user typed, so a snapshot taken there keeps it. The host needs a place to store it, and should treat it like the form itself: it contains every field, also those that the user has not submitted and those that are shown obscured.

This does not replace #2932, where the host has no store except the message stream.

## Alternatives considered

| Option                                                                | Why not                                                                                                                              |
| :-------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------- |
| Only `RendererState.toMessages()`                                     | Renderers would need a second implementation of the same mapping.                                                                    |
| One `createSurface` with everything                                   | Loses or rejects some data models, as shown above.                                                                                   |
| One `createSurface` when the data model allows it, else separate      | Correct, but the shape depends on the data. A caller that reads `messages[0].createSurface.components` works until the first `null`. |
| Return only the components that the root reaches                      | Smaller, but an update that shows a replaced component again is then rejected, while the original state accepts it.                  |
| A serialization format of its own                                     | Could avoid the two known limits, but it is a second format to version, and a renderer can't read it.                                |
| For ADK: replay the A2UI messages that the stored events already hold | Needs no extra storage, but every turn has to read all events of the conversation, and only ADK agents could use it.                 |
| Document `apply` and `mark_checked` instead of adding `load`          | Works today. The risk is that callers use `commit`, as described above.                                                              |

## Testing

New conformance cases. Each one builds a surface, calls `toMessages`, reads the result, and compares:

- Core, read into a new processor: every v1.0 field, including `metadata`, `@metadata`, `@accessibility`, `@checks` and `@catalogId`; a surface without a default catalog; one without components; one whose child has not arrived yet; and the data models in the tables above.
- Agent, read with `load`: a surface in which a component was replaced, followed by a valid update, an update that shows the replaced component again, and a broken update.
- Agent: `toMessages` throws for a state with `assume_unknown_surfaces`, and a failed `load` leaves the state unchanged.
- Agent to renderer: `deleteSurface` and the messages, sent to a renderer that shows the surface and to a new one.
- `a2ui_adk`: turns on two instances that share only the session service, with A2UI from the toolset and from text.

Randomized round trips over generated message sequences, which ykakade offered in the issue, would help to find limits beyond the two known ones.

## Rollout

1. A feature blueprint in `blueprints/features/`, updates to the `a2ui_core` and `a2ui_agent` module blueprints, and the conformance cases.
2. TypeScript: `web_core`, then the Agent SDK. ykakade offered to implement this.
3. Python and Dart, in the same order. Swift needs only the Core part, because it has no Agent SDK.
4. `a2ui_adk`: saving the messages in the session state and loading them in every turn, first for `SendA2uiToClientToolset`, then for A2UI in text, which needs the plugin.

## Open questions

1. **Should `load` be a call, or a documented pair of calls?**
2. **Are the two known limits acceptable?** Otherwise `load` could skip the per-message checks for saved messages, but it would then also miss a catalog that changed between deployments.
3. **Is the renderer's use part of the first version?** It needs no extra API, only documentation and tests.
4. **Who reads the text in `a2ui_adk`?** If a plugin parses the model's text before the event is stored, `A2uiEventConverter` could send what the plugin parsed instead of parsing the text again. That changes how the two are set up.

## Appendix: the script

`surface_snapshot.py` writes the proposed calls against the public API of today. It uses no model.

```python
"""Saves a RendererState as messages and loads it again (issue 4620).

No model is involved.

    uv pip install a2ui-agent-sdk
    python surface_snapshot.py
"""

import json

from a2ui.core.basic_catalog import BasicCatalog
from a2ui.utils import RendererState

BASIC = BasicCatalog("1.0")
VERSION = "1.0"
NOTE = {"extensions": {"acme": {"ticket": "T-1"}}}


def create(**fields):
    body = {"surfaceId": "s", "catalogId": BASIC.catalog_id, **fields}
    return {"version": VERSION, "createSurface": body}


def components(*items):
    body = {"surfaceId": "s", "components": list(items)}
    return {"version": VERSION, "updateComponents": body}


def data(value, **path):
    return {"version": VERSION, "updateDataModel": {"surfaceId": "s", **path, "value": value}}


def text(component_id, value, **fields):
    return {"id": component_id, "component": "Text", "text": value, **fields}


def root(*children):
    return {"id": "root", "component": "Column", "children": list(children)}


# The proposed SurfaceModel.to_messages(), written against the public API of today.
def surface_to_messages(surface, inline=False):
    head = {"surfaceId": surface.id}
    if surface.default_catalog is not None:
        head["catalogId"] = surface.default_catalog.catalog_id
    if surface.send_data_model:
        head["sendDataModel"] = True
    if surface.metadata is not None:
        head["metadata"] = surface.metadata
    items = []
    for component_id, component in surface.components_model.entries:
        item = {"id": component_id, "component": component.type, **component.properties}
        if component.catalog is not surface.default_catalog:
            item["@catalogId"] = component.catalog.catalog_id
        if component.metadata is not None:
            item["@metadata"] = component.metadata
        items.append(item)
    values = surface.data_model.get("/")
    if inline:  # the alternative: everything in one createSurface
        head["dataModel"] = values
        if items:
            head["components"] = items
        return [{"version": VERSION, "createSurface": head}]
    messages = [
        {"version": VERSION, "createSurface": head},
        {"version": VERSION, "updateDataModel": {"surfaceId": surface.id, "value": values}},
    ]
    if items:
        messages.append(
            {"version": VERSION, "updateComponents": {"surfaceId": surface.id, "components": items}}
        )
    return messages


def save(state, inline=False):
    """The proposed RendererState.to_messages(), through JSON as a store would do it."""
    messages = [
        message
        for surface_id in state.surface_ids
        for message in surface_to_messages(state.get_surface(surface_id), inline)
    ]
    return json.loads(json.dumps(messages))


def load(messages):
    """The proposed RendererState.load(), on a new state."""
    state = RendererState([BASIC])
    with state.transaction():
        state.mark_checked(state.apply(messages))
    return state


def attempt(label, action):
    try:
        action()
        print(f"  {label}: accepted")
    except Exception as error:  # noqa: BLE001
        print(f"  {label}: rejected, {type(error).__name__}: {str(error).splitlines()[0][:110]}")


def new_state(*turns, **options):
    state = RendererState([BASIC], **options)
    for turn in turns:
        state.commit(turn)
    return state


TURN_1 = [create(metadata=NOTE), components(root("title"), text("title", "Hello", **{"@metadata": NOTE}))]
TURN_2 = [components(root("done"), text("done", "Thanks"))]  # `title` stays, unreachable
CHANGE = [components(text("done", "Thanks, Ada"))]
BRING_BACK = [components(root("title", "done"))]
BROKEN = [components(root("done", "ghost"))]  # `ghost` was never sent


def next_turn(make_state):
    attempt("change `done`", lambda: make_state().commit(CHANGE))
    attempt("show `title` again", lambda: make_state().commit(BRING_BACK))
    attempt("broken update", lambda: make_state().commit(BROKEN))


saved = save(new_state(TURN_1, TURN_2))

print("1. The state is kept in memory")
next_turn(lambda: new_state(TURN_1, TURN_2))
print("2. The state is lost, and the next turn starts with an empty state")
next_turn(new_state)
print("3. The state is lost, and the next turn uses assume_unknown_surfaces")
next_turn(lambda: new_state(assume_unknown_surfaces=True))
print("4. The state is loaded with commit(saved)")
attempt("load", lambda: new_state(saved))
print("5. The state is loaded with apply(saved)")


def applied():
    state = new_state()
    state.apply(saved)
    return state


attempt("load", applied)
next_turn(applied)
print("6. The state is loaded with load(saved): apply, then mark_checked")
attempt("load", lambda: load(saved))
next_turn(lambda: load(saved))
print(f"  equal to the kept state: {save(load(saved)) == saved}")

print("7. Data models: one createSurface with everything, and a separate updateDataModel")
DATA = {
    "an object": [data({"form": {"name": "Ada"}})],
    "a null at the top level": [data({"a": None, "b": 1})],
    "a list at the root": [data([1, 2])],
    "an entry removed from a list": [data({"list": [1, 2, 3]}), data(None, path="/list/1")],
    "60 levels, set by path": [data("x", path="/k" * 60)],
    "/file/path = '~/notes.txt', set by path": [data("~/notes.txt", path="/file/path")],
}
for label, updates in DATA.items():
    source = new_state([create(), *updates])
    results = []
    for inline in (True, False):
        try:
            same = save(load(save(source, inline))) == save(source)
            results.append("equal" if same else "loaded, but NOT equal")
        except Exception as error:  # noqa: BLE001
            results.append(f"rejected, {type(error).__name__}")
    print(f"  {label}: {results[0]} | {results[1]}")

print("8. The undo of deleteSurface, which copies a surface by hand today")
state = new_state(TURN_1)
try:
    with state.transaction():
        state.apply([{"version": VERSION, "deleteSurface": {"surfaceId": "s"}}])
        raise RuntimeError("the turn failed")
except RuntimeError:
    surface = state.get_surface("s")
    print(f"  surface metadata after the rollback: {surface.metadata}")
    print(f"  `title` metadata after the rollback: {surface.components_model.get('title').metadata}")
```

Output:

```text
1. The state is kept in memory
  change `done`: accepted
  show `title` again: accepted
  broken update: rejected, A2uiIntegrityError: Dangling reference: Component 'root' references non-existent component 'ghost' in field 'children[1]'
2. The state is lost, and the next turn starts with an empty state
  change `done`: rejected, A2uiIntegrityError: Surface not found for message: s
  show `title` again: rejected, A2uiIntegrityError: Surface not found for message: s
  broken update: rejected, A2uiIntegrityError: Surface not found for message: s
3. The state is lost, and the next turn uses assume_unknown_surfaces
  change `done`: accepted
  show `title` again: accepted
  broken update: accepted
4. The state is loaded with commit(saved)
  load: rejected, A2uiIntegrityError: Component 'title' is not reachable from 'root'
5. The state is loaded with apply(saved)
  load: accepted
  change `done`: rejected, A2uiIntegrityError: Component 'title' is not reachable from 'root'
  show `title` again: accepted
  broken update: rejected, A2uiIntegrityError: Dangling reference: Component 'root' references non-existent component 'ghost' in field 'children[1]'
6. The state is loaded with load(saved): apply, then mark_checked
  load: accepted
  change `done`: accepted
  show `title` again: accepted
  broken update: rejected, A2uiIntegrityError: Dangling reference: Component 'root' references non-existent component 'ghost' in field 'children[1]'
  equal to the kept state: True
7. Data models: one createSurface with everything, and a separate updateDataModel
  an object: equal | equal
  a null at the top level: loaded, but NOT equal | equal
  a list at the root: rejected, A2uiValidationError | equal
  an entry removed from a list: equal | equal
  60 levels, set by path: rejected, A2uiRecursionError | rejected, A2uiRecursionError
  /file/path = '~/notes.txt', set by path: rejected, A2uiValidationError | rejected, A2uiValidationError
8. The undo of deleteSurface, which copies a surface by hand today
  surface metadata after the rollback: None
  `title` metadata after the rollback: None
```

## Appendix: the ADK checks

Each instance has its own session service and its own memory, and shares only the database file. `to_messages` and `load` are written by hand, as in the script above. The script is posted with the pull request that adds this document.

```text
1. A2UI sent through the toolset, with a new instance for each turn
  turn 1: accepted
  one stored event holds: the A2UI messages and the saved surfaces
  turn 2, a valid update: accepted
  turn 3, a broken update: rejected: {'error': "Failed to call A2UI tool send_a2ui_json_to_client: Dangling reference: Component 'root' references non-existent component 'ghost'
  saved title: Two
2. A2UI in the model's text
  the event is stored before the converter gets it: True
  state delta written by the converter is saved: False
  state delta written by a plugin's on_event_callback is saved: True
3. An instance stops in the middle of a streamed event
  chunks sent: 2, stored events of the agent: 0
4. Two requests of one conversation at the same time
  second: accepted
  first: StaleSessionError
  saved title: Second
  title in the memory of the first instance: One
5. Turns on instances A, B and A, where A keeps its state in memory
  A reorders the two components, state from its memory: rejected; the saved state has B's component: True
  A reorders the two components, state from the session: accepted; the saved state has B's component: True
  A changes the title, state from its memory: accepted; the saved state has B's component: False
  A changes the title, state from the session: accepted; the saved state has B's component: True
6. The answer to a renderer function call that a tool is waiting for
  it reaches the instance that made the call: the waiting tool gets the answer; the agent ran: False
  it reaches another instance: the waiting tool fails: Renderer function 'openUrl' timed out after 0.5s.; the agent ran: True
7. A RendererState written into the session state
  turn: accepted
  stored value: str <a2ui.utils.renderer_state.RendererState obje
8. What ten turns that change one text store
  session state: 403 bytes
  state deltas in the stored events: 11 copies, 4430 bytes
```

# Copyright 2024 Google LLC
#
# Licensed under the Apache License, Version 2.0 (the "License");
# you may not use this file except in compliance with the License.
# You may obtain a copy of the License at
#
#     https://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing, software
# distributed under the License is distributed on an "AS IS" BASIS,
# WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
# See the License for the specific language governing permissions and
# limitations under the License.

import asyncio

import pytest

from simple_chat_a2ui_agent import (
    A2uiAssistant,
    ChatA2ui,
    join_continuation,
)
from simple_chat_text_only import ChatMessage

# Built once: the catalog and the prompt do not change between tests.
a2ui = ChatA2ui()

# A question with its options as buttons, as the model writes it.
QUESTION = """Is the dishwasher for a kitchen you own, or one you rent?
<a2ui>
surface("q1")
root = Row([
  Button(Text("I own it"), action=Event("answer", userMessage="I own it")),
  Button(Text("I rent"), action=Event("answer", userMessage="I rent")),
])
</a2ui>"""

# A recommendation with a carousel, as the model writes it.
RECOMMENDATION = r"""Two of our dishwashers fit a 45 cm gap.
<a2ui>
surface("products")
root = MdCarousel(
  [
    {title: "Slim", markdown: "**$549**\n\n45 cm wide, 9 place settings."},
    {title: "Mini", markdown: "**$399**\n\nSits on the counter."},
  ],
  selected=$/selected,
  onSelect=Event("select", {product: $/selected}, userMessage=$/selected),
)
</a2ui>
Both are quiet."""


class FakeModel:
    """A model that writes its answer in the chunks it is given."""

    def __init__(self, *chunks):
        self.chunks = chunks
        self.requests = []

    async def answer(self, history):
        self.requests.append(list(history))
        yield {"type": "thought", "text": "Let me see"}
        for chunk in self.chunks:
            yield {"type": "text", "text": chunk}


def events_of(assistant, history):
    async def collect():
        return [event async for event in assistant.answer(history)]

    return asyncio.run(collect())


def chunks_of(text, size=29):
    return [text[i : i + size] for i in range(0, len(text), size)]


def kinds(events):
    """The event types without the raw text, with consecutive text events
    merged, as the client merges them."""
    merged = []
    for event in events:
        if event["type"] == "raw":
            continue
        if event["type"] == "text" and merged and merged[-1] == "text":
            continue
        merged.append(event["type"])
    return merged


def text_of(events, kind):
    return "".join(e["text"] for e in events if e["type"] == kind)


def test_prompt_describes_the_chat_catalog_in_express():
    prompt = a2ui.prompt_snippet

    assert "MdCarousel" in prompt
    assert "Button" in prompt
    assert "Slider" not in prompt, "pruned"
    assert "TextField" not in prompt, "pruned"
    assert "<a2ui>" in prompt, "Express blocks"


def test_catalog_has_only_the_chat_components():
    assert list(a2ui.catalog.components) == [
        "Text",
        "Column",
        "Row",
        "Button",
        "MdCarousel",
    ]
    assert list(a2ui.catalog.functions) == []


def test_splits_an_answer_into_text_and_a_surface():
    assistant = A2uiAssistant(FakeModel(*chunks_of(QUESTION)), a2ui)

    events = events_of(assistant, [ChatMessage("user", "hi")])

    assert kinds(events) == ["thought", "text", "a2ui"]
    assert text_of(events, "raw") == QUESTION, "kept for the model"
    assert (
        text_of(events, "text")
        == "Is the dishwasher for a kitchen you own, or one you rent?"
    )
    (surface,) = [e for e in events if e["type"] == "a2ui"]
    create = surface["messages"][0]["createSurface"]
    assert create["surfaceId"] == "q1"
    assert create["catalogId"] == a2ui.catalog.catalog_id
    labels = [c["text"] for c in create["components"] if c["component"] == "Text"]
    assert labels == ["I own it", "I rent"]


def test_keeps_text_after_a_surface_as_a_part_of_its_own():
    assistant = A2uiAssistant(FakeModel(RECOMMENDATION), a2ui)

    events = events_of(assistant, [ChatMessage("user", "45 cm")])

    assert kinds(events) == ["thought", "text", "a2ui", "text"]
    assert events[-1] == {"type": "text", "text": "Both are quiet."}
    (surface,) = [e for e in events if e["type"] == "a2ui"]
    root = surface["messages"][0]["createSurface"]["components"][0]
    assert root["component"] == "MdCarousel"
    assert [item["title"] for item in root["items"]] == ["Slim", "Mini"]
    assert root["onSelect"]["event"]["userMessage"] == {"@path": "/selected"}


def test_reports_a_block_that_cannot_be_shown_and_goes_on():
    assistant = A2uiAssistant(
        FakeModel("Sorry.\n<a2ui>\nroot = Slider(1)\n</a2ui>\nAgain?"), a2ui
    )

    events = events_of(assistant, [ChatMessage("user", "hi")])

    assert kinds(events) == ["thought", "text", "a2ui_error", "text"]
    assert "Slider" in [e for e in events if e["type"] == "a2ui_error"][0]["message"]


def test_reads_a_resumed_answer_again_from_its_start():
    cut = QUESTION.index("I rent")
    partial, rest = QUESTION[:cut], QUESTION[cut:]
    model = FakeModel(*chunks_of(rest))
    assistant = A2uiAssistant(model, a2ui)

    events = events_of(
        assistant,
        [ChatMessage("user", "hi"), ChatMessage("model", partial, interrupted=True)],
    )

    # The text of the partial answer comes back as a part, but not as raw text.
    assert kinds(events) == ["text", "thought", "a2ui"]
    assert text_of(events, "raw") == rest
    assert model.requests[0][-1].text == partial


def test_join_continuation_adds_the_space_a_resumed_turn_leaves_out():
    assert join_continuation("dedicated", "water") == "dedicated water"
    assert join_continuation("question:", "where") == "question: where"
    assert join_continuation("dedicated", " water") == "dedicated water"
    assert join_continuation("dedicated", ", water") == "dedicated, water"
    assert join_continuation("(", "like") == "(like"
    assert join_continuation("**", "Slim**") == "**Slim**"
    # As in the client, '_' is not a letter.
    assert join_continuation("own_", "text") == "own_text"
    assert join_continuation("own", "_text") == "own_text"


@pytest.mark.parametrize("partial", ["Hello", ""])
def test_a_resumed_answer_is_joined_as_the_client_joins_it(partial):
    model = FakeModel("world")
    history = [ChatMessage("user", "hi")]
    if partial:
        history.append(ChatMessage("model", partial, interrupted=True))

    events = events_of(A2uiAssistant(model, a2ui), history)

    assert text_of(events, "text") == join_continuation(partial, "world")


def test_closing_the_answer_stops_the_model():
    closed = []

    class EndlessModel:

        async def answer(self, history):
            try:
                while True:
                    yield {"type": "text", "text": "word "}
            finally:
                closed.append(True)

    async def read_one_and_leave():
        events = A2uiAssistant(EndlessModel(), a2ui).answer([ChatMessage("user", "hi")])
        await anext(events)
        await events.aclose()

    asyncio.run(read_one_and_leave())

    assert closed == [True]

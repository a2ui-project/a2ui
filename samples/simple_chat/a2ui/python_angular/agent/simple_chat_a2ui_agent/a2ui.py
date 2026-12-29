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

"""The A2UI side of the chat: the catalog the renderer shows, the prompt that
teaches the model to write for it, and the stream that reads the UI out of
each answer."""

from __future__ import annotations

from collections.abc import AsyncIterator, Sequence
import re

from a2ui.agent import (
    A2uiGenerator,
    A2uiPart,
    CatalogConfig,
    ErrorPart,
    ExpressFormatFactory,
    StreamPart,
    TextPart,
    to_message_dicts,
)
from a2ui.core import CatalogApi
from a2ui.core.basic_catalog import BasicCatalog
from a2ui.core.catalog import ComponentApi
from simple_chat_text_only import AnswerEvent, Assistant, ChatMessage, aclose

# The catalog this chat renders: a few components of the A2UI basic catalog
# and MD_CAROUSEL, under an id of its own.
CHAT_CATALOG_ID = "https://a2ui.org/samples/simple_chat/catalog.json"

# The basic components the model may use. Text and layout are enough for the
# questions it asks; the carousel does the rest.
_BASIC_COMPONENTS = ["Text", "Column", "Row", "Button"]

# How the model uses the chat's UI, added to the system prompt before the
# agent SDK's description of the catalog.
UI_INSTRUCTIONS = """
# Generated UI

Your answers are Markdown. Besides Markdown, you can add UI to an answer with
A2UI, as described below. Use it in two places only:

- When you ask a question whose answers are a few short options, follow the
  question with a Row of Buttons, one per option, so the user can tap one
  instead of typing. A Button's child is a Text with the option, and its
  action is Event("answer", userMessage=<the option>), so a tap is sent as if
  the user typed the option. The user may still type something else.
- When you recommend products, follow your text with an MdCarousel, one card
  per product. The card's title is the product name. Its markdown is a few
  lines: the price, the two or three characteristics that matter to this user,
  and a link to the product's landing page. Set selected=$/selected and
  onSelect=Event("select", {product: $/selected}, userMessage=$/selected),
  so pressing Select sends the product name as the user's message.

Each surface has an id that is new in the conversation, like surface("q1"),
surface("q2") or surface("products"), and comes after the text it belongs to.
Keep what you write in UI out of the text: do not repeat the options or the
products in Markdown.
"""

# The prototype's carousel of Markdown cards as an A2UI component.
#
# Pressing Select on a card writes its title to the `selected` path, then
# fires `onSelect`, whose context and userMessage can read that path.
MD_CAROUSEL = ComponentApi(
    "MdCarousel",
    {
        "type": "object",
        "description": (
            "A horizontally scrolling row of cards, each a title above Markdown "
            "and a Select button. Shows a few options, such as recommended "
            "products, side by side."
        ),
        "properties": {
            "component": {"const": "MdCarousel"},
            "items": {
                "type": "array",
                "description": "The cards, in order. Titles are unique.",
                "items": {
                    "type": "object",
                    "properties": {
                        "title": {
                            "type": "string",
                            "description": "The name above the card.",
                        },
                        "markdown": {
                            "type": "string",
                            "description": (
                                "The Markdown of the card: a few short lines."
                            ),
                        },
                    },
                    "required": ["title", "markdown"],
                },
            },
            "selected": {
                "$ref": "common_types.json#/$defs/DynamicString",
                "description": (
                    "The path that the title of the selected card is written to."
                ),
            },
            "onSelect": {
                "$ref": "common_types.json#/$defs/Action",
                "description": "Fired when the user presses Select on a card.",
            },
        },
        "required": ["component", "items", "onSelect"],
    },
)


def chat_catalog() -> CatalogApi:
    """The chat's catalog, for protocol 1.0."""
    return BasicCatalog("1.0").derive(
        catalog_id=CHAT_CATALOG_ID,
        components=[*_BASIC_COMPONENTS, MD_CAROUSEL],
        functions=[],
    )


class ChatA2ui:
    """The agent SDK, set up for the chat's catalog and the A2UI Express format."""

    def __init__(self) -> None:
        self.catalog = chat_catalog()
        self._agent = A2uiGenerator(
            [CatalogConfig(self.catalog)],
            inference_format_factory=ExpressFormatFactory(),
        ).create_processor({"1.0": {"supportedCatalogIds": [CHAT_CATALOG_ID]}})

    @property
    def prompt_snippet(self) -> str:
        """The agent SDK's description of the catalog and of the A2UI Express
        format, for the system prompt."""
        return self._agent.prompt_snippet

    def open_stream(self):
        """A stream that reads one answer: text, surfaces, and an error where a
        block could not be compiled, after which it reads on."""
        return self._agent.open_stream(after_rejected_block="continue")


class A2uiAssistant:
    """Runs the answers of `model` through the A2UI agent SDK.

    Besides the model's events, the stream of an answer carries
    {"type": "raw", "text": ...} for the answer as the model writes it, Express
    blocks included, so the client can keep it in the history, and the parts
    the agent SDK reads out of it: {"type": "text", "text": ...} for a run of
    text, {"type": "a2ui", "messages": [...]} for the messages of a compiled
    block, and {"type": "a2ui_error", "message": ...} for a rejected block.
    """

    def __init__(self, model: Assistant, a2ui: ChatA2ui):
        self.model = model
        self.a2ui = a2ui

    async def answer(
        self, history: Sequence[ChatMessage]
    ) -> AsyncIterator[AnswerEvent]:
        stream = self.a2ui.open_stream()
        # A resumed answer is read again from its start, so that a block the
        # pause cut in two is compiled whole. The client has the text of the
        # partial answer already, so only its parts are sent.
        partial = history[-1].text if history[-1].role == "model" else ""
        for part in stream.feed(partial):
            yield _event(part)
        is_continuation = bool(partial)
        answer = self.model.answer(history)
        try:
            async for event in answer:
                if event["type"] != "text":
                    yield event
                    continue
                text = event["text"]
                yield {"type": "raw", "text": text}
                if is_continuation:
                    # Joined as the client joins it, so both read the same answer.
                    text = join_continuation(partial, text)[len(partial) :]
                    is_continuation = False
                for part in stream.feed(text):
                    yield _event(part)
        finally:
            # Stops the model's answer when this one is closed early.
            await aclose(answer)
        for part in stream.close():
            yield _event(part)


def _event(part: StreamPart) -> AnswerEvent:
    if isinstance(part, TextPart):
        return {"type": "text", "text": part.text}
    if isinstance(part, A2uiPart):
        return {"type": "a2ui", "messages": to_message_dicts(part.a2ui)}
    assert isinstance(part, ErrorPart)
    return {"type": "a2ui_error", "message": str(part.error)}


# Ends a word, so a word that follows needs a space. A letter or a digit, as
# the client's \p{L} and \p{N}: unlike \w, [^\W_] leaves out '_'.
_WORD_END = re.compile(r"(?:[^\W_]|[.,!?;:])$")

# Starts a word.
_WORD_START = re.compile(r"^[^\W_]")


def join_continuation(partial: str, next_text: str) -> str:
    """Appends a resumed answer to the `partial` it continues, adding the
    space a new model turn often leaves out. The same rule as the client's
    `joinContinuation`."""
    needs_space = _WORD_END.search(partial) and _WORD_START.search(next_text)
    return f"{partial} {next_text}" if needs_space else f"{partial}{next_text}"

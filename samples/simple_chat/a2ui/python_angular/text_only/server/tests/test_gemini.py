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
import json

import httpx
import pytest

from simple_chat_text_only import ChatMessage, GeminiAssistant, contents_of


def roles(contents):
    return [content["role"] for content in contents]


def texts_of(content):
    return [part["text"] for part in content["parts"]]


def test_alternates_user_and_model_turns():
    contents = contents_of([
        ChatMessage("user", "hi"),
        ChatMessage("model", "Hello"),
        ChatMessage("user", "a dishwasher"),
    ])

    assert roles(contents) == ["user", "model", "user"]


def test_asks_to_continue_an_answer_paused_with_nothing_added():
    contents = contents_of(
        [ChatMessage("user", "hi"), ChatMessage("model", "Hel", interrupted=True)]
    )

    assert roles(contents) == ["user", "model", "user"]
    (note,) = texts_of(contents[-1])
    assert "Continue" in note


def test_merges_added_context_into_one_turn_after_a_note():
    contents = contents_of([
        ChatMessage("user", "hi"),
        ChatMessage("model", "Hel", interrupted=True),
        ChatMessage("user", "45 cm"),
        ChatMessage("user", "two people"),
    ])

    assert roles(contents) == ["user", "model", "user"]
    added = texts_of(contents[-1])
    assert len(added) == 3
    assert "stopped" in added[0]
    assert added[1:] == ["45 cm", "two people"]


def test_skips_an_answer_nothing_was_written_to():
    contents = contents_of([ChatMessage("user", "hi"), ChatMessage("model", "")])

    assert roles(contents) == ["user"]


def answer_of(status, body):
    """The events of an answer, from a Gemini API that sends `body`."""
    transport = httpx.MockTransport(lambda request: httpx.Response(status, text=body))
    assistant = GeminiAssistant("key", "prompt", transport=transport)

    async def collect():
        return [event async for event in assistant.answer([ChatMessage("user", "hi")])]

    return asyncio.run(collect())


def event(data):
    return f"data: {json.dumps(data)}\n\n"


def part(text, thought=False):
    return {
        "candidates": [{"content": {"parts": [{"text": text, "thought": thought}]}}]
    }


def test_streams_thoughts_and_text_skipping_empty_events():
    body = "".join([
        event(part("Hmm", thought=True)),
        "data: \n\n",
        event(part("Hello")),
        "data: [DONE]\n\n",
    ])

    assert answer_of(200, body) == [
        {"type": "thought", "text": "Hmm"},
        {"type": "text", "text": "Hello"},
    ]


def test_fails_on_a_status_other_than_200():
    with pytest.raises(RuntimeError, match="429"):
        answer_of(429, "")


def test_fails_on_an_error_in_the_stream():
    body = event(part("Hel")) + event({"error": {"message": "Quota exceeded"}})

    with pytest.raises(RuntimeError, match="Quota exceeded"):
        answer_of(200, body)


def test_fails_on_a_blocked_prompt():
    body = event({"promptFeedback": {"blockReason": "SAFETY"}})

    with pytest.raises(RuntimeError, match="SAFETY"):
        answer_of(200, body)

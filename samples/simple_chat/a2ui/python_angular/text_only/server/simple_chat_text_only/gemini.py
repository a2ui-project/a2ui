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

"""Streams answers from the Gemini API."""

from __future__ import annotations

from collections.abc import AsyncIterator, Sequence
import json
from typing import Any

import httpx

from .chat import AnswerEvent, ChatMessage, Role

MODEL = "gemini-flash-latest"

_ENDPOINT = (
    "https://generativelanguage.googleapis.com/v1beta/models/"
    f"{MODEL}:streamGenerateContent?alt=sse"
)

# Hidden turns that tell the model about a pause.
_RESUME_NOTE = (
    "(The answer above was paused by the user and is now resumed. "
    "Continue it exactly where it stopped, without repeating anything.)"
)
_INTERRUPTED_NOTE = "(The user stopped the answer above before it was finished.)"


class GeminiAssistant:
    """Streams answers from the Gemini REST API, with the model's thoughts."""

    def __init__(
        self,
        api_key: str,
        system_prompt: str,
        transport: httpx.AsyncBaseTransport | None = None,
    ):
        """`transport` is for tests: it answers in place of the Gemini API."""
        self.api_key = api_key
        self.system_prompt = system_prompt
        self._transport = transport

    async def answer(
        self, history: Sequence[ChatMessage]
    ) -> AsyncIterator[AnswerEvent]:
        body = {
            "systemInstruction": {"parts": [{"text": self.system_prompt}]},
            "contents": contents_of(history),
            "generationConfig": {"thinkingConfig": {"includeThoughts": True}},
        }
        headers = {"Content-Type": "application/json", "x-goog-api-key": self.api_key}
        # A client per answer, so that closing it stops this answer only.
        async with httpx.AsyncClient(
            timeout=httpx.Timeout(None, connect=30), transport=self._transport
        ) as client:
            async with client.stream(
                "POST", _ENDPOINT, headers=headers, json=body
            ) as response:
                if response.status_code != 200:
                    await response.aread()
                    raise RuntimeError(
                        f"Gemini returned {response.status_code}: {response.text[:300]}"
                    )
                # Server-sent events: each 'data:' line holds one JSON response.
                async for line in response.aiter_lines():
                    if not line.startswith("data:"):
                        continue
                    payload = line[5:].strip()
                    if not payload or payload == "[DONE]":
                        continue
                    data = json.loads(payload)
                    check_failure(data)
                    for part in _parts(data):
                        text = part.get("text")
                        if not text:
                            continue
                        kind = "thought" if part.get("thought") else "text"
                        yield {"type": kind, "text": text}


def check_failure(response: dict[str, Any]) -> None:
    """Raises when a streamed `response` reports an error or a blocked prompt,
    which come without candidates and would otherwise end the answer empty and
    silently."""
    error = response.get("error")
    if error is not None:
        raise RuntimeError(f"Gemini failed: {error.get('message')}")
    block_reason = (response.get("promptFeedback") or {}).get("blockReason")
    if block_reason is not None:
        raise RuntimeError(f"Gemini blocked the prompt: {block_reason}.")


def _parts(response: dict[str, Any]) -> list[dict[str, Any]]:
    candidates = response.get("candidates") or []
    if not candidates:
        return []
    content = candidates[0].get("content") or {}
    return list(content.get("parts") or [])


def contents_of(history: Sequence[ChatMessage]) -> list[dict[str, Any]]:
    """The conversation in Gemini's format, with notes about paused answers.

    Gemini expects the roles to alternate, so consecutive turns of one role,
    such as context added during a pause, are merged into one.
    """
    turns: list[tuple[Role, str]] = []
    for message in history:
        if not message.text:
            continue
        turns.append((message.role, message.text))
        if message.interrupted:
            is_last = message is history[-1]
            turns.append(("user", _RESUME_NOTE if is_last else _INTERRUPTED_NOTE))

    contents: list[dict[str, Any]] = []
    previous: Role | None = None
    for role, text in turns:
        part = {"text": text}
        if role == previous:
            contents[-1]["parts"].append(part)
        else:
            contents.append({"role": role, "parts": [part]})
        previous = role
    return contents

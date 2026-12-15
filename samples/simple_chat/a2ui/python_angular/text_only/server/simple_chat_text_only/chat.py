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

"""The conversation as the client sends it, and what answers it."""

from __future__ import annotations

from collections.abc import AsyncIterator, Sequence
from dataclasses import dataclass
from typing import Any, Literal, Protocol

Role = Literal["user", "model"]


@dataclass
class ChatMessage:
    """One message of the conversation, as the client keeps it."""

    role: Role
    text: str
    # Whether the user paused this answer before it was finished.
    interrupted: bool = False

    @classmethod
    def from_json(cls, data: Any) -> ChatMessage:
        if not isinstance(data, dict):
            raise ValueError("Each message of the history must be an object.")
        return cls(
            role="model" if data.get("role") == "model" else "user",
            text=str(data.get("text", "")),
            interrupted=bool(data.get("interrupted", False)),
        )


# An event of a streamed answer, sent to the client as one Server-Sent Event:
# {"type": "thought", "text": ...} for a thought the model had on the way to
# the answer, and {"type": "text", "text": ...} for text of the answer itself.
AnswerEvent = dict[str, Any]


class Assistant(Protocol):
    """Streams the answer to a conversation."""

    def answer(self, history: Sequence[ChatMessage]) -> AsyncIterator[AnswerEvent]:
        """Streams the answer to `history`, newest message last.

        Closing the iterator early stops the answer.
        """
        ...


async def aclose(answer: AsyncIterator[Any]) -> None:
    """Closes `answer`, which stops it, if it can be closed, as an async
    generator can. Leaving an `async for` early doesn't close what it reads."""
    close = getattr(answer, "aclose", None)
    if close is not None:
        await close()

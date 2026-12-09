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
    def from_json(cls, data: dict[str, Any]) -> ChatMessage:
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

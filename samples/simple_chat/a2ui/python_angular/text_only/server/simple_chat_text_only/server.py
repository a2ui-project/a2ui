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

"""The HTTP service: the conversation in, the answer out as Server-Sent Events."""

from __future__ import annotations

from collections.abc import AsyncIterator
import json
from typing import Any

from starlette.applications import Starlette
from starlette.middleware import Middleware
from starlette.middleware.trustedhost import TrustedHostMiddleware
from starlette.requests import Request
from starlette.responses import JSONResponse, StreamingResponse
from starlette.routing import Route
from starlette.types import Receive, Scope, Send

from .chat import AnswerEvent, Assistant, ChatMessage, aclose


def parse_history(body: Any) -> list[ChatMessage]:
    """Reads the conversation from the body of a chat request."""
    if not isinstance(body, dict) or not isinstance(body.get("history"), list):
        raise ValueError("Expected {'history': [...]}.")
    history = [ChatMessage.from_json(item) for item in body["history"]]
    if not history:
        raise ValueError("The history is empty.")
    return history


def create_app(assistant: Assistant | None) -> Starlette:
    """The service. Without an `assistant`, which needs an API key, it only
    tells the client that the key is missing."""

    async def ready(request: Request) -> JSONResponse:
        return JSONResponse({"ready": assistant is not None})

    async def chat(request: Request) -> JSONResponse | StreamingResponse:
        if assistant is None:
            return JSONResponse({"error": "GEMINI_API_KEY is not set."}, 503)
        # A browser sends a JSON request from another site only after a
        # preflight, which this server does not allow. So another page open in
        # the browser cannot spend the API key through it.
        content_type = request.headers.get("content-type", "")
        if content_type.split(";")[0].strip().lower() != "application/json":
            return JSONResponse({"error": "Expected application/json."}, 415)
        try:
            history = parse_history(await request.json())
        except ValueError as error:
            return JSONResponse({"error": str(error)}, 400)
        return _EventStream(_events(assistant.answer(history)))

    return Starlette(
        routes=[
            Route("/chat", ready, methods=["GET"]),
            Route("/chat", chat, methods=["POST"]),
        ],
        # A page whose own host name resolves to 127.0.0.1, by DNS rebinding,
        # sends its requests with its own host name, and the preflight above
        # does not stop it, because the browser takes it for the same origin.
        middleware=[
            Middleware(TrustedHostMiddleware, allowed_hosts=["localhost", "127.0.0.1"])
        ],
    )


class _EventStream(StreamingResponse):
    """The answer as a stream of Server-Sent Events, which it closes however
    the response ends.

    When the client goes away while an event is being sent, Starlette stops
    sending, but it doesn't close the events, so the answer would stay
    suspended, with its request to the model open."""

    def __init__(self, events: AsyncIterator[str]):
        super().__init__(events, media_type="text/event-stream")
        self._events = events

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        try:
            await super().__call__(scope, receive, send)
        finally:
            await aclose(self._events)


async def _events(answer: AsyncIterator[AnswerEvent]) -> AsyncIterator[str]:
    """Encodes the answer as Server-Sent Events. A failure is sent as an event
    too, because the response has already started when it happens.

    When the events are closed, the answer is closed too, which stops it:
    `async for` alone leaves it suspended, with its request to the model
    open."""
    try:
        async for event in answer:
            yield f"data: {json.dumps(event)}\n\n"
    except Exception as error:  # pylint: disable=broad-except
        yield f"data: {json.dumps({'type': 'error', 'message': str(error)})}\n\n"
    finally:
        await aclose(answer)

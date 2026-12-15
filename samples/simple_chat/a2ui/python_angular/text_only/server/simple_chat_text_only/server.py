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
from starlette.requests import Request
from starlette.responses import JSONResponse, StreamingResponse
from starlette.routing import Route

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
        return StreamingResponse(
            _events(assistant.answer(history)), media_type="text/event-stream"
        )

    return Starlette(
        routes=[
            Route("/chat", ready, methods=["GET"]),
            Route("/chat", chat, methods=["POST"]),
        ]
    )


async def _events(answer: AsyncIterator[AnswerEvent]) -> AsyncIterator[str]:
    """Encodes the answer as Server-Sent Events. A failure is sent as an event
    too, because the response has already started when it happens.

    When the client goes away, the answer is closed, which stops it: `async
    for` alone leaves it suspended, with its request to the model open."""
    try:
        async for event in answer:
            yield f"data: {json.dumps(event)}\n\n"
    except Exception as error:  # pylint: disable=broad-except
        yield f"data: {json.dumps({'type': 'error', 'message': str(error)})}\n\n"
    finally:
        await aclose(answer)

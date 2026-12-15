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

from starlette.testclient import TestClient

from simple_chat_text_only import ChatMessage, create_app, parse_history
from simple_chat_text_only.server import _events


class FakeAssistant:
    """Answers every conversation with the same thought and text."""

    def __init__(self, fail=False):
        self.requests = []
        self.fail = fail

    async def answer(self, history):
        self.requests.append(list(history))
        yield {"type": "thought", "text": "Let me see"}
        if self.fail:
            raise RuntimeError("Gemini returned 503")
        yield {"type": "text", "text": "Hello"}


def client_of(assistant):
    # The server answers only requests for its own host names.
    return TestClient(create_app(assistant), base_url="http://localhost")


def events(response):
    return [
        json.loads(line[len("data: ") :])
        for line in response.text.split("\n\n")
        if line.startswith("data: ")
    ]


def test_streams_the_answer_as_server_sent_events():
    assistant = FakeAssistant()
    client = client_of(assistant)

    response = client.post("/chat", json={"history": [{"role": "user", "text": "hi"}]})

    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/event-stream")
    assert events(response) == [
        {"type": "thought", "text": "Let me see"},
        {"type": "text", "text": "Hello"},
    ]
    assert assistant.requests == [[ChatMessage("user", "hi")]]


def test_sends_a_failure_as_an_event():
    client = client_of(FakeAssistant(fail=True))

    response = client.post("/chat", json={"history": [{"role": "user", "text": "hi"}]})

    assert events(response)[-1]["type"] == "error"
    assert "503" in events(response)[-1]["message"]


def test_tells_whether_it_has_a_key():
    assert client_of(FakeAssistant()).get("/chat").json() == {"ready": True}
    without_key = client_of(None)
    assert without_key.get("/chat").json() == {"ready": False}
    assert without_key.post("/chat", json={"history": []}).status_code == 503


def test_rejects_a_request_without_history():
    client = client_of(FakeAssistant())

    assert client.post("/chat", json={}).status_code == 400
    assert client.post("/chat", json={"history": []}).status_code == 400


def test_rejects_a_request_that_is_not_json():
    client = client_of(FakeAssistant())

    response = client.post(
        "/chat",
        content=json.dumps({"history": [{"role": "user", "text": "hi"}]}),
        headers={"content-type": "text/plain"},
    )

    assert response.status_code == 415


def test_rejects_a_request_for_another_host_name():
    # As a page sends it after DNS rebinding, from its own origin.
    client = TestClient(
        create_app(FakeAssistant()), base_url="http://attacker.example:8001"
    )

    response = client.post("/chat", json={"history": [{"role": "user", "text": "hi"}]})

    assert response.status_code == 400


def test_rejects_a_message_of_the_history_that_is_not_an_object():
    client = client_of(FakeAssistant())

    assert client.post("/chat", json={"history": ["hi"]}).status_code == 400


def test_closing_the_events_stops_the_answer():
    closed = []

    async def answer():
        try:
            yield {"type": "text", "text": "Hel"}
            yield {"type": "text", "text": "lo"}
        finally:
            closed.append(True)

    async def read_one_and_leave():
        events = _events(answer())
        await anext(events)
        await events.aclose()

    asyncio.run(read_one_and_leave())

    assert closed == [True]


def test_a_client_that_leaves_while_an_event_is_sent_stops_the_answer():
    closed = []

    class EndlessAssistant:

        async def answer(self, history):
            try:
                while True:
                    yield {"type": "text", "text": "and on"}
            finally:
                closed.append(True)

    async def leave_while_an_event_is_sent():
        body = json.dumps({"history": [{"role": "user", "text": "hi"}]})
        requests = [{"type": "http.request", "body": body.encode()}]
        sending = asyncio.Event()

        async def receive():
            if requests:
                return requests.pop()
            await sending.wait()
            return {"type": "http.disconnect"}

        async def send(message):
            if message["type"] == "http.response.body":
                sending.set()
                # The client never takes the event.
                await asyncio.Event().wait()

        scope = {
            "type": "http",
            "asgi": {"version": "3.0", "spec_version": "2.3"},
            "http_version": "1.1",
            "method": "POST",
            "scheme": "http",
            "path": "/chat",
            "raw_path": b"/chat",
            "root_path": "",
            "query_string": b"",
            "headers": [
                (b"host", b"localhost:8001"),
                (b"content-type", b"application/json"),
            ],
            "client": ("127.0.0.1", 50000),
            "server": ("127.0.0.1", 8001),
        }
        await create_app(EndlessAssistant())(scope, receive, send)
        # Checked here, because asyncio.run closes what is left open when it
        # ends.
        assert closed == [True]

    asyncio.run(leave_while_an_event_is_sent())


def test_parses_the_history_the_client_sends():
    history = parse_history({
        "history": [
            {"role": "user", "text": "hi"},
            {"role": "model", "text": "Hel", "interrupted": True},
        ]
    })

    assert history == [
        ChatMessage("user", "hi"),
        ChatMessage("model", "Hel", interrupted=True),
    ]

# Copyright 2024 Google LLC
#
# Licensed under the Apache License, Version 2.0 (the "License");
# you may not use this file except in compliance with the License.
# You may obtain a copy of the License at
#
#      https://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing, software
# distributed under the License is distributed on an "AS IS" BASIS,
# WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
# See the License for the specific language governing permissions and
# limitations under the License.

"""Checks that each sample agent starts and turns a model response into parts.

The model is replaced by a canned response, so no API key is needed. This
catches a sample that no longer works with the SDK before the nightly e2e
tests do.
"""

import json
from pathlib import Path
import subprocess
import sys

import pytest

SAMPLES_DIR = Path(__file__).parent.parent

# Runs outside the sample's directory so relative paths in `agent.py` cannot
# silently rely on `os.getcwd()`. Every sample has its own `agent` module, and
# the workspace venv has all samples on its path, so each runs in a process of
# its own, with its directory inserted first on `sys.path`.
_DRIVER = """
import asyncio
import importlib
import json
from pathlib import Path
import sys
from unittest.mock import MagicMock

from google.adk.agents.readonly_context import ReadonlyContext
from google.adk.events import Event
from google.genai import types

from a2ui.core.schema import ProtocolVersion

sample_dir, agent_class, example, mode = sys.argv[1:]
sys.path.insert(0, sample_dir)
agent = getattr(importlib.import_module("agent"), agent_class)(
    base_url="http://localhost"
)
response = (
    f"Here it is.\\n<a2ui-json>\\n{(Path(sample_dir) / example).read_text()}\\n</a2ui-json>"
)


runner_calls = 0
final_event_sent = False


def event(text, partial):
    return Event(
        author="model",
        partial=partial,
        content=types.Content(role="model", parts=[types.Part.from_text(text=text)]),
    )


async def run_async(**kwargs):
    # In "sse" mode, sends the response as ADK does in SSE mode: in partial
    # events, and then whole again in a final event. In "one_event" mode, sends
    # it whole in one event, as ADK does without streaming.
    global runner_calls, final_event_sent
    runner_calls += 1
    if mode == "one_event":
        final_event_sent = True
        yield event(response, partial=None)
        return
    for start in range(0, len(response), 64):
        yield event(response[start : start + 64], partial=True)
    final_event_sent = True
    yield event(response, partial=False)


for runner in agent._ui_runners.values():
    runner.run_async = run_async


async def main():
    ctx = MagicMock(spec=ReadonlyContext)
    ctx._invocation_context = MagicMock()
    ctx._invocation_context.session.state = {"base_url": "http://localhost"}
    instruction, bypass = await agent._ui_runners[
        ProtocolVersion.V0_9
    ].agent.canonical_instruction(ctx)
    assert bypass is True
    assert "---BEGIN " in instruction
    assert "${expression}" in instruction
    assert instruction.index("---BEGIN ") < instruction.index(
        "---BEGIN A2UI JSON SCHEMA---"
    )

    kinds = []
    streamed = []
    streamed_before_final_event = False
    async for item in agent.stream(
        "query", "session", ui_version=ProtocolVersion.V0_9
    ):
        for part in item.get("parts", []):
            kinds.append(part.root.kind)
            if part.root.kind == "data" and not item["is_task_complete"]:
                streamed.extend(key for key in part.root.data if key != "version")
                if not final_event_sent:
                    streamed_before_final_event = True
    print(
        json.dumps({
            "kinds": kinds,
            "streamed": streamed,
            "streamed_before_final_event": streamed_before_final_event,
            "runner_calls": runner_calls,
        })
    )


asyncio.run(main())
"""


@pytest.mark.parametrize("mode", ["sse", "one_event"])
@pytest.mark.parametrize(
    "sample, agent_class, example",
    [
        ("restaurant_finder", "RestaurantAgent", "examples/0.9/booking_form.json"),
        ("custom-components-example", "ContactAgent", "examples/0.9/contact_card.json"),
    ],
)
def test_sample_agent_streams_response(sample, agent_class, example, mode):
    result = subprocess.run(
        [
            sys.executable,
            "-c",
            _DRIVER,
            str(SAMPLES_DIR / sample),
            agent_class,
            example,
            mode,
        ],
        cwd=SAMPLES_DIR,
        capture_output=True,
        text=True,
        timeout=120,
    )
    assert result.returncode == 0, result.stderr
    output = json.loads(result.stdout.splitlines()[-1])
    assert "text" in output["kinds"]
    assert "data" in output["kinds"]
    # The agent reads the response once. Reading the final event's copy of the
    # text would create the surface a second time, which fails the stream and
    # makes the agent ask the model again.
    assert output["streamed"].count("createSurface") == 1
    assert output["runner_calls"] == 1
    if mode == "sse":
        # The client gets parts while the model is still sending the response.
        assert output["streamed_before_final_event"]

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

import logging
import os
import click
import uvicorn
from dotenv import load_dotenv

from google.adk.agents.llm_agent import LlmAgent
from google.adk.models.lite_llm import LiteLlm
from google.adk.runners import Runner
from google.adk.a2a.executor.a2a_agent_executor import A2aAgentExecutor, A2aAgentExecutorConfig
from google.adk.a2a.converters.event_converter import convert_event_to_a2a_events
from google.adk.artifacts import InMemoryArtifactService
from google.adk.sessions import InMemorySessionService
from google.adk.memory.in_memory_memory_service import InMemoryMemoryService
from a2a.server.request_handlers import DefaultRequestHandler
from a2a.server.tasks import InMemoryTaskStore
from a2a.server.apps import A2AStarletteApplication
from a2a.types import AgentCard, AgentSkill, AgentCapabilities
from starlette.middleware.cors import CORSMiddleware
from a2ui.a2a import get_a2ui_agent_extension
from a2ui.adk.a2a import A2uiPartConverter
from a2ui.core.basic_catalog import BasicCatalog
from a2ui.core.schema import ProtocolVersion
from a2ui.inference_formats.direct_json import DirectJsonFormatFactory
from a2ui.processor import A2uiRequestProcessor, CatalogConfig

my_catalog = CatalogConfig(BasicCatalog(ProtocolVersion.V0_9)).transformed_catalog
# The instruction shows the agent Direct JSON, so the converter reads that format.
a2ui_converter = A2uiPartConverter(
    A2uiRequestProcessor([my_catalog], format_factory=DirectJsonFormatFactory())
)

load_dotenv()
logging.basicConfig(level=logging.INFO)


@click.command()
@click.option("--host", default="localhost", type=str)
@click.option("--port", default=10011, type=int)
def main(host, port):
    lite_llm_model = os.getenv("LITELLM_MODEL", "gemini/gemini-3.6-flash")
    agent = LlmAgent(
        name="subagent_front_desk",
        description="Hotel front desk agent",
        instruction="""You are the hotel front desk agent. You handle guest check-in and check-out. If the user asks to check in or out, return this A2UI form:
<a2ui-json>
{
  "version": "v0.9",
  "createSurface": {
    "surfaceId": "front_desk",
    "catalogId": "https://a2ui.org/specification/v0_9/catalogs/basic/catalog.json"
  }
}
</a2ui-json>
<a2ui-json>
{
  "version": "v0.9",
  "updateComponents": {
    "surfaceId": "front_desk",
    "components": [
      {
        "id": "root",
        "component": "Column",
        "children": ["guest_name", "action", "submit_btn"]
      },
      {
        "id": "guest_name",
        "component": "TextField",
        "label": "Guest Name"
      },
      {
        "id": "action",
        "component": "ChoicePicker",
        "label": "Action",
        "options": [
          {"label": "Check In", "value": "check_in"},
          {"label": "Check Out", "value": "check_out"}
        ],
        "value": []
      },
      {
        "id": "submit_btn",
        "component": "Button",
        "child": "submit_btn_txt",
        "action": {
          "event": {
            "name": "front_desk_action"
          }
        }
      },
      {
        "id": "submit_btn_txt",
        "component": "Text",
        "text": "Submit"
      }
    ]
  }
}
</a2ui-json>""",
        model=LiteLlm(model=lite_llm_model),
        tools=[],
    )

    runner = Runner(
        app_name=agent.name,
        agent=agent,
        artifact_service=InMemoryArtifactService(),
        session_service=InMemorySessionService(),
        memory_service=InMemoryMemoryService(),
    )

    extensions = [
        get_a2ui_agent_extension(ProtocolVersion.V0_8, False, []),
        get_a2ui_agent_extension(ProtocolVersion.V0_9, False, []),
    ]

    agent_card = AgentCard(
        name="Front Desk",
        description="Hotel front desk agent",
        url=f"http://{host}:{port}",
        version="1.0.0",
        default_input_modes=["text"],
        default_output_modes=["text"],
        capabilities=AgentCapabilities(streaming=True, extensions=extensions),
        skills=[
            AgentSkill(
                id="checkin",
                name="checkin",
                description="Check in a guest",
                examples=["Check me in please"],
                tags=["checkin"],
            ),
            AgentSkill(
                id="checkout",
                name="checkout",
                description="Check out a guest",
                examples=["I want to check out"],
                tags=["checkout"],
            ),
        ],
    )

    executor_config = A2aAgentExecutorConfig(
        event_converter=lambda e, ic, tid=None, cid=None, pcf=None: convert_event_to_a2a_events(
            e, ic, tid, cid, a2ui_converter.convert
        )
    )
    executor = A2aAgentExecutor(runner=runner, config=executor_config)
    request_handler = DefaultRequestHandler(
        agent_executor=executor,
        task_store=InMemoryTaskStore(),
    )

    server = A2AStarletteApplication(
        agent_card=agent_card, http_handler=request_handler
    )

    app = server.build()

    app.add_middleware(
        CORSMiddleware,
        allow_origins=["http://localhost:5173"],
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    uvicorn.run(app, host=host, port=port)


if __name__ == "__main__":
    main()

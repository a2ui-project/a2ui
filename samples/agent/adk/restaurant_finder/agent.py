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

from collections.abc import AsyncIterable
import json
import logging
import os
from typing import Any

from a2a.types import (
    AgentCapabilities,
    AgentCard,
    AgentSkill,
    DataPart,
    Part,
    TextPart,
)
from google.adk.agents import run_config
from google.adk.agents.llm_agent import LlmAgent
from google.adk.artifacts import InMemoryArtifactService
from google.adk.memory.in_memory_memory_service import InMemoryMemoryService
from google.adk.models import Gemini
from google.adk.runners import Runner
from google.adk.sessions import InMemorySessionService
from google.genai import types
import jsonschema

from a2ui.a2a import (
    get_a2ui_agent_extension,
    stream_response_to_parts,
    to_a2a_parts,
)
from a2ui.adk import A2uiInstruction
from a2ui.constants import A2UI_CLOSE_TAG, A2UI_OPEN_TAG
from a2ui.core.basic_catalog import BasicCatalog
from a2ui.core.schema import ProtocolVersion
from a2ui.inference_formats.direct_json import DirectJsonFormatFactory
from a2ui.parser import A2uiPart
from a2ui.processor import A2uiGenerator, A2uiRequestProcessor, CatalogConfig
from a2ui.utils import load_examples, to_version_number
from prompt_builder import (
    ROLE_DESCRIPTION,
    UI_DESCRIPTION,
    get_text_prompt,
)
from tools import get_restaurants

logger = logging.getLogger(__name__)


class RestaurantAgent:
    """An agent that finds restaurants based on user criteria."""

    SUPPORTED_CONTENT_TYPES = ["text/plain"]

    def __init__(self, base_url: str):
        self.base_url = base_url
        self._agent_name = "Restaurant Agent"
        self._user_id = "remote_agent"
        self._text_runner: Runner | None = self._build_runner(self._build_llm_agent())

        self._generators: dict[str, A2uiGenerator] = {}
        self._processors: dict[str, A2uiRequestProcessor] = {}
        self._ui_runners: dict[str, Runner] = {}

        for version in [ProtocolVersion.V0_8, ProtocolVersion.V0_9]:
            generator = self._build_generator(version)
            processor = self._build_processor(version, generator)
            self._generators[version] = generator
            self._processors[version] = processor
            examples_path = os.path.join(
                os.path.dirname(__file__), "examples", to_version_number(version)
            )
            agent = self._build_llm_agent(processor, examples_path=examples_path)
            self._ui_runners[version] = self._build_runner(agent)

        self._agent_card = self._build_agent_card()

    @property
    def agent_card(self) -> AgentCard:
        return self._agent_card

    def _build_generator(self, version: str) -> A2uiGenerator:
        return A2uiGenerator(
            [CatalogConfig(BasicCatalog(version))],
            inference_format_factory=DirectJsonFormatFactory(),
        )

    def _build_processor(
        self, version: str, generator: A2uiGenerator
    ) -> A2uiRequestProcessor:
        return generator.create_processor({
            f"v{to_version_number(version)}": {
                "supportedCatalogIds": [
                    c.transformed_catalog.catalog_id for c in generator.catalogs
                ]
            }
        })

    def _build_agent_card(self) -> AgentCard:
        extensions = []
        if self._processors:
            for version, processor in self._processors.items():
                ext = get_a2ui_agent_extension(
                    version,
                    supported_catalog_ids=[
                        c.catalog_id for c in processor.active_catalogs
                    ],
                )
                extensions.append(ext)

        capabilities = AgentCapabilities(
            streaming=True,
            extensions=extensions,
        )
        skill = AgentSkill(
            id="find_restaurants",
            name="Find Restaurants Tool",
            description=(
                "Helps find restaurants based on user criteria (e.g., cuisine,"
                " location)."
            ),
            tags=["restaurant", "finder"],
            examples=["Find me the top 10 chinese restaurants in the US"],
        )

        return AgentCard(
            name="Restaurant Agent",
            description="This agent helps find restaurants based on user criteria.",
            url=self.base_url,
            version="1.0.0",
            default_input_modes=RestaurantAgent.SUPPORTED_CONTENT_TYPES,
            default_output_modes=RestaurantAgent.SUPPORTED_CONTENT_TYPES,
            capabilities=capabilities,
            skills=[skill],
        )

    def _build_runner(self, agent: LlmAgent) -> Runner:
        return Runner(
            app_name=self._agent_name,
            agent=agent,
            artifact_service=InMemoryArtifactService(),
            session_service=InMemorySessionService(),
            memory_service=InMemoryMemoryService(),
        )

    def get_processing_message(self) -> str:
        return "Finding restaurants that match your criteria..."

    def _build_llm_agent(
        self,
        processor: A2uiRequestProcessor | None = None,
        examples_path: str | None = None,
    ) -> LlmAgent:
        """Builds the LLM agent for the restaurant agent."""
        model_env = (
            os.getenv("MODEL_NAME") or os.getenv("LITELLM_MODEL") or "gemini-3.6-flash"
        )
        model_name = model_env.split("/")[-1]

        if processor:
            examples = load_examples(
                processor.active_catalogs, examples_path, validate=True
            )
            prompt_parts = [
                ROLE_DESCRIPTION,
                f"## UI Description:\n{UI_DESCRIPTION}",
            ]
            if examples:
                prompt_parts.append(f"### Examples:\n{examples}")
            # A2uiInstruction appends the processor's prompt outside ADK's
            # session state templates: the `${expression}` in the catalog
            # schema is not a state key.
            instruction = A2uiInstruction(
                "\n\n".join(prompt_parts),
                a2ui_processor=processor,
            )
        else:
            instruction = get_text_prompt()

        return LlmAgent(
            model=Gemini(
                model=model_name,
                # Retry transient backend errors (429, 5xx), which the model
                # returns under load.
                retry_options=types.HttpRetryOptions(attempts=3, initial_delay=2.0),
            ),
            name="restaurant_agent",
            description="An agent that finds restaurants and helps book tables.",
            instruction=instruction,
            tools=[get_restaurants],
        )

    async def stream(
        self,
        query,
        session_id,
        ui_version: str | None = None,
        use_streaming: bool = True,
    ) -> AsyncIterable[dict[str, Any]]:
        session_state = {"base_url": self.base_url}

        # Determine which runner to use based on whether the a2ui extension is active.
        if ui_version:
            runner = self._ui_runners[ui_version]
            processor = self._processors[ui_version]
            selected_catalog = (
                processor.active_catalogs[0] if processor.active_catalogs else None
            )
        else:
            runner = self._text_runner
            processor = None
            selected_catalog = None

        session = await runner.session_service.get_session(
            app_name=self._agent_name,
            user_id=self._user_id,
            session_id=session_id,
        )
        if session is None:
            session = await runner.session_service.create_session(
                app_name=self._agent_name,
                user_id=self._user_id,
                state=session_state,
                session_id=session_id,
            )
        elif "base_url" not in session.state:
            session.state["base_url"] = self.base_url

        # --- Begin: UI Validation and Retry Logic ---
        max_retries = 1  # Total 2 attempts
        attempt = 0
        current_query_text = query

        # Ensure schema was loaded
        if ui_version and (
            not selected_catalog or not selected_catalog.validation_schema
        ):
            logger.error(
                "--- RestaurantAgent.stream: A2UI_SCHEMA is not loaded. "
                "Cannot perform UI validation. ---"
            )
            yield {
                "is_task_complete": True,
                "parts": [
                    Part(
                        root=TextPart(
                            text=(
                                "I'm sorry, I'm facing an internal configuration error"
                                " with my UI components. Please contact support."
                            )
                        )
                    )
                ],
            }
            return

        while attempt <= max_retries:
            attempt += 1
            logger.info(
                f"--- RestaurantAgent.stream: Attempt {attempt}/{max_retries + 1} "
                f"for session {session_id} ---"
            )

            current_message = types.Content(
                role="user", parts=[types.Part.from_text(text=current_query_text)]
            )

            full_content_list = []
            # For diagnosing empty responses.
            model_status: dict[str, Any] = {}
            parts_streamed = False
            is_valid = False
            error_message = ""
            stream_failed = False

            async def token_stream():
                # In SSE mode, ADK sends a response's text in partial events,
                # and then the whole text again in a final event. The final
                # event's text is skipped, so each character is read once.
                saw_partial = False
                async for event in runner.run_async(
                    user_id=self._user_id,
                    session_id=session.id,
                    run_config=run_config.RunConfig(
                        streaming_mode=(
                            run_config.StreamingMode.SSE
                            if use_streaming
                            else run_config.StreamingMode.NONE
                        )
                    ),
                    new_message=current_message,
                ):
                    if event.finish_reason or event.error_code:
                        model_status["finish_reason"] = event.finish_reason
                        model_status["error_code"] = event.error_code
                        model_status["error_message"] = event.error_message
                    if event.partial:
                        saw_partial = True
                    elif saw_partial:
                        saw_partial = False
                        continue
                    if event.content and event.content.parts:
                        for p in event.content.parts:
                            if p.text:
                                full_content_list.append(p.text)
                                yield p.text

            if processor and selected_catalog:
                try:
                    async for part in stream_response_to_parts(
                        processor.open_stream(),
                        token_stream(),
                        version=ui_version,
                    ):
                        parts_streamed = True
                        yield {
                            "is_task_complete": False,
                            "parts": [part],
                        }
                except ValueError as e:
                    # The stream ends at the first block it rejects, so the
                    # rest of the response is not read, and the request is
                    # retried below.
                    logger.warning(
                        f"--- RestaurantAgent.stream: A2UI stream failed: {e}"
                        f" (Attempt {attempt}) ---"
                    )
                    error_message = f"Validation failed: {e}."
                    stream_failed = True
            else:
                async for token in token_stream():
                    yield {
                        "is_task_complete": False,
                        "updates": token,
                    }

            final_response_content = "".join(full_content_list)
            response_parts = None

            if stream_failed:
                pass  # Logged above; the request is retried below.
            elif ui_version and processor:
                logger.info(
                    "--- RestaurantAgent.stream: Validating UI response (Attempt"
                    f" {attempt})... ---"
                )
                if not final_response_content.strip():
                    logger.warning(
                        "--- RestaurantAgent.stream: Model returned no text"
                        f" (finish_reason={model_status.get('finish_reason')},"
                        f" error_code={model_status.get('error_code')},"
                        f" error_message={model_status.get('error_message')})"
                        f" (Attempt {attempt}) ---"
                    )
                try:
                    response_parts = processor.parse_response(final_response_content)

                    for part in response_parts:
                        if not isinstance(part, A2uiPart):
                            continue

                        logger.info(
                            "--- RestaurantAgent.stream: UI JSON successfully parsed"
                            " AND validated against schema. Validation OK (Attempt"
                            f" {attempt}). ---"
                        )
                        is_valid = True

                except (
                    ValueError,
                    json.JSONDecodeError,
                    jsonschema.exceptions.ValidationError,
                ) as e:
                    logger.warning(
                        f"--- RestaurantAgent.stream: A2UI validation failed: {e}"
                        f" (Attempt {attempt}) ---"
                    )
                    logger.warning(
                        "--- Failed response content:"
                        f" {final_response_content[:500]}... ---"
                    )
                    error_message = f"Validation failed: {e}."

            else:  # Not using UI, so text is always "valid"
                is_valid = True

            if is_valid:
                logger.info(
                    "--- RestaurantAgent.stream: Response is valid. Sending final"
                    f" response (Attempt {attempt}). ---"
                )
                if response_parts is not None:
                    final_parts = to_a2a_parts(response_parts, ui_version)
                elif final_response_content:
                    final_parts = [Part(root=TextPart(text=final_response_content))]
                else:
                    final_parts = [Part(root=TextPart(text="OK."))]

                yield {
                    "is_task_complete": True,
                    "parts": [] if (use_streaming and parts_streamed) else final_parts,
                }
                return  # We're done, exit the generator

            # --- If we're here, it means validation failed ---

            if attempt <= max_retries:
                logger.warning(
                    "--- RestaurantAgent.stream: Retrying..."
                    f" ({attempt}/{max_retries + 1}) ---"
                )
                # Prepare the query for the retry
                current_query_text = (
                    f"Your previous response was invalid. {error_message} You MUST"
                    " generate a valid response that strictly follows the A2UI JSON"
                    " SCHEMA. The response MUST be a JSON list of A2UI messages."
                    f" Ensure each JSON part is wrapped in '{A2UI_OPEN_TAG}' and"
                    f" '{A2UI_CLOSE_TAG}' tags. Please retry the original request:"
                    f" '{query}'"
                )
                # Loop continues...

        # --- If we're here, it means we've exhausted retries ---
        logger.error(
            "--- RestaurantAgent.stream: Max retries exhausted. Sending text-only"
            " error. ---"
        )
        yield {
            "is_task_complete": True,
            "parts": [
                Part(
                    root=TextPart(
                        text=(
                            "I'm sorry, I'm having trouble generating the interface for"
                            " that request right now. Please try again in a moment."
                        )
                    )
                )
            ],
        }
        # --- End: UI Validation and Retry Logic ---

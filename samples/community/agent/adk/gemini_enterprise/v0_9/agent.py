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
    Part,
    TextPart,
)
from a2ui.a2a import get_a2ui_agent_extension
from a2ui.a2a import stream_response_to_parts, to_a2a_parts
from a2ui.constants import A2UI_CLOSE_TAG, A2UI_OPEN_TAG
from a2ui.core.schema import ProtocolVersion
from a2ui.inference_formats.direct_json import DirectJsonFormatFactory
from a2ui.parser import A2uiPart
from a2ui.processor import A2uiGenerator, A2uiRequestProcessor, CatalogConfig
from a2ui.utils import to_version_number
from google.adk.agents import run_config
from google.adk.agents.llm_agent import LlmAgent
from google.adk.artifacts import InMemoryArtifactService
from google.adk.memory.in_memory_memory_service import InMemoryMemoryService
from google.adk.models import Gemini
from google.adk.runners import Runner
from google.adk.sessions import InMemorySessionService
from google.genai import types
import jsonschema
from prompt_builder import (
    ROLE_DESCRIPTION,
    UI_DESCRIPTION,
    get_text_prompt,
)
from tools import get_restaurants

logger = logging.getLogger(__name__)

# A2UI version supported by this agent. Only v0.9 is supported.
A2UI_VERSION = ProtocolVersion.V0_9

# Name of the component catalog this agent advertises and validates against.
COMPOSITE_CATALOG_NAME = "composite"

# Path to the A2UI v0.9 Gemini Enterprise composite catalog (copied into this
# agent's directory). The composite catalog is the union of the standard
# Material catalog, the basic catalog, and the Gemini Enterprise custom catalog,
# so a single surface can mix all three component families. Sourced from
# https://www.gstatic.com/vertexaisearch/a2ui/v0_9/gemini_enterprise_composite_catalog.json.
COMPOSITE_CATALOG_PATH = os.path.join(
    os.path.dirname(__file__), "gemini_enterprise_composite_catalog.json"
)


class A2uiDemoAgent:
    """A generic agent that demos A2UI v0.9 Material and custom components."""

    SUPPORTED_CONTENT_TYPES = ["text/plain"]

    def __init__(self, base_url: str):
        self.base_url = base_url
        self._agent_name = "A2UI v0.9 Demo"
        self._user_id = "remote_agent"
        self._text_runner: Runner | None = self._build_runner(self._build_llm_agent())

        self._generator: A2uiGenerator = self._build_generator()
        self._processor: A2uiRequestProcessor = self._build_processor(self._generator)
        self._ui_runner: Runner = self._build_runner(
            self._build_llm_agent(
                self._processor,
                examples_path=f"examples/{to_version_number(A2UI_VERSION)}",
            )
        )

        self._agent_card = self._build_agent_card()

    @property
    def agent_card(self) -> AgentCard:
        return self._agent_card

    def _build_generator(self) -> A2uiGenerator:
        config = CatalogConfig.from_path(
            catalog_path=COMPOSITE_CATALOG_PATH,
            protocol_version=A2UI_VERSION,
        )
        return A2uiGenerator(
            [config],
            inference_format_factory=DirectJsonFormatFactory(),
        )

    def _build_processor(self, generator: A2uiGenerator) -> A2uiRequestProcessor:
        return generator.create_processor({
            f"v{to_version_number(A2UI_VERSION)}": {
                "supportedCatalogIds": [
                    c.transformed_catalog.catalog_id for c in generator.catalogs
                ]
            }
        })

    def _build_agent_card(self) -> AgentCard:
        ext = get_a2ui_agent_extension(
            A2UI_VERSION,
            supported_catalog_ids=[
                c.catalog_id for c in self._processor.active_catalogs
            ],
        )

        capabilities = AgentCapabilities(
            streaming=True,
            extensions=[ext],
        )
        demo_skill = AgentSkill(
            id="a2ui_demo",
            name="A2UI v0.9 Component Demo",
            description=(
                "Demonstrates A2UI v0.9 UIs built from the Material catalog and"
                " Gemini Enterprise custom components: cards, forms & inputs,"
                " tabs, tables, progress indicators, dialogs & menus, the"
                " Canvas side panel, and the Iframe (IFrameSrcdoc / IFrameUrl)"
                " components."
            ),
            tags=["a2ui", "demo", "material", "canvas", "iframe"],
            examples=[
                "What can you do?",
                "Show me a demo of Material components",
                "Render a contact form",
                "Show a data table of recent orders",
                "Demo the Canvas side panel",
                "Show an IFrameSrcdoc with custom HTML",
                "Embed a web page with IFrameUrl",
            ],
        )
        restaurant_skill = AgentSkill(
            id="find_restaurants",
            name="Find Restaurants Tool",
            description=(
                "Helps find restaurants based on user criteria (e.g., cuisine,"
                " location) and renders the results as an A2UI list."
            ),
            tags=["restaurant", "finder"],
            examples=["Find me the top 10 chinese restaurants in the US"],
        )

        return AgentCard(
            name="A2UI v0.9 Demo",
            description=(
                "A demo agent that showcases A2UI v0.9 UIs built from the"
                " Material component catalog and Gemini Enterprise custom"
                " components (Canvas, Iframe). Ask it 'what can you do?' to see"
                " the available demos."
            ),
            url=self.base_url,
            version="1.0.0",
            default_input_modes=A2uiDemoAgent.SUPPORTED_CONTENT_TYPES,
            default_output_modes=A2uiDemoAgent.SUPPORTED_CONTENT_TYPES,
            capabilities=capabilities,
            skills=[demo_skill, restaurant_skill],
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
        return "Building an A2UI demo for you..."

    def _build_llm_agent(
        self,
        processor: A2uiRequestProcessor | None = None,
        examples_path: str | None = None,
    ) -> LlmAgent:
        """Builds the LLM agent for the A2UI demo agent."""
        from a2ui.utils import load_examples

        model_env = os.getenv("MODEL") or "gemini-2.5-flash"
        model_name = model_env.split("/")[-1]

        if processor:
            prompt_parts = [
                ROLE_DESCRIPTION,
                f"## UI Description:\n{UI_DESCRIPTION}",
                processor.prompt_snippet,
            ]
            examples = load_examples(
                processor.active_catalogs, examples_path, validate=True
            )
            if examples:
                prompt_parts.append(f"### Examples:\n{examples}")
            instruction_text = "\n\n".join(prompt_parts)
            # ADK reads `{name}` session state templates out of a string
            # instruction, and the A2UI prompt holds braces that are not state
            # keys (`${expression}`, data bindings). A callable instruction is
            # used as it is.
            instruction = lambda _ctx: instruction_text
        else:
            instruction = get_text_prompt()

        return LlmAgent(
            model=Gemini(model=model_name),
            name="a2ui_demo_agent",
            description=(
                "An agent that demos A2UI v0.9 Material and custom components,"
                " and can also find restaurants and help book tables."
            ),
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

        # Always use UI version 0.9
        ui_version = A2UI_VERSION

        # Determine which runner to use based on whether the a2ui extension is active.
        if ui_version:
            runner = self._ui_runner
            processor = self._processor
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
                "--- A2uiDemoAgent.stream: A2UI_SCHEMA is not loaded. "
                "Cannot perform UI validation. ---"
            )
            yield {
                "is_task_complete": True,
                "parts": [
                    Part(
                        root=TextPart(
                            text=(
                                "I'm sorry, I'm facing an internal configuration"
                                " error with my UI components. Please contact"
                                " support."
                            )
                        )
                    )
                ],
            }
            return

        async def token_stream(current_message, full_content_list):
            """Runs the model and yields its non-thought text parts.

            Defined once here (rather than inside the retry loop) so it is not
            recreated on every attempt. The per-attempt `current_message` and
            `full_content_list` are passed in; streamed text is accumulated into
            `full_content_list` so the caller can validate/parse the full response.
            """
            # In SSE mode, ADK sends a response's text in partial events, and
            # then the whole text again in a final event. The final event is
            # skipped, so each character is read once.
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
                if event.partial:
                    saw_partial = True
                elif saw_partial:
                    saw_partial = False
                    continue
                if event.content and event.content.parts:
                    for p in event.content.parts:
                        # Skip the model's "thought"/reasoning parts. Thinking
                        # models emit parts with thought=True (and .text set);
                        # streaming these would surface raw reasoning in the UI
                        # and corrupt the content we later validate/parse.
                        if p.text and not getattr(p, "thought", False):
                            full_content_list.append(p.text)
                            yield p.text

        while attempt <= max_retries:
            attempt += 1
            logger.info(
                f"--- A2uiDemoAgent.stream: Attempt {attempt}/{max_retries + 1} "
                f"for session {session_id} ---"
            )

            current_message = types.Content(
                role="user", parts=[types.Part.from_text(text=current_query_text)]
            )

            full_content_list = []
            parts_streamed = False
            is_valid = False
            error_message = ""
            stream_failed = False

            if processor and selected_catalog:
                try:
                    async for part in stream_response_to_parts(
                        processor.open_stream(),
                        token_stream(current_message, full_content_list),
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
                        f"--- A2uiDemoAgent.stream: A2UI stream failed: {e}"
                        f" (Attempt {attempt}) ---"
                    )
                    error_message = f"Validation failed: {e}."
                    stream_failed = True
            else:
                async for token in token_stream(current_message, full_content_list):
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
                    "--- A2uiDemoAgent.stream: Validating UI response (Attempt"
                    f" {attempt})... ---"
                )
                try:
                    response_parts = processor.parse_response(final_response_content)

                    for part in response_parts:
                        if not isinstance(part, A2uiPart):
                            continue

                        logger.info(
                            "--- A2uiDemoAgent.stream: UI JSON successfully parsed AND"
                            " validated against schema. Validation OK (Attempt"
                            f" {attempt}). ---"
                        )
                        is_valid = True

                except (
                    ValueError,
                    json.JSONDecodeError,
                    jsonschema.exceptions.ValidationError,
                ) as e:
                    logger.warning(
                        f"--- A2uiDemoAgent.stream: A2UI validation failed: {e}"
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
                    "--- A2uiDemoAgent.stream: Response is valid. Sending final"
                    f" response (Attempt {attempt}). ---"
                )
                if response_parts is not None:
                    final_parts = to_a2a_parts(response_parts, ui_version)
                elif final_response_content:
                    final_parts = [Part(root=TextPart(text=final_response_content))]
                else:
                    final_parts = [Part(root=TextPart(text="OK."))]

                # Always include the full parts in the final message. Even when
                # streaming working chunks, many A2UI clients only render the
                # final message's parts (treating working updates as progress/
                # "thought"). Sending empty final parts caused all content to be
                # shown as thoughts with nothing rendered.
                yield {
                    "is_task_complete": True,
                    "parts": final_parts,
                }
                return  # We're done, exit the generator

            # --- If we're here, it means validation failed ---

            if attempt <= max_retries:
                logger.warning(
                    "--- A2uiDemoAgent.stream: Retrying..."
                    f" ({attempt}/{max_retries + 1}) ---"
                )
                # Prepare the query for the retry
                current_query_text = (
                    f"Your previous response was invalid. {error_message} You MUST"
                    " generate a valid response that strictly follows the A2UI JSON"
                    " SCHEMA. The response MUST be a JSON list of A2UI messages. Ensure"
                    f" each JSON part is wrapped in '{A2UI_OPEN_TAG}' and"
                    f" '{A2UI_CLOSE_TAG}' tags. Please retry the original request:"
                    f" '{query}'"
                )
                # Loop continues...

        # --- If we're here, it means we've exhausted retries ---
        logger.error(
            "--- A2uiDemoAgent.stream: Max retries exhausted. Sending text-only"
            " error. ---"
        )
        yield {
            "is_task_complete": True,
            "parts": [
                Part(
                    root=TextPart(
                        text=(
                            "I'm sorry, I'm having trouble generating the interface"
                            " for that request right now. Please try again in a"
                            " moment."
                        )
                    )
                )
            ],
        }
        # --- End: UI Validation and Retry Logic ---

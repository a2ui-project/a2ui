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

"""Decision-model solver strategy for A2UI evaluation (composed DecisionFormat)."""

from __future__ import annotations

import asyncio
from collections.abc import Sequence
import json
import os
import re
from typing import Any

from a2ui.agent import (
    A2uiPart,
    ExpressFormat,
    RendererState,
    to_message_dicts,
)
from a2ui.core import CatalogApi
from a2ui.core.schema import AgentToRendererMessage
from a2ui.experimental.decision import DecisionModelError
from a2ui.experimental.decision.format import (
    DecisionBlock,
    DecisionFormat,
    DecisionFormatConfig,
    DecisionPromptGenerator,
    SynthesisResult,
)
from a2ui.experimental.decision.presets.basic import BASIC_CATALOG_PRESET
from a2ui_decision_adapters import create_decision_model
from inspect_ai.model import CachePolicy, ChatMessageSystem, ChatMessageUser, get_model
from inspect_ai.solver import Generate, Solver, TaskState, solver

from ..runner import (
    DEFAULT_PARSE_TIMEOUT_SEC,
    build_catalogs_and_examples,
    parse_and_validate,
    runner_options_from_metadata,
)
from ..shared.utils import GIT_ROOT, measured_generate
from .format import (
    _CompileResult,
    _apply_compile_result,
    assemble_system_prompt,
    retry_until_ok,
)

_SURFACE_ID_PATTERN = re.compile(
    r"['\"]surfaceId['\"]\s*:\s*['\"]([^'\"]+)['\"]", re.IGNORECASE
)


def _find_surface_id(completion: str, allowed_surface_ids: list[str]) -> str:
    """Returns the surface ID named in `completion`, or the first allowed ID."""
    default_surface_id = allowed_surface_ids[0] if allowed_surface_ids else "main"
    match = _SURFACE_ID_PATTERN.search(completion)
    if match and match.group(1) in allowed_surface_ids:
        return match.group(1)
    return default_surface_id


def _backend_info(backend: Any, requested: str | None) -> tuple[str, str]:
    """Extracts `(backend_kind, model_id)` metadata for eval reporting."""
    kind = (
        requested or os.environ.get("A2UI_DECISION_BACKEND") or type(backend).__name__
    )
    model_id = str(
        getattr(backend, "model", None) or getattr(backend, "_model", None) or kind
    )
    return str(kind), model_id


def _make_express_fallback(
    state: TaskState,
    default_catalogs: Sequence[CatalogApi],
) -> Any:
    """Builds an async Tier-3 ExpressFormat fallback calling the active eval LLM."""

    async def fallback(
        block: DecisionBlock, active_catalogs: Sequence[CatalogApi]
    ) -> list[AgentToRendererMessage]:
        cats = list(active_catalogs) if active_catalogs else list(default_catalogs)
        fmt = ExpressFormat(cats)
        sys_prompt = fmt.prompt_generator.generate()
        user_msg = (
            f"Render surface '{block.surface_id}' for intent: {block.intent}.\n"
            f"Data payload:\n{json.dumps(dict(block.payload), indent=2)}"
        )
        model = get_model()
        out = await model.generate(
            [ChatMessageSystem(content=sys_prompt), ChatMessageUser(content=user_msg)]
        )
        parser = fmt.create_parser()
        parts = parser.parse_response(out.completion or "")
        msgs: list[AgentToRendererMessage] = []
        for part in parts:
            if isinstance(part, A2uiPart):
                msgs.extend(part.a2ui)
        return msgs

    return fallback


@solver
def decision_system_prompt(version: str) -> Solver:
    """Prepends the catalog-agnostic `DecisionBlock` system prompt."""

    async def solve(state: TaskState, generate: Generate) -> TaskState:
        resolved_catalog_path = str(GIT_ROOT / state.metadata["catalog"])
        options = runner_options_from_metadata(state.metadata, resolved_catalog_path)
        catalogs, _ = build_catalogs_and_examples(
            resolved_catalog_path,
            version,
            options.to_dict() if options else None,
        )
        prompt_gen = DecisionPromptGenerator(catalogs)
        instructions = prompt_gen.generate()
        full_prompt = assemble_system_prompt(state, instructions, "decision")
        state.messages.insert(0, ChatMessageSystem(content=full_prompt))
        return state

    return solve


async def _synthesize_completion(
    state: TaskState,
    completion: str,
    *,
    format_obj: DecisionFormat,
    backend_kind: str,
    model_id: str,
    version: str,
    resolved_catalog_path: str,
    allowed_surface_ids: list[str],
    options: Any,
    renderer_state: RendererState | None,
) -> _CompileResult:
    """Compiles `<a2ui>` decision blocks in `completion` and validates output."""
    surface_id = _find_surface_id(completion, allowed_surface_ids)
    parser = format_obj.create_parser()
    results: list[SynthesisResult] = []
    orig_synthesize = format_obj.synthesizer.synthesize

    async def tracked_synthesize(
        block: DecisionBlock, *, renderer_state: RendererState | None = None
    ) -> SynthesisResult:
        res = await orig_synthesize(block, renderer_state=renderer_state)
        results.append(res)
        return res

    # Track per-block SynthesisResult metrics cleanly without mutating public API.
    format_obj.synthesizer.synthesize = tracked_synthesize  # type: ignore[method-assign]
    try:
        parts = await parser.parse_response_async(
            completion, renderer_state=renderer_state
        )
    except (DecisionModelError, Exception) as exc:  # pylint: disable=broad-exception-caught
        return _CompileResult(error=str(exc))
    finally:
        format_obj.synthesizer.synthesize = orig_synthesize  # type: ignore[method-assign]

    all_message_dicts: list[dict[str, Any]] = []
    for part in parts:
        if isinstance(part, A2uiPart):
            all_message_dicts.extend(to_message_dicts(part.a2ui))

    total_latency_ms = sum(r.decision_latency_ms for r in results)
    total_calls = sum(r.decision_calls for r in results)
    used_fallback = any(r.tier.startswith("fallback") for r in results)
    degraded = any(r.degraded for r in results)
    uncovered = sorted({cap for r in results for cap in r.uncovered_capabilities})
    suff_probs = [
        r.sufficiency_probability
        for r in results
        if r.sufficiency_probability is not None
    ]
    state.metadata["decision_backend"] = backend_kind
    state.metadata["decision_backend_kind"] = backend_kind
    state.metadata["decision_model_id"] = model_id
    state.metadata["decision_latency_ms"] = (
        float(state.metadata.get("decision_latency_ms") or 0.0) + total_latency_ms
    )
    state.metadata["decision_calls"] = (
        int(state.metadata.get("decision_calls") or 0) + total_calls
    )
    state.metadata["decision_round_trips"] = total_calls
    state.metadata["decision_fallback"] = used_fallback
    state.metadata["decision_degraded"] = degraded
    state.metadata["decision_uncovered_capabilities"] = uncovered
    state.metadata["decision_sufficiency_probability"] = (
        min(suff_probs) if suff_probs else None
    )

    if not all_message_dicts:
        return _CompileResult(
            error=(
                "The decision format produced no A2UI messages; emit a valid"
                " <a2ui> DecisionBlock JSON object."
            )
        )

    formatted = f"<a2ui-json>\n{json.dumps(all_message_dicts, indent=2)}\n</a2ui-json>"
    try:
        await asyncio.to_thread(
            parse_and_validate,
            "direct_json",
            version,
            resolved_catalog_path,
            surface_id,
            formatted,
            DEFAULT_PARSE_TIMEOUT_SEC,
            options=options,
        )
    except Exception as exc:  # pylint: disable=broad-exception-caught
        return _CompileResult(error=str(exc))

    return _CompileResult(formatted=formatted, compiled_jsons=all_message_dicts)


@solver
def compile_decision_payload(
    version: str,
    *,
    decision_backend: str | None = None,
    max_validation_retries: int = 0,
) -> Solver:
    """Synthesizes `<a2ui>` decision blocks into validated A2UI v1.0 messages."""
    measured = measured_generate()

    async def solve(state: TaskState, generate: Generate) -> TaskState:
        if not state.output or not state.output.completion:
            return state

        resolved_catalog_path = str(GIT_ROOT / state.metadata["catalog"])
        options = runner_options_from_metadata(state.metadata, resolved_catalog_path)
        allowed_surface_ids = state.metadata.get("allowed_surface_ids") or ["main"]
        catalogs, _ = build_catalogs_and_examples(
            resolved_catalog_path,
            version,
            options.to_dict() if options else None,
        )
        backend = create_decision_model(decision_backend)
        backend_kind, model_id = _backend_info(backend, decision_backend)
        renderer_state: RendererState | None = None
        initial_state = state.metadata.get("initial_state")
        if initial_state:
            try:
                seeded = RendererState(catalogs)
                seeded.commit(initial_state)
                renderer_state = seeded
            except Exception:  # pylint: disable=broad-exception-caught
                # Let parse_and_validate_in_process report any invalid
                # initial_state consistently with other strategies.
                renderer_state = None

        format_obj = DecisionFormat(
            catalogs,
            backend,
            presets=(BASIC_CATALOG_PRESET,),
            config=DecisionFormatConfig(
                enable_direct_catalog_binding=True,
                fallback_to_express=True,
            ),
            fallback_fn=_make_express_fallback(state, catalogs),
        )

        async def attempt(completion: str) -> _CompileResult:
            return await _synthesize_completion(
                state,
                completion,
                format_obj=format_obj,
                backend_kind=backend_kind,
                model_id=model_id,
                version=version,
                resolved_catalog_path=resolved_catalog_path,
                allowed_surface_ids=allowed_surface_ids,
                options=options,
                renderer_state=renderer_state,
            )

        try:
            result, completion, _ = await retry_until_ok(
                state,
                generate,
                attempt,
                max_retries=max_validation_retries,
                retry_prompt=lambda err: (
                    f"Validation failed: {err}. Fix the <a2ui> DecisionBlock JSON"
                    " and reply with the complete corrected block only."
                ),
                measured=measured,
            )
            _apply_compile_result(state, result, completion)
            return state
        finally:
            aclose = getattr(backend, "aclose", None)
            if callable(aclose):
                await aclose()

    return solve


def decision_solver(
    version: str,
    *,
    decision_backend: str | None = None,
    max_validation_retries: int = 0,
    cache: bool | CachePolicy = False,
) -> list[Solver]:
    """Assembles the Inspect AI solver chain for the `decision` strategy."""
    return [
        decision_system_prompt(version),
        measured_generate(cache=cache),
        compile_decision_payload(
            version,
            decision_backend=decision_backend,
            max_validation_retries=max_validation_retries,
        ),
    ]

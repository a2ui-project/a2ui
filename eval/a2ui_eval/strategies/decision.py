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
import time
from typing import Any
import urllib.parse

from a2ui.agent import (
    A2uiPart,
    ExpressFormat,
    RawA2uiPart,
    RendererState,
    TextPart,
    to_message_dicts,
    to_message_models,
)
from a2ui.core import A2uiError, CatalogApi, to_protocol_version
from a2ui.core.schema import AgentToRendererMessage, ProtocolVersion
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
from inspect_ai.model import ChatMessageSystem, ChatMessageUser, get_model
from inspect_ai.solver import Generate, Solver, TaskState, solver

from ..runner import (
    DEFAULT_PARSE_TIMEOUT_SEC,
    build_catalogs_and_examples,
    parse_and_validate,
    runner_options_from_metadata,
)
from ..shared.utils import (
    GIT_ROOT,
    extract_working_time,
    measured_generate,
    record_usage_delta,
    snapshot_model_usage,
)
from .format import (
    _CompileResult,
    _apply_compile_result,
    assemble_system_prompt,
    retry_until_ok,
)

_SURFACE_ID_PATTERN = re.compile(
    r"['\"]surfaceId['\"]\s*:\s*['\"]([^'\"]+)['\"]", re.IGNORECASE
)


def validate_decision_url(url: str) -> str:
    """Rejects decision endpoint URLs with embedded credentials, queries, or fragments."""
    parsed = urllib.parse.urlsplit(url)
    if (
        parsed.username is not None
        or parsed.password is not None
        or parsed.query
        or parsed.fragment
    ):
        raise ValueError(
            "decision_url must not contain credentials, query parameters, or"
            " fragments; pass credentials via A2UI_DECISION_AUTH or vendor API"
            " key environment variables instead."
        )
    return url


def _find_surface_id(completion: str, allowed_surface_ids: list[str]) -> str:
    """Returns the surface ID named in `completion`, or the first allowed ID."""
    default_surface_id = allowed_surface_ids[0] if allowed_surface_ids else "main"
    match = _SURFACE_ID_PATTERN.search(completion)
    if match and match.group(1) in allowed_surface_ids:
        return match.group(1)
    return default_surface_id


def _backend_info(backend: Any, requested: str | None) -> tuple[str, str]:
    """Extracts `(backend_kind, model_id)` metadata for eval reporting."""
    raw_kind = requested or os.environ.get("A2UI_DECISION_BACKEND") or ""
    kind = str(
        getattr(backend, "backend_kind", None)
        or raw_kind.strip().lower()
        or type(backend).__name__
    )
    return kind, str(getattr(backend, "model_id", None) or kind)


def _format_fallback_user_prompt(state: TaskState, block: DecisionBlock) -> str:
    """Builds the user message for Tier-3 Express fallback generation."""
    original_request = (getattr(state, "input_text", "") or "").strip()
    sections: list[str] = []
    if original_request:
        sections.append(f"Original user request:\n{original_request}")
    sections.append(
        f"Render surface '{block.surface_id}' for intent: {block.intent}.\n"
        f"Data payload:\n{json.dumps(dict(block.payload), indent=2)}"
    )
    return "\n\n".join(sections)


def _compile_fallback_express(
    fmt: ExpressFormat, completion: str
) -> list[AgentToRendererMessage]:
    """Compiles raw `<a2ui>` Express blocks without pre-validating against initial state.

    `ComposedDecisionSynthesizer._finish_fallback` prepends any needed
    replacement `deleteSurface` and validates against the full `RendererState`.
    """
    parser = fmt.create_parser()
    msgs: list[AgentToRendererMessage] = []
    for raw in parser.unwrap(completion):
        if isinstance(raw.part, RawA2uiPart) and raw.is_final:
            msgs.extend(
                to_message_models(parser.compile(raw.part.a2ui_raw, is_final=True))
            )
    if not msgs:
        raise A2uiError("Tier-3 Express fallback produced no A2UI messages.")
    return msgs


def _make_express_fallback(
    state: TaskState,
    default_catalogs: Sequence[CatalogApi],
    *,
    version: str = "1.0",
    allowed_messages: Sequence[str] | None = None,
) -> Any:
    """Builds an async Tier-3 ExpressFormat fallback calling the active eval LLM."""

    async def fallback(
        block: DecisionBlock, active_catalogs: Sequence[CatalogApi]
    ) -> list[AgentToRendererMessage]:
        state.metadata["decision_fallback"] = True
        cats = list(active_catalogs) if active_catalogs else list(default_catalogs)
        fmt = ExpressFormat(
            cats,
            allowed_messages=allowed_messages,
            surface_id=block.surface_id,
            version=version,
        )
        sys_prompt = assemble_system_prompt(
            state, fmt.prompt_generator.generate(), "express"
        )
        user_msg = _format_fallback_user_prompt(state, block)
        model = get_model()
        model_name = str(
            getattr(state, "model", None) or getattr(model, "name", "") or ""
        )
        start_time = time.time()
        before = snapshot_model_usage(model_name)
        messages = [
            ChatMessageSystem(content=sys_prompt),
            ChatMessageUser(content=user_msg),
        ]
        out = await model.generate(messages)
        duration = extract_working_time(out, start_time)
        record_usage_delta(
            state.metadata,
            model_name,
            before,
            duration,
            accumulate=True,
        )
        return await asyncio.to_thread(
            _compile_fallback_express, fmt, out.completion or ""
        )

    return fallback


@solver
def decision_system_prompt(version: str) -> Solver:
    """Prepends the catalog-agnostic `DecisionBlock` system prompt."""

    async def solve(state: TaskState, generate: Generate) -> TaskState:
        resolved_catalog_path = str(GIT_ROOT / state.metadata["catalog"])
        options = runner_options_from_metadata(state.metadata, resolved_catalog_path)
        catalogs, _ = await asyncio.to_thread(
            build_catalogs_and_examples,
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


def _record_result_outcome(
    state: TaskState, results: Sequence[SynthesisResult]
) -> None:
    """Writes per-attempt tier, template, degradation, and sufficiency metadata."""
    suff_probs = [
        r.sufficiency_probability
        for r in results
        if r.sufficiency_probability is not None
    ]
    tiers = [r.tier for r in results if r.tier]
    template_ids = [r.template_id for r in results if r.template_id]
    state.metadata["decision_degraded"] = any(r.degraded for r in results)
    state.metadata["decision_uncovered_capabilities"] = sorted(
        {cap for r in results for cap in r.uncovered_capabilities}
    )
    state.metadata["decision_sufficiency_probability"] = (
        min(suff_probs) if suff_probs else None
    )
    state.metadata["decision_tier"] = ", ".join(tiers) if tiers else None
    state.metadata["decision_template_id"] = (
        ", ".join(template_ids) if template_ids else None
    )


def _record_decision_metadata(
    state: TaskState,
    backend_kind: str,
    model_id: str,
    results: Sequence[SynthesisResult],
) -> None:
    """Persists decision backend identity and synthesis metrics into `state.metadata`."""
    total_latency_ms = sum(r.decision_latency_ms for r in results)
    total_calls = sum(r.decision_calls for r in results)
    used_fallback = any(r.tier.startswith("fallback") for r in results)

    state.metadata["decision_backend"] = backend_kind
    state.metadata["decision_model_id"] = model_id
    if results:
        state.metadata["decision_latency_ms"] = (
            float(state.metadata.get("decision_latency_ms") or 0.0) + total_latency_ms
        )
        state.metadata["decision_calls"] = (
            int(state.metadata.get("decision_calls") or 0) + total_calls
        )
        _record_result_outcome(state, results)
    state.metadata["decision_fallback"] = (
        bool(state.metadata.get("decision_fallback")) or used_fallback
    )


def _seed_renderer_state(
    catalogs: Sequence[CatalogApi],
    initial_state: Any,
) -> RendererState | None:
    """Seeds a fresh `RendererState` from `initial_state`, returning None on invalid input."""
    if not initial_state:
        return None
    try:
        seeded = RendererState(catalogs)
        seeded.commit(initial_state)
        return seeded
    except Exception:  # pylint: disable=broad-exception-caught
        # Let parse_and_validate report any invalid initial_state consistently
        # with other strategies.
        return None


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
    fallback_fn: Any = None,
) -> _CompileResult:
    """Compiles `<a2ui>` decision blocks in `completion` and validates output."""
    surface_id = _find_surface_id(completion, allowed_surface_ids)
    parser = format_obj.create_parser()
    results: list[SynthesisResult] = []
    orig_synthesize = format_obj.synthesizer.synthesize

    async def tracked_synthesize(
        block: DecisionBlock,
        *,
        renderer_state: RendererState | None = None,
        fallback_fn: Any = None,
    ) -> SynthesisResult:
        res = await orig_synthesize(
            block, renderer_state=renderer_state, fallback_fn=fallback_fn
        )
        results.append(res)
        return res

    # Track per-block SynthesisResult metrics cleanly without mutating public API.
    format_obj.synthesizer.synthesize = tracked_synthesize  # type: ignore[method-assign]
    try:
        parts = await parser.parse_response_async(
            completion, state=renderer_state, fallback_fn=fallback_fn
        )
    except DecisionModelError:
        raise
    except A2uiError as exc:
        return _CompileResult(error=str(exc))
    finally:
        format_obj.synthesizer.synthesize = orig_synthesize  # type: ignore[method-assign]
        _record_decision_metadata(state, backend_kind, model_id, results)

    formatted_parts: list[str] = []
    all_message_dicts: list[dict[str, Any]] = []
    for part in parts:
        if isinstance(part, TextPart) and part.text.strip():
            formatted_parts.append(part.text.strip())
        elif isinstance(part, A2uiPart):
            block_dicts = to_message_dicts(part.a2ui)
            all_message_dicts.extend(block_dicts)
            if block_dicts:
                formatted_parts.append(
                    f"<a2ui-json>\n{json.dumps(block_dicts, indent=2)}\n</a2ui-json>"
                )

    if not all_message_dicts:
        return _CompileResult(
            error=(
                "The decision format produced no A2UI messages; emit a valid"
                " <a2ui> DecisionBlock JSON object."
            )
        )

    formatted = "\n\n".join(formatted_parts)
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
    decision_model: str | None = None,
    decision_url: str | None = None,
    max_validation_retries: int = 0,
) -> Solver:
    """Synthesizes `<a2ui>` decision blocks into validated A2UI v1.0 messages."""
    measured = measured_generate()
    backend_kwargs: dict[str, Any] = {}
    if decision_model is not None:
        backend_kwargs["model"] = decision_model
    if decision_url is not None:
        backend_kwargs["endpoint_url"] = validate_decision_url(decision_url)
    backend = create_decision_model(decision_backend, **backend_kwargs)
    backend_kind, model_id = _backend_info(backend, decision_backend)

    async def solve(state: TaskState, generate: Generate) -> TaskState:
        if not state.output or not state.output.completion:
            return state

        assertions = state.metadata.get("assertions") or {}
        if assertions.get("expect_no_ui"):
            state.metadata["validation_retries_used"] = 0
            return state

        resolved_catalog_path = str(GIT_ROOT / state.metadata["catalog"])
        options = runner_options_from_metadata(state.metadata, resolved_catalog_path)
        allowed_surface_ids = state.metadata.get("allowed_surface_ids") or ["main"]
        catalogs, _ = await asyncio.to_thread(
            build_catalogs_and_examples,
            resolved_catalog_path,
            version,
            options.to_dict() if options else None,
        )
        initial_state = state.metadata.get("initial_state")
        turn_fallback = _make_express_fallback(
            state,
            catalogs,
            version=version,
            allowed_messages=options.allowed_messages if options else None,
        )

        async def attempt(completion: str) -> _CompileResult:
            # Seed a fresh RendererState and DecisionFormat per attempt so a
            # failed validation does not leak committed surfaces or PlanCache
            # entries into the next retry.
            renderer_state = _seed_renderer_state(catalogs, initial_state)
            format_obj = DecisionFormat(
                catalogs,
                backend,
                presets=(BASIC_CATALOG_PRESET,),
                config=DecisionFormatConfig(
                    enable_direct_catalog_binding=True,
                    fallback_to_express=True,
                ),
            )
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
                fallback_fn=turn_fallback,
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
            batches = getattr(backend, "batches", None)
            if isinstance(batches, list):
                batches.clear()

    return solve


def decision_solver(
    version: str,
    *,
    decision_backend: str | None = None,
    decision_model: str | None = None,
    decision_url: str | None = None,
    max_validation_retries: int = 0,
) -> list[Solver]:
    """Assembles the Inspect AI solver chain for the `decision` strategy."""
    if to_protocol_version(version) is not ProtocolVersion.V1_0:
        raise ValueError(
            "The 'decision' strategy only supports A2UI protocol version 1.0, got"
            f" {version!r}."
        )
    norm_version = ProtocolVersion.V1_0.value
    # Build compile_decision_payload first so invalid backend config fails fast.
    compile_step = compile_decision_payload(
        norm_version,
        decision_backend=decision_backend,
        decision_model=decision_model,
        decision_url=decision_url,
        max_validation_retries=max_validation_retries,
    )
    return [
        decision_system_prompt(norm_version),
        measured_generate(),
        compile_step,
    ]


__all__ = [
    "decision_solver",
    "validate_decision_url",
]

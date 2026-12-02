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

"""Mode runners for cascade, binder, RPC predicates, and Express/Direct baselines."""

from __future__ import annotations

import asyncio
from collections import OrderedDict
from collections.abc import Mapping, Sequence
import hashlib
import json
import os
import time
from typing import Any

from a2ui.core import A2uiValidationError, Catalog, CatalogApi
from a2ui.core.basic_catalog import BasicCatalog
from a2ui.experimental.decision import (
    ActionSpec,
    DecisionModel,
    DecisionModelError,
    redact_payload,
)
from a2ui.experimental.decision.binder import (
    ExpressSurfaceTemplate,
    ToolPointerBinder,
)
from a2ui.experimental.decision.cascade import (
    CascadeTier,
    DecisionCascadeRouter,
)
from a2ui.experimental.decision.gated import (
    GatedTemplateEvaluator,
)
from a2ui.experimental.decision.prose import (
    DeterministicMockExtractor,
    ExtractionThresholds,
    FieldExtractionError,
    FieldExtractor,
    ProseSurfaceUpgrader,
    StructuredOutputExtractor,
)
from a2ui.experimental.decision.rpc import (
    SessionRateLimiter,
    build_predicate_agent_functions,
)
from a2ui.experimental.decision.synthesizer import (
    DecisionSynthesizer,
    PlanCache,
)
from a2ui.inference_formats import (
    DirectJsonFormat,
    ExpressFormat,
    to_message_dicts,
)
from a2ui.inference_formats.express import ExpressCompiler, ExpressDecompiler
from a2ui.parser import A2uiPart
from a2ui.rpc import RendererToAgentMessageProcessor
from a2ui.utils import RendererState
from adapters import (
    DEFAULT_GEMINI_DECISION_MODEL,
    DEFAULT_TYPESAFE_MODEL,
    create_playground_model,
    sanitize_error_text,
)
from modes import LlmCaller, RenderMode, RenderOutcome
from recording_backend import (
    PlaygroundMockBackend,
    RecordedBatchCall,
    RecordingDecisionBackend,
)
from surfaces import (
    EXPRESS_TEMPLATES,
    GATED_TEMPLATES,
    PLAYGROUND_MACROS,
    PROSE_TEMPLATES,
    RPC_PREDICATE_CATALOG_ID,
    RPC_PREDICATE_SPECS,
    build_status_card_messages,
)


_GEMINI_DECISIONS_URL = "https://generativelanguage.googleapis.com/v1beta/decisions"
_TYPESAFE_SYSTEMONE_URL = "https://api.typesafe.ai/v1/systemone"
_VERCEL_SYSTEMONE_URL = "https://ai-gateway.vercel.sh/typesafe/v1/systemone"


def _env_matches_backend(*names: str) -> bool:
    """Returns whether `A2UI_DECISION_BACKEND` matches one of `names`."""
    current = (os.environ.get("A2UI_DECISION_BACKEND") or "").strip().lower()
    return current in names


def _build_gemini_backend() -> DecisionModel:
    """Builds the Gemini Decisions backend without leaking other backend env vars."""
    use_generic = _env_matches_backend("gemini")
    generic_auth = (
        os.environ.get("A2UI_DECISION_AUTH") or os.environ.get("A2UI_DECISION_TOKEN")
        if use_generic
        else None
    )
    key = (
        os.environ.get("GEMINI_API_KEY")
        or os.environ.get("GOOGLE_API_KEY")
        or generic_auth
    )
    url = os.environ.get("GEMINI_DECISION_URL") or (
        os.environ.get("A2UI_DECISION_URL") if use_generic else None
    )
    if not key and not url:
        raise ValueError("GEMINI_API_KEY is not set in the environment or ~/.env.")
    model = (
        os.environ.get("GEMINI_DECISION_MODEL")
        or (os.environ.get("A2UI_DECISION_MODEL") if use_generic else None)
        or DEFAULT_GEMINI_DECISION_MODEL
    )
    return create_playground_model(
        "gemini",
        endpoint_url=url or _GEMINI_DECISIONS_URL,
        model=model,
        auth=generic_auth,
    )


def _build_jev_backend() -> DecisionModel:
    """Builds the Jev / SystemOne backend without inheriting Gemini env vars."""
    use_generic = _env_matches_backend("jev", "systemone")
    generic_auth = (
        os.environ.get("A2UI_DECISION_AUTH") or os.environ.get("A2UI_DECISION_TOKEN")
        if use_generic
        else None
    )
    key = (
        os.environ.get("JEV_API_KEY")
        or os.environ.get("TYPESAFE_API_KEY")
        or generic_auth
    )
    url = os.environ.get("JEV_URL") or (
        os.environ.get("A2UI_DECISION_URL") if use_generic else None
    )
    if not key and not url:
        raise ValueError("JEV_API_KEY is not set in the environment or ~/.env.")
    token = key.strip() if isinstance(key, str) else ""
    default_url = (
        _VERCEL_SYSTEMONE_URL if token.startswith("vcp_") else _TYPESAFE_SYSTEMONE_URL
    )
    default_model = "jev" if token.startswith("vcp_") else DEFAULT_TYPESAFE_MODEL
    model = (
        os.environ.get("JEV_MODEL")
        or (os.environ.get("A2UI_DECISION_MODEL") if use_generic else None)
        or default_model
    )
    return create_playground_model(
        "systemone",
        endpoint_url=url or default_url,
        model=model,
        auth=generic_auth,
    )


def _build_step0_backend() -> DecisionModel:
    """Builds the Step-Zero logprob backend using its own URL/model env vars."""
    use_generic = _env_matches_backend("step0")
    url = os.environ.get("STEP0_URL") or (
        os.environ.get("A2UI_DECISION_URL") if use_generic else None
    )
    if not url:
        raise ValueError(
            "Backend 'step0' requires STEP0_URL or A2UI_DECISION_URL (for example,"
            " http://localhost:8000/v1/completions)."
        )
    model = os.environ.get("STEP0_MODEL") or (
        os.environ.get("A2UI_DECISION_MODEL") if use_generic else None
    )
    auth = os.environ.get("STEP0_API_KEY") or (
        os.environ.get("A2UI_DECISION_AUTH") if use_generic else None
    )
    return create_playground_model(
        "step0",
        endpoint_url=url,
        model=model,
        auth=auth,
    )


def _create_playground_backend(kind: str) -> DecisionModel:
    """Creates a backend for `kind` without cross-backend env var leakage."""
    normalized = kind.strip().lower()
    if normalized == "mock":
        return PlaygroundMockBackend()
    if normalized == "gemini":
        return _build_gemini_backend()
    if normalized in ("jev", "systemone"):
        return _build_jev_backend()
    if normalized == "step0":
        return _build_step0_backend()
    raise ValueError(
        f"Unknown decision backend '{kind}'. Choose mock, gemini, jev, or step0."
    )


def _decompile_express(catalogs: Sequence[CatalogApi], messages: Sequence[Any]) -> str:
    """Best-effort Express decompilation for the inspector's Stage 4 toggle."""
    try:
        return ExpressDecompiler(list(catalogs)).decompile(list(messages))
    except Exception:
        return ""


def _classify_rpc_reply(
    dumped: Mapping[str, Any],
) -> tuple[bool, str | None]:
    """Returns `(passed, fallback_reason)` for one dumped RPC reply."""
    body = dumped.get("agentFunctionResponse")
    if not isinstance(body, Mapping):
        return True, None
    if "error" in body:
        err = body["error"]
        code = err.get("code") if isinstance(err, Mapping) else None
        return False, str(code) if code else "rpc_error"
    if body.get("value") is False:
        return False, "predicate_false"
    return True, None


class PlaygroundRenderers:
    """Owns the active `DecisionModel`, rate limiter, and per-mode runners."""

    def __init__(
        self,
        *,
        backend: DecisionModel | None = None,
        backend_kind: str = "mock",
        llm: LlmCaller | None = None,
        rate_limiter: SessionRateLimiter | None = None,
    ) -> None:
        self._catalog = BasicCatalog("v1.0")
        self._backend: DecisionModel = (
            backend if backend is not None else _create_playground_backend(backend_kind)
        )
        self._session_backends: dict[str, DecisionModel] = {}
        self._retired_backends: list[DecisionModel] = []
        self._prose_genai_client: Any = None
        self._prose_genai_key: tuple[bool, str | None] | None = None
        self._retired_prose_clients: list[Any] = []
        self._llm = llm
        self._rate_limiter = (
            rate_limiter
            if rate_limiter is not None
            else SessionRateLimiter(max_calls=20, window_seconds=60.0)
        )
        self._plan_cache = PlanCache()
        self._synth_states: OrderedDict[str, RendererState] = OrderedDict()

    def _synth_state_for(self, session_id: str | None) -> RendererState:
        """Returns or initializes a bounded per-session `RendererState`."""
        key = session_id or "__default__"
        state = self._synth_states.get(key)
        if state is not None:
            self._synth_states.move_to_end(key)
            return state
        while len(self._synth_states) >= 128:
            _, evicted = self._synth_states.popitem(last=False)
            self._plan_cache.invalidate(evicted, "main")
        state = RendererState([self._catalog])
        self._synth_states[key] = state
        return state

    def invalidate_synthesizer_state(self, session_id: str | None) -> None:
        """Clears cached synthesizer surface state when another mode overwrites `main`."""
        key = session_id or "__default__"
        evicted = self._synth_states.pop(key, None)
        if evicted is not None:
            self._plan_cache.invalidate(evicted, "main")

    def _backend_for(self, session_id: str | None = None) -> DecisionModel:
        """Returns the active `DecisionModel` for `session_id`, or the default."""
        if session_id is not None:
            session_backend = self._session_backends.get(session_id)
            if session_backend is not None:
                return session_backend
        return self._backend

    def backend_info(
        self, session_id: str | None = None
    ) -> tuple[str, str, str | None]:
        """Returns `(backend_kind, model_id, endpoint_url)` for `session_id`."""
        backend = self._backend_for(session_id)
        return (
            str(getattr(backend, "backend_kind", "custom")),
            str(getattr(backend, "model_id", "custom")),
            getattr(backend, "endpoint_url", None),
        )

    @property
    def backend_kind(self) -> str:
        return str(getattr(self._backend, "backend_kind", "custom"))

    @property
    def model_id(self) -> str:
        return str(getattr(self._backend, "model_id", "custom"))

    @property
    def endpoint_url(self) -> str | None:
        return getattr(self._backend, "endpoint_url", None)

    def _is_backend_referenced(self, candidate: DecisionModel) -> bool:
        return candidate is self._backend or any(
            active is candidate for active in self._session_backends.values()
        )

    def release_session(self, session_id: str) -> None:
        """Detaches any session-scoped backend and synthesizer state on eviction."""
        self.invalidate_synthesizer_state(session_id)
        old_backend = self._session_backends.pop(session_id, None)
        if old_backend is not None and not self._is_backend_referenced(old_backend):
            self._retired_backends.append(old_backend)

    async def _close_backend(self, backend: DecisionModel) -> None:
        close_fn = getattr(backend, "aclose", None)
        if callable(close_fn):
            await close_fn()

    async def _close_one_prose_client(self, client: Any) -> None:
        if client is None:
            return
        aio = getattr(client, "aio", None)
        aio_close = getattr(aio, "aclose", None) if aio is not None else None
        if callable(aio_close):
            await aio_close()
            return
        close_fn = getattr(client, "close", None)
        if callable(close_fn):
            close_fn()

    async def _close_prose_client(self) -> None:
        client = self._prose_genai_client
        self._prose_genai_client = None
        self._prose_genai_key = None
        await self._close_one_prose_client(client)

    async def drain_retired_backends(self) -> None:
        """Asynchronously closes retired session backends and rotated prose clients."""
        retired_backends = list(self._retired_backends)
        self._retired_backends.clear()
        seen: set[int] = set()
        for backend in retired_backends:
            if id(backend) in seen or self._is_backend_referenced(backend):
                continue
            seen.add(id(backend))
            await self._close_backend(backend)
        retired_prose = list(self._retired_prose_clients)
        self._retired_prose_clients.clear()
        for prose_client in retired_prose:
            await self._close_one_prose_client(prose_client)

    async def set_backend(self, kind: str, *, session_id: str | None = None) -> None:
        """Switches to `kind`, keeping the prior backend intact if creation fails.

        When `session_id` is provided, only that session's backend is updated so
        other concurrent sessions remain unaffected.
        """
        new_backend = _create_playground_backend(kind)
        new_kind = str(getattr(new_backend, "backend_kind", ""))
        if session_id is None:
            old_backend: DecisionModel | None = self._backend
            old_kind = str(getattr(old_backend, "backend_kind", ""))
            self._backend = new_backend
            if old_kind != new_kind:
                for state in list(self._synth_states.values()):
                    self._plan_cache.invalidate(state, "main")
                self._synth_states.clear()
        else:
            old_backend = self._session_backends.get(session_id) or self._backend
            old_kind = str(getattr(old_backend, "backend_kind", ""))
            self._session_backends[session_id] = new_backend
            if old_kind != new_kind:
                self.invalidate_synthesizer_state(session_id)
        if old_backend is not None and not self._is_backend_referenced(old_backend):
            await self._close_backend(old_backend)
        await self.drain_retired_backends()

    async def aclose(self) -> None:
        seen: set[int] = set()
        candidates = [
            self._backend,
            *self._session_backends.values(),
            *self._retired_backends,
        ]
        self._session_backends.clear()
        self._retired_backends.clear()
        for backend in candidates:
            if id(backend) in seen:
                continue
            seen.add(id(backend))
            await self._close_backend(backend)
        await self.drain_retired_backends()
        await self._close_prose_client()

    def _recorder(self, session_id: str | None = None) -> RecordingDecisionBackend:
        return RecordingDecisionBackend(self._backend_for(session_id))

    async def run_synthesizer(
        self,
        *,
        intent: str,
        payload: Any,
        actions: Sequence[ActionSpec] = (),
        surface_id: str = "main",
        session_id: str | None = None,
        mutable_paths: Sequence[str] = (),
        labels: Mapping[str, str] | None = None,
        layout: Sequence[str] | None = None,
        title: str | None = None,
        summary: str | None = None,
    ) -> tuple[RenderOutcome, list[RecordedBatchCall]]:
        """Executes `DecisionSynthesizer` with persistent `PlanCache` and 0 LLM calls."""
        start = time.perf_counter()
        rec = self._recorder(session_id)
        state = self._synth_state_for(session_id)
        safe_payload = redact_payload(payload)
        synthesizer = DecisionSynthesizer(
            [self._catalog],
            rec,
            plan_cache=self._plan_cache,
        )
        shape_sig: str | None = None
        inspect_data: Mapping[str, Any] | None = None
        if isinstance(safe_payload, Mapping):
            inspect_data = safe_payload
        elif isinstance(safe_payload, Sequence) and not isinstance(
            safe_payload, (str, bytes)
        ):
            inspect_data = {"items": list(safe_payload)}
        if inspect_data is not None:
            try:
                pointers = synthesizer.inspect_pointers(
                    inspect_data,
                    mutable_paths=mutable_paths,
                    labels=labels,
                )
                shape_sig = synthesizer.make_cache_key(
                    surface_id,
                    intent,
                    pointers,
                    actions=actions,
                    mutable_paths=mutable_paths,
                    labels=labels,
                    layout=layout,
                    title=title,
                    summary=summary,
                ).shape_signature
            except Exception:
                shape_sig = None

        try:
            output = await synthesizer.synthesize(
                intent,
                safe_payload,
                surface_id=surface_id,
                actions=actions,
                mutable_paths=mutable_paths,
                labels=labels,
                layout=layout,
                title=title,
                summary=summary,
                state=state,
            )
        except DecisionModelError as exc:
            self.invalidate_synthesizer_state(session_id)
            elapsed = (time.perf_counter() - start) * 1000.0
            msg = f"Decision backend error: {sanitize_error_text(str(exc))}"
            return (
                RenderOutcome(
                    mode=RenderMode.SYNTHESIZER,
                    surface_id=surface_id,
                    messages=tuple(build_status_card_messages(surface_id, msg)),
                    ok=False,
                    error=msg,
                    stage="abstain_fallback",
                    fallback_reason="backend_error",
                    total_latency_ms=elapsed,
                    shape_signature=shape_sig,
                ),
                rec.calls,
            )

        if output.messages:
            state.commit(output.messages)
        committed_components: tuple[Mapping[str, Any], ...] = ()
        if output.cache_hit:
            surface = state.get_surface(surface_id)
            if surface is not None:
                committed_components = tuple(
                    {"id": comp.id, "component": comp.type}
                    for comp in surface.components_model.get_all().values()
                )
        elapsed = (time.perf_counter() - start) * 1000.0
        dicts = tuple(to_message_dicts(output.messages))
        fit_score = (
            output.layout_plan.fit_score if output.layout_plan is not None else None
        )
        return (
            RenderOutcome(
                mode=RenderMode.SYNTHESIZER,
                surface_id=surface_id,
                messages=dicts,
                stage=output.stage.value,
                confidence=output.confidence,
                fit_score=fit_score,
                selected_template_id=output.selected_template_id,
                fallback_source=(
                    output.fallback_source.value
                    if output.fallback_source is not None
                    else None
                ),
                fallback_reason=output.fallback_reason,
                operation=output.operation.value,
                total_latency_ms=elapsed,
                decompiled_express=_decompile_express([self._catalog], output.messages),
                layout_plan=output.layout_plan,
                cache_hit=output.cache_hit,
                shape_signature=shape_sig,
                decision_trace=output.trace,
                surface_components=committed_components,
            ),
            rec.calls,
        )

    async def run_cascade(
        self,
        prompt: str,
        *,
        surface_id: str,
        budget_ms: float | None = None,
        session_id: str | None = None,
        data_payload: Mapping[str, Any] | None = None,
    ) -> tuple[RenderOutcome, list[RecordedBatchCall]]:
        """Executes Track 2A (`DecisionCascadeRouter`) plus downstream synthesis."""
        start = time.perf_counter()
        rec = self._recorder(session_id)
        router = DecisionCascadeRouter(rec, templates=EXPRESS_TEMPLATES)
        try:
            decision = await router.route(
                prompt, [self._catalog], latency_budget_ms=budget_ms
            )
        except DecisionModelError as exc:
            elapsed = (time.perf_counter() - start) * 1000.0
            msg = f"Decision backend error: {exc}"
            return (
                RenderOutcome(
                    mode=RenderMode.CASCADE,
                    surface_id=surface_id,
                    messages=tuple(build_status_card_messages(surface_id, msg)),
                    ok=False,
                    error=msg,
                    stage="abstain_fallback",
                    fallback_reason="backend_error",
                    total_latency_ms=elapsed,
                ),
                rec.calls,
            )

        if decision.tier is CascadeTier.TEXT_ONLY:
            try:
                reply_text = await self._text_only_reply(prompt, session_id=session_id)
            except Exception as exc:
                elapsed = (time.perf_counter() - start) * 1000.0
                err = f"text_only LLM error: {exc}"
                return (
                    RenderOutcome(
                        mode=RenderMode.CASCADE,
                        surface_id=surface_id,
                        messages=tuple(build_status_card_messages(surface_id, err)),
                        ok=False,
                        error=err,
                        stage="abstain_fallback",
                        fallback_source="text_only",
                        fallback_reason="llm_error",
                        total_latency_ms=elapsed,
                    ),
                    rec.calls,
                )
            elapsed = (time.perf_counter() - start) * 1000.0
            return (
                RenderOutcome(
                    mode=RenderMode.CASCADE,
                    surface_id=surface_id,
                    messages=tuple(
                        build_status_card_messages(
                            surface_id,
                            "**Text-only route**"
                            f" (`needs_ui={decision.needs_ui_probability:.2f}`)\n\n{reply_text}",
                        )
                    ),
                    text=reply_text,
                    stage="abstain_fallback",
                    confidence=decision.tier_confidence,
                    fallback_source="text_only",
                    fallback_reason=decision.reason,
                    total_latency_ms=elapsed,
                ),
                rec.calls,
            )

        if decision.tier is CascadeTier.TEMPLATE and decision.template is not None:
            compiler = ExpressCompiler([self._catalog])
            compiled = list(
                compiler.compile(decision.template.dsl, surface_id=surface_id)
            )
            msg_dicts = list(to_message_dicts(compiled))
            if data_payload is not None:
                safe_data = redact_payload(data_payload)
                msg_dicts.append({
                    "version": "1.0",
                    "updateDataModel": {
                        "surfaceId": surface_id,
                        "path": "/",
                        "value": safe_data,
                    },
                })
            dicts = tuple(msg_dicts)
            elapsed = (time.perf_counter() - start) * 1000.0
            return (
                RenderOutcome(
                    mode=RenderMode.CASCADE,
                    surface_id=surface_id,
                    messages=dicts,
                    stage="template_select",
                    confidence=decision.template_confidence or decision.tier_confidence,
                    selected_template_id=decision.template_id,
                    total_latency_ms=elapsed,
                    decompiled_express=decision.template.dsl,
                ),
                rec.calls,
            )

        catalogs = list(decision.catalogs) or [self._catalog]
        kept_names = sorted(catalogs[0].components)
        outcome = await self._run_format_llm(
            prompt,
            mode=RenderMode.CASCADE,
            catalogs=catalogs,
            surface_id=surface_id,
            session_id=session_id,
            stage="archetype",
            confidence=decision.tier_confidence,
            extra_summary=(
                f"tier={decision.tier.value}, kept={len(kept_names)} components"
            ),
            start=start,
        )
        return outcome, rec.calls

    async def run_binder_direct(
        self,
        *,
        intent: str,
        tool_name: str,
        tool_output: Any,
        actions: Sequence[ActionSpec] = (),
        surface_id: str = "main",
        session_id: str | None = None,
    ) -> tuple[RenderOutcome, list[RecordedBatchCall]]:
        """Executes Track 2B (`ToolPointerBinder`) with 0 LLM calls."""
        start = time.perf_counter()
        rec = self._recorder(session_id)
        binder = ToolPointerBinder(
            rec,
            transport_catalogs=[self._catalog],
            surface_templates=[
                ExpressSurfaceTemplate(
                    spec,
                    catalogs=[self._catalog],
                    macros=PLAYGROUND_MACROS,
                )
                for spec in EXPRESS_TEMPLATES
            ],
            macros=PLAYGROUND_MACROS,
        )
        try:
            result = await binder.bind_tool_output(
                intent,
                tool_name,
                tool_output,
                actions=actions,
                surface_id=surface_id,
            )
        except DecisionModelError as exc:
            elapsed = (time.perf_counter() - start) * 1000.0
            msg = f"Decision backend error: {exc}"
            return (
                RenderOutcome(
                    mode=RenderMode.BINDER,
                    surface_id=surface_id,
                    messages=tuple(build_status_card_messages(surface_id, msg)),
                    ok=False,
                    error=msg,
                    stage="abstain_fallback",
                    fallback_reason="backend_error",
                    total_latency_ms=elapsed,
                ),
                rec.calls,
            )

        elapsed = (time.perf_counter() - start) * 1000.0
        if result.abstained or not result.messages:
            summary = f"Tool `{tool_name}` abstained from UI binding: {result.reason}"
            return (
                RenderOutcome(
                    mode=RenderMode.BINDER,
                    surface_id=surface_id,
                    messages=tuple(build_status_card_messages(surface_id, summary)),
                    text=summary,
                    stage="abstain_fallback",
                    confidence=result.confidence,
                    fallback_source="abstain",
                    fallback_reason=result.reason,
                    total_latency_ms=elapsed,
                ),
                rec.calls,
            )

        dicts = tuple(to_message_dicts(result.messages))
        return (
            RenderOutcome(
                mode=RenderMode.BINDER,
                surface_id=surface_id,
                messages=dicts,
                stage="template_select",
                confidence=result.confidence,
                selected_template_id=result.target_id,
                total_latency_ms=elapsed,
                decompiled_express=_decompile_express([self._catalog], result.messages),
            ),
            rec.calls,
        )

    async def run_gated(
        self,
        *,
        template_id: str | None,
        intent: str,
        payload: Any,
        surface_id: str = "main",
        session_id: str | None = None,
    ) -> tuple[RenderOutcome, list[RecordedBatchCall]]:
        """Executes Idea 2 (`GatedTemplateEvaluator`) with 0 LLM calls."""
        start = time.perf_counter()
        rec = self._recorder(session_id)
        evaluator = GatedTemplateEvaluator(
            rec,
            transport_catalogs=[self._catalog],
            templates=GATED_TEMPLATES,
        )
        try:
            if template_id is not None:
                result = await evaluator.evaluate(
                    template_id,
                    intent,
                    payload,
                    surface_id=surface_id,
                )
            else:
                result = await evaluator.select_and_evaluate(
                    intent,
                    payload,
                    surface_id=surface_id,
                )
        except DecisionModelError as exc:
            elapsed = (time.perf_counter() - start) * 1000.0
            msg = f"Decision backend error: {exc}"
            return (
                RenderOutcome(
                    mode=RenderMode.GATED,
                    surface_id=surface_id,
                    messages=tuple(build_status_card_messages(surface_id, msg)),
                    ok=False,
                    error=msg,
                    stage="abstain_fallback",
                    fallback_reason="backend_error",
                    total_latency_ms=elapsed,
                ),
                rec.calls,
            )

        elapsed = (time.perf_counter() - start) * 1000.0
        if result.abstained or not result.messages:
            summary = f"Gated template abstained: {result.reason}"
            return (
                RenderOutcome(
                    mode=RenderMode.GATED,
                    surface_id=surface_id,
                    messages=tuple(build_status_card_messages(surface_id, summary)),
                    text=summary,
                    stage="abstain_fallback",
                    fallback_source="abstain",
                    fallback_reason=result.reason,
                    total_latency_ms=elapsed,
                ),
                rec.calls,
            )

        dicts = tuple(to_message_dicts(result.messages))
        avg_conf = (
            sum(d.probability for d in result.decisions) / len(result.decisions)
            if result.decisions
            else 1.0
        )
        return (
            RenderOutcome(
                mode=RenderMode.GATED,
                surface_id=surface_id,
                messages=dicts,
                stage="template_select",
                confidence=avg_conf,
                selected_template_id=result.template_id,
                total_latency_ms=elapsed,
                decompiled_express=_decompile_express([self._catalog], result.messages),
            ),
            rec.calls,
        )

    def _get_prose_genai_client(
        self, *, use_vertexai: bool, api_key: str | None
    ) -> Any:
        """Lazily caches a `genai.Client` matching the current credential mode."""
        key = (use_vertexai, None if use_vertexai else api_key)
        if self._prose_genai_client is not None and self._prose_genai_key == key:
            return self._prose_genai_client

        from google import genai

        old_client = self._prose_genai_client
        if old_client is not None:
            self._retired_prose_clients.append(old_client)

        client = (
            genai.Client(vertexai=True)
            if use_vertexai
            else genai.Client(api_key=api_key)
        )
        self._prose_genai_client = client
        self._prose_genai_key = key
        return client

    def _build_prose_extractor(
        self,
        mock_values: Mapping[str, Any] | None = None,
        *,
        backend_kind: str | None = None,
    ) -> tuple[FieldExtractor, bool]:
        """Builds a live Gemini Flash-Lite extractor or offline mock extractor."""
        active_kind = backend_kind if backend_kind is not None else self.backend_kind
        use_vertexai = os.environ.get("GOOGLE_GENAI_USE_VERTEXAI") == "TRUE"
        api_key = os.environ.get("GEMINI_API_KEY") or os.environ.get("GOOGLE_API_KEY")
        if active_kind == "mock" or (not use_vertexai and not api_key):
            return DeterministicMockExtractor(mock_values or {}), False

        from google.genai import types as genai_types

        client = self._get_prose_genai_client(
            use_vertexai=use_vertexai, api_key=api_key
        )
        model_name = os.environ.get("PROSE_EXTRACTOR_MODEL", "gemini-2.5-flash-lite")

        async def _call_flash(
            prompt: str, schema: dict[str, Any], timeout: float | None
        ) -> Mapping[str, Any]:
            coro = client.aio.models.generate_content(
                model=model_name,
                contents=prompt,
                config=genai_types.GenerateContentConfig(
                    response_mime_type="application/json",
                    response_schema=schema,
                    temperature=0.0,
                    thinking_config=genai_types.ThinkingConfig(thinking_budget=0),
                ),
            )
            resp = (
                await asyncio.wait_for(coro, timeout=timeout)
                if timeout is not None
                else await coro
            )
            return dict(json.loads(resp.text or "{}"))

        return StructuredOutputExtractor(_call_flash, model_id=model_name), True

    async def run_prose(
        self,
        *,
        prose: str,
        mock_values: Mapping[str, Any] | None = None,
        surface_id: str = "main",
        session_id: str | None = None,
    ) -> tuple[RenderOutcome, list[RecordedBatchCall]]:
        """Executes Idea 6 (`ProseSurfaceUpgrader`) over plain prose input."""
        start = time.perf_counter()
        rec = self._recorder(session_id)
        extractor, require_grounded = self._build_prose_extractor(
            mock_values, backend_kind=rec.backend_kind
        )
        upgrader = ProseSurfaceUpgrader(
            rec,
            extractor,
            transport_catalogs=[self._catalog],
            templates=PROSE_TEMPLATES,
            extraction_thresholds=ExtractionThresholds(
                require_grounded_span=require_grounded
            ),
        )
        try:
            result = await upgrader.upgrade(prose, surface_id=surface_id)
        except (DecisionModelError, FieldExtractionError) as exc:
            elapsed = (time.perf_counter() - start) * 1000.0
            msg = f"Prose upgrade error: {exc}"
            return (
                RenderOutcome(
                    mode=RenderMode.PROSE,
                    surface_id=surface_id,
                    messages=tuple(build_status_card_messages(surface_id, msg)),
                    ok=False,
                    error=msg,
                    stage="abstain_fallback",
                    fallback_reason="backend_error",
                    total_latency_ms=elapsed,
                ),
                rec.calls,
            )

        elapsed = (time.perf_counter() - start) * 1000.0
        if result.abstained or not result.messages:
            summary = (
                f"**Prose-only (abstained)**: {result.reason}\n\n> {prose.strip()}"
            )
            if not require_grounded and mock_values is None:
                summary += (
                    "\n\nFree-text prose extraction requires a non-mock backend with"
                    " `GEMINI_API_KEY`, `GOOGLE_API_KEY`, or"
                    " `GOOGLE_GENAI_USE_VERTEXAI=TRUE`. Use `/prose <preset>` for"
                    " offline demos."
                )
            return (
                RenderOutcome(
                    mode=RenderMode.PROSE,
                    surface_id=surface_id,
                    messages=tuple(build_status_card_messages(surface_id, summary)),
                    text=prose,
                    stage="abstain_fallback",
                    confidence=result.gate_probability,
                    fallback_source="abstain",
                    fallback_reason=result.reason,
                    total_latency_ms=elapsed,
                ),
                rec.calls,
            )

        dicts = tuple(to_message_dicts(result.messages))
        return (
            RenderOutcome(
                mode=RenderMode.PROSE,
                surface_id=surface_id,
                messages=dicts,
                text=prose,
                stage="template_select",
                confidence=result.template_confidence,
                selected_template_id=result.template_id,
                total_latency_ms=elapsed,
                decompiled_express=_decompile_express([self._catalog], result.messages),
            ),
            rec.calls,
        )

    async def run_rpc_call(
        self,
        rpc_messages: Sequence[Mapping[str, Any]],
        *,
        session_id: str,
    ) -> tuple[RenderOutcome, list[RecordedBatchCall]]:
        """Executes Track 2C (`a2ui.experimental.decision.rpc`) for `callAgentFunction`."""
        start = time.perf_counter()
        rec = self._recorder(session_id)
        fns = build_predicate_agent_functions(
            rec,
            RPC_PREDICATE_SPECS,
            session_id=session_id,
            rate_limiter=self._rate_limiter,
        )
        catalog = Catalog(RPC_PREDICATE_CATALOG_ID, "1.0").copy_with(
            agent_functions=fns
        )
        processor = RendererToAgentMessageProcessor([catalog])
        responses: list[dict[str, Any]] = []
        passed = True
        fallback_reason: str | None = None
        last_error: str | None = None
        for msg in rpc_messages:
            try:
                result = await processor.process_message(dict(msg))
            except A2uiValidationError as exc:
                passed = False
                fallback_reason = "validation_error"
                last_error = f"Malformed RPC call: {exc}"
                call = msg.get("callAgentFunction")
                call_id = (
                    call.get("functionCallId") if isinstance(call, Mapping) else None
                )
                if isinstance(call_id, str) and call_id:
                    responses.append({
                        "version": "1.0",
                        "agentFunctionResponse": {
                            "functionCallId": call_id,
                            "error": {
                                "code": "INVALID_ARGUMENTS",
                                "message": str(exc),
                            },
                        },
                    })
                continue
            for reply in result.replies:
                dumped = reply.model_dump(by_alias=True, exclude_unset=True)
                responses.append(dumped)
                reply_ok, reason = _classify_rpc_reply(dumped)
                if not reply_ok:
                    passed = False
                    fallback_reason = reason
        elapsed = (time.perf_counter() - start) * 1000.0
        return (
            RenderOutcome(
                mode=RenderMode.RPC,
                surface_id="main",
                messages=tuple(responses),
                ok=True if responses or passed else False,
                error=None if responses or passed else last_error,
                stage="archetype" if passed else "abstain_fallback",
                confidence=1.0 if passed else 0.0,
                fallback_reason=fallback_reason,
                operation="agent_function_response",
                total_latency_ms=elapsed,
            ),
            rec.calls,
        )

    async def run_baseline(
        self,
        prompt: str,
        *,
        mode: RenderMode,
        surface_id: str,
        session_id: str | None = None,
    ) -> tuple[RenderOutcome, list[RecordedBatchCall]]:
        """Runs a single-call Express or Direct JSON baseline render."""
        start = time.perf_counter()
        outcome = await self._run_format_llm(
            prompt,
            mode=mode,
            catalogs=[self._catalog],
            surface_id=surface_id,
            session_id=session_id,
            stage="archetype",
            confidence=1.0,
            extra_summary="",
            start=start,
        )
        return outcome, []

    async def _text_only_reply(self, prompt: str, *, session_id: str | None) -> str:
        if self._llm is None:
            return f"(Offline mock text-only reply for: {prompt})"
        turn = await self._llm(
            instruction_key="text_only",
            instruction="Answer concisely in plain text without generating UI.",
            user_text=prompt,
            session_id=session_id,
        )
        return turn.text.strip() or "(empty reply)"

    async def _run_format_llm(
        self,
        prompt: str,
        *,
        mode: RenderMode,
        catalogs: Sequence[CatalogApi],
        surface_id: str,
        session_id: str | None,
        stage: str,
        confidence: float,
        extra_summary: str,
        start: float,
    ) -> RenderOutcome:
        user_text = f"Render surface '{surface_id}' for: {prompt}"
        if self._llm is None:
            elapsed = (time.perf_counter() - start) * 1000.0
            note = (
                f"Mode `{mode.value}` selected `{extra_summary or 'LLM synthesis'}`."
                " Set `GEMINI_API_KEY` to enable live LLM generation, or use"
                " `/tool <name>` / `/form <name>` for 0-LLM turns."
            )
            return RenderOutcome(
                mode=mode,
                surface_id=surface_id,
                messages=tuple(build_status_card_messages(surface_id, note)),
                text=note,
                stage=stage,
                confidence=confidence,
                total_latency_ms=elapsed,
                llm_prompt_preview=user_text[:600],
                llm_raw_reply=note,
            )

        fmt: Any = (
            DirectJsonFormat(list(catalogs))
            if mode is RenderMode.DIRECT
            else ExpressFormat(list(catalogs), surface_id=surface_id)
        )
        instruction = fmt.prompt_generator.generate()
        prompt_preview = f"{user_text}\n\n{instruction[:600]}".strip()
        instruction_digest = hashlib.sha256(instruction.encode("utf-8")).hexdigest()[
            :12
        ]
        try:
            turn = await self._llm(
                instruction_key=(
                    f"{mode.value}:{len(catalogs[0].components)}:{instruction_digest}"
                ),
                instruction=instruction,
                user_text=user_text,
                session_id=session_id,
            )
        except Exception as exc:
            elapsed = (time.perf_counter() - start) * 1000.0
            err = f"{mode.value} LLM error: {exc}"
            return RenderOutcome(
                mode=mode,
                surface_id=surface_id,
                messages=tuple(build_status_card_messages(surface_id, err)),
                ok=False,
                error=err,
                stage="abstain_fallback",
                fallback_reason="llm_error",
                total_latency_ms=elapsed,
                llm_prompt_preview=prompt_preview,
                llm_raw_reply=None,
            )
        elapsed = (time.perf_counter() - start) * 1000.0
        raw_reply_preview = turn.text[:2000] if turn.text else None
        try:
            parts = fmt.create_parser().parse_response(turn.text)
            parsed = [
                msg for part in parts if isinstance(part, A2uiPart) for msg in part.a2ui
            ]
            if not parsed:
                raise ValueError("LLM response contained no A2UI messages.")
            dicts = tuple(to_message_dicts(parsed))
            if mode is RenderMode.DIRECT:
                for msg_dict in dicts:
                    for op in (
                        "createSurface",
                        "updateComponents",
                        "updateDataModel",
                        "deleteSurface",
                    ):
                        body = msg_dict.get(op)
                        if isinstance(body, Mapping):
                            msg_sid = body.get("surfaceId")
                            if msg_sid is not None and msg_sid != surface_id:
                                raise ValueError(
                                    f"Direct response targeted surfaceId {msg_sid!r},"
                                    f" expected {surface_id!r}."
                                )
        except Exception as exc:
            err = f"{mode.value} parse error: {exc}"
            return RenderOutcome(
                mode=mode,
                surface_id=surface_id,
                messages=tuple(build_status_card_messages(surface_id, err)),
                ok=False,
                error=err,
                stage="abstain_fallback",
                fallback_reason="parse_error",
                llm_calls=1,
                prompt_tokens=turn.prompt_tokens,
                output_tokens=turn.output_tokens,
                total_latency_ms=elapsed,
                llm_prompt_preview=prompt_preview,
                llm_raw_reply=raw_reply_preview,
            )
        return RenderOutcome(
            mode=mode,
            surface_id=surface_id,
            messages=dicts,
            stage=stage,
            confidence=confidence,
            llm_calls=1,
            prompt_tokens=turn.prompt_tokens,
            output_tokens=turn.output_tokens,
            total_latency_ms=elapsed,
            decompiled_express=_decompile_express(catalogs, parsed),
            llm_prompt_preview=prompt_preview,
            llm_raw_reply=raw_reply_preview,
        )

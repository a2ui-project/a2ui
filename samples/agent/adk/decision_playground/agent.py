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

"""Session-aware orchestrator for the A2UI decision playground."""

from __future__ import annotations

from collections import OrderedDict
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, replace
import json
from typing import Any

from a2ui.experimental.decision import redact_payload
from commands import (
    VALID_BACKENDS,
    ParsedCommand,
    format_help,
    parse_budget_ms,
    parse_command,
    parse_render_mode,
)
from modes import COMPARE_MODES, PlaygroundSettings, RenderMode, RenderOutcome
from renderers import PlaygroundRenderers
from surfaces import (
    GATED_PRESET_ALIASES,
    GATED_PRESET_BY_ALIAS,
    PROSE_PRESET_ALIASES,
    PROSE_PRESET_BY_ALIAS,
    RPC_FORM_ALIASES,
    RPC_FORM_BY_ALIAS,
    build_rpc_form_messages,
    build_status_card_messages,
)
from tools import TOOL_ALIASES, TOOL_BY_ALIAS
from trace_adapter import build_candidate_trace, build_turn_trace

_MAX_SESSIONS = 128


@dataclass(frozen=True)
class AgentTurnResult:
    """Wire messages and optional inspector trace produced by one turn."""

    messages: list[dict[str, Any]]
    trace: dict[str, Any] | None = None


def _redact_trace_payload(payload: Any) -> Any:
    """Applies `redact_payload` to a mapping or sequence trace payload."""
    if isinstance(payload, Mapping):
        return redact_payload(payload)
    if isinstance(payload, Sequence) and not isinstance(
        payload, (str, bytes, bytearray)
    ):
        return redact_payload({"items": list(payload)})["items"]
    return payload


class PlaygroundAgent:
    """Routes slash commands, Wave 1 turns, and RPC calls per `context_id`."""

    def __init__(
        self,
        renderers: PlaygroundRenderers,
        *,
        initial_mode: RenderMode = RenderMode.CASCADE,
    ) -> None:
        self._renderers = renderers
        self._initial_mode = initial_mode
        self._sessions: OrderedDict[str, PlaygroundSettings] = OrderedDict()
        self._last_trace: dict[str, dict[str, Any]] = {}
        self._open_surfaces: dict[str, set[str]] = {}
        self._status_seq: dict[str, int] = {}

    def get_settings(self, context_id: str) -> PlaygroundSettings:
        """Returns or initializes `PlaygroundSettings` for `context_id`."""
        settings = self._sessions.get(context_id)
        if settings is not None:
            self._sessions.move_to_end(context_id)
            return settings
        while len(self._sessions) >= _MAX_SESSIONS:
            evicted, _ = self._sessions.popitem(last=False)
            self._last_trace.pop(evicted, None)
            self._open_surfaces.pop(evicted, None)
            self._status_seq.pop(evicted, None)
            self._renderers.release_session(evicted)
        backend_kind, _, _ = self._renderers.backend_info(context_id)
        settings = PlaygroundSettings(
            mode=self._initial_mode,
            backend_kind=backend_kind,
        )
        self._sessions[context_id] = settings
        return settings

    def _set_settings(self, context_id: str, settings: PlaygroundSettings) -> None:
        self._sessions[context_id] = settings
        self._sessions.move_to_end(context_id)

    def _prepare_outgoing_messages(
        self,
        context_id: str,
        messages: Sequence[Mapping[str, Any]],
    ) -> list[dict[str, Any]]:
        """Prepends `deleteSurface` before re-creating any already-open surface ID."""
        open_surfaces = self._open_surfaces.setdefault(context_id, set())
        prepared: list[dict[str, Any]] = []
        for raw_msg in messages:
            msg = dict(raw_msg)
            delete_body = msg.get("deleteSurface")
            if isinstance(delete_body, Mapping):
                sid = delete_body.get("surfaceId")
                if isinstance(sid, str):
                    open_surfaces.discard(sid)
            create_body = msg.get("createSurface")
            if isinstance(create_body, Mapping):
                sid = create_body.get("surfaceId")
                if isinstance(sid, str):
                    if sid in open_surfaces:
                        prepared.append({
                            "version": str(msg.get("version", "1.0")),
                            "deleteSurface": {"surfaceId": sid},
                        })
                    open_surfaces.add(sid)
            prepared.append(msg)
        return prepared

    def _finalize_result(
        self, context_id: str, result: AgentTurnResult
    ) -> AgentTurnResult:
        """Applies per-session surface lifecycle tracking to an `AgentTurnResult`."""
        return AgentTurnResult(
            messages=self._prepare_outgoing_messages(context_id, result.messages),
            trace=result.trace,
        )

    def handle_client_action(
        self,
        action: Any,
        *,
        context_id: str,
        include_trace: bool = False,
    ) -> AgentTurnResult:
        """Handles a surface button action on a `-status` card without wiping `main`."""
        updated = self.get_settings(context_id).next_turn()
        self._set_settings(context_id, updated)
        safe_action = (
            _redact_trace_payload(action) if isinstance(action, Mapping) else {}
        )
        action_name = (
            str(safe_action.get("name"))
            if isinstance(safe_action, Mapping) and safe_action.get("name")
            else "action"
        )
        markdown = f"**Action received**: `{action_name}`"
        if isinstance(safe_action, Mapping) and safe_action.get("context"):
            ctx_json = json.dumps(safe_action["context"], indent=2, default=str)
            markdown += f"\n\n```json\n{ctx_json}\n```"
        result = self._status_result(
            markdown,
            settings=updated,
            query=f"action:{action_name}",
            include_trace=include_trace,
            context_id=context_id,
            payload={"action": safe_action},
        )
        if result.trace is not None:
            self._last_trace[context_id] = result.trace
        return self._finalize_result(context_id, result)

    async def handle_rpc_messages(
        self,
        rpc_messages: Sequence[Mapping[str, Any]],
        *,
        context_id: str,
        include_trace: bool = False,
    ) -> AgentTurnResult:
        """Handles incoming `callAgentFunction` envelopes without calling an LLM."""
        settings = self.get_settings(context_id).next_turn()
        self._set_settings(context_id, settings)
        backend_kind, model_id, endpoint_url = self._renderers.backend_info(context_id)
        outcome, calls = await self._renderers.run_rpc_call(
            rpc_messages, session_id=context_id
        )
        candidate = build_candidate_trace(
            outcome,
            calls,
            backend_kind=backend_kind,
            model_id=model_id,
            endpoint_url=endpoint_url,
        )
        trace = build_turn_trace(
            turn=settings.turn,
            query="callAgentFunction",
            active_mode=settings.mode,
            compare=False,
            stage1_source="pasted_json",
            tool_name=None,
            payload=_redact_trace_payload(list(rpc_messages)),
            candidates=[candidate],
        )
        self._last_trace[context_id] = trace
        return self._finalize_result(
            context_id,
            AgentTurnResult(
                messages=list(outcome.messages),
                trace=trace if include_trace else None,
            ),
        )

    async def handle_text_turn(
        self,
        text: str,
        *,
        context_id: str,
        pasted_payload: Any = None,
        include_trace: bool = False,
    ) -> AgentTurnResult:
        """Handles one text prompt, slash command, or pasted JSON payload."""
        cmd = parse_command(text)
        if cmd is not None:
            result = await self._handle_command(
                cmd, context_id=context_id, include_trace=include_trace
            )
            await self._renderers.drain_retired_backends()
            return self._finalize_result(context_id, result)
        result = await self._handle_render_turn(
            text,
            context_id=context_id,
            pasted_payload=pasted_payload,
            include_trace=include_trace,
        )
        await self._renderers.drain_retired_backends()
        return self._finalize_result(context_id, result)

    async def _handle_command(
        self,
        cmd: ParsedCommand,
        *,
        context_id: str,
        include_trace: bool,
    ) -> AgentTurnResult:
        settings = self.get_settings(context_id)
        if cmd.kind == "mode":
            return await self._cmd_mode(cmd.arg, context_id, settings, include_trace)
        if cmd.kind == "backend":
            return await self._cmd_backend(cmd.arg, context_id, settings, include_trace)
        if cmd.kind == "budget":
            return self._cmd_budget(cmd.arg, context_id, settings, include_trace)
        if cmd.kind == "tool":
            return await self._cmd_tool(cmd.arg, context_id, settings, include_trace)
        if cmd.kind == "gated":
            return await self._cmd_gated(cmd.arg, context_id, settings, include_trace)
        if cmd.kind == "prose":
            return await self._cmd_prose(cmd.arg, context_id, settings, include_trace)
        if cmd.kind == "form":
            return self._cmd_form(cmd.arg, context_id, settings, include_trace)
        if cmd.kind == "compare":
            updated = replace(settings, compare=True)
            self._set_settings(context_id, updated)
            return self._status_result(
                "Next prompt will compare `cascade`, `express`, and `direct`.",
                settings=updated,
                query=cmd.raw,
                include_trace=include_trace,
                context_id=context_id,
            )
        if cmd.kind == "trace":
            last = self._last_trace.get(context_id)
            body = (
                f"```json\n{json.dumps(last, indent=2)[:2400]}\n```"
                if last
                else "No decision trace recorded yet."
            )
            return self._status_result(
                body,
                settings=settings,
                query=cmd.raw,
                include_trace=include_trace,
                context_id=context_id,
            )
        if cmd.kind == "help":
            backend_kind, model_id, _ = self._renderers.backend_info(context_id)
            help_md = format_help(
                mode=settings.mode,
                backend_kind=backend_kind,
                model_id=model_id,
                budget_ms=settings.budget_ms,
                tool_aliases=TOOL_ALIASES,
                form_aliases=RPC_FORM_ALIASES,
                gated_aliases=GATED_PRESET_ALIASES,
                prose_aliases=PROSE_PRESET_ALIASES,
            )
            return self._status_result(
                help_md,
                settings=settings,
                query=cmd.raw,
                include_trace=include_trace,
                context_id=context_id,
            )
        return self._status_result(
            f"Unknown command `{cmd.raw}`. Type `/help` for available commands.",
            settings=settings,
            query=cmd.raw,
            include_trace=include_trace,
            ok=False,
            context_id=context_id,
        )

    async def _cmd_mode(
        self,
        arg: str,
        context_id: str,
        settings: PlaygroundSettings,
        include_trace: bool,
    ) -> AgentTurnResult:
        parsed = parse_render_mode(arg)
        if parsed is None:
            valid = ", ".join(m.value for m in RenderMode)
            return self._status_result(
                f"Unknown mode `{arg}`. Choose from: {valid}.",
                settings=settings,
                query=f"/mode {arg}",
                include_trace=include_trace,
                ok=False,
                context_id=context_id,
            )
        updated = replace(settings, mode=parsed)
        self._set_settings(context_id, updated)
        if parsed is RenderMode.RPC:
            return self._cmd_form("bug", context_id, updated, include_trace)
        if parsed is RenderMode.GATED:
            return await self._cmd_gated(
                "incident_degraded", context_id, updated, include_trace
            )
        if parsed is RenderMode.PROSE:
            return await self._cmd_prose("order", context_id, updated, include_trace)
        return self._status_result(
            f"Switched active mode to `{parsed.value}`.",
            settings=updated,
            query=f"/mode {parsed.value}",
            include_trace=include_trace,
            context_id=context_id,
        )

    async def _cmd_backend(
        self,
        arg: str,
        context_id: str,
        settings: PlaygroundSettings,
        include_trace: bool,
    ) -> AgentTurnResult:
        target = arg.strip().lower()
        if target not in VALID_BACKENDS:
            return self._status_result(
                f"Unknown backend `{arg}`. Choose from: {', '.join(VALID_BACKENDS)}.",
                settings=settings,
                query=f"/backend {arg}",
                include_trace=include_trace,
                ok=False,
                context_id=context_id,
            )
        current_kind, _, _ = self._renderers.backend_info(context_id)
        try:
            await self._renderers.set_backend(target, session_id=context_id)
        except Exception as exc:
            return self._status_result(
                f"Failed to switch backend to `{target}`: {exc}. Keeping"
                f" `{current_kind}`.",
                settings=settings,
                query=f"/backend {target}",
                include_trace=include_trace,
                ok=False,
                context_id=context_id,
            )
        new_kind, new_model, _ = self._renderers.backend_info(context_id)
        updated = replace(settings, backend_kind=new_kind)
        self._set_settings(context_id, updated)
        return self._status_result(
            f"Switched decision backend to `{new_kind}` (`{new_model}`).",
            settings=updated,
            query=f"/backend {target}",
            include_trace=include_trace,
            context_id=context_id,
        )

    def _cmd_budget(
        self,
        arg: str,
        context_id: str,
        settings: PlaygroundSettings,
        include_trace: bool,
    ) -> AgentTurnResult:
        ok, budget = parse_budget_ms(arg)
        if not ok:
            return self._status_result(
                f"Invalid budget `{arg}`. Use a positive number in ms or `off`.",
                settings=settings,
                query=f"/budget {arg}",
                include_trace=include_trace,
                ok=False,
                context_id=context_id,
            )
        updated = replace(settings, budget_ms=budget)
        self._set_settings(context_id, updated)
        label = f"{budget:g} ms" if budget is not None else "off"
        return self._status_result(
            f"Set cascade latency budget to `{label}`.",
            settings=updated,
            query=f"/budget {arg}",
            include_trace=include_trace,
            context_id=context_id,
        )

    async def _cmd_tool(
        self,
        arg: str,
        context_id: str,
        settings: PlaygroundSettings,
        include_trace: bool,
    ) -> AgentTurnResult:
        alias = arg.strip().lower()
        entry = TOOL_BY_ALIAS.get(alias)
        if entry is None:
            return self._status_result(
                f"Unknown tool `{arg}`. Choose from: {', '.join(TOOL_ALIASES)}.",
                settings=settings,
                query=f"/tool {arg}",
                include_trace=include_trace,
                ok=False,
                context_id=context_id,
            )
        updated = settings.next_turn()
        active_mode = (
            RenderMode.BINDER
            if updated.mode in (RenderMode.RPC, RenderMode.GATED, RenderMode.PROSE)
            else updated.mode
        )
        updated = replace(updated, mode=active_mode)
        self._set_settings(context_id, updated)
        payload = entry.fn()
        safe_payload = redact_payload(payload)
        prompt_with_data = (
            f"{entry.intent}\n\nData:\n```json\n{json.dumps(safe_payload, indent=2)}\n```"
        )
        backend_kind, model_id, endpoint_url = self._renderers.backend_info(context_id)
        if active_mode is RenderMode.SYNTHESIZER:
            outcome, calls = await self._renderers.run_synthesizer(
                intent=entry.intent,
                payload=safe_payload,
                actions=entry.actions,
                surface_id="main",
                session_id=context_id,
                mutable_paths=entry.mutable_paths,
            )
        else:
            self._renderers.invalidate_synthesizer_state(context_id)
            if active_mode is RenderMode.CASCADE:
                outcome, calls = await self._renderers.run_cascade(
                    prompt_with_data,
                    surface_id="main",
                    budget_ms=updated.budget_ms,
                    session_id=context_id,
                    data_payload=safe_payload
                    if isinstance(safe_payload, Mapping)
                    else None,
                )
            elif active_mode in (RenderMode.EXPRESS, RenderMode.DIRECT):
                outcome, calls = await self._renderers.run_baseline(
                    prompt_with_data,
                    mode=active_mode,
                    surface_id=f"turn-{updated.turn}-{active_mode.value}",
                    session_id=context_id,
                )
            else:
                outcome, calls = await self._renderers.run_binder_direct(
                    intent=entry.intent,
                    tool_name=entry.fn.__name__,
                    tool_output=payload,
                    actions=entry.actions,
                    surface_id="main",
                    session_id=context_id,
                )
        candidate = build_candidate_trace(
            outcome,
            calls,
            backend_kind=backend_kind,
            model_id=model_id,
            endpoint_url=endpoint_url,
        )
        trace = build_turn_trace(
            turn=updated.turn,
            query=f"/tool {alias}",
            active_mode=active_mode,
            compare=False,
            stage1_source="direct_tool",
            tool_name=entry.fn.__name__,
            payload=safe_payload,
            candidates=[candidate],
        )
        self._last_trace[context_id] = trace
        return AgentTurnResult(
            messages=list(outcome.messages),
            trace=trace if include_trace else None,
        )

    async def _cmd_gated(
        self,
        arg: str,
        context_id: str,
        settings: PlaygroundSettings,
        include_trace: bool,
    ) -> AgentTurnResult:
        alias = arg.strip().lower() or "incident_degraded"
        preset = GATED_PRESET_BY_ALIAS.get(alias)
        if preset is None:
            return self._status_result(
                f"Unknown gated preset `{arg}`. Choose from:"
                f" {', '.join(GATED_PRESET_ALIASES)}.",
                settings=settings,
                query=f"/gated {arg}",
                include_trace=include_trace,
                ok=False,
                context_id=context_id,
            )
        updated = replace(settings.next_turn(), mode=RenderMode.GATED)
        self._set_settings(context_id, updated)
        self._renderers.invalidate_synthesizer_state(context_id)
        backend_kind, model_id, endpoint_url = self._renderers.backend_info(context_id)
        outcome, calls = await self._renderers.run_gated(
            template_id=preset.template_id,
            intent=preset.intent,
            payload=preset.payload,
            surface_id="main",
            session_id=context_id,
        )
        candidate = build_candidate_trace(
            outcome,
            calls,
            backend_kind=backend_kind,
            model_id=model_id,
            endpoint_url=endpoint_url,
        )
        trace = build_turn_trace(
            turn=updated.turn,
            query=f"/gated {alias}",
            active_mode=RenderMode.GATED,
            compare=False,
            stage1_source="direct_tool",
            tool_name=preset.template_id,
            payload=preset.payload,
            candidates=[candidate],
        )
        self._last_trace[context_id] = trace
        return AgentTurnResult(
            messages=list(outcome.messages),
            trace=trace if include_trace else None,
        )

    async def _cmd_prose(
        self,
        arg: str,
        context_id: str,
        settings: PlaygroundSettings,
        include_trace: bool,
    ) -> AgentTurnResult:
        alias = arg.strip().lower() or "order"
        preset = PROSE_PRESET_BY_ALIAS.get(alias)
        if preset is None:
            return self._status_result(
                f"Unknown prose preset `{arg}`. Choose from:"
                f" {', '.join(PROSE_PRESET_ALIASES)}.",
                settings=settings,
                query=f"/prose {arg}",
                include_trace=include_trace,
                ok=False,
                context_id=context_id,
            )
        updated = replace(settings.next_turn(), mode=RenderMode.PROSE)
        self._set_settings(context_id, updated)
        self._renderers.invalidate_synthesizer_state(context_id)
        backend_kind, model_id, endpoint_url = self._renderers.backend_info(context_id)
        outcome, calls = await self._renderers.run_prose(
            prose=preset.prose,
            mock_values=preset.mock_values,
            surface_id="main",
            session_id=context_id,
        )
        candidate = build_candidate_trace(
            outcome,
            calls,
            backend_kind=backend_kind,
            model_id=model_id,
            endpoint_url=endpoint_url,
        )
        trace = build_turn_trace(
            turn=updated.turn,
            query=f"/prose {alias}",
            active_mode=RenderMode.PROSE,
            compare=False,
            stage1_source="direct_tool",
            tool_name=f"prose:{alias}",
            payload={"prose": preset.prose},
            candidates=[candidate],
        )
        self._last_trace[context_id] = trace
        return AgentTurnResult(
            messages=list(outcome.messages),
            trace=trace if include_trace else None,
        )

    def _cmd_form(
        self,
        arg: str,
        context_id: str,
        settings: PlaygroundSettings,
        include_trace: bool,
        *,
        advance_turn: bool = True,
    ) -> AgentTurnResult:
        alias = arg.strip().lower() or "bug"
        form = RPC_FORM_BY_ALIAS.get(alias)
        if form is None:
            return self._status_result(
                f"Unknown form `{arg}`. Choose from: {', '.join(RPC_FORM_ALIASES)}.",
                settings=settings,
                query=f"/form {arg}",
                include_trace=include_trace,
                ok=False,
                context_id=context_id,
            )
        next_settings = settings.next_turn() if advance_turn else settings
        updated = replace(next_settings, mode=RenderMode.RPC)
        self._set_settings(context_id, updated)
        self._renderers.invalidate_synthesizer_state(context_id)
        backend_kind, model_id, endpoint_url = self._renderers.backend_info(context_id)
        msgs = build_rpc_form_messages(form, surface_id="main")
        outcome = RenderOutcome(
            mode=RenderMode.RPC,
            surface_id="main",
            messages=tuple(msgs),
            stage="template_select",
            selected_template_id=f"rpc_form:{form.alias}",
        )
        candidate = build_candidate_trace(
            outcome,
            [],
            backend_kind=backend_kind,
            model_id=model_id,
            endpoint_url=endpoint_url,
        )
        trace = build_turn_trace(
            turn=updated.turn,
            query=f"/form {alias}",
            active_mode=RenderMode.RPC,
            compare=False,
            stage1_source="direct_tool",
            tool_name=form.predicate.name,
            payload={"form": form.alias, "predicate": form.predicate.name},
            candidates=[candidate],
        )
        self._last_trace[context_id] = trace
        return AgentTurnResult(
            messages=msgs,
            trace=trace if include_trace else None,
        )

    async def _handle_render_turn(
        self,
        text: str,
        *,
        context_id: str,
        pasted_payload: Any,
        include_trace: bool,
    ) -> AgentTurnResult:
        settings = self.get_settings(context_id).next_turn()
        compare = settings.compare
        updated = replace(settings, compare=False)
        self._set_settings(context_id, updated)

        if compare:
            self._renderers.invalidate_synthesizer_state(context_id)
            return await self._run_compare_turn(
                text,
                context_id=context_id,
                settings=updated,
                include_trace=include_trace,
            )

        if updated.mode is not RenderMode.SYNTHESIZER:
            self._renderers.invalidate_synthesizer_state(context_id)

        backend_kind, model_id, endpoint_url = self._renderers.backend_info(context_id)
        if updated.mode is RenderMode.PROSE:
            stripped = text.strip()
            if not stripped:
                preset = PROSE_PRESET_BY_ALIAS["order"]
                prose_text = preset.prose
                mock_values: Mapping[str, Any] | None = preset.mock_values
            else:
                prose_text = stripped
                mock_values = None
            outcome, calls = await self._renderers.run_prose(
                prose=prose_text,
                mock_values=mock_values,
                surface_id="main",
                session_id=context_id,
            )
            source = "llm"
            payload = {"prose": prose_text}
        elif updated.mode is RenderMode.GATED:
            default_preset = GATED_PRESET_BY_ALIAS["incident_degraded"]
            payload = (
                pasted_payload if pasted_payload is not None else default_preset.payload
            )
            outcome, calls = await self._renderers.run_gated(
                template_id=None
                if pasted_payload is not None
                else default_preset.template_id,
                intent=text
                or (
                    "Render payload"
                    if pasted_payload is not None
                    else default_preset.intent
                ),
                payload=payload,
                surface_id="main",
                session_id=context_id,
            )
            source = "pasted_json" if pasted_payload is not None else "direct_tool"
        elif updated.mode is RenderMode.SYNTHESIZER:
            default_tool = TOOL_BY_ALIAS["host"]
            payload = (
                pasted_payload if pasted_payload is not None else default_tool.fn()
            )
            outcome, calls = await self._renderers.run_synthesizer(
                intent=text
                or (
                    "Render payload"
                    if pasted_payload is not None
                    else default_tool.intent
                ),
                payload=redact_payload(payload),
                actions=() if pasted_payload is not None else default_tool.actions,
                surface_id="main",
                session_id=context_id,
            )
            source = "pasted_json" if pasted_payload is not None else "tool_call"
        elif pasted_payload is not None or updated.mode is RenderMode.BINDER:
            payload = (
                pasted_payload
                if pasted_payload is not None
                else TOOL_BY_ALIAS["host"].fn()
            )
            outcome, calls = await self._renderers.run_binder_direct(
                intent=text or "Render payload",
                tool_name="pasted_payload"
                if pasted_payload is not None
                else "get_host_health",
                tool_output=payload,
                surface_id="main",
                session_id=context_id,
            )
            source = "pasted_json" if pasted_payload is not None else "tool_call"
        elif updated.mode is RenderMode.RPC:
            return self._cmd_form(
                "bug", context_id, updated, include_trace, advance_turn=False
            )
        elif updated.mode in (RenderMode.EXPRESS, RenderMode.DIRECT):
            outcome, calls = await self._renderers.run_baseline(
                text,
                mode=updated.mode,
                surface_id=f"turn-{updated.turn}-{updated.mode.value}",
                session_id=context_id,
            )
            source = "llm"
            payload = None
        else:
            outcome, calls = await self._renderers.run_cascade(
                text,
                surface_id="main",
                budget_ms=updated.budget_ms,
                session_id=context_id,
            )
            source = "llm"
            payload = None

        candidate = build_candidate_trace(
            outcome,
            calls,
            backend_kind=backend_kind,
            model_id=model_id,
            endpoint_url=endpoint_url,
        )
        trace = build_turn_trace(
            turn=updated.turn,
            query=text,
            active_mode=updated.mode,
            compare=False,
            stage1_source=source,
            tool_name=None,
            payload=_redact_trace_payload(payload) if payload is not None else None,
            candidates=[candidate],
        )
        self._last_trace[context_id] = trace
        return AgentTurnResult(
            messages=list(outcome.messages),
            trace=trace if include_trace else None,
        )

    async def _run_compare_turn(
        self,
        text: str,
        *,
        context_id: str,
        settings: PlaygroundSettings,
        include_trace: bool,
    ) -> AgentTurnResult:
        all_msgs: list[dict[str, Any]] = []
        candidates: list[dict[str, Any]] = []
        for mode in COMPARE_MODES:
            sid = f"turn-{settings.turn}-{mode.value}"
            backend_kind, model_id, endpoint_url = self._renderers.backend_info(
                context_id
            )
            if mode is RenderMode.CASCADE:
                outcome, calls = await self._renderers.run_cascade(
                    text,
                    surface_id=sid,
                    budget_ms=settings.budget_ms,
                    session_id=context_id,
                )
            else:
                outcome, calls = await self._renderers.run_baseline(
                    text, mode=mode, surface_id=sid, session_id=context_id
                )
            all_msgs.extend(outcome.messages)
            candidates.append(
                build_candidate_trace(
                    outcome,
                    calls,
                    backend_kind=backend_kind,
                    model_id=model_id,
                    endpoint_url=endpoint_url,
                )
            )
        trace = build_turn_trace(
            turn=settings.turn,
            query=text,
            active_mode=settings.mode,
            compare=True,
            stage1_source="llm",
            tool_name=None,
            payload=None,
            candidates=candidates,
        )
        self._last_trace[context_id] = trace
        return AgentTurnResult(
            messages=all_msgs,
            trace=trace if include_trace else None,
        )

    def _status_result(
        self,
        markdown: str,
        *,
        settings: PlaygroundSettings,
        query: str,
        include_trace: bool,
        ok: bool = True,
        context_id: str | None = None,
        payload: Mapping[str, Any] | None = None,
    ) -> AgentTurnResult:
        ctx_key = context_id or ""
        seq = self._status_seq.get(ctx_key, 0) + 1
        self._status_seq[ctx_key] = seq
        sid = f"turn-{settings.turn}-{seq}-status"
        msgs = build_status_card_messages(sid, markdown)
        if not include_trace:
            return AgentTurnResult(messages=msgs, trace=None)
        backend_kind, model_id, endpoint_url = self._renderers.backend_info(context_id)
        outcome = RenderOutcome(
            mode=settings.mode,
            surface_id=sid,
            messages=tuple(msgs),
            text=markdown,
            ok=ok,
            error=None if ok else markdown,
        )
        candidate = build_candidate_trace(
            outcome,
            [],
            backend_kind=backend_kind,
            model_id=model_id,
            endpoint_url=endpoint_url,
        )
        trace_payload: dict[str, Any] = {"backend": backend_kind}
        if payload is not None:
            trace_payload.update(payload)
        trace = build_turn_trace(
            turn=settings.turn,
            query=query,
            active_mode=settings.mode,
            compare=False,
            stage1_source="direct_tool",
            tool_name=None,
            payload=trace_payload,
            candidates=[candidate],
        )
        return AgentTurnResult(messages=msgs, trace=trace)

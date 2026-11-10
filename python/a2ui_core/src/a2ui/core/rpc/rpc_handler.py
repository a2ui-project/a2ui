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

import asyncio
import concurrent.futures
import inspect
import logging
import uuid
from collections.abc import Awaitable, Callable, Sequence
from dataclasses import dataclass
from typing import Any, TypeVar, Union, cast

from ..catalog import CatalogApi
from ..common.event_loop import get_or_create_event_loop
from ..exceptions import A2uiRpcError, RpcErrorCode
from ..processing.adapters import is_catalog_version_compatible
from ..resolution.data_context import MAX_DYNAMIC_VALUE_DEPTH, DataContext
from ..schema.v1_0 import (
    CallAgentFunction,
    CallAgentFunctionMessage,
    CallRendererFunctionMessage,
    FunctionResponse,
    FunctionResponseError,
    RendererFunctionResponseMessage,
)
from ..schema.v1_0.common_types import FunctionCall
from ..security.url_security_policy import OpenUrlHandler, UrlSecurityPolicy
from ..validation import PayloadValidator

logger = logging.getLogger(__name__)

T = TypeVar("T")

OutboundListener = Callable[[dict[str, Any]], Union[None, Awaitable[None]]]

# The response message when a nested argument of an agent-initiated call
# fails with an error that has no message of its own.
_UNRESOLVED_ARGUMENT_MESSAGE = "An argument of the function call could not be resolved."


@dataclass
class _PendingAgentCall:
    """Record of a pending outbound callAgentFunction request matching TS interface."""

    resolve: Callable[[Any], None]
    reject: Callable[[BaseException], None]
    surface_id: str = ""


@dataclass
class CallOptions:
    """Options for configuring an outbound call_agent_function request."""

    function_call_id: str | None = None
    timeout_ms: float | None = None
    version: str | None = None


@dataclass
class _NormalizedAgentCall:
    """Normalized options for an outbound agent call."""

    function_call_id: str
    call: FunctionCall
    effective_timeout_ms: float
    version: str | None = None


@dataclass
class _ResolvedFunctionImplementation:
    """Result of resolving a function implementation from a catalog."""

    fn: Any | None = None
    catalog: CatalogApi | None = None
    error: str | None = None


@dataclass
class _TargetFnOrError:
    """Holds resolved target callable or error response model."""

    target_fn: Callable[..., Any] | None = None
    error_response: RendererFunctionResponseMessage | None = None
    validated_args: dict[str, Any] | None = None


@dataclass
class _PreparedRendererCall:
    """Result of validating and resolving an inbound CallRendererFunction request."""

    fn: Any | None = None
    args: dict[str, Any] | None = None
    call_id: str = "unknown"
    version: str = "1.0"
    call_name: str = ""
    catalog: Any | None = None
    is_user_activated: bool = False
    early_error_response: dict[str, Any] | None = None


class RpcHandler:
    """Manages bidirectional RPC function execution between renderer and server agent."""

    def __init__(
        self,
        catalogs: Sequence[CatalogApi] | None = None,
        outbound_listener: OutboundListener | None = None,
        default_timeout_ms: float = 30000.0,
        *,
        url_security_policy: UrlSecurityPolicy | None = None,
        open_url_handler: OpenUrlHandler | None = None,
    ) -> None:
        """Initializes the handler.

        Args:
            catalogs: The catalogs whose functions the agent may call.
            outbound_listener: Receives the messages sent to the agent.
            default_timeout_ms: How long an agent function call may take.
            url_security_policy: The URL security policy of the stand-in
                surface created for a call that arrives without a surface of
                its own. Defaults to `PermissiveUrlSecurityPolicy`.
            open_url_handler: The open-URL handler of that stand-in surface.
        """
        if not catalogs:
            raise ValueError("At least one catalog must be provided to RpcHandler.")
        self.catalogs = catalogs
        self.outbound_listener = outbound_listener
        self.default_timeout_ms = default_timeout_ms
        self._url_security_policy = url_security_policy
        self._open_url_handler = open_url_handler
        self._pending_agent_calls: dict[str, _PendingAgentCall] = {}
        self._is_disposed = False

    @property
    def disposed(self) -> bool:
        """Indicates whether this RpcHandler instance has been disposed."""
        return self._is_disposed

    def dispose(self, reason: str = "RpcHandler has been disposed.") -> None:
        """Cancels all pending outbound RPC calls and marks the instance disposed.

        Pending calls fail with `CANCELLED`, later calls with `DISPOSED`, and
        the outbound listener is removed.
        """
        if self._is_disposed:
            return
        self._is_disposed = True
        self.outbound_listener = None

        for call_id, pending in list(self._pending_agent_calls.items()):
            pending.reject(
                A2uiRpcError(
                    f"RpcHandler disposed while call '{call_id}' was pending: {reason}",
                    function_call_id=call_id,
                    code=RpcErrorCode.CANCELLED.value,
                )
            )
        self._pending_agent_calls.clear()

    def cancel_surface_calls(self, surface_id: str | None = None) -> None:
        """Cancels pending outbound RPC calls for the given surface, or all surfaces if None."""
        for call_id, pending in list(self._pending_agent_calls.items()):
            if surface_id is None or pending.surface_id == surface_id:
                self._pending_agent_calls.pop(call_id, None)
                pending.reject(
                    A2uiRpcError(
                        f"Pending calls for surface '{surface_id}' were cancelled."
                        if surface_id is not None
                        else f"Call '{call_id}' was cancelled.",
                        function_call_id=call_id,
                        code=RpcErrorCode.CANCELLED.value,
                    )
                )

    def resolve_catalog(self, catalog_id: str | None = None) -> CatalogApi | None:
        """Looks up a catalog by catalog_id, applying no default.

        Args:
            catalog_id: The catalog identifier to look up.

        Returns:
            The matching catalog, or None if catalog_id is None or unknown.
        """
        # Callers own the fallback policy for an absent catalog_id, because it
        # differs by context: surface creation falls back to the first
        # registered catalog, while function resolution falls back to the
        # surface's own default catalog.
        if catalog_id is None:
            return None
        for cat in self.catalogs:
            if getattr(cat, "catalog_id", None) == catalog_id:
                return cat
        return None

    def _create_response_error(
        self,
        call_id: str,
        code: RpcErrorCode,
        message: str,
        version: str,
    ) -> RendererFunctionResponseMessage:
        """Creates a renderer function error response payload model."""
        return RendererFunctionResponseMessage(
            version=cast(Any, version),
            rendererFunctionResponse=FunctionResponse(
                functionCallId=call_id,
                error=FunctionResponseError(code=code.value, message=message),
            ),
        )

    def _validate_inbound_message(
        self,
        message: CallRendererFunctionMessage,
    ) -> RendererFunctionResponseMessage | None:
        """Validates inbound CallRendererFunctionMessage.

        Returns:
            An error response model if validation fails, or None if valid.
        """
        version = str(getattr(message, "version", "1.0"))
        if self._is_disposed:
            return self._create_response_error(
                getattr(
                    getattr(message, "call_renderer_function", None),
                    "function_call_id",
                    None,
                )
                or "unknown",
                RpcErrorCode.DISPOSED,
                "RpcHandler has been disposed.",
                version=version,
            )

        call_req = getattr(message, "call_renderer_function", None)
        if not call_req or not getattr(call_req, "call_function", None):
            return self._create_response_error(
                getattr(call_req, "function_call_id", None) or "unknown",
                RpcErrorCode.INVALID_FUNCTION_CALL,
                "Malformed message: missing callRendererFunction or callFunction.",
                version=version,
            )

        return None

    def _check_execution_permissions(
        self,
        fn: Any,
        call_name: str,
        is_user_activated: bool,
    ) -> str | None:
        """Verifies function caller permissions and user activation requirements.

        Returns:
            An error message string if permission check fails, or None if allowed.
        """
        allowed_callers = getattr(fn, "allowed_callers", None) or "rendererOnly"
        if allowed_callers not in ("agentOnly", "rendererOrAgent"):
            return (
                f"Function '{call_name}' cannot be called by agent (allowedCallers is"
                f" {allowed_callers})."
            )

        requires_user_activation = getattr(fn, "requires_user_activation", False)
        if requires_user_activation and not is_user_activated:
            return (
                f"Function '{call_name}' requires user activation context to execute."
            )

        return None

    def _resolve_function_implementation(
        self,
        catalog_id: str | None,
        call_name: str,
        context: DataContext | None = None,
        expected_version: str | None = None,
    ) -> _ResolvedFunctionImplementation:
        """Resolves function implementation from catalog with optional version check.

        Returns:
            A _ResolvedFunctionImplementation object containing fn, catalog, and error if resolution failed.
        """
        matched_catalog = self.resolve_catalog(catalog_id) if catalog_id else None

        if not matched_catalog:
            return _ResolvedFunctionImplementation(
                error=f"Catalog not found: {catalog_id}"
                if catalog_id
                else "No catalog available for function resolution."
            )

        if (
            matched_catalog
            and expected_version
            and not is_catalog_version_compatible(
                getattr(matched_catalog, "protocol_version", None),
                expected_version,
            )
        ):
            cat_version = getattr(matched_catalog, "protocol_version", None)
            return _ResolvedFunctionImplementation(
                catalog=matched_catalog,
                error=(
                    f"Catalog specification version ({cat_version}) does not match"
                    f" message protocol version ({expected_version})."
                ),
            )

        fn = (
            matched_catalog.get_function(call_name)
            if hasattr(matched_catalog, "get_function")
            else getattr(matched_catalog, "functions", {}).get(call_name)
        )
        if not fn:
            return _ResolvedFunctionImplementation(
                catalog=matched_catalog,
                error=f"Function not found: {call_name}",
            )

        return _ResolvedFunctionImplementation(fn=fn, catalog=matched_catalog)

    def _inspect_call_signature(
        self, target_fn: Callable[..., Any]
    ) -> tuple[bool, bool]:
        """Inspects target_fn signature to determine context argument binding style."""
        try:
            sig = inspect.signature(target_fn)
            params = list(sig.parameters.values())
            has_pos_context = len(params) >= 2 and params[1].kind in (
                inspect.Parameter.POSITIONAL_ONLY,
                inspect.Parameter.POSITIONAL_OR_KEYWORD,
            )
            has_kw_context = "context" in sig.parameters
            return has_pos_context, has_kw_context
        except (ValueError, TypeError):
            return True, False

    def _ensure_data_context(
        self,
        context: DataContext | None,
        matched_catalog: Any,
        call_id: str,
    ) -> DataContext | None:
        """Ensures a DataContext is available for dynamic argument resolution."""
        if context is not None and hasattr(context, "resolve_dynamic_value"):
            return context
        if matched_catalog is None:
            return context
        try:
            from ..state.surface_model import SurfaceModel

            available_catalogs = {
                getattr(cat, "catalog_id", f"cat_{i}"): cat
                for i, cat in enumerate(self.catalogs)
            }
            fallback_surface = SurfaceModel(
                surface_id=f"_rpc_fallback_{call_id or 'default'}",
                default_catalog=matched_catalog,
                available_catalogs=available_catalogs,
                url_security_policy=self._url_security_policy,
                open_url_handler=self._open_url_handler,
            )
            return DataContext(surface=fallback_surface, path="/")
        except Exception:
            return context

    def _resolve_dynamic_arguments(
        self,
        args: Any,
        context: DataContext | None,
        call_id: str,
        version: str,
    ) -> tuple[Any, RendererFunctionResponseMessage | None]:
        """Resolves dynamic values in args against context, returning an error response on evaluation failure."""
        if (
            context is None
            or not hasattr(context, "resolve_dynamic_value")
            or not isinstance(args, dict)
        ):
            return args, None

        expression_error: str | None = None
        error_sub = None
        surface = getattr(context, "surface", None)
        on_error = getattr(surface, "on_error", None)
        if on_error is not None and hasattr(on_error, "subscribe"):

            def _on_expr_err(err: Any) -> None:
                nonlocal expression_error
                if (
                    expression_error is None
                    and isinstance(err, dict)
                    and err.get("code")
                    in (
                        "CATALOG_ERROR",
                        "EXPRESSION_ERROR",
                        "EXECUTION_ERROR",
                    )
                ):
                    expression_error = str(
                        err.get("message") or _UNRESOLVED_ARGUMENT_MESSAGE
                    )

            error_sub = on_error.subscribe(_on_expr_err)

        resolved_args = args
        err_code = RpcErrorCode.EXECUTION_ERROR
        try:
            # An agent's arguments never route back to the agent, nor read
            # its cached answers: an unimplemented function fails here.
            resolve = getattr(
                context, "resolve_without_agent", context.resolve_dynamic_value
            )
            resolved_args = {k: resolve(v) for k, v in args.items()}
        except Exception as e:
            if getattr(e, "code", None) == "INVALID_FUNCTION_CALL":
                err_code = RpcErrorCode.INVALID_FUNCTION_CALL
            expression_error = str(e) or _UNRESOLVED_ARGUMENT_MESSAGE
        finally:
            if error_sub is not None and hasattr(error_sub, "unsubscribe"):
                error_sub.unsubscribe()

        if expression_error is not None:
            err_resp = self._create_response_error(
                call_id,
                err_code,
                expression_error,
                version=version,
            )
            self._emit_outbound_response(
                err_resp.model_dump(
                    by_alias=True, exclude_none=True, exclude_unset=True
                )
            )
            return args, err_resp

        return resolved_args, None

    def _resolve_nested_call_catalog(
        self,
        call_obj: dict[str, Any],
        context: DataContext | None,
        active_catalog: Any,
    ) -> Any:
        has_cat_key = "catalogId" in call_obj or "catalog_id" in call_obj
        raw_cat_id = (
            call_obj["catalogId"]
            if "catalogId" in call_obj
            else call_obj.get("catalog_id")
        )
        if has_cat_key and raw_cat_id is not None and not isinstance(raw_cat_id, str):
            return None
        surface = getattr(context, "surface", None)
        if isinstance(raw_cat_id, str):
            if getattr(active_catalog, "catalog_id", None) == raw_cat_id:
                return active_catalog
            avail = getattr(surface, "available_catalogs", None)
            if isinstance(avail, dict) and raw_cat_id in avail:
                return avail[raw_cat_id]
            default_cat = getattr(surface, "default_catalog", None)
            return (
                default_cat
                if getattr(default_cat, "catalog_id", None) == raw_cat_id
                else None
            )
        return getattr(surface, "default_catalog", None)

    def _check_nested_argument_permissions(
        self,
        args: Any,
        context: DataContext | None,
        active_catalog: Any,
        is_user_activated: bool,
    ) -> tuple[RpcErrorCode, str] | None:
        if not isinstance(args, dict):
            return None
        stack: list[tuple[Any, int]] = [
            (child, 0) for child in reversed(list(args.values()))
        ]
        exceeded_max_depth = False
        while stack:
            current, depth = stack.pop()
            if depth > MAX_DYNAMIC_VALUE_DEPTH:
                exceeded_max_depth = True
                continue
            err, children = self._inspect_nested_node(
                current, context, active_catalog, is_user_activated
            )
            if err is not None:
                return (RpcErrorCode.INVALID_FUNCTION_CALL, err)
            for child in reversed(children):
                stack.append((child, depth + 1))
        if exceeded_max_depth:
            return (
                RpcErrorCode.EXECUTION_ERROR,
                (
                    "Maximum dynamic value nesting depth exceeded"
                    f" ({MAX_DYNAMIC_VALUE_DEPTH})."
                ),
            )
        return None

    def _inspect_nested_node(
        self,
        current: Any,
        context: DataContext | None,
        active_catalog: Any,
        is_user_activated: bool,
    ) -> tuple[str | None, list[Any]]:
        if isinstance(current, list):
            return (None, current)
        if not isinstance(current, dict):
            return (None, [])
        if isinstance(current.get("@call"), str):
            err = self._check_nested_call_record(
                current, context, active_catalog, is_user_activated
            )
            if err is not None:
                return (err, [])
            raw_args = current.get("args")
            if isinstance(raw_args, dict):
                return (None, list(raw_args.values()))
            return (None, [raw_args] if raw_args is not None else [])
        return (None, list(current.values()))

    def _check_nested_call_record(
        self,
        record: dict[str, Any],
        context: DataContext | None,
        active_catalog: Any,
        is_user_activated: bool,
    ) -> str | None:
        call_name = record.get("@call")
        if not isinstance(call_name, str) or call_name.startswith("@"):
            return None
        cat = self._resolve_nested_call_catalog(record, context, active_catalog)
        if cat is None:
            return None
        fn = (
            cat.get_function(call_name)
            if hasattr(cat, "get_function")
            else getattr(cat, "functions", {}).get(call_name)
        )
        if fn is None:
            return None
        return self._check_execution_permissions(fn, call_name, is_user_activated)

    def _prepare_target_function(
        self,
        matched_catalog: Any,
        call_name: str,
        args: dict[str, Any],
        fn: Any,
        call_id: str,
        version: str,
        context: DataContext | None = None,
        is_user_activated: bool = False,
    ) -> _TargetFnOrError:
        """Validates payload schema and resolves target callable."""
        nested_access_err = self._check_nested_argument_permissions(
            args, context, matched_catalog, is_user_activated
        )
        if nested_access_err is not None:
            err_code, err_msg = nested_access_err
            err_resp = self._create_response_error(
                call_id,
                err_code,
                err_msg,
                version=version,
            )
            self._emit_outbound_response(
                err_resp.model_dump(
                    by_alias=True, exclude_none=True, exclude_unset=True
                )
            )
            return _TargetFnOrError(error_response=err_resp)

        resolved_args, expr_err_resp = self._resolve_dynamic_arguments(
            args, context, call_id, version
        )
        if expr_err_resp is not None:
            return _TargetFnOrError(error_response=expr_err_resp)

        validated_args = resolved_args
        if matched_catalog:
            try:
                res = PayloadValidator(catalog=matched_catalog).validate_function(
                    call_name, resolved_args
                )
                if isinstance(res, dict):
                    validated_args = res
            except Exception as e:
                err_resp = self._create_response_error(
                    call_id,
                    RpcErrorCode.INVALID_FUNCTION_CALL,
                    f"Invalid arguments for function '{call_name}': {e}",
                    version=version,
                )
                self._emit_outbound_response(
                    err_resp.model_dump(
                        by_alias=True, exclude_none=True, exclude_unset=True
                    )
                )
                return _TargetFnOrError(error_response=err_resp)

        target_fn = (
            fn.execute
            if hasattr(fn, "execute") and callable(fn.execute)
            else (fn if callable(fn) else None)
        )
        if target_fn is None:
            err_resp = self._create_response_error(
                call_id,
                RpcErrorCode.EXECUTION_ERROR,
                f"Function '{call_name}' is not callable and has no execute method.",
                version=version,
            )
            self._emit_outbound_response(
                err_resp.model_dump(
                    by_alias=True, exclude_none=True, exclude_unset=True
                )
            )
            return _TargetFnOrError(error_response=err_resp)

        return _TargetFnOrError(target_fn=target_fn, validated_args=validated_args)

    def _build_success_response(
        self, val: Any, call_id: str, version: str
    ) -> RendererFunctionResponseMessage:
        """Constructs and emits a successful RendererFunctionResponseMessage model."""
        resp = RendererFunctionResponseMessage(
            version=cast(Any, version),
            rendererFunctionResponse=FunctionResponse(
                functionCallId=call_id,
                value=val,
            ),
        )
        self._emit_outbound_response(resp.model_dump(by_alias=True, exclude_unset=True))
        return resp

    @staticmethod
    def _scope_call_context(
        context: DataContext | None,
        matched_catalog: Any,
        is_user_activated: bool = False,
    ) -> DataContext | None:
        """Returns `context` marked as agent caller and scoped to `matched_catalog`'s ID."""
        if context is None:
            return None
        with_agent = getattr(context, "_with_agent_caller", None)
        if callable(with_agent):
            context = cast(DataContext, with_agent(is_user_activated=is_user_activated))
        if matched_catalog is None:
            return context
        catalog_id = getattr(matched_catalog, "catalog_id", None)
        with_catalog = getattr(context, "with_active_catalog_id", None)
        if isinstance(catalog_id, str) and callable(with_catalog):
            try:
                return cast(
                    DataContext,
                    with_catalog(catalog_id, catalog=matched_catalog),
                )
            except TypeError:
                return cast(DataContext, with_catalog(catalog_id))
        return context

    def _execute_function_safely(
        self,
        fn: Any,
        args: dict[str, Any],
        context: DataContext | None,
        call_id: str,
        version: str,
        call_name: str = "",
        matched_catalog: Any = None,
        is_user_activated: bool = False,
    ) -> RendererFunctionResponseMessage:
        """Safely executes a function implementation synchronously, returning response model."""
        effective_context = self._ensure_data_context(context, matched_catalog, call_id)
        call_context = self._scope_call_context(
            effective_context, matched_catalog, is_user_activated
        )
        prepared = self._prepare_target_function(
            matched_catalog,
            call_name,
            args,
            fn,
            call_id,
            version,
            context=call_context,
            is_user_activated=is_user_activated,
        )
        if prepared.error_response is not None:
            return prepared.error_response

        try:
            target_fn = prepared.target_fn
            assert target_fn is not None
            fn_args = (
                prepared.validated_args if prepared.validated_args is not None else args
            )
            has_pos_context, has_kw_context = self._inspect_call_signature(target_fn)
            raw_res = (
                target_fn(fn_args, call_context)
                if has_pos_context
                else (
                    target_fn(fn_args, context=call_context)
                    if has_kw_context
                    else target_fn(fn_args)
                )
            )
            if inspect.isawaitable(raw_res):
                try:
                    loop = asyncio.get_running_loop()
                    if loop.is_running():
                        with concurrent.futures.ThreadPoolExecutor(
                            max_workers=1
                        ) as executor:
                            val = executor.submit(
                                asyncio.run, cast(Any, raw_res)
                            ).result()
                    else:
                        val = asyncio.run(cast(Any, raw_res))
                except RuntimeError:
                    val = asyncio.run(cast(Any, raw_res))
            else:
                val = raw_res
            return self._build_success_response(val, call_id, version)
        except Exception as e:
            err_code = (
                RpcErrorCode.INVALID_FUNCTION_CALL
                if getattr(e, "code", None) == "INVALID_FUNCTION_CALL"
                else RpcErrorCode.EXECUTION_ERROR
            )
            err_model = self._create_response_error(
                call_id,
                err_code,
                str(e),
                version=version,
            )
            self._emit_outbound_response(
                err_model.model_dump(
                    by_alias=True, exclude_none=True, exclude_unset=True
                )
            )
            return err_model

    async def _execute_function_safely_async(
        self,
        fn: Any,
        args: dict[str, Any],
        context: DataContext | None,
        call_id: str,
        version: str,
        call_name: str = "",
        matched_catalog: Any = None,
        is_user_activated: bool = False,
    ) -> RendererFunctionResponseMessage:
        """Safely executes a function implementation asynchronously, returning response model."""
        effective_context = self._ensure_data_context(context, matched_catalog, call_id)
        call_context = self._scope_call_context(
            effective_context, matched_catalog, is_user_activated
        )
        prepared = self._prepare_target_function(
            matched_catalog,
            call_name,
            args,
            fn,
            call_id,
            version,
            context=call_context,
            is_user_activated=is_user_activated,
        )
        if prepared.error_response is not None:
            return prepared.error_response

        try:
            target_fn = prepared.target_fn
            assert target_fn is not None
            fn_args = (
                prepared.validated_args if prepared.validated_args is not None else args
            )
            has_pos_context, has_kw_context = self._inspect_call_signature(target_fn)
            raw_res = (
                target_fn(fn_args, call_context)
                if has_pos_context
                else (
                    target_fn(fn_args, context=call_context)
                    if has_kw_context
                    else target_fn(fn_args)
                )
            )
            val = await cast(Any, raw_res) if inspect.isawaitable(raw_res) else raw_res
            return self._build_success_response(val, call_id, version)
        except Exception as e:
            err_code = (
                RpcErrorCode.INVALID_FUNCTION_CALL
                if getattr(e, "code", None) == "INVALID_FUNCTION_CALL"
                else RpcErrorCode.EXECUTION_ERROR
            )
            err_model = self._create_response_error(
                call_id,
                err_code,
                str(e),
                version=version,
            )
            self._emit_outbound_response(
                err_model.model_dump(
                    by_alias=True, exclude_none=True, exclude_unset=True
                )
            )
            return err_model

    def _prepare_renderer_call(
        self,
        message: CallRendererFunctionMessage,
        context: DataContext | None,
        is_user_activated: bool,
    ) -> _PreparedRendererCall:
        """Validates inbound message, resolves implementation, and checks permissions."""
        validation_error = self._validate_inbound_message(message)
        if validation_error is not None:
            res_dict = validation_error.model_dump(
                by_alias=True, exclude_none=True, exclude_unset=True
            )
            self._emit_outbound_response(res_dict)
            return _PreparedRendererCall(early_error_response=res_dict)

        version = str(message.version)
        call_req = message.call_renderer_function
        call_id = call_req.function_call_id or "unknown"
        surface_id = getattr(call_req, "surface_id", None)
        if surface_id is not None:
            ctx_surface = getattr(context, "surface", None) if context else None
            if ctx_surface is None or getattr(ctx_surface, "id", None) != surface_id:
                error_response = self._create_response_error(
                    call_id,
                    RpcErrorCode.INVALID_FUNCTION_CALL,
                    f"Surface not found: {surface_id}",
                    version=version,
                )
                res_dict = error_response.model_dump(
                    by_alias=True, exclude_none=True, exclude_unset=True
                )
                self._emit_outbound_response(res_dict)
                return _PreparedRendererCall(early_error_response=res_dict)

        call_fn = call_req.call_function
        call_name = call_fn.call
        catalog_id = call_fn.catalog_id
        args = call_fn.args or {}

        resolved = self._resolve_function_implementation(
            catalog_id, call_name, context, version
        )
        if resolved.error:
            error_response = self._create_response_error(
                call_id,
                RpcErrorCode.INVALID_FUNCTION_CALL,
                resolved.error,
                version=version,
            )
            res_dict = error_response.model_dump(
                by_alias=True, exclude_none=True, exclude_unset=True
            )
            self._emit_outbound_response(res_dict)
            return _PreparedRendererCall(early_error_response=res_dict)

        access_error = self._check_execution_permissions(
            resolved.fn, call_name, is_user_activated
        )
        if access_error:
            error_response = self._create_response_error(
                call_id,
                RpcErrorCode.INVALID_FUNCTION_CALL,
                access_error,
                version=version,
            )
            res_dict = error_response.model_dump(
                by_alias=True, exclude_none=True, exclude_unset=True
            )
            self._emit_outbound_response(res_dict)
            return _PreparedRendererCall(early_error_response=res_dict)

        return _PreparedRendererCall(
            fn=resolved.fn,
            args=args,
            call_id=call_id,
            version=version,
            call_name=call_name,
            catalog=resolved.catalog,
            is_user_activated=is_user_activated,
        )

    async def handle_call_renderer_function_async(
        self,
        message: CallRendererFunctionMessage,
        context: DataContext | None = None,
        is_user_activated: bool = False,
    ) -> dict[str, Any]:
        """Asynchronously executes an agent-initiated function call on the renderer."""
        prepared = self._prepare_renderer_call(message, context, is_user_activated)
        if prepared.early_error_response is not None:
            return prepared.early_error_response

        resp_model = await self._execute_function_safely_async(
            prepared.fn,
            prepared.args or {},
            context,
            prepared.call_id,
            prepared.version,
            call_name=prepared.call_name,
            matched_catalog=prepared.catalog,
            is_user_activated=prepared.is_user_activated,
        )
        return resp_model.model_dump(by_alias=True, exclude_unset=True)

    def handle_call_renderer_function(
        self,
        message: CallRendererFunctionMessage,
        context: DataContext | None = None,
        is_user_activated: bool = False,
    ) -> dict[str, Any]:
        """Executes an agent-initiated function call on the renderer synchronously."""
        prepared = self._prepare_renderer_call(message, context, is_user_activated)
        if prepared.early_error_response is not None:
            return prepared.early_error_response

        resp_model = self._execute_function_safely(
            prepared.fn,
            prepared.args or {},
            context,
            prepared.call_id,
            prepared.version,
            call_name=prepared.call_name,
            matched_catalog=prepared.catalog,
            is_user_activated=prepared.is_user_activated,
        )
        return resp_model.model_dump(by_alias=True, exclude_unset=True)

    def handle_agent_function_response(self, message: Any) -> None:
        """Resolves a pending outbound callAgentFunction request upon receiving agentFunctionResponse."""
        if hasattr(message, "model_dump") and callable(
            getattr(message, "model_dump", None)
        ):
            msg_dict = message.model_dump(by_alias=True, exclude_unset=True)
        elif isinstance(message, dict):
            msg_dict = message
        else:
            return

        resp_obj = msg_dict.get("agentFunctionResponse")
        if not resp_obj or not isinstance(resp_obj, dict):
            return

        call_id = resp_obj.get("functionCallId")
        if not call_id or call_id not in self._pending_agent_calls:
            return

        pending = self._pending_agent_calls.pop(call_id)
        error = resp_obj.get("error")
        if error and isinstance(error, dict):
            err_code = error.get("code", RpcErrorCode.UNKNOWN_ERROR.value)
            err_msg = error.get("message", "Agent function execution failed")
            pending.reject(
                A2uiRpcError(
                    f"Agent function error [{err_code}]: {err_msg}",
                    function_call_id=call_id,
                    code=err_code,
                )
            )
        else:
            pending.resolve(resp_obj.get("value"))

    def call_agent_function(
        self,
        surface_id: str,
        call: FunctionCall,
        options: CallOptions | None = None,
    ) -> asyncio.Future[Any]:
        """Invokes a remote function on the server agent using an options bag."""
        if self._is_disposed:
            raise A2uiRpcError(
                "RpcHandler has been disposed.",
                code=RpcErrorCode.DISPOSED.value,
            )
        if not self.outbound_listener:
            raise A2uiRpcError(
                "Cannot call agent function without outbound_listener configured.",
                code=RpcErrorCode.NO_LISTENER.value,
            )
        if not call or not getattr(call, "call", None):
            raise A2uiRpcError(
                "Missing or invalid function call name.",
                code=RpcErrorCode.INVALID_FUNCTION_CALL.value,
            )

        opts = options or CallOptions()
        call_id = opts.function_call_id or f"call-{uuid.uuid4().hex[:12]}"
        effective_timeout = (
            opts.timeout_ms if opts.timeout_ms is not None else self.default_timeout_ms
        )

        if call_id in self._pending_agent_calls:
            raise A2uiRpcError(
                f"A call with functionCallId '{call_id}' is already pending.",
                function_call_id=call_id,
                code=RpcErrorCode.DUPLICATE.value,
            )

        normalized = _NormalizedAgentCall(
            function_call_id=call_id,
            call=call,
            effective_timeout_ms=effective_timeout,
            version=opts.version,
        )

        return self._dispatch_agent_call(surface_id, normalized)

    def _get_or_create_loop(self) -> asyncio.AbstractEventLoop:
        """Retrieves or creates an event loop safely."""
        return get_or_create_event_loop()

    def _create_timeout_timer(
        self,
        call_id: str,
        call_name: str,
        effective_timeout: float,
        loop: asyncio.AbstractEventLoop,
    ) -> asyncio.TimerHandle | None:
        """Creates a timer handle for outbound agent call timeouts."""
        if effective_timeout <= 0:
            return None

        def _on_timeout() -> None:
            p = self._pending_agent_calls.pop(call_id, None)
            if p:
                p.reject(
                    A2uiRpcError(
                        f"Agent function call '{call_name}' timed out"
                        f" after {effective_timeout}ms.",
                        function_call_id=call_id,
                        code=RpcErrorCode.TIMEOUT.value,
                    )
                )

        return loop.call_later(effective_timeout / 1000.0, _on_timeout)

    def _register_pending_call(
        self,
        call_id: str,
        future: asyncio.Future[Any],
        timer_handle: asyncio.TimerHandle | None,
        surface_id: str = "",
    ) -> _PendingAgentCall:
        """Creates and registers a _PendingAgentCall with done callback cleanup."""

        def _cleanup_pending(_fut: asyncio.Future[Any]) -> None:
            if timer_handle:
                timer_handle.cancel()
            self._pending_agent_calls.pop(call_id, None)

        future.add_done_callback(_cleanup_pending)

        def resolve(val: Any) -> None:
            if timer_handle:
                timer_handle.cancel()
            if not future.done():
                try:
                    future.set_result(val)
                except (asyncio.InvalidStateError, Exception):
                    pass

        def reject(err: BaseException) -> None:
            if timer_handle:
                timer_handle.cancel()
            if not future.done():
                try:
                    future.set_exception(err)
                except (asyncio.InvalidStateError, Exception):
                    pass

        pending = _PendingAgentCall(
            resolve=resolve, reject=reject, surface_id=surface_id
        )
        self._pending_agent_calls[call_id] = pending
        return pending

    def _send_outbound_message(
        self,
        outbound_msg: dict[str, Any],
        call_id: str,
        pending: _PendingAgentCall,
        loop: asyncio.AbstractEventLoop,
    ) -> None:
        """Transmits outbound call agent function message to registered listener."""
        if not self.outbound_listener:
            self._pending_agent_calls.pop(call_id, None)
            err = A2uiRpcError(
                "No outbound_listener registered on RpcHandler",
                function_call_id=call_id,
                code=RpcErrorCode.NO_LISTENER.value,
            )
            pending.reject(err)
            raise err

        try:
            res = self.outbound_listener(outbound_msg)
            if inspect.isawaitable(res):
                task = loop.create_task(cast(Any, res))

                def _on_task_done(completed_task: asyncio.Task[Any]) -> None:
                    if completed_task.cancelled():
                        pending_call = self._pending_agent_calls.pop(call_id, None)
                        if pending_call:
                            pending_call.reject(
                                A2uiRpcError(
                                    "Outbound transport task was cancelled.",
                                    function_call_id=call_id,
                                    code=RpcErrorCode.CANCELLED.value,
                                )
                            )
                    else:
                        exc = completed_task.exception()
                        if exc is not None:
                            pending_call = self._pending_agent_calls.pop(call_id, None)
                            if pending_call:
                                pending_call.reject(exc)

                task.add_done_callback(_on_task_done)
        except Exception as exc:
            self._pending_agent_calls.pop(call_id, None)
            pending.reject(exc)
            raise exc

    def _dispatch_agent_call(
        self,
        surface_id: str,
        call_info: _NormalizedAgentCall,
    ) -> asyncio.Future[Any]:
        """Dispatches a normalized agent function call to the outbound listener."""
        call_id = call_info.function_call_id
        call = call_info.call
        effective_timeout = call_info.effective_timeout_ms
        version = call_info.version

        outbound_msg = CallAgentFunctionMessage(
            version=cast(Any, version) if version is not None else cast(Any, "1.0"),
            callAgentFunction=CallAgentFunction(
                surfaceId=surface_id,
                functionCallId=call_id,
                callFunction=call,
            ),
        ).model_dump(by_alias=True, exclude_none=True, exclude_unset=True)

        loop = self._get_or_create_loop()
        future: asyncio.Future[Any] = loop.create_future()
        timer_handle = self._create_timeout_timer(
            call_id, call.call, effective_timeout, loop
        )
        pending = self._register_pending_call(
            call_id, future, timer_handle, surface_id=surface_id
        )
        self._send_outbound_message(outbound_msg, call_id, pending, loop)
        return future

    def _emit_outbound_response(self, response: dict[str, Any]) -> dict[str, Any]:
        """Emits an outbound renderer function response message to the listener if registered."""
        if self.outbound_listener:
            try:
                res = self.outbound_listener(response)
                if inspect.isawaitable(res):
                    try:
                        loop = asyncio.get_running_loop()
                        task = loop.create_task(cast(Any, res))

                        def _on_listener_done(t: asyncio.Task[Any]) -> None:
                            if not t.cancelled():
                                exc = t.exception()
                                if exc is not None:
                                    logger.error(
                                        "Unhandled exception in async outbound"
                                        " listener: %s",
                                        exc,
                                    )

                        task.add_done_callback(_on_listener_done)
                    except RuntimeError:
                        asyncio.run(cast(Any, res))
            except Exception as exc:
                logger.error("Error in outbound listener: %s", exc)
        return response

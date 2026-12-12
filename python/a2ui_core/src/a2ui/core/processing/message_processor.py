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
import copy
from dataclasses import dataclass
import inspect
import logging
from collections.abc import Mapping, Sequence
from typing import Any, Callable, Optional, TypeVar, Union, cast

logger = logging.getLogger(__name__)

T = TypeVar("T")

from ..common import is_at_least_version, to_protocol_version
from ..common.events import EventSource
from .adapters import is_catalog_version_compatible
from ..state import (
    AgentFunctionCall,
    AgentFunctionCaller,
    ComponentModel,
    SurfaceGroupModel,
    SurfaceModel,
)
from ..state.surface_model import _check_max_agent_call_cache_entries
from ..state.validation_helpers import RELAXED_PATH_PATTERN
from ..validation import (
    PayloadValidator,
    ValidationConfig,
    STRICT_VALIDATION,
)
from ..validation.payload_validator import (
    check_renderer_may_call,
    nested_call_runs_in_catalog,
    rebase_function_error_details,
)
from ..catalog import (
    CatalogApi,
    get_custom_envelope_properties,
    get_declared_component_properties,
    is_component_checkable,
    is_system_function_name,
)
from ..common.metadata import validate_metadata
from ..exceptions import (
    A2uiCatalogError,
    A2uiError,
    A2uiErrorDetail,
    A2uiIntegrityError,
    A2uiRpcError,
    A2uiValidationError,
    RpcErrorCode,
)

from ..schema import (
    AgentToRendererMessage,
    AgentToRendererMessagePayload,
    ProtocolVersion,
)
from ..schema.v1_0 import (
    AgentFunctionResponseMessage,
    CallAgentFunction,
    CallAgentFunctionMessage,
    CallRendererFunction,
    CallRendererFunctionMessage,
    FunctionResponse,
    FunctionResponseError,
    RendererFunctionResponseMessage,
)
from ..schema.v1_0.common_types import FunctionCall
from .adapters import VersionAdapterFactory
from .execution_context import ExecutionContext
from .format_pydantic_error import to_json_pointer
from .message_error_mapper import (
    extract_envelope_error_context,
    map_error_to_renderer_message,
)
from .operations import (
    InternalAgentFunctionResponseOp,
    InternalCallRendererFunctionOp,
    InternalCreateSurfaceOp,
    InternalDeleteSurfaceOp,
    InternalOperation,
    InternalUpdateComponentsOp,
    InternalUpdateDataModelOp,
)

from ..rpc import CallOptions, OutboundListener, RpcHandler
from ..resolution.data_context import DataContext
from ..security._basic_catalog_url_properties import BASIC_CATALOG_IDS
from ..security.url_security_policy import (
    DEFAULT_URL_SECURITY_POLICY,
    UrlCheckInfo,
    UrlSecurityPolicy,
    apply_url_security_policy,
)

PendingAgentCallCallback = Callable[[Any, Optional[dict[str, Any]]], None]


class _CatalogVersionMismatchError(A2uiCatalogError, A2uiValidationError):
    """Catalog protocol version mismatch error compatible with both CatalogError and ValidationError."""


@dataclass
class MessageProcessorOptions:
    """Options for configuring a MessageProcessor instance.

    Attributes:
        validation_config: Validation configuration to enforce on messages, or None.
        outbound_listener: Listener callback for outbound messages dispatched by RPC.
        default_timeout_ms: Default timeout in milliseconds for async RPC calls.
        error_handler: Optional callback invoked when a processing error is mapped.
        report_errors_only: When True, process_messages suppresses raising A2uiError after reporting.
        max_agent_call_cache_entries: The most settled agent function call
            answers each surface keeps (evicting the oldest first).
        url_security_policy: Decides which URLs components and functions may
            load, open, or embed on every surface this processor creates.
            Defaults to `PermissiveUrlSecurityPolicy`, which applies only the
            built-in baseline checks.
    """

    validation_config: ValidationConfig | None = None
    outbound_listener: OutboundListener | None = None
    default_timeout_ms: float = 30000.0
    error_handler: Callable[[dict[str, Any]], None] | None = None
    report_errors_only: bool = False
    max_agent_call_cache_entries: int = 256
    url_security_policy: UrlSecurityPolicy | None = None


@dataclass
class CapabilitiesOptions:
    """Options for generating renderer capabilities.

    Attributes:
        versions: Sequence of protocol versions to generate capabilities for.
            Defaults to [ProtocolVersion.V0_9].
        include_inline_catalogs: Whether full definitions of all catalogs will be included inline.
    """

    versions: Sequence[ProtocolVersion | str]
    include_inline_catalogs: bool = False
    component_envelope_ref: str | None = None


def _version_label(version: ProtocolVersion | str) -> str:
    """Returns a protocol version as a 'vX.Y' label, or as given if unknown."""
    try:
        return to_protocol_version(version).value
    except ValueError:
        return str(version)


def _merge_validation_errors(
    first: A2uiValidationError, second: A2uiValidationError
) -> A2uiValidationError:
    """Combines two validation errors without repeating a detail.

    Both passes over an update can report the same detail (path, code and
    message), such as a bad identifier in a call that runs in another
    catalog. Such a detail is kept once, where it first appears. When
    `second` repeats some of `first`'s details, its message is rebuilt from
    the details it adds, and left out if it adds none.
    """
    seen: set[tuple[str, str, str]] = set()
    details: list[A2uiErrorDetail] = []
    added: list[A2uiErrorDetail] = []
    for idx, detail in enumerate([*first.details, *second.details]):
        key = (detail.path, detail.code, detail.message)
        if key in seen:
            continue
        seen.add(key)
        details.append(detail)
        if idx >= len(first.details):
            added.append(detail)
    if len(added) == len(second.details):
        message = f"{first}\n{second}"
    elif added:
        lines = "\n".join(f"{detail.path}: {detail.message}" for detail in added)
        message = f"{first}\nValidation failed for component:\n{lines}"
    else:
        message = str(first)
    return A2uiValidationError(
        message,
        details=details,
        code=first.code or second.code,
        path=first.path or second.path,
        surface_id=first.surface_id or second.surface_id,
        function_call_id=first.function_call_id or second.function_call_id,
    )


class _ReadOnlyCatalogSequence(Sequence[CatalogApi]):
    """Read-only view over a processor's mutable catalog list."""

    def __init__(self, catalogs: list[CatalogApi]) -> None:
        self._catalogs = catalogs

    def __len__(self) -> int:
        return len(self._catalogs)

    def __getitem__(self, index: int | slice) -> Any:
        return self._catalogs[index]


class MessageProcessor:
    """Core processor for handling A2UI messages, updating state, and executing operations."""

    def __init__(
        self,
        catalogs: Sequence[CatalogApi] | None = None,
        action_handler: Callable[[dict[str, Any]], None] | None = None,
        options: MessageProcessorOptions | None = None,
    ) -> None:
        """Initializes a MessageProcessor with component catalogs and options.

        Args:
            catalogs: Sequence of component and function catalogs for resolution.
            action_handler: Optional callback invoked when UI actions trigger.
            options: Optional configuration options including validation rules.

        Raises:
            ValueError: If catalogs is empty or None, or
                `options.max_agent_call_cache_entries` isn't a positive
                integer.
        """
        if not catalogs:
            raise ValueError("At least one catalog must be provided.")
        # A list of its own, which add_catalog appends to, so the sequence
        # passed in is not changed.
        self._catalogs = list(catalogs)
        self.model = SurfaceGroupModel()
        opts = options or MessageProcessorOptions()
        self.validation_config = opts.validation_config
        self.outbound_listener = opts.outbound_listener
        self.error_handler = opts.error_handler
        self.report_errors_only = opts.report_errors_only
        self.max_agent_call_cache_entries = _check_max_agent_call_cache_entries(
            opts.max_agent_call_cache_entries
        )
        self.url_security_policy: UrlSecurityPolicy = (
            opts.url_security_policy
            if opts.url_security_policy is not None
            else DEFAULT_URL_SECURITY_POLICY
        )
        self.rpc = RpcHandler(
            catalogs=_ReadOnlyCatalogSequence(self._catalogs),
            outbound_listener=opts.outbound_listener,
            default_timeout_ms=opts.default_timeout_ms,
            url_security_policy=self.url_security_policy,
        )
        self.model.on_surface_deleted.subscribe(self.rpc.cancel_surface_calls)
        if action_handler:
            self.model.on_action.subscribe(action_handler)
        if self.error_handler:
            self.model.on_error.subscribe(self.error_handler)

    @property
    def catalogs(self) -> list[CatalogApi]:
        """The catalogs the processor holds, in priority order.

        These are the catalogs it was created with, then the ones `add_catalog`
        added. The list is a copy, so changing it does not change the processor.
        """
        return list(self._catalogs)

    def add_catalog(self, catalog: CatalogApi) -> None:
        """Adds a catalog to the ones this processor holds.

        `createSurface` messages, renderer function calls and
        `get_renderer_capabilities` see the catalog from this call on. Surfaces
        created before the call keep the catalogs they were created with.

        Args:
            catalog: The catalog to add.

        Raises:
            A2uiCatalogError: If the processor already holds a catalog with the
                same ID.
        """
        if any(c.catalog_id == catalog.catalog_id for c in self._catalogs):
            raise A2uiCatalogError(f"Catalog already registered: {catalog.catalog_id}")
        # The RPC handler holds this same list, so it is updated in place.
        self._catalogs.append(catalog)

    def _extract_operations(
        self, messages: AgentToRendererMessagePayload
    ) -> list[InternalOperation]:
        """Resolves adapter and extracts operations from payload or raw operation."""
        if isinstance(messages, InternalOperation):
            return [messages]
        adapter = VersionAdapterFactory.resolve_from_payload(messages)
        return adapter.extract_operations(messages)

    def _handle_processing_error(
        self, err: A2uiError, raw_messages: Any
    ) -> dict[str, Any]:
        """Maps an A2uiError to a renderer error message and dispatches it."""
        ctx = extract_envelope_error_context(raw_messages)
        renderer_msg = map_error_to_renderer_message(err, ctx)
        err_payload = renderer_msg.get("error", {})
        if err.code is None:
            err.code = err_payload.get("code")
        if err.surface_id is None:
            err.surface_id = err_payload.get("surfaceId")
        if err.path is None and "path" in err_payload:
            err.path = err_payload.get("path")
        if err.function_call_id is None and "functionCallId" in err_payload:
            err.function_call_id = err_payload.get("functionCallId")

        surf_id = err_payload.get("surfaceId")
        if surf_id:
            surface = self.model.get_surface(surf_id)
            if surface is not None:
                surface.dispatch_error(dict(err_payload))

        self.model.emit_error(renderer_msg)
        if self.outbound_listener is not None:
            self.outbound_listener(renderer_msg)
        return renderer_msg

    def process_messages(
        self,
        messages: AgentToRendererMessagePayload,
        context: ExecutionContext | None = None,
    ) -> None:
        """Accepts a list of parsed JSON messages and executes state operations in order synchronously."""
        try:
            for op in self._extract_operations(messages):
                self.process_operation(op, context)
        except A2uiError as err:
            self._handle_processing_error(err, messages)
            if not self.report_errors_only:
                raise

    def process_messages_with_errors(
        self,
        messages: AgentToRendererMessagePayload,
        context: ExecutionContext | None = None,
    ) -> list[dict[str, Any]]:
        """Processes messages and returns a list of mapped renderer error messages instead of raising."""
        try:
            for op in self._extract_operations(messages):
                self.process_operation(op, context)
        except A2uiError as err:
            return [self._handle_processing_error(err, messages)]
        return []

    async def process_messages_async(
        self,
        messages: AgentToRendererMessagePayload,
        context: ExecutionContext | None = None,
    ) -> list[dict[str, Any]]:
        """Asynchronously processes messages, executing RPC calls and returning all produced responses."""
        responses: list[dict[str, Any]] = []
        for op in self._extract_operations(messages):
            resp = await self.process_operation_async(op, context)
            if resp is not None:
                responses.append(resp)
        return responses

    async def process_operation_async(
        self,
        op: InternalOperation,
        context: ExecutionContext | None = None,
    ) -> dict[str, Any] | None:
        """Executes a single internal operation asynchronously, returning a response dict if RPC call, else None."""
        if isinstance(op, InternalCallRendererFunctionOp):
            is_user_activated = (
                getattr(context, "is_user_activated", False) if context else False
            )
            data_context = self._resolve_rpc_data_context(op)
            call_msg = CallRendererFunctionMessage(
                version=cast(Any, op.version),
                call_renderer_function=CallRendererFunction(  # type: ignore[call-arg]
                    functionCallId=op.function_call_id,
                    # Optional fields stay absent when unset: SpecBaseModel
                    # rejects explicit nulls.
                    callFunction=FunctionCall(  # type: ignore[call-arg]
                        call=op.call,
                        args=op.args,
                        **({"catalogId": op.catalog_id} if op.catalog_id else {}),
                    ),
                    **(
                        {"surfaceId": op.surface_id}
                        if op.surface_id is not None
                        else {}
                    ),
                ),
            )
            return await self.rpc.handle_call_renderer_function_async(
                call_msg,
                context=data_context,
                is_user_activated=is_user_activated or op.is_user_activated,
            )
        self.process_operation(op, context)
        return None

    def call_agent_function(
        self,
        surface_id: str,
        call: FunctionCall,
        options: CallOptions | None = None,
    ) -> asyncio.Future[Any]:
        """Invokes a remote function on the server agent using RpcHandler."""
        return self.rpc.call_agent_function(
            surface_id=surface_id,
            call=call,
            options=options,
        )

    def _resolve_catalog(self, catalog_id: str | None = None) -> Any | None:
        """Resolves a catalog by catalog_id, or returns None if catalog_id is None or not found."""
        return self.rpc.resolve_catalog(catalog_id)

    def _agent_function_caller(
        self, surface: SurfaceModel, version: str
    ) -> AgentFunctionCaller:
        """Builds the caller that sends a surface's agent function calls.

        Each call is dispatched as a `callAgentFunction` message through the
        processor's `RpcHandler`, naming the catalog the call resolved to.
        A call made after the surface was deleted, such as one from an action
        that resumes later, is not sent: it fails with `CANCELLED`.
        """
        surface_id = surface.id

        def _call(call: AgentFunctionCall) -> asyncio.Future[Any]:
            if self.model.get_surface(surface_id) is not surface:
                raise A2uiRpcError(
                    f"Pending calls for surface '{surface_id}' were cancelled.",
                    code=RpcErrorCode.CANCELLED.value,
                )
            return self.rpc.call_agent_function(
                surface_id,
                FunctionCall(  # type: ignore[call-arg]
                    call=call.call,
                    catalogId=call.catalog_id,
                    args=call.args,
                ),
                CallOptions(version=version),
            )

        return _call

    @classmethod
    def _generate_v09_inline_catalog(
        cls,
        catalog: Any,
        component_envelope_ref: str = "common_types.json#/$defs/ComponentCommon",
    ) -> dict[str, Any]:
        """Generates a pre-1.0 inline catalog dictionary."""
        components: dict[str, Any] = {}
        raw_components = getattr(catalog, "components", {}) or {}
        resolve_component = getattr(catalog, "resolved_component_schema", None)
        for name, comp in raw_components.items():
            s = (
                resolve_component(name)
                if callable(resolve_component)
                else getattr(comp, "schema", None)
            )
            if isinstance(s, type) and hasattr(s, "model_json_schema"):
                s = s.model_json_schema()
            s_dict = copy.deepcopy(s) if isinstance(s, dict) else {}
            props = dict(s_dict.get("properties") or {})
            props.pop("id", None)
            props.pop("component", None)
            req = [
                r for r in s_dict.get("required") or [] if r not in ("id", "component")
            ]
            components[name] = {
                "allOf": [
                    {"$ref": component_envelope_ref},
                    {
                        "properties": {
                            "component": {"const": name},
                            **props,
                        },
                        "required": ["component", *req],
                    },
                ]
            }

        functions: list[dict[str, Any]] = []
        raw_functions = getattr(catalog, "functions", {}) or {}
        resolve_function = getattr(catalog, "resolved_function_schema", None)
        for name, fn in raw_functions.items():
            s = (
                resolve_function(name)
                if callable(resolve_function)
                else getattr(fn, "schema", None)
            )
            if isinstance(s, type) and hasattr(s, "model_json_schema"):
                s = s.model_json_schema()
            s_dict = copy.deepcopy(s) if isinstance(s, dict) else {}
            if "parameters" in s_dict and isinstance(s_dict["parameters"], dict):
                params = s_dict["parameters"]
            elif (
                "properties" in s_dict
                and isinstance(s_dict["properties"], dict)
                and "args" in s_dict["properties"]
                and isinstance(s_dict["properties"]["args"], dict)
            ):
                params = s_dict["properties"]["args"]
            else:
                params = s_dict or {
                    "type": "object",
                    "properties": {},
                }
            fn_entry: dict[str, Any] = {
                "name": name,
            }
            desc = getattr(fn, "description", None) or s_dict.get("description")
            if isinstance(desc, str) and desc:
                fn_entry["description"] = desc
            fn_entry["returnType"] = getattr(fn, "return_type", None) or s_dict.get(
                "returnType", "any"
            )
            fn_entry["parameters"] = params
            functions.append(fn_entry)

        raw_theme = getattr(catalog, "resolved_theme_schema", None) or getattr(
            catalog, "theme_schema", None
        )
        theme: dict[str, Any] | None = None
        if isinstance(raw_theme, dict) and raw_theme:
            theme = raw_theme["properties"] if "properties" in raw_theme else raw_theme

        result: dict[str, Any] = {
            "catalogId": getattr(catalog, "catalog_id", ""),
        }
        if components:
            result["components"] = components
        if functions:
            result["functions"] = functions
        if theme:
            result["theme"] = theme
        return result

    @classmethod
    def _generate_inline_catalog(cls, catalog: Any) -> dict[str, Any] | None:
        """Generates a v1.0 inline catalog from the catalog's `to_json` document.

        The document gets the `catalogId` and the bare semantic version
        `protocolVersion` (`1.0`, not `v1.0`) that `catalog_definition.json`
        expects, even when the source document did not declare them, since an
        undeclared `protocolVersion` reads as `0.9`. Matches web_core.

        Returns:
            The inline catalog, or None if the catalog has no `to_json` or it
            does not return a mapping.
        """
        to_json = getattr(catalog, "to_json", None)
        if not callable(to_json):
            return None
        raw_document = to_json()
        if not isinstance(raw_document, Mapping):
            return None
        # A shallow copy, so a catalog that hands out its own dict keeps it.
        document = dict(raw_document)
        catalog_id = getattr(catalog, "catalog_id", None)
        if catalog_id is not None and not callable(catalog_id):
            document["catalogId"] = catalog_id
        version = document.get("protocolVersion")
        if not isinstance(version, str) or not version.strip():
            version = None
            raw_version = getattr(catalog, "protocol_version", None)
            if raw_version is not None and not callable(raw_version):
                try:
                    version = to_protocol_version(raw_version).value
                except (TypeError, ValueError):
                    version = str(raw_version)
        if version is not None:
            version = version.strip()
            if version[:1] in ("v", "V") and version[1:2].isdigit():
                version = version[1:]
        if version:
            document["protocolVersion"] = version
        else:
            document.pop("protocolVersion", None)
        return document

    def get_renderer_capabilities(
        self,
        options: CapabilitiesOptions,
    ) -> dict[str, Any]:
        """Generates renderer capabilities dictionary keyed by protocol version(s).

        Args:
            options: Configuration options for capability generation.

        Returns:
            Renderer capabilities dictionary.
        """
        if not options or not options.versions:
            raise A2uiValidationError(
                "At least one protocol version must be provided in"
                " CapabilitiesOptions to generate renderer capabilities."
            )

        effective_versions = options.versions
        effective_include_inline = options.include_inline_catalogs
        envelope_ref = (
            options.component_envelope_ref or "common_types.json#/$defs/ComponentCommon"
        )

        capabilities: dict[str, Any] = {}
        for ver in effective_versions:
            if not ver:
                continue
            ver_str = ver.value if isinstance(ver, ProtocolVersion) else str(ver)
            version_caps: dict[str, Any] = {
                "supportedCatalogIds": [
                    cat_id
                    for c in self._catalogs
                    if (cat_id := getattr(c, "catalog_id", None)) is not None
                ]
            }
            if effective_include_inline:
                inline_catalogs: list[dict[str, Any]] = []
                for c in self._catalogs:
                    if is_at_least_version(ver_str, ProtocolVersion.V1_0):
                        inline = self._generate_inline_catalog(c)
                        if inline is not None:
                            inline_catalogs.append(inline)
                    else:
                        inline_catalogs.append(
                            self._generate_v09_inline_catalog(c, envelope_ref)
                        )
                version_caps["inlineCatalogs"] = inline_catalogs
            capabilities[ver_str] = version_caps

        return capabilities

    def get_renderer_data_model(
        self, version: str | ProtocolVersion | None = None
    ) -> dict[str, Any] | None:
        """Aggregates active renderer data models for sync metadata.

        If version is provided, returns data models only for surfaces compatible with that version.
        If version is omitted:
          - Automatically derives the protocol version from the active surface(s) with send_data_model.
          - If active surfaces have conflicting protocol versions, raises A2uiValidationError.

        Args:
            version: Optional target protocol version to filter surfaces.

        Returns:
            Renderer data model dictionary, or None if no matching surfaces exist.
        """
        enabled_surfaces = [
            s for s in self.model.surfaces.values() if s.send_data_model
        ]
        if not enabled_surfaces:
            return None

        if version is not None:
            ver_str = (
                version.value if isinstance(version, ProtocolVersion) else str(version)
            )
            surfaces = {}
            for surface in enabled_surfaces:
                surface_ver = surface.protocol_version
                if not surface_ver or is_catalog_version_compatible(
                    surface_ver, ver_str
                ):
                    surfaces[surface.id] = surface.data_model.get("/")
            if not surfaces:
                return None
            return {"version": ver_str, "surfaces": surfaces}

        versions_set = {
            _version_label(s.protocol_version)
            for s in enabled_surfaces
            if s.protocol_version
        }

        if len(versions_set) > 1:
            raise A2uiValidationError(
                "Multiple protocol versions detected among active surfaces:"
                f" {sorted(versions_set)}. Specify a target protocol version in"
                " get_renderer_data_model(version)."
            )

        ver_str = next(iter(versions_set)) if versions_set else "1.0"
        surfaces = {s.id: s.data_model.get("/") for s in enabled_surfaces}
        return {"version": ver_str, "surfaces": surfaces}

    def process_operation(
        self,
        op: InternalOperation,
        context: ExecutionContext | None = None,
    ) -> None:
        """Executes a single canonical internal state operation.

        A `validation_config` in `context` replaces the processor's own while
        this operation is checked and applied.
        """
        call_config = context.validation_config if context is not None else None
        config = call_config if call_config is not None else self.validation_config
        self._process_operation(op, context, config)

    def _process_operation(
        self,
        op: InternalOperation,
        context: ExecutionContext | None,
        validation_config: ValidationConfig | None,
    ) -> None:
        """Executes a single operation under `validation_config`."""
        try:
            if isinstance(op, InternalCreateSurfaceOp):
                self._process_create_surface_op(op, validation_config)
            elif isinstance(op, InternalDeleteSurfaceOp):
                # Deleting the surface cancels its pending agent calls, through
                # the on_surface_deleted subscription.
                self.model.delete_surface(op.surface_id)
            elif isinstance(op, InternalUpdateComponentsOp):
                self._process_update_components_op(op, validation_config)
            elif isinstance(op, InternalUpdateDataModelOp):
                self._process_update_data_model_op(op)
            elif isinstance(op, InternalCallRendererFunctionOp):
                self._process_call_renderer_function_op(op, context)
            elif isinstance(op, InternalAgentFunctionResponseOp):
                self._process_agent_function_response_op(op)
        except A2uiError as err:
            if err.surface_id is None:
                err.surface_id = getattr(op, "surface_id", None)
            if err.function_call_id is None:
                err.function_call_id = getattr(op, "function_call_id", None)
            raise
        return None

    def _resolve_rpc_data_context(
        self, op: InternalCallRendererFunctionOp
    ) -> DataContext | None:
        """Resolves the DataContext for an inbound callRendererFunction operation."""
        if op.surface_id is not None:
            surface = self.model.get_surface(op.surface_id)
            return DataContext(surface=surface, path="/") if surface else None

        target_catalog = cast(Any, self._resolve_catalog(op.catalog_id))
        if target_catalog is None:
            return None

        available_catalogs = {
            getattr(cat, "catalog_id", f"cat_{i}"): cat
            for i, cat in enumerate(self._catalogs)
        }
        fallback_surface = SurfaceModel(
            surface_id=f"_rpc_fallback_{op.function_call_id or 'default'}",
            default_catalog=target_catalog,
            available_catalogs=available_catalogs,
            max_agent_call_cache_entries=self.max_agent_call_cache_entries,
            url_security_policy=self.url_security_policy,
        )
        return DataContext(surface=fallback_surface, path="/")

    def _process_call_renderer_function_op(
        self,
        op: InternalCallRendererFunctionOp,
        context: ExecutionContext | None = None,
    ) -> None:
        """Processes an inbound callRendererFunction operation synchronously."""
        is_user_activated = (
            getattr(context, "is_user_activated", False) if context else False
        )
        data_context = self._resolve_rpc_data_context(op)
        call_msg = CallRendererFunctionMessage(
            version=cast(Any, op.version),
            call_renderer_function=CallRendererFunction(  # type: ignore[call-arg]
                functionCallId=op.function_call_id,
                callFunction=FunctionCall(  # type: ignore[call-arg]
                    call=op.call,
                    args=op.args,
                    **({"catalogId": op.catalog_id} if op.catalog_id else {}),
                ),
                **({"surfaceId": op.surface_id} if op.surface_id is not None else {}),
            ),
        )
        try:
            self.rpc.handle_call_renderer_function(
                call_msg,
                context=data_context,
                is_user_activated=is_user_activated or op.is_user_activated,
            )
        except Exception as err:
            logger.error(
                "Unhandled error in callRendererFunction (%s): %s", op.call, err
            )

    def _process_agent_function_response_op(
        self, op: InternalAgentFunctionResponseOp
    ) -> None:
        """Processes an inbound agentFunctionResponse from the agent."""
        msg_dict = {
            "version": op.version,
            "agentFunctionResponse": {
                "functionCallId": op.function_call_id,
                "value": op.value,
                "error": op.error,
            },
        }
        self.rpc.handle_agent_function_response(msg_dict)

    def _process_create_surface_op(
        self,
        op: InternalCreateSurfaceOp,
        validation_config: ValidationConfig | None,
    ) -> None:
        """Processes a createSurface operation, validating catalog and theme compatibility."""
        surface_id = op.surface_id
        catalog_id = op.catalog_id
        theme = op.theme or {}
        send_data_model = op.send_data_model

        msg_version = op.version or getattr(self, "version", None)
        # From v1.0 the default catalog is optional: a surface that names none
        # has none, and every component and function call on it names its own.
        no_default_catalog = (
            catalog_id is None
            and msg_version is not None
            and is_at_least_version(
                to_protocol_version(msg_version), ProtocolVersion.V1_0
            )
        )
        surface_catalog: Any
        if no_default_catalog:
            surface_catalog = None
        elif catalog_id is None and self._catalogs:
            # Before v1.0, fall back to the first catalog.
            surface_catalog = self._catalogs[0]
        else:
            surface_catalog = cast(Any, self._resolve_catalog(catalog_id))
        if not surface_catalog and not no_default_catalog:
            if catalog_id is not None:
                raise A2uiCatalogError(
                    f"Catalog not found: {catalog_id}", surface_id=surface_id
                )
            raise A2uiCatalogError(
                "No default catalog available for surface.",
                surface_id=surface_id,
            )

        if self.model.get_surface(surface_id):
            raise A2uiIntegrityError(
                f"Surface {surface_id} already exists.", surface_id=surface_id
            )

        if theme and surface_catalog is not None:
            self._validate_surface_theme(
                surface_id, surface_catalog, theme, validation_config
            )
        theme, blocked_icon_url = self._sanitize_theme_icon_url(
            theme, surface_catalog, surface_id
        )

        surface_proto_ver = getattr(surface_catalog, "protocol_version", None) or (
            to_protocol_version(msg_version)
            if no_default_catalog and msg_version
            else None
        )
        if (
            surface_catalog is not None
            and surface_proto_ver
            and msg_version
            and not is_catalog_version_compatible(surface_proto_ver, msg_version)
        ):
            cat_name = catalog_id or getattr(surface_catalog, "catalog_id", "unknown")
            raise _CatalogVersionMismatchError(
                f"Surface '{surface_id}' catalog '{cat_name}' specification version"
                f" ({surface_proto_ver}) does not match message protocol version"
                f" ({msg_version}).",
                surface_id=surface_id,
            )

        matching_available_catalogs = {
            getattr(cat, "catalog_id", f"cat_{i}"): cat
            for i, cat in enumerate(self._catalogs)
            if is_catalog_version_compatible(
                getattr(cat, "protocol_version", None),
                surface_proto_ver,
            )
        }
        new_surface = SurfaceModel(
            surface_id=surface_id,
            default_catalog=surface_catalog,
            available_catalogs=matching_available_catalogs,
            theme=theme,
            send_data_model=send_data_model,
            protocol_version=surface_proto_ver,
            metadata=op.metadata,
            max_agent_call_cache_entries=self.max_agent_call_cache_entries,
            url_security_policy=self.url_security_policy,
        )
        if op.root:
            new_surface.root_id = op.root
        # From v1.0, a function the renderer does not implement runs on the
        # agent. Without an outbound listener there is no way to reach it, so
        # such calls keep failing locally.
        if (
            self.rpc.outbound_listener is not None
            and surface_proto_ver
            and is_at_least_version(surface_proto_ver, ProtocolVersion.V1_0)
        ):
            new_surface.agent_function_caller = self._agent_function_caller(
                new_surface, _version_label(surface_proto_ver)
            )
        self.model.add_surface(new_surface)
        if blocked_icon_url is not None:
            # Reports the blocked URL on the new surface's warning stream.
            new_surface._report_blocked_url(  # pylint: disable=protected-access
                blocked_icon_url,
                "media",
                UrlCheckInfo(
                    surface_id=surface_id,
                    catalog_id=getattr(surface_catalog, "catalog_id", None),
                    property_name="theme.iconUrl",
                ),
            )

        try:
            if op.data_model is not None:
                for key, value in op.data_model.items():
                    escaped_key = key.replace("~", "~0").replace("/", "~1")
                    path = f"/{escaped_key}"
                    try:
                        if key == "":
                            current_root = dict(new_surface.data_model.get("/") or {})
                            if value is None and is_at_least_version(
                                surface_proto_ver, ProtocolVersion.V1_0
                            ):
                                current_root.pop("", None)
                            else:
                                current_root[""] = value
                            new_surface.data_model.set("/", current_root)
                        else:
                            new_surface.data_model.set(path, value)
                    except A2uiError as err:
                        if err.path is None:
                            err.path = path
                        if err.surface_id is None:
                            err.surface_id = surface_id
                        raise

            if op.components is not None:
                self._process_update_components_op(
                    InternalUpdateComponentsOp(
                        surface_id=surface_id, components=op.components
                    ),
                    validation_config,
                )
        except Exception:
            self.model.delete_surface(surface_id)
            raise

    def _process_update_components_op(
        self,
        op: InternalUpdateComponentsOp,
        validation_config: ValidationConfig | None,
    ) -> None:
        """Processes an updateComponents operation, validating catalog and component consistency."""
        surface_id = op.surface_id
        surface = self.model.get_surface(surface_id)
        if not surface:
            raise A2uiIntegrityError(
                f"Surface not found for message: {surface_id}",
                surface_id=surface_id,
            )

        components = op.components
        if not isinstance(components, list):
            raise A2uiValidationError(
                "Components payload must be a list.",
                path="/components",
                surface_id=surface_id,
            )

        surface_at_least_v10 = bool(
            surface.protocol_version
            and is_at_least_version(surface.protocol_version, ProtocolVersion.V1_0)
        )
        new_component_models: list[ComponentModel] = []
        for comp_idx, comp in enumerate(components):
            comp_dict = (
                comp
                if isinstance(comp, dict)
                else (
                    comp.model_dump(by_alias=True, exclude_none=True)
                    if hasattr(comp, "model_dump")
                    else cast(dict[str, Any], comp)
                )
            )
            c_id = comp_dict.get("id")
            if not c_id:
                raise A2uiValidationError(
                    "Component update payload is missing an 'id' / missing required"
                    " 'id' field.",
                    path=f"/components/{comp_idx}/id",
                    surface_id=surface_id,
                )

            existing = surface.components_model.get(c_id)
            comp_type_raw = comp_dict.get("component")
            if not existing and not comp_type_raw:
                raise A2uiValidationError(
                    f"Cannot create component {c_id} without a type.",
                    path=f"/components/{comp_idx}/component",
                    surface_id=surface_id,
                )
            if surface_at_least_v10 and not comp_type_raw:
                # From v1.0 `component` is required on every component in
                # updateComponents (spec `Component` schema), so an update
                # cannot leave out the type of the component it replaces.
                raise A2uiValidationError(
                    f"Component {c_id} is missing the required 'component' field.",
                    details=[
                        A2uiErrorDetail(
                            path=f"components.{c_id}.component",
                            code="missing_field",
                            message="'component' is a required property",
                            surface_id=surface_id,
                        )
                    ],
                    path=f"/components/{comp_idx}/component",
                    surface_id=surface_id,
                )
            c_type = cast(str, comp_type_raw or (existing.type if existing else ""))

            comp_catalog: Any = None
            if not surface_at_least_v10:
                if existing and (not comp_type_raw or comp_type_raw == existing.type):
                    comp_catalog = existing.catalog
                elif surface.default_catalog is not None:
                    comp_catalog = surface.default_catalog
                else:
                    raise A2uiCatalogError(
                        f"Component {c_id} names no catalogId and surface"
                        f" {surface_id} has no default catalogId.",
                        surface_id=surface_id,
                    )

                declared_props = get_declared_component_properties(comp_catalog, c_type)
                for at_key in (
                    "@metadata",
                    "@catalogId",
                    "@accessibility",
                    "@checks",
                ):
                    if at_key in comp_dict and at_key not in declared_props:
                        raise A2uiValidationError(
                            f"Component '{c_id}' does not allow '{at_key}' before"
                            " v1.0.",
                            details=[
                                A2uiErrorDetail(
                                    path=f"components.{c_id}.{at_key}",
                                    code="extra_field",
                                    message=(
                                        "Additional properties are not allowed"
                                        f" ('{at_key}' was unexpected)"
                                    ),
                                    surface_id=surface_id,
                                )
                            ],
                            path=f"/components/{comp_idx}/{at_key}",
                            surface_id=surface_id,
                        )
                raw_metadata = None
                properties = {
                    k: v for k, v in comp_dict.items() if k not in ("id", "component")
                }
            else:
                has_at_cat = "@catalogId" in comp_dict
                has_bare_cat = "catalogId" in comp_dict
                default_custom_props = get_custom_envelope_properties(
                    surface.default_catalog, c_type
                )
                bare_cat_is_custom = (
                    has_bare_cat and "catalogId" in default_custom_props
                )

                if has_at_cat:
                    comp_cat_id = comp_dict["@catalogId"]
                    cat_id_key = "@catalogId"
                    # An explicit `null` names no catalog and is rejected below,
                    # rather than falling back to the surface default.
                    names_catalog = True
                elif has_bare_cat and not bare_cat_is_custom:
                    comp_cat_id = comp_dict["catalogId"]
                    cat_id_key = "catalogId"
                    names_catalog = True
                else:
                    comp_cat_id = None
                    cat_id_key = None
                    names_catalog = False

                if names_catalog:
                    if not isinstance(comp_cat_id, str):
                        # The spec types catalogId as a string. Ignoring a bad one
                        # would resolve the component to the surface default.
                        raise A2uiValidationError(
                            f"Component {c_id} has a non-string '{cat_id_key}'.",
                            details=[
                                A2uiErrorDetail(
                                    path=f"components.{c_id}.{cat_id_key}",
                                    code="type_mismatch",
                                    message=f"'{cat_id_key}' must be a string",
                                    surface_id=surface_id,
                                )
                            ],
                            path=f"/components/{comp_idx}/{cat_id_key}",
                            surface_id=surface_id,
                        )
                    # A component runs in a catalog its surface holds, so a
                    # catalog added after the surface was created is not found.
                    comp_catalog = surface.available_catalogs.get(comp_cat_id)
                    known = comp_catalog or self._resolve_catalog(comp_cat_id)
                    if has_at_cat and has_bare_cat:
                        check_cat = known or surface.default_catalog
                        if "catalogId" not in get_custom_envelope_properties(
                            check_cat, c_type
                        ):
                            raise A2uiValidationError(
                                f"Component '{c_id}' cannot specify both"
                                " '@catalogId' and legacy 'catalogId'.",
                                details=[
                                    A2uiErrorDetail(
                                        path=f"components.{c_id}.@catalogId",
                                        code="conflicting_properties",
                                        message=(
                                            f"Component '{c_id}' cannot specify"
                                            " both '@catalogId' and legacy"
                                            " 'catalogId'."
                                        ),
                                        surface_id=surface_id,
                                    )
                                ],
                                path=f"/components/{comp_idx}/@catalogId",
                                surface_id=surface_id,
                            )
                    if comp_catalog is None:
                        comp_ver = getattr(known, "protocol_version", None)
                        surface_ver = surface.protocol_version
                        if (
                            comp_ver
                            and surface_ver
                            and not is_catalog_version_compatible(comp_ver, surface_ver)
                        ):
                            raise A2uiCatalogError(
                                f"Component {c_id} catalog '{comp_cat_id}' has"
                                " different protocol version"
                                f" {_version_label(comp_ver)} than surface"
                                f" {surface_id} ({_version_label(surface_ver)}).",
                                surface_id=surface_id,
                            )
                        raise A2uiCatalogError(
                            f"Catalog not found: {comp_cat_id}",
                            surface_id=surface_id,
                        )
                elif surface.default_catalog is not None:
                    comp_catalog = surface.default_catalog
                else:
                    raise A2uiCatalogError(
                        f"Component {c_id} names no catalogId and surface"
                        f" {surface_id} has no default catalogId.",
                        surface_id=surface_id,
                    )

                custom_props = get_custom_envelope_properties(comp_catalog, c_type)
                if has_bare_cat and not has_at_cat and not bare_cat_is_custom:
                    # The bare `catalogId` routed the component (its schema in
                    # the default catalog declares none), so it is the mixin
                    # even if the target catalog declares a `catalogId` too.
                    custom_props = custom_props - {"catalogId"}
                for bare_key, at_key in (
                    ("metadata", "@metadata"),
                    ("catalogId", "@catalogId"),
                    ("accessibility", "@accessibility"),
                    ("checks", "@checks"),
                ):
                    if (
                        at_key in comp_dict
                        and bare_key in comp_dict
                        and bare_key not in custom_props
                    ):
                        raise A2uiValidationError(
                            f"Component '{c_id}' cannot specify both '{at_key}' and"
                            f" legacy '{bare_key}'.",
                            details=[
                                A2uiErrorDetail(
                                    path=f"components.{c_id}.{at_key}",
                                    code="conflicting_properties",
                                    message=(
                                        f"Component '{c_id}' cannot specify both"
                                        f" '{at_key}' and legacy '{bare_key}'."
                                    ),
                                    surface_id=surface_id,
                                )
                            ],
                            path=f"/components/{comp_idx}/{at_key}",
                            surface_id=surface_id,
                        )

                if "@metadata" in comp_dict:
                    raw_metadata = comp_dict["@metadata"]
                    meta_key: str | None = "@metadata"
                elif "metadata" in comp_dict and "metadata" not in custom_props:
                    raw_metadata = comp_dict["metadata"]
                    meta_key = "metadata"
                else:
                    raw_metadata = None
                    meta_key = None

                if meta_key is not None:
                    if raw_metadata is None:
                        raise A2uiValidationError(
                            f"Component '{c_id}' {meta_key} cannot be null.",
                            details=[
                                A2uiErrorDetail(
                                    path=f"components.{c_id}.{meta_key}",
                                    code="type_mismatch",
                                    message=f"'{meta_key}' must be an object",
                                    surface_id=surface_id,
                                )
                            ],
                            path=f"/components/{comp_idx}/{meta_key}",
                            surface_id=surface_id,
                        )
                    try:
                        validate_metadata(
                            raw_metadata,
                            context=f"component '{c_id}' metadata",
                        )
                    except A2uiValidationError as e:
                        raise A2uiValidationError(
                            str(e),
                            details=[
                                A2uiErrorDetail(
                                    path=f"components.{c_id}.{meta_key}",
                                    code="invalid_metadata",
                                    message=str(e),
                                    surface_id=surface_id,
                                )
                            ],
                            path=f"/components/{comp_idx}/{meta_key}",
                            surface_id=surface_id,
                        ) from e

                properties = {}
                is_checkable = is_component_checkable(comp_catalog, c_type)
                for k, v in comp_dict.items():
                    if k in ("id", "component", "@catalogId", "@metadata"):
                        continue
                    if k == "catalogId" and "catalogId" not in custom_props:
                        continue
                    if k == "metadata" and "metadata" not in custom_props:
                        continue
                    if k == "accessibility" and "accessibility" not in custom_props:
                        properties["@accessibility"] = v
                        continue
                    # A legacy bare `checks` is the Checkable mixin only on a
                    # checkable component that declares no `checks` of its own.
                    if k == "checks" and "checks" not in custom_props and is_checkable:
                        properties["@checks"] = v
                        continue
                    properties[k] = v

            new_comp = ComponentModel(
                c_id, c_type, comp_catalog, properties, metadata=raw_metadata
            )
            new_component_models.append(new_comp)

        # Catalog resolution errors are raised at once. Argument errors from
        # the nested-call pass are reported together with the component schema
        # errors, so neither hides the other.
        nested_error: A2uiValidationError | None = None
        if surface_at_least_v10:
            try:
                self._validate_nested_function_calls(
                    surface, new_component_models, validation_config
                )
            except A2uiValidationError as e:
                nested_error = e

        try:
            surface.components_model.validate_components_update(
                new_component_models,
                root_id=surface.root_id or "root",
                config=validation_config,
                surface_id=surface_id,
            )
        except A2uiValidationError as e:
            if nested_error is None:
                raise
            if type(e) is not A2uiValidationError:
                # A different kind of failure (e.g. integrity); the nested-call
                # errors come first, as they are found first.
                raise nested_error from None
            raise _merge_validation_errors(nested_error, e) from None
        if nested_error is not None:
            raise nested_error

        for new_comp in new_component_models:
            existing = surface.components_model.get(new_comp.id)
            if existing:
                if (
                    existing.type != new_comp.type
                    or existing.catalog is not new_comp.catalog
                ):
                    surface.components_model.replace_component(new_comp)
                else:
                    existing.apply_update(new_comp.properties, new_comp.metadata)
            else:
                surface.components_model.add_component(new_comp)
        surface.components_model.components_update_applied(new_component_models)

    def _validate_nested_function_calls(
        self,
        surface: SurfaceModel,
        components: list[ComponentModel],
        validation_config: ValidationConfig | None,
    ) -> None:
        """Checks each v1.0 nested function call against the catalog it runs in.

        A call runs in the catalog it names, or else in the surface default
        catalog, which need not be the catalog of the component that holds it.
        This pass resolves each call's catalog. It checks the arguments of the
        calls that run outside the component's catalog; component validation
        (`PayloadValidator.validate_component`) checks the others, as decided
        by `nested_call_runs_in_catalog`.
        Reserved `@` system functions belong to no catalog and are skipped,
        but the calls nested in their arguments are still checked.

        Runs before any state is mutated.

        Raises:
            A2uiCatalogError: If a call's catalog cannot be resolved. Raised
                even without a validation config, since the call could never
                run.
            A2uiValidationError: If a call has a non-string `catalogId`, or,
                when a validation config is set, if a call's arguments do not
                match its catalog's definition. Argument errors across the
                batch are reported together.
        """
        errors: list[A2uiErrorDetail] = []
        summaries: list[str] = []

        def visit(comp: ComponentModel, node: Any, path: str) -> None:
            if isinstance(node, list):
                for idx, item in enumerate(node):
                    visit(comp, item, f"{path}.{idx}")
                return
            if not isinstance(node, dict):
                return
            name = node.get("@call")
            if isinstance(name, str) and not is_system_function_name(name):
                self._validate_nested_function_call(
                    surface,
                    comp,
                    name,
                    node,
                    path,
                    errors,
                    summaries,
                    validation_config,
                )
            for key, value in node.items():
                visit(comp, value, f"{path}.{key}")

        for comp in components:
            for key, value in comp.properties.items():
                visit(comp, value, key)

        if errors:
            first_path = self._resolve_first_nested_call_error_path(errors, components)
            raise A2uiValidationError(
                "\n".join(summaries),
                details=errors,
                path=first_path,
                surface_id=surface.id,
            )

    def _sanitize_theme_icon_url(
        self, theme: Any, surface_catalog: Any, surface_id: str
    ) -> tuple[Any, str | None]:
        """Passes the basic catalog theme's `iconUrl` through the URL policy.

        A blocked URL is removed from the theme and returned for reporting,
        and a rewritten one (for example, through a media proxy) replaces the
        original.

        Returns:
            The theme to use, and the blocked `iconUrl`, if any.
        """
        catalog_id = getattr(surface_catalog, "catalog_id", None)
        if not isinstance(theme, dict):
            return theme, None
        theme_schema = getattr(
            surface_catalog, "resolved_theme_schema", None
        ) or getattr(surface_catalog, "theme_schema", None)
        theme_props = (
            theme_schema.get("properties") if isinstance(theme_schema, dict) else None
        )
        icon_prop = (
            theme_props.get("iconUrl") if isinstance(theme_props, dict) else None
        )
        icon_url_context: Any = None
        if isinstance(icon_prop, dict):
            icon_url_context = icon_prop.get("x-a2ui-url-context") or "media"
        elif catalog_id in BASIC_CATALOG_IDS:
            icon_url_context = "media"
        if not icon_url_context or icon_url_context == "none":
            return theme, None
        icon_url = theme.get("iconUrl")
        if not isinstance(icon_url, str):
            return theme, None
        allowed = apply_url_security_policy(
            self.url_security_policy,
            icon_url,
            icon_url_context,
            UrlCheckInfo(
                surface_id=surface_id,
                catalog_id=catalog_id,
                property_name="theme.iconUrl",
            ),
        )
        if allowed == icon_url:
            return theme, None
        if allowed is None:
            return {k: v for k, v in theme.items() if k != "iconUrl"}, icon_url
        return {**theme, "iconUrl": allowed}, None

    def _validate_surface_theme(
        self,
        surface_id: str,
        surface_catalog: Any,
        theme: Any,
        validation_config: ValidationConfig | None,
    ) -> None:
        """Validates a createSurface theme against the catalog schema."""
        try:
            PayloadValidator(
                catalog=surface_catalog,
                config=validation_config,
            ).validate_theme(theme)
        except Exception as e:
            details = e.details if isinstance(e, A2uiValidationError) else []
            err_path = (
                e.path if isinstance(e, A2uiValidationError) and e.path else "/theme"
            )
            raise A2uiValidationError(
                f"Validation failed for theme on surface '{surface_id}': {e}",
                details=details,
                path=err_path,
                surface_id=surface_id,
            ) from e

    @staticmethod
    def _resolve_first_nested_call_error_path(
        errors: list[A2uiErrorDetail], components: list[ComponentModel]
    ) -> str | None:
        """Resolves the JSON Pointer path of the first nested-call error detail."""
        for detail in errors:
            for c_idx, comp in enumerate(components):
                if detail.path.startswith(f"components.{comp.id}."):
                    return PayloadValidator._resolve_component_error_path(
                        detail.path, comp.id, c_idx
                    )
        return None

    def _validate_nested_function_call(
        self,
        surface: SurfaceModel,
        comp: ComponentModel,
        name: str,
        call: dict[str, Any],
        path: str,
        errors: list[A2uiErrorDetail],
        summaries: list[str],
        validation_config: ValidationConfig | None,
    ) -> None:
        """Resolves one nested call's catalog and checks the call.

        The call is a renderer call, so it may not call an `agentOnly`
        function, and its arguments must match the function's definition.

        Appends errors to `errors`, with paths rooted at the call's location
        in the component, and a line describing them to `summaries`. An empty
        `catalogId` names a catalog like any other string, so it does not fall
        back to the surface default.
        """
        comp_id = comp.id
        call_path = f"components.{comp_id}.{path}"
        catalog_id = call.get("catalogId")
        if catalog_id is not None and not isinstance(catalog_id, str):
            if validation_config is not None:
                # Component validation reports it.
                return
            summaries.append(
                f"Function call '{name}' in component '{comp_id}' has a"
                " non-string 'catalogId'."
            )
            errors.append(
                A2uiErrorDetail(
                    path=f"{call_path}.catalogId",
                    code="type_mismatch",
                    message="'catalogId' must be a string",
                    surface_id=surface.id,
                )
            )
            return
        subject = f"Function call '{name}' in component '{comp_id}'"
        try:
            catalog = surface.resolve_catalog(catalog_id, subject=subject)
        except A2uiCatalogError as err:
            known = (
                self._resolve_catalog(catalog_id) if catalog_id is not None else None
            )
            if known is not None and not is_catalog_version_compatible(
                getattr(known, "protocol_version", None), surface.protocol_version
            ):
                raise A2uiCatalogError(
                    f"Catalog '{catalog_id}' is not available on surface"
                    f" {surface.id}: its protocol version does not match the"
                    f" surface ({_version_label(surface.protocol_version or '')}).",
                    surface_id=surface.id,
                ) from None
            if err.surface_id is None:
                err.surface_id = surface.id
            raise

        if validation_config is None:
            return
        if nested_call_runs_in_catalog(
            catalog_id,
            comp.catalog.catalog_id,
            catalog_is_default=comp.catalog is surface.default_catalog,
        ):
            # Component validation checks this call against the component's
            # catalog.
            return
        try:
            check_renderer_may_call(catalog, name)
            PayloadValidator(catalog, config=validation_config).validate_function(
                name, call.get("args")
            )
        except A2uiValidationError as e:
            summaries.append(
                f"Validation failed for function call '{name}' in component"
                f" '{comp_id}': {e}"
            )
            errors.extend(rebase_function_error_details(e, name, call_path))

    def _process_update_data_model_op(self, op: InternalUpdateDataModelOp) -> None:
        surface_id = op.surface_id
        surface = self.model.get_surface(surface_id)
        if not surface:
            raise A2uiIntegrityError(
                f"Surface not found for message: {surface_id}",
                surface_id=surface_id,
            )

        if (
            op.path is not None
            and op.path != ""
            and (
                not op.path.startswith("/")
                or not RELAXED_PATH_PATTERN.fullmatch(op.path)
            )
        ):
            msg = (
                f"Invalid path syntax: '{op.path}' (path must be a valid RFC 6901"
                " JSON Pointer starting with '/')"
            )
            raise A2uiValidationError(
                msg,
                details=[
                    A2uiErrorDetail(
                        path="/path",
                        code="invalid_value",
                        message=msg,
                        surface_id=surface_id,
                    )
                ],
                path="/path",
                surface_id=surface_id,
            )

        path = op.path or "/"
        value = op.value
        try:
            surface.data_model.set(path, value)
        except A2uiError as err:
            if err.path is None:
                err.path = path
            if err.surface_id is None:
                err.surface_id = surface_id
            raise

    def dispose(self) -> None:
        """Disposes of all active surfaces and cancels pending RPC calls."""
        self.model.dispose()
        self.rpc.dispose()

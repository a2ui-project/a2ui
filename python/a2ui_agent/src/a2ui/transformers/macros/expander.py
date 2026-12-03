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

"""Stateless macro expander transforming catalog schemas and lowering messages."""

from __future__ import annotations

import asyncio
from collections.abc import Callable, Mapping, Sequence, Set as AbstractSet
import contextlib
import copy
from dataclasses import dataclass
import logging
from typing import Any, Literal

from a2ui.builder.core import ComponentBuilderNode
from a2ui.catalog_transformers import (
    CatalogMessageTransformer,
    ComponentPruningTransformer,
    FunctionPruningTransformer,
)
from a2ui.constants import CATALOG_COMPONENTS_KEY
from a2ui.core import (
    A2uiCatalogError,
    A2uiRecursionError,
    A2uiValidationError,
    Catalog,
    CatalogApi,
)
from a2ui.core.schema import AgentToRendererMessage, ProtocolVersion
from a2ui.parser import to_message_dicts
from a2ui.transformers.macros.macro import (
    MacroVersionFamily,
    _MacroMetadata,
    _MacroProtocolError,
    _normalize_version_family,
    _validate_v1_0_macro_name,
)
from a2ui.transformers.macros.processor import (
    _MacroProcessor,
    _is_standard_check_rule_sequence_type,
)
from a2ui.utils import to_version_number
from a2ui.utils.component_envelope import (
    ENVELOPE_MIXIN_NAMES,
    envelope_key,
    envelope_read_key,
    get_envelope_value,
    is_envelope_key,
)

logger = logging.getLogger(__name__)

_DEFAULT_MACRO_CATALOG_ID = "https://a2ui.org/catalogs/macros"


def _instance_envelope_value(
    comp: Mapping[str, Any],
    name: str,
    *,
    is_v1_0: bool,
    declared_params: Mapping[str, Any],
) -> Any:
    """Reads an envelope mixin property from a macro instance component.

    In v1.0 the `@`-prefixed key wins, and the bare key is the legacy fallback
    unless the macro declares a parameter of that name. Before v1.0 the bare key
    is the envelope property unless the macro declares a parameter of that name.

    Returns:
        The value, or None when the instance does not set the envelope property.
    """
    key = envelope_read_key(
        comp, name, at_least_v10=is_v1_0, custom_properties=declared_params
    )
    if key is None or (key == name and name in declared_params):
        return None
    return comp[key]


def _apply_envelope_fields(
    comp: dict[str, Any],
    *,
    declared_params: Mapping[str, Any],
    expanded_macro: list[dict[str, Any]],
    instance_id: str | None,
    protocol_version: str | None = None,
    checks_consumed_by_param: bool = False,
) -> None:
    """Propagates root envelope fields from a macro instance onto its expanded root.

    `accessibility` and `checks` propagate in every version and `metadata` from
    v1.0. In v1.0 they are written as `@accessibility`, `@checks` and
    `@metadata`. The instance's `catalogId` names the macro catalog, so it is
    never copied; v1.0 builder nodes carry their own explicit `@catalogId`. When
    `checks_consumed_by_param` is True, `@checks` was already bound to an
    optional `checks: Sequence[CheckRule]` macro parameter and is not duplicated
    onto the expanded root.
    """
    if not expanded_macro:
        return

    root_comp = expanded_macro[-1]
    if instance_id is not None:
        for item in reversed(expanded_macro):
            if item.get("id") == instance_id:
                root_comp = item
                break

    is_v1_0 = protocol_version == to_version_number(ProtocolVersion.V1_0)

    def read(name: str) -> Any:
        return _instance_envelope_value(
            comp, name, is_v1_0=is_v1_0, declared_params=declared_params
        )

    a11y = read("accessibility")
    if a11y is not None:
        a11y_key = envelope_key("accessibility", is_v1_0)
        a11y_copy = copy.deepcopy(a11y)
        if isinstance(root_comp.get(a11y_key), dict) and isinstance(a11y_copy, dict):
            root_comp[a11y_key] = {**root_comp[a11y_key], **a11y_copy}
        else:
            root_comp[a11y_key] = a11y_copy

    checks = None if checks_consumed_by_param else read("checks")
    if checks is not None:
        checks_key = envelope_key("checks", is_v1_0)
        checks_copy = copy.deepcopy(checks)
        if isinstance(root_comp.get(checks_key), list) and isinstance(
            checks_copy, list
        ):
            root_comp[checks_key] = [*root_comp[checks_key], *checks_copy]
        else:
            root_comp[checks_key] = checks_copy

    if not is_v1_0:
        return

    meta = read("metadata")
    if meta is not None:
        meta_key = envelope_key("metadata", is_v1_0)
        meta_copy = copy.deepcopy(meta)
        root_meta = root_comp.get(meta_key)
        if isinstance(root_meta, dict) and isinstance(meta_copy, dict):
            merged_meta = {**root_meta, **meta_copy}
            if isinstance(root_meta.get("extensions"), dict) and isinstance(
                meta_copy.get("extensions"), dict
            ):
                merged_meta["extensions"] = {
                    **root_meta["extensions"],
                    **meta_copy["extensions"],
                }
            root_comp[meta_key] = merged_meta
        else:
            root_comp[meta_key] = meta_copy


@dataclass(frozen=True, slots=True)
class _ExpansionContext:
    """Immutable per-body context threaded through recursive macro expansion."""

    surface_id: str | None
    batch_surface_catalog_id: str | None
    surface_in_batch: bool
    protocol_version: str | None
    is_v1_0: bool
    max_depth: int = 16
    # Raise on nested macro failures regardless of ``on_error`` (``expand_macro``).
    strict: bool = False


@dataclass(frozen=True, slots=True)
class _ResolvedInvocation:
    """Resolved macro invocation metadata and extracted arguments."""

    meta: _MacroMetadata
    name: str
    instance_id: str | None
    params: dict[str, Any]
    checks_consumed_by_param: bool = False


@dataclass
class _PreparedMessageBody:
    """Intermediate message body prepared for component expansion."""

    body_key: str
    body: dict[str, Any]
    body_modified: bool
    components: list[dict[str, Any]] | None
    ctx: _ExpansionContext


class MacroExpander(CatalogMessageTransformer):
    """Stateless transformer expanding composite macros into A2UI primitive subtrees.

    Acts as both a catalog transformer and a message transformer without holding
    per-session mutable state, so a single ``MacroExpander`` instance can be
    shared safely across concurrent requests:

    1. ``transform_catalogs``: Derives inference catalogs from transport
       catalogs (appending a standalone macro sidecar catalog in v1.0, or
       augmenting the sole catalog in place in v0.9).
    2. ``transform_to_inference_catalog``: Purely augments a single base catalog
       in place with synthesized macro component schemas.
    3. ``transform_to_transport``: Asynchronously and purely lowers outbound
       inference messages by expanding macro components into flat primitive
       ASTs (supporting both sync and ``async def`` macros, running sibling
       macros concurrently). In v1.0, generated builders carry explicit
       ``@catalogId`` and function ``catalogId`` attributes, and
       ``createSurface.catalogId`` pointing at this expander's macro catalog
       is stripped to produce a defaultless v1.0 surface.
    4. ``transform_to_inference``: Async identity pass-through.
    """

    def __init__(
        self,
        macros: Sequence[Callable[..., Any] | _MacroMetadata] | None = None,
        *,
        passthrough_components: Sequence[str] | None = None,
        passthrough_functions: Sequence[str] | None = None,
        catalog_id: str | None = None,
        protocol_version: str | ProtocolVersion | None = None,
        on_error: Literal["passthrough", "raise"] = "raise",
    ):
        """Initializes the stateless macro expander.

        Args:
            macros: Explicit sequence of macro functions decorated with @macro.
            passthrough_components: Optional sequence of component names from the
                source catalog(s) to pass through to the inference catalog(s).
                If None (default), all source catalog components pass through.
                Passing an empty sequence (``[]``) retains zero source catalog
                components.
            passthrough_functions: Optional sequence of function names from the
                source catalog(s) to pass through to the inference catalog(s).
                If None (default), all source catalog functions pass through.
                Passing an empty sequence (``[]``) prunes all source catalog
                functions (and in v1.0, when combined with
                ``passthrough_components=[]``, drops empty base catalogs from
                the inference catalog list).
            catalog_id: Optional catalog ID for this expander's macro catalog
                (defaults to ``"https://a2ui.org/catalogs/macros"`` via
                ``macro_catalog_id``). When explicitly set, unannotated
                components are expanded only when a ``createSurface`` in the
                same message batch sets ``catalogId == catalog_id``; in v1.0,
                components carrying ``@catalogId`` always match iff
                ``@catalogId == macro_catalog_id``. Applications combining
                multiple sidecar ``MacroExpander`` instances should pass
                distinct ``catalog_id`` URIs.
            protocol_version: Optional protocol version (e.g. ``"1.0"`` or
                ``"0.9.1"``) constraining this expander to a single A2UI
                protocol family.
            on_error: Error handling policy when expanding a macro fails at
                runtime: ``"raise"`` (default) raises ``A2uiValidationError``;
                ``"passthrough"`` logs the error and retains the unexpanded
                component.
        """
        if on_error not in ("passthrough", "raise"):
            raise ValueError(
                f"Invalid on_error policy {on_error!r}; expected 'passthrough' or"
                " 'raise'."
            )
        self.on_error: Literal["passthrough", "raise"] = on_error
        self.macros: list[_MacroMetadata] = []
        seen_names: set[str] = set()
        if macros:
            for m in macros:
                if isinstance(m, _MacroMetadata):
                    meta = m
                elif hasattr(m, "__a2ui_macro__"):
                    meta = getattr(m, "__a2ui_macro__")
                elif callable(m):
                    m_name = getattr(m, "__name__", type(m).__name__)
                    raise ValueError(
                        f"Callable '{m_name}' is not decorated with @macro."
                    )
                else:
                    raise TypeError(
                        "MacroExpander expected @macro-decorated callables,"
                        f" got {type(m).__name__}."
                    )
                if meta.name in seen_names:
                    raise A2uiValidationError(
                        f"Duplicate macro name {meta.name!r} registered in"
                        " MacroExpander."
                    )
                seen_names.add(meta.name)
                self.macros.append(meta)

        explicit_version_str = (
            to_version_number(protocol_version)
            if protocol_version is not None
            else None
        )
        detected_families: set[MacroVersionFamily] = {
            m.target_version for m in self.macros if m.target_version is not None
        }
        if explicit_version_str is not None:
            detected_families.add(_normalize_version_family(explicit_version_str))
        if len(detected_families) > 1:
            raise _MacroProtocolError(
                "MacroExpander cannot mix A2UI v0.9 and v1.0 macros or protocol"
                " versions."
            )
        self._target_family: MacroVersionFamily | None = next(
            iter(detected_families), None
        )
        self._explicit_protocol_version: str | None = explicit_version_str
        if self._target_family == "1.0":
            for m in self.macros:
                _validate_v1_0_macro_name(m.name)

        macro_map = {m.name: m for m in self.macros}
        self.processor = _MacroProcessor(
            macro_map, default_version_family=self._target_family
        )
        if catalog_id is not None and not catalog_id.strip():
            raise ValueError("catalog_id must be a non-empty string when provided.")
        if isinstance(passthrough_components, (str, bytes)):
            raise TypeError(
                "passthrough_components must be a collection of component"
                " names, not a str or bytes."
            )
        if isinstance(passthrough_functions, (str, bytes)):
            raise TypeError(
                "passthrough_functions must be a collection of function"
                " names, not a str or bytes."
            )
        self.passthrough_components: frozenset[str] | None = (
            frozenset(passthrough_components)
            if passthrough_components is not None
            else None
        )
        self.passthrough_functions: frozenset[str] | None = (
            frozenset(passthrough_functions)
            if passthrough_functions is not None
            else None
        )
        self.catalog_id: str | None = catalog_id

    @property
    def macro_catalog_id(self) -> str:
        """Returns the catalog ID used for standalone sidecar macro schemas."""
        return self.catalog_id or _DEFAULT_MACRO_CATALOG_ID

    @property
    def macro_names(self) -> tuple[str, ...]:
        """Returns the registered macro names in registration order."""
        return tuple(m.name for m in self.macros)

    @property
    def has_message_transforms(self) -> bool:
        """Whether this expander registers any macros to expand."""
        return bool(self.macros)

    @property
    def streaming_held_components(self) -> frozenset[str]:
        """Macro component names held from progressive healing until complete."""
        return frozenset(self.macro_names)

    def transform(self, catalog: CatalogApi) -> CatalogApi:
        """Transforms one catalog into exactly one inference catalog.

        Matches ``TransformerPipeline.transform``: a v0.9 catalog is augmented in
        place, while a v1.0 catalog (which gains a separate macro catalog) raises.

        Raises:
            A2uiCatalogError: If the catalog does not map to exactly one
                inference catalog, as in v1.0; use ``transform_catalogs``.
        """
        transformed = self.transform_catalogs([catalog])
        if len(transformed) != 1:
            raise A2uiCatalogError(
                "MacroExpander.transform() must map one catalog to exactly one,"
                f" but got {len(transformed)} catalogs; in v1.0 macros live in"
                " their own catalog, so use transform_catalogs() instead."
            )
        return transformed[0]

    def has_macro(self, name: str) -> bool:
        """Returns whether a macro with ``name`` is registered on this expander."""
        return self.processor.has_macro(name)

    async def expand_macro(
        self,
        name: str,
        args: Mapping[str, Any],
        *,
        instance_id: str | None = None,
        protocol_version: str | ProtocolVersion | None = None,
    ) -> list[dict[str, Any]]:
        """Asynchronously expands a registered sync or async macro (and any nested macros) into flat component dicts.

        Args:
            name: Registered macro component name.
            args: Mapping of macro parameter names to wire or Python values.
            instance_id: Optional root component ID used to namespace emitted
                children.
            protocol_version: Optional protocol version (e.g. ``"1.0"`` or
                ``"0.9.1"``). Must match this expander's target protocol family
                when pinned.

        Returns:
            Flat list of lowered component dicts.

        Raises:
            A2uiValidationError: If ``name`` is not registered,
                ``protocol_version`` conflicts with this expander's target
                family, argument coercion fails, or macro execution raises.
            A2uiRecursionError: If nested macro expansion exceeds maximum
                recursion depth.
        """
        ver_str = (
            to_version_number(protocol_version)
            if protocol_version is not None
            else self._explicit_protocol_version
        )
        ver_family: MacroVersionFamily | None
        if ver_str is not None:
            ver_family = _normalize_version_family(ver_str)
            if self._target_family is not None and self._target_family != ver_family:
                raise _MacroProtocolError(
                    f"Cannot expand macro {name!r} for v{ver_str} with"
                    f" v{self._target_family} MacroExpander."
                )
        else:
            ver_family = self._target_family

        if not self.has_macro(name):
            raise A2uiValidationError(f"Unknown macro {name!r}.")

        # An inferred v1.0 family still needs a version string, which nested
        # expansion uses to read and write the `@`-prefixed envelope fields.
        ctx = _ExpansionContext(
            surface_id=None,
            batch_surface_catalog_id=None,
            surface_in_batch=False,
            protocol_version=ver_str
            or (
                to_version_number(ProtocolVersion.V1_0) if ver_family == "1.0" else None
            ),
            is_v1_0=ver_family == "1.0",
            strict=True,
        )
        try:
            expanded = await self.processor.expand(
                name,
                dict(args),
                instance_id=instance_id,
                protocol_version=ver_str,
            )
            return await self._expand_component_list(expanded, ctx=ctx, depth=1)
        except (A2uiRecursionError, A2uiCatalogError, A2uiValidationError):
            raise
        except RecursionError as exc:
            raise A2uiRecursionError(
                f"Macro expansion exceeded maximum recursion depth of {ctx.max_depth}."
            ) from exc
        except Exception as exc:
            raise A2uiValidationError(
                f"Failed to expand macro {name!r} (id={instance_id!r}): {exc}"
            ) from exc

    def _resolve_catalog_family(
        self, catalogs: Sequence[CatalogApi]
    ) -> MacroVersionFamily | None:
        """Validates catalog protocol versions against ``self._target_family`` without mutating ``self``."""
        effective_family = self._target_family
        for catalog in catalogs:
            if not catalog.protocol_version:
                continue
            cat_family = _normalize_version_family(catalog.protocol_version)
            if effective_family is not None and effective_family != cat_family:
                raise _MacroProtocolError(
                    f"Cannot combine v{catalog.protocol_version} catalog with"
                    f" v{effective_family} MacroExpander."
                )
            effective_family = cat_family
        return effective_family

    def transform_catalogs(
        self,
        catalogs: Sequence[CatalogApi],
    ) -> list[CatalogApi]:
        """Purely transforms transport catalogs into inference catalogs.

        - In v1.0, optionally prunes base catalog components via
          ``passthrough_components`` and functions via
          ``passthrough_functions``, drops any base catalog that retains
          neither components nor functions, and appends ``to_catalog()`` as a
          dedicated sidecar catalog (raising ``A2uiCatalogError`` if a
          transport catalog already uses ``self.macro_catalog_id``).
        - In v0.9, augments the sole catalog in place via
          ``transform_to_inference_catalog``.
        """
        effective_family = self._resolve_catalog_family(catalogs)

        if not catalogs:
            return [self.to_catalog()] if self.macros else []

        if effective_family == "1.0":
            for m in self.macros:
                _validate_v1_0_macro_name(m.name)
            if self.macros and any(
                c.catalog_id == self.macro_catalog_id for c in catalogs
            ):
                raise A2uiCatalogError(
                    f"MacroExpander catalog_id {self.macro_catalog_id!r}"
                    " collides with an active transport catalog. In v1.0,"
                    " macros live in their own sidecar catalog; choose a"
                    " distinct catalog_id."
                )
            out: list[CatalogApi] = []
            comp_pruner = (
                ComponentPruningTransformer(sorted(self.passthrough_components))
                if self.passthrough_components is not None
                else None
            )
            func_pruner = (
                FunctionPruningTransformer(sorted(self.passthrough_functions))
                if self.passthrough_functions is not None
                else None
            )
            for c in catalogs:
                transformed = c
                if comp_pruner is not None:
                    transformed = comp_pruner.transform(transformed)
                if func_pruner is not None:
                    transformed = func_pruner.transform(transformed)
                # Drop base catalogs that retain neither components nor functions
                # from the inference catalog list.
                if transformed.components or transformed.functions:
                    out.append(transformed)
            if self.macros:
                out.append(
                    self._build_standalone_catalog(
                        version=to_version_number(ProtocolVersion.V1_0)
                    )
                )
            return out

        if len(catalogs) != 1:
            raise A2uiCatalogError(
                "A2UI v0.9 supports only a single catalog per surface."
            )
        return [self.transform_to_inference_catalog(catalogs[0])]

    def transform_to_inference_catalog(self, base_catalog: CatalogApi) -> CatalogApi:
        """Purely derives a single augmented inference catalog from ``base_catalog``.

        Intended for single-catalog A2UI v0.9 setups and raw schema synthesis.
        In v1.0 applications (including single-catalog v1.0 agents), always use
        ``transform_catalogs([base_catalog, ...])`` so macros live in a
        dedicated sidecar catalog matching ``self.macro_catalog_id`` during
        stateless ``transform_to_transport`` lowering.

        Args:
            base_catalog: The base client catalog.

        Returns:
            A new Catalog containing macro component schemas.

        Raises:
            A2uiCatalogError: If a macro component collides with an existing
                component in the base catalog.
            A2uiValidationError: If macro protocol versions or v1.0 component
                names are invalid.
        """
        base_family = (
            _normalize_version_family(base_catalog.protocol_version)
            if base_catalog.protocol_version
            else None
        )
        if (
            self._target_family is not None
            and base_family is not None
            and self._target_family != base_family
        ):
            raise _MacroProtocolError(
                f"Cannot augment v{base_catalog.protocol_version} catalog with"
                f" v{self._target_family} macros."
            )
        is_v1_0 = base_family == "1.0"
        if is_v1_0:
            for m in self.macros:
                _validate_v1_0_macro_name(m.name)

        # Prune with the pruning transformers (as v1.0 does), which also drop the
        # `$defs` that only pruned components or functions used.
        working_catalog = base_catalog
        if self.passthrough_components is not None:
            working_catalog = ComponentPruningTransformer(
                sorted(self.passthrough_components)
            ).transform(working_catalog)
        if self.passthrough_functions is not None:
            working_catalog = FunctionPruningTransformer(
                sorted(self.passthrough_functions)
            ).transform(working_catalog)
        schema_copy: dict[str, Any] = working_catalog.to_json()
        comps_map: dict[str, Any] = dict(schema_copy.get(CATALOG_COMPONENTS_KEY, {}))
        defs_map = schema_copy.get("$defs")
        if isinstance(defs_map, dict):
            defs_map = copy.deepcopy(defs_map)
            schema_copy["$defs"] = defs_map
        any_comp: Any = (
            defs_map.get("anyComponent") if isinstance(defs_map, dict) else None
        )
        was_empty_not = isinstance(any_comp, dict) and any_comp == {"not": {}}
        # A document whose component union is neither a `oneOf` list nor `{"not": {}}`
        # admits all its components; writing a union of only the macros would drop the others.
        any_comp_refs: list[dict[str, Any]] | None = None
        if isinstance(any_comp, dict) and isinstance(any_comp.get("oneOf"), list):
            any_comp_refs = list(any_comp["oneOf"])
        elif was_empty_not and self.macros and isinstance(defs_map, dict):
            any_comp_refs = []

        macro_components = {
            m.name: m.to_json_schema(
                include_component_const=is_v1_0,
                use_v1_0=is_v1_0,
            )
            for m in self.macros
        }

        for name, comp_schema in macro_components.items():
            if name in comps_map:
                raise A2uiCatalogError(
                    f"Macro component '{name}' collides with an existing component in"
                    " the base catalog."
                )
            comps_map[name] = comp_schema
            ref_entry = {"$ref": f"#/{CATALOG_COMPONENTS_KEY}/{name}"}
            if any_comp_refs is not None and ref_entry not in any_comp_refs:
                any_comp_refs.append(ref_entry)

        if isinstance(defs_map, dict) and any_comp_refs is not None:
            if any_comp_refs:
                updated_any_comp: dict[str, Any] = {"oneOf": any_comp_refs}
                if is_v1_0 or (
                    isinstance(any_comp, dict) and "discriminator" in any_comp
                ):
                    updated_any_comp["discriminator"] = (
                        any_comp.get("discriminator", {"propertyName": "component"})
                        if isinstance(any_comp, dict)
                        else {"propertyName": "component"}
                    )
                defs_map["anyComponent"] = updated_any_comp
            else:
                defs_map["anyComponent"] = {"not": {}}

        schema_copy[CATALOG_COMPONENTS_KEY] = comps_map
        return Catalog.from_json(
            catalog_schema=schema_copy,
            protocol_version=base_catalog.protocol_version,
            catalog_id=base_catalog.catalog_id,
        )

    def _build_standalone_catalog(self, *, version: str) -> CatalogApi:
        """Builds a standalone macro Catalog for an explicit protocol version string."""
        is_v1_0 = _normalize_version_family(version) == "1.0"
        if is_v1_0:
            for m in self.macros:
                _validate_v1_0_macro_name(m.name)

        catalog_id = self.macro_catalog_id
        components = {
            m.name: m.to_json_schema(
                include_component_const=is_v1_0,
                use_v1_0=is_v1_0,
            )
            for m in self.macros
        }
        any_comp_refs = [
            {"$ref": f"#/{CATALOG_COMPONENTS_KEY}/{m.name}"} for m in self.macros
        ]
        if is_v1_0:
            any_comp_def: dict[str, Any] = (
                {
                    "oneOf": any_comp_refs,
                    "discriminator": {"propertyName": "component"},
                }
                if any_comp_refs
                else {"not": {}}
            )
            defs: dict[str, Any] = {
                "anyComponent": any_comp_def,
                "anyFunction": {"not": {}},
            }
        else:
            defs = {
                "anyComponent": (
                    {"oneOf": any_comp_refs} if any_comp_refs else {"not": {}}
                )
            }

        schema: dict[str, Any] = {
            "$schema": "https://json-schema.org/draft/2020-12/schema",
            "protocolVersion": version,
            "catalogId": catalog_id,
            "title": "A2UI Macros Catalog",
            "description": "Standalone catalog of high-level A2UI macro components.",
            CATALOG_COMPONENTS_KEY: components,
            "$defs": defs,
        }

        return Catalog.from_json(
            catalog_schema=schema,
            protocol_version=version,
            catalog_id=catalog_id,
        )

    def to_catalog(self) -> CatalogApi:
        """Exports a standalone Catalog containing exclusively the macro component schemas.

        Infers the catalog's protocol version from the expander's configured
        ``protocol_version`` or v1.0 macro annotations, defaulting to ``"0.9.1"``
        otherwise.

        Returns:
            A Catalog instance ready to be used by inference formats and prompt generators.
        """
        if self._explicit_protocol_version is not None:
            version = self._explicit_protocol_version
        elif self._target_family == "1.0":
            version = to_version_number(ProtocolVersion.V1_0)
        else:
            version = to_version_number(ProtocolVersion.V0_9_1)
        return self._build_standalone_catalog(version=version)

    @staticmethod
    def _assemble_message(
        msg: AgentToRendererMessage,
        msg_dict: dict[str, Any],
        bodies: list[_PreparedMessageBody],
    ) -> AgentToRendererMessage:
        """Re-validates ``msg`` only when at least one body was modified."""
        modified = False
        for item in bodies:
            if item.body_modified:
                msg_dict[item.body_key] = item.body
                modified = True
        return type(msg).model_validate(msg_dict) if modified else msg

    def _prepare_message(
        self,
        msg: AgentToRendererMessage,
        *,
        batch_surfaces: dict[str, str | None],
    ) -> tuple[dict[str, Any], list[_PreparedMessageBody]] | None:
        """Validates message version, tracks in-batch surface defaults, and extracts bodies."""
        msg_dict: dict[str, Any] = to_message_dicts(msg)[0]
        raw_version = getattr(msg, "version", None) or msg_dict.get("version")
        protocol_version = (
            to_version_number(raw_version) if isinstance(raw_version, str) else None
        )
        is_v1_0 = protocol_version == to_version_number(ProtocolVersion.V1_0)
        if protocol_version is not None:
            msg_family = _normalize_version_family(protocol_version)
            if self._target_family is not None and self._target_family != msg_family:
                raise _MacroProtocolError(
                    f"Cannot lower v{protocol_version} message envelope with"
                    f" v{self._target_family} MacroExpander."
                )
        if not self.macros:
            return None

        if "deleteSurface" in msg_dict and isinstance(msg_dict["deleteSurface"], dict):
            del_sid = msg_dict["deleteSurface"].get("surfaceId")
            if isinstance(del_sid, str):
                batch_surfaces.pop(del_sid, None)

        prepared_bodies: list[_PreparedMessageBody] = []
        for body_key in ("surfaceUpdate", "createSurface", "updateComponents"):
            if body_key not in msg_dict or not isinstance(msg_dict[body_key], dict):
                continue
            body = dict(msg_dict[body_key])
            body_modified = False
            surface_id = body.get("surfaceId")
            if body_key == "createSurface" and isinstance(surface_id, str):
                raw_cid = body.get("catalogId")
                norm_cid = raw_cid if isinstance(raw_cid, str) and raw_cid else None
                batch_surfaces[surface_id] = norm_cid
                if is_v1_0 and norm_cid == self.macro_catalog_id:
                    body.pop("catalogId", None)
                    body_modified = True

            surface_in_batch = (
                isinstance(surface_id, str) and surface_id in batch_surfaces
            )
            batch_surface_cid = (
                batch_surfaces[surface_id]
                if surface_in_batch and isinstance(surface_id, str)
                else None
            )

            raw_comps = body.get("components")
            comps = (
                raw_comps if isinstance(raw_comps, list) and bool(raw_comps) else None
            )
            prepared_bodies.append(
                _PreparedMessageBody(
                    body_key=body_key,
                    body=body,
                    body_modified=body_modified,
                    components=comps,
                    ctx=_ExpansionContext(
                        surface_id=surface_id if isinstance(surface_id, str) else None,
                        batch_surface_catalog_id=batch_surface_cid,
                        surface_in_batch=surface_in_batch,
                        protocol_version=protocol_version,
                        is_v1_0=is_v1_0,
                    ),
                )
            )
        return msg_dict, prepared_bodies

    async def transform_to_transport(
        self,
        messages: Sequence[AgentToRendererMessage],
        *,
        max_concurrency: int | None = None,
    ) -> list[AgentToRendererMessage]:
        """Purely and asynchronously lowers outbound messages, expanding sibling macros in parallel.

        Supports both synchronous and ``async def`` ``@macro`` functions.
        Synchronous macros run inline on the event loop without thread
        offloading. Within each component list, independent macro invocations
        execute concurrently (optionally bounded per call by
        ``max_concurrency``) while preserving original component order.

        Args:
            messages: Sequence of strongly-typed AgentToRendererMessage envelopes.
            max_concurrency: Optional per-call upper bound on simultaneously
                executing macro invocations (must be an ``int >= 1``). ``None``
                (default) runs all sibling macros concurrently.

        Returns:
            List containing the lowered messages with expanded primitive components.

        Raises:
            ValueError: If ``max_concurrency`` is not ``None`` and is not an
                ``int >= 1``.
        """
        if max_concurrency is not None and (
            not isinstance(max_concurrency, int)
            or isinstance(max_concurrency, bool)
            or max_concurrency < 1
        ):
            raise ValueError(
                f"max_concurrency must be an int >= 1, got {max_concurrency!r}."
            )
        if not self.macros and self._target_family is None:
            return list(messages)

        batch_surfaces: dict[str, str | None] = {}
        semaphore = (
            asyncio.Semaphore(max_concurrency) if max_concurrency is not None else None
        )

        result: list[AgentToRendererMessage] = []
        for msg in messages:
            prepared = self._prepare_message(msg, batch_surfaces=batch_surfaces)
            if prepared is None:
                result.append(msg)
                continue
            msg_dict, bodies = prepared
            for item in bodies:
                if item.components is not None:
                    expanded = await self._expand_component_list(
                        item.components, ctx=item.ctx, semaphore=semaphore
                    )
                    if expanded is not item.components:
                        item.body["components"] = expanded
                        item.body_modified = True
            result.append(self._assemble_message(msg, msg_dict, bodies))
        return result

    async def transform_to_inference(
        self, messages: Sequence[AgentToRendererMessage]
    ) -> list[AgentToRendererMessage]:
        """Lifts transport messages to inference level (safe identity pass-through)."""
        return list(messages)

    def _resolve_macro_invocation(
        self,
        comp: dict[str, Any],
        *,
        ctx: _ExpansionContext,
        depth: int,
    ) -> _ResolvedInvocation | None:
        """Resolves whether ``comp`` invokes a registered macro and extracts its params."""
        c_name = comp.get("component")
        c_id = comp.get("id")
        if not isinstance(c_name, str):
            return None

        meta = self.processor.get_macro(c_name)
        if meta is None:
            return None

        if ctx.is_v1_0:
            raw_cid = get_envelope_value(
                comp,
                "catalogId",
                at_least_v10=True,
                custom_properties=meta.parameters,
            )
            if raw_cid is not None:
                if not isinstance(raw_cid, str) or not raw_cid:
                    logger.warning(
                        "Skipping macro %r on component %r: invalid catalogId %r",
                        c_name,
                        c_id,
                        raw_cid,
                    )
                    return None
                if raw_cid != self.macro_catalog_id:
                    return None
            elif depth == 0:
                if ctx.surface_in_batch:
                    if ctx.batch_surface_catalog_id != self.macro_catalog_id:
                        return None
                elif self.catalog_id is not None:
                    logger.debug(
                        "Skipping scoped macro %r on component %r: surface %r"
                        " has no createSurface in batch (expected %r)",
                        c_name,
                        c_id,
                        ctx.surface_id,
                        self.catalog_id,
                    )
                    return None
        elif self.catalog_id is not None and depth == 0:
            if (
                not ctx.surface_in_batch
                or ctx.batch_surface_catalog_id != self.catalog_id
            ):
                return None

        if "parameters" not in meta.parameters and isinstance(
            comp.get("parameters"), dict
        ):
            params = dict(comp["parameters"])
            for env_key in ENVELOPE_MIXIN_NAMES:
                if (
                    env_key in meta.parameters
                    and comp.get(env_key) is not None
                    and env_key not in params
                ):
                    params[env_key] = comp[env_key]
        else:
            excluded_keys = (
                {"component", "id"}
                if "parameters" in meta.parameters
                else {"component", "id", "parameters"}
            )
            params = {
                k: v
                for k, v in comp.items()
                if k not in excluded_keys
                and not is_envelope_key(
                    k,
                    at_least_v10=ctx.is_v1_0,
                    custom_properties=meta.parameters,
                )
            }
        checks_consumed_by_param = False
        checks_param = meta.parameters.get("checks")
        if (
            ctx.is_v1_0
            and checks_param is not None
            and not checks_param.required
            and "checks" not in params
            and comp.get("@checks") is not None
            and _is_standard_check_rule_sequence_type(checks_param.type_hint)
        ):
            params["checks"] = comp["@checks"]
            checks_consumed_by_param = True
        return _ResolvedInvocation(
            meta=meta,
            name=c_name,
            instance_id=c_id if isinstance(c_id, str) else None,
            params=params,
            checks_consumed_by_param=checks_consumed_by_param,
        )

    def _handle_expansion_error(
        self,
        exc: Exception,
        *,
        inv: _ResolvedInvocation,
        max_depth: int,
        comp: dict[str, Any],
        strict: bool = False,
    ) -> list[dict[str, Any]]:
        """Applies structural vs runtime error policy."""
        if isinstance(exc, A2uiRecursionError):
            raise exc
        if isinstance(exc, RecursionError):
            raise A2uiRecursionError(
                f"Macro expansion exceeded maximum recursion depth of {max_depth}."
            ) from exc
        if isinstance(exc, (_MacroProtocolError, A2uiCatalogError)):
            raise exc
        if strict or self.on_error == "raise":
            if isinstance(exc, A2uiValidationError):
                raise exc
            raise A2uiValidationError(
                f"Failed to expand macro {inv.name!r} (id={inv.instance_id!r}): {exc}"
            ) from exc
        logger.error("Failed to expand macro %r: %s", inv.name, exc, exc_info=exc)
        return [comp]

    async def _expand_component_list(
        self,
        components: list[dict[str, Any]],
        *,
        ctx: _ExpansionContext,
        depth: int = 0,
        semaphore: asyncio.Semaphore | None = None,
        reserved_ids: AbstractSet[str] | None = None,
    ) -> list[dict[str, Any]]:
        """Asynchronously expands macro components, running sibling I/O in parallel."""
        slots, changed = await self._expand_component_list_slots(
            components,
            ctx=ctx,
            depth=depth,
            semaphore=semaphore,
            reserved_ids=reserved_ids,
        )
        if not changed:
            return components
        expanded: list[dict[str, Any]] = []
        for slot in slots:
            expanded.extend(slot)
        return expanded

    async def _expand_component_list_slots(
        self,
        components: list[dict[str, Any]],
        *,
        ctx: _ExpansionContext,
        depth: int = 0,
        semaphore: asyncio.Semaphore | None = None,
        reserved_ids: AbstractSet[str] | None = None,
    ) -> tuple[list[list[dict[str, Any]]], bool]:
        """Expands each component slot: parallel async invoke, sequential flattening with live ID reservation, then level-by-level recursion."""
        if depth > ctx.max_depth:
            raise A2uiRecursionError(
                f"Macro expansion exceeded maximum recursion depth of {ctx.max_depth}."
            )

        known_ids: set[str] = set(reserved_ids) if reserved_ids else set()
        for item in components:
            if isinstance(item, dict) and isinstance(item.get("id"), str):
                known_ids.add(item["id"])

        slots: list[list[dict[str, Any]]] = []
        pending: list[tuple[int, dict[str, Any], _ResolvedInvocation]] = []
        for idx, comp in enumerate(components):
            if not isinstance(comp, dict):
                slots.append([comp])
                continue
            inv = self._resolve_macro_invocation(
                comp,
                ctx=ctx,
                depth=depth,
            )
            if inv is None:
                slots.append([comp])
                continue
            slots.append([])
            pending.append((idx, comp, inv))

        if not pending:
            return slots, False

        # Set once a sibling fails or the caller cancels, so siblings queued on the
        # semaphore do not start new macro work afterwards.
        aborted = False

        async def _invoke_resolved(
            comp: dict[str, Any], inv: _ResolvedInvocation
        ) -> tuple[ComponentBuilderNode, bool] | list[dict[str, Any]]:
            nonlocal aborted
            try:
                # Acquire semaphore strictly around macro execution (not across recursive
                # nested expansion) so max_concurrency=1 cannot deadlock on nested macros.
                async with (
                    semaphore if semaphore is not None else contextlib.nullcontext()
                ):
                    if aborted:
                        return [comp]
                    return await self.processor.invoke(
                        inv.name,
                        inv.params,
                        protocol_version=ctx.protocol_version,
                    )
            except Exception as exc:
                try:
                    return self._handle_expansion_error(
                        exc,
                        inv=inv,
                        max_depth=ctx.max_depth,
                        comp=comp,
                        strict=ctx.strict,
                    )
                except BaseException:
                    aborted = True
                    raise

        async def _cancel_and_drain(tasks: list[asyncio.Task[Any]]) -> None:
            """Cancels unfinished siblings once and waits for their cleanup to finish."""
            for task in tasks:
                if not task.done():
                    task.cancel()
            outer_cancel: asyncio.CancelledError | None = None
            while not_done := [task for task in tasks if not task.done()]:
                try:
                    # ``asyncio.wait`` never cancels its tasks, so siblings see one
                    # cancellation per cancel request (like ``asyncio.TaskGroup``).
                    await asyncio.wait(not_done)
                except asyncio.CancelledError as cancel_exc:
                    # A further cancel request of the caller is forwarded once.
                    outer_cancel = cancel_exc
                    for task in not_done:
                        task.cancel()
            for task in tasks:
                if not task.cancelled():
                    task.exception()  # Mark retrieved; the caller raises the first.
            if outer_cancel is not None:
                raise outer_cancel

        # Phase 1: Run sibling macro invocations concurrently (with structured cancellation).
        outcomes: list[tuple[ComponentBuilderNode, bool] | list[dict[str, Any]]]
        if len(pending) == 1:
            _, comp0, inv0 = pending[0]
            outcomes = [await _invoke_resolved(comp0, inv0)]
        else:
            tasks = [
                asyncio.create_task(_invoke_resolved(comp, inv))
                for _, comp, inv in pending
            ]
            try:
                await asyncio.wait(tasks, return_when=asyncio.FIRST_EXCEPTION)
            except BaseException:
                aborted = True
                await _cancel_and_drain(tasks)
                raise
            failed = next(
                (
                    task
                    for task in tasks
                    if task.done()
                    and not task.cancelled()
                    and task.exception() is not None
                ),
                None,
            )
            if failed is not None:
                aborted = True
                await _cancel_and_drain(tasks)
                error = failed.exception()
                assert error is not None
                raise error
            outcomes = [task.result() for task in tasks]

        # Phase 2: Flatten returned trees sequentially in input slot order,
        # accumulating emitted IDs in ``known_ids`` so later siblings never collide.
        changed = False
        nested_groups: list[tuple[int, list[dict[str, Any]]]] = []
        for (idx, comp, inv), outcome in zip(pending, outcomes):
            if isinstance(outcome, list):
                slots[idx] = outcome
                continue
            root_node, check_v1_0_names = outcome
            sibling_ids = (
                known_ids - {inv.instance_id}
                if inv.instance_id is not None
                else set(known_ids)
            )
            try:
                expanded_macro = self.processor.flatten_result(
                    inv.name,
                    root_node,
                    check_v1_0_names=check_v1_0_names,
                    instance_id=inv.instance_id,
                    reserved_ids=sibling_ids,
                )
                _apply_envelope_fields(
                    comp,
                    declared_params=inv.meta.parameters,
                    expanded_macro=expanded_macro,
                    instance_id=inv.instance_id,
                    protocol_version=ctx.protocol_version,
                    checks_consumed_by_param=inv.checks_consumed_by_param,
                )
            except Exception as exc:
                slots[idx] = self._handle_expansion_error(
                    exc,
                    inv=inv,
                    max_depth=ctx.max_depth,
                    comp=comp,
                    strict=ctx.strict,
                )
            else:
                changed = True
                for emitted in expanded_macro:
                    if isinstance(emitted, dict) and isinstance(emitted.get("id"), str):
                        known_ids.add(emitted["id"])
                slots[idx] = expanded_macro
                nested_groups.append((idx, expanded_macro))

        # Phase 3: Expand nested macros level-by-level so nested siblings also run
        # concurrently while sharing the full ``known_ids`` set.
        if nested_groups:
            flat_next: list[dict[str, Any]] = []
            owner_slots: list[int] = []
            for idx, group in nested_groups:
                for item in group:
                    flat_next.append(item)
                    owner_slots.append(idx)
            sub_slots, sub_changed = await self._expand_component_list_slots(
                flat_next,
                ctx=ctx,
                depth=depth + 1,
                semaphore=semaphore,
                reserved_ids=known_ids,
            )
            if sub_changed:
                rebuilt: dict[int, list[dict[str, Any]]] = {
                    idx: [] for idx, _ in nested_groups
                }
                for owner_idx, sub_slot in zip(owner_slots, sub_slots):
                    rebuilt[owner_idx].extend(sub_slot)
                for idx, items in rebuilt.items():
                    slots[idx] = items

        return slots, changed


__all__ = ["MacroExpander"]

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

"""Macro expander transforming catalog schemas and lowering message envelopes."""

from __future__ import annotations

import asyncio
from collections import OrderedDict
from collections.abc import Callable, Mapping, Sequence
import copy
from dataclasses import dataclass
import logging
from typing import Any, Literal

from a2ui.catalog_transformers import ComponentPruningTransformer
from a2ui.constants import CATALOG_COMPONENTS_KEY
from a2ui.core import (
    A2uiCatalogError,
    A2uiRecursionError,
    A2uiValidationError,
    Catalog,
    CatalogApi,
)
from a2ui.core.schema import AgentToRendererMessage, ProtocolVersion
from a2ui.inference_formats._shared.schema_helper import CatalogSchemaHelper
from a2ui.transformers.macros.macro import (
    MacroVersionFamily,
    _MacroMetadata,
    _MacroProtocolError,
    _normalize_version_family,
    _validate_v1_0_macro_name,
)
from a2ui.transformers.macros.processor import _MacroProcessor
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
_MAX_TRACKED_SURFACES = 256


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
) -> None:
    """Propagates root envelope fields from a macro instance onto its expanded root.

    `accessibility` and `checks` propagate in every version and `metadata` from
    v1.0. In v1.0 they are written as `@accessibility`, `@checks` and
    `@metadata`. The instance's `catalogId` names the macro catalog, so it is
    never copied; `MacroExpander` stamps primitive catalog IDs separately.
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

    checks = read("checks")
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


@dataclass
class _PreparedMessageBody:
    """Intermediate message body prepared for sync or async component expansion."""

    body_key: str
    body: dict[str, Any]
    body_modified: bool
    components: list[dict[str, Any]] | None
    surface_id: str | None
    surface_catalog_id: str | None
    transport_surface_catalog_id: str | None
    surface_known: bool


class MacroExpander:
    """Expands composite macro components into standard A2UI primitive component subtrees.

    Acts as a catalog and message transformer:
    1. ``transform_catalogs``: Transforms transport catalogs into inference catalogs
       (augmenting a single catalog in v0.9 or appending a standalone macro sidecar
       catalog in v1.0 while registering the base catalogs).
    2. ``transform_to_inference_catalog``: Augments a single base catalog in place
       with synthesized macro component schemas.
    3. ``transform_to_transport`` / ``atransform_to_transport``: Rewrites outbound
       messages by expanding macro components into flat primitive ASTs closed over the
       registered base catalogs. ``atransform_to_transport`` supports ``async def``
       macros and expands sibling macros concurrently. Stateful surface tracking is
       intended for single-session instances; multi-tenant or concurrent servers should
       construct one ``MacroExpander`` per session or pass ``surface_catalogs`` on each
       call.
    4. ``transform_to_inference``: Passes transport messages through untouched (safe identity pass-through).
    """

    def __init__(
        self,
        macros: Sequence[Callable[..., Any] | _MacroMetadata] | None = None,
        *,
        passthrough_components: Sequence[str] | None = None,
        catalog_id: str | None = None,
        base_catalogs: Sequence[CatalogApi] | None = None,
        protocol_version: str | ProtocolVersion | None = None,
        on_error: Literal["passthrough", "raise"] = "passthrough",
    ):
        """Initializes the macro expander.

        Args:
            macros: Explicit sequence of macro functions decorated with @macro.
            passthrough_components: Optional sequence of component names from the source
                catalog to pass through to the inference catalog. If None (default), all
                source catalog components pass through. If specified, only these
                components are retained from the source catalog alongside the macros.
                Passing an empty sequence ([]) retains zero source catalog components,
                exposing exclusively the macros.
            catalog_id: Optional catalog ID the macros belong to. When set, a macro
                component expands only if its explicit ``catalogId``, or the default
                ``catalogId`` of its surface as seen in ``createSurface`` (or passed via
                ``surface_catalogs``), equals ``catalog_id``. Applications combining
                multiple sidecar ``MacroExpander`` instances should pass distinct
                ``catalog_id`` URIs. Reuse one ``MacroExpander`` instance per renderer
                session or supply ``surface_catalogs`` on ``transform_to_transport``.
                Also used as the catalog ID of ``to_catalog()``.
            base_catalogs: Optional sequence of base catalogs whose primitive component
                names are pre-registered via ``register_catalog`` so ``transform_to_transport``
                can disambiguate mixed-catalog components and auto-stamp unique owning
                ``catalogId``s on defaultless v1.0 surfaces.
            protocol_version: Optional protocol version (e.g. ``"1.0"`` or ``"0.9.1"``)
                constraining this expander to a single A2UI protocol family.
            on_error: Error handling policy when expanding a macro fails at runtime:
                ``"passthrough"`` (default) logs the error and retains the unexpanded
                component; ``"raise"`` raises ``A2uiValidationError`` so agent retry
                loops can surface and self-correct the error.
        """
        if on_error not in ("passthrough", "raise"):
            raise ValueError(
                f"Invalid on_error policy {on_error!r}; expected 'passthrough' or"
                " 'raise'."
            )
        self.on_error: Literal["passthrough", "raise"] = on_error
        self.macros: list[_MacroMetadata] = []
        if macros:
            for m in macros:
                if isinstance(m, _MacroMetadata):
                    self.macros.append(m)
                elif hasattr(m, "__a2ui_macro__"):
                    self.macros.append(getattr(m, "__a2ui_macro__"))
                elif callable(m):
                    raise ValueError(
                        f"Callable '{m.__name__}' is not decorated with @macro."
                    )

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
        self.passthrough_components: set[str] | None = (
            set(passthrough_components) if passthrough_components is not None else None
        )
        self.catalog_id: str | None = catalog_id
        self._catalog_base_components: dict[str, set[str]] = {}
        self._catalog_helpers: dict[str, CatalogSchemaHelper] = {}
        self._registered_base_catalog_ids: list[str] = []
        if catalog_id is not None:
            self._catalog_base_components[catalog_id] = set()
        if base_catalogs:
            for catalog in base_catalogs:
                self.register_catalog(catalog)
        self._surface_catalogs: OrderedDict[str, str | None] = OrderedDict()

    @property
    def macro_catalog_id(self) -> str:
        """Returns the catalog ID used for standalone sidecar macro schemas."""
        return self.catalog_id or _DEFAULT_MACRO_CATALOG_ID

    def _register_base_components(self, catalog: CatalogApi) -> None:
        """Records a transport catalog's primitive component names without mutating protocol version state."""
        if not catalog.catalog_id:
            return
        schema = catalog.to_json()
        comps_map = schema.get(CATALOG_COMPONENTS_KEY, {})
        if isinstance(comps_map, Mapping):
            self._catalog_base_components[catalog.catalog_id] = set(comps_map.keys())
            try:
                self._catalog_helpers[catalog.catalog_id] = CatalogSchemaHelper(catalog)
            except Exception:
                pass
            if catalog.catalog_id not in self._registered_base_catalog_ids:
                self._registered_base_catalog_ids.append(catalog.catalog_id)

    def register_catalog(self, catalog: CatalogApi) -> None:
        """Registers a base catalog's primitive component names for mixed-catalog scoping."""
        if catalog.protocol_version:
            cat_family = _normalize_version_family(catalog.protocol_version)
            if self._target_family is not None and self._target_family != cat_family:
                raise _MacroProtocolError(
                    f"Cannot register v{catalog.protocol_version} catalog with"
                    f" v{self._target_family} MacroExpander."
                )
            if self._target_family is None:
                if cat_family == "1.0":
                    for m in self.macros:
                        _validate_v1_0_macro_name(m.name)
                self._target_family = cat_family
                self.processor.default_version_family = cat_family
        self._register_base_components(catalog)

    def transform_catalogs(
        self,
        catalogs: Sequence[CatalogApi],
    ) -> list[CatalogApi]:
        """Transforms transport catalogs into inference catalogs for prompt generation and parsing.

        Registers ``catalogs`` as base catalogs on this expander so subsequent
        ``transform_to_transport`` calls resolve mixed-catalog primitives and
        surface defaults automatically:
        - In v0.9, augments the sole catalog in place via ``transform_to_inference_catalog``.
        - In v1.0, optionally prunes base catalog components via ``passthrough_components``
          and appends ``to_catalog()`` as a sidecar catalog (or augments in place when
          ``self.catalog_id`` matches one of ``catalogs``).
        """
        for catalog in catalogs:
            self.register_catalog(catalog)

        if not catalogs:
            return [self.to_catalog()] if self.macros else []

        if self._target_family == "1.0":
            has_matching_catalog_id = self.catalog_id is not None and any(
                c.catalog_id == self.catalog_id for c in catalogs
            )
            out: list[CatalogApi] = []
            pruner = (
                ComponentPruningTransformer(sorted(self.passthrough_components))
                if self.passthrough_components is not None
                else None
            )
            for c in catalogs:
                if has_matching_catalog_id and c.catalog_id == self.catalog_id:
                    out.append(self.transform_to_inference_catalog(c))
                elif pruner is not None:
                    out.append(pruner.transform(c))
                else:
                    out.append(c)
            if not has_matching_catalog_id and self.macros:
                out.append(self.to_catalog())
            return out

        if len(catalogs) != 1:
            raise A2uiCatalogError(
                "A2UI v0.9 supports only a single catalog per surface."
            )
        return [self.transform_to_inference_catalog(catalogs[0])]

    def transform_to_inference_catalog(self, base_catalog: CatalogApi) -> CatalogApi:
        """Derives an authoring/inference catalog by augmenting the base catalog with macro schemas.

        Also records ``base_catalog``'s primitive component names so subsequent
        ``transform_to_transport`` calls recognize its primitive components.

        Args:
            base_catalog: The base client catalog.

        Returns:
            A new Catalog containing macro component schemas.

        Raises:
            A2uiCatalogError: If a macro component collides with an existing component in the base catalog.
            A2uiValidationError: If macro protocol versions or v1.0 component names are invalid.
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

        schema_copy: dict[str, Any] = base_catalog.to_json()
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

        # Filter base catalog components if passthrough_components is specified
        if self.passthrough_components is not None:
            pruned_base_names = set(comps_map.keys()) - self.passthrough_components
            for name in pruned_base_names:
                del comps_map[name]
            if any_comp_refs is not None:
                any_comp_refs[:] = [
                    ref
                    for ref in any_comp_refs
                    if not any(
                        ref.get("$ref", "").endswith(f"/{name}")
                        for name in pruned_base_names
                    )
                ]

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

        self._register_base_components(base_catalog)

        schema_copy[CATALOG_COMPONENTS_KEY] = comps_map
        return Catalog.from_json(
            catalog_schema=schema_copy,
            protocol_version=base_catalog.protocol_version,
            catalog_id=base_catalog.catalog_id,
        )

    def to_catalog(self) -> CatalogApi:
        """Exports a standalone Catalog containing exclusively the macro component schemas.

        Infers the catalog's protocol version from the expander's configured
        ``protocol_version``, registered ``base_catalogs``, or v1.0 macro
        annotations, defaulting to ``"0.9.1"`` otherwise.

        Returns:
            A Catalog instance ready to be used by inference formats and prompt generators.
        """
        # catalog_definition.json writes the version without the leading "v".
        if self._explicit_protocol_version is not None:
            version = self._explicit_protocol_version
        elif self._target_family == "1.0":
            version = to_version_number(ProtocolVersion.V1_0)
        else:
            version = to_version_number(ProtocolVersion.V0_9_1)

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

    def _is_pure_macro_sidecar_id(self, cid: str | None) -> bool:
        """Returns True if ``cid`` names this expander's synthetic macro catalog rather than a transport catalog."""
        return (
            isinstance(cid, str)
            and bool(cid)
            and cid == self.macro_catalog_id
            and cid not in self._registered_base_catalog_ids
        )

    def _resolve_surface_catalog_pair(
        self,
        cid: str | None,
        *,
        is_v1_0: bool,
        rewrite_create_surface: bool,
    ) -> tuple[str | None, str | None]:
        """Returns ``(inference_surface_cid, transport_surface_cid)`` for a surface default ``catalogId``."""
        norm_cid = cid if isinstance(cid, str) and cid else None
        if is_v1_0 and self._is_pure_macro_sidecar_id(norm_cid):
            if not self._registered_base_catalog_ids:
                if rewrite_create_surface:
                    raise A2uiCatalogError(
                        f"Surface default catalogId {norm_cid!r} is a standalone macro"
                        " catalog, and no base_catalogs are registered on"
                        " MacroExpander to resolve a transport catalog."
                    )
                return norm_cid, None
            if len(self._registered_base_catalog_ids) == 1:
                return norm_cid, self._registered_base_catalog_ids[0]
            return norm_cid, None
        return norm_cid, norm_cid

    def _stamp_lowered_primitives(
        self,
        primitives: list[dict[str, Any]],
        *,
        surface_id: str | None,
        transport_surface_catalog_id: str | None,
        surface_known: bool,
        is_v1_0: bool,
    ) -> None:
        """Stamps unique owning ``catalogId``s from ``base_catalogs`` onto unannotated lowered v1.0 primitives."""
        if not is_v1_0 or not surface_known or not self._registered_base_catalog_ids:
            return

        for prim in primitives:
            if not isinstance(prim, dict):
                continue
            p_name = prim.get("component")
            if not isinstance(p_name, str):
                continue
            if (
                self.on_error == "passthrough"
                and self.processor.has_macro(p_name)
                and not any(
                    p_name in self._catalog_base_components.get(cid, set())
                    for cid in self._registered_base_catalog_ids
                )
            ):
                continue

            owners = [
                cid
                for cid in self._registered_base_catalog_ids
                if p_name in self._catalog_base_components.get(cid, set())
            ]
            custom_props: frozenset[str] = frozenset()
            if owners and all(
                cid in self._catalog_helpers
                and "catalogId"
                in self._catalog_helpers[cid].get_custom_envelope_properties(p_name)
                for cid in owners
            ):
                custom_props = frozenset({"catalogId"})
            if (
                get_envelope_value(
                    prim,
                    "catalogId",
                    at_least_v10=True,
                    custom_properties=custom_props,
                )
                is not None
            ):
                continue

            if transport_surface_catalog_id is None:
                if len(owners) == 1:
                    prim["@catalogId"] = owners[0]
                elif len(owners) > 1:
                    raise A2uiCatalogError(
                        f"Expanded component {p_name!r} has no catalogId on"
                        f" defaultless surface {surface_id!r} and is defined in"
                        f" multiple base catalogs: {owners}. Set catalog_id"
                        " explicitly on the builder node."
                    )
                else:
                    raise A2uiCatalogError(
                        f"Expanded component {p_name!r} has no catalogId on"
                        f" defaultless surface {surface_id!r} and is not found in"
                        " any registered base catalog:"
                        f" {self._registered_base_catalog_ids}."
                    )
            elif (
                transport_surface_catalog_id in self._registered_base_catalog_ids
                and p_name
                not in self._catalog_base_components.get(
                    transport_surface_catalog_id, set()
                )
            ):
                if len(owners) == 1:
                    prim["@catalogId"] = owners[0]
                elif len(owners) > 1:
                    raise A2uiCatalogError(
                        f"Expanded component {p_name!r} has no catalogId on surface"
                        f" {surface_id!r} (default {transport_surface_catalog_id!r})"
                        f" and is defined in multiple base catalogs: {owners}. Set"
                        " catalog_id explicitly on the builder node."
                    )
                else:
                    raise A2uiCatalogError(
                        f"Expanded component {p_name!r} has no catalogId on surface"
                        f" {surface_id!r} (default {transport_surface_catalog_id!r})"
                        " and is not found in any registered base catalog:"
                        f" {self._registered_base_catalog_ids}."
                    )

    @staticmethod
    def _record_surface_catalog(
        surfaces: OrderedDict[str, str | None],
        surface_id: str,
        catalog_id: str | None,
        *,
        emit_warning: bool,
    ) -> None:
        surfaces[surface_id] = catalog_id
        surfaces.move_to_end(surface_id)
        if len(surfaces) > _MAX_TRACKED_SURFACES:
            evicted_sid, _ = surfaces.popitem(last=False)
            if emit_warning:
                logger.warning(
                    "Evicted oldest tracked surface %r from MacroExpander (limit=%d)",
                    evicted_sid,
                    _MAX_TRACKED_SURFACES,
                )

    def _commit_surface_lifecycle(
        self,
        lifecycle_ops: Sequence[tuple[Literal["set", "delete"], str, str | None]],
    ) -> None:
        """Applies staged surface lifecycle transitions to instance state after a call succeeds."""
        for op, sid, inf_cid in lifecycle_ops:
            if op == "delete":
                self._surface_catalogs.pop(sid, None)
            else:
                self._record_surface_catalog(
                    self._surface_catalogs, sid, inf_cid, emit_warning=True
                )

    def _prepare_message(
        self,
        msg: AgentToRendererMessage,
        *,
        active_surfaces: OrderedDict[str, str | None],
        lifecycle_ops: list[tuple[Literal["set", "delete"], str, str | None]],
        emit_eviction_warning: bool,
    ) -> tuple[dict[str, Any], str | None, list[_PreparedMessageBody]] | None:
        """Validates message version, updates staged surface state, and extracts bodies to expand."""
        msg_dict: dict[str, Any] = msg.model_dump(by_alias=True, exclude_none=True)
        raw_version = msg_dict.get("version")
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
                active_surfaces.pop(del_sid, None)
                lifecycle_ops.append(("delete", del_sid, None))

        prepared_bodies: list[_PreparedMessageBody] = []
        for body_key in ("surfaceUpdate", "createSurface", "updateComponents"):
            if body_key not in msg_dict or not isinstance(msg_dict[body_key], dict):
                continue
            body = dict(msg_dict[body_key])
            body_modified = False
            surface_id = body.get("surfaceId")
            if body_key == "createSurface" and isinstance(surface_id, str):
                cid = body.get("catalogId")
                inf_cid, trans_cid = self._resolve_surface_catalog_pair(
                    cid if isinstance(cid, str) else None,
                    is_v1_0=is_v1_0,
                    rewrite_create_surface=True,
                )
                if trans_cid != (cid if isinstance(cid, str) and cid else None):
                    if trans_cid is not None:
                        body["catalogId"] = trans_cid
                    else:
                        body.pop("catalogId", None)
                    body_modified = True
                self._record_surface_catalog(
                    active_surfaces,
                    surface_id,
                    inf_cid,
                    emit_warning=emit_eviction_warning,
                )
                lifecycle_ops.append(("set", surface_id, inf_cid))

            if isinstance(surface_id, str) and surface_id in active_surfaces:
                surface_known = True
                surface_catalog_id, transport_surface_catalog_id = (
                    self._resolve_surface_catalog_pair(
                        active_surfaces[surface_id],
                        is_v1_0=is_v1_0,
                        rewrite_create_surface=False,
                    )
                )
            else:
                surface_known = False
                surface_catalog_id = None
                transport_surface_catalog_id = None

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
                    surface_id=surface_id if isinstance(surface_id, str) else None,
                    surface_catalog_id=surface_catalog_id,
                    transport_surface_catalog_id=transport_surface_catalog_id,
                    surface_known=surface_known,
                )
            )
        return msg_dict, protocol_version, prepared_bodies

    def transform_to_transport(
        self,
        messages: Sequence[AgentToRendererMessage],
        *,
        surface_catalogs: Mapping[str, str | None] | None = None,
    ) -> list[AgentToRendererMessage]:
        """Lowers outbound inference messages by expanding macro components into primitive subtrees.

        Args:
            messages: Sequence of strongly-typed AgentToRendererMessage envelopes.
            surface_catalogs: Optional per-call mapping from ``surfaceId`` to its default
                ``catalogId`` (or ``None`` for a v1.0 surface created with no default
                catalog). When provided, surface lifecycle updates in ``messages`` apply
                only to a local copy rather than mutating instance state, allowing a
                single ``MacroExpander`` to be shared safely across sessions. When
                omitted, updates are staged locally and committed only if the call
                succeeds.

        Returns:
            List containing the lowered messages with expanded primitive components.
        """
        if not self.macros and self._target_family is None:
            return list(messages)

        active_surfaces: OrderedDict[str, str | None] = (
            OrderedDict(surface_catalogs)
            if surface_catalogs is not None
            else OrderedDict(self._surface_catalogs)
        )
        lifecycle_ops: list[tuple[Literal["set", "delete"], str, str | None]] = []

        result: list[AgentToRendererMessage] = []
        for msg in messages:
            prepared = self._prepare_message(
                msg,
                active_surfaces=active_surfaces,
                lifecycle_ops=lifecycle_ops,
                emit_eviction_warning=surface_catalogs is not None,
            )
            if prepared is None:
                result.append(msg)
                continue
            msg_dict, protocol_version, bodies = prepared
            for item in bodies:
                if item.components is not None:
                    item.body["components"] = self._expand_component_list(
                        item.components,
                        surface_id=item.surface_id,
                        surface_catalog_id=item.surface_catalog_id,
                        transport_surface_catalog_id=item.transport_surface_catalog_id,
                        surface_known=item.surface_known,
                        protocol_version=protocol_version,
                    )
                    item.body_modified = True
                if item.body_modified:
                    msg_dict[item.body_key] = item.body

            result.append(type(msg).model_validate(msg_dict))

        if surface_catalogs is None and lifecycle_ops:
            self._commit_surface_lifecycle(lifecycle_ops)
        return result

    async def atransform_to_transport(
        self,
        messages: Sequence[AgentToRendererMessage],
        *,
        surface_catalogs: Mapping[str, str | None] | None = None,
        max_concurrency: int | None = None,
    ) -> list[AgentToRendererMessage]:
        """Asynchronously lowers outbound messages, expanding sibling macros in parallel.

        Supports both synchronous and ``async def`` ``@macro`` functions. Envelopes are
        processed in order so ``createSurface`` and ``deleteSurface`` lifecycle updates
        take effect before subsequent ``updateComponents`` payloads; within each
        component list, independent macro invocations execute concurrently (optionally
        bounded by ``max_concurrency``) while preserving original component order.

        Args:
            messages: Sequence of strongly-typed AgentToRendererMessage envelopes.
            surface_catalogs: Optional per-call mapping from ``surfaceId`` to its default
                ``catalogId`` (or ``None`` for a v1.0 surface created with no default
                catalog). When provided, surface lifecycle updates apply only to a local
                copy without mutating instance state. When omitted, updates are staged
                locally and committed only if the call succeeds; concurrent callers
                sharing one ``MacroExpander`` across overlapping surface IDs should pass
                ``surface_catalogs`` explicitly.
            max_concurrency: Optional upper bound on simultaneously executing macro
                invocations (must be an ``int >= 1``). ``None`` (default) runs all
                sibling macros concurrently.

        Returns:
            List containing the lowered messages with expanded primitive components.

        Raises:
            ValueError: If ``max_concurrency`` is not ``None`` and is a ``bool`` or
                ``< 1``.
        """
        if max_concurrency is not None and (
            isinstance(max_concurrency, bool) or max_concurrency < 1
        ):
            raise ValueError(
                f"max_concurrency must be an int >= 1, got {max_concurrency!r}."
            )
        if not self.macros and self._target_family is None:
            return list(messages)

        active_surfaces: OrderedDict[str, str | None] = (
            OrderedDict(surface_catalogs)
            if surface_catalogs is not None
            else OrderedDict(self._surface_catalogs)
        )
        lifecycle_ops: list[tuple[Literal["set", "delete"], str, str | None]] = []
        semaphore = (
            asyncio.Semaphore(max_concurrency) if max_concurrency is not None else None
        )

        result: list[AgentToRendererMessage] = []
        for msg in messages:
            prepared = self._prepare_message(
                msg,
                active_surfaces=active_surfaces,
                lifecycle_ops=lifecycle_ops,
                emit_eviction_warning=surface_catalogs is not None,
            )
            if prepared is None:
                result.append(msg)
                continue
            msg_dict, protocol_version, bodies = prepared
            for item in bodies:
                if item.components is not None:
                    item.body["components"] = await self._aexpand_component_list(
                        item.components,
                        surface_id=item.surface_id,
                        surface_catalog_id=item.surface_catalog_id,
                        transport_surface_catalog_id=item.transport_surface_catalog_id,
                        surface_known=item.surface_known,
                        protocol_version=protocol_version,
                        semaphore=semaphore,
                    )
                    item.body_modified = True
                if item.body_modified:
                    msg_dict[item.body_key] = item.body

            result.append(type(msg).model_validate(msg_dict))

        if surface_catalogs is None and lifecycle_ops:
            self._commit_surface_lifecycle(lifecycle_ops)
        return result

    def transform_to_inference(
        self, messages: Sequence[AgentToRendererMessage]
    ) -> list[AgentToRendererMessage]:
        """Lifts transport messages to inference level (safe identity pass-through)."""
        return list(messages)

    def _inherits_enclosing_catalog(
        self,
        c_name: str,
        *,
        depth: int,
        enclosing_catalog_id: str | None,
        surface_catalog_id: str | None,
        active_macros: frozenset[str],
    ) -> bool:
        """Returns whether an unannotated nested component inherits ``enclosing_catalog_id``."""
        if depth == 0 or enclosing_catalog_id is None:
            return False
        if (
            surface_catalog_id is not None
            and surface_catalog_id != enclosing_catalog_id
            and surface_catalog_id != self.macro_catalog_id
            and surface_catalog_id not in self._catalog_base_components
        ):
            return False
        if any(c_name in comps for comps in self._catalog_base_components.values()):
            return False
        if c_name in active_macros and not any(self._catalog_base_components.values()):
            return False
        return True

    def _resolve_macro_invocation(
        self,
        comp: dict[str, Any],
        *,
        depth: int,
        surface_id: str | None,
        surface_catalog_id: str | None,
        surface_known: bool,
        is_v1_0: bool,
        active_macros: frozenset[str],
        enclosing_catalog_id: str | None,
    ) -> tuple[_MacroMetadata, str, str | None, str | None, dict[str, Any]] | None:
        """Resolves whether ``comp`` invokes a registered macro and extracts its params."""
        c_name = comp.get("component")
        c_id = comp.get("id")
        if not isinstance(c_name, str):
            return None

        meta = self.processor.get_macro(c_name)
        effective_catalog_id: str | None = None
        raw_cid = get_envelope_value(
            comp,
            "catalogId",
            at_least_v10=is_v1_0,
            custom_properties=meta.parameters if meta is not None else (),
        )

        if meta is not None:
            if raw_cid is not None:
                if not isinstance(raw_cid, str) or not raw_cid:
                    logger.warning(
                        "Skipping macro %r on component %r: invalid catalogId %r",
                        c_name,
                        c_id,
                        raw_cid,
                    )
                    meta = None
                else:
                    effective_catalog_id = raw_cid
            elif self._inherits_enclosing_catalog(
                c_name,
                depth=depth,
                enclosing_catalog_id=enclosing_catalog_id,
                surface_catalog_id=surface_catalog_id,
                active_macros=active_macros,
            ):
                effective_catalog_id = enclosing_catalog_id
            else:
                effective_catalog_id = surface_catalog_id

        if meta is not None and depth > 0 and raw_cid is None:
            if any(c_name in comps for comps in self._catalog_base_components.values()):
                meta = None

        if meta is not None and c_name in active_macros:
            is_base_primitive = (
                effective_catalog_id != enclosing_catalog_id
                or (
                    effective_catalog_id is not None
                    and c_name
                    in self._catalog_base_components.get(effective_catalog_id, set())
                )
                or (
                    raw_cid is None
                    and any(
                        c_name in comps
                        for comps in self._catalog_base_components.values()
                    )
                )
            )
            if is_base_primitive:
                meta = None

        if meta is not None:
            if self.catalog_id is not None:
                if effective_catalog_id != self.catalog_id:
                    if raw_cid is None and not surface_known and depth == 0:
                        logger.debug(
                            "Skipping scoped macro %r on component %r: surface"
                            " %r has no known catalogId (expected %r)",
                            c_name,
                            c_id,
                            surface_id,
                            self.catalog_id,
                        )
                    meta = None
            elif self._catalog_base_components:
                if effective_catalog_id is not None:
                    if (
                        effective_catalog_id not in self._catalog_base_components
                        and effective_catalog_id != self.macro_catalog_id
                    ):
                        meta = None
                    elif c_name in self._catalog_base_components.get(
                        effective_catalog_id, set()
                    ) and (
                        self.passthrough_components is None
                        or c_name in self.passthrough_components
                    ):
                        meta = None

        if meta is None:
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
                    at_least_v10=is_v1_0,
                    custom_properties=meta.parameters,
                )
            }
        return (
            meta,
            c_name,
            c_id if isinstance(c_id, str) else None,
            effective_catalog_id,
            params,
        )

    def _handle_expansion_error(
        self,
        exc: Exception,
        *,
        c_name: str,
        c_id: str | None,
        max_depth: int,
        comp: dict[str, Any],
    ) -> list[dict[str, Any]]:
        """Applies structural vs runtime error policy shared by sync and async expansion."""
        if isinstance(exc, (A2uiRecursionError, RecursionError)):
            raise A2uiRecursionError(
                f"Macro expansion exceeded maximum recursion depth of {max_depth}."
            ) from exc
        if isinstance(exc, (_MacroProtocolError, A2uiCatalogError)):
            raise exc
        if self.on_error == "raise":
            if isinstance(exc, A2uiValidationError):
                raise exc
            raise A2uiValidationError(
                f"Failed to expand macro {c_name!r} (id={c_id!r}): {exc}"
            ) from exc
        logger.error("Failed to expand macro %r: %s", c_name, exc, exc_info=True)
        return [comp]

    def _expand_component_list(
        self,
        components: list[dict[str, Any]],
        *,
        depth: int = 0,
        max_depth: int = 16,
        surface_id: str | None = None,
        surface_catalog_id: str | None = None,
        transport_surface_catalog_id: str | None = None,
        surface_known: bool = False,
        protocol_version: str | None = None,
        active_macros: frozenset[str] = frozenset(),
        enclosing_catalog_id: str | None = None,
    ) -> list[dict[str, Any]]:
        """Expands macro components in a flat component list."""
        if depth > max_depth:
            raise A2uiRecursionError(
                f"Macro expansion exceeded maximum recursion depth of {max_depth}."
            )

        is_v1_0 = protocol_version == to_version_number(ProtocolVersion.V1_0)
        expanded: list[dict[str, Any]] = []
        for comp in components:
            if not isinstance(comp, dict):
                expanded.append(comp)
                continue

            resolved = self._resolve_macro_invocation(
                comp,
                depth=depth,
                surface_id=surface_id,
                surface_catalog_id=surface_catalog_id,
                surface_known=surface_known,
                is_v1_0=is_v1_0,
                active_macros=active_macros,
                enclosing_catalog_id=enclosing_catalog_id,
            )
            if resolved is None:
                expanded.append(comp)
                continue

            meta, c_name, c_id, effective_catalog_id, params = resolved
            try:
                expanded_macro = self.processor.expand(
                    c_name,
                    params,
                    instance_id=c_id,
                    protocol_version=protocol_version,
                )
                _apply_envelope_fields(
                    comp,
                    declared_params=meta.parameters,
                    expanded_macro=expanded_macro,
                    instance_id=c_id,
                    protocol_version=protocol_version,
                )
                expanded_sub = self._expand_component_list(
                    expanded_macro,
                    depth=depth + 1,
                    max_depth=max_depth,
                    surface_id=surface_id,
                    surface_catalog_id=surface_catalog_id,
                    transport_surface_catalog_id=transport_surface_catalog_id,
                    surface_known=surface_known,
                    protocol_version=protocol_version,
                    active_macros=active_macros | {c_name},
                    enclosing_catalog_id=effective_catalog_id or self.catalog_id,
                )
            except Exception as exc:
                expanded.extend(
                    self._handle_expansion_error(
                        exc,
                        c_name=c_name,
                        c_id=c_id,
                        max_depth=max_depth,
                        comp=comp,
                    )
                )
            else:
                if depth == 0:
                    self._stamp_lowered_primitives(
                        expanded_sub,
                        surface_id=surface_id,
                        transport_surface_catalog_id=transport_surface_catalog_id,
                        surface_known=surface_known,
                        is_v1_0=is_v1_0,
                    )
                expanded.extend(expanded_sub)

        return expanded

    async def _aexpand_component_list(
        self,
        components: list[dict[str, Any]],
        *,
        depth: int = 0,
        max_depth: int = 16,
        surface_id: str | None = None,
        surface_catalog_id: str | None = None,
        transport_surface_catalog_id: str | None = None,
        surface_known: bool = False,
        protocol_version: str | None = None,
        active_macros: frozenset[str] = frozenset(),
        enclosing_catalog_id: str | None = None,
        semaphore: asyncio.Semaphore | None = None,
    ) -> list[dict[str, Any]]:
        """Asynchronously expands macro components, running siblings concurrently."""
        if depth > max_depth:
            raise A2uiRecursionError(
                f"Macro expansion exceeded maximum recursion depth of {max_depth}."
            )

        is_v1_0 = protocol_version == to_version_number(ProtocolVersion.V1_0)
        slots: list[list[dict[str, Any]]] = []
        pending: list[
            tuple[
                int,
                dict[str, Any],
                tuple[_MacroMetadata, str, str | None, str | None, dict[str, Any]],
            ]
        ] = []
        for idx, comp in enumerate(components):
            if not isinstance(comp, dict):
                slots.append([comp])
                continue
            resolved = self._resolve_macro_invocation(
                comp,
                depth=depth,
                surface_id=surface_id,
                surface_catalog_id=surface_catalog_id,
                surface_known=surface_known,
                is_v1_0=is_v1_0,
                active_macros=active_macros,
                enclosing_catalog_id=enclosing_catalog_id,
            )
            if resolved is None:
                slots.append([comp])
                continue
            slots.append([])
            pending.append((idx, comp, resolved))

        if not pending:
            return list(components)

        async def _expand_resolved(
            comp: dict[str, Any],
            resolved: tuple[
                _MacroMetadata, str, str | None, str | None, dict[str, Any]
            ],
        ) -> list[dict[str, Any]]:
            meta, c_name, c_id, effective_catalog_id, params = resolved
            try:
                # Acquire semaphore strictly around macro execution (not across recursive
                # nested expansion) so max_concurrency=1 cannot deadlock on nested macros.
                if semaphore is not None:
                    async with semaphore:
                        expanded_macro = await self.processor.aexpand(
                            c_name,
                            params,
                            instance_id=c_id,
                            protocol_version=protocol_version,
                        )
                else:
                    expanded_macro = await self.processor.aexpand(
                        c_name,
                        params,
                        instance_id=c_id,
                        protocol_version=protocol_version,
                    )
                _apply_envelope_fields(
                    comp,
                    declared_params=meta.parameters,
                    expanded_macro=expanded_macro,
                    instance_id=c_id,
                    protocol_version=protocol_version,
                )
                expanded_sub = await self._aexpand_component_list(
                    expanded_macro,
                    depth=depth + 1,
                    max_depth=max_depth,
                    surface_id=surface_id,
                    surface_catalog_id=surface_catalog_id,
                    transport_surface_catalog_id=transport_surface_catalog_id,
                    surface_known=surface_known,
                    protocol_version=protocol_version,
                    active_macros=active_macros | {c_name},
                    enclosing_catalog_id=effective_catalog_id or self.catalog_id,
                    semaphore=semaphore,
                )
            except Exception as exc:
                return self._handle_expansion_error(
                    exc,
                    c_name=c_name,
                    c_id=c_id,
                    max_depth=max_depth,
                    comp=comp,
                )
            else:
                if depth == 0:
                    self._stamp_lowered_primitives(
                        expanded_sub,
                        surface_id=surface_id,
                        transport_surface_catalog_id=transport_surface_catalog_id,
                        surface_known=surface_known,
                        is_v1_0=is_v1_0,
                    )
                return expanded_sub

        tasks = [
            asyncio.create_task(_expand_resolved(comp, resolved))
            for _, comp, resolved in pending
        ]
        try:
            chunks = await asyncio.gather(*tasks)
        except BaseException:
            for task in tasks:
                if not task.done():
                    task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
            raise

        for (idx, _, _), chunk in zip(pending, chunks):
            slots[idx] = chunk

        expanded: list[dict[str, Any]] = []
        for slot in slots:
            expanded.extend(slot)
        return expanded


__all__ = ["MacroExpander"]

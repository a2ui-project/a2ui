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

"""Data models for decision-model gated templates."""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from typing import Any, Literal

from a2ui.core import A2uiValidationError
from a2ui.core.schema import AgentToRendererMessage

GATE_EXTENSION_KEY = "a2ui_gate"
VARIANT_EXTENSION_KEY = "a2ui_variant"


@dataclass(frozen=True)
class GateSpec:
    """Boolean visibility gate attached to one template component."""

    component_id: str
    condition: str
    threshold: float = 0.5


@dataclass(frozen=True)
class VariantOption:
    """One mutually exclusive component variant inside a `VariantGroupSpec`."""

    component_id: str
    name: str
    description: str


@dataclass(frozen=True)
class VariantGroupSpec:
    """Mutually exclusive named variants competing in one `CHOICE` question."""

    group: str
    prompt: str
    options: tuple[VariantOption, ...]
    allow_none: bool = False
    min_confidence: float = 0.0


def _upsert_mapping_components(
    raw_comps: Any,
    by_id: dict[str, Mapping[str, Any]],
    anonymous: list[Mapping[str, Any]],
) -> None:
    """Upserts mapping items from `raw_comps` by `id`, preserving insertion order."""
    if not isinstance(raw_comps, Sequence) or isinstance(raw_comps, (str, bytes)):
        return
    for comp in raw_comps:
        if not isinstance(comp, Mapping):
            continue
        cid = comp.get("id")
        if isinstance(cid, str):
            by_id[cid] = comp
        else:
            anonymous.append(comp)


@dataclass(frozen=True)
class GatedTemplateSpec:
    """Hand-authored A2UI v1.0 surface with optional gated regions and variants.

    Components carry gate and variant annotations under `@metadata.extensions`
    (`a2ui_gate` and `a2ui_variant`), so the base template remains valid A2UI
    v1.0 JSON even without pruning.
    """

    id: str
    description: str
    components: tuple[Mapping[str, Any], ...]
    catalog_id: str | None = None
    required_paths: tuple[str, ...] = ()
    default_data: Mapping[str, Any] = field(default_factory=dict)
    send_data_model: bool = False

    def __post_init__(self) -> None:
        if not isinstance(self.id, str) or not self.id.strip():
            raise ValueError("GatedTemplateSpec.id must be a non-empty string.")
        if self.id.strip() == "none":
            raise ValueError(
                "GatedTemplateSpec.id cannot be 'none' (reserved for abstention)."
            )

    @classmethod
    def from_messages(
        cls,
        id: str,
        description: str,
        messages: Sequence[Mapping[str, Any] | AgentToRendererMessage],
        *,
        required_paths: Sequence[str] = (),
    ) -> GatedTemplateSpec:
        """Constructs a `GatedTemplateSpec` from v1.0 wire messages.

        Collects component dicts from both `createSurface.components` and
        `updateComponents.components` (upserting by `id` in insertion order),
        reads `catalogId`, `dataModel`, and `sendDataModel` from `createSurface`,
        and rejects messages targeting mixed `surfaceId` values.
        """
        catalog_id: str | None = None
        default_data: dict[str, Any] = {}
        send_data_model = False
        seen_surface_ids: set[str] = set()
        by_id: dict[str, Mapping[str, Any]] = {}
        anonymous: list[Mapping[str, Any]] = []
        for raw_msg in messages:
            msg: Mapping[str, Any] = (
                raw_msg
                if isinstance(raw_msg, Mapping)
                else raw_msg.model_dump(by_alias=True, exclude_none=True)
            )
            for op_val in msg.values():
                if isinstance(op_val, Mapping) and isinstance(
                    op_val.get("surfaceId"), str
                ):
                    seen_surface_ids.add(op_val["surfaceId"])
            if len(seen_surface_ids) > 1:
                raise A2uiValidationError(
                    f"GatedTemplateSpec {id!r}: messages target multiple surfaceIds"
                    f" {sorted(seen_surface_ids)}."
                )
            create_op = msg.get("createSurface")
            if isinstance(create_op, Mapping):
                if catalog_id is None and isinstance(create_op.get("catalogId"), str):
                    catalog_id = str(create_op["catalogId"])
                if isinstance(create_op.get("dataModel"), Mapping):
                    default_data.update(create_op["dataModel"])
                if isinstance(create_op.get("sendDataModel"), bool):
                    send_data_model = create_op["sendDataModel"]
                _upsert_mapping_components(
                    create_op.get("components"), by_id, anonymous
                )
            update_op = msg.get("updateComponents")
            if isinstance(update_op, Mapping):
                _upsert_mapping_components(
                    update_op.get("components"), by_id, anonymous
                )
        return cls(
            id=id,
            description=description,
            components=tuple([*by_id.values(), *anonymous]),
            catalog_id=catalog_id,
            required_paths=tuple(required_paths),
            default_data=default_data,
            send_data_model=send_data_model,
        )


@dataclass(frozen=True)
class GateDecisionRecord:
    """Recorded outcome of one boolean gate or variant group decision."""

    kind: Literal["gate", "variant"]
    target: str
    chosen: str
    probability: float
    kept_component_ids: tuple[str, ...] = ()
    pruned_component_ids: tuple[str, ...] = ()


@dataclass(frozen=True)
class GatedTemplateResult:
    """Outcome of evaluating and pruning a `GatedTemplateSpec`."""

    messages: list[AgentToRendererMessage] = field(default_factory=list)
    template_id: str | None = None
    kept_component_ids: tuple[str, ...] = ()
    pruned_component_ids: tuple[str, ...] = ()
    decisions: tuple[GateDecisionRecord, ...] = ()
    decision_calls: int = 0
    abstained: bool = False
    reason: str = ""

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

"""Decision-model pointer binder for surface templates, `@macro`, and Client-Side Templates."""

from __future__ import annotations

from collections.abc import Callable, Collection, Mapping, Sequence
from dataclasses import dataclass, field
import math
from typing import Any, Protocol
from weakref import WeakKeyDictionary

from a2ui.core import (
    A2uiCatalogError,
    A2uiValidationError,
    CatalogApi,
    to_protocol_version,
)
from a2ui.core.schema import AgentToRendererMessage
from a2ui.experimental.decision import (
    ActionSpec,
    ComponentKey,
    ComponentNodeSpec,
    ConversationTurn,
    DecisionAnswer,
    DecisionBatch,
    DecisionModel,
    DecisionModelError,
    DecisionQuestion,
    PointerSummary,
    QuestionKind,
    SemanticType,
)
from a2ui.inference_formats import to_message_dicts, to_message_models
from a2ui.transformers.macros import MacroExpander
from a2ui.utils import (
    RendererState,
    validate_payload,
)

from .._internal import (
    _compose_secret_filter,
    _to_jsonable,
    _validate_unit_interval,
)
from .._warnings import experimental
from ..catalog_graph import _build_catalog_decision_graph
from ..models import _coerce_decision_payload
from ..payload_inspector import (
    _inspect_pointers,
    _redact_payload,
    _redact_payload_with_status,
)
from ..runtime import _invoke_decision_model

from ._prompt import BindingState, StateFormatter, _format_binding_state
from ._slots import (
    build_slot_question,
    decode_slot_answer,
    resolve_json_pointer,
    slot_question_id,
)
from ._targets import (
    SurfaceTemplate,
    TargetSpec,
    is_bindable_component,
    make_component_target,
    make_template_target,
    validate_macro_node_slots,
    validate_macro_registration,
)

DEFAULT_MIN_CONFIDENCE = 0.65
DEFAULT_MAX_PAIRS = 400
DEFAULT_BOOLEAN_THRESHOLD = 0.5
DEFAULT_ARRAY_WRAPPER_KEY = "items"
_DEFAULT_MACRO_CATALOG_ID = "https://a2ui.org/catalogs/macros"
_SELECT_TARGET_ID = "select:target"
_UNSET: Any = object()


class PointerInspector(Protocol):
    """Lists the bindable JSON Pointers of a payload.

    The default is `inspect_pointers`. A replacement must not return a pointer
    that `redact_payload` removes for the same `exclude` and `mutable_paths`,
    because the surface's data model is the redacted payload.
    """

    def __call__(
        self,
        data: Mapping[str, Any],
        *,
        exclude: Collection[str],
        mutable_paths: Collection[str],
        labels: Mapping[str, str] | None,
    ) -> Sequence[PointerSummary]:
        """Returns the pointers the decision model may bind.

        Args:
            data: Root mapping of the payload.
            exclude: JSON Pointer paths to leave out.
            mutable_paths: JSON Pointer paths marked user-editable.
            labels: Display label overrides keyed by JSON Pointer.
        """
        ...


@dataclass(frozen=True)
class BindResult:
    """Outcome of binding a tool output onto a registered A2UI surface target.

    Attributes:
        messages: Validated A2UI v1.0 wire messages, or empty when abstained.
        abstained: Whether the binder declined to synthesize a surface.
        reason: Human-readable explanation when `abstained` is True.
        target_id: Selected target key (`template:<id>` or
            `<catalog_id>:<component_name>`), or None when abstained.
        confidence: Winning target probability from `select:target`.
        bindings: Bound slot values for a component target, or empty for
            surface templates or abstentions.
        decision_calls: Number of decision model calls made. It is 0 or 1
            unless the questions exceed `max_pairs`, in which case target
            selection is one call and the winner's slots take one call per
            `max_pairs` question-candidate pairs.
    """

    messages: list[AgentToRendererMessage] = field(default_factory=list)
    abstained: bool = False
    reason: str = ""
    target_id: str | None = None
    confidence: float = 0.0
    bindings: Mapping[str, Any] = field(default_factory=dict)
    decision_calls: int = 0


@dataclass(frozen=True)
class _Prompt:
    """The parts of a `DecisionBatch` that every call of one binding shares."""

    state: str
    context: Mapping[str, Any]
    conversation: tuple[ConversationTurn, ...]

    def batch(self, questions: Sequence[DecisionQuestion]) -> DecisionBatch:
        return DecisionBatch(
            shared_context=dict(self.context),
            questions=tuple(questions),
            state=self.state,
            conversation=self.conversation,
        )


def _normalize_tool_output(
    tool_output: Any, array_wrapper_key: str
) -> dict[str, Any] | None:
    """Normalizes a mapping, root sequence, or JSON string into a root data dict."""
    if isinstance(tool_output, str):
        try:
            coerced = _coerce_decision_payload(tool_output)
        except (TypeError, ValueError, A2uiValidationError):
            return None
        tool_output = coerced
    if isinstance(tool_output, Mapping):
        normalized = _to_jsonable(dict(tool_output))
        return (
            dict(normalized) if isinstance(normalized, Mapping) else dict(tool_output)
        )
    if isinstance(tool_output, Sequence) and not isinstance(
        tool_output, (str, bytes, bytearray, memoryview)
    ):
        normalized_seq = _to_jsonable(list(tool_output))
        return {
            array_wrapper_key: (
                list(normalized_seq)
                if isinstance(normalized_seq, Sequence)
                and not isinstance(normalized_seq, (str, bytes, bytearray))
                else list(tool_output)
            )
        }
    return None


def _normalize_actions(actions: Sequence[ActionSpec | str]) -> tuple[ActionSpec, ...]:
    """Converts string or `ActionSpec` entries into a normalized tuple."""
    normalized: list[ActionSpec] = []
    seen: set[str] = set()
    for item in actions:
        spec = item if isinstance(item, ActionSpec) else ActionSpec(id=item, label=item)
        if spec.id not in seen:
            seen.add(spec.id)
            normalized.append(spec)
    return tuple(normalized)


def _chunk_by_pairs(
    questions: Sequence[DecisionQuestion], max_pairs: int
) -> list[list[DecisionQuestion]]:
    """Splits `questions` into batches of at most `max_pairs` candidate pairs.

    A question with more candidates than `max_pairs` gets a batch of its own.
    """
    chunks: list[list[DecisionQuestion]] = []
    current: list[DecisionQuestion] = []
    pairs = 0
    for question in questions:
        count = len(question.candidates())
        if current and pairs + count > max_pairs:
            chunks.append(current)
            current, pairs = [], 0
        current.append(question)
        pairs += count
    if current:
        chunks.append(current)
    return chunks


def _check_surface_ids(
    template: SurfaceTemplate,
    messages: Sequence[AgentToRendererMessage],
    surface_id: str,
) -> None:
    """Checks that every message a template rendered targets `surface_id`.

    Raises:
        A2uiValidationError: If a message targets another surface.
    """
    for msg in messages:
        dumped = msg.model_dump(by_alias=True, exclude_none=True)
        for operation in dumped.values():
            if not isinstance(operation, Mapping) or "surfaceId" not in operation:
                continue
            if operation["surfaceId"] != surface_id:
                raise A2uiValidationError(
                    f"Surface template {template.id!r} rendered a message for"
                    f" surface {operation['surfaceId']!r} instead of {surface_id!r}."
                )


@dataclass(frozen=True)
class BinderConfig:
    """Configuration thresholds and hooks for `ToolPointerBinder`.

    Mirrors `CascadeConfig` so callers can configure a binder without passing
    individual tuning keyword arguments.

    Attributes:
        min_confidence: Minimum probability required to bind a target or slot.
        max_pairs: Maximum pointer/slot pairs per decision batch.
        boolean_threshold: Threshold for binding boolean slots to `True`.
        array_wrapper_key: Wrapper key when the tool output is a root sequence.
        state_formatter: Optional custom state text formatter.
        pointer_inspector: Optional custom pointer inspector.
        is_secret: Optional secret predicate composed additively with
            `a2ui.experimental.decision.payload.is_secret_pointer`; pass
            `a2ui.experimental.decision.payload.DefaultSecretFilter(allowlist=...)`
            to selectively allow default secret keys.
    """

    min_confidence: float = DEFAULT_MIN_CONFIDENCE
    max_pairs: int = DEFAULT_MAX_PAIRS
    boolean_threshold: float = DEFAULT_BOOLEAN_THRESHOLD
    array_wrapper_key: str = DEFAULT_ARRAY_WRAPPER_KEY
    state_formatter: StateFormatter | None = None
    pointer_inspector: PointerInspector | None = None
    is_secret: Callable[[PointerSummary], bool] | None = None

    def __post_init__(self) -> None:
        object.__setattr__(
            self,
            "min_confidence",
            _validate_unit_interval(self.min_confidence, name="min_confidence"),
        )
        if (
            isinstance(self.max_pairs, bool)
            or not isinstance(self.max_pairs, int)
            or self.max_pairs < 1
        ):
            raise ValueError(f"max_pairs must be >= 1, got {self.max_pairs}.")
        object.__setattr__(
            self,
            "boolean_threshold",
            _validate_unit_interval(self.boolean_threshold, name="boolean_threshold"),
        )
        if not isinstance(self.array_wrapper_key, str) or not self.array_wrapper_key:
            raise ValueError("array_wrapper_key must be a non-empty string.")


@experimental
class ToolPointerBinder:
    """Binds structured tool outputs onto surface templates, `@macro`s, or CSTs.

    Unifies whole-surface templates (such as `ExpressSurfaceTemplate`),
    server-side `@macro` definitions, and pre-registered Client-Side Templates
    behind a single decision-model binding step and stateless
    `lower_for_transport` validation.
    """

    def __init__(
        self,
        decision_model: DecisionModel,
        *,
        transport_catalogs: Sequence[CatalogApi],
        macros: Sequence[Callable[..., Any]] = (),
        surface_templates: Sequence[SurfaceTemplate] = (),
        macro_catalog_id: str | None = None,
        component_targets: Sequence[ComponentKey | str] | None = None,
        template_catalogs: Collection[str] = (),
        config: BinderConfig | None = None,
        min_confidence: float = _UNSET,
        max_pairs: int = _UNSET,
        boolean_threshold: float = _UNSET,
        array_wrapper_key: str = _UNSET,
        state_formatter: StateFormatter | None = _UNSET,
        pointer_inspector: PointerInspector | None = _UNSET,
        is_secret: Callable[[PointerSummary], bool] | None = _UNSET,
    ) -> None:
        """Initializes a `ToolPointerBinder` and validates registered targets.

        Args:
            decision_model: Async callable answering target and slot questions.
            transport_catalogs: Validated v1.0 catalogs accepted by the client
                renderer (including any pre-registered Client-Side Templates).
            macros: Optional `@macro`-decorated Python component definitions.
                Each is a target. When a transport catalog defines a component
                of the same name, that component is the target instead.
            surface_templates: Optional whole-surface templates, such as
                `ExpressSurfaceTemplate`.
            macro_catalog_id: Optional catalog ID for macro components.
            component_targets: Optional explicit `(catalog_id, name)` keys or
                bare component names to expose as the only component targets.
                A bare name that several catalogs define is rejected.
            template_catalogs: Optional IDs of transport catalogs whose
                components are Client-Side Templates. Every bindable component
                of these catalogs that has no child slots becomes a target.
                Components of other catalogs are targets only when listed in
                `component_targets` or shadowing a macro.
            min_confidence: Minimum `select:target` probability required to
                emit a surface (defaults to 0.65).
            max_pairs: Maximum `(question, candidate)` pairs in one model call
                (defaults to 400). Above it, target selection and slot filling
                run as separate calls.
            boolean_threshold: The "yes" probability at or above which a
                boolean slot is bound to true (defaults to 0.5).
            array_wrapper_key: The key a tool output that is a JSON array is
                wrapped under to form the data model (defaults to "items").
            state_formatter: Optional callable formatting the state text shown
                to the decision model. Defaults to English text listing the
                intent, tool, pointers, and actions.
            pointer_inspector: Optional replacement for `inspect_pointers`.
            is_secret: Optional predicate reporting whether a pointer names a
                secret, used for both the pointers offered to the model and
                the data model sent to the renderer. Composed additively (OR)
                with `a2ui.experimental.decision.payload.is_secret_pointer`;
                pass `a2ui.experimental.decision.payload.DefaultSecretFilter(allowlist=...)`
                to selectively allow default secret keys.

        Raises:
            TypeError: If `decision_model` is not callable, or
                `template_catalogs` is a string.
            ValueError: If `transport_catalogs` or `array_wrapper_key` is
                empty, `min_confidence` or `boolean_threshold` is outside
                `[0.0, 1.0]`, `max_pairs < 1`, or both `component_targets` and
                `template_catalogs` are given.
            A2uiCatalogError: If a transport catalog does not target protocol
                v1.0, `template_catalogs` or `component_targets` names an
                unknown or ambiguous entry, two surface templates share an ID,
                or a registered `@macro` takes an `id` or `component`
                parameter, declares unsupported `Child`, `ChildList`,
                `CheckRule`, or nested model parameters, or has no parameter
                that can bind data, a string or number, or an action.
        """
        if not callable(decision_model):
            raise TypeError("ToolPointerBinder requires a callable DecisionModel.")
        if not transport_catalogs:
            raise ValueError("transport_catalogs must be non-empty.")
        individual_kwargs = {
            "min_confidence": min_confidence,
            "max_pairs": max_pairs,
            "boolean_threshold": boolean_threshold,
            "array_wrapper_key": array_wrapper_key,
            "state_formatter": state_formatter,
            "pointer_inspector": pointer_inspector,
            "is_secret": is_secret,
        }
        explicit_kwargs = [k for k, v in individual_kwargs.items() if v is not _UNSET]
        if config is not None and explicit_kwargs:
            raise ValueError(
                "Pass either config or individual tuning keyword arguments, not"
                f" both (got config alongside {', '.join(explicit_kwargs)})."
            )
        resolved_config = (
            config
            if config is not None
            else BinderConfig(
                min_confidence=(
                    DEFAULT_MIN_CONFIDENCE
                    if min_confidence is _UNSET
                    else min_confidence
                ),
                max_pairs=DEFAULT_MAX_PAIRS if max_pairs is _UNSET else max_pairs,
                boolean_threshold=(
                    DEFAULT_BOOLEAN_THRESHOLD
                    if boolean_threshold is _UNSET
                    else boolean_threshold
                ),
                array_wrapper_key=(
                    DEFAULT_ARRAY_WRAPPER_KEY
                    if array_wrapper_key is _UNSET
                    else array_wrapper_key
                ),
                state_formatter=(
                    None if state_formatter is _UNSET else state_formatter
                ),
                pointer_inspector=(
                    None if pointer_inspector is _UNSET else pointer_inspector
                ),
                is_secret=None if is_secret is _UNSET else is_secret,
            )
        )
        if isinstance(template_catalogs, (str, bytes)):
            raise TypeError(
                "template_catalogs must be a collection of catalog IDs, not a string."
            )
        if component_targets is not None and template_catalogs:
            raise ValueError(
                "Pass either component_targets or template_catalogs, not both."
            )
        for catalog in transport_catalogs:
            if to_protocol_version(catalog.protocol_version) != to_protocol_version(
                "1.0"
            ):
                raise A2uiCatalogError(
                    "ToolPointerBinder emits v1.0 messages, but transport catalog"
                    f" {catalog.catalog_id!r} targets {catalog.protocol_version}."
                )

        self._decision_model = decision_model
        self._transport_catalogs = tuple(transport_catalogs)
        self._macros = tuple(macros)
        self._macro_catalog_id = macro_catalog_id or _DEFAULT_MACRO_CATALOG_ID
        self._min_confidence = resolved_config.min_confidence
        self._max_pairs = resolved_config.max_pairs
        self._boolean_threshold = resolved_config.boolean_threshold
        self._array_wrapper_key = resolved_config.array_wrapper_key
        self._state_formatter = resolved_config.state_formatter or _format_binding_state
        self._pointer_inspector = resolved_config.pointer_inspector
        self._is_secret = _compose_secret_filter(resolved_config.is_secret)

        transport_ids = {c.catalog_id for c in self._transport_catalogs}
        unknown_template_catalogs = sorted(set(template_catalogs) - transport_ids)
        if unknown_template_catalogs:
            raise A2uiCatalogError(
                "template_catalogs names catalogs that are not in"
                f" transport_catalogs: {unknown_template_catalogs}."
            )
        self._template_catalog_ids = frozenset(template_catalogs)

        validated_macro_names = [validate_macro_registration(fn) for fn in self._macros]
        self._registered_macro_names = frozenset(validated_macro_names)
        transport_component_names = {
            name for cat in self._transport_catalogs for name in cat.components
        }
        unshadowed_macros = [
            fn
            for fn, name in zip(self._macros, validated_macro_names, strict=True)
            if name not in transport_component_names
        ]
        if unshadowed_macros:
            self._macro_expander: MacroExpander | None = MacroExpander(
                unshadowed_macros,
                catalog_id=self._macro_catalog_id,
                base_catalogs=self._transport_catalogs,
                on_error="raise",
            )
            self._inference_catalogs: tuple[CatalogApi, ...] = tuple(
                self._macro_expander.transform_catalogs(self._transport_catalogs)
            )
        else:
            self._macro_expander = None
            self._inference_catalogs = tuple(self._transport_catalogs)
        self._graph = _build_catalog_decision_graph(self._inference_catalogs)
        self._sidecar_surfaces_by_state: WeakKeyDictionary[
            RendererState, dict[str, str | None]
        ] = WeakKeyDictionary()
        self._targets = self._build_targets(
            surface_templates=surface_templates,
            validated_macro_names=validated_macro_names,
            component_targets=component_targets,
        )

    def target_keys(self) -> tuple[str, ...]:
        """Returns the registered target keys in registration order."""
        return tuple(t.target_key for t in self._targets)

    def _build_targets(
        self,
        *,
        surface_templates: Sequence[SurfaceTemplate],
        validated_macro_names: Sequence[str],
        component_targets: Sequence[ComponentKey | str] | None,
    ) -> tuple[TargetSpec, ...]:
        """Collects surface template, macro, and Client-Side Template targets."""
        targets: list[TargetSpec] = []
        seen_keys: set[str] = set()

        transport_ids = {c.catalog_id for c in self._transport_catalogs}
        allowed_template_catalog_ids = set(transport_ids)
        if self._macro_expander is not None:
            allowed_template_catalog_ids.add(self._macro_catalog_id)
        for template in surface_templates:
            template_catalog_id = getattr(template, "catalog_id", None)
            if (
                template_catalog_id is not None
                and template_catalog_id not in allowed_template_catalog_ids
            ):
                raise A2uiCatalogError(
                    f"Surface template {template.id!r} targets unknown catalog_id"
                    f" {template_catalog_id!r}."
                )
            target = make_template_target(template)
            if target.target_key in seen_keys:
                raise A2uiCatalogError(
                    f"Duplicate surface template target '{template.id}'."
                )
            seen_keys.add(target.target_key)
            targets.append(target)

        for macro_name in validated_macro_names:
            node = self._graph.get_component_by_key(
                (self._macro_catalog_id, macro_name)
            )
            if node is not None:
                validate_macro_node_slots(self._graph, macro_name, node)

        selected_nodes = self._select_component_nodes(
            validated_macro_names=validated_macro_names,
            component_targets=component_targets,
        )
        for node in selected_nodes:
            is_macro = node.catalog_id not in transport_ids
            target = make_component_target(self._graph, node, is_macro=is_macro)
            if target.target_key not in seen_keys:
                seen_keys.add(target.target_key)
                targets.append(target)

        return tuple(targets)

    def _catalogs_defining(self, component_name: str) -> list[str]:
        """Returns the IDs of the catalogs that define `component_name`."""
        return [
            catalog.catalog_id
            for catalog in self._inference_catalogs
            if component_name in catalog.components
        ]

    def _resolve_explicit_component_nodes(
        self, component_targets: Sequence[ComponentKey | str]
    ) -> list[ComponentNodeSpec]:
        """Resolves an explicit `component_targets` list from the decision graph."""
        resolved: list[ComponentNodeSpec] = []
        for key in component_targets:
            node = self._graph.get_component(key)
            if node is None and isinstance(key, str):
                defining = self._catalogs_defining(key)
                if len(defining) == 1:
                    node = self._graph.get_component_by_key((defining[0], key))
                elif len(defining) > 1:
                    raise A2uiCatalogError(
                        f"Component target {key!r} is ambiguous: catalogs"
                        f" {defining} each define it. Use a (catalog_id, name)"
                        " key."
                    )
            if node is None:
                raise A2uiCatalogError(f"Unknown component target {key!r}.")
            if not is_bindable_component(self._graph, node):
                raise A2uiCatalogError(
                    f"Component target '{node.name}' has unsupported slots."
                )
            resolved.append(node)
        return resolved

    def _discover_default_component_nodes(
        self, validated_macro_names: Sequence[str]
    ) -> list[ComponentNodeSpec]:
        """Collects macros, the components shadowing them, and template catalogs."""
        selected: list[ComponentNodeSpec] = []
        for macro_name in validated_macro_names:
            node = self._graph.get_component_by_key(
                (self._macro_catalog_id, macro_name)
            )
            if node is not None:
                selected.append(node)
                continue
            # A transport catalog defines the name, so the renderer's own
            # component is the target instead of the macro.
            for catalog in self._transport_catalogs:
                shadow = self._graph.get_component_by_key(
                    (catalog.catalog_id, macro_name)
                )
                if shadow is not None and is_bindable_component(self._graph, shadow):
                    selected.append(shadow)

        for catalog in self._transport_catalogs:
            if catalog.catalog_id in self._template_catalog_ids:
                selected.extend(self._bindable_nodes_in_catalog(catalog))
        return selected

    def _bindable_nodes_in_catalog(
        self, catalog: CatalogApi
    ) -> list[ComponentNodeSpec]:
        """Returns bindable non-container component specs defined in `catalog`."""
        nodes: list[ComponentNodeSpec] = []
        for comp_name in catalog.components:
            node = self._graph.get_component_by_key((catalog.catalog_id, comp_name))
            if node is not None and is_bindable_component(self._graph, node):
                nodes.append(node)
        return nodes

    def _select_component_nodes(
        self,
        *,
        validated_macro_names: Sequence[str],
        component_targets: Sequence[ComponentKey | str] | None,
    ) -> list[ComponentNodeSpec]:
        """Resolves component specs to expose as binding targets."""
        if component_targets is not None:
            return self._resolve_explicit_component_nodes(component_targets)
        return self._discover_default_component_nodes(validated_macro_names)

    def _inspect(
        self,
        payload: Any,
        *,
        exclude: Collection[str],
        mutable_paths: Collection[str],
        labels: Mapping[str, str] | None,
    ) -> tuple[dict[str, Any], tuple[PointerSummary, ...]] | str:
        """Returns the payload's data model and pointers, or why there are none."""
        data_model = _normalize_tool_output(payload, self._array_wrapper_key)
        if data_model is None:
            return "empty or non-structured payload"
        redacted, truncated = _redact_payload_with_status(
            data_model,
            exclude=exclude,
            mutable_paths=mutable_paths,
            is_secret=self._is_secret,
        )
        if truncated:
            return "payload shared-reference redaction budget exhausted"
        if self._pointer_inspector is not None:
            pointers = tuple(
                self._pointer_inspector(
                    redacted,
                    exclude=exclude,
                    mutable_paths=mutable_paths,
                    labels=labels,
                )
            )
        else:
            pointers = _inspect_pointers(
                data_model,
                exclude=exclude,
                mutable_paths=mutable_paths,
                labels=labels,
                is_secret=self._is_secret,
            )
        if not pointers or all(p.semantic_type == SemanticType.EMPTY for p in pointers):
            return "empty pointers"
        return redacted, pointers

    def _prompt(
        self,
        intent: str,
        source_name: str,
        pointers: Sequence[PointerSummary],
        actions: Sequence[ActionSpec],
        context: Mapping[str, Any] | None,
        conversation: Sequence[ConversationTurn],
    ) -> _Prompt:
        """Formats the state text and gathers what every call shares."""
        shared_context = dict(context or {})
        state = self._state_formatter(
            BindingState(
                intent=intent,
                source_name=source_name,
                pointers=tuple(pointers),
                actions=tuple(actions),
                context=shared_context,
            )
        )
        return _Prompt(
            state=state, context=shared_context, conversation=tuple(conversation)
        )

    def _collect_component_slot_questions(
        self,
        target: TargetSpec,
        pointers: Sequence[PointerSummary],
        data_model: Mapping[str, Any],
        actions: Sequence[ActionSpec],
    ) -> list[DecisionQuestion] | None:
        """Builds all slot questions for `target`, or None if a required slot lacks candidates."""
        if target.node is None:
            return None
        questions: list[DecisionQuestion] = []
        for slot in target.node.slots:
            question, ok = build_slot_question(
                target, slot, pointers, data_model, actions
            )
            if not ok:
                return None
            if question is not None:
                questions.append(question)
        return questions

    def _filter_eligible_targets(
        self,
        pointers: Sequence[PointerSummary],
        data_model: Mapping[str, Any],
        actions: Sequence[ActionSpec],
        *,
        candidate_targets: Sequence[TargetSpec],
    ) -> tuple[list[TargetSpec], dict[str, list[DecisionQuestion]]]:
        """Filters targets whose required paths or slots can be satisfied."""
        eligible: list[TargetSpec] = []
        slot_questions_by_target: dict[str, list[DecisionQuestion]] = {}

        for target in candidate_targets:
            if target.template is not None:
                if all(
                    resolve_json_pointer(data_model, path)[0]
                    for path in target.template.required_paths
                ):
                    eligible.append(target)
                    slot_questions_by_target[target.target_key] = []
                continue

            questions = self._collect_component_slot_questions(
                target, pointers, data_model, actions
            )
            if questions is not None:
                eligible.append(target)
                slot_questions_by_target[target.target_key] = questions

        return eligible, slot_questions_by_target

    async def _ask(
        self,
        prompt: _Prompt,
        questions: Sequence[DecisionQuestion],
        *,
        timeout_seconds: float | None,
    ) -> tuple[dict[str, DecisionAnswer], int]:
        """Asks `questions` in as many calls as `max_pairs` needs.

        Returns:
            The answers by question ID, and the number of model calls made.
        """
        answer_map: dict[str, DecisionAnswer] = {}
        chunks = _chunk_by_pairs(questions, self._max_pairs)
        for chunk in chunks:
            answers = await _invoke_decision_model(
                self._decision_model,
                prompt.batch(chunk),
                timeout_seconds=timeout_seconds,
            )
            answer_map.update({ans.question_id: ans for ans in answers})
        return answer_map, len(chunks)

    async def _evaluate_targets(
        self,
        prompt: _Prompt,
        eligible: Sequence[TargetSpec],
        slot_questions_by_target: Mapping[str, list[DecisionQuestion]],
        *,
        timeout_seconds: float | None,
    ) -> tuple[DecisionAnswer, dict[str, DecisionAnswer], int]:
        """Selects a target and fills its slots, in one call when it fits `max_pairs`.

        Returns:
            The `select:target` answer, every answer by question ID, and the
            number of model calls made.
        """
        select_q = DecisionQuestion(
            id=_SELECT_TARGET_ID,
            kind=QuestionKind.CHOICE,
            prompt="Select the best UI target for this tool output, or none.",
            options=tuple(t.target_key for t in eligible),
            option_texts=tuple(t.description for t in eligible),
            allow_none=True,
        )
        all_slot_questions = [
            q for t in eligible for q in slot_questions_by_target[t.target_key]
        ]
        total_pairs = len(select_q.candidates()) + sum(
            len(q.candidates()) for q in all_slot_questions
        )

        # Asking every target's slots along with the selection saves a round
        # trip, as long as it fits one call.
        first_questions = (
            [select_q, *all_slot_questions]
            if total_pairs <= self._max_pairs
            else [select_q]
        )
        answers = await _invoke_decision_model(
            self._decision_model,
            prompt.batch(first_questions),
            timeout_seconds=timeout_seconds,
        )
        answer_map = {ans.question_id: ans for ans in answers}
        target_answer = answer_map[_SELECT_TARGET_ID]
        if len(first_questions) > 1:
            return target_answer, answer_map, 1

        choice, prob = target_answer.top()
        winner_questions = slot_questions_by_target.get(choice, [])
        if (
            not choice
            or choice == "none"
            or not math.isfinite(prob)
            or prob < self._min_confidence
            or not winner_questions
        ):
            return target_answer, answer_map, 1

        slot_answers, slot_calls = await self._ask(
            prompt, winner_questions, timeout_seconds=timeout_seconds
        )
        answer_map.update(slot_answers)
        return target_answer, answer_map, 1 + slot_calls

    def _build_component_messages(
        self,
        target: TargetSpec,
        bound_props: Mapping[str, Any],
        data_model: Mapping[str, Any],
        surface_id: str,
    ) -> list[AgentToRendererMessage]:
        """Builds v1.0 wire messages for a bound `@macro` or Client-Side Template."""
        assert target.node is not None
        if target.is_macro:
            surface_cid: str | None = (
                self._transport_catalogs[0].catalog_id
                if len(self._transport_catalogs) == 1
                else None
            )
            comp_dict: dict[str, Any] = {
                "id": "root",
                "component": target.node.name,
                "@catalogId": target.node.catalog_id,
                **bound_props,
            }
        else:
            surface_cid = target.node.catalog_id
            comp_dict = {
                "id": "root",
                "component": target.node.name,
                **bound_props,
            }
        create_surface_op: dict[str, Any] = {"surfaceId": surface_id}
        if surface_cid is not None:
            create_surface_op["catalogId"] = surface_cid
        return list(
            to_message_models([
                {
                    "version": "1.0",
                    "createSurface": create_surface_op,
                },
                {
                    "version": "1.0",
                    "updateComponents": {
                        "surfaceId": surface_id,
                        "components": [comp_dict],
                    },
                },
                {
                    "version": "1.0",
                    "updateDataModel": {
                        "surfaceId": surface_id,
                        "path": "/",
                        "value": dict(data_model),
                    },
                },
            ])
        )

    def _bind_component_slots(
        self,
        target: TargetSpec,
        questions: Sequence[DecisionQuestion],
        answer_map: Mapping[str, DecisionAnswer],
        data_model: Mapping[str, Any],
        action_by_id: Mapping[str, ActionSpec],
    ) -> tuple[dict[str, Any] | None, str]:
        """Decodes all slot answers for `target`, returning `(bindings, error)`."""
        assert target.node is not None
        question_by_id = {q.id: q for q in questions}
        bound: dict[str, Any] = {}
        for slot in target.node.slots:
            qid = slot_question_id(target, slot)
            question = question_by_id.get(qid)
            answer = answer_map.get(qid)
            if question is not None and answer is None:
                raise DecisionModelError(f"Decision model omitted answer for '{qid}'.")
            ok, has_value, value = decode_slot_answer(
                target,
                slot,
                question,
                answer,
                data_model,
                action_by_id,
                boolean_threshold=self._boolean_threshold,
            )
            if not ok:
                return None, f"missing required slot '{slot.name}'"
            if has_value:
                bound[slot.name] = value
        return bound, ""

    def _macro_targets(self) -> tuple[TargetSpec, ...]:
        """Returns registered macro targets, including CSTs shadowing a macro."""
        return tuple(
            t
            for t in self._targets
            if t.node is not None
            and (t.is_macro or t.node.name in self._registered_macro_names)
        )

    def _resolve_macro_target(self, macro_name: str) -> TargetSpec:
        """Resolves a bare macro name or qualified target key to a macro target.

        Raises:
            A2uiCatalogError: If no macro target has that name or key, or
                several targets share the bare name.
        """
        candidates = self._macro_targets()
        for target in candidates:
            if target.target_key == macro_name:
                return target
        named = [
            t for t in candidates if t.node is not None and t.node.name == macro_name
        ]
        if len(named) > 1:
            raise A2uiCatalogError(
                f"Macro target '{macro_name}' is ambiguous: use one of the"
                f" qualified keys {[t.target_key for t in named]}."
            )
        if not named:
            raise A2uiCatalogError(f"Unknown macro target '{macro_name}'.")
        return named[0]

    async def fill_macro(
        self,
        intent: str,
        payload: Any,
        *,
        macro_name: str | None = None,
        actions: Sequence[ActionSpec | str] = (),
        surface_id: str = "macro_surface",
        exclude: Collection[str] = (),
        mutable_paths: Collection[str] = (),
        labels: Mapping[str, str] | None = None,
        context: Mapping[str, Any] | None = None,
        conversation: Sequence[ConversationTurn] = (),
        renderer_state: RendererState | None = None,
        timeout_seconds: float | None = None,
    ) -> BindResult:
        """Fills a registered `@macro` directly from `payload`.

        When `macro_name` is provided (either a bare macro name such as
        `"ProductCard"` or a qualified `<catalog_id>:<name>` key), skips target
        selection and only fills the slots of that macro (or of the Client-Side
        Template shadowing it). When omitted, selects among registered `@macro`
        targets only.

        Args:
            intent: User intent or task description for the turn.
            payload: Data to fill the macro from (mapping, sequence, or JSON
                string).
            macro_name: Optional bare name or qualified key of the macro.
            actions: Optional actions available to bind onto `Action` slots.
            surface_id: Surface ID for the synthesized A2UI surface.
            exclude: Optional JSON Pointer paths left out of binding and of
                the surface's data model.
            mutable_paths: Optional JSON Pointer paths marked user-editable.
            labels: Optional display label overrides keyed by JSON Pointer.
            context: Optional extra context for the state formatter, also sent
                as the batch's shared context.
            conversation: Optional conversation history sent with each batch.
            renderer_state: Optional `RendererState` that the lowered messages
                are validated against and, when valid, committed to.
            timeout_seconds: Optional deadline in seconds for each decision
                model call.

        Returns:
            A `BindResult` containing lowered, validated A2UI v1.0 messages or
            an abstention reason.

        Raises:
            A2uiCatalogError: If `macro_name` is not registered or is
                ambiguous, or no `@macro` targets are registered on this
                binder.
            DecisionModelError: If the decision model fails or returns an
                answer that does not fit its question.
        """
        macro_pool = self._macro_targets()
        if not macro_pool:
            raise A2uiCatalogError(
                "No @macro targets registered on this ToolPointerBinder."
            )

        selected_target = (
            self._resolve_macro_target(macro_name) if macro_name is not None else None
        )

        inspected = self._inspect(
            payload, exclude=exclude, mutable_paths=mutable_paths, labels=labels
        )
        if isinstance(inspected, str):
            return BindResult(abstained=True, reason=inspected)
        data_model, pointers = inspected
        normalized_actions = _normalize_actions(actions)

        if selected_target is None:
            return await self._bind_from_pool(
                prompt=self._prompt(
                    intent, "macro", pointers, normalized_actions, context, conversation
                ),
                data_model=data_model,
                pointers=pointers,
                actions=normalized_actions,
                candidate_targets=macro_pool,
                surface_id=surface_id,
                exclude=exclude,
                mutable_paths=mutable_paths,
                renderer_state=renderer_state,
                timeout_seconds=timeout_seconds,
            )

        questions = self._collect_component_slot_questions(
            selected_target, pointers, data_model, normalized_actions
        )
        if questions is None:
            return BindResult(
                abstained=True,
                reason=(
                    f"required slots for macro '{selected_target.target_key}'"
                    " have no compatible payload pointers"
                ),
                target_id=selected_target.target_key,
            )
        source_label = (
            selected_target.node.name
            if selected_target.node is not None
            else selected_target.target_key
        )
        answer_map, calls = await self._ask(
            self._prompt(
                intent,
                source_label,
                pointers,
                normalized_actions,
                context,
                conversation,
            ),
            questions,
            timeout_seconds=timeout_seconds,
        )
        return self._finalize_target(
            selected_target,
            questions=questions,
            answer_map=answer_map,
            data_model=self._redact(data_model, exclude, mutable_paths),
            actions=normalized_actions,
            surface_id=surface_id,
            confidence=1.0,
            decision_calls=calls,
            renderer_state=renderer_state,
        )

    def _redact(
        self,
        data_model: Mapping[str, Any],
        exclude: Collection[str],
        mutable_paths: Collection[str],
    ) -> dict[str, Any]:
        """Returns the data model to send, without excluded and secret fields."""
        return _redact_payload(
            data_model,
            exclude=exclude,
            mutable_paths=mutable_paths,
            is_secret=self._is_secret,
        )

    async def _bind_from_pool(
        self,
        *,
        prompt: _Prompt,
        data_model: Mapping[str, Any],
        pointers: Sequence[PointerSummary],
        actions: Sequence[ActionSpec],
        candidate_targets: Sequence[TargetSpec],
        surface_id: str,
        exclude: Collection[str],
        mutable_paths: Collection[str],
        renderer_state: RendererState | None,
        timeout_seconds: float | None,
    ) -> BindResult:
        """Selects and binds the best target from `candidate_targets`."""
        eligible, slot_questions_by_target = self._filter_eligible_targets(
            pointers,
            data_model,
            actions,
            candidate_targets=candidate_targets,
        )
        if not eligible:
            return BindResult(
                abstained=True, reason="no eligible targets for payload pointers"
            )

        target_answer, answer_map, calls = await self._evaluate_targets(
            prompt,
            eligible,
            slot_questions_by_target,
            timeout_seconds=timeout_seconds,
        )
        choice, prob = target_answer.top()
        if not choice or choice == "none":
            return BindResult(
                abstained=True,
                reason="target selection chose none",
                confidence=prob,
                decision_calls=calls,
            )
        if not math.isfinite(prob) or prob < self._min_confidence:
            return BindResult(
                abstained=True,
                reason=(
                    f"target confidence {prob:.3f} below min_confidence"
                    f" {self._min_confidence:.3f}"
                ),
                target_id=choice,
                confidence=prob,
                decision_calls=calls,
            )

        # Only a target that was offered for this payload can win: a model
        # must not pick one that is registered but was filtered out.
        target = {t.target_key: t for t in eligible}.get(choice)
        if target is None:
            return BindResult(
                abstained=True,
                reason=f"unknown target choice '{choice}'",
                confidence=prob,
                decision_calls=calls,
            )

        return self._finalize_target(
            target,
            questions=slot_questions_by_target[target.target_key],
            answer_map=answer_map,
            data_model=self._redact(data_model, exclude, mutable_paths),
            actions=actions,
            surface_id=surface_id,
            confidence=prob,
            decision_calls=calls,
            renderer_state=renderer_state,
        )

    async def bind_tool_output(
        self,
        intent: str,
        tool_name: str,
        tool_output: Any,
        *,
        actions: Sequence[ActionSpec | str] = (),
        surface_id: str = "tool_surface",
        exclude: Collection[str] = (),
        mutable_paths: Collection[str] = (),
        labels: Mapping[str, str] | None = None,
        context: Mapping[str, Any] | None = None,
        conversation: Sequence[ConversationTurn] = (),
        renderer_state: RendererState | None = None,
        timeout_seconds: float | None = None,
    ) -> BindResult:
        """Binds a tool output onto a registered UI surface target.

        Args:
            intent: User intent or task description for the turn.
            tool_name: Name of the tool that produced `tool_output`.
            tool_output: Tool return value (mapping, sequence, or JSON string).
            actions: Optional actions available to bind onto `Action` slots.
            surface_id: Surface ID for the synthesized A2UI surface.
            exclude: Optional JSON Pointer paths left out of binding and of
                the surface's data model.
            mutable_paths: Optional JSON Pointer paths marked user-editable.
            labels: Optional display label overrides keyed by JSON Pointer.
            context: Optional extra context for the state formatter, such as
                user preferences, also sent as the batch's shared context.
            conversation: Optional conversation history sent with each batch.
            renderer_state: Optional `RendererState` that the lowered messages
                are validated against and, when valid, committed to. Without
                it, the messages are validated statelessly.
            timeout_seconds: Optional deadline in seconds for each decision
                model call.

        Returns:
            A `BindResult` containing lowered, validated A2UI v1.0 messages or
            an abstention reason.

        Raises:
            DecisionModelError: If the decision model fails or returns an
                answer that does not fit its question.
        """
        inspected = self._inspect(
            tool_output, exclude=exclude, mutable_paths=mutable_paths, labels=labels
        )
        if isinstance(inspected, str):
            return BindResult(abstained=True, reason=inspected)
        data_model, pointers = inspected

        normalized_actions = _normalize_actions(actions)
        return await self._bind_from_pool(
            prompt=self._prompt(
                intent, tool_name, pointers, normalized_actions, context, conversation
            ),
            data_model=data_model,
            pointers=pointers,
            actions=normalized_actions,
            candidate_targets=self._targets,
            surface_id=surface_id,
            exclude=exclude,
            mutable_paths=mutable_paths,
            renderer_state=renderer_state,
            timeout_seconds=timeout_seconds,
        )

    def _finalize_target(
        self,
        target: TargetSpec,
        *,
        questions: Sequence[DecisionQuestion],
        answer_map: Mapping[str, DecisionAnswer],
        data_model: Mapping[str, Any],
        actions: Sequence[ActionSpec],
        surface_id: str,
        confidence: float,
        decision_calls: int,
        renderer_state: RendererState | None,
    ) -> BindResult:
        """Assembles, lowers, and validates messages for the winning target."""
        bound_props: dict[str, Any] = {}
        if target.template is not None:
            raw_messages = list(target.template.render(surface_id, data_model))
            _check_surface_ids(target.template, raw_messages, surface_id)
        else:
            action_by_id = {a.id: a for a in actions}
            decoded, err = self._bind_component_slots(
                target, questions, answer_map, data_model, action_by_id
            )
            if decoded is None:
                return BindResult(
                    abstained=True,
                    reason=err,
                    target_id=target.target_key,
                    confidence=confidence,
                    decision_calls=decision_calls,
                )
            bound_props = decoded
            raw_messages = self._build_component_messages(
                target, bound_props, data_model, surface_id
            )

        if (
            renderer_state is not None
            and renderer_state.get_surface(surface_id) is not None
            and any(
                getattr(m, "create_surface", None) is not None for m in raw_messages
            )
            and not any(
                getattr(m, "delete_surface", None) is not None for m in raw_messages
            )
        ):
            delete_msg = to_message_models(
                [{"version": "1.0", "deleteSurface": {"surfaceId": surface_id}}]
            )[0]
            raw_messages = [delete_msg, *raw_messages]

        transformed: list[AgentToRendererMessage] = list(raw_messages)
        if self._macro_expander is not None:
            surface_catalogs: dict[str, str | None] = (
                renderer_state.surface_catalogs if renderer_state is not None else {}
            )
            if renderer_state is not None:
                tracked_sidecars = self._sidecar_surfaces_by_state.get(renderer_state)
                if tracked_sidecars:
                    for sid, cid in list(tracked_sidecars.items()):
                        if sid not in surface_catalogs or cid != self._macro_catalog_id:
                            tracked_sidecars.pop(sid, None)
                    surface_catalogs.update(tracked_sidecars)
            transformed = list(
                self._macro_expander.transform_to_transport(
                    transformed, surface_catalogs=surface_catalogs
                )
            )
        if renderer_state is not None:
            renderer_state.commit(transformed)
            if self._macro_expander is not None:
                tracked_sidecars = self._sidecar_surfaces_by_state.setdefault(
                    renderer_state, {}
                )
                live_surfaces = renderer_state.surface_catalogs
                for sid in list(tracked_sidecars):
                    if sid not in live_surfaces:
                        tracked_sidecars.pop(sid, None)
                for msg_dict in to_message_dicts(raw_messages):
                    create_op = msg_dict.get("createSurface")
                    if isinstance(create_op, Mapping) and isinstance(
                        create_op.get("surfaceId"), str
                    ):
                        cid = create_op.get("catalogId")
                        if isinstance(cid, str) and cid == self._macro_catalog_id:
                            tracked_sidecars[create_op["surfaceId"]] = cid
                        else:
                            tracked_sidecars.pop(create_op["surfaceId"], None)
                    delete_op = msg_dict.get("deleteSurface")
                    if isinstance(delete_op, Mapping) and isinstance(
                        delete_op.get("surfaceId"), str
                    ):
                        tracked_sidecars.pop(delete_op["surfaceId"], None)
        else:
            validate_payload(self._transport_catalogs, transformed)
        return BindResult(
            messages=transformed,
            abstained=False,
            reason="",
            target_id=target.target_key,
            confidence=confidence,
            bindings=bound_props,
            decision_calls=decision_calls,
        )

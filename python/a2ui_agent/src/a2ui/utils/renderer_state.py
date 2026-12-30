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

"""The agent's mirror of a renderer's surfaces, and the payload check on it."""

from __future__ import annotations

from collections.abc import Callable, Iterable, Iterator, Mapping, Sequence
import contextlib
import copy
import dataclasses
import logging
import re
import sys
from typing import Any, TypeAlias, cast

from pydantic import BaseModel

from a2ui.core import (
    A2uiCatalogError,
    A2uiError,
    A2uiExpressionError,
    A2uiIntegrityError,
    A2uiValidationError,
    CatalogApi,
    ComponentModel,
    MessageProcessor,
    MessageProcessorOptions,
    PayloadValidator,
    STRICT_VALIDATION,
    SurfaceModel,
    ValidationConfig,
)
from a2ui.core.catalog import (
    INDEX_FUNCTION_NAME,
    get_custom_envelope_properties,
    is_system_function_name,
)
from a2ui.core.common import is_at_least_version, to_protocol_version
from a2ui.core.expressions import ExpressionParser
from a2ui.core.processing import (
    InternalCallRendererFunctionOp,
    InternalCreateSurfaceOp,
    InternalDeleteSurfaceOp,
    InternalOperation,
    InternalUpdateComponentsOp,
    InternalUpdateDataModelOp,
    VersionAdapterFactory,
)
from a2ui.core.resolution import validate_reserved_directives
from a2ui.core.schema import (
    AgentToRendererMessage,
    AgentToRendererMessagePayload,
    ProtocolVersion,
    ROOT_ID,
)
from a2ui.core.validation import (
    analyze_topology,
    validate_component_integrity,
    validate_system_function,
)
from a2ui.core.validation.payload_validator import check_renderer_may_call
from a2ui.utils.component_envelope import get_envelope_value

__all__ = [
    "RendererState",
    "validate_payload",
]

_MessagePayload: TypeAlias = (
    AgentToRendererMessagePayload | Iterable[AgentToRendererMessage | Mapping[str, Any]]
)

# The `version` values that messages for each protocol version's catalogs
# state, spelled as the specification spells them. A v0.8 message has no
# `version`. As in the core's catalog compatibility, v0.9 and v0.9.1 catalogs
# are interchangeable, so both accept either version.
_MESSAGE_VERSIONS: dict[ProtocolVersion, frozenset[str]] = {
    ProtocolVersion.V0_8: frozenset(),
    ProtocolVersion.V0_9: frozenset({"v0.9", "v0.9.1"}),
    ProtocolVersion.V0_9_1: frozenset({"v0.9", "v0.9.1"}),
    ProtocolVersion.V1_0: frozenset({"1.0"}),
}

_CREATE_ACTIONS = ("createSurface", "beginRendering")
_UPDATE_ACTIONS = (
    "updateComponents",
    "updateDataModel",
    "deleteSurface",
    "surfaceUpdate",
    "dataModelUpdate",
)

# Messages are applied one at a time, and a component may name a child that a
# later message adds, so references, the root and reachability are left to
# `RendererState.check_topology`. Unlike `RELAXED_VALIDATION`, unknown
# components are still rejected.
_IN_PROGRESS_VALIDATION = ValidationConfig(
    allow_dangling_references=True,
    allow_missing_root=True,
    allow_orphan_components=True,
)


# Undoes one change to a state. The state's undo log is a list of these.
_Undo: TypeAlias = Callable[[], None]

_logger = logging.getLogger(__name__)

# A list index in a JSON Pointer, as `DataModel` reads one.
_INDEX = re.compile(r"^(?:0|[1-9][0-9]*)$")


class RendererState:
    """The agent's mirror of the surfaces a renderer holds.

    The state wraps one `MessageProcessor` and runs the agent's outbound
    messages through it, so a message is checked against everything the
    renderer has already received: a reference resolves against the components
    earlier messages added, and a cycle is found across the whole surface.

    How long a state lives is the one difference between the two ways an agent
    shows UI:

    - In a chat, each turn shows new UI, so each turn uses a new state. A
      parser makes one when it is given none.
    - In a canvas, turns update the same surfaces, so one state lives for the
      whole conversation and every turn is parsed against it.

    A message is applied when it is sent. `apply` is atomic: if a message is
    rejected, the state is left as it was before the call. `transaction`
    extends that to several calls, which is how a response parsed whole is
    applied all or nothing. A streamed response cannot be rolled back, since
    the renderer has already received what was emitted.

    Rolling back costs what the undone messages changed, not the size of the
    surfaces they touched. The state keeps an undo log: each applied message
    records what it replaced (the components it added or replaced, with a
    copy of the properties of a component updated in place, and the data
    model value at its path), and so does each change to the state's own
    bookkeeping. A deleted surface is recorded whole and restored straight
    into the model. Components come back in their order, which checks such
    as `allowedParents` read. An `apply` or transaction is a position in the
    log, and a failed one reverts the log to its position, finishing even if
    one undo fails, so that the caller's error propagates.
    No surface is copied when a message is applied or a transaction opens.

    The state holds the surfaces as they now stand, not the messages that
    built them.

    An update to a surface the state never saw created is rejected, as the
    renderer would reject it, unless the state is made with
    `assume_unknown_surfaces`. A v0.8 renderer buffers the updates that arrive
    before `beginRendering`, so v0.8 updates are accepted and checked again
    once the surface begins rendering. A v0.8 renderer also accepts a second
    `beginRendering` for a surface it holds, but the state rejects it, so a
    v0.8 canvas must begin each surface once.

    The state is authoritative for surfaces and their components. The data
    model values it holds can drift from the renderer's, since the user edits
    bound inputs there, but no check depends on them.
    """

    def __init__(
        self,
        catalogs: Sequence[CatalogApi],
        *,
        assume_unknown_surfaces: bool = False,
        surface_catalog_ids: Mapping[str, str | None] | None = None,
    ) -> None:
        """Creates the empty state of a renderer that holds the catalogs.

        Args:
          catalogs: The active catalogs, which must target compatible protocol
            versions. Each surface is checked against the catalog its
            `catalogId` names. A v0.8 surface that names none uses the first
            catalog.
          assume_unknown_surfaces: Whether to accept an update to a surface the
            state never saw created, such as one a sub-agent sends to a surface
            another agent created. The state then makes an empty placeholder
            for the surface, on the first catalog that defines the components
            of the payload's updates to it and accepts all of them. Those
            components are still checked, but the surface's tree is not:
            references to components the state never saw and a missing root
            are accepted there. A surface that the state saw deleted is not
            assumed again until it is created, nor is one that a later message
            of the payload creates.
          surface_catalog_ids: The catalog id of each surface that another
            agent created, keyed by surface id. Only read with
            `assume_unknown_surfaces`. In v1.0, a surface mapped to `None` has
            no default catalog. A surface without one uses the catalog that
            fits the first payload that updates it, for as long as the state
            lives, so pass the ids when several catalogs are active.

        Raises:
          A2uiCatalogError: If no catalogs are given, or if their messages
            state different versions, for example v0.9 and v1.0 catalogs.
        """
        if not catalogs:
            raise A2uiCatalogError("A renderer state requires at least one catalog.")
        protocol_version = to_protocol_version(catalogs[0].protocol_version)
        for catalog in catalogs[1:]:
            other_version = to_protocol_version(catalog.protocol_version)
            if _MESSAGE_VERSIONS[other_version] != _MESSAGE_VERSIONS[protocol_version]:
                raise A2uiCatalogError(
                    "The catalogs target incompatible protocol versions:"
                    f" '{catalogs[0].catalog_id}' targets {protocol_version.value} and"
                    f" '{catalog.catalog_id}' targets {other_version.value}."
                )
        self._catalogs = list(catalogs)
        self._protocol_version = protocol_version
        self._assumes_unknown_surfaces = assume_unknown_surfaces
        self._surface_catalog_ids: dict[str, str | None] = dict(
            surface_catalog_ids or {}
        )
        # The surfaces the state saw deleted and not created since, which it
        # does not assume.
        self._deleted: set[str] = set()
        self._processor = MessageProcessor(
            self._catalogs,
            options=MessageProcessorOptions(validation_config=_IN_PROGRESS_VALIDATION),
        )
        self._assumed: set[str] = set()
        # The updates a v0.8 placeholder surface buffers until its
        # `beginRendering` arrives.
        self._pending: dict[str, list[dict[str, Any]]] = {}
        # The components each surface added or replaced since its tree was
        # last checked.
        self._changed: dict[str, set[str]] = {}
        # The pre-turn state of each component touched since its surface's tree
        # was last checked (`None` when the component did not exist before the
        # turn).
        self._baseline: dict[str, dict[str, tuple[int, ComponentModel] | None]] = {}
        # What each change made inside an open `apply` or transaction
        # replaced, in the order of the changes. An `apply` or transaction is
        # a position in the log, and undoing one reverts the log to it.
        self._log: list[_Undo] = []
        self._open = 0

    @property
    def catalogs(self) -> list[CatalogApi]:
        """The active catalogs in priority order."""
        return list(self._catalogs)

    @property
    def surface_ids(self) -> list[str]:
        """The ids of the surfaces the renderer holds, in no particular order."""
        return list(self._processor.model.surfaces)

    @property
    def surface_catalogs(self) -> dict[str, str | None]:
        """Returns a snapshot mapping each tracked surface id to its default catalog id (or `None`)."""
        result: dict[str, str | None] = {}
        for sid in self.surface_ids:
            surf = self.get_surface(sid)
            result[sid] = (
                surf.default_catalog.catalog_id
                if surf is not None and surf.default_catalog is not None
                else None
            )
        return result

    def get_surface(self, surface_id: str) -> SurfaceModel | None:
        """Returns the surface with the id, or None. Callers must not modify it."""
        return self._processor.model.get_surface(surface_id)

    def commit(self, payload: _MessagePayload) -> list[str]:
        """Applies and topology-checks `payload` atomically, rolling back on error.

        Equivalent to running `apply(payload)` and `check_topology(touched)`
        inside `with self.transaction():`.

        Args:
          payload: One message or an iterable of messages, as parsed JSON
            mappings or typed schema models, which may be mixed.

        Returns:
          The ids of the surfaces the messages create, update, or delete, in
          the order the messages first name them.

        Raises:
          A2uiValidationError: If any message or resulting surface topology is
            invalid; the state is rolled back unchanged.
        """
        with self.transaction():
            touched = self.apply(payload)
            self.check_topology(touched)
        return touched

    def apply(self, payload: _MessagePayload) -> list[str]:
        """Checks the messages against the state and applies them.

        Each message must state a `version` that the catalogs' protocol
        version accepts: none for v0.8, `v0.9` or `v0.9.1` for v0.9 and
        v0.9.1, and `v1.0` for v1.0. Each component and function call is
        checked against the catalog it resolves to, and component ids and
        cycles against the surface's components. References, the root and
        reachability are left to `check_topology`, since a component may name a
        child that a later message adds.

        The call is atomic: if a message is rejected, none of them is applied.
        Undoing a rejected call costs what its messages changed, not the size
        of the surfaces they touched.

        Args:
          payload: One message or an iterable of messages, as parsed JSON
            mappings or typed schema models, which may be mixed.

        Returns:
          The ids of the surfaces the messages create, update or delete, in the
          order the messages first name them.

        Raises:
          A2uiValidationError: If a renderer in this state would reject a
            message. The error, or a subclass such as `A2uiIntegrityError`,
            describes the first problem found.
        """
        messages = _extract_messages(payload)
        for index, message in enumerate(messages):
            _check_message(message, index, self._protocol_version)
        touched: dict[str, None] = {}
        with self._frame():
            for index in range(len(messages)):
                surface_id = self._apply_message(messages, index)
                if surface_id is not None:
                    touched[surface_id] = None
        return list(touched)

    def check_topology(self, surface_ids: Iterable[str]) -> None:
        """Checks the whole tree of each surface.

        The surface must have its root, and every reference must resolve.
        Every component added or replaced since the surface's tree was last
        checked must be reachable from the root, within the depth limit. In
        such a component, the literal value of a function argument that the
        function's catalog marks with `x-a2ui-template: "interpolation"`, such
        as the value of the basic catalog's `formatString`, must parse, and
        each function it calls must be one the call's catalog defines. On a
        v1.0 surface, each call such a template makes is also checked as a
        call written in the component is: its arguments must match the
        function's schema, and the function may not be `agentOnly`. No
        component reachable from the root without crossing a list template
        may contain a `{"@call": "@index"}` function call, nor a template
        that calls `@index`. A component that an update left unreachable, by
        rewriting its parent's children, is accepted: the protocol has no
        message that removes one component, so replacing part of a canvas
        always leaves such components behind. A surface with no components yet passes, since its components
        may arrive later. Surfaces that are deleted are skipped.

        A v0.8 surface whose updates are still buffered, waiting for its
        `beginRendering`, is rejected, as a v0.9 update to a surface that was
        never created is. `validate_payload` is the exception: it assumes such
        a surface and skips its tree.

        Cycles are already rejected when each message is applied, so the tree
        is walked once, from the root, to find what it reaches.

        Raises:
          A2uiValidationError: If a surface's tree is incomplete or invalid.
        """
        surface_ids = list(dict.fromkeys(surface_ids))
        for surface_id in surface_ids:
            if surface_id in self._assumed:
                if not self._assumes_unknown_surfaces:
                    raise A2uiIntegrityError(
                        f"Surface '{surface_id}' received updates but no"
                        " beginRendering."
                    )
                continue
            surface = self._processor.model.get_surface(surface_id)
            if surface is None:
                continue
            components = surface.components_model.get_all()
            if not components:
                continue
            root_id = surface.root_id or ROOT_ID
            config = STRICT_VALIDATION.model_copy(
                update={"root_id": root_id, "allow_orphan_components": True}
            )
            with _as_validation_error():
                validate_component_integrity(components, root_id=root_id, config=config)
                # One walk from the root, which returns what it reached.
                reachable = analyze_topology(components, root_id=root_id, config=config)
            unreachable = sorted(
                self._changed.get(surface_id, set()) & (set(components) - reachable)
            )
            if unreachable:
                raise A2uiIntegrityError(
                    f"Component '{unreachable[0]}' is not reachable from '{root_id}'"
                )
            checker = _TemplateChecker()
            _check_index_template_scope(
                surface, self._protocol_version, components, root_id, checker
            )
            _check_templates(
                surface,
                self._protocol_version,
                components,
                self._changed.get(surface_id, set()),
                checker,
            )
        # An assumed surface was not checked, so what changed on it stays
        # recorded for the check after its v0.8 `beginRendering`.
        self.mark_checked(s for s in surface_ids if s not in self._assumed)

    def mark_checked(self, surface_ids: Iterable[str]) -> None:
        """Stops holding the components each surface changed against later checks.

        `check_topology` calls this for the surfaces it checks. A caller calls
        it for the surfaces of messages the renderer received that failed a
        check, such as a stream that failed after it emitted them: no message
        removes a component, so a component the renderer already holds can't
        be made reachable later, and the later turns are not held to it.
        Dangling references, a missing root, and v1.0 out-of-scope
        `{"@call": "@index"}` function calls are still reported, since
        `check_topology` checks those on the whole surface. Like any other
        change, it is undone when the transaction it was made in fails.
        """
        for surface_id in dict.fromkeys(surface_ids):
            self._forget_changed(surface_id)

    def drop_provisional_component(self, surface_id: str, component_id: str) -> None:
        """Removes or restores a provisional component whose ID was superseded.

        When a streamed statement is healed before its `id=` argument arrives,
        the component is first applied under its variable name and later
        re-emitted under its explicit ID. Dropping the provisional component
        reverts `component_id` to its state before the current unchecked turn
        (removing it if it was created in this turn, or restoring the earlier
        component if one already existed on the surface), and logs an undo
        record so a failed transaction restores it.
        """
        surface = self._processor.model.get_surface(surface_id)
        if surface is None:
            return
        baseline = self._baseline.get(surface_id)
        if baseline is None or component_id not in baseline:
            return
        base_entry = baseline.pop(component_id)
        self._record(lambda: baseline.__setitem__(component_id, base_entry))
        components_model = surface.components_model
        existing = components_model.get(component_id)
        if existing is not None:
            position = next(
                (
                    idx
                    for idx, comp_id in enumerate(components_model.keys)
                    if comp_id == component_id
                ),
                sys.maxsize,
            )
            saved = ComponentModel(
                component_id,
                existing.type,
                existing.catalog,
                copy.deepcopy(existing.properties),
            )
            components_model.remove_component(component_id)
            if base_entry is not None:
                base_pos, base_comp = base_entry
                components_model.insert_component(
                    base_pos,
                    ComponentModel(
                        base_comp.id,
                        base_comp.type,
                        base_comp.catalog,
                        copy.deepcopy(base_comp.properties),
                    ),
                )

            def undo_component() -> None:
                surf = self._processor.model.get_surface(surface_id)
                if surf is not None:
                    surf.components_model.remove_component(component_id)
                    surf.components_model.insert_component(position, saved)

            self._record(undo_component)
        changed = self._changed.get(surface_id)
        if changed is not None and component_id in changed:
            changed.discard(component_id)
            self._record(lambda: changed.add(component_id))

    @contextlib.contextmanager
    def transaction(self) -> Iterator[RendererState]:
        """Applies everything inside the block atomically.

        If the block raises, the state is restored to what it was when the
        block started, and the error propagates. Opening a transaction copies
        nothing, and undoing one costs what was applied inside it.
        Transactions nest: an inner transaction that fails restores the state
        to where the inner one started.
        """
        with self._frame():
            yield self

    @contextlib.contextmanager
    def _frame(self) -> Iterator[None]:
        """Undoes what the block changed if it raises.

        The frame is a position in the undo log. A failure reverts the log to
        it, so a failed inner frame undoes only what was changed inside it.
        Once the outermost frame ends, nothing can be undone any more, and the
        log is cleared.
        """
        mark = len(self._log)
        self._open += 1
        try:
            yield
        except BaseException:
            self._revert(mark)
            raise
        finally:
            self._open -= 1
            if not self._open:
                self._log.clear()

    def _revert(self, mark: int) -> None:
        """Undoes the changes logged after a position, latest first.

        It never stops part way: an undo that fails is logged and skipped,
        and the others still run, so that the caller's error propagates
        rather than the undo's.
        """
        while len(self._log) > mark:
            _undo_now(self._log.pop())

    def _record(self, undo: _Undo) -> None:
        """Logs how to undo a change, if an `apply` or transaction is open."""
        if self._open:
            self._log.append(undo)

    # The state's own bookkeeping. Each change goes through one of these, so
    # that it is logged.

    def _set_assumed(self, surface_id: str, assumed: bool) -> None:
        was_assumed = surface_id in self._assumed
        if was_assumed == assumed:
            return
        if assumed:
            self._assumed.add(surface_id)
            self._record(lambda: self._assumed.discard(surface_id))
        else:
            self._assumed.discard(surface_id)
            self._record(lambda: self._assumed.add(surface_id))

    def _set_deleted(self, surface_id: str, deleted: bool) -> None:
        if not self._assumes_unknown_surfaces:
            return
        if (surface_id in self._deleted) == deleted:
            return
        if deleted:
            self._deleted.add(surface_id)
            self._record(lambda: self._deleted.discard(surface_id))
        else:
            self._deleted.discard(surface_id)
            self._record(lambda: self._deleted.add(surface_id))

    def _set_pending(
        self, surface_id: str, pending: list[dict[str, Any]] | None
    ) -> list[dict[str, Any]] | None:
        """Sets or clears a surface's v0.8 buffer and returns the one it had."""
        previous = self._pending.pop(surface_id, None)
        if pending is not None:
            self._pending[surface_id] = pending

        def undo() -> None:
            if previous is None:
                self._pending.pop(surface_id, None)
            else:
                self._pending[surface_id] = previous

        self._record(undo)
        return previous

    def _buffer(self, surface_id: str, message: dict[str, Any]) -> None:
        """Appends an update to a v0.8 surface's buffer."""
        pending = self._pending[surface_id]
        pending.append(message)
        self._record(lambda: _discard(pending.pop()))

    def _note_baseline(self, surface_id: str, component_ids: set[str]) -> None:
        """Snapshots components on `surface_id` before their first change since last check."""
        if not component_ids:
            return
        baseline = self._baseline.get(surface_id)
        if baseline is None:
            baseline = self._baseline[surface_id] = {}
            self._record(lambda: _discard(self._baseline.pop(surface_id, None)))
        unseen = [cid for cid in component_ids if cid not in baseline]
        if not unseen:
            return
        surface = (
            None
            if surface_id in self._assumed
            else self._processor.model.get_surface(surface_id)
        )
        components_model = surface.components_model if surface is not None else None
        positions: dict[str, int] = {}
        if components_model is not None:
            wanted = {cid for cid in unseen if components_model.get(cid) is not None}
            if wanted:
                for idx, cid in enumerate(components_model.keys):
                    if cid in wanted:
                        positions[cid] = idx
        for cid in unseen:
            existing = (
                components_model.get(cid) if components_model is not None else None
            )
            if existing is None:
                baseline[cid] = None
            else:
                baseline[cid] = (
                    positions.get(cid, sys.maxsize),
                    ComponentModel(
                        cid,
                        existing.type,
                        existing.catalog,
                        copy.deepcopy(existing.properties),
                    ),
                )

        def undo_baseline() -> None:
            for cid in unseen:
                baseline.pop(cid, None)

        self._record(undo_baseline)

    def _note_changed(self, surface_id: str, component_ids: set[str]) -> None:
        """Records components a surface added or replaced since its last check."""
        changed = self._changed.get(surface_id)
        if changed is None:
            changed = self._changed[surface_id] = set()
            self._record(lambda: _discard(self._changed.pop(surface_id, None)))
        added = component_ids - changed
        if added:
            changed.update(added)
            self._record(lambda: changed.difference_update(added))

    def _forget_changed(self, surface_id: str) -> None:
        """Stops holding what a surface changed against its next check."""
        changed = self._changed.pop(surface_id, None)
        if changed is not None:
            self._record(lambda: self._changed.__setitem__(surface_id, changed))
        baseline = self._baseline.pop(surface_id, None)
        if baseline is not None:
            self._record(lambda: self._baseline.__setitem__(surface_id, baseline))

    def _process(self, messages: list[dict[str, Any]], *, log: bool = True) -> None:
        """Runs messages through the processor, logging what each one replaces.

        Args:
          messages: The messages, which state one protocol version.
          log: False for a trial whose surface is deleted right after, which
            needs no undo.
        """
        with _as_validation_error():
            adapter = VersionAdapterFactory.resolve_from_payload(messages)
            for op in adapter.extract_operations(messages):
                if log:
                    self._process_operation(op)
                else:
                    self._processor.process_operation(op)

    def _process_operation(self, op: InternalOperation) -> None:
        """Applies one operation and logs how to undo it.

        The processor checks an operation before it changes a surface, so a
        rejected operation leaves nothing to undo. The exceptions are a
        `createSurface` whose components or data model are rejected after the
        surface is added, and a data model path that fails part way, so those
        are undone at once.
        """
        model = self._processor.model
        if isinstance(op, InternalCreateSurfaceOp):
            existed = model.get_surface(op.surface_id) is not None
            surface_id = op.surface_id

            def undo() -> None:
                model.delete_surface(surface_id)

            try:
                self._processor.process_operation(op)
            except BaseException:
                if not existed:
                    _undo_now(undo)
                raise
            self._record(undo)
        elif isinstance(op, InternalDeleteSurfaceOp):
            self._delete_surface(op.surface_id)
        elif isinstance(op, InternalUpdateComponentsOp):
            undo = self._components_undo(op)
            self._processor.process_operation(op)
            self._record(undo)
        elif isinstance(op, InternalUpdateDataModelOp):
            undo = self._data_model_undo(op)
            try:
                self._processor.process_operation(op)
            except BaseException:
                _undo_now(undo)
                raise
            self._record(undo)
        else:
            # Function calls and responses change no surface.
            self._processor.process_operation(op)

    def _components_undo(self, op: InternalUpdateComponentsOp) -> _Undo:
        """Records the components an `updateComponents` adds or replaces.

        The core updates a component in place when the update keeps its type
        and catalog, so the record holds a copy of the component's previous
        properties, not the object the update changes. An update that changes
        the type or catalog removes the component and adds the new one at the
        end, as a renderer does. The order matters to checks that read it
        (`allowedParents` takes a component's last parent in that order), so
        the record also holds the position of each component the update may
        replace. Finding it costs time in proportion to the surface, but only
        for such an update.
        """
        model = self._processor.model
        surface_id = op.surface_id
        surface = model.get_surface(surface_id)
        if surface is None:
            return lambda: None
        components_model = surface.components_model
        previous: dict[str, tuple[ComponentModel | None, dict[str, Any] | None]] = {}
        replaced: list[str] = []
        for comp in op.components:
            comp_id = comp.get("id") if isinstance(comp, Mapping) else None
            if not isinstance(comp_id, str) or comp_id in previous:
                continue
            existing = components_model.get(comp_id)
            properties = None
            if existing is not None:
                properties = copy.deepcopy(existing.properties)
                if _may_replace(surface, existing, comp):
                    replaced.append(comp_id)
            previous[comp_id] = (existing, properties)
        positions: dict[str, int] = {}
        if replaced:
            wanted = set(replaced)
            for position, comp_id in enumerate(components_model.keys):
                if comp_id in wanted:
                    positions[comp_id] = position

        def undo() -> None:
            # Found again by id: undoing a later delete restores the surface
            # into new objects.
            surface = model.get_surface(surface_id)
            if surface is None:
                return
            components_model = surface.components_model
            restored: list[tuple[int, ComponentModel]] = []
            for comp_id, (existing, properties) in previous.items():
                current = components_model.get(comp_id)
                if existing is None:
                    components_model.remove_component(comp_id)
                elif current is not None and _same_kind(current, existing):
                    current.properties = cast(dict[str, Any], properties)
                else:
                    # The update replaced the component with one of another
                    # type or catalog, and the core disposed of the old one.
                    components_model.remove_component(comp_id)
                    restored.append((
                        positions.get(comp_id, sys.maxsize),
                        ComponentModel(
                            comp_id, existing.type, existing.catalog, properties
                        ),
                    ))
            # The other components kept their order, so putting each one back
            # at its position, in the order of the positions, restores the
            # order before the update.
            restored.sort(key=lambda entry: entry[0])
            for position, component in restored:
                components_model.insert_component(position, component)

        return undo

    def _data_model_undo(self, op: InternalUpdateDataModelOp) -> _Undo:
        """Records the data model value an `updateDataModel` replaces.

        Setting a path creates the containers above it that are missing, and
        pads a list up to the index it sets, so the record is taken at the
        first segment of the path that does not exist yet, if any.
        """
        model = self._processor.model
        surface_id = op.surface_id
        surface = model.get_surface(surface_id)
        if surface is None:
            return lambda: None
        data_model = surface.data_model
        tokens = _pointer_tokens(op.path or "/")
        if not tokens:
            root = copy.deepcopy(data_model.get("/"))

            def undo() -> None:
                surface = model.get_surface(surface_id)
                if surface is not None:
                    surface.data_model.set("/", root)

            return undo
        parent: Any = data_model.get("/")
        for depth, token in enumerate(tokens):
            exists, child = _child(parent, token)
            if exists and depth < len(tokens) - 1 and isinstance(child, (dict, list)):
                parent = child
                continue
            if not isinstance(parent, (dict, list)):
                # Setting the path fails before it changes anything.
                break
            return _child_restorer(
                lambda: model.get_surface(surface_id),
                tokens[:depth],
                parent,
                token,
                exists,
                child,
                deletes=op.value is None and depth == len(tokens) - 1,
            )
        return lambda: None

    def _delete_surface(self, surface_id: str) -> None:
        """Deletes a surface, logging it whole.

        A deleted surface is the one change recorded whole. It is restored
        straight into the model, with each component's own catalog and in its
        order, rather than replayed through the processor, whose checks could
        reject a surface that many messages built, such as a data model deeper
        than one message may carry. The v0.8 buffer and the bookkeeping are
        restored by their own records.
        """
        model = self._processor.model
        surface = model.get_surface(surface_id)
        if surface is None:
            return
        restore = _surface_restorer(surface)
        model.delete_surface(surface_id)
        self._record(lambda: model.add_surface(restore()))

    def _apply_message(self, payload: list[dict[str, Any]], index: int) -> str | None:
        """Applies the message at an index and returns the surface it targets."""
        message = payload[index]
        if "callRendererFunction" in message:
            self._check_renderer_function_call(payload, index)
            return None
        surface_id, creates = _target(message)
        if surface_id is None:
            self._process([message])
            return None

        model = self._processor.model
        comp_ids = _component_ids(message) if "deleteSurface" not in message else set()
        if comp_ids:
            self._note_baseline(surface_id, comp_ids)
        if creates:
            pending = self._set_pending(surface_id, None)
            if pending is not None:
                # A v0.8 renderer applies the updates it buffered for the
                # surface once `beginRendering` arrives.
                self._delete_surface(surface_id)
                self._set_assumed(surface_id, False)
                self._process([message, *pending])
            else:
                self._process([message])
            self._set_deleted(surface_id, False)
        elif "deleteSurface" in message:
            self._process([message])
            self._set_assumed(surface_id, False)
            self._set_deleted(surface_id, True)
            self._set_pending(surface_id, None)
            self._forget_changed(surface_id)
        elif model.get_surface(surface_id) is None and self._assumes(
            surface_id, payload, index
        ):
            self._assume_surface(surface_id, payload, index)
        else:
            self._process([message])
            if surface_id in self._pending:
                self._buffer(surface_id, message)
        if comp_ids:
            self._note_changed(surface_id, comp_ids)
        return surface_id

    def _check_renderer_function_call(
        self, payload: list[dict[str, Any]], index: int
    ) -> None:
        """Checks a `callRendererFunction` the way the renderer would.

        The call is checked, never run: running it would run the renderer's
        function on the agent, and the state has no renderer to answer. A
        renderer refuses a call with `INVALID_FUNCTION_CALL` when the surface
        it names doesn't exist, its catalog isn't registered, the catalog
        doesn't declare the function, the agent may not call the function, or
        its arguments don't match the function's schema, so each of these is
        rejected; see `_check_function_call`. Each refusal has the code
        `INVALID_FUNCTION_CALL`, as an invalid envelope of the message has.

        A state that assumes unknown surfaces assumes a surface the payload
        never named before, as it does for an update, since an earlier payload
        may have created it.

        Raises:
          A2uiValidationError: If the renderer would refuse the call.
        """
        message = payload[index]
        with _as_validation_error():
            adapter = VersionAdapterFactory.resolve_from_payload([message])
            ops = adapter.extract_operations([message])
        for op in ops:
            if not isinstance(op, InternalCallRendererFunctionOp):
                continue
            surface_id = op.surface_id
            try:
                if (
                    surface_id is not None
                    and self._processor.model.get_surface(surface_id) is None
                    and not (
                        self._assumes_unknown_surfaces
                        and self._assumes(surface_id, payload, index)
                    )
                ):
                    raise A2uiValidationError(
                        f"Function call '{op.function_call_id}' names surface"
                        f" '{surface_id}', which does not exist."
                    )
                _check_function_call(
                    self._catalogs, op, self._nested_call_home(surface_id)
                )
            except A2uiValidationError as e:
                raise A2uiValidationError(
                    str(e),
                    details=e.details,
                    code="INVALID_FUNCTION_CALL",
                    path=e.path,
                    surface_id=surface_id,
                    function_call_id=op.function_call_id,
                ) from e

    def _nested_call_home(self, surface_id: str | None) -> _NestedCallHome | None:
        """Where the calls nested in a call on a surface run, if they name no catalog.

        None for a call that names no surface: they run in the catalog of the
        call. A surface the state holds, and did not only assume, runs them in
        its default catalog. See `_assumed_surface_home` for the others.
        """
        if surface_id is None:
            return None
        surface = self._processor.model.get_surface(surface_id)
        if surface is not None and surface_id not in self._assumed:
            return _NestedCallHome(surface.default_catalog, surface_id)
        return self._assumed_surface_home(surface_id)

    def _assumed_surface_home(self, surface_id: str) -> _NestedCallHome:
        """Where nested calls run on a surface that is only assumed to exist.

        On a surface whose catalog the caller gave, they run in that catalog,
        and on one given no default catalog in v1.0 they have nowhere to run.
        On any other, the catalog isn't known, so a nested call that names no
        catalog is accepted if some active catalog lets the renderer make it.
        """
        if surface_id in self._surface_catalog_ids:
            catalog_id = self._surface_catalog_ids[surface_id]
            if catalog_id is not None:
                for catalog in self._catalogs:
                    if catalog.catalog_id == catalog_id:
                        return _NestedCallHome(catalog, surface_id)
                raise A2uiValidationError(
                    f"Surface '{surface_id}' uses catalog '{catalog_id}', which"
                    " isn't one of the active catalogs."
                )
            if is_at_least_version(self._protocol_version, ProtocolVersion.V1_0):
                return _NestedCallHome(None, surface_id)
        return _NestedCallHome(None)

    def _assumes(
        self, surface_id: str, payload: list[dict[str, Any]], index: int
    ) -> bool:
        """Whether an update to a surface the state lacks assumes the surface.

        A v0.8 renderer buffers updates to a surface until its
        `beginRendering`, even after the surface is deleted. A state that
        assumes unknown surfaces assumes a surface the payload never named
        before, but not one that it saw deleted, in this payload or an earlier
        one, nor one that a later message creates before any message deletes
        it: a renderer rejects updates to either, since the surface does not
        exist yet when they arrive.
        """
        if self._protocol_version is ProtocolVersion.V0_8:
            return True
        if not self._assumes_unknown_surfaces or surface_id in self._deleted:
            return False
        if any(_target(m)[0] == surface_id for m in payload[:index]):
            return False
        for later in payload[index + 1 :]:
            target, creates = _target(later)
            if target != surface_id:
                continue
            if creates:
                return False
            if "deleteSurface" in later:
                break
        return True

    def _assume_surface(
        self, surface_id: str, payload: list[dict[str, Any]], index: int
    ) -> None:
        """Creates a placeholder for an unknown surface and applies the update.

        The updates to the surface are the message at `index` and the messages
        after it that update the surface, up to one that creates or deletes
        it. The surface is created on each catalog that defines every
        component those updates add, until one accepts all of them, so a later
        update can rule out a catalog that the first one fits. If none does,
        the error from the first is raised. Only the first update is applied
        here; the others are applied in turn.
        """
        message = payload[index]
        updates = _surface_updates(surface_id, payload, index)
        errors: list[A2uiValidationError] = []
        for catalog in self._placeholder_catalogs(surface_id, updates):
            placeholder = self._placeholder(surface_id, catalog, message)
            try:
                # A trial: the surface is deleted right after, so nothing it
                # changes needs undoing.
                self._process([placeholder, *updates], log=False)
            except A2uiValidationError as e:
                errors.append(e)
                continue
            finally:
                self._processor.model.delete_surface(surface_id)
            self._process([placeholder, message])
            self._set_assumed(surface_id, True)
            if self._protocol_version is ProtocolVersion.V0_8:
                self._set_pending(surface_id, [message])
            return
        raise errors[0]

    def _placeholder_catalogs(
        self, surface_id: str, updates: list[dict[str, Any]]
    ) -> list[CatalogApi | None]:
        """The catalogs to try a placeholder for an unknown surface on, in order.

        A surface whose catalog the caller gave is made on that catalog only,
        and one given no default catalog in v1.0 is made with none.

        Args:
          surface_id: The surface.
          updates: The updates to the surface that the placeholder must accept.
        """
        if surface_id in self._surface_catalog_ids:
            catalog_id = self._surface_catalog_ids[surface_id]
            if catalog_id is not None:
                candidates: list[CatalogApi | None] = [
                    c for c in self._catalogs if c.catalog_id == catalog_id
                ]
                if not candidates:
                    raise A2uiValidationError(
                        f"Surface '{surface_id}' uses catalog '{catalog_id}', which"
                        " isn't one of the active catalogs."
                    )
                return candidates
            if is_at_least_version(self._protocol_version, ProtocolVersion.V1_0):
                return [None]
        component_types = _component_types(updates)
        return [
            catalog
            for catalog in self._catalogs
            if all(catalog.get_component(name) is not None for name in component_types)
        ] or [self._catalogs[0]]

    def _placeholder(
        self, surface_id: str, catalog: CatalogApi | None, message: Mapping[str, Any]
    ) -> dict[str, Any]:
        """The message that creates an empty placeholder surface on a catalog."""
        if self._protocol_version is ProtocolVersion.V0_8:
            begin_body: dict[str, Any] = {
                "surfaceId": surface_id,
                "root": ROOT_ID,
            }
            if catalog is not None:
                begin_body["catalogId"] = catalog.catalog_id
            return {"beginRendering": begin_body}
        create_body: dict[str, Any] = {"surfaceId": surface_id}
        if catalog is not None:
            create_body["catalogId"] = catalog.catalog_id
        return {
            "version": message["version"],
            "createSurface": create_body,
        }


def validate_payload(
    catalogs: Sequence[CatalogApi],
    payload: _MessagePayload,
    *,
    surface_catalog_ids: Mapping[str, str | None] | None = None,
) -> None:
    """Checks a payload the way a renderer holding the catalogs would.

    The check is stateless: it sees one payload, with no record of what earlier
    payloads sent. A surface that the payload creates, with
    `createSurface` or the v0.8 `beginRendering`, is checked in full, so its
    components must be valid and reachable from the root, and their references
    must resolve once every message in the payload is applied: a component may
    name a child that a later message adds. On a v1.0 surface that the payload
    creates, no component reachable from the root without crossing a list
    template may contain a `{"@call": "@index"}` function call. On a surface
    that the payload creates, the literal value of a function argument that the
    function's catalog marks with `x-a2ui-template: "interpolation"`, such as
    the value of the basic catalog's `formatString`, must parse, and each
    function it calls must be one the call's catalog defines. On a v1.0
    surface, each call such a template makes is checked as a call written in
    the component is: its arguments must match the function's schema, its
    function may not be `agentOnly`, and a call to `@index` counts as a
    `{"@call": "@index"}` call. A surface that the payload only updates may already hold components, so
    references to components outside the payload and a missing root are
    accepted there. Each of its components is still checked against a catalog
    that defines all of them, and the surface passes if one such catalog accepts it. A caller that knows the catalog an earlier payload created the
    surface with passes it in `surface_catalog_ids`, and the surface is then
    checked against that catalog only.

    A v1.0 `callRendererFunction` is checked against the catalogs, never run:
    its catalog must be active and declare the function, the agent must be
    allowed to call the function, and its arguments must match the function's
    schema. A surface it names must exist when it arrives, or be one the
    payload never named before, which an earlier payload may have created.
    A call nested in its arguments must also be one the agent may make. One
    that names no catalog runs in the default catalog of the surface the call
    names, or in the call's catalog if it names none. On a surface the payload
    never named, it runs in the catalog `surface_catalog_ids` gives the
    surface, or else is accepted if any active catalog lets the agent make
    it.

    To check a payload against what earlier payloads sent, keep a
    `RendererState` and call its `apply` and `check_topology` inside
    `with state.transaction():`, so a rejected response is rolled back whole.

    Each message must state a `version` that the catalogs' protocol version
    accepts, spelled as the specification spells it: none for v0.8, `v0.9` or
    `v0.9.1` for v0.9 and v0.9.1, and `v1.0` for v1.0.

    Args:
      catalogs: The active catalogs, which must target compatible protocol
        versions. Each surface is checked against the catalog its `catalogId`
        names. A v0.8 surface that names none uses the first catalog.
      payload: One message or an iterable of messages, as parsed JSON mappings
        or typed schema models.
      surface_catalog_ids: The catalog ids that earlier payloads created
        surfaces with, keyed by surface id. Map a surface id to `None` to
        record a v1.0 surface created with no default catalog. A surface that
        the payload creates uses the catalog that the payload names instead.

    Raises:
      A2uiValidationError: If a renderer holding the catalogs would reject the
        payload. The error, or a subclass such as `A2uiIntegrityError`,
        describes the first problem found.
      A2uiCatalogError: If no catalogs are given, or if their messages state
        different versions, for example v0.9 and v1.0 catalogs.
    """
    state = RendererState(
        catalogs,
        assume_unknown_surfaces=True,
        surface_catalog_ids=surface_catalog_ids,
    )
    state.check_topology(state.apply(payload))


@dataclasses.dataclass(frozen=True)
class _NestedCallHome:
    """Where a call nested in a `callRendererFunction`'s arguments runs.

    The renderer resolves the arguments in the root context of the surface
    the call names, so a nested call that names no catalog runs in that
    surface's default catalog. A call that names no surface runs in the
    catalog of the call.

    Attributes:
      catalog: The catalog such a nested call runs in, or None when it isn't
        known.
      surface_id: When `catalog` is None, the known surface that has no
        default catalog, so such a nested call has nowhere to run. None when
        the surface is only assumed to exist, so its catalog isn't known: such
        a nested call is accepted if an active catalog lets the agent make
        it.
    """

    catalog: CatalogApi | None
    surface_id: str | None = None


def _check_function_call(
    catalogs: Sequence[CatalogApi],
    op: InternalCallRendererFunctionOp,
    nested_call_home: _NestedCallHome | None = None,
) -> None:
    """Checks the call of a `callRendererFunction` against the catalogs.

    The catalog the call names must be one of the catalogs, and it must
    declare the function. The agent may call a function whose
    `allowedCallers` is `agentOnly` or `rendererOrAgent`, and never one that
    requires a user activation, since a call from the agent has no user
    gesture. The arguments are checked as written, as a component's nested
    calls are, rather than resolved against the data model first, which only
    the renderer holds. A call nested in the arguments is checked by
    `_check_nested_calls`, against `nested_call_home` when it names no
    catalog, or against the catalog of the call when that is None.

    Raises:
      A2uiValidationError: If a renderer holding the catalogs would refuse the
        call.
    """
    subject = f"Function call '{op.function_call_id}'"
    name = op.call
    catalog = _held_catalog(catalogs, op.catalog_id, subject)
    function = catalog.functions.get(name)
    if function is None:
        raise A2uiValidationError(
            f"{subject} names '{name}', which catalog '{catalog.catalog_id}' does"
            " not declare."
        )
    allowed_callers = getattr(function, "allowed_callers", None) or "rendererOnly"
    if allowed_callers not in ("agentOnly", "rendererOrAgent"):
        raise A2uiValidationError(
            f"{subject} names '{name}', which only the renderer may call"
            f" (allowedCallers is {allowed_callers})."
        )
    if getattr(function, "requires_user_activation", False):
        raise A2uiValidationError(
            f"{subject} names '{name}', which requires a user activation, and a"
            " call from the agent has none."
        )
    _check_args(catalog, name, op.args, subject)
    _check_nested_calls(
        catalogs,
        nested_call_home or _NestedCallHome(catalog),
        catalog.protocol_version,
        op.args,
        subject,
    )


def _held_catalog(
    catalogs: Sequence[CatalogApi], catalog_id: str | None, subject: str
) -> CatalogApi:
    """Returns the catalog with the id, or raises if it isn't one of them."""
    for catalog in catalogs:
        if catalog.catalog_id == catalog_id:
            return catalog
    raise A2uiValidationError(
        f"{subject} names catalog '{catalog_id}', which isn't one of the active"
        f" catalogs: {', '.join(c.catalog_id for c in catalogs)}."
    )


def _check_args(catalog: CatalogApi, name: str, args: Any, subject: str) -> None:
    """Checks a call's arguments against its function's schema in the catalog.

    From v1.0 a call nested in the arguments is checked against its envelope
    only; `_check_nested_calls` checks it against the catalog it runs in.
    """
    try:
        PayloadValidator(catalog, config=STRICT_VALIDATION).validate_function(
            name, args
        )
    except A2uiValidationError as e:
        raise A2uiValidationError(
            f"{subject} does not match the arguments of '{name}': {e}",
            details=e.details,
        ) from e


def _check_nested_calls(
    catalogs: Sequence[CatalogApi],
    home: _NestedCallHome,
    protocol_version: str,
    value: Any,
    subject: str,
) -> None:
    """Checks the function calls nested in a `callRendererFunction`'s arguments.

    The renderer resolves the arguments as dynamic values, so every object in
    them, at any depth, may hold only the reserved `@` directives it knows,
    and each nested call is checked by `_check_nested_call`. A data binding
    holds only `@path`, a string; a relative path resolves against the root.
    An object whose `@call` isn't a string is resolved as a plain object, so
    the values in it are checked too.

    Raises:
      A2uiValidationError: If the renderer couldn't resolve the arguments.
    """
    if isinstance(value, list):
        for item in value:
            _check_nested_calls(catalogs, home, protocol_version, item, subject)
        return
    if not isinstance(value, Mapping):
        return
    try:
        validate_reserved_directives(value.keys(), protocol_version)
    except A2uiValidationError as e:
        raise A2uiValidationError(
            f"{subject} holds an argument the renderer can't resolve: {e}",
            details=e.details,
        ) from e
    if "@path" in value:
        for key in value:
            if key != "@path":
                raise A2uiValidationError(
                    f"{subject} holds a data binding with unrecognized field"
                    f" '{key}'; a binding holds only '@path'."
                )
        if not isinstance(value["@path"], str):
            raise A2uiValidationError(
                f"{subject} holds a data binding whose '@path' must be a string."
            )
        return
    name = value.get("@call")
    if isinstance(name, str):
        _check_nested_call(catalogs, home, protocol_version, value, name, subject)
    for item in value.values():
        _check_nested_calls(catalogs, home, protocol_version, item, subject)


def _check_nested_call(
    catalogs: Sequence[CatalogApi],
    home: _NestedCallHome,
    protocol_version: str,
    call: Mapping[str, Any],
    name: str,
    subject: str,
) -> None:
    """Checks one call nested in a `callRendererFunction`'s arguments.

    The renderer resolves it under the agent's caller boundary: one that names
    a catalog runs in it, which must be one of the catalogs, and one that names
    none runs in the catalog of `home`. When `home` knows no catalog, the call
    is accepted if some active catalog lets the agent make it. The agent can't
    run a `rendererOnly` function there, nor one that requires a user
    activation, since the agent's call has none. A reserved `@` system
    function belongs to no catalog, so it must not name one, and the
    renderer resolves the arguments outside any list template, where
    `@index` fails. The call holds only `@call`, `catalogId` and `args`,
    none of them null.

    Raises:
      A2uiValidationError: If the nested call is one the agent can't make.
    """
    where = f"{subject} holds a call to '{name}'"
    for key in call:
        if key not in ("@call", "catalogId", "args"):
            raise A2uiValidationError(f"{where} with unrecognized field '{key}'.")
    if "catalogId" in call and not isinstance(call["catalogId"], str):
        raise A2uiValidationError(f"{where} whose 'catalogId' must be a string.")
    if "args" in call and not isinstance(call["args"], Mapping):
        raise A2uiValidationError(f"{where} whose 'args' must be an object.")
    args = call.get("args")
    if is_system_function_name(name):
        if "catalogId" in call:
            raise A2uiValidationError(
                f"{where} that names a catalogId, but system functions belong to"
                " no catalog."
            )
        try:
            validate_system_function(name, args, protocol_version)
        except A2uiValidationError as e:
            raise A2uiValidationError(f"{where} that is invalid: {e}") from e
        if name == INDEX_FUNCTION_NAME:
            raise A2uiValidationError(
                f"{where}, but the renderer resolves the arguments outside any"
                f" list template, where '{INDEX_FUNCTION_NAME}' is unavailable."
            )
        return

    if "catalogId" in call:
        candidates = [_held_catalog(catalogs, call["catalogId"], f"{where} that")]
    elif home.catalog is not None:
        candidates = [home.catalog]
    elif home.surface_id is not None:
        raise A2uiValidationError(
            f"{where} without a catalogId, and surface '{home.surface_id}' has no"
            " default catalog."
        )
    else:
        # Any catalog that declares the function may be the surface's. If none
        # does, the first reports the function as unrecognized.
        candidates = [c for c in catalogs if c.functions.get(name) is not None] or [
            catalogs[0]
        ]
    errors: list[A2uiValidationError] = []
    for catalog in candidates:
        try:
            _check_agent_may_make(catalog, name, where)
            _check_args(catalog, name, args, f"{where} that")
        except A2uiValidationError as e:
            errors.append(e)
            continue
        return
    raise errors[0]


_NON_REF_OBJECT_KEYS: tuple[str, ...] = ("path", "@path", "call", "@call")


def _is_template_child_list(value: Any) -> bool:
    """Whether a value is a `ChildList` template (`{componentId, path}`)."""
    return (
        isinstance(value, Mapping)
        and isinstance(value.get("componentId"), str)
        and isinstance(value.get("path"), str)
    )


def _iter_static_ids_in_nested_item(
    item: Mapping[str, Any], nested_keys: set[str] | None = None
) -> Iterator[str]:
    """Yields static child IDs from a structured list item."""
    if nested_keys:
        for sub_key, sub_val in item.items():
            if sub_key in nested_keys:
                yield from _iter_static_ids_in_slot(sub_val)
        return
    if any(k in item for k in _NON_REF_OBJECT_KEYS):
        return
    for sub_val in item.values():
        yield from _iter_static_ids_in_slot(sub_val)


def _iter_static_ids_in_slot(
    value: Any, nested_keys: set[str] | None = None
) -> Iterator[str]:
    """Yields static child component IDs from a single or list reference slot."""
    if isinstance(value, str):
        if value:
            yield value
        return
    if _is_template_child_list(value):
        return
    if isinstance(value, Mapping):
        yield from _iter_static_ids_in_nested_item(value, nested_keys)
        return
    if not isinstance(value, list):
        return
    for item in value:
        if isinstance(item, str) and item:
            yield item
        elif not _is_template_child_list(item) and isinstance(item, Mapping):
            yield from _iter_static_ids_in_nested_item(item, nested_keys)


def _iter_static_child_ids(comp: ComponentModel) -> Iterator[str]:
    """Yields child component IDs referenced statically (outside `_template`)."""
    ref_spec = (
        comp.catalog.get_component_ref_spec(comp.type)
        if comp.catalog is not None and hasattr(comp.catalog, "get_component_ref_spec")
        else None
    )
    if ref_spec is None:
        return
    for key, val in comp.properties.items():
        if key in ref_spec.single_refs:
            yield from _iter_static_ids_in_slot(val)
        elif key in ref_spec.list_refs:
            yield from _iter_static_ids_in_slot(val, ref_spec.nested_refs.get(key))


def _contains_index_call(value: Any) -> bool:
    """Whether a v1.0 property value invokes the `@index` system function."""
    if isinstance(value, list):
        return any(_contains_index_call(item) for item in value)
    if isinstance(value, Mapping):
        if "@path" in value:
            return False
        if value.get("@call") == INDEX_FUNCTION_NAME:
            return True
        return any(_contains_index_call(item) for item in value.values())
    return False


def _check_index_template_scope(
    surface: SurfaceModel,
    fallback_version: ProtocolVersion,
    components: Mapping[str, ComponentModel],
    root_id: str,
    checker: _TemplateChecker,
) -> None:
    """Raises if a v1.0 component reachable without a template calls `@index`.

    A literal template counts too: the renderer resolves the calls it makes
    where the component is, so `${@index()}` fails outside a list template as
    `{"@call": "@index"}` does. See `_TemplateChecker`.
    """
    if not is_at_least_version(
        surface.protocol_version or fallback_version, ProtocolVersion.V1_0
    ):
        return
    visited: set[str] = set()
    stack: list[str] = [root_id]
    while stack:
        comp_id = stack.pop()
        if comp_id in visited:
            continue
        visited.add(comp_id)
        comp = components.get(comp_id)
        if comp is None:
            continue
        subject = f"Component '{comp_id}'"
        if _contains_index_call(comp.properties) or any(
            call.get("@call") == INDEX_FUNCTION_NAME
            for catalog, outer in _component_calls(surface, comp, "@call")
            for _, call in checker.template_calls(
                catalog, outer["@call"], outer.get("args"), subject
            )
        ):
            raise A2uiValidationError(
                f"{subject} calls '{INDEX_FUNCTION_NAME}' outside a list template."
            )
        stack.extend(reversed(list(_iter_static_child_ids(comp))))


TEMPLATE_KEYWORD = "x-a2ui-template"
"""The catalog keyword that marks a function argument as a template."""

INTERPOLATION_SYNTAX = "interpolation"
"""The protocol's template syntax, `${...}` expressions, as a template mark value."""


def _template_arguments(catalog: CatalogApi) -> dict[str, dict[str, str]]:
    """Returns the arguments each function of `catalog` marks as templates.

    Each function maps to its marked arguments, and each argument to the syntax
    its `x-a2ui-template` mark names. The marks are read from the catalog's
    document, in either form of its `functions`.
    """
    functions = catalog.to_json().get("functions")
    if isinstance(functions, Mapping):
        entries = [
            (name, _get_path(entry, "properties", "args", "properties"))
            for name, entry in functions.items()
        ]
    elif isinstance(functions, list):
        entries = [
            (entry.get("name"), _get_path(entry, "parameters", "properties"))
            for entry in functions
            if isinstance(entry, Mapping)
        ]
    else:
        entries = []
    marks: dict[str, dict[str, str]] = {}
    for name, args in entries:
        if not isinstance(name, str) or not isinstance(args, Mapping):
            continue
        marked = {
            arg: schema[TEMPLATE_KEYWORD]
            for arg, schema in args.items()
            if isinstance(schema, Mapping)
            and isinstance(schema.get(TEMPLATE_KEYWORD), str)
        }
        if marked:
            marks[name] = marked
    return marks


def _get_path(value: Any, *keys: str) -> Any:
    """Returns the value at `keys` under nested mappings, or None."""
    for key in keys:
        if not isinstance(value, Mapping):
            return None
        value = value.get(key)
    return value


def _function_calls(value: Any, call_key: str) -> Iterator[Mapping[str, Any]]:
    """Yields each function call under a property value, outermost first."""
    if isinstance(value, list):
        for item in value:
            yield from _function_calls(item, call_key)
    elif isinstance(value, Mapping):
        if isinstance(value.get(call_key), str):
            yield value
        for item in value.values():
            yield from _function_calls(item, call_key)


def _as_v10_value(part: Any) -> Any:
    """Returns a parsed template part as the v1.0 dynamic value it resolves as.

    `ExpressionParser` writes a call as `{"call", "args", "returnType"}` and
    a binding as `{"path"}`; the v1.0 renderer resolves them as
    `{"@call", "args"}` and `{"@path"}`, as `formatString` does.
    """
    if isinstance(part, list):
        return [_as_v10_value(item) for item in part]
    if isinstance(part, Mapping):
        if isinstance(part.get("call"), str):
            args = part.get("args")
            return {
                "@call": part["call"],
                "args": (
                    {k: _as_v10_value(v) for k, v in args.items()}
                    if isinstance(args, Mapping)
                    else {}
                ),
            }
        if isinstance(part.get("path"), str):
            return {"@path": part["path"]}
    return part


class _TemplateChecker:
    """Checks the literal templates of function calls against their catalogs.

    The renderer parses the literal value of an argument that the function's
    catalog marks with `x-a2ui-template: "interpolation"` when it evaluates the
    call, and resolves each function the template calls in the catalog the
    call ran in. A template that does not parse, or that calls a function that
    catalog does not define, fails there. A template bound to the data model is
    only known at render time, and a syntax other than `interpolation` is not
    parsed: neither is checked.

    From v1.0 each call a template makes is a v1.0 function call that the
    renderer makes, so it gets the checks a call written in the component
    gets: its arguments must match the function's schema, its function may not
    be `agentOnly`, and a system function's arguments must match its
    definition. `_check_index_template_scope` checks where it calls `@index`.
    """

    def __init__(self) -> None:
        self._parser = ExpressionParser()
        self._marks: dict[int, dict[str, dict[str, str]]] = {}

    def _marked(self, catalog: CatalogApi, name: str) -> Mapping[str, str]:
        marks = self._marks.get(id(catalog))
        if marks is None:
            marks = self._marks[id(catalog)] = _template_arguments(catalog)
        return marks.get(name, {})

    def template_calls(
        self,
        catalog: CatalogApi,
        name: str,
        args: Any,
        subject: str,
    ) -> Iterator[tuple[str, Mapping[str, Any]]]:
        """Yields each call that the call's literal templates make.

        Each call comes as a v1.0 function call, outermost first, with the
        start of a message that names its template. A call that a template
        makes runs in `catalog` too, and the calls its own literal templates
        make follow it.

        Raises:
          A2uiValidationError: If a template does not parse, or calls a
            function that `catalog` does not define.
        """
        if not isinstance(args, Mapping):
            return
        for arg, syntax in self._marked(catalog, name).items():
            template = args.get(arg)
            if syntax != INTERPOLATION_SYNTAX or not isinstance(template, str):
                continue
            where = f"{subject} calls '{name}' with a template in '{arg}'"
            try:
                parts = self._parser.parse(template)
            except A2uiExpressionError as e:
                raise A2uiValidationError(f"{where} that does not parse: {e}") from e
            for call in _function_calls(_as_v10_value(parts), "@call"):
                yield where, call
                nested = call["@call"]
                if is_system_function_name(nested):
                    continue
                if catalog.functions.get(nested) is None:
                    raise A2uiValidationError(
                        f"{where} that calls '{nested}', which catalog"
                        f" '{catalog.catalog_id}' does not define."
                    )
                yield from self.template_calls(
                    catalog, nested, call.get("args"), subject
                )

    def check_call(
        self,
        catalog: CatalogApi,
        name: str,
        args: Any,
        subject: str,
        protocol_version: ProtocolVersion | str,
    ) -> None:
        """Raises if a literal template among the call's arguments fails.

        `protocol_version` is the surface's: before v1.0 the calls a template
        makes are only looked up in `catalog`.
        """
        at_least_v10 = is_at_least_version(protocol_version, ProtocolVersion.V1_0)
        for where, call in self.template_calls(catalog, name, args, subject):
            if not at_least_v10:
                continue
            nested = call["@call"]
            nested_args = call.get("args")
            try:
                if is_system_function_name(nested):
                    validate_system_function(nested, nested_args, protocol_version)
                else:
                    check_renderer_may_call(catalog, nested)
                    PayloadValidator(
                        catalog, config=STRICT_VALIDATION
                    ).validate_function(nested, nested_args)
            except A2uiValidationError as e:
                raise A2uiValidationError(
                    f"{where} that calls '{nested}' in a way the renderer refuses: {e}",
                    details=e.details,
                ) from e


def _component_calls(
    surface: SurfaceModel, comp: ComponentModel, call_key: str
) -> Iterator[tuple[CatalogApi, Mapping[str, Any]]]:
    """Yields each catalog function call in a component, with its catalog.

    A call runs in the catalog it names, or else in the surface's default
    catalog. A call whose catalog the surface lacks is skipped: the call's own
    catalog check reports it.
    """
    for call in _function_calls(comp.properties, call_key):
        if is_system_function_name(call[call_key]):
            continue
        catalog_id = call.get("catalogId")
        try:
            catalog = surface.resolve_catalog(
                catalog_id if isinstance(catalog_id, str) else None
            )
        except A2uiCatalogError:
            continue
        yield catalog, call


def _check_templates(
    surface: SurfaceModel,
    fallback_version: ProtocolVersion,
    components: Mapping[str, ComponentModel],
    changed: Iterable[str],
    checker: _TemplateChecker,
) -> None:
    """Raises if a changed component holds a literal template that fails.

    Each function call in the component runs in the catalog it names, or else
    in the surface's default catalog; see `_TemplateChecker`.
    """
    protocol_version = surface.protocol_version or fallback_version
    at_least_v10 = is_at_least_version(protocol_version, ProtocolVersion.V1_0)
    call_key = "@call" if at_least_v10 else "call"
    for comp_id in sorted(changed):
        comp = components.get(comp_id)
        if comp is None:
            continue
        for catalog, call in _component_calls(surface, comp, call_key):
            checker.check_call(
                catalog,
                call[call_key],
                call.get("args"),
                f"Component '{comp_id}'",
                protocol_version,
            )


def _check_agent_may_make(catalog: CatalogApi, name: str, where: str) -> None:
    """Raises if the agent can't make a nested call to a catalog function."""
    function = catalog.functions.get(name)
    if function is None:
        return
    allowed_callers = getattr(function, "allowed_callers", None) or "rendererOnly"
    if allowed_callers not in ("agentOnly", "rendererOrAgent"):
        raise A2uiValidationError(
            f"{where} that the agent can't make: Function '{name}' cannot"
            f" be called by agent (allowedCallers is {allowed_callers})."
        )
    if getattr(function, "requires_user_activation", False):
        raise A2uiValidationError(
            f"{where} that the agent can't make: Function '{name}' requires"
            " a user activation, and a call from the agent has none."
        )


@contextlib.contextmanager
def _as_validation_error() -> Iterator[None]:
    """Raises the core's errors as validation errors.

    Errors of other kinds, such as a catalog that a message names but the
    processor doesn't hold, come from the payload too.
    """
    try:
        yield
    except A2uiValidationError:
        raise
    except A2uiError as e:
        raise A2uiValidationError(str(e), details=e.details) from e


def _surface_restorer(surface: SurfaceModel) -> Callable[[], SurfaceModel]:
    """Returns how to build a surface again as it now stands.

    The properties, the theme and the data model are copied, since deleting
    the surface disposes of it. The data model root is restored whatever it
    is, including a falsy one such as `[]` or `0`. Nothing is checked again:
    the processor accepted all of it when it arrived.
    """
    surface_id = surface.id
    default_catalog = surface.default_catalog
    available_catalogs = dict(surface.available_catalogs)
    theme = copy.deepcopy(surface.theme)
    send_data_model = surface.send_data_model
    root_id = surface.root_id
    protocol_version = surface.protocol_version
    components = [
        (c.id, c.type, c.catalog, copy.deepcopy(c.properties))
        for c in surface.components_model.values
    ]
    data = copy.deepcopy(surface.data_model.get("/"))

    def restore() -> SurfaceModel:
        restored = SurfaceModel(
            surface_id=surface_id,
            default_catalog=default_catalog,
            available_catalogs=available_catalogs,
            theme=theme,
            send_data_model=send_data_model,
            root_id=root_id,
            protocol_version=protocol_version,
        )
        restored.data_model.set("/", data)
        for comp_id, comp_type, catalog, properties in components:
            restored.components_model.add_component(
                ComponentModel(comp_id, comp_type, catalog, properties)
            )
        return restored

    return restore


def _undo_now(undo: _Undo) -> None:
    """Runs one undo while an error propagates, logging the undo's own error.

    The caller re-raises the error that made it undo, so an undo that fails
    must not replace it, nor stop the undos after it.
    """
    try:
        undo()
    except Exception:  # pylint: disable=broad-exception-caught
        _logger.exception("A RendererState rollback step failed.")


def _discard(_: object) -> None:
    """Drops a value, so that an undo that pops returns nothing."""


def _may_replace(
    surface: SurfaceModel, existing: ComponentModel, update: Mapping[str, Any]
) -> bool:
    """Whether an update may replace a component rather than update it in place.

    The core replaces a component when the update changes its type or its
    catalog. This follows how the core resolves both, and errs toward True.
    """
    new_type = update.get("component")
    if new_type and new_type != existing.type:
        return True
    version = surface.protocol_version
    at_least_v10 = bool(version) and is_at_least_version(version, ProtocolVersion.V1_0)
    # From v1.0 the override is `@catalogId`. A bare `catalogId` is the legacy
    # override unless the surface's default catalog declares it as a property.
    custom_envelope: frozenset[str] = frozenset()
    if at_least_v10 and "@catalogId" not in update and "catalogId" in update:
        custom_envelope = get_custom_envelope_properties(
            surface.default_catalog, new_type or existing.type
        )
    catalog_id = get_envelope_value(
        update,
        "catalogId",
        at_least_v10=at_least_v10,
        custom_properties=custom_envelope,
    )
    if catalog_id is not None:
        return bool(catalog_id != existing.catalog.catalog_id)
    if not at_least_v10:
        # Before v1.0, an update that names no catalog keeps the component's.
        return False
    # From v1.0, it resolves to the surface's default catalog.
    return existing.catalog is not surface.default_catalog


def _same_kind(current: ComponentModel, previous: ComponentModel) -> bool:
    """Whether the core would update one component into the other in place."""
    return current.type == previous.type and current.catalog is previous.catalog


def _pointer_tokens(path: str) -> list[str]:
    """Splits a JSON Pointer into its unescaped segments, as `DataModel` does."""
    return [t.replace("~1", "/").replace("~0", "~") for t in path.split("/") if t]


def _child(container: Any, token: str) -> tuple[bool, Any]:
    """Returns whether a container holds a segment of a path, and its value."""
    if isinstance(container, dict):
        return token in container, container.get(token)
    if isinstance(container, list) and _INDEX.match(token):
        index = int(token)
        if index < len(container):
            return True, container[index]
    return False, None


def _child_restorer(
    get_surface: Callable[[], SurfaceModel | None],
    parent_tokens: list[str],
    parent: dict[str, Any] | list[Any],
    token: str,
    exists: bool,
    value: Any,
    *,
    deletes: bool = False,
) -> _Undo:
    """Returns how to restore one entry of a data model container.

    The undo finds the surface again by its id and the container by its
    path, since a change undone before it may have put a copy in its place.

    Args:
      get_surface: Returns the surface whose data model holds the container.
      parent_tokens: The path of the container.
      parent: The container now.
      token: The entry's key or list index.
      exists: Whether the container holds the entry now.
      value: The entry's value now, which is copied.
      deletes: Whether the change deletes the entry. A deleted key is put
        back at its position among its siblings, which is found now, at a
        cost in proportion to their number.
    """
    old_value = copy.deepcopy(value) if exists else None
    # Setting an index past the end pads the list up to it.
    length = len(parent) if isinstance(parent, list) else 0
    position = (
        list(parent).index(token)
        if deletes and exists and isinstance(parent, dict)
        else None
    )

    def undo() -> None:
        surface = get_surface()
        if surface is None:
            return
        container: Any = surface.data_model.get("/")
        for parent_token in parent_tokens:
            container = _child(container, parent_token)[1]
        if isinstance(container, dict):
            if position is not None and token not in container:
                _insert_key(container, position, token, old_value)
            elif exists:
                container[token] = old_value
            else:
                container.pop(token, None)
        elif isinstance(container, list):
            if exists:
                container[int(token)] = old_value
            else:
                del container[length:]

    return undo


def _insert_key(container: dict[str, Any], position: int, key: str, value: Any) -> None:
    """Adds a key to a dict at a position in its order, keeping the dict object."""
    entries = list(container.items())
    entries.insert(position, (key, value))
    container.clear()
    container.update(entries)


def _extract_messages(payload: _MessagePayload) -> list[dict[str, Any]]:
    """Normalizes a payload into a list of message dictionaries.

    Message models are converted with `to_message_dicts`, so the check sees
    exactly the dictionaries that go on the wire. The conversion keeps an
    explicitly set `None`, since a `null` can be meaningful there (v1.0
    deletes a data model key with an `updateDataModel` value of `null`), so an
    optional field set to `None` is checked as `null` rather than dropped.
    """
    # Imported here: `a2ui.parser` builds on this module.
    from a2ui.parser import to_message_dicts

    raw: Any = payload
    if hasattr(raw, "model_dump") and isinstance(getattr(raw, "messages", None), list):
        raw = raw.messages
    raw_messages: Iterable[Any] = (
        [raw]
        if isinstance(raw, (BaseModel, Mapping, str, bytes))
        or not isinstance(raw, Iterable)
        else raw
    )
    messages: list[dict[str, Any]] = []
    for index, item in enumerate(raw_messages):
        if isinstance(item, BaseModel):
            item = to_message_dicts(cast(AgentToRendererMessage, item))[0]
        if not isinstance(item, Mapping):
            raise A2uiValidationError(f"Message {index} is not a JSON object.")
        messages.append(copy.deepcopy(dict(item)))
    return messages


def _check_message(
    message: Mapping[str, Any], index: int, protocol_version: ProtocolVersion
) -> None:
    """Raises if a message states the wrong version or adds no components."""
    _check_version(message, index, protocol_version)
    for action, components in _component_lists(message):
        if not components:
            raise A2uiValidationError(
                f"Message {index} ({action}) has an empty 'components' list."
            )


def _check_version(
    message: Mapping[str, Any], index: int, protocol_version: ProtocolVersion
) -> None:
    """Raises if a message's `version` isn't one its catalogs accept."""
    accepted = _MESSAGE_VERSIONS[protocol_version]
    if not accepted:
        if "version" in message:
            raise A2uiValidationError(
                f"Message {index} states a version, but {protocol_version.value}"
                " messages have none."
            )
        return
    stated = message.get("version")
    if stated is None:
        raise A2uiValidationError(
            f"Message {index} states no version, which {protocol_version.value}"
            " messages require."
        )
    if not isinstance(stated, str) or stated not in accepted:
        raise A2uiValidationError(
            f"Message {index} states version {stated!r}, but the catalogs target"
            f" {protocol_version.value}, whose messages state"
            f" {' or '.join(repr(v) for v in sorted(accepted))}."
        )


def _actions(message: Mapping[str, Any]) -> list[str]:
    """Returns the surface actions a message holds."""
    return [a for a in (*_CREATE_ACTIONS, *_UPDATE_ACTIONS) if a in message]


def _target(message: Mapping[str, Any]) -> tuple[str | None, bool]:
    """Returns the surface that a message targets and whether it creates it.

    A message that holds more than one action is malformed. It targets no
    surface, so the processor sees it as is and rejects it.
    """
    actions = _actions(message)
    if len(actions) != 1:
        return None, False
    action = actions[0]
    body = message[action]
    if isinstance(body, Mapping) and isinstance(body.get("surfaceId"), str):
        return body["surfaceId"], action in _CREATE_ACTIONS
    return None, False


def _surface_updates(
    surface_id: str, payload: list[dict[str, Any]], index: int
) -> list[dict[str, Any]]:
    """The updates to a surface from an index of a payload on.

    They end before the next message that creates or deletes the surface.
    """
    updates: list[dict[str, Any]] = []
    for message in payload[index:]:
        target, creates = _target(message)
        if target != surface_id:
            continue
        if updates and (creates or "deleteSurface" in message):
            break
        updates.append(message)
    return updates


def _component_lists(message: Mapping[str, Any]) -> list[tuple[str, list[Any]]]:
    """Returns each action of a message that holds components, with its list."""
    lists: list[tuple[str, list[Any]]] = []
    for action in ("createSurface", "updateComponents", "surfaceUpdate"):
        body = message.get(action)
        components = body.get("components") if isinstance(body, Mapping) else None
        if isinstance(components, list):
            lists.append((action, components))
    return lists


def _component_ids(message: Mapping[str, Any]) -> set[str]:
    """Returns the ids of the components a message adds or replaces."""
    return {
        c["id"]
        for _, components in _component_lists(message)
        for c in components
        if isinstance(c, Mapping) and isinstance(c.get("id"), str)
    }


def _component_types(messages: list[dict[str, Any]]) -> set[str]:
    """Returns the component types that messages add to their surface.

    Components that name a catalog of their own are left out, since they don't
    use the surface's catalog.
    """
    component_types: set[str] = set()
    for message in messages:
        for _, components in _component_lists(message):
            for component in components:
                if (
                    not isinstance(component, Mapping)
                    or "@catalogId" in component
                    or "catalogId" in component
                ):
                    continue
                component_type = component.get("component")
                if isinstance(component_type, str):
                    component_types.add(component_type)
                elif isinstance(component_type, Mapping):
                    # A v0.8 component is keyed by its type.
                    component_types.update(
                        name for name in component_type if isinstance(name, str)
                    )
    return component_types

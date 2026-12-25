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

"""Checks `updateComponents` against what it changes under deferred graph checks.

Under a validation config that allows dangling references, and orphans or a
missing root, a processor checks each batch against the components it changes.
These tests compare it with a processor that checks the whole surface on every
batch, which is what every processor did before.
"""

import itertools
import random
from typing import Any

import pytest

from a2ui.core import MessageProcessor
from a2ui.core.basic_catalog import v0_8
from a2ui.core.catalog import Catalog
from a2ui.core.exceptions import A2uiError, A2uiRecursionError
from a2ui.core.processing import MessageProcessorOptions
from a2ui.core.state import surface_components_model
from a2ui.core.validation import STRICT_VALIDATION, ValidationConfig

CATALOG = Catalog.from_json(
    {
        "catalogId": "custom",
        "components": {
            "Box": {
                "type": "object",
                "properties": {"children": {"$ref": "#/$defs/ChildList"}},
            },
            "Strict": {
                "type": "object",
                "allowedChildren": ["Item", "Box"],
                "properties": {"children": {"$ref": "#/$defs/ChildList"}},
            },
            "Card": {
                "type": "object",
                "properties": {"child": {"$ref": "#/$defs/ComponentId"}},
            },
            "Item": {
                "type": "object",
                "allowedParents": ["Strict", "Box", "Surface"],
            },
            "Header": {"type": "object", "allowedParents": ["Box"]},
            # A type with no reference fields, whose children are read from its
            # properties (the legacy v0.8 heuristic). `note` is a plain string,
            # which is not a child even when it names a component.
            "Leaf": {
                "type": "object",
                "properties": {"note": {"type": "string"}},
            },
            # An array of component ids is not a reference field either, so
            # `slots` names children when one of them names a component the
            # surface holds.
            "Slots": {
                "type": "object",
                "properties": {
                    "slots": {
                        "type": "array",
                        "items": {"$ref": "#/$defs/ComponentId"},
                    }
                },
            },
        },
    },
    catalog_id="custom",
    protocol_version="1.0",
)

IDS = ["root", "a", "b", "c", "d", "e", "f"]
TYPES = ["Box", "Strict", "Card", "Item", "Header", "Leaf", "Slots"]

CONFIGS = {
    "missing_root_allowed": ValidationConfig(
        allow_dangling_references=True,
        allow_missing_root=True,
        allow_orphan_components=True,
    ),
    "orphans_allowed": ValidationConfig(
        allow_dangling_references=True,
        allow_orphan_components=True,
    ),
    "shallow": ValidationConfig(
        allow_dangling_references=True,
        allow_missing_root=True,
        max_depth=2,
    ),
}


def _component(rng: random.Random) -> dict[str, Any]:
    comp_id = rng.choice(IDS)
    comp_type = rng.choice(TYPES)
    comp: dict[str, Any] = {"id": comp_id, "component": comp_type}
    if comp_type in ("Box", "Strict"):
        comp["children"] = rng.sample(IDS, rng.randint(0, 3))
    elif comp_type == "Card":
        comp["child"] = rng.choice(IDS)
    elif comp_type == "Leaf" and rng.random() < 0.7:
        comp["note"] = rng.choice(IDS)
    elif comp_type == "Slots":
        comp["slots"] = rng.sample(IDS, rng.randint(0, 3))
    return comp


def _batch(rng: random.Random) -> list[dict[str, Any]]:
    components: dict[str, dict[str, Any]] = {}
    for _ in range(rng.randint(1, 3)):
        comp = _component(rng)
        components[comp["id"]] = comp
    return list(components.values())


def _message(components: list[dict[str, Any]]) -> dict[str, Any]:
    return {
        "version": "1.0",
        "updateComponents": {"surfaceId": "s1", "components": components},
    }


def _processor(config: ValidationConfig) -> MessageProcessor:
    processor = MessageProcessor(
        [CATALOG], options=MessageProcessorOptions(validation_config=config)
    )
    processor.process_messages([{
        "version": "1.0",
        "createSurface": {"surfaceId": "s1", "catalogId": "custom"},
    }])
    return processor


def _whole_surface_processor(config: ValidationConfig) -> MessageProcessor:
    """A processor that checks every batch against the whole surface.

    The model is never told that a checked batch was applied, so it never
    starts a check from what the last one found.
    """
    processor = _processor(config)
    model = processor.model.get_surface("s1").components_model
    model.components_update_applied = lambda _: None  # type: ignore[method-assign]
    return processor


def _outcome(processor: MessageProcessor, message: dict[str, Any]) -> Any:
    try:
        processor.process_messages([message])
    except A2uiError as err:
        return (type(err).__name__, str(err))
    return None


def _components(processor: MessageProcessor) -> dict[str, Any]:
    model = processor.model.get_surface("s1").components_model
    return {comp_id: comp.component_tree for comp_id, comp in model.entries}


@pytest.mark.parametrize("config_name", sorted(CONFIGS))
@pytest.mark.parametrize("seed", range(40))
def test_matches_whole_surface_check(config_name: str, seed: int) -> None:
    """Each batch is accepted or rejected with the error a whole check gives."""
    config = CONFIGS[config_name]
    rng = random.Random(seed)
    incremental = _processor(config)
    whole = _whole_surface_processor(config)
    for step in range(30):
        message = _message(_batch(rng))
        expected = _outcome(whole, message)
        assert _outcome(incremental, message) == expected, (seed, step, message)
        assert _components(incremental) == _components(whole), (seed, step)


def test_cycle_through_existing_components_is_rejected() -> None:
    processor = _processor(CONFIGS["missing_root_allowed"])
    processor.process_messages([
        _message([{"id": "a", "component": "Box", "children": ["b"]}]),
        _message([{"id": "b", "component": "Box", "children": ["c"]}]),
    ])
    with pytest.raises(A2uiError, match="Circular reference"):
        processor.process_messages(
            [_message([{"id": "c", "component": "Box", "children": ["a"]}])]
        )
    assert "c" not in processor.model.get_surface("s1").components_model


def test_child_of_unallowed_type_is_rejected_when_it_arrives() -> None:
    processor = _processor(CONFIGS["missing_root_allowed"])
    processor.process_messages(
        [_message([{"id": "root", "component": "Strict", "children": ["a", "b"]}])]
    )
    processor.process_messages([_message([{"id": "a", "component": "Item"}])])
    with pytest.raises(A2uiError, match="cannot contain child 'b' \\(Leaf\\)"):
        processor.process_messages([_message([{"id": "b", "component": "Leaf"}])])


def test_depth_limit_holds_across_batches() -> None:
    processor = _processor(CONFIGS["shallow"])
    processor.process_messages([
        _message([{"id": "a", "component": "Box", "children": ["b"]}]),
        _message([{"id": "b", "component": "Box", "children": ["c"]}]),
    ])
    with pytest.raises(A2uiError, match="recursion limit"):
        processor.process_messages(
            [_message([{"id": "c", "component": "Card", "child": "d"}])]
            + [_message([{"id": "d", "component": "Box"}])]
        )


def test_checks_only_the_batch_once_the_one_before_is_applied(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    processor = _processor(CONFIGS["missing_root_allowed"])
    processor.process_messages([
        _message([{"id": "root", "component": "Box", "children": ["a", "b"]}]),
        _message([{"id": "a", "component": "Item"}]),
    ])

    def whole_surface_check(*args: Any, **kwargs: Any) -> None:
        raise AssertionError("checked the whole surface")

    for name in ("analyze_topology", "validate_composition_constraints"):
        monkeypatch.setattr(surface_components_model, name, whole_surface_check)
    processor.process_messages([_message([{"id": "b", "component": "Item"}])])


def test_checks_the_whole_surface_after_a_change_outside_a_check() -> None:
    processor = _processor(CONFIGS["missing_root_allowed"])
    processor.process_messages([
        _message([
            {"id": "root", "component": "Box", "children": ["a"]},
            {"id": "a", "component": "Box"},
        ])
    ])
    model = processor.model.get_surface("s1").components_model
    model.get("a").properties = {"children": ["root"]}
    with pytest.raises(A2uiError, match="Circular reference"):
        processor.process_messages([_message([{"id": "b", "component": "Item"}])])


class _Pair:
    """An incremental processor and a whole-surface one, fed the same batches."""

    def __init__(self, config: ValidationConfig) -> None:
        self.incremental = _processor(config)
        self.whole = _whole_surface_processor(config)

    def send(self, *components: dict[str, Any]) -> Any:
        """Sends one batch to both, expects the same outcome, and returns it."""
        message = _message(list(components))
        expected = _outcome(self.whole, message)
        assert _outcome(self.incremental, message) == expected, message
        assert _components(self.incremental) == _components(self.whole), message
        return expected


def _comp(comp_id: str, comp_type: str, **props: Any) -> dict[str, Any]:
    return {"id": comp_id, "component": comp_type, **props}


def _error_code(outcome: Any) -> str | None:
    """The composition error code an outcome's message shows, or None."""
    if outcome is None:
        return None
    if "cannot contain child" in outcome[1]:
        return "UNALLOWED_CHILD"
    if "cannot be placed under parent" in outcome[1]:
        return "UNALLOWED_PARENT"
    return outcome[0]


# The composition cases of the Dart core's incremental composition check
# (#3345), each checked against the whole-surface check.
DIFFERENTIAL_CONFIGS = ["missing_root_allowed", "orphans_allowed"]


@pytest.mark.parametrize("config_name", DIFFERENTIAL_CONFIGS)
def test_rejects_a_child_that_arrives_after_its_container(
    config_name: str,
) -> None:
    pair = _Pair(CONFIGS[config_name])
    assert pair.send(_comp("root", "Strict", children=["a"])) is None
    assert _error_code(pair.send(_comp("a", "Card"))) == "UNALLOWED_CHILD"


@pytest.mark.parametrize("config_name", DIFFERENTIAL_CONFIGS)
def test_rejects_a_container_that_arrives_after_its_child(
    config_name: str,
) -> None:
    pair = _Pair(CONFIGS[config_name])
    assert pair.send(_comp("root", "Box")) is None
    assert pair.send(_comp("a", "Card")) is None
    outcome = pair.send(_comp("b", "Strict", children=["a"]))
    assert _error_code(outcome) == "UNALLOWED_CHILD"


@pytest.mark.parametrize("config_name", DIFFERENTIAL_CONFIGS)
def test_rejects_a_child_added_to_a_container_later(config_name: str) -> None:
    pair = _Pair(CONFIGS[config_name])
    assert pair.send(_comp("root", "Strict", children=["a"])) is None
    assert pair.send(_comp("a", "Item")) is None
    assert pair.send(_comp("b", "Card")) is None
    outcome = pair.send(_comp("root", "Strict", children=["a", "b"]))
    assert _error_code(outcome) == "UNALLOWED_CHILD"


@pytest.mark.parametrize("config_name", DIFFERENTIAL_CONFIGS)
def test_container_rewritten_to_drop_a_child_it_disallows(
    config_name: str,
) -> None:
    pair = _Pair(CONFIGS[config_name])
    assert pair.send(_comp("root", "Box", children=["a", "h"])) is None
    assert pair.send(_comp("a", "Item"), _comp("h", "Header")) is None
    outcome = pair.send(_comp("root", "Strict", children=["a", "h"]))
    assert _error_code(outcome) == "UNALLOWED_CHILD"
    # `h` is left with no parent. Only the root is placed under the surface,
    # so an unreferenced `h` is an orphan for the topology check, not a
    # `Header` under the surface.
    assert pair.send(_comp("root", "Strict", children=["a"])) is None
    assert pair.send(_comp("b", "Box", children=["h"])) is None


@pytest.mark.parametrize("config_name", DIFFERENTIAL_CONFIGS)
def test_rejects_a_held_child_whose_type_changes(config_name: str) -> None:
    pair = _Pair(CONFIGS[config_name])
    assert (
        pair.send(_comp("root", "Strict", children=["a"]), _comp("a", "Item")) is None
    )
    assert _error_code(pair.send(_comp("a", "Header"))) == "UNALLOWED_CHILD"


@pytest.mark.parametrize("config_name", DIFFERENTIAL_CONFIGS)
def test_rejects_a_child_under_a_holder_its_allowed_parents_omits(
    config_name: str,
) -> None:
    pair = _Pair(CONFIGS[config_name])
    assert (
        pair.send(_comp("root", "Box", children=["c"]), _comp("c", "Card", child="x"))
        is None
    )
    assert _error_code(pair.send(_comp("x", "Header"))) == "UNALLOWED_PARENT"


@pytest.mark.parametrize("config_name", DIFFERENTIAL_CONFIGS)
def test_root_the_surface_may_not_hold(config_name: str) -> None:
    pair = _Pair(CONFIGS[config_name])
    # The root is placed under the surface.
    assert _error_code(pair.send(_comp("root", "Header"))) == "UNALLOWED_PARENT"
    # It stays under the surface when a `Box` also references it, so a
    # `Header`, which only a `Box` may hold, is still rejected as the root.
    outcome = pair.send(_comp("a", "Box", children=["root"]), _comp("root", "Header"))
    assert _error_code(outcome) == "UNALLOWED_PARENT"


# A second catalog declaring other constraints for some of the same type
# names. A component's constraints are those of its own catalog.
OTHER_CATALOG = Catalog.from_json(
    {
        "catalogId": "other",
        "components": {
            "Box": {
                "type": "object",
                "allowedChildren": ["Item", "Card"],
                "properties": {"children": {"$ref": "#/$defs/ChildList"}},
            },
            "Strict": {
                "type": "object",
                "allowedChildren": ["Card"],
                "allowedParents": ["Box", "Surface"],
                "properties": {"children": {"$ref": "#/$defs/ChildList"}},
            },
            "Item": {"type": "object", "allowedParents": ["Card", "Strict"]},
        },
    },
    catalog_id="other",
    protocol_version="1.0",
)


def _multi_catalog_processor(config: ValidationConfig) -> MessageProcessor:
    processor = MessageProcessor(
        [CATALOG, OTHER_CATALOG],
        options=MessageProcessorOptions(validation_config=config),
    )
    processor.process_messages([{
        "version": "1.0",
        "createSurface": {"surfaceId": "s1", "catalogId": "custom"},
    }])
    return processor


def _components_and_catalogs(processor: MessageProcessor) -> dict[str, Any]:
    model = processor.model.get_surface("s1").components_model
    return {
        comp_id: (comp.component_tree, getattr(comp.catalog, "catalog_id", None))
        for comp_id, comp in model.entries
    }


@pytest.mark.parametrize("config_name", sorted(CONFIGS))
@pytest.mark.parametrize("seed", range(40))
def test_matches_whole_surface_check_across_catalogs(
    config_name: str, seed: int
) -> None:
    """Two catalogs that both declare constraints, on the same type names."""
    config = CONFIGS[config_name]
    rng = random.Random(seed)
    incremental = _multi_catalog_processor(config)
    whole = _multi_catalog_processor(config)
    model = whole.model.get_surface("s1").components_model
    model.components_update_applied = lambda _: None  # type: ignore[method-assign]
    for step in range(30):
        components = []
        for comp in _batch(rng):
            if comp["component"] in ("Box", "Strict", "Item") and rng.random() < 0.5:
                comp["catalogId"] = "other"
            components.append(comp)
        message = _message(components)
        expected = _outcome(whole, message)
        assert _outcome(incremental, message) == expected, (seed, step, message)
        assert _components_and_catalogs(incremental) == _components_and_catalogs(
            whole
        ), (seed, step)


V08_CATALOG = v0_8.BasicCatalog()


def _v08_component(rng: random.Random) -> dict[str, Any]:
    comp_id = rng.choice(IDS)
    kind = rng.choice(["Column", "Row", "Card", "Text", "Text"])
    if kind in ("Column", "Row"):
        props: dict[str, Any] = {
            "children": {"explicitList": rng.sample(IDS, rng.randint(0, 3))}
        }
    elif kind == "Card":
        props = {"child": rng.choice(IDS)}
    else:
        props = {"text": {"literalString": rng.choice(IDS)}}
    return {"id": comp_id, "component": {kind: props}}


@pytest.mark.parametrize("seed", range(20))
def test_v08_matches_whole_surface_check(seed: int) -> None:
    """The same holds for v0.8 surfaces, whose references some types guess."""
    config = CONFIGS["missing_root_allowed"]
    begin = {
        "beginRendering": {
            "surfaceId": "s1",
            "catalogId": V08_CATALOG.catalog_id,
            "root": "root",
        }
    }

    def processor() -> MessageProcessor:
        proc = MessageProcessor(
            [V08_CATALOG], options=MessageProcessorOptions(validation_config=config)
        )
        proc.process_messages([begin])
        return proc

    rng = random.Random(seed)
    incremental = processor()
    whole = processor()
    model = whole.model.get_surface("s1").components_model
    model.components_update_applied = lambda _: None  # type: ignore[method-assign]
    for step in range(30):
        components = {c["id"]: c for c in (_v08_component(rng) for _ in range(2))}
        message = {
            "surfaceUpdate": {
                "surfaceId": "s1",
                "components": list(components.values()),
            }
        }
        expected = _outcome(whole, message)
        assert _outcome(incremental, message) == expected, (seed, step, message)
        assert _components(incremental) == _components(whole), (seed, step)


# v0.8 catalogs declare no reference fields, so references are read by property
# name. `a` is a `Card` whose `child` names `h1`, so it refers to `h1` before
# and after the surface holds a component with that id.
V08_ROOT = {
    "id": "root",
    "component": {"Column": {"children": {"explicitList": ["a"]}}},
}
V08_A = {
    "id": "a",
    "component": {"Card": {"child": "h1"}},
}
# A plain string that names a component is not a reference: `usageHint` is an
# enum whose value `h1` is also the id of a component.
V08_A_HINT = {
    "id": "a",
    "component": {"Text": {"text": {"literalString": "A"}, "usageHint": "h1"}},
}
V08_H1_COLUMN = {
    "id": "h1",
    "component": {"Column": {"children": {"explicitList": ["a"]}}},
}
V08_H1_TEXT = {
    "id": "h1",
    "component": {"Text": {"text": {"literalString": "H"}}},
}


def _v08_processor(config: ValidationConfig) -> MessageProcessor:
    proc = MessageProcessor(
        [V08_CATALOG], options=MessageProcessorOptions(validation_config=config)
    )
    proc.process_messages([{
        "beginRendering": {
            "surfaceId": "s1",
            "catalogId": V08_CATALOG.catalog_id,
            "root": "root",
        }
    }])
    return proc


def _v08_message(components: list[dict[str, Any]]) -> dict[str, Any]:
    return {"surfaceUpdate": {"surfaceId": "s1", "components": components}}


def test_v08_reference_closes_cycle_under_strict_config() -> None:
    processor = _v08_processor(STRICT_VALIDATION)
    with pytest.raises(A2uiRecursionError):
        processor.process_messages([_v08_message([V08_ROOT, V08_A, V08_H1_COLUMN])])


@pytest.mark.parametrize("config_name", sorted(CONFIGS))
def test_v08_reference_closes_cycle_under_deferred_config(
    config_name: str,
) -> None:
    processor = _v08_processor(CONFIGS[config_name])
    processor.process_messages([_v08_message([V08_ROOT]), _v08_message([V08_A])])
    with pytest.raises(A2uiRecursionError):
        processor.process_messages([_v08_message([V08_H1_COLUMN])])
    assert "h1" not in processor.model.get_surface("s1").components_model


def test_v08_reference_makes_component_reachable_under_strict_config() -> None:
    processor = _v08_processor(STRICT_VALIDATION)
    processor.process_messages([_v08_message([V08_ROOT, V08_A, V08_H1_TEXT])])
    assert "h1" in processor.model.get_surface("s1").components_model


def test_v08_plain_string_naming_a_component_is_not_a_reference() -> None:
    processor = _v08_processor(STRICT_VALIDATION)
    with pytest.raises(A2uiError, match="h1"):
        processor.process_messages([_v08_message([V08_ROOT, V08_A_HINT, V08_H1_TEXT])])
    assert "h1" not in processor.model.get_surface("s1").components_model


def test_v08_plain_string_naming_an_ancestor_does_not_close_cycle() -> None:
    processor = _v08_processor(STRICT_VALIDATION)
    root = {
        "id": "root",
        "component": {"Column": {"children": {"explicitList": ["h1"]}}},
    }
    h1 = {
        "id": "h1",
        "component": {"Column": {"children": {"explicitList": ["a"]}}},
    }
    processor.process_messages([_v08_message([root, h1, V08_A_HINT])])
    assert "a" in processor.model.get_surface("s1").components_model


@pytest.mark.parametrize("config_name", sorted(CONFIGS))
@pytest.mark.parametrize("a", [V08_A, V08_A_HINT], ids=["card", "usage_hint"])
@pytest.mark.parametrize("h1", [V08_H1_COLUMN, V08_H1_TEXT], ids=["column", "text"])
@pytest.mark.parametrize("order", list(itertools.permutations(range(3))))
def test_v08_reference_matches_whole_surface_check(
    config_name: str,
    a: dict[str, Any],
    h1: dict[str, Any],
    order: tuple[int, ...],
) -> None:
    """The incremental check reads the v0.8 references a whole check reads.

    The components arrive one per message in every order, so a reference is
    read both before and after the component it names arrives.
    """
    config = CONFIGS[config_name]
    incremental = _v08_processor(config)
    whole = _v08_processor(config)
    model = whole.model.get_surface("s1").components_model
    model.components_update_applied = lambda _: None  # type: ignore[method-assign]
    components = [V08_ROOT, a, h1]
    for index in order:
        message = _v08_message([components[index]])
        expected = _outcome(whole, message)
        assert _outcome(incremental, message) == expected, (order, index)
        assert _components(incremental) == _components(whole), (order, index)


def test_component_graph_bound_admits_enforces_max_expanded_nodes() -> None:
    from a2ui.core.state.component_graph_bound import ComponentGraphBound
    from a2ui.core.state.component_model import ComponentModel

    leaf = ComponentModel("leaf", "Box", CATALOG, {"children": []})
    l1 = ComponentModel("L1", "Box", CATALOG, {"children": ["leaf", "leaf"]})
    bound = ComponentGraphBound.of({"leaf": leaf, "L1": l1})

    # Adding L2 -> [L1, L1] gives 1 + 2 * 3 = 7 expanded nodes (passes at limit 7).
    l2 = ComponentModel("L2", "Box", CATALOG, {"children": ["L1", "L1"]})
    assert (
        bound.admits(
            {"L2": l2},
            12,
            lambda cid: cid in {"leaf", "L1", "L2"},
            max_expanded_nodes=7,
        )
        is True
    )

    # Adding root -> [L2, L2] gives 1 + 2 * 7 = 15 expanded nodes (exceeds limit 10).
    root = ComponentModel("root", "Box", CATALOG, {"children": ["L2", "L2"]})
    assert (
        bound.admits(
            {"root": root},
            12,
            lambda cid: cid in {"leaf", "L1", "L2", "root"},
            max_expanded_nodes=10,
        )
        is False
    )

    # Invalid max_expanded_nodes values return False so caller falls back to full validation.
    for bad in (0, -1, True):
        fresh = ComponentGraphBound.of({"leaf": leaf})
        assert (
            fresh.admits(
                {"L1": l1},
                12,
                lambda cid: cid in {"leaf", "L1"},
                max_expanded_nodes=bad,  # type: ignore[arg-type]
            )
            is False
        )


def test_streamed_dag_bomb_rejected_under_deferred_config() -> None:
    config = ValidationConfig(
        allow_dangling_references=True,
        allow_missing_root=True,
        allow_orphan_components=True,
        max_depth=12,
        max_expanded_nodes=50,
    )
    processor = _processor(config)

    # Stream leaf and levels one batch at a time so ComponentGraphBound.admits runs each time.
    processor.process_messages([_message([{"id": "leaf", "component": "Box"}])])
    processor.process_messages([
        _message([{
            "id": "L1",
            "component": "Box",
            "children": ["leaf", "leaf", "leaf", "leaf"],
        }])
    ])
    processor.process_messages([
        _message(
            [{"id": "L2", "component": "Box", "children": ["L1", "L1", "L1", "L1"]}]
        )
    ])
    # L2 has 1 + 4 * 5 = 21 expanded nodes; L3 -> [L2 x 4] has 1 + 4 * 21 = 85 > 50.
    with pytest.raises(
        A2uiRecursionError, match="Expanded component tree limit exceeded"
    ):
        processor.process_messages([
            _message(
                [{"id": "L3", "component": "Box", "children": ["L2", "L2", "L2", "L2"]}]
            )
        ])
    assert "L3" not in processor.model.get_surface("s1").components_model


def test_component_graph_bound_incremental_top_down_growth_and_dangling() -> None:
    config = ValidationConfig(
        allow_dangling_references=True,
        allow_missing_root=True,
        allow_orphan_components=True,
        max_expanded_nodes=10,
    )

    # 1. Top-down: root -> [A, A, A], then A -> [l, l, l] expands to 1 + 3 * 4 = 13 > 10.
    top_down = _processor(config)
    top_down.process_messages(
        [_message([{"id": "root", "component": "Box", "children": ["A", "A", "A"]}])]
    )
    with pytest.raises(
        A2uiRecursionError, match="Expanded component tree limit exceeded"
    ):
        top_down.process_messages(
            [_message([{"id": "A", "component": "Box", "children": ["l", "l", "l"]}])]
        )
    assert "A" not in top_down.model.get_surface("s1").components_model

    # 2. In-place growth: A -> [], root -> [A, A], then A grows to 5 children (1 + 2 * 6 = 13 > 10).
    in_place = _processor(config)
    in_place.process_messages([_message([{"id": "A", "component": "Box"}])])
    in_place.process_messages(
        [_message([{"id": "root", "component": "Box", "children": ["A", "A"]}])]
    )
    with pytest.raises(
        A2uiRecursionError, match="Expanded component tree limit exceeded"
    ):
        in_place.process_messages([
            _message([{
                "id": "A",
                "component": "Box",
                "children": ["l1", "l2", "l3", "l4", "l5"],
            }])
        ])
    assert in_place.model.get_surface("s1").components_model.get("A").properties == {}

    # 3. Dangling references each count as 1: root + 10 dangling ids = 11 > 10.
    dangling = _processor(config)
    dangling.process_messages([_message([{"id": "seed", "component": "Box"}])])
    with pytest.raises(
        A2uiRecursionError, match="Expanded component tree limit exceeded"
    ):
        dangling.process_messages([
            _message([{
                "id": "root",
                "component": "Box",
                "children": [f"missing_{i}" for i in range(10)],
            }])
        ])
    assert "root" not in dangling.model.get_surface("s1").components_model


@pytest.mark.parametrize("seed", range(40))
def test_matches_whole_surface_check_with_multi_refs_and_expanded_limit(
    seed: int,
) -> None:
    """Fuzzes incremental vs whole-surface checks with repeated child refs and a small node cap."""
    config = ValidationConfig(
        allow_dangling_references=True,
        allow_missing_root=True,
        allow_orphan_components=True,
        max_expanded_nodes=12,
    )
    rng = random.Random(seed)
    incremental = _processor(config)
    whole = _whole_surface_processor(config)
    for step in range(30):
        components: dict[str, dict[str, Any]] = {}
        for _ in range(rng.randint(1, 3)):
            comp_id = rng.choice(IDS)
            comp_type = rng.choice(["Box", "Card", "Item"])
            comp: dict[str, Any] = {"id": comp_id, "component": comp_type}
            if comp_type == "Box":
                comp["children"] = rng.choices(IDS, k=rng.randint(0, 3))
            elif comp_type == "Card":
                comp["child"] = rng.choice(IDS)
            components[comp_id] = comp
        message = _message(list(components.values()))
        expected = _outcome(whole, message)
        assert _outcome(incremental, message) == expected, (seed, step, message)
        assert _components(incremental) == _components(whole), (seed, step)

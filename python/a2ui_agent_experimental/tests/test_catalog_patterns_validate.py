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

"""Unit tests for Track 2B (`synthetic_bindings.py` and `validate_patterns.py`)."""

from __future__ import annotations

import copy
import json
from pathlib import Path
import pytest

from a2ui.experimental.decision import ActionSpec, CatalogDecisionGraph
from a2ui.experimental.decision.synthesizer import (
    ArchetypeGrammar,
    PatternLibrary,
    resolve_fallback_pattern,
)

from catalog_patterns_fixtures import (
    BROKEN_PATTERNS,
    BROKEN_TEMPLATES,
    DESIGN_SYSTEM_PATTERNS,
    DESIGN_SYSTEM_SAMPLE_PAYLOADS,
    FIXED_FORMS_SAMPLE_PAYLOADS,
    FIXED_FORMS_TEMPLATES,
    HYBRID_CATALOG_ID,
    REPO_ROOT,
    build_design_system_catalog,
    design_system_catalog_dict,
    ensure_scripts_on_path,
    fixed_forms_catalog_dict,
    hybrid_catalog_dict,
    write_json,
)

ensure_scripts_on_path()

import _common  # noqa: E402
import synthetic_bindings  # noqa: E402
import validate_patterns  # noqa: E402


def test_basic_catalog_oracle_and_payload_eligibility(tmp_path: Path) -> None:
    """Verifies that the basic v1 catalog `patterns.json` validates cleanly and resolves all 14 archetypes."""
    basic_cat = REPO_ROOT / "catalogs" / "basic" / "v1" / "catalog.json"
    basic_pat = REPO_ROOT / "catalogs" / "basic" / "v1" / "patterns.json"
    payload_file = write_json(
        tmp_path,
        "sample_payloads.json",
        DESIGN_SYSTEM_SAMPLE_PAYLOADS,
    )

    loaded = _common.load_catalog(basic_cat)
    report = validate_patterns.validate_catalog_artifacts(
        loaded,
        payload_path=payload_file,
        patterns_path=basic_pat,
    )

    assert report.ok is True
    assert report.failures == ()
    assert report.expansions_run > 17
    assert len(report.archetypes) == 14
    assert all(a.eligible for a in report.archetypes)

    arch_by_id = {a.archetype_id: a for a in report.archetypes}
    assert arch_by_id["timeline"].degraded_required == ("timeline",)
    assert arch_by_id["location"].degraded_required == ("map",)

    block_by_id = {b.block_id: b for b in report.blocks}
    assert block_by_id["chart"].resolution == "fallback"
    assert block_by_id["chart"].via == "headline"
    assert block_by_id["timeline"].resolution == "fallback"
    assert block_by_id["timeline"].via == "steps"
    assert block_by_id["map"].resolution == "fallback"
    assert block_by_id["map"].via == "facts"
    assert block_by_id["comparison"].resolution == "direct"

    assert "feed" in report.payload_eligible
    assert "timeline" not in report.payload_eligible
    assert "location" not in report.payload_eligible


def test_basic_patterns_asset_parity() -> None:
    """Verifies that `catalogs/basic/v1/patterns.json` matches the loaded basic v1.0 library."""
    from a2ui.core.basic_catalog import BasicCatalog
    from a2ui.experimental.decision.synthesizer import (
        MergedPatternLibrary,
        PatternLibrary,
    )

    src_pat = REPO_ROOT / "catalogs" / "basic" / "v1" / "patterns.json"
    from_file = PatternLibrary.from_file(src_pat)
    merged = MergedPatternLibrary.for_catalogs([BasicCatalog("v1.0")])
    assert merged.patterns == from_file.patterns
    assert merged.catalog_ids == (from_file.catalog_id,)


def test_composable_design_system_validation_and_broken_patterns(
    tmp_path: Path,
) -> None:
    """Verifies composable pattern validation and failure diagnostics on broken pattern fixtures."""
    cat_path = write_json(tmp_path, "catalog.json", design_system_catalog_dict("1.0"))
    pat_path = write_json(tmp_path, "patterns.json", DESIGN_SYSTEM_PATTERNS)
    pay_path = write_json(
        tmp_path, "sample_payloads.json", DESIGN_SYSTEM_SAMPLE_PAYLOADS
    )

    loaded = _common.load_catalog(cat_path)
    report = validate_patterns.validate_catalog_artifacts(loaded, payload_path=pay_path)
    assert report.ok is True
    assert report.patterns_path == pat_path.resolve()
    assert "feed" in report.payload_eligible

    grammar = ArchetypeGrammar.default()
    lib = PatternLibrary.from_json(DESIGN_SYSTEM_PATTERNS)
    cmp_resolved = resolve_fallback_pattern(grammar.blocks["comparison"], lib)
    arch_by_id = {a.archetype_id: a for a in report.archetypes}
    assert arch_by_id["compare"].eligible is (cmp_resolved is not None)

    broken_path = write_json(tmp_path, "broken_patterns.json", BROKEN_PATTERNS)
    broken_report = validate_patterns.validate_catalog_artifacts(
        loaded,
        payload_path=pay_path,
        patterns_path=broken_path,
    )
    assert broken_report.ok is False
    stages_by_pattern = {f.pattern: f.stage for f in broken_report.failures}
    assert stages_by_pattern["headline"] == "schema"
    assert stages_by_pattern["actions"] == "expand"


def test_fixed_forms_templates_validation_and_broken_templates(
    tmp_path: Path,
) -> None:
    """Verifies fixed-surface template validation and failure diagnostics on broken templates."""
    forms_dir = tmp_path / "forms"
    cat_path = write_json(forms_dir, "catalog.json", fixed_forms_catalog_dict("1.0"))
    tpl_path = write_json(forms_dir, "templates.json", FIXED_FORMS_TEMPLATES)
    pay_path = write_json(
        forms_dir, "sample_payloads.json", FIXED_FORMS_SAMPLE_PAYLOADS
    )

    loaded = _common.load_catalog(cat_path)
    report = validate_patterns.validate_catalog_artifacts(loaded, payload_path=pay_path)
    assert report.ok is True
    assert report.templates_path == tpl_path.resolve()
    assert report.templates_validated == 3
    assert report.template_failures == ()

    broken_tpl_path = write_json(forms_dir, "broken_templates.json", BROKEN_TEMPLATES)
    broken_report = validate_patterns.validate_catalog_artifacts(
        loaded,
        payload_path=pay_path,
        templates_path=broken_tpl_path,
    )
    assert broken_report.ok is False
    tpl_stages = {tf.template_id: tf.stage for tf in broken_report.template_failures}
    assert tpl_stages["order_entry_ticket"] == "schema"
    assert tpl_stages["tax_withholding_form"] == "payload"


def test_hybrid_catalog_auto_discovers_both_sidecars(tmp_path: Path) -> None:
    """Verifies that a hybrid catalog auto-discovers and validates both `patterns.json` and `templates.json`."""
    hybrid_dir = tmp_path / "hybrid"
    cat_path = write_json(hybrid_dir, "catalog.json", hybrid_catalog_dict("1.0"))
    hybrid_patterns = copy.deepcopy(DESIGN_SYSTEM_PATTERNS)
    hybrid_patterns["catalogId"] = HYBRID_CATALOG_ID
    write_json(hybrid_dir, "patterns.json", hybrid_patterns)

    hybrid_templates = {
        "version": "1.0",
        "catalogId": HYBRID_CATALOG_ID,
        "protocolVersion": "1.0",
        "templates": {
            "order_entry_ticket": copy.deepcopy(
                FIXED_FORMS_TEMPLATES["templates"]["order_entry_ticket"]
            )
        },
    }
    write_json(hybrid_dir, "templates.json", hybrid_templates)

    hybrid_payloads = {
        "samples": {
            **DESIGN_SYSTEM_SAMPLE_PAYLOADS["samples"],
            "order_ticket": FIXED_FORMS_SAMPLE_PAYLOADS["samples"]["order_ticket"],
        }
    }
    pay_path = write_json(hybrid_dir, "sample_payloads.json", hybrid_payloads)

    loaded = _common.load_catalog(cat_path)
    report = validate_patterns.validate_catalog_artifacts(loaded, payload_path=pay_path)
    assert report.ok is True
    assert report.patterns_path == (hybrid_dir / "patterns.json").resolve()
    assert report.templates_path == (hybrid_dir / "templates.json").resolve()
    assert report.templates_validated == 1
    assert "feed" in report.payload_eligible


def test_catalog_id_mismatch_and_synthetic_helpers(tmp_path: Path) -> None:
    """Verifies `catalogId` and `grammarVersion` mismatch errors and synthetic binding helpers."""
    cat_path = write_json(tmp_path, "catalog.json", fixed_forms_catalog_dict("1.0"))
    pat_path = write_json(tmp_path, "patterns.json", DESIGN_SYSTEM_PATTERNS)
    pay_path = write_json(
        tmp_path, "sample_payloads.json", DESIGN_SYSTEM_SAMPLE_PAYLOADS
    )
    loaded = _common.load_catalog(cat_path)
    with pytest.raises(_common.ToolError, match="catalogId"):
        validate_patterns.validate_catalog_artifacts(
            loaded, payload_path=pay_path, patterns_path=pat_path
        )

    bad_grammar_patterns = copy.deepcopy(DESIGN_SYSTEM_PATTERNS)
    bad_grammar_patterns["grammarVersion"] = "99"
    bad_grammar_path = write_json(
        tmp_path, "bad_grammar_patterns.json", bad_grammar_patterns
    )
    design_cat_path = write_json(
        tmp_path, "design_catalog.json", design_system_catalog_dict("1.0")
    )
    design_loaded = _common.load_catalog(design_cat_path)
    with pytest.raises(_common.ToolError, match="grammarVersion"):
        validate_patterns.validate_catalog_artifacts(
            design_loaded,
            payload_path=pay_path,
            patterns_path=bad_grammar_path,
        )

    grammar = ArchetypeGrammar.default()
    action_specs = synthetic_bindings.synthetic_actions(grammar.blocks["actions"])
    assert len(action_specs) == 2
    assert all(isinstance(spec, ActionSpec) for spec in action_specs)
    assert action_specs[0].id == "confirm"

    item_action_specs = synthetic_bindings.synthetic_actions(
        grammar.blocks["collection"]
    )
    assert len(item_action_specs) == 1
    assert item_action_specs[0].scope == "/items"
    assert item_action_specs[0].key == "id"

    coll_bindings = synthetic_bindings.synthetic_block_bindings(
        grammar.blocks["collection"]
    )
    assert "headline" in coll_bindings.slots["items"].fields
    assert isinstance(coll_bindings.slots["items"].fields["action"].literal, ActionSpec)

    head_bindings = synthetic_bindings.synthetic_block_bindings(
        grammar.blocks["headline"]
    )
    assert len(head_bindings.slots["items"].items) == 4

    # Ensure non-SemanticType entries in `from` ('mutable', 'action', 'key', 'any') do not raise
    synthetic_bindings.synthetic_block_bindings(grammar.blocks["form"])
    synthetic_bindings.synthetic_block_bindings(grammar.blocks["actions"])

    basic_lib = PatternLibrary.from_file(
        REPO_ROOT / "catalogs" / "basic" / "v1" / "patterns.json"
    )
    combos, truncated = synthetic_bindings.knob_combinations(
        basic_lib.get("collection"),  # type: ignore[arg-type]
        limit=5,
    )
    assert combos[0] == {}
    assert len(combos) == 5
    assert truncated is True

    g_v10 = CatalogDecisionGraph([build_design_system_catalog("1.0")])
    g_v09 = CatalogDecisionGraph([build_design_system_catalog("0.9")])
    assert validate_patterns.surface_messages(g_v10, [], {})[0]["version"] == "1.0"
    assert validate_patterns.surface_messages(g_v09, [], {})[0]["version"] == "v0.9"

    form_bindings = synthetic_bindings.synthetic_block_bindings(grammar.blocks["form"])
    form_inst = synthetic_bindings.synthetic_instances(
        grammar.blocks["form"], form_bindings
    )
    assert len({v["control"] for k, v in form_inst.items() if k.isdigit()}) == 9

    groups_bindings = synthetic_bindings.synthetic_block_bindings(
        grammar.blocks["groups"]
    )
    groups_inst = synthetic_bindings.synthetic_instances(
        grammar.blocks["groups"], groups_bindings
    )
    assert len({v["row_kind"] for k, v in groups_inst.items() if k.isdigit()}) == 4

    assert validate_patterns._CRITERIA_PATTERN_RE.findall(
        "must match pattern:collection:grid2D"
    ) == [("collection", "grid2D")]


def test_textfield_missing_value_produces_actionable_failure(
    tmp_path: Path,
) -> None:
    """Verifies that missing a required component property produces an actionable guide-linked failure."""
    basic_cat = REPO_ROOT / "catalogs" / "basic" / "v1" / "catalog.json"
    basic_pat_path = REPO_ROOT / "catalogs" / "basic" / "v1" / "patterns.json"
    basic_patterns = json.loads(basic_pat_path.read_text(encoding="utf-8"))

    compose_comps = basic_patterns["patterns"]["compose"]["components"]
    for comp in compose_comps:
        if comp.get("id") == "compose_field":
            del comp["value"]

    broken_pat_file = write_json(tmp_path, "patterns.json", basic_patterns)
    payload_file = write_json(
        tmp_path, "sample_payloads.json", DESIGN_SYSTEM_SAMPLE_PAYLOADS
    )

    loaded = _common.load_catalog(basic_cat)
    report = validate_patterns.validate_catalog_artifacts(
        loaded,
        payload_path=payload_file,
        patterns_path=broken_pat_file,
    )
    assert report.ok is False
    compose_failures = [f for f in report.failures if f.pattern == "compose"]
    assert compose_failures
    msg = compose_failures[0].message
    assert "patterns.json" in msg
    assert "pattern 'compose'" in msg
    assert "compose_field" in msg
    assert "TextField" in msg
    assert "property 'value'" in msg
    assert "'value' is a required property" in msg
    assert "patterns_authoring_guide.md#component-schema-and-required-properties" in msg


def test_event_and_action_context_directive_validation(tmp_path: Path) -> None:
    """Verifies that invalid `$event` targets and legacy `$item` action context syntax fail lint."""
    cat_path = write_json(tmp_path, "catalog.json", design_system_catalog_dict("1.0"))
    pay_path = write_json(
        tmp_path, "sample_payloads.json", DESIGN_SYSTEM_SAMPLE_PAYLOADS
    )
    bad_patterns = copy.deepcopy(DESIGN_SYSTEM_PATTERNS)
    bad_patterns["patterns"]["actions"]["components"][1]["onPress"] = {
        "$event": "label",
    }
    bad_pat_path = write_json(tmp_path, "patterns.json", bad_patterns)

    loaded = _common.load_catalog(cat_path)
    report = validate_patterns.validate_catalog_artifacts(
        loaded, payload_path=pay_path, patterns_path=bad_pat_path
    )
    assert report.ok is False
    action_lint = [
        f for f in report.failures if f.pattern == "actions" and f.stage == "lint"
    ]
    assert action_lint
    msg = action_lint[0].message
    assert "patterns.json" in msg
    assert "pattern 'actions'" in msg
    assert "action_trigger" in msg
    assert "property 'onPress'" in msg
    assert "$event must bind an action slot" in msg
    assert "patterns_authoring_guide.md#action-events-and-action-context" in msg

    legacy_item_patterns = copy.deepcopy(DESIGN_SYSTEM_PATTERNS)
    legacy_item_patterns["patterns"]["actions"]["components"][1]["onPress"] = {
        "$event": "action",
        "context": {"id": "$item"},
    }
    legacy_item_path = write_json(
        tmp_path, "legacy_item_patterns.json", legacy_item_patterns
    )
    legacy_report = validate_patterns.validate_catalog_artifacts(
        loaded, payload_path=pay_path, patterns_path=legacy_item_path
    )
    assert legacy_report.ok is False
    ctx_lint = [
        f
        for f in legacy_report.failures
        if f.pattern == "actions" and f.stage == "lint"
    ]
    assert ctx_lint
    ctx_msg = ctx_lint[0].message
    assert "legacy_item_patterns.json" in ctx_msg
    assert "pattern 'actions'" in ctx_msg
    assert "action_trigger" in ctx_msg
    assert "property 'onPress.context'" in ctx_msg
    assert "$actionContext" in ctx_msg
    assert "patterns_authoring_guide.md#action-events-and-action-context" in ctx_msg


def test_markdown_report_renders_unknown_patterns_and_warnings(tmp_path: Path) -> None:
    """Verifies that `report_to_markdown` renders both `unknown_patterns` and `warnings`."""
    cat_path = write_json(tmp_path, "catalog.json", design_system_catalog_dict("1.0"))
    pay_path = write_json(
        tmp_path, "sample_payloads.json", DESIGN_SYSTEM_SAMPLE_PAYLOADS
    )
    with_warnings = copy.deepcopy(DESIGN_SYSTEM_PATTERNS)
    with_warnings["patterns"]["extra_unused_pattern"] = copy.deepcopy(
        DESIGN_SYSTEM_PATTERNS["patterns"]["prose"]
    )
    # Add a second variant with an unreachable `when` condition to trigger a warning.
    unreachable_variant = copy.deepcopy(
        with_warnings["patterns"]["collection"]["variants"][0]
    )
    unreachable_variant["when"] = {"layout": "grid"}
    with_warnings["patterns"]["collection"]["variants"].append(unreachable_variant)
    pat_path = write_json(tmp_path, "patterns.json", with_warnings)

    loaded = _common.load_catalog(cat_path)
    report = validate_patterns.validate_catalog_artifacts(
        loaded, payload_path=pay_path, patterns_path=pat_path
    )
    assert report.unknown_patterns == ("extra_unused_pattern",)
    assert any("never selected" in w for w in report.warnings)

    md_text = validate_patterns.report_to_markdown(report)
    assert "## Unknown Patterns: `extra_unused_pattern`" in md_text
    assert "## Warnings" in md_text
    assert "never selected" in md_text


def test_required_slots_only_dry_run_catches_unbound_optional_schema_error(
    tmp_path: Path,
) -> None:
    """Verifies that required-slots-only dry runs catch missing `$default`/`$if` on optional slots."""
    basic_cat = REPO_ROOT / "catalogs" / "basic" / "v1" / "catalog.json"
    basic_pat_path = REPO_ROOT / "catalogs" / "basic" / "v1" / "patterns.json"
    broken = json.loads(basic_pat_path.read_text(encoding="utf-8"))

    # Remove `$default` from `compose_field.value` so unbound optional `draft` fails schema.
    for comp in broken["patterns"]["compose"]["components"]:
        if comp.get("id") == "compose_field":
            comp["value"] = {"$slot": "draft"}

    pat_path = write_json(tmp_path, "patterns.json", broken)
    pay_path = write_json(
        tmp_path, "sample_payloads.json", DESIGN_SYSTEM_SAMPLE_PAYLOADS
    )
    loaded = _common.load_catalog(basic_cat)
    report = validate_patterns.validate_catalog_artifacts(
        loaded, payload_path=pay_path, patterns_path=pat_path
    )
    assert report.ok is False
    assert any(f.pattern == "compose" and f.stage == "schema" for f in report.failures)


def test_malformed_sidecar_returns_schema_ok_false_and_custom_child_slots_lint(
    tmp_path: Path,
) -> None:
    """Verifies malformed JSON sets `schema_ok=False` and custom child slots are linted."""
    cat_path = write_json(tmp_path, "catalog.json", design_system_catalog_dict("1.0"))
    pay_path = write_json(
        tmp_path, "sample_payloads.json", DESIGN_SYSTEM_SAMPLE_PAYLOADS
    )
    bad_json_path = tmp_path / "patterns.json"
    bad_json_path.write_text("{not valid json", encoding="utf-8")

    loaded = _common.load_catalog(cat_path)
    report = validate_patterns.validate_catalog_artifacts(
        loaded, payload_path=pay_path, patterns_path=bad_json_path
    )
    assert report.ok is False
    assert report.schema_ok is False
    assert report.schema_error is not None

    # Custom container slot (`items` / `body`) derived from CatalogDecisionGraph catches empty containers.
    custom_cat = {
        "$schema": "https://json-schema.org/draft/2020-12/schema",
        "catalogId": "https://example.com/catalogs/custom-slots/v1/catalog.json",
        "protocolVersion": "1.0",
        "components": {
            "SlotBox": {
                "type": "object",
                "properties": {
                    "component": {"const": "SlotBox"},
                    "entries": {"$ref": "common_types.json#/$defs/ChildList"},
                },
                "required": ["component", "entries"],
            },
        },
        "functions": {},
    }
    custom_cat_path = write_json(tmp_path / "custom", "catalog.json", custom_cat)
    custom_loaded = _common.load_catalog(custom_cat_path)
    lint_failures = validate_patterns._check_expanded_surface(
        "facts",
        "facts",
        {},
        [{"id": "facts_root", "component": "SlotBox", "entries": []}],
        {},
        custom_loaded.graph,
    )
    assert any(
        f.stage == "lint" and "empty_container" in f.message for f in lint_failures
    )


def test_required_only_dry_run_honors_grammar_requires_and_keeps_nested_repeats(
    tmp_path: Path,
) -> None:
    """Verifies required-only dry runs filter grammar requires preconditions and retain repeat sub-slots."""
    basic_cat = REPO_ROOT / "catalogs" / "basic" / "v1" / "catalog.json"
    basic_pat_path = REPO_ROOT / "catalogs" / "basic" / "v1" / "patterns.json"
    strict_patterns = json.loads(basic_pat_path.read_text(encoding="utf-8"))

    # Strip defensive $defaults from `choice`, `multiChoice`, and `range` fieldVariants:
    # grammar `requires` guarantees `options` / `min`+`max` whenever those controls are picked.
    fv = strict_patterns["patterns"]["form"]["fieldVariants"]
    fv["choice"]["options"] = {"$slot": "options"}
    fv["multiChoice"]["options"] = {"$slot": "options"}
    fv["range"]["max"] = {"$slot": "max"}

    pat_path = write_json(tmp_path, "patterns.json", strict_patterns)
    pay_path = write_json(
        tmp_path, "sample_payloads.json", DESIGN_SYSTEM_SAMPLE_PAYLOADS
    )
    loaded = _common.load_catalog(basic_cat)
    report = validate_patterns.validate_catalog_artifacts(
        loaded, payload_path=pay_path, patterns_path=pat_path
    )
    assert report.ok is True, report.failures

    # Nested optional repeat sub-slots (e.g. comparison.options.fields.attributes) are retained.
    comp_block = loaded.grammar.blocks["comparison"]
    comp_full = synthetic_bindings.synthetic_block_bindings(comp_block)
    comp_req = validate_patterns._required_only_bindings(comp_block, comp_full)
    assert all("attributes" in item for item in comp_req.slots["options"].items)


def test_sidecar_loader_propagates_oserror_and_handles_directory_paths(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Verifies OSError raises ToolError while malformed files in directories set schema_ok=False."""
    cat_path = write_json(tmp_path, "catalog.json", design_system_catalog_dict("1.0"))
    pay_path = write_json(
        tmp_path, "sample_payloads.json", DESIGN_SYSTEM_SAMPLE_PAYLOADS
    )
    dir_with_bad = tmp_path / "sidecar_dir"
    dir_with_bad.mkdir()
    bad_pat = dir_with_bad / "patterns.json"
    bad_pat.write_text("{invalid json", encoding="utf-8")

    loaded = _common.load_catalog(cat_path)
    report = validate_patterns.validate_catalog_artifacts(
        loaded, payload_path=pay_path, patterns_path=dir_with_bad
    )
    assert report.schema_ok is False
    assert report.schema_error is not None

    def raise_perm(_path: object, **_kwargs: object) -> object:
        raise _common.ToolError("unreadable") from PermissionError("denied")

    monkeypatch.setattr(validate_patterns, "load_pattern_library", raise_perm)
    with pytest.raises(_common.ToolError, match="unreadable"):
        validate_patterns.validate_catalog_artifacts(
            loaded, payload_path=pay_path, patterns_path=bad_pat
        )

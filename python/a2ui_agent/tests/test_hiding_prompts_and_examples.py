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

"""Tests for exclusive macro hiding mode, prompt compaction (#4414), and multi-catalog example filtering (#2895)."""

from __future__ import annotations

from collections.abc import Sequence
import re
from typing import Literal

import pytest

from a2ui.builder import v0_9 as builder_v0_9
from a2ui.builder import v1_0 as builder_v1_0
from a2ui.catalog_transformers import (
    ComponentPruningTransformer,
    FunctionPruningTransformer,
)
from a2ui.core import (
    A2uiCatalogError,
    A2uiValidationError,
    Catalog,
    MessageProcessor,
    MessageProcessorOptions,
    STRICT_VALIDATION,
)
from a2ui.core.basic_catalog import BasicCatalog
from a2ui.core.schema import (
    A2uiRendererCapabilities,
    ProtocolVersion,
    v0_8 as schema_v0_8,
    v1_0 as schema_v1_0,
)
from a2ui.inference_formats import (
    AtomFormat,
    DirectJsonFormat,
    ElementalFormat,
    ExpressFormat,
    ExpressFormatFactory,
    to_message_dicts,
    to_message_models,
)
from a2ui.parser import A2uiPart
from a2ui.processor import A2uiGenerator, A2uiRequestProcessor, CatalogConfig
from a2ui.skill import SkillGenerator
from a2ui.transformers.macros import MacroExpander, macro


_MUSIC_CATALOG_ID = "https://example.com/catalogs/music/v1/catalog.json"


def _make_music_catalog() -> Catalog:
    return Catalog.from_json(
        {
            "catalogId": _MUSIC_CATALOG_ID,
            "protocolVersion": "1.0",
            "components": {
                "VinylCover": {
                    "type": "object",
                    "properties": {
                        "component": {"const": "VinylCover"},
                        "album": {"type": "string"},
                    },
                    "required": ["component", "album"],
                    "additionalProperties": False,
                },
            },
            "functions": {},
        },
        protocol_version=ProtocolVersion.V1_0,
    )


def _v10_caps(*catalog_ids: str) -> A2uiRendererCapabilities:
    return schema_v1_0.A2uiRendererCapabilities(
        v1_0=schema_v1_0.V10Capabilities(supported_catalog_ids=list(catalog_ids))
    )


def _rule_numbers(prompt: str) -> list[int]:
    return [int(m) for m in re.findall(r"(?m)^(\d+)\. ", prompt)]


# --- 1. Exclusive hiding mode via catalog-scoped pruning transformers ---


@pytest.mark.asyncio
async def test_pipeline_pruning_drops_empty_base_catalog_and_stamps():
    """Composing ComponentPruningTransformer([]) + FunctionPruningTransformer([]) before MacroExpander hides the base catalog while still stamping BasicCatalog primitives and functions."""
    basic = BasicCatalog(ProtocolVersion.V1_0)

    @macro
    def FlightsTable(origin: str, dest: str, max_rows: int = 10) -> builder_v1_0.Card:
        return builder_v1_0.Card(
            child=builder_v1_0.Text(
                text=builder_v1_0.FormatString(
                    value=f"{origin} -> {dest} (max {max_rows})"
                )
            )
        )

    expander = MacroExpander([FlightsTable])
    generator = A2uiGenerator(
        catalogs=[CatalogConfig(basic)],
        transformers=[
            ComponentPruningTransformer([]),
            FunctionPruningTransformer([]),
            expander,
        ],
    )
    proc = generator.create_processor(_v10_caps(basic.catalog_id))

    # Only the standalone macro catalog remains in inference_catalogs
    assert [c.catalog_id for c in proc.active_catalogs] == [basic.catalog_id]
    assert [c.catalog_id for c in proc.inference_catalogs] == [
        expander.macro_catalog_id
    ]
    assert set(proc.inference_catalogs[0].components) == {"FlightsTable"}
    assert set(proc.inference_catalogs[0].functions) == set()

    # Single catalog -> no Multiple Catalogs section in Express prompt
    snippet = proc.prompt_snippet
    assert "## Multiple Catalogs" not in snippet
    assert "FlightsTable(" in snippet

    # Lowering still stamps BasicCatalog onto Card, Text, AND nested formatString
    parts = await proc.process_response(
        '<a2ui>\nsurface("flights")\nroot = FlightsTable("SFO", "NRT", 5)\n</a2ui>'
    )
    a2ui_parts = [p for p in parts if isinstance(p, A2uiPart)]
    assert len(a2ui_parts) == 1
    wire = to_message_dicts(a2ui_parts[0].a2ui)
    mp = MessageProcessor(
        [basic],
        options=MessageProcessorOptions(validation_config=STRICT_VALIDATION),
    )
    mp.process_messages(wire)
    surface = mp.model.get_surface("flights")
    assert surface is not None
    assert "root" in surface.components_model


def test_selective_catalog_scoped_pruning_multi_expander_and_v09():
    """Catalog-scoped pruning works per catalog, composes with multiple expanders, and supports v0.9."""
    basic_v10 = BasicCatalog(ProtocolVersion.V1_0)
    music_v10 = _make_music_catalog()

    @macro
    def LoginBox(title: str) -> builder_v1_0.Card:
        return builder_v1_0.Card(child=builder_v1_0.Text(text=title))

    @macro
    def PriceTag(amount: str) -> builder_v1_0.Text:
        return builder_v1_0.Text(text=amount)

    # Keep only selected basic functions while hiding basic components
    proc_v10 = A2uiRequestProcessor(
        catalogs=[basic_v10],
        transformers=[
            ComponentPruningTransformer([], catalog_id=basic_v10.catalog_id),
            FunctionPruningTransformer(
                ["required", "email"], catalog_id=basic_v10.catalog_id
            ),
            MacroExpander([LoginBox]),
        ],
    )
    assert len(proc_v10.inference_catalogs) == 2
    assert set(proc_v10.inference_catalogs[0].components) == set()
    assert set(proc_v10.inference_catalogs[0].functions) == {"required", "email"}
    assert set(proc_v10.inference_catalogs[1].components) == {"LoginBox"}

    # Catalog-scoped pruning hides BasicCatalog while leaving MusicCatalog untouched
    proc_scoped = A2uiRequestProcessor(
        catalogs=[basic_v10, music_v10],
        transformers=[
            ComponentPruningTransformer([], catalog_id=basic_v10.catalog_id),
            FunctionPruningTransformer([], catalog_id=basic_v10.catalog_id),
            MacroExpander([LoginBox]),
        ],
    )
    assert [c.catalog_id for c in proc_scoped.inference_catalogs] == [
        _MUSIC_CATALOG_ID,
        "macros",
    ]
    assert set(proc_scoped.inference_catalogs[0].components) == {"VinylCover"}

    # Composing multiple MacroExpanders after pruning retains both macro sidecars
    exp_a = MacroExpander([LoginBox], catalog_id="urn:macros:auth")
    exp_b = MacroExpander([PriceTag], catalog_id="urn:macros:pricing")
    proc_multi_exp = A2uiRequestProcessor(
        catalogs=[basic_v10],
        transformers=[
            ComponentPruningTransformer([]),
            FunctionPruningTransformer([]),
            exp_a,
            exp_b,
        ],
    )
    assert [c.catalog_id for c in proc_multi_exp.inference_catalogs] == [
        "urn:macros:auth",
        "urn:macros:pricing",
    ]

    # v0.9 single-catalog augmentation works with pruning placed before MacroExpander
    basic_v09 = BasicCatalog(ProtocolVersion.V0_9_1)

    @macro
    def V09Card(title: str) -> builder_v0_9.Card:
        return builder_v0_9.Card(child=builder_v0_9.Text(text=title))

    proc_v09 = A2uiRequestProcessor(
        catalogs=[basic_v09],
        transformers=[
            ComponentPruningTransformer([]),
            FunctionPruningTransformer([]),
            MacroExpander([V09Card]),
        ],
    )
    assert len(proc_v09.inference_catalogs) == 1
    assert set(proc_v09.inference_catalogs[0].components) == {"V09Card"}
    assert set(proc_v09.inference_catalogs[0].functions) == set()

    # Selective function pruning in v0.9 retains only requested functions
    proc_v09_sel = A2uiRequestProcessor(
        catalogs=[basic_v09],
        transformers=[
            ComponentPruningTransformer([]),
            FunctionPruningTransformer(["required"]),
            MacroExpander([V09Card]),
        ],
    )
    assert set(proc_v09_sel.inference_catalogs[0].components) == {"V09Card"}
    assert set(proc_v09_sel.inference_catalogs[0].functions) == {"required"}

    # Legacy passthrough_* kwargs are removed from MacroExpander
    with pytest.raises(TypeError):
        MacroExpander([LoginBox], passthrough_components=[])  # type: ignore[call-arg]
    with pytest.raises(TypeError):
        MacroExpander([LoginBox], passthrough_functions=[])  # type: ignore[call-arg]


# --- 2. Prompt compaction (#4414) and 0-component / 0-function catalogs ---


def test_express_prompt_rules_adapt_to_active_catalog_features():
    """Express omits grammar rules and headings that active catalogs cannot use (#4414)."""
    basic = BasicCatalog(ProtocolVersion.V1_0)

    @macro
    def StaticFlights(origin: str, dest: str) -> builder_v1_0.Card:
        return builder_v1_0.Card(child=builder_v1_0.Text(text=f"{origin}->{dest}"))

    proc_static = A2uiRequestProcessor(
        catalogs=[basic],
        format_factory=ExpressFormatFactory(allowed_messages=["createSurface"]),
        transformers=[
            ComponentPruningTransformer([]),
            FunctionPruningTransformer([]),
            MacroExpander([StaticFlights]),
        ],
    )
    prompt = proc_static.prompt_snippet
    assert "StaticFlights(" in prompt
    assert "## Positional Function Signatures" not in prompt
    assert "## System Functions" not in prompt
    assert "@index" not in prompt
    assert "Data bindings:" not in prompt
    assert "Logic and validation:" not in prompt
    assert "Action events:" not in prompt
    assert "Nested functions:" not in prompt
    assert "Dynamic list templates:" not in prompt
    assert "Required actions:" not in prompt
    assert "Data model population:" not in prompt
    assert "deleteSurface(" not in prompt
    nums = _rule_numbers(prompt)
    assert nums == list(range(1, len(nums) + 1))

    # Full basic catalog prompt is significantly larger than the compacted static macro prompt
    full_prompt = ExpressFormat([basic]).prompt_generator.generate()
    assert len(prompt) < len(full_prompt) // 3

    # Adding a DynamicString macro re-enables ONLY data bindings (not checks/actions/templates/functions)
    @macro
    def BoundBanner(title: builder_v1_0.DynamicString) -> builder_v1_0.Text:
        return builder_v1_0.Text(text=title)

    proc_bound = A2uiRequestProcessor(
        catalogs=[basic],
        transformers=[
            ComponentPruningTransformer([]),
            FunctionPruningTransformer([]),
            MacroExpander([BoundBanner]),
        ],
    )
    bound_rules = proc_bound.format.prompt_generator.generate_base_rules()
    assert "Data bindings:" in bound_rules
    assert "Logic and validation:" not in bound_rules
    assert "Action events:" not in bound_rules
    assert "Dynamic list templates:" not in bound_rules
    assert "## System Functions" not in bound_rules

    # Adding Action, CheckRule, and DynamicChildList re-enables each matching rule
    @macro
    def InteractiveList(
        items: builder_v1_0.DynamicChildList,
        action: builder_v1_0.Action,
        checks: Sequence[builder_v1_0.CheckRule] | None = None,
    ) -> builder_v1_0.Card:
        return builder_v1_0.Card(child=builder_v1_0.Column(children=items))

    proc_rich = A2uiRequestProcessor(
        catalogs=[basic],
        transformers=[
            ComponentPruningTransformer([]),
            FunctionPruningTransformer([]),
            MacroExpander([InteractiveList]),
        ],
    )
    rich_rules = proc_rich.format.prompt_generator.generate_base_rules()
    assert "Data bindings:" in rich_rules
    assert "Logic and validation:" in rich_rules
    assert "Action events:" in rich_rules
    assert "Required actions:" in rich_rules
    assert "Dynamic list templates:" in rich_rules
    assert "Nested functions:" in rich_rules
    assert "## System Functions" in rich_rules
    assert "@index" in rich_rules
    rich_nums = _rule_numbers(rich_rules)
    assert rich_nums == list(range(1, len(rich_nums) + 1))


def test_prompt_and_skill_generators_compact_functions_only_and_macro_only_catalogs():
    """All 5 prompt/skill generators omit empty sections and stale component instructions for 0-component / 0-function catalogs."""
    basic = BasicCatalog(ProtocolVersion.V1_0)
    functions_only_basic = ComponentPruningTransformer([]).transform(basic)
    assert not functions_only_basic.components
    assert functions_only_basic.functions
    assert functions_only_basic.instructions  # Base catalog still retains instructions

    @macro
    def SimpleBadge(label: str) -> builder_v1_0.Text:
        return builder_v1_0.Text(text=label)

    macro_only_cat = MacroExpander([SimpleBadge], protocol_version="1.0").to_catalog()
    assert macro_only_cat.components
    assert not macro_only_cat.functions

    # 1. Express
    express_gen = ExpressFormat([functions_only_basic, macro_only_cat]).prompt_generator
    fn_only_express = express_gen.generate_catalog_instructions(
        catalog=functions_only_basic
    )
    assert "## Positional Component Signatures" not in fn_only_express
    assert "## Catalog Instructions" not in fn_only_express
    assert "## Positional Function Signatures" in fn_only_express
    assert "formatString" in fn_only_express

    macro_only_express = express_gen.generate_catalog_instructions(
        catalog=macro_only_cat
    )
    assert "## Positional Component Signatures" in macro_only_express
    assert "SimpleBadge(" in macro_only_express
    assert "## Positional Function Signatures" not in macro_only_express

    # 2. Direct JSON: strips component-focused instructions from 0-component catalog JSON
    dj_gen = DirectJsonFormat([functions_only_basic, macro_only_cat]).prompt_generator
    dj_fn_only = dj_gen.generate_catalog_instructions(catalog=functions_only_basic)
    assert '"instructions"' not in dj_fn_only
    assert '"formatString"' in dj_fn_only
    # Non-empty BasicCatalog still keeps its instructions
    dj_full = DirectJsonFormat([basic]).prompt_generator.generate_catalog_instructions(
        catalog=basic
    )
    assert '"instructions"' in dj_full

    # 3. Elemental
    el_fn_only = ElementalFormat(
        [functions_only_basic]
    ).prompt_generator.generate_catalog_instructions()
    assert "## Component Interfaces" not in el_fn_only
    assert "## Catalog Instructions" not in el_fn_only
    assert "## Helper Functions" in el_fn_only

    el_macro_only = ElementalFormat(
        [macro_only_cat]
    ).prompt_generator.generate_catalog_instructions()
    assert "## Component Interfaces" in el_macro_only
    assert "## Helper Functions" not in el_macro_only

    el_multi = ElementalFormat(
        [functions_only_basic, macro_only_cat]
    ).prompt_generator.generate_catalog_instructions()
    assert "### Catalog Instructions" not in el_multi
    assert "SimpleBadge" in el_multi

    # 4. Atom
    empty_cat = FunctionPruningTransformer([]).transform(functions_only_basic)
    atom_multi = AtomFormat(
        [empty_cat, macro_only_cat]
    ).prompt_generator.generate_catalog_instructions()
    assert f"## Catalog `{empty_cat.catalog_id}`" not in atom_multi
    assert "SimpleBadge" in atom_multi

    # 5. SkillGenerator
    skill_gen = SkillGenerator(ExpressFormat([functions_only_basic, macro_only_cat]))
    fn_skill = skill_gen.generate_catalog_skill(catalog=functions_only_basic)
    assert "Helper function signatures for" in fn_skill.description
    assert "## Positional Component Signatures" not in fn_skill.content

    skill_gen_with_empty = SkillGenerator(ExpressFormat([empty_cat, macro_only_cat]))
    skill_set = skill_gen_with_empty.generate_skillset()
    filenames = list(skill_set.to_dict().keys())
    assert "a2ui-core/SKILL.md" in filenames
    assert "a2ui-macros/SKILL.md" in filenames
    assert "a2ui-basic/SKILL.md" not in filenames


# --- 3. Multi-catalog example filtering (#2895) ---


def test_generator_multi_catalog_example_filtering_and_eager_validation():
    """A2uiGenerator with filter_examples_to_active_catalogs=True validates eagerly and filters per session (#2895)."""
    basic = BasicCatalog(ProtocolVersion.V1_0)
    music = _make_music_catalog()

    class _VinylCover(builder_v1_0.ComponentBuilderNode, catalog_id=_MUSIC_CATALOG_ID):
        component: Literal["VinylCover"] = "VinylCover"
        album: str

    @macro
    def AlbumCard(album: str) -> builder_v1_0.Card:
        return builder_v1_0.Card(child=_VinylCover(album=album))

    basic_turn = to_message_models([{
        "version": "1.0",
        "createSurface": {
            "surfaceId": "ex_basic",
            "catalogId": basic.catalog_id,
            "components": [{"id": "root", "component": "Text", "text": "Hello Basic"}],
        },
    }])
    music_turn = to_message_models([{
        "version": "1.0",
        "createSurface": {
            "surfaceId": "ex_music",
            "catalogId": music.catalog_id,
            "components": [{
                "id": "root",
                "component": "VinylCover",
                "album": "Kind of Blue",
            }],
        },
    }])
    combined_turn = to_message_models([{
        "version": "1.0",
        "createSurface": {
            "surfaceId": "ex_combo",
            "components": [
                {
                    "id": "root",
                    "component": "Card",
                    "@catalogId": basic.catalog_id,
                    "child": "cover",
                },
                {
                    "id": "cover",
                    "component": "VinylCover",
                    "@catalogId": music.catalog_id,
                    "album": "Bitches Brew",
                },
            ],
        },
    }])
    macro_turn = to_message_models([{
        "version": "1.0",
        "createSurface": {
            "surfaceId": "ex_macro",
            "components": [{
                "id": "root",
                "component": "AlbumCard",
                "@catalogId": "macros",
                "album": "A Love Supreme",
            }],
        },
    }])
    invalid_turn = to_message_models([{
        "version": "1.0",
        "createSurface": {
            "surfaceId": "ex_bad",
            "catalogId": basic.catalog_id,
            "components": [{"id": "root", "component": "NonExistentWidget"}],
        },
    }])

    # Default mode remains strict at create_processor time (conformance F-AGT-49)
    strict_gen = A2uiGenerator(
        catalogs=[CatalogConfig(basic), CatalogConfig(music)],
        examples=[basic_turn, music_turn],
    )
    assert strict_gen.filter_examples_to_active_catalogs is False
    with pytest.raises(A2uiValidationError):
        strict_gen.create_processor(_v10_caps(basic.catalog_id))

    # Eager validation rejects invalid examples in __init__ immediately
    with pytest.raises(A2uiValidationError):
        A2uiGenerator(
            catalogs=[CatalogConfig(basic), CatalogConfig(music)],
            examples=[basic_turn, invalid_turn],
            filter_examples_to_active_catalogs=True,
        )

    # Eager validation also rejects examples referencing components pruned by static transformers
    with pytest.raises(A2uiValidationError):
        A2uiGenerator(
            catalogs=[CatalogConfig(basic), CatalogConfig(music)],
            examples=[music_turn],
            transformers=[ComponentPruningTransformer([], catalog_id=music.catalog_id)],
            filter_examples_to_active_catalogs=True,
        )

    # Filtered mode: full negotiation keeps all 4 turns in order; subset negotiation filters cleanly
    gen = A2uiGenerator(
        catalogs=[CatalogConfig(basic), CatalogConfig(music)],
        examples=[music_turn, basic_turn, combined_turn, macro_turn],
        transformers=[MacroExpander([AlbumCard])],
        filter_examples_to_active_catalogs=True,
    )
    assert gen.filter_examples_to_active_catalogs is True

    proc_both = gen.create_processor(_v10_caps(basic.catalog_id, music.catalog_id))
    assert proc_both.examples is not None
    assert len(proc_both.examples) == 4
    snippet_both = proc_both.prompt_snippet
    assert snippet_both.index('surface("ex_music")') < snippet_both.index(
        'surface("ex_basic")'
    )
    assert 'surface("ex_combo")' in snippet_both
    assert 'surface("ex_macro")' in snippet_both

    proc_basic_only = gen.create_processor(_v10_caps(basic.catalog_id))
    assert proc_basic_only.examples is not None
    assert len(proc_basic_only.examples) == 2
    snippet_basic = proc_basic_only.prompt_snippet
    assert 'surface("ex_basic")' in snippet_basic
    assert 'surface("ex_macro")' in snippet_basic
    assert 'surface("ex_music")' not in snippet_basic
    assert 'surface("ex_combo")' not in snippet_basic

    # Direct A2uiRequestProcessor construction remains strict
    with pytest.raises(A2uiValidationError):
        A2uiRequestProcessor(
            catalogs=[basic],
            examples=[music_turn],
        )

    # Works with transformer_factory so macro examples only appear when the factory enables the macro
    factory_gen = A2uiGenerator(
        catalogs=[CatalogConfig(basic), CatalogConfig(music)],
        examples=[basic_turn, macro_turn],
        transformer_factory=lambda active: (
            [MacroExpander([AlbumCard])]
            if any(c.catalog_id == _MUSIC_CATALOG_ID for c in active)
            else []
        ),
        filter_examples_to_active_catalogs=True,
    )
    proc_factory_basic = factory_gen.create_processor(_v10_caps(basic.catalog_id))
    assert proc_factory_basic.examples is not None
    assert len(proc_factory_basic.examples) == 1
    assert 'surface("ex_macro")' not in proc_factory_basic.prompt_snippet

    proc_factory_both = factory_gen.create_processor(
        _v10_caps(basic.catalog_id, music.catalog_id)
    )
    assert proc_factory_both.examples is not None
    assert len(proc_factory_both.examples) == 2
    assert 'surface("ex_macro")' in proc_factory_both.prompt_snippet


def test_express_feature_detection_isolated_features_and_v09():
    """Action/CheckRule/AccessibilityAttributes/FunctionCall/function-args enable Data bindings; custom $defs don't false-positive; v0.9 compacts cleanly."""
    basic_v10 = BasicCatalog(ProtocolVersion.V1_0)

    # Action-only macro enables Action events + Data bindings (since Event examples use $path)
    @macro
    def SubmitBtn(label: str, action: builder_v1_0.Action) -> builder_v1_0.Button:
        return builder_v1_0.Button(
            child=builder_v1_0.Text(text=label),
            action=action,
        )

    proc_action = A2uiRequestProcessor(
        catalogs=[basic_v10],
        transformers=[
            ComponentPruningTransformer([]),
            FunctionPruningTransformer([]),
            MacroExpander([SubmitBtn]),
        ],
    )
    action_rules = proc_action.format.prompt_generator.generate_base_rules()
    assert "Data bindings:" in action_rules
    assert "Action events:" in action_rules
    assert "Required actions:" in action_rules
    assert "Logic and validation:" not in action_rules
    assert "Dynamic list templates:" not in action_rules
    assert "## System Functions" not in action_rules

    # CheckRule-only macro enables Logic and validation + Data bindings
    @macro
    def CheckedField(
        label: str,
        checks: Sequence[builder_v1_0.CheckRule] | None = None,
    ) -> builder_v1_0.Text:
        return builder_v1_0.Text(text=label)

    proc_check = A2uiRequestProcessor(
        catalogs=[basic_v10],
        transformers=[
            ComponentPruningTransformer([]),
            FunctionPruningTransformer([]),
            MacroExpander([CheckedField]),
        ],
    )
    check_rules = proc_check.format.prompt_generator.generate_base_rules()
    assert "Data bindings:" in check_rules
    assert "Logic and validation:" in check_rules
    assert "Action events:" not in check_rules
    assert "Dynamic list templates:" not in check_rules

    # AccessibilityAttributes-only macro enables Data bindings
    @macro
    def A11yBox(
        label: str,
        a11y: builder_v1_0.AccessibilityAttributes | None = None,
    ) -> builder_v1_0.Text:
        return builder_v1_0.Text(text=label)

    proc_a11y = A2uiRequestProcessor(
        catalogs=[basic_v10],
        transformers=[
            ComponentPruningTransformer([]),
            FunctionPruningTransformer([]),
            MacroExpander([A11yBox]),
        ],
    )
    assert "Data bindings:" in proc_a11y.format.prompt_generator.generate_base_rules()

    # Functions-without-templates keeps Nested functions + Data bindings (formatString takes DynamicString) while omitting @index
    @macro
    def PlainNote(text: str) -> builder_v1_0.Text:
        return builder_v1_0.Text(text=text)

    proc_fn = A2uiRequestProcessor(
        catalogs=[basic_v10],
        transformers=[
            ComponentPruningTransformer([]),
            FunctionPruningTransformer(["formatString"]),
            MacroExpander([PlainNote]),
        ],
    )
    fn_rules = proc_fn.format.prompt_generator.generate_base_rules()
    assert "Nested functions:" in fn_rules
    assert "Data bindings:" in fn_rules
    assert "Logic and validation:" not in fn_rules
    assert "## System Functions" not in fn_rules
    assert "@index" not in fn_rules
    assert "Dynamic list templates:" not in fn_rules

    # Validation/boolean functions enable Logic and validation even when no component declares checks
    proc_val_fn = A2uiRequestProcessor(
        catalogs=[basic_v10],
        transformers=[
            ComponentPruningTransformer([]),
            FunctionPruningTransformer(["required"]),
            MacroExpander([PlainNote]),
        ],
    )
    val_fn_rules = proc_val_fn.format.prompt_generator.generate_base_rules()
    assert "Nested functions:" in val_fn_rules
    assert "Logic and validation:" in val_fn_rules

    # Default allowed_messages=None on static macro still compacts unused grammar features
    proc_static_default = A2uiRequestProcessor(
        catalogs=[basic_v10],
        transformers=[
            ComponentPruningTransformer([]),
            FunctionPruningTransformer([]),
            MacroExpander([PlainNote]),
        ],
    )
    default_rules = proc_static_default.format.prompt_generator.generate_base_rules()
    assert "Data bindings:" not in default_rules
    assert "Action events:" not in default_rules
    assert "Data model population:" in default_rules
    assert "deleteSurface(" in default_rules

    # Custom $defs names containing substrings "Action" / "Dynamic" do NOT cause false positives
    custom_cat = Catalog.from_json(
        {
            "catalogId": "https://example.com/custom-defs.json",
            "protocolVersion": "1.0",
            "$defs": {
                "ActionBarConfig": {
                    "type": "object",
                    "properties": {"title": {"type": "string"}},
                },
                "DynamicLayoutTheme": {
                    "type": "string",
                    "enum": ["compact", "cozy"],
                },
            },
            "components": {
                "CustomWidget": {
                    "type": "object",
                    "properties": {
                        "component": {"const": "CustomWidget"},
                        "bar": {"$ref": "#/$defs/ActionBarConfig"},
                        "theme": {"$ref": "#/$defs/DynamicLayoutTheme"},
                    },
                    "required": ["component"],
                    "additionalProperties": False,
                },
            },
            "functions": {},
        },
        protocol_version=ProtocolVersion.V1_0,
    )
    custom_rules = ExpressFormat([custom_cat]).prompt_generator.generate_base_rules()
    assert "Data bindings:" not in custom_rules
    assert "Action events:" not in custom_rules
    assert "Dynamic list templates:" not in custom_rules

    # v0.9 Express compaction works identically
    basic_v09 = BasicCatalog(ProtocolVersion.V0_9_1)

    @macro
    def StaticV09(label: str) -> builder_v0_9.Text:
        return builder_v0_9.Text(text=label)

    proc_v09 = A2uiRequestProcessor(
        catalogs=[basic_v09],
        transformers=[
            ComponentPruningTransformer([]),
            FunctionPruningTransformer([]),
            MacroExpander([StaticV09]),
        ],
    )
    v09_rules = proc_v09.format.prompt_generator.generate_base_rules()
    assert "Data bindings:" not in v09_rules
    assert "Action events:" not in v09_rules
    assert "Dynamic list templates:" not in v09_rules


def test_empty_catalog_compaction_with_skill_examples_and_multi_catalog_rules():
    """Empty catalogs never steal SkillGenerator examples, emit orphan Elemental/DirectJson sections, or appear in Multiple Catalogs rules."""
    basic = BasicCatalog(ProtocolVersion.V1_0)
    functions_only_a = ComponentPruningTransformer([]).transform(basic)
    empty_cat = FunctionPruningTransformer([]).transform(functions_only_a)
    functions_only_b = Catalog.from_json(
        {
            "catalogId": "https://example.com/fn-only-b.json",
            "protocolVersion": "1.0",
            "components": {},
            "functions": {
                "noop": {
                    "type": "object",
                    "properties": {
                        "@call": {"const": "noop"},
                        "args": {"type": "object", "properties": {}},
                    },
                    "required": ["@call"],
                }
            },
        },
        protocol_version=ProtocolVersion.V1_0,
    )
    empty_b = FunctionPruningTransformer([]).transform(functions_only_b)

    @macro
    def SimpleBadge(label: str) -> builder_v1_0.Text:
        return builder_v1_0.Text(text=label)

    macro_only_cat = MacroExpander([SimpleBadge], protocol_version="1.0").to_catalog()
    macro_turn = to_message_models([{
        "version": "1.0",
        "createSurface": {
            "surfaceId": "ex_badge",
            "components": [{
                "id": "root",
                "component": "SimpleBadge",
                "@catalogId": macro_only_cat.catalog_id,
                "label": "Hi",
            }],
        },
    }])

    # 1. SkillGenerator with examples skips empty_cat BEFORE consuming shared examples
    skill_set = SkillGenerator(
        ExpressFormat([empty_cat, macro_only_cat], examples=[macro_turn])
    ).generate_skillset()
    files = skill_set.to_dict()
    assert "a2ui-basic/SKILL.md" not in files
    assert "a2ui-macros/SKILL.md" in files
    assert 'SimpleBadge("Hi")' in files["a2ui-macros/SKILL.md"]

    # 2. DirectJson SkillGenerator skips empty_cat too
    dj_skills = SkillGenerator(
        DirectJsonFormat([empty_cat, macro_only_cat], examples=[macro_turn])
    ).generate_skillset()
    dj_files = dj_skills.to_dict()
    assert "a2ui-basic/SKILL.md" not in dj_files
    assert "a2ui-macros/SKILL.md" in dj_files
    assert "SimpleBadge" in dj_files["a2ui-macros/SKILL.md"]

    # 3. Express, Atom, and Elemental omit empty_cat from multi-catalog base rules
    express_base = ExpressFormat(
        [empty_cat, macro_only_cat]
    ).prompt_generator.generate_base_rules()
    assert "## Multiple Catalogs" not in express_base
    assert empty_cat.catalog_id not in express_base

    atom_base = AtomFormat(
        [empty_cat, macro_only_cat]
    ).prompt_generator.generate_base_rules()
    assert "12. Multiple Catalogs:" not in atom_base
    assert empty_cat.catalog_id not in atom_base

    el_base = ElementalFormat(
        [empty_cat, macro_only_cat]
    ).prompt_generator.generate_base_rules()
    assert "## Catalogs" not in el_base
    assert empty_cat.catalog_id not in el_base

    # 4. Elemental multi-catalog with 0 components across all catalogs omits ## Component Interfaces
    el_fn_multi = ElementalFormat(
        [functions_only_a, functions_only_b]
    ).prompt_generator.generate_catalog_instructions()
    assert "## Component Interfaces" not in el_fn_multi
    assert "formatString" in el_fn_multi
    assert "noop" in el_fn_multi

    assert (
        ElementalFormat(
            [empty_cat, empty_b]
        ).prompt_generator.generate_catalog_instructions()
        == ""
    )


def test_generator_multi_version_eager_validation_errors_and_all_filtered():
    """Tests v0.8+v1.0 and v0.9+v1.0 multi-version filtering, fail-loud errors, empty result, and single-pass transform."""
    basic_v08 = BasicCatalog(ProtocolVersion.V0_8)
    basic_v09 = BasicCatalog(ProtocolVersion.V0_9_1)
    basic_v10 = BasicCatalog(ProtocolVersion.V1_0)
    music_v10 = _make_music_catalog()

    v08_turn = [
        schema_v0_8.SurfaceUpdateMessage(
            surfaceUpdate=schema_v0_8.SurfaceUpdate(
                surfaceId="s08",
                components=[
                    schema_v0_8.Component(
                        id="root",
                        component={"Text": {"text": {"literalString": "Hello 0.8"}}},
                    )
                ],
            )
        ),
        schema_v0_8.BeginRenderingMessage(
            beginRendering=schema_v0_8.BeginRendering(
                surfaceId="s08",
                root="root",
            )
        ),
    ]
    v09_turn = to_message_models([
        {
            "version": "v0.9.1",
            "createSurface": {
                "surfaceId": "s09",
                "catalogId": basic_v09.catalog_id,
            },
        },
        {
            "version": "v0.9.1",
            "updateComponents": {
                "surfaceId": "s09",
                "components": [{"id": "root", "component": "Text", "text": "Hi 0.9"}],
            },
        },
    ])
    v10_turn = to_message_models([{
        "version": "1.0",
        "createSurface": {
            "surfaceId": "s10",
            "catalogId": basic_v10.catalog_id,
            "components": [{"id": "root", "component": "Text", "text": "Hi 1.0"}],
        },
    }])
    music_v10_turn = to_message_models([{
        "version": "1.0",
        "createSurface": {
            "surfaceId": "sm10",
            "catalogId": music_v10.catalog_id,
            "components": [{"id": "root", "component": "VinylCover", "album": "Blue"}],
        },
    }])

    # 1. Multi-version eager validation accepts valid v0.8 (omits "version"), v0.9, and v1.0 turns
    gen_08_10 = A2uiGenerator(
        catalogs=[CatalogConfig(basic_v08), CatalogConfig(basic_v10)],
        examples=[v08_turn, v10_turn],
        filter_examples_to_active_catalogs=True,
    )
    assert gen_08_10.examples is not None and len(gen_08_10.examples) == 2

    gen_09_10 = A2uiGenerator(
        catalogs=[CatalogConfig(basic_v09), CatalogConfig(basic_v10)],
        examples=[v09_turn, v10_turn],
        filter_examples_to_active_catalogs=True,
    )
    assert gen_09_10.examples is not None and len(gen_09_10.examples) == 2

    # 2. Pure v0.8 generator works end-to-end with filter_examples_to_active_catalogs=True
    gen_08 = A2uiGenerator(
        catalogs=[CatalogConfig(basic_v08)],
        examples=[v08_turn],
        filter_examples_to_active_catalogs=True,
    )
    proc_08 = gen_08.create_processor(
        schema_v0_8.A2uiClientCapabilities(
            v0_8=schema_v0_8.V08Capabilities(
                supported_catalog_ids=[basic_v08.catalog_id]
            )
        )
    )
    assert proc_08.examples is not None and len(proc_08.examples) == 1

    # Unregistered protocol version raises eagerly in __init__
    with pytest.raises(A2uiValidationError, match="not registered"):
        A2uiGenerator(
            catalogs=[CatalogConfig(basic_v09), CatalogConfig(basic_v10)],
            examples=[v08_turn, v10_turn],
            filter_examples_to_active_catalogs=True,
        )

    # 3. transformer_factory still validates example protocol versions eagerly in __init__
    with pytest.raises(A2uiValidationError, match="not registered"):
        A2uiGenerator(
            catalogs=[CatalogConfig(basic_v10)],
            examples=[v09_turn],
            transformer_factory=lambda active: [],
            filter_examples_to_active_catalogs=True,
        )

    # 4. catalogs=[] with examples raises A2uiCatalogError
    with pytest.raises(A2uiCatalogError, match="no catalogs"):
        A2uiGenerator(
            catalogs=[],
            examples=[v10_turn],
            filter_examples_to_active_catalogs=True,
        )

    # 5. Misconfigured static transformer raises loudly in __init__ (never silently falls back)
    @macro
    def CollidingMacro(label: str) -> builder_v1_0.Text:
        return builder_v1_0.Text(text=label)

    with pytest.raises(A2uiCatalogError, match="collides"):
        A2uiGenerator(
            catalogs=[CatalogConfig(basic_v10)],
            examples=[v10_turn],
            transformers=[
                MacroExpander([CollidingMacro], catalog_id=basic_v10.catalog_id)
            ],
            filter_examples_to_active_catalogs=True,
        )

    with pytest.raises(A2uiCatalogError, match="zero inference catalogs"):
        A2uiGenerator(
            catalogs=[CatalogConfig(basic_v10)],
            examples=[v10_turn],
            transformers=[
                ComponentPruningTransformer([]),
                FunctionPruningTransformer([]),
                MacroExpander([]),
            ],
            filter_examples_to_active_catalogs=True,
        )

    # 6. Session where ALL examples are filtered out yields proc.examples is None
    gen_music_ex = A2uiGenerator(
        catalogs=[CatalogConfig(basic_v10), CatalogConfig(music_v10)],
        examples=[music_v10_turn],
        filter_examples_to_active_catalogs=True,
    )
    proc_none = gen_music_ex.create_processor(_v10_caps(basic_v10.catalog_id))
    assert proc_none.examples is None

    # 7. create_processor runs transform_catalogs only ONCE per session
    transform_calls = 0

    class _CountingPruner(ComponentPruningTransformer):

        def transform_catalogs(self, catalogs):
            nonlocal transform_calls
            transform_calls += 1
            return super().transform_catalogs(catalogs)

    counting_gen = A2uiGenerator(
        catalogs=[CatalogConfig(basic_v10), CatalogConfig(music_v10)],
        examples=[v10_turn, music_v10_turn],
        transformers=[_CountingPruner(["Text"], catalog_id=basic_v10.catalog_id)],
        filter_examples_to_active_catalogs=True,
    )
    transform_calls = 0
    proc_once = counting_gen.create_processor(_v10_caps(basic_v10.catalog_id))
    assert proc_once.examples is not None
    assert len(proc_once.examples) == 1
    assert transform_calls == 1

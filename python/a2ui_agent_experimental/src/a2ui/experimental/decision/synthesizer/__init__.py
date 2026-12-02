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

"""Public facade for grammar-based decision-model A2UI surface synthesis.

Exports the layout archetype grammar, catalog pattern library and expander,
speculative layout planner, `DecisionSynthesizer`, `DecisionFormat` /
`DecisionFormatFactory`, `DecisionParser`, `DecisionPromptGenerator`,
`DecisionRenderTool`, `TemplateRegistry`, `PlanCache`, and post-expansion lint.
"""

from __future__ import annotations

from .archetypes import (
    ArchetypeGrammar,
    BlockRef,
    BlockSpec,
    GrammarError,
    LayoutArchetype,
    MeasureSpec,
    ShapeFilter,
    SlotSpec,
    lint_grammar,
    load_asset,
)
from .bindings import (
    is_v10,
    make_data_binding,
    make_function_call,
    protocol_version_str,
)
from .decision_block import DecisionBlock, decision_block_from_messages
from .format import DecisionFormat, DecisionFormatFactory
from .layout_lint import LintCode, LintFinding, LintSeverity, lint_components
from .layout_planner import (
    MAX_ORPHAN_FACTS_ROWS,
    LayoutPlanner,
    PlannerState,
    apply_actions_gate,
    apply_at_least,
    apply_catalog_eligibility,
    apply_fallback_must_end,
    apply_leading_all_or_none,
    apply_no_empty_container,
    apply_no_orphaned_pointers,
    apply_one_primary_action,
    apply_pictures_need_a_look,
    apply_pointer_once_per_region,
    apply_required_block_wins,
    apply_urgency_terse,
    compute_fit_score,
)
from .models import (
    BRIEF_ITEM_PATTERN,
    DEFERRED_SEMANTIC_TYPES,
    MAX_BRIEF_SECTIONS,
    AuthoredCopy,
    BlockBindings,
    BriefSection,
    DecisionRecord,
    DecisionTask,
    FallbackSource,
    LayoutBrief,
    LayoutPlan,
    PageBindings,
    PatternCapabilities,
    PlanCacheKey,
    PlannedBlock,
    PlanOutcome,
    PlanReason,
    Requirement,
    SlotBinding,
    SurfaceOperation,
    SynthesisConfig,
    SynthesisOutput,
    SynthesisStage,
    plan_shape_signature,
    validate_threshold_relations,
)
from .parser import DecisionParser, extract_decision_blocks, surface_operation_for
from .patterns import (
    CatalogPattern,
    Expansion,
    MergedPatternLibrary,
    PatternError,
    PatternExpander,
    PatternLibrary,
    PatternRef,
    ResolvedPattern,
    eligible_archetypes,
    resolve_fallback_pattern,
    shape_signature,
)
from .plan_cache import CachedPlan, PlanCache, replace_block_components
from .prompt_generator import DecisionPromptGenerator, decision_rules
from .synthesizer import (
    DecisionSynthesizer,
    FallbackCallback,
    resolve_surface_operation,
)
from .template_registry import SurfaceTemplate, TemplateRegistry
from .tool import DecisionRenderTool


def __getattr__(name: str) -> object:
    # `DECISION_RULES` renders the bundled grammar's roles into the prompt
    # contract; resolve it lazily so importing the package stays cheap.
    if name == "DECISION_RULES":
        from . import prompt_generator

        return prompt_generator.DECISION_RULES
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")


__all__ = [
    "BRIEF_ITEM_PATTERN",
    "DECISION_RULES",
    "DEFERRED_SEMANTIC_TYPES",
    "MAX_BRIEF_SECTIONS",
    "MAX_ORPHAN_FACTS_ROWS",
    "ArchetypeGrammar",
    "AuthoredCopy",
    "BlockBindings",
    "BlockRef",
    "BlockSpec",
    "BriefSection",
    "CachedPlan",
    "CatalogPattern",
    "DecisionBlock",
    "DecisionFormat",
    "DecisionFormatFactory",
    "DecisionParser",
    "DecisionPromptGenerator",
    "DecisionRecord",
    "DecisionRenderTool",
    "DecisionSynthesizer",
    "DecisionTask",
    "Expansion",
    "FallbackCallback",
    "FallbackSource",
    "GrammarError",
    "LayoutArchetype",
    "LayoutBrief",
    "LayoutPlan",
    "LayoutPlanner",
    "LintCode",
    "LintFinding",
    "LintSeverity",
    "MeasureSpec",
    "MergedPatternLibrary",
    "PageBindings",
    "PatternCapabilities",
    "PatternError",
    "PatternExpander",
    "PatternLibrary",
    "PatternRef",
    "PlanCache",
    "PlanCacheKey",
    "PlanOutcome",
    "PlanReason",
    "PlannedBlock",
    "PlannerState",
    "Requirement",
    "ResolvedPattern",
    "ShapeFilter",
    "SlotBinding",
    "SlotSpec",
    "SurfaceOperation",
    "SurfaceTemplate",
    "SynthesisConfig",
    "SynthesisOutput",
    "SynthesisStage",
    "TemplateRegistry",
    "apply_actions_gate",
    "apply_at_least",
    "apply_catalog_eligibility",
    "apply_fallback_must_end",
    "apply_leading_all_or_none",
    "apply_no_empty_container",
    "apply_no_orphaned_pointers",
    "apply_one_primary_action",
    "apply_pictures_need_a_look",
    "apply_pointer_once_per_region",
    "apply_required_block_wins",
    "apply_urgency_terse",
    "compute_fit_score",
    "decision_block_from_messages",
    "decision_rules",
    "eligible_archetypes",
    "extract_decision_blocks",
    "is_v10",
    "lint_components",
    "lint_grammar",
    "load_asset",
    "make_data_binding",
    "make_function_call",
    "plan_shape_signature",
    "protocol_version_str",
    "replace_block_components",
    "resolve_fallback_pattern",
    "resolve_surface_operation",
    "shape_signature",
    "surface_operation_for",
    "validate_threshold_relations",
]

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

"""Framework-neutral decision-model kernel for A2UI.

Exports the question/answer/batch data models, vendor-agnostic `DecisionModel`
callable contract, calibration and mock helpers, catalog decision graph, and
payload pointer inspector.

Subpackages build on the kernel. `a2ui.experimental.decision.format` provides
the catalog-agnostic `DecisionFormat` inference format, in which a model writes
compact `DecisionBlock` JSON and `ComposedDecisionSynthesizer` turns it into
A2UI v1.0 messages for any catalog. `a2ui.experimental.decision.presets.basic`
provides an optional `CatalogPreset` of `@macro` layout blocks and gated
archetype templates for the Basic catalog.
"""

from __future__ import annotations

from .ask import DecisionAnswers, QuestionSpec, ask, choice, score, yes_no
from .catalog_graph import CatalogDecisionGraph
from .mock import MockDecisionModel
from .models import (
    ActionSpec,
    ComponentKey,
    ComponentNodeSpec,
    ComponentSlot,
    ConversationTurn,
    DecisionAnswer,
    DecisionBatch,
    DecisionDistribution,
    DecisionErrorCode,
    DecisionModel,
    DecisionModelError,
    DecisionQuestion,
    ExpressSurfaceSpec,
    InputPart,
    MediaInputPart,
    MediaModality,
    MediaResolution,
    QuestionKind,
    SemanticType,
    SlotKind,
    TextInputPart,
    coerce_decision_payload,
)
from .payload_inspector import (
    PointerSummary,
    inspect_pointers,
    redact_payload,
)
from .runtime import (
    Calibration,
    answer_from_distribution,
    invoke_decision_model,
)

__all__ = [
    "ActionSpec",
    "Calibration",
    "CatalogDecisionGraph",
    "ComponentKey",
    "ComponentNodeSpec",
    "ComponentSlot",
    "ConversationTurn",
    "DecisionAnswer",
    "DecisionAnswers",
    "DecisionBatch",
    "DecisionDistribution",
    "DecisionErrorCode",
    "DecisionModel",
    "DecisionModelError",
    "DecisionQuestion",
    "ExpressSurfaceSpec",
    "InputPart",
    "MediaInputPart",
    "MediaModality",
    "MediaResolution",
    "MockDecisionModel",
    "PointerSummary",
    "QuestionKind",
    "QuestionSpec",
    "SemanticType",
    "SlotKind",
    "TextInputPart",
    "answer_from_distribution",
    "ask",
    "choice",
    "coerce_decision_payload",
    "inspect_pointers",
    "invoke_decision_model",
    "redact_payload",
    "score",
    "yes_no",
]

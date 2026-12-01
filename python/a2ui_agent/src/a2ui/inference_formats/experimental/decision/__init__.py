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

"""Shared experimental decision-model kernel for A2UI.

Exports the question/answer/batch data models, vendor-agnostic `DecisionModel`
callable contract, calibration and mock helpers, catalog decision graph,
payload pointer inspector, and transport lowering helper.
"""

from __future__ import annotations

from .ask import DecisionAnswers, QuestionSpec, ask, choice, score, yes_no
from .catalog_graph import CatalogDecisionGraph
from .mock import MockDecisionModel, ScriptedAnswerSpec
from .runtime import (
    Calibration,
    answer_from_distribution,
    invoke_decision_model,
)
from .models import (
    ActionSpec,
    ComponentKey,
    ComponentNodeSpec,
    ComponentSlot,
    ConversationTurn,
    DecisionAnswer,
    DecisionBatch,
    DecisionDistribution,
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
    DefaultSecretFilter,
    PointerSummary,
    PointerValueType,
    inspect_payload_pointers,
    inspect_pointers,
    is_secret_pointer,
    redact_payload,
)
from .semantic_types import (
    BasicEnglishTypeClassifier,
    PointerTypeClassifier,
    classify_scalar,
    humanize_key,
)
from .transport import build_inference_catalogs, lower_for_transport

__all__ = [
    "ActionSpec",
    "BasicEnglishTypeClassifier",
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
    "DecisionModel",
    "DecisionModelError",
    "DecisionQuestion",
    "DefaultSecretFilter",
    "ExpressSurfaceSpec",
    "InputPart",
    "MediaInputPart",
    "MediaModality",
    "MediaResolution",
    "MockDecisionModel",
    "PointerSummary",
    "PointerTypeClassifier",
    "PointerValueType",
    "QuestionKind",
    "QuestionSpec",
    "ScriptedAnswerSpec",
    "SemanticType",
    "SlotKind",
    "TextInputPart",
    "answer_from_distribution",
    "ask",
    "build_inference_catalogs",
    "choice",
    "classify_scalar",
    "coerce_decision_payload",
    "humanize_key",
    "inspect_payload_pointers",
    "inspect_pointers",
    "invoke_decision_model",
    "is_secret_pointer",
    "lower_for_transport",
    "redact_payload",
    "score",
    "yes_no",
]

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

"""Compatibility re-export shim for playground decision adapters."""

from __future__ import annotations

from a2ui.experimental.decision import (
    Calibration,
    MockDecisionModel,
    answer_from_distribution,
)
from a2ui_decision_adapters.adapters import (
    _MAX_LOGIT_MARGIN,
    DEFAULT_GEMINI_DECISION_MODEL,
    DEFAULT_TIMEOUT_SECONDS,
    DEFAULT_TYPESAFE_MODEL,
    DecisionWireFormat,
    GeminiDecisionAdapter,
    JevDecisionAdapter,
    StepZeroLogprobAdapter,
    _apply_calibration,
    _probability_margin,
    _single_candidate_answer,
    create_decision_model,
    create_playground_model,
)

__all__ = [
    "DEFAULT_GEMINI_DECISION_MODEL",
    "DEFAULT_TIMEOUT_SECONDS",
    "DEFAULT_TYPESAFE_MODEL",
    "Calibration",
    "DecisionWireFormat",
    "GeminiDecisionAdapter",
    "JevDecisionAdapter",
    "MockDecisionModel",
    "StepZeroLogprobAdapter",
    "_MAX_LOGIT_MARGIN",
    "_apply_calibration",
    "_probability_margin",
    "_single_candidate_answer",
    "answer_from_distribution",
    "create_decision_model",
    "create_playground_model",
]

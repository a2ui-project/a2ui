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

"""Compatibility re-export of shared decision adapters for the playground sample."""

from __future__ import annotations

from a2ui_decision_adapters import (
    DEFAULT_GEMINI_DECISION_MODEL,
    DEFAULT_TIMEOUT_SECONDS,
    DEFAULT_TYPESAFE_MODEL,
    AuthSpec,
    BackendCapabilities,
    Calibration,
    DecisionWireFormat,
    GeminiDecisionAdapter,
    JevDecisionAdapter,
    MockDecisionModel,
    StepZeroLogprobAdapter,
    answer_from_distribution,
    create_decision_model,
    create_playground_model,
    sanitize_error_text,
    sanitize_url,
)

__all__ = [
    "DEFAULT_GEMINI_DECISION_MODEL",
    "DEFAULT_TIMEOUT_SECONDS",
    "DEFAULT_TYPESAFE_MODEL",
    "AuthSpec",
    "BackendCapabilities",
    "Calibration",
    "DecisionWireFormat",
    "GeminiDecisionAdapter",
    "JevDecisionAdapter",
    "MockDecisionModel",
    "StepZeroLogprobAdapter",
    "answer_from_distribution",
    "create_decision_model",
    "create_playground_model",
    "sanitize_error_text",
    "sanitize_url",
]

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

"""Unit tests for the shared a2ui_decision_adapters workspace package."""

from __future__ import annotations

import pytest

from a2ui.experimental.decision import MockDecisionModel
from a2ui_decision_adapters import (
    DEFAULT_GEMINI_DECISION_MODEL,
    DEFAULT_TIMEOUT_SECONDS,
    DEFAULT_TYPESAFE_MODEL,
    DecisionWireFormat,
    GeminiDecisionAdapter,
    JevDecisionAdapter,
    StepZeroLogprobAdapter,
    create_decision_model,
    create_playground_model,
)


def test_create_decision_model_mock() -> None:
    model = create_decision_model("mock")
    assert isinstance(model, MockDecisionModel)
    assert create_decision_model is create_playground_model


def test_create_decision_model_unknown_raises() -> None:
    with pytest.raises(ValueError, match="Unknown decision backend type"):
        create_decision_model("nonexistent-backend")


def test_create_decision_model_missing_raises(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("A2UI_DECISION_BACKEND", raising=False)
    with pytest.raises(ValueError, match="No decision backend is configured"):
        create_decision_model()


def test_create_decision_model_step0_requires_url(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.delenv("A2UI_DECISION_URL", raising=False)
    monkeypatch.delenv("A2UI_DECISION_BACKEND", raising=False)
    with pytest.raises(ValueError, match="endpoint_url|A2UI_DECISION_URL"):
        create_decision_model("step0")


def test_exports_and_defaults() -> None:
    assert DEFAULT_TIMEOUT_SECONDS > 0
    assert DEFAULT_GEMINI_DECISION_MODEL
    assert DEFAULT_TYPESAFE_MODEL
    assert DecisionWireFormat.GEMINI_DECISIONS is not None
    assert GeminiDecisionAdapter is not None
    assert JevDecisionAdapter is not None
    assert StepZeroLogprobAdapter is not None

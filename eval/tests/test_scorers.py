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

import json
import os
from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch

from inspect_ai.model import ModelName, ModelOutput
from inspect_ai.scorer import Score, Target
from inspect_ai.solver import TaskState
import pytest

from a2ui_eval.runner import DEFAULT_PARSE_TIMEOUT_SEC, RunnerOptions
from a2ui_eval.scorers import (
    STAGE12_PASSED_KEY,
    STAGE1_PASSED_KEY,
    evaluate_stage2_assertions,
    stage1_schema_scorer,
    stage2_assertions_scorer,
    stage3_rubric_judge,
)

CURRENT_DIR = os.path.dirname(os.path.abspath(__file__))
CATALOG_PATH = os.path.abspath(
    os.path.join(CURRENT_DIR, "../../catalogs/basic/v0_9/catalog.json")
)
CATALOG_PATH_V091 = os.path.abspath(
    os.path.join(CURRENT_DIR, "../../catalogs/basic/v0_9_1/catalog.json")
)


@pytest.mark.asyncio
async def test_scorer_valid_json_v091() -> None:
    scorer = stage1_schema_scorer(version="0.9.1")
    valid_json = """
    <a2ui-json>
    [
      {
        "version": "v0.9",
        "createSurface": {
          "surfaceId": "main",
          "catalogId": "https://a2ui.org/specification/v0_9/catalogs/basic/catalog.json"
        }
      },
      {
        "version": "v0.9",
        "updateComponents": {
          "surfaceId": "main",
          "components": [
            {
              "id": "root",
              "component": "Button",
              "child": "button-text",
              "action": {
                "functionCall": {
                  "call": "openUrl",
                  "args": {
                    "url": "https://google.com"
                  }
                }
              }
            },
            {
              "id": "button-text",
              "component": "Text",
              "text": "Click me"
            }
          ]
        }
      }
    ]
    </a2ui-json>
    """
    state = TaskState(
        model=ModelName("mock/model"),
        sample_id=1,
        epoch=1,
        input="test",
        messages=[],
        output=ModelOutput(model="mock/model", completion=valid_json),
        metadata={"catalog": str(CATALOG_PATH_V091)},
    )

    score = await scorer(state, Target(""))
    assert score is not None
    assert score.explanation is not None
    assert score.value == 1.0
    assert "Valid A2UI payload" in score.explanation


@pytest.mark.asyncio
async def test_scorer_valid_json() -> None:
    scorer = stage1_schema_scorer(version="0.9.1")
    valid_json = """
    <a2ui-json>
    {
      "version": "v0.9",
      "createSurface": {
        "surfaceId": "main",
        "catalogId": "https://a2ui.org/specification/v0_9/catalogs/basic/catalog.json"
      }
    }
    </a2ui-json>
    """
    state = TaskState(
        model=ModelName("mock/model"),
        sample_id=1,
        epoch=1,
        input="test",
        messages=[],
        output=ModelOutput(model="mock/model", completion=valid_json),
        metadata={"catalog": str(CATALOG_PATH)},
    )

    score = await scorer(state, Target(""))
    assert score is not None
    assert score.explanation is not None
    assert score.value == 1.0
    assert "Valid A2UI payload" in score.explanation


@pytest.mark.asyncio
async def test_scorer_invalid_json() -> None:
    scorer = stage1_schema_scorer(version="0.9.1")
    state = TaskState(
        model=ModelName("mock/model"),
        sample_id=1,
        epoch=1,
        input="test",
        messages=[],
        output=ModelOutput(model="mock/model", completion="invalid json"),
        metadata={"catalog": str(CATALOG_PATH)},
    )
    score = await scorer(state, Target(""))
    assert score is not None
    assert score.explanation is not None
    assert score.value == 0.0
    assert "tags '<a2ui-json>' and '</a2ui-json>' not found" in score.explanation


@pytest.mark.asyncio
async def test_scorer_missing_root() -> None:
    scorer = stage1_schema_scorer(version="0.9.1")
    payload = """
    <a2ui-json>
    [
      {
        "version": "v0.9",
        "createSurface": {
          "surfaceId": "main",
          "catalogId": "https://a2ui.org/specification/v0_9/catalogs/basic/catalog.json"
        }
      },
      {
        "version": "v0.9",
        "updateComponents": {
          "surfaceId": "main",
          "components": [
            {"id": "not-root", "component": "Text", "text": "Hello"}
          ]
        }
      }
    ]
    </a2ui-json>
    """
    state = TaskState(
        model=ModelName("mock/model"),
        sample_id=1,
        epoch=1,
        input="test",
        messages=[],
        output=ModelOutput(model="mock/model", completion=payload),
        metadata={"catalog": str(CATALOG_PATH)},
    )
    score = await scorer(state, Target(""))
    assert score is not None
    assert score.explanation is not None
    assert score.value == 0.0
    assert "Missing root component" in score.explanation


@pytest.mark.asyncio
async def test_scorer_duplicate_ids() -> None:
    scorer = stage1_schema_scorer(version="0.9.1")
    payload = """
    <a2ui-json>
    [
      {
        "version": "v0.9",
        "createSurface": {
          "surfaceId": "main",
          "catalogId": "https://a2ui.org/specification/v0_9/catalogs/basic/catalog.json"
        }
      },
      {
        "version": "v0.9",
        "updateComponents": {
          "surfaceId": "main",
          "components": [
            {"id": "root", "component": "Column", "children": ["child1", "child2"]},
            {"id": "child1", "component": "Text", "text": "1"},
            {"id": "child1", "component": "Text", "text": "2"}
          ]
        }
      }
    ]
    </a2ui-json>
    """
    state = TaskState(
        model=ModelName("mock/model"),
        sample_id=1,
        epoch=1,
        input="test",
        messages=[],
        output=ModelOutput(model="mock/model", completion=payload),
        metadata={"catalog": str(CATALOG_PATH)},
    )
    score = await scorer(state, Target(""))
    assert score is not None
    assert score.explanation is not None
    assert score.value == 0.0
    assert "Duplicate component ID" in score.explanation


@pytest.mark.asyncio
async def test_scorer_broken_relationship() -> None:
    scorer = stage1_schema_scorer(version="0.9.1")
    payload = """
    <a2ui-json>
    [
      {
        "version": "v0.9",
        "createSurface": {
          "surfaceId": "main",
          "catalogId": "https://a2ui.org/specification/v0_9/catalogs/basic/catalog.json"
        }
      },
      {
        "version": "v0.9",
        "updateComponents": {
          "surfaceId": "main",
          "components": [
            {"id": "root", "component": "Column", "children": ["child1", "missing-child"]},
            {"id": "child1", "component": "Text", "text": "1"}
          ]
        }
      }
    ]
    </a2ui-json>
    """
    state = TaskState(
        model=ModelName("mock/model"),
        sample_id=1,
        epoch=1,
        input="test",
        messages=[],
        output=ModelOutput(model="mock/model", completion=payload),
        metadata={"catalog": str(CATALOG_PATH)},
    )
    score = await scorer(state, Target(""))
    assert score is not None
    assert score.explanation is not None
    assert score.value == 0.0
    assert "references non-existent component" in score.explanation


@pytest.mark.asyncio
async def test_scorer_circular_reference() -> None:
    scorer = stage1_schema_scorer(version="0.9.1")
    payload = """
    <a2ui-json>
    [
      {
        "version": "v0.9",
        "createSurface": {
          "surfaceId": "main",
          "catalogId": "https://a2ui.org/specification/v0_9/catalogs/basic/catalog.json"
        }
      },
      {
        "version": "v0.9",
        "updateComponents": {
          "surfaceId": "main",
          "components": [
            {"id": "root", "component": "Column", "children": ["nodeA"]},
            {"id": "nodeA", "component": "Row", "children": ["nodeB"]},
            {"id": "nodeB", "component": "Row", "children": ["nodeA"]}
          ]
        }
      }
    ]
    </a2ui-json>
    """
    state = TaskState(
        model=ModelName("mock/model"),
        sample_id=1,
        epoch=1,
        input="test",
        messages=[],
        output=ModelOutput(model="mock/model", completion=payload),
        metadata={"catalog": str(CATALOG_PATH)},
    )
    score = await scorer(state, Target(""))
    assert score is not None
    assert score.explanation is not None
    assert score.value == 0.0
    assert "Circular reference detected" in score.explanation


class _RecordingRunner:
    """Fake runner that records calls and fails strict validation on demand."""

    def __init__(self, error: Exception | None = None) -> None:
        self.error = error
        self.calls: list[dict[str, Any]] = []

    def __call__(
        self,
        format_name: str,
        version: str,
        resolved_catalog_path: str,
        surface_id: str,
        completion: str,
        timeout_sec: float = DEFAULT_PARSE_TIMEOUT_SEC,
        require_complete_tags: bool = False,
        *,
        validate: bool = True,
        options: RunnerOptions | None = None,
    ) -> dict[str, Any]:
        self.calls.append({
            "timeout_sec": timeout_sec,
            "validate": validate,
            "options": options,
        })
        if validate and self.error is not None:
            raise self.error
        return {"compiled_jsons": [{"version": "v0.9.1"}], "parts": []}


def _state_with_completion(
    completion: str, metadata: dict[str, Any] | None = None
) -> TaskState:
    return TaskState(
        model=ModelName("mock/model"),
        sample_id=1,
        epoch=1,
        input="test",
        messages=[],
        output=ModelOutput(model="mock/model", completion=completion),
        metadata={"catalog": str(CATALOG_PATH_V091), **(metadata or {})},
    )


@pytest.mark.asyncio
async def test_scorer_uses_default_timeout() -> None:
    runner = _RecordingRunner()
    with patch("a2ui_eval.scorers.parse_and_validate", side_effect=runner):
        score = await stage1_schema_scorer(version="0.9.1")(
            _state_with_completion("<a2ui-json>[]</a2ui-json>"), Target("")
        )
    assert score is not None
    assert score.value == 1.0
    assert [(c["timeout_sec"], c["validate"]) for c in runner.calls] == [
        (DEFAULT_PARSE_TIMEOUT_SEC, True)
    ]


@pytest.mark.asyncio
async def test_scorer_passes_runner_options_from_metadata() -> None:
    runner = _RecordingRunner()
    state = _state_with_completion(
        "<a2ui-json>[]</a2ui-json>",
        {"allowed_messages": ["updateDataModel"], "stream_chunk_size": 7},
    )
    with patch("a2ui_eval.scorers.parse_and_validate", side_effect=runner):
        await stage1_schema_scorer(version="0.9.1")(state, Target(""))
    options = runner.calls[0]["options"]
    assert isinstance(options, RunnerOptions)
    assert options.allowed_messages == ("updateDataModel",)
    assert options.stream_chunk_size == 7
    assert options.catalogs[0].path == str(CATALOG_PATH_V091)


@pytest.mark.asyncio
async def test_scorer_answer_is_compiled_json_on_validation_failure() -> None:
    runner = _RecordingRunner(error=ValueError("Component 'root' is missing"))
    with patch("a2ui_eval.scorers.parse_and_validate", side_effect=runner):
        score = await stage1_schema_scorer(version="0.9.1")(
            _state_with_completion("<a2ui-json>[...]</a2ui-json>"), Target("")
        )
    assert score is not None
    assert score.value == 0.0
    assert score.explanation == "Component 'root' is missing"
    assert score.answer is not None
    assert json.loads(score.answer) == [{"version": "v0.9.1"}]
    assert [c["validate"] for c in runner.calls] == [True, False]


@pytest.mark.asyncio
async def test_scorer_answer_is_raw_completion_when_parsing_fails() -> None:
    scorer = stage1_schema_scorer(version="0.9.1")
    score = await scorer(_state_with_completion("invalid json"), Target(""))
    assert score is not None
    assert score.value == 0.0
    assert score.answer == "invalid json"


@pytest.mark.asyncio
async def test_scorer_skips_parse_retry_after_timeout() -> None:
    runner = _RecordingRunner(error=TimeoutError("timed out"))
    with patch("a2ui_eval.scorers.parse_and_validate", side_effect=runner):
        score = await stage1_schema_scorer(version="0.9.1")(
            _state_with_completion("<a2ui-json>[]</a2ui-json>"), Target("")
        )
    assert score is not None
    assert score.value == 0.0
    assert score.answer == "<a2ui-json>[]</a2ui-json>"
    assert len(runner.calls) == 1


# --- Stage 2: deterministic assertions ------------------------------------

_STAGE2_MESSAGES: list[dict[str, Any]] = [
    {
        "version": "v0.9",
        "createSurface": {
            "surfaceId": "main",
            "catalogId": "https://a2ui.org/catalogs/basic",
        },
    },
    {
        "version": "v0.9",
        "updateComponents": {
            "surfaceId": "main",
            "components": [
                {
                    "id": "root",
                    "component": "Column",
                    "children": ["date", "go"],
                },
                {
                    "id": "date",
                    "component": "DateTimeInput",
                    "value": {"path": "/booking/date"},
                },
                {
                    "id": "go",
                    "component": "Button",
                    "child": "label",
                    "action": {"event": {"name": "submit_booking"}},
                },
                {
                    "id": "label",
                    "component": "Text",
                    "text": {"@path": "/labels/go"},
                },
            ],
        },
    },
    {
        "version": "v0.9",
        "updateDataModel": {
            "surfaceId": "main",
            "path": "/booking",
            "value": {},
        },
    },
]


def test_stage2_all_assertions_pass() -> None:
    assertions = {
        "required_components": ["Button", "DateTimeInput"],
        "forbidden_components": ["Image"],
        "required_bindings": ["/booking/date", "/labels/go", "/booking"],
        "required_actions": ["submit_booking"],
        "message_types": ["createSurface", "updateComponents", "updateDataModel"],
        "catalog_ids": ["https://a2ui.org/catalogs/basic"],
    }
    assert evaluate_stage2_assertions(_STAGE2_MESSAGES, assertions) == []


def test_stage2_empty_assertions_pass() -> None:
    assert evaluate_stage2_assertions(_STAGE2_MESSAGES, {}) == []
    assert evaluate_stage2_assertions([], {"required_components": []}) == []


@pytest.mark.parametrize(
    "assertions, expected",
    [
        (
            {"required_components": ["Button", "Slider"]},
            "Missing required components: Slider",
        ),
        (
            {"forbidden_components": ["Text", "Image"]},
            "Forbidden components present: Text",
        ),
        (
            {"required_bindings": ["/booking/date", "/missing"]},
            "Missing required bindings: /missing",
        ),
        (
            {"required_actions": ["cancel"]},
            "Missing required actions: cancel",
        ),
        (
            {"message_types": ["createSurface", "updateComponents"]},
            (
                "Unexpected message types: updateDataModel"
                " (allowed: createSurface, updateComponents)"
            ),
        ),
        (
            {"catalog_ids": ["https://example.com/other"]},
            "Missing required catalog ids: https://example.com/other",
        ),
    ],
)
def test_stage2_each_failure_kind(assertions: dict[str, Any], expected: str) -> None:
    assert evaluate_stage2_assertions(_STAGE2_MESSAGES, assertions) == [expected]


def test_stage2_reports_every_failed_field() -> None:
    failures = evaluate_stage2_assertions(
        _STAGE2_MESSAGES,
        {"required_components": ["Slider"], "required_actions": ["cancel"]},
    )
    assert len(failures) == 2


def test_stage2_recognises_alternative_shapes() -> None:
    messages = [{
        "version": "1.0",
        "updateComponents": {
            "surfaceId": "main",
            "components": [{
                "id": "root",
                "component": "Button",
                "catalogId": "custom",
                "action": {"@call": "openUrl"},
                "label": '{"path": "/cta"}',
                "child": {
                    "component": "Text",
                    "action": {"functionCall": {"call": "noop"}},
                },
            }],
        },
    }]
    failures = evaluate_stage2_assertions(
        messages,
        {
            "required_components": ["Button", "Text"],
            "required_actions": ["openUrl", "noop"],
            "required_bindings": ["/cta"],
            "catalog_ids": ["custom"],
        },
    )
    assert failures == []


# --- stage1/stage2: Stage 1 reuse and Stage 2 gating -----------------------


@pytest.mark.asyncio
async def test_scorer_reuses_compiled_messages_without_calling_runner() -> None:
    runner = _RecordingRunner()
    state = _state_with_completion(
        "<a2ui-json>[]</a2ui-json>", {"compiled_messages": _STAGE2_MESSAGES}
    )
    with patch("a2ui_eval.scorers.parse_and_validate", side_effect=runner):
        s1 = await stage1_schema_scorer(version="0.9.1")(state, Target(""))
        s2 = await stage2_assertions_scorer()(state, Target(""))
    assert runner.calls == []
    assert s1 is not None and s1.value == 1.0
    assert s1.answer is not None and json.loads(s1.answer) == _STAGE2_MESSAGES
    assert state.metadata[STAGE1_PASSED_KEY] is True
    assert s2 is not None and s2.value == 1.0
    assert state.metadata[STAGE12_PASSED_KEY] is True


@pytest.mark.asyncio
async def test_scorer_runs_stage2_on_compiled_messages() -> None:
    state = _state_with_completion(
        "<a2ui-json>[]</a2ui-json>",
        {
            "compiled_messages": _STAGE2_MESSAGES,
            "assertions": {"required_components": ["Slider"]},
        },
    )
    runner = _RecordingRunner()
    with patch("a2ui_eval.scorers.parse_and_validate", side_effect=runner):
        s1 = await stage1_schema_scorer(version="0.9.1")(state, Target(""))
        s2 = await stage2_assertions_scorer()(state, Target(""))
    assert runner.calls == []
    assert s1 is not None and s1.value == 1.0
    assert s2 is not None and s2.value == 0.0
    assert s2.explanation is not None
    assert "Stage 2 assertions failed" in s2.explanation
    assert "Missing required components: Slider" in s2.explanation
    assert state.metadata[STAGE12_PASSED_KEY] is False


@pytest.mark.asyncio
async def test_scorer_runs_stage2_after_runner_validation() -> None:
    runner = _RecordingRunner()
    state = _state_with_completion(
        "<a2ui-json>[]</a2ui-json>",
        {"assertions": {"message_types": ["createSurface"]}},
    )
    with patch("a2ui_eval.scorers.parse_and_validate", side_effect=runner):
        s1 = await stage1_schema_scorer(version="0.9.1")(state, Target(""))
        s2 = await stage2_assertions_scorer()(state, Target(""))
    assert len(runner.calls) == 1
    assert s1 is not None and s1.value == 1.0
    assert s2 is not None and s2.value == 1.0
    assert s2.explanation == "Stage 2 assertions passed"
    assert state.metadata[STAGE12_PASSED_KEY] is True


@pytest.mark.asyncio
async def test_scorer_marks_stage1_failure_in_metadata() -> None:
    runner = _RecordingRunner(error=ValueError("bad payload"))
    state = _state_with_completion("<a2ui-json>[]</a2ui-json>")
    with patch("a2ui_eval.scorers.parse_and_validate", side_effect=runner):
        s1 = await stage1_schema_scorer(version="0.9.1")(state, Target(""))
        s2 = await stage2_assertions_scorer()(state, Target(""))
    assert s1 is not None and s1.value == 0.0
    assert state.metadata[STAGE1_PASSED_KEY] is False
    assert s2 is not None and s2.value == 0.0
    assert state.metadata[STAGE12_PASSED_KEY] is False


@pytest.mark.asyncio
async def test_scorer_marks_solver_failure_in_metadata() -> None:
    state = _state_with_completion("Compilation/validation failed: nope")
    s1 = await stage1_schema_scorer(version="0.9.1")(state, Target(""))
    s2 = await stage2_assertions_scorer()(state, Target(""))
    assert s1 is not None and s1.value == 0.0
    assert s1.explanation == "Compilation/validation failed: nope"
    assert s2 is not None and s2.value == 0.0
    assert state.metadata[STAGE12_PASSED_KEY] is False


@pytest.mark.asyncio
async def test_scorer_preserves_multiline_solver_failure_explanation() -> None:
    state = _state_with_completion(
        "Compilation/validation failed: Invalid A2UI message payload: 1 validation"
        " error\n0.CreateSurfaceMessage.createSurface.catalogId\n  Field"
        " required\nTraceback (most recent call last):\n  File 'runner.py', line 1, in"
        " <module>\nRaw output:\n<a2ui-json>[]</a2ui-json>"
    )
    score = await stage1_schema_scorer(version="0.9.1")(state, Target(""))
    assert score is not None
    assert score.value == 0.0
    assert score.explanation == (
        "Compilation/validation failed: Invalid A2UI message payload: 1 validation"
        " error\n0.CreateSurfaceMessage.createSurface.catalogId\n  Field required"
    )


@pytest.mark.asyncio
async def test_scorer_solver_failure_with_empty_error_omits_raw_output() -> None:
    state = _state_with_completion(
        "Compilation/validation failed: \nRaw output:\n<a2ui-json>[]</a2ui-json>"
    )
    score = await stage1_schema_scorer(version="0.9.1")(state, Target(""))
    assert score is not None
    assert score.value == 0.0
    assert score.explanation == "Compilation/validation failed:"


# --- stage3_rubric_judge: Stage 3 gating -----------------------------------


@pytest.mark.asyncio
async def test_judge_skipped_when_stage12_failed() -> None:
    state = _state_with_completion("anything", {STAGE12_PASSED_KEY: False})
    with patch("a2ui_eval.scorers.get_model") as get_model_mock:
        score = await stage3_rubric_judge(model="mock/judge")(state, Target(""))
    get_model_mock.assert_not_called()
    assert score is not None
    assert score.value == 0.0
    assert score.explanation == "Skipped LLM judge because Stage 1/2 validation failed."


@pytest.mark.asyncio
async def test_judge_runs_when_stage12_passed() -> None:
    state = _state_with_completion("anything", {STAGE12_PASSED_KEY: True})
    fake_model = MagicMock()
    fake_model.generate = AsyncMock(
        return_value=MagicMock(
            completion=json.dumps({
                "criteria": [{"id": "target_intent", "pass": True, "reasoning": "ok"}],
                "overall_pass": True,
            })
        )
    )
    with patch("a2ui_eval.scorers.get_model", return_value=fake_model):
        score = await stage3_rubric_judge(model="mock/judge")(state, Target("ok"))
    fake_model.generate.assert_awaited_once()
    assert score is not None
    assert score.value == 1.0
    assert "evaluation_duration_seconds" in state.metadata
    assert state.metadata["evaluation_input_tokens"] == 0


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "stage12, expected",
    [(True, 1.0), (None, 1.0), (False, 0.0)],
)
async def test_no_judge_mode_never_calls_model(
    stage12: bool | None, expected: float
) -> None:
    metadata = {} if stage12 is None else {STAGE12_PASSED_KEY: stage12}
    state = _state_with_completion("anything", metadata)
    with patch("a2ui_eval.scorers.get_model") as get_model_mock:
        score = await stage3_rubric_judge(no_judge=True)(state, Target(""))
    get_model_mock.assert_not_called()
    assert score is not None
    assert score.value == expected
    assert score.explanation is not None
    assert score.explanation.startswith("Skipped LLM judge")


def test_stage2_written_data_paths_count_as_bindings() -> None:
    """Data written inline or via updateDataModel satisfies required_bindings."""
    folded = [{
        "version": "1.0",
        "createSurface": {
            "surfaceId": "main",
            "catalogId": "cat",
            "dataModel": {
                "products": {"p1": {"id": "p1"}},
                "user": {"name": "John", "email": "j@x", "event": {"name": "n"}},
            },
        },
    }]
    written = [{
        "version": "1.0",
        "updateDataModel": {
            "surfaceId": "main",
            "path": "/user",
            "value": {"name": "J", "email": "e", "component": "Text"},
        },
    }]
    wanted = {"required_bindings": ["/products", "/user/name", "/user/email"]}
    assert evaluate_stage2_assertions(folded, wanted) == []
    assert (
        evaluate_stage2_assertions(
            written, {"required_bindings": ["/user", "/user/name", "/user/email"]}
        )
        == []
    )
    assert evaluate_stage2_assertions(folded, {"required_actions": ["n"]}) == [
        "Missing required actions: n"
    ]
    assert evaluate_stage2_assertions(written, {"required_components": ["Text"]}) == [
        "Missing required components: Text"
    ]


def test_stage2_written_paths_use_json_pointer_tokens() -> None:
    messages = [
        {
            "version": "1.0",
            "createSurface": {
                "surfaceId": "main",
                "catalogId": "cat",
                "dataModel": {"items": [{"a/b~1": "A"}, {"name": "B"}]},
            },
        },
        {
            "version": "1.0",
            "updateDataModel": {
                "surfaceId": "main",
                "path": "/cart~1id",
                "value": [[{"sku": "C"}]],
            },
        },
    ]
    paths = ["/items/0", "/items/0/a~1b~01", "/items/1/name", "/cart~1id/0/0/sku"]
    assert evaluate_stage2_assertions(messages, {"required_bindings": paths}) == []
    for missing in ("/items/0/a/b~1", "/items/0/name", "/items/2"):
        assert evaluate_stage2_assertions(
            messages, {"required_bindings": [missing]}
        ) == [f"Missing required bindings: {missing}"]


def test_stage2_semantic_predicates() -> None:
    messages = [{
        "version": "1.0",
        "createSurface": {
            "surfaceId": "main",
            "catalogId": (
                "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json"
            ),
            "components": [
                {"id": "root", "component": "Column", "children": ["title", "btn"]},
                {"id": "title", "component": "Text", "text": "Invoice   INV-2048"},
                {
                    "id": "btn",
                    "component": "Button",
                    "child": "btn_txt",
                    "action": {"event": {"name": "download"}},
                },
                {"id": "btn_txt", "component": "Text", "text": "Download"},
            ],
            "dataModel": {"customer": "Acme Corp", "amount": "$1,500.00"},
        },
    }]
    assert (
        evaluate_stage2_assertions(
            messages,
            {
                "requires_any_component": [["Button", "ChoicePicker"]],
                "requires_action": True,
                "required_data_values": ["invoice inv-2048", "acme corp", "$1,500.00"],
            },
        )
        == []
    )
    failures = evaluate_stage2_assertions(
        messages,
        {
            "requires_any_component": [["Slider", "CheckBox"]],
            "required_data_values": ["missing-val"],
        },
    )
    assert len(failures) == 2
    assert "Slider" in failures[0]
    assert "missing-val" in failures[1]


@pytest.mark.asyncio
async def test_stage1_expect_no_ui_and_subagent_flag() -> None:
    from a2ui_eval.scorers import (
        STAGE1_PASSED_KEY,
        SUBAGENT_TOOL_CALLED_KEY,
        stage1_schema_scorer,
        stage2_assertions_scorer,
    )

    s1 = stage1_schema_scorer(version="1.0")
    s2 = stage2_assertions_scorer()

    plain_state = _state_with_completion(
        "The capital of France is Paris.",
        metadata={
            "catalog": "catalogs/basic/v1/catalog.json",
            "assertions": {"expect_no_ui": True},
        },
    )
    res1 = await s1(plain_state, Target("Plain text answer"))
    assert res1.value == 1.0
    assert plain_state.metadata[STAGE1_PASSED_KEY] is True
    res2 = await s2(plain_state, Target("Plain text answer"))
    assert res2.value == 1.0

    bad_block_state = _state_with_completion(
        "Here it is:\n<a2ui>\nroot = Text('Paris')\n</a2ui>",
        metadata={
            "catalog": "catalogs/basic/v1/catalog.json",
            "assertions": {"expect_no_ui": True},
        },
    )
    res_bad = await s1(bad_block_state, Target("Plain text answer"))
    assert res_bad.value == 0.0

    called_tool_state = _state_with_completion(
        "Plain text fallback after specialist error.",
        metadata={
            "catalog": "catalogs/basic/v1/catalog.json",
            "assertions": {"expect_no_ui": True},
            SUBAGENT_TOOL_CALLED_KEY: True,
        },
    )
    res_tool = await s1(called_tool_state, Target("Plain text answer"))
    assert res_tool.value == 0.0


@pytest.mark.asyncio
async def test_stage3_rubric_judge_retries_and_returns_noanswer() -> None:
    from unittest.mock import AsyncMock, MagicMock, patch

    from inspect_ai.scorer import NOANSWER

    from a2ui_eval.scorers import STAGE12_PASSED_KEY, stage3_rubric_judge

    state = _state_with_completion(
        "ok",
        metadata={
            STAGE12_PASSED_KEY: True,
            "compiled_messages": [
                {"version": "1.0", "createSurface": {"surfaceId": "main"}}
            ],
            "rubric_criteria": [{"id": "c1", "check": "Shows title"}],
        },
    )
    seen_roles: list[list[str]] = []

    async def fake_generate(msgs: list) -> MagicMock:
        seen_roles.append([m.role for m in msgs])
        return MagicMock(
            completion="not json" if len(seen_roles) == 1 else "still not json"
        )

    fake_model = MagicMock()
    fake_model.generate = AsyncMock(side_effect=fake_generate)
    with patch("a2ui_eval.scorers.get_model", return_value=fake_model):
        scorer_fn = stage3_rubric_judge(model="google/gemini-3.6-flash")
        score = await scorer_fn(state, Target("fallback"))

    assert fake_model.generate.call_count == 2
    assert seen_roles == [
        ["system", "user"],
        ["system", "user", "assistant", "user"],
    ]
    assert score.value == NOANSWER
    assert score.metadata["judge_parse_error"] is True


def test_stage2_currency_numeric_and_mutated_keys_and_root_update() -> None:
    messages = [
        {
            "version": "1.0",
            "updateDataModel": {
                "surfaceId": "main",
                "value": {"price": 199, "fee": 129.99},
            },
        },
        {
            "version": "1.0",
            "updateComponents": {
                "surfaceId": "main",
                "components": [
                    {"id": "root", "component": "Text", "content": "Keychron Q1 Pro"}
                ],
            },
        },
    ]
    assert (
        evaluate_stage2_assertions(
            messages,
            {"required_data_values": ["$199", "$129.99", "Keychron Q1 Pro"]},
        )
        == []
    )


def test_classify_stage1_failure_sdk_messages() -> None:
    from a2ui_eval.scorers import (
        classify_stage1_failure,
        classify_stage1_subbucket,
    )

    assert classify_stage1_failure("Surface main already exists.") == "lifecycle"
    assert classify_stage1_failure("Component with id 'x' already exists.") == "graph"
    assert (
        classify_stage1_failure("Component 'extra' is not reachable from 'root'")
        == "graph"
    )
    assert (
        classify_stage1_failure(
            "Self-reference detected: Component 'root' references itself"
        )
        == "graph"
    )
    assert (
        classify_stage1_failure(
            "Validation failed for component 'Widget': Unrecognized component type"
        )
        == "schema"
    )
    assert (
        classify_stage1_failure(
            "Invalid A2UI message payload: DeleteSurfaceMessage surfaceId Field"
            " required"
        )
        == "schema"
    )
    bare_uax31 = "Component id 'hero-card' must be a valid UAX #31 identifier"
    assert classify_stage1_failure(bare_uax31) == "schema"
    assert classify_stage1_subbucket(bare_uax31) == "invalid_identifier"
    assert (
        classify_stage1_failure(
            "Function name 'my-fn' must be a valid UAX #31 identifier"
        )
        == "schema"
    )
    assert classify_stage1_failure("invalid_identifier: hero-card") == "schema"
    assert (
        classify_stage1_subbucket("invalid_identifier: hero-card")
        == "invalid_identifier"
    )
    assert classify_stage1_subbucket("Missing sentinel block") is None
    assert classify_stage1_failure("Missing sentinel block") == "syntax"


@pytest.mark.asyncio
async def test_stage1_records_invalid_identifier_subbucket() -> None:
    state = _state_with_completion(
        "Compilation/validation failed: Component id 'hero-card' must be a valid"
        " UAX #31 identifier"
    )
    score = await stage1_schema_scorer(version="1.0")(state, Target(""))
    assert score is not None
    assert score.value == 0.0
    assert state.metadata["stage1_failure_category"] == "schema"
    assert state.metadata["stage1_failure_subbucket"] == "invalid_identifier"
    assert score.metadata is not None
    assert score.metadata["stage1_failure_subbucket"] == "invalid_identifier"


def test_parse_judge_json_checks_expected_ids_and_fences() -> None:
    from a2ui_eval.scorers import _parse_judge_json

    raw_with_fence_in_reason = json.dumps({
        "criteria": [
            {"id": "c1", "pass": True, "reason": "Contained ```json\n{}\n```"},
            {"id": "c2", "pass": True, "reason": "ok"},
        ]
    })
    assert (
        _parse_judge_json(raw_with_fence_in_reason, expected_ids={"c1", "c2"})
        is not None
    )
    assert (
        _parse_judge_json(
            json.dumps({"criteria": [{"id": "c1", "pass": True}]}),
            expected_ids={"c1", "c2"},
        )
        is None
    )
    assert _parse_judge_json(json.dumps({"criteria": []})) is None


@pytest.mark.asyncio
async def test_stage3_score_all_with_no_judge_does_not_false_pass() -> None:
    from a2ui_eval.scorers import STAGE12_PASSED_KEY, stage3_rubric_judge

    state = _state_with_completion("bad", metadata={STAGE12_PASSED_KEY: False})
    scorer_fn = stage3_rubric_judge(
        model="google/gemini-3.6-flash", no_judge=True, score_all=True
    )
    res = await scorer_fn(state, Target("t"))
    assert res.value == 0.0

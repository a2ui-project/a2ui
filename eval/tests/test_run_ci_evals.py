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

"""Unit tests for run_ci_evals.py."""

import argparse
import os
from pathlib import Path
import subprocess
import sys
from typing import Any

import pytest

# Add bin directory to path to import run_ci_evals
sys.path.append(os.path.abspath(os.path.join(os.path.dirname(__file__), "../bin")))
from report_evals import (
    extract_accuracy,
    extract_run_labels,
    generate_markdown_summary,
    print_results_summary,
)
from run_ci_evals import build_main_command, check_threshold


def test_extract_accuracy_valid() -> None:
    log_data: dict[str, Any] = {
        "results": {"scores": [{"metrics": {"accuracy": {"value": 0.85}}}]}
    }
    assert extract_accuracy(log_data) == 0.85


def test_extract_accuracy_no_scores() -> None:
    log_data: dict[str, Any] = {"results": {}}
    with pytest.raises(ValueError, match="No scores found"):
        extract_accuracy(log_data)


def test_extract_accuracy_no_accuracy() -> None:
    log_data: dict[str, Any] = {"results": {"scores": [{"metrics": {}}]}}
    with pytest.raises(ValueError, match="Could not find accuracy"):
        extract_accuracy(log_data)


def test_extract_accuracy_null_accuracy() -> None:
    log_data: dict[str, Any] = {
        "results": {"scores": [{"metrics": {"accuracy": None}}]}
    }
    with pytest.raises(ValueError, match="Could not find accuracy"):
        extract_accuracy(log_data)


def test_check_threshold_pass() -> None:
    assert check_threshold(85.0, 80.0) is True
    assert check_threshold(80.0, 80.0) is True


def test_check_threshold_fail() -> None:
    assert check_threshold(75.0, 80.0) is False


def test_build_main_command_default() -> None:
    args = argparse.Namespace(
        model="google/gemini-3.6-flash",
        max_samples=100,
        grading_model="google/gemini-3.6-flash",
    )
    seed = "20260507"
    cmd = build_main_command(args, seed)
    assert cmd == [
        "uv",
        "run",
        "python",
        "main.py",
        "--model",
        "google/gemini-3.6-flash",
        "--sample-shuffle",
        seed,
        "--log-dir",
        f"logs/{seed}",
        "--max-retries",
        "10",
        "--grading-model",
        "google/gemini-3.6-flash",
        "--limit",
        "100",
    ]


def test_build_main_command_no_limit() -> None:
    args = argparse.Namespace(
        model="google/gemini-3.6-flash",
        max_samples=0,
        grading_model="google/gemini-3.6-flash",
    )
    seed = "20260507"
    cmd = build_main_command(args, seed)
    assert "--limit" not in cmd


def test_build_main_command_with_version() -> None:
    args = argparse.Namespace(
        model="google/gemini-3.6-flash",
        max_samples=10,
        grading_model="google/gemini-3.6-flash",
        version="0.9.1",
    )
    cmd = build_main_command(args, "20260507")
    assert cmd[cmd.index("--version") + 1] == "0.9.1"


def test_build_main_command_omits_version_by_default() -> None:
    args = argparse.Namespace(
        model="google/gemini-3.6-flash",
        max_samples=10,
        grading_model="google/gemini-3.6-flash",
        version=None,
    )
    assert "--version" not in build_main_command(args, "20260507")


def test_extract_run_labels_prefers_task_metadata() -> None:
    log_data: dict[str, Any] = {
        "eval": {
            "task_args": {"strategy": "direct"},
            "metadata": {"version": "1.0", "strategy": "direct"},
        }
    }
    assert extract_run_labels(log_data) == {
        "version": "1.0",
        "strategy": "direct",
    }


def test_extract_run_labels_falls_back_to_task_args() -> None:
    log_data: dict[str, Any] = {"eval": {"task_args": {"strategy": "express"}}}
    assert extract_run_labels(log_data) == {
        "version": None,
        "strategy": "express",
    }


def _log_for(version: str, strategy: str) -> dict[str, Any]:
    return {
        "eval": {
            "task": "a2ui_eval",
            "model": "test_model",
            "metadata": {"version": version, "strategy": strategy},
        },
        "samples": [],
    }


def test_generate_markdown_summary_shows_version_and_strategy() -> None:
    summary = generate_markdown_summary(_log_for("0.9.1", "express"), 95.0, 90.0)
    assert (
        "### Evaluation Summary: a2ui_eval (version=0.9.1, strategy=express)" in summary
    )
    assert "- **Protocol Version**: `0.9.1`" in summary
    assert "- **Strategy**: `express`" in summary


def test_generate_markdown_summary_headings_differ_per_run() -> None:
    runs = [
        (version, strategy)
        for version in ("0.9.1", "1.0")
        for strategy in ("direct", "express")
    ]
    headings = {
        generate_markdown_summary(_log_for(*run), 100.0, 90.0).splitlines()[0]
        for run in runs
    }
    assert len(headings) == len(runs)


def test_print_results_summary_shows_run_labels(
    capsys: pytest.CaptureFixture[str],
) -> None:
    print_results_summary(_log_for("1.0", "direct"))
    assert "Run: version=1.0, strategy=direct" in capsys.readouterr().out


def test_print_results_summary_valid(
    capsys: pytest.CaptureFixture[str],
) -> None:
    log_data: dict[str, Any] = {
        "samples": [
            {
                "id": 1,
                "metadata": {
                    "name": "test_task",
                    "inference_duration_seconds": 5.0,
                },
                "scores": {
                    "a2ui_scorer": {"value": 1.0, "explanation": "Perfect"},
                    "measured_model_graded_qa": {
                        "value": "C",
                        "explanation": "Correct",
                    },
                },
                "events": [],
            },
            {
                "id": 2,
                "metadata": {
                    "name": "test_task_2",
                    "inference_duration_seconds": 10.0,
                },
                "scores": {
                    "a2ui_scorer": {"value": 1.0, "explanation": "Perfect"},
                    "measured_model_graded_qa": {
                        "value": "C",
                        "explanation": "Correct",
                    },
                },
                "events": [],
            },
        ]
    }
    print_results_summary(log_data)
    captured = capsys.readouterr()
    assert (
        "test_task                 | Algorithmic: PASS | Judging: C    | Inference"
        " Time: 5.00s"
        in captured.out
    )
    assert (
        "test_task_2               | Algorithmic: PASS | Judging: C    | Inference"
        " Time: 10.00s"
        in captured.out
    )
    assert "Inference Time - Average: 7.50s | Median: 7.50s" in captured.out


def test_print_results_summary_fail(capsys: pytest.CaptureFixture[str]) -> None:
    log_data: dict[str, Any] = {
        "samples": [{
            "id": 2,
            "metadata": {"name": "fail_task"},
            "scores": {
                "a2ui_scorer": {"value": 0.0, "explanation": "Missing component"},
                "measured_model_graded_qa": {
                    "value": "I",
                    "explanation": "Incorrect",
                },
            },
            "events": [],
        }]
    }
    print_results_summary(log_data)
    captured = capsys.readouterr()
    assert (
        "fail_task                 | Algorithmic: FAIL | Judging: I    | Inference"
        " Time: N/A"
        in captured.out
    )
    assert "  [Algorithmic Failure Reason]:" in captured.out
    assert "    Missing component" in captured.out
    assert "  [Judging Failure Reason (Grade I)]:" in captured.out
    assert "    Incorrect" in captured.out


def test_generate_markdown_summary_valid() -> None:
    log_data: dict[str, Any] = {
        "eval": {"task": "test_task", "model": "test_model"},
        "samples": [{
            "id": 1,
            "metadata": {"name": "sample_1", "inference_duration_seconds": 5.0},
            "scores": {
                "a2ui_scorer": {"value": 1.0, "explanation": "Perfect"},
                "measured_model_graded_qa": {
                    "value": "C",
                    "explanation": "Correct",
                },
            },
        }],
    }
    summary = generate_markdown_summary(log_data, 100.0, 90.0)
    assert "### Evaluation Summary: test_task" in summary
    assert "- **Status**: PASS" in summary
    assert "- **Model**: `test_model`" in summary
    assert "- **Pass Percentage**: `100.00%` (Threshold: `90.00%`)" in summary
    assert "| sample_1 | PASS | C | 5.00s | PASS |" in summary
    assert "#### Failure Details" not in summary


def test_generate_markdown_summary_fail() -> None:
    log_data: dict[str, Any] = {
        "eval": {"task": "test_task", "model": "test_model"},
        "samples": [{
            "id": 2,
            "metadata": {"name": "sample_2", "inference_duration_seconds": 10.0},
            "scores": {
                "a2ui_scorer": {
                    "value": 0.0,
                    "explanation": "Missing components\nSecond line error",
                },
                "measured_model_graded_qa": {
                    "value": "I",
                    "explanation": "Incomplete",
                },
            },
        }],
    }
    summary = generate_markdown_summary(log_data, 0.0, 90.0)
    assert "### Evaluation Summary: test_task" in summary
    assert "- **Status**: FAIL" in summary
    assert "| sample_2 | FAIL | I | 10.00s | FAIL |" in summary
    assert "#### Failure Details" in summary
    assert "##### sample_2" in summary
    assert "- **Algorithmic Failure Reason**:" in summary
    assert "  > Missing components" in summary
    assert "  > Second line error" in summary
    assert "- **Judging Failure Reason (Grade I)**:" in summary
    assert "  > Incomplete" in summary


def test_build_main_command_forwards_tier_and_judge_flags() -> None:
    args = argparse.Namespace(
        model="google/gemini-3.6-flash",
        max_samples=0,
        grading_model="google/gemini-3.6-flash",
        tier="smoke",
        no_judge=True,
        max_validation_retries=2,
    )
    cmd = build_main_command(args, "20260507")
    assert cmd[cmd.index("--tier") + 1] == "smoke"
    assert "--no-judge" in cmd
    assert cmd[cmd.index("--max-validation-retries") + 1] == "2"
    assert "--tags" not in cmd


def test_build_main_command_forwards_tags() -> None:
    args = argparse.Namespace(
        model="google/gemini-3.6-flash",
        max_samples=0,
        grading_model="google/gemini-3.6-flash",
        tags="smoke,stateful",
        max_validation_retries=0,
        no_judge=False,
    )
    cmd = build_main_command(args, "20260507")
    assert cmd[cmd.index("--tags") + 1] == "smoke,stateful"
    assert "--max-validation-retries" not in cmd
    assert "--no-judge" not in cmd


def test_build_main_command_omits_new_flags_by_default() -> None:
    args = argparse.Namespace(
        model="google/gemini-3.6-flash",
        max_samples=0,
        grading_model="google/gemini-3.6-flash",
    )
    cmd = build_main_command(args, "20260507")
    for flag in (
        "--tier",
        "--tags",
        "--no-judge",
        "--max-validation-retries",
        "--split",
        "--track",
        "--epochs",
    ):
        assert flag not in cmd


def test_build_main_command_forwards_split_track_and_epochs() -> None:
    args = argparse.Namespace(
        model="google/gemini-3.6-flash",
        max_samples=0,
        grading_model="google/gemini-3.6-flash",
        split="dev",
        track="cuj",
        epochs=3,
    )
    cmd = build_main_command(args, "20260507")
    assert cmd[cmd.index("--split") + 1] == "dev"
    assert cmd[cmd.index("--track") + 1] == "cuj"
    assert cmd[cmd.index("--epochs") + 1] == "3"


def test_generate_markdown_summary_fails_on_stage1_threshold(tmp_path: Any) -> None:
    log_data: dict[str, Any] = {
        "eval": {"task": "test_task", "model": "test_model"},
        "samples": [{
            "id": 1,
            "metadata": {"name": "s1"},
            "scores": {
                "stage1_schema_scorer": {"value": 1.0},
                "stage2_assertions_scorer": {"value": 1.0},
                "stage3_rubric_judge": {"value": 1.0},
            },
        }],
    }
    summary = generate_markdown_summary(
        log_data,
        90.0,
        85.0,
        stage1_percentage=90.0,
        stage1_threshold=95.0,
    )
    assert "- **Status**: FAIL" in summary
    assert "- **Stage 1 Pass Percentage**: `90.00%` (Threshold: `95.00%`)" in summary

    from unittest.mock import MagicMock, patch

    import run_ci_evals

    samples_payload = [
        {
            "id": f"s{i}",
            "metadata": {"name": f"s{i}"},
            "scores": {
                "stage1_schema_scorer": {
                    "value": 1.0 if i < 9 else 0.0,
                    "explanation": "ok" if i < 9 else "SECRET_STAGE1_DETAIL",
                    "metadata": {} if i < 9 else {"stage1_failure_category": "schema"},
                },
                "stage2_assertions_scorer": {
                    "value": 1.0 if i < 9 else 0.0,
                    "explanation": (
                        "ok" if i < 9 else "Missing required data values: SECRET_VAL"
                    ),
                },
                "stage3_rubric_judge": {
                    "value": 1.0 if i < 9 else 0.0,
                    "explanation": (
                        "ok"
                        if i < 9
                        else "Skipped LLM judge because Stage 1/2 validation failed."
                    ),
                },
            },
        }
        for i in range(10)
    ]
    fake_log_data = {"eval": {"task": "ci", "model": "m"}, "samples": samples_payload}

    summary_file = tmp_path / "eval_summary.md"
    fake_bin = tmp_path / "bin" / "run_ci_evals.py"
    fake_bin.parent.mkdir(parents=True, exist_ok=True)
    fake_bin.touch()

    def fake_run(cmd: list[str], **kwargs: Any) -> MagicMock:
        log_dir = Path(cmd[cmd.index("--log-dir") + 1])
        log_dir.mkdir(parents=True, exist_ok=True)
        (log_dir / "run.eval").write_bytes(b"stub")
        return MagicMock(returncode=0)

    prev_cwd = os.getcwd()
    try:
        with (
            patch.object(run_ci_evals, "__file__", str(fake_bin)),
            patch.object(run_ci_evals, "load_log_data", return_value=fake_log_data),
            patch.object(
                sys,
                "argv",
                [
                    "run_ci_evals.py",
                    "--threshold",
                    "85",
                    "--stage1-threshold",
                    "95",
                ],
            ),
            patch.object(subprocess, "run", side_effect=fake_run),
            pytest.raises(SystemExit) as exc_info,
        ):
            run_ci_evals.main()
    finally:
        os.chdir(prev_cwd)
    assert exc_info.value.code == 1
    written = summary_file.read_text(encoding="utf-8")
    assert "- **Status**: FAIL" in written
    assert "- **Stage 1 Pass Percentage**: `90.00%` (Threshold: `95.00%`)" in written
    assert "- `s9`: stage=1, bucket=schema" in written
    assert "SECRET_STAGE1_DETAIL" not in written
    assert "SECRET_VAL" not in written


@pytest.mark.parametrize("returncode", [0, 1])
def test_ci_checks_runner_exit_even_with_passing_log(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, returncode: int
) -> None:
    import run_ci_evals

    def run(cmd: list[str], **kwargs: Any) -> subprocess.CompletedProcess[str]:
        log_dir = Path(cmd[cmd.index("--log-dir") + 1])
        (log_dir / "direct.eval").touch()
        return subprocess.CompletedProcess(cmd, returncode)

    log = _log_for("1.0", "direct")
    log["samples"] = [{
        "id": "s1",
        "scores": {
            "stage1_schema_scorer": {"value": 1.0},
            "stage2_assertions_scorer": {"value": 1.0},
            "stage3_rubric_judge": {"value": 1.0},
        },
    }]
    monkeypatch.chdir(tmp_path)
    monkeypatch.setattr(run_ci_evals, "__file__", str(tmp_path / "bin/run_ci_evals.py"))
    monkeypatch.setattr(run_ci_evals, "load_log_data", lambda _: log)
    monkeypatch.setattr(subprocess, "run", run)
    monkeypatch.setattr(sys, "argv", ["run_ci_evals.py", "--threshold", "85"])

    with pytest.raises(SystemExit) as exc:
        run_ci_evals.main()

    assert exc.value.code == returncode
    summary = (tmp_path / "eval_summary.md").read_text(encoding="utf-8")
    assert "strategy=direct" in summary
    assert ("Results may be incomplete" in summary) == (returncode != 0)

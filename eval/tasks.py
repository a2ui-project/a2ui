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

"""Tasks for A2UI evaluation."""

from __future__ import annotations

# pylint: disable=duplicate-code

from collections.abc import Mapping, Sequence
from typing import Any

from google import genai
from google.genai import errors
from inspect_ai import Task, task
from inspect_ai.dataset import MemoryDataset, Sample
from inspect_ai.scorer import Score, Scorer, Target, scorer
from inspect_ai.solver import TaskState

from a2ui_eval.dataset import load_a2ui_dataset
from a2ui_eval.runner import validate_version
from a2ui_eval.scorers import (
    GRADER_VERSION,
    stage1_schema_scorer,
    stage2_assertions_scorer,
    stage3_rubric_judge,
)
from a2ui_eval.strategies import get_solver


def dataset_protocol_version(dataset_name: str) -> str | None:
    """Returns the protocol version a dataset is pinned to, if any.

    Datasets whose name ends in a version suffix (e.g. 'core_v0_9_1' or
    'cuj_v1_0') only run under that protocol version. Other datasets run under
    any version.

    Args:
        dataset_name: Logical dataset identifier string.

    Returns:
        Pinned protocol version (`'0.9.1'` or `'1.0'`), or `None`.
    """
    if dataset_name.endswith("v0_9_1"):
        return "0.9.1"
    if dataset_name.endswith("v1_0"):
        return "1.0"
    return None


def split_dataset_names(dataset: str | Sequence[str] | None) -> list[str]:
    """Splits a comma-separated dataset string or sequence into dataset names.

    Args:
        dataset: Optional comma-separated string or sequence of dataset names.

    Returns:
        List of trimmed non-empty dataset name strings.
    """
    if not dataset:
        return []
    raw = dataset.split(",") if isinstance(dataset, str) else dataset
    return [name.strip() for name in raw if name.strip()]


def _check_task_inputs(version: str, dataset: str | Sequence[str] | None) -> None:
    """Validates the protocol version and datasets of a task.

    Args:
        version: Target A2UI protocol version string.
        dataset: Optional dataset filter string or sequence of dataset names.

    Raises:
        ValueError: If the protocol version is unsupported, or a requested
            dataset is pinned to a different protocol version.
    """
    norm_version = validate_version(version)
    conflicting = [
        name
        for name in split_dataset_names(dataset)
        if dataset_protocol_version(name) not in (None, norm_version)
    ]
    if conflicting:
        raise ValueError(
            f"Dataset(s) {', '.join(conflicting)} cannot be evaluated with"
            f" protocol version {norm_version}."
        )


@scorer(metrics=[])
def dummy_scorer() -> Scorer:
    """Returns a no-op Inspect AI scorer that always passes."""

    async def score(state: TaskState, target: Target) -> Score:  # pylint: disable=unused-argument
        """Returns a constant passing `Score`."""
        return Score(value=1.0, explanation="Dummy pass")

    return score


def _list_models_task() -> Task:
    """Prints the available Gemini models and returns a no-op task."""
    client = genai.Client()
    print("\nAvailable Gemini Models:")
    try:
        for m in client.models.list():
            print(f"- {m.name}")
    except errors.APIError as e:
        print(f"Error listing models: {e}")

    return Task(
        dataset=MemoryDataset(samples=[Sample(input="dummy", target="dummy")]),
        solver=[],
        scorer=[dummy_scorer()],
    )


def build_task(
    *,
    active_version: str,
    default_catalog_path: str,
    grading_model: str,
    strategy: str,
    dataset: str | Sequence[str] | None,
    tags: str | Sequence[str] | None = None,
    no_judge: bool = False,
    max_validation_retries: int = 0,
    subagent_format: str = "direct_json",
    split: str = "all",
    track: str = "all",
    score_all_stage3: bool = False,
    strategy_options: Mapping[str, Any] | None = None,
    cache_generations: bool = False,
) -> Task:
    """Builds the evaluation task for one protocol version.

    Args:
        active_version: The protocol version ('0.9.1' or '1.0').
        default_catalog_path: Catalog used by samples that name none.
        grading_model: The model used for LLM-as-a-judge grading.
        strategy: The evaluation strategy (a key of `STRATEGIES`).
        dataset: Dataset name(s) to evaluate, or None for all of them.
        tags: Tag(s) a sample must carry to be evaluated (e.g. 'smoke').
        no_judge: Skip the LLM judge and grade on Stage 1 and 2 only.
        max_validation_retries: Validation self-retries per sample (Pass@K).
        subagent_format: Inference format of the `subagent_tool` specialist.
        split: Dataset split filter ('dev', 'held_out', or 'all').
        track: Dataset track filter ('cuj', 'protocol', or 'all').
        score_all_stage3: Run Stage 3 even on samples that failed Stage 1 or 2.
        strategy_options: Optional mapping of strategy-specific configuration
            forwarded to `get_solver`.
        cache_generations: Whether to cache LLM generations across runs.
    """
    _check_task_inputs(active_version, dataset)
    format_name = (
        strategy
        if strategy in ["express", "elemental", "atom", "decision"]
        else "direct_json"
    )
    if strategy == "skill_mode":
        format_name = "express"
    elif strategy == "subagent_tool":
        format_name = subagent_format

    dataset_obj = load_a2ui_dataset(
        dataset=dataset,
        default_catalog_path=default_catalog_path,
        version=active_version,
        format_name=format_name,
        tags=tags,
        split=split,  # type: ignore[arg-type]
        track=track,  # type: ignore[arg-type]
        strategy=strategy,
    )

    return Task(
        dataset=dataset_obj,
        solver=get_solver(
            strategy,
            version=active_version,
            max_validation_retries=max_validation_retries,
            subagent_format=subagent_format,
            strategy_options=strategy_options,
            cache_generations=cache_generations,
        ),
        scorer=[
            stage1_schema_scorer(version=active_version),
            stage2_assertions_scorer(),
            stage3_rubric_judge(
                model=grading_model,
                no_judge=no_judge,
                grader_version=GRADER_VERSION,
                score_all=score_all_stage3,
            ),
        ],
        metadata={
            "strategy": strategy,
            "version": active_version,
            "subagent_format": subagent_format,
            "max_validation_retries": max_validation_retries,
            "no_judge": no_judge,
            "score_all_stage3": score_all_stage3,
            "tags": tags,
            "split": split,
            "track": track,
            "grader_version": GRADER_VERSION,
            "grading_model": grading_model,
            "strategy_options": dict(strategy_options) if strategy_options else None,
            "cache_generations": cache_generations,
        },
    )


@task
def a2ui_v0_9_1_eval(
    list_models: bool = False,
    grading_model: str = "google/gemini-3.6-flash",
    strategy: str = "direct",
    dataset: str | Sequence[str] | None = None,
    tags: str | Sequence[str] | None = None,
    no_judge: bool = False,
    max_validation_retries: int = 0,
    subagent_format: str = "direct_json",
    split: str = "all",
    track: str = "all",
    score_all_stage3: bool = False,
    strategy_options: Mapping[str, Any] | None = None,
    cache_generations: bool = False,
) -> Task:
    """Evaluation task for A2UI v0.9.1 protocol generation.

    Args:
        list_models: Whether to list available Gemini models and exit.
        grading_model: The model to use for LLM-as-a-judge grading.
        strategy: The evaluation strategy to use (e.g., 'direct').
        dataset: Specific dataset name or list of dataset names.
        tags: Tag(s) a sample must carry to be evaluated (e.g. 'smoke').
        no_judge: Skip the LLM judge and grade on Stage 1 and 2 only.
        max_validation_retries: Validation self-retries per sample (Pass@K).
        subagent_format: Inference format of the `subagent_tool` specialist.
        split: Dataset split filter ('dev', 'held_out', or 'all').
        track: Dataset track filter ('cuj', 'protocol', or 'all').
        score_all_stage3: Run Stage 3 even on samples that failed Stage 1 or 2.
        strategy_options: Optional mapping of strategy-specific configuration
            forwarded to `get_solver`.
        cache_generations: Whether to cache LLM generations across runs.

    Returns:
        An Inspect Task object configured for A2UI v0.9.1 evaluation.
    """
    if list_models:
        return _list_models_task()
    return build_task(
        active_version="0.9.1",
        default_catalog_path="catalogs/basic/v0_9_1/catalog.json",
        grading_model=grading_model,
        strategy=strategy,
        dataset=dataset,
        tags=tags,
        no_judge=no_judge,
        max_validation_retries=max_validation_retries,
        subagent_format=subagent_format,
        split=split,
        track=track,
        score_all_stage3=score_all_stage3,
        strategy_options=strategy_options,
        cache_generations=cache_generations,
    )


@task
def a2ui_v1_0_eval(
    list_models: bool = False,
    grading_model: str = "google/gemini-3.6-flash",
    strategy: str = "express",
    dataset: str | Sequence[str] | None = None,
    tags: str | Sequence[str] | None = None,
    no_judge: bool = False,
    max_validation_retries: int = 0,
    subagent_format: str = "direct_json",
    split: str = "all",
    track: str = "all",
    score_all_stage3: bool = False,
    strategy_options: Mapping[str, Any] | None = None,
    cache_generations: bool = False,
) -> Task:
    """Evaluation task for A2UI v1.0 protocol generation.

    Args:
        list_models: Whether to list available Gemini models and exit.
        grading_model: The model to use for LLM-as-a-judge grading.
        strategy: The evaluation strategy to use (e.g., 'express').
        dataset: Specific dataset name or list of dataset names.
        tags: Tag(s) a sample must carry to be evaluated (e.g. 'smoke').
        no_judge: Skip the LLM judge and grade on Stage 1 and 2 only.
        max_validation_retries: Validation self-retries per sample (Pass@K).
        subagent_format: Inference format of the `subagent_tool` specialist.
        split: Dataset split filter ('dev', 'held_out', or 'all').
        track: Dataset track filter ('cuj', 'protocol', or 'all').
        score_all_stage3: Run Stage 3 even on samples that failed Stage 1 or 2.
        strategy_options: Optional mapping of strategy-specific configuration
            forwarded to `get_solver`.
        cache_generations: Whether to cache LLM generations across runs.

    Returns:
        An Inspect Task object configured for A2UI v1.0 evaluation.
    """
    if list_models:
        return _list_models_task()
    return build_task(
        active_version="1.0",
        default_catalog_path="catalogs/basic/v1/catalog.json",
        grading_model=grading_model,
        strategy=strategy,
        dataset=dataset,
        tags=tags,
        no_judge=no_judge,
        max_validation_retries=max_validation_retries,
        subagent_format=subagent_format,
        split=split,
        track=track,
        score_all_stage3=score_all_stage3,
        strategy_options=strategy_options,
        cache_generations=cache_generations,
    )

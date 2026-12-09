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

from collections.abc import MutableMapping
from pathlib import Path
import time
from typing import Any

from inspect_ai.model import CachePolicy
from inspect_ai.model._model import sample_model_usage
from inspect_ai.solver import Generate, Solver, TaskState, solver

GIT_ROOT = (Path(__file__).resolve().parent / "../../..").resolve()


def snapshot_model_usage(model_name: str) -> tuple[int, int, int, int]:
    """Returns `(total_input, cached, output, reasoning)` tokens for `model_name`."""
    usage = sample_model_usage().get(model_name)
    if not usage:
        return (0, 0, 0, 0)
    raw_input = usage.input_tokens or 0
    cache_read = usage.input_tokens_cache_read or 0
    cache_write = usage.input_tokens_cache_write or 0
    return (
        raw_input + cache_read + cache_write,
        cache_read + cache_write,
        usage.output_tokens or 0,
        usage.reasoning_tokens or 0,
    )


def record_usage_delta(
    metadata: MutableMapping[str, Any],
    model_name: str,
    before: tuple[int, int, int, int],
    duration: float,
    *,
    accumulate: bool = False,
) -> None:
    """Writes or accumulates `inference_*` token and duration deltas into `metadata`."""
    after_total_input, after_cached, after_output, after_reasoning = (
        snapshot_model_usage(model_name)
    )
    before_total_input, before_cached, before_output, before_reasoning = before
    deltas: dict[str, int | float] = {
        "inference_duration_seconds": duration,
        "inference_input_tokens": after_total_input - before_total_input,
        "inference_output_tokens": after_output - before_output,
        "inference_cached_tokens": after_cached - before_cached,
        "inference_reasoning_tokens": after_reasoning - before_reasoning,
    }
    for key, delta in deltas.items():
        if accumulate:
            metadata[key] = (metadata.get(key) or 0) + delta
        else:
            metadata[key] = delta


@solver
def measured_generate(cache: bool | CachePolicy | None = None) -> Solver:
    """Solver that wraps generate() and records the duration in metadata."""

    async def solve(state: TaskState, generate: Generate) -> TaskState:
        start_time = time.time()
        model_name = str(state.model)
        before = snapshot_model_usage(model_name)

        state = await (
            generate(state) if cache is None else generate(state, cache=cache)
        )

        # Redefine inference_duration_seconds to measure pure working time of successful model call
        working_time = None
        output_call = (
            getattr(state.output, "call", None) if hasattr(state, "output") else None
        )
        if output_call and getattr(output_call, "time", None):
            working_time = output_call.time

        duration = (
            working_time if working_time is not None else (time.time() - start_time)
        )
        record_usage_delta(state.metadata, model_name, before, duration)

        return state

    return solve

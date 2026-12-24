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

"""Shared polling utilities for Antigravity Managed Agent interactions."""

from __future__ import annotations

import time
from typing import Any

POLL_INTERVAL_SECONDS = 30
MAX_CONSECUTIVE_POLL_ERRORS = 20


def _best_effort_cancel(client: Any, interaction_id: Any) -> None:
    try:
        client.interactions.cancel(id=interaction_id)
    except Exception as cancel_err:
        print(f"Best-effort cancel failed for {interaction_id}: {cancel_err}")


def _is_permanent_poll_error(err: Exception) -> bool:
    status_code = getattr(err, "code", None) or getattr(err, "status_code", None)
    return (
        isinstance(status_code, int)
        and 400 <= status_code < 500
        and status_code not in (408, 429)
    )


def _format_timeout_duration(total_seconds: int) -> str:
    if total_seconds < 60:
        return f"{total_seconds} seconds"
    return f"{total_seconds // 60} minutes"


def poll_interaction(
    client: Any,
    interaction: Any,
    *,
    poll_interval: int = POLL_INTERVAL_SECONDS,
    max_attempts: int = 120,
    max_consecutive_errors: int = MAX_CONSECUTIVE_POLL_ERRORS,
    label: str = "Interaction",
) -> Any:
    """Polls an Antigravity interaction until terminal status or timeout."""
    attempts = 0
    consecutive_failures = 0
    while interaction.status in ("in_progress", "queued"):
        if attempts >= max_attempts:
            _best_effort_cancel(client, interaction.id)
            duration = _format_timeout_duration(max_attempts * poll_interval)
            raise TimeoutError(f"{label} {interaction.id} timed out after {duration}.")
        time.sleep(poll_interval)
        attempts += 1
        try:
            interaction = client.interactions.get(id=interaction.id)
            consecutive_failures = 0
            print(f"[poll {attempts}/{max_attempts}] status={interaction.status}")
        except (AttributeError, KeyError, TypeError, ValueError):
            raise
        except Exception as err:
            if _is_permanent_poll_error(err):
                raise
            consecutive_failures += 1
            print(
                "Transient error fetching interaction status "
                f"({consecutive_failures}/{max_consecutive_errors}): {err}"
            )
            if consecutive_failures >= max_consecutive_errors:
                raise RuntimeError(
                    "Failed to fetch interaction status "
                    f"{max_consecutive_errors} consecutive times: {err}"
                ) from err
    return interaction

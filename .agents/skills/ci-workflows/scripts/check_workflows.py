#!/usr/bin/env python3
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

"""Checks that the CI workflows of the repository run nightly on main.

Every workflow under .github/workflows/ that tests or validates the code must
run on a daily schedule, start on demand, keep pushes from cancelling its
scheduled run, and file an issue when its scheduled run fails. A workflow that
does not have to is listed in EXEMPT, with the reason. If an EXEMPT workflow
has a schedule, its concurrency group is still checked, and no other workflow
may take its daily times. A reusable workflow, which only `workflow_call`
triggers, runs as part of its callers and is not checked. The SKILL.md next to
this directory describes each rule.

Usage:
  python3 check_workflows.py [--workflows-dir DIR]
"""

from __future__ import annotations

import argparse
import os
import re
import sys
from typing import Any

import yaml

REPO_ROOT = os.path.abspath(
    os.path.join(os.path.dirname(__file__), "..", "..", "..", "..")
)
DEFAULT_WORKFLOWS_DIR = os.path.join(REPO_ROOT, ".github", "workflows")

# Workflows that need not follow the rules, and why.
EXEMPT = {
    "api_surface.yml": (
        "compares the public API of a pull request with its base, so a nightly"
        " run has nothing to compare"
    ),
    "api_surface_comment.yml": (
        "posts the API surface report on a pull request and is not a test"
    ),
    "docs_build_and_deploy.yml": (
        "publishes the docs site on pushes to main and is not a test;"
        " docs_check.yml checks the site nightly"
    ),
    "docs_site_preview.yml": (
        "builds the docs preview of a pull request; docs_check.yml builds the site"
        " nightly"
    ),
    "docs_site_preview_deploy.yml": (
        "publishes and removes docs previews and is not a test"
    ),
    "e2e_test.yml": (
        "runs nightly and files its own issues, for drift only, with the e2e_drift"
        " label"
    ),
    "pr_lint.yml": (
        "checks the title, labels and changed paths of a pull request, so a"
        " nightly run has nothing to check"
    ),
    "release-cli-binaries.yml": "publishes CLI binaries and is not a test",
    "release-pypi.yml": "publishes packages and is not a test",
    "release-verify-pypi.yml": "checks a release and is not a test",
    "run_evals.yml": (
        "runs nightly and files its own issues with the eval_failure label"
    ),
    "tag_releases.yml": "tags published releases and is not a test",
    "triage.yml": "labels issues and pull requests and is not a test",
    "weekly-audit.yml": "files a weekly compliance report and is not a test",
}

REPORT_JOB = "report-failure"
# A job that reaches its `timeout-minutes` ends as cancelled, so `failure()`
# stays false; `contains(needs.*.result, 'cancelled')` catches it. `!cancelled()`
# keeps a run that someone cancelled from filing an issue.
REPORT_IF = (
    "(failure() || contains(needs.*.result, 'cancelled')) && !cancelled()"
    " && github.event_name == 'schedule'"
    " && github.repository == 'a2ui-project/a2ui'"
)
REPORT_LABEL = "ci_failure"
FILTER_ACTION = "dorny/paths-filter@"
FILTER_IF = "github.event_name == 'push' || github.event_name == 'pull_request'"
DAILY_CRON = re.compile(r"^(\d{1,2}) (\d{1,2}) \* \* \*$")
CREATE_ISSUE = re.compile(
    r'\./scripts/create_issue\.sh "([^"]+)" "' + REPORT_LABEL + '"'
)


def load_workflow(path: str) -> dict[Any, Any]:
    with open(path, encoding="utf-8") as f:
        workflow = yaml.safe_load(f)
    if not isinstance(workflow, dict):
        raise ValueError(f"{path} is not a YAML mapping")
    return workflow


def triggers(workflow: dict[Any, Any]) -> dict[Any, Any]:
    # YAML 1.1 reads the key `on` as the boolean True.
    on = workflow.get("on", workflow.get(True))
    if isinstance(on, str):
        return {on: None}
    if isinstance(on, list):
        return {name: None for name in on}
    return on or {}


def ancestors(jobs: dict[str, Any], names: list[str]) -> set[str]:
    """Returns the jobs in `names` and every job they need, directly or not."""
    seen: set[str] = set()
    pending = list(names)
    while pending:
        name = pending.pop()
        if name in seen or name not in jobs:
            continue
        seen.add(name)
        needs = jobs[name].get("needs", [])
        pending.extend([needs] if isinstance(needs, str) else needs)
    return seen


def crons(on: dict[Any, Any]) -> list[str]:
    """Returns the cron expressions of the `schedule` trigger."""
    return [str(entry.get("cron", "")) for entry in on.get("schedule") or []]


def daily_time(cron: str) -> tuple[int, int] | None:
    """Returns the (minute, hour) of a cron that runs once a day, or None."""
    match = DAILY_CRON.match(cron)
    if not match:
        return None
    minute, hour = int(match.group(1)), int(match.group(2))
    return (minute, hour) if minute <= 59 and hour <= 23 else None


def concurrency_error(workflow: dict[Any, Any]) -> str | None:
    """Returns the problem with the concurrency group of a scheduled workflow."""
    concurrency = workflow.get("concurrency")
    if concurrency is None:
        return None
    if isinstance(concurrency, dict):
        group = concurrency.get("group", "")
        # `true` cancels, and so can an expression, which is true for some events.
        cancels = concurrency.get("cancel-in-progress", False) is not False
    else:
        # A group given as a plain string does not cancel runs in progress.
        group, cancels = concurrency, False
    # A group keeps only one waiting run, so even without cancelling, the next
    # push replaces a scheduled run that waits in a group that pushes share.
    if not cancels and "push" not in triggers(workflow):
        return None
    if "github.event_name" in str(group):
        return None
    return (
        "concurrency group does not include `github.event_name`, so a push can"
        " cancel the scheduled run"
    )


def schedule_errors(on: dict[Any, Any]) -> tuple[list[str], tuple[int, int] | None]:
    """Checks the `schedule` trigger.

    Returns:
      The problems found, and the (minute, hour) of the daily schedule.
    """
    schedule = crons(on)
    if not schedule:
        return ["has no `schedule` trigger"], None
    if len(schedule) != 1:
        return ["has more than one `schedule` cron; run it once a day"], None
    time = daily_time(schedule[0])
    if time is None:
        return [
            f"cron {schedule[0]!r} must be `<minute> <hour> * * *`, with the"
            " minute in 0-59 and the hour in 0-23, to run once a day"
        ], None
    return [], time


def filter_errors(jobs: dict[str, Any]) -> list[str]:
    """Checks that every path filter step is skipped outside push and PR events."""
    return [
        f"job `{job_name}` runs {FILTER_ACTION.rstrip('@')} without"
        f" `if: {FILTER_IF}`, so a scheduled run filters on the last commit"
        for job_name, job in jobs.items()
        for step in job.get("steps", [])
        if FILTER_ACTION in str(step.get("uses", "")) and step.get("if") != FILTER_IF
    ]


def issue_name(jobs: dict[str, Any]) -> str | None:
    """Returns the name that the report job files issues as, or None."""
    report = jobs.get(REPORT_JOB) or {}
    for step in report.get("steps", []):
        match = CREATE_ISSUE.search(str(step.get("run", "")))
        if match:
            return match.group(1)
    return None


def report_job_errors(jobs: dict[str, Any]) -> list[str]:
    """Checks the job that files an issue when the scheduled run fails."""
    report = jobs.get(REPORT_JOB)
    if report is None:
        return [f"has no `{REPORT_JOB}` job"]
    errors: list[str] = []
    if report.get("if") != REPORT_IF:
        errors.append(f"job `{REPORT_JOB}` does not have `if: {REPORT_IF}`")
    needs = report.get("needs", [])
    needs = [needs] if isinstance(needs, str) else needs
    missed = set(jobs) - ancestors(jobs, needs) - {REPORT_JOB}
    if missed:
        errors.append(
            f"job `{REPORT_JOB}` does not wait for: {', '.join(sorted(missed))}"
        )
    permissions = report.get("permissions") or {}
    for scope, level in (
        ("actions", "read"),
        ("contents", "read"),
        ("issues", "write"),
    ):
        if permissions.get(scope) != level:
            errors.append(f"job `{REPORT_JOB}` lacks `{scope}: {level}` permission")
    if issue_name(jobs) is None:
        errors.append(
            f'job `{REPORT_JOB}` does not run ./scripts/create_issue.sh "<name>"'
            f' "{REPORT_LABEL}"'
        )
    return errors


def check_workflow(
    workflow: dict[Any, Any],
) -> tuple[list[str], tuple[int, int] | None]:
    """Checks one workflow.

    Returns:
      The problems found, and the (minute, hour) of its daily schedule.
    """
    on = triggers(workflow)
    errors, time = schedule_errors(on)
    if "workflow_dispatch" not in on:
        errors.append("has no `workflow_dispatch` trigger")
    concurrency = concurrency_error(workflow)
    if concurrency:
        errors.append(concurrency)
    jobs: dict[str, Any] = workflow.get("jobs") or {}
    errors.extend(filter_errors(jobs))
    errors.extend(report_job_errors(jobs))
    return errors, time


def time_error(
    times: dict[tuple[int, int], str], time: tuple[int, int], file_name: str
) -> str | None:
    """Records that `file_name` runs daily at `time`.

    Returns:
      The problem, if another workflow already runs at that time.
    """
    other = times.setdefault(time, file_name)
    if other == file_name:
        return None
    return (
        f"{file_name}: runs at {time[1]:02d}:{time[0]:02d} UTC, as {other} does;"
        " give each workflow a time of its own"
    )


def exempt_errors(
    file_name: str, workflow: dict[Any, Any], times: dict[tuple[int, int], str]
) -> list[str]:
    """Checks a scheduled EXEMPT workflow, and records its daily times."""
    schedule = crons(triggers(workflow))
    if not schedule:
        return []
    errors: list[str] = []
    concurrency = concurrency_error(workflow)
    if concurrency:
        errors.append(f"{file_name}: {concurrency}")
    for cron in schedule:
        time = daily_time(cron)
        error = time_error(times, time, file_name) if time is not None else None
        if error:
            errors.append(error)
    return errors


def check_workflows(workflows_dir: str) -> list[str]:
    """Checks every workflow in `workflows_dir` and returns the problems."""
    errors: list[str] = []
    times: dict[tuple[int, int], str] = {}
    names: dict[str, str] = {}
    file_names = [
        name for name in os.listdir(workflows_dir) if name.endswith((".yml", ".yaml"))
    ]
    # The EXEMPT workflows come first, so that their daily times are taken when
    # the other workflows are checked.
    for file_name in sorted(file_names, key=lambda name: (name not in EXEMPT, name)):
        workflow = load_workflow(os.path.join(workflows_dir, file_name))
        if set(triggers(workflow)) == {"workflow_call"}:
            # A reusable workflow runs as part of the workflow that calls it.
            continue
        if file_name in EXEMPT:
            errors.extend(exempt_errors(file_name, workflow, times))
            continue
        file_errors, time = check_workflow(workflow)
        errors.extend(f"{file_name}: {error}" for error in file_errors)
        error = time_error(times, time, file_name) if time is not None else None
        if error:
            errors.append(error)
        name = issue_name(workflow.get("jobs") or {})
        other = names.setdefault(name, file_name) if name else None
        if other not in (None, file_name):
            errors.append(
                f"{file_name}: files issues as {name!r}, as {other} does,"
                " so their failures would share one issue"
            )
    return errors


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Checks that the CI workflows run nightly on main."
    )
    parser.add_argument("--workflows-dir", default=DEFAULT_WORKFLOWS_DIR)
    args = parser.parse_args(argv)
    errors = check_workflows(args.workflows_dir)
    for error in errors:
        print(f"::error::{error}")
    if errors:
        print(
            "\nSee .agents/skills/ci-workflows/SKILL.md for the rules, or add the"
            " workflow to EXEMPT in check_workflows.py with the reason."
        )
        return 1
    print("All CI workflows run nightly and report their failures.")
    return 0


if __name__ == "__main__":
    sys.exit(main())

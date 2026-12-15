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

"""Loads a2ui_core's `conformance_case_runner.py` for A2A conformance tests."""

from __future__ import annotations

import importlib.util
from pathlib import Path
import sys

_CASE_RUNNER_MODULE = "a2ui_core_tests_conformance_case_runner"
_CASE_RUNNER_PATH = (
    Path(__file__).parents[3] / "a2ui_core" / "tests" / "conformance_case_runner.py"
)


def _load_case_runner() -> None:
    """Registers a2ui_core's `conformance_case_runner.py` in `sys.modules`."""
    if _CASE_RUNNER_MODULE in sys.modules:
        return
    spec = importlib.util.spec_from_file_location(
        _CASE_RUNNER_MODULE, _CASE_RUNNER_PATH
    )
    if spec is None or spec.loader is None or not _CASE_RUNNER_PATH.is_file():
        raise FileNotFoundError(
            "The conformance tests need a2ui_core's case runner at"
            f" {_CASE_RUNNER_PATH}."
        )
    module = importlib.util.module_from_spec(spec)
    sys.modules[_CASE_RUNNER_MODULE] = module
    try:
        spec.loader.exec_module(module)
    except BaseException:
        del sys.modules[_CASE_RUNNER_MODULE]
        raise


_load_case_runner()

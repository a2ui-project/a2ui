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

"""Runs `conformance/agent/multi_catalog_formats.yaml` across every format."""

from __future__ import annotations

import pytest

from .format_harness import get_marked_conformance_cases
from .format_harness import run_format_case

cases_multi_catalog = get_marked_conformance_cases(
    "agent/multi_catalog_formats.yaml",
)


@pytest.mark.parametrize("suite, test_case", cases_multi_catalog)
def test_multi_catalog_formats_conformance(suite, test_case, tmp_path):
    run_format_case(test_case, tmp_path, suite=suite)

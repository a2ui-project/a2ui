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

"""Runs the Direct JSON suites in `conformance/agent/direct_json/`."""

from __future__ import annotations

import pytest

from .format_harness import get_marked_conformance_cases
from .format_harness import run_compile_case
from .format_harness import run_decompile_case
from .format_harness import run_format_case
from .format_harness import run_response_parser_case
from .format_harness import run_response_streaming_case
from .lowering import SUITE_VERSIONS

cases_compiler = get_marked_conformance_cases("agent/direct_json/compiler.yaml")


@pytest.mark.parametrize("version", SUITE_VERSIONS)
@pytest.mark.parametrize("suite, test_case", cases_compiler)
def test_compiler_conformance(suite, test_case, version):
    run_compile_case(suite, test_case, version)


cases_decompiler = get_marked_conformance_cases("agent/direct_json/decompiler.yaml")


@pytest.mark.parametrize("version", SUITE_VERSIONS)
@pytest.mark.parametrize("suite, test_case", cases_decompiler)
def test_decompiler_conformance(suite, test_case, version):
    run_decompile_case(suite, test_case, version)


cases_response_parser = get_marked_conformance_cases(
    "agent/direct_json/response_parser.yaml"
)


@pytest.mark.parametrize("version", SUITE_VERSIONS)
@pytest.mark.parametrize("suite, test_case", cases_response_parser)
def test_response_parser_conformance(suite, test_case, version):
    run_response_parser_case(suite, test_case, version)


cases_response_streaming = get_marked_conformance_cases(
    "agent/direct_json/response_streaming.yaml"
)


@pytest.mark.parametrize("version", SUITE_VERSIONS)
@pytest.mark.parametrize("suite, test_case", cases_response_streaming)
def test_response_streaming_conformance(suite, test_case, version):
    run_response_streaming_case(suite, test_case, version)


cases_prompt_generator = get_marked_conformance_cases(
    "agent/direct_json/prompt_generator.yaml"
)


@pytest.mark.parametrize("version", SUITE_VERSIONS)
@pytest.mark.parametrize("suite, test_case", cases_prompt_generator)
def test_prompt_generator_conformance(suite, test_case, version, tmp_path):
    run_format_case(test_case, tmp_path, suite=suite, version=version)

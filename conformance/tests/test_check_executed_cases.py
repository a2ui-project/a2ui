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

"""Unit tests for conformance/scripts/check_executed_cases.py."""

from __future__ import annotations

import importlib.util
import json
from pathlib import Path
import sys
from typing import Any

import pytest
import yaml

CONFORMANCE_DIR = Path(__file__).resolve().parent.parent
SCRIPT_PATH = CONFORMANCE_DIR / "scripts" / "check_executed_cases.py"

_SPEC = importlib.util.spec_from_file_location("check_executed_cases", SCRIPT_PATH)
assert _SPEC is not None and _SPEC.loader is not None
check_executed_cases = importlib.util.module_from_spec(_SPEC)
sys.modules[_SPEC.name] = check_executed_cases
_SPEC.loader.exec_module(check_executed_cases)

Finding = check_executed_cases.Finding
ManifestRecord = check_executed_cases.ManifestRecord
compare = check_executed_cases.compare
load_corpus = check_executed_cases.load_corpus
load_records = check_executed_cases.load_records
main = check_executed_cases.main
render_matrix = check_executed_cases.render_matrix


def _create_temp_conformance(tmp_path: Path) -> tuple[Path, Path]:
    """Creates a temporary conformance root and manifest directory."""
    conf_root = tmp_path / "conformance"
    (conf_root / "core").mkdir(parents=True)
    (conf_root / "agent" / "builder").mkdir(parents=True)
    (conf_root / "extensions" / "a2a").mkdir(parents=True)
    (conf_root / "extensions" / "adk").mkdir(parents=True)

    corpora = {
        "core": {"include": ["core/*.yaml"]},
        "agent": {"include": ["agent/**/*.yaml"]},
        "extensions": {"include": ["extensions/**/*.yaml"]},
    }
    (conf_root / "manifest_corpora.json").write_text(
        json.dumps(corpora), encoding="utf-8"
    )

    (conf_root / "core" / "alpha.yaml").write_text(
        yaml.safe_dump([
            {"name": "case_one", "action": "validate", "protocolVersion": "1.0"},
            {"name": "case_two", "action": "validate", "protocolVersion": "v0.8"},
        ]),
        encoding="utf-8",
    )
    (conf_root / "core" / "beta.yaml").write_text(
        yaml.safe_dump([
            {"name": "case_three", "action": "validate"},
        ]),
        encoding="utf-8",
    )
    (conf_root / "agent" / "builder" / "builder.yaml").write_text(
        yaml.safe_dump({
            "suite": "builder_suite",
            "macros": [],
            "tests": [
                {"id": "01_primitive"},
                {"id": "02_nested"},
            ],
        }),
        encoding="utf-8",
    )
    (conf_root / "extensions" / "a2a" / "a2a_integration.yaml").write_text(
        yaml.safe_dump([{"name": "a2a_case", "action": "convert"}]),
        encoding="utf-8",
    )
    (conf_root / "extensions" / "adk" / "adk_extensions.yaml").write_text(
        yaml.safe_dump([{"name": "adk_case", "action": "convert"}]),
        encoding="utf-8",
    )

    manifest_dir = tmp_path / "manifest"
    manifest_dir.mkdir()
    return conf_root, manifest_dir


def _write_jsonl(path: Path, lines: list[dict[str, Any] | str]) -> None:
    serialized = [line if isinstance(line, str) else json.dumps(line) for line in lines]
    path.write_text("\n".join(serialized) + "\n", encoding="utf-8")


def test_manifest_corpora_globs_match_real_files() -> None:
    corpora_data = json.loads(
        (CONFORMANCE_DIR / "manifest_corpora.json").read_text(encoding="utf-8")
    )
    assert set(corpora_data) >= {"core", "agent", "extensions", "adapter"}
    for corpus_name, spec in corpora_data.items():
        patterns = spec.get("include", [])
        assert patterns, f"Corpus {corpus_name!r} has no include patterns"
        for pattern in patterns:
            matches = [p for p in CONFORMANCE_DIR.glob(pattern) if p.is_file()]
            assert (
                matches
            ), f"Glob {pattern!r} in corpus {corpus_name!r} matched 0 files"
        loaded = load_corpus(CONFORMANCE_DIR, [corpus_name])
        assert loaded, f"Corpus {corpus_name!r} loaded 0 suites"
        assert all(loaded.values()), f"Corpus {corpus_name!r} has an empty suite"


def test_passing_run_produces_no_findings(tmp_path: Path) -> None:
    conf_root, manifest_dir = _create_temp_conformance(tmp_path)
    _write_jsonl(
        manifest_dir / "python-core-1.jsonl",
        [
            {
                "harness": "python-core",
                "suite": "core/alpha.yaml",
                "case": "case_one",
                "status": "passed",
            },
            {
                "harness": "python-core",
                "suite": "core/alpha.yaml",
                "case": "case_two",
                "status": "skipped",
                "reason": "feature not implemented yet",
            },
            {
                "harness": "python-core",
                "suite": "core/beta.yaml",
                "case": "case_three",
                "status": "xfailed",
                "reason": "known issue tracked separately",
            },
        ],
    )
    corpus = load_corpus(conf_root, ["core"])
    records = load_records(manifest_dir, "python-core")
    assert compare(corpus, records, {}) == []


def test_empty_manifest_directory_fails_with_missing_for_every_case(
    tmp_path: Path,
) -> None:
    conf_root, manifest_dir = _create_temp_conformance(tmp_path)
    corpus = load_corpus(conf_root, ["core"])
    records = load_records(manifest_dir, "python-core")
    findings = compare(corpus, records, {})
    assert len(findings) == 3
    assert {f.kind for f in findings} == {"MISSING"}
    assert {(f.suite, f.case) for f in findings} == {
        ("core/alpha.yaml", "case_one"),
        ("core/alpha.yaml", "case_two"),
        ("core/beta.yaml", "case_three"),
    }


def test_finding_missing(tmp_path: Path) -> None:
    conf_root, manifest_dir = _create_temp_conformance(tmp_path)
    _write_jsonl(
        manifest_dir / "python-core.jsonl",
        [
            {
                "harness": "python-core",
                "suite": "core/alpha.yaml",
                "case": "case_one",
                "status": "passed",
            },
            {
                "harness": "python-core",
                "suite": "core/beta.yaml",
                "case": "case_three",
                "status": "passed",
            },
        ],
    )
    corpus = load_corpus(conf_root, ["core"])
    records = load_records(manifest_dir, "python-core")
    findings = compare(corpus, records, {})
    assert [f.kind for f in findings] == ["MISSING"]
    assert findings[0].suite == "core/alpha.yaml"
    assert findings[0].case == "case_two"


def test_finding_duplicate(tmp_path: Path) -> None:
    conf_root, manifest_dir = _create_temp_conformance(tmp_path)
    _write_jsonl(
        manifest_dir / "python-core.jsonl",
        [
            {
                "harness": "python-core",
                "suite": "core/alpha.yaml",
                "case": "case_one",
                "status": "passed",
            },
            {
                "harness": "python-core",
                "suite": "core/alpha.yaml",
                "case": "case_one",
                "status": "passed",
            },
            {
                "harness": "python-core",
                "suite": "core/alpha.yaml",
                "case": "case_two",
                "status": "passed",
            },
            {
                "harness": "python-core",
                "suite": "core/beta.yaml",
                "case": "case_three",
                "status": "passed",
            },
        ],
    )
    corpus = load_corpus(conf_root, ["core"])
    records = load_records(manifest_dir, "python-core")
    findings = compare(corpus, records, {})
    assert [f.kind for f in findings] == ["DUPLICATE"]
    assert findings[0].suite == "core/alpha.yaml"
    assert findings[0].case == "case_one"


def test_finding_unknown_case(tmp_path: Path) -> None:
    conf_root, manifest_dir = _create_temp_conformance(tmp_path)
    _write_jsonl(
        manifest_dir / "python-core.jsonl",
        [
            {
                "harness": "python-core",
                "suite": "core/alpha.yaml",
                "case": "case_one",
                "status": "passed",
            },
            {
                "harness": "python-core",
                "suite": "core/alpha.yaml",
                "case": "case_two",
                "status": "passed",
            },
            {
                "harness": "python-core",
                "suite": "core/alpha.yaml",
                "case": "nonexistent_case",
                "status": "passed",
            },
            {
                "harness": "python-core",
                "suite": "core/beta.yaml",
                "case": "case_three",
                "status": "passed",
            },
        ],
    )
    corpus = load_corpus(conf_root, ["core"])
    records = load_records(manifest_dir, "python-core")
    findings = compare(corpus, records, {})
    assert [f.kind for f in findings] == ["UNKNOWN_CASE"]
    assert findings[0].suite == "core/alpha.yaml"
    assert findings[0].case == "nonexistent_case"


@pytest.mark.parametrize("status", ["skipped", "xfailed"])
@pytest.mark.parametrize("reason", [None, "", "   "])
def test_finding_unreasoned(tmp_path: Path, status: str, reason: str | None) -> None:
    conf_root, manifest_dir = _create_temp_conformance(tmp_path)
    bad_record: dict[str, Any] = {
        "harness": "python-core",
        "suite": "core/alpha.yaml",
        "case": "case_one",
        "status": status,
    }
    if reason is not None:
        bad_record["reason"] = reason
    _write_jsonl(
        manifest_dir / "python-core.jsonl",
        [
            bad_record,
            {
                "harness": "python-core",
                "suite": "core/alpha.yaml",
                "case": "case_two",
                "status": "passed",
            },
            {
                "harness": "python-core",
                "suite": "core/beta.yaml",
                "case": "case_three",
                "status": "passed",
            },
        ],
    )
    corpus = load_corpus(conf_root, ["core"])
    records = load_records(manifest_dir, "python-core")
    findings = compare(corpus, records, {})
    assert [f.kind for f in findings] == ["UNREASONED"]
    assert findings[0].suite == "core/alpha.yaml"
    assert findings[0].case == "case_one"


@pytest.mark.parametrize(
    "bad_line",
    [
        "{not valid json",
        {
            "harness": "python-core",
            "suite": "core/alpha.yaml",
            "case": "case_one",
            "status": "unknown_status",
        },
        {
            "harness": "python-core",
            "suite": "core/alpha.yaml",
            "case": "case_one",
            "status": "passed",
            "extraField": True,
        },
    ],
)
def test_finding_invalid_record(tmp_path: Path, bad_line: dict[str, Any] | str) -> None:
    conf_root, manifest_dir = _create_temp_conformance(tmp_path)
    _write_jsonl(
        manifest_dir / "python-core.jsonl",
        [
            bad_line,
            {
                "harness": "python-core",
                "suite": "core/alpha.yaml",
                "case": "case_one",
                "status": "passed",
            },
            {
                "harness": "python-core",
                "suite": "core/alpha.yaml",
                "case": "case_two",
                "status": "passed",
            },
            {
                "harness": "python-core",
                "suite": "core/beta.yaml",
                "case": "case_three",
                "status": "passed",
            },
        ],
    )
    corpus = load_corpus(conf_root, ["core"])
    records = load_records(manifest_dir, "python-core")
    findings = compare(corpus, records, {})
    assert [f.kind for f in findings] == ["INVALID_RECORD"]


def test_finding_failed(tmp_path: Path) -> None:
    conf_root, manifest_dir = _create_temp_conformance(tmp_path)
    _write_jsonl(
        manifest_dir / "python-core.jsonl",
        [
            {
                "harness": "python-core",
                "suite": "core/alpha.yaml",
                "case": "case_one",
                "status": "failed",
            },
            {
                "harness": "python-core",
                "suite": "core/alpha.yaml",
                "case": "case_two",
                "status": "passed",
            },
            {
                "harness": "python-core",
                "suite": "core/beta.yaml",
                "case": "case_three",
                "status": "passed",
            },
        ],
    )
    corpus = load_corpus(conf_root, ["core"])
    records = load_records(manifest_dir, "python-core")
    findings = compare(corpus, records, {})
    assert [f.kind for f in findings] == ["FAILED"]
    assert findings[0].suite == "core/alpha.yaml"
    assert findings[0].case == "case_one"


def test_map_form_suite_uses_id(tmp_path: Path) -> None:
    conf_root, manifest_dir = _create_temp_conformance(tmp_path)
    corpus = load_corpus(conf_root, ["agent"])
    assert corpus == {"agent/builder/builder.yaml": {"01_primitive", "02_nested"}}
    _write_jsonl(
        manifest_dir / "python-agent.jsonl",
        [
            {
                "harness": "python-agent",
                "suite": "agent/builder/builder.yaml",
                "case": "01_primitive",
                "status": "passed",
            },
            {
                "harness": "python-agent",
                "suite": "agent/builder/builder.yaml",
                "case": "02_nested",
                "status": "passed",
            },
        ],
    )
    records = load_records(manifest_dir, "python-agent")
    assert compare(corpus, records, {}) == []


def test_only_glob_narrows_corpus(tmp_path: Path) -> None:
    conf_root, manifest_dir = _create_temp_conformance(tmp_path)
    _write_jsonl(
        manifest_dir / "python-a2a.jsonl",
        [
            {
                "harness": "python-a2a",
                "suite": "extensions/a2a/a2a_integration.yaml",
                "case": "a2a_case",
                "status": "passed",
            },
        ],
    )
    exit_code = main([
        "--conformance-root",
        str(conf_root),
        "--manifest-dir",
        str(manifest_dir),
        "--harness",
        "python-a2a",
        "--corpus",
        "extensions",
        "--only",
        "extensions/a2a/**",
    ])
    assert exit_code == 0


def test_only_glob_matching_no_suites_raises(tmp_path: Path) -> None:
    conf_root, _ = _create_temp_conformance(tmp_path)
    with pytest.raises(ValueError, match="--only pattern 'extensions/missing/\\*\\*'"):
        load_corpus(conf_root, ["extensions"], only=["extensions/missing/**"])


def test_exclude_skips_suite_and_prints_reason(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    conf_root, manifest_dir = _create_temp_conformance(tmp_path)
    matrix_file = tmp_path / "matrix.md"
    _write_jsonl(
        manifest_dir / "dart-core.jsonl",
        [
            {
                "harness": "dart-core",
                "suite": "core/alpha.yaml",
                "case": "case_one",
                "status": "passed",
            },
            {
                "harness": "dart-core",
                "suite": "core/alpha.yaml",
                "case": "case_two",
                "status": "passed",
            },
            {
                "harness": "dart-core",
                "suite": "core/beta.yaml",
                "case": "case_three",
                "status": "skipped",
                "reason": "excluded suite record",
            },
        ],
    )
    exit_code = main([
        "--conformance-root",
        str(conf_root),
        "--manifest-dir",
        str(manifest_dir),
        "--harness",
        "dart-core",
        "--corpus",
        "core",
        "--exclude",
        "core/beta.yaml=performance tagged suite",
        "--matrix-out",
        str(matrix_file),
    ])
    assert exit_code == 0
    captured = capsys.readouterr()
    assert "Excluded core/beta.yaml: performance tagged suite" in captured.out
    matrix_text = matrix_file.read_text(encoding="utf-8")
    assert "| `core/alpha.yaml` | 2 | 0 | 0 | 0 | 2 |" in matrix_text
    assert "core/beta.yaml" not in matrix_text


def test_out_of_corpus_and_other_harness_records_are_ignored(
    tmp_path: Path,
) -> None:
    conf_root, manifest_dir = _create_temp_conformance(tmp_path)
    matrix_file = tmp_path / "matrix.md"
    _write_jsonl(
        manifest_dir / "mixed.jsonl",
        [
            {
                "harness": "web_core",
                "suite": "core/alpha.yaml",
                "case": "case_one",
                "status": "passed",
            },
            {
                "harness": "web_core",
                "suite": "core/alpha.yaml",
                "case": "case_two",
                "status": "skipped",
                "reason": "skip reason",
            },
            {
                "harness": "web_core",
                "suite": "core/beta.yaml",
                "case": "case_three",
                "status": "passed",
            },
            {
                "harness": "web_core",
                "suite": "agent/builder/builder.yaml",
                "case": "01_primitive",
                "status": "skipped",
                "reason": "agent suite skipped in web_core",
            },
            {
                "harness": "other-harness",
                "suite": "core/alpha.yaml",
                "case": "case_one",
                "status": "failed",
            },
        ],
    )
    exit_code = main([
        "--conformance-root",
        str(conf_root),
        "--manifest-dir",
        str(manifest_dir),
        "--harness",
        "web_core",
        "--corpus",
        "core",
        "--matrix-out",
        str(matrix_file),
    ])
    assert exit_code == 0
    matrix_text = matrix_file.read_text(encoding="utf-8")
    assert "| `core/alpha.yaml` | 1 | 0 | 1 | 0 | 2 |" in matrix_text
    assert "| `core/beta.yaml` | 1 | 0 | 0 | 0 | 1 |" in matrix_text
    assert "agent/builder/builder.yaml" not in matrix_text


def test_load_records_returns_empty_when_manifest_dir_is_file(tmp_path: Path) -> None:
    manifest_file = tmp_path / "not_a_dir.jsonl"
    manifest_file.write_text("{}", encoding="utf-8")
    assert load_records(manifest_file, "python-core") == []


def _core_record(case: str, status: str, reason: str | None = None) -> dict[str, str]:
    record = {
        "harness": "python-core",
        "suite": "core/alpha.yaml",
        "case": case,
        "status": status,
    }
    if reason is not None:
        record["reason"] = reason
    return record


@pytest.mark.parametrize(
    ("first", "second", "expected"),
    [
        (("passed", None), ("failed", None), ("failed", None)),
        (("failed", None), ("xfailed", "gap"), ("failed", None)),
        (("passed", None), ("xfailed", "gap"), ("xfailed", "gap")),
        (("passed", None), ("skipped", None), ("skipped", None)),
        (("xfailed", "gap"), ("xfailed", None), ("xfailed", None)),
        (("xfailed", "gap"), ("skipped", None), ("skipped", None)),
        (("skipped", "n/a"), ("skipped", "   "), ("skipped", "   ")),
        (("skipped", "n/a"), ("passed", None), ("passed", None)),
        (("passed", None), ("skipped", "n/a"), ("passed", None)),
        (("skipped", "first"), ("skipped", "second"), ("skipped", "first")),
        (("xfailed", "first"), ("xfailed", "second"), ("xfailed", "first")),
    ],
)
def test_load_records_combines_records_for_a_case_across_files(
    tmp_path: Path,
    first: tuple[str, str | None],
    second: tuple[str, str | None],
    expected: tuple[str, str | None],
) -> None:
    manifest_dir = tmp_path / "manifest"
    manifest_dir.mkdir()
    _write_jsonl(
        manifest_dir / "python-core-gw0-1.jsonl",
        [_core_record("case_one", *first), _core_record("case_two", "passed")],
    )
    _write_jsonl(
        manifest_dir / "python-core-gw1-2.jsonl",
        [_core_record("case_one", *second)],
    )
    records = load_records(manifest_dir, "python-core")
    assert [(r.case, r.status, r.reason) for r in records] == [
        ("case_one", *expected),
        ("case_two", "passed", None),
    ]


def test_load_records_keeps_duplicates_within_one_file(tmp_path: Path) -> None:
    conf_root, manifest_dir = _create_temp_conformance(tmp_path)
    _write_jsonl(
        manifest_dir / "python-core-gw0-1.jsonl",
        [_core_record("case_one", "passed"), _core_record("case_two", "passed")],
    )
    _write_jsonl(
        manifest_dir / "python-core-gw1-2.jsonl",
        [
            _core_record("case_one", "passed"),
            _core_record("case_one", "passed"),
            {
                "harness": "python-core",
                "suite": "core/beta.yaml",
                "case": "case_three",
                "status": "passed",
            },
        ],
    )
    corpus = load_corpus(conf_root, ["core"])
    findings = compare(corpus, load_records(manifest_dir, "python-core"), {})
    assert [(f.kind, f.case) for f in findings] == [("DUPLICATE", "case_one")]


AllowedSkip = check_executed_cases.AllowedSkip
load_allowed_skips = check_executed_cases.load_allowed_skips
load_case_versions = check_executed_cases.load_case_versions


def _record(case: str, status: str, reason: str | None = None) -> dict[str, Any]:
    suite = "core/beta.yaml" if case == "case_three" else "core/alpha.yaml"
    record: dict[str, Any] = {
        "harness": "dart-core",
        "suite": suite,
        "case": case,
        "status": status,
    }
    if reason is not None:
        record["reason"] = reason
    return record


def _write_allowed_skips(tmp_path: Path, entries: list[dict[str, Any]]) -> Path:
    path = tmp_path / "allowed_skips.yaml"
    path.write_text(yaml.safe_dump({"dart-core": entries}), encoding="utf-8")
    return path


def _compare_with_allowed(
    conf_root: Path, manifest_dir: Path, allowed: list[Any]
) -> list[Any]:
    case_versions = load_case_versions(conf_root, ["core"])
    corpus = load_corpus(conf_root, ["core"])
    records = load_records(manifest_dir, "dart-core")
    return compare(corpus, records, {}, allowed, case_versions)


def test_load_case_versions_reads_each_case_protocol_version(tmp_path: Path) -> None:
    conf_root, _ = _create_temp_conformance(tmp_path)
    assert load_case_versions(conf_root, ["core"]) == {
        "core/alpha.yaml": {"case_one": "1.0", "case_two": "v0.8"},
        "core/beta.yaml": {"case_three": None},
    }


def test_allowed_skips_allow_a_skip_by_suite_case_and_version(
    tmp_path: Path,
) -> None:
    conf_root, manifest_dir = _create_temp_conformance(tmp_path)
    _write_jsonl(
        manifest_dir / "dart-core.jsonl",
        [
            _record("case_one", "passed"),
            _record("case_two", "skipped", "Targets protocol v0.8."),
            _record("case_three", "skipped", "Runs in the adapter harness."),
        ],
    )
    allowed = load_allowed_skips(
        _write_allowed_skips(
            tmp_path,
            [
                {
                    "suites": ["core/alpha.yaml"],
                    "protocolVersions": ["v0.8"],
                    "why": "a",
                },
                {"suites": ["core/b*.yaml"], "cases": ["case_*"], "why": "b"},
            ],
        ),
        "dart-core",
    )
    assert _compare_with_allowed(conf_root, manifest_dir, allowed) == []


def test_allowed_skips_are_keyed_on_the_suite_not_the_reason(tmp_path: Path) -> None:
    conf_root, manifest_dir = _create_temp_conformance(tmp_path)
    # case_one targets v1.0 and is not listed, whatever its reason says.
    _write_jsonl(
        manifest_dir / "dart-core.jsonl",
        [
            _record("case_one", "skipped", "TODO: port the v0.8-era rules to v1.0"),
            _record("case_two", "skipped", "flaky"),
            _record("case_three", "skipped", "flaky after case_three refactor"),
        ],
    )
    allowed = [
        AllowedSkip(
            suites=("core/alpha.yaml",), why="v0.8", protocol_versions=("v0.8",)
        ),
        AllowedSkip(suites=("core/beta.yaml",), why="other", cases=("case_four",)),
    ]
    findings = _compare_with_allowed(conf_root, manifest_dir, allowed)
    assert [(f.kind, f.case) for f in findings] == [
        ("GAP", "case_one"),
        ("GAP", "case_three"),
        ("UNUSED_ALLOWED_SKIP", None),
        ("UNUSED_ALLOWED_SKIP", "case_four"),
    ]


def test_allowed_skips_report_other_skips_and_expected_failures(
    tmp_path: Path,
) -> None:
    conf_root, manifest_dir = _create_temp_conformance(tmp_path)
    _write_jsonl(
        manifest_dir / "dart-core.jsonl",
        [
            _record("case_one", "skipped", "Not implemented yet."),
            _record("case_two", "skipped", "Targets protocol v0.8."),
            _record("case_three", "xfailed", "Known bug."),
        ],
    )
    allowed = [
        AllowedSkip(suites=("core/alpha.yaml",), why="v0.8", cases=("case_two",))
    ]
    findings = _compare_with_allowed(conf_root, manifest_dir, allowed)
    assert [(f.kind, f.case) for f in findings] == [
        ("GAP", "case_one"),
        ("GAP", "case_three"),
    ]
    # Without allowed skips, the same records are accounted for.
    corpus = load_corpus(conf_root, ["core"])
    records = load_records(manifest_dir, "dart-core")
    assert compare(corpus, records, {}) == []


def test_allowed_skips_report_an_entry_that_allows_nothing(tmp_path: Path) -> None:
    conf_root, manifest_dir = _create_temp_conformance(tmp_path)
    _write_jsonl(
        manifest_dir / "dart-core.jsonl",
        [
            _record("case_one", "passed"),
            _record("case_two", "passed"),
            _record("case_three", "passed"),
        ],
    )
    allowed = [
        AllowedSkip(suites=("core/alpha.yaml",), why="stale"),
        AllowedSkip(suites=("agent/**",), why="not checked here"),
    ]
    findings = _compare_with_allowed(conf_root, manifest_dir, allowed)
    assert [(f.kind, f.suite) for f in findings] == [
        ("UNUSED_ALLOWED_SKIP", "core/alpha.yaml")
    ]


def test_allowed_skips_report_each_unused_glob_case_and_version(
    tmp_path: Path,
) -> None:
    conf_root, manifest_dir = _create_temp_conformance(tmp_path)
    # Only core/alpha.yaml#case_two, a v0.8 case, is still skipped.
    _write_jsonl(
        manifest_dir / "dart-core.jsonl",
        [
            _record("case_one", "passed"),
            _record("case_two", "skipped", "v0.8"),
            _record("case_three", "passed"),
        ],
    )
    allowed = [
        AllowedSkip(
            suites=("core/alpha.yaml", "core/beta.yaml", "core/gone.yaml"),
            why="v0.8",
            cases=("case_two", "case_three"),
            protocol_versions=("v0.8", "v0.7"),
        )
    ]
    findings = _compare_with_allowed(conf_root, manifest_dir, allowed)
    assert [(f.kind, f.message.split(": ", 1)[1]) for f in findings] == [
        ("UNUSED_ALLOWED_SKIP", "suite 'core/beta.yaml' matched no skipped case"),
        ("UNUSED_ALLOWED_SKIP", "case 'case_three' matched no skipped case"),
        ("UNUSED_ALLOWED_SKIP", "protocolVersion 'v0.7' matched no skipped case"),
    ]


def test_allowed_skips_without_case_versions_allow_no_versioned_entry(
    tmp_path: Path,
) -> None:
    conf_root, manifest_dir = _create_temp_conformance(tmp_path)
    _write_jsonl(
        manifest_dir / "dart-core.jsonl",
        [
            _record("case_one", "passed"),
            _record("case_two", "skipped", "v0.8"),
            _record("case_three", "passed"),
        ],
    )
    allowed = [
        AllowedSkip(
            suites=("core/alpha.yaml",), why="v0.8", protocol_versions=("v0.8",)
        )
    ]
    corpus = load_corpus(conf_root, ["core"])
    records = load_records(manifest_dir, "dart-core")
    assert [f.kind for f in compare(corpus, records, {}, allowed)] == [
        "GAP",
        "UNUSED_ALLOWED_SKIP",
        "UNUSED_ALLOWED_SKIP",
    ]


@pytest.mark.parametrize(
    "entry",
    [
        {"suites": [], "why": "x"},
        {"suites": ["core/alpha.yaml"]},
        {"suites": ["core/alpha.yaml"], "why": "   "},
        {"suites": ["core/alpha.yaml"], "why": "x", "reason": "typo"},
        {"suites": ["core/alpha.yaml"], "why": "x", "reasonPattern": "v0.8"},
        {"suites": ["core/alpha.yaml"], "why": "x", "cases": []},
        {"suites": ["core/alpha.yaml"], "why": "x", "cases": [""]},
        {"suites": ["core/alpha.yaml"], "why": "x", "cases": "case_two"},
        {"suites": ["core/alpha.yaml"], "why": "x", "protocolVersions": [1]},
        {"suites": ["core/alpha.yaml"], "why": "x", "protocolVersions": "v0.8"},
    ],
)
def test_load_allowed_skips_rejects_malformed_entries(
    tmp_path: Path, entry: dict[str, Any]
) -> None:
    with pytest.raises(ValueError):
        load_allowed_skips(_write_allowed_skips(tmp_path, [entry]), "dart-core")


@pytest.mark.parametrize("harness_value", ["core/alpha.yaml", {"suites": []}])
def test_load_allowed_skips_rejects_a_harness_that_is_not_a_list(
    tmp_path: Path, harness_value: Any
) -> None:
    path = tmp_path / "allowed_skips.yaml"
    path.write_text(yaml.safe_dump({"dart-core": harness_value}), encoding="utf-8")
    with pytest.raises(ValueError, match="must be a list of entries"):
        load_allowed_skips(path, "dart-core")


def test_load_allowed_skips_reads_cases_and_versions(tmp_path: Path) -> None:
    path = _write_allowed_skips(
        tmp_path,
        [{
            "suites": ["core/alpha.yaml"],
            "why": " x ",
            "cases": ["case_*"],
            "protocolVersions": ["v0.8", 1.0],
        }],
    )
    with pytest.raises(ValueError):
        load_allowed_skips(path, "dart-core")
    path = _write_allowed_skips(
        tmp_path,
        [{
            "suites": ["core/alpha.yaml"],
            "why": " x ",
            "cases": ["case_*"],
            "protocolVersions": ["v0.8", "1.0"],
        }],
    )
    assert load_allowed_skips(path, "dart-core") == [
        AllowedSkip(
            suites=("core/alpha.yaml",),
            why="x",
            cases=("case_*",),
            protocol_versions=("v0.8", "1.0"),
        )
    ]
    assert load_allowed_skips(path, "flutter") == []


def test_main_with_allowed_skips_fails_on_a_gap(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    conf_root, manifest_dir = _create_temp_conformance(tmp_path)
    _write_jsonl(
        manifest_dir / "dart-core.jsonl",
        [
            _record("case_one", "passed"),
            _record("case_two", "skipped", "Targets protocol v0.8."),
            _record("case_three", "skipped", "Not implemented yet."),
        ],
    )
    allowed_path = _write_allowed_skips(
        tmp_path,
        [{"suites": ["core/alpha.yaml"], "protocolVersions": ["v0.8"], "why": "x"}],
    )
    argv = [
        "--manifest-dir",
        str(manifest_dir),
        "--harness",
        "dart-core",
        "--corpus",
        "core",
        "--conformance-root",
        str(conf_root),
    ]
    assert main(argv) == 0
    assert main([*argv, "--allowed-skips", str(allowed_path)]) == 1
    err = capsys.readouterr().err
    assert "GAP: Skipped core/beta.yaml#case_three" in err
    assert "case_two" not in err


def test_repository_allowed_skips_file_names_real_suites() -> None:
    path = CONFORMANCE_DIR / "allowed_skips.yaml"
    data = yaml.safe_load(path.read_text(encoding="utf-8"))
    corpora = json.loads((CONFORMANCE_DIR / "manifest_corpora.json").read_text())
    case_versions = load_case_versions(CONFORMANCE_DIR, list(corpora))
    for harness in data:
        for entry in load_allowed_skips(path, harness):
            covered = [s for s in case_versions if entry.covers_suite(s)]
            for glob in entry.suites:
                rx = check_executed_cases._glob_to_regex(glob)
                assert any(
                    rx.match(s) for s in case_versions
                ), f"{harness}: suite glob {glob!r} matches no suite"
            for pattern in entry.cases:
                assert any(
                    entry.matching_cases(case)
                    for suite in covered
                    for case in case_versions[suite]
                    if fnmatch_case(case, pattern)
                ), f"{harness}: case glob {pattern!r} matches no case"
            for version in entry.protocol_versions:
                assert any(
                    case_versions[suite][case] == version
                    for suite in covered
                    for case in case_versions[suite]
                ), f"{harness}: no case in {covered} targets {version!r}"


def fnmatch_case(case: str, pattern: str) -> bool:
    return check_executed_cases.fnmatchcase(case, pattern)

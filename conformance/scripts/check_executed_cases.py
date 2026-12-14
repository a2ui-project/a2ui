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

"""Compares executed conformance case manifests against YAML suite corpora."""

from __future__ import annotations

import argparse
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from fnmatch import fnmatchcase
import json
from pathlib import Path
import re
import sys
from typing import Any, TypeVar

import jsonschema
import yaml

CONFORMANCE_ROOT = Path(__file__).resolve().parent.parent
SCHEMA_PATH = CONFORMANCE_ROOT / "executed_case_manifest.schema.json"
CORPORA_PATH = CONFORMANCE_ROOT / "manifest_corpora.json"

STATUSES: tuple[str, ...] = ("passed", "failed", "skipped", "xfailed")
REASON_REQUIRED_STATUSES: frozenset[str] = frozenset({"skipped", "xfailed"})
ALLOWED_SKIP_KEYS: frozenset[str] = frozenset(
    {"suites", "why", "cases", "protocolVersions"}
)

_T = TypeVar("_T")

_SCHEMA: dict[str, Any] = json.loads(SCHEMA_PATH.read_text(encoding="utf-8"))
_VALIDATOR = jsonschema.Draft202012Validator(_SCHEMA)


@dataclass(frozen=True)
class ManifestRecord:
    """Single executed-case manifest entry."""

    harness: str
    suite: str
    case: str
    status: str
    reason: str | None = None
    error: str | None = None


@dataclass(frozen=True)
class AllowedSkip:
    """A kind of case a harness may skip by design, from the allowed-skips file.

    A `skipped` record is allowed when its suite matches one of `suites`, its
    case matches one of `cases` (when the entry lists any), and the case's
    `protocolVersion` in the suite YAML is one of `protocol_versions` (when
    the entry lists any). The entry is keyed on the suite YAML, not on the
    reason text a harness records, so a harness cannot widen it by wording.
    """

    suites: tuple[str, ...]
    why: str
    cases: tuple[str, ...] = ()
    protocol_versions: tuple[str, ...] = ()

    def covers_suite(self, suite: str) -> bool:
        """Whether one of this entry's suite globs matches `suite`."""
        return any(_glob_to_regex(glob).match(suite) for glob in self.suites)

    def matching_globs(self, suite: str) -> list[str]:
        """The suite globs of this entry that match `suite`."""
        return [glob for glob in self.suites if _glob_to_regex(glob).match(suite)]

    def matching_cases(self, case: str) -> list[str]:
        """The case patterns of this entry that match `case`."""
        return [pattern for pattern in self.cases if fnmatchcase(case, pattern)]

    def allows(self, record: ManifestRecord, protocol_version: str | None) -> bool:
        """Whether this entry allows `record`, whose case targets
        `protocol_version` in the suite YAML, to be skipped."""
        if record.status != "skipped" or not self.covers_suite(record.suite):
            return False
        if self.cases and not self.matching_cases(record.case):
            return False
        return not self.protocol_versions or protocol_version in self.protocol_versions


@dataclass(frozen=True)
class Finding:
    """Fatal discrepancy discovered while comparing a manifest to a corpus."""

    kind: str
    suite: str
    case: str | None
    message: str

    def __str__(self) -> str:
        return f"{self.kind}: {self.message}"


def _translate_glob_segment(segment: str) -> str:
    parts: list[str] = []
    for char in segment:
        if char == "*":
            parts.append("[^/]*")
        elif char == "?":
            parts.append("[^/]")
        else:
            parts.append(re.escape(char))
    return "".join(parts)


def _glob_to_regex(pattern: str) -> re.Pattern[str]:
    normalized = pattern.replace("\\", "/").strip("/")
    segments = [seg for seg in normalized.split("/") if seg]
    regex_parts: list[str] = ["^"]
    last_idx = len(segments) - 1
    for idx, seg in enumerate(segments):
        is_last = idx == last_idx
        if seg == "**":
            regex_parts.append("(?:.+)" if is_last else "(?:[^/]+/)*")
        else:
            regex_parts.append(_translate_glob_segment(seg))
            if not is_last:
                regex_parts.append("/")
    regex_parts.append("$")
    return re.compile("".join(regex_parts))


def _case_protocol_version(item: Mapping[str, Any]) -> str | None:
    version = item.get("protocolVersion")
    return None if version is None else str(version)


def _extract_suite_case_versions(suite_path: Path) -> dict[str, str | None]:
    """Maps each case name in a suite file to the `protocolVersion` it states."""
    data = yaml.safe_load(suite_path.read_text(encoding="utf-8"))
    if isinstance(data, list):
        return {
            str(item["name"]): _case_protocol_version(item)
            for item in data
            if isinstance(item, dict) and item.get("name")
        }
    if isinstance(data, dict) and isinstance(data.get("tests"), list):
        return {
            str(item.get("id") or item.get("name")): _case_protocol_version(item)
            for item in data["tests"]
            if isinstance(item, dict) and (item.get("id") or item.get("name"))
        }
    raise ValueError(f"Unsupported suite YAML structure in {suite_path}")


def _extract_suite_cases(suite_path: Path) -> set[str]:
    return set(_extract_suite_case_versions(suite_path))


def _iter_pattern_files(conformance_root: Path, patterns: Sequence[str]) -> list[Path]:
    files: list[Path] = []
    for pattern in patterns:
        files.extend(
            path for path in sorted(conformance_root.glob(pattern)) if path.is_file()
        )
    return files


def _filter_suites_by_only(
    suites: dict[str, _T],
    only: Sequence[str],
    corpus_names: Sequence[str],
) -> dict[str, _T]:
    matched_suites: set[str] = set()
    for pat in only:
        rx = _glob_to_regex(pat)
        hits = {suite for suite in suites if rx.match(suite) is not None}
        if not hits:
            raise ValueError(
                f"--only pattern {pat!r} matched no suites in {list(corpus_names)}"
            )
        matched_suites.update(hits)
    return {suite: cases for suite, cases in suites.items() if suite in matched_suites}


def load_case_versions(
    conformance_root: Path,
    corpus_names: Sequence[str],
    only: Sequence[str] | None = None,
) -> dict[str, dict[str, str | None]]:
    """Loads, per suite of the named corpora, each case's stated `protocolVersion`."""
    corpora_file = conformance_root / "manifest_corpora.json"
    corpora_spec: dict[str, Any] = json.loads(corpora_file.read_text(encoding="utf-8"))
    suites: dict[str, dict[str, str | None]] = {}
    for name in corpus_names:
        if name not in corpora_spec:
            raise ValueError(f"Unknown corpus {name!r} in {corpora_file}")
        patterns: Sequence[str] = corpora_spec[name].get("include", [])
        for suite_path in _iter_pattern_files(conformance_root, patterns):
            rel_suite = suite_path.relative_to(conformance_root).as_posix()
            suites[rel_suite] = _extract_suite_case_versions(suite_path)
    if not only:
        return suites
    return _filter_suites_by_only(suites, only, corpus_names)


def load_corpus(
    conformance_root: Path,
    corpus_names: Sequence[str],
    only: Sequence[str] | None = None,
) -> dict[str, set[str]]:
    """Loads suite-to-case sets for the named corpora from manifest_corpora.json."""
    return {
        suite: set(cases)
        for suite, cases in load_case_versions(
            conformance_root, corpus_names, only
        ).items()
    }


def _is_unreasoned_only(raw: Mapping[str, Any]) -> bool:
    if raw.get("status") not in REASON_REQUIRED_STATUSES:
        return False
    reason = raw.get("reason")
    if reason is not None and not isinstance(reason, str):
        return False
    if isinstance(reason, str) and reason.strip():
        return False
    probe = {**raw, "reason": "placeholder"}
    return next(_VALIDATOR.iter_errors(probe), None) is None


def _parse_manifest_line(
    line: str,
    source: str,
    harness: str,
) -> ManifestRecord | None:
    try:
        raw = json.loads(line)
    except json.JSONDecodeError as err:
        return ManifestRecord(
            harness=harness,
            suite="",
            case="",
            status="invalid",
            error=f"{source}: invalid JSON: {err.msg}",
        )
    if not isinstance(raw, dict):
        return ManifestRecord(
            harness=harness,
            suite="",
            case="",
            status="invalid",
            error=f"{source}: record must be a JSON object",
        )
    rec_harness = raw.get("harness")
    if isinstance(rec_harness, str) and rec_harness != harness:
        return None
    first_error = next(_VALIDATOR.iter_errors(raw), None)
    if first_error is None or _is_unreasoned_only(raw):
        raw_reason = raw.get("reason")
        return ManifestRecord(
            harness=str(raw["harness"]),
            suite=str(raw["suite"]),
            case=str(raw["case"]),
            status=str(raw["status"]),
            reason=raw_reason if isinstance(raw_reason, str) else None,
        )
    return ManifestRecord(
        harness=str(rec_harness or harness),
        suite=str(raw.get("suite") or ""),
        case=str(raw.get("case") or ""),
        status=str(raw.get("status") or "invalid"),
        reason=raw.get("reason") if isinstance(raw.get("reason"), str) else None,
        error=f"{source}: {first_error.message}",
    )


def status_rank(status: str, reason: str | None = None) -> int:
    """Ranks a `(status, reason)` outcome; the lowest rank wins.

    Precedence: `failed` (0), `xfailed` or `skipped` without a reason (1),
    reasoned `xfailed` (2), `passed` (3), reasoned `skipped` (4). Any
    unrecognized status is ranked at 0 so it never yields to `passed`.
    """
    if status == "failed":
        return 0
    if status in REASON_REQUIRED_STATUSES and not (reason and reason.strip()):
        return 1
    if status == "xfailed":
        return 2
    if status == "passed":
        return 3
    if status == "skipped":
        return 4
    return 0


def _combine_records(first: ManifestRecord, second: ManifestRecord) -> ManifestRecord:
    """Combines two valid records for one case, written by different processes.

    A harness that splits its run across processes (for example, pytest-xdist
    workers) can run the variants of one case in different processes, so each
    writes a record for the case. The combined status is the first of
    `failed`, `xfailed` or `skipped` without a reason, reasoned `xfailed`,
    `passed`, and reasoned `skipped` that either record has. When both have
    the same rank, `first` wins.
    """
    if (first.harness, first.suite, first.case) != (
        second.harness,
        second.suite,
        second.case,
    ):
        raise ValueError("Cannot combine records for different cases")
    if first.error is not None:
        return first
    if second.error is not None:
        return second
    return (
        second
        if status_rank(second.status, second.reason)
        < status_rank(first.status, first.reason)
        else first
    )


def load_records(manifest_dir: Path, harness: str) -> list[ManifestRecord]:
    """Loads and schema-validates JSONL manifest records for the given harness.

    Valid records for the same case in different files are combined with
    `_combine_records`. Repeated records for one case within a single file are
    kept, so `compare` reports them as duplicates.
    """
    if not manifest_dir.is_dir():
        return []
    records: list[ManifestRecord] = []
    # Index in `records` of the first valid record for each case.
    first_seen: dict[tuple[str, str], int] = {}
    for jsonl_path in sorted(manifest_dir.glob("*.jsonl")):
        lines = jsonl_path.read_text(encoding="utf-8").splitlines()
        file_keys: set[tuple[str, str]] = set()
        for lineno, raw_line in enumerate(lines, start=1):
            stripped = raw_line.strip()
            if not stripped:
                continue
            source = f"{jsonl_path.name}:{lineno}"
            parsed = _parse_manifest_line(stripped, source, harness)
            if parsed is None:
                continue
            if parsed.error is not None:
                records.append(parsed)
                continue
            key = (parsed.suite, parsed.case)
            index = first_seen.get(key)
            if key in file_keys or index is None:
                first_seen.setdefault(key, len(records))
                records.append(parsed)
            else:
                records[index] = _combine_records(records[index], parsed)
            file_keys.add(key)
    return records


def _record_schema_error(record: ManifestRecord) -> str | None:
    if record.error is not None:
        return record.error
    payload: dict[str, Any] = {
        "harness": record.harness,
        "suite": record.suite,
        "case": record.case,
        "status": record.status,
    }
    if record.reason is not None:
        payload["reason"] = record.reason
    first_error = next(_VALIDATOR.iter_errors(payload), None)
    if first_error is None or _is_unreasoned_only(payload):
        return None
    return str(first_error.message)


def _string_list(
    raw: Mapping[str, Any], key: str, where: str, required: bool
) -> tuple[str, ...]:
    value = raw.get(key)
    if value is None and not required:
        return ()
    if (
        not isinstance(value, list)
        or not value
        or not all(isinstance(item, str) and item.strip() for item in value)
    ):
        raise ValueError(f"{where} `{key}` must be a non-empty list of strings")
    return tuple(item.strip() for item in value)


def load_allowed_skips(path: Path, harness: str) -> list[AllowedSkip]:
    """Loads the entries the allowed-skips file at `path` lists for `harness`.

    The file maps a harness name to a list of entries, each with `suites` (a
    list of suite globs), `why` (the design reason), and optionally `cases` (a
    list of case-name globs) and `protocolVersions` (the `protocolVersion`
    values, as the suite YAML writes them, of the cases it allows).
    """
    data = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
    if not isinstance(data, dict):
        raise ValueError(f"{path} must map harness names to lists of entries")
    raw_entries = data.get(harness)
    if raw_entries is not None and not isinstance(raw_entries, list):
        raise ValueError(f"{path} {harness} must be a list of entries")
    entries: list[AllowedSkip] = []
    for index, raw in enumerate(raw_entries or []):
        where = f"{path} {harness}[{index}]"
        if not isinstance(raw, dict) or set(raw) - ALLOWED_SKIP_KEYS:
            raise ValueError(
                f"{where} must hold only {', '.join(sorted(ALLOWED_SKIP_KEYS))}"
            )
        why = raw.get("why")
        if not isinstance(why, str) or not why.strip():
            raise ValueError(f"{where} needs a non-empty `why`")
        entries.append(
            AllowedSkip(
                suites=_string_list(raw, "suites", where, required=True),
                why=why.strip(),
                cases=_string_list(raw, "cases", where, required=False),
                protocol_versions=_string_list(
                    raw, "protocolVersions", where, required=False
                ),
            )
        )
    return entries


def _check_gaps(
    records: Sequence[ManifestRecord],
    corpus: Mapping[str, set[str]],
    excluded_map: Mapping[str, str],
    allowed_skips: Sequence[AllowedSkip],
    case_versions: Mapping[str, Mapping[str, str | None]],
) -> list[Finding]:
    """Reports skipped or expected-to-fail cases the allowed skips do not cover.

    Also reports each suite glob, case pattern and protocol version of an
    entry that covers a suite in the corpus but allowed no record, so the
    file lists only skips that still happen.
    """
    findings: list[Finding] = []
    used: set[tuple[int, str, str]] = set()
    for record in records:
        if (
            record.error is not None
            or record.suite not in corpus
            or record.suite in excluded_map
            or record.case not in corpus[record.suite]
        ):
            continue
        if record.status == "xfailed":
            findings.append(
                Finding(
                    kind="GAP",
                    suite=record.suite,
                    case=record.case,
                    message=(
                        f"Expected failure {record.suite}#{record.case}:"
                        f" {record.reason}"
                    ),
                )
            )
        elif record.status == "skipped":
            version = case_versions.get(record.suite, {}).get(record.case)
            allowing = [
                (index, entry)
                for index, entry in enumerate(allowed_skips)
                if entry.allows(record, version)
            ]
            for index, entry in allowing:
                used.update(
                    (index, "suite", glob)
                    for glob in entry.matching_globs(record.suite)
                )
                used.update(
                    (index, "case", pattern)
                    for pattern in entry.matching_cases(record.case)
                )
                if entry.protocol_versions:
                    used.add((index, "protocolVersion", str(version)))
            if not allowing:
                findings.append(
                    Finding(
                        kind="GAP",
                        suite=record.suite,
                        case=record.case,
                        message=(
                            f"Skipped {record.suite}#{record.case}, which no"
                            f" allowed skip covers: {record.reason}"
                        ),
                    )
                )
    active_suites = [suite for suite in corpus if suite not in excluded_map]
    for index, entry in enumerate(allowed_skips):
        if not any(entry.covers_suite(s) for s in active_suites):
            continue
        unused = [
            ("suite", glob)
            for glob in entry.suites
            if (index, "suite", glob) not in used
            and any(_glob_to_regex(glob).match(s) for s in active_suites)
        ]
        unused.extend(
            ("case", pattern)
            for pattern in entry.cases
            if (index, "case", pattern) not in used
        )
        unused.extend(
            ("protocolVersion", version)
            for version in entry.protocol_versions
            if (index, "protocolVersion", version) not in used
        )
        for kind, value in unused:
            findings.append(
                Finding(
                    kind="UNUSED_ALLOWED_SKIP",
                    suite=", ".join(entry.suites),
                    case=value if kind == "case" else None,
                    message=(
                        f"Allowed skip for {', '.join(entry.suites)} ({entry.why}):"
                        f" {kind} {value!r} matched no skipped case"
                    ),
                )
            )
    return findings


def _check_single_record(
    record: ManifestRecord,
    corpus: Mapping[str, set[str]],
    excluded_map: Mapping[str, str],
    seen: dict[tuple[str, str], int],
) -> list[Finding]:
    schema_err = _record_schema_error(record)
    if schema_err is not None:
        return [
            Finding(
                kind="INVALID_RECORD",
                suite=record.suite,
                case=record.case or None,
                message=schema_err,
            )
        ]
    if record.suite not in corpus or record.suite in excluded_map:
        return []
    if record.case not in corpus[record.suite]:
        return [
            Finding(
                kind="UNKNOWN_CASE",
                suite=record.suite,
                case=record.case,
                message=f"Unknown case {record.case!r} in suite {record.suite}",
            )
        ]
    findings: list[Finding] = []
    key = (record.suite, record.case)
    seen[key] = seen.get(key, 0) + 1
    if seen[key] > 1:
        findings.append(
            Finding(
                kind="DUPLICATE",
                suite=record.suite,
                case=record.case,
                message=f"Duplicate record for {record.suite}#{record.case}",
            )
        )
    if record.status in REASON_REQUIRED_STATUSES and not (
        record.reason and record.reason.strip()
    ):
        findings.append(
            Finding(
                kind="UNREASONED",
                suite=record.suite,
                case=record.case,
                message=(
                    f"Status {record.status!r} requires a non-empty reason for"
                    f" {record.suite}#{record.case}"
                ),
            )
        )
    if record.status == "failed":
        findings.append(
            Finding(
                kind="FAILED",
                suite=record.suite,
                case=record.case,
                message=f"Case failed: {record.suite}#{record.case}",
            )
        )
    return findings


def compare(
    corpus: Mapping[str, set[str]],
    records: Sequence[ManifestRecord],
    excluded: Mapping[str, str] | None = None,
    allowed_skips: Sequence[AllowedSkip] | None = None,
    case_versions: Mapping[str, Mapping[str, str | None]] | None = None,
) -> list[Finding]:
    """Compares manifest records against expected corpus suites and cases.

    With `allowed_skips`, a skipped case they do not cover and any expected
    failure are findings too. `case_versions` maps each suite and case to the
    `protocolVersion` the suite YAML states, which entries listing
    `protocolVersions` match against; without it, no such entry allows a
    skip.
    """
    excluded_map = dict(excluded or {})
    findings: list[Finding] = []
    seen: dict[tuple[str, str], int] = {}

    for record in records:
        findings.extend(_check_single_record(record, corpus, excluded_map, seen))

    for suite in sorted(corpus):
        if suite in excluded_map:
            continue
        for case in sorted(corpus[suite]):
            if (suite, case) not in seen:
                findings.append(
                    Finding(
                        kind="MISSING",
                        suite=suite,
                        case=case,
                        message=f"Missing record for {suite}#{case}",
                    )
                )
    if allowed_skips is not None:
        findings.extend(
            _check_gaps(
                records, corpus, excluded_map, allowed_skips, case_versions or {}
            )
        )
    return findings


def render_matrix(records: Sequence[ManifestRecord]) -> str:
    """Renders a Markdown table of suite-by-status counts."""
    counts: dict[str, dict[str, int]] = {}
    for record in records:
        if record.error is not None or not record.suite:
            continue
        suite_counts = counts.setdefault(
            record.suite, {status: 0 for status in STATUSES}
        )
        if record.status in suite_counts:
            suite_counts[record.status] += 1

    lines = [
        "| Suite | Passed | Failed | Skipped | XFailed | Total |",
        "| :--- | ---: | ---: | ---: | ---: | ---: |",
    ]
    totals = {status: 0 for status in STATUSES}
    for suite in sorted(counts):
        row = counts[suite]
        row_total = sum(row.values())
        for status in STATUSES:
            totals[status] += row[status]
        lines.append(
            f"| `{suite}` | {row['passed']} | {row['failed']} | {row['skipped']} |"
            f" {row['xfailed']} | {row_total} |"
        )
    grand_total = sum(totals.values())
    lines.append(
        f"| **Total** | **{totals['passed']}** | **{totals['failed']}** |"
        f" **{totals['skipped']}** | **{totals['xfailed']}** |"
        f" **{grand_total}** |"
    )
    return "\n".join(lines) + "\n"


def _parse_exclusions(
    raw_excludes: Sequence[str],
    parser: argparse.ArgumentParser,
) -> dict[str, str]:
    excluded: dict[str, str] = {}
    for item in raw_excludes:
        suite, sep, reason = item.partition("=")
        suite = suite.strip()
        reason = reason.strip()
        if not sep or not suite or not reason:
            parser.error(
                f"Invalid --exclude value {item!r}; expected SUITE=REASON with a"
                " non-empty reason."
            )
        excluded[suite] = reason
    return excluded


def _build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description=(
            "Verify that an A2UI conformance harness recorded every case in its"
            " target corpora."
        )
    )
    parser.add_argument(
        "--manifest-dir",
        type=Path,
        required=True,
        help="Directory containing JSONL manifest files.",
    )
    parser.add_argument(
        "--harness",
        type=str,
        required=True,
        help="Harness name to check.",
    )
    parser.add_argument(
        "--corpus",
        action="append",
        required=True,
        dest="corpora",
        help="Corpus name from manifest_corpora.json (repeatable).",
    )
    parser.add_argument(
        "--only",
        action="append",
        default=[],
        metavar="SUITE_GLOB",
        help="Narrow the corpus to suites matching a glob (repeatable).",
    )
    parser.add_argument(
        "--exclude",
        action="append",
        default=[],
        metavar="SUITE=REASON",
        help="Exclude a suite with a required reason (repeatable).",
    )
    parser.add_argument(
        "--allowed-skips",
        type=Path,
        default=None,
        metavar="PATH",
        help=(
            "YAML file of the skips each harness may record by design. With it,"
            " any other skipped case and any expected failure is a finding."
        ),
    )
    parser.add_argument(
        "--matrix-out",
        type=Path,
        default=None,
        help="Optional path to write the Markdown suite status matrix.",
    )
    parser.add_argument(
        "--conformance-root",
        type=Path,
        default=CONFORMANCE_ROOT,
        help="Path to the conformance directory (defaults to conformance/).",
    )
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    """CLI entry point for checking executed conformance cases."""
    parser = _build_parser()
    args = parser.parse_args(argv)
    excluded = _parse_exclusions(args.exclude, parser)
    for suite, reason in sorted(excluded.items()):
        print(f"Excluded {suite}: {reason}")

    case_versions = load_case_versions(
        args.conformance_root, args.corpora, only=args.only
    )
    corpus = {suite: set(cases) for suite, cases in case_versions.items()}
    records = load_records(args.manifest_dir, args.harness)
    allowed_skips = (
        load_allowed_skips(args.allowed_skips, args.harness)
        if args.allowed_skips is not None
        else None
    )
    findings = compare(corpus, records, excluded, allowed_skips, case_versions)

    if args.matrix_out is not None:
        in_corpus_records = [
            rec
            for rec in records
            if rec.suite in corpus and rec.suite not in excluded and rec.error is None
        ]
        args.matrix_out.parent.mkdir(parents=True, exist_ok=True)
        args.matrix_out.write_text(render_matrix(in_corpus_records), encoding="utf-8")

    if findings:
        for finding in findings:
            print(finding, file=sys.stderr)
        return 1

    total_cases = sum(
        len(cases) for suite, cases in corpus.items() if suite not in excluded
    )
    print(
        f"OK ({args.harness}): verified {total_cases} cases across"
        f" {len(corpus) - len(excluded.keys() & corpus.keys())} active suites."
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())

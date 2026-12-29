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

"""Static public API surface differ for published A2UI packages.

Compares public API declarations between two git refs (`--since` and `--until`)
for a package from `.github/release_packages.json`, or across all changed
packages in a pull request (`--pr-base` / `--changed-files`).

Ecosystem backends:
  - TypeScript (`npm`): extracts baseline `.d.ts` declarations from the
    published npm tarball when `--since` matches a published version, falling
    back to an isolated `git worktree` + `yarn install --immutable` + workspace
    build for the package and its `internal_deps`. Degrades to
    `status: "unavailable"` (`reason: "anchor_build_failed"`) on failure.
  - Python (`python`): parses `ast` public exports (`__all__` and top-level
    non-underscore definitions and class members) directly from git trees.
  - Dart (`pub`): degrades to `status: "unavailable"`
    (`reason: "ecosystem_not_supported"`) and resolves `export 'src/...'`
    directives 1 level deep from `lib/*.dart` into
    `public_files_changed_approx`.
  - Swift (`swiftpm`): degrades to `status: "unavailable"`
    (`reason: "ecosystem_not_supported"`) and lists changed
    `swift/*/Sources/**/*.swift` files in `public_files_changed_approx`.

Runs on Python 3.11+ standard library only (invoking `node` with the workspace
`typescript` compiler for TypeScript `.d.ts` extraction).
"""

from __future__ import annotations

import argparse
import ast
import dataclasses
import fnmatch
import io
import json
import os
from pathlib import Path
import posixpath
import re
import subprocess
import sys
import tarfile
import tempfile
from typing import Callable, Mapping, Sequence
import urllib.error
import urllib.parse
import urllib.request

_SCRIPTS_DIR = str(Path(__file__).resolve().parent)
if _SCRIPTS_DIR not in sys.path:
    sys.path.insert(0, _SCRIPTS_DIR)

import release_notes as rn  # noqa: E402

DEFAULT_BUILD_TIMEOUT_SECONDS = 300
NETWORK_TIMEOUT_SECONDS = 60
WORKTREE_TIMEOUT_SECONDS = 60
TS_EXTRACT_TIMEOUT_SECONDS = 60
NPM_REGISTRY_PREFIX = "https://registry.npmjs.org/"
NPM_VERSION_URL = "https://registry.npmjs.org/{name}/{version}"
MAX_METADATA_BYTES = 10 * 1024 * 1024  # 10 MiB
MAX_TARBALL_BYTES = 50 * 1024 * 1024  # 50 MiB
MAX_DTS_TOTAL_BYTES = 50 * 1024 * 1024  # 50 MiB
TS_EXTRACTOR_SCRIPT = (
    Path(__file__).resolve().parents[2] / "typescript" / "scripts" / "api_surface.mjs"
)

TS_PRIMITIVES = frozenset({
    "string",
    "number",
    "boolean",
    "bigint",
    "symbol",
    "void",
    "undefined",
    "null",
    "never",
})
PY_PRIMITIVES = frozenset({
    "str",
    "int",
    "float",
    "bool",
    "bytes",
    "None",
})
TS_TOP_TYPES = frozenset({"any", "unknown"})
PY_TOP_TYPES = frozenset({"Any", "object"})

_PY_PEP585_ALIASES: dict[str, str] = {
    "Dict": "dict",
    "FrozenSet": "frozenset",
    "List": "list",
    "Tuple": "tuple",
    "Type": "type",
}
_PY_QUALIFIED_ALIASES: dict[str, str] = {
    "typing.Set": "set",
    "typing_extensions.Set": "set",
    "collections.abc.Set": "AbstractSet",
    "typing.AbstractSet": "AbstractSet",
    "typing_extensions.AbstractSet": "AbstractSet",
}
_PY_STRIP_PREFIXES: tuple[str, ...] = (
    "typing.",
    "typing_extensions.",
    "collections.abc.",
)

# Directed subtype edges for single-arg (or scalar) Python types. `tuple` only
# widens to `Sequence` for homogeneous `tuple[T, ...]` or bare `tuple`.
_PY_SUBTYPE_PARENTS: dict[str, tuple[str, ...]] = {
    "bool": ("int",),
    "int": ("float",),
    "list": ("MutableSequence",),
    "MutableSequence": ("Sequence",),
    "Sequence": ("Reversible", "Collection"),
    "set": ("MutableSet",),
    "MutableSet": ("AbstractSet",),
    "frozenset": ("AbstractSet",),
    "AbstractSet": ("Collection",),
    "Collection": ("Sized", "Iterable", "Container"),
    "dict": ("MutableMapping",),
    "MutableMapping": ("Mapping",),
}
_PY_COVARIANT_CONTAINERS = frozenset({
    "Sequence",
    "AbstractSet",
    "Collection",
    "Iterable",
    "Reversible",
    "Container",
    "frozenset",
})
_PY_TYPE_ALIAS_SUBSCRIPT_BASES = frozenset({
    "Annotated",
    "Callable",
    "Collection",
    "Dict",
    "FrozenSet",
    "Iterable",
    "List",
    "Literal",
    "Mapping",
    "MutableMapping",
    "MutableSequence",
    "MutableSet",
    "Optional",
    "Sequence",
    "Set",
    "Tuple",
    "Type",
    "Union",
    "AbstractSet",
    "dict",
    "frozenset",
    "list",
    "set",
    "tuple",
    "type",
})
_IDENT_RE = re.compile(r"\b[A-Za-z_][A-Za-z0-9_]*\b")
_MAX_ALIAS_EXPANSION_DEPTH = 6

DART_EXPORT_RE = re.compile(r"""^\s*export\s+(['"])([^'"]+)\1""", re.MULTILINE)

Fetch = Callable[[str], object]
TsDtsFetcher = Callable[[rn.PackageSpec, str, str], dict[str, str] | None]
TsWorktreeHook = Callable[[dict[str, str], Path], None]


class TsExtractorError(RuntimeError):
    """Raised when the TypeScript compiler API extractor fails."""


@dataclasses.dataclass(frozen=True)
class ParamInfo:
    """Normalized representation of one callable parameter."""

    name: str
    type_str: str
    optional: bool
    kind: str = "positional"


@dataclasses.dataclass(frozen=True)
class _PyAliasMaps:
    """Eager (stdlib/unexported) and full (eager + exported) Python alias maps."""

    eager: Mapping[str, str] | None = None
    all_aliases: Mapping[str, str] | None = None


@dataclasses.dataclass(frozen=True)
class SymbolInfo:
    """Normalized representation of one exported public API symbol."""

    name: str
    kind: str
    signature: str
    file: str
    params: tuple[ParamInfo, ...] | None = None
    return_type: str | None = None
    value_type: str | None = None
    readonly: bool = False
    optional: bool = False
    has_default: bool = False
    is_async: bool = False
    source_key: str = ""
    bases: tuple[str, ...] | None = None
    type_params: str = ""
    type_aliases: tuple[tuple[str, str], ...] = ()
    eager_aliases: tuple[tuple[str, str], ...] = ()


@dataclasses.dataclass
class PyModule:
    """Parsed AST summary of a single Python source file."""

    module_name: str
    rel_path: str
    is_init: bool
    explicit_all: list[str] | None
    defs: dict[str, SymbolInfo]
    class_members: dict[str, list[SymbolInfo]]
    imports: dict[str, tuple[str, str]]
    type_aliases: dict[str, str] = dataclasses.field(default_factory=dict)


# --- Result constructors & git helpers ---------------------------------------


def _unavailable_result(
    spec: rn.PackageSpec,
    since: str,
    until: str,
    reason: str,
    public_files: Sequence[str],
) -> dict[str, object]:
    return {
        "package": spec.id,
        "status": "unavailable",
        "reason": reason,
        "since": since,
        "until": until,
        "removed": [],
        "changed": [],
        "added": [],
        "public_files_changed_approx": sorted(set(public_files)),
    }


def _ok_result(
    spec: rn.PackageSpec,
    since: str,
    until: str,
    removed: list[dict[str, object]],
    changed: list[dict[str, object]],
    added: list[dict[str, object]],
) -> dict[str, object]:
    return {
        "package": spec.id,
        "status": "ok",
        "reason": None,
        "since": since,
        "until": until,
        "removed": removed,
        "changed": changed,
        "added": added,
        "public_files_changed_approx": [],
    }


def _git_changed_files(
    spec: rn.PackageSpec, since: str, until: str, git: rn.Git
) -> list[str]:
    try:
        output = git.run(
            ["diff", "--name-only", f"{since}..{until}", "--", *rn.pathspecs(spec)]
        )
    except subprocess.CalledProcessError:
        return []
    return sorted({
        line.strip()
        for line in output.splitlines()
        if line.strip() and _path_matches_spec(line.strip(), spec)
    })


def _git_ls_tree_files(ref: str, paths: Sequence[str], git: rn.Git) -> list[str]:
    try:
        output = git.run(["ls-tree", "-r", "--name-only", ref, "--", *paths])
    except subprocess.CalledProcessError:
        return []
    return sorted({line.strip() for line in output.splitlines() if line.strip()})


def _git_show(ref: str, rel_path: str, git: rn.Git) -> str | None:
    try:
        return git.run(["show", f"{ref}:{rel_path}"])
    except subprocess.CalledProcessError:
        return None


def _path_matches_exclude(path: str, pattern: str) -> bool:
    norm = path.replace("\\", "/").lstrip("./")
    pat = pattern.replace("\\", "/").lstrip("./")
    if pat.endswith("/"):
        return norm.startswith(pat)
    if pat.startswith("**/"):
        tail = pat[3:]
        if fnmatch.fnmatch(norm, tail) or fnmatch.fnmatch(
            posixpath.basename(norm), tail
        ):
            return True
        if tail.endswith("/**"):
            segment = f"/{tail[:-3]}/"
            return segment in f"/{norm}"
    return fnmatch.fnmatch(norm, pat)


def _path_matches_spec(path: str, spec: rn.PackageSpec) -> bool:
    norm = path.replace("\\", "/").lstrip("./")
    included = any(
        norm == p.rstrip("/") or norm.startswith(p if p.endswith("/") else f"{p}/")
        for p in spec.paths
    )
    if not included:
        return False
    return not any(_path_matches_exclude(norm, exc) for exc in spec.exclude)


def detect_changed_packages(
    changed_files: Sequence[str], specs: Sequence[rn.PackageSpec]
) -> list[rn.PackageSpec]:
    """Returns manifest packages touched by `changed_files`, preserving order."""
    return [
        spec
        for spec in specs
        if any(_path_matches_spec(path, spec) for path in changed_files)
    ]


def _primary_package_dir(spec: rn.PackageSpec) -> str:
    return spec.paths[0].rstrip("/")


# --- Balanced scanning & type/signature classification -----------------------


def _advance_quoted(text: str, start: int) -> int:
    quote = text[start]
    idx = start + 1
    while idx < len(text):
        char = text[idx]
        if char == "\\":
            idx += 2
            continue
        if char == quote:
            return idx
        idx += 1
    return len(text) - 1


_OPEN_BRACKETS = {"(": 0, "{": 1, "[": 2, "<": 3}
_CLOSE_BRACKETS = {")": 0, "}": 1, "]": 2, ">": 3}


def _step_depths(text: str, idx: int, depths: list[int], *, track_angle: bool) -> None:
    ch = text[idx]
    if ch in _OPEN_BRACKETS:
        slot = _OPEN_BRACKETS[ch]
        if slot < 3 or track_angle:
            depths[slot] += 1
        return
    if ch in _CLOSE_BRACKETS:
        slot = _CLOSE_BRACKETS[ch]
        if slot == 3 and (not track_angle or (idx > 0 and text[idx - 1] == "=")):
            return
        depths[slot] = max(0, depths[slot] - 1)


def _split_top_level(text: str, sep: str) -> list[str]:
    """Splits `text` on single-char `sep` only at bracket/quote depth 0."""
    parts: list[str] = []
    start = 0
    depths = [0, 0, 0, 0]
    idx = 0
    while idx < len(text):
        ch = text[idx]
        if ch in ("'", '"', "`"):
            idx = _advance_quoted(text, idx) + 1
            continue
        if ch == sep and not any(depths):
            parts.append(text[start:idx].strip())
            start = idx + 1
        else:
            _step_depths(text, idx, depths, track_angle=True)
        idx += 1
    tail = text[start:].strip()
    if tail:
        parts.append(tail)
    return parts


def _normalize_ws(text: str) -> str:
    return re.sub(r"\s+", " ", text.strip())


def _has_wrapping_outer_parens(text: str) -> bool:
    depth = 0
    idx = 0
    while idx < len(text) - 1:
        ch = text[idx]
        if ch in ("'", '"', "`"):
            end = _advance_quoted(text, idx)
            if end >= len(text) - 1:
                return False
            idx = end + 1
            continue
        if ch == "(":
            depth += 1
        elif ch == ")":
            depth -= 1
            if depth == 0:
                return False
        idx += 1
    return depth == 1


def _strip_outer_parens(text: str) -> str:
    cleaned = _normalize_ws(text)
    while len(cleaned) > 2 and cleaned.startswith("(") and cleaned.endswith(")"):
        if not _has_wrapping_outer_parens(cleaned):
            break
        inner = cleaned[1:-1].strip()
        if not inner:
            break
        cleaned = inner
    return cleaned


def _is_valid_generic_brackets(text: str, bracket_idx: int) -> bool:
    depth = 0
    idx = bracket_idx
    while idx < len(text) - 1:
        ch = text[idx]
        if ch in ("'", '"', "`"):
            end = _advance_quoted(text, idx)
            if end >= len(text) - 1:
                return False
            idx = end + 1
            continue
        if ch == "[":
            depth += 1
        elif ch == "]":
            depth -= 1
            if depth == 0:
                return False
        idx += 1
    return depth == 1


def _split_generic(text: str) -> tuple[str, list[str]] | None:
    if not text.endswith("]"):
        return None
    bracket_idx = text.find("[")
    if bracket_idx <= 0:
        return None
    base = text[:bracket_idx].strip()
    if not base or any(ch.isspace() or ch in "|,()<>:" for ch in base):
        return None
    if not _is_valid_generic_brackets(text, bracket_idx):
        return None
    inner = text[bracket_idx + 1 : -1].strip()
    if not inner:
        return None
    return base, _split_top_level(inner, ",")


def _has_top_level_ts_operator(text: str) -> bool:
    """Returns True when `text` has an unparenthesized TS `=>` or `?` operator."""
    depths = [0, 0, 0, 0]
    idx = 0
    while idx < len(text):
        ch = text[idx]
        if ch in ("'", '"', "`"):
            idx = _advance_quoted(text, idx) + 1
            continue
        if not any(depths):
            if ch == "?" or text.startswith("=>", idx):
                return True
        _step_depths(text, idx, depths, track_angle=True)
        idx += 1
    return False


def _find_angle_close(signature: str, start: int) -> str:
    depths = [0, 0, 0, 1]
    idx = start + 1
    while idx < len(signature):
        ch = signature[idx]
        if ch in ("'", '"', "`"):
            idx = _advance_quoted(signature, idx) + 1
            continue
        _step_depths(signature, idx, depths, track_angle=True)
        if not any(depths):
            return _normalize_ws(signature[start : idx + 1])
        idx += 1
    return ""


def _extract_angle_type_params(signature: str) -> str:
    """Extracts the leading `<...>` TS generic parameter list from `signature`."""
    depths = [0, 0, 0, 0]
    idx = 0
    while idx < len(signature):
        ch = signature[idx]
        if ch in ("'", '"', "`"):
            idx = _advance_quoted(signature, idx) + 1
            continue
        if not any(depths):
            if (
                ch == "("
                or signature.startswith(" = ", idx)
                or signature.startswith(": ", idx)
            ):
                return ""
            if ch == "<":
                return _find_angle_close(signature, idx)
        _step_depths(signature, idx, depths, track_angle=True)
        idx += 1
    return ""


def _ts_union_members(type_str: str) -> set[str]:
    cleaned = _normalize_ws(type_str)
    if not cleaned:
        return set()
    unwrapped = _strip_outer_parens(cleaned)
    if not _has_top_level_ts_operator(unwrapped):
        cleaned = unwrapped
    if _has_top_level_ts_operator(cleaned):
        return {cleaned}
    parts = _split_top_level(cleaned, "|")
    return {_normalize_ws(p) for p in parts if p.strip()}


def _normalize_type_base(base: str) -> str:
    if base in _PY_QUALIFIED_ALIASES:
        return _PY_QUALIFIED_ALIASES[base]
    stripped = base
    for prefix in _PY_STRIP_PREFIXES:
        if stripped.startswith(prefix):
            stripped = stripped[len(prefix) :]
            break
    return _PY_PEP585_ALIASES.get(stripped, stripped)


def _unwrap_quoted_forward_ref(cleaned: str) -> str | None:
    if len(cleaned) < 2 or cleaned[0] not in ("'", '"') or cleaned[-1] != cleaned[0]:
        return None
    if _advance_quoted(cleaned, 0) != len(cleaned) - 1:
        return None
    return cleaned[1:-1].strip() or None


def _add_canonical_union_member(
    sub_clean: str, members: set[str], literal_vals: set[str]
) -> None:
    sub_gen = _split_generic(sub_clean)
    if sub_gen is not None and sub_gen[0] == "Literal":
        literal_vals.update(_normalize_ws(a) for a in sub_gen[1] if a.strip())
    else:
        members.add(sub_clean)


def _canonicalize_py_union(
    union_parts: Sequence[str],
    aliases: Mapping[str, str] | None,
    *,
    depth: int,
    seen: frozenset[str],
) -> str:
    members: set[str] = set()
    literal_vals: set[str] = set()
    for part in union_parts:
        canon = _canonicalize_py_type_expr(part, aliases, _depth=depth, _seen=seen)
        for sub in _split_top_level(canon, "|"):
            sub_clean = _normalize_ws(sub)
            if sub_clean:
                _add_canonical_union_member(sub_clean, members, literal_vals)
    if literal_vals:
        members.add(f"Literal[{', '.join(sorted(literal_vals))}]")
    return " | ".join(sorted(members))


def _canonicalize_py_callable(
    args: Sequence[str],
    aliases: Mapping[str, str] | None,
    *,
    depth: int,
    seen: frozenset[str],
) -> str:
    raw_params = _normalize_ws(args[0])
    params_str = raw_params
    if raw_params.startswith("[") and raw_params.endswith("]"):
        inner_params = raw_params[1:-1].strip()
        if not inner_params:
            params_str = "[]"
        else:
            canon_params = ", ".join(
                _canonicalize_py_type_expr(p, aliases, _depth=depth, _seen=seen)
                for p in _split_top_level(inner_params, ",")
            )
            params_str = f"[{canon_params}]"
    ret_str = _canonicalize_py_type_expr(args[1], aliases, _depth=depth, _seen=seen)
    return f"Callable[{params_str}, {ret_str}]"


def _resolve_generic_base(
    raw_base: str, aliases: Mapping[str, str] | None, seen: frozenset[str]
) -> str:
    if aliases and raw_base in aliases and raw_base not in seen:
        target_base = aliases[raw_base]
        if target_base and not any(ch in target_base for ch in " []|(),"):
            raw_base = target_base
    return _normalize_type_base(raw_base)


def _canonicalize_py_generic_arg(
    arg: str,
    aliases: Mapping[str, str] | None,
    *,
    depth: int,
    seen: frozenset[str],
) -> str:
    if _normalize_ws(arg) == "...":
        return "..."
    return _canonicalize_py_type_expr(arg, aliases, _depth=depth, _seen=seen)


def _canonicalize_py_generic(
    raw_base: str,
    args: Sequence[str],
    aliases: Mapping[str, str] | None,
    *,
    depth: int,
    seen: frozenset[str],
) -> str:
    base = _resolve_generic_base(raw_base, aliases, seen)
    if base == "Optional" and len(args) == 1:
        return _canonicalize_py_type_expr(
            f"{args[0]} | None", aliases, _depth=depth, _seen=seen
        )
    if base == "Union" and args:
        return _canonicalize_py_type_expr(
            " | ".join(args), aliases, _depth=depth, _seen=seen
        )
    if base == "Literal":
        lit_args = sorted({_normalize_ws(a) for a in args if a.strip()})
        return f"Literal[{', '.join(lit_args)}]"
    if base == "Annotated" and args:
        inner_type = _canonicalize_py_type_expr(
            args[0], aliases, _depth=depth, _seen=seen
        )
        meta = [_normalize_ws(a) for a in args[1:]]
        return f"Annotated[{', '.join([inner_type, *meta])}]"
    if base == "Callable" and len(args) == 2:
        return _canonicalize_py_callable(args, aliases, depth=depth, seen=seen)
    canon_args = [
        _canonicalize_py_generic_arg(a, aliases, depth=depth, seen=seen) for a in args
    ]
    return f"{base}[{', '.join(canon_args)}]"


def _expand_py_alias_atom(
    cleaned: str,
    atom: str,
    aliases: Mapping[str, str] | None,
    *,
    depth: int,
    seen: frozenset[str],
) -> str:
    if not aliases or depth >= _MAX_ALIAS_EXPANSION_DEPTH:
        return atom
    for key in (cleaned, atom):
        if key in aliases and key not in seen:
            return _canonicalize_py_type_expr(
                aliases[key], aliases, _depth=depth + 1, _seen=seen | {key}
            )
    return atom


def _canonicalize_py_type_expr(
    type_str: str,
    aliases: Mapping[str, str] | None = None,
    *,
    _depth: int = 0,
    _seen: frozenset[str] = frozenset(),
) -> str:
    """Canonicalizes Python type expressions and optionally expands aliases."""
    cleaned = _strip_outer_parens(type_str)
    if not cleaned:
        return ""
    inner_ref = _unwrap_quoted_forward_ref(cleaned)
    if inner_ref is not None:
        return _canonicalize_py_type_expr(
            inner_ref, aliases, _depth=_depth, _seen=_seen
        )
    union_parts = _split_top_level(cleaned, "|")
    if len(union_parts) > 1:
        return _canonicalize_py_union(union_parts, aliases, depth=_depth, seen=_seen)
    generic = _split_generic(cleaned)
    if generic is not None:
        return _canonicalize_py_generic(
            generic[0], generic[1], aliases, depth=_depth, seen=_seen
        )
    atom = _normalize_type_base(cleaned)
    return _expand_py_alias_atom(cleaned, atom, aliases, depth=_depth, seen=_seen)


def _py_union_members(type_str: str) -> set[str]:
    canon = _canonicalize_py_type_expr(type_str)
    if not canon:
        return set()
    parts = _split_top_level(canon, "|")
    return {_normalize_ws(p) for p in parts if p.strip()}


def _bare_type_base(atom: str) -> str:
    gen = _split_generic(atom)
    return gen[0] if gen is not None else atom


def _is_base_subtype(sub_base: str, sup_base: str) -> bool:
    if sub_base == sup_base:
        return True
    frontier = list(_PY_SUBTYPE_PARENTS.get(sub_base, ()))
    visited: set[str] = set()
    while frontier:
        cur = frontier.pop()
        if cur == sup_base:
            return True
        if cur in visited:
            continue
        visited.add(cur)
        frontier.extend(_PY_SUBTYPE_PARENTS.get(cur, ()))
    return False


def _is_py_bare_subtype(
    sub: str,
    sup: str,
    sub_gen: tuple[str, list[str]] | None,
    *,
    allow_bare_generic: bool,
) -> bool:
    if sub_gen is None:
        if sub == "tuple" and _is_base_subtype("Sequence", sup):
            return True
        return _is_base_subtype(sub, sup)
    sub_base, _ = sub_gen
    if not allow_bare_generic and sub_base == sup:
        return False
    if sub_base == "tuple":
        return sup == "tuple" or _is_base_subtype("Sequence", sup)
    return _is_base_subtype(sub_base, sup)


def _is_py_tuple_subtype(
    sub_args: Sequence[str],
    sup_args: Sequence[str],
    *,
    allow_bare_generic: bool,
) -> bool:
    sub_is_hom = len(sub_args) == 2 and sub_args[1] == "..."
    sup_is_hom = len(sup_args) == 2 and sup_args[1] == "..."
    if sub_is_hom and sup_is_hom:
        return _is_py_type_subtype(
            sub_args[0], sup_args[0], allow_bare_generic=allow_bare_generic
        )
    if not sub_is_hom and sup_is_hom:
        if list(sub_args) == ["()"]:
            return True
        return all(
            _is_py_type_subtype(sa, sup_args[0], allow_bare_generic=allow_bare_generic)
            for sa in sub_args
        )
    if sub_is_hom or list(sub_args) == ["()"] or list(sup_args) == ["()"]:
        return False
    return len(sub_args) == len(sup_args) and all(
        _is_py_type_subtype(sa, ta, allow_bare_generic=allow_bare_generic)
        for sa, ta in zip(sub_args, sup_args)
    )


def _is_py_generic_args_subtype(
    sub_base: str,
    sub_args: Sequence[str],
    sup_base: str,
    sup_args: Sequence[str],
    *,
    allow_bare_generic: bool,
) -> bool:
    if not _is_base_subtype(sub_base, sup_base) or len(sub_args) != len(sup_args):
        return False
    if sup_base in _PY_COVARIANT_CONTAINERS:
        return all(
            _is_py_type_subtype(sa, ta, allow_bare_generic=allow_bare_generic)
            for sa, ta in zip(sub_args, sup_args)
        )
    if sup_base == "Mapping" and len(sub_args) == 2:
        return sub_args[0] == sup_args[0] and _is_py_type_subtype(
            sub_args[1], sup_args[1], allow_bare_generic=allow_bare_generic
        )
    return all(sa == ta for sa, ta in zip(sub_args, sup_args))


def _is_py_atomic_subtype(
    sub: str, sup: str, *, allow_bare_generic: bool = True
) -> bool:
    if sub == sup or sup in PY_TOP_TYPES:
        return True
    sub_gen = _split_generic(sub)
    sup_gen = _split_generic(sup)
    if sup_gen is None:
        return _is_py_bare_subtype(
            sub, sup, sub_gen, allow_bare_generic=allow_bare_generic
        )
    if sub_gen is None:
        return False
    sub_base, sub_args = sub_gen
    sup_base, sup_args = sup_gen
    if sub_base == "Literal" and sup_base == "Literal":
        return set(sub_args) <= set(sup_args)
    if sub_base == "tuple" and sup_base == "tuple":
        return _is_py_tuple_subtype(
            sub_args, sup_args, allow_bare_generic=allow_bare_generic
        )
    if sub_base == "tuple":
        if len(sub_args) != 2 or sub_args[1] != "...":
            return False
        sub_base, sub_args = "Sequence", [sub_args[0]]
    return _is_py_generic_args_subtype(
        sub_base, sub_args, sup_base, sup_args, allow_bare_generic=allow_bare_generic
    )


def _is_py_union_subtype(
    sub_set: set[str], sup_set: set[str], *, allow_bare_generic: bool = True
) -> bool:
    if not sub_set or not sup_set:
        return False
    return all(
        any(
            _is_py_atomic_subtype(sub_m, sup_m, allow_bare_generic=allow_bare_generic)
            for sup_m in sup_set
        )
        for sub_m in sub_set
    )


def _is_py_type_subtype(
    sub_canon: str, sup_canon: str, *, allow_bare_generic: bool = True
) -> bool:
    if sub_canon == sup_canon:
        return True
    return _is_py_union_subtype(
        _py_union_members(sub_canon),
        _py_union_members(sup_canon),
        allow_bare_generic=allow_bare_generic,
    )


def _is_strict_py_narrowing(narrow_set: set[str], wide_set: set[str]) -> bool:
    """Returns True when `narrow_set` strictly narrows `wide_set` beyond bare generics."""
    if _is_py_union_subtype(narrow_set, wide_set, allow_bare_generic=False):
        return True
    if not _is_py_union_subtype(narrow_set, wide_set, allow_bare_generic=True):
        return False
    narrow_bases = {_bare_type_base(m) for m in narrow_set}
    return any(
        not _is_py_union_subtype({w}, narrow_set, allow_bare_generic=True)
        and _bare_type_base(w) not in narrow_bases
        for w in wide_set
    )


def _are_disjoint_primitives(
    before_set: set[str], after_set: set[str], *, primitives: frozenset[str]
) -> bool:
    if not before_set or not after_set:
        return False
    if before_set.issubset(primitives) and after_set.issubset(primitives):
        return before_set.isdisjoint(after_set)
    return False


def _compare_ts_param_type(
    b_norm: str, a_norm: str, b_set: set[str], a_set: set[str]
) -> bool | str:
    if a_norm in TS_TOP_TYPES or b_set < a_set:
        return False
    if b_norm in TS_TOP_TYPES or a_set < b_set:
        return True
    return "unknown"


def _compare_ts_return_type(
    b_norm: str, a_norm: str, b_set: set[str], a_set: set[str]
) -> bool | str:
    if b_norm in TS_TOP_TYPES or a_set < b_set:
        return False
    if a_norm in TS_TOP_TYPES or b_set < a_set:
        return True
    return "unknown"


def _compare_ts_value_type(b_norm: str, b_set: set[str], a_set: set[str]) -> bool | str:
    if a_set < b_set or b_norm in TS_TOP_TYPES:
        return True
    if b_set < a_set and (a_set - b_set) & {"undefined", "null"}:
        return True
    return "unknown"


def _compare_ts_types(before: str, after: str, position: str) -> bool | str:
    b_norm = _normalize_ws(before)
    a_norm = _normalize_ws(after)
    if b_norm == a_norm:
        return False
    if not b_norm or not a_norm:
        return "unknown"
    b_set = _ts_union_members(b_norm)
    a_set = _ts_union_members(a_norm)
    if b_set == a_set:
        return False
    if _are_disjoint_primitives(b_set, a_set, primitives=TS_PRIMITIVES):
        return True
    if position == "param":
        return _compare_ts_param_type(b_norm, a_norm, b_set, a_set)
    if position == "return":
        return _compare_ts_return_type(b_norm, a_norm, b_set, a_set)
    return _compare_ts_value_type(b_norm, b_set, a_set)


def _compare_py_param_type(
    b_norm: str, a_norm: str, b_set: set[str], a_set: set[str]
) -> bool | str:
    if a_norm in PY_TOP_TYPES or _is_py_union_subtype(b_set, a_set):
        return False
    if b_norm in PY_TOP_TYPES or _is_strict_py_narrowing(a_set, b_set):
        return True
    if _are_disjoint_primitives(b_set, a_set, primitives=PY_PRIMITIVES):
        return True
    return "unknown"


def _compare_py_return_type(
    b_norm: str, a_norm: str, b_set: set[str], a_set: set[str]
) -> bool | str:
    if b_norm in PY_TOP_TYPES or _is_py_union_subtype(a_set, b_set):
        return False
    if a_norm in PY_TOP_TYPES or _is_strict_py_narrowing(b_set, a_set):
        return True
    if _are_disjoint_primitives(b_set, a_set, primitives=PY_PRIMITIVES):
        return True
    return "unknown"


def _compare_py_value_type(b_norm: str, b_set: set[str], a_set: set[str]) -> bool | str:
    if _are_disjoint_primitives(b_set, a_set, primitives=PY_PRIMITIVES):
        return True
    if b_norm in PY_TOP_TYPES or _is_strict_py_narrowing(a_set, b_set):
        return True
    if _is_py_union_subtype(b_set, a_set) and "None" in (a_set - b_set):
        return True
    return "unknown"


def _symbol_alias_maps(sym: SymbolInfo) -> _PyAliasMaps:
    eager = dict(sym.eager_aliases) if sym.eager_aliases else None
    all_aliases = dict(sym.type_aliases) if sym.type_aliases else None
    return _PyAliasMaps(eager=eager, all_aliases=all_aliases)


def _compare_types(
    before: str,
    after: str,
    position: str,
    *,
    python_types: bool = False,
    before_aliases: _PyAliasMaps | None = None,
    after_aliases: _PyAliasMaps | None = None,
) -> bool | str:
    """Compares two type strings for breakingness at `position`.

    `position` is `"param"` (contravariant), `"return"` (covariant), or
    `"value"` (property/type-alias). Returns True, False, or `"unknown"`.
    """
    if not python_types:
        return _compare_ts_types(before, after, position)
    b_eager = before_aliases.eager if before_aliases else None
    a_eager = after_aliases.eager if after_aliases else None
    b_plain = _canonicalize_py_type_expr(before, b_eager)
    a_plain = _canonicalize_py_type_expr(after, a_eager)
    if b_plain == a_plain:
        return False
    if not b_plain or not a_plain:
        return "unknown"
    b_all = before_aliases.all_aliases if before_aliases else None
    a_all = after_aliases.all_aliases if after_aliases else None
    b_norm = _canonicalize_py_type_expr(before, b_all) if b_all else b_plain
    a_norm = _canonicalize_py_type_expr(after, a_all) if a_all else a_plain
    if b_norm == a_norm:
        return False
    b_set = _py_union_members(b_norm)
    a_set = _py_union_members(a_norm)
    if b_set == a_set:
        return False
    if position == "param":
        return _compare_py_param_type(b_norm, a_norm, b_set, a_set)
    if position == "return":
        return _compare_py_return_type(b_norm, a_norm, b_set, a_set)
    return _compare_py_value_type(b_norm, b_set, a_set)


def _py_types_semantically_equal(
    before: str,
    after: str,
    before_aliases: _PyAliasMaps | None = None,
    after_aliases: _PyAliasMaps | None = None,
) -> bool:
    """Returns True if two Python type annotations are equivalent after normalization.

    Expands stdlib disambiguations and unexported aliases eagerly so binding
    changes that do not appear as their own exported symbol are caught, while
    leaving unchanged exported-alias references unexpanded to avoid fan-out.
    """
    b_eager = before_aliases.eager if before_aliases else None
    a_eager = after_aliases.eager if after_aliases else None
    b_plain = _canonicalize_py_type_expr(before, b_eager)
    a_plain = _canonicalize_py_type_expr(after, a_eager)
    if b_plain == a_plain:
        return True
    b_all = before_aliases.all_aliases if before_aliases else None
    a_all = after_aliases.all_aliases if after_aliases else None
    if not b_all and not a_all:
        return False
    b_exp = _canonicalize_py_type_expr(before, b_all) if b_all else b_plain
    a_exp = _canonicalize_py_type_expr(after, a_all) if a_all else a_plain
    return b_exp == a_exp


def _combine_breaking(current: bool | str, incoming: bool | str) -> bool | str:
    if current is True or incoming is True:
        return True
    if current == "unknown" or incoming == "unknown":
        return "unknown"
    return False


def _split_param_kinds(
    params: Sequence[ParamInfo],
) -> tuple[list[ParamInfo], dict[str, ParamInfo], bool, bool]:
    positional: list[ParamInfo] = []
    kwonly: dict[str, ParamInfo] = {}
    has_vararg = False
    has_kwarg = False
    for param in params:
        if param.kind in ("positional", "posonly"):
            positional.append(param)
        elif param.kind == "kwonly":
            kwonly[param.name] = param
        elif param.kind in ("vararg", "rest"):
            has_vararg = True
        elif param.kind == "kwarg":
            has_kwarg = True
    return positional, kwonly, has_vararg, has_kwarg


def _eager_aliases_differ(
    before_aliases: _PyAliasMaps | None, after_aliases: _PyAliasMaps | None
) -> bool:
    b_eager = before_aliases.eager if before_aliases else None
    a_eager = after_aliases.eager if after_aliases else None
    return b_eager != a_eager


def _compare_single_param(
    old: ParamInfo,
    new: ParamInfo,
    *,
    check_name: bool,
    python_types: bool = False,
    before_aliases: _PyAliasMaps | None = None,
    after_aliases: _PyAliasMaps | None = None,
) -> bool | str:
    if old.optional and not new.optional:
        return True
    if old.kind != new.kind and new.kind in ("posonly", "kwonly"):
        return True
    if check_name and old.kind == "positional" and old.name != new.name:
        return True
    if old.type_str != new.type_str or (
        python_types and _eager_aliases_differ(before_aliases, after_aliases)
    ):
        return _compare_types(
            old.type_str,
            new.type_str,
            "param",
            python_types=python_types,
            before_aliases=before_aliases,
            after_aliases=after_aliases,
        )
    return False


def _compare_positional_params(
    old_pos: Sequence[ParamInfo],
    new_pos: Sequence[ParamInfo],
    old_vararg: bool,
    new_vararg: bool,
    *,
    check_names: bool,
    python_types: bool = False,
    before_aliases: _PyAliasMaps | None = None,
    after_aliases: _PyAliasMaps | None = None,
) -> bool | str:
    if old_vararg and not new_vararg:
        return True
    if len(new_pos) < len(old_pos) and not new_vararg:
        return True
    verdict: bool | str = False
    for old_p, new_p in zip(old_pos, new_pos):
        verdict = _combine_breaking(
            verdict,
            _compare_single_param(
                old_p,
                new_p,
                check_name=check_names,
                python_types=python_types,
                before_aliases=before_aliases,
                after_aliases=after_aliases,
            ),
        )
    for extra in new_pos[len(old_pos) :]:
        if not extra.optional:
            return True
    return verdict


def _compare_kwonly_params(
    old_kw: dict[str, ParamInfo],
    new_kw: dict[str, ParamInfo],
    old_kwarg: bool,
    new_kwarg: bool,
    *,
    python_types: bool = False,
    before_aliases: _PyAliasMaps | None = None,
    after_aliases: _PyAliasMaps | None = None,
) -> bool | str:
    if old_kwarg and not new_kwarg:
        return True
    verdict: bool | str = False
    for name, old_p in old_kw.items():
        if name not in new_kw:
            if not new_kwarg:
                return True
            continue
        verdict = _combine_breaking(
            verdict,
            _compare_single_param(
                old_p,
                new_kw[name],
                check_name=False,
                python_types=python_types,
                before_aliases=before_aliases,
                after_aliases=after_aliases,
            ),
        )
    for name, new_p in new_kw.items():
        if name not in old_kw and not new_p.optional:
            return True
    return verdict


def _classify_callable_change(
    before: SymbolInfo,
    after: SymbolInfo,
    *,
    check_param_names: bool,
    python_types: bool = False,
) -> bool | str:
    if before.is_async != after.is_async or before.optional != after.optional:
        return True
    if (
        before.kind == "constructor"
        and not before.signature.startswith("protected ")
        and after.signature.startswith("protected ")
    ):
        return True
    if before.params is None or after.params is None:
        return "unknown"
    before_aliases = _symbol_alias_maps(before) if python_types else None
    after_aliases = _symbol_alias_maps(after) if python_types else None
    old_pos, old_kw, old_var, old_kwarg = _split_param_kinds(before.params)
    new_pos, new_kw, new_var, new_kwarg = _split_param_kinds(after.params)
    verdict = _compare_positional_params(
        old_pos,
        new_pos,
        old_var,
        new_var,
        check_names=check_param_names,
        python_types=python_types,
        before_aliases=before_aliases,
        after_aliases=after_aliases,
    )
    verdict = _combine_breaking(
        verdict,
        _compare_kwonly_params(
            old_kw,
            new_kw,
            old_kwarg,
            new_kwarg,
            python_types=python_types,
            before_aliases=before_aliases,
            after_aliases=after_aliases,
        ),
    )
    if before.return_type != after.return_type or (
        python_types and _eager_aliases_differ(before_aliases, after_aliases)
    ):
        ret_verdict = _compare_types(
            before.return_type or "",
            after.return_type or "",
            "return",
            python_types=python_types,
            before_aliases=before_aliases,
            after_aliases=after_aliases,
        )
        verdict = _combine_breaking(verdict, ret_verdict)
    if before.type_params != after.type_params:
        verdict = _combine_breaking(verdict, "unknown")
    if not python_types and _extract_angle_type_params(
        before.signature
    ) != _extract_angle_type_params(after.signature):
        verdict = _combine_breaking(verdict, "unknown")
    return verdict


def _classify_property_change(
    before: SymbolInfo, after: SymbolInfo, *, python_types: bool = False
) -> bool | str:
    if before.optional != after.optional:
        return True
    if before.has_default and not after.has_default:
        return True
    if not before.readonly and after.readonly:
        return True
    before_aliases = _symbol_alias_maps(before) if python_types else None
    after_aliases = _symbol_alias_maps(after) if python_types else None
    return _compare_types(
        before.value_type or "",
        after.value_type or "",
        "value",
        python_types=python_types,
        before_aliases=before_aliases,
        after_aliases=after_aliases,
    )


def _canonical_class_bases(sym: SymbolInfo) -> tuple[str, ...] | None:
    if sym.bases is None:
        return None
    aliases = dict(sym.type_aliases) if sym.type_aliases else None
    normalized: list[str] = []
    for base in sym.bases:
        canon = _canonicalize_py_type_expr(base, aliases)
        if canon and canon != "object":
            normalized.append(canon)
    return tuple(normalized)


def _classify_class_change(
    before: SymbolInfo, after: SymbolInfo, *, python_types: bool = False
) -> bool | str:
    if not python_types or before.type_params != after.type_params:
        return "unknown"
    old_bases = _canonical_class_bases(before)
    new_bases = _canonical_class_bases(after)
    if old_bases is None or new_bases is None:
        return "unknown"
    old_set = set(old_bases)
    new_set = set(new_bases)
    removed_bases = old_set - new_set
    added_bases = new_set - old_set
    if removed_bases and not added_bases:
        return True
    if removed_bases and added_bases:
        return "unknown"
    if (
        added_bases
        and len(new_bases) > len(old_bases)
        and new_bases[: len(old_bases)] == old_bases
    ):
        return False
    return "unknown"


def _classify_value_symbol_change(
    before: SymbolInfo, after: SymbolInfo, *, python_types: bool
) -> bool | str:
    if not before.value_type or not after.value_type:
        return "unknown"
    before_aliases = _symbol_alias_maps(before) if python_types else None
    after_aliases = _symbol_alias_maps(after) if python_types else None
    verdict = _compare_types(
        before.value_type,
        after.value_type,
        "value",
        python_types=python_types,
        before_aliases=before_aliases,
        after_aliases=after_aliases,
    )
    if before.type_params != after.type_params:
        verdict = _combine_breaking(verdict, "unknown")
    if (
        not python_types
        and before.kind == "type"
        and _extract_angle_type_params(before.signature)
        != _extract_angle_type_params(after.signature)
    ):
        verdict = _combine_breaking(verdict, "unknown")
    return verdict


def _classify_symbol_change(
    before: SymbolInfo,
    after: SymbolInfo,
    *,
    check_param_names: bool,
    python_types: bool = False,
) -> bool | str:
    if before.kind != after.kind:
        return True
    if before.params is not None or after.params is not None:
        return _classify_callable_change(
            before,
            after,
            check_param_names=check_param_names,
            python_types=python_types,
        )
    if before.kind == "class":
        return _classify_class_change(before, after, python_types=python_types)
    if before.kind == "property":
        return _classify_property_change(before, after, python_types=python_types)
    if before.kind in ("type", "const", "variable"):
        return _classify_value_symbol_change(before, after, python_types=python_types)
    if before.kind == "enum_member":
        return True
    return "unknown"


def _parent_container(symbol_name: str) -> str | None:
    prefix, sep, bare = symbol_name.rpartition(":")
    if "." not in bare:
        return None
    parent_bare = bare.rsplit(".", 1)[0]
    return f"{prefix}{sep}{parent_bare}"


def _py_callable_matches(
    old_sym: SymbolInfo,
    new_sym: SymbolInfo,
    old_aliases: _PyAliasMaps,
    new_aliases: _PyAliasMaps,
) -> bool:
    assert old_sym.params is not None and new_sym.params is not None
    if len(old_sym.params) != len(new_sym.params):
        return False
    for old_p, new_p in zip(old_sym.params, new_sym.params):
        if (
            old_p.name != new_p.name
            or old_p.optional != new_p.optional
            or old_p.kind != new_p.kind
        ):
            return False
        if not _py_types_semantically_equal(
            old_p.type_str, new_p.type_str, old_aliases, new_aliases
        ):
            return False
    return _py_types_semantically_equal(
        old_sym.return_type or "",
        new_sym.return_type or "",
        old_aliases,
        new_aliases,
    )


def _py_symbol_matches(old_sym: SymbolInfo, new_sym: SymbolInfo) -> bool:
    if old_sym.kind == "class":
        old_bases = _canonical_class_bases(old_sym)
        new_bases = _canonical_class_bases(new_sym)
        return (
            old_bases is not None and new_bases is not None and old_bases == new_bases
        )
    old_aliases = _symbol_alias_maps(old_sym)
    new_aliases = _symbol_alias_maps(new_sym)
    if old_sym.params is not None and new_sym.params is not None:
        return _py_callable_matches(old_sym, new_sym, old_aliases, new_aliases)
    if old_sym.kind == "property":
        return _py_types_semantically_equal(
            old_sym.value_type or "",
            new_sym.value_type or "",
            old_aliases,
            new_aliases,
        )
    if (
        old_sym.kind in ("type", "const", "variable")
        and old_sym.value_type is not None
        and new_sym.value_type is not None
    ):
        return _py_types_semantically_equal(
            old_sym.value_type, new_sym.value_type, old_aliases, new_aliases
        )
    return False


def _symbols_match(
    old_sym: SymbolInfo, new_sym: SymbolInfo, *, python_types: bool = False
) -> bool:
    if (
        old_sym.kind != new_sym.kind
        or old_sym.readonly != new_sym.readonly
        or old_sym.optional != new_sym.optional
        or old_sym.has_default != new_sym.has_default
        or old_sym.is_async != new_sym.is_async
        or old_sym.type_params != new_sym.type_params
    ):
        return False
    if old_sym.signature == new_sym.signature and (
        not python_types or old_sym.eager_aliases == new_sym.eager_aliases
    ):
        return True
    if not python_types:
        return False
    return _py_symbol_matches(old_sym, new_sym)


def _diff_symbol_maps(
    before: dict[str, SymbolInfo],
    after: dict[str, SymbolInfo],
    *,
    check_param_names: bool = False,
    python_types: bool = False,
) -> tuple[list[dict[str, object]], list[dict[str, object]], list[dict[str, object]]]:
    removed_names = set(before) - set(after)
    added_names = set(after) - set(before)
    common_names = sorted(set(before) & set(after))

    removed: list[dict[str, object]] = []
    for name in sorted(removed_names):
        parent = _parent_container(name)
        if parent and parent in removed_names:
            continue
        sym = before[name]
        removed.append({"symbol": sym.name, "kind": sym.kind, "file": sym.file})

    changed: list[dict[str, object]] = []
    for name in common_names:
        old_sym = before[name]
        new_sym = after[name]
        if _symbols_match(old_sym, new_sym, python_types=python_types):
            continue
        breaking = _classify_symbol_change(
            old_sym,
            new_sym,
            check_param_names=check_param_names,
            python_types=python_types,
        )
        changed.append({
            "symbol": new_sym.name,
            "kind": new_sym.kind,
            "breaking": breaking,
            "before": old_sym.signature,
            "after": new_sym.signature,
        })

    added: list[dict[str, object]] = []
    for name in sorted(added_names):
        parent = _parent_container(name)
        if parent and parent in added_names:
            continue
        sym = after[name]
        added.append({"symbol": sym.name, "kind": sym.kind, "file": sym.file})

    return removed, changed, added


# --- Python AST surface extractor --------------------------------------------


def _extract_string_list(node: ast.AST) -> list[str] | None:
    if not isinstance(node, (ast.List, ast.Tuple)):
        return None
    values: list[str] = []
    for elt in node.elts:
        if isinstance(elt, ast.Constant) and isinstance(elt.value, str):
            values.append(elt.value)
    return values


def _targets_all(targets: Sequence[ast.AST]) -> bool:
    return any(isinstance(t, ast.Name) and t.id == "__all__" for t in targets)


def _update_py_all_from_stmt(
    stmt: ast.stmt, current: list[str] | None
) -> list[str] | None:
    if isinstance(stmt, ast.Assign) and _targets_all(stmt.targets):
        parsed = _extract_string_list(stmt.value)
        return parsed if parsed is not None else current
    if (
        isinstance(stmt, ast.AnnAssign)
        and isinstance(stmt.target, ast.Name)
        and stmt.target.id == "__all__"
        and stmt.value is not None
    ):
        parsed = _extract_string_list(stmt.value)
        return parsed if parsed is not None else current
    if (
        isinstance(stmt, ast.AugAssign)
        and isinstance(stmt.target, ast.Name)
        and stmt.target.id == "__all__"
    ):
        parsed = _extract_string_list(stmt.value)
        return (current or []) + parsed if parsed is not None else current
    return current


def _extract_py_all(tree: ast.Module) -> list[str] | None:
    names: list[str] | None = None
    for stmt in tree.body:
        names = _update_py_all_from_stmt(stmt, names)
    return names


def _resolve_relative_module(
    current_module: str, is_init: bool, level: int, target: str | None
) -> str:
    if level == 0:
        return target or ""
    parts = current_module.split(".") if current_module else []
    base = parts if is_init else parts[:-1]
    trim = level - 1
    prefix = base[: max(0, len(base) - trim)] if trim else base
    if target:
        return ".".join([*prefix, target]) if prefix else target
    return ".".join(prefix)


def _extract_py_imports(
    tree: ast.Module, module_name: str, is_init: bool
) -> dict[str, tuple[str, str]]:
    imports: dict[str, tuple[str, str]] = {}
    for stmt in tree.body:
        if not isinstance(stmt, ast.ImportFrom):
            continue
        target_mod = _resolve_relative_module(
            module_name, is_init, stmt.level, stmt.module
        )
        for alias in stmt.names:
            if alias.name == "*":
                continue
            local = alias.asname or alias.name
            imports[local] = (target_mod, alias.name)
    return imports


def _py_ann(node: ast.AST | None) -> str:
    if node is None:
        return ""
    return _normalize_ws(ast.unparse(node))


def _extract_py_params(
    func_node: ast.FunctionDef | ast.AsyncFunctionDef, *, drop_first: bool
) -> tuple[ParamInfo, ...]:
    args = func_node.args
    pos_all = list(args.posonlyargs) + list(args.args)
    defaults = list(args.defaults)
    first_default_idx = len(pos_all) - len(defaults)
    posonly_count = len(args.posonlyargs)

    params: list[ParamInfo] = []
    for idx, arg in enumerate(pos_all):
        if drop_first and idx == 0:
            continue
        kind = "posonly" if idx < posonly_count else "positional"
        params.append(
            ParamInfo(
                name=arg.arg,
                type_str=_py_ann(arg.annotation),
                optional=idx >= first_default_idx,
                kind=kind,
            )
        )
    if args.vararg:
        params.append(
            ParamInfo(
                name=args.vararg.arg,
                type_str=_py_ann(args.vararg.annotation),
                optional=True,
                kind="vararg",
            )
        )
    for arg, default in zip(args.kwonlyargs, args.kw_defaults):
        params.append(
            ParamInfo(
                name=arg.arg,
                type_str=_py_ann(arg.annotation),
                optional=default is not None,
                kind="kwonly",
            )
        )
    if args.kwarg:
        params.append(
            ParamInfo(
                name=args.kwarg.arg,
                type_str=_py_ann(args.kwarg.annotation),
                optional=True,
                kind="kwarg",
            )
        )
    return tuple(params)


def _format_py_param(param: ParamInfo) -> str:
    prefix = "*" if param.kind == "vararg" else "**" if param.kind == "kwarg" else ""
    ann = f": {param.type_str}" if param.type_str else ""
    default = " = ..." if param.optional and not prefix else ""
    return f"{prefix}{param.name}{ann}{default}"


def _render_py_param_tokens(params: Sequence[ParamInfo]) -> list[str]:
    has_vararg = any(p.kind == "vararg" for p in params)
    rendered: list[str] = []
    seen_posonly = False
    emitted_star = False
    for param in params:
        if seen_posonly and param.kind != "posonly":
            rendered.append("/")
            seen_posonly = False
        seen_posonly = seen_posonly or param.kind == "posonly"
        if param.kind == "kwonly" and not emitted_star and not has_vararg:
            rendered.append("*")
            emitted_star = True
        rendered.append(_format_py_param(param))
    if seen_posonly:
        rendered.append("/")
    return rendered


def _format_py_type_params(node: ast.AST) -> str:
    params = getattr(node, "type_params", None)
    if not params:
        return ""
    return f"[{', '.join(_py_ann(tp) for tp in params)}]"


def _format_py_callable(
    name: str,
    is_async: bool,
    params: Sequence[ParamInfo],
    return_type: str,
    *,
    type_params: str = "",
) -> str:
    rendered = _render_py_param_tokens(params)
    prefix = "async def " if is_async else "def "
    ret = f" -> {return_type}" if return_type else ""
    return f"{prefix}{name}{type_params}({', '.join(rendered)}){ret}"


def _decorator_names(node: ast.FunctionDef | ast.AsyncFunctionDef) -> set[str]:
    names: set[str] = set()
    for dec in node.decorator_list:
        if isinstance(dec, ast.Name):
            names.add(dec.id)
        elif isinstance(dec, ast.Attribute):
            names.add(dec.attr)
    return names


def _build_py_func_symbol(
    node: ast.FunctionDef | ast.AsyncFunctionDef,
    full_name: str,
    kind: str,
    rel_path: str,
    *,
    drop_first: bool,
) -> SymbolInfo:
    is_async = isinstance(node, ast.AsyncFunctionDef)
    params = _extract_py_params(node, drop_first=drop_first)
    ret = _py_ann(node.returns)
    tp_str = _format_py_type_params(node)
    sig = _format_py_callable(full_name, is_async, params, ret, type_params=tp_str)
    return SymbolInfo(
        name=full_name,
        kind=kind,
        signature=sig,
        file=rel_path,
        params=params,
        return_type=ret,
        is_async=is_async,
        source_key=f"{rel_path}:{full_name}",
        type_params=tp_str,
    )


def _is_enum_class(class_node: ast.ClassDef) -> bool:
    for base in class_node.bases:
        base_name = _py_ann(base).rsplit(".", 1)[-1]
        if base_name.endswith(("Enum", "Flag")):
            return True
    return False


def _py_property_symbol(
    full_name: str, val_type: str, rel_path: str, *, readonly: bool
) -> SymbolInfo:
    prefix = "readonly property" if readonly else "property"
    sig = f"{prefix} {full_name}: {val_type}" if val_type else f"{prefix} {full_name}"
    return SymbolInfo(
        name=full_name,
        kind="property",
        signature=sig,
        file=rel_path,
        value_type=val_type,
        readonly=readonly,
        source_key=f"{rel_path}:{full_name}",
    )


def _py_class_member_from_assign(
    cls_name: str, stmt: ast.Assign, rel_path: str, *, is_enum: bool
) -> list[SymbolInfo]:
    val_str = _normalize_ws(ast.unparse(stmt.value))
    kind = "enum_member" if is_enum else "const"
    members: list[SymbolInfo] = []
    for target in stmt.targets:
        if not isinstance(target, ast.Name) or target.id.startswith("_"):
            continue
        full_name = f"{cls_name}.{target.id}"
        members.append(
            SymbolInfo(
                name=full_name,
                kind=kind,
                signature=f"{full_name} = {val_str}",
                file=rel_path,
                value_type=None,
                readonly=True,
                source_key=f"{rel_path}:{full_name}",
            )
        )
    return members


def _apply_py_func_member(
    cls_name: str,
    stmt: ast.FunctionDef | ast.AsyncFunctionDef,
    rel_path: str,
    by_name: dict[str, SymbolInfo],
) -> None:
    if stmt.name.startswith("_") and stmt.name != "__init__":
        return
    decs = _decorator_names(stmt)
    full_name = f"{cls_name}.{stmt.name}"
    if "deleter" in decs:
        return
    if "setter" in decs:
        existing = by_name.get(full_name)
        if existing is not None and existing.kind == "property":
            by_name[full_name] = _py_property_symbol(
                full_name, existing.value_type or "", rel_path, readonly=False
            )
        return
    if "property" in decs:
        by_name[full_name] = _py_property_symbol(
            full_name, _py_ann(stmt.returns), rel_path, readonly=True
        )
        return
    by_name[full_name] = _build_py_func_symbol(
        stmt,
        full_name,
        "method",
        rel_path,
        drop_first="staticmethod" not in decs,
    )


def _py_class_member_from_ann(
    cls_name: str, stmt: ast.AnnAssign, rel_path: str
) -> SymbolInfo | None:
    if not isinstance(stmt.target, ast.Name) or stmt.target.id.startswith("_"):
        return None
    full_name = f"{cls_name}.{stmt.target.id}"
    ann = _py_ann(stmt.annotation)
    has_default = stmt.value is not None
    default_suffix = " = ..." if has_default else ""
    return SymbolInfo(
        name=full_name,
        kind="property",
        signature=f"{full_name}: {ann}{default_suffix}",
        file=rel_path,
        value_type=ann,
        has_default=has_default,
        source_key=f"{rel_path}:{full_name}",
    )


def _extract_py_class_members(
    class_node: ast.ClassDef, rel_path: str
) -> list[SymbolInfo]:
    is_enum = _is_enum_class(class_node)
    by_name: dict[str, SymbolInfo] = {}
    for stmt in class_node.body:
        if isinstance(stmt, (ast.FunctionDef, ast.AsyncFunctionDef)):
            _apply_py_func_member(class_node.name, stmt, rel_path, by_name)
        elif isinstance(stmt, ast.AnnAssign):
            member = _py_class_member_from_ann(class_node.name, stmt, rel_path)
            if member is not None:
                by_name[member.name] = member
        elif isinstance(stmt, ast.Assign):
            for member in _py_class_member_from_assign(
                class_node.name, stmt, rel_path, is_enum=is_enum
            ):
                by_name[member.name] = member
    return list(by_name.values())


def _is_type_atom_or_expr(node: ast.AST, *, allow_str_ref: bool = False) -> bool:
    if isinstance(node, ast.Constant):
        if node.value is None:
            return True
        return allow_str_ref and isinstance(node.value, str)
    if isinstance(node, (ast.Name, ast.Attribute)):
        return True
    if isinstance(node, ast.BinOp) and isinstance(node.op, ast.BitOr):
        return _is_type_atom_or_expr(
            node.left, allow_str_ref=True
        ) and _is_type_atom_or_expr(node.right, allow_str_ref=True)
    if isinstance(node, ast.Subscript):
        return _is_type_subscript(node)
    return False


def _is_type_arg(node: ast.AST, *, allow_str_ref: bool) -> bool:
    if isinstance(node, ast.Constant) and node.value is Ellipsis:
        return True
    if isinstance(node, (ast.Tuple, ast.List)):
        return all(_is_type_arg(e, allow_str_ref=allow_str_ref) for e in node.elts)
    return _is_type_atom_or_expr(node, allow_str_ref=allow_str_ref)


def _is_type_subscript(node: ast.Subscript) -> bool:
    base_str = _py_ann(node.value)
    base = _normalize_type_base(base_str)
    leaf = base.rsplit(".", 1)[-1]
    if leaf in ("Literal", "Annotated"):
        return True
    is_known_base = leaf in _PY_TYPE_ALIAS_SUBSCRIPT_BASES
    if not is_known_base and not (leaf and leaf[0].isupper() and not leaf.isupper()):
        return False
    return _is_type_arg(node.slice, allow_str_ref=is_known_base)


def _is_type_alias_assign(target_name: str, value: ast.AST) -> bool:
    stripped = target_name.lstrip("_")
    if not stripped or stripped.isupper():
        return False
    if isinstance(value, ast.BinOp) and isinstance(value.op, ast.BitOr):
        if not stripped[0].isupper():
            return False
        return _is_type_atom_or_expr(
            value.left, allow_str_ref=True
        ) and _is_type_atom_or_expr(value.right, allow_str_ref=True)
    if isinstance(value, ast.Subscript):
        return _is_type_subscript(value)
    return False


def _add_py_top_assign(
    stmt: ast.Assign,
    rel_path: str,
    defs: dict[str, SymbolInfo],
    type_aliases: dict[str, str],
) -> None:
    val_str = _normalize_ws(ast.unparse(stmt.value))
    for target in stmt.targets:
        if not isinstance(target, ast.Name):
            continue
        is_alias = _is_type_alias_assign(target.id, stmt.value)
        defs[target.id] = SymbolInfo(
            name=target.id,
            kind="type" if is_alias else "const",
            signature=f"{target.id} = {val_str}",
            file=rel_path,
            value_type=val_str if is_alias else None,
            source_key=f"{rel_path}:{target.id}",
        )
        if is_alias:
            type_aliases[target.id] = val_str
        else:
            type_aliases.pop(target.id, None)


def _add_py_class_def(
    stmt: ast.ClassDef,
    rel_path: str,
    defs: dict[str, SymbolInfo],
    class_members: dict[str, list[SymbolInfo]],
    type_aliases: dict[str, str],
) -> None:
    base_tuple = tuple(_py_ann(b) for b in stmt.bases)
    bases = ", ".join(base_tuple)
    tp_str = _format_py_type_params(stmt)
    sig = (
        f"class {stmt.name}{tp_str}({bases})" if bases else f"class {stmt.name}{tp_str}"
    )
    defs[stmt.name] = SymbolInfo(
        name=stmt.name,
        kind="class",
        signature=sig,
        file=rel_path,
        bases=base_tuple,
        source_key=f"{rel_path}:{stmt.name}",
        type_params=tp_str,
    )
    class_members[stmt.name] = _extract_py_class_members(stmt, rel_path)
    type_aliases.pop(stmt.name, None)


def _add_py_type_alias_stmt(
    stmt: ast.AST,
    rel_path: str,
    defs: dict[str, SymbolInfo],
    type_aliases: dict[str, str],
) -> None:
    assert sys.version_info >= (3, 12) and isinstance(stmt, ast.TypeAlias)
    val_str = _py_ann(stmt.value)
    name = stmt.name.id
    tp_str = _format_py_type_params(stmt)
    defs[name] = SymbolInfo(
        name=name,
        kind="type",
        signature=f"type {name}{tp_str} = {val_str}",
        file=rel_path,
        value_type=val_str,
        source_key=f"{rel_path}:{name}",
        type_params=tp_str,
    )
    if tp_str:
        type_aliases.pop(name, None)
    else:
        type_aliases[name] = val_str


def _add_py_ann_assign(
    stmt: ast.AnnAssign,
    rel_path: str,
    defs: dict[str, SymbolInfo],
    type_aliases: dict[str, str],
) -> None:
    if not isinstance(stmt.target, ast.Name):
        return
    ann = _py_ann(stmt.annotation)
    if _normalize_type_base(ann) == "TypeAlias" and stmt.value is not None:
        val_str = _py_ann(stmt.value)
        defs[stmt.target.id] = SymbolInfo(
            name=stmt.target.id,
            kind="type",
            signature=f"{stmt.target.id}: TypeAlias = {val_str}",
            file=rel_path,
            value_type=val_str,
            source_key=f"{rel_path}:{stmt.target.id}",
        )
        type_aliases[stmt.target.id] = val_str
        return
    defs[stmt.target.id] = SymbolInfo(
        name=stmt.target.id,
        kind="const",
        signature=f"{stmt.target.id}: {ann}",
        file=rel_path,
        value_type=ann,
        source_key=f"{rel_path}:{stmt.target.id}",
    )
    type_aliases.pop(stmt.target.id, None)


def _add_py_top_stmt(
    stmt: ast.stmt,
    rel_path: str,
    defs: dict[str, SymbolInfo],
    class_members: dict[str, list[SymbolInfo]],
    type_aliases: dict[str, str],
) -> None:
    if isinstance(stmt, (ast.FunctionDef, ast.AsyncFunctionDef)):
        defs[stmt.name] = _build_py_func_symbol(
            stmt, stmt.name, "function", rel_path, drop_first=False
        )
        type_aliases.pop(stmt.name, None)
        return
    if isinstance(stmt, ast.ClassDef):
        _add_py_class_def(stmt, rel_path, defs, class_members, type_aliases)
        return
    if sys.version_info >= (3, 12) and isinstance(stmt, ast.TypeAlias):
        _add_py_type_alias_stmt(stmt, rel_path, defs, type_aliases)
        return
    if isinstance(stmt, ast.AnnAssign):
        _add_py_ann_assign(stmt, rel_path, defs, type_aliases)
        return
    if isinstance(stmt, ast.Assign):
        _add_py_top_assign(stmt, rel_path, defs, type_aliases)


def _extract_py_top_defs(
    tree: ast.Module, rel_path: str
) -> tuple[dict[str, SymbolInfo], dict[str, list[SymbolInfo]], dict[str, str]]:
    defs: dict[str, SymbolInfo] = {}
    class_members: dict[str, list[SymbolInfo]] = {}
    type_aliases: dict[str, str] = {}
    for stmt in tree.body:
        _add_py_top_stmt(stmt, rel_path, defs, class_members, type_aliases)
    return defs, class_members, type_aliases


def _py_module_name(rel_path: str, pkg_dir: str) -> str:
    trimmed = rel_path
    prefix = f"{pkg_dir}/"
    if trimmed.startswith(prefix):
        trimmed = trimmed[len(prefix) :]
    if trimmed.startswith("src/"):
        trimmed = trimmed[4:]
    if trimmed.endswith("/__init__.py"):
        trimmed = trimmed[: -len("/__init__.py")]
    elif trimmed == "__init__.py":
        return ""
    elif trimmed.endswith(".py"):
        trimmed = trimmed[:-3]
    return trimmed.replace("/", ".")


def _parse_py_module(source: str, rel_path: str, pkg_dir: str) -> PyModule | None:
    try:
        tree = ast.parse(source)
    except SyntaxError:
        return None
    is_init = posixpath.basename(rel_path) == "__init__.py"
    mod_name = _py_module_name(rel_path, pkg_dir)
    defs, class_members, type_aliases = _extract_py_top_defs(tree, rel_path)
    return PyModule(
        module_name=mod_name,
        rel_path=rel_path,
        is_init=is_init,
        explicit_all=_extract_py_all(tree),
        defs=defs,
        class_members=class_members,
        imports=_extract_py_imports(tree, mod_name, is_init),
        type_aliases=type_aliases,
    )


def _is_private_py_path(rel_path: str, pkg_dir: str) -> bool:
    trimmed = (
        rel_path[len(pkg_dir) + 1 :] if rel_path.startswith(f"{pkg_dir}/") else rel_path
    )
    parts = trimmed.split("/")
    for part in parts:
        if part == "__init__.py":
            continue
        if part.startswith("_"):
            return True
    return False


def _resolve_py_symbol(
    modules: dict[str, PyModule],
    mod_name: str,
    sym_name: str,
    visited: set[tuple[str, str]],
) -> tuple[SymbolInfo | None, list[SymbolInfo]]:
    key = (mod_name, sym_name)
    if key in visited or mod_name not in modules:
        return None, []
    visited.add(key)
    mod = modules[mod_name]
    if sym_name in mod.defs:
        return mod.defs[sym_name], mod.class_members.get(sym_name, [])
    if sym_name in mod.imports:
        target_mod, orig_name = mod.imports[sym_name]
        return _resolve_py_symbol(modules, target_mod, orig_name, visited)
    return None, []


def _rebind_symbol(sym: SymbolInfo, new_name: str) -> SymbolInfo:
    if sym.name == new_name:
        return sym
    new_sig = sym.signature.replace(sym.name, new_name, 1)
    return dataclasses.replace(sym, name=new_name, signature=new_sig)


def _facade_qualifier(mod: PyModule, init_all_dirs: set[str]) -> str:
    """Returns the dotted path of `mod` below its outermost ancestor facade.

    The full relative path (not only the last segment) keeps sibling subpackages
    with the same name apart, such as `v0_9.catalogs` and `v1_0.catalogs`.
    Returns an empty string when no ancestor package declares `__all__`.
    """
    mod_path = posixpath.dirname(mod.rel_path) if mod.is_init else mod.rel_path[:-3]
    outermost = ""
    current = posixpath.dirname(mod_path)
    while current:
        if current in init_all_dirs:
            outermost = current
        current = posixpath.dirname(current)
    if not outermost:
        return ""
    return mod_path[len(outermost) + 1 :].replace("/", ".")


def _export_names_for_module(mod: PyModule) -> list[str]:
    if mod.explicit_all is not None:
        return list(mod.explicit_all)
    return sorted(name for name in mod.defs if not name.startswith("_"))


def _expand_nested_py_aliases(
    modules: dict[str, PyModule],
    mod_name: str,
    alias_name: str,
    rhs: str,
    visited: set[tuple[str, str]],
) -> str:
    nested: dict[str, str] = {}
    for ident in set(_IDENT_RE.findall(rhs)):
        if ident == alias_name:
            continue
        resolved = _resolve_py_alias_target(modules, mod_name, ident, set(visited))
        if resolved is not None:
            nested[ident] = resolved[0]
    return _canonicalize_py_type_expr(rhs, nested or None)


def _resolve_py_alias_target(
    modules: dict[str, PyModule],
    mod_name: str,
    alias_name: str,
    visited: set[tuple[str, str]],
) -> tuple[str, str | None] | None:
    """Resolves `alias_name` to `(canonical_rhs, defining_source_key_or_None)`."""
    key = (mod_name, alias_name)
    if key in visited or mod_name not in modules:
        return None
    visited.add(key)
    mod = modules[mod_name]
    if alias_name in mod.type_aliases:
        expanded = _expand_nested_py_aliases(
            modules, mod_name, alias_name, mod.type_aliases[alias_name], visited
        )
        return expanded, f"{mod.rel_path}:{alias_name}"
    if alias_name in mod.defs or alias_name not in mod.imports:
        return None
    target_mod, orig_name = mod.imports[alias_name]
    qualified = f"{target_mod}.{orig_name}"
    if qualified in _PY_QUALIFIED_ALIASES:
        return _PY_QUALIFIED_ALIASES[qualified], None
    return _resolve_py_alias_target(modules, target_mod, orig_name, visited)


def _referenced_type_identifiers(sym: SymbolInfo) -> set[str]:
    texts: list[str] = []
    if sym.params is not None:
        texts.extend(p.type_str for p in sym.params if p.type_str)
    if sym.return_type:
        texts.append(sym.return_type)
    if sym.value_type:
        texts.append(sym.value_type)
    if sym.bases:
        texts.extend(sym.bases)
    idents: set[str] = set()
    for text in texts:
        idents.update(_IDENT_RE.findall(text))
    defining_name = (
        sym.source_key.rsplit(":", 1)[-1] if ":" in sym.source_key else sym.name
    )
    own_leaf = defining_name.rsplit(".", 1)[-1]
    if sym.kind in ("type", "const", "variable"):
        idents.discard(own_leaf)
    return idents


def _attach_symbol_aliases(
    sym: SymbolInfo,
    modules: dict[str, PyModule],
    modules_by_path: dict[str, PyModule],
    alias_cache: dict[tuple[str, str], tuple[str, str | None] | None],
    *,
    exported_sources: set[str] | None = None,
) -> SymbolInfo:
    defining_mod = modules_by_path.get(sym.file)
    if defining_mod is None:
        return sym
    all_pairs: list[tuple[str, str]] = []
    eager_pairs: list[tuple[str, str]] = []
    for ident in sorted(_referenced_type_identifiers(sym)):
        cache_key = (defining_mod.module_name, ident)
        if cache_key not in alias_cache:
            alias_cache[cache_key] = _resolve_py_alias_target(
                modules, defining_mod.module_name, ident, set()
            )
        resolved = alias_cache[cache_key]
        if resolved is None:
            continue
        rhs, target_source = resolved
        all_pairs.append((ident, rhs))
        if target_source is None or (
            exported_sources is not None and target_source not in exported_sources
        ):
            eager_pairs.append((ident, rhs))
    if not all_pairs:
        return sym
    return dataclasses.replace(
        sym, type_aliases=tuple(all_pairs), eager_aliases=tuple(eager_pairs)
    )


def _record_py_export(
    surface: dict[str, SymbolInfo],
    seen_sources: set[str],
    modules: dict[str, PyModule],
    mod: PyModule,
    export_name: str,
    qualifier: str,
    *,
    modules_by_path: dict[str, PyModule] | None = None,
    alias_cache: dict[tuple[str, str], tuple[str, str | None] | None] | None = None,
    attach_aliases: bool = True,
) -> None:
    sym, members = _resolve_py_symbol(modules, mod.module_name, export_name, set())
    if sym is None:
        sym = SymbolInfo(
            name=export_name,
            kind="export",
            signature=export_name,
            file=mod.rel_path,
            source_key=f"{mod.rel_path}:{export_name}",
        )
    if qualifier and sym.source_key in seen_sources:
        return
    public_name = f"{qualifier}.{export_name}" if qualifier else export_name
    if public_name in surface and surface[public_name].source_key == sym.source_key:
        return
    if attach_aliases:
        if modules_by_path is None:
            modules_by_path = {m.rel_path: m for m in modules.values()}
        if alias_cache is None:
            alias_cache = {}
        sym = _attach_symbol_aliases(sym, modules, modules_by_path, alias_cache)
    surface[public_name] = _rebind_symbol(sym, public_name)
    seen_sources.add(sym.source_key)
    for member in members:
        member_suffix = member.name.split(".", 1)[1]
        member_pub = f"{public_name}.{member_suffix}"
        if attach_aliases:
            assert modules_by_path is not None and alias_cache is not None
            member = _attach_symbol_aliases(
                member, modules, modules_by_path, alias_cache
            )
        surface[member_pub] = _rebind_symbol(member, member_pub)


def _load_py_modules(
    spec: rn.PackageSpec, ref: str, git: rn.Git, pkg_dir: str
) -> dict[str, PyModule]:
    all_files = _git_ls_tree_files(ref, spec.paths, git)
    modules: dict[str, PyModule] = {}
    for rel_path in all_files:
        if not rel_path.endswith(".py") or not _path_matches_spec(rel_path, spec):
            continue
        source = _git_show(ref, rel_path, git)
        if source is None:
            continue
        parsed = _parse_py_module(source, rel_path, pkg_dir)
        if parsed is not None:
            modules[parsed.module_name] = parsed
    return modules


def _should_skip_py_module(
    mod: PyModule, pkg_dir: str, init_all_dirs: set[str]
) -> bool:
    if _is_private_py_path(mod.rel_path, pkg_dir):
        return True
    return not mod.is_init and posixpath.dirname(mod.rel_path) in init_all_dirs


def _collect_py_surface(
    spec: rn.PackageSpec, ref: str, git: rn.Git
) -> dict[str, SymbolInfo]:
    pkg_dir = _primary_package_dir(spec)
    modules = _load_py_modules(spec, ref, git, pkg_dir)
    init_all_dirs = {
        posixpath.dirname(m.rel_path)
        for m in modules.values()
        if m.is_init and m.explicit_all is not None
    }
    ordered = sorted(
        modules.values(),
        key=lambda m: (m.rel_path.count("/"), 0 if m.is_init else 1, m.rel_path),
    )
    surface: dict[str, SymbolInfo] = {}
    seen_sources: set[str] = set()
    for mod in ordered:
        if _should_skip_py_module(mod, pkg_dir, init_all_dirs):
            continue
        qualifier = _facade_qualifier(mod, init_all_dirs)
        for export_name in _export_names_for_module(mod):
            _record_py_export(
                surface,
                seen_sources,
                modules,
                mod,
                export_name,
                qualifier,
                attach_aliases=False,
            )
    exported_sources = {sym.source_key for sym in surface.values()}
    modules_by_path = {m.rel_path: m for m in modules.values()}
    alias_cache: dict[tuple[str, str], tuple[str, str | None] | None] = {}
    return {
        name: _attach_symbol_aliases(
            sym,
            modules,
            modules_by_path,
            alias_cache,
            exported_sources=exported_sources,
        )
        for name, sym in surface.items()
    }


def _diff_python_surface(
    spec: rn.PackageSpec, since: str, until: str, git: rn.Git
) -> dict[str, object]:
    before = _collect_py_surface(spec, since, git)
    after = _collect_py_surface(spec, until, git)
    removed, changed, added = _diff_symbol_maps(
        before, after, check_param_names=True, python_types=True
    )
    return _ok_result(spec, since, until, removed, changed, added)


# --- TypeScript Compiler API extractor & comment helpers ---------------------


def _strip_c_comments(source: str) -> str:
    """Removes `//` and `/* ... */` comments while preserving quoted strings."""
    out: list[str] = []
    idx = 0
    length = len(source)
    while idx < length:
        ch = source[idx]
        if ch in ("'", '"', "`"):
            end = _advance_quoted(source, idx)
            out.append(source[idx : end + 1])
            idx = end + 1
            continue
        if ch == "/" and idx + 1 < length and source[idx + 1] == "/":
            nl = source.find("\n", idx)
            idx = length if nl == -1 else nl
            continue
        if ch == "/" and idx + 1 < length and source[idx + 1] == "*":
            end = source.find("*/", idx + 2)
            idx = length if end == -1 else end + 2
            continue
        out.append(ch)
        idx += 1
    return "".join(out)


def _symbol_from_ts_json(raw: dict[str, object]) -> SymbolInfo:
    raw_params = raw.get("params")
    params: tuple[ParamInfo, ...] | None = None
    if isinstance(raw_params, list):
        params = tuple(
            ParamInfo(
                name=str(p.get("name", "")),
                type_str=str(p.get("type_str", "any")),
                optional=bool(p.get("optional", False)),
                kind=str(p.get("kind", "positional")),
            )
            for p in raw_params
            if isinstance(p, dict)
        )
    ret = raw.get("return_type")
    val_type = raw.get("value_type")
    return SymbolInfo(
        name=str(raw["name"]),
        kind=str(raw["kind"]),
        signature=str(raw["signature"]),
        file=str(raw["file"]),
        params=params,
        return_type=str(ret) if isinstance(ret, str) else None,
        value_type=str(val_type) if isinstance(val_type, str) else None,
        readonly=bool(raw.get("readonly", False)),
        optional=bool(raw.get("optional", False)),
    )


def _write_dts_tree(root: Path, dts_files: dict[str, str]) -> None:
    for rel_path, content in dts_files.items():
        clean_rel = posixpath.normpath(rel_path.replace("\\", "/").lstrip("./"))
        if clean_rel.startswith("..") or clean_rel.startswith("/"):
            continue
        target = root / clean_rel
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(content, encoding="utf-8")


def parse_dts_tree(
    dts_files: dict[str, str], *, ts_root: Path | None = None
) -> dict[str, SymbolInfo]:
    """Parses `.d.ts` files (plus optional `package.json`) via `api_surface.mjs`."""
    if not dts_files:
        return {}
    if not TS_EXTRACTOR_SCRIPT.is_file():
        raise TsExtractorError(f"missing TypeScript extractor: {TS_EXTRACTOR_SCRIPT}")
    with tempfile.TemporaryDirectory(prefix="a2ui-dts-parse-") as tmp_dir:
        tmp_root = Path(tmp_dir)
        _write_dts_tree(tmp_root, dts_files)
        cmd = ["node", str(TS_EXTRACTOR_SCRIPT), "--dir", tmp_dir]
        if ts_root is not None:
            cmd.extend(["--ts-root", str(ts_root)])
        try:
            proc = subprocess.run(
                cmd,
                capture_output=True,
                text=True,
                check=True,
                timeout=TS_EXTRACT_TIMEOUT_SECONDS,
            )
            records = json.loads(proc.stdout)
        except (
            subprocess.CalledProcessError,
            subprocess.TimeoutExpired,
            OSError,
            json.JSONDecodeError,
        ) as error:
            detail = (
                getattr(error, "stderr", "") or getattr(error, "stdout", "") or ""
            ).strip() or str(error)
            raise TsExtractorError(
                f"TypeScript API extraction failed: {detail}"
            ) from error
    if not isinstance(records, list):
        raise TsExtractorError("TypeScript API extractor did not return a list")
    return {
        str(rec["name"]): _symbol_from_ts_json(rec)
        for rec in records
        if isinstance(rec, dict) and "name" in rec
    }


# --- TypeScript baseline (npm tarball + worktree fallback) -------------------


def _normalize_dts_path(raw_path: str) -> str | None:
    norm = raw_path.replace("\\", "/").lstrip("./")
    if norm.startswith("package/"):
        norm = norm[len("package/") :]
    if norm.startswith("dist/"):
        norm = norm[len("dist/") :]
    if norm == "package.json":
        return "package.json"
    if not norm.endswith((".d.ts", ".d.cts", ".d.mts")):
        return None
    if (
        norm.endswith((".test.d.ts", ".spec.d.ts", ".test.d.cts", ".spec.d.cts"))
        or norm.startswith(("tests/", "test/"))
        or "/tests/" in norm
        or "/test/" in norm
    ):
        return None
    return norm


def _tag_version_at_ref(spec: rn.PackageSpec, ref: str, git: rn.Git) -> str | None:
    try:
        tags_at = git.run(["tag", "--points-at", ref]).splitlines()
    except subprocess.CalledProcessError:
        return None
    for tag in tags_at:
        ver = spec.version_of_tag(tag.strip())
        if ver is not None:
            return ".".join(str(p) for p in ver)
    return None


def _bootstrap_package_version(
    spec: rn.PackageSpec, since: str, git: rn.Git
) -> str | None:
    if not spec.bootstrap_since or since != spec.bootstrap_since:
        return None
    pkg_json = _git_show(since, f"{_primary_package_dir(spec)}/package.json", git)
    if not pkg_json:
        return None
    try:
        version = str(json.loads(pkg_json).get("version", ""))
    except json.JSONDecodeError:
        return None
    return version if rn.parse_version(version) is not None else None


def _published_npm_version(spec: rn.PackageSpec, since: str, git: rn.Git) -> str | None:
    """Returns published SemVer if `since` corresponds to a published release."""
    tag_ver = spec.version_of_tag(since)
    if tag_ver is not None:
        return ".".join(str(p) for p in tag_ver)
    if rn.parse_version(since) is not None:
        return since
    return _tag_version_at_ref(spec, since, git) or _bootstrap_package_version(
        spec, since, git
    )


def _default_fetch(url: str) -> object:
    return urllib.request.urlopen(url, timeout=NETWORK_TIMEOUT_SECONDS)


def _read_bounded(stream: object, max_bytes: int) -> bytes | None:
    data = stream.read(max_bytes + 1)  # type: ignore[attr-defined]
    if len(data) > max_bytes:
        return None
    return data


def _is_valid_npm_tarball_url(url: object) -> bool:
    if not isinstance(url, str) or not url.startswith(NPM_REGISTRY_PREFIX):
        return False
    parsed = urllib.parse.urlsplit(url)
    return parsed.scheme == "https" and parsed.netloc == "registry.npmjs.org"


def _extract_dts_from_tarball_bytes(raw_bytes: bytes) -> dict[str, str] | None:
    dts_files: dict[str, str] = {}
    total_bytes = 0
    with tarfile.open(fileobj=io.BytesIO(raw_bytes), mode="r:gz") as archive:
        for member in archive.getmembers():
            if not member.isfile():
                continue
            norm = _normalize_dts_path(member.name)
            if not norm:
                continue
            extracted = archive.extractfile(member)
            if extracted is None:
                continue
            remaining = MAX_DTS_TOTAL_BYTES - total_bytes
            chunk = _read_bounded(extracted, remaining)
            if chunk is None:
                return None
            total_bytes += len(chunk)
            dts_files[norm] = chunk.decode("utf-8", errors="replace")
    return dts_files


def fetch_npm_tarball_dts(
    spec: rn.PackageSpec,
    version: str,
    fetch: Fetch = _default_fetch,
) -> dict[str, str] | None:
    """Downloads the published npm tarball and extracts `.d.ts` contents."""
    meta_url = NPM_VERSION_URL.format(
        name=spec.name.replace("/", "%2F"), version=version
    )
    try:
        with fetch(meta_url) as resp:  # type: ignore[attr-defined]
            meta_bytes = _read_bounded(resp, MAX_METADATA_BYTES)
        if meta_bytes is None:
            return None
        meta = json.loads(meta_bytes)
        tarball_url = (meta.get("dist") or {}).get("tarball")
        if not _is_valid_npm_tarball_url(tarball_url):
            return None
        with fetch(tarball_url) as tgz_resp:  # type: ignore[attr-defined]
            raw_bytes = _read_bounded(tgz_resp, MAX_TARBALL_BYTES)
        if raw_bytes is None:
            return None
        dts = _extract_dts_from_tarball_bytes(raw_bytes)
        return dts if dts else None
    except (
        urllib.error.URLError,
        urllib.error.HTTPError,
        TimeoutError,
        OSError,
        json.JSONDecodeError,
        tarfile.TarError,
    ):
        return None


def _collect_dist_dts(pkg_root: Path) -> dict[str, str]:
    dist_dir = pkg_root / "dist"
    if not dist_dir.is_dir():
        return {}
    dts_files: dict[str, str] = {}
    for path in sorted(dist_dir.rglob("*.d.*ts")):
        rel = path.relative_to(dist_dir).as_posix()
        norm = _normalize_dts_path(rel)
        if norm:
            dts_files[norm] = path.read_text(encoding="utf-8", errors="replace")
    for pkg_candidate in (dist_dir / "package.json", pkg_root / "package.json"):
        if pkg_candidate.is_file():
            dts_files["package.json"] = pkg_candidate.read_text(
                encoding="utf-8", errors="replace"
            )
            break
    return dts_files


def _transitive_dep_specs(
    spec: rn.PackageSpec, specs: Sequence[rn.PackageSpec]
) -> list[rn.PackageSpec]:
    by_id = {s.id: s for s in specs}
    ordered: list[rn.PackageSpec] = []
    visited: set[str] = set()

    def visit(pkg_id: str) -> None:
        if pkg_id in visited or pkg_id not in by_id:
            return
        visited.add(pkg_id)
        for dep_id in by_id[pkg_id].internal_deps:
            visit(dep_id)
        ordered.append(by_id[pkg_id])

    for dep_id in spec.internal_deps:
        visit(dep_id)
    ordered.append(spec)
    return ordered


def _run_yarn_build(
    work_root: Path,
    targets: Sequence[rn.PackageSpec],
    *,
    install: bool,
    timeout: int,
) -> bool:
    try:
        if install:
            subprocess.run(
                ["yarn", "install", "--immutable"],
                cwd=work_root,
                capture_output=True,
                text=True,
                check=True,
                timeout=timeout,
            )
        for target in targets:
            subprocess.run(
                ["yarn", "workspace", target.name, "run", "build"],
                cwd=work_root,
                capture_output=True,
                text=True,
                check=True,
                timeout=timeout,
            )
        return True
    except subprocess.CalledProcessError as error:
        detail = (error.stderr or error.stdout or "").strip() or str(error)
        print(
            f"warning: {' '.join(error.cmd)} failed: {detail}",
            file=sys.stderr,
        )
        return False
    except (subprocess.TimeoutExpired, OSError):
        return False


def _cleanup_worktree(repo_root: Path, wt_path: Path) -> None:
    for cmd in (
        ["git", "worktree", "remove", "--force", str(wt_path)],
        ["git", "worktree", "prune"],
    ):
        try:
            subprocess.run(
                cmd,
                cwd=repo_root,
                capture_output=True,
                text=True,
                check=False,
                timeout=WORKTREE_TIMEOUT_SECONDS,
            )
        except (subprocess.TimeoutExpired, OSError):
            pass


class _TsBuildSession:
    """Reuses per-ref git worktrees, Yarn installs, and built targets across packages."""

    def __init__(self, repo_root: Path, timeout: int) -> None:
        self._repo_root = repo_root
        self._timeout = timeout
        self._worktrees: dict[str, tuple[tempfile.TemporaryDirectory[str], Path]] = {}
        self._failed_refs: set[str] = set()
        self._built_targets: dict[Path, set[str]] = {}
        self._failed_targets: dict[Path, set[str]] = {}

    def __enter__(self) -> _TsBuildSession:
        return self

    def __exit__(self, *_exc: object) -> None:
        self.close()

    def _teardown_worktree(
        self, tmp_dir: tempfile.TemporaryDirectory[str], wt_path: Path
    ) -> None:
        try:
            _cleanup_worktree(self._repo_root, wt_path)
        except Exception:
            pass
        try:
            tmp_dir.cleanup()
        except OSError:
            pass

    def close(self) -> None:
        """Removes all cached worktrees and temp directories, ignoring cleanup errors."""
        for tmp_dir, wt_path in list(self._worktrees.values()):
            self._teardown_worktree(tmp_dir, wt_path)
        self._worktrees.clear()

    def _ensure_worktree(self, ref: str) -> Path | None:
        if ref in self._failed_refs:
            return None
        cached = self._worktrees.get(ref)
        if cached is not None:
            return cached[1]
        tmp_dir = tempfile.TemporaryDirectory(prefix="a2ui-api-wt-")
        wt_path = Path(tmp_dir.name) / "wt"
        try:
            subprocess.run(
                ["git", "worktree", "add", "--detach", str(wt_path), ref],
                cwd=self._repo_root,
                capture_output=True,
                text=True,
                check=True,
                timeout=WORKTREE_TIMEOUT_SECONDS,
            )
            if not _run_yarn_build(wt_path, (), install=True, timeout=self._timeout):
                raise RuntimeError("yarn install failed")
        except (
            subprocess.CalledProcessError,
            subprocess.TimeoutExpired,
            OSError,
            RuntimeError,
        ):
            self._teardown_worktree(tmp_dir, wt_path)
            self._failed_refs.add(ref)
            return None
        self._worktrees[ref] = (tmp_dir, wt_path)
        return wt_path

    def _build_targets(
        self, work_root: Path, targets: Sequence[rn.PackageSpec]
    ) -> bool:
        built = self._built_targets.setdefault(work_root, set())
        failed = self._failed_targets.setdefault(work_root, set())
        for target in targets:
            if target.name in built:
                continue
            if target.name in failed:
                return False
            if not _run_yarn_build(
                work_root, (target,), install=False, timeout=self._timeout
            ):
                failed.add(target.name)
                return False
            built.add(target.name)
        return True

    def build_in_worktree(
        self,
        spec: rn.PackageSpec,
        ref: str,
        specs: Sequence[rn.PackageSpec],
        *,
        on_built: TsWorktreeHook | None = None,
    ) -> dict[str, str] | None:
        """Builds `spec` and its transitive internal deps in a cached worktree for `ref`.

        Reuses one detached worktree and `yarn install --immutable` per `ref`, and skips
        targets already built or known to fail in that worktree. If `on_built` is given
        and `.d.ts` files are produced, invokes `on_built(dts, wt_path)` before returning.
        Returns `None` if worktree setup, installation, build, or `.d.ts` collection fails.
        """
        wt_path = self._ensure_worktree(ref)
        if wt_path is None:
            return None
        targets = _transitive_dep_specs(spec, specs)
        if not self._build_targets(wt_path, targets):
            return None
        dts = _collect_dist_dts(wt_path / _primary_package_dir(spec))
        if not dts:
            return None
        if on_built is not None:
            on_built(dts, wt_path)
        return dts

    def build_in_root(
        self, spec: rn.PackageSpec, specs: Sequence[rn.PackageSpec]
    ) -> dict[str, str] | None:
        """Builds `spec` and its transitive internal deps in `repo_root` without installing.

        Skips targets already built or known to fail in `repo_root` during this session.
        Returns the collected `.d.ts` map, or `None` if any build fails or yields no `.d.ts`.
        """
        targets = _transitive_dep_specs(spec, specs)
        if not self._build_targets(self._repo_root, targets):
            return None
        dts = _collect_dist_dts(self._repo_root / _primary_package_dir(spec))
        return dts if dts else None


def _build_ts_in_worktree(
    spec: rn.PackageSpec,
    ref: str,
    repo_root: Path,
    specs: Sequence[rn.PackageSpec],
    timeout: int,
    *,
    on_built: TsWorktreeHook | None = None,
) -> dict[str, str] | None:
    targets = _transitive_dep_specs(spec, specs)
    pkg_dir = _primary_package_dir(spec)
    with tempfile.TemporaryDirectory(prefix="a2ui-api-wt-") as tmp_dir:
        wt_path = Path(tmp_dir) / "wt"
        try:
            subprocess.run(
                ["git", "worktree", "add", "--detach", str(wt_path), ref],
                cwd=repo_root,
                capture_output=True,
                text=True,
                check=True,
                timeout=WORKTREE_TIMEOUT_SECONDS,
            )
            if not _run_yarn_build(wt_path, targets, install=True, timeout=timeout):
                return None
            dts = _collect_dist_dts(wt_path / pkg_dir)
            if not dts:
                return None
            if on_built is not None:
                on_built(dts, wt_path)
            return dts
        except (subprocess.CalledProcessError, subprocess.TimeoutExpired, OSError):
            return None
        finally:
            _cleanup_worktree(repo_root, wt_path)


def _resolve_ts_until_dts(
    spec: rn.PackageSpec,
    until: str,
    repo_root: Path,
    git: rn.Git,
    specs: Sequence[rn.PackageSpec],
    timeout: int,
    build_session: _TsBuildSession | None = None,
) -> dict[str, str] | None:
    pkg_root = repo_root / _primary_package_dir(spec)
    try:
        head_sha = git.run(["rev-parse", "HEAD"]).strip()
        until_sha = git.run(["rev-parse", f"{until}^{{commit}}"]).strip()
    except subprocess.CalledProcessError:
        head_sha = ""
        until_sha = ""
    if head_sha and until_sha == head_sha:
        if build_session is not None:
            dts = build_session.build_in_root(spec, specs)
            if dts:
                return dts
        else:
            targets = _transitive_dep_specs(spec, specs)
            if _run_yarn_build(repo_root, targets, install=False, timeout=timeout):
                dts = _collect_dist_dts(pkg_root)
                if dts:
                    return dts
    if build_session is not None:
        return build_session.build_in_worktree(spec, until, specs)
    return _build_ts_in_worktree(spec, until, repo_root, specs, timeout)


def _ts_approx_public_files(changed_files: Sequence[str]) -> list[str]:
    return [path for path in changed_files if path.endswith((".ts", ".tsx", ".d.ts"))]


def _has_installed_typescript(root: Path) -> bool:
    """Returns True when `typescript` is installed under `root` or an ancestor."""
    cur = root.resolve()
    for _ in range(6):
        if (cur / "package.json").is_file() and (
            cur / "node_modules" / "typescript" / "package.json"
        ).is_file():
            return True
        if cur.parent == cur:
            break
        cur = cur.parent
    return False


def _diff_typescript_surface(
    spec: rn.PackageSpec,
    since: str,
    until: str,
    repo_root: Path,
    git: rn.Git,
    specs: Sequence[rn.PackageSpec],
    fetch: Fetch,
    build_timeout: int,
    dts_provider: TsDtsFetcher | None = None,
    build_session: _TsBuildSession | None = None,
) -> dict[str, object]:
    changed_files = _git_changed_files(spec, since, until, git)
    approx = _ts_approx_public_files(changed_files)
    before_syms: dict[str, SymbolInfo] | None = None
    after_syms: dict[str, SymbolInfo] | None = None
    repo_has_ts = _has_installed_typescript(repo_root)

    try:
        if dts_provider is not None:
            before_dts = dts_provider(spec, since, "since")
            after_dts = dts_provider(spec, until, "until")
        else:
            pub_version = _published_npm_version(spec, since, git)
            before_dts = (
                fetch_npm_tarball_dts(spec, pub_version, fetch) if pub_version else None
            )
            if before_dts is None:
                if build_session is not None:
                    before_dts = build_session.build_in_worktree(spec, since, specs)
                else:
                    before_dts = _build_ts_in_worktree(
                        spec, since, repo_root, specs, build_timeout
                    )
            if before_dts is None:
                return _unavailable_result(
                    spec, since, until, "anchor_build_failed", approx
                )

            def _parse_both_in_wt(dts: dict[str, str], wt_path: Path) -> None:
                nonlocal before_syms, after_syms
                before_syms = parse_dts_tree(before_dts, ts_root=wt_path)
                after_syms = parse_dts_tree(dts, ts_root=wt_path)

            if repo_has_ts:
                after_dts = _resolve_ts_until_dts(
                    spec,
                    until,
                    repo_root,
                    git,
                    specs,
                    build_timeout,
                    build_session=build_session,
                )
            elif build_session is not None:
                after_dts = build_session.build_in_worktree(
                    spec,
                    until,
                    specs,
                    on_built=_parse_both_in_wt,
                )
            else:
                after_dts = _build_ts_in_worktree(
                    spec,
                    until,
                    repo_root,
                    specs,
                    build_timeout,
                    on_built=_parse_both_in_wt,
                )

        if before_dts is None or after_dts is None:
            return _unavailable_result(
                spec, since, until, "anchor_build_failed", approx
            )

        if before_syms is None:
            before_syms = parse_dts_tree(before_dts, ts_root=repo_root)
        if after_syms is None:
            after_syms = parse_dts_tree(after_dts, ts_root=repo_root)
    except TsExtractorError as error:
        print(f"warning: {error}", file=sys.stderr)
        return _unavailable_result(spec, since, until, "anchor_build_failed", approx)
    removed, changed, added = _diff_symbol_maps(
        before_syms, after_syms, check_param_names=False, python_types=False
    )
    return _ok_result(spec, since, until, removed, changed, added)


# --- Dart & Swift degraded backends ------------------------------------------


def _strip_dart_comments(source: str) -> str:
    return _strip_c_comments(source)


def resolve_dart_exports(source: str, lib_dir: str) -> set[str]:
    """Resolves `export 'src/...'` directives 1 level deep from a `lib/*.dart` file."""
    cleaned = _strip_dart_comments(source)
    exported: set[str] = set()
    for match in DART_EXPORT_RE.finditer(cleaned):
        uri = match.group(2).strip()
        if uri.startswith(("package:", "dart:", "http:", "https:")):
            continue
        if uri.startswith("./"):
            uri = uri[2:]
        if uri.startswith("src/"):
            exported.add(posixpath.normpath(posixpath.join(lib_dir, uri)))
    return exported


def _collect_dart_public_files(spec: rn.PackageSpec, ref: str, git: rn.Git) -> set[str]:
    lib_dir = f"{_primary_package_dir(spec)}/lib"
    all_lib = _git_ls_tree_files(ref, [lib_dir], git)
    public_files: set[str] = set()
    prefix = f"{lib_dir}/"
    for rel_path in all_lib:
        if not rel_path.startswith(prefix) or not rel_path.endswith(".dart"):
            continue
        remainder = rel_path[len(prefix) :]
        if "/" in remainder:
            continue
        public_files.add(rel_path)
        source = _git_show(ref, rel_path, git)
        if source:
            public_files.update(resolve_dart_exports(source, lib_dir))
    return public_files


def _diff_dart_surface(
    spec: rn.PackageSpec, since: str, until: str, git: rn.Git
) -> dict[str, object]:
    changed = set(_git_changed_files(spec, since, until, git))
    public_files = _collect_dart_public_files(
        spec, until, git
    ) | _collect_dart_public_files(spec, since, git)
    approx = sorted(changed & public_files)
    return _unavailable_result(spec, since, until, "ecosystem_not_supported", approx)


def _diff_swift_surface(
    spec: rn.PackageSpec, since: str, until: str, git: rn.Git
) -> dict[str, object]:
    changed = _git_changed_files(spec, since, until, git)
    approx = [
        path
        for path in changed
        if path.startswith("swift/") and "/Sources/" in path and path.endswith(".swift")
    ]
    return _unavailable_result(spec, since, until, "ecosystem_not_supported", approx)


# --- Public entrypoint & Markdown renderer -----------------------------------


def diff_package_surface(
    spec: rn.PackageSpec,
    since: str,
    until: str,
    repo_root: Path,
    *,
    specs: Sequence[rn.PackageSpec] = (),
    fetch: Fetch | None = None,
    build_timeout: int = DEFAULT_BUILD_TIMEOUT_SECONDS,
    dts_provider: TsDtsFetcher | None = None,
    build_session: _TsBuildSession | None = None,
) -> dict[str, object]:
    """Computes the static public API diff for `spec` between `since` and `until`."""
    rn._validate_ref(since, "since")
    rn._validate_ref(until, "until")
    git = rn.Git(str(repo_root))
    if spec.ecosystem == "python":
        return _diff_python_surface(spec, since, until, git)
    if spec.ecosystem == "npm":
        return _diff_typescript_surface(
            spec,
            since,
            until,
            repo_root,
            git,
            specs or (spec,),
            fetch or _default_fetch,
            build_timeout,
            dts_provider=dts_provider,
            build_session=build_session,
        )
    if spec.ecosystem == "pub":
        return _diff_dart_surface(spec, since, until, git)
    if spec.ecosystem == "swiftpm":
        return _diff_swift_surface(spec, since, until, git)
    approx = _git_changed_files(spec, since, until, git)
    return _unavailable_result(spec, since, until, "ecosystem_not_supported", approx)


def _format_changed_bullet(item: dict[str, object]) -> str:
    breaking = item.get("breaking")
    if breaking is True:
        tag = "**Breaking change**"
    elif breaking == "unknown":
        tag = "**Review needed**"
    else:
        tag = "Non-breaking change"
    return (
        f"- {tag} `{item['symbol']}` ({item['kind']}): "
        f"`{item.get('before', '')}` -> `{item.get('after', '')}`"
    )


def _render_ok_package_markdown(report: dict[str, object]) -> list[str]:
    removed = report.get("removed") or []
    changed = report.get("changed") or []
    added = report.get("added") or []
    if not (removed or changed or added):
        return ["- No public API changes detected."]
    lines = [f"- **Removed** `{item['symbol']}` ({item['kind']})" for item in removed]
    lines.extend(_format_changed_bullet(item) for item in changed)
    lines.extend(f"- Added `{item['symbol']}` ({item['kind']})" for item in added)
    return lines


def _render_package_markdown(report: dict[str, object]) -> list[str]:
    lines = [f"### `{report['package']}`"]
    if report["status"] != "ok":
        lines.append(f"- Status: `{report['status']}` (`{report.get('reason')}`)")
        approx = report.get("public_files_changed_approx") or []
        if approx:
            lines.append(
                "- Changed public files: " + ", ".join(f"`{p}`" for p in approx)
            )
        return lines
    lines.extend(_render_ok_package_markdown(report))
    return lines


def render_markdown(payload: dict[str, object]) -> str:
    """Formats a single-package or multi-package PR payload as Markdown."""
    if "packages" in payload:
        packages = payload["packages"]
        if not packages:
            return "No manifest packages changed.\n"
        blocks = ["\n".join(_render_package_markdown(pkg)) for pkg in packages]
        return "\n\n".join(blocks) + "\n"
    return "\n".join(_render_package_markdown(payload)) + "\n"


# --- CLI ---------------------------------------------------------------------


def _resolve_pr_merge_base(base_ref: str, until: str, git: rn.Git) -> str:
    try:
        resolved = git.run(["merge-base", base_ref, until]).strip()
        if resolved:
            return resolved
    except subprocess.CalledProcessError:
        pass
    return base_ref


def _read_changed_files(
    changed_files_path: str | None, effective_base: str | None, until: str, git: rn.Git
) -> list[str]:
    if changed_files_path:
        raw = Path(changed_files_path).read_text(encoding="utf-8")
        return [line.strip() for line in raw.splitlines() if line.strip()]
    if effective_base:
        output = git.run(["diff", "--name-only", f"{effective_base}..{until}"])
        return [line.strip() for line in output.splitlines() if line.strip()]
    return []


def _emit_output(text: str, output_path: str | None) -> None:
    if output_path:
        dest = Path(output_path)
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_text(text, encoding="utf-8")
    else:
        sys.stdout.write(text)


def _filter_by_ecosystems(
    touched: list[rn.PackageSpec], ecosystems_arg: str | None
) -> list[rn.PackageSpec]:
    if not ecosystems_arg:
        return touched
    allowed = {e.strip() for e in ecosystems_arg.split(",") if e.strip()}
    return [spec for spec in touched if spec.ecosystem in allowed]


def _run_pr_mode(
    args: argparse.Namespace, specs: list[rn.PackageSpec], root: Path
) -> int:
    git = rn.Git(str(root))
    until = rn._validate_ref(args.until, "until")
    if args.pr_base:
        rn._validate_ref(args.pr_base, "pr-base")
    if args.since:
        rn._validate_ref(args.since, "since")
    raw_base = args.pr_base or args.since
    if not raw_base:
        raise rn.ReleaseNotesError(
            "PR mode requires --pr-base or --since", rn.EXIT_USAGE
        )
    effective_base = rn._validate_ref(
        _resolve_pr_merge_base(args.pr_base, until, git) if args.pr_base else raw_base,
        "since",
    )
    changed_files = _read_changed_files(
        args.changed_files, effective_base if args.pr_base else None, until, git
    )
    touched = _filter_by_ecosystems(
        detect_changed_packages(changed_files, specs), args.ecosystems
    )
    if args.list_packages:
        _emit_output(
            json.dumps(
                [
                    {"id": s.id, "ecosystem": s.ecosystem, "name": s.name}
                    for s in touched
                ],
                indent=2,
            )
            + "\n",
            args.output,
        )
        return rn.EXIT_OK
    with _TsBuildSession(root, args.build_timeout) as build_session:
        reports = [
            diff_package_surface(
                spec,
                effective_base,
                until,
                root,
                specs=specs,
                build_timeout=args.build_timeout,
                build_session=build_session,
            )
            for spec in touched
        ]
    payload: dict[str, object] = {
        "schema_version": 1,
        "base": effective_base,
        "head": until,
        "packages": reports,
    }
    text = (
        render_markdown(payload)
        if args.format == "markdown"
        else json.dumps(payload, indent=2) + "\n"
    )
    _emit_output(text, args.output)
    return rn.EXIT_OK


def _run_package_mode(
    args: argparse.Namespace, specs: list[rn.PackageSpec], root: Path
) -> int:
    spec = rn.find_package(specs, args.package)
    git = rn.Git(str(root))
    until = rn._validate_ref(args.until, "until")
    if args.since:
        rn._validate_ref(args.since, "since")
    changelog_path = root / spec.changelog
    changelog = (
        changelog_path.read_text(encoding="utf-8") if changelog_path.exists() else ""
    )
    since = rn.resolve_anchor(spec, args.since, git, changelog)
    report = diff_package_surface(
        spec,
        since,
        until,
        root,
        specs=specs,
        build_timeout=args.build_timeout,
    )
    text = (
        render_markdown(report)
        if args.format == "markdown"
        else json.dumps(report, indent=2) + "\n"
    )
    _emit_output(text, args.output)
    return rn.EXIT_OK


def _build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--repo-root", default=None)
    parser.add_argument(
        "--manifest", default=None, help=f"default: <repo>/{rn.MANIFEST_PATH}"
    )
    parser.add_argument("--package", default=None, help="manifest package id")
    parser.add_argument("--since", default=None, help="baseline git ref or tag")
    parser.add_argument("--until", default="HEAD", help="target git ref")
    parser.add_argument(
        "--pr-base", default=None, help="PR base ref for multi-package advisory diff"
    )
    parser.add_argument(
        "--changed-files",
        default=None,
        help="newline-delimited file list for multi-package advisory diff",
    )
    parser.add_argument(
        "--ecosystems",
        default=None,
        help="comma-separated ecosystems to include in PR mode (e.g. npm,python)",
    )
    parser.add_argument(
        "--list-packages",
        action="store_true",
        help="in PR mode, only emit detected changed packages as JSON",
    )
    parser.add_argument("--format", choices=("json", "markdown"), default="json")
    parser.add_argument("--output", default=None, help="optional output file path")
    parser.add_argument(
        "--build-timeout",
        type=int,
        default=DEFAULT_BUILD_TIMEOUT_SECONDS,
        help="seconds before TypeScript workspace build times out",
    )
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    args = _build_parser().parse_args(argv)
    try:
        root = Path(rn._repo_root(args.repo_root))
        specs = rn.load_manifest(args.manifest or str(root / rn.MANIFEST_PATH))
        if args.package:
            return _run_package_mode(args, specs, root)
        if args.pr_base or args.changed_files:
            return _run_pr_mode(args, specs, root)
        raise rn.ReleaseNotesError(
            "specify --package <id> or --pr-base/--changed-files", rn.EXIT_USAGE
        )
    except rn.ManifestError as error:
        print(f"error: manifest: {error}", file=sys.stderr)
        return rn.EXIT_MANIFEST
    except rn.ReleaseNotesError as error:
        print(f"error: {error}", file=sys.stderr)
        return error.code
    except subprocess.CalledProcessError as error:
        print(
            f"error: {' '.join(error.cmd)} failed: {error.stderr.strip()}",
            file=sys.stderr,
        )
        return rn.EXIT_USAGE


if __name__ == "__main__":
    sys.exit(main())

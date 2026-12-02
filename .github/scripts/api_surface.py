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

Runs on Python 3.11+ standard library only.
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
from typing import Callable, Sequence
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
NPM_REGISTRY_PREFIX = "https://registry.npmjs.org/"
NPM_VERSION_URL = "https://registry.npmjs.org/{name}/{version}"
MAX_METADATA_BYTES = 10 * 1024 * 1024  # 10 MiB
MAX_TARBALL_BYTES = 50 * 1024 * 1024  # 50 MiB
MAX_DTS_TOTAL_BYTES = 50 * 1024 * 1024  # 50 MiB
TS_VERSION_SEG_RE = re.compile(r"^(?:v\d+(?:_\d+)*|\d+\.\d+)$")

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
TOP_TYPES = frozenset({"any", "unknown", "Any", "object"})

DART_EXPORT_RE = re.compile(r"""^\s*export\s+(['"])([^'"]+)\1""", re.MULTILINE)
TS_FUNC_RE = re.compile(
    r"^(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:async\s+)?function\s+"
    r"(?P<name>[A-Za-z_$][\w$]*)\s*(?P<generics><[^>]*>)?\s*\("
)
TS_TYPE_RE = re.compile(
    r"^(?:export\s+)?(?:declare\s+)?type\s+(?P<name>[A-Za-z_$][\w$]*)"
    r"(?:\s*<[^>]*>)?\s*=\s*(?P<rhs>.+)$",
    re.DOTALL,
)
TS_VAR_RE = re.compile(
    r"^(?:export\s+)?(?:declare\s+)?(?P<kw>const|let|var)\s+"
    r"(?P<name>[A-Za-z_$][\w$]*)\s*(?::\s*(?P<type>.+))?$",
    re.DOTALL,
)
TS_BLOCK_RE = re.compile(
    r"^(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:abstract\s+)?(?:const\s+)?"
    r"(?P<kind>class|interface|enum)\s+(?P<name>[A-Za-z_$][\w$]*)"
    r"(?P<header>[^{]*)\{(?P<body>.*)\}\s*$",
    re.DOTALL,
)
TS_EXPORT_LIST_RE = re.compile(
    r"^export\s+(?:type\s+)?\{(?P<items>[^}]*)\}\s*(?:from\s+['\"][^'\"]+['\"])?\s*$",
    re.DOTALL,
)
TS_MEMBER_PROP_RE = re.compile(
    r"^(?P<mods>(?:(?:public|protected|static|readonly|abstract|override|declare)\s+)*)"
    r"(?P<name>[A-Za-z_$][\w$]*)(?P<opt>\?)?\s*:\s*(?P<type>.+)$",
    re.DOTALL,
)
TS_MEMBER_ACCESSOR_RE = re.compile(
    r"^(?P<mods>(?:(?:public|protected|static|abstract|override|declare)\s+)*)"
    r"(?P<acc>get|set)\s+(?P<name>[A-Za-z_$][\w$]*)\s*\((?P<params>[^)]*)\)"
    r"(?:\s*:\s*(?P<ret>.+))?$",
    re.DOTALL,
)
TS_MEMBER_METHOD_RE = re.compile(
    r"^(?P<mods>(?:(?:public|protected|static|abstract|override|declare|async)\s+)*)"
    r"(?P<name>[A-Za-z_$][\w$]*)(?P<opt>\?)?\s*(?P<generics><[^>]*>)?\s*\("
)

Fetch = Callable[[str], object]
TsDtsFetcher = Callable[[rn.PackageSpec, str, str], dict[str, str] | None]


@dataclasses.dataclass(frozen=True)
class ParamInfo:
    """Normalized representation of one callable parameter."""

    name: str
    type_str: str
    optional: bool
    kind: str = "positional"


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
    source_key: str = ""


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


def _union_members(type_str: str) -> set[str]:
    cleaned = _normalize_ws(type_str)
    if not cleaned:
        return set()
    if cleaned.startswith("(") and cleaned.endswith(")"):
        inner = cleaned[1:-1].strip()
        if len(_split_top_level(inner, "|")) > 1:
            cleaned = inner
    if cleaned.startswith("Optional[") and cleaned.endswith("]"):
        inner = cleaned[len("Optional[") : -1].strip()
        return _union_members(inner) | {"None"}
    if cleaned.startswith("Union[") and cleaned.endswith("]"):
        inner = cleaned[len("Union[") : -1].strip()
        members: set[str] = set()
        for part in _split_top_level(inner, ","):
            members.update(_union_members(part))
        return members
    parts = _split_top_level(cleaned, "|")
    return {_normalize_ws(p) for p in parts if p.strip()}


def _are_disjoint_primitives(before_set: set[str], after_set: set[str]) -> bool:
    all_prims = TS_PRIMITIVES | PY_PRIMITIVES
    if not before_set or not after_set:
        return False
    if before_set.issubset(all_prims) and after_set.issubset(all_prims):
        return before_set.isdisjoint(after_set)
    return False


def _compare_param_type(
    b_norm: str, a_norm: str, b_set: set[str], a_set: set[str]
) -> bool | str:
    if a_norm in TOP_TYPES or b_set < a_set:
        return False
    if b_norm in TOP_TYPES or a_set < b_set:
        return True
    return "unknown"


def _compare_return_type(
    b_norm: str, a_norm: str, b_set: set[str], a_set: set[str]
) -> bool | str:
    if b_norm in TOP_TYPES or a_set < b_set:
        return False
    if a_norm in TOP_TYPES or b_set < a_set:
        return True
    return "unknown"


def _compare_value_type(b_norm: str, b_set: set[str], a_set: set[str]) -> bool | str:
    if a_set < b_set or b_norm in TOP_TYPES:
        return True
    if b_set < a_set and (a_set - b_set) & {"undefined", "null", "None"}:
        return True
    return "unknown"


def _compare_types(before: str, after: str, position: str) -> bool | str:
    """Compares two type strings for breakingness at `position`.

    `position` is `"param"` (contravariant), `"return"` (covariant), or
    `"value"` (property/type-alias). Returns True, False, or `"unknown"`.
    """
    b_norm = _normalize_ws(before)
    a_norm = _normalize_ws(after)
    if b_norm == a_norm:
        return False
    if not b_norm or not a_norm:
        return "unknown"
    b_set = _union_members(b_norm)
    a_set = _union_members(a_norm)
    if b_set == a_set:
        return False
    if _are_disjoint_primitives(b_set, a_set):
        return True
    if position == "param":
        return _compare_param_type(b_norm, a_norm, b_set, a_set)
    if position == "return":
        return _compare_return_type(b_norm, a_norm, b_set, a_set)
    return _compare_value_type(b_norm, b_set, a_set)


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


def _compare_single_param(
    old: ParamInfo, new: ParamInfo, *, check_name: bool
) -> bool | str:
    if old.optional and not new.optional:
        return True
    if check_name and old.kind == "positional" and old.name != new.name:
        return True
    if old.type_str != new.type_str:
        return _compare_types(old.type_str, new.type_str, "param")
    return False


def _compare_positional_params(
    old_pos: Sequence[ParamInfo],
    new_pos: Sequence[ParamInfo],
    old_vararg: bool,
    new_vararg: bool,
    *,
    check_names: bool,
) -> bool | str:
    if old_vararg and not new_vararg:
        return True
    if len(new_pos) < len(old_pos) and not new_vararg:
        return True
    verdict: bool | str = False
    for old_p, new_p in zip(old_pos, new_pos):
        verdict = _combine_breaking(
            verdict, _compare_single_param(old_p, new_p, check_name=check_names)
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
            verdict, _compare_single_param(old_p, new_kw[name], check_name=False)
        )
    for name, new_p in new_kw.items():
        if name not in old_kw and not new_p.optional:
            return True
    return verdict


def _classify_callable_change(
    before: SymbolInfo, after: SymbolInfo, *, check_param_names: bool
) -> bool | str:
    if before.params is None or after.params is None:
        return "unknown"
    old_pos, old_kw, old_var, old_kwarg = _split_param_kinds(before.params)
    new_pos, new_kw, new_var, new_kwarg = _split_param_kinds(after.params)
    verdict = _compare_positional_params(
        old_pos, new_pos, old_var, new_var, check_names=check_param_names
    )
    verdict = _combine_breaking(
        verdict, _compare_kwonly_params(old_kw, new_kw, old_kwarg, new_kwarg)
    )
    if before.return_type != after.return_type:
        ret_verdict = _compare_types(
            before.return_type or "", after.return_type or "", "return"
        )
        verdict = _combine_breaking(verdict, ret_verdict)
    return verdict


def _classify_property_change(before: SymbolInfo, after: SymbolInfo) -> bool | str:
    if before.optional != after.optional:
        return True
    if before.has_default and not after.has_default:
        return True
    if not before.readonly and after.readonly:
        return True
    return _compare_types(before.value_type or "", after.value_type or "", "value")


def _classify_symbol_change(
    before: SymbolInfo, after: SymbolInfo, *, check_param_names: bool
) -> bool | str:
    if before.kind != after.kind:
        return True
    if before.params is not None or after.params is not None:
        return _classify_callable_change(
            before, after, check_param_names=check_param_names
        )
    if before.kind == "property":
        return _classify_property_change(before, after)
    if before.kind in ("type", "const", "variable"):
        return _compare_types(
            before.value_type or before.signature,
            after.value_type or after.signature,
            "value",
        )
    if before.kind == "enum_member":
        return True
    return "unknown"


def _parent_container(symbol_name: str) -> str | None:
    prefix, sep, bare = symbol_name.rpartition(":")
    if "." not in bare:
        return None
    parent_bare = bare.rsplit(".", 1)[0]
    return f"{prefix}{sep}{parent_bare}"


def _diff_symbol_maps(
    before: dict[str, SymbolInfo],
    after: dict[str, SymbolInfo],
    *,
    check_param_names: bool = False,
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
        if old_sym.signature == new_sym.signature and old_sym.kind == new_sym.kind:
            continue
        breaking = _classify_symbol_change(
            old_sym, new_sym, check_param_names=check_param_names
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


def _format_py_callable(
    name: str,
    is_async: bool,
    params: Sequence[ParamInfo],
    return_type: str,
) -> str:
    rendered = _render_py_param_tokens(params)
    prefix = "async def " if is_async else "def "
    ret = f" -> {return_type}" if return_type else ""
    return f"{prefix}{name}({', '.join(rendered)}){ret}"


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
    params = _extract_py_params(node, drop_first=drop_first)
    ret = _py_ann(node.returns)
    sig = _format_py_callable(
        full_name, isinstance(node, ast.AsyncFunctionDef), params, ret
    )
    return SymbolInfo(
        name=full_name,
        kind=kind,
        signature=sig,
        file=rel_path,
        params=params,
        return_type=ret,
        source_key=f"{rel_path}:{full_name}",
    )


def _py_class_member_from_func(
    cls_name: str, stmt: ast.FunctionDef | ast.AsyncFunctionDef, rel_path: str
) -> SymbolInfo | None:
    if stmt.name.startswith("_") and stmt.name != "__init__":
        return None
    decs = _decorator_names(stmt)
    full_name = f"{cls_name}.{stmt.name}"
    if "property" in decs:
        ret = _py_ann(stmt.returns)
        sig = f"property {full_name}: {ret}" if ret else f"property {full_name}"
        return SymbolInfo(
            name=full_name,
            kind="property",
            signature=sig,
            file=rel_path,
            value_type=ret,
            readonly=True,
            source_key=f"{rel_path}:{full_name}",
        )
    return _build_py_func_symbol(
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
    members: list[SymbolInfo] = []
    for stmt in class_node.body:
        member: SymbolInfo | None = None
        if isinstance(stmt, (ast.FunctionDef, ast.AsyncFunctionDef)):
            member = _py_class_member_from_func(class_node.name, stmt, rel_path)
        elif isinstance(stmt, ast.AnnAssign):
            member = _py_class_member_from_ann(class_node.name, stmt, rel_path)
        if member is not None:
            members.append(member)
    return members


def _add_py_top_assign(
    stmt: ast.Assign, rel_path: str, defs: dict[str, SymbolInfo]
) -> None:
    val_str = _normalize_ws(ast.unparse(stmt.value))
    for target in stmt.targets:
        if isinstance(target, ast.Name):
            defs[target.id] = SymbolInfo(
                name=target.id,
                kind="const",
                signature=f"{target.id} = {val_str}",
                file=rel_path,
                value_type=val_str,
                source_key=f"{rel_path}:{target.id}",
            )


def _add_py_top_stmt(
    stmt: ast.stmt,
    rel_path: str,
    defs: dict[str, SymbolInfo],
    class_members: dict[str, list[SymbolInfo]],
) -> None:
    if isinstance(stmt, (ast.FunctionDef, ast.AsyncFunctionDef)):
        defs[stmt.name] = _build_py_func_symbol(
            stmt, stmt.name, "function", rel_path, drop_first=False
        )
        return
    if isinstance(stmt, ast.ClassDef):
        bases = ", ".join(_py_ann(b) for b in stmt.bases)
        sig = f"class {stmt.name}({bases})" if bases else f"class {stmt.name}"
        defs[stmt.name] = SymbolInfo(
            name=stmt.name,
            kind="class",
            signature=sig,
            file=rel_path,
            source_key=f"{rel_path}:{stmt.name}",
        )
        class_members[stmt.name] = _extract_py_class_members(stmt, rel_path)
        return
    if isinstance(stmt, ast.AnnAssign) and isinstance(stmt.target, ast.Name):
        ann = _py_ann(stmt.annotation)
        defs[stmt.target.id] = SymbolInfo(
            name=stmt.target.id,
            kind="const",
            signature=f"{stmt.target.id}: {ann}",
            file=rel_path,
            value_type=ann,
            source_key=f"{rel_path}:{stmt.target.id}",
        )
        return
    if isinstance(stmt, ast.Assign):
        _add_py_top_assign(stmt, rel_path, defs)


def _extract_py_top_defs(
    tree: ast.Module, rel_path: str
) -> tuple[dict[str, SymbolInfo], dict[str, list[SymbolInfo]]]:
    defs: dict[str, SymbolInfo] = {}
    class_members: dict[str, list[SymbolInfo]] = {}
    for stmt in tree.body:
        _add_py_top_stmt(stmt, rel_path, defs, class_members)
    return defs, class_members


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
    defs, class_members = _extract_py_top_defs(tree, rel_path)
    return PyModule(
        module_name=mod_name,
        rel_path=rel_path,
        is_init=is_init,
        explicit_all=_extract_py_all(tree),
        defs=defs,
        class_members=class_members,
        imports=_extract_py_imports(tree, mod_name, is_init),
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


def _has_ancestor_facade(mod: PyModule, init_all_dirs: set[str]) -> bool:
    current = posixpath.dirname(mod.rel_path)
    if mod.is_init:
        current = posixpath.dirname(current)
    while current:
        if current in init_all_dirs:
            return True
        parent = posixpath.dirname(current)
        if parent == current:
            break
        current = parent
    return False


def _export_names_for_module(mod: PyModule) -> list[str]:
    if mod.explicit_all is not None:
        return list(mod.explicit_all)
    return sorted(name for name in mod.defs if not name.startswith("_"))


def _record_py_export(
    surface: dict[str, SymbolInfo],
    seen_sources: set[str],
    modules: dict[str, PyModule],
    mod: PyModule,
    export_name: str,
    qualifier: str,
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
    surface[public_name] = _rebind_symbol(sym, public_name)
    seen_sources.add(sym.source_key)
    for member in members:
        member_suffix = member.name.split(".", 1)[1]
        member_pub = f"{public_name}.{member_suffix}"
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
        qualifier = (
            mod.module_name.rsplit(".", 1)[-1]
            if _has_ancestor_facade(mod, init_all_dirs) and mod.module_name
            else ""
        )
        for export_name in _export_names_for_module(mod):
            _record_py_export(
                surface, seen_sources, modules, mod, export_name, qualifier
            )
    return surface


def _diff_python_surface(
    spec: rn.PackageSpec, since: str, until: str, git: rn.Git
) -> dict[str, object]:
    before = _collect_py_surface(spec, since, git)
    after = _collect_py_surface(spec, until, git)
    removed, changed, added = _diff_symbol_maps(before, after, check_param_names=True)
    return _ok_result(spec, since, until, removed, changed, added)


# --- TypeScript .d.ts parser -------------------------------------------------


def _strip_ts_comments(source: str) -> str:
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


def _is_ts_stmt_end(text: str, idx: int, depths: list[int]) -> bool:
    if any(depths[:3]):
        return False
    ch = text[idx]
    if ch == ";":
        return True
    return ch == "}" and not _continues_after_brace(text, idx + 1)


def _split_ts_statements(text: str) -> list[str]:
    """Splits top-level or block-body TypeScript declarations cleanly."""
    stmts: list[str] = []
    start = 0
    depths = [0, 0, 0, 0]
    idx = 0
    while idx < len(text):
        ch = text[idx]
        if ch in ("'", '"', "`"):
            idx = _advance_quoted(text, idx) + 1
            continue
        _step_depths(text, idx, depths, track_angle=False)
        if _is_ts_stmt_end(text, idx, depths):
            end = idx if ch == ";" else idx + 1
            stmt = text[start:end].strip()
            if stmt:
                stmts.append(stmt)
            start = idx + 1
        idx += 1
    tail = text[start:].strip()
    if tail:
        stmts.append(tail)
    return stmts


def _continues_after_brace(text: str, pos: int) -> bool:
    """True if a closing `}` is part of a type expression (e.g. `{} | null;`)."""
    rest = text[pos:].lstrip()
    return rest.startswith((";", "|", "&", "[", ")", ",", "?"))


def _extract_balanced_parens(text: str, open_idx: int) -> tuple[str, str]:
    """Returns `(inside_parens, trailing_after_close)` starting at `(`."""
    depth = 0
    idx = open_idx
    while idx < len(text):
        ch = text[idx]
        if ch in ("'", '"', "`"):
            idx = _advance_quoted(text, idx) + 1
            continue
        if ch == "(":
            depth += 1
        elif ch == ")":
            depth -= 1
            if depth == 0:
                return text[open_idx + 1 : idx], text[idx + 1 :]
        idx += 1
    return text[open_idx + 1 :], ""


def _parse_ts_param(raw: str) -> ParamInfo:
    text = _normalize_ws(raw)
    is_rest = text.startswith("...")
    if is_rest:
        text = text[3:].strip()
    parts = _split_top_level(text, ":")
    raw_name = parts[0].strip() if parts else text
    type_str = ":".join(parts[1:]).strip() if len(parts) > 1 else "any"
    optional = is_rest or raw_name.endswith("?") or "=" in raw_name
    clean_name = raw_name.split("=", 1)[0].rstrip("?").strip()
    return ParamInfo(
        name=clean_name,
        type_str=_normalize_ws(type_str),
        optional=optional,
        kind="rest" if is_rest else "positional",
    )


def _parse_ts_params(param_text: str) -> tuple[ParamInfo, ...]:
    if not param_text.strip():
        return ()
    return tuple(_parse_ts_param(part) for part in _split_top_level(param_text, ","))


def _format_ts_params(params: Sequence[ParamInfo]) -> str:
    parts: list[str] = []
    for p in params:
        prefix = "..." if p.kind == "rest" else ""
        opt = "?" if p.optional and not prefix else ""
        parts.append(f"{prefix}{p.name}{opt}: {p.type_str}")
    return ", ".join(parts)


def _parse_ts_callable_tail(after_paren: str) -> str:
    tail = after_paren.strip()
    if tail.startswith(":"):
        return _normalize_ws(tail[1:])
    return ""


def _parse_ts_accessor(
    container: str, match: re.Match[str], file_path: str
) -> SymbolInfo:
    name = f"{container}.{match.group('name')}"
    is_get = match.group("acc") == "get"
    raw_params = match.group("params").strip()
    if is_get:
        val_type = _normalize_ws(match.group("ret") or "any")
    elif raw_params:
        val_type = _parse_ts_params(raw_params)[0].type_str
    else:
        val_type = "any"
    prefix = "readonly " if is_get else ""
    return SymbolInfo(
        name=name,
        kind="property",
        signature=f"{prefix}{name}: {val_type}",
        file=file_path,
        value_type=val_type,
        readonly=is_get,
    )


def _parse_ts_method(
    container: str, cleaned: str, match: re.Match[str], file_path: str
) -> SymbolInfo:
    open_idx = match.end() - 1
    param_text, tail = _extract_balanced_parens(cleaned, open_idx)
    params = _parse_ts_params(param_text)
    ret = _parse_ts_callable_tail(tail)
    full_name = f"{container}.{match.group('name')}"
    generics = _normalize_ws(match.group("generics") or "")
    ret_str = f": {ret}" if ret else ""
    sig = f"{full_name}{generics}({_format_ts_params(params)}){ret_str}"
    return SymbolInfo(
        name=full_name,
        kind="method",
        signature=sig,
        file=file_path,
        params=params,
        return_type=ret,
    )


def _parse_ts_property(
    container: str, match: re.Match[str], file_path: str
) -> SymbolInfo:
    mods = (match.group("mods") or "").split()
    readonly = "readonly" in mods
    optional = bool(match.group("opt"))
    full_name = f"{container}.{match.group('name')}"
    val_type = _normalize_ws(match.group("type"))
    prefix = "readonly " if readonly else ""
    opt_str = "?" if optional else ""
    return SymbolInfo(
        name=full_name,
        kind="property",
        signature=f"{prefix}{full_name}{opt_str}: {val_type}",
        file=file_path,
        value_type=val_type,
        readonly=readonly,
        optional=optional,
    )


def _parse_ts_member(container: str, stmt: str, file_path: str) -> SymbolInfo | None:
    cleaned = stmt.strip().rstrip(";").strip()
    if not cleaned or cleaned.startswith(("private ", "#")):
        return None
    acc_match = TS_MEMBER_ACCESSOR_RE.match(cleaned)
    if acc_match:
        return _parse_ts_accessor(container, acc_match, file_path)
    method_match = TS_MEMBER_METHOD_RE.match(cleaned)
    if method_match:
        return _parse_ts_method(container, cleaned, method_match, file_path)
    prop_match = TS_MEMBER_PROP_RE.match(cleaned)
    if prop_match:
        return _parse_ts_property(container, prop_match, file_path)
    return None


def _parse_ts_enum_members(
    enum_name: str, body: str, file_path: str
) -> list[SymbolInfo]:
    members: list[SymbolInfo] = []
    for raw in _split_top_level(body, ","):
        entry = _normalize_ws(raw)
        if not entry:
            continue
        if "=" in entry:
            key, val = entry.split("=", 1)
            key = key.strip().strip("'\"")
            val = val.strip()
            sig = f"{enum_name}.{key} = {val}"
        else:
            key = entry.strip().strip("'\"")
            sig = f"{enum_name}.{key}"
        members.append(
            SymbolInfo(
                name=f"{enum_name}.{key}",
                kind="enum_member",
                signature=sig,
                file=file_path,
            )
        )
    return members


def _parse_ts_block_decl(stmt: str, file_path: str) -> list[SymbolInfo]:
    match = TS_BLOCK_RE.match(stmt)
    if not match:
        return []
    kind = match.group("kind")
    name = match.group("name")
    header = _normalize_ws(match.group("header"))
    body = match.group("body")
    sig = f"{kind} {name} {header}".strip()
    symbols = [SymbolInfo(name=name, kind=kind, signature=sig, file=file_path)]
    if kind == "enum":
        symbols.extend(_parse_ts_enum_members(name, body, file_path))
        return symbols
    for member_stmt in _split_ts_statements(body):
        member = _parse_ts_member(name, member_stmt, file_path)
        if member is not None:
            symbols.append(member)
    return symbols


def _parse_ts_simple_decl(stmt: str, file_path: str) -> SymbolInfo | None:
    func_match = TS_FUNC_RE.match(stmt)
    if func_match:
        open_idx = func_match.end() - 1
        param_text, tail = _extract_balanced_parens(stmt, open_idx)
        params = _parse_ts_params(param_text)
        ret = _parse_ts_callable_tail(tail)
        name = func_match.group("name")
        generics = _normalize_ws(func_match.group("generics") or "")
        ret_str = f": {ret}" if ret else ""
        sig = f"function {name}{generics}({_format_ts_params(params)}){ret_str}"
        return SymbolInfo(
            name=name,
            kind="function",
            signature=sig,
            file=file_path,
            params=params,
            return_type=ret,
        )
    type_match = TS_TYPE_RE.match(stmt)
    if type_match:
        name = type_match.group("name")
        rhs = _normalize_ws(type_match.group("rhs"))
        return SymbolInfo(
            name=name,
            kind="type",
            signature=f"type {name} = {rhs}",
            file=file_path,
            value_type=rhs,
        )
    var_match = TS_VAR_RE.match(stmt)
    if var_match:
        name = var_match.group("name")
        val_type = _normalize_ws(var_match.group("type") or "any")
        return SymbolInfo(
            name=name,
            kind="const",
            signature=f"{var_match.group('kw')} {name}: {val_type}",
            file=file_path,
            value_type=val_type,
        )
    return None


def _merge_ts_symbol(target: dict[str, SymbolInfo], sym: SymbolInfo) -> None:
    existing = target.get(sym.name)
    if existing is None:
        target[sym.name] = sym
        return
    if existing.signature == sym.signature:
        return
    # Merge overloaded callables declared in the same file.
    if (
        existing.file == sym.file
        and existing.kind == sym.kind
        and sym.kind in ("function", "method")
    ):
        sigs = sorted({existing.signature, sym.signature})
        target[sym.name] = dataclasses.replace(
            existing, signature=" ; ".join(sigs), params=None
        )


def _apply_ts_export_list(
    stmt: str,
    locals_by_name: dict[str, list[SymbolInfo]],
    exported: dict[str, SymbolInfo],
) -> None:
    match = TS_EXPORT_LIST_RE.match(stmt)
    if not match:
        return
    for raw_item in match.group("items").split(","):
        item = _normalize_ws(raw_item).removeprefix("type ").strip()
        if not item:
            continue
        if " as " in item:
            orig, alias = [p.strip() for p in item.split(" as ", 1)]
        else:
            orig = alias = item
        for sym in locals_by_name.get(orig, ()):
            rebound = (
                sym
                if orig == alias
                else _rebind_symbol(sym, sym.name.replace(orig, alias, 1))
            )
            _merge_ts_symbol(exported, rebound)


def _process_dts_stmt(
    stmt: str,
    rel_path: str,
    locals_by_name: dict[str, list[SymbolInfo]],
    exported: dict[str, SymbolInfo],
) -> None:
    if stmt.startswith(("import ", "///")):
        return
    if TS_EXPORT_LIST_RE.match(stmt):
        _apply_ts_export_list(stmt, locals_by_name, exported)
        return
    is_exported = bool(re.match(r"^export\s+", stmt))
    block_syms = _parse_ts_block_decl(stmt, rel_path)
    if block_syms:
        locals_by_name.setdefault(block_syms[0].name, []).extend(block_syms)
        if is_exported:
            for sym in block_syms:
                _merge_ts_symbol(exported, sym)
        return
    simple_sym = _parse_ts_simple_decl(stmt, rel_path)
    if simple_sym is not None:
        locals_by_name.setdefault(simple_sym.name, []).append(simple_sym)
        if is_exported:
            _merge_ts_symbol(exported, simple_sym)


def parse_dts_content(source: str, rel_path: str) -> dict[str, SymbolInfo]:
    """Parses exported declarations from a single `.d.ts` file."""
    cleaned = _strip_ts_comments(source)
    exported: dict[str, SymbolInfo] = {}
    locals_by_name: dict[str, list[SymbolInfo]] = {}
    for stmt in _split_ts_statements(cleaned):
        _process_dts_stmt(stmt, rel_path, locals_by_name, exported)
    return exported


def _dts_entry_prefix(rel_path: str) -> str:
    """Returns the versioned subpath prefix for a `.d.ts` file, or `""`."""
    trimmed = rel_path.replace("\\", "/").lstrip("./")
    for root_dir in ("src/", "lib/"):
        if trimmed.startswith(root_dir):
            trimmed = trimmed[len(root_dir) :]
            break
    dir_parts = trimmed.split("/")[:-1]
    for idx, seg in enumerate(dir_parts):
        if TS_VERSION_SEG_RE.match(seg):
            return "/".join(dir_parts[: idx + 1])
    return ""


def _qualify_ts_symbol(sym: SymbolInfo, prefix: str) -> SymbolInfo:
    if not prefix:
        return sym
    return dataclasses.replace(sym, name=f"{prefix}:{sym.name}")


def parse_dts_tree(dts_files: dict[str, str]) -> dict[str, SymbolInfo]:
    """Parses all `.d.ts` files in a map `{normalized_path: content}`."""
    combined: dict[str, SymbolInfo] = {}
    for rel_path in sorted(dts_files):
        prefix = _dts_entry_prefix(rel_path)
        for sym in parse_dts_content(dts_files[rel_path], rel_path).values():
            _merge_ts_symbol(combined, _qualify_ts_symbol(sym, prefix))
    return combined


# --- TypeScript baseline (npm tarball + worktree fallback) -------------------


def _normalize_dts_path(raw_path: str) -> str | None:
    norm = raw_path.replace("\\", "/").lstrip("./")
    if norm.startswith("package/"):
        norm = norm[len("package/") :]
    if norm.startswith("dist/"):
        norm = norm[len("dist/") :]
    if not norm.endswith(".d.ts"):
        return None
    if (
        norm.endswith((".test.d.ts", ".spec.d.ts"))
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
    for path in sorted(dist_dir.rglob("*.d.ts")):
        rel = path.relative_to(dist_dir).as_posix()
        norm = _normalize_dts_path(rel)
        if norm:
            dts_files[norm] = path.read_text(encoding="utf-8", errors="replace")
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


def _build_ts_in_worktree(
    spec: rn.PackageSpec,
    ref: str,
    repo_root: Path,
    specs: Sequence[rn.PackageSpec],
    timeout: int,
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
            return dts if dts else None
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
) -> dict[str, str] | None:
    pkg_root = repo_root / _primary_package_dir(spec)
    try:
        head_sha = git.run(["rev-parse", "HEAD"]).strip()
        until_sha = git.run(["rev-parse", f"{until}^{{commit}}"]).strip()
    except subprocess.CalledProcessError:
        head_sha = ""
        until_sha = ""
    if head_sha and until_sha == head_sha:
        targets = _transitive_dep_specs(spec, specs)
        if _run_yarn_build(repo_root, targets, install=False, timeout=timeout):
            dts = _collect_dist_dts(pkg_root)
            if dts:
                return dts
    return _build_ts_in_worktree(spec, until, repo_root, specs, timeout)


def _ts_approx_public_files(changed_files: Sequence[str]) -> list[str]:
    return [path for path in changed_files if path.endswith((".ts", ".tsx", ".d.ts"))]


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
) -> dict[str, object]:
    changed_files = _git_changed_files(spec, since, until, git)
    approx = _ts_approx_public_files(changed_files)

    if dts_provider is not None:
        before_dts = dts_provider(spec, since, "since")
        after_dts = dts_provider(spec, until, "until")
    else:
        pub_version = _published_npm_version(spec, since, git)
        before_dts = (
            fetch_npm_tarball_dts(spec, pub_version, fetch) if pub_version else None
        )
        if before_dts is None:
            before_dts = _build_ts_in_worktree(
                spec, since, repo_root, specs, build_timeout
            )
        after_dts = (
            _resolve_ts_until_dts(spec, until, repo_root, git, specs, build_timeout)
            if before_dts is not None
            else None
        )

    if before_dts is None or after_dts is None:
        return _unavailable_result(spec, since, until, "anchor_build_failed", approx)

    before_syms = parse_dts_tree(before_dts)
    after_syms = parse_dts_tree(after_dts)
    removed, changed, added = _diff_symbol_maps(
        before_syms, after_syms, check_param_names=False
    )
    return _ok_result(spec, since, until, removed, changed, added)


# --- Dart & Swift degraded backends ------------------------------------------


def _strip_dart_comments(source: str) -> str:
    return _strip_ts_comments(source)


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
) -> dict[str, object]:
    """Computes the static public API diff for `spec` between `since` and `until`."""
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
    raw_base = args.pr_base or args.since
    if not raw_base:
        raise rn.ReleaseNotesError(
            "PR mode requires --pr-base or --since", rn.EXIT_USAGE
        )
    effective_base = (
        _resolve_pr_merge_base(args.pr_base, args.until, git)
        if args.pr_base
        else raw_base
    )
    changed_files = _read_changed_files(
        args.changed_files, effective_base if args.pr_base else None, args.until, git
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
    reports = [
        diff_package_surface(
            spec,
            effective_base,
            args.until,
            root,
            specs=specs,
            build_timeout=args.build_timeout,
        )
        for spec in touched
    ]
    payload: dict[str, object] = {
        "schema_version": 1,
        "base": effective_base,
        "head": args.until,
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
    changelog_path = root / spec.changelog
    changelog = (
        changelog_path.read_text(encoding="utf-8") if changelog_path.exists() else ""
    )
    since = rn.resolve_anchor(spec, args.since, git, changelog)
    report = diff_package_surface(
        spec,
        since,
        args.until,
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

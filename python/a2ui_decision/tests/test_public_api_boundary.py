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

"""AST boundary guards for `a2ui-decision` public SDK seam usage."""

from __future__ import annotations

import ast
import importlib
from pathlib import Path

import pytest

SRC_ROOT = Path(__file__).resolve().parents[1] / "src"
SOURCE_FILES = sorted(SRC_ROOT.rglob("*.py"))

_REFLECTIVE_ATTR_FUNCS = frozenset({"getattr", "hasattr", "setattr", "delattr"})


def _is_external_a2ui_module(module: str) -> bool:
    """Returns whether `module` is an `a2ui` module outside `a2ui.decision`."""
    if module == "a2ui":
        return True
    if not module.startswith("a2ui."):
        return False
    return module != "a2ui.decision" and not module.startswith("a2ui.decision.")


def _check_import_from(
    node: ast.ImportFrom, rel_path: Path, violations: list[str]
) -> None:
    """Validates a `from a2ui.* import ...` statement against target `__all__`."""
    if node.level != 0 or not node.module or not _is_external_a2ui_module(node.module):
        return
    mod_obj = importlib.import_module(node.module)
    raw_all = getattr(mod_obj, "__all__", None)
    if raw_all is None:
        violations.append(
            f"{rel_path}:{node.lineno}: external module '{node.module}' does not"
            " define __all__ (deep internal import)"
        )
        return
    public_all = set(raw_all)
    for alias in node.names:
        if alias.name == "*":
            violations.append(
                f"{rel_path}:{node.lineno}: wildcard import from '{node.module}'"
                " is forbidden"
            )
            continue
        if alias.name not in public_all:
            violations.append(
                f"{rel_path}:{node.lineno}: '{alias.name}' is not in"
                f" '{node.module}.__all__'"
            )


def _check_import(node: ast.Import, rel_path: Path, violations: list[str]) -> None:
    """Validates an `import a2ui.*` statement targets a public facade barrel."""
    for alias in node.names:
        if not _is_external_a2ui_module(alias.name):
            continue
        mod_obj = importlib.import_module(alias.name)
        if getattr(mod_obj, "__all__", None) is None:
            violations.append(
                f"{rel_path}:{node.lineno}: external module '{alias.name}' does"
                " not define __all__ (deep internal import)"
            )


def _is_macro_dunder_call(node: ast.Call) -> bool:
    """Returns whether `node` calls `getattr`/`hasattr` for `__a2ui_macro__`."""
    if (
        not isinstance(node.func, ast.Name)
        or node.func.id not in _REFLECTIVE_ATTR_FUNCS
        or len(node.args) < 2
    ):
        return False
    second = node.args[1]
    return isinstance(second, ast.Constant) and second.value == "__a2ui_macro__"


def test_source_files_present_and_pep420_namespace_preserved() -> None:
    assert SOURCE_FILES, f"No source files found under {SRC_ROOT}"
    assert not (
        SRC_ROOT / "a2ui" / "__init__.py"
    ).exists(), "PEP 420 namespace package must not define src/a2ui/__init__.py"


@pytest.mark.parametrize(
    "path",
    SOURCE_FILES,
    ids=[str(p.relative_to(SRC_ROOT)) for p in SOURCE_FILES],
)
def test_external_a2ui_imports_stay_on_public_facades(path: Path) -> None:
    rel_path = path.relative_to(SRC_ROOT)
    tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
    violations: list[str] = []

    for node in ast.walk(tree):
        if isinstance(node, ast.ImportFrom):
            _check_import_from(node, rel_path, violations)
        elif isinstance(node, ast.Import):
            _check_import(node, rel_path, violations)
        elif isinstance(node, ast.Attribute) and node.attr == "__a2ui_macro__":
            violations.append(
                f"{rel_path}:{node.lineno}: direct '__a2ui_macro__' attribute"
                " access is forbidden; use a2ui.transformers.macros.get_macro_spec"
            )
        elif isinstance(node, ast.Call) and _is_macro_dunder_call(node):
            violations.append(
                f"{rel_path}:{node.lineno}: reflective '__a2ui_macro__' access"
                " is forbidden; use a2ui.transformers.macros.get_macro_spec"
            )

    assert not violations, "Public API boundary violations found:\n" + "\n".join(
        violations
    )

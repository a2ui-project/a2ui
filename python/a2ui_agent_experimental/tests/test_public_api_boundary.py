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

"""AST boundary guards for `a2ui.experimental.decision` public SDK seam usage."""

from __future__ import annotations

import ast
import importlib
from pathlib import Path

import pytest

SRC_ROOT = Path(__file__).resolve().parents[1] / "src"
EXPERIMENTAL_ROOT = SRC_ROOT / "a2ui" / "experimental"
SOURCE_FILES = sorted(EXPERIMENTAL_ROOT.rglob("*.py"))

_REFLECTIVE_ATTR_FUNCS = frozenset({"getattr", "hasattr", "setattr", "delattr"})


def _owner_package_name(rel_path: Path) -> str:
    """Returns the `a2ui.experimental.<subpkg>` owning `rel_path`."""
    if len(rel_path.parts) >= 3 and rel_path.parts[:2] == ("a2ui", "experimental"):
        return f"a2ui.experimental.{rel_path.parts[2]}"
    return "a2ui.experimental"


def _has_private_segment(module: str) -> bool:
    """Returns whether any dotted segment in `module` is private (`_*`)."""
    return any(part.startswith("_") for part in module.split("."))


def _is_external_a2ui_module(module: str, owner_package: str) -> bool:
    """Returns whether `module` is an `a2ui` module outside `owner_package`.

    Sibling packages under `a2ui.experimental` count as external, so one
    experiment cannot deep-import another.
    """
    if module == "a2ui":
        return True
    if not module.startswith("a2ui."):
        return False
    return module != owner_package and not module.startswith(owner_package + ".")


def _absolute_module(node: ast.ImportFrom, rel_path: Path) -> str:
    """Returns the absolute module `node` imports from.

    Resolves a relative import against the package of `rel_path` (a path
    relative to `SRC_ROOT`), so `from ..sibling import x` cannot bypass the
    boundary checks.
    """
    if node.level == 0:
        return node.module or ""
    package = rel_path.parts[:-1]
    base = package[: len(package) - (node.level - 1)]
    return ".".join([*base, *([node.module] if node.module else [])])


def _check_import_from(
    node: ast.ImportFrom, rel_path: Path, violations: list[str]
) -> None:
    """Validates a `from a2ui.* import ...` statement against target `__all__`."""
    owner_package = _owner_package_name(rel_path)
    module = _absolute_module(node, rel_path)
    if not _is_external_a2ui_module(module, owner_package):
        return
    if _has_private_segment(module):
        violations.append(
            f"{rel_path}:{node.lineno}: external module '{module}' contains a"
            " private segment (deep internal import)"
        )
        return
    mod_obj = importlib.import_module(module)
    raw_all = getattr(mod_obj, "__all__", None)
    if raw_all is None:
        violations.append(
            f"{rel_path}:{node.lineno}: external module '{module}' does not"
            " define __all__ (deep internal import)"
        )
        return
    public_all = set(raw_all)
    for alias in node.names:
        if alias.name == "*":
            violations.append(
                f"{rel_path}:{node.lineno}: wildcard import from '{module}'"
                " is forbidden"
            )
            continue
        if alias.name not in public_all:
            violations.append(
                f"{rel_path}:{node.lineno}: '{alias.name}' is not in '{module}.__all__'"
            )


def _check_import(node: ast.Import, rel_path: Path, violations: list[str]) -> None:
    """Validates an `import a2ui.*` statement targets a public facade barrel."""
    owner_package = _owner_package_name(rel_path)
    for alias in node.names:
        if not _is_external_a2ui_module(alias.name, owner_package):
            continue
        if _has_private_segment(alias.name):
            violations.append(
                f"{rel_path}:{node.lineno}: external module '{alias.name}'"
                " contains a private segment (deep internal import)"
            )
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
    assert SOURCE_FILES, f"No source files found under {EXPERIMENTAL_ROOT}"
    subpackages = [
        p
        for p in EXPERIMENTAL_ROOT.iterdir()
        if p.is_dir() and not p.name.startswith("_")
    ]
    assert subpackages, f"No experimental subpackages found under {EXPERIMENTAL_ROOT}"
    for subpkg in subpackages:
        assert (subpkg / "__init__.py").is_file()
    for namespace_dir in (SRC_ROOT / "a2ui", EXPERIMENTAL_ROOT):
        assert not (namespace_dir / "__init__.py").exists(), (
            "PEP 420 namespace package must not define"
            f" {(namespace_dir / '__init__.py').relative_to(SRC_ROOT.parent)}"
        )


@pytest.mark.parametrize(
    ("module", "expected"),
    [
        ("a2ui.experimental.decision", False),
        ("a2ui.experimental.decision.models", False),
        ("a2ui.experimental", True),
        ("a2ui.experimental.decision_extras", True),
        ("a2ui.experimental.other", True),
        ("a2ui.utils", True),
        ("a2ui", True),
        ("json", False),
    ],
)
def test_only_the_decision_experiment_is_exempt(module: str, expected: bool) -> None:
    assert _is_external_a2ui_module(module, "a2ui.experimental.decision") is expected


def test_private_module_segments_are_rejected_even_with_dunder_all() -> None:
    assert _has_private_segment("a2ui.inference_formats._shared.catalogs") is True
    assert _has_private_segment("a2ui.core.schema") is False


def test_relative_imports_resolve_against_the_importing_package() -> None:
    rel_path = Path("a2ui/experimental/decision/ask.py")

    def resolve(source: str) -> str:
        node = ast.parse(source).body[0]
        assert isinstance(node, ast.ImportFrom)
        return _absolute_module(node, rel_path)

    assert resolve("from a2ui.utils import x") == "a2ui.utils"
    assert resolve("from .models import x") == "a2ui.experimental.decision.models"
    assert resolve("from . import models") == "a2ui.experimental.decision"
    assert resolve("from ..other import x") == "a2ui.experimental.other"
    assert resolve("from .. import other") == "a2ui.experimental"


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
                " access is forbidden; read macro schemas through"
                " a2ui.transformers.macros.MacroExpander.to_catalog"
            )
        elif isinstance(node, ast.Call) and _is_macro_dunder_call(node):
            violations.append(
                f"{rel_path}:{node.lineno}: reflective '__a2ui_macro__' access"
                " is forbidden; read macro schemas through"
                " a2ui.transformers.macros.MacroExpander.to_catalog"
            )

    assert not violations, "Public API boundary violations found:\n" + "\n".join(
        violations
    )

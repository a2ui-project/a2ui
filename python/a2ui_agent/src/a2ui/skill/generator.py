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

"""SkillGenerator for compiling InferenceFormat and Catalog into Skill and SkillSet packages."""

from __future__ import annotations

from collections.abc import Sequence
from typing import Optional

from a2ui.constants import EXAMPLES_HEADING
from a2ui.core import CatalogApi
from a2ui.inference_format import InferenceFormat
from a2ui.prompt import assemble_instructions

from .skill import Skill, SkillSet, _clean_catalog_name, _resolve_catalogs_list

__all__ = [
    "SkillGenerator",
]


class SkillGenerator:
    """Compiles InferenceFormat rules and Catalog instances into Skill and SkillSet packages."""

    def __init__(self, fmt: InferenceFormat):
        self.fmt = fmt

    def generate_skill(
        self,
        name: str = "a2ui",
        description: Optional[str] = None,
        catalogs: Optional[Sequence[CatalogApi]] = None,
    ) -> Skill:
        """Compiles an InferenceFormat into a single unified (monolithic) Skill.

        If catalogs is not specified, defaults to the catalogs configured on the inference format.
        """
        # Without explicit catalogs, the body is the format's prompt snippet.
        content_str = assemble_instructions(self.fmt.prompt_generator, catalogs) + "\n"
        desc = (
            description
            or "Generates interactive user interface components for user requests."
        )

        return Skill(
            name=name,
            description=desc,
            content=content_str,
            filename=f"{name}/SKILL.md",
        )

    def generate_catalog_skill(
        self,
        catalog: Optional[CatalogApi] = None,
        name: Optional[str] = None,
        description: Optional[str] = None,
        include_examples: bool = True,
    ) -> Skill:
        """Compiles a single catalog into a dedicated catalog Skill.

        If catalog is not specified, defaults to the catalog configured on the inference format.
        """
        target_catalog = catalog
        if target_catalog is None:
            format_catalogs = _resolve_catalogs_list(None, self.fmt)
            if format_catalogs:
                target_catalog = format_catalogs[0]
            else:
                raise ValueError(
                    "No catalog provided or configured on the inference format to"
                    " compile catalog skill."
                )
        examples = (
            self.fmt.prompt_generator.generate_examples(catalog=target_catalog)
            if include_examples
            else ""
        )
        return self._catalog_skill(target_catalog, examples, name, description)

    def _catalog_skill(
        self,
        catalog: CatalogApi,
        examples: str,
        name: Optional[str] = None,
        description: Optional[str] = None,
        *,
        cat_body: str | None = None,
    ) -> Skill:
        """Builds a catalog Skill from examples that are already generated."""
        clean_name = _clean_catalog_name(catalog)
        skill_name = name or f"a2ui-{clean_name}"

        if cat_body is None:
            cat_body = (
                self.fmt.prompt_generator.generate_catalog_instructions(catalog=catalog)
                or ""
            )
        if examples:
            cat_body += f"\n\n{EXAMPLES_HEADING}{examples}"

        # The catalog document's own `description` describes the catalog, not
        # when to use the skill, so it is not used here.
        if description is not None:
            desc = description
        elif not catalog.components and catalog.functions:
            desc = (
                f"Helper function signatures for {clean_name}. Use when calling"
                f" {clean_name} functions."
            )
        else:
            desc = (
                f"UI component catalog signatures for {clean_name}. Use when"
                f" building {clean_name} user interface components."
            )

        return Skill(
            name=skill_name,
            description=desc,
            content=cat_body.strip() + "\n",
            filename=f"{skill_name}/SKILL.md",
        )

    def generate_core_skill(
        self,
        name: str = "a2ui-core",
        description: Optional[str] = None,
    ) -> Skill:
        """Compiles core syntax rules for an inference format into a base core skill."""
        prompt_gen = self.fmt.prompt_generator
        base_rules = prompt_gen.generate_base_rules() or ""
        desc = (
            description
            or "Core A2UI protocol instructions and syntax rules for UI generation."
        )

        return Skill(
            name=name,
            description=desc,
            content=base_rules.strip() + "\n",
            filename=f"{name}/SKILL.md",
        )

    def generate_skillset(
        self,
        catalogs: Optional[Sequence[CatalogApi]] = None,
        core_name: str = "a2ui-core",
    ) -> SkillSet:
        """Generates standard modular skills (a2ui-core + 1 skill per catalog) for an inference format.

        If catalogs is not specified, defaults to the catalogs configured on the inference format.
        """
        skill_set = SkillSet()

        # 1. Core Syntax Skill
        skill_set.add(self.generate_core_skill(name=core_name))

        # 2. Per-Catalog Skills
        # A format whose examples aren't kept per catalog returns the same
        # examples for each catalog, so only the first catalog skill gets them.
        resolved_catalogs = _resolve_catalogs_list(catalogs, self.fmt)
        prompt_gen = self.fmt.prompt_generator
        seen_examples: set[str] = set()
        for cat in resolved_catalogs:
            cat_body = prompt_gen.generate_catalog_instructions(catalog=cat) or ""
            if not cat_body.strip():
                continue
            examples = prompt_gen.generate_examples(catalog=cat)
            unique_examples = examples if examples not in seen_examples else ""
            skill_set.add(self._catalog_skill(cat, unique_examples, cat_body=cat_body))
            seen_examples.add(examples)

        return skill_set

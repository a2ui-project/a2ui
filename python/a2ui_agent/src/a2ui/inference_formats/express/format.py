# Copyright 2024 Google LLC
#
# Licensed under the Apache License, Version 2.0 (the "License");
# you may not use this file except in compliance with the License.
# You may obtain a copy of the License at
#
#      https://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing, software
# distributed under the License is distributed on an "AS IS" BASIS,
# WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
# See the License for the specific language governing permissions and
# limitations under the License.

from __future__ import annotations

from collections.abc import Collection
from collections.abc import Sequence

from a2ui.inference_formats._shared import wire_version
from a2ui.core import CatalogApi
from a2ui.core.schema import AgentToRendererMessage
from a2ui.inference_format import InferenceFormat
from a2ui.inference_format import InferenceFormatFactory
from a2ui.inference_formats._shared import catalogs_protocol_version
from a2ui.inference_formats._shared import check_mixed_catalogs

from .parser import ExpressParser
from .prompt_generator import ExpressPromptGenerator
from .response_stream import DEFAULT_EXPRESS_PROGRESSIVE_KEYS


class ExpressFormat(InferenceFormat):
    """Concrete strategy for Express DSL representation."""

    def __init__(
        self,
        catalogs: Sequence[CatalogApi],
        examples: Sequence[Sequence[AgentToRendererMessage]] | None = None,
        allowed_messages: Sequence[str] | None = None,
        surface_id: str = "main",
        version: str | None = None,
        progressive_keys: Collection[str] | None = DEFAULT_EXPRESS_PROGRESSIVE_KEYS,
    ):
        self._catalogs = check_mixed_catalogs(catalogs)
        self._examples = (
            [list(turn) for turn in examples] if examples is not None else None
        )
        self._allowed_messages = (
            list(allowed_messages) if allowed_messages is not None else None
        )
        self.surface_id = surface_id
        self._version = wire_version(version)
        self._progressive_keys: frozenset[str] = (
            frozenset(progressive_keys)
            if progressive_keys is not None
            else DEFAULT_EXPRESS_PROGRESSIVE_KEYS
        )
        self._prompt_generator: ExpressPromptGenerator | None = None

    @property
    def version(self) -> str:
        """The target protocol version: the override, else the catalogs' version."""
        return self._version or catalogs_protocol_version(self._catalogs)

    @property
    def catalogs(self) -> list[CatalogApi]:
        """A copy of the active catalogs, in the order the format received them."""
        return list(self._catalogs)

    @property
    def examples(self) -> list[list[AgentToRendererMessage]] | None:
        """The configured few-shot example turns, if any."""
        return [list(t) for t in self._examples] if self._examples is not None else None

    @property
    def allowed_messages(self) -> list[str] | None:
        """The allowed message types, if restricted."""
        return (
            list(self._allowed_messages) if self._allowed_messages is not None else None
        )

    @property
    def progressive_keys(self) -> frozenset[str]:
        """Property keys whose unclosed string literals are healed progressively."""
        return self._progressive_keys

    @property
    def supports_streaming(self) -> bool:
        """Whether this format's parser supports incremental streaming."""
        return True

    @property
    def prompt_generator(self) -> ExpressPromptGenerator:
        """The prompt generator instance configured for this Express format."""
        if self._prompt_generator is None:
            self._prompt_generator = ExpressPromptGenerator(
                self._catalogs,
                examples=self._examples,
                allowed_messages=self._allowed_messages,
                version=self._version,
            )
        return self._prompt_generator

    def create_parser(self) -> ExpressParser:
        """Creates a new parser instance configured for this Express format."""
        return ExpressParser(
            self._catalogs,
            self.surface_id,
            version=self._version,
            progressive_keys=self._progressive_keys,
        )


class ExpressFormatFactory(InferenceFormatFactory):
    """Factory for creating ExpressFormat instances."""

    def __init__(
        self,
        allowed_messages: Sequence[str] | None = None,
        surface_id: str = "main",
        version: str | None = None,
        progressive_keys: Collection[str] | None = DEFAULT_EXPRESS_PROGRESSIVE_KEYS,
    ):
        self._allowed_messages = (
            list(allowed_messages) if allowed_messages is not None else None
        )
        self._surface_id = surface_id
        self._version = wire_version(version)
        self._progressive_keys: frozenset[str] = (
            frozenset(progressive_keys)
            if progressive_keys is not None
            else DEFAULT_EXPRESS_PROGRESSIVE_KEYS
        )

    @property
    def allowed_messages(self) -> list[str] | None:
        """The allowed message types, if restricted."""
        return (
            list(self._allowed_messages) if self._allowed_messages is not None else None
        )

    @property
    def progressive_keys(self) -> frozenset[str]:
        """Property keys whose unclosed string literals are healed progressively."""
        return self._progressive_keys

    def create_format(
        self,
        catalogs: Sequence[CatalogApi],
        examples: Sequence[Sequence[AgentToRendererMessage]] | None = None,
    ) -> ExpressFormat:
        return ExpressFormat(
            catalogs,
            examples=examples,
            allowed_messages=self._allowed_messages,
            surface_id=self._surface_id,
            version=self._version,
            progressive_keys=self._progressive_keys,
        )

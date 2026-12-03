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

"""Parser utilities to extract and compile A2UI Express DSL from LLM responses."""

from __future__ import annotations

from collections.abc import Collection
from collections.abc import Sequence
from typing import Literal
from typing import Type
from typing import overload

from a2ui.constants import A2UI_INFERENCE_CLOSE_TAG, A2UI_INFERENCE_OPEN_TAG
from a2ui.core import CatalogApi
from a2ui.core.schema import AgentToRendererMessage
from a2ui.inference_formats._shared import check_mixed_catalogs
from a2ui.parser import A2uiCompilationError
from a2ui.parser import A2uiCompilationParseError
from a2ui.parser import A2uiCompilationValidationError
from a2ui.parser import BlockLexer
from a2ui.parser import Parser
from a2ui.parser import RawA2uiPart
from a2ui.parser import RawResponsePart
from a2ui.parser import ResponsePart
from a2ui.parser import StreamPart
from a2ui.parser import TextPart
from a2ui.utils import RendererState

from .compiler import ExpressCompiler
from .decompiler import ExpressDecompiler
from .errors import ExpressParseError
from .errors import ExpressValidationError
from .response_stream import DEFAULT_EXPRESS_PROGRESSIVE_KEYS
from .response_stream import ExpressResponseStream


def _compilation_error_class(
    error: BaseException,
) -> Type[A2uiCompilationError]:
    """Picks the compilation error the compiler's failure belongs under."""
    if isinstance(error, ExpressValidationError):
        return A2uiCompilationValidationError
    if isinstance(error, (SyntaxError, ExpressParseError)) or isinstance(
        error.__cause__, SyntaxError
    ):
        return A2uiCompilationParseError
    return A2uiCompilationError


class ExpressParser(Parser):
    """Concrete parser implementation for A2UI Express DSL responses."""

    def __init__(
        self,
        catalogs: Sequence[CatalogApi],
        surface_id: str = "main",
        version: str | None = None,
        progressive_keys: Collection[str] | None = DEFAULT_EXPRESS_PROGRESSIVE_KEYS,
    ):
        self._catalogs = check_mixed_catalogs(catalogs)
        self.surface_id = surface_id
        self.version = version
        self.progressive_keys: frozenset[str] = (
            frozenset(progressive_keys)
            if progressive_keys is not None
            else DEFAULT_EXPRESS_PROGRESSIVE_KEYS
        )

    @property
    def catalogs(self) -> list[CatalogApi]:
        """A copy of the catalogs the parser holds, in the order it received them."""
        return list(self._catalogs)

    @property
    def supports_streaming(self) -> bool:
        """Whether this parser supports incremental streaming via `open_stream`."""
        return True

    @overload
    def open_stream(
        self,
        *,
        wrapped: bool = True,
        state: RendererState | None = None,
        after_rejected_block: Literal["end"] = "end",
    ) -> ExpressResponseStream[ResponsePart]:
        ...

    @overload
    def open_stream(
        self,
        *,
        wrapped: bool = True,
        state: RendererState | None = None,
        after_rejected_block: Literal["end", "continue"],
    ) -> ExpressResponseStream[StreamPart]:
        ...

    def open_stream(
        self,
        *,
        wrapped: bool = True,
        state: RendererState | None = None,
        after_rejected_block: Literal["end", "continue"] = "end",
    ) -> ExpressResponseStream[StreamPart]:
        """Opens a stream that incrementally compiles Express DSL as chunks arrive."""
        return ExpressResponseStream(
            self,
            wrapped=wrapped,
            state=state,
            progressive_keys=self.progressive_keys,
            after_rejected_block=after_rejected_block,
        )

    def has_format_content(self, content: str, complete: bool = False) -> bool:
        """Checks whether the given content string contains A2UI Express sentinel tags."""
        parts = self.unwrap(content)
        for part in parts:
            if isinstance(part.part, RawA2uiPart):
                if not complete or part.is_final:
                    return True
        return False

    def wrap(self, blocks: Sequence[RawResponsePart]) -> str:
        """Wraps text and raw A2UI blocks into a single LLM-formatted string."""
        parts: list[str] = []
        for block in blocks:
            inner = block.part if isinstance(block, RawResponsePart) else block
            if isinstance(inner, TextPart):
                parts.append(inner.text)
            elif isinstance(inner, RawA2uiPart):
                parts.append(
                    f"{A2UI_INFERENCE_OPEN_TAG}\n{inner.a2ui_raw}\n{A2UI_INFERENCE_CLOSE_TAG}"
                )
        return "\n".join(parts)

    def unwrap(self, content: str) -> list[RawResponsePart]:
        """Unwraps/tokenizes the response content into raw Express DSL parts."""
        lexer = BlockLexer(
            open_tag=A2UI_INFERENCE_OPEN_TAG,
            close_tag=A2UI_INFERENCE_CLOSE_TAG,
            # Strings and comments as Express.g4 reads them: strings are
            # double-quoted only, so an apostrophe never opens one, and a quote
            # or close tag inside a `/* */` comment does not affect the block.
            string_delimiters={'"'},
            single_line_comments={"#", "//", "--"},
            block_comments=[("/*", "*/")],
            raw_string_prefixes={"r", "R"},
        )
        return lexer.tokenize(content)

    def compile(
        self, format_content: str, *, is_final: bool = True
    ) -> list[AgentToRendererMessage]:
        """Compiles raw Express DSL into A2UI messages."""
        compiler = ExpressCompiler(self._catalogs, version=self.version)
        try:
            return compiler.compile(
                format_content, surface_id=self.surface_id, is_final=is_final
            )
        except (SyntaxError, ValueError) as e:
            orig_err = e
            if isinstance(e, ValueError) and isinstance(e.__cause__, SyntaxError):
                orig_err = e.__cause__
            line = getattr(orig_err, "lineno", None)
            column = getattr(orig_err, "offset", None)
            help_msg = (
                getattr(e, "help_message", None)
                or "Please correct the syntax error in your Express DSL."
            )
            details = getattr(e, "details", None)
            raise _compilation_error_class(e)(
                message=str(e),
                raw_content=format_content,
                line=line,
                column=column,
                help_message=help_msg,
                details=details,
            ) from e

    def decompile(self, a2ui_payload: Sequence[AgentToRendererMessage]) -> str:
        """Decompiles structured A2UI payload messages into this format's raw notation."""
        return ExpressDecompiler(self._catalogs, version=self.version).decompile(
            a2ui_payload
        )

    def wrap_decompiled_blocks(self, blocks: list[str]) -> str:
        """Wraps multiple decompiled blocks with the format's enclosing tags/markers."""
        return ExpressDecompiler(
            self._catalogs, version=self.version
        ).wrap_decompiled_blocks(blocks)

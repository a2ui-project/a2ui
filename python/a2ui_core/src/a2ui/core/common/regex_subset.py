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

"""Portable A2UI regex subset parser, static safety guard, and Python translator."""

from __future__ import annotations

from collections.abc import Callable, Sequence
import dataclasses
import functools
import re
from typing import Literal

from ..exceptions import A2uiExpressionError

MAX_REGEX_PATTERN_CODE_POINTS = 256
MAX_REGEX_VALUE_CODE_POINTS = 4096
_MAX_QUANTIFIER_BOUND = 65535
# Maximum allowed repetition count on a zero-width body (e.g. `(?:){N}`).
_MAX_ZERO_WIDTH_REPEAT = 16
# Literal/anchor run length charged as a single unit before scaling with `prefix_backtrack`.
_UNIT_LITERAL_RUN_CHUNK = 16
# Maximum variable span (`max - min`) allowed on a bounded repeat adjacent to an overlapping
# unbounded repeat.
_MAX_ADJACENT_BOUNDED_SPAN = 64
# Maximum cumulative bounded-only backtracking choice factor (catches e.g. `a?` repeated 13+ times).
_MAX_BOUNDED_CHOICES = MAX_REGEX_VALUE_CODE_POINTS
# Bounded-choice multiplier charged when a backtracking unbounded quantifier precedes downstream
# bounded repeats (prevents e.g. `^.*(?:a|aa){12}z$` from taking ~250-350ms on max-length input
# while still allowing `^.*(?:foo|bar|baz){1,5}$` and `^.*foo.*bar$`).
_UNBOUNDED_BOUNDED_CHOICE_FACTOR = 16
# Maximum worst-case backtracking work budget across unanchored start offsets, unbounded
# quantifiers, bounded repeats, and lookaheads (`4 * N^2`, allowing single-quadratic patterns such
# as email/URL validators while rejecting cubic and `N^2 * k` blowups).
_MAX_BACKTRACK_WORK = 4 * MAX_REGEX_VALUE_CODE_POINTS * MAX_REGEX_VALUE_CODE_POINTS

AnchorKind = Literal["start", "end", "wordBoundary", "notWordBoundary"]
RegexRejection = Literal[
    "UNSUPPORTED_SYNTAX",
    "PATTERN_TOO_LONG",
    "NESTED_QUANTIFIER",
    "OVERLAPPING_ALTERNATION",
    "ADJACENT_OVERLAP",
]


@dataclasses.dataclass(frozen=True)
class CodePointRange:
    """Closed inclusive Unicode scalar range `[start, end]`."""

    start: int
    end: int


@dataclasses.dataclass(frozen=True)
class EmptyNode:
    """Empty pattern node."""

    kind: Literal["empty"] = "empty"


@dataclasses.dataclass(frozen=True)
class CharSetNode:
    """Character set node represented by normalized code-point intervals."""

    ranges: tuple[CodePointRange, ...]
    kind: Literal["charSet"] = "charSet"


@dataclasses.dataclass(frozen=True)
class GroupNode:
    """Capturing or non-capturing group node."""

    capturing: bool
    child: RegexNode
    kind: Literal["group"] = "group"


@dataclasses.dataclass(frozen=True)
class LookaheadNode:
    """Positive or negative lookahead assertion node."""

    negated: bool
    child: RegexNode
    kind: Literal["lookahead"] = "lookahead"


@dataclasses.dataclass(frozen=True)
class AnchorNode:
    """Zero-width boundary assertion node."""

    anchor: AnchorKind
    kind: Literal["anchor"] = "anchor"


@dataclasses.dataclass(frozen=True)
class ConcatNode:
    """Sequence concatenation node."""

    items: tuple[RegexNode, ...]
    kind: Literal["concat"] = "concat"


@dataclasses.dataclass(frozen=True)
class AltNode:
    """Disjunction alternation node."""

    branches: tuple[RegexNode, ...]
    kind: Literal["alt"] = "alt"


@dataclasses.dataclass(frozen=True)
class RepeatNode:
    """Quantified repetition node."""

    child: RegexNode
    min: int
    max: int | None
    lazy: bool
    kind: Literal["repeat"] = "repeat"


RegexNode = (
    EmptyNode
    | CharSetNode
    | GroupNode
    | LookaheadNode
    | AnchorNode
    | ConcatNode
    | AltNode
    | RepeatNode
)


@dataclasses.dataclass(frozen=True)
class RegexAnalysisResult:
    """Result of parsing and checking an A2UI regex pattern."""

    ok: bool
    tree: RegexNode | None = None
    reason: RegexRejection | None = None
    detail: str | None = None


class RegexSyntaxError(ValueError):
    """Raised when a pattern fails A2UI regex subset parsing."""

    def __init__(self, message: str, unsupported: bool = False) -> None:
        super().__init__(message)
        self.unsupported = unsupported


_SURROGATE_START = 0xD800
_SURROGATE_END = 0xDFFF
_SURROGATE_RANGE = CodePointRange(_SURROGATE_START, _SURROGATE_END)
_MAX_CODE_POINT = 0x10FFFF

_DIGIT_RANGES: tuple[CodePointRange, ...] = (CodePointRange(0x30, 0x39),)
_WORD_RANGES: tuple[CodePointRange, ...] = (
    CodePointRange(0x30, 0x39),
    CodePointRange(0x41, 0x5A),
    CodePointRange(0x5F, 0x5F),
    CodePointRange(0x61, 0x7A),
)
_SPACE_RANGES: tuple[CodePointRange, ...] = (
    CodePointRange(0x09, 0x0D),
    CodePointRange(0x20, 0x20),
    CodePointRange(0xA0, 0xA0),
    CodePointRange(0x1680, 0x1680),
    CodePointRange(0x2000, 0x200A),
    CodePointRange(0x2028, 0x2029),
    CodePointRange(0x202F, 0x202F),
    CodePointRange(0x205F, 0x205F),
    CodePointRange(0x3000, 0x3000),
    CodePointRange(0xFEFF, 0xFEFF),
)
_LINE_TERMINATOR_RANGES: tuple[CodePointRange, ...] = (
    CodePointRange(0x0A, 0x0A),
    CodePointRange(0x0D, 0x0D),
    CodePointRange(0x2028, 0x2029),
)

_SYNTAX_CHARS: frozenset[int] = frozenset({
    0x5E,  # ^
    0x24,  # $
    0x5C,  # \
    0x2E,  # .
    0x2A,  # *
    0x2B,  # +
    0x3F,  # ?
    0x28,  # (
    0x29,  # )
    0x5B,  # [
    0x5D,  # ]
    0x7B,  # {
    0x7D,  # }
    0x7C,  # |
    0x2F,  # /
})

_CONTROL_ESCAPES: dict[int, int] = {
    0x74: 0x09,  # \t
    0x6E: 0x0A,  # \n
    0x76: 0x0B,  # \v
    0x66: 0x0C,  # \f
    0x72: 0x0D,  # \r
}


def _exclude_surrogates(r: CodePointRange) -> list[CodePointRange]:
    if r.start > r.end:
        return []
    if r.end < _SURROGATE_START or r.start > _SURROGATE_END:
        return [r]
    out: list[CodePointRange] = []
    if r.start < _SURROGATE_START:
        out.append(CodePointRange(r.start, _SURROGATE_START - 1))
    if r.end > _SURROGATE_END:
        out.append(CodePointRange(_SURROGATE_END + 1, r.end))
    return out


def normalize_ranges(
    ranges: Sequence[CodePointRange],
) -> tuple[CodePointRange, ...]:
    """Normalizes, sorts, merges, and strips UTF-16 surrogates from intervals."""
    split: list[CodePointRange] = []
    for r in ranges:
        split.extend(_exclude_surrogates(r))
    if len(split) <= 1:
        return tuple(split)
    split.sort(key=lambda item: (item.start, item.end))
    merged: list[CodePointRange] = [split[0]]
    for curr in split[1:]:
        prev = merged[-1]
        if curr.start <= prev.end + 1:
            merged[-1] = CodePointRange(prev.start, max(prev.end, curr.end))
        else:
            merged.append(curr)
    return tuple(merged)


def complement_ranges(
    ranges: Sequence[CodePointRange],
) -> tuple[CodePointRange, ...]:
    """Computes the complement of `ranges` over all Unicode scalar values."""
    excluded = normalize_ranges([*ranges, _SURROGATE_RANGE])
    result: list[CodePointRange] = []
    cursor = 0
    for r in excluded:
        if r.start > cursor:
            result.extend(_exclude_surrogates(CodePointRange(cursor, r.start - 1)))
        cursor = r.end + 1
    if cursor <= _MAX_CODE_POINT:
        result.extend(_exclude_surrogates(CodePointRange(cursor, _MAX_CODE_POINT)))
    return tuple(result)


_NOT_DIGIT_RANGES = complement_ranges(_DIGIT_RANGES)
_NOT_WORD_RANGES = complement_ranges(_WORD_RANGES)
_NOT_SPACE_RANGES = complement_ranges(_SPACE_RANGES)
_DOT_RANGES = complement_ranges(_LINE_TERMINATOR_RANGES)

_CLASS_ESCAPES: dict[int, tuple[CodePointRange, ...]] = {
    0x64: _DIGIT_RANGES,  # \d
    0x44: _NOT_DIGIT_RANGES,  # \D
    0x77: _WORD_RANGES,  # \w
    0x57: _NOT_WORD_RANGES,  # \W
    0x73: _SPACE_RANGES,  # \s
    0x53: _NOT_SPACE_RANGES,  # \S
}


def ranges_overlap(a: Sequence[CodePointRange], b: Sequence[CodePointRange]) -> bool:
    """Returns True if two normalized `CodePointRange` sequences overlap."""
    i = 0
    j = 0
    while i < len(a) and j < len(b):
        if a[i].end < b[j].start:
            i += 1
        elif b[j].end < a[i].start:
            j += 1
        else:
            return True
    return False


def count_code_points(text: str) -> int:
    """Counts Unicode code points in `text`, merging UTF-16 surrogate pairs."""
    count = 0
    i = 0
    n = len(text)
    while i < n:
        cu = ord(text[i])
        if 0xD800 <= cu <= 0xDBFF and i + 1 < n:
            low = ord(text[i + 1])
            if 0xDC00 <= low <= 0xDFFF:
                i += 1
        count += 1
        i += 1
    return count


def _to_code_points(pattern: str) -> list[int]:
    cps: list[int] = []
    i = 0
    n = len(pattern)
    while i < n:
        cu = ord(pattern[i])
        if 0xD800 <= cu <= 0xDBFF:
            low = ord(pattern[i + 1]) if i + 1 < n else 0
            if low < 0xDC00 or low > 0xDFFF:
                raise RegexSyntaxError(
                    "Lone high surrogate in pattern", unsupported=True
                )
            cps.append(0x10000 + ((cu - 0xD800) << 10) + (low - 0xDC00))
            i += 2
        elif 0xDC00 <= cu <= 0xDFFF:
            raise RegexSyntaxError("Lone low surrogate in pattern", unsupported=True)
        else:
            cps.append(cu)
            i += 1
    return cps


class _Scanner:
    """Code-point scanner over a regex pattern."""

    def __init__(self, cps: Sequence[int]) -> None:
        self._cps = cps
        self._pos = 0
        self.lookahead_depth = 0

    def eof(self) -> bool:
        return self._pos >= len(self._cps)

    def peek(self, offset: int = 0) -> int | None:
        idx = self._pos + offset
        return self._cps[idx] if 0 <= idx < len(self._cps) else None

    def next(self) -> int:
        if self._pos >= len(self._cps):
            raise RegexSyntaxError("Unexpected end of pattern", False)
        cp = self._cps[self._pos]
        self._pos += 1
        return cp

    def eat(self, cp: int) -> bool:
        if self._pos < len(self._cps) and self._cps[self._pos] == cp:
            self._pos += 1
            return True
        return False


def _is_ascii_digit(cp: int | None) -> bool:
    return cp is not None and 0x30 <= cp <= 0x39


def _hex_value(cp: int | None) -> int:
    if cp is None:
        return -1
    if 0x30 <= cp <= 0x39:
        return cp - 0x30
    if 0x41 <= cp <= 0x46:
        return cp - 0x41 + 10
    if 0x61 <= cp <= 0x66:
        return cp - 0x61 + 10
    return -1


def _parse_fixed_hex(s: _Scanner, digits: int) -> int:
    value = 0
    for _ in range(digits):
        hv = _hex_value(s.peek())
        if hv < 0:
            raise RegexSyntaxError("Invalid hexadecimal escape", False)
        s.next()
        value = (value << 4) | hv
    return value


def _reject_if_surrogate(cp: int) -> int:
    if _SURROGATE_START <= cp <= _SURROGATE_END:
        raise RegexSyntaxError("Surrogate code point escape is not supported", True)
    return cp


def _parse_braced_hex(s: _Scanner) -> int:
    value = 0
    count = 0
    while not s.eof() and s.peek() != 0x7D:
        hv = _hex_value(s.peek())
        if hv < 0:
            raise RegexSyntaxError("Invalid braced Unicode escape", False)
        s.next()
        value = value * 16 + hv
        count += 1
        if value > _MAX_CODE_POINT:
            raise RegexSyntaxError("Unicode escape exceeds U+10FFFF", False)
    if count == 0 or not s.eat(0x7D):
        raise RegexSyntaxError("Malformed braced Unicode escape", False)
    return _reject_if_surrogate(value)


def _parse_unicode_escape(s: _Scanner) -> int:
    if not s.eat(0x7B):
        return _reject_if_surrogate(_parse_fixed_hex(s, 4))
    return _parse_braced_hex(s)


@dataclasses.dataclass(frozen=True)
class _EscapeResult:
    kind: Literal["single", "ranges", "anchor"]
    cp: int = 0
    ranges: tuple[CodePointRange, ...] = ()
    anchor: AnchorKind = "start"


def _parse_numeric_or_hex_escape(s: _Scanner, cp: int) -> int | None:
    if cp == 0x30:
        if _is_ascii_digit(s.peek()):
            raise RegexSyntaxError("Octal escape is not supported", True)
        return 0x00
    if 0x31 <= cp <= 0x39:
        raise RegexSyntaxError("Backreference or octal escape is not supported", True)
    if cp == 0x78:
        return _parse_fixed_hex(s, 2)
    if cp == 0x75:
        return _parse_unicode_escape(s)
    return None


def _parse_escape(s: _Scanner, in_class: bool) -> _EscapeResult:
    if s.eof():
        raise RegexSyntaxError("Trailing backslash in pattern", False)
    cp = s.next()
    if cp == 0x62:
        if in_class:
            return _EscapeResult(kind="single", cp=0x08)
        return _EscapeResult(kind="anchor", anchor="wordBoundary")
    if cp == 0x42:
        if in_class:
            raise RegexSyntaxError(
                "\\B is not supported inside a character class", True
            )
        return _EscapeResult(kind="anchor", anchor="notWordBoundary")
    class_ranges = _CLASS_ESCAPES.get(cp)
    if class_ranges is not None:
        return _EscapeResult(kind="ranges", ranges=class_ranges)
    control_cp = _CONTROL_ESCAPES.get(cp)
    if control_cp is not None:
        return _EscapeResult(kind="single", cp=control_cp)
    num_or_hex = _parse_numeric_or_hex_escape(s, cp)
    if num_or_hex is not None:
        return _EscapeResult(kind="single", cp=num_or_hex)
    if cp in _SYNTAX_CHARS or (in_class and cp == 0x2D):
        return _EscapeResult(kind="single", cp=cp)
    raise RegexSyntaxError("Unsupported escape sequence", True)


def _parse_class_atom(
    s: _Scanner,
) -> tuple[int | None, tuple[CodePointRange, ...]]:
    cp = s.peek()
    if cp == 0x5C:
        s.next()
        esc = _parse_escape(s, True)
        if esc.kind == "single":
            return esc.cp, (CodePointRange(esc.cp, esc.cp),)
        return None, esc.ranges
    if cp == 0x5B:
        raise RegexSyntaxError("Nested character class is not supported", True)
    if cp == 0x26 and s.peek(1) == 0x26:
        raise RegexSyntaxError("Character class intersection is not supported", True)
    lit = s.next()
    return lit, (CodePointRange(lit, lit),)


def _parse_class_item(s: _Scanner) -> tuple[CodePointRange, ...]:
    first_single, first_ranges = _parse_class_atom(s)
    if s.peek() != 0x2D or s.peek(1) == 0x5D:
        return first_ranges
    s.next()
    if s.peek() == 0x2D:
        raise RegexSyntaxError("Character class subtraction is not supported", True)
    second_single, _ = _parse_class_atom(s)
    if first_single is None or second_single is None:
        raise RegexSyntaxError("Character class escape cannot form a range", False)
    if first_single > second_single:
        raise RegexSyntaxError("Character class range out of order", False)
    return (CodePointRange(first_single, second_single),)


def _parse_class(s: _Scanner) -> CharSetNode:
    negated = s.eat(0x5E)
    ranges: list[CodePointRange] = []
    while not s.eof() and s.peek() != 0x5D:
        ranges.extend(_parse_class_item(s))
    if not s.eat(0x5D):
        raise RegexSyntaxError("Unclosed character class", False)
    if not ranges:
        raise RegexSyntaxError("Empty character class", False)
    normalized = normalize_ranges(ranges)
    return CharSetNode(ranges=complement_ranges(normalized) if negated else normalized)


def _parse_decimal_int(s: _Scanner) -> int | None:
    if not _is_ascii_digit(s.peek()):
        return None
    value = 0
    while _is_ascii_digit(s.peek()):
        value = value * 10 + (s.next() - 0x30)
    return value


def _parse_braced_bounds(s: _Scanner) -> tuple[int, int | None]:
    min_val = _parse_decimal_int(s)
    if min_val is None:
        raise RegexSyntaxError("Malformed brace quantifier", True)
    if min_val > _MAX_QUANTIFIER_BOUND:
        raise RegexSyntaxError(
            f"Quantifier lower bound {min_val} exceeds {_MAX_QUANTIFIER_BOUND}", False
        )
    if s.eat(0x7D):
        return min_val, min_val
    if not s.eat(0x2C):
        raise RegexSyntaxError("Malformed brace quantifier", True)
    if s.eat(0x7D):
        return min_val, None
    max_val = _parse_decimal_int(s)
    if max_val is None or not s.eat(0x7D):
        raise RegexSyntaxError("Malformed brace quantifier", True)
    if max_val > _MAX_QUANTIFIER_BOUND:
        raise RegexSyntaxError(
            f"Quantifier upper bound {max_val} exceeds {_MAX_QUANTIFIER_BOUND}", False
        )
    if max_val < min_val:
        raise RegexSyntaxError("Quantifier minimum exceeds maximum", False)
    return min_val, max_val


def _is_quantifier_start(cp: int | None) -> bool:
    return cp in (0x2A, 0x2B, 0x3F, 0x7B)


def _parse_quantifier(s: _Scanner, child: RegexNode) -> RepeatNode:
    q = s.next()
    if q == 0x2A:
        min_val, max_val = 0, None
    elif q == 0x2B:
        min_val, max_val = 1, None
    elif q == 0x3F:
        min_val, max_val = 0, 1
    else:
        min_val, max_val = _parse_braced_bounds(s)
    lazy = s.eat(0x3F)
    if _is_quantifier_start(s.peek()):
        raise RegexSyntaxError(
            "Possessive or chained quantifiers are not supported", True
        )
    return RepeatNode(child=child, min=min_val, max=max_val, lazy=lazy)


def _parse_group(s: _Scanner) -> RegexNode:
    if not s.eat(0x3F):
        body = _parse_disjunction(s)
        if not s.eat(0x29):
            raise RegexSyntaxError("Unclosed group", False)
        return GroupNode(capturing=True, child=body)
    modifier = s.peek()
    if modifier not in (0x3A, 0x3D, 0x21):
        raise RegexSyntaxError("Unsupported group extension", True)
    if modifier == 0x3A:
        s.next()
        body = _parse_disjunction(s)
        if not s.eat(0x29):
            raise RegexSyntaxError("Unclosed group", False)
        return GroupNode(capturing=False, child=body)
    if s.lookahead_depth > 0:
        raise RegexSyntaxError("Nested lookahead is not supported", True)
    s.next()
    s.lookahead_depth += 1
    try:
        body = _parse_disjunction(s)
    finally:
        s.lookahead_depth -= 1
    if not s.eat(0x29):
        raise RegexSyntaxError("Unclosed group", False)
    return LookaheadNode(negated=(modifier == 0x21), child=body)


def _parse_escaped_atom(s: _Scanner) -> RegexNode:
    esc = _parse_escape(s, False)
    if esc.kind == "anchor":
        return AnchorNode(anchor=esc.anchor)
    if esc.kind == "ranges":
        return CharSetNode(ranges=esc.ranges)
    return CharSetNode(ranges=(CodePointRange(esc.cp, esc.cp),))


def _parse_atom(s: _Scanner) -> RegexNode:
    cp = s.next()
    if cp == 0x5E:
        return AnchorNode(anchor="start")
    if cp == 0x24:
        return AnchorNode(anchor="end")
    if cp == 0x2E:
        return CharSetNode(ranges=_DOT_RANGES)
    if cp == 0x5B:
        return _parse_class(s)
    if cp == 0x28:
        return _parse_group(s)
    if cp == 0x5C:
        return _parse_escaped_atom(s)
    if cp in (0x7B, 0x7D, 0x5D):
        raise RegexSyntaxError("Unescaped brace or bracket is not supported", True)
    if cp in (0x2A, 0x2B, 0x3F):
        raise RegexSyntaxError("Nothing to repeat", False)
    return CharSetNode(ranges=(CodePointRange(cp, cp),))


def _parse_term(s: _Scanner) -> RegexNode:
    atom = _parse_atom(s)
    if not _is_quantifier_start(s.peek()):
        return atom
    if isinstance(atom, (AnchorNode, LookaheadNode)):
        raise RegexSyntaxError("Quantifier on an assertion is not supported", True)
    return _parse_quantifier(s, atom)


def _parse_alternative(s: _Scanner) -> RegexNode:
    items: list[RegexNode] = []
    while not s.eof() and s.peek() not in (0x7C, 0x29):
        items.append(_parse_term(s))
    if not items:
        return EmptyNode()
    if len(items) == 1:
        return items[0]
    return ConcatNode(items=tuple(items))


def _parse_disjunction(s: _Scanner) -> RegexNode:
    branches: list[RegexNode] = [_parse_alternative(s)]
    while s.eat(0x7C):
        branches.append(_parse_alternative(s))
    if len(branches) == 1:
        return branches[0]
    return AltNode(branches=tuple(branches))


def parse_regex_subset(pattern: str) -> RegexNode:
    """Parses an A2UI regex pattern into a `RegexNode` AST or raises `RegexSyntaxError`."""
    s = _Scanner(_to_code_points(pattern))
    tree = _parse_disjunction(s)
    if not s.eof():
        raise RegexSyntaxError("Unmatched closing parenthesis", False)
    return tree


def unwrap(node: RegexNode) -> RegexNode:
    """Strips outer `GroupNode` wrappers from `node`."""
    curr = node
    while isinstance(curr, GroupNode):
        curr = curr.child
    return curr


def _children_of(node: RegexNode) -> tuple[RegexNode, ...]:
    if isinstance(node, (GroupNode, LookaheadNode, RepeatNode)):
        return (node.child,)
    if isinstance(node, ConcatNode):
        return node.items
    if isinstance(node, AltNode):
        return node.branches
    return ()


def nullable(node: RegexNode) -> bool:
    """Returns True if `node` can match the empty string (`""`)."""
    if isinstance(node, (EmptyNode, AnchorNode, LookaheadNode)):
        return True
    if isinstance(node, CharSetNode):
        return False
    if isinstance(node, RepeatNode) and node.min == 0:
        return True
    if isinstance(node, AltNode):
        return any(nullable(branch) for branch in node.branches)
    return all(nullable(child) for child in _children_of(node))


def _first_concat(items: Sequence[RegexNode]) -> tuple[CodePointRange, ...]:
    acc: list[CodePointRange] = []
    for item in items:
        acc.extend(first(item))
        if not nullable(item):
            break
    return normalize_ranges(acc)


def first(node: RegexNode) -> tuple[CodePointRange, ...]:
    """Returns the normalized set of code points that can start a non-empty match of `node`."""
    if isinstance(node, CharSetNode):
        return node.ranges
    if isinstance(node, GroupNode):
        return first(node.child)
    if isinstance(node, RepeatNode):
        return () if node.max == 0 else first(node.child)
    if isinstance(node, AltNode):
        return normalize_ranges([r for b in node.branches for r in first(b)])
    if isinstance(node, ConcatNode):
        return _first_concat(node.items)
    return ()


def _consumed_children(node: RegexNode) -> tuple[RegexNode, ...]:
    if isinstance(node, GroupNode):
        return (node.child,)
    if isinstance(node, RepeatNode):
        return () if node.max == 0 else (node.child,)
    if isinstance(node, ConcatNode):
        return node.items
    if isinstance(node, AltNode):
        return node.branches
    return ()


def chars(node: RegexNode) -> tuple[CodePointRange, ...]:
    """Returns the normalized union of all character sets consumed in `node` outside lookaheads."""
    if isinstance(node, CharSetNode):
        return node.ranges
    children = _consumed_children(node)
    if not children:
        return ()
    return normalize_ranges([r for child in children for r in chars(child)])


def has_unbounded(node: RegexNode) -> bool:
    """Returns True if `node` or any descendant contains a quantifier with `max is None`."""
    if isinstance(node, RepeatNode) and node.max is None:
        return True
    return any(has_unbounded(child) for child in _children_of(node))


def _sat_add(a: int, b: int, limit: int) -> int:
    total = a + b
    return limit + 1 if total > limit else total


def _sat_mul(a: int, b: int, limit: int) -> int:
    if a == 0 or b == 0:
        return 0
    if a > limit or b > limit:
        return limit + 1
    prod = a * b
    return limit + 1 if prod > limit else prod


def _sat_pow(base: int, exp: int, limit: int) -> int:
    if base <= 1 or exp <= 0:
        return 1
    result = 1
    factor = base
    power = exp
    while power > 0:
        if power & 1:
            result = _sat_mul(result, factor, limit)
            if result > limit:
                return result
        power >>= 1
        if power > 0:
            factor = _sat_mul(factor, factor, limit)
    return result


def _has_nested_lookahead(node: RegexNode, inside_lookahead: bool) -> bool:
    if isinstance(node, LookaheadNode):
        if inside_lookahead:
            return True
        return _has_nested_lookahead(node.child, True)
    return any(
        _has_nested_lookahead(child, inside_lookahead) for child in _children_of(node)
    )


def _concat_has_start_anchor(items: Sequence[RegexNode]) -> bool:
    for item in items:
        if not isinstance(item, EmptyNode):
            return _has_start_anchor(item)
    return False


def _has_start_anchor(node: RegexNode) -> bool:
    """Returns True if every match path of `node` starts with `^` before matching characters."""
    if isinstance(node, AnchorNode):
        return node.anchor == "start"
    if isinstance(node, GroupNode):
        return _has_start_anchor(node.child)
    if isinstance(node, RepeatNode):
        return node.min > 0 and _has_start_anchor(node.child)
    if isinstance(node, AltNode):
        return all(_has_start_anchor(b) for b in node.branches)
    if isinstance(node, ConcatNode):
        return _concat_has_start_anchor(node.items)
    return False


def _is_unsafe_repeat(node: RepeatNode, cache: "_AnalysisCache") -> bool:
    if node.max is not None and node.max <= 1:
        return False
    if has_unbounded(node.child):
        return True
    inner = unwrap(node.child)
    if not cache.is_nullable(inner):
        return False
    if cache.first_set(inner):
        return True
    return node.max is None or node.max > _MAX_ZERO_WIDTH_REPEAT


def _has_nested_quantifier(node: RegexNode, cache: "_AnalysisCache") -> bool:
    if isinstance(node, RepeatNode) and _is_unsafe_repeat(node, cache):
        return True
    return any(_has_nested_quantifier(child, cache) for child in _children_of(node))


def _branches_overlap(branches: Sequence[RegexNode], cache: "_AnalysisCache") -> bool:
    first_sets = [cache.first_set(unwrap(b)) for b in branches]
    for i, left in enumerate(first_sets):
        for right in first_sets[i + 1 :]:
            if ranges_overlap(left, right):
                return True
    return False


def _alt_exceeds_branch_budget(
    branch_count: int, repeat_multiplier: int | None
) -> bool:
    if repeat_multiplier is None:
        return True
    return (
        repeat_multiplier > 1
        and _sat_pow(branch_count, repeat_multiplier, _MAX_BOUNDED_CHOICES)
        > _MAX_BOUNDED_CHOICES
    )


def _has_overlapping_alternation(
    node: RegexNode,
    repeat_multiplier: int | None,
    cache: "_AnalysisCache",
) -> bool:
    if isinstance(node, RepeatNode):
        if node.max == 0:
            return False
        next_mult = (
            None
            if (node.max is None or repeat_multiplier is None)
            else _sat_mul(repeat_multiplier, node.max, _MAX_BOUNDED_CHOICES)
        )
        return _has_overlapping_alternation(node.child, next_mult, cache)
    if isinstance(node, AltNode):
        if _branches_overlap(node.branches, cache) and _alt_exceeds_branch_budget(
            len(node.branches), repeat_multiplier
        ):
            return True
    return any(
        _has_overlapping_alternation(child, repeat_multiplier, cache)
        for child in _children_of(node)
    )


def _contains_overlapping_alt(node: RegexNode, cache: "_AnalysisCache") -> bool:
    if isinstance(node, AltNode) and _branches_overlap(node.branches, cache):
        return True
    return any(_contains_overlapping_alt(child, cache) for child in _children_of(node))


_SingleQuantifierRejection = Literal["OVERLAPPING_ALTERNATION", "NESTED_QUANTIFIER"]


@dataclasses.dataclass(frozen=True)
class _WorkEstimate:
    # Worst-case steps spent evaluating `node` once from a given starting position.
    work: int
    # Distinct ending positions / backtracking retries `node` can feed into what follows it.
    backtrack: int
    # Bounded-only backtracking choice factor, saturated at `_MAX_BOUNDED_CHOICES + 1`.
    bounded_choices: int
    # True if a repeating quantifier (`max is None` or `max > 1`) amplifies backtracking choices
    # inside its body beyond the safe budget (e.g. `(a{1,2})+` or `(a{1,2}){30}`).
    ambiguous_repeat: bool
    # Rejection reason when a single repeating quantifier's own choice/span budget overflows
    # (e.g. `^(?:a|ab){11,12}a$`), preserving accurate single-quantifier rejection tokens.
    single_quantifier_overflow: _SingleQuantifierRejection | None
    # Exact step count for deterministic unit subexpressions (literals, anchors, empties, and
    # deterministic groups/concats/disjoint alternations of them), or `None` otherwise.
    unit_steps: int | None


_UNIT_ESTIMATE = _WorkEstimate(
    work=1,
    backtrack=1,
    bounded_choices=1,
    ambiguous_repeat=False,
    single_quantifier_overflow=None,
    unit_steps=1,
)

# Word-boundary assertions expand to scoped-flag or lookaround checks in Python `re`,
# which are much slower than literal runs after a backtracking prefix.
_WORD_BOUNDARY_ESTIMATE = _WorkEstimate(
    work=1,
    backtrack=1,
    bounded_choices=1,
    ambiguous_repeat=False,
    single_quantifier_overflow=None,
    unit_steps=None,
)

_ZERO_REPEAT_ESTIMATE = _WorkEstimate(
    work=1,
    backtrack=1,
    bounded_choices=1,
    ambiguous_repeat=False,
    single_quantifier_overflow=None,
    unit_steps=0,
)

_EdgeDirection = Literal["leading", "trailing"]
_RepeatExtractor = Callable[
    [int, int | None, RegexNode, "_AnalysisCache"],
    tuple[CodePointRange, ...] | None,
]


class _AnalysisCache:
    """Per-invocation memoization keyed by AST node identity (`id(node)`)."""

    def __init__(self) -> None:
        self._nullable: dict[int, bool] = {}
        self._first: dict[int, tuple[CodePointRange, ...]] = {}
        self._last: dict[int, tuple[CodePointRange, ...]] = {}
        self._chars: dict[int, tuple[CodePointRange, ...]] = {}
        self._leading_lookahead: dict[int, bool] = {}
        self._edge_chars: dict[
            tuple[int, _EdgeDirection, _RepeatExtractor],
            tuple[CodePointRange, ...],
        ] = {}

    def is_nullable(self, node: RegexNode) -> bool:
        key = id(node)
        cached = self._nullable.get(key)
        if cached is not None:
            return cached
        res = self._compute_nullable(node)
        self._nullable[key] = res
        return res

    def _compute_nullable(self, node: RegexNode) -> bool:
        if isinstance(node, (EmptyNode, AnchorNode, LookaheadNode)):
            return True
        if isinstance(node, CharSetNode):
            return False
        if isinstance(node, RepeatNode) and node.min == 0:
            return True
        if isinstance(node, AltNode):
            return any(self.is_nullable(b) for b in node.branches)
        return all(self.is_nullable(child) for child in _children_of(node))

    def first_set(self, node: RegexNode) -> tuple[CodePointRange, ...]:
        key = id(node)
        cached = self._first.get(key)
        if cached is not None:
            return cached
        res = self._compute_first(node)
        self._first[key] = res
        return res

    def _compute_first(self, node: RegexNode) -> tuple[CodePointRange, ...]:
        if isinstance(node, CharSetNode):
            return node.ranges
        if isinstance(node, GroupNode):
            return self.first_set(node.child)
        if isinstance(node, RepeatNode):
            return () if node.max == 0 else self.first_set(node.child)
        if isinstance(node, AltNode):
            return normalize_ranges(
                [r for b in node.branches for r in self.first_set(b)]
            )
        if isinstance(node, ConcatNode):
            return self._compute_first_concat(node.items)
        return ()

    def _compute_first_concat(
        self, items: Sequence[RegexNode]
    ) -> tuple[CodePointRange, ...]:
        acc: list[CodePointRange] = []
        for item in items:
            acc.extend(self.first_set(item))
            if not self.is_nullable(item):
                break
        return normalize_ranges(acc)

    def last_set(self, node: RegexNode) -> tuple[CodePointRange, ...]:
        key = id(node)
        cached = self._last.get(key)
        if cached is not None:
            return cached
        res = self._compute_last(node)
        self._last[key] = res
        return res

    def _compute_last(self, node: RegexNode) -> tuple[CodePointRange, ...]:
        if isinstance(node, CharSetNode):
            return node.ranges
        if isinstance(node, GroupNode):
            return self.last_set(node.child)
        if isinstance(node, RepeatNode):
            return () if node.max == 0 else self.last_set(node.child)
        if isinstance(node, AltNode):
            return normalize_ranges(
                [r for b in node.branches for r in self.last_set(b)]
            )
        if isinstance(node, ConcatNode):
            return self._compute_last_concat(node.items)
        return ()

    def _compute_last_concat(
        self, items: Sequence[RegexNode]
    ) -> tuple[CodePointRange, ...]:
        acc: list[CodePointRange] = []
        for item in reversed(items):
            acc.extend(self.last_set(item))
            if not self.is_nullable(item):
                break
        return normalize_ranges(acc)

    def chars_set(self, node: RegexNode) -> tuple[CodePointRange, ...]:
        key = id(node)
        cached = self._chars.get(key)
        if cached is not None:
            return cached
        if isinstance(node, CharSetNode):
            res = node.ranges
        else:
            children = _consumed_children(node)
            res = (
                normalize_ranges([r for c in children for r in self.chars_set(c)])
                if children
                else ()
            )
        self._chars[key] = res
        return res

    def has_leading_lookahead(self, node: RegexNode) -> bool:
        key = id(node)
        cached = self._leading_lookahead.get(key)
        if cached is not None:
            return cached
        res = self._compute_leading_lookahead(node)
        self._leading_lookahead[key] = res
        return res

    def _compute_leading_lookahead(self, node: RegexNode) -> bool:
        if isinstance(node, LookaheadNode):
            return True
        if isinstance(node, GroupNode):
            return self.has_leading_lookahead(node.child)
        if isinstance(node, RepeatNode):
            return node.max != 0 and self.has_leading_lookahead(node.child)
        if isinstance(node, AltNode):
            return any(self.has_leading_lookahead(b) for b in node.branches)
        if isinstance(node, ConcatNode):
            return self._compute_concat_leading_lookahead(node.items)
        return False

    def _compute_concat_leading_lookahead(self, items: Sequence[RegexNode]) -> bool:
        for item in items:
            if self.has_leading_lookahead(item):
                return True
            if not self.is_nullable(item):
                break
        return False

    def edge_quantified_chars(
        self,
        node: RegexNode,
        direction: _EdgeDirection,
        extract_repeat: _RepeatExtractor,
    ) -> tuple[CodePointRange, ...]:
        key = (id(node), direction, extract_repeat)
        cached = self._edge_chars.get(key)
        if cached is not None:
            return cached
        res = self._compute_edge_quantified_chars(node, direction, extract_repeat)
        self._edge_chars[key] = res
        return res

    def _compute_edge_quantified_chars(
        self,
        node: RegexNode,
        direction: _EdgeDirection,
        extract_repeat: _RepeatExtractor,
    ) -> tuple[CodePointRange, ...]:
        if isinstance(node, GroupNode):
            return self.edge_quantified_chars(node.child, direction, extract_repeat)
        if isinstance(node, RepeatNode):
            if node.max == 0:
                return ()
            extracted = extract_repeat(node.min, node.max, node.child, self)
            if extracted is not None:
                return extracted
            return self.edge_quantified_chars(node.child, direction, extract_repeat)
        if isinstance(node, AltNode):
            return normalize_ranges([
                r
                for branch in node.branches
                for r in self.edge_quantified_chars(branch, direction, extract_repeat)
            ])
        if isinstance(node, ConcatNode):
            return self._compute_concat_edge_chars(
                node.items, direction, extract_repeat
            )
        return ()

    def _compute_concat_edge_chars(
        self,
        items: Sequence[RegexNode],
        direction: _EdgeDirection,
        extract_repeat: _RepeatExtractor,
    ) -> tuple[CodePointRange, ...]:
        ordered = items if direction == "leading" else tuple(reversed(items))
        acc: list[CodePointRange] = []
        for item in ordered:
            acc.extend(self.edge_quantified_chars(item, direction, extract_repeat))
            if not self.is_nullable(item):
                break
        return normalize_ranges(acc)


def _first_overflow(
    estimates: Sequence[_WorkEstimate],
) -> _SingleQuantifierRejection | None:
    for est in estimates:
        if est.single_quantifier_overflow is not None:
            return est.single_quantifier_overflow
    return None


def _analyze_alt_ambiguous(
    estimates: Sequence[_WorkEstimate],
    ambiguous_repeat: bool,
    single_overflow: _SingleQuantifierRejection | None,
) -> _WorkEstimate:
    work = 0
    backtrack = 0
    bounded_choices = 0
    for est in estimates:
        work = _sat_add(work, est.work, _MAX_BACKTRACK_WORK)
        backtrack = _sat_add(backtrack, est.backtrack, _MAX_BACKTRACK_WORK)
        bounded_choices = _sat_add(
            bounded_choices, est.bounded_choices, _MAX_BOUNDED_CHOICES
        )
    return _WorkEstimate(
        work=work,
        backtrack=backtrack,
        bounded_choices=bounded_choices,
        ambiguous_repeat=ambiguous_repeat,
        single_quantifier_overflow=single_overflow,
        unit_steps=None,
    )


def _analyze_alt_disjoint(
    estimates: Sequence[_WorkEstimate],
    ambiguous_repeat: bool,
    single_overflow: _SingleQuantifierRejection | None,
) -> _WorkEstimate:
    work = max((est.work for est in estimates), default=1)
    backtrack = max((est.backtrack for est in estimates), default=1)
    bounded_choices = max((est.bounded_choices for est in estimates), default=1)
    total_unit_steps = sum(
        est.unit_steps for est in estimates if est.unit_steps is not None
    )
    all_unit = all(est.unit_steps is not None for est in estimates)
    unit_work = _unit_run_work(total_unit_steps, 1)
    return _WorkEstimate(
        work=max(1, work, unit_work),
        backtrack=max(1, backtrack),
        bounded_choices=max(1, bounded_choices),
        ambiguous_repeat=ambiguous_repeat,
        single_quantifier_overflow=single_overflow,
        unit_steps=total_unit_steps if all_unit else None,
    )


def _analyze_alt_work(
    node: AltNode,
    follow: Sequence[CodePointRange],
    follow_has_lookahead: bool,
    cache: _AnalysisCache,
) -> _WorkEstimate:
    estimates = [
        _analyze_work(b, follow, follow_has_lookahead, cache) for b in node.branches
    ]
    nullable_count = sum(1 for b in node.branches if cache.is_nullable(b))
    ambiguous_repeat = any(e.ambiguous_repeat for e in estimates)
    single_overflow = _first_overflow(estimates)
    ambiguous = (
        _branches_overlap(node.branches, cache)
        or nullable_count > 1
        or (
            nullable_count > 0
            and (ranges_overlap(cache.first_set(node), follow) or follow_has_lookahead)
        )
    )
    if ambiguous:
        return _analyze_alt_ambiguous(estimates, ambiguous_repeat, single_overflow)
    return _analyze_alt_disjoint(estimates, ambiguous_repeat, single_overflow)


def _compute_concat_follows(
    items: Sequence[RegexNode],
    follow: Sequence[CodePointRange],
    follow_has_lookahead: bool,
    cache: _AnalysisCache,
) -> tuple[list[tuple[CodePointRange, ...]], list[bool]]:
    length = len(items)
    item_follows: list[tuple[CodePointRange, ...]] = [()] * length
    item_lookaheads: list[bool] = [False] * length
    suffix_first: tuple[CodePointRange, ...] = ()
    suffix_nullable = True
    suffix_has_lookahead = False
    for i in range(length - 1, -1, -1):
        item = items[i]
        item_follows[i] = (
            normalize_ranges([*suffix_first, *follow])
            if suffix_nullable
            else suffix_first
        )
        item_lookaheads[i] = suffix_has_lookahead or (
            suffix_nullable and follow_has_lookahead
        )
        item_look = cache.has_leading_lookahead(item)
        if cache.is_nullable(item):
            suffix_first = normalize_ranges([*cache.first_set(item), *suffix_first])
            suffix_has_lookahead = item_look or suffix_has_lookahead
        else:
            suffix_first = cache.first_set(item)
            suffix_nullable = False
            suffix_has_lookahead = item_look
    return item_follows, item_lookaheads


def _unit_run_work(unit_run_len: int, prefix_backtrack: int) -> int:
    if unit_run_len == 0:
        return 0
    chunks = unit_run_len // _UNIT_LITERAL_RUN_CHUNK
    return _sat_mul(prefix_backtrack, chunks, _MAX_BACKTRACK_WORK) if chunks > 0 else 1


def _analyze_concat_work(
    node: ConcatNode,
    follow: Sequence[CodePointRange],
    follow_has_lookahead: bool,
    cache: _AnalysisCache,
) -> _WorkEstimate:
    item_follows, item_lookaheads = _compute_concat_follows(
        node.items, follow, follow_has_lookahead, cache
    )
    total_work = 0
    prefix_backtrack = 1
    bounded_choices = 1
    ambiguous_repeat = False
    single_overflow: _SingleQuantifierRejection | None = None
    unit_run_len = 0
    all_unit = True
    total_unit_steps = 0
    for item, item_follow, item_lookahead in zip(
        node.items, item_follows, item_lookaheads
    ):
        est = _analyze_work(item, item_follow, item_lookahead, cache)
        if est.unit_steps is not None:
            unit_run_len += est.unit_steps
            total_unit_steps += est.unit_steps
            continue
        all_unit = False
        total_work = _sat_add(
            total_work,
            _unit_run_work(unit_run_len, prefix_backtrack),
            _MAX_BACKTRACK_WORK,
        )
        unit_run_len = 0
        total_work = _sat_add(
            total_work,
            _sat_mul(prefix_backtrack, est.work, _MAX_BACKTRACK_WORK),
            _MAX_BACKTRACK_WORK,
        )
        prefix_backtrack = _sat_mul(
            prefix_backtrack, est.backtrack, _MAX_BACKTRACK_WORK
        )
        bounded_choices = _sat_mul(
            bounded_choices, est.bounded_choices, _MAX_BOUNDED_CHOICES
        )
        ambiguous_repeat = ambiguous_repeat or est.ambiguous_repeat
        if single_overflow is None:
            single_overflow = est.single_quantifier_overflow
    total_work = _sat_add(
        total_work,
        _unit_run_work(unit_run_len, prefix_backtrack),
        _MAX_BACKTRACK_WORK,
    )
    return _WorkEstimate(
        work=max(1, total_work),
        backtrack=prefix_backtrack,
        bounded_choices=bounded_choices,
        ambiguous_repeat=ambiguous_repeat,
        single_quantifier_overflow=single_overflow,
        unit_steps=total_unit_steps if all_unit else None,
    )


def _analyze_unbounded_repeat_work(
    child_est: _WorkEstimate, can_backtrack_to_suffix: bool
) -> _WorkEstimate:
    n = MAX_REGEX_VALUE_CODE_POINTS
    if child_est.backtrack > 1 or child_est.bounded_choices > 1:
        return _WorkEstimate(
            work=_MAX_BACKTRACK_WORK + 1,
            backtrack=_MAX_BACKTRACK_WORK + 1,
            bounded_choices=_MAX_BOUNDED_CHOICES + 1,
            ambiguous_repeat=True,
            single_quantifier_overflow=child_est.single_quantifier_overflow,
            unit_steps=None,
        )
    return _WorkEstimate(
        work=_sat_mul(n, child_est.work, _MAX_BACKTRACK_WORK),
        backtrack=n if can_backtrack_to_suffix else 1,
        bounded_choices=(
            _UNBOUNDED_BOUNDED_CHOICE_FACTOR if can_backtrack_to_suffix else 1
        ),
        ambiguous_repeat=child_est.ambiguous_repeat,
        single_quantifier_overflow=child_est.single_quantifier_overflow,
        unit_steps=None,
    )


def _analyze_bounded_repeat_work(
    node: RepeatNode,
    max_count: int,
    child_est: _WorkEstimate,
    can_backtrack_to_suffix: bool,
    cache: _AnalysisCache,
) -> _WorkEstimate:
    n = MAX_REGEX_VALUE_CODE_POINTS
    repeats_multiple = max_count > 1
    body_backtrack = _sat_pow(child_est.backtrack, max_count, _MAX_BACKTRACK_WORK)
    body_bounded = _sat_pow(child_est.bounded_choices, max_count, _MAX_BOUNDED_CHOICES)
    body_work = (
        _sat_mul(body_backtrack, child_est.work, _MAX_BACKTRACK_WORK)
        if child_est.backtrack > 1
        else _sat_mul(min(max_count, n), child_est.work, _MAX_BACKTRACK_WORK)
    )
    span = min(max_count - node.min + 1, n) if node.min < max_count else 1
    quant_backtrack = span if can_backtrack_to_suffix else 1
    backtrack = _sat_mul(body_backtrack, quant_backtrack, _MAX_BACKTRACK_WORK)
    bounded_choices = _sat_mul(body_bounded, quant_backtrack, _MAX_BOUNDED_CHOICES)
    self_work = max(body_work, backtrack)
    self_ambiguous = repeats_multiple and (
        body_bounded > _MAX_BOUNDED_CHOICES or body_backtrack > _MAX_BACKTRACK_WORK
    )
    single_overflow = child_est.single_quantifier_overflow
    if (
        single_overflow is None
        and repeats_multiple
        and child_est.bounded_choices <= _MAX_BOUNDED_CHOICES
        and child_est.work <= _MAX_BACKTRACK_WORK
        and (bounded_choices > _MAX_BOUNDED_CHOICES or self_work > _MAX_BACKTRACK_WORK)
    ):
        single_overflow = (
            "OVERLAPPING_ALTERNATION"
            if _contains_overlapping_alt(node.child, cache)
            else "NESTED_QUANTIFIER"
        )
    return _WorkEstimate(
        work=self_work,
        backtrack=backtrack,
        bounded_choices=bounded_choices,
        ambiguous_repeat=child_est.ambiguous_repeat or self_ambiguous,
        single_quantifier_overflow=single_overflow,
        unit_steps=(
            child_est.unit_steps if (node.min == 1 and max_count == 1) else None
        ),
    )


def _analyze_repeat_work(
    node: RepeatNode,
    follow: Sequence[CodePointRange],
    follow_has_lookahead: bool,
    cache: _AnalysisCache,
) -> _WorkEstimate:
    if node.max == 0:
        return _ZERO_REPEAT_ESTIMATE
    repeats_multiple = node.max is None or node.max > 1
    child_follow = (
        normalize_ranges([*cache.first_set(node.child), *follow])
        if repeats_multiple
        else tuple(follow)
    )
    child_follow_has_lookahead = (
        repeats_multiple and cache.has_leading_lookahead(node.child)
    ) or follow_has_lookahead
    child_est = _analyze_work(
        node.child, child_follow, child_follow_has_lookahead, cache
    )
    can_backtrack_to_suffix = (
        ranges_overlap(cache.chars_set(node.child), follow) or follow_has_lookahead
    )
    if node.max is None:
        return _analyze_unbounded_repeat_work(child_est, can_backtrack_to_suffix)
    return _analyze_bounded_repeat_work(
        node, node.max, child_est, can_backtrack_to_suffix, cache
    )


def _analyze_work(
    node: RegexNode,
    follow: Sequence[CodePointRange],
    follow_has_lookahead: bool,
    cache: _AnalysisCache,
) -> _WorkEstimate:
    if isinstance(node, AnchorNode) and node.anchor in (
        "wordBoundary",
        "notWordBoundary",
    ):
        return _WORD_BOUNDARY_ESTIMATE
    if isinstance(node, (EmptyNode, AnchorNode, CharSetNode)):
        return _UNIT_ESTIMATE
    if isinstance(node, GroupNode):
        return _analyze_work(node.child, follow, follow_has_lookahead, cache)
    if isinstance(node, LookaheadNode):
        inner = _analyze_work(node.child, (), False, cache)
        return _WorkEstimate(
            work=inner.work,
            backtrack=1,
            bounded_choices=(
                _MAX_BOUNDED_CHOICES + 1
                if inner.bounded_choices > _MAX_BOUNDED_CHOICES
                else 1
            ),
            ambiguous_repeat=inner.ambiguous_repeat,
            single_quantifier_overflow=inner.single_quantifier_overflow,
            unit_steps=None,
        )
    if isinstance(node, AltNode):
        return _analyze_alt_work(node, follow, follow_has_lookahead, cache)
    if isinstance(node, ConcatNode):
        return _analyze_concat_work(node, follow, follow_has_lookahead, cache)
    return _analyze_repeat_work(node, follow, follow_has_lookahead, cache)


def _extract_unbounded_chars(
    _min_count: int,
    max_count: int | None,
    child: RegexNode,
    cache: _AnalysisCache,
) -> tuple[CodePointRange, ...] | None:
    return cache.chars_set(child) if max_count is None else None


def _extract_leading_large_bounded_chars(
    min_count: int,
    max_count: int | None,
    child: RegexNode,
    cache: _AnalysisCache,
) -> tuple[CodePointRange, ...] | None:
    if max_count is None:
        return ()
    return (
        cache.first_set(child)
        if max_count - min_count > _MAX_ADJACENT_BOUNDED_SPAN
        else None
    )


def _extract_trailing_large_bounded_chars(
    min_count: int,
    max_count: int | None,
    child: RegexNode,
    cache: _AnalysisCache,
) -> tuple[CodePointRange, ...] | None:
    if max_count is None:
        return ()
    return (
        cache.last_set(child)
        if max_count - min_count > _MAX_ADJACENT_BOUNDED_SPAN
        else None
    )


def _item_overlaps_trailing(
    x_trail_unbounded: tuple[CodePointRange, ...],
    x_trail_large_bounded: tuple[CodePointRange, ...],
    item: RegexNode,
    cache: _AnalysisCache,
) -> bool:
    y_lead_unbounded = cache.edge_quantified_chars(
        item, "leading", _extract_unbounded_chars
    )
    if x_trail_unbounded:
        if y_lead_unbounded and ranges_overlap(x_trail_unbounded, y_lead_unbounded):
            return True
        y_lead_large_bounded = cache.edge_quantified_chars(
            item, "leading", _extract_leading_large_bounded_chars
        )
        if y_lead_large_bounded and ranges_overlap(
            x_trail_unbounded, y_lead_large_bounded
        ):
            return True
    return bool(
        x_trail_large_bounded
        and y_lead_unbounded
        and ranges_overlap(x_trail_large_bounded, y_lead_unbounded)
    )


def _tail_has_adjacent_overlap(
    x_trail_unbounded: tuple[CodePointRange, ...],
    x_trail_large_bounded: tuple[CodePointRange, ...],
    tail: Sequence[RegexNode],
    cache: _AnalysisCache,
) -> bool:
    for item in tail:
        if _item_overlaps_trailing(
            x_trail_unbounded, x_trail_large_bounded, item, cache
        ):
            return True
        if not cache.is_nullable(item):
            break
    return False


def _concat_has_adjacent_overlap(
    items: Sequence[RegexNode], cache: _AnalysisCache
) -> bool:
    for i, item in enumerate(items):
        x_trail_unbounded = cache.edge_quantified_chars(
            item, "trailing", _extract_unbounded_chars
        )
        x_trail_large_bounded = cache.edge_quantified_chars(
            item, "trailing", _extract_trailing_large_bounded_chars
        )
        if not x_trail_unbounded and not x_trail_large_bounded:
            continue
        if _tail_has_adjacent_overlap(
            x_trail_unbounded, x_trail_large_bounded, items[i + 1 :], cache
        ):
            return True
    return False


def _has_adjacent_overlap(node: RegexNode, cache: _AnalysisCache) -> bool:
    if isinstance(node, ConcatNode) and _concat_has_adjacent_overlap(node.items, cache):
        return True
    return any(_has_adjacent_overlap(child, cache) for child in _children_of(node))


def _has_any_quantifier(node: RegexNode) -> bool:
    if isinstance(node, RepeatNode):
        if node.max == 0:
            return False
        if node.min == 1 and node.max == 1:
            return _has_any_quantifier(node.child)
        return True
    return any(_has_any_quantifier(child) for child in _children_of(node))


def _count_concat_repeats(
    items: Sequence[RegexNode],
) -> tuple[int, RepeatNode | None]:
    total = 0
    found: RepeatNode | None = None
    for item in items:
        sub_count, sub_repeat = _count_top_level_repeats(item)
        total += sub_count
        if total > 1:
            return (2, None)
        if sub_repeat is not None:
            found = sub_repeat
    return (total, found)


def _count_alt_repeats(
    branches: Sequence[RegexNode],
) -> tuple[int, RepeatNode | None]:
    max_count = 0
    candidate: RepeatNode | None = None
    for branch in branches:
        sub_count, sub_repeat = _count_top_level_repeats(branch)
        if sub_count > max_count:
            max_count = sub_count
            candidate = sub_repeat
    return (min(max_count, 2), candidate if max_count == 1 else None)


def _count_top_level_repeats(node: RegexNode) -> tuple[int, RepeatNode | None]:
    if isinstance(node, (GroupNode, LookaheadNode)):
        return _count_top_level_repeats(node.child)
    if isinstance(node, RepeatNode):
        if node.max == 0:
            return (0, None)
        if node.min == 1 and node.max == 1:
            return _count_top_level_repeats(node.child)
        return (1, node)
    if isinstance(node, ConcatNode):
        return _count_concat_repeats(node.items)
    if isinstance(node, AltNode):
        return _count_alt_repeats(node.branches)
    return (0, None)


def _single_quantifier_budget_reason(
    node: RegexNode,
    cache: _AnalysisCache,
) -> _SingleQuantifierRejection | None:
    count, single_repeat = _count_top_level_repeats(node)
    if count != 1 or single_repeat is None:
        return None
    if _contains_overlapping_alt(single_repeat.child, cache):
        return "OVERLAPPING_ALTERNATION"
    if _has_any_quantifier(single_repeat.child):
        return "NESTED_QUANTIFIER"
    return None


def check_regex_safety(pattern: str, tree: RegexNode) -> RegexRejection | None:
    """Checks the static safety rules on a parsed `RegexNode` AST. Returns `None` if safe."""
    if count_code_points(pattern) > MAX_REGEX_PATTERN_CODE_POINTS:
        return "PATTERN_TOO_LONG"
    if _has_nested_lookahead(tree, False):
        return "UNSUPPORTED_SYNTAX"
    cache = _AnalysisCache()
    if _has_nested_quantifier(tree, cache):
        return "NESTED_QUANTIFIER"
    if _has_overlapping_alternation(tree, 1, cache):
        return "OVERLAPPING_ALTERNATION"
    root_est = _analyze_work(tree, (), False, cache)
    if root_est.ambiguous_repeat:
        return "NESTED_QUANTIFIER"
    if root_est.single_quantifier_overflow is not None:
        return root_est.single_quantifier_overflow
    if _has_adjacent_overlap(tree, cache):
        return "ADJACENT_OVERLAP"
    start_factor = 1 if _has_start_anchor(tree) else MAX_REGEX_VALUE_CODE_POINTS
    total_work = _sat_mul(start_factor, root_est.work, _MAX_BACKTRACK_WORK)
    if (
        root_est.bounded_choices > _MAX_BOUNDED_CHOICES
        or total_work > _MAX_BACKTRACK_WORK
    ):
        return _single_quantifier_budget_reason(tree, cache) or "ADJACENT_OVERLAP"
    return None


def analyze_regex(pattern: str) -> RegexAnalysisResult:
    """Parses `pattern` against the A2UI regex subset and evaluates the static safety rules."""
    if count_code_points(pattern) > MAX_REGEX_PATTERN_CODE_POINTS:
        return RegexAnalysisResult(
            ok=False,
            reason="PATTERN_TOO_LONG",
            detail=(
                "Pattern exceeds maximum length of"
                f" {MAX_REGEX_PATTERN_CODE_POINTS} code points"
            ),
        )
    try:
        tree = parse_regex_subset(pattern)
    except RegexSyntaxError as err:
        return RegexAnalysisResult(
            ok=False,
            reason="UNSUPPORTED_SYNTAX",
            detail=str(err),
        )
    rejection = check_regex_safety(pattern, tree)
    if rejection is not None:
        return RegexAnalysisResult(
            ok=False,
            reason=rejection,
            detail=f"Unsafe regex pattern ({rejection})",
        )
    return RegexAnalysisResult(ok=True, tree=tree)


_ANCHOR_TRANSLATIONS: dict[AnchorKind, str] = {
    "start": r"\A",
    "end": r"\Z",
    "wordBoundary": r"(?a:\b)",
    # Negated ASCII `\b` matches ECMAScript `/\B/u` on all Python versions (including `""`) without alternation backtracking.
    "notWordBoundary": r"(?!(?a:\b))",
}


def _escape_code_point(cp: int) -> str:
    return f"\\u{cp:04X}" if cp <= 0xFFFF else f"\\U{cp:08X}"


def _format_char_set(ranges: Sequence[CodePointRange]) -> str:
    if not ranges:
        return r"[^\u0000-\U0010FFFF]"
    parts: list[str] = []
    for r in ranges:
        if r.start == r.end:
            parts.append(_escape_code_point(r.start))
        else:
            parts.append(f"{_escape_code_point(r.start)}-{_escape_code_point(r.end)}")
    return f"[{''.join(parts)}]"


def _format_quantifier(min_count: int, max_count: int | None, lazy: bool) -> str:
    if min_count == 0 and max_count is None:
        base = "*"
    elif min_count == 1 and max_count is None:
        base = "+"
    elif min_count == 0 and max_count == 1:
        base = "?"
    elif max_count is None:
        base = f"{{{min_count},}}"
    elif min_count == max_count:
        base = f"{{{min_count}}}"
    else:
        base = f"{{{min_count},{max_count}}}"
    return f"{base}?" if lazy else base


def _translate_repeat(node: RepeatNode) -> str:
    child_str = translate_to_python(node.child)
    if not isinstance(node.child, (CharSetNode, GroupNode)):
        child_str = f"(?:{child_str})"
    return f"{child_str}{_format_quantifier(node.min, node.max, node.lazy)}"


def _translate_wrapper(node: GroupNode | LookaheadNode) -> str:
    if isinstance(node, GroupNode):
        prefix = "(" if node.capturing else "(?:"
    else:
        prefix = "(?!" if node.negated else "(?="
    return f"{prefix}{translate_to_python(node.child)})"


def translate_to_python(tree: RegexNode) -> str:
    """Translates an A2UI `RegexNode` AST into an equivalent Python `re` pattern string."""
    if isinstance(tree, EmptyNode):
        return ""
    if isinstance(tree, AnchorNode):
        return _ANCHOR_TRANSLATIONS[tree.anchor]
    if isinstance(tree, CharSetNode):
        return _format_char_set(tree.ranges)
    if isinstance(tree, (GroupNode, LookaheadNode)):
        return _translate_wrapper(tree)
    if isinstance(tree, ConcatNode):
        return "".join(translate_to_python(item) for item in tree.items)
    if isinstance(tree, AltNode):
        return "|".join(translate_to_python(branch) for branch in tree.branches)
    return _translate_repeat(tree)


@functools.lru_cache(maxsize=256)
def compile_guarded(pattern: str) -> re.Pattern[str]:
    """Validates, translates, and compiles an A2UI regex pattern with a 256-entry LRU cache."""
    analysis = analyze_regex(pattern)
    if not analysis.ok or analysis.tree is None:
        raise A2uiExpressionError(
            f"Invalid or unsafe regex pattern ({analysis.reason}): {pattern}",
            expression="regex",
        )
    translated = translate_to_python(analysis.tree)
    try:
        return re.compile(translated)
    except re.error as err:
        raise A2uiExpressionError(
            f"Invalid regex pattern (UNSUPPORTED_SYNTAX): {pattern}",
            expression="regex",
        ) from err


def regex_test(pattern: str, value: str) -> bool | None:
    """Evaluates `pattern` against `value`, returning `None` if `value` exceeds 4,096 code points."""
    compiled = compile_guarded(pattern)
    if count_code_points(value) > MAX_REGEX_VALUE_CODE_POINTS:
        return None
    return bool(compiled.search(value))

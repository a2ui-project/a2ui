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

"""Unit tests for the portable A2UI regex subset parser, guard, and translator."""

from __future__ import annotations

import pytest

from a2ui.core import (
    A2uiExpressionError,
    MAX_REGEX_PATTERN_CODE_POINTS,
    MAX_REGEX_VALUE_CODE_POINTS,
    RegexSyntaxError,
    analyze_regex,
    check_regex_safety,
    compile_guarded,
    parse_regex_subset,
    regex_test,
    translate_to_python,
)
from a2ui.core.common import (
    CharSetNode,
    CodePointRange,
    LookaheadNode,
)
from a2ui.core.common.regex_subset import (
    chars,
    complement_ranges,
    count_code_points,
    first,
    has_unbounded,
    normalize_ranges,
    nullable,
    ranges_overlap,
    unwrap,
)


def test_constants() -> None:
    assert MAX_REGEX_PATTERN_CODE_POINTS == 256
    assert MAX_REGEX_VALUE_CODE_POINTS == 4096


@pytest.mark.parametrize(
    "pattern",
    [
        "",
        "abc",
        r"^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$",
        r"^(?:cat|dog)s?$",
        r"^(?=.*[A-Z])(?=.*\d)[A-Za-z\d]{8,}$",
        r"^(?!.*\s).+$",
        r"^\d{3}-\d{4}$",
        r"^[\x20-\x7E\u00A0-\u00FF]+$",
        r"^\u{1F600}+$",
        r"\bword\b",
        r"\Binner\B",
        r"[\b]",
        r"\0",
        r"[\0-\x1F]",
        r"[-a-z]",
        r"[a-z-]",
        r"[^0-9]",
        r"a*?b+?c??d{1,3}?e{2,}?",
        r"\t\n\v\f\r",
        r"\^\$\\\.\*\+\?\(\)\[\]\{\}\|\/",
        r"[\-]",
    ],
)
def test_grammar_acceptance(pattern: str) -> None:
    res = analyze_regex(pattern)
    assert res.ok is True
    assert res.tree is not None


@pytest.mark.parametrize(
    "pattern",
    [
        r"(a)\1",
        r"(a)(b)\2",
        r"\k<id>",
        r"(?<=a)b",
        r"(?<!a)b",
        r"(?<id>\w+)",
        r"(?i)abc",
        r"(?m)^abc$",
        r"\p{L}",
        r"\P{N}",
        r"\cA",
        r"\01",
        r"\1",
        r"\a",
        r"\-",
        r"[a&&b]",
        r"[a--b]",
        r"[[a-z]]",
        r"[\B]",
        r"a{",
        r"a{invalid}",
        r"a{1,x}",
        r"{",
        r"}",
        r"]",
        r"^*",
        r"$+",
        r"\b?",
        r"(?=a)+",
        r"(?!a)*",
        r"a++",
        r"a*+",
        r"\uD800",
        r"\u{DFFF}",
        "\ud800",
        "\udc00",
        r"(?=a(?=b))",
        r"(?=a(?!b))",
        r"(?!a(?=b))",
        r"(?!a(?!b))",
        r"^.*(?=a.*(?=a.*(?=a.*b)))$",
    ],
)
def test_unsupported_syntax_rejections(pattern: str) -> None:
    res = analyze_regex(pattern)
    assert res.ok is False
    assert res.reason == "UNSUPPORTED_SYNTAX"
    with pytest.raises(A2uiExpressionError, match="UNSUPPORTED_SYNTAX"):
        compile_guarded(pattern)


@pytest.mark.parametrize(
    "pattern",
    [
        "[invalid(",
        "(unclosed",
        "(?:unclosed",
        "abc)",
        "[z-a]",
        r"[\d-z]",
        "a{5,2}",
        "*abc",
        "+abc",
        "?abc",
        "abc\\",
        r"\xGG",
        r"\u123G",
        r"\u{}",
        r"\u{110000}",
        "a{65536}",
        "a{0,65536}",
    ],
)
def test_syntax_rejections(pattern: str) -> None:
    res = analyze_regex(pattern)
    assert res.ok is False
    assert res.reason == "UNSUPPORTED_SYNTAX"
    with pytest.raises(RegexSyntaxError):
        parse_regex_subset(pattern)
    with pytest.raises(A2uiExpressionError, match="UNSUPPORTED_SYNTAX"):
        compile_guarded(pattern)


def test_rule_1_pattern_too_long() -> None:
    assert analyze_regex("a" * 256).ok is True
    too_long = analyze_regex("a" * 257)
    assert too_long.ok is False
    assert too_long.reason == "PATTERN_TOO_LONG"

    emoji_256 = "😀" * 256
    assert count_code_points(emoji_256) == 256
    assert analyze_regex(emoji_256).ok is True

    emoji_257 = "😀" * 257
    too_long_emoji = analyze_regex(emoji_257)
    assert too_long_emoji.ok is False
    assert too_long_emoji.reason == "PATTERN_TOO_LONG"
    with pytest.raises(A2uiExpressionError, match="PATTERN_TOO_LONG"):
        compile_guarded(emoji_257)


@pytest.mark.parametrize(
    "pattern",
    [
        "(a+)+",
        "(a*)*",
        "(a+)*",
        "(a*){2,5}",
        "(?:a+){2}",
        "([a-z]*)*",
        "(a|b+)+",
        "((?:a+))+",
        r"(\d+){2,}",
        # Repeated nullable bodies that can consume characters (bounded and unbounded).
        "(a?){1000}a{1000}",
        "(a?){500}a{500}",
        "(?:a?){1000}a{1000}",
        "((a?)){1000}a{1000}",
        "(a?b?){100}a{1000}",
        "(a|b?){1000}a{1000}",
        "(a|){1000}a{1000}",
        "(a|){30}",
        "(a{0,2}){2}",
        "((?:a?){1}){2}",
        "(a?){1000,}a{1000}",
        "(a?){500,}a{500}",
        "(a?){19,}b",
        "(a?a?)+c",
        "(a{0,2})+b",
        "(a?)+",
        "(a?)*",
        # Excessive or unbounded zero-width repeats.
        "(?:){17}",
        "(?:){65535}",
        "(?:)+",
        # Variable-length bodies that overlap across iterations (exponential backtracking).
        "(a{1,2})+",
        "^(a{1,2}){30}$",
        "^(?:a?a)+$",
        "^(?:aa?)+$",
        "^(?:a?ba?)+$",
        "^(?:a?ba?){30}$",
        "^(?:a?a?b)+$",
        "^(?:a{1,2}|b)+$",
        "^(?:a{1,2}b?){30}$",
        "((?:a{1,2}b){1,4})+",
        "^(?:a{1,2}){11,12}a$",
        "(?:a{1,4}){6}b",
    ],
)
def test_rule_2_nested_quantifier_rejected(pattern: str) -> None:
    res = analyze_regex(pattern)
    assert res.ok is False
    assert res.reason == "NESTED_QUANTIFIER"
    with pytest.raises(A2uiExpressionError, match="NESTED_QUANTIFIER"):
        compile_guarded(pattern)


@pytest.mark.parametrize(
    "pattern",
    [
        "(?:ab+)?c",
        "(a+){0,1}",
        r"(\d{1,3}){1,4}",
        r"(?:\d{2,4}){2}",
        "(?:ab?){3}c",
        "(?:ab?){0,2}",
        "(?:ab?)+c",
        "(?:a?b)+c",
        "(a|b){2,4}",
        "(a?){1}",
        "(a?){0,1}",
        "((?=a?)){2}",
        "(?:^^){2}",
        "(|){2}",
        "(?:){16}",
        r"[^\s\S]+",
        "(a{0}){2}",
        r"^(\d{1,3}\.){3}\d{1,3}$",
        r"^([0-9a-fA-F]{4}:){7}[0-9a-fA-F]{4}$",
        r"^([a-z0-9]{1,63}\.)+[a-z]{2,63}$",
        "^(?:a{1,4}){6}b$",
    ],
)
def test_rule_2_nested_quantifier_accepted(pattern: str) -> None:
    assert analyze_regex(pattern).ok is True


@pytest.mark.parametrize(
    "pattern",
    [
        "(a|ab)+",
        "(a|ab)*c",
        r"(\d|[0-5])+",
        r"(\w|\d)+",
        "([a-m]|[g-z])*",
        "^(a|a){1,1000}$",
        "^(a|a){30}$",
        "(a|aa){1000}b",
        "(a|ab){13}",
        "^(x(a|a))+$",
        "^(a(b|b)){30}$",
        "^(?:a(?:b|bc)){30}$",
        "^(?:a|ab){11,12}a$",
        "^(?:a|ab|c){8}$",
        "(?:a|ab|ac|ad){6}a",
        "(?:a{1,5}b|a{1,5}c){11}",
    ],
)
def test_rule_3_overlapping_alternation_rejected(pattern: str) -> None:
    res = analyze_regex(pattern)
    assert res.ok is False
    assert res.reason == "OVERLAPPING_ALTERNATION"
    with pytest.raises(A2uiExpressionError, match="OVERLAPPING_ALTERNATION"):
        compile_guarded(pattern)


@pytest.mark.parametrize(
    "pattern",
    [
        "(a|b)*c",
        "(cat|dog)+",
        "(a|ab)",
        "(a|ab)?",
        r"(\d|[a-f])+",
        "^(?:foo|bar|baz){1,5}$",
        "^(?:ab|ac){1,2}$",
        "^(?:a|ab){11,12}$",
        "^(?:a|ab){11,12}c$",
        "^(AL|AK|AZ|AR|CA|CO|CT|DE|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY)$",
        "^(01|02|03|04|05|06|07|08|09|10|11|12|13|14|15|16|17|18|19|20|21|22|23|24|25|26|27|28|29|30|31)$",
    ],
)
def test_rule_3_overlapping_alternation_accepted(pattern: str) -> None:
    assert analyze_regex(pattern).ok is True


@pytest.mark.parametrize(
    "pattern",
    [
        r"\d+\d+",
        ".*.*",
        r"\d+\s*\d+",
        r"\w+\d+",
        "a+a+",
        ".*a*.*",
        r"\s*.*",
        r"(\d+)(\d+)",
        r"\d+\b\d+",
        # Grouped adjacent unbounded overlaps and large bounded-unbounded overlaps.
        "(?:a+b?)(?:a+b?)c",
        "(?:x|a+)(?:y|a+)b",
        "^(?:^a+)(?:a+$)",
        "^a+(a{1,4096})?b$",
        "^a+a{1,4096}b$",
        "^a+a{0,65}b$",
        "^a{1,4096}a+b$",
        "^(?:x+|a{1,4096})a+b$",
        "^(?:a{1,4096}x*)a+b$",
        "^(?:x+|a{1,4096})(?:y+|a+)b$",
        "^(?:ab)+(?:ab){0,100}c$",
        "^(?:ab){0,100}(?:ab)+c$",
        "^(?:[a-z]-?){0,65}[a-z]+$",
        # Chained overlapping unbounded quantifiers (O(n^3)+ polynomial blowup), including trailing
        # unbounded quantifiers that backtrack when `$` or a disjoint suffix fails.
        "^.*a.*a.*a.*b$",
        "(?:.*a)(?:.*a)(?:.*a)b",
        "^(?=.*a.*a.*a.*b).*$",
        r"^.*@.*\..*$",
        "^a+aa+aa+b$",
        "^a+aa+aa+$",
        # Unanchored O(n^2) patterns become O(n^3) across start offsets.
        ".*a.*b",
        ".*?a.*?b",
        "[ab]+a[ab]+c",
        "a+aa+b",
        "a{1,2000}a{1,2000}b",
        "a{1,64}a{1,64}a{1,64}b",
        "(?:a{1,64}){2}a{1,64}b",
        "(?=.*a.*b).*",
        "(?=.*a.*b)^",
        # Combined unbounded + bounded backtracking blowups.
        "^.*a.*a{1,64}b$",
        "^a+a{1,64}a{1,64}a{1,64}c$",
        f"^.*a.*{'a?' * 12}ab$",
        f"^.*a.*{'(a|.)' * 11}b$",
        "^.*a.*(a{1,64}){2}b$",
        "^.*a.*aa{1,4096}b$",
        "^.*(?:a|aa){12}z$",
        "^a+aa{1,4096}a{1,4096}b$",
        # Lookahead evaluated after a backtracking prefix (O(n^3)+).
        "^.*(?=.*a.*b)a$",
        "^.*(?=.*a.*b)$",
        "^.*a.*(?=.*a.*b)a$",
        "^.*(?=[a-z]+a[a-z]+c)a$",
        r"^.*(?=.*a.*\d)a$",
        "^.*a.*(?=a{1,2000}a{1,2000}b)a$",
        # Chained optional / ambiguous sequential terms, unrolled suffix runs, and large overlapping
        # bounded runs.
        f"^{'a?' * 25}{'a' * 25}$",
        f"^{'(a|.)' * 22}b$",
        f"^.*a.*{'(a|b)' * 45}$",
        f".*{'(a|b)' * 45}$",
        f"^.*a.*{'(?:a|b)' * 30}$",
        f"^.*a.*{'(?=a)' * 45}$",
        f"^.*a.*{'a' * 240}$",
        f".*{'a' * 240}$",
        f"^.*a.*{'(?:aaaaaaaaaaaaaaa)' * 12}$",
        f"^.*!.*{'\\B' * 45}b$",
        f"^.*!.*(?={'\\B' * 15})b$",
        f"^.*a.*(?=(?:{'|'.join(chr(0x00C0 + i) for i in range(66))}))$",
        "^a{1,2000}a{1,2000}a{1,2000}b$",
        "^a{1,100}a{1,100}a{1,100}b$",
    ],
)
def test_rule_4_adjacent_overlap_rejected(pattern: str) -> None:
    res = analyze_regex(pattern)
    assert res.ok is False
    assert res.reason == "ADJACENT_OVERLAP"
    with pytest.raises(A2uiExpressionError, match="ADJACENT_OVERLAP"):
        compile_guarded(pattern)


@pytest.mark.parametrize(
    "pattern",
    [
        r"\w+\s+\w+",
        r"^[a-z]+@[a-z]+\.com$",
        r"^(?=.*\d).{8,}$",
        r"\d+-\d+",
        r"[a-z]+\d+",
        r"^https?:\/\/[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}(?:\/[^\s]*)?$",
        r"^https?:\/\/[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}(?:\/[^\s]{1,200})?$",
        r"^[0-9]+(?:\.[0-9]{1,20})?$",
        r"^[0-9]+(?:\.[0-9]{1,100})?$",
        r"^[a-z]+(?:-[a-z0-9]{1,100})?$",
        r"^(?:[a-z]{1,100}-)[a-z]+$",
        r"^(?:[a-z]{1,100}-){0,65}[a-z]+$",
        r"^a+(?:b.{1,100})?$",
        r"^a+(?:ba){0,65}$",
        r"^a+a{1,65}b$",
        r"^.*(?:foo|bar|baz){1,5}$",
        r"a+(?:a(?:a{0,100}){0})b",
        r"^.{1,4096}\.pdf$",
        r"^[^@\s]+@[^@\s]+\.[^@\s]+$",
        r".*abcd",
        r"foo.*bar",
        r"^.*foo.*bar$",
        r"^.*foo.*(?=bar!)$",
        r"^.*foo.*(?=a|b|c|d)$",
        r"^.*foo.*(?:a)(?:b)(?:c)(?:d)$",
        r"^.*@.*\.com$",
        r"^https?:\/\/.*\/.*\.pdf$",
        r"^https?:\/\/[a-zA-Z0-9.-]+\.[a-zA-Z0-9.-]+\.com$",
        r"^(?=.*foo.*bar).*$",
        r"^(?=.*a.*b)(?=.*c.*d).*$",
        r"^\+?[0-9]{1,3}[-.\s]?\(?[0-9]{3}\)?[-.\s]?[0-9]{3}[-.\s]?[0-9]{4}$",
        r"^(?=.*[A-Z])(?=.*[a-z])(?=.*\d)(?=.*[@$!%*?&]).{8,}$",
    ],
)
def test_rule_4_adjacent_overlap_accepted(pattern: str) -> None:
    assert analyze_regex(pattern).ok is True


def test_analysis_helpers() -> None:
    tree = parse_regex_subset(r"((?:a?b)+)(?=\d+)")
    assert nullable(tree) is False
    assert first(tree) == (CodePointRange(0x61, 0x62),)
    assert chars(tree) == (CodePointRange(0x61, 0x62),)
    assert has_unbounded(tree) is True

    grouped = parse_regex_subset("(((a)))")
    assert isinstance(unwrap(grouped), CharSetNode)
    assert check_regex_safety("a", grouped) is None

    nested_lookahead_tree = LookaheadNode(
        negated=False,
        child=LookaheadNode(
            negated=False,
            child=CharSetNode(ranges=(CodePointRange(0x61, 0x61),)),
        ),
    )
    assert (
        check_regex_safety("(?=a(?=a))", nested_lookahead_tree) == "UNSUPPORTED_SYNTAX"
    )

    deep_nested = "^(" * 83 + "^^" + ")" * 83
    assert analyze_regex(deep_nested).ok is True

    merged = normalize_ranges([
        CodePointRange(10, 5),
        CodePointRange(0xD7FE, 0xE001),
        CodePointRange(1, 3),
        CodePointRange(4, 6),
    ])
    assert merged == (
        CodePointRange(1, 6),
        CodePointRange(0xD7FE, 0xD7FF),
        CodePointRange(0xE000, 0xE001),
    )
    assert complement_ranges([CodePointRange(0, 0x10FFFF)]) == ()
    assert ranges_overlap([CodePointRange(1, 5)], [CodePointRange(5, 9)]) is True
    assert ranges_overlap([CodePointRange(1, 4)], [CodePointRange(5, 9)]) is False


def test_translate_to_python_semantics() -> None:
    tree = parse_regex_subset(r"^a\db$")
    translated = translate_to_python(tree)
    assert translated.startswith(r"\A")
    assert translated.endswith(r"\Z")
    assert r"[\u0030-\u0039]" in translated

    assert regex_test(r"^abc$", "abc\n") is False
    assert regex_test(r"^\d+$", "١٢٣") is False
    assert regex_test(r"^\w+$", "café") is False
    assert regex_test(r"\b", "é") is False
    assert regex_test(r"\B", "é") is True
    assert regex_test(r"\b", "") is False
    assert regex_test(r"\B", "") is True
    assert regex_test(r"\bcat\b", "écat") is True
    assert regex_test(r"\bcat\b", "😀cat") is True
    assert regex_test("^" + r"\B" * 30 + r"\b$", "") is False
    assert regex_test(r"^.$", "😀") is True
    assert regex_test(r"^\u{1F600}+$", "😀😀") is True


def test_value_cap_and_cache() -> None:
    p1 = compile_guarded(r"^a+$")
    p2 = compile_guarded(r"^a+$")
    assert p1 is p2

    assert regex_test(r"^a+$", "a" * 4096) is True
    assert regex_test(r"^a+$", "a" * 4097) is None
    assert regex_test(r"^😀+$", "😀" * 4096) is True
    assert regex_test(r"^😀+$", "😀" * 4097) is None

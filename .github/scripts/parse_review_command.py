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

"""Parses `/a2ui review` commands and optional guidance from PR comments."""

from __future__ import annotations

from dataclasses import dataclass
import os
import re

DEFAULT_MODEL = "gemini-4-hydrogen"
MAX_GUIDANCE_CHARS = 4000

MODEL_ALIASES: dict[str, str] = {
    "hydrogen": "gemini-4-hydrogen",
    "gemini-4-hydrogen": "gemini-4-hydrogen",
    "carbon": "gemini-4-carbon",
    "gemini-4-carbon": "gemini-4-carbon",
    "argon": "gemini-4-argon",
    "gemini-4-argon": "gemini-4-argon",
}

_TRIGGER_RE = re.compile(r"^/a2ui\s+review(?:\s+(.*))?$", re.IGNORECASE)
_FENCE_RE = re.compile(r"^(`{3,}|~{3,})")
_FRESH_FLAG_RE = re.compile(r"^--fresh(?:\s+(.*)|$)")
_MODEL_EQ_FLAG_RE = re.compile(r"^--model=(\S*)(?:\s+(.*)|$)")
_MODEL_SPACE_FLAG_RE = re.compile(r"^--model(?:\s+(\S+)(?:\s+(.*)|$)|$)")


class InvalidReviewCommandError(ValueError):
    """Raised when a `/a2ui review` command contains invalid flag arguments."""


@dataclass(frozen=True)
class ReviewCommand:
    """Parsed `/a2ui review` invocation."""

    model: str
    fresh: bool
    guidance: str


def _sanitize_error_token(raw: str) -> str:
    """Caps and neutralizes a user-supplied CLI token for inline-code display."""
    return " ".join(raw.split())[:64].replace("`", "'")


def resolve_model(raw_model: str) -> str:
    """Resolves a short alias or full model ID to a supported Gemini 4 model."""
    normalized = raw_model.strip().lower()
    if normalized in MODEL_ALIASES:
        return MODEL_ALIASES[normalized]
    supported = ", ".join(sorted({"hydrogen", "carbon", "argon"}))
    safe_model = _sanitize_error_token(raw_model)
    raise InvalidReviewCommandError(
        f"Unsupported --model value `{safe_model}`. Supported values: {supported}."
    )


def _match_model_flag(remaining: str) -> tuple[str, str] | None:
    """Matches a leading `--model=<val>` or `--model <val>` flag if present."""
    match = _MODEL_EQ_FLAG_RE.match(remaining) or _MODEL_SPACE_FLAG_RE.match(remaining)
    if not match:
        return None
    raw_value = match.group(1)
    if not raw_value:
        raise InvalidReviewCommandError(
            "Flag --model requires a value (hydrogen, carbon, or argon)."
        )
    return resolve_model(raw_value), (match.group(2) or "").strip()


def _parse_leading_flags(tail: str, default_model: str) -> tuple[str, bool, str]:
    """Extracts leading `--model` and `--fresh` flags without choking on quotes."""
    model = resolve_model(default_model)
    fresh = False
    remaining = tail.strip()

    while remaining:
        fresh_match = _FRESH_FLAG_RE.match(remaining)
        if fresh_match:
            fresh = True
            remaining = (fresh_match.group(1) or "").strip()
            continue

        model_result = _match_model_flag(remaining)
        if model_result is not None:
            model, remaining = model_result
            continue

        if remaining == "--" or (
            remaining.startswith("--") and remaining[2:3].isspace()
        ):
            remaining = remaining[2:].strip()
            break

        if remaining.startswith("--"):
            safe_flag = _sanitize_error_token(remaining.split(None, 1)[0])
            raise InvalidReviewCommandError(
                f"Unsupported flag `{safe_flag}`. Supported flags: --model, --fresh."
            )

        break

    return model, fresh, remaining


def _strip_commonmark_indent(line: str) -> str | None:
    """Strips 0-3 leading spaces; returns None for indented code lines."""
    if line.startswith("\t"):
        return None
    stripped = line.lstrip(" ")
    if len(line) - len(stripped) > 3:
        return None
    return stripped


def _update_fence_state(
    stripped: str, active_char: str | None, active_len: int
) -> tuple[bool, str | None, int]:
    """Updates markdown code-fence state; returns `(matched_fence, char, len)`."""
    fence_match = _FENCE_RE.match(stripped)
    if not fence_match:
        return False, active_char, active_len
    marker = fence_match.group(1)
    if active_char is None:
        if marker[0] == "`" and "`" in stripped[len(marker) :]:
            return False, None, 0
        return True, marker[0], len(marker)
    is_closing = (
        marker[0] == active_char
        and len(marker) >= active_len
        and stripped[len(marker) :].strip() == ""
    )
    if is_closing:
        return True, None, 0
    return True, active_char, active_len


def _build_guidance(inline_guidance: str, trailing_lines: list[str]) -> str:
    """Combines inline and multi-line guidance and enforces `MAX_GUIDANCE_CHARS`."""
    parts: list[str] = []
    if inline_guidance:
        parts.append(inline_guidance)
    trailing_block = "\n".join(trailing_lines).strip()
    if trailing_block:
        parts.append(trailing_block)
    guidance = "\n\n".join(parts).strip()
    if len(guidance) > MAX_GUIDANCE_CHARS:
        return guidance[:MAX_GUIDANCE_CHARS].rstrip() + "..."
    return guidance


def _extract_unquoted_line(
    line: str,
    active_fence_char: str | None,
    active_fence_len: int,
    in_quoted_paragraph: bool,
) -> tuple[str | None, str | None, int, bool]:
    """Advances fence/quote state and returns an unquoted trigger candidate, if any."""
    unindented = _strip_commonmark_indent(line)
    if active_fence_char is None and not line.strip():
        return None, None, 0, False
    if active_fence_char is None and unindented is None:
        return None, None, 0, in_quoted_paragraph
    stripped = unindented or ""
    matched_fence, active_fence_char, active_fence_len = _update_fence_state(
        stripped, active_fence_char, active_fence_len
    )
    if matched_fence or active_fence_char is not None:
        return None, active_fence_char, active_fence_len, False
    if stripped.startswith(">"):
        return None, None, 0, True
    if in_quoted_paragraph:
        return None, None, 0, True
    return stripped, None, 0, False


def parse_review_command(
    comment_body: str, default_model: str = DEFAULT_MODEL
) -> ReviewCommand | None:
    """Extracts an unquoted `/a2ui review` command and trailing guidance.

    Ignores fenced code blocks, indented code blocks, and markdown blockquotes
    while searching for the trigger line. Any remaining text on the trigger line
    and all subsequent lines in the comment are captured as `guidance`.
    """
    if not comment_body:
        return None

    lines = comment_body.splitlines()
    in_quoted_paragraph = False
    active_fence_char: str | None = None
    active_fence_len = 0

    for idx, line in enumerate(lines):
        candidate, active_fence_char, active_fence_len, in_quoted_paragraph = (
            _extract_unquoted_line(
                line, active_fence_char, active_fence_len, in_quoted_paragraph
            )
        )
        if candidate is None:
            continue

        trigger_match = _TRIGGER_RE.match(candidate)
        if not trigger_match:
            continue

        tail = trigger_match.group(1) or ""
        model, fresh, inline_guidance = _parse_leading_flags(tail, default_model)
        guidance = _build_guidance(inline_guidance, lines[idx + 1 :])
        return ReviewCommand(model=model, fresh=fresh, guidance=guidance)

    return None


def _write_github_output(outputs: dict[str, str]) -> None:
    github_output = os.environ.get("GITHUB_OUTPUT")
    if not github_output:
        return
    with open(github_output, "a", encoding="utf-8") as handle:
        for key, value in outputs.items():
            single_line = " ".join(value.splitlines()).strip()
            handle.write(f"{key}={single_line}\n")


def main() -> None:
    comment_body = os.environ.get("COMMENT_BODY", "")
    default_model = os.environ.get("DEFAULT_REVIEW_MODEL", DEFAULT_MODEL)

    try:
        command = parse_review_command(comment_body, default_model=default_model)
    except InvalidReviewCommandError as err:
        print(f"Invalid /a2ui review command: {err}")
        _write_github_output({
            "triggered": "false",
            "model": "",
            "fresh": "false",
            "error": str(err),
        })
        return

    if command is None:
        print("No unquoted /a2ui review command found in comment body.")
        _write_github_output({
            "triggered": "false",
            "model": "",
            "fresh": "false",
            "error": "",
        })
        return

    print(
        f"Parsed /a2ui review command: model={command.model}, "
        f"fresh={command.fresh}, guidance_chars={len(command.guidance)}"
    )
    _write_github_output({
        "triggered": "true",
        "model": command.model,
        "fresh": "true" if command.fresh else "false",
        "error": "",
    })


if __name__ == "__main__":
    main()

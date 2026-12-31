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

"""Validates, sanitizes, formats, and posts structured PR reviews to GitHub.

Separating review submission from the remote Antigravity sandbox keeps GitHub
write credentials off untrusted PR checkouts, prevents HTTP 422 batch failures
from off-diff line numbers, and embeds a tamper-resistant state marker for
stateful multi-round follow-up reviews.
"""

from __future__ import annotations

from dataclasses import dataclass
import json
import re
from typing import Any, Mapping, Protocol, Sequence
import urllib.error

MAX_INLINE_COMMENTS = 25
MAX_REVIEW_BODY_CHARS = 64_000

TRUSTED_BOT_LOGINS: frozenset[str] = frozenset({"github-actions[bot]"})

RECOMMENDATION_LABELS: dict[str, str] = {
    "approve": "Approve",
    "approve_with_nits": "Approve with nits",
    "request_changes": "Request changes",
    "needs_human_decision": "Needs human decision",
}

SEVERITY_ORDER: dict[str, int] = {
    "P0": 0,
    "P1": 1,
    "P2": 2,
    "P3": 3,
    "Nit": 4,
}

VALID_CHECK_STATUSES: frozenset[str] = frozenset({"passed", "failed", "skipped"})

_HUNK_HEADER_RE = re.compile(r"^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@")
_STATE_MARKER_RE = re.compile(r"<!--\s*a2ui-review-bot:v1\s+((?:(?!-->).)+?)\s*-->")
_STATE_KV_RE = re.compile(r"([a-z_]+)=([A-Za-z0-9._:/-]+)")
_FENCED_BLOCK_RE = re.compile(
    r"(?m)^[ \t]*(`{3,})([A-Za-z0-9_-]*)[ \t]*\r?\n(.*?)\r?\n[ \t]*\1`*[ \t]*\r?$",
    re.DOTALL,
)
_DISALLOWED_HTML_RE = re.compile(
    r"<!--[\s\S]*?(?:-->|$)|</?(?:script|iframe|object|embed|img|svg|style|form|input|meta|link|base|picture|source|video|audio|details|summary|pre|textarea)\b[^>]*(?:>|$)",
    re.IGNORECASE,
)
_MARKDOWN_IMAGE_RE = re.compile(r"!(?=\[)")
_UNSAFE_LINK_SCHEME_RE = re.compile(
    r"(\]\(\s*<?|^[ ]{0,3}\[[^\]]+\]:[ \t]*(?:\n["
    r" \t]*)?<?)(?:javascript|vbscript|data):",
    re.IGNORECASE | re.MULTILINE,
)
_MENTION_RE = re.compile(
    r"(?<![A-Za-z0-9_/.])@([A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?(?:/[A-Za-z0-9._-]+)?)(?![A-Za-z0-9_/-])"
)
_BLOCK_INTERRUPT_RE = (
    r"[ \t]*(?:\n|$)"
    r"|[ ]{0,3}(?:[>#<]|(?:[-*_][ \t]*){3,}(?:\n|$)|=+[ \t]*(?:\n|$)|[+\-*]["
    r" \t]|\d+[.)][ \t]|`{3}|~{3})"
)
_CODE_SEGMENT_RE = re.compile(
    r"^[ ]{0,3}(?:(`{3,})[^`\n]*\n(?:[\s\S]*?\n)?[ ]{0,3}\1`*[ \t]*(?=\n|$)"
    r"|(~{3,})[^\n]*\n(?:[\s\S]*?\n)?[ ]{0,3}\2~*[ \t]*(?=\n|$))"
    r"|\\[`\\]"
    rf"|(?<!`)(`+)(?!`)(?:[^`\n]|\n(?!{_BLOCK_INTERRUPT_RE}))+?(?<!`)\3(?!`)",
    re.MULTILINE,
)
_LEADING_FENCE_RE = re.compile(r"^[ ]{0,3}(?:`{3,}|~{3,})")


class ReviewPosterClient(Protocol):
    """Minimal GitHub REST interface needed to submit a PR review."""

    def request_json(
        self,
        method: str,
        path: str,
        payload: Mapping[str, Any] | None = None,
    ) -> Any:
        """Executes a GitHub API JSON request."""


@dataclass(frozen=True)
class BotStateMarker:
    """State persisted in the bot's review body for Round 2+ follow-ups."""

    head_sha: str
    interaction_id: str
    environment_id: str
    model: str
    round_number: int


@dataclass(frozen=True)
class ReviewCheck:
    """A verification command run inside the sandbox."""

    command: str
    status: str
    details: str


@dataclass(frozen=True)
class ReviewComment:
    """A single review finding anchored to a file and line."""

    path: str
    line: int
    side: str
    severity: str
    main_comment: str
    additional_info: str = ""


@dataclass(frozen=True)
class ReviewPayload:
    """Normalized review payload emitted by the review agent."""

    recommendation: str
    summary: str
    guidance_response: str
    human_attention_areas: tuple[str, ...]
    checks_run: tuple[ReviewCheck, ...]
    comments: tuple[ReviewComment, ...]


def format_bot_state_marker(state: BotStateMarker) -> str:
    """Serializes bot review state into an HTML comment footer."""
    return (
        "<!-- a2ui-review-bot:v1"
        f" sha={state.head_sha}"
        f" interaction={state.interaction_id}"
        f" env={state.environment_id}"
        f" model={state.model}"
        f" round={state.round_number}"
        " -->"
    )


def parse_bot_state_marker(body: str) -> BotStateMarker | None:
    """Parses the latest valid bot state marker from a review body."""
    if not body:
        return None
    matches = _STATE_MARKER_RE.findall(body)
    if not matches:
        return None
    fields = dict(_STATE_KV_RE.findall(matches[-1]))
    head_sha = fields.get("sha", "")
    interaction_id = fields.get("interaction", "")
    environment_id = fields.get("env", "")
    model = fields.get("model", "")
    raw_round = fields.get("round", "1")
    if not head_sha or not interaction_id:
        return None
    try:
        round_number = max(1, int(raw_round))
    except ValueError:
        round_number = 1
    return BotStateMarker(
        head_sha=head_sha,
        interaction_id=interaction_id,
        environment_id=environment_id,
        model=model,
        round_number=round_number,
    )


def find_latest_bot_state(
    reviews: Sequence[Mapping[str, Any]],
    trusted_bot_logins: frozenset[str] = TRUSTED_BOT_LOGINS,
) -> BotStateMarker | None:
    """Finds the most recent state marker posted by a trusted review bot.

    Filtering by trusted bot accounts prevents untrusted reviewers from spoofing
    a hidden HTML marker to hijack `previous_interaction_id` or `environment_id`.
    """
    ordered = sorted(
        reviews,
        key=lambda item: (
            str(item.get("submitted_at") or ""),
            int(item.get("id") or 0),
        ),
        reverse=True,
    )
    for review in ordered:
        user = review.get("user")
        if not isinstance(user, Mapping):
            continue
        if user.get("type") != "Bot":
            continue
        login = str(user.get("login") or "")
        if login not in trusted_bot_logins:
            continue
        marker = parse_bot_state_marker(str(review.get("body") or ""))
        if marker is not None:
            return marker
    return None


def parse_patch_valid_lines(patch: str) -> dict[str, set[int]]:
    """Returns valid GitHub inline comment line numbers for LEFT and RIGHT sides."""
    valid: dict[str, set[int]] = {"LEFT": set(), "RIGHT": set()}
    if not patch:
        return valid

    old_line = 0
    new_line = 0
    in_hunk = False

    for raw_line in patch.splitlines():
        header = _HUNK_HEADER_RE.match(raw_line)
        if header:
            old_line = int(header.group(1))
            new_line = int(header.group(3))
            in_hunk = True
            continue

        if not in_hunk or not raw_line:
            continue

        prefix = raw_line[0]
        if prefix == " ":
            valid["LEFT"].add(old_line)
            valid["RIGHT"].add(new_line)
            old_line += 1
            new_line += 1
        elif prefix == "+":
            valid["RIGHT"].add(new_line)
            new_line += 1
        elif prefix == "-":
            valid["LEFT"].add(old_line)
            old_line += 1
        elif raw_line.startswith("\\ No newline"):
            continue

    return valid


def build_valid_diff_lines(
    pr_files: Sequence[Mapping[str, Any]],
) -> dict[str, dict[str, set[int]]]:
    """Builds a map of `{filename: {'LEFT': set, 'RIGHT': set}}` from PR files."""
    valid_by_file: dict[str, dict[str, set[int]]] = {}
    for entry in pr_files:
        filename = str(entry.get("filename") or "").strip()
        if not filename:
            continue
        patch = str(entry.get("patch") or "")
        valid_by_file[filename] = parse_patch_valid_lines(patch)
    return valid_by_file


def _normalize_repo_path(path: str) -> str:
    cleaned = path.strip().replace("\\", "/")
    if cleaned.startswith("./"):
        cleaned = cleaned[2:]
    for prefix in ("a/", "b/"):
        if cleaned.startswith(prefix):
            cleaned = cleaned[len(prefix) :]
            break
    return cleaned.lstrip("/")


def _normalize_severity(raw_severity: Any) -> str:
    value = str(raw_severity or "").strip()
    upper = value.upper()
    if upper in ("P0", "P1", "P2", "P3"):
        return upper
    if upper == "NIT":
        return "Nit"
    return "P2"


def _normalize_side(raw_side: Any) -> str:
    return "LEFT" if str(raw_side or "").strip().upper() == "LEFT" else "RIGHT"


def _is_review_payload_dict(parsed: Any) -> bool:
    return isinstance(parsed, dict) and (
        "recommendation" in parsed or "summary" in parsed or "comments" in parsed
    )


def _decode_fenced_review_json(text: str) -> dict[str, Any] | None:
    for _, lang, block in reversed(_FENCED_BLOCK_RE.findall(text)):
        if lang.lower() not in ("", "json"):
            continue
        try:
            parsed = json.loads(block.strip())
        except json.JSONDecodeError:
            continue
        if _is_review_payload_dict(parsed):
            return dict(parsed)
    return None


def _decode_embedded_review_json(text: str) -> dict[str, Any] | None:
    decoder = json.JSONDecoder()
    latest: dict[str, Any] | None = None
    pos = 0
    while (start_idx := text.find("{", pos)) != -1:
        try:
            parsed, end_idx = decoder.raw_decode(text, start_idx)
        except json.JSONDecodeError:
            pos = start_idx + 1
            continue
        if _is_review_payload_dict(parsed):
            latest = dict(parsed)
        pos = end_idx
    return latest


def _extract_json_object(raw_text: str) -> dict[str, Any]:
    text = raw_text.strip()
    if not text:
        raise ValueError("Review output is empty.")

    try:
        parsed = json.loads(text)
        if _is_review_payload_dict(parsed):
            return dict(parsed)
    except json.JSONDecodeError:
        pass

    fenced = _decode_fenced_review_json(text)
    if fenced is not None:
        return fenced

    embedded = _decode_embedded_review_json(text)
    if embedded is not None:
        return embedded

    raise ValueError("Could not locate a valid review JSON object in agent output.")


def _parse_attention_areas(raw_attention: Any) -> tuple[str, ...]:
    if not isinstance(raw_attention, list):
        return ()
    return tuple(text for item in raw_attention if (text := str(item).strip()))


def _parse_checks_run(raw_checks: Any) -> tuple[ReviewCheck, ...]:
    if not isinstance(raw_checks, list):
        return ()
    checks: list[ReviewCheck] = []
    for entry in raw_checks:
        if not isinstance(entry, Mapping):
            continue
        command = str(entry.get("command") or "").strip()
        if not command:
            continue
        raw_status = str(entry.get("status") or "skipped").strip().lower()
        status = raw_status if raw_status in VALID_CHECK_STATUSES else "skipped"
        details = str(entry.get("details") or "").strip()
        checks.append(ReviewCheck(command=command, status=status, details=details))
    return tuple(checks)


def _parse_single_comment(entry: Any) -> ReviewComment | None:
    if not isinstance(entry, Mapping):
        return None
    path = _normalize_repo_path(str(entry.get("path") or ""))
    main_comment = str(entry.get("main_comment") or "").strip()
    if not path or not main_comment:
        return None
    raw_line = entry.get("line", 0)
    if isinstance(raw_line, bool):
        line = 0
    else:
        try:
            line = int(raw_line)
        except (TypeError, ValueError):
            line = 0
    return ReviewComment(
        path=path,
        line=line,
        side=_normalize_side(entry.get("side")),
        severity=_normalize_severity(entry.get("severity")),
        main_comment=main_comment,
        additional_info=str(entry.get("additional_info") or "").strip(),
    )


def _parse_review_comments(raw_comments: Any) -> tuple[ReviewComment, ...]:
    if not isinstance(raw_comments, list):
        return ()
    comments = [
        parsed
        for entry in raw_comments
        if (parsed := _parse_single_comment(entry)) is not None
    ]
    return tuple(comments)


def parse_review_payload(raw_text: str) -> ReviewPayload:
    """Parses and normalizes the agent's JSON review payload."""
    data = _extract_json_object(raw_text)

    raw_rec = str(data.get("recommendation") or "").strip().lower()
    recommendation = (
        raw_rec if raw_rec in RECOMMENDATION_LABELS else "needs_human_decision"
    )
    summary = str(data.get("summary") or "").strip()
    if not summary:
        summary = "Automated review completed without a top-level summary."

    return ReviewPayload(
        recommendation=recommendation,
        summary=summary,
        guidance_response=str(data.get("guidance_response") or "").strip(),
        human_attention_areas=_parse_attention_areas(data.get("human_attention_areas")),
        checks_run=_parse_checks_run(data.get("checks_run")),
        comments=_parse_review_comments(data.get("comments")),
    )


def _clean_plain_markdown(
    segment: str, *, prev_char: str = "", next_char: str = ""
) -> str:
    while True:
        updated = _DISALLOWED_HTML_RE.sub("", segment)
        updated = _MARKDOWN_IMAGE_RE.sub("", updated)
        if updated == segment:
            break
        segment = updated
    segment = _UNSAFE_LINK_SCHEME_RE.sub(r"\1blocked:", segment)

    def _wrap_mention(match: re.Match[str]) -> str:
        before = segment[match.start() - 1] if match.start() > 0 else prev_char
        after = segment[match.end()] if match.end() < len(segment) else next_char
        pre = " " if before == "`" else ""
        post = " " if after == "`" else ""
        return f"{pre}`@{match.group(1)}`{post}"

    return _MENTION_RE.sub(_wrap_mention, segment)


def sanitize_markdown(text: str) -> str:
    """Strips unsafe HTML/schemes and neutralizes `@mentions` outside code spans."""
    text = text.replace("\r\n", "\n").replace("\r", "\n")
    out: list[str] = []
    pos = 0
    for match in _CODE_SEGMENT_RE.finditer(text):
        prev_char = text[pos - 1] if pos > 0 else ""
        next_char = text[match.start()] if match.start() < len(text) else ""
        out.append(
            _clean_plain_markdown(
                text[pos : match.start()],
                prev_char=prev_char,
                next_char=next_char,
            )
        )
        out.append(match.group(0))
        pos = match.end()
    prev_char = text[pos - 1] if pos > 0 else ""
    out.append(_clean_plain_markdown(text[pos:], prev_char=prev_char))
    return "".join(out).strip()


def format_inline_comment_body(comment: ReviewComment) -> str:
    """Formats a single GitHub inline review comment body."""
    main = sanitize_markdown(comment.main_comment)
    sep = "\n\n" if _LEADING_FENCE_RE.match(main) else " "
    body = f"**[{comment.severity}]**{sep}{main}"
    if comment.additional_info:
        details = sanitize_markdown(comment.additional_info)
        body += (
            "\n\n<details>\n"
            "<summary>Additional context</summary>\n\n"
            f"{details}\n\n"
            "</details>"
        )
    return body


def partition_comments(
    comments: Sequence[ReviewComment],
    valid_diff_lines: Mapping[str, Mapping[str, set[int]]],
    max_inline: int = MAX_INLINE_COMMENTS,
) -> tuple[list[dict[str, Any]], list[ReviewComment]]:
    """Splits comments into diff-validated inline posts and summary-demoted notes."""
    prioritized = sorted(
        comments,
        key=lambda item: SEVERITY_ORDER.get(item.severity, 99),
    )
    inline: list[dict[str, Any]] = []
    demoted: list[ReviewComment] = []

    for comment in prioritized:
        file_sides = valid_diff_lines.get(comment.path)
        valid_lines = file_sides.get(comment.side, set()) if file_sides else set()
        if (
            comment.line > 0
            and comment.line in valid_lines
            and len(inline) < max_inline
        ):
            inline.append({
                "path": comment.path,
                "line": comment.line,
                "side": comment.side,
                "body": format_inline_comment_body(comment),
            })
        else:
            demoted.append(comment)

    return inline, demoted


def _format_checks_table(checks: Sequence[ReviewCheck]) -> str:
    rows = [
        "| Command | Status | Details |",
        "| :------ | :----- | :------ |",
    ]
    for check in checks:
        cmd = " ".join(check.command.splitlines()).replace("|", "\\|").replace("`", "'")
        status = sanitize_markdown(" ".join(check.status.splitlines())).replace(
            "|", "\\|"
        )
        details = sanitize_markdown(" ".join(check.details.splitlines())).replace(
            "|", "\\|"
        )
        rows.append(f"| `{cmd}` | {status} | {details} |")
    return "#### Sandbox verification\n\n" + "\n".join(rows)


def _format_demoted_findings(demoted_comments: Sequence[ReviewComment]) -> str:
    notes: list[str] = []
    for comment in demoted_comments:
        safe_path = " ".join(comment.path.splitlines()).replace("`", "'")
        loc = f"`{safe_path}:{comment.line}`" if comment.line > 0 else f"`{safe_path}`"
        main = sanitize_markdown(comment.main_comment)
        main_sep = "\n\n" if _LEADING_FENCE_RE.match(main) else " "
        entry = f"- **[{comment.severity}]** {loc}:{main_sep}{main}"
        if comment.additional_info:
            extra = sanitize_markdown(comment.additional_info)
            if _LEADING_FENCE_RE.match(extra):
                entry += f"\n\n{extra}"
            else:
                entry += f"\n  - {extra}"
        notes.append(entry)
    return (
        "<details>\n"
        f"<summary>Additional findings ({len(demoted_comments)})</summary>\n\n"
        + "\n".join(notes)
        + "\n\n</details>"
    )


def _format_review_footer(
    state: BotStateMarker,
    *,
    usage_summary: str,
    elapsed_seconds: float | None,
) -> str:
    meta_parts = [
        "<kbd>🤖 Automated review</kbd>",
        f"Round {state.round_number}",
        f"Model: `{state.model}`",
        f"Commit: `{state.head_sha[:7]}`",
    ]
    if usage_summary:
        meta_parts.append(usage_summary)
    if elapsed_seconds is not None:
        minutes, seconds = divmod(int(round(elapsed_seconds)), 60)
        meta_parts.append(f"Duration: {minutes}m {seconds:02d}s")
    return f"<sub>{' · '.join(meta_parts)}</sub>\n\n{format_bot_state_marker(state)}"


def _step_open_fence(
    line: str, active_char: str | None, active_len: int
) -> tuple[str | None, int]:
    if line.startswith("\t"):
        return active_char, active_len
    stripped = line.lstrip(" ")
    if len(line) - len(stripped) > 3:
        return active_char, active_len
    match = _LEADING_FENCE_RE.match(stripped)
    if not match:
        return active_char, active_len
    marker = match.group(0)
    rest = stripped[len(marker) :]
    if active_char is None:
        if marker[0] == "`" and "`" in rest:
            return None, 0
        return marker[0], len(marker)
    if marker[0] == active_char and len(marker) >= active_len and not rest.strip():
        return None, 0
    return active_char, active_len


def _open_fence_marker(text: str) -> str:
    active_char: str | None = None
    active_len = 0
    for line in text.splitlines():
        active_char, active_len = _step_open_fence(line, active_char, active_len)
    return (active_char * active_len) if active_char is not None else ""


def _truncate_review_content(content: str, footer_len: int) -> str:
    notice = "\n\n_(Review body truncated to fit GitHub's size limit.)_"
    max_content_chars = max(0, MAX_REVIEW_BODY_CHARS - footer_len - 2)
    if len(content) <= max_content_chars:
        return content
    budget = max(0, max_content_chars - len(notice))
    truncated = content[:budget].rstrip()
    for _ in range(3):
        fence = _open_fence_marker(truncated)
        closing = f"\n{fence}" if fence else ""
        probe = f"{truncated}\n{fence}" if fence else truncated
        probe = probe.replace("\r\n", "\n").replace("\r", "\n")
        plain = _CODE_SEGMENT_RE.sub("", probe)
        unclosed = max(0, plain.count("<details>") - plain.count("</details>"))
        closing += "\n\n</details>" * unclosed
        if len(truncated) + len(closing) <= budget:
            return truncated + closing + notice
        truncated = truncated[: max(0, budget - len(closing))].rstrip()
    return truncated + notice


def format_review_body(
    payload: ReviewPayload,
    demoted_comments: Sequence[ReviewComment],
    state: BotStateMarker,
    *,
    had_guidance: bool = False,
    usage_summary: str = "",
    elapsed_seconds: float | None = None,
    budget_truncated: bool = False,
) -> str:
    """Formats the top-level GitHub PR review summary body with state marker."""
    rec_label = RECOMMENDATION_LABELS.get(
        payload.recommendation, "Needs human decision"
    )
    sections: list[str] = [
        f"### A2UI Automated Code Review — Recommendation: {rec_label}",
        sanitize_markdown(payload.summary),
    ]

    if budget_truncated:
        sections.append(
            "> [!NOTE]\n"
            "> This review reached its token budget cap and summarized "
            "findings collected up to that point."
        )

    if had_guidance and payload.guidance_response:
        sections.append(
            "#### Response to reviewer guidance\n\n"
            f"{sanitize_markdown(payload.guidance_response)}"
        )

    if payload.human_attention_areas:
        bullets = "\n".join(
            sanitize_markdown(f"- {item}") for item in payload.human_attention_areas
        )
        sections.append(f"#### Areas requiring human attention\n\n{bullets}")

    if payload.checks_run:
        sections.append(_format_checks_table(payload.checks_run))

    if demoted_comments:
        sections.append(_format_demoted_findings(demoted_comments))

    footer = _format_review_footer(
        state, usage_summary=usage_summary, elapsed_seconds=elapsed_seconds
    )
    content = _truncate_review_content("\n\n".join(sections), len(footer))
    return f"{content}\n\n{footer}"


def submit_pr_review(
    github_client: ReviewPosterClient,
    *,
    owner: str,
    repo: str,
    pr_number: int,
    payload: ReviewPayload,
    valid_diff_lines: Mapping[str, Mapping[str, set[int]]],
    state: BotStateMarker,
    had_guidance: bool = False,
    usage_summary: str = "",
    elapsed_seconds: float | None = None,
    budget_truncated: bool = False,
) -> dict[str, Any]:
    """Submits a `COMMENT`-only PR review, falling back to summary-only on 422."""
    inline_comments, demoted_comments = partition_comments(
        payload.comments, valid_diff_lines
    )
    body = format_review_body(
        payload,
        demoted_comments,
        state,
        had_guidance=had_guidance,
        usage_summary=usage_summary,
        elapsed_seconds=elapsed_seconds,
        budget_truncated=budget_truncated,
    )
    api_path = f"/repos/{owner}/{repo}/pulls/{pr_number}/reviews"
    review_request: dict[str, Any] = {
        "commit_id": state.head_sha,
        "event": "COMMENT",
        "body": body,
    }
    if inline_comments:
        review_request["comments"] = inline_comments

    try:
        response = github_client.request_json("POST", api_path, review_request)
        return dict(response) if isinstance(response, Mapping) else {}
    except urllib.error.HTTPError as err:
        if err.code != 422 or not inline_comments:
            raise
        err_detail = ""
        try:
            err_detail = err.read().decode("utf-8", errors="replace").strip()[:500]
        except Exception:
            err_detail = ""
        print(
            "GitHub rejected inline review anchors with HTTP 422"
            f" ({err_detail or err}); retrying with all comments folded into the"
            " summary."
        )
        fallback_comments = sorted(
            payload.comments,
            key=lambda item: SEVERITY_ORDER.get(item.severity, 99),
        )
        fallback_body = format_review_body(
            payload,
            fallback_comments,
            state,
            had_guidance=had_guidance,
            usage_summary=usage_summary,
            elapsed_seconds=elapsed_seconds,
            budget_truncated=budget_truncated,
        )
        response = github_client.request_json(
            "POST",
            api_path,
            {
                "commit_id": state.head_sha,
                "event": "COMMENT",
                "body": fallback_body,
            },
        )
        return dict(response) if isinstance(response, Mapping) else {}

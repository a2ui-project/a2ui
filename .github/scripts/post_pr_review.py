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

TRUSTED_BOT_LOGINS: frozenset[str] = frozenset(
    {"github-actions[bot]", "a2ui-review-bot[bot]"}
)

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

_HUNK_HEADER_RE = re.compile(r"^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@")
_STATE_MARKER_RE = re.compile(r"<!--\s*a2ui-review-bot:v1\s+((?:(?!-->).)+?)\s*-->")
_STATE_KV_RE = re.compile(r"([a-z_]+)=([A-Za-z0-9._:/-]+)")
_FENCED_JSON_RE = re.compile(r"```(?:json)?\s*\n(.*?)\n```", re.IGNORECASE | re.DOTALL)
_DISALLOWED_HTML_RE = re.compile(
    r"</?(?:script|iframe|object|embed|img|svg|style|form|input|meta|link|base)\b[^>]*>",
    re.IGNORECASE,
)
_UNSAFE_LINK_SCHEME_RE = re.compile(
    r"(\[[^\]]*\]\(\s*)(?:javascript|vbscript|data):",
    re.IGNORECASE,
)
_MENTION_RE = re.compile(
    r"(?<![A-Za-z0-9_/.`])@([A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?(?:/[A-Za-z0-9._-]+)?)(?![A-Za-z0-9_/-])"
)
_CODE_SEGMENT_RE = re.compile(r"(```.*?```|`[^`\n]+`)", re.DOTALL)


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


def _extract_json_object(raw_text: str) -> dict[str, Any]:
    text = raw_text.strip()
    if not text:
        raise ValueError("Review output is empty.")

    try:
        parsed = json.loads(text)
        if isinstance(parsed, dict):
            return parsed
    except json.JSONDecodeError:
        pass

    fenced_blocks = _FENCED_JSON_RE.findall(text)
    for block in reversed(fenced_blocks):
        try:
            parsed = json.loads(block.strip())
            if isinstance(parsed, dict):
                return parsed
        except json.JSONDecodeError:
            continue

    # Final fallback: decode the last top-level JSON object embedded in prose.
    decoder = json.JSONDecoder()
    for start_idx in range(len(text) - 1, -1, -1):
        if text[start_idx] != "{":
            continue
        try:
            parsed, _ = decoder.raw_decode(text[start_idx:])
            if isinstance(parsed, dict) and (
                "recommendation" in parsed
                or "summary" in parsed
                or "comments" in parsed
            ):
                return parsed
        except json.JSONDecodeError:
            continue

    raise ValueError("Could not locate a valid review JSON object in agent output.")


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

    guidance_response = str(data.get("guidance_response") or "").strip()

    raw_attention = data.get("human_attention_areas")
    attention_items: list[str] = []
    if isinstance(raw_attention, list):
        for item in raw_attention:
            text = str(item).strip()
            if text:
                attention_items.append(text)

    raw_checks = data.get("checks_run")
    checks: list[ReviewCheck] = []
    if isinstance(raw_checks, list):
        for entry in raw_checks:
            if not isinstance(entry, Mapping):
                continue
            command = str(entry.get("command") or "").strip()
            if not command:
                continue
            status = str(entry.get("status") or "skipped").strip().lower()
            details = str(entry.get("details") or "").strip()
            checks.append(ReviewCheck(command=command, status=status, details=details))

    raw_comments = data.get("comments")
    comments: list[ReviewComment] = []
    if isinstance(raw_comments, list):
        for entry in raw_comments:
            if not isinstance(entry, Mapping):
                continue
            path = _normalize_repo_path(str(entry.get("path") or ""))
            main_comment = str(entry.get("main_comment") or "").strip()
            if not path or not main_comment:
                continue
            try:
                line = int(entry.get("line", 0))
            except (TypeError, ValueError):
                line = 0
            comments.append(
                ReviewComment(
                    path=path,
                    line=line,
                    side=_normalize_side(entry.get("side")),
                    severity=_normalize_severity(entry.get("severity")),
                    main_comment=main_comment,
                    additional_info=str(entry.get("additional_info") or "").strip(),
                )
            )

    return ReviewPayload(
        recommendation=recommendation,
        summary=summary,
        guidance_response=guidance_response,
        human_attention_areas=tuple(attention_items),
        checks_run=tuple(checks),
        comments=tuple(comments),
    )


def sanitize_markdown(text: str) -> str:
    """Strips unsafe HTML/schemes and neutralizes `@mentions` outside code spans."""
    cleaned = _DISALLOWED_HTML_RE.sub("", text)
    cleaned = _UNSAFE_LINK_SCHEME_RE.sub(r"\1blocked:", cleaned)

    parts = _CODE_SEGMENT_RE.split(cleaned)
    for idx in range(0, len(parts), 2):
        parts[idx] = _MENTION_RE.sub(r"`@\1`", parts[idx])
    return "".join(parts).strip()


def format_inline_comment_body(comment: ReviewComment) -> str:
    """Formats a single GitHub inline review comment body."""
    main = sanitize_markdown(comment.main_comment)
    body = f"**[{comment.severity}]** {main}"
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
            f"- {sanitize_markdown(item)}" for item in payload.human_attention_areas
        )
        sections.append(f"#### Areas requiring human attention\n\n{bullets}")

    if payload.checks_run:
        rows = [
            "| Command | Status | Details |",
            "| :------ | :----- | :------ |",
        ]
        for check in payload.checks_run:
            cmd = (
                " ".join(check.command.splitlines())
                .replace("|", "\\|")
                .replace("`", "'")
            )
            status = " ".join(check.status.splitlines()).replace("|", "\\|")
            details = " ".join(sanitize_markdown(check.details).splitlines()).replace(
                "|", "\\|"
            )
            rows.append(f"| `{cmd}` | {status} | {details} |")
        sections.append("#### Sandbox verification\n\n" + "\n".join(rows))

    if demoted_comments:
        notes: list[str] = []
        for comment in demoted_comments:
            loc = (
                f"`{comment.path}:{comment.line}`"
                if comment.line > 0
                else f"`{comment.path}`"
            )
            entry = (
                f"- **[{comment.severity}]** {loc}: "
                f"{sanitize_markdown(comment.main_comment)}"
            )
            if comment.additional_info:
                entry += f"\n  - {sanitize_markdown(comment.additional_info)}"
            notes.append(entry)
        sections.append(
            "<details>\n"
            f"<summary>Additional findings ({len(demoted_comments)})</summary>\n\n"
            + "\n".join(notes)
            + "\n\n</details>"
        )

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

    footer = f"<sub>{' · '.join(meta_parts)}</sub>\n\n{format_bot_state_marker(state)}"
    content = "\n\n".join(sections)
    max_content_chars = MAX_REVIEW_BODY_CHARS - len(footer) - 64
    if len(content) > max_content_chars:
        content = (
            content[:max_content_chars].rstrip()
            + "\n\n_(Review body truncated to fit GitHub's size limit.)_"
        )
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
        print(
            "GitHub rejected inline review anchors with HTTP 422; "
            "retrying with all comments folded into the summary."
        )
        fallback_body = format_review_body(
            payload,
            list(payload.comments),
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

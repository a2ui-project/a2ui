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

"""Unit tests for the A2UI PR code review pilot scripts."""

from __future__ import annotations

import io
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import MagicMock, patch
import urllib.error

SCRIPTS_DIR = Path(__file__).resolve().parents[1]
REPO_ROOT = Path(__file__).resolve().parents[3]
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

import antigravity_client as agc  # noqa: E402
import parse_review_command as prc  # noqa: E402
import post_pr_review as ppr  # noqa: E402
import run_pr_review as rpr  # noqa: E402


class TestParseReviewCommand(unittest.TestCase):

    def test_basic_trigger_defaults_to_hydrogen(self) -> None:
        cmd = prc.parse_review_command("/a2ui review")
        self.assertEqual(
            cmd,
            prc.ReviewCommand(model="gemini-4-hydrogen", fresh=False, guidance=""),
        )

    def test_single_line_guidance_with_apostrophe_and_quotes(self) -> None:
        cmd = prc.parse_review_command(
            '/a2ui review Focus on "Component" DX — don\'t ignore v0.9 compat'
        )
        assert cmd is not None
        self.assertEqual(cmd.model, "gemini-4-hydrogen")
        self.assertFalse(cmd.fresh)
        self.assertEqual(
            cmd.guidance,
            'Focus on "Component" DX — don\'t ignore v0.9 compat',
        )

    def test_multiline_guidance_and_flags(self) -> None:
        body = (
            "Context before trigger.\n\n"
            "/A2UI review --model carbon --fresh Check maintenance cost of foo.\n"
            "Also look closely at public API exports.\n"
        )
        cmd = prc.parse_review_command(body)
        assert cmd is not None
        self.assertEqual(cmd.model, "gemini-4-carbon")
        self.assertTrue(cmd.fresh)
        self.assertEqual(
            cmd.guidance,
            "Check maintenance cost of foo.\n\nAlso look closely at public API"
            " exports.",
        )

    def test_model_equals_syntax(self) -> None:
        cmd = prc.parse_review_command("/a2ui review --model=argon Check tests")
        assert cmd is not None
        self.assertEqual(cmd.model, "gemini-4-argon")
        self.assertEqual(cmd.guidance, "Check tests")

    def test_ignores_blockquote_and_fenced_code_blocks(self) -> None:
        body = (
            "> /a2ui review --model carbon\n"
            "quoted continuation line\n\n"
            "```markdown\n"
            "/a2ui review inside fence\n"
            "```\n\n"
            "~~~\n"
            "/a2ui review inside tilde fence\n"
            "~~~\n\n"
            "Mentioning /a2ui review mid-sentence should not trigger.\n"
        )
        self.assertIsNone(prc.parse_review_command(body))

    def test_multiline_guidance_with_crlf_line_endings(self) -> None:
        body = "/a2ui review Focus on DX\r\nCheck edge cases too.\r\n"
        cmd = prc.parse_review_command(body)
        assert cmd is not None
        self.assertEqual(cmd.guidance, "Focus on DX\n\nCheck edge cases too.")

    def test_invalid_model_raises(self) -> None:
        with self.assertRaises(prc.InvalidReviewCommandError):
            prc.parse_review_command("/a2ui review --model invalid-model")
        with self.assertRaises(prc.InvalidReviewCommandError):
            prc.parse_review_command("/a2ui review --model=")
        with self.assertRaises(prc.InvalidReviewCommandError):
            prc.parse_review_command("/a2ui review --model")

    def test_cli_writes_github_output(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            output_file = Path(tmpdir) / "github_output.txt"
            with patch.dict(
                os.environ,
                {
                    "COMMENT_BODY": "/a2ui review --model carbon Focus on DX",
                    "GITHUB_OUTPUT": str(output_file),
                },
                clear=True,
            ):
                prc.main()
            content = output_file.read_text(encoding="utf-8")
            self.assertIn("triggered=true\n", content)
            self.assertIn("model=gemini-4-carbon\n", content)
            self.assertIn("fresh=false\n", content)
            self.assertIn("error=\n", content)

    def test_cli_writes_error_and_untriggered_outputs(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            err_file = Path(tmpdir) / "err.txt"
            with patch.dict(
                os.environ,
                {
                    "COMMENT_BODY": "/a2ui review --model unknown",
                    "GITHUB_OUTPUT": str(err_file),
                },
                clear=True,
            ):
                prc.main()
            err_content = err_file.read_text(encoding="utf-8")
            self.assertIn("triggered=false\n", err_content)
            self.assertIn("Unsupported --model value", err_content)

            none_file = Path(tmpdir) / "none.txt"
            with patch.dict(
                os.environ,
                {
                    "COMMENT_BODY": "Just a regular comment.",
                    "GITHUB_OUTPUT": str(none_file),
                },
                clear=True,
            ):
                prc.main()
            none_content = none_file.read_text(encoding="utf-8")
            self.assertIn("triggered=false\n", none_content)
            self.assertIn("error=\n", none_content)


class TestPostPrReview(unittest.TestCase):

    def test_state_marker_round_trip_and_spoof_rejection(self) -> None:
        state = ppr.BotStateMarker(
            head_sha="abc1234567890",
            interaction_id="int_999",
            environment_id="env_777",
            model="gemini-4-hydrogen",
            round_number=2,
        )
        marker_text = ppr.format_bot_state_marker(state)
        self.assertEqual(ppr.parse_bot_state_marker(marker_text), state)

        spoofed_marker = ppr.format_bot_state_marker(
            ppr.BotStateMarker(
                head_sha="evilsha",
                interaction_id="evil_int",
                environment_id="evil_env",
                model="gemini-4-carbon",
                round_number=9,
            )
        )
        reviews = [
            {
                "id": 10,
                "submitted_at": "2026-11-30T00:00:00Z",
                "user": {"login": "github-actions[bot]", "type": "Bot"},
                "body": f"Review text\n\n{marker_text}",
            },
            {
                "id": 20,
                "submitted_at": "2026-11-30T01:00:00Z",
                "user": {"login": "external-user", "type": "User"},
                "body": f"Nice!\n\n{spoofed_marker}",
            },
        ]
        found = ppr.find_latest_bot_state(reviews)
        self.assertEqual(found, state)

    def test_parse_patch_valid_lines_tracks_left_and_right(self) -> None:
        patch_text = (
            "@@ -10,4 +10,5 @@ def foo():\n"
            " context_line()\n"
            "-removed_line()\n"
            "+added_line_1()\n"
            "+added_line_2()\n"
            " trailing_context()\n"
            "\\ No newline at end of file\n"
        )
        valid = ppr.parse_patch_valid_lines(patch_text)
        self.assertEqual(valid["LEFT"], {10, 11, 12})
        self.assertEqual(valid["RIGHT"], {10, 11, 12, 13})

    def test_parse_review_payload_from_fenced_markdown(self) -> None:
        raw = (
            "Here is my review:\n\n```json\n"
            + json.dumps({
                "recommendation": "approve_with_nits",
                "summary": "Looks solid overall.",
                "guidance_response": "Component DX is clean.",
                "human_attention_areas": ["New export in index.ts"],
                "checks_run": [{
                    "command": "pytest tests/test_a.py",
                    "status": "passed",
                    "details": "12 passed",
                }],
                "comments": [{
                    "path": "b/python/a2ui_core/foo.py",
                    "line": 12,
                    "side": "RIGHT",
                    "severity": "p1",
                    "main_comment": "Handle None input.",
                    "additional_info": "See callers in bar.py.",
                }],
            })
            + "\n```\n"
        )
        payload = ppr.parse_review_payload(raw)
        self.assertEqual(payload.recommendation, "approve_with_nits")
        self.assertEqual(len(payload.comments), 1)
        self.assertEqual(payload.comments[0].path, "python/a2ui_core/foo.py")
        self.assertEqual(payload.comments[0].severity, "P1")

    def test_normalize_repo_path_strips_at_most_one_diff_prefix(self) -> None:
        self.assertEqual(ppr._normalize_repo_path("a/b/file.py"), "b/file.py")
        self.assertEqual(ppr._normalize_repo_path("./a/b/file.py"), "b/file.py")
        self.assertEqual(ppr._normalize_repo_path("./b/file.py"), "file.py")
        self.assertEqual(ppr._normalize_repo_path("b/file.py"), "file.py")

    def test_sanitize_markdown_blocks_html_and_mentions_outside_code(
        self,
    ) -> None:
        text = (
            "Ping @maintainer and @org/team, keep `foo@bar.com` and "
            "`@a2ui/web_core`, strip <img src=x onerror=1><script>bad()</script> "
            "and [click](javascript:alert(1))."
        )
        sanitized = ppr.sanitize_markdown(text)
        self.assertIn("`@maintainer`", sanitized)
        self.assertIn("`@org/team`", sanitized)
        self.assertIn("`foo@bar.com`", sanitized)
        self.assertIn("`@a2ui/web_core`", sanitized)
        self.assertNotIn("<img", sanitized)
        self.assertNotIn("<script", sanitized)
        self.assertIn("(blocked:alert(1))", sanitized)

    def test_partition_comments_demotes_off_diff_and_overflow(self) -> None:
        valid_lines = {
            "a.py": {"LEFT": set(), "RIGHT": {5, 6}},
        }
        comments = [
            ppr.ReviewComment("a.py", 5, "RIGHT", "P2", "Minor"),
            ppr.ReviewComment("a.py", 6, "RIGHT", "P0", "Critical"),
            ppr.ReviewComment("a.py", 99, "RIGHT", "P1", "Off diff line"),
            ppr.ReviewComment("missing.py", 1, "RIGHT", "P1", "Other file"),
        ]
        inline, demoted = ppr.partition_comments(comments, valid_lines, max_inline=1)
        self.assertEqual(len(inline), 1)
        self.assertEqual(inline[0]["line"], 6)
        self.assertIn("**[P0]**", inline[0]["body"])
        self.assertEqual(len(demoted), 3)

    def test_format_review_body_preserves_state_marker_when_truncated(
        self,
    ) -> None:
        payload = ppr.ReviewPayload(
            recommendation="needs_human_decision",
            summary="x" * (ppr.MAX_REVIEW_BODY_CHARS + 5000),
            guidance_response="",
            human_attention_areas=(),
            checks_run=(),
            comments=(),
        )
        state = ppr.BotStateMarker(
            head_sha="abcdef1234567",
            interaction_id="int_trunc",
            environment_id="env_trunc",
            model="gemini-4-hydrogen",
            round_number=1,
        )
        body = ppr.format_review_body(payload, (), state)
        self.assertLessEqual(len(body), ppr.MAX_REVIEW_BODY_CHARS)
        self.assertEqual(ppr.parse_bot_state_marker(body), state)

    def test_submit_pr_review_retries_summary_only_on_422(self) -> None:
        client = MagicMock()
        err_422 = urllib.error.HTTPError(
            url="https://api.github.com/repos/o/r/pulls/1/reviews",
            code=422,
            msg="Unprocessable Entity",
            hdrs=None,  # type: ignore[arg-type]
            fp=io.BytesIO(b'{"message":"invalid line"}'),
        )
        client.request_json.side_effect = [err_422, {"id": 42}]

        payload = ppr.ReviewPayload(
            recommendation="request_changes",
            summary="Found an issue.",
            guidance_response="",
            human_attention_areas=("Public API change in foo.py",),
            checks_run=(),
            comments=(ppr.ReviewComment("foo.py", 10, "RIGHT", "P1", "Fix edge case"),),
        )
        state = ppr.BotStateMarker(
            head_sha="1234567890abcdef",
            interaction_id="int_1",
            environment_id="env_1",
            model="gemini-4-hydrogen",
            round_number=1,
        )
        result = ppr.submit_pr_review(
            client,
            owner="o",
            repo="r",
            pr_number=1,
            payload=payload,
            valid_diff_lines={"foo.py": {"LEFT": set(), "RIGHT": {10}}},
            state=state,
        )
        self.assertEqual(result, {"id": 42})
        self.assertEqual(client.request_json.call_count, 2)
        first_body = client.request_json.call_args_list[0].args[2]
        second_body = client.request_json.call_args_list[1].args[2]
        self.assertEqual(first_body["event"], "COMMENT")
        self.assertIn("comments", first_body)
        self.assertNotIn("comments", second_body)
        self.assertIn("Fix edge case", second_body["body"])

    def test_sanitize_markdown_blocks_escaped_backtick_mentions(self) -> None:
        sanitized = ppr.sanitize_markdown(r"Check \` @maintainer ` and \`@org/team`")
        self.assertIn("`@maintainer`", sanitized)
        self.assertIn("`@org/team`", sanitized)

    def test_sanitize_markdown_preserves_code_html_and_strips_comments(
        self,
    ) -> None:
        text = (
            'Use `<input type="text">` and `<svg></svg>`:\n'
            '```html\n<form><style>.a{}</style><img src="x"></form>\n```\n'
            "<!-- secret comment --> visible <!-- unclosed a2ui-review-bot:v1 env=evil"
        )
        sanitized = ppr.sanitize_markdown(text)
        self.assertIn('`<input type="text">`', sanitized)
        self.assertIn("`<svg></svg>`", sanitized)
        self.assertIn('<form><style>.a{}</style><img src="x"></form>', sanitized)
        self.assertNotIn("secret comment", sanitized)
        self.assertNotIn("unclosed", sanitized)
        self.assertIn("visible", sanitized)

    def test_parse_review_payload_rejects_non_review_json_and_decodes_prose(
        self,
    ) -> None:
        with self.assertRaises(ValueError):
            ppr.parse_review_payload('{"schema": "catalog"}')
        with self.assertRaises(ValueError):
            ppr.parse_review_payload('```json\n{"type": "object"}\n```')

        prose = (
            'Quoted schema: {"type": "object"}\n'
            'Final output: {"recommendation": "approve", "summary": "Ship it."}'
        )
        payload = ppr.parse_review_payload(prose)
        self.assertEqual(payload.recommendation, "approve")
        self.assertEqual(payload.summary, "Ship it.")

    def test_parse_and_format_sanitizes_check_status_and_demoted_path(
        self,
    ) -> None:
        raw = json.dumps({
            "recommendation": "approve",
            "summary": "Ok",
            "checks_run": [{
                "command": "pytest\n-q",
                "status": "passed @maintainer <script>x</script>",
                "details": "ok\nline2",
            }],
            "comments": [{
                "path": "foo` @evil\nbar.py",
                "line": 10,
                "side": "RIGHT",
                "severity": "P2",
                "main_comment": "Note",
            }],
        })
        payload = ppr.parse_review_payload(raw)
        self.assertEqual(payload.checks_run[0].status, "skipped")
        state = ppr.BotStateMarker("abc1234", "int_1", "env_1", "gemini-4-hydrogen", 1)
        body = ppr.format_review_body(payload, payload.comments, state)
        self.assertNotIn("@maintainer", body)
        self.assertNotIn("foo`", body)
        self.assertIn("`foo' @evil bar.py:10`", body)

    def test_format_review_body_closes_unclosed_details_on_truncation(
        self,
    ) -> None:
        huge_comment = ppr.ReviewComment(
            path="foo.py",
            line=10,
            side="RIGHT",
            severity="P1",
            main_comment="x" * (ppr.MAX_REVIEW_BODY_CHARS + 500),
        )
        payload = ppr.ReviewPayload(
            recommendation="request_changes",
            summary="Summary",
            guidance_response="",
            human_attention_areas=(),
            checks_run=(),
            comments=(huge_comment,),
        )
        state = ppr.BotStateMarker("abc1234", "int_1", "env_1", "gemini-4-hydrogen", 1)
        body = ppr.format_review_body(payload, (huge_comment,), state)
        self.assertLessEqual(len(body), ppr.MAX_REVIEW_BODY_CHARS)
        self.assertEqual(body.count("<details>"), body.count("</details>"))
        self.assertIn(
            "</details>\n\n_(Review body truncated to fit GitHub's size limit.)_",
            body,
        )
        self.assertEqual(ppr.parse_bot_state_marker(body), state)

    def test_submit_pr_review_reraises_non_422_and_empty_inline_422(
        self,
    ) -> None:
        state = ppr.BotStateMarker("abc1234", "int_1", "env_1", "gemini-4-hydrogen", 1)
        payload = ppr.ReviewPayload("approve", "Ok", "", (), (), ())
        for code in (500, 422):
            client = MagicMock()
            client.request_json.side_effect = urllib.error.HTTPError(
                url="https://api.github.com/repos/o/r/pulls/1/reviews",
                code=code,
                msg="Error",
                hdrs=None,  # type: ignore[arg-type]
                fp=io.BytesIO(b"{}"),
            )
            with self.assertRaises(urllib.error.HTTPError) as ctx:
                ppr.submit_pr_review(
                    client,
                    owner="o",
                    repo="r",
                    pr_number=1,
                    payload=payload,
                    valid_diff_lines={},
                    state=state,
                )
            self.assertEqual(ctx.exception.code, code)
            self.assertEqual(client.request_json.call_count, 1)


class TestGitHubClient(unittest.TestCase):

    @patch("time.sleep", return_value=None)
    @patch("urllib.request.urlopen")
    def test_get_retries_on_5xx_and_recovers(
        self, mock_urlopen: MagicMock, mock_sleep: MagicMock
    ) -> None:
        err_502 = urllib.error.HTTPError(
            url="https://api.github.com/repos/o/r",
            code=502,
            msg="Bad Gateway",
            hdrs=None,  # type: ignore[arg-type]
            fp=io.BytesIO(b""),
        )
        ok_resp = MagicMock()
        ok_resp.__enter__.return_value.read.return_value = b'{"ok": true}'
        mock_urlopen.side_effect = [err_502, ok_resp]

        gh = rpr.GitHubClient("tok")
        result = gh.request_json("GET", "/repos/o/r")
        self.assertEqual(result, {"ok": True})
        self.assertEqual(mock_urlopen.call_count, 2)
        mock_sleep.assert_called_once_with(1)

    @patch("time.sleep", return_value=None)
    @patch("urllib.request.urlopen")
    def test_post_does_not_retry_on_5xx_or_timeout(
        self, mock_urlopen: MagicMock, mock_sleep: MagicMock
    ) -> None:
        gh = rpr.GitHubClient("tok")
        mock_urlopen.side_effect = TimeoutError("read timed out")
        with self.assertRaises(TimeoutError):
            gh.request_json("POST", "/repos/o/r/pulls/1/reviews", {"event": "COMMENT"})
        self.assertEqual(mock_urlopen.call_count, 1)
        mock_sleep.assert_not_called()

        mock_urlopen.reset_mock()
        mock_urlopen.side_effect = urllib.error.HTTPError(
            url="https://api.github.com/repos/o/r/pulls/1/reviews",
            code=502,
            msg="Bad Gateway",
            hdrs=None,  # type: ignore[arg-type]
            fp=io.BytesIO(b""),
        )
        with self.assertRaises(urllib.error.HTTPError):
            gh.request_json("POST", "/repos/o/r/pulls/1/reviews", {"event": "COMMENT"})
        self.assertEqual(mock_urlopen.call_count, 1)
        mock_sleep.assert_not_called()

    @patch("time.sleep", return_value=None)
    @patch("urllib.request.urlopen")
    def test_get_does_not_retry_on_4xx_and_fails_after_timeout_retries(
        self, mock_urlopen: MagicMock, mock_sleep: MagicMock
    ) -> None:
        gh = rpr.GitHubClient("tok")
        mock_urlopen.side_effect = urllib.error.HTTPError(
            url="https://api.github.com/repos/o/r",
            code=404,
            msg="Not Found",
            hdrs=None,  # type: ignore[arg-type]
            fp=io.BytesIO(b""),
        )
        with self.assertRaises(urllib.error.HTTPError):
            gh.request_json("GET", "/repos/o/r")
        self.assertEqual(mock_urlopen.call_count, 1)

        mock_urlopen.reset_mock()
        mock_urlopen.side_effect = TimeoutError("timed out")
        with self.assertRaises(TimeoutError):
            gh.request_json("GET", "/repos/o/r")
        self.assertEqual(mock_urlopen.call_count, 3)
        self.assertEqual(mock_sleep.call_count, 2)

    def test_list_paginated_stops_on_short_page_and_respects_max_pages(
        self,
    ) -> None:
        gh = rpr.GitHubClient("tok")
        with patch.object(
            gh,
            "request_json",
            side_effect=[[{"id": i} for i in range(100)], [{"id": 100}]],
        ) as mock_req:
            items = gh.list_paginated(
                "/repos/o/r/pulls/1/comments?sort=created", max_pages=5
            )
        self.assertEqual(len(items), 101)
        self.assertEqual(mock_req.call_count, 2)
        self.assertIn(
            "?sort=created&per_page=100&page=1", mock_req.call_args_list[0].args[1]
        )


class TestPollInteraction(unittest.TestCase):

    @patch("time.sleep", return_value=None)
    def test_poll_interaction_recovers_fails_fast_and_cancels_on_timeout(
        self, mock_sleep: MagicMock
    ) -> None:
        client = MagicMock()
        queued = MagicMock(id="int_1", status="queued")
        done = MagicMock(id="int_1", status="completed")
        client.interactions.get.side_effect = [RuntimeError("500"), done]
        result = agc.poll_interaction(client, queued, max_attempts=5)
        self.assertEqual(result.status, "completed")
        self.assertEqual(mock_sleep.call_count, 2)

        client_fail = MagicMock()
        client_fail.interactions.get.side_effect = RuntimeError("500")
        with self.assertRaisesRegex(RuntimeError, "3 consecutive times"):
            agc.poll_interaction(
                client_fail, queued, max_attempts=5, max_consecutive_errors=3
            )

        client_timeout = MagicMock()
        client_timeout.interactions.get.return_value = queued
        with self.assertRaises(TimeoutError):
            agc.poll_interaction(client_timeout, queued, max_attempts=1)
        client_timeout.interactions.cancel.assert_called_once_with(id="int_1")


class TestRunPrReview(unittest.TestCase):

    def test_collect_trusted_skill_sources_loads_repo_skills_under_limit(
        self,
    ) -> None:
        sources = rpr.collect_trusted_skill_sources(REPO_ROOT)
        targets = {s["target"] for s in sources}
        self.assertIn(".agents/AGENTS.md", targets)
        self.assertIn(".agents/skills/a2ui-pr-review/SKILL.md", targets)
        self.assertIn(".agents/skills/coding-principles/SKILL.md", targets)
        total_bytes = sum(len(s["content"].encode("utf-8")) for s in sources)
        self.assertLess(total_bytes, rpr.MAX_INLINE_TOTAL_BYTES)

    @patch("time.sleep", return_value=None)
    @patch.dict(
        os.environ,
        {
            "GEMINI_API_KEY": "fake-gemini-key",
            "GITHUB_TOKEN": "fake-gh-token",
            "GITHUB_REPOSITORY": "a2ui-project/a2ui",
            "PR_NUMBER": "123",
            "COMMENT_BODY": "/a2ui review Focus on Component DX",
            "COMMENT_AUTHOR": "maintainer",
            "DEFAULT_REVIEW_MODEL": "gemini-4-hydrogen",
        },
        clear=True,
    )
    def test_end_to_end_fresh_review_has_no_tokens_in_sandbox(
        self, mock_sleep: MagicMock
    ) -> None:
        mock_genai = MagicMock()
        mock_client = MagicMock()
        mock_genai.Client.return_value = mock_client

        review_json = json.dumps({
            "recommendation": "approve",
            "summary": "Clean change.",
            "guidance_response": "Defining a new Component is ergonomic.",
            "human_attention_areas": ["Adds public Component export"],
            "checks_run": [],
            "comments": [{
                "path": "python/demo.py",
                "line": 2,
                "side": "RIGHT",
                "severity": "Nit",
                "main_comment": "Prefer explicit type alias.",
                "additional_info": "",
            }],
        })

        mock_queued = MagicMock(
            id="int_100", status="in_progress", environment_id="env_200"
        )
        mock_done = MagicMock(
            id="int_100",
            status="completed",
            environment_id="env_200",
            output_text="",
            usage=MagicMock(total_tokens=42000),
        )
        mock_client.interactions.create.return_value = mock_queued
        mock_client.interactions.get.return_value = mock_done
        mock_client.environments.files.download.return_value = review_json.encode(
            "utf-8"
        )

        mock_google = MagicMock()
        mock_google.genai = mock_genai

        posted_payloads: list[dict[str, object]] = []

        class FakeGitHubClient:

            def __init__(self, token: str) -> None:
                self.token = token

            def request_json(
                self,
                method: str,
                path: str,
                payload: dict[str, object] | None = None,
            ) -> object:
                if method == "POST" and path.endswith("/reviews"):
                    assert payload is not None
                    posted_payloads.append(payload)
                    return {"id": 999}
                if path.endswith("/pulls/123"):
                    return {
                        "number": 123,
                        "title": "Add Component helper",
                        "body": "PR description",
                        "state": "open",
                        "draft": False,
                        "user": {"login": "external-contributor"},
                        "base": {"ref": "main", "sha": "base1111111"},
                        "head": {
                            "ref": "feat-comp",
                            "sha": "head2222222",
                            "repo": {"full_name": "external/a2ui"},
                        },
                        "changed_files": 1,
                        "additions": 3,
                        "deletions": 0,
                    }
                if "check-runs" in path:
                    return {"check_runs": []}
                return {}

            def request_text(self, path: str, *, accept: str) -> str:
                return "@@ -1,1 +1,2 @@\n x = 1\n+y = 2\n"

            def list_paginated(
                self, path: str, *, max_pages: int = 3
            ) -> list[dict[str, object]]:
                if path.endswith("/files"):
                    return [{
                        "filename": "python/demo.py",
                        "status": "modified",
                        "additions": 1,
                        "deletions": 0,
                        "patch": "@@ -1,1 +1,2 @@\n x = 1\n+y = 2\n",
                    }]
                return []

        with (
            patch.object(rpr, "GitHubClient", FakeGitHubClient),
            patch.dict(
                sys.modules, {"google": mock_google, "google.genai": mock_genai}
            ),
        ):
            rpr.run_pr_review()

        mock_genai.Client.assert_called_once_with(
            api_key="fake-gemini-key", http_options={"api_version": "v1beta"}
        )
        create_kwargs = mock_client.interactions.create.call_args.kwargs
        self.assertEqual(create_kwargs["agent"], "antigravity-preview-09-2026")
        self.assertEqual(create_kwargs["agent_config"]["model"], "gemini-4-hydrogen")
        self.assertTrue(create_kwargs["background"])
        self.assertTrue(create_kwargs["store"])
        self.assertIn("Focus on Component DX", create_kwargs["input"])

        # Verify zero credentials are passed into the remote sandbox allowlist.
        allowlist = create_kwargs["environment"]["network"]["allowlist"]
        for entry in allowlist:
            self.assertNotIn("transform", entry)
            self.assertNotIn("credential", entry)
        serialized_env = json.dumps(create_kwargs["environment"])
        self.assertNotIn("fake-gh-token", serialized_env)
        self.assertNotIn("fake-gemini-key", serialized_env)

        self.assertEqual(len(posted_payloads), 1)
        posted = posted_payloads[0]
        self.assertEqual(posted["event"], "COMMENT")
        self.assertEqual(posted["commit_id"], "head2222222")
        self.assertIn("Defining a new Component is ergonomic.", str(posted["body"]))
        self.assertIn("a2ui-review-bot:v1", str(posted["body"]))
        mock_sleep.assert_called_once_with(rpr.POLL_INTERVAL_SECONDS)

    @patch("time.sleep", return_value=None)
    @patch.dict(
        os.environ,
        {
            "GEMINI_API_KEY": "fake-gemini-key",
            "GITHUB_TOKEN": "fake-gh-token",
            "GITHUB_REPOSITORY": "a2ui-project/a2ui",
            "PR_NUMBER": "123",
            "COMMENT_BODY": "/a2ui review",
            "COMMENT_AUTHOR": "maintainer",
        },
        clear=True,
    )
    def test_round_two_resumes_existing_environment(
        self, mock_sleep: MagicMock
    ) -> None:
        mock_genai = MagicMock()
        mock_client = MagicMock()
        mock_genai.Client.return_value = mock_client

        mock_client.environments.get.return_value = MagicMock(status="offline")
        mock_done = MagicMock(
            id="int_round2",
            status="completed",
            environment_id="env_round1",
            output_text=json.dumps({
                "recommendation": "approve",
                "summary": "All prior comments resolved.",
                "guidance_response": "",
                "human_attention_areas": [],
                "checks_run": [],
                "comments": [],
            }),
            usage=MagicMock(total_tokens=15000),
        )
        mock_client.interactions.create.return_value = mock_done
        # Empty workspace/review.json (cleared at resume start) falls back to output_text.
        mock_client.environments.files.download.return_value = b""

        mock_google = MagicMock()
        mock_google.genai = mock_genai

        prior_marker = ppr.format_bot_state_marker(
            ppr.BotStateMarker(
                head_sha="oldsha111",
                interaction_id="int_round1",
                environment_id="env_round1",
                model="gemini-4-hydrogen",
                round_number=1,
            )
        )
        posted_payloads: list[dict[str, object]] = []

        class FakeGitHubClient:

            def __init__(self, token: str) -> None:
                self.token = token

            def request_json(
                self,
                method: str,
                path: str,
                payload: dict[str, object] | None = None,
            ) -> object:
                if method == "POST" and path.endswith("/reviews"):
                    assert payload is not None
                    posted_payloads.append(payload)
                    return {"id": 1000}
                if path.endswith("/pulls/123"):
                    return {
                        "number": 123,
                        "title": "Fix review items",
                        "body": "",
                        "state": "open",
                        "draft": False,
                        "user": {"login": "dev"},
                        "base": {"ref": "main", "sha": "base111"},
                        "head": {"ref": "fix", "sha": "newsha222", "repo": {}},
                        "changed_files": 0,
                        "additions": 0,
                        "deletions": 0,
                    }
                return {"check_runs": []}

            def request_text(self, path: str, *, accept: str) -> str:
                return ""

            def list_paginated(
                self, path: str, *, max_pages: int = 3
            ) -> list[dict[str, object]]:
                if path.endswith("/reviews"):
                    return [{
                        "id": 50,
                        "submitted_at": "2026-11-30T00:00:00Z",
                        "user": {
                            "login": "github-actions[bot]",
                            "type": "Bot",
                        },
                        "body": f"Round 1\n\n{prior_marker}",
                    }]
                return []

        with (
            patch.object(rpr, "GitHubClient", FakeGitHubClient),
            patch.dict(
                sys.modules, {"google": mock_google, "google.genai": mock_genai}
            ),
        ):
            rpr.run_pr_review()

        create_kwargs = mock_client.interactions.create.call_args.kwargs
        self.assertEqual(create_kwargs["previous_interaction_id"], "int_round1")
        self.assertEqual(create_kwargs["environment"], "env_round1")
        self.assertEqual(mock_client.environments.files.upload.call_count, 5)
        uploaded_paths = [
            call.kwargs["path"]
            for call in mock_client.environments.files.upload.call_args_list
        ]
        self.assertIn("workspace/review.json", uploaded_paths)
        self.assertIn("round=2", str(posted_payloads[0]["body"]))
        mock_sleep.assert_not_called()

    def test_try_download_review_json_ignores_empty_content(self) -> None:
        client = MagicMock()
        client.environments.files.download.return_value = b"   \n"
        self.assertIsNone(rpr._try_download_review_json(client, "env_1"))
        client.environments.files.download.return_value = "   "
        self.assertIsNone(rpr._try_download_review_json(client, "env_1"))

    def test_try_resume_environment_fallbacks(self) -> None:
        state = ppr.BotStateMarker("sha", "int_1", "env_1", "gemini-4-hydrogen", 1)
        client_deleted = MagicMock()
        client_deleted.environments.get.return_value = MagicMock(status="deleted")
        self.assertFalse(rpr._try_resume_environment(client_deleted, state, {}))

        client_err = MagicMock()
        client_err.environments.get.return_value = MagicMock(status="offline")
        client_err.environments.files.upload.side_effect = RuntimeError("boom")
        self.assertFalse(
            rpr._try_resume_environment(
                client_err, state, {"workspace/pr_context/metadata.json": "{}"}
            )
        )

    def test_round_two_starts_fresh_when_model_changes(self) -> None:
        prior_state = ppr.BotStateMarker(
            "oldsha", "int_1", "env_1", "gemini-4-hydrogen", 1
        )
        config = rpr._ReviewConfig(
            api_key="k",
            gh_token="t",
            repo_full_name="a2ui-project/a2ui",
            owner="a2ui-project",
            repo="a2ui",
            pr_number=1,
            comment_body="/a2ui review --model carbon",
            comment_author="dev",
            default_model="gemini-4-hydrogen",
            max_total_tokens=600_000,
        )
        pr_ctx = rpr._PrContext(
            pr_data={},
            head_sha="newsha",
            base_sha="basesha",
            pr_files=[],
            valid_diff_lines={},
            diff_text="",
            reviews=[],
            review_comments=[],
            check_runs=[],
        )
        command = prc.ReviewCommand("gemini-4-carbon", False, "")
        client = MagicMock()
        client.interactions.create.return_value = MagicMock(id="int_fresh")
        self.assertFalse(rpr._can_resume_prior_session(prior_state, command))
        interaction, resumed = rpr._launch_or_resume_interaction(
            client,
            config=config,
            pr_context=pr_ctx,
            command=command,
            prior_state=prior_state,
            context_files={},
        )
        self.assertFalse(resumed)
        self.assertEqual(interaction.id, "int_fresh")
        client.environments.get.assert_not_called()
        create_kwargs = client.interactions.create.call_args.kwargs
        self.assertNotIn("previous_interaction_id", create_kwargs)
        self.assertEqual(create_kwargs["agent_config"]["model"], "gemini-4-carbon")

    def test_fetch_pr_context_uses_deep_review_pagination_and_desc_comments(
        self,
    ) -> None:
        gh = MagicMock()
        gh.request_json.side_effect = [
            {
                "number": 9,
                "base": {"ref": "main", "sha": "b1"},
                "head": {"ref": "feat", "sha": "h1", "repo": {}},
            },
            {"check_runs": []},
        ]
        gh.request_text.return_value = ""
        gh.list_paginated.side_effect = [
            [],
            [{"id": 1}],
            [{"id": 20}, {"id": 10}],
        ]
        config = rpr._ReviewConfig(
            api_key="k",
            gh_token="t",
            repo_full_name="o/r",
            owner="o",
            repo="r",
            pr_number=9,
            comment_body="/a2ui review",
            comment_author="m",
            default_model="gemini-4-hydrogen",
            max_total_tokens=600_000,
        )
        ctx = rpr._fetch_pr_context(gh, config)
        reviews_call = gh.list_paginated.call_args_list[1]
        comments_call = gh.list_paginated.call_args_list[2]
        self.assertEqual(reviews_call.kwargs["max_pages"], 10)
        self.assertIn("sort=created&direction=desc", comments_call.args[0])
        self.assertEqual(comments_call.kwargs["max_pages"], 1)
        self.assertEqual([c["id"] for c in ctx.review_comments], [10, 20])

    @patch("time.sleep", return_value=None)
    def test_incomplete_wrapup_recovers_malformed_json_and_checks_status(
        self, mock_sleep: MagicMock
    ) -> None:
        valid_json = json.dumps({"recommendation": "approve", "summary": "Wrapped up."})
        client = MagicMock()
        client.environments.files.download.side_effect = [
            b'{"recommendation": "approve", ',
            valid_json.encode("utf-8"),
        ]
        incomplete_main = MagicMock(id="int_main", status="incomplete", output_text="")
        wrapup_done = MagicMock(id="int_wrap", status="completed", output_text="")
        client.interactions.create.return_value = wrapup_done

        final_int, payload = rpr._collect_review_payload(
            client,
            env_id="env_1",
            interaction=incomplete_main,
            model="gemini-4-hydrogen",
            budget_truncated=True,
        )
        self.assertEqual(final_int.id, "int_wrap")
        self.assertEqual(payload.summary, "Wrapped up.")

        client_failed = MagicMock()
        client_failed.environments.files.download.return_value = b""
        client_failed.interactions.create.return_value = MagicMock(
            id="int_wrap_fail", status="failed", output_text=""
        )
        with self.assertRaisesRegex(RuntimeError, "Wrap-up interaction ended"):
            rpr._collect_review_payload(
                client_failed,
                env_id="env_1",
                interaction=incomplete_main,
                model="gemini-4-hydrogen",
                budget_truncated=True,
            )

    def test_http_406_and_large_diff_fallbacks(self) -> None:
        gh = MagicMock()
        gh.request_text.side_effect = urllib.error.HTTPError(
            url="https://api.github.com/repos/o/r/pulls/1",
            code=406,
            msg="Not Acceptable",
            hdrs=None,  # type: ignore[arg-type]
            fp=io.BytesIO(b""),
        )
        fallback = rpr._fetch_pr_diff(gh, "o", "r", 1, "base123", "head456")
        self.assertIn("HTTP 406", fallback)
        self.assertIn("git -C /workspace/repo diff base123...head456", fallback)

        huge_diff = "a" * (rpr.MAX_INLINE_DIFF_BYTES + 10)
        truncated = rpr._format_diff_context(huge_diff, "base123", "head456")
        self.assertIn("exceeds", truncated)
        self.assertIn("git -C /workspace/repo diff base123...head456", truncated)


if __name__ == "__main__":
    unittest.main()

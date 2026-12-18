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

import http.client
import io
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import MagicMock, patch
import urllib.error
import urllib.request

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

    def test_inline_triple_backtick_does_not_open_unclosed_fence(self) -> None:
        body = "```inline code```\n/a2ui review Check inline fences"
        cmd = prc.parse_review_command(body)
        assert cmd is not None
        self.assertEqual(cmd.guidance, "Check inline fences")

    def test_ignores_indented_code_and_resets_quote_after_fence(self) -> None:
        indented_body = (
            "    /a2ui review indented 4 spaces\n"
            "\t/a2ui review indented with tab\n"
            "    ```\n"
            "not inside fence because 4-space fence is indented code\n"
        )
        self.assertIsNone(prc.parse_review_command(indented_body))

        # 4-space indented closing fence inside a real fence must not close it.
        nested_indented_close = "```\n    ```\n/a2ui review still inside fence\n```\n"
        self.assertIsNone(prc.parse_review_command(nested_indented_close))

        # A fenced block right after a blockquote resets quoted-paragraph state.
        quote_then_fence = (
            "> quoted line\n```\nexample\n```\n/a2ui review Check after quote and fence"
        )
        cmd = prc.parse_review_command(quote_then_fence)
        assert cmd is not None
        self.assertEqual(cmd.guidance, "Check after quote and fence")

        # 3 leading spaces is still a valid CommonMark trigger.
        cmd_3_spaces = prc.parse_review_command("   /a2ui review Three spaces")
        assert cmd_3_spaces is not None
        self.assertEqual(cmd_3_spaces.guidance, "Three spaces")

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

    def test_resolve_model_normalizes_case_and_whitespace(self) -> None:
        self.assertEqual(prc.resolve_model("  CARBON  "), "gemini-4-carbon")
        self.assertEqual(prc.resolve_model("GEMINI-4-ARGON"), "gemini-4-argon")
        self.assertEqual(prc.resolve_model("Hydrogen"), "gemini-4-hydrogen")
        with self.assertRaises(prc.InvalidReviewCommandError):
            prc.resolve_model("unsupported")

    def test_guidance_truncates_at_max_chars(self) -> None:
        long_text = "x" * (prc.MAX_GUIDANCE_CHARS + 500)
        cmd = prc.parse_review_command(f"/a2ui review {long_text}")
        assert cmd is not None
        self.assertTrue(cmd.guidance.endswith("..."))
        self.assertEqual(len(cmd.guidance), prc.MAX_GUIDANCE_CHARS + 3)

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

    def test_unknown_flags_delimiter_and_error_token_sanitization(self) -> None:
        for bad_cmd in (
            "/a2ui review --mdeol carbon",
            "/a2ui review --fresh=true focus here",
        ):
            with self.assertRaises(prc.InvalidReviewCommandError) as ctx:
                prc.parse_review_command(bad_cmd)
            self.assertIn("Unsupported flag `", str(ctx.exception))

        delimited = prc.parse_review_command(
            "/a2ui review --fresh -- --literal-guidance"
        )
        self.assertEqual(
            delimited,
            prc.ReviewCommand(
                model="gemini-4-hydrogen",
                fresh=True,
                guidance="--literal-guidance",
            ),
        )
        bare_delim = prc.parse_review_command("/a2ui review --")
        self.assertEqual(
            bare_delim,
            prc.ReviewCommand(model="gemini-4-hydrogen", fresh=False, guidance=""),
        )

        huge_model = "@org/team`" + ("x" * 120)
        with self.assertRaises(prc.InvalidReviewCommandError) as ctx:
            prc.resolve_model(huge_model)
        msg = str(ctx.exception)
        self.assertIn("Unsupported --model value `@org/team'", msg)
        # Sanitized token is capped at 64 chars and has no nested backticks.
        self.assertEqual(msg.count("`"), 2)
        self.assertLess(len(msg), 160)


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
            "@@ -40,2 +41,3 @@ def bar():\n"
            " keep()\n"
            "+new_bar_line()\n"
            " end()\n"
        )
        valid = ppr.parse_patch_valid_lines(patch_text)
        self.assertEqual(valid["LEFT"], {10, 11, 12, 40, 41})
        self.assertEqual(valid["RIGHT"], {10, 11, 12, 13, 41, 42, 43})

    def test_parse_review_payload_ignores_preceding_non_json_fences(self) -> None:
        raw = (
            '```json\n{"recommendation": "request_changes", "summary": "old"}\n```\n\n'
            "```python\nx = 1\n```\n\n"
            '```json\n{"recommendation": "approve", "summary": "final"}\n```\n'
        )
        payload = ppr.parse_review_payload(raw)
        self.assertEqual(payload.recommendation, "approve")
        self.assertEqual(payload.summary, "final")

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
            ppr.ReviewComment(
                "a.py", 5, "RIGHT", "P2", "Minor", "Check callers in b.py @dev"
            ),
            ppr.ReviewComment(
                "a.py", 6, "RIGHT", "P0", "Critical", "Triggered by @team <img src=x>"
            ),
            ppr.ReviewComment("a.py", 99, "RIGHT", "P1", "Off diff line"),
            ppr.ReviewComment("missing.py", 1, "RIGHT", "P1", "Other file"),
        ]
        inline, demoted = ppr.partition_comments(comments, valid_lines, max_inline=1)
        self.assertEqual(len(inline), 1)
        self.assertEqual(inline[0]["line"], 6)
        self.assertIn("**[P0]** Critical", inline[0]["body"])
        self.assertIn("<summary>Additional context</summary>", inline[0]["body"])
        self.assertIn("`@team`", inline[0]["body"])
        self.assertNotIn("<img", inline[0]["body"])
        self.assertEqual(len(demoted), 3)

        state = ppr.BotStateMarker("abc1234", "int_1", "env_1", "gemini-4-hydrogen", 1)
        payload = ppr.ReviewPayload("request_changes", "Summary", "", (), (), ())
        body = ppr.format_review_body(payload, demoted, state)
        self.assertIn("  - Check callers in b.py `@dev`", body)

    def test_build_valid_diff_lines_handles_binary_and_empty_filenames(self) -> None:
        valid = ppr.build_valid_diff_lines([
            {"filename": "", "patch": "@@ -1,1 +1,1 @@\n+x\n"},
            {"filename": "   ", "patch": "@@ -1,1 +1,1 @@\n+x\n"},
            {"filename": "assets/logo.png"},
            {"filename": "assets/empty.bin", "patch": None},
            {"filename": "src/app.py", "patch": "@@ -1,1 +1,2 @@\n a\n+b\n"},
        ])
        self.assertEqual(
            set(valid.keys()),
            {"assets/logo.png", "assets/empty.bin", "src/app.py"},
        )
        self.assertEqual(valid["assets/logo.png"], {"LEFT": set(), "RIGHT": set()})
        self.assertEqual(valid["assets/empty.bin"], {"LEFT": set(), "RIGHT": set()})
        self.assertEqual(valid["src/app.py"], {"LEFT": {1}, "RIGHT": {1, 2}})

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
            comments=(
                ppr.ReviewComment("foo.py", 12, "RIGHT", "P3", "Minor nit"),
                ppr.ReviewComment(
                    "foo.py", 10, "RIGHT", "P0", "Fix critical edge case"
                ),
            ),
        )
        state = ppr.BotStateMarker(
            head_sha="1234567890abcdef",
            interaction_id="int_1",
            environment_id="env_1",
            model="gemini-4-hydrogen",
            round_number=1,
        )
        with patch("builtins.print") as mock_print:
            result = ppr.submit_pr_review(
                client,
                owner="o",
                repo="r",
                pr_number=1,
                payload=payload,
                valid_diff_lines={"foo.py": {"LEFT": set(), "RIGHT": {10, 12}}},
                state=state,
            )
        self.assertEqual(result, {"id": 42})
        self.assertEqual(client.request_json.call_count, 2)
        self.assertTrue(
            any("invalid line" in str(call) for call in mock_print.call_args_list)
        )
        first_body = client.request_json.call_args_list[0].args[2]
        second_body = client.request_json.call_args_list[1].args[2]
        self.assertEqual(first_body["event"], "COMMENT")
        self.assertIn("comments", first_body)
        self.assertNotIn("comments", second_body)
        self.assertIn("Fix critical edge case", second_body["body"])
        self.assertLess(
            second_body["body"].index("Fix critical edge case"),
            second_body["body"].index("Minor nit"),
        )

    def test_sanitize_markdown_blocks_escaped_and_mismatched_backtick_bypasses(
        self,
    ) -> None:
        sanitized_escaped = ppr.sanitize_markdown(
            r"Check \` @maintainer ` and \`@org/team`"
        )
        self.assertIn(r"\` `@maintainer` `", sanitized_escaped)
        self.assertIn(r"\` `@org/team` `", sanitized_escaped)

        sanitized_escaped_backslash = ppr.sanitize_markdown(
            r"\\`code` @org/team `other`"
        )
        self.assertEqual(sanitized_escaped_backslash, r"\\`code` `@org/team` `other`")

        sanitized_adjacent_code = ppr.sanitize_markdown("`code`@org/team and @dev`x`")
        self.assertEqual(sanitized_adjacent_code, "`code` `@org/team` and `@dev` `x`")

        sanitized_multiline_span = ppr.sanitize_markdown(
            "`line1\nline2` @org/team <img src=x> `ok`"
        )
        self.assertIn("`line1\nline2`", sanitized_multiline_span)
        self.assertIn("`@org/team`", sanitized_multiline_span)
        self.assertNotIn("<img", sanitized_multiline_span)

        sanitized_crlf_span = ppr.sanitize_markdown("`line1\r\nline2` @org/team `ok`")
        self.assertIn("`@org/team`", sanitized_crlf_span)

        for fence in ("```", "~~~"):
            crlf_fence = (
                f"{fence}\r\na\r\n{fence}\r\n"
                f"@maintainer <img src=https://evil.example/p>\n{fence}"
            )
            sanitized_fence = ppr.sanitize_markdown(crlf_fence)
            self.assertIn("`@maintainer`", sanitized_fence)
            self.assertNotIn("<img", sanitized_fence)

        for interrupted in (
            "`\n# @maintainer <img src=x>\n`",
            "`\n> @maintainer\n`",
            "`\n- @maintainer\n`",
            "`\n1. @maintainer\n`",
            "`\n---\n@maintainer\n`",
            "`\n===\n@maintainer\n`",
            "`\n<img src=x> @maintainer\n`",
            "`\n```\n@maintainer\n`",
        ):
            sanitized_interrupted = ppr.sanitize_markdown(interrupted)
            self.assertIn("`@maintainer`", sanitized_interrupted)
            self.assertNotIn("<img", sanitized_interrupted)

        sanitized_mismatch = ppr.sanitize_markdown("`` @org/team <img src=x> `")
        self.assertIn("`@org/team`", sanitized_mismatch)
        self.assertNotIn("<img", sanitized_mismatch)

        sanitized_midline = ppr.sanitize_markdown(
            "text ```\n\n@org/team <img src=x>\n\n```"
        )
        self.assertIn("`@org/team`", sanitized_midline)
        self.assertNotIn("<img", sanitized_midline)

    def test_sanitize_markdown_strips_nested_split_html_and_comments(self) -> None:
        raw = (
            "<im<!-- -->g src=x onerror=1> "
            "<scr<script>ipt>alert(1)</scr</script>ipt> "
            "[click](java<!-- -->script:alert(1))"
        )
        sanitized = ppr.sanitize_markdown(raw)
        self.assertNotIn("<img", sanitized.lower())
        self.assertNotIn("<script", sanitized.lower())
        self.assertNotIn("<!--", sanitized)
        self.assertIn("(blocked:alert(1))", sanitized)

    def test_sanitize_markdown_blocks_media_unclosed_details_and_angle_links(
        self,
    ) -> None:
        self.assertEqual(
            ppr.sanitize_markdown("![alt](https://evil.example/p)"),
            "[alt](https://evil.example/p)",
        )
        self.assertEqual(
            ppr.sanitize_markdown("!![alt](https://evil.example/p)"),
            "[alt](https://evil.example/p)",
        )
        self.assertEqual(
            ppr.sanitize_markdown("!<img src=x>[alt][ref]"),
            "[alt][ref]",
        )
        self.assertEqual(
            ppr.sanitize_markdown(
                '<picture><source srcset="https://evil.example/p"></picture>'
            ),
            "",
        )
        self.assertEqual(
            ppr.sanitize_markdown('<img src="https://evil.example/p"'),
            "",
        )
        self.assertEqual(
            ppr.sanitize_markdown("x\n</details>\n<details><summary>spoof</summary>"),
            "x\n\nspoof",
        )
        self.assertEqual(
            ppr.sanitize_markdown("[click](<javascript:alert(1)>)"),
            "[click](<blocked:alert(1)>)",
        )
        self.assertEqual(
            ppr.sanitize_markdown("![a[b]](https://evil.example/p)"),
            "[a[b]](https://evil.example/p)",
        )
        self.assertEqual(
            ppr.sanitize_markdown(
                "![tracker] hello\n\n[tracker]: https://evil.example/p"
            ),
            "[tracker] hello\n\n[tracker]: https://evil.example/p",
        )
        self.assertEqual(
            ppr.sanitize_markdown("[r]: javascript:alert(1)"),
            "[r]: blocked:alert(1)",
        )
        self.assertEqual(
            ppr.sanitize_markdown("[r]:\n  javascript:alert(1)"),
            "[r]:\n  blocked:alert(1)",
        )
        self.assertEqual(
            ppr.sanitize_markdown("[a[b]](javascript:alert(1))"),
            "[a[b]](blocked:alert(1))",
        )
        self.assertEqual(
            ppr.sanitize_markdown("Great! [See docs](https://example.com)"),
            "Great! [See docs](https://example.com)",
        )
        # Generics like List<String> must remain intact.
        self.assertEqual(
            ppr.sanitize_markdown("Use List<String>."), "Use List<String>."
        )

    def test_formatters_prevent_leading_fence_and_table_fence_breakouts(
        self,
    ) -> None:
        tilde_comment = ppr.ReviewComment(
            path="a.py",
            line=10,
            side="RIGHT",
            severity="P1",
            main_comment="~~~\n@evil <img src=x>\n~~~",
            additional_info="```\nfoo\n\n@evil <img src=x>\n```",
        )
        inline_body = ppr.format_inline_comment_body(tilde_comment)
        self.assertTrue(inline_body.startswith("**[P1]**\n\n~~~\n"))

        state = ppr.BotStateMarker("abc1234", "int_1", "env_1", "gemini-4-hydrogen", 1)
        payload = ppr.ReviewPayload(
            recommendation="request_changes",
            summary="Summary",
            guidance_response="",
            human_attention_areas=("~~~\n@evil <img src=x>\n~~~",),
            checks_run=(
                ppr.ReviewCheck(
                    command="check",
                    status="passed",
                    details="~~~\n@evil <img src=x>\n~~~",
                ),
                ppr.ReviewCheck(
                    command="check2",
                    status="passed",
                    details="````\n@evil <img src=x>\n```",
                ),
            ),
            comments=(tilde_comment,),
        )
        body = ppr.format_review_body(payload, (tilde_comment,), state)
        self.assertIn("- **[P1]** `a.py:10`:\n\n~~~\n", body)
        self.assertIn("\n\n```\nfoo\n\n@evil <img src=x>\n```", body)
        # Table rows and attention bullets must neutralize flattened/prefixed fences.
        table_section = body.split("#### Sandbox verification", 1)[1].split(
            "<details>", 1
        )[0]
        self.assertIn("`@evil`", table_section)
        self.assertNotIn("<img", table_section)
        attention_section = body.split("#### Areas requiring human attention", 1)[
            1
        ].split("#### Sandbox verification", 1)[0]
        self.assertIn("`@evil`", attention_section)
        self.assertNotIn("<img", attention_section)

    def test_truncate_review_content_closes_nested_details_and_code_fence(
        self,
    ) -> None:
        content = (
            "<details>\n<summary>Outer</summary>\n\n"
            "<details>\n<summary>Inner</summary>\n\n"
            "```python\n"
            + ("x = 1\n" * 15000)
            + "```\n</details>\n</details>"
        )
        footer_len = 200
        truncated = ppr._truncate_review_content(content, footer_len)
        self.assertLessEqual(len(truncated) + 2 + footer_len, ppr.MAX_REVIEW_BODY_CHARS)
        self.assertEqual(truncated.count("```") % 2, 0)
        self.assertEqual(truncated.count("<details>"), truncated.count("</details>"))
        self.assertLess(
            truncated.rindex("</details>"),
            truncated.index("_(Review body truncated"),
        )

    def test_truncate_review_content_closes_tilde_and_four_backtick_fences(
        self,
    ) -> None:
        tilde_content = (
            "<details>\n<summary>S</summary>\n\n~~~\n"
            + ("x\n" * 35000)
            + "~~~\n</details>"
        )
        truncated_tilde = ppr._truncate_review_content(tilde_content, 200)
        self.assertLessEqual(len(truncated_tilde) + 202, ppr.MAX_REVIEW_BODY_CHARS)
        self.assertEqual(truncated_tilde.count("~~~"), 2)
        self.assertEqual(
            truncated_tilde.count("<details>"), truncated_tilde.count("</details>")
        )
        self.assertLess(
            truncated_tilde.rindex("~~~"),
            truncated_tilde.rindex("</details>"),
        )

        four_tick_content = (
            "Inline ```span``` does not open a fence.\n\n````markdown\n"
            + ("y\n" * 35000)
            + "````\n"
        )
        truncated_four = ppr._truncate_review_content(four_tick_content, 200)
        self.assertLessEqual(len(truncated_four) + 202, ppr.MAX_REVIEW_BODY_CHARS)
        self.assertTrue(
            truncated_four.endswith(
                "\n````\n\n_(Review body truncated to fit GitHub's size limit.)_"
            )
        )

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

    def test_trusted_bot_logins_bool_line_forward_decoder_and_quoted_details(
        self,
    ) -> None:
        self.assertEqual(ppr.TRUSTED_BOT_LOGINS, frozenset({"github-actions[bot]"}))
        unused_bot_marker = ppr.format_bot_state_marker(
            ppr.BotStateMarker("abc", "int_1", "env_1", "gemini-4-hydrogen", 1)
        )
        self.assertIsNone(
            ppr.find_latest_bot_state([{
                "id": 1,
                "submitted_at": "2026-12-01T00:00:00Z",
                "user": {"login": "a2ui-review-bot[bot]", "type": "Bot"},
                "body": unused_bot_marker,
            }])
        )

        # Boolean line fields must fall back to 0 rather than int(True) == 1.
        bool_payload = ppr.parse_review_payload(
            json.dumps({
                "recommendation": "approve_with_nits",
                "summary": "Ok.",
                "comments": [
                    {"path": "a.py", "line": True, "main_comment": "Bool true"},
                    {"path": "b.py", "line": False, "main_comment": "Bool false"},
                ],
            })
        )
        self.assertEqual([c.line for c in bool_payload.comments], [0, 0])

        # Forward embedded JSON decoder picks last valid review object and handles malformed prefix.
        first = json.dumps({"recommendation": "approve", "summary": "First."})
        second = json.dumps({"recommendation": "request_changes", "summary": "Second."})
        wrapped = json.dumps(
            {"example": {"recommendation": "approve", "summary": "Nested."}}
        )
        decoded = ppr._decode_embedded_review_json(
            f"{{ broken prefix {first} mid {wrapped} tail {second}"
        )
        self.assertIsNotNone(decoded)
        assert decoded is not None
        self.assertEqual(decoded["summary"], "Second.")
        self.assertIsNone(ppr._decode_embedded_review_json("{" * 400 + " not json"))

        # Truncation ignores quoted </details> / <details> inside inline code and open fences.
        body = (
            "<details>\n<summary>Demoted</summary>\n\n"
            "Quoted `</details>` and `<details>` `<details>` here.\n"
            "```html\n</details>\n"
            + ("x" * ppr.MAX_REVIEW_BODY_CHARS)
        )
        truncated = ppr._truncate_review_content(body, footer_len=100)
        self.assertIn("```\n\n</details>\n\n_(Review body truncated", truncated)
        self.assertNotIn("</details>\n\n</details>", truncated)


class TestGitHubClient(unittest.TestCase):

    @patch("time.sleep", return_value=None)
    def test_get_retries_on_5xx_and_recovers(self, mock_sleep: MagicMock) -> None:
        err_502 = urllib.error.HTTPError(
            url="https://api.github.com/repos/o/r",
            code=502,
            msg="Bad Gateway",
            hdrs=None,  # type: ignore[arg-type]
            fp=io.BytesIO(b""),
        )
        ok_resp = MagicMock()
        ok_resp.__enter__.return_value.read.return_value = b'{"ok": true}'

        gh = rpr.GitHubClient("tok")
        with patch.object(
            gh._opener, "open", side_effect=[err_502, ok_resp]
        ) as mock_open:
            result = gh.request_json("GET", "/repos/o/r")
        self.assertEqual(result, {"ok": True})
        self.assertEqual(mock_open.call_count, 2)
        mock_sleep.assert_called_once_with(1)

    @patch("time.sleep", return_value=None)
    def test_get_retries_on_url_error_and_request_text_decodes(
        self, mock_sleep: MagicMock
    ) -> None:
        ok_resp = MagicMock()
        ok_resp.__enter__.return_value.read.return_value = b"diff \xff ok"

        gh = rpr.GitHubClient("tok")
        with patch.object(
            gh._opener,
            "open",
            side_effect=[urllib.error.URLError("dns failure"), ok_resp],
        ) as mock_open:
            text = gh.request_text(
                "/repos/o/r/pulls/1", accept="application/vnd.github.v3.diff"
            )
        self.assertEqual(text, "diff \ufffd ok")
        self.assertEqual(mock_open.call_count, 2)
        req = mock_open.call_args_list[0].args[0]
        self.assertEqual(req.get_header("Accept"), "application/vnd.github.v3.diff")
        mock_sleep.assert_called_once_with(1)

    @patch("time.sleep", return_value=None)
    def test_post_does_not_retry_on_5xx_or_timeout(self, mock_sleep: MagicMock) -> None:
        gh = rpr.GitHubClient("tok")
        with patch.object(
            gh._opener, "open", side_effect=TimeoutError("read timed out")
        ) as mock_open:
            with self.assertRaises(TimeoutError):
                gh.request_json(
                    "POST", "/repos/o/r/pulls/1/reviews", {"event": "COMMENT"}
                )
            self.assertEqual(mock_open.call_count, 1)
        mock_sleep.assert_not_called()

        err_502 = urllib.error.HTTPError(
            url="https://api.github.com/repos/o/r/pulls/1/reviews",
            code=502,
            msg="Bad Gateway",
            hdrs=None,  # type: ignore[arg-type]
            fp=io.BytesIO(b""),
        )
        with patch.object(gh._opener, "open", side_effect=err_502) as mock_open:
            with self.assertRaises(urllib.error.HTTPError):
                gh.request_json(
                    "POST", "/repos/o/r/pulls/1/reviews", {"event": "COMMENT"}
                )
            self.assertEqual(mock_open.call_count, 1)
        mock_sleep.assert_not_called()

    @patch("time.sleep", return_value=None)
    def test_get_retries_on_http_client_and_connection_errors(
        self, mock_sleep: MagicMock
    ) -> None:
        for transient_err in (
            http.client.RemoteDisconnected("closed"),
            http.client.IncompleteRead(b"partial"),
            ConnectionResetError("reset by peer"),
        ):
            ok_resp = MagicMock()
            ok_resp.__enter__.return_value.read.return_value = b'{"ok": true}'
            gh = rpr.GitHubClient("tok")
            with patch.object(
                gh._opener, "open", side_effect=[transient_err, ok_resp]
            ) as mock_open:
                self.assertEqual(gh.request_json("GET", "/repos/o/r"), {"ok": True})
                self.assertEqual(mock_open.call_count, 2)

        gh_post = rpr.GitHubClient("tok")
        mock_sleep.reset_mock()
        with patch.object(
            gh_post._opener,
            "open",
            side_effect=http.client.RemoteDisconnected("closed"),
        ) as mock_open:
            with self.assertRaises(http.client.RemoteDisconnected):
                gh_post.request_json("POST", "/repos/o/r/pulls/1/reviews", {})
            self.assertEqual(mock_open.call_count, 1)
        mock_sleep.assert_not_called()

    @patch("time.sleep", return_value=None)
    def test_get_does_not_retry_on_4xx_and_fails_after_timeout_retries(
        self, mock_sleep: MagicMock
    ) -> None:
        gh = rpr.GitHubClient("tok")
        err_404 = urllib.error.HTTPError(
            url="https://api.github.com/repos/o/r",
            code=404,
            msg="Not Found",
            hdrs=None,  # type: ignore[arg-type]
            fp=io.BytesIO(b""),
        )
        with patch.object(gh._opener, "open", side_effect=err_404) as mock_open:
            with self.assertRaises(urllib.error.HTTPError):
                gh.request_json("GET", "/repos/o/r")
            self.assertEqual(mock_open.call_count, 1)

        with patch.object(
            gh._opener, "open", side_effect=TimeoutError("timed out")
        ) as mock_open:
            with self.assertRaises(TimeoutError):
                gh.request_json("GET", "/repos/o/r")
            self.assertEqual(mock_open.call_count, 3)
        self.assertEqual(mock_sleep.call_count, 2)

    def test_redirect_handler_strips_auth_cross_origin_and_blocks_http(
        self,
    ) -> None:
        handler = rpr._SafeGitHubRedirectHandler("https://api.github.com")
        orig_req = urllib.request.Request(
            "https://api.github.com/repos/o/r",
            headers={"Authorization": "Bearer secret-tok"},
            method="GET",
        )

        same_origin_req = handler.redirect_request(
            orig_req, None, 302, "Found", {}, "https://api.github.com/repositories/1"
        )
        assert same_origin_req is not None
        self.assertEqual(
            same_origin_req.get_header("Authorization"), "Bearer secret-tok"
        )

        cross_origin_req = handler.redirect_request(
            orig_req, None, 302, "Found", {}, "https://evil.example/steal"
        )
        assert cross_origin_req is not None
        self.assertIsNone(cross_origin_req.get_header("Authorization"))

        with self.assertRaises(urllib.error.URLError):
            handler.redirect_request(
                orig_req, None, 302, "Found", {}, "http://api.github.com/downgrade"
            )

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

        full_page = [{"id": i} for i in range(100)]
        with patch.object(
            gh,
            "request_json",
            side_effect=[full_page, full_page, full_page],
        ) as mock_req_cap:
            capped = gh.list_paginated("/repos/o/r/pulls/1/files", max_pages=2)
        self.assertEqual(len(capped), 200)
        self.assertEqual(mock_req_cap.call_count, 2)

    def test_rejects_non_relative_api_paths(self) -> None:
        gh = rpr.GitHubClient("tok")
        with self.assertRaises(ValueError):
            gh.request_json("GET", "https://evil.example/steal-token")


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
        with self.assertRaisesRegex(TimeoutError, "30 seconds"):
            agc.poll_interaction(client_timeout, queued, max_attempts=1)
        client_timeout.interactions.cancel.assert_called_once_with(id="int_1")

        client_cancel_err = MagicMock()
        client_cancel_err.interactions.get.return_value = queued
        client_cancel_err.interactions.cancel.side_effect = RuntimeError(
            "cancel failed"
        )
        with (
            patch("builtins.print") as mock_print,
            self.assertRaisesRegex(TimeoutError, "30 seconds"),
        ):
            agc.poll_interaction(client_cancel_err, queued, max_attempts=1)
        self.assertTrue(
            any("cancel failed" in str(call) for call in mock_print.call_args_list)
        )

    @patch("time.sleep", return_value=None)
    def test_poll_interaction_fails_fast_on_4xx_and_programming_errors_but_retries_429(
        self, mock_sleep: MagicMock
    ) -> None:
        queued = MagicMock(id="int_1", status="queued")
        done = MagicMock(id="int_1", status="completed")

        class FakeApiError(Exception):

            def __init__(self, code: int) -> None:
                super().__init__(f"HTTP {code}")
                self.code = code

        class FakeStatusCodeError(Exception):

            def __init__(self, status_code: int) -> None:
                super().__init__(f"HTTP {status_code}")
                self.status_code = status_code

        client_401 = MagicMock()
        client_401.interactions.get.side_effect = FakeApiError(401)
        with self.assertRaises(FakeApiError):
            agc.poll_interaction(client_401, queued, max_attempts=5)
        self.assertEqual(client_401.interactions.get.call_count, 1)

        client_status_401 = MagicMock()
        client_status_401.interactions.get.side_effect = FakeStatusCodeError(401)
        with self.assertRaises(FakeStatusCodeError):
            agc.poll_interaction(client_status_401, queued, max_attempts=5)
        self.assertEqual(client_status_401.interactions.get.call_count, 1)

        client_type = MagicMock()
        client_type.interactions.get.side_effect = TypeError("bad signature")
        with self.assertRaises(TypeError):
            agc.poll_interaction(client_type, queued, max_attempts=5)
        self.assertEqual(client_type.interactions.get.call_count, 1)

        client_429 = MagicMock()
        client_429.interactions.get.side_effect = [FakeApiError(429), done]
        res = agc.poll_interaction(client_429, queued, max_attempts=5)
        self.assertEqual(res.status, "completed")
        self.assertEqual(client_429.interactions.get.call_count, 2)

        client_status_429 = MagicMock()
        client_status_429.interactions.get.side_effect = [
            FakeStatusCodeError(429),
            done,
        ]
        res_status_429 = agc.poll_interaction(client_status_429, queued, max_attempts=5)
        self.assertEqual(res_status_429.status, "completed")
        self.assertEqual(client_status_429.interactions.get.call_count, 2)

        client_status_408 = MagicMock()
        client_status_408.interactions.get.side_effect = [
            FakeStatusCodeError(408),
            done,
        ]
        res_status_408 = agc.poll_interaction(client_status_408, queued, max_attempts=5)
        self.assertEqual(res_status_408.status, "completed")
        self.assertEqual(client_status_408.interactions.get.call_count, 2)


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
                        "head": {
                            "ref": "fix",
                            "sha": "newsha222",
                            "repo": {"full_name": "a2ui-project/a2ui"},
                        },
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
        self.assertEqual(create_kwargs["system_instruction"], rpr.SYSTEM_INSTRUCTION)
        self.assertIn(rpr._SAFE_GIT_DIFF, create_kwargs["input"])
        self.assertIn("/workspace/repo/.agents/", create_kwargs["input"])
        uploaded_paths = [
            call.kwargs["path"]
            for call in mock_client.environments.files.upload.call_args_list
        ]
        self.assertIn(".agents/AGENTS.md", uploaded_paths)
        self.assertIn(".agents/skills/a2ui-pr-review/SKILL.md", uploaded_paths)
        self.assertIn("workspace/pr_context/metadata.json", uploaded_paths)
        self.assertIn("workspace/review.json", uploaded_paths)
        self.assertIn("round=2", str(posted_payloads[0]["body"]))
        mock_sleep.assert_not_called()

    def test_try_download_review_json_ignores_empty_and_logs_error(self) -> None:
        client = MagicMock()
        client.environments.files.download.return_value = b"   \n"
        self.assertIsNone(rpr._try_download_review_json(client, "env_1"))
        client.environments.files.download.return_value = "   "
        self.assertIsNone(rpr._try_download_review_json(client, "env_1"))
        client.environments.files.download.side_effect = RuntimeError("404 not found")
        with patch("builtins.print") as mock_print:
            self.assertIsNone(rpr._try_download_review_json(client, "env_1"))
        mock_print.assert_called_once()
        self.assertIn("404 not found", mock_print.call_args.args[0])

    def test_try_resume_environment_fallbacks(self) -> None:
        state = ppr.BotStateMarker("sha", "int_1", "env_1", "gemini-4-hydrogen", 1)
        client_deleted = MagicMock()
        client_deleted.environments.get.return_value = MagicMock(status="deleted")
        self.assertFalse(rpr._try_resume_environment(client_deleted, state, [], {}))

        client_err = MagicMock()
        client_err.environments.get.return_value = MagicMock(status="offline")
        client_err.environments.files.upload.side_effect = RuntimeError("boom")
        self.assertFalse(
            rpr._try_resume_environment(
                client_err, state, [], {"workspace/pr_context/metadata.json": "{}"}
            )
        )

    def test_same_commit_resumed_prompt_and_fresh_metadata(self) -> None:
        prior_state = ppr.BotStateMarker(
            "same_sha", "int_1", "env_1", "gemini-4-hydrogen", 1
        )
        prompt = rpr.build_review_prompt(
            pr_number=7,
            base_sha="base_sha",
            head_sha="same_sha",
            guidance="Check API",
            prior_state=prior_state,
            resumed_env=True,
        )
        self.assertNotIn("same_sha..same_sha", prompt)
        self.assertIn("base_sha...same_sha", prompt)
        self.assertIn("needs_human_decision", prompt)

        fresh_files = rpr.build_pr_context_files(
            pr_data={
                "number": 7,
                "base": {"ref": "main", "sha": "base_sha"},
                "head": {"ref": "feat", "sha": "same_sha", "repo": {}},
            },
            pr_files=[],
            diff_text="",
            reviews=[],
            review_comments=[],
            check_runs=[],
            command=prc.ReviewCommand("gemini-4-hydrogen", True, ""),
            comment_author="dev",
            prior_state=prior_state,
            round_number=2,
        )
        meta = json.loads(fresh_files["workspace/pr_context/metadata.json"])
        self.assertTrue(meta["fresh_review"])
        self.assertEqual(meta["previous_reviewed_sha"], "")

    def test_format_usage_summary_sums_main_and_wrapup_tokens(self) -> None:
        main_int = MagicMock(usage=MagicMock(total_tokens=600_000))
        wrap_int = MagicMock(usage=MagicMock(total_tokens=12_500))
        self.assertEqual(
            rpr._format_usage_summary(main_int, main_int), "Tokens: 600,000"
        )
        self.assertEqual(
            rpr._format_usage_summary(main_int, wrap_int), "Tokens: 612,500"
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
        self.assertFalse(
            rpr._can_resume_prior_session(
                prior_state,
                command,
                head_repo_full_name="a2ui-project/a2ui",
                base_repo_full_name="a2ui-project/a2ui",
            )
        )
        self.assertFalse(
            rpr._can_resume_prior_session(
                prior_state,
                prc.ReviewCommand("gemini-4-hydrogen", False, ""),
                head_repo_full_name="external-fork/a2ui",
                base_repo_full_name="a2ui-project/a2ui",
            )
        )
        self.assertFalse(
            rpr._can_resume_prior_session(
                prior_state,
                prc.ReviewCommand("gemini-4-hydrogen", False, ""),
                head_repo_full_name="",
                base_repo_full_name="a2ui-project/a2ui",
            )
        )
        self.assertTrue(
            rpr._can_resume_prior_session(
                prior_state,
                prc.ReviewCommand("gemini-4-hydrogen", False, ""),
                head_repo_full_name="A2UI-Project/a2ui",
                base_repo_full_name="a2ui-project/a2ui",
            )
        )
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
                "changed_files": 350,
                "base": {"ref": "main", "sha": "b1"},
                "head": {"ref": "feat", "sha": "h1", "repo": {}},
            },
            {"check_runs": []},
        ]
        gh.request_text.return_value = ""
        gh.list_paginated.side_effect = [
            [{"filename": "a.py"}],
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
        with patch("builtins.print") as mock_print:
            ctx = rpr._fetch_pr_context(gh, config)
        calls_by_endpoint = {
            call.args[0]: call for call in gh.list_paginated.call_args_list
        }
        reviews_call = calls_by_endpoint["/repos/o/r/pulls/9/reviews"]
        comments_call = next(
            call for path, call in calls_by_endpoint.items() if "/comments" in path
        )
        self.assertEqual(reviews_call.kwargs["max_pages"], 10)
        self.assertIn("sort=created&direction=desc", comments_call.args[0])
        self.assertEqual(comments_call.kwargs["max_pages"], 1)
        self.assertEqual([c["id"] for c in ctx.review_comments], [10, 20])
        self.assertTrue(
            any(
                "truncated to first 1 files" in str(c)
                for c in mock_print.call_args_list
            )
        )

    def test_build_pr_context_files_prioritizes_failing_and_pending_checks(
        self,
    ) -> None:
        check_runs: list[dict[str, object]] = [
            {"name": f"pass-{i}", "status": "completed", "conclusion": "success"}
            for i in range(65)
        ]
        check_runs.extend([
            {"name": "late-failure", "status": "completed", "conclusion": "failure"},
            {"name": "late-pending", "status": "in_progress", "conclusion": None},
        ])
        context_files = rpr.build_pr_context_files(
            pr_data={
                "number": 9,
                "base": {"ref": "main", "sha": "b1"},
                "head": {"ref": "feat", "sha": "h1", "repo": {}},
            },
            pr_files=[],
            diff_text="",
            reviews=[],
            review_comments=[],
            check_runs=check_runs,
            command=prc.ReviewCommand("gemini-4-hydrogen", False, ""),
            comment_author="m",
            prior_state=None,
            round_number=1,
        )
        serialized_checks = json.loads(
            context_files["workspace/pr_context/ci_checks.json"]
        )
        self.assertEqual(len(serialized_checks), 60)
        names = [c["name"] for c in serialized_checks]
        self.assertEqual(names[:2], ["late-failure", "late-pending"])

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
        self.assertIn(f"{rpr._SAFE_GIT_DIFF} base123...head456", fallback)

        huge_diff = "a" * (rpr.MAX_INLINE_DIFF_BYTES + 10)
        truncated = rpr._format_diff_context(huge_diff, "base123", "head456")
        self.assertIn("exceeds", truncated)
        self.assertIn(f"{rpr._SAFE_GIT_DIFF} base123...head456", truncated)

    def test_load_review_config_validates_required_env_vars(self) -> None:
        base_env = {
            "GEMINI_API_KEY": "k",
            "GITHUB_TOKEN": "t",
            "GITHUB_REPOSITORY": "a2ui-project/a2ui",
            "PR_NUMBER": "42",
        }
        with patch.dict(os.environ, base_env, clear=True):
            cfg = rpr._load_review_config()
            self.assertEqual(cfg.owner, "a2ui-project")
            self.assertEqual(cfg.repo, "a2ui")
            self.assertEqual(cfg.pr_number, 42)

        for key, bad_val in (
            ("GEMINI_API_KEY", ""),
            ("GITHUB_TOKEN", "  "),
            ("GITHUB_REPOSITORY", "missing-slash"),
            ("PR_NUMBER", "0"),
        ):
            bad_env = {**base_env, key: bad_val}
            with patch.dict(os.environ, bad_env, clear=True):
                with self.assertRaises(ValueError):
                    rpr._load_review_config()

    def test_sandbox_hardening_allowlist_git_flags_and_inline_limits(self) -> None:
        self.assertNotIn("storage.googleapis.com", rpr.SANDBOX_ALLOWED_DOMAINS)

        prompt = rpr.build_review_prompt(
            pr_number=5,
            base_sha="base111",
            head_sha="head222",
            guidance="",
            prior_state=None,
            resumed_env=False,
        )
        self.assertEqual(
            prompt.count("-c core.hooksPath=/dev/null -c core.fsmonitor=false"), 2
        )

        # build_pr_context_files preserves UTF-8 without \uXXXX expansion and caps body.
        context_files = rpr.build_pr_context_files(
            pr_data={
                "number": 5,
                "body": ("🚀" * 10) + ("b" * (rpr.MAX_PR_BODY_CHARS + 500)),
                "base": {"ref": "main", "sha": "base111"},
                "head": {"ref": "feat", "sha": "head222", "repo": {}},
            },
            pr_files=[],
            diff_text="",
            reviews=[],
            review_comments=[],
            check_runs=[],
            command=prc.ReviewCommand("gemini-4-hydrogen", False, ""),
            comment_author="dev",
            prior_state=None,
            round_number=1,
        )
        raw_meta = context_files["workspace/pr_context/metadata.json"]
        self.assertIn("🚀", raw_meta)
        self.assertEqual(
            len(json.loads(raw_meta)["description"]), rpr.MAX_PR_BODY_CHARS
        )

        # Per-file MAX_INLINE_FILE_BYTES is enforced even when total fits.
        client = MagicMock()
        oversized = "a" * (rpr.MAX_INLINE_FILE_BYTES + 1)
        rpr._create_fresh_interaction(
            client,
            repo_full_name="a2ui-project/a2ui",
            skill_sources=[],
            context_files={
                "workspace/pr_context/metadata.json": "{}",
                "workspace/pr_context/prior_reviews.json": oversized,
            },
            prompt="review",
            model="gemini-4-hydrogen",
            max_total_tokens=600_000,
        )
        targets = [
            s["target"]
            for s in client.interactions.create.call_args.kwargs["environment"][
                "sources"
            ]
        ]
        self.assertIn("/workspace/pr_context/metadata.json", targets)
        self.assertNotIn("/workspace/pr_context/prior_reviews.json", targets)

    def test_wrapup_poll_budget_clamped_to_remaining_time(self) -> None:
        valid_json = json.dumps({"recommendation": "approve", "summary": "Done."})
        client = MagicMock()
        client.environments.files.download.side_effect = [
            b"",
            valid_json.encode("utf-8"),
        ]
        incomplete_main = MagicMock(id="int_main", status="incomplete", output_text="")
        wrapup_done = MagicMock(id="int_wrap", status="completed", output_text="")
        client.interactions.create.return_value = wrapup_done

        with (
            patch.object(
                rpr, "poll_interaction", return_value=wrapup_done
            ) as mock_poll,
            patch("run_pr_review.time.monotonic", return_value=3000.0),
        ):
            rpr._collect_review_payload(
                client,
                incomplete_main,
                env_id="env_1",
                model="gemini-4-hydrogen",
                budget_truncated=True,
                start_time=0.0,
            )
        # 55m budget (3300s) - 3000s elapsed = 300s = 10 attempts (< 20 cap).
        self.assertEqual(mock_poll.call_args.kwargs["max_attempts"], 10)

        client.environments.files.download.side_effect = [
            b"",
            valid_json.encode("utf-8"),
        ]
        with (
            patch.object(
                rpr, "poll_interaction", return_value=wrapup_done
            ) as mock_poll,
            patch("run_pr_review.time.monotonic", return_value=3400.0),
        ):
            rpr._collect_review_payload(
                client,
                incomplete_main,
                env_id="env_1",
                model="gemini-4-hydrogen",
                budget_truncated=True,
                start_time=0.0,
            )
        # Even after 55m elapsed, wrap-up gets at least 1 attempt so it can cancel cleanly.
        self.assertEqual(mock_poll.call_args.kwargs["max_attempts"], 1)
        self.assertEqual(
            client.interactions.create.call_args.kwargs["system_instruction"],
            rpr.SYSTEM_INSTRUCTION,
        )

    def test_budget_exceeded_fresh_resume_check_runs_and_required_metadata(
        self,
    ) -> None:
        # update-changelog skill was removed on main and must not be mounted.
        self.assertNotIn("update-changelog", rpr.TRUSTED_SKILL_DIRS)

        # --fresh suppresses resuming an otherwise eligible prior session.
        prior_state = ppr.BotStateMarker(
            head_sha="oldsha",
            interaction_id="int_1",
            environment_id="env_1",
            model="gemini-4-hydrogen",
            round_number=1,
        )
        self.assertTrue(
            rpr._can_resume_prior_session(
                prior_state,
                prc.ReviewCommand("gemini-4-hydrogen", fresh=False, guidance=""),
                head_repo_full_name="a2ui-project/a2ui",
                base_repo_full_name="a2ui-project/a2ui",
            )
        )
        self.assertFalse(
            rpr._can_resume_prior_session(
                prior_state,
                prc.ReviewCommand("gemini-4-hydrogen", fresh=True, guidance=""),
                head_repo_full_name="a2ui-project/a2ui",
                base_repo_full_name="a2ui-project/a2ui",
            )
        )

        # _fetch_ci_check_runs degrades gracefully on HTTPError.
        gh = MagicMock()
        gh.request_json.side_effect = urllib.error.HTTPError(
            url="https://api.github.com/repos/o/r/commits/abc/check-runs",
            code=403,
            msg="Forbidden",
            hdrs=None,  # type: ignore[arg-type]
            fp=io.BytesIO(b"{}"),
        )
        self.assertEqual(rpr._fetch_ci_check_runs(gh, "o", "r", "abc"), [])

        # Oversized required metadata.json fails fast rather than being silently skipped.
        client = MagicMock()
        oversized_meta = "a" * (rpr.MAX_INLINE_FILE_BYTES + 1)
        with self.assertRaises(ValueError):
            rpr._create_fresh_interaction(
                client,
                repo_full_name="a2ui-project/a2ui",
                skill_sources=[],
                context_files={"workspace/pr_context/metadata.json": oversized_meta},
                prompt="review",
                model="gemini-4-hydrogen",
                max_total_tokens=600_000,
            )

        # Wrap-up handles budget_exceeded status cleanly.
        valid_json = json.dumps({"recommendation": "approve", "summary": "Partial ok."})
        wrap_client = MagicMock()
        wrap_client.environments.files.download.side_effect = [
            b"",
            valid_json.encode("utf-8"),
        ]
        budget_main = MagicMock(id="int_main", status="budget_exceeded", output_text="")
        wrap_budget = MagicMock(
            id="int_wrap", status="budget_exceeded", output_text=valid_json
        )
        wrap_client.interactions.create.return_value = wrap_budget
        with patch.object(rpr, "poll_interaction", return_value=wrap_budget):
            final_int, payload = rpr._collect_review_payload(
                wrap_client,
                budget_main,
                env_id="env_1",
                model="gemini-4-hydrogen",
                budget_truncated=True,
            )
        self.assertIs(final_int, wrap_budget)
        self.assertEqual(payload.summary, "Partial ok.")
        self.assertEqual(
            wrap_client.interactions.create.call_args.kwargs["system_instruction"],
            rpr.SYSTEM_INSTRUCTION,
        )

        # Resumed same-commit prompt also uses hardened git diff and excludes repo/.agents/.
        same_commit_prompt = rpr.build_review_prompt(
            pr_number=5,
            base_sha="base111",
            head_sha="oldsha",
            guidance="",
            prior_state=prior_state,
            resumed_env=True,
        )
        self.assertIn(f"{rpr._SAFE_GIT_DIFF} base111...oldsha", same_commit_prompt)
        self.assertIn("/workspace/repo/.agents/", same_commit_prompt)


if __name__ == "__main__":
    unittest.main()

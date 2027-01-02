#!/usr/bin/env python3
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

"""Run A2UI evals for CI and check pass percentage."""

import argparse
import datetime
import glob
import os
import shutil
import subprocess
import sys

from report_evals import (
    extract_accuracy,
    extract_stage1_accuracy,
    generate_markdown_summary,
    load_log_data,
    print_results_summary,
)

# Automatically override Inspect AI's connection rate-limiter limit to prevent queuing delays in latency measurements
os.environ["INSPECT_MAX_CONNECTIONS"] = "50"


def check_threshold(percentage: float, threshold: float) -> bool:
    """Compares pass percentage against the required threshold.

    Args:
        percentage: The calculated pass percentage.
        threshold: The minimum pass percentage threshold.

    Returns:
        True if percentage >= threshold, False otherwise.
    """
    return percentage >= threshold


def build_main_command(args: argparse.Namespace, seed: str) -> list[str]:
    """Builds the command line arguments for main.py execution.

    Args:
        args: Parsed command line arguments.
        seed: Date-based seed for sample shuffling and logging.

    Returns:
        A list of command line arguments for subprocess execution.
    """
    cmd = [
        "uv",
        "run",
        "python",
        "main.py",
        "--model",
        args.model,
        "--sample-shuffle",
        seed,
        "--log-dir",
        f"logs/{seed}",
        "--max-retries",
        "10",
        "--grading-model",
        args.grading_model,
    ]
    if getattr(args, "dataset", None):
        cmd.extend(["--dataset", args.dataset])
    if getattr(args, "datasets", None):
        cmd.extend(["--datasets", args.datasets])
    if getattr(args, "strategies", None):
        cmd.extend(["--strategies", args.strategies])
    if getattr(args, "version", None):
        cmd.extend(["--version", args.version])
    if getattr(args, "max_samples", None) and args.max_samples != 0:
        cmd.extend(["--limit", str(args.max_samples)])
    for flag, attr in (
        ("--tier", "tier"),
        ("--tags", "tags"),
        ("--split", "split"),
        ("--track", "track"),
    ):
        value = getattr(args, attr, None)
        if value and value != "all":
            cmd.extend([flag, str(value)])
    epochs = getattr(args, "epochs", None)
    if epochs:
        cmd.extend(["--epochs", str(epochs)])
    retries = getattr(args, "max_validation_retries", None)
    if retries:
        cmd.extend(["--max-validation-retries", str(retries)])
    if getattr(args, "no_judge", False):
        cmd.append("--no-judge")
    return cmd


def main() -> None:
    """Main entrypoint for CI evaluation runner."""
    parser = argparse.ArgumentParser(description="Run A2UI evals for CI.")
    parser.add_argument(
        "--dataset",
        type=str,
        default=None,
        help="Evaluate only a specific dataset name",
    )
    parser.add_argument(
        "--datasets",
        type=str,
        default=None,
        help="Comma-separated list of datasets to evaluate",
    )
    parser.add_argument(
        "--max-samples",
        type=int,
        default=0,
        help=(
            "Maximum number of samples to evaluate. Set to 0 for all samples."
            " Default is 0 (all samples)."
        ),
    )
    parser.add_argument(
        "--threshold",
        type=float,
        default=0.0,
        help="End-to-end pass percentage threshold (0-100). Default is 0.0.",
    )
    parser.add_argument(
        "--stage1-threshold",
        type=float,
        default=0.0,
        help="Stage 1 schema pass percentage threshold (0-100). Default is 0.0.",
    )
    parser.add_argument(
        "--model",
        type=str,
        default="google/gemini-3.6-flash",
        help="Model used to evaluate tasks. Default is google/gemini-3.6-flash.",
    )
    parser.add_argument(
        "--grading-model",
        type=str,
        default="google/gemini-3.6-flash",
        help="Model used for grading. Default is google/gemini-3.6-flash.",
    )
    parser.add_argument(
        "--strategies",
        type=str,
        default=None,
        help="Comma-separated list of evaluation strategies to run.",
    )
    parser.add_argument(
        "--version",
        type=str,
        default=None,
        help="Protocol version to evaluate ('0.9.1', '1.0' or 'auto').",
    )
    parser.add_argument(
        "--tier",
        type=str,
        default=None,
        help="Run only samples tagged with this tier (e.g. 'smoke').",
    )
    parser.add_argument(
        "--tags",
        type=str,
        default=None,
        help="Comma-separated tags a sample must carry to be evaluated.",
    )
    parser.add_argument(
        "--split",
        choices=["dev", "held_out", "all"],
        default="all",
        help="Dataset split to evaluate ('dev', 'held_out', or 'all').",
    )
    parser.add_argument(
        "--track",
        choices=["cuj", "protocol", "all"],
        default="all",
        help="Dataset track to evaluate ('cuj', 'protocol', or 'all').",
    )
    parser.add_argument(
        "--epochs",
        type=int,
        default=None,
        help="Number of epochs/repetitions to run for each evaluation sample.",
    )
    parser.add_argument(
        "--no-judge",
        action="store_true",
        help="Skip the LLM judge and gate on Stage 1 and Stage 2 only.",
    )
    parser.add_argument(
        "--max-validation-retries",
        type=int,
        default=0,
        help="Validation self-retries per sample (reports Pass@1 and Pass@K).",
    )
    parser.add_argument(
        "--show-details",
        action="store_true",
        help=(
            "Print full failure explanations and judge reasoning instead of"
            " redacting them for public CI logs and issues."
        ),
    )
    args = parser.parse_args()

    script_dir = os.path.dirname(os.path.abspath(__file__))
    eval_root = os.path.dirname(script_dir)

    os.chdir(eval_root)

    seed = datetime.datetime.now(datetime.timezone.utc).strftime("%Y%m%d")
    print(f"Running evals with seed: {seed} and max samples: {args.max_samples}")

    log_dir = os.path.join(eval_root, "logs", seed)
    if os.path.exists(log_dir):
        shutil.rmtree(log_dir)
    os.makedirs(log_dir, exist_ok=True)

    cmd = build_main_command(args, seed)

    print(f"Executing: {' '.join(cmd)}")

    result = subprocess.run(cmd, capture_output=False, text=True)

    log_files = sorted(glob.glob(os.path.join(log_dir, "*.eval")))
    if not log_files:
        print("Error: No log files generated by main.py.")
        sys.exit(result.returncode if result.returncode != 0 else 1)

    all_passed = result.returncode == 0
    summaries = []
    if not all_passed:
        failure = (
            f"Evaluation runner exited with code {result.returncode}."
            " Results may be incomplete."
        )
        print(f"Error: {failure}")
        summaries.append(f"**CI failed.** {failure}")
    for log_file in log_files:
        print(f"\n=======================================================")
        print(
            f"Determining pass percentage from log file: {os.path.basename(log_file)}"
        )
        try:
            log_data = load_log_data(log_file)

            redact = not args.show_details
            print_results_summary(log_data, redact_details=redact)

            accuracy = extract_accuracy(log_data)
            percentage = accuracy * 100
            stage1_pct = extract_stage1_accuracy(log_data) * 100
            print(f"Pass percentage: {percentage:.2f}% (Stage 1: {stage1_pct:.2f}%)")

            try:
                summary_md = generate_markdown_summary(
                    log_data,
                    percentage,
                    args.threshold,
                    stage1_percentage=stage1_pct,
                    stage1_threshold=args.stage1_threshold,
                    redact_details=redact,
                )
                summaries.append(summary_md)
            except Exception as e:
                print(f"Warning: Failed to generate markdown summary: {e}")

            if not check_threshold(stage1_pct, args.stage1_threshold):
                print(
                    f"Error: Stage 1 pass percentage {stage1_pct:.2f}% is less"
                    f" than threshold {args.stage1_threshold:.2f}%"
                )
                all_passed = False
            if not check_threshold(percentage, args.threshold):
                print(
                    f"Error: Pass percentage {percentage:.2f}% is less than"
                    f" threshold {args.threshold:.2f}%"
                )
                all_passed = False
            elif check_threshold(stage1_pct, args.stage1_threshold):
                print("Pass percentage check passed.")
        except Exception as e:
            print(f"Error processing log file: {e}")
            all_passed = False

    if summaries:
        summary_path = os.path.join(eval_root, "eval_summary.md")
        try:
            with open(summary_path, "w", encoding="utf-8") as f:
                f.write("\n\n---\n\n".join(summaries))
            print(f"Wrote evaluation summary to: {summary_path}")
        except Exception as e:
            print(f"Error writing summary file: {e}")

    if not all_passed:
        print(
            "\nCI Failed: One or more evaluation strategies did not meet the"
            " threshold or encountered an error."
        )
        sys.exit(1)

    print("\nCI Passed: All evaluation strategies met the threshold.")
    sys.exit(0)


if __name__ == "__main__":
    main()

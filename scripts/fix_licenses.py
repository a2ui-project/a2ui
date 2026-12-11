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

"""Fixes and validates copyright notices and Apache 2.0 license headers.

This script ensures that all source files in the repository contain proper
Apache 2.0 license headers, valid single Google LLC copyright years (2024
through the current year), and HTTPS links for Apache license URLs. It also
ensures that all LICENSE files use HTTP links for Apache license URLs (required
for SPDX and package registry tooling like pub.dev's pana). It handles edge
cases such as generated files, empty files, shebang preservation, line ending
normalization, and custom ignore patterns.
"""

import argparse
import datetime
import fnmatch
import os
import re
import shutil
import subprocess
import sys

# Earliest valid Google LLC copyright year for files in this repository.
MIN_COPYRIGHT_YEAR = 2024

# Matches Google LLC copyright notices and captures the year specification.
_GOOGLE_COPYRIGHT_PATTERN = re.compile(
    r"Copyright\s+(?P<years>\d[\d\s,-]*?)\s+Google LLC"
)

# Configuration: Relative glob patterns for files and directories ignored
# during license header scanning and processing.
IGNORE_PATTERNS = [
    "LICENSE",
    ".yarn/**",
    "**/pnpm-lock.yaml",
    "**/package-lock.json",
    "**/yarn.lock",
    "**/pubspec.lock",
    "**/uv.lock",
    "**/.venv/**",
    "**/node_modules/**",
    "**/build/**",
    "**/dist/**",
    "**/.wireit/**",
    "**/.next/**",
    "**/.playwright/**",
    "**/next-env.d.ts",
    "**/.dart_tool/**",
    "**/generated/**",
    "**/third_party/**",
    "eval/bin/transcrypt",
    "eval/datasets/*.yaml",
    "eval/datasets/**/*.yaml",
]


def should_ignore(rel_path: str, patterns: list[str] | None = None) -> bool:
    """Determines if a given relative file path should be ignored.

    Args:
        rel_path: Relative path of the file from repository root.
        patterns: Optional list of glob patterns to match against. Defaults to
          IGNORE_PATTERNS.

    Returns:
        True if the file matches any pattern, False otherwise.
    """
    if patterns is None:
        patterns = IGNORE_PATTERNS
    normalized_path = rel_path.replace(os.sep, "/")
    for pattern in patterns:
        clean_pat = pattern.lstrip("/")
        if fnmatch.fnmatch(normalized_path, clean_pat):
            return True
        if clean_pat.startswith("**/"):
            base_pat = clean_pat[3:]
            if fnmatch.fnmatch(normalized_path, base_pat):
                return True
            if "/" not in base_pat and fnmatch.fnmatch(
                os.path.basename(normalized_path), base_pat
            ):
                return True
        elif "/" not in clean_pat and fnmatch.fnmatch(
            os.path.basename(normalized_path), clean_pat
        ):
            return True
    return False


def is_generated_file(content: str) -> bool:
    """Checks if a file contains a generated code header in its first 20 lines.

    Args:
        content: The text content of the file.

    Returns:
        True if the file contains markers indicating it was generated, False otherwise.
    """
    lines = content.splitlines()[:20]
    pattern = re.compile(r"generated.*(file|code)|auto-generated", re.IGNORECASE)
    return any(pattern.search(line) for line in lines)


def strip_incorrect_headers(content: str) -> str:
    """Strips non-compliant license headers (headers with Copyright that lack Apache License).

    Removing non-Apache headers allows addlicense to insert standard Apache 2.0 headers.

    Args:
        content: The text content of the file.

    Returns:
        The content with incorrect license headers removed.
    """
    # 1. Match C-style block comment at top of file: /* ... */
    c_block = re.match(r"^\s*/\*.*?\*/\s*\n?", content, re.DOTALL)
    if c_block:
        header_text = c_block.group(0)
        if "copyright" in header_text.lower():
            if (
                "apache license" not in header_text.lower()
                and "apache.org/licenses" not in header_text.lower()
            ):
                return content[c_block.end() :]

    # 2. Match line comment block at top of file: # or //
    line_block = re.match(
        r"^(?:\s*(?:#|//).*?\n)*"
        r"\s*(?:#|//)\s*Copyright\s+(?:\(c\)|©|\u00a9)?\s*(?:\d{4}|\d{4}-\d{4}).*?\n"
        r"(?:\s*(?:#|//).*?\n)*\s*",
        content,
        re.IGNORECASE,
    )
    if line_block:
        header_text = line_block.group(0)
        if (
            "apache license" not in header_text.lower()
            and "apache.org/licenses" not in header_text.lower()
        ):
            return content[line_block.end() :]

    return content


def find_addlicense() -> str | None:
    """Locates the addlicense executable binary.

    Checks PATH first, then falls back to the user's Go bin directory
    ($GOPATH/bin or ~/go/bin).

    Returns:
        The path to the addlicense binary if found, or None.
    """
    which_path = shutil.which("addlicense")
    if which_path:
        return which_path
    gopath = os.environ.get("GOPATH", os.path.expanduser("~/go"))
    candidate = os.path.join(gopath, "bin", "addlicense")
    if os.access(candidate, os.X_OK):
        return candidate
    return None


def ensure_addlicense() -> str:
    """Ensures that the addlicense tool is installed and available.

    Attempts to locate addlicense. If missing, attempts to run `go install`
    to automatically install it. Exits the process if installation fails or
    Go is unavailable.

    Returns:
        The path or name of the verified addlicense binary.
    """
    bin_path = find_addlicense()
    if bin_path:
        return bin_path

    go_bin = shutil.which("go")
    if go_bin:
        print(
            "`addlicense` not found. Installing via `go install"
            " github.com/google/addlicense@v1.1.1`..."
        )
        res = subprocess.run([go_bin, "install", "github.com/google/addlicense@v1.1.1"])
        if res.returncode == 0:
            gopath = os.environ.get("GOPATH", os.path.expanduser("~/go"))
            gobin_path = os.path.join(gopath, "bin")
            if gobin_path not in os.environ.get("PATH", ""):
                os.environ["PATH"] = f"{gobin_path}:{os.environ.get('PATH', '')}"
            bin_path = find_addlicense()
            if bin_path:
                return bin_path

    print(
        "Error: `addlicense` not found and could not be installed"
        " automatically via `go`.",
        file=sys.stderr,
    )
    print(
        "Please install Go (https://go.dev) or install addlicense manually:",
        file=sys.stderr,
    )
    print("  go install github.com/google/addlicense@v1.1.1", file=sys.stderr)
    sys.exit(1)


def current_copyright_year() -> int:
    """Returns the current calendar year, clamped to MIN_COPYRIGHT_YEAR."""
    return max(MIN_COPYRIGHT_YEAR, datetime.date.today().year)


def is_valid_google_copyright_year(years: str, max_year: int) -> bool:
    """Returns True if years is a single year in [MIN_COPYRIGHT_YEAR, max_year]."""
    if not re.fullmatch(r"\d{4}", years):
        return False
    return MIN_COPYRIGHT_YEAR <= int(years) <= max_year


def _normalize_google_copyright(match: re.Match[str], max_year: int) -> str:
    """Normalizes an invalid Google LLC copyright notice to a valid single year."""
    years = match.group("years")
    if is_valid_google_copyright_year(years, max_year):
        return match.group(0)
    first_year_match = re.match(r"\d{4}", years)
    if first_year_match:
        first_year = int(first_year_match.group(0))
        if MIN_COPYRIGHT_YEAR <= first_year <= max_year:
            return f"Copyright {first_year} Google LLC"
    return f"Copyright {max_year} Google LLC"


def run_addlicense(
    addlicense_bin: str,
    check_mode: bool,
    repo_root: str,
    year: int | None = None,
) -> bool:
    """Runs the addlicense Go tool across the repository.

    Args:
        addlicense_bin: Path to the addlicense binary.
        check_mode: Whether to run in check-only mode (-check).
        repo_root: Absolute path to the repository root directory.
        year: Copyright year for newly added headers. Defaults to the current year.

    Returns:
        True if addlicense completed successfully (or found no missing headers
        in check mode), False otherwise.
    """
    target_year = current_copyright_year() if year is None else year
    cmd = [addlicense_bin]
    if check_mode:
        cmd.append("-check")
    cmd.extend(["-l", "apache", "-c", "Google LLC", "-y", str(target_year)])
    for pat in IGNORE_PATTERNS:
        if pat != "LICENSE":
            cmd.extend(["-ignore", pat])
    cmd.append(".")

    res = subprocess.run(cmd, cwd=repo_root)
    return res.returncode == 0


def get_tracked_files(repo_root: str) -> list[str]:
    """Retrieves all git-tracked files in the repository.

    Args:
        repo_root: Absolute path to the repository root directory.

    Returns:
        A list of absolute file paths tracked by git.
    """
    res = subprocess.run(
        ["git", "ls-files"],
        cwd=repo_root,
        capture_output=True,
        text=True,
        check=True,
    )
    return [os.path.join(repo_root, f) for f in res.stdout.splitlines()]


def process_files(
    repo_root: str, check_mode: bool, current_year: int | None = None
) -> list[str]:
    """Scans and fixes or checks copyright years and Apache URL schemes.

    addlicense only adds missing headers to un-headared files; it skips
    files with existing headers. This function inspects existing headers
    to validate Google LLC copyright years (2024 through the current year),
    strip non-compliant headers so addlicense can insert Apache headers,
    and convert HTTP Apache license links to HTTPS. Handles edge cases like
    empty files, generated files, multi-year ranges, and CRLF line endings.

    Args:
        repo_root: Absolute path to the repository root directory.
        check_mode: Whether to return errors without modifying files.
        current_year: Upper bound for valid copyright years. Defaults to the
          current calendar year.

    Returns:
        A list of error message strings found in check mode (empty if compliant).
    """
    max_year = current_copyright_year() if current_year is None else current_year
    files = get_tracked_files(repo_root)
    errors = []

    # Pattern matching HTTP Apache license URLs
    http_apache_pattern = re.compile(r"http:" + r"//www.apache.org/licenses")
    # Pattern matching top-of-file copyright headers
    comment_block_pattern = re.compile(
        r"^(?:\s*(?:#|//|/\*|\*|\*/).*?\n)*"
        r"\s*(?:#|//|/\*|\*)\s*Copyright\s+(?:\(c\)|©|\u00a9)?\s*(?:\d{4}|\d{4}-\d{4}).*?\n"
        r"(?:\s*(?:#|//|/\*|\*|\*/).*?\n)*\s*",
        re.IGNORECASE,
    )

    for filepath in files:
        rel_path = os.path.relpath(filepath, repo_root)
        if should_ignore(rel_path):
            continue

        try:
            with open(filepath, "r", encoding="utf-8") as f:
                original_content = f.read()
        except Exception:
            continue

        content = original_content

        # Skip empty files or auto-generated code
        if not content.strip() or is_generated_file(content):
            continue

        # Strip any non-Apache headers in fix mode
        if not check_mode:
            content = strip_incorrect_headers(content)

        # Normalize Windows CRLF line endings
        normalized_content = content.replace("\r\n", "\n")

        if check_mode:
            c_block = re.match(r"^\s*/\*.*?\*/\s*\n?", normalized_content, re.DOTALL)
            if c_block:
                hdr = c_block.group(0)
                hdr_lower = hdr.lower()
                if "copyright" in hdr_lower:
                    if (
                        "apache license" not in hdr_lower
                        and "apache.org/licenses" not in hdr_lower
                    ):
                        errors.append(f"Non-Apache license header found in: {rel_path}")
                    if hdr.lstrip().startswith("/**"):
                        errors.append(
                            f"Javadoc-style (/**) copyright header found in: {rel_path}"
                        )
            else:
                line_block = re.match(
                    r"^(?:\s*(?:#|//).*?\n)*"
                    r"\s*(?:#|//)\s*Copyright\s+(?:\(c\)|©|\u00a9)?\s*(?:\d{4}|\d{4}-\d{4}).*?\n"
                    r"(?:\s*(?:#|//).*?\n)*\s*",
                    normalized_content,
                    re.IGNORECASE,
                )
                if line_block:
                    hdr = line_block.group(0).lower()
                    if "apache license" not in hdr and "apache.org/licenses" not in hdr:
                        errors.append(f"Non-Apache license header found in: {rel_path}")

            if any(
                not is_valid_google_copyright_year(m.group("years"), max_year)
                for m in _GOOGLE_COPYRIGHT_PATTERN.finditer(normalized_content)
            ):
                errors.append(
                    f"Invalid Google copyright year found in: {rel_path}"
                    f" (expected a single year in {MIN_COPYRIGHT_YEAR}-{max_year})"
                )
            if http_apache_pattern.search(normalized_content):
                errors.append(f"HTTP Apache license URL found in: {rel_path}")
        else:
            new_content = _GOOGLE_COPYRIGHT_PATTERN.sub(
                lambda m: _normalize_google_copyright(m, max_year),
                normalized_content,
            )
            new_content = http_apache_pattern.sub(
                "https://www.apache.org/licenses", new_content
            )
            c_block = re.match(r"^\s*/\*.*?\*/\s*\n?", new_content, re.DOTALL)
            if c_block and "copyright" in c_block.group(0).lower():
                if c_block.group(0).lstrip().startswith("/**"):
                    new_content = re.sub(
                        r"^(\s*)/\*[*]+", r"\1/*", new_content, count=1
                    )

            # Write back if content modified or line endings normalized
            if new_content != original_content:
                with open(filepath, "w", encoding="utf-8") as f:
                    f.write(new_content)

    # Handle all LICENSE files separately (SPDX/pana standard requires http:// in LICENSE files)
    active_patterns = [p for p in IGNORE_PATTERNS if p != "LICENSE"]
    license_files = {
        f
        for f in files
        if os.path.basename(f) == "LICENSE"
        and not should_ignore(os.path.relpath(f, repo_root), patterns=active_patterns)
    }
    root_license = os.path.join(repo_root, "LICENSE")
    if os.path.exists(root_license):
        license_files.add(root_license)

    for filepath in sorted(license_files):
        rel_path = os.path.relpath(filepath, repo_root)
        if os.path.exists(filepath):
            with open(filepath, "r", encoding="utf-8") as f:
                lic_content = f.read()
            if check_mode:
                if ("https:" + "//www.apache.org/licenses") in lic_content:
                    errors.append(f"HTTPS Apache URL found in: {rel_path}")
            else:
                new_lic = lic_content.replace(
                    "https:" + "//www.apache.org/licenses",
                    "http:" + "//www.apache.org/licenses",
                )
                if new_lic != lic_content:
                    with open(filepath, "w", encoding="utf-8") as f:
                        f.write(new_lic)

    return errors


def main(argv: list[str] | None = None) -> None:
    """Main CLI entrypoint for license checking and fixing.

    Args:
        argv: Optional list of command-line arguments (defaults to sys.argv[1:]).
    """
    parser = argparse.ArgumentParser(
        description="Fix or check copyright notices and license headers."
    )
    parser.add_argument(
        "--check",
        action="store_true",
        help="Check license headers without modifying files",
    )
    args = parser.parse_args(argv)

    repo_root = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
    addlicense_bin = ensure_addlicense()

    if args.check:
        print("Running addlicense check...")
        addlicense_ok = run_addlicense(
            addlicense_bin, check_mode=True, repo_root=repo_root
        )
        print("Checking copyright years and license URLs...")
        errors = process_files(repo_root, check_mode=True)

        if not addlicense_ok or errors:
            print("\nLicense checks failed:", file=sys.stderr)
            for err in errors:
                print(f" - {err}", file=sys.stderr)
            sys.exit(1)
        print("All license and copyright checks passed successfully!")
    else:
        print("Pre-processing files to remove incorrect headers...")
        process_files(repo_root, check_mode=False)
        print("Adding missing Apache 2.0 license headers...")
        run_addlicense(addlicense_bin, check_mode=False, repo_root=repo_root)
        print("Updating copyright notices and license links...")
        process_files(repo_root, check_mode=False)
        print("License and copyright fixes applied successfully.")


if __name__ == "__main__":
    main()

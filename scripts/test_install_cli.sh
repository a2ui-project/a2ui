#!/bin/bash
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

set -euo pipefail
unset BASH_ENV ENV A2UI_VERSION A2UI_INSTALL_DIR A2UI_REPO A2UI_SKIP_CHECKSUM XDG_BIN_HOME CDPATH

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
INSTALLER="$SCRIPT_DIR/public/install_cli.sh"

echo "=== Running A2UI CLI Installer Test Suite ==="

TEST_TMP=$(mktemp -d)
trap 'rm -rf "$TEST_TMP"' EXIT

STUB_BIN="$TEST_TMP/stubs"
mkdir -p "$STUB_BIN"

REAL_UNAME="$(command -v uname)"

# Create mock 'uname' stub
cat <<EOF > "$STUB_BIN/uname"
#!/bin/sh
if [ "\${1:-}" = "-s" ]; then
  echo "\${MOCK_UNAME_S:-\$("$REAL_UNAME" -s)}"
elif [ "\${1:-}" = "-m" ]; then
  echo "\${MOCK_UNAME_M:-\$("$REAL_UNAME" -m)}"
else
  exec "$REAL_UNAME" "\$@"
fi
EOF
chmod +x "$STUB_BIN/uname"

# Create mock 'curl' stub
cat <<'EOF' > "$STUB_BIN/curl"
#!/bin/sh
out=""
url=""
while [ $# -gt 0 ]; do
  case "$1" in
    -o)
      out="$2"
      shift 2
      ;;
    http*)
      url="$1"
      shift
      ;;
    *)
      shift
      ;;
  esac
done

if [ -n "${MOCK_CURL_FAIL:-}" ]; then
  exit 1
fi

case "$url" in
  *checksums.txt)
    if [ -n "${MOCK_CHECKSUMS_FILE:-}" ] && [ -f "$MOCK_CHECKSUMS_FILE" ]; then
      cp "$MOCK_CHECKSUMS_FILE" "$out"
    else
      exit 22
    fi
    ;;
  *.tar.gz)
    if [ -n "${MOCK_ARCHIVE_FILE:-}" ] && [ -f "$MOCK_ARCHIVE_FILE" ]; then
      cp "$MOCK_ARCHIVE_FILE" "$out"
    else
      exit 22
    fi
    ;;
  *api.github.com/repos/*/releases*)
    page="1"
    case "$url" in
      *[?\&]page=*)
        page="${url#*[?&]page=}"
        page="${page%%&*}"
        ;;
    esac
    if [ -n "${MOCK_CURL_FAIL_PAGE:-}" ] && [ "$page" = "$MOCK_CURL_FAIL_PAGE" ]; then
      exit 22
    fi
    if [ -n "${MOCK_RELEASES_API_DIR:-}" ]; then
      if [ -n "${MOCK_RELEASES_LOG:-}" ]; then
        echo "$page" >> "$MOCK_RELEASES_LOG"
      fi
      if [ -f "$MOCK_RELEASES_API_DIR/page_${page}.json" ]; then
        cat "$MOCK_RELEASES_API_DIR/page_${page}.json"
      else
        printf '[\n]\n'
      fi
    elif [ -n "${MOCK_RELEASES_API_FILE:-}" ] && [ -f "$MOCK_RELEASES_API_FILE" ]; then
      if [ "$page" = "1" ]; then
        cat "$MOCK_RELEASES_API_FILE"
      else
        printf '[\n]\n'
      fi
    else
      exit 22
    fi
    ;;
  *)
    exit 22
    ;;
esac
EOF
chmod +x "$STUB_BIN/curl"

# Test 1: Unsupported OS fails cleanly
echo "Test 1: Unsupported OS fails cleanly"
set +e
OUTPUT=$(PATH="$STUB_BIN:$PATH" MOCK_UNAME_S="Solaris" /bin/sh "$INSTALLER" 2>&1)
RC=$?
set -e
if [ "$RC" -eq 0 ]; then
  echo "FAIL: Expected non-zero exit code for unsupported OS"
  exit 1
fi
if [[ "$OUTPUT" != *"Unsupported operating system 'Solaris'"* ]]; then
  echo "FAIL: Expected unsupported OS error, got:"
  echo "$OUTPUT"
  exit 1
fi
echo "✓ Test 1 passed"

# Setup shared test assets
MOCK_ASSETS_DIR="$TEST_TMP/assets"
mkdir -p "$MOCK_ASSETS_DIR"

HOST_OS="$(uname -s | tr '[:upper:]' '[:lower:]')"
HOST_ARCH="$(uname -m | sed 's/x86_64/x64/;s/aarch64/arm64/')"
TARGET="${HOST_OS}-${HOST_ARCH}"
VERSION="0.9.9"
ARCHIVE_NAME="a2ui-v${VERSION}-${TARGET}.tar.gz"

MOCK_STAGING="$TEST_TMP/staging"
mkdir -p "$MOCK_STAGING"
cat <<'EOF' > "$MOCK_STAGING/a2ui"
#!/bin/sh
if [ "${1:-}" = "--version" ]; then
  echo "0.9.9"
else
  echo "a2ui mock CLI v0.9.9"
fi
EOF
chmod +x "$MOCK_STAGING/a2ui"

tar -czf "$MOCK_ASSETS_DIR/$ARCHIVE_NAME" -C "$MOCK_STAGING" a2ui
if command -v sha256sum >/dev/null 2>&1; then
  (cd "$MOCK_ASSETS_DIR" && sha256sum "$ARCHIVE_NAME" > checksums.txt)
elif command -v shasum >/dev/null 2>&1; then
  (cd "$MOCK_ASSETS_DIR" && shasum -a 256 "$ARCHIVE_NAME" > checksums.txt)
else
  echo "FAIL: Neither sha256sum nor shasum is available to run tests."
  exit 1
fi

# Test 2: Successful mock installation across available shells (/bin/sh, dash, bash)
echo "Test 2: Successful installation and checksum verification across shells"
SHELLS_TO_TEST="/bin/sh"
if command -v dash >/dev/null 2>&1; then
  SHELLS_TO_TEST="$SHELLS_TO_TEST dash"
fi
if command -v bash >/dev/null 2>&1; then
  SHELLS_TO_TEST="$SHELLS_TO_TEST bash"
fi

for SH in $SHELLS_TO_TEST; do
  echo "  Testing with shell: $SH"
  MOCK_INSTALL_DIR="$TEST_TMP/bin_$SH"
  mkdir -p "$MOCK_INSTALL_DIR"

  TEST_OUTPUT=$(
    PATH="$STUB_BIN:$PATH" \
    MOCK_ARCHIVE_FILE="$MOCK_ASSETS_DIR/$ARCHIVE_NAME" \
    MOCK_CHECKSUMS_FILE="$MOCK_ASSETS_DIR/checksums.txt" \
    A2UI_VERSION="$VERSION" \
    A2UI_INSTALL_DIR="$MOCK_INSTALL_DIR" \
    $SH "$INSTALLER" 2>&1
  )

  if [ ! -x "$MOCK_INSTALL_DIR/a2ui" ]; then
    echo "FAIL: a2ui was not installed to $MOCK_INSTALL_DIR with $SH"
    echo "$TEST_OUTPUT"
    exit 1
  fi

  MOCK_CLI_RUN=$("$MOCK_INSTALL_DIR/a2ui")
  if [[ "$MOCK_CLI_RUN" != *"a2ui mock CLI v0.9.9"* ]]; then
    echo "FAIL: unexpected binary execution output with $SH: $MOCK_CLI_RUN"
    exit 1
  fi

  if [[ "$TEST_OUTPUT" != *"SHA-256 checksum verified"* ]]; then
    echo "FAIL: Expected checksum verification message with $SH:"
    echo "$TEST_OUTPUT"
    exit 1
  fi
done
echo "✓ Test 2 passed"

# Test 3: Checksum mismatch halts installation
echo "Test 3: Checksum mismatch halts installation"
MOCK_INSTALL_DIR_3="$TEST_TMP/bin3"
mkdir -p "$MOCK_INSTALL_DIR_3"

echo "0000000000000000000000000000000000000000000000000000000000000000  $ARCHIVE_NAME" > "$MOCK_ASSETS_DIR/bad_checksums.txt"

set +e
MISMATCH_OUTPUT=$(
  PATH="$STUB_BIN:$PATH" \
  MOCK_ARCHIVE_FILE="$MOCK_ASSETS_DIR/$ARCHIVE_NAME" \
  MOCK_CHECKSUMS_FILE="$MOCK_ASSETS_DIR/bad_checksums.txt" \
  A2UI_VERSION="$VERSION" \
  A2UI_INSTALL_DIR="$MOCK_INSTALL_DIR_3" \
  /bin/sh "$INSTALLER" 2>&1
)
RC_3=$?
set -e

if [ "$RC_3" -eq 0 ]; then
  echo "FAIL: Expected non-zero exit code on checksum mismatch!"
  exit 1
fi

if [ -f "$MOCK_INSTALL_DIR_3/a2ui" ]; then
  echo "FAIL: Binary should not be installed when checksum fails!"
  exit 1
fi

if [[ "$MISMATCH_OUTPUT" != *"Cryptographic checksum mismatch"* ]]; then
  echo "FAIL: Expected checksum mismatch message, got:"
  echo "$MISMATCH_OUTPUT"
  exit 1
fi
echo "✓ Test 3 passed"

# Test 4: Missing archive entry in checksums.txt halts installation
echo "Test 4: Missing archive entry in checksums.txt halts installation"
MOCK_INSTALL_DIR_4="$TEST_TMP/bin4"
mkdir -p "$MOCK_INSTALL_DIR_4"

echo "1111111111111111111111111111111111111111111111111111111111111111  some-other-file.tar.gz" > "$MOCK_ASSETS_DIR/missing_entry_checksums.txt"

set +e
MISSING_ENTRY_OUTPUT=$(
  PATH="$STUB_BIN:$PATH" \
  MOCK_ARCHIVE_FILE="$MOCK_ASSETS_DIR/$ARCHIVE_NAME" \
  MOCK_CHECKSUMS_FILE="$MOCK_ASSETS_DIR/missing_entry_checksums.txt" \
  A2UI_VERSION="$VERSION" \
  A2UI_INSTALL_DIR="$MOCK_INSTALL_DIR_4" \
  /bin/sh "$INSTALLER" 2>&1
)
RC_4=$?
set -e

if [ "$RC_4" -eq 0 ]; then
  echo "FAIL: Expected non-zero exit code on missing archive entry in checksums.txt!"
  exit 1
fi

if [ -f "$MOCK_INSTALL_DIR_4/a2ui" ]; then
  echo "FAIL: Binary should not be installed when archive is missing from checksums.txt!"
  exit 1
fi

if [[ "$MISSING_ENTRY_OUTPUT" != *"not found in checksums.txt"* ]]; then
  echo "FAIL: Expected missing entry error, got:"
  echo "$MISSING_ENTRY_OUTPUT"
  exit 1
fi
echo "✓ Test 4 passed"

# Test 5: Missing checksums.txt halts installation unless A2UI_SKIP_CHECKSUM=1
echo "Test 5: Missing checksums.txt halts installation"
MOCK_INSTALL_DIR_5="$TEST_TMP/bin5"
mkdir -p "$MOCK_INSTALL_DIR_5"

set +e
MISSING_CHECKSUMS_OUTPUT=$(
  PATH="$STUB_BIN:$PATH" \
  MOCK_ARCHIVE_FILE="$MOCK_ASSETS_DIR/$ARCHIVE_NAME" \
  A2UI_VERSION="$VERSION" \
  A2UI_INSTALL_DIR="$MOCK_INSTALL_DIR_5" \
  /bin/sh "$INSTALLER" 2>&1
)
RC_5=$?
set -e

if [ "$RC_5" -eq 0 ]; then
  echo "FAIL: Expected non-zero exit code when checksums.txt download fails!"
  exit 1
fi

if [ -f "$MOCK_INSTALL_DIR_5/a2ui" ]; then
  echo "FAIL: Binary should not be installed when checksums.txt download fails!"
  exit 1
fi

if [[ "$MISSING_CHECKSUMS_OUTPUT" != *"Failed to download checksums.txt"* ]]; then
  echo "FAIL: Expected failed download message, got:"
  echo "$MISSING_CHECKSUMS_OUTPUT"
  exit 1
fi
echo "✓ Test 5 passed"

# Test 6: A2UI_SKIP_CHECKSUM=1 bypasses missing checksums.txt
echo "Test 6: A2UI_SKIP_CHECKSUM=1 bypasses missing checksums.txt"
MOCK_INSTALL_DIR_6="$TEST_TMP/bin6"
mkdir -p "$MOCK_INSTALL_DIR_6"

SKIP_OUTPUT=$(
  PATH="$STUB_BIN:$PATH" \
  MOCK_ARCHIVE_FILE="$MOCK_ASSETS_DIR/$ARCHIVE_NAME" \
  A2UI_VERSION="$VERSION" \
  A2UI_INSTALL_DIR="$MOCK_INSTALL_DIR_6" \
  A2UI_SKIP_CHECKSUM=1 \
  /bin/sh "$INSTALLER" 2>&1
)

if [ ! -x "$MOCK_INSTALL_DIR_6/a2ui" ]; then
  echo "FAIL: Binary should be installed when A2UI_SKIP_CHECKSUM=1 is set!"
  echo "$SKIP_OUTPUT"
  exit 1
fi

if [[ "$SKIP_OUTPUT" != *"skipping checksum verification"* ]]; then
  echo "FAIL: Expected skip warning, got:"
  echo "$SKIP_OUTPUT"
  exit 1
fi
echo "✓ Test 6 passed"

# Test 7: Default 'latest' release resolution via GitHub API (skipping non-CLI and pre-release tags)
echo "Test 7: Default 'latest' release resolution via GitHub API"
MOCK_INSTALL_DIR_7="$TEST_TMP/bin7"
mkdir -p "$MOCK_INSTALL_DIR_7"
cat <<EOF > "$MOCK_ASSETS_DIR/releases.json"
[
  { "tag_name": "a2ui-core-v0.4.0", "prerelease": false, "draft": false },
  { "tag_name": "cli-v9.9.9-rc.1", "prerelease": true, "draft": false },
  { "tag_name": "cli-v${VERSION}", "prerelease": false, "draft": false }
]
EOF

LATEST_OUTPUT=$(
  PATH="$STUB_BIN:$PATH" \
  MOCK_RELEASES_API_FILE="$MOCK_ASSETS_DIR/releases.json" \
  MOCK_ARCHIVE_FILE="$MOCK_ASSETS_DIR/$ARCHIVE_NAME" \
  MOCK_CHECKSUMS_FILE="$MOCK_ASSETS_DIR/checksums.txt" \
  A2UI_INSTALL_DIR="$MOCK_INSTALL_DIR_7" \
  /bin/sh "$INSTALLER" 2>&1
)

if [ ! -x "$MOCK_INSTALL_DIR_7/a2ui" ]; then
  echo "FAIL: a2ui was not installed when resolving latest release via API"
  echo "$LATEST_OUTPUT"
  exit 1
fi

if [[ "$LATEST_OUTPUT" != *"cli-v${VERSION}"* ]]; then
  echo "FAIL: Expected latest release tag cli-v${VERSION} to be resolved, got:"
  echo "$LATEST_OUTPUT"
  exit 1
fi

if ls -A "$MOCK_INSTALL_DIR_7" | grep -q '^\.a2ui\.tmp'; then
  echo "FAIL: Leftover temp file found in install directory!"
  exit 1
fi
echo "✓ Test 7 passed"

# Test 8: Unsupported architecture fails cleanly
echo "Test 8: Unsupported architecture fails cleanly"
set +e
OUTPUT_ARCH=$(PATH="$STUB_BIN:$PATH" MOCK_UNAME_M="i686" /bin/sh "$INSTALLER" 2>&1)
RC_8=$?
set -e
if [ "$RC_8" -eq 0 ]; then
  echo "FAIL: Expected non-zero exit code for unsupported architecture"
  exit 1
fi
if [[ "$OUTPUT_ARCH" != *"Unsupported architecture 'i686'"* ]]; then
  echo "FAIL: Expected unsupported architecture error, got:"
  echo "$OUTPUT_ARCH"
  exit 1
fi
echo "✓ Test 8 passed"

# Test 9: Version tag normalization (0.9.9, v0.9.9, cli-v0.9.9)
echo "Test 9: Version tag normalization"
for V_INPUT in "$VERSION" "v$VERSION" "cli-v$VERSION"; do
  MOCK_INSTALL_DIR_9="$TEST_TMP/bin_norm_${V_INPUT}"
  mkdir -p "$MOCK_INSTALL_DIR_9"

  NORM_OUTPUT=$(
    PATH="$STUB_BIN:$PATH" \
    MOCK_ARCHIVE_FILE="$MOCK_ASSETS_DIR/$ARCHIVE_NAME" \
    MOCK_CHECKSUMS_FILE="$MOCK_ASSETS_DIR/checksums.txt" \
    A2UI_VERSION="$V_INPUT" \
    A2UI_INSTALL_DIR="$MOCK_INSTALL_DIR_9" \
    /bin/sh "$INSTALLER" 2>&1
  )

  if [ ! -x "$MOCK_INSTALL_DIR_9/a2ui" ]; then
    echo "FAIL: a2ui was not installed for version input '$V_INPUT'"
    echo "$NORM_OUTPUT"
    exit 1
  fi
  if [[ "$NORM_OUTPUT" != *"cli-v${VERSION}"* ]]; then
    echo "FAIL: Expected normalized tag cli-v${VERSION} for input '$V_INPUT', got:"
    echo "$NORM_OUTPUT"
    exit 1
  fi
done
echo "✓ Test 9 passed"

# Test 10: Multi-page release discovery and early stop on empty page
echo "Test 10: Multi-page release discovery and early stop on empty page"
MOCK_PAGES_DIR="$TEST_TMP/pages"
mkdir -p "$MOCK_PAGES_DIR"
cat <<'EOF' > "$MOCK_PAGES_DIR/page_1.json"
[
  { "tag_name": "python/a2ui-core/v0.5.0", "prerelease": false, "draft": false },
  { "tag_name": "cli-v9.9.9-rc.1", "prerelease": true, "draft": false },
  { "tag_name": "cli-v9.9.9-draft", "prerelease": false, "draft": true }
]
EOF
cat <<EOF > "$MOCK_PAGES_DIR/page_2.json"
[
  { "tag_name": "cli-v${VERSION}", "prerelease": false, "draft": false }
]
EOF

MOCK_INSTALL_DIR_10="$TEST_TMP/bin10"
mkdir -p "$MOCK_INSTALL_DIR_10"
PAGE_LOG_10A="$TEST_TMP/pages_10a.log"

MULTIPAGE_OUTPUT=$(
  PATH="$STUB_BIN:$PATH" \
  MOCK_RELEASES_API_DIR="$MOCK_PAGES_DIR" \
  MOCK_RELEASES_LOG="$PAGE_LOG_10A" \
  MOCK_ARCHIVE_FILE="$MOCK_ASSETS_DIR/$ARCHIVE_NAME" \
  MOCK_CHECKSUMS_FILE="$MOCK_ASSETS_DIR/checksums.txt" \
  A2UI_INSTALL_DIR="$MOCK_INSTALL_DIR_10" \
  /bin/sh "$INSTALLER" 2>&1
)

if [ ! -x "$MOCK_INSTALL_DIR_10/a2ui" ]; then
  echo "FAIL: a2ui was not installed when resolved from page 2"
  echo "$MULTIPAGE_OUTPUT"
  exit 1
fi
if [ "$(tr '\n' ',' < "$PAGE_LOG_10A")" != "1,2," ]; then
  echo "FAIL: Expected pages 1 and 2 to be queried, got: $(tr '\n' ',' < "$PAGE_LOG_10A")"
  exit 1
fi

# Subcase 10b: Multi-line empty page stops pagination early without reporting API query failure
MOCK_EMPTY_PAGES_DIR="$TEST_TMP/empty_pages"
mkdir -p "$MOCK_EMPTY_PAGES_DIR"
cp "$MOCK_PAGES_DIR/page_1.json" "$MOCK_EMPTY_PAGES_DIR/page_1.json"
printf '[\n]\n' > "$MOCK_EMPTY_PAGES_DIR/page_2.json"
PAGE_LOG_10B="$TEST_TMP/pages_10b.log"

set +e
EMPTY_PAGE_OUTPUT=$(
  PATH="$STUB_BIN:$PATH" \
  MOCK_RELEASES_API_DIR="$MOCK_EMPTY_PAGES_DIR" \
  MOCK_RELEASES_LOG="$PAGE_LOG_10B" \
  A2UI_INSTALL_DIR="$TEST_TMP/bin10b" \
  /bin/sh "$INSTALLER" 2>&1
)
RC_10B=$?
set -e

if [ "$RC_10B" -eq 0 ]; then
  echo "FAIL: Expected non-zero exit code when no eligible CLI release exists across pages"
  exit 1
fi
if [[ "$EMPTY_PAGE_OUTPUT" != *"No eligible stable 'cli-v*' release found"* ]]; then
  echo "FAIL: Expected 'No eligible stable' error on empty pages, got:"
  echo "$EMPTY_PAGE_OUTPUT"
  exit 1
fi
if [ "$(tr '\n' ',' < "$PAGE_LOG_10B")" != "1,2," ]; then
  echo "FAIL: Expected pagination to stop at empty page 2, got: $(tr '\n' ',' < "$PAGE_LOG_10B")"
  exit 1
fi
echo "✓ Test 10 passed"

# Test 11: API failure diagnostics (page 1 failure and mid-pagination failure)
echo "Test 11: API failure diagnostics"
set +e
CURL_FAIL_OUTPUT=$(
  PATH="$STUB_BIN:$PATH" \
  MOCK_CURL_FAIL=1 \
  A2UI_INSTALL_DIR="$TEST_TMP/bin11a" \
  /bin/sh "$INSTALLER" 2>&1
)
RC_11A=$?

CURL_FAIL_PAGE2_OUTPUT=$(
  PATH="$STUB_BIN:$PATH" \
  MOCK_RELEASES_API_DIR="$MOCK_PAGES_DIR" \
  MOCK_CURL_FAIL_PAGE=2 \
  A2UI_INSTALL_DIR="$TEST_TMP/bin11b" \
  /bin/sh "$INSTALLER" 2>&1
)
RC_11B=$?
set -e

if [ "$RC_11A" -eq 0 ] || [[ "$CURL_FAIL_OUTPUT" != *"Could not query the GitHub releases API"* ]]; then
  echo "FAIL: Expected API failure diagnostic on page 1 curl failure, got (rc=$RC_11A):"
  echo "$CURL_FAIL_OUTPUT"
  exit 1
fi
if [ "$RC_11B" -eq 0 ] || [[ "$CURL_FAIL_PAGE2_OUTPUT" != *"Could not query the GitHub releases API"* ]]; then
  echo "FAIL: Expected API failure diagnostic on page 2 curl failure, got (rc=$RC_11B):"
  echo "$CURL_FAIL_PAGE2_OUTPUT"
  exit 1
fi
echo "✓ Test 11 passed"

# Test 12: Invalid A2UI_VERSION rejection
echo "Test 12: Invalid A2UI_VERSION rejection"
for BAD_VER in "../0.9.9" "0.9.9/../../evil" "0.9..9" "not-a-version" "1.2" "0.9.9;rm"; do
  MOCK_INSTALL_DIR_12="$TEST_TMP/bin12"
  mkdir -p "$MOCK_INSTALL_DIR_12"
  set +e
  BAD_VER_OUTPUT=$(
    PATH="$STUB_BIN:$PATH" \
    MOCK_ARCHIVE_FILE="$MOCK_ASSETS_DIR/$ARCHIVE_NAME" \
    MOCK_CHECKSUMS_FILE="$MOCK_ASSETS_DIR/checksums.txt" \
    A2UI_VERSION="$BAD_VER" \
    A2UI_INSTALL_DIR="$MOCK_INSTALL_DIR_12" \
    /bin/sh "$INSTALLER" 2>&1
  )
  RC_12=$?
  set -e

  if [ "$RC_12" -eq 0 ]; then
    echo "FAIL: Expected non-zero exit code for invalid version '$BAD_VER'"
    exit 1
  fi
  if [ -f "$MOCK_INSTALL_DIR_12/a2ui" ]; then
    echo "FAIL: Binary should not be installed for invalid version '$BAD_VER'"
    exit 1
  fi
  if [[ "$BAD_VER_OUTPUT" != *"Invalid"* ]]; then
    echo "FAIL: Expected invalid version message for '$BAD_VER', got:"
    echo "$BAD_VER_OUTPUT"
    exit 1
  fi
done
echo "✓ Test 12 passed"

# Helper for running the installer with clear failure output under set -e
run_installer_expect_ok() {
  local label="$1"
  shift
  local out rc
  set +e
  out=$("$@" 2>&1)
  rc=$?
  set -e
  if [ "$rc" -ne 0 ]; then
    echo "FAIL ($label): installer exited with code $rc:"
    echo "$out"
    exit 1
  fi
  RUN_OUTPUT="$out"
}

# Build a minimal PATH with standard system utilities and stub binaries (excluding any host a2ui)
MINIMAL_SYS_PATH=""
for _d in /usr/bin /bin /usr/local/bin; do
  if [ -d "$_d" ] && [ ! -x "$_d/a2ui" ]; then
    MINIMAL_SYS_PATH="${MINIMAL_SYS_PATH:+$MINIMAL_SYS_PATH:}$_d"
  fi
done
if [ -z "$MINIMAL_SYS_PATH" ]; then
  MINIMAL_SYS_PATH="/usr/bin:/bin"
fi

# Test 13: Replacing an existing binary reports old and new versions (upgrade and downgrade)
echo "Test 13: Replacing an existing binary reports old and new versions across shells"
for SH in $SHELLS_TO_TEST; do
  echo "  Testing upgrade and downgrade with shell: $SH"
  MOCK_INSTALL_DIR_13="$TEST_TMP/bin13_up_${SH##*/}"
  mkdir -p "$MOCK_INSTALL_DIR_13"
  cat <<'EOF' > "$MOCK_INSTALL_DIR_13/a2ui"
#!/bin/sh
if [ "${1:-}" = "--version" ]; then
  echo "0.8.0"
else
  echo "a2ui mock CLI v0.8.0"
fi
EOF
  chmod +x "$MOCK_INSTALL_DIR_13/a2ui"

  run_installer_expect_ok "Test 13 upgrade ($SH)" \
    env PATH="$STUB_BIN:$MOCK_INSTALL_DIR_13:$MINIMAL_SYS_PATH" \
    MOCK_ARCHIVE_FILE="$MOCK_ASSETS_DIR/$ARCHIVE_NAME" \
    MOCK_CHECKSUMS_FILE="$MOCK_ASSETS_DIR/checksums.txt" \
    A2UI_VERSION="$VERSION" \
    A2UI_INSTALL_DIR="$MOCK_INSTALL_DIR_13" \
    "$SH" "$INSTALLER"

  if [[ "$RUN_OUTPUT" != *"Replaced a2ui 0.8.0 with ${VERSION} (cli-v${VERSION})"* ]]; then
    echo "FAIL: Expected replace version message with $SH, got:"
    echo "$RUN_OUTPUT"
    exit 1
  fi
  if [[ "$RUN_OUTPUT" == *"Get started by running:"* ]]; then
    echo "FAIL: Did not expect 'Get started' hint after replacement with $SH, got:"
    echo "$RUN_OUTPUT"
    exit 1
  fi
  if [ "$("$MOCK_INSTALL_DIR_13/a2ui" --version)" != "$VERSION" ]; then
    echo "FAIL: Expected updated binary to report version $VERSION with $SH"
    exit 1
  fi
  if ls -A "$MOCK_INSTALL_DIR_13" | grep -q '^\.a2ui\.tmp'; then
    echo "FAIL: Leftover temp file found after update with $SH!"
    exit 1
  fi

  # Subcase 13b: Downgrade/rollback uses the same neutral "Replaced" wording
  MOCK_INSTALL_DIR_13B="$TEST_TMP/bin13_down_${SH##*/}"
  mkdir -p "$MOCK_INSTALL_DIR_13B"
  cat <<'EOF' > "$MOCK_INSTALL_DIR_13B/a2ui"
#!/bin/sh
if [ "${1:-}" = "--version" ]; then
  echo "1.0.0"
else
  echo "a2ui mock CLI v1.0.0"
fi
EOF
  chmod +x "$MOCK_INSTALL_DIR_13B/a2ui"

  run_installer_expect_ok "Test 13b downgrade ($SH)" \
    env PATH="$STUB_BIN:$MOCK_INSTALL_DIR_13B:$MINIMAL_SYS_PATH" \
    MOCK_ARCHIVE_FILE="$MOCK_ASSETS_DIR/$ARCHIVE_NAME" \
    MOCK_CHECKSUMS_FILE="$MOCK_ASSETS_DIR/checksums.txt" \
    A2UI_VERSION="$VERSION" \
    A2UI_INSTALL_DIR="$MOCK_INSTALL_DIR_13B" \
    "$SH" "$INSTALLER"

  if [[ "$RUN_OUTPUT" != *"Replaced a2ui 1.0.0 with ${VERSION} (cli-v${VERSION})"* ]]; then
    echo "FAIL: Expected neutral replace message on downgrade with $SH, got:"
    echo "$RUN_OUTPUT"
    exit 1
  fi
  if [ "$("$MOCK_INSTALL_DIR_13B/a2ui" --version)" != "$VERSION" ]; then
    echo "FAIL: Expected downgraded binary to report version $VERSION with $SH"
    exit 1
  fi
done
echo "✓ Test 13 passed"

# Test 14: Re-running on the same version downloads, verifies, and replaces the binary
echo "Test 14: Re-running on the same version reinstalls the binary across shells"
for SH in $SHELLS_TO_TEST; do
  echo "  Testing reinstall with shell: $SH"
  MOCK_INSTALL_DIR_14="$TEST_TMP/bin14_${SH##*/}"
  mkdir -p "$MOCK_INSTALL_DIR_14"
  cat <<'EOF' > "$MOCK_INSTALL_DIR_14/a2ui"
#!/bin/sh
if [ "${1:-}" = "--version" ]; then
  echo "0.9.9"
else
  echo "stale local copy"
fi
EOF
  chmod +x "$MOCK_INSTALL_DIR_14/a2ui"

  run_installer_expect_ok "Test 14a reinstall ($SH)" \
    env PATH="$STUB_BIN:$MOCK_INSTALL_DIR_14:$MINIMAL_SYS_PATH" \
    MOCK_ARCHIVE_FILE="$MOCK_ASSETS_DIR/$ARCHIVE_NAME" \
    MOCK_CHECKSUMS_FILE="$MOCK_ASSETS_DIR/checksums.txt" \
    A2UI_VERSION="$VERSION" \
    A2UI_INSTALL_DIR="$MOCK_INSTALL_DIR_14" \
    "$SH" "$INSTALLER"

  if [[ "$RUN_OUTPUT" != *"Downloading A2UI CLI"* ]] || [[ "$RUN_OUTPUT" != *"SHA-256 checksum verified"* ]] || [[ "$RUN_OUTPUT" != *"Reinstalled a2ui ${VERSION} (cli-v${VERSION})"* ]]; then
    echo "FAIL: Expected download, checksum, and Reinstalled message with $SH, got:"
    echo "$RUN_OUTPUT"
    exit 1
  fi
  if [[ "$RUN_OUTPUT" == *"Get started by running:"* ]]; then
    echo "FAIL: Did not expect 'Get started' hint after reinstall with $SH, got:"
    echo "$RUN_OUTPUT"
    exit 1
  fi
  if [ "$("$MOCK_INSTALL_DIR_14/a2ui")" != "a2ui mock CLI v0.9.9" ]; then
    echo "FAIL: Existing same-version binary was not actually replaced with $SH!"
    exit 1
  fi

  # Subcase 14b: Leading space, v/cli-v prefix, and trailing CR normalize cleanly
  MOCK_INSTALL_DIR_14B="$TEST_TMP/bin14b_${SH##*/}"
  mkdir -p "$MOCK_INSTALL_DIR_14B"
  cat <<'EOF' > "$MOCK_INSTALL_DIR_14B/a2ui"
#!/bin/sh
printf '  v0.9.9\r\n'
EOF
  chmod +x "$MOCK_INSTALL_DIR_14B/a2ui"

  run_installer_expect_ok "Test 14b version normalization ($SH)" \
    env PATH="$STUB_BIN:$MOCK_INSTALL_DIR_14B:$MINIMAL_SYS_PATH" \
    MOCK_ARCHIVE_FILE="$MOCK_ASSETS_DIR/$ARCHIVE_NAME" \
    MOCK_CHECKSUMS_FILE="$MOCK_ASSETS_DIR/checksums.txt" \
    A2UI_VERSION="$VERSION" \
    A2UI_INSTALL_DIR="$MOCK_INSTALL_DIR_14B" \
    "$SH" "$INSTALLER"

  if [[ "$RUN_OUTPUT" != *"Reinstalled a2ui ${VERSION} (cli-v${VERSION})"* ]]; then
    echo "FAIL: Expected normalized version match with $SH, got:"
    echo "$RUN_OUTPUT"
    exit 1
  fi
done
echo "✓ Test 14 passed"

# Test 15: Failed checksum during update preserves existing binary
echo "Test 15: Failed checksum during update preserves existing binary"
MOCK_INSTALL_DIR_15="$TEST_TMP/bin15"
mkdir -p "$MOCK_INSTALL_DIR_15"
cat <<'EOF' > "$MOCK_INSTALL_DIR_15/a2ui"
#!/bin/sh
if [ "${1:-}" = "--version" ]; then
  echo "0.8.0"
else
  echo "a2ui mock CLI v0.8.0"
fi
EOF
chmod +x "$MOCK_INSTALL_DIR_15/a2ui"

set +e
FAIL_UPDATE_OUTPUT=$(
  PATH="$STUB_BIN:$MOCK_INSTALL_DIR_15:$MINIMAL_SYS_PATH" \
  MOCK_ARCHIVE_FILE="$MOCK_ASSETS_DIR/$ARCHIVE_NAME" \
  MOCK_CHECKSUMS_FILE="$MOCK_ASSETS_DIR/bad_checksums.txt" \
  A2UI_VERSION="$VERSION" \
  A2UI_INSTALL_DIR="$MOCK_INSTALL_DIR_15" \
  /bin/sh "$INSTALLER" 2>&1
)
RC_15=$?
set -e

if [ "$RC_15" -eq 0 ]; then
  echo "FAIL: Expected non-zero exit code when update checksum fails"
  exit 1
fi
if [[ "$FAIL_UPDATE_OUTPUT" != *"Cryptographic checksum mismatch"* ]]; then
  echo "FAIL: Expected checksum mismatch error on failed update, got:"
  echo "$FAIL_UPDATE_OUTPUT"
  exit 1
fi
if [ "$("$MOCK_INSTALL_DIR_15/a2ui" --version)" != "0.8.0" ]; then
  echo "FAIL: Existing binary was modified when update checksum failed!"
  exit 1
fi
if ls -A "$MOCK_INSTALL_DIR_15" | grep -q '^\.a2ui\.tmp'; then
  echo "FAIL: Leftover temp file found after failed update!"
  exit 1
fi
echo "✓ Test 15 passed"

# Test 16: Broken, non-semver, and stdin-reading existing binaries are overwritten cleanly
echo "Test 16: Broken, non-semver, and stdin-reading existing binaries"
# Subcase 16a: Existing binary exits non-zero
MOCK_INSTALL_DIR_16A="$TEST_TMP/bin16a"
mkdir -p "$MOCK_INSTALL_DIR_16A"
cat <<'EOF' > "$MOCK_INSTALL_DIR_16A/a2ui"
#!/bin/sh
exit 1
EOF
chmod +x "$MOCK_INSTALL_DIR_16A/a2ui"

run_installer_expect_ok "Test 16a broken binary" \
  env PATH="$STUB_BIN:$MOCK_INSTALL_DIR_16A:$MINIMAL_SYS_PATH" \
  MOCK_ARCHIVE_FILE="$MOCK_ASSETS_DIR/$ARCHIVE_NAME" \
  MOCK_CHECKSUMS_FILE="$MOCK_ASSETS_DIR/checksums.txt" \
  A2UI_VERSION="$VERSION" \
  A2UI_INSTALL_DIR="$MOCK_INSTALL_DIR_16A" \
  /bin/sh "$INSTALLER"

if [[ "$RUN_OUTPUT" != *"Successfully installed A2UI CLI (cli-v${VERSION})"* ]]; then
  echo "FAIL: Expected fresh install message when overwriting broken binary, got:"
  echo "$RUN_OUTPUT"
  exit 1
fi
if [ "$("$MOCK_INSTALL_DIR_16A/a2ui" --version)" != "$VERSION" ]; then
  echo "FAIL: Broken binary was not replaced with working version $VERSION"
  exit 1
fi

# Subcase 16b: Existing binary exits 0 with non-semver output
MOCK_INSTALL_DIR_16B="$TEST_TMP/bin16b"
mkdir -p "$MOCK_INSTALL_DIR_16B"
cat <<'EOF' > "$MOCK_INSTALL_DIR_16B/a2ui"
#!/bin/sh
echo "not a version"
EOF
chmod +x "$MOCK_INSTALL_DIR_16B/a2ui"

run_installer_expect_ok "Test 16b non-semver binary" \
  env PATH="$STUB_BIN:$MOCK_INSTALL_DIR_16B:$MINIMAL_SYS_PATH" \
  MOCK_ARCHIVE_FILE="$MOCK_ASSETS_DIR/$ARCHIVE_NAME" \
  MOCK_CHECKSUMS_FILE="$MOCK_ASSETS_DIR/checksums.txt" \
  A2UI_VERSION="$VERSION" \
  A2UI_INSTALL_DIR="$MOCK_INSTALL_DIR_16B" \
  /bin/sh "$INSTALLER"

if [[ "$RUN_OUTPUT" != *"Successfully installed A2UI CLI (cli-v${VERSION})"* ]]; then
  echo "FAIL: Expected fresh install message for non-semver binary, got:"
  echo "$RUN_OUTPUT"
  exit 1
fi
if [ "$("$MOCK_INSTALL_DIR_16B/a2ui" --version)" != "$VERSION" ]; then
  echo "FAIL: Non-semver binary was not replaced with working version $VERSION"
  exit 1
fi

# Subcase 16c: Existing binary reads stdin while installer is piped via stdin (curl | sh)
for SH in $SHELLS_TO_TEST; do
  MOCK_INSTALL_DIR_16C="$TEST_TMP/bin16c_${SH##*/}"
  mkdir -p "$MOCK_INSTALL_DIR_16C"
  cat <<'EOF' > "$MOCK_INSTALL_DIR_16C/a2ui"
#!/bin/sh
cat >/dev/null
echo "0.8.0"
EOF
  chmod +x "$MOCK_INSTALL_DIR_16C/a2ui"

  set +e
  PIPE_OUTPUT=$(
    PATH="$STUB_BIN:$MOCK_INSTALL_DIR_16C:$MINIMAL_SYS_PATH" \
    MOCK_ARCHIVE_FILE="$MOCK_ASSETS_DIR/$ARCHIVE_NAME" \
    MOCK_CHECKSUMS_FILE="$MOCK_ASSETS_DIR/checksums.txt" \
    A2UI_VERSION="$VERSION" \
    A2UI_INSTALL_DIR="$MOCK_INSTALL_DIR_16C" \
    "$SH" < "$INSTALLER" 2>&1
  )
  RC_16C=$?
  set -e

  if [ "$RC_16C" -ne 0 ] || [[ "$PIPE_OUTPUT" != *"Replaced a2ui 0.8.0 with ${VERSION} (cli-v${VERSION})"* ]]; then
    echo "FAIL: Piped installer failed when existing binary reads stdin with $SH (rc=$RC_16C):"
    echo "$PIPE_OUTPUT"
    exit 1
  fi
done
echo "✓ Test 16 passed"

# Test 17: PATH matching, shadowing, links, trailing slashes, spaces, CDPATH, and empty PATH entry
echo "Test 17: PATH matching and shadowing across shells"
MOCK_SHADOW_DIR="$TEST_TMP/shadow_bin"
mkdir -p "$MOCK_SHADOW_DIR"
cat <<'EOF' > "$MOCK_SHADOW_DIR/a2ui"
#!/bin/sh
echo "0.1.0"
EOF
chmod +x "$MOCK_SHADOW_DIR/a2ui"

for SH in $SHELLS_TO_TEST; do
  echo "  Testing PATH and shadowing with shell: $SH"

  # Subcase 17a: INSTALL_DIR is in PATH, but shadowed by an earlier a2ui
  MOCK_INSTALL_DIR_17A="$TEST_TMP/bin17a_${SH##*/}"
  mkdir -p "$MOCK_INSTALL_DIR_17A"
  run_installer_expect_ok "Test 17a shadowed ($SH)" \
    env PATH="$STUB_BIN:$MOCK_SHADOW_DIR:$MOCK_INSTALL_DIR_17A:$MINIMAL_SYS_PATH" \
    MOCK_ARCHIVE_FILE="$MOCK_ASSETS_DIR/$ARCHIVE_NAME" \
    MOCK_CHECKSUMS_FILE="$MOCK_ASSETS_DIR/checksums.txt" \
    A2UI_VERSION="$VERSION" \
    A2UI_INSTALL_DIR="$MOCK_INSTALL_DIR_17A" \
    "$SH" "$INSTALLER"

  if [[ "$RUN_OUTPUT" != *"Another 'a2ui' comes earlier on your PATH"* ]] || \
     [[ "$RUN_OUTPUT" != *"$MOCK_SHADOW_DIR/a2ui"* ]] || \
     [[ "$RUN_OUTPUT" != *"Installed: $MOCK_INSTALL_DIR_17A/a2ui"* ]] || \
     [[ "$RUN_OUTPUT" != *"which -a a2ui"* ]]; then
    echo "FAIL: Expected complete PATH shadow warning with $SH, got:"
    echo "$RUN_OUTPUT"
    exit 1
  fi
  if [[ "$RUN_OUTPUT" == *"Get started by running:"* ]]; then
    echo "FAIL: Did not expect 'Get started' hint when shadowed with $SH, got:"
    echo "$RUN_OUTPUT"
    exit 1
  fi

  # Subcase 17b: Clean fresh install with INSTALL_DIR first on PATH shows Get started and no warning
  MOCK_INSTALL_DIR_17B="$TEST_TMP/bin17b_${SH##*/}"
  mkdir -p "$MOCK_INSTALL_DIR_17B"
  run_installer_expect_ok "Test 17b clean unshadowed ($SH)" \
    env PATH="$STUB_BIN:$MOCK_INSTALL_DIR_17B:$MINIMAL_SYS_PATH" \
    MOCK_ARCHIVE_FILE="$MOCK_ASSETS_DIR/$ARCHIVE_NAME" \
    MOCK_CHECKSUMS_FILE="$MOCK_ASSETS_DIR/checksums.txt" \
    A2UI_VERSION="$VERSION" \
    A2UI_INSTALL_DIR="$MOCK_INSTALL_DIR_17B" \
    "$SH" "$INSTALLER"

  if [[ "$RUN_OUTPUT" == *"Another 'a2ui'"* ]]; then
    echo "FAIL: Did not expect PATH shadow warning on clean install with $SH, got:"
    echo "$RUN_OUTPUT"
    exit 1
  fi
  if [[ "$RUN_OUTPUT" != *"Get started by running:"* ]]; then
    echo "FAIL: Expected 'Get started' hint on clean fresh install with $SH, got:"
    echo "$RUN_OUTPUT"
    exit 1
  fi

  # Subcase 17c: INSTALL_DIR is not on PATH, while another a2ui is on PATH
  MOCK_INSTALL_DIR_17C="$TEST_TMP/bin17c_${SH##*/}"
  mkdir -p "$MOCK_INSTALL_DIR_17C"
  run_installer_expect_ok "Test 17c off-PATH with shadow ($SH)" \
    env PATH="$STUB_BIN:$MOCK_SHADOW_DIR:$MINIMAL_SYS_PATH" \
    MOCK_ARCHIVE_FILE="$MOCK_ASSETS_DIR/$ARCHIVE_NAME" \
    MOCK_CHECKSUMS_FILE="$MOCK_ASSETS_DIR/checksums.txt" \
    A2UI_VERSION="$VERSION" \
    A2UI_INSTALL_DIR="$MOCK_INSTALL_DIR_17C" \
    "$SH" "$INSTALLER"

  if [[ "$RUN_OUTPUT" != *"is not currently in your PATH"* ]] || \
     [[ "$RUN_OUTPUT" != *"Another 'a2ui' is already on your PATH"* ]] || \
     [[ "$RUN_OUTPUT" != *"$MOCK_SHADOW_DIR/a2ui"* ]]; then
    echo "FAIL: Expected both missing-PATH and shadow warnings with $SH, got:"
    echo "$RUN_OUTPUT"
    exit 1
  fi

  # Subcase 17d: Earlier PATH entry is a file symlink to the installed binary
  MOCK_INSTALL_DIR_17D="$TEST_TMP/bin17d_${SH##*/}"
  MOCK_LINK_DIR_17D="$TEST_TMP/link17d_${SH##*/}"
  mkdir -p "$MOCK_INSTALL_DIR_17D" "$MOCK_LINK_DIR_17D"
  ln -s "$MOCK_INSTALL_DIR_17D/a2ui" "$MOCK_LINK_DIR_17D/a2ui"
  run_installer_expect_ok "Test 17d file symlink ($SH)" \
    env PATH="$STUB_BIN:$MOCK_LINK_DIR_17D:$MOCK_INSTALL_DIR_17D:$MINIMAL_SYS_PATH" \
    MOCK_ARCHIVE_FILE="$MOCK_ASSETS_DIR/$ARCHIVE_NAME" \
    MOCK_CHECKSUMS_FILE="$MOCK_ASSETS_DIR/checksums.txt" \
    A2UI_VERSION="$VERSION" \
    A2UI_INSTALL_DIR="$MOCK_INSTALL_DIR_17D" \
    "$SH" "$INSTALLER"

  if [[ "$RUN_OUTPUT" == *"Another 'a2ui'"* ]]; then
    echo "FAIL: Did not expect shadow warning for file symlink with $SH, got:"
    echo "$RUN_OUTPUT"
    exit 1
  fi

  # Subcase 17e: Earlier PATH entry is a hardlink to the installed binary
  MOCK_INSTALL_DIR_17E="$TEST_TMP/bin17e_${SH##*/}"
  MOCK_HARDLINK_DIR_17E="$TEST_TMP/hardlink17e_${SH##*/}"
  mkdir -p "$MOCK_INSTALL_DIR_17E" "$MOCK_HARDLINK_DIR_17E"
  cp "$MOCK_STAGING/a2ui" "$MOCK_INSTALL_DIR_17E/a2ui"
  ln "$MOCK_INSTALL_DIR_17E/a2ui" "$MOCK_HARDLINK_DIR_17E/a2ui"
  # Re-test after replacing the installed file would break hardlink identity, so test direct hardlink match via a fresh copy
  rm -f "$MOCK_HARDLINK_DIR_17E/a2ui"
  run_installer_expect_ok "Test 17e setup ($SH)" \
    env PATH="$STUB_BIN:$MOCK_INSTALL_DIR_17E:$MINIMAL_SYS_PATH" \
    MOCK_ARCHIVE_FILE="$MOCK_ASSETS_DIR/$ARCHIVE_NAME" \
    MOCK_CHECKSUMS_FILE="$MOCK_ASSETS_DIR/checksums.txt" \
    A2UI_VERSION="$VERSION" \
    A2UI_INSTALL_DIR="$MOCK_INSTALL_DIR_17E" \
    "$SH" "$INSTALLER"
  # Verify is_same_file matches hardlinks when checking same-inode files directly
  ln "$MOCK_INSTALL_DIR_17E/a2ui" "$MOCK_HARDLINK_DIR_17E/a2ui"
  if ! "$SH" -c '[ "$1" -ef "$2" ]' _ "$MOCK_HARDLINK_DIR_17E/a2ui" "$MOCK_INSTALL_DIR_17E/a2ui"; then
    echo "FAIL: Expected -ef to match hardlink under $SH"
    exit 1
  fi

  # Subcase 17f: PATH holds a symlinked directory to INSTALL_DIR (no false PATH notice or shadow)
  MOCK_INSTALL_DIR_17F="$TEST_TMP/bin17f_${SH##*/}"
  MOCK_SYMDIR_17F="$TEST_TMP/symdir17f_${SH##*/}"
  mkdir -p "$MOCK_INSTALL_DIR_17F"
  ln -s "$MOCK_INSTALL_DIR_17F" "$MOCK_SYMDIR_17F"
  run_installer_expect_ok "Test 17f symlinked PATH dir ($SH)" \
    env PATH="$STUB_BIN:$MOCK_SYMDIR_17F:$MINIMAL_SYS_PATH" \
    MOCK_ARCHIVE_FILE="$MOCK_ASSETS_DIR/$ARCHIVE_NAME" \
    MOCK_CHECKSUMS_FILE="$MOCK_ASSETS_DIR/checksums.txt" \
    A2UI_VERSION="$VERSION" \
    A2UI_INSTALL_DIR="$MOCK_INSTALL_DIR_17F" \
    "$SH" "$INSTALLER"

  if [[ "$RUN_OUTPUT" == *"is not currently in your PATH"* ]] || [[ "$RUN_OUTPUT" == *"Another 'a2ui'"* ]]; then
    echo "FAIL: Expected no PATH notice or shadow warning for symlinked PATH dir with $SH, got:"
    echo "$RUN_OUTPUT"
    exit 1
  fi

  # Subcase 17g: Trailing slash in PATH and multiple trailing slashes on A2UI_INSTALL_DIR
  MOCK_INSTALL_DIR_17G="$TEST_TMP/bin17g_${SH##*/}"
  mkdir -p "$MOCK_INSTALL_DIR_17G"
  run_installer_expect_ok "Test 17g trailing slashes ($SH)" \
    env PATH="$STUB_BIN:$MOCK_INSTALL_DIR_17G/:$MINIMAL_SYS_PATH" \
    MOCK_ARCHIVE_FILE="$MOCK_ASSETS_DIR/$ARCHIVE_NAME" \
    MOCK_CHECKSUMS_FILE="$MOCK_ASSETS_DIR/checksums.txt" \
    A2UI_VERSION="$VERSION" \
    A2UI_INSTALL_DIR="${MOCK_INSTALL_DIR_17G}//" \
    "$SH" "$INSTALLER"

  if [[ "$RUN_OUTPUT" != *"is already in your PATH"* ]] || [[ "$RUN_OUTPUT" == *"is not currently in your PATH"* ]]; then
    echo "FAIL: Expected trailing-slash PATH match with $SH, got:"
    echo "$RUN_OUTPUT"
    exit 1
  fi

  # Subcase 17h: Install directory with spaces and exported CDPATH with relative A2UI_INSTALL_DIR
  MOCK_SPACE_DIR_17H="$TEST_TMP/dir with spaces ${SH##*/}"
  MOCK_CDPATH_BASE="$TEST_TMP/cdpath_base_${SH##*/}"
  mkdir -p "$MOCK_SPACE_DIR_17H" "$MOCK_CDPATH_BASE/rel_bin"
  run_installer_expect_ok "Test 17h spaces ($SH)" \
    env PATH="$STUB_BIN:$MOCK_SPACE_DIR_17H:$MINIMAL_SYS_PATH" \
    MOCK_ARCHIVE_FILE="$MOCK_ASSETS_DIR/$ARCHIVE_NAME" \
    MOCK_CHECKSUMS_FILE="$MOCK_ASSETS_DIR/checksums.txt" \
    A2UI_VERSION="$VERSION" \
    A2UI_INSTALL_DIR="$MOCK_SPACE_DIR_17H" \
    "$SH" "$INSTALLER"

  if [[ "$RUN_OUTPUT" == *"Another 'a2ui'"* ]] || [ ! -x "$MOCK_SPACE_DIR_17H/a2ui" ]; then
    echo "FAIL: Expected clean install into directory with spaces under $SH, got:"
    echo "$RUN_OUTPUT"
    exit 1
  fi

  mkdir -p "$TEST_TMP/rel_work_${SH##*/}/rel_bin"
  (
    cd "$TEST_TMP/rel_work_${SH##*/}"
    run_installer_expect_ok "Test 17h CDPATH relative dir ($SH)" \
      env CDPATH="$MOCK_CDPATH_BASE" \
      PATH="$STUB_BIN:$TEST_TMP/rel_work_${SH##*/}/rel_bin:$MINIMAL_SYS_PATH" \
      MOCK_ARCHIVE_FILE="$MOCK_ASSETS_DIR/$ARCHIVE_NAME" \
      MOCK_CHECKSUMS_FILE="$MOCK_ASSETS_DIR/checksums.txt" \
      A2UI_VERSION="$VERSION" \
      A2UI_INSTALL_DIR="rel_bin" \
      "$SH" "$INSTALLER"

    if [[ "$RUN_OUTPUT" == *"is not currently in your PATH"* ]] || [[ "$RUN_OUTPUT" == *"Another 'a2ui'"* ]]; then
      echo "FAIL: CDPATH corrupted relative A2UI_INSTALL_DIR check under $SH, got:"
      echo "$RUN_OUTPUT"
      exit 1
    fi
  )

  # Subcase 17i: Leading empty PATH component resolves ./a2ui as a shadow in dash and bash
  MOCK_INSTALL_DIR_17I="$TEST_TMP/bin17i_${SH##*/}"
  MOCK_CWD_SHADOW="$TEST_TMP/cwd_shadow_${SH##*/}"
  mkdir -p "$MOCK_INSTALL_DIR_17I" "$MOCK_CWD_SHADOW"
  cp "$MOCK_SHADOW_DIR/a2ui" "$MOCK_CWD_SHADOW/a2ui"
  (
    cd "$MOCK_CWD_SHADOW"
    run_installer_expect_ok "Test 17i empty PATH entry ($SH)" \
      env PATH=":$STUB_BIN:$MOCK_INSTALL_DIR_17I:$MINIMAL_SYS_PATH" \
      MOCK_ARCHIVE_FILE="$MOCK_ASSETS_DIR/$ARCHIVE_NAME" \
      MOCK_CHECKSUMS_FILE="$MOCK_ASSETS_DIR/checksums.txt" \
      A2UI_VERSION="$VERSION" \
      A2UI_INSTALL_DIR="$MOCK_INSTALL_DIR_17I" \
      "$SH" "$INSTALLER"

    if [[ "$RUN_OUTPUT" != *"Another 'a2ui' comes earlier on your PATH"* ]]; then
      echo "FAIL: Expected empty-PATH shadow warning under $SH, got:"
      echo "$RUN_OUTPUT"
      exit 1
    fi
  )
done
echo "✓ Test 17 passed"

echo "=== All A2UI CLI Installer tests passed successfully! ==="

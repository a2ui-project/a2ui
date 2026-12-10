#!/bin/sh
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

# Standalone, user-space installer and updater for the A2UI CLI (a2ui).
#
# Usage:
#   curl -fsSL https://raw.githubusercontent.com/a2ui-project/a2ui/main/scripts/public/install_cli.sh | sh
#
# Options (via environment variables):
#   A2UI_VERSION        Version to install (e.g., "0.1.0" or "cli-v0.1.0"). Defaults to latest release.
#   A2UI_INSTALL_DIR    Target install directory. Defaults to $XDG_BIN_HOME or $HOME/.local/bin.
#   A2UI_REPO           GitHub repository (owner/repo). Defaults to "a2ui-project/a2ui".
#   A2UI_SKIP_CHECKSUM  Set to "1" to bypass SHA-256 cryptographic verification.

set -eu

REPO="${A2UI_REPO:-a2ui-project/a2ui}"
INSTALL_DIR="${A2UI_INSTALL_DIR:-${XDG_BIN_HOME:-$HOME/.local/bin}}"
# Strip trailing slashes while preserving root "/"
while [ "$INSTALL_DIR" != "/" ] && [ "${INSTALL_DIR%/}" != "$INSTALL_DIR" ]; do
  INSTALL_DIR="${INSTALL_DIR%/}"
done

# Determine OS
OS="$(uname -s)"
case "$OS" in
  Linux*)
    TARGET_OS="linux"
    if (command -v ldd >/dev/null 2>&1 && ldd --version 2>&1 | grep -qi musl) || [ -f /lib/ld-musl-x86_64.so.1 ] || [ -f /lib/ld-musl-aarch64.so.1 ]; then
      echo "Error: musl-based Linux (e.g. Alpine) is not supported; the A2UI CLI binary requires glibc." >&2
      echo "Install gcompat ('apk add gcompat') or run the CLI from source with the Dart SDK." >&2
      exit 1
    fi
    ;;
  Darwin*) TARGET_OS="darwin" ;;
  *)
    echo "Error: Unsupported operating system '$OS'." >&2
    echo "For Windows, use PowerShell: 'irm https://raw.githubusercontent.com/$REPO/main/scripts/public/install_cli.ps1 | iex'" >&2
    exit 1
    ;;
esac

# Determine Architecture
ARCH="$(uname -m)"
case "$ARCH" in
  x86_64|amd64)   TARGET_ARCH="x64" ;;
  arm64|aarch64)  TARGET_ARCH="arm64" ;;
  *)
    echo "Error: Unsupported architecture '$ARCH'." >&2
    exit 1
    ;;
esac

TARGET="${TARGET_OS}-${TARGET_ARCH}"

# Determine Version & Tag
VERSION="${A2UI_VERSION:-}"
if [ -z "$VERSION" ] || [ "$VERSION" = "latest" ]; then
  echo "Resolving latest A2UI CLI release from https://github.com/$REPO..."
  PAGE=1
  TAG=""
  QUERY_FAILED=0
  while [ "$PAGE" -le 5 ] && [ -z "$TAG" ]; do
    if ! RELEASE_DATA="$(curl -sSfL -H "Accept: application/vnd.github+json" "https://api.github.com/repos/$REPO/releases?per_page=100&page=$PAGE" 2>/dev/null)"; then
      QUERY_FAILED=1
      break
    fi
    if ! printf '%s\n' "$RELEASE_DATA" | grep -q '"tag_name"'; then
      break
    fi
    TAG="$(printf '%s\n' "$RELEASE_DATA" \
      | grep -o -E '"tag_name": *"[^"]*"|"draft": *(true|false)|"prerelease": *(true|false)' \
      | awk -F'"' '
          function check() { if (tag ~ /^cli-v/ && seen_d && seen_p && !skip) { print tag; found=1; exit } }
          /^"tag_name"/ { check(); tag=$4; skip=0; seen_d=0; seen_p=0 }
          /^"draft": *true/ { if (!seen_d) { skip=1; seen_d=1 } }
          /^"draft": *false/ { if (!seen_d) { seen_d=1 } }
          /^"prerelease": *true/ { if (!seen_p) { skip=1; seen_p=1 } }
          /^"prerelease": *false/ { if (!seen_p) { seen_p=1 } }
          END { if (!found) check() }
        ' || true)"
    PAGE=$((PAGE + 1))
  done

  if [ -z "$TAG" ]; then
    if [ "$QUERY_FAILED" -eq 1 ]; then
      echo "Error: Could not query the GitHub releases API (possibly rate limited or network failure)." >&2
    else
      echo "Error: No eligible stable 'cli-v*' release found in repository '$REPO'." >&2
    fi
    echo "Please specify the version explicitly, e.g.:" >&2
    echo "  curl -fsSL https://raw.githubusercontent.com/$REPO/main/scripts/public/install_cli.sh | A2UI_VERSION=0.1.0 sh" >&2
    exit 1
  fi
else
  case "$VERSION" in
    cli-v*) TAG="$VERSION" ;;
    v*)     TAG="cli-$VERSION" ;;
    *)      TAG="cli-v$VERSION" ;;
  esac
fi

RAW_VERSION="${TAG#cli-v}"
# Validate version format (reject path traversal or regex metacharacters)
case "$RAW_VERSION" in
  ""|*[!0-9A-Za-z.-]*|*..*)
    echo "Error: Invalid CLI version '$RAW_VERSION'." >&2
    exit 1
    ;;
esac
case "$RAW_VERSION" in
  [0-9]*.[0-9]*.[0-9]*) ;;
  *)
    echo "Error: Invalid semantic version format '$RAW_VERSION'." >&2
    exit 1
    ;;
esac

if [ "$INSTALL_DIR" = "/" ]; then
  TARGET_BIN="/a2ui"
else
  TARGET_BIN="$INSTALL_DIR/a2ui"
fi

# Detect existing installation version at the target path
INSTALLED_VERSION=""
if [ -f "$TARGET_BIN" ] && [ -x "$TARGET_BIN" ]; then
  if RAW_INSTALLED="$("$TARGET_BIN" --version </dev/null 2>/dev/null)"; then
    DETECTED_VERSION="$(printf '%s\n' "$RAW_INSTALLED" | awk 'NR==1 { sub(/\r$/, ""); gsub(/^[ \t]+|[ \t]+$/, ""); print; exit }')"
    DETECTED_VERSION="${DETECTED_VERSION#cli-v}"
    DETECTED_VERSION="${DETECTED_VERSION#v}"
    case "$DETECTED_VERSION" in
      ""|*[!0-9A-Za-z.-]*|*..*) ;;
      [0-9]*.[0-9]*.[0-9]*)
        INSTALLED_VERSION="$DETECTED_VERSION"
        ;;
    esac
  fi
fi

ARCHIVE_NAME="a2ui-v${RAW_VERSION}-${TARGET}.tar.gz"
DOWNLOAD_URL="https://github.com/${REPO}/releases/download/${TAG}/${ARCHIVE_NAME}"
CHECKSUMS_URL="https://github.com/${REPO}/releases/download/${TAG}/checksums.txt"

TMP_TARGET=""
TMP_DIR="$(mktemp -d 2>/dev/null || mktemp -d -t 'a2ui-install')"
cleanup() {
  rm -rf "$TMP_DIR"
  if [ -n "$TMP_TARGET" ] && [ -f "$TMP_TARGET" ]; then
    rm -f "$TMP_TARGET"
  fi
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

echo "Downloading A2UI CLI ($TAG) for $TARGET..."
if ! curl -sSfL "$DOWNLOAD_URL" -o "$TMP_DIR/$ARCHIVE_NAME"; then
  echo "Error: Failed to download release archive from:" >&2
  echo "  $DOWNLOAD_URL" >&2
  exit 1
fi

if [ "${A2UI_SKIP_CHECKSUM:-}" = "1" ]; then
  echo "Warning: A2UI_SKIP_CHECKSUM=1 set; skipping checksum verification." >&2
else
  echo "Verifying cryptographic SHA-256 checksum..."
  if ! curl -sSfL "$CHECKSUMS_URL" -o "$TMP_DIR/checksums.txt" 2>/dev/null; then
    echo "Error: Failed to download checksums.txt from $CHECKSUMS_URL" >&2
    echo "Set A2UI_SKIP_CHECKSUM=1 to bypass checksum verification." >&2
    exit 1
  fi

  EXPECTED_SHA="$(awk -v f="$ARCHIVE_NAME" '{ sub(/\r$/, ""); n = $2; sub(/^\*/, "", n); if (n == f) { print tolower($1); exit } }' "$TMP_DIR/checksums.txt")"
  if [ -z "$EXPECTED_SHA" ]; then
    echo "Error: $ARCHIVE_NAME not found in checksums.txt!" >&2
    exit 1
  fi

  if command -v sha256sum >/dev/null 2>&1; then
    ACTUAL_SHA="$(sha256sum "$TMP_DIR/$ARCHIVE_NAME" | awk '{print tolower($1)}')"
  elif command -v shasum >/dev/null 2>&1; then
    ACTUAL_SHA="$(shasum -a 256 "$TMP_DIR/$ARCHIVE_NAME" | awk '{print tolower($1)}')"
  else
    echo "Error: Neither 'sha256sum' nor 'shasum' is installed; cannot verify download." >&2
    echo "Install sha256sum or shasum, or set A2UI_SKIP_CHECKSUM=1 to bypass." >&2
    exit 1
  fi

  if [ "$ACTUAL_SHA" != "$EXPECTED_SHA" ]; then
    echo "Error: Cryptographic checksum mismatch for $ARCHIVE_NAME!" >&2
    echo "  Expected: $EXPECTED_SHA" >&2
    echo "  Actual:   $ACTUAL_SHA" >&2
    exit 1
  fi
  echo "✓ SHA-256 checksum verified."
fi

echo "Installing to $TARGET_BIN..."
mkdir -p "$INSTALL_DIR"
tar -xzf "$TMP_DIR/$ARCHIVE_NAME" -C "$TMP_DIR"

if [ ! -f "$TMP_DIR/a2ui" ]; then
  echo "Error: Release archive did not contain 'a2ui' executable." >&2
  exit 1
fi

chmod 755 "$TMP_DIR/a2ui"
# Atomically replace target binary
TMP_TARGET="$INSTALL_DIR/.a2ui.tmp.$$"
cp -f "$TMP_DIR/a2ui" "$TMP_TARGET"
chmod 755 "$TMP_TARGET"
mv -f "$TMP_TARGET" "$TARGET_BIN"
TMP_TARGET=""

if [ -n "$INSTALLED_VERSION" ] && [ "$INSTALLED_VERSION" = "$RAW_VERSION" ]; then
  echo "✓ Reinstalled a2ui $RAW_VERSION ($TAG) at $TARGET_BIN"
elif [ -n "$INSTALLED_VERSION" ]; then
  echo "✓ Replaced a2ui $INSTALLED_VERSION with $RAW_VERSION ($TAG) at $TARGET_BIN"
else
  echo "✓ Successfully installed A2UI CLI ($TAG) to $TARGET_BIN"
fi

case ":${PATH:-}:" in
  *":$INSTALL_DIR:"*|*":$INSTALL_DIR/:"*)
    echo "✓ $INSTALL_DIR is already in your PATH."
    if [ -z "$INSTALLED_VERSION" ]; then
      echo ""
      echo "Get started by running:"
      echo "  a2ui --help"
    fi
    ;;
  *)
    echo ""
    echo "ℹ️  $INSTALL_DIR is not currently in your PATH."
    echo "Add it to your shell configuration file to run 'a2ui' from anywhere:"
    echo ""
    CURRENT_SHELL="$(basename "${SHELL:-bash}")"
    if [ "$CURRENT_SHELL" = "zsh" ]; then
      echo "  echo 'export PATH=\"$INSTALL_DIR:\$PATH\"' >> ~/.zshrc"
      echo "  source ~/.zshrc"
    elif [ "$CURRENT_SHELL" = "bash" ]; then
      echo "  echo 'export PATH=\"$INSTALL_DIR:\$PATH\"' >> ~/.bashrc"
      echo "  source ~/.bashrc"
    else
      echo "  export PATH=\"$INSTALL_DIR:\$PATH\""
    fi
    echo ""
    echo "Or run directly:"
    echo "  $TARGET_BIN --help"
    ;;
esac

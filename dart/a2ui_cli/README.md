# A2UI CLI

Developer tool and typesafe component generator for A2UI catalogs.

## Installation

### Standalone Pre-Built Binaries

Pre-built standalone executables are available for official release tags (beginning with `cli-v0.1.0`). No Dart or Flutter SDK installation is required.

#### macOS & Linux (curl)

```bash
curl -fsSL https://raw.githubusercontent.com/a2ui-project/a2ui/main/scripts/public/install_cli.sh | sh
```

The script automatically detects your platform (macOS Apple Silicon/Intel, Linux x86_64/ARM64), verifies the cryptographic SHA-256 checksum against official release assets, and installs `a2ui` into `${XDG_BIN_HOME:-~/.local/bin}` (or `$A2UI_INSTALL_DIR`, with optional version pinning via `$A2UI_VERSION`) without requiring `sudo`.

#### Windows (PowerShell)

```powershell
irm https://raw.githubusercontent.com/a2ui-project/a2ui/main/scripts/public/install_cli.ps1 | iex
```

Verifies the cryptographic SHA-256 checksum against official release assets, installs `a2ui.exe` into `%LOCALAPPDATA%\Programs\a2ui\bin` (or `$env:A2UI_INSTALL_DIR`, with optional version pinning via `$env:A2UI_VERSION`), and ensures it is added to the user's `PATH`.

### Running from Source (Dart SDK)

Run directly using `dart`:

```bash
dart run dart/a2ui_cli/bin/a2ui.dart codegen \
  --catalog path/to/catalog.json \
  --out path/to/output_dir/
```

Or activate globally from source:

```bash
dart pub global activate --source path dart/a2ui_cli
a2ui codegen -c path/to/catalog.json -o path/to/output_dir/
```

## Regenerating Checked-In Python Builders

After changing the generator or a basic catalog schema, regenerate the Python SDK builder catalog using:

```bash
# Protocol v0.9 / v0.9.1:
dart run dart/a2ui_cli/bin/a2ui.dart codegen \
  --catalog catalogs/basic/v0_9_1/catalog.json \
  --out python/a2ui_agent/src/a2ui/builder/v0_9/catalogs/basic.py

# Protocol v1.0:
dart run dart/a2ui_cli/bin/a2ui.dart codegen \
  --catalog catalogs/basic/v1/catalog.json \
  --out python/a2ui_agent/src/a2ui/builder/v1_0/catalogs/basic.py
```

## Linting Catalog Schemas

Use `a2ui lint` to check freestanding catalog JSON files against deterministic A2UI protocol schema rules:

```bash
dart run dart/a2ui_cli/bin/a2ui.dart lint \
  --catalog catalogs/basic/v1/catalog.json
```

### Rules

`a2ui lint` reports errors and warnings across protocol versions `0.9`, `0.9.1`, and `1.0`:

- Core catalog structure, `catalogId`, `protocolVersion`, `metadata`, and local or external `$ref` targets via `a2ui_core`.
- Reserved `@`-prefixed function names across all catalog versions, and v1.0 Unicode UAX 31 identifier names on components, functions, component properties, and function parameters.
- The reserved `Surface` component name, which is permitted only inside `allowedParents`.
- Component (`properties.component.const`) and function (`properties['@call'].const`) wire discriminators in v1.0 catalogs.
- Functions in v1.0 catalogs that set `requiresUserActivation: true` while permitting agent invocation in `allowedCallers`.
- Warnings when components or v1.0 functions redundantly wrap `ComponentCommon` or `FunctionCommon`, or redeclare their envelope properties.

### Options

Pass `--fatal-warnings` to treat warning findings as fatal and exit with code `1` in CI checks.

## Analytics

This version of the A2UI CLI contains no measurement identifiers and sends nothing. The rest of this section describes how analytics behaves once measurement identifiers are added to the source or passed at build time. Once configured, official release binaries, installs from pub.dev, and runs from a source checkout send pseudonymous usage data to Google Analytics 4 to help improve A2UI.

On the first active run whose `stderr` is attached to a terminal, the CLI prints a notice to `stderr` and sends nothing on that run. Nothing is sent until the notice has been shown. Events are sent when the command finishes, waiting at most 250 ms before exit (and dropping the event if the request does not finish in time). Network errors are ignored, and analytics never changes a command's output or exit code. This data is collected in accordance with the [Google Privacy Policy](https://policies.google.com/privacy).

### Data Sent

Only these fields are sent:

| Scope                     | Field                  | Values                                                                                                                                                                          |
| :------------------------ | :--------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Event `command_finished`  | `command`              | Registered command name (`codegen`, `lint`, or future commands) or `unknown`                                                                                                    |
|                           | `outcome`              | `success` (exit `0`), `usage_error` (exit `64`), or `failure` (any other non-zero exit)                                                                                         |
|                           | `duration_ms`          | Non-negative integer command duration in milliseconds                                                                                                                           |
|                           | `lang`                 | `codegen` only: `python` or `other` (unrecognized values become `other`)                                                                                                        |
|                           | `fatal_warnings`       | `lint` only: boolean (`true` or `false`)                                                                                                                                        |
|                           | `exception_type`       | Only when an exception ended the command: the exception's class name (for example `A2uiCatalogError` or `StateError`)                                                           |
|                           | `exception_frame`      | Only when an exception ended the command: a library and line number in the CLI, a package it uses, or the Dart SDK (for example `package:a2ui_cli/src/cli.dart:232`)            |
| Event `analytics_enabled` | `enabled`              | Boolean (`true` on opt-in, `false` on opt-out)                                                                                                                                  |
| Every event               | `cli_version`          | Compiled CLI version string (for example `0.6.0`)                                                                                                                               |
|                           | `os`                   | `linux`, `macos`, `windows`, or `other`                                                                                                                                         |
|                           | `arch`                 | `x64`, `arm64`, or `other`                                                                                                                                                      |
|                           | `install_channel`      | `release_binary`, `pub`, `npm`, or `other` (including source checkouts)                                                                                                         |
|                           | `interactive`          | Boolean indicating whether `stdin` and `stdout` are attached to a terminal                                                                                                      |
|                           | `ai_agent`             | `Aider`, `Amp`, `Antigravity`, `Augment`, `Claude Code`, `Codex`, `Copilot`, `Cursor`, `Devin`, `Gemini`, `OpenCode`, `Pi`, `Replit`, `other`, or `none`                        |
| Identity and session      | `client_id`            | Random UUID v4 stored in `~/.a2ui/analytics_session.json` (`%APPDATA%\a2ui\analytics_session.json` on Windows), created on the first run that sends data and deleted on opt-out |
|                           | `session_id`           | Positive integer epoch milliseconds that rolls over after 30 minutes of inactivity                                                                                              |
|                           | `engagement_time_msec` | Positive integer duration in milliseconds (at least `1`)                                                                                                                        |

### Never Collected

The CLI never sends:

- Values of `--catalog`, `--out`, `--base-import`, or `--catalog-name`, or any of your file paths, file names, module names, or catalog names.
- Unrecognized commands or flags.
- Catalog contents, component names, generated code, or prompts.
- Error message text, or any part of a stack trace other than the one library and line number described above.
- Environment variable values. Detection checks only known variable presence or fixed values, and free-text `AGENT` or `AI_AGENT` values become `other`.
- User names, email addresses, host names, working directories, git remotes, or API keys.

### Opting Out and Controls

You can control analytics at any time:

- **Disable permanently:** run `a2ui --disable-analytics`. This sends one final `analytics_enabled` (`false`) event and deletes the local `client_id` (`~/.a2ui/analytics_session.json`).
- **Re-enable:** run `a2ui --enable-analytics`. This generates a new `client_id` and sends one `analytics_enabled` (`true`) event.
- **Disable for a single run:** pass `--suppress-analytics` before or after the subcommand.
- **Disable via environment:** set `A2UI_DISABLE_ANALYTICS=1` or `DO_NOT_TRACK=1`.

Analytics and the first-run notice are automatically suppressed when running in CI environments (such as `CI=true`, `GITHUB_ACTIONS`, or `JENKINS_URL`), when no writable home directory is available, or when the binary was built without analytics credentials.

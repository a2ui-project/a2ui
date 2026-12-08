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

### From pub.dev (Dart SDK)

If you have the Dart SDK (`>=3.13.0`), install `a2ui` globally from [pub.dev](https://pub.dev/packages/a2ui_cli):

```bash
dart install a2ui_cli
```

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

## Updating

### Standalone Binary

Re-run the install command for your platform to update to the latest release (or reinstall your current version). The script downloads the release, verifies the SHA-256 checksum, and replaces the binary in place.

macOS and Linux:

```bash
curl -fsSL https://raw.githubusercontent.com/a2ui-project/a2ui/main/scripts/public/install_cli.sh | sh
```

Windows (PowerShell):

```powershell
irm https://raw.githubusercontent.com/a2ui-project/a2ui/main/scripts/public/install_cli.ps1 | iex
```

If you originally installed into a custom directory with `A2UI_INSTALL_DIR`, pass the same `A2UI_INSTALL_DIR` when updating.

### Pinning or Rolling Back a Version

Set `A2UI_VERSION` to install a specific release, pin CI builds, or roll back to an earlier version.

macOS and Linux:

```bash
curl -fsSL https://raw.githubusercontent.com/a2ui-project/a2ui/main/scripts/public/install_cli.sh | A2UI_VERSION=0.6.0 sh
```

Windows (PowerShell):

```powershell
$env:A2UI_VERSION = "0.6.0"
irm https://raw.githubusercontent.com/a2ui-project/a2ui/main/scripts/public/install_cli.ps1 | iex
Remove-Item Env:A2UI_VERSION
```

Clearing `Env:A2UI_VERSION` (or opening a new terminal) lets later updates in that PowerShell session resolve the latest release again.

### Installed from pub.dev (Dart SDK)

Run `dart install a2ui_cli` again to upgrade to the latest release. If you activated `a2ui_cli` from pub.dev with `dart pub global activate a2ui_cli`, run that command again. If you activated it from a local checkout with `--source path`, pull the latest changes and re-run `dart pub global activate --source path dart/a2ui_cli`.

### Multiple Copies on PATH

If `a2ui --version` still prints an older version after updating (for example, if an earlier release was copied manually into `/usr/local/bin`), list every `a2ui` executable on your `PATH` and remove the older copy:

- macOS and Linux: `which -a a2ui`
- Windows (PowerShell): `where.exe a2ui`

After removing the older copy on macOS or Linux, run `hash -r` or open a new terminal so your shell clears its cached command path.

## Uninstalling

Remove the installed binary from the default directory (or the directory you set with `A2UI_INSTALL_DIR`):

- macOS and Linux: `rm "${XDG_BIN_HOME:-$HOME/.local/bin}/a2ui"`
- Windows (PowerShell): `Remove-Item "$env:LOCALAPPDATA\Programs\a2ui\bin\a2ui.exe"`

On Windows, the installer also adds the install directory to your user `Path`. Remove that entry in Settings under "Edit environment variables for your account" if you no longer need it.

For pub.dev installs, run `dart uninstall a2ui_cli` (or `dart pub global deactivate a2ui_cli` if activated with `dart pub global`).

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

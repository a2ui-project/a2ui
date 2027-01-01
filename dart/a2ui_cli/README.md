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

## Verifying A2UI Clients

Use `a2ui verify client` to start a standalone A2A `0.3.0` wire-level verifier server for A2UI v1.0 clients. The verifier embeds the canonical v1.0 JSON Schemas (`renderer_to_agent.json`, `renderer_capabilities.json`, `renderer_data_model.json`, and `common_types.json`), the 4 v1.0 scenarios from `conformance/e2e/`, and `conformance/core/error_responses.yaml`, so compiled binaries run without a repository checkout.

Interactive run (listens on `http://127.0.0.1:10020/` by default):

```bash
a2ui verify client
```

Connect any A2A v1.0 client to the printed URL and send chat commands (`list`, `run auto`, `run <name>`, `next`, `status`, or a scenario opener). Control endpoints are exposed at `GET /.well-known/agent-card.json`, `GET /verify/scenarios`, `GET /verify/report`, and `POST /verify/reset`.

Automated CI run (picks an ephemeral port when `--port` is omitted, sets `A2UI_VERIFIER_URL` for the child process, and exits `0` only when the command succeeds and every selected runnable case and handshake check passes):

```bash
a2ui verify client \
  --mode auto \
  --cmd "./my-client-driver" \
  --report-json report.json \
  --manifest-dir manifests
```

### Options

- `--host` (default `127.0.0.1`) and `--port` (default `10020`, or `0` with `--cmd`): bind address and port.
- `--scenario <name>`: repeatable exact case name filter.
- `--mode <all|auto|interactive>` (default `all`): filter cases by interaction mode.
- `--suite <dir>`: load conformance YAML files recursively from a local directory instead of the embedded bundle.
- `--cmd <command>`, `--timeout <sec>` (default `120`), and `--probe-timeout <sec>` (default `5`): CI driver command and timeouts.
- `--chunk-delay-ms <ms>` (default `0`): delay between streamed SSE `status-update` part groups.
- `--report-json <path>`, `--manifest-dir <dir>`, and `--harness <name>` (default `verify-client`): write the JSON report and `<harness>.jsonl` records matching `conformance/executed_case_manifest.schema.json`.

### Regenerating the Embedded Verifier Bundle

After editing the embedded v1.0 schemas or conformance YAML files, regenerate `lib/src/verifier/verifier_bundle.g.dart` from `dart/a2ui_cli/`:

```bash
dart run tool/generate_verifier_bundle.dart
```

Pass `--check` to verify the checked-in bundle matches the source files without modifying it.

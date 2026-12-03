#!/usr/bin/env node
/*
 * Copyright 2024 Google LLC
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     https://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

/**
 * Executable CLI entrypoint for `@a2ui/interactive-ui`.
 *
 * - Default mode: serves the prebuilt zero-egress Interactive UI MCP App over stdio.
 * - `--config <path>` mode: compiles a custom `a2ui-embed.config.*` bundle first,
 *   logging build output to `stderr`, then serves the freshly built app over stdio.
 */

import {realpathSync} from 'node:fs';
import {relative} from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseArgs} from 'node:util';

import {build, type BuildResult} from '@a2ui/embed/build';
import {StdioServerTransport} from '@modelcontextprotocol/sdk/server/stdio.js';

import {createInteractiveUiServer} from './server.js';

const USAGE = `Usage: a2ui-interactive-ui [--config <path>]

Starts the zero-egress Interactive UI MCP App server over stdio (no server-side LLM).

Modes:
  (default)            Serves the prebuilt Interactive UI catalog immediately.
  -c, --config <path>  Builds and serves a custom a2ui-embed.config.{ts,mts,mjs,js} catalog app.

Environment variables:
  A2UI_INTERACTIVE_UI_HTML     Override path to the built app HTML file.
  A2UI_INTERACTIVE_UI_CATALOG  Override path to the built catalog schema JSON file.

Options:
  -c, --config <path>  Build and serve from a custom catalog config file.
  -h, --help           Show this help message and exit.`;

function formatBytes(bytes: number): string {
  return bytes >= 1024 * 1024
    ? `${(bytes / (1024 * 1024)).toFixed(2)} MiB`
    : `${(bytes / 1024).toFixed(1)} KiB`;
}

/** Builds a custom catalog app from an `a2ui-embed.config.*` file using `@a2ui/embed/build`. */
export async function buildCustomCatalogApp(options: {
  readonly config: string;
  readonly cwd?: string;
}): Promise<BuildResult> {
  return build({config: options.config, cwd: options.cwd});
}

export async function runCli(args: readonly string[]): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      args: [...args],
      allowPositionals: false,
      options: {
        config: {type: 'string', short: 'c'},
        help: {type: 'boolean', short: 'h'},
      },
    });
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n\n${USAGE}\n`);
    return 1;
  }

  if (parsed.values.help) {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }

  let htmlPath: string | undefined;
  let catalogSchemaPath: string | undefined;
  let includeDefaultExamples = true;

  if (parsed.values.config !== undefined) {
    const configPath = parsed.values.config;
    includeDefaultExamples = false;
    try {
      const built = await buildCustomCatalogApp({config: configPath, cwd: process.cwd()});
      htmlPath = built.htmlPath;
      catalogSchemaPath = built.catalogSchemaPath;
      for (const warning of built.warnings) {
        process.stderr.write(`[interactive-ui] Warning: ${warning}\n`);
      }
      process.stderr.write(
        `[interactive-ui] Built ${relative(process.cwd(), built.htmlPath)} (${formatBytes(built.htmlBytes)}) from ${configPath}\n`,
      );
    } catch (error) {
      process.stderr.write(
        `[interactive-ui] Failed to build config "${configPath}": ${error instanceof Error ? error.message : String(error)}\n`,
      );
      return 1;
    }
  }

  try {
    const {server} = createInteractiveUiServer({
      htmlPath,
      catalogSchemaPath,
      includeDefaultExamples,
    });
    await server.connect(new StdioServerTransport());
    return 0;
  } catch (error) {
    process.stderr.write(
      `[interactive-ui] Failed to start server: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    return 1;
  }
}

function isExecutedDirectly(): boolean {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1]);
  } catch {
    return false;
  }
}

if (isExecutedDirectly()) {
  const code = await runCli(process.argv.slice(2));
  if (code !== 0) {
    process.exitCode = code;
  }
}

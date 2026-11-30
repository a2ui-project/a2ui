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

/** Paths and environment overrides for the Astronomy Discoveries MCP App. */

import {existsSync, readFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';

/** Package root directory (parent of `src/` and `dist/`). */
export const packageRoot = join(dirname(fileURLToPath(import.meta.url)), '..');

/** Default Gemini model used for `@a2ui/agent` Express UI composition. */
export const DEFAULT_ASTRO_MODEL = 'gemini-flash-latest';

/** Path of the built app HTML; `ASTRO_APP_HTML` overrides it. */
export function appHtmlPath(env: NodeJS.ProcessEnv = process.env): string {
  return env['ASTRO_APP_HTML'] ?? join(packageRoot, 'dist', 'a2ui-app.html');
}

/** Path of the catalog schema file written alongside the app HTML. */
export function catalogSchemaPath(env: NodeJS.ProcessEnv = process.env): string {
  return appHtmlPath(env).replace(/\.html$/, '.catalog.json');
}

/** Gemini API key from `GEMINI_API_KEY`, or `undefined` when absent or disabled via `ASTRO_NO_AI=1`. */
export function astroGeminiApiKey(env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (env['ASTRO_NO_AI'] === '1' || env['A2UI_E2E_NO_AI'] === '1') return undefined;
  const key = env['GEMINI_API_KEY']?.trim();
  return key && key.length > 0 ? key : undefined;
}

/** Model name for `@a2ui/agent` Express generation (`ASTRO_MODEL` overrides `gemini-flash-latest`). */
export function astroModelName(env: NodeJS.ProcessEnv = process.env): string {
  return env['ASTRO_MODEL']?.trim() || DEFAULT_ASTRO_MODEL;
}

/**
 * Loads `KEY=value` entries from `ASTRO_ENV_FILE` (or `.env` in packageRoot)
 * into `env` without overriding variables already present.
 */
export function loadEnvFile(
  env: NodeJS.ProcessEnv = process.env,
  envPath = env['ASTRO_ENV_FILE'] ?? join(packageRoot, '.env'),
): void {
  if (!existsSync(envPath)) return;
  for (const line of readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const match = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (!match?.[1] || env[match[1]] !== undefined) continue;
    env[match[1]] = (match[2] ?? '').replace(/^(['"])(.*)\1$/, '$2');
  }
}

/*
 * Copyright 2024 Google LLC
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *      https://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

/**
 * Runtime warning helper for experimental `@a2ui/agent/experimental` APIs.
 *
 * Emits a one-time `console.warn` per symbol unless
 * `A2UI_SUPPRESS_EXPERIMENTAL_FEATURE_WARNINGS` is set to `1`, `true`, `yes`, or `on`
 * (case-insensitive). Safe in browser and edge runtimes where `process` is undefined.
 */

export const SUPPRESS_EXPERIMENTAL_WARNINGS_ENV_VAR = 'A2UI_SUPPRESS_EXPERIMENTAL_FEATURE_WARNINGS';

const EXPERIMENTAL_WARNING_MESSAGE =
  'This feature is experimental and may change or be removed in future versions without notice. ' +
  'It may introduce breaking changes at any time.';

const SUPPRESS_PATTERN = /^\s*(1|true|yes|on)\s*$/i;

const warnedSymbols = new Set<string>();

function isExperimentalWarningSuppressed(): boolean {
  try {
    const proc = (globalThis as {process?: {env?: Record<string, string | undefined>}}).process;
    const raw = proc?.env?.[SUPPRESS_EXPERIMENTAL_WARNINGS_ENV_VAR];
    return typeof raw === 'string' && SUPPRESS_PATTERN.test(raw);
  } catch {
    return false;
  }
}

/**
 * Emits a one-time experimental warning for `symbolName` unless suppressed by environment.
 */
export function warnExperimental(symbolName: string): void {
  if (warnedSymbols.has(symbolName) || isExperimentalWarningSuppressed()) {
    return;
  }
  warnedSymbols.add(symbolName);
  console.warn(`[EXPERIMENTAL] ${symbolName}: ${EXPERIMENTAL_WARNING_MESSAGE}`);
}

/**
 * Clears the deduplication cache of emitted experimental warnings. For unit tests only.
 */
export function resetExperimentalWarningsForTesting(): void {
  warnedSymbols.clear();
}

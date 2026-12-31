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

import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';

/** Options accepted by the `@a2ui/storybook-addon` Storybook preset. */
export interface A2uiPresetOptions {
  /**
   * Whether to wrap `@storybook/addon-docs`'s `DocsRenderer` with
   * `createStableDocsRenderer` when `@storybook/addon-docs` is registered.
   * Defaults to `true`.
   */
  stableDocsRenderer?: boolean;
}

const PRESET_DIR = dirname(fileURLToPath(import.meta.url));
const PREVIEW_DOCS_ENTRY = join(PRESET_DIR, 'preview-docs.js');
const PREVIEW_DOCS_SPECIFIER = '@a2ui/storybook-addon/preview-docs';

function normalizePath(value: string): string {
  return value.replaceAll('\\', '/');
}

function entryMentionsPackage(item: unknown, token: string): boolean {
  if (typeof item === 'string') {
    return normalizePath(item).includes(token);
  }
  if (item && typeof item === 'object' && !Array.isArray(item)) {
    const rec = item as {bare?: unknown; absolute?: unknown};
    return (
      (typeof rec.bare === 'string' && normalizePath(rec.bare).includes(token)) ||
      (typeof rec.absolute === 'string' && normalizePath(rec.absolute).includes(token))
    );
  }
  return false;
}

function isSamePreviewEntry(item: unknown, targetAbsolutePath: string): boolean {
  if (typeof item === 'string') {
    return item === targetAbsolutePath || item === PREVIEW_DOCS_SPECIFIER;
  }
  if (item && typeof item === 'object' && !Array.isArray(item)) {
    const rec = item as {bare?: unknown; absolute?: unknown};
    return rec.absolute === targetAbsolutePath || rec.bare === PREVIEW_DOCS_SPECIFIER;
  }
  return false;
}

/**
 * Appends `@a2ui/storybook-addon/preview-docs` when `@storybook/addon-docs` is enabled.
 *
 * Storybook 11 automatically discovers `./manager` and `./preview`. This preset
 * conditionally appends `./preview-docs` when `@storybook/addon-docs` is active
 * so Docs pages inherit `createStableDocsRenderer` without forcing
 * `@storybook/addon-docs` on consumers that do not install it.
 */
export function previewAnnotations(
  entry: readonly unknown[] = [],
  options?: A2uiPresetOptions,
): unknown[] {
  if (options?.stableDocsRenderer === false) {
    return [...entry];
  }
  if (!entry.some(item => entryMentionsPackage(item, '@storybook/addon-docs'))) {
    return [...entry];
  }
  if (entry.some(item => isSamePreviewEntry(item, PREVIEW_DOCS_ENTRY))) {
    return [...entry];
  }
  return [...entry, PREVIEW_DOCS_ENTRY];
}

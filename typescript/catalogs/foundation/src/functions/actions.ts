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

import {createFunctionImplementation, type FunctionImplementation} from '@a2ui/web_core/catalog';
import {A2uiExpressionError} from '@a2ui/web_core/errors';

import {
  AdjustValueFunctionApi,
  OpenUrlFunctionApi,
  SetValueFunctionApi,
  ToggleValueFunctionApi,
} from '../v1/generated_apis.js';
import {parseNumericValue} from './validation.js';

export {AdjustValueFunctionApi, OpenUrlFunctionApi, SetValueFunctionApi, ToggleValueFunctionApi};

/**
 * Opens a validated `http:`, `https:`, `mailto:`, or `tel:` URL in a new browser tab,
 * throwing `A2uiExpressionError` on invalid or unsupported URLs.
 */
export const OpenUrlImplementation: FunctionImplementation = createFunctionImplementation(
  OpenUrlFunctionApi,
  (args: Record<string, unknown>) => {
    const target = typeof args['url'] === 'string' ? args['url'] : undefined;
    if (!target || typeof window === 'undefined' || typeof window.open !== 'function') {
      return;
    }
    let url: URL;
    try {
      // Do not pass window.location.href as a base URL: relative and protocol-relative
      // paths must not inherit the host origin's https: scheme.
      url = new URL(target);
    } catch (err) {
      throw new A2uiExpressionError(`Invalid URL specified: ${target}`, 'openUrl', err);
    }
    if (
      url.protocol !== 'https:' &&
      url.protocol !== 'http:' &&
      url.protocol !== 'mailto:' &&
      url.protocol !== 'tel:'
    ) {
      throw new A2uiExpressionError(`Unsupported URL scheme: ${url.protocol}`, 'openUrl');
    }
    window.open(url.href, '_blank', 'noopener,noreferrer');
  },
);

/**
 * Extracts a non-empty data-model target path string from a raw function argument,
 * returning `undefined` when missing or empty so callers skip no-op writes.
 */
function resolveTargetPath(raw: unknown): string | undefined {
  return typeof raw === 'string' && raw.length > 0 ? raw : undefined;
}

/**
 * Writes `value` to the data model at `path`, ignoring missing or empty paths.
 */
export const SetValueImplementation: FunctionImplementation = createFunctionImplementation(
  SetValueFunctionApi,
  (args: Record<string, unknown>, context) => {
    const path = resolveTargetPath(args['path']);
    if (!path) return;
    context.set(path, args['value']);
  },
);

/**
 * Negates the current boolean value at `path` in the data model and writes the result back.
 */
export const ToggleValueImplementation: FunctionImplementation = createFunctionImplementation(
  ToggleValueFunctionApi,
  (args: Record<string, unknown>, context) => {
    const path = resolveTargetPath(args['path']);
    if (!path) return;
    const absPath = context.resolvePath(path);
    const current = context.dataModel.get(absPath);
    context.set(path, !current);
  },
);

/**
 * Adds `delta` to the numeric value at `path` in the data model (defaulting non-numeric values
 * to `0`), clamping to optional `min` and `max` bounds.
 */
export const AdjustValueImplementation: FunctionImplementation = createFunctionImplementation(
  AdjustValueFunctionApi,
  (args: Record<string, unknown>, context) => {
    const path = resolveTargetPath(args['path']);
    if (!path) return;
    const absPath = context.resolvePath(path);
    const raw = context.dataModel.get(absPath);
    const current = typeof raw === 'number' && Number.isFinite(raw) ? raw : 0;
    const delta = parseNumericValue(args['delta']);
    let next = current + (Number.isFinite(delta) ? delta : 0);

    const min = args['min'] != null ? parseNumericValue(args['min']) : undefined;
    const max = args['max'] != null ? parseNumericValue(args['max']) : undefined;
    if (min !== undefined && Number.isFinite(min)) {
      next = Math.max(min, next);
    }
    if (max !== undefined && Number.isFinite(max)) {
      next = Math.min(max, next);
    }
    context.set(path, next);
  },
);

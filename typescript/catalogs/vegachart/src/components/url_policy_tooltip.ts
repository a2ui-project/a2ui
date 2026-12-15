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

import type {ChartUrlSanitizer} from './url_policy_loader.js';

/** Formats a tooltip value as HTML, with the signature of `vega-tooltip`'s `formatValue`. */
export type VegaTooltipFormatter = (
  value: unknown,
  valueToHtml: (value: unknown) => string,
  maxDepth: number | undefined,
  baseURL: string,
) => string;

/** Tooltip options for `vega-embed` (the options of `vega-tooltip`'s `Handler`). */
export interface VegaTooltipOptions {
  readonly formatTooltip: VegaTooltipFormatter;
  readonly sanitize?: (value: unknown) => string;
}

const SCHEME_RE = /^[a-z][a-z0-9+.-]*:/i;

/**
 * Escapes HTML-significant characters (`&`, `<`, `>`, `"`) for `vega-tooltip`.
 * `vega-tooltip`'s default `escapeHTML` only escapes `&` and `<`, leaving `"`
 * able to break out of `<img src="...">` when `new URL(...).href` preserves raw
 * quotes in opaque `data:` paths.
 */
export function escapeTooltipHtml(value: unknown): string {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Returns a tooltip formatter that checks the `image` of a tooltip value
 * against the URL security policy before `format` renders it.
 *
 * `vega-tooltip` renders the `image` field of an object tooltip as an `<img>`
 * without going through the Vega loader. The formatter checks it as `media`:
 * a blocked image is left out of the tooltip, and a rewritten one replaces
 * the original. Relative image URLs resolved against `baseURL` are re-checked
 * unless already rewritten by the policy. It also wraps `valueToHtml` so `"`
 * and `>` are always escaped before `vega-tooltip` interpolates into HTML.
 *
 * @param format The formatter to wrap, usually `vega-tooltip`'s `formatValue`.
 * @param sanitizeUrl The policy check, usually the component's `sanitizeUrl`.
 */
export function createUrlPolicyTooltipFormatter(
  format: VegaTooltipFormatter,
  sanitizeUrl: ChartUrlSanitizer,
): VegaTooltipFormatter {
  return (value, valueToHtml, maxDepth, baseURL) => {
    const safeValueToHtml = (v: unknown) =>
      valueToHtml(v).replace(/"/g, '&quot;').replace(/>/g, '&gt;');
    if (!isPlainObject(value) || !('image' in value)) {
      return format(value, safeValueToHtml, maxDepth, baseURL);
    }
    const {image, ...rest} = value;
    const rawImage = image ? String(image) : '';
    let allowed = rawImage ? sanitizeUrl(rawImage, 'media') : undefined;
    if (allowed !== undefined && allowed === rawImage && baseURL && !SCHEME_RE.test(allowed)) {
      try {
        allowed = sanitizeUrl(new URL(allowed, baseURL).href, 'media');
      } catch {
        allowed = undefined;
      }
    }
    return format(
      allowed === undefined ? rest : {...rest, image: allowed},
      safeValueToHtml,
      maxDepth,
      baseURL,
    );
  };
}

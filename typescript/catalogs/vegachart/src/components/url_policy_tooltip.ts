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
 * the original. Every other field is formatted as before.
 *
 * @param format The formatter to wrap, usually `vega-tooltip`'s `formatValue`.
 * @param sanitizeUrl The policy check, usually the component's `sanitizeUrl`.
 */
export function createUrlPolicyTooltipFormatter(
  format: VegaTooltipFormatter,
  sanitizeUrl: ChartUrlSanitizer,
): VegaTooltipFormatter {
  return (value, valueToHtml, maxDepth, baseURL) => {
    if (!isPlainObject(value) || !('image' in value)) {
      return format(value, valueToHtml, maxDepth, baseURL);
    }
    const {image, ...rest} = value;
    const allowed = image ? sanitizeUrl(String(image), 'media') : undefined;
    return format(
      allowed === undefined ? rest : {...rest, image: allowed},
      valueToHtml,
      maxDepth,
      baseURL,
    );
  };
}

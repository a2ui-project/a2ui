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
 * Built-in Lucide inline SVG icon renderer for all Foundation Catalog
 * `IconToken` (`sys-icon-*`) names (generated from `lucide` at build time),
 * with host-level override support for `sys-icon-*` and `custom:<name>` icons.
 */

import {ICON_SHAPES, ICON_TOKENS, type IconToken} from './generated_icons.js';

export {ICON_TOKENS, type IconToken};

/** App-defined custom icon identifier formatted as `custom:<slug>`. */
export type CustomIcon = `custom:${string}`;

/** Any valid Foundation icon value: a curated `IconToken` or a `CustomIcon`. */
export type IconValue = IconToken | CustomIcon;

const ICON_TOKEN_SET: ReadonlySet<string> = new Set<string>(ICON_TOKENS);
const CUSTOM_ICON_RE = /^custom:[a-z0-9-]+$/;

/**
 * Returns whether `value` is a valid Foundation `IconToken` (`sys-icon-*`) or
 * `CustomIcon` (`custom:<slug>`) string.
 */
export function isValidIconName(value: unknown): value is IconValue {
  if (typeof value !== 'string') {
    return false;
  }
  const normalized = value.trim().toLowerCase();
  return ICON_TOKEN_SET.has(normalized) || CUSTOM_ICON_RE.test(normalized);
}

/** Named size preset supported by Foundation icons and icon buttons. */
export type IconSizePreset = 'extra-small' | 'small' | 'medium' | 'large' | 'extra-large';

/** Pixel dimensions corresponding to each {@link IconSizePreset}. */
export const ICON_SIZE_PX: Record<IconSizePreset, number> = {
  'extra-small': 16,
  'small': 18,
  'medium': 24,
  'large': 36,
  'extra-large': 48,
};

/**
 * Custom icon renderer callback registered via {@link setIconRenderer} and
 * invoked by {@link renderIconElement} for valid Foundation `IconToken`
 * (`sys-icon-*`) and `CustomIcon` (`custom:<name>`) names.
 *
 * Implementations receive the normalized icon name, resolved pixel size, and
 * the hosting component's `ownerDocument` (`doc`) so reusable iconsets can
 * create elements via `doc.createElement` / `doc.createElementNS` without
 * relying on the global `document`. Return `null` to fall back to the built-in
 * Lucide SVG renderer (or the text fallback for unregistered `custom:<name>`
 * icons).
 *
 * Foundation automatically adds the `a2ui-f-icon` class, sets `data-icon-name`
 * when absent, and applies ARIA attributes (`role="img"`, `aria-label`, or
 * `aria-hidden="true"`) without clobbering attributes already set on the
 * returned element.
 *
 * @param name Normalized lowercase icon name (`sys-icon-*` or `custom:<name>`).
 * @param sizePx Positive pixel dimension resolved from the icon size preset.
 * @param doc Document that owns the hosting component (`ownerDocument`).
 * @return Rendered icon `Element`, or `null` to fall back to the default renderer.
 */
export type IconRenderer = (name: string, sizePx: number, doc: Document) => Element | null;

let customIconRenderer: IconRenderer | undefined;

/**
 * Registers a custom icon renderer (for example, to render `custom:<name>` icons,
 * Material Symbols font spans, or an application-specific SVG sprite). Pass
 * `undefined` to restore the built-in inline SVG renderer.
 */
export function setIconRenderer(renderer: IconRenderer | undefined): void {
  customIconRenderer = renderer;
}

/**
 * Returns the currently registered custom icon renderer, if any.
 */
export function getIconRenderer(): IconRenderer | undefined {
  return customIconRenderer;
}

const SVG_NS = 'http://www.w3.org/2000/svg';

function applyIconAria(el: Element, label?: string): void {
  const trimmed = label?.trim();
  if (trimmed) {
    if (typeof el.removeAttribute === 'function') {
      el.removeAttribute('aria-hidden');
    }
    if (!el.hasAttribute('role')) {
      el.setAttribute('role', 'img');
    }
    if (!el.hasAttribute('aria-label')) {
      el.setAttribute('aria-label', trimmed);
    }
  } else if (
    !el.hasAttribute('aria-hidden') &&
    !el.hasAttribute('aria-label') &&
    !el.hasAttribute('aria-labelledby')
  ) {
    el.setAttribute('aria-hidden', 'true');
  }
}

/**
 * Resolves an icon size preset to its pixel dimension.
 */
export function resolveIconSizePx(size?: string): number {
  if (size && Object.hasOwn(ICON_SIZE_PX, size)) {
    return ICON_SIZE_PX[size as IconSizePreset];
  }
  return ICON_SIZE_PX['medium'];
}

/**
 * Converts a semantic `sys-icon-*` or `custom:*` icon name into a readable
 * fallback label when no explicit tooltip or accessibility label is set.
 */
export function humanizeIconName(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/^(?:sys-icon-|custom:)/, '')
    .replace(/[-_]+/g, ' ')
    .trim();
}

/**
 * Creates a DOM element rendering the named icon (`sys-icon-*` or `custom:<name>`) at `sizePx`.
 */
export function renderIconElement(
  doc: Document,
  name: string,
  sizePx = ICON_SIZE_PX['medium'],
  label?: string,
): Element {
  const normalized = name.trim().toLowerCase();
  const safeSizePx =
    typeof sizePx === 'number' && Number.isFinite(sizePx) && sizePx > 0
      ? sizePx
      : ICON_SIZE_PX['medium'];

  if (customIconRenderer && isValidIconName(normalized)) {
    const custom = customIconRenderer(normalized, safeSizePx, doc);
    if (custom) {
      custom.classList?.add('a2ui-f-icon');
      if (!custom.hasAttribute('data-icon-name')) {
        custom.setAttribute('data-icon-name', normalized);
      }
      applyIconAria(custom, label);
      return custom;
    }
  }

  const shapes = Object.hasOwn(ICON_SHAPES, normalized)
    ? ICON_SHAPES[normalized as IconToken]
    : undefined;
  if (shapes) {
    const svg = doc.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', String(safeSizePx));
    svg.setAttribute('height', String(safeSizePx));
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('data-icon-name', normalized);
    svg.classList.add('a2ui-f-icon');
    applyIconAria(svg, label);
    for (const [tag, attrs] of shapes) {
      const node = doc.createElementNS(SVG_NS, tag);
      for (const [attr, val] of Object.entries(attrs)) {
        node.setAttribute(attr, val);
      }
      svg.appendChild(node);
    }
    return svg;
  }

  const fallback = doc.createElement('span');
  fallback.className = 'a2ui-f-icon a2ui-f-icon-fallback';
  fallback.setAttribute('data-icon-name', normalized);
  fallback.style.fontSize = `${Math.max(10, Math.round(safeSizePx * 0.5))}px`;
  fallback.textContent = normalized;
  applyIconAria(fallback, label);
  return fallback;
}

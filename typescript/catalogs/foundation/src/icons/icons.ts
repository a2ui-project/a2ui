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
 * Built-in Lucide-style inline SVG icon map for all Foundation Catalog
 * `IconToken` (`sys-icon-*`) names, with host-level override support for
 * `sys-icon-*` and `custom:<name>` icons.
 */

export const ICON_TOKENS = [
  'sys-icon-activity',
  'sys-icon-arrow-left',
  'sys-icon-arrow-right',
  'sys-icon-bell',
  'sys-icon-book',
  'sys-icon-bookmark',
  'sys-icon-calendar',
  'sys-icon-car',
  'sys-icon-check',
  'sys-icon-check-circle',
  'sys-icon-chevron-down',
  'sys-icon-chevron-left',
  'sys-icon-chevron-right',
  'sys-icon-chevron-up',
  'sys-icon-clock',
  'sys-icon-close',
  'sys-icon-compass',
  'sys-icon-copy',
  'sys-icon-credit-card',
  'sys-icon-delete',
  'sys-icon-download',
  'sys-icon-droplet',
  'sys-icon-edit',
  'sys-icon-error',
  'sys-icon-external-link',
  'sys-icon-eye',
  'sys-icon-eye-off',
  'sys-icon-file',
  'sys-icon-filter',
  'sys-icon-folder',
  'sys-icon-globe',
  'sys-icon-grid',
  'sys-icon-headphones',
  'sys-icon-heart',
  'sys-icon-heart-pulse',
  'sys-icon-help',
  'sys-icon-home',
  'sys-icon-info',
  'sys-icon-link',
  'sys-icon-list',
  'sys-icon-lock',
  'sys-icon-mail',
  'sys-icon-map-pin',
  'sys-icon-menu',
  'sys-icon-mic',
  'sys-icon-minus',
  'sys-icon-moon',
  'sys-icon-more',
  'sys-icon-music',
  'sys-icon-paperclip',
  'sys-icon-pause',
  'sys-icon-phone',
  'sys-icon-pill',
  'sys-icon-plane',
  'sys-icon-play',
  'sys-icon-plus',
  'sys-icon-rain',
  'sys-icon-refresh',
  'sys-icon-search',
  'sys-icon-send',
  'sys-icon-server',
  'sys-icon-settings',
  'sys-icon-share',
  'sys-icon-shield',
  'sys-icon-shopping-bag',
  'sys-icon-shuffle',
  'sys-icon-skip-back',
  'sys-icon-skip-forward',
  'sys-icon-sliders',
  'sys-icon-sparkles',
  'sys-icon-star',
  'sys-icon-sun',
  'sys-icon-trending-up',
  'sys-icon-upload',
  'sys-icon-user',
  'sys-icon-user-check',
  'sys-icon-users',
  'sys-icon-utensils',
  'sys-icon-volume',
  'sys-icon-wallet',
  'sys-icon-warning',
  'sys-icon-wind',
] as const;

/** Semantic built-in icon token name (`sys-icon-*`). */
export type IconToken = (typeof ICON_TOKENS)[number];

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

/** Custom callback invoked by {@link renderIconElement} to render an icon DOM element. */
export type IconRenderer = (name: string, sizePx: number) => Element | null;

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

type SvgElementDescriptor = readonly [tag: string, attrs: Readonly<Record<string, string>>];

// Lucide-inspired 24x24 stroke icons covering all 82 Foundation Catalog IconToken names.
const ICON_SHAPES: Readonly<Record<IconToken, readonly SvgElementDescriptor[]>> = {
  'sys-icon-activity': [['path', {'d': 'M22 12h-4l-3 9L9 3l-3 9H2'}]],
  'sys-icon-arrow-left': [
    ['path', {'d': 'm12 19-7-7 7-7'}],
    ['path', {'d': 'M19 12H5'}],
  ],
  'sys-icon-arrow-right': [
    ['path', {'d': 'M5 12h14'}],
    ['path', {'d': 'm12 5 7 7-7 7'}],
  ],
  'sys-icon-bell': [
    ['path', {'d': 'M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9'}],
    ['path', {'d': 'M10.3 21a1.94 1.94 0 0 0 3.4 0'}],
  ],
  'sys-icon-book': [
    ['path', {'d': 'M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1 0-5H20'}],
  ],
  'sys-icon-bookmark': [['path', {'d': 'm19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16z'}]],
  'sys-icon-calendar': [
    ['rect', {'width': '18', 'height': '18', 'x': '3', 'y': '4', 'rx': '2'}],
    ['path', {'d': 'M16 2v4'}],
    ['path', {'d': 'M8 2v4'}],
    ['path', {'d': 'M3 10h18'}],
  ],
  'sys-icon-car': [
    [
      'path',
      {
        'd': 'M19 17h2c.6 0 1-.4 1-1v-3c0-.9-.7-1.7-1.5-1.9C18.7 10.6 16 10 16 10s-1.3-1.4-2.2-2.3c-.5-.4-1.1-.7-1.8-.7H5c-.6 0-1.1.4-1.4.9l-1.4 2.9A3.7 3.7 0 0 0 2 12v4c0 .6.4 1 1 1h2',
      },
    ],
    ['circle', {'cx': '7', 'cy': '17', 'r': '2'}],
    ['path', {'d': 'M9 17h6'}],
    ['circle', {'cx': '17', 'cy': '17', 'r': '2'}],
  ],
  'sys-icon-check': [['path', {'d': 'M20 6 9 17l-5-5'}]],
  'sys-icon-check-circle': [
    ['circle', {'cx': '12', 'cy': '12', 'r': '10'}],
    ['path', {'d': 'm9 12 2 2 4-4'}],
  ],
  'sys-icon-chevron-down': [['path', {'d': 'm6 9 6 6 6-6'}]],
  'sys-icon-chevron-left': [['path', {'d': 'm15 18-6-6 6-6'}]],
  'sys-icon-chevron-right': [['path', {'d': 'm9 18 6-6-6-6'}]],
  'sys-icon-chevron-up': [['path', {'d': 'm18 15-6-6-6 6'}]],
  'sys-icon-clock': [
    ['circle', {'cx': '12', 'cy': '12', 'r': '10'}],
    ['polyline', {'points': '12 6 12 12 16 14'}],
  ],
  'sys-icon-close': [
    ['path', {'d': 'M18 6 6 18'}],
    ['path', {'d': 'm6 6 12 12'}],
  ],
  'sys-icon-compass': [
    ['circle', {'cx': '12', 'cy': '12', 'r': '10'}],
    ['polygon', {'points': '16.24 7.76 14.12 14.12 7.76 16.24 9.88 9.88 16.24 7.76'}],
  ],
  'sys-icon-copy': [
    ['rect', {'width': '14', 'height': '14', 'x': '8', 'y': '8', 'rx': '2', 'ry': '2'}],
    ['path', {'d': 'M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2'}],
  ],
  'sys-icon-credit-card': [
    ['rect', {'width': '20', 'height': '14', 'x': '2', 'y': '5', 'rx': '2'}],
    ['line', {'x1': '2', 'x2': '22', 'y1': '10', 'y2': '10'}],
  ],
  'sys-icon-delete': [
    ['path', {'d': 'M3 6h18'}],
    ['path', {'d': 'M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6'}],
    ['path', {'d': 'M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2'}],
  ],
  'sys-icon-download': [
    ['path', {'d': 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4'}],
    ['polyline', {'points': '7 10 12 15 17 10'}],
    ['line', {'x1': '12', 'x2': '12', 'y1': '15', 'y2': '3'}],
  ],
  'sys-icon-droplet': [
    [
      'path',
      {
        'd': 'M12 2.69l5.66 5.66a8 8 0 1 1-11.31 0z',
      },
    ],
  ],
  'sys-icon-edit': [['path', {'d': 'M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z'}]],
  'sys-icon-error': [
    ['circle', {'cx': '12', 'cy': '12', 'r': '10'}],
    ['line', {'x1': '12', 'x2': '12', 'y1': '8', 'y2': '12'}],
    ['line', {'x1': '12', 'x2': '12.01', 'y1': '16', 'y2': '16'}],
  ],
  'sys-icon-external-link': [
    ['path', {'d': 'M15 3h6v6'}],
    ['path', {'d': 'M10 14 21 3'}],
    ['path', {'d': 'M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6'}],
  ],
  'sys-icon-eye': [
    ['path', {'d': 'M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z'}],
    ['circle', {'cx': '12', 'cy': '12', 'r': '3'}],
  ],
  'sys-icon-eye-off': [
    ['path', {'d': 'M9.88 9.88a3 3 0 1 0 4.24 4.24'}],
    ['path', {'d': 'M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68'}],
    ['path', {'d': 'M6.61 6.61A13.526 13.526 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61'}],
    ['line', {'x1': '2', 'x2': '22', 'y1': '2', 'y2': '22'}],
  ],
  'sys-icon-file': [
    ['path', {'d': 'M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2Z'}],
    ['polyline', {'points': '14 2 14 8 20 8'}],
  ],
  'sys-icon-filter': [['polygon', {'points': '22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3'}]],
  'sys-icon-folder': [
    [
      'path',
      {
        'd': 'M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z',
      },
    ],
  ],
  'sys-icon-globe': [
    ['circle', {'cx': '12', 'cy': '12', 'r': '10'}],
    ['path', {'d': 'M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20'}],
    ['path', {'d': 'M2 12h20'}],
  ],
  'sys-icon-grid': [
    ['rect', {'width': '7', 'height': '7', 'x': '3', 'y': '3', 'rx': '1'}],
    ['rect', {'width': '7', 'height': '7', 'x': '14', 'y': '3', 'rx': '1'}],
    ['rect', {'width': '7', 'height': '7', 'x': '14', 'y': '14', 'rx': '1'}],
    ['rect', {'width': '7', 'height': '7', 'x': '3', 'y': '14', 'rx': '1'}],
  ],
  'sys-icon-headphones': [
    [
      'path',
      {
        'd': 'M3 14h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a9 9 0 0 1 18 0v7a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3',
      },
    ],
  ],
  'sys-icon-heart': [
    [
      'path',
      {
        'd': 'M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z',
      },
    ],
  ],
  'sys-icon-heart-pulse': [
    [
      'path',
      {
        'd': 'M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z',
      },
    ],
    ['path', {'d': 'M3.22 12H9.5l.5-1 2 4.5 2-7 1.5 3.5h5.27'}],
  ],
  'sys-icon-help': [
    ['circle', {'cx': '12', 'cy': '12', 'r': '10'}],
    ['path', {'d': 'M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3'}],
    ['path', {'d': 'M12 17h.01'}],
  ],
  'sys-icon-home': [
    ['path', {'d': 'M3 9.5 12 3l9 6.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1V9.5Z'}],
  ],
  'sys-icon-info': [
    ['circle', {'cx': '12', 'cy': '12', 'r': '10'}],
    ['path', {'d': 'M12 16v-4'}],
    ['path', {'d': 'M12 8h.01'}],
  ],
  'sys-icon-link': [
    ['path', {'d': 'M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71'}],
    ['path', {'d': 'M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71'}],
  ],
  'sys-icon-list': [
    ['line', {'x1': '8', 'x2': '21', 'y1': '6', 'y2': '6'}],
    ['line', {'x1': '8', 'x2': '21', 'y1': '12', 'y2': '12'}],
    ['line', {'x1': '8', 'x2': '21', 'y1': '18', 'y2': '18'}],
    ['line', {'x1': '3', 'x2': '3.01', 'y1': '6', 'y2': '6'}],
    ['line', {'x1': '3', 'x2': '3.01', 'y1': '12', 'y2': '12'}],
    ['line', {'x1': '3', 'x2': '3.01', 'y1': '18', 'y2': '18'}],
  ],
  'sys-icon-lock': [
    ['rect', {'width': '18', 'height': '11', 'x': '3', 'y': '11', 'rx': '2', 'ry': '2'}],
    ['path', {'d': 'M7 11V7a5 5 0 0 1 10 0v4'}],
  ],
  'sys-icon-mail': [
    ['rect', {'width': '20', 'height': '16', 'x': '2', 'y': '4', 'rx': '2'}],
    ['path', {'d': 'm22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7'}],
  ],
  'sys-icon-map-pin': [
    ['path', {'d': 'M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z'}],
    ['circle', {'cx': '12', 'cy': '10', 'r': '3'}],
  ],
  'sys-icon-menu': [
    ['line', {'x1': '4', 'x2': '20', 'y1': '12', 'y2': '12'}],
    ['line', {'x1': '4', 'x2': '20', 'y1': '6', 'y2': '6'}],
    ['line', {'x1': '4', 'x2': '20', 'y1': '18', 'y2': '18'}],
  ],
  'sys-icon-mic': [
    ['path', {'d': 'M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z'}],
    ['path', {'d': 'M19 10v2a7 7 0 0 1-14 0v-2'}],
    ['line', {'x1': '12', 'x2': '12', 'y1': '19', 'y2': '22'}],
  ],
  'sys-icon-minus': [['path', {'d': 'M5 12h14'}]],
  'sys-icon-moon': [['path', {'d': 'M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z'}]],
  'sys-icon-more': [
    ['circle', {'cx': '12', 'cy': '5', 'r': '1'}],
    ['circle', {'cx': '12', 'cy': '12', 'r': '1'}],
    ['circle', {'cx': '12', 'cy': '19', 'r': '1'}],
  ],
  'sys-icon-music': [
    ['path', {'d': 'M9 18V5l12-2v13'}],
    ['circle', {'cx': '6', 'cy': '18', 'r': '3'}],
    ['circle', {'cx': '18', 'cy': '16', 'r': '3'}],
  ],
  'sys-icon-paperclip': [
    [
      'path',
      {
        'd': 'm21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48',
      },
    ],
  ],
  'sys-icon-pause': [
    ['rect', {'x': '6', 'y': '4', 'width': '4', 'height': '16'}],
    ['rect', {'x': '14', 'y': '4', 'width': '4', 'height': '16'}],
  ],
  'sys-icon-phone': [
    [
      'path',
      {
        'd': 'M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92Z',
      },
    ],
  ],
  'sys-icon-pill': [
    ['path', {'d': 'm10.5 20.5 10-10a4.95 4.95 0 1 0-7-7l-10 10a4.95 4.95 0 1 0 7 7Z'}],
    ['path', {'d': 'm8.5 8.5 7 7'}],
  ],
  'sys-icon-plane': [
    [
      'path',
      {
        'd': 'M17.8 19.2 16 11l3.5-3.5C21 6 21.5 4 21 3c-1-.5-3 0-4.5 1.5L13 8 4.8 6.2c-.5-.1-.9.1-1.1.5l-.3.5c-.2.5-.1 1 .3 1.3L9 12l-2 3H4l-1 1 3 2 2 3 1-1v-3l3-2 3.5 5.3c.3.4.8.5 1.3.3l.5-.2c.4-.3.6-.7.5-1.2Z',
      },
    ],
  ],
  'sys-icon-play': [['polygon', {'points': '6 3 20 12 6 21 6 3'}]],
  'sys-icon-plus': [
    ['path', {'d': 'M12 5v14'}],
    ['path', {'d': 'M5 12h14'}],
  ],
  'sys-icon-rain': [
    ['path', {'d': 'M4 14.899A7 7 0 1 1 15.71 8h1.79a4.5 4.5 0 0 1 2.5 8.242'}],
    ['path', {'d': 'M16 14v6'}],
    ['path', {'d': 'M8 14v6'}],
    ['path', {'d': 'M12 16v6'}],
  ],
  'sys-icon-refresh': [
    ['path', {'d': 'M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8'}],
    ['path', {'d': 'M21 3v5h-5'}],
    ['path', {'d': 'M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16'}],
    ['path', {'d': 'M8 16H3v5'}],
  ],
  'sys-icon-search': [
    ['circle', {'cx': '11', 'cy': '11', 'r': '8'}],
    ['path', {'d': 'm21 21-4.3-4.3'}],
  ],
  'sys-icon-send': [
    ['path', {'d': 'm22 2-7 20-4-9-9-4Z'}],
    ['path', {'d': 'M22 2 11 13'}],
  ],
  'sys-icon-server': [
    ['rect', {'width': '20', 'height': '8', 'x': '2', 'y': '2', 'rx': '2', 'ry': '2'}],
    ['rect', {'width': '20', 'height': '8', 'x': '2', 'y': '14', 'rx': '2', 'ry': '2'}],
    ['line', {'x1': '6', 'x2': '6.01', 'y1': '6', 'y2': '6'}],
    ['line', {'x1': '6', 'x2': '6.01', 'y1': '18', 'y2': '18'}],
  ],
  'sys-icon-settings': [
    ['circle', {'cx': '12', 'cy': '12', 'r': '3'}],
    [
      'path',
      {
        'd': 'M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.6 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.6a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9c.26.6.85 1 1.51 1H21a2 2 0 1 1 0 4h-.09c-.66 0-1.25.4-1.51 1Z',
      },
    ],
  ],
  'sys-icon-share': [
    ['circle', {'cx': '18', 'cy': '5', 'r': '3'}],
    ['circle', {'cx': '6', 'cy': '12', 'r': '3'}],
    ['circle', {'cx': '18', 'cy': '19', 'r': '3'}],
    ['line', {'x1': '8.59', 'x2': '15.42', 'y1': '13.51', 'y2': '17.49'}],
    ['line', {'x1': '15.41', 'x2': '8.59', 'y1': '6.51', 'y2': '10.49'}],
  ],
  'sys-icon-shield': [
    [
      'path',
      {
        'd': 'M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z',
      },
    ],
  ],
  'sys-icon-shopping-bag': [
    ['path', {'d': 'M6 2 3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4Z'}],
    ['path', {'d': 'M3 6h18'}],
    ['path', {'d': 'M16 10a4 4 0 0 1-8 0'}],
  ],
  'sys-icon-shuffle': [
    ['path', {'d': 'M2 18h1.4c1.3 0 2.5-.6 3.3-1.7l6.1-8.6c.7-1.1 2-1.7 3.3-1.7H22'}],
    ['path', {'d': 'm18 2 4 4-4 4'}],
    ['path', {'d': 'M2 6h1.9c1.5 0 2.9.9 3.6 2.2'}],
    ['path', {'d': 'M22 18h-5.9c-1.3 0-2.6-.7-3.3-1.8l-.5-.8'}],
    ['path', {'d': 'm18 14 4 4-4 4'}],
  ],
  'sys-icon-skip-back': [
    ['polygon', {'points': '19 20 9 12 19 4 19 20'}],
    ['line', {'x1': '5', 'x2': '5', 'y1': '19', 'y2': '5'}],
  ],
  'sys-icon-skip-forward': [
    ['polygon', {'points': '5 4 15 12 5 20 5 4'}],
    ['line', {'x1': '19', 'x2': '19', 'y1': '5', 'y2': '19'}],
  ],
  'sys-icon-sliders': [
    ['line', {'x1': '4', 'x2': '20', 'y1': '21', 'y2': '21'}],
    ['line', {'x1': '4', 'x2': '20', 'y1': '14', 'y2': '14'}],
    ['line', {'x1': '4', 'x2': '20', 'y1': '7', 'y2': '7'}],
    ['circle', {'cx': '8', 'cy': '7', 'r': '2'}],
    ['circle', {'cx': '16', 'cy': '14', 'r': '2'}],
    ['circle', {'cx': '10', 'cy': '21', 'r': '2'}],
  ],
  'sys-icon-sparkles': [
    [
      'path',
      {
        'd': 'm12 3-1.912 5.813a2 2 0 0 1-1.275 1.275L3 12l5.813 1.912a2 2 0 0 1 1.275 1.275L12 21l1.912-5.813a2 2 0 0 1 1.275-1.275L21 12l-5.813-1.912a2 2 0 0 1-1.275-1.275L12 3Z',
      },
    ],
  ],
  'sys-icon-star': [
    [
      'polygon',
      {
        'points':
          '12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2',
      },
    ],
  ],
  'sys-icon-sun': [
    ['circle', {'cx': '12', 'cy': '12', 'r': '4'}],
    ['path', {'d': 'M12 2v2'}],
    ['path', {'d': 'M12 20v2'}],
    ['path', {'d': 'm4.93 4.93 1.41 1.41'}],
    ['path', {'d': 'm17.66 17.66 1.41 1.41'}],
    ['path', {'d': 'M2 12h2'}],
    ['path', {'d': 'M20 12h2'}],
    ['path', {'d': 'm6.34 17.66-1.41 1.41'}],
    ['path', {'d': 'm19.07 4.93-1.41 1.41'}],
  ],
  'sys-icon-trending-up': [
    ['polyline', {'points': '22 7 13.5 15.5 8.5 10.5 2 17'}],
    ['polyline', {'points': '16 7 22 7 22 13'}],
  ],
  'sys-icon-upload': [
    ['path', {'d': 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4'}],
    ['polyline', {'points': '17 8 12 3 7 8'}],
    ['line', {'x1': '12', 'x2': '12', 'y1': '3', 'y2': '15'}],
  ],
  'sys-icon-user': [
    ['circle', {'cx': '12', 'cy': '8', 'r': '5'}],
    ['path', {'d': 'M20 21a8 8 0 0 0-16 0'}],
  ],
  'sys-icon-user-check': [
    ['path', {'d': 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2'}],
    ['circle', {'cx': '9', 'cy': '7', 'r': '4'}],
    ['polyline', {'points': '16 11 18 13 22 9'}],
  ],
  'sys-icon-users': [
    ['path', {'d': 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2'}],
    ['circle', {'cx': '9', 'cy': '7', 'r': '4'}],
    ['path', {'d': 'M22 21v-2a4 4 0 0 0-3-3.87'}],
    ['path', {'d': 'M16 3.13a4 4 0 0 1 0 7.75'}],
  ],
  'sys-icon-utensils': [
    ['path', {'d': 'M3 2v7c0 1.1.9 2 2 2h4a2 2 0 0 0 2-2V2'}],
    ['path', {'d': 'M7 2v20'}],
    ['path', {'d': 'M21 15V2v0a5 5 0 0 0-5 5v6c0 1.1.9 2 2 2h3Zm0 0v7'}],
  ],
  'sys-icon-volume': [
    ['polygon', {'points': '11 5 6 9 2 9 2 15 6 15 11 19 11 5'}],
    ['path', {'d': 'M15.54 8.46a5 5 0 0 1 0 7.07'}],
    ['path', {'d': 'M19.07 4.93a10 10 0 0 1 0 14.14'}],
  ],
  'sys-icon-wallet': [
    [
      'path',
      {
        'd': 'M19 7V4a1 1 0 0 0-1-1H5a2 2 0 0 0 0 4h15a1 1 0 0 1 1 1v4h-3a2 2 0 0 0 0 4h3a1 1 0 0 0 1-1v-2a1 1 0 0 0-1-1',
      },
    ],
    ['path', {'d': 'M3 5v14a2 2 0 0 0 2 2h15a1 1 0 0 0 1-1v-4'}],
  ],
  'sys-icon-warning': [
    ['path', {'d': 'm21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z'}],
    ['path', {'d': 'M12 9v4'}],
    ['path', {'d': 'M12 17h.01'}],
  ],
  'sys-icon-wind': [
    ['path', {'d': 'M17.7 7.7a2.5 2.5 0 1 1 1.8 4.3H2'}],
    ['path', {'d': 'M9.6 4.6A2 2 0 1 1 11 8H2'}],
    ['path', {'d': 'M12.6 19.4A2 2 0 1 0 14 16H2'}],
  ],
};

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
  } else if (!el.hasAttribute('aria-hidden') && !el.hasAttribute('aria-label')) {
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
    const custom = customIconRenderer(normalized, safeSizePx);
    if (custom) {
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

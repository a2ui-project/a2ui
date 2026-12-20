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
 * Generates `src/icons/generated_icons.ts` from `catalogs/foundation/v1/catalog.json`
 * (`$defs.IconToken.enum`) and the `lucide` devDependency so built-in SVG shapes
 * stay synced to upstream Lucide icons with proper ISC/MIT attribution and zero
 * runtime dependency on `lucide`. Also verifies that package-root
 * `THIRD_PARTY_LICENSES` includes Lucide's current `LICENSE` text verbatim.
 */

import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

/**
 * Explicit list of built-in icons imported from the `lucide` package.
 *
 * Each entry maps a Foundation Catalog `IconToken` (`icon`) declared in
 * `catalogs/foundation/v1/catalog.json` (`$defs.IconToken.enum`) to a Lucide
 * export identifier (`source`). Keep this list sorted alphabetically by `icon`
 * (enforced at build time below).
 *
 * To add a new built-in icon from Lucide, insert an entry in alphabetical order
 * by `icon`:
 * `{icon: 'sys-icon-<name>', source: '<LucideExportName>'}`.
 */
const LUCIDE_ICON_MAPPINGS = [
  {icon: 'sys-icon-activity', source: 'Activity'},
  {icon: 'sys-icon-arrow-left', source: 'ArrowLeft'},
  {icon: 'sys-icon-arrow-right', source: 'ArrowRight'},
  {icon: 'sys-icon-bell', source: 'Bell'},
  {icon: 'sys-icon-book', source: 'Book'},
  {icon: 'sys-icon-bookmark', source: 'Bookmark'},
  {icon: 'sys-icon-calendar', source: 'Calendar'},
  {icon: 'sys-icon-car', source: 'Car'},
  {icon: 'sys-icon-check', source: 'Check'},
  {icon: 'sys-icon-check-circle', source: 'CircleCheck'},
  {icon: 'sys-icon-chevron-down', source: 'ChevronDown'},
  {icon: 'sys-icon-chevron-left', source: 'ChevronLeft'},
  {icon: 'sys-icon-chevron-right', source: 'ChevronRight'},
  {icon: 'sys-icon-chevron-up', source: 'ChevronUp'},
  {icon: 'sys-icon-clock', source: 'Clock'},
  {icon: 'sys-icon-close', source: 'X'},
  {icon: 'sys-icon-compass', source: 'Compass'},
  {icon: 'sys-icon-copy', source: 'Copy'},
  {icon: 'sys-icon-credit-card', source: 'CreditCard'},
  {icon: 'sys-icon-delete', source: 'Trash'},
  {icon: 'sys-icon-download', source: 'Download'},
  {icon: 'sys-icon-droplet', source: 'Droplet'},
  {icon: 'sys-icon-edit', source: 'Pencil'},
  {icon: 'sys-icon-error', source: 'CircleAlert'},
  {icon: 'sys-icon-external-link', source: 'ExternalLink'},
  {icon: 'sys-icon-eye', source: 'Eye'},
  {icon: 'sys-icon-eye-off', source: 'EyeOff'},
  {icon: 'sys-icon-file', source: 'File'},
  {icon: 'sys-icon-filter', source: 'Funnel'},
  {icon: 'sys-icon-folder', source: 'Folder'},
  {icon: 'sys-icon-globe', source: 'Globe'},
  {icon: 'sys-icon-grid', source: 'LayoutGrid'},
  {icon: 'sys-icon-headphones', source: 'Headphones'},
  {icon: 'sys-icon-heart', source: 'Heart'},
  {icon: 'sys-icon-heart-pulse', source: 'HeartPulse'},
  {icon: 'sys-icon-help', source: 'CircleQuestionMark'},
  {icon: 'sys-icon-home', source: 'House'},
  {icon: 'sys-icon-info', source: 'Info'},
  {icon: 'sys-icon-link', source: 'Link'},
  {icon: 'sys-icon-list', source: 'List'},
  {icon: 'sys-icon-lock', source: 'Lock'},
  {icon: 'sys-icon-mail', source: 'Mail'},
  {icon: 'sys-icon-map-pin', source: 'MapPin'},
  {icon: 'sys-icon-menu', source: 'Menu'},
  {icon: 'sys-icon-mic', source: 'Mic'},
  {icon: 'sys-icon-minus', source: 'Minus'},
  {icon: 'sys-icon-moon', source: 'Moon'},
  {icon: 'sys-icon-more', source: 'EllipsisVertical'},
  {icon: 'sys-icon-music', source: 'Music'},
  {icon: 'sys-icon-paperclip', source: 'Paperclip'},
  {icon: 'sys-icon-pause', source: 'Pause'},
  {icon: 'sys-icon-phone', source: 'Phone'},
  {icon: 'sys-icon-pill', source: 'Pill'},
  {icon: 'sys-icon-plane', source: 'Plane'},
  {icon: 'sys-icon-play', source: 'Play'},
  {icon: 'sys-icon-plus', source: 'Plus'},
  {icon: 'sys-icon-rain', source: 'CloudRain'},
  {icon: 'sys-icon-refresh', source: 'RefreshCw'},
  {icon: 'sys-icon-search', source: 'Search'},
  {icon: 'sys-icon-send', source: 'Send'},
  {icon: 'sys-icon-server', source: 'Server'},
  {icon: 'sys-icon-settings', source: 'Settings'},
  {icon: 'sys-icon-share', source: 'Share2'},
  {icon: 'sys-icon-shield', source: 'Shield'},
  {icon: 'sys-icon-shopping-bag', source: 'ShoppingBag'},
  {icon: 'sys-icon-shuffle', source: 'Shuffle'},
  {icon: 'sys-icon-skip-back', source: 'SkipBack'},
  {icon: 'sys-icon-skip-forward', source: 'SkipForward'},
  {icon: 'sys-icon-sliders', source: 'SlidersHorizontal'},
  {icon: 'sys-icon-sparkles', source: 'Sparkles'},
  {icon: 'sys-icon-star', source: 'Star'},
  {icon: 'sys-icon-sun', source: 'Sun'},
  {icon: 'sys-icon-trending-up', source: 'TrendingUp'},
  {icon: 'sys-icon-upload', source: 'Upload'},
  {icon: 'sys-icon-user', source: 'User'},
  {icon: 'sys-icon-user-check', source: 'UserCheck'},
  {icon: 'sys-icon-users', source: 'Users'},
  {icon: 'sys-icon-utensils', source: 'Utensils'},
  {icon: 'sys-icon-volume', source: 'Volume2'},
  {icon: 'sys-icon-wallet', source: 'Wallet'},
  {icon: 'sys-icon-warning', source: 'TriangleAlert'},
  {icon: 'sys-icon-wind', source: 'Wind'},
];

/**
 * Validates and normalizes a Lucide `IconNode` (`[tag, attrs][]`) into plain
 * string-valued attribute tuples safe to serialize into TypeScript.
 */
function normalizeIconNode(icon, source, rawNode) {
  if (!Array.isArray(rawNode) || rawNode.length === 0) {
    throw new Error(
      `Lucide source icon "${source}" (for Foundation icon "${icon}") is missing or empty.`,
    );
  }
  return rawNode.map(entry => {
    if (!Array.isArray(entry) || entry.length !== 2) {
      throw new Error(`Invalid SVG tuple in Lucide icon "${source}" for "${icon}".`);
    }
    const [tag, rawAttrs] = entry;
    if (typeof tag !== 'string' || !rawAttrs || typeof rawAttrs !== 'object') {
      throw new Error(`Invalid SVG tag/attrs in Lucide icon "${source}" for "${icon}".`);
    }
    const attrs = {};
    for (const [key, val] of Object.entries(rawAttrs)) {
      if (typeof val !== 'string' && typeof val !== 'number') {
        throw new Error(`Unexpected attribute value type for "${key}" in Lucide icon "${source}".`);
      }
      attrs[key] = String(val);
    }
    return [tag, attrs];
  });
}

/**
 * Formats a compact preserved legal banner (`/*! ... *\/`) modeled on Lucide's
 * distributed header so TypeScript and minifiers retain required attribution
 * while linking to Lucide's upstream LICENSE and `THIRD_PARTY_LICENSES`.
 */
function formatPreservedLicenseComment(version) {
  return [
    '/*!',
    ` * @license lucide v${version} - ISC`,
    ' *',
    ' * This source code is licensed under the ISC license.',
    ' * See https://github.com/lucide-icons/lucide/blob/main/LICENSE and THIRD_PARTY_LICENSES.',
    ' */',
  ].join('\n');
}

const pkgRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const catalogPath = resolve(pkgRoot, '../../../catalogs/foundation/v1/catalog.json');
const catalog = JSON.parse(readFileSync(catalogPath, 'utf8'));
const iconTokens = catalog.$defs?.IconToken?.enum;

if (!Array.isArray(iconTokens) || iconTokens.length === 0) {
  throw new Error(`Missing or empty $defs.IconToken.enum in ${catalogPath}.`);
}

const sourceByIcon = new Map();
let prevIcon;
for (const {icon, source} of LUCIDE_ICON_MAPPINGS) {
  if (sourceByIcon.has(icon)) {
    throw new Error(`Duplicate icon "${icon}" in LUCIDE_ICON_MAPPINGS.`);
  }
  if (prevIcon !== undefined && icon < prevIcon) {
    throw new Error(
      `LUCIDE_ICON_MAPPINGS must be sorted alphabetically by icon ("${icon}" must appear before "${prevIcon}").`,
    );
  }
  prevIcon = icon;
  sourceByIcon.set(icon, source);
}

const tokenSet = new Set(iconTokens);
for (const icon of sourceByIcon.keys()) {
  if (!tokenSet.has(icon)) {
    throw new Error(
      `Stale icon "${icon}" in LUCIDE_ICON_MAPPINGS is not declared in ${catalogPath}.`,
    );
  }
}

const require = createRequire(import.meta.url);
const lucide = require('lucide');
const lucidePkgPath = require.resolve('lucide/package.json');
const lucidePkg = JSON.parse(readFileSync(lucidePkgPath, 'utf8'));
const lucideLicensePath = resolve(dirname(lucidePkgPath), 'LICENSE');
const lucideLicenseText = readFileSync(lucideLicensePath, 'utf8').trim();
const thirdPartyNoticesPath = resolve(pkgRoot, 'THIRD_PARTY_LICENSES');
const thirdPartyNoticesText = readFileSync(thirdPartyNoticesPath, 'utf8');
if (!thirdPartyNoticesText.includes(lucideLicenseText)) {
  throw new Error(
    `THIRD_PARTY_LICENSES at ${thirdPartyNoticesPath} is out of sync with ${lucideLicensePath}.`,
  );
}

const iconShapes = {};
for (const icon of iconTokens) {
  const source = sourceByIcon.get(icon);
  if (!source) {
    throw new Error(
      `Missing Lucide mapping for Foundation icon token "${icon}" in LUCIDE_ICON_MAPPINGS (scripts/generate-icons.js).`,
    );
  }
  iconShapes[icon] = normalizeIconNode(icon, source, lucide[source]);
}

const iconsDir = resolve(pkgRoot, 'src/icons');
mkdirSync(iconsDir, {recursive: true});

const lucideBanner = formatPreservedLicenseComment(lucidePkg.version);
const generatedIconsPath = resolve(iconsDir, 'generated_icons.ts');
const generatedIconsContent = `/*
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

${lucideBanner}

// AUTO-GENERATED FILE - DO NOT EDIT MANUALLY
// Generated by scripts/generate-icons.js from catalogs/foundation/v1/catalog.json and lucide@${lucidePkg.version}

/** Canonical built-in Foundation Catalog icon tokens (\`sys-icon-*\`). */
export const ICON_TOKENS = ${JSON.stringify(iconTokens, null, 2)} as const;

/** Single SVG primitive tuple ([tagName, attributes]) for inline icon rendering. */
export type SvgElementDescriptor = readonly [tag: string, attrs: Readonly<Record<string, string>>];

/** Semantic built-in icon token name (\`sys-icon-*\`). */
export type IconToken = (typeof ICON_TOKENS)[number];

/** Built-in 24x24 Lucide stroke SVG shapes keyed by {@link IconToken}. */
export const ICON_SHAPES: Readonly<Record<IconToken, readonly SvgElementDescriptor[]>> = ${JSON.stringify(iconShapes)};
`;
writeFileSync(generatedIconsPath, generatedIconsContent, 'utf8');

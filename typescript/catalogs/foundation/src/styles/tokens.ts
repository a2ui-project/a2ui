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
 * Semantic design token resolvers for the A2UI Foundation Catalog (v1).
 */

export const COLOR_TOKENS = [
  'sys-color-background',
  'sys-color-foreground',
  'sys-color-foreground-muted',
  'sys-color-surface',
  'sys-color-surface-muted',
  'sys-color-primary',
  'sys-color-primary-foreground',
  'sys-color-brand',
  'sys-color-brand-foreground',
  'sys-color-outline',
  'sys-color-info',
  'sys-color-info-foreground',
  'sys-color-success',
  'sys-color-success-foreground',
  'sys-color-warning',
  'sys-color-warning-foreground',
  'sys-color-danger',
  'sys-color-danger-foreground',
] as const;

/** Semantic Foundation color role token (`sys-color-*`). */
export type ColorToken = (typeof COLOR_TOKENS)[number];

/** Explicit hex color values across light, dark, and contrast tiers. */
export interface CustomColor {
  lightMode: string;
  darkMode?: string;
  mediumContrastLightMode?: string;
  mediumContrastDarkMode?: string;
  highContrastLightMode?: string;
  highContrastDarkMode?: string;
}

/** Semantic {@link ColorToken} or explicit {@link CustomColor} object. */
export type ColorValue = ColorToken | CustomColor;

/** Color contrast tier supported by Foundation design tokens. */
export type ColorContrastMode = 'standard' | 'medium' | 'high';

/** Options controlling how {@link resolveColorCss} resolves contrast tiers. */
export interface ColorResolutionOptions {
  /** Resolve a specific contrast tier statically instead of emitting a reactive CSS expression. */
  contrast?: ColorContrastMode;
}

/** Canonical Foundation typography role tokens matching `catalog.json`. */
export const TYPOGRAPHY_TOKENS = [
  'sys-typescale-headline',
  'sys-typescale-title',
  'sys-typescale-body',
  'sys-typescale-label',
  'sys-typescale-caption',
] as const;

/** Semantic Foundation typography role token (`sys-typescale-*`). */
export type TypographyToken = (typeof TYPOGRAPHY_TOKENS)[number];

/** Canonical Foundation corner-shape tokens matching `catalog.json`. */
export const SHAPE_TOKENS = [
  'sys-shape-none',
  'sys-shape-small',
  'sys-shape-medium',
  'sys-shape-large',
  'sys-shape-full',
] as const;

/** Semantic Foundation corner-radius token (`sys-shape-*`). */
export type ShapeToken = (typeof SHAPE_TOKENS)[number];

/** Canonical Foundation sibling-spacing scale tokens matching `catalog.json`. */
export const SPACING_TOKENS = [
  'none',
  'extra-extra-small',
  'extra-small',
  'small',
  'medium',
  'large',
  'extra-large',
  'extra-extra-large',
] as const;

/** Semantic Foundation layout spacing token. */
export type SpacingToken = (typeof SPACING_TOKENS)[number];

/** Canonical Foundation container-padding preset tokens matching `catalog.json`. */
export const CONTAINER_PADDING_TOKENS = ['none', 'compact', 'roomy'] as const;

/** Semantic Foundation container-padding token. */
export type ContainerPaddingToken = (typeof CONTAINER_PADDING_TOKENS)[number];

const COLOR_TOKEN_SET: ReadonlySet<string> = new Set(COLOR_TOKENS);
const SHAPE_TOKEN_SET: ReadonlySet<string> = new Set(SHAPE_TOKENS);
const SPACING_TOKEN_SET: ReadonlySet<string> = new Set(SPACING_TOKENS);
const PADDING_TOKEN_SET: ReadonlySet<string> = new Set(CONTAINER_PADDING_TOKENS);
const TYPOGRAPHY_TOKEN_SET: ReadonlySet<string> = new Set(TYPOGRAPHY_TOKENS);
// Matches `$defs.CustomColor` in `catalogs/foundation/v1/catalog.json` (strictly 6- or 8-digit hex).
const HEX_COLOR_PATTERN = /^#([0-9A-Fa-f]{6}|[0-9A-Fa-f]{8})$/;

const CONTAINER_TO_FOREGROUND: Partial<Record<ColorToken, ColorToken>> = {
  'sys-color-background': 'sys-color-foreground',
  'sys-color-surface': 'sys-color-foreground',
  'sys-color-surface-muted': 'sys-color-foreground',
  'sys-color-primary': 'sys-color-primary-foreground',
  'sys-color-brand': 'sys-color-brand-foreground',
  'sys-color-info': 'sys-color-info-foreground',
  'sys-color-success': 'sys-color-success-foreground',
  'sys-color-warning': 'sys-color-warning-foreground',
  'sys-color-danger': 'sys-color-danger-foreground',
};

function validHex(value: unknown): string | undefined {
  return typeof value === 'string' && HEX_COLOR_PATTERN.test(value) ? value : undefined;
}

function formatColorPair(light: string, dark?: string): string {
  return dark ? `light-dark(${light}, ${dark})` : light;
}

/**
 * Resolves a Foundation `ColorValue` (token name or `CustomColor`) into a CSS color expression.
 *
 * When a `CustomColor` provides medium or high contrast hex overrides and no static
 * `options.contrast` is specified, emits a reactive `color-mix()` expression controlled
 * by `--a2ui-contrast-medium` and `--a2ui-contrast-high` (set via `.a2ui-medium-contrast`,
 * `.a2ui-high-contrast`, `.a2ui-standard-contrast`, or `@media (prefers-contrast: more)`).
 */
export function resolveColorCss(
  value: unknown,
  options?: ColorResolutionOptions,
): string | undefined {
  if (typeof value === 'string') {
    if (COLOR_TOKEN_SET.has(value)) {
      return `var(--a2ui-${value})`;
    }
    return undefined;
  }
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    const custom = value as Record<string, unknown>;
    const light = validHex(custom['lightMode']);
    if (!light) {
      return undefined;
    }
    const dark = validHex(custom['darkMode']);
    const standard = formatColorPair(light, dark);

    const mediumLight = validHex(custom['mediumContrastLightMode']) ?? light;
    const mediumDark = validHex(custom['mediumContrastDarkMode']) ?? dark;
    const medium = formatColorPair(mediumLight, mediumDark);

    const highLight = validHex(custom['highContrastLightMode']) ?? mediumLight;
    const highDark = validHex(custom['highContrastDarkMode']) ?? mediumDark;
    const high = formatColorPair(highLight, highDark);

    if (options?.contrast === 'standard') {
      return standard;
    }
    if (options?.contrast === 'medium') {
      return medium;
    }
    if (options?.contrast === 'high') {
      return high;
    }

    if (medium === standard && high === standard) {
      return standard;
    }
    if (medium === standard) {
      return `color-mix(in srgb, ${high} calc(var(--a2ui-contrast-high, 0) * 100%), ${standard})`;
    }
    if (high === medium) {
      return `color-mix(in srgb, ${medium} calc(max(var(--a2ui-contrast-high, 0), var(--a2ui-contrast-medium, 0)) * 100%), ${standard})`;
    }
    return `color-mix(in srgb, ${high} calc(var(--a2ui-contrast-high, 0) * 100%), color-mix(in srgb, ${medium} calc(var(--a2ui-contrast-medium, 0) * 100%), ${standard}))`;
  }
  return undefined;
}

/**
 * Resolves the paired foreground CSS color for a semantic container color token.
 */
export function resolvePairedForegroundCss(value: unknown): string | undefined {
  if (typeof value === 'string' && COLOR_TOKEN_SET.has(value)) {
    const paired = CONTAINER_TO_FOREGROUND[value as ColorToken];
    return paired ? `var(--a2ui-${paired})` : undefined;
  }
  return undefined;
}

/**
 * Resolves a Foundation `ShapeToken` into a CSS border-radius value.
 */
export function resolveShapeCss(value: unknown): string | undefined {
  if (typeof value === 'string' && SHAPE_TOKEN_SET.has(value)) {
    return `var(--a2ui-${value})`;
  }
  return undefined;
}

/**
 * Resolves a Foundation `Spacing` token into a CSS length value.
 */
export function resolveSpacingCss(value: unknown, fallback?: SpacingToken): string {
  if (typeof value === 'string' && SPACING_TOKEN_SET.has(value)) {
    return `var(--a2ui-spacing-${value})`;
  }
  if (fallback) {
    return `var(--a2ui-spacing-${fallback})`;
  }
  return 'var(--a2ui-spacing-small)';
}

/**
 * Resolves a Foundation `ContainerPadding` token into a CSS padding value.
 */
export function resolvePaddingCss(
  value: unknown,
  fallback: ContainerPaddingToken = 'none',
): string {
  if (typeof value === 'string' && PADDING_TOKEN_SET.has(value)) {
    return `var(--a2ui-padding-${value})`;
  }
  return `var(--a2ui-padding-${fallback})`;
}

/**
 * Resolves a Foundation `TypographyToken` into its CSS utility class name.
 */
export function typographyClass(value: unknown): string {
  if (typeof value === 'string' && TYPOGRAPHY_TOKEN_SET.has(value)) {
    return `a2ui-f-${value}`;
  }
  return 'a2ui-f-sys-typescale-body';
}

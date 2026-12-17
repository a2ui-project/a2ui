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

import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import {
  type CustomColor,
  resolveColorCss,
  resolvePaddingCss,
  resolvePairedForegroundCss,
  resolveShapeCss,
  resolveSpacingCss,
  typographyClass,
} from './tokens.js';

describe('Foundation design token resolvers', () => {
  it('resolves valid semantic ColorTokens and rejects arbitrary strings or CSS injection', () => {
    assert.equal(resolveColorCss('sys-color-primary'), 'var(--a2ui-sys-color-primary)');
    assert.equal(resolveColorCss('sys-color-danger'), 'var(--a2ui-sys-color-danger)');
    assert.equal(resolveColorCss('red'), undefined);
    assert.equal(resolveColorCss('red; background: url(evil)'), undefined);
    assert.equal(resolveColorCss('toString'), undefined);
    assert.equal(resolveColorCss(null), undefined);
  });

  it('resolves CustomColor light/dark and medium/high contrast tiers with fallback chains', () => {
    const full: CustomColor = {
      lightMode: '#112233',
      darkMode: '#aabbcc',
      mediumContrastLightMode: '#001122',
      mediumContrastDarkMode: '#ccddee',
      highContrastLightMode: '#000000',
      highContrastDarkMode: '#ffffff',
    };

    assert.equal(resolveColorCss(full, {contrast: 'standard'}), 'light-dark(#112233, #aabbcc)');
    assert.equal(resolveColorCss(full, {contrast: 'medium'}), 'light-dark(#001122, #ccddee)');
    assert.equal(resolveColorCss(full, {contrast: 'high'}), 'light-dark(#000000, #ffffff)');

    // High contrast falls back through medium -> standard independently per mode.
    const partialHigh: CustomColor = {
      lightMode: '#112233',
      darkMode: '#aabbcc',
      mediumContrastDarkMode: '#ddeeff',
      highContrastLightMode: '#000000',
    };
    assert.equal(resolveColorCss(partialHigh, {contrast: 'high'}), 'light-dark(#000000, #ddeeff)');

    // Light-only CustomColor without darkMode stays a single hex color.
    assert.equal(
      resolveColorCss({lightMode: '#112233', highContrastLightMode: '#000000'}, {contrast: 'high'}),
      '#000000',
    );

    // Rejects invalid hex and 3/4-digit shorthand per `$defs.CustomColor` in catalog.json;
    // ignores invalid hex in optional contrast modes.
    assert.equal(resolveColorCss({lightMode: 'not-a-hex'}), undefined);
    assert.equal(resolveColorCss({lightMode: '#fff'}), undefined);
    assert.equal(resolveColorCss({lightMode: '#ffff'}), undefined);
    assert.equal(
      resolveColorCss(
        {lightMode: '#112233', darkMode: '#aabbcc', highContrastLightMode: 'expression(1)'},
        {contrast: 'high'},
      ),
      'light-dark(#112233, #aabbcc)',
    );
  });

  it('emits reactive CSS color-mix expressions when CustomColor defines contrast overrides', () => {
    // Plain CustomColor without contrast overrides emits direct color without color-mix().
    assert.equal(resolveColorCss({lightMode: '#112233'}), '#112233');
    assert.equal(
      resolveColorCss({lightMode: '#112233', darkMode: '#aabbcc'}),
      'light-dark(#112233, #aabbcc)',
    );

    // High-contrast-only override switches on --a2ui-contrast-high.
    assert.equal(
      resolveColorCss({
        lightMode: '#112233',
        darkMode: '#aabbcc',
        highContrastLightMode: '#000000',
        highContrastDarkMode: '#ffffff',
      }),
      'color-mix(in srgb, light-dark(#000000, #ffffff) calc(var(--a2ui-contrast-high, 0) * 100%), light-dark(#112233, #aabbcc))',
    );

    // Medium-contrast-only override activates in both medium and high contrast modes.
    assert.equal(
      resolveColorCss({
        lightMode: '#112233',
        darkMode: '#aabbcc',
        mediumContrastLightMode: '#223344',
      }),
      'color-mix(in srgb, light-dark(#223344, #aabbcc) calc(max(var(--a2ui-contrast-high, 0), var(--a2ui-contrast-medium, 0)) * 100%), light-dark(#112233, #aabbcc))',
    );

    // Full three-tier CustomColor nests medium inside high.
    assert.equal(
      resolveColorCss({
        lightMode: '#112233',
        darkMode: '#aabbcc',
        mediumContrastLightMode: '#001122',
        mediumContrastDarkMode: '#ccddee',
        highContrastLightMode: '#000000',
        highContrastDarkMode: '#ffffff',
      }),
      'color-mix(in srgb, light-dark(#000000, #ffffff) calc(var(--a2ui-contrast-high, 0) * 100%), color-mix(in srgb, light-dark(#001122, #ccddee) calc(var(--a2ui-contrast-medium, 0) * 100%), light-dark(#112233, #aabbcc)))',
    );
  });

  it('resolves paired foregrounds, shapes, spacing, padding, and typography classes', () => {
    assert.equal(
      resolvePairedForegroundCss('sys-color-primary'),
      'var(--a2ui-sys-color-primary-foreground)',
    );
    assert.equal(resolvePairedForegroundCss({lightMode: '#112233'}), undefined);

    assert.equal(resolveShapeCss('sys-shape-large'), 'var(--a2ui-sys-shape-large)');
    assert.equal(resolveShapeCss('invalid'), undefined);

    assert.equal(resolveSpacingCss('medium'), 'var(--a2ui-spacing-medium)');
    assert.equal(resolveSpacingCss('invalid', 'small'), 'var(--a2ui-spacing-small)');

    assert.equal(resolvePaddingCss('roomy'), 'var(--a2ui-padding-roomy)');
    assert.equal(resolvePaddingCss('invalid', 'compact'), 'var(--a2ui-padding-compact)');

    assert.equal(typographyClass('sys-typescale-headline'), 'a2ui-f-sys-typescale-headline');
    assert.equal(typographyClass('invalid'), 'a2ui-f-sys-typescale-body');
  });
});

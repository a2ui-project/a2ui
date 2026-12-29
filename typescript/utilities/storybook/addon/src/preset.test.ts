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

import {describe, expect, it} from 'vitest';

import {previewAnnotations} from './preset.js';
import {parameters as previewDocsParameters} from './preview-docs.js';

describe('preset previewAnnotations', () => {
  it('omits preview-docs when @storybook/addon-docs is not registered or only a third-party addon-docs name matches', () => {
    const entries = [
      '@storybook/addon-a11y/preview',
      '/path/to/preview.js',
      'my-custom-addon-docs/preview',
      {
        bare: 'third-party-addon-docs/preview',
        absolute: '/node_modules/third-party-addon-docs/preview.js',
      },
    ];
    expect(previewAnnotations(entries)).toEqual(entries);
  });

  it('appends preview-docs when @storybook/addon-docs is present as a POSIX, Windows, or object entry', () => {
    const stringEntries = ['/node_modules/@storybook/addon-docs/dist/preview.js'];
    const resultFromString = previewAnnotations(stringEntries);
    expect(resultFromString).toHaveLength(2);
    expect(String(resultFromString[1])).toMatch(/preview-docs\.js$/);

    const windowsEntries = ['C:\\repo\\node_modules\\@storybook\\addon-docs\\dist\\preview.js'];
    const resultFromWindows = previewAnnotations(windowsEntries);
    expect(resultFromWindows).toHaveLength(2);
    expect(String(resultFromWindows[1])).toMatch(/preview-docs\.js$/);

    const objectEntries = [
      {
        bare: '@storybook/addon-docs/preview',
        absolute: '/node_modules/@storybook/addon-docs/dist/preview.js',
      },
    ];
    const resultFromObject = previewAnnotations(objectEntries);
    expect(resultFromObject).toHaveLength(2);
    expect(String(resultFromObject[1])).toMatch(/preview-docs\.js$/);
  });

  it('appends preview-docs even when renderer entry-preview-docs.js is already in entry', () => {
    const entries = [
      '/node_modules/@storybook/web-components/dist/entry-preview-docs.js',
      {bare: '@storybook/addon-docs/preview', absolute: '/addon-docs/preview.js'},
    ];
    const result = previewAnnotations(entries);
    expect(result).toHaveLength(3);
    expect(String(result[2])).toMatch(/preview-docs\.js$/);
  });

  it('respects stableDocsRenderer: false and avoids duplicating preview-docs', () => {
    const entries = [{bare: '@storybook/addon-docs/preview', absolute: '/addon-docs/preview.js'}];
    expect(previewAnnotations(entries, {stableDocsRenderer: false})).toEqual(entries);

    const once = previewAnnotations(entries);
    expect(previewAnnotations(once)).toEqual(once);

    // Deduplicates bare string specifier and object entries with matching bare specifier.
    const withBareString = [...entries, '@a2ui/storybook-addon/preview-docs'];
    expect(previewAnnotations(withBareString)).toEqual(withBareString);

    const withBareObject = [
      ...entries,
      {bare: '@a2ui/storybook-addon/preview-docs', absolute: '/other/path.js'},
    ];
    expect(previewAnnotations(withBareObject)).toEqual(withBareObject);
  });
});

describe('preview-docs parameters', () => {
  it('exposes parameters.docs.renderer() returning a wrapped DocsRenderer instance', async () => {
    const renderer = await previewDocsParameters.docs.renderer();
    expect(typeof renderer.render).toBe('function');
    expect(typeof renderer.unmount).toBe('function');
  });
});

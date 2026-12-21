/*
 * Copyright 2024 Google LLC
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     https://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import preset from '../../../eslint.preset.mjs';

export default [
  ...preset,
  {
    ignores: [
      'demo/**',
      'src/v1/generated_apis.ts',
      'src/styles/foundation_css.ts',
      'src/icons/generated_icons.ts',
    ],
  },
  {
    files: ['**/*.ts'],
    languageOptions: {
      parserOptions: {
        // The library project leaves tests out; the test project covers the whole tree.
        project: ['./tsconfig.json', './tsconfig.test.json'],
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
  {
    files: ['src/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: '@a2ui/web_core/universal',
              message:
                '@a2ui/catalog-foundation is zero-Lit. Import from @a2ui/web_core/universal/host instead.',
            },
            {
              name: '@a2ui/web_core/v0_9/universal',
              message:
                '@a2ui/catalog-foundation is zero-Lit. Import from @a2ui/web_core/universal/host instead.',
            },
            {
              name: '@a2ui/web_core/v1_0',
              message:
                '@a2ui/catalog-foundation is zero-Lit. Import from Lit-free @a2ui/web_core subpaths instead.',
            },
            {
              name: '@a2ui/web_core/catalogs/basic/v1',
              message:
                '@a2ui/catalog-foundation is zero-Lit. Import from Lit-free @a2ui/web_core subpaths instead.',
            },
          ],
          patterns: [
            {
              group: ['@a2ui/catalog-foundation', '@a2ui/catalog-foundation/*'],
              message:
                'Use relative imports within @a2ui/catalog-foundation instead of self-importing the package.',
            },
            {
              group: ['esbuild', 'esbuild/*'],
              message:
                '@a2ui/catalog-foundation uses esbuild at build time only; do not import it at runtime.',
            },
            {
              group: ['lit', 'lit/*'],
              message: '@a2ui/catalog-foundation is zero-Lit.',
            },
            {
              group: ['lucide', 'lucide/*'],
              message:
                '@a2ui/catalog-foundation generates icons from lucide at build time; import from ./generated_icons.js instead of lucide at runtime.',
            },
            {
              group: ['zod', 'zod/*'],
              message:
                '@a2ui/catalog-foundation derives schemas via Catalog.fromJson instead of depending directly on zod.',
            },
          ],
        },
      ],
    },
  },
];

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
    files: ['src/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['@a2ui/web_core', '@a2ui/web_core/*'],
              message:
                'Use relative imports within @a2ui/web_core instead of self-importing the package.',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['src/**/*.ts'],
    ignores: [
      'src/universal/a2ui-controller.ts',
      'src/universal/a2ui-lit-element.ts',
      'src/universal/render-a2ui-node.ts',
      'src/universal/basic_catalog/**',
      '**/*.test.ts',
    ],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['@a2ui/web_core', '@a2ui/web_core/*'],
              message:
                'Use relative imports within @a2ui/web_core instead of self-importing the package.',
            },
            {
              regex: '^(lit|lit-html|lit-element|@lit)(/.*)?$',
              message:
                'Keep Lit imports isolated to Lit-backed universal modules so generic @a2ui/web_core and universal/host entry points stay Lit-free.',
            },
          ],
        },
      ],
    },
  },
];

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

import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import reactPlugin from 'eslint-plugin-react';
import reactHooksPlugin from 'eslint-plugin-react-hooks';
import prettierConfig from 'eslint-config-prettier';
import gts from 'gts';
import {
  BOUNDARY_ALLOWLIST,
  BOUNDARY_FORBIDDEN_PATHS,
  BOUNDARY_FORBIDDEN_PATTERNS,
  BOUNDARY_LIT_FORBIDDEN_PATTERNS,
  BOUNDARY_RESTRICTED,
} from './eslint.boundary.mjs';

export default tseslint.config(
  // Google TypeScript style guide plugin.
  // See: https://github.com/google/gts
  // And: https://google.github.io/styleguide/tsguide.html
  ...gts,

  // React configuration
  {
    files: ['**/*.{ts,tsx}'],
    plugins: {
      react: reactPlugin,
      'react-hooks': reactHooksPlugin,
    },
    languageOptions: {
      parserOptions: {
        ecmaFeatures: {
          jsx: true,
        },
      },
    },
    settings: {
      react: {
        version: '19.0.0',
      },
    },
    rules: {
      // React Hooks rules (errors)
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'warn',

      // React rules
      'react/jsx-uses-react': 'off', // Not needed with new JSX transform
      'react/react-in-jsx-scope': 'off', // Not needed with new JSX transform
      'react/prop-types': 'off', // Using TypeScript for prop validation
      'react/display-name': 'warn',

      // TypeScript rules
      '@typescript-eslint/no-unused-vars': [
        'error',
        {
          argsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
        },
      ],
      '@typescript-eslint/no-explicit-any': 'warn',
      '@typescript-eslint/consistent-type-imports': [
        'warn',
        {
          prefer: 'type-imports',
          fixStyle: 'inline-type-imports',
        },
      ],

      // General rules
      'no-console': ['warn', {allow: ['warn', 'error']}],
      'prefer-arrow-callback': 'off',
    },
  },

  // Prevent self-package imports and enforce the adapter view boundary inside src/
  {
    files: ['src/**/*.{ts,tsx}'],
    ignores: ['src/v0_8/**', ...BOUNDARY_ALLOWLIST],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            ...BOUNDARY_RESTRICTED.from.map(name => ({
              name,
              importNames: BOUNDARY_RESTRICTED.names,
              message:
                'Adapter views must read ComponentNode.props instead of importing ComponentContext, GenericBinder, or DataContext.',
            })),
            ...BOUNDARY_FORBIDDEN_PATHS,
          ],
          patterns: [
            {
              group: ['@a2ui/react', '@a2ui/react/*'],
              message:
                'Use relative imports within @a2ui/react instead of self-importing the package.',
            },
            ...BOUNDARY_FORBIDDEN_PATTERNS,
          ],
        },
      ],
    },
  },
  {
    files: [...BOUNDARY_ALLOWLIST],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [...BOUNDARY_FORBIDDEN_PATHS],
          patterns: [
            {
              group: ['@a2ui/react', '@a2ui/react/*'],
              message:
                'Use relative imports within @a2ui/react instead of self-importing the package.',
            },
            ...BOUNDARY_FORBIDDEN_PATTERNS,
          ],
        },
      ],
    },
  },
  {
    files: ['src/v0_8/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [...BOUNDARY_FORBIDDEN_PATHS],
          patterns: [
            {
              group: ['@a2ui/react', '@a2ui/react/*'],
              message:
                'Use relative imports within @a2ui/react instead of self-importing the package.',
            },
            ...BOUNDARY_LIT_FORBIDDEN_PATTERNS,
          ],
        },
      ],
    },
  },

  // Disallow wildcard barrel exports outside deprecated v0_8
  {
    files: ['**/*.{ts,tsx,mts,cts}'],
    ignores: ['**/v0_8/**', '**/0.8/**'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: 'ExportAllDeclaration[exported=null]',
          message:
            'Avoid wildcard barrel exports (`export *`). Use explicit named exports (`export { ... }`) or namespace exports (`export * as ...`).',
        },
      ],
    },
  },

  // Test files - relaxed rules
  {
    files: ['tests/**/*.{ts,tsx}', '**/*.test.{ts,tsx}'],
    rules: {
      '@typescript-eslint/no-explicit-any': 'off',
      'no-console': 'off',
    },
  },

  // Prettier config (must be last to override conflicting rules)
  prettierConfig,

  // Ignored paths
  {
    ignores: ['dist/**', 'node_modules/**', '**/*.d.ts'],
  },
);

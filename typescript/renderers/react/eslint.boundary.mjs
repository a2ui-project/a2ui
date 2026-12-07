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

export const BOUNDARY_RESTRICTED = {
  names: ['ComponentContext', 'GenericBinder', 'DataContext'],
  from: [
    '@a2ui/web_core',
    '@a2ui/web_core/v0_9',
    '@a2ui/web_core/v1_0',
    '@a2ui/web_core/resolution',
    '@a2ui/web_core/rendering',
  ],
};

export const BOUNDARY_FORBIDDEN_PATHS = [
  {
    name: '@a2ui/web_core/universal',
    message:
      'Import from @a2ui/web_core/universal/host instead of @a2ui/web_core/universal in @a2ui/react runtime code so Lit is not loaded by the React entry points.',
  },
];

export const BOUNDARY_FORBIDDEN_PATTERNS = [
  {
    group: ['@a2ui/web_core/v0_9', '@a2ui/web_core/v0_9/*'],
    message:
      'Import from @a2ui/web_core or @a2ui/web_core/universal/host instead of @a2ui/web_core/v0_9 in @a2ui/react runtime code.',
  },
  {
    regex: '^(lit|lit-html|lit-element|@lit)(/.*)?$',
    message:
      'Do not import Lit in @a2ui/react runtime code; use @a2ui/web_core or @a2ui/web_core/universal/host.',
  },
  {
    group: ['@a2ui/web_core/catalogs/*', '@a2ui/web_core/v1_0', '@a2ui/web_core/v1_0/*'],
    message:
      'Do not import Lit-backed @a2ui/web_core entry points in @a2ui/react runtime code; use @a2ui/web_core or @a2ui/web_core/universal/host.',
  },
];

export const BOUNDARY_ALLOWLIST = [
  'src/adapter.tsx',
  'src/catalog/react_host_element.ts',
  'src/node-view.tsx',
  'src/react_component_implementation.ts',
];

/**
 * Ratchet: `BOUNDARY_ALLOWLIST.length` may not exceed this number
 * (`scripts/adapter_boundary_allowlist.test.mjs`). Raise it in the same
 * change that adds an entry, and say why in the pull request.
 */
export const BOUNDARY_ALLOWLIST_BASELINE = 4;

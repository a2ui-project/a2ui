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

import tailwindcss from '@tailwindcss/postcss';
import {defineConfig} from 'vitest/config';

export default defineConfig({
  css: {
    postcss: {
      plugins: [tailwindcss()],
    },
  },
  resolve: {
    dedupe: ['lit'],
  },
  build: {
    target: 'esnext',
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            {
              name: 'a2ui-web-core',
              test: /[\\/](?:typescript[\\/]core[\\/]web_core|node_modules[\\/](?:zod|zod-to-json-schema|@preact[\\/]signals-core))[\\/]/,
              priority: 20,
            },
            {
              name: 'a2ui-foundation',
              test: /[\\/]typescript[\\/]catalogs[\\/]foundation[\\/]dist[\\/](?!styles[\\/]foundation_css\.js)/,
              priority: 15,
            },
            {
              name: 'lit-vendor',
              test: /[\\/](?:typescript[\\/]renderers[\\/]lit|node_modules[\\/](?:lit|lit-html|lit-element|@lit|signal-polyfill|signal-utils))[\\/]/,
              priority: 10,
            },
          ],
        },
      },
    },
  },
  server: {
    host: '127.0.0.1',
    port: 5176,
    strictPort: true,
  },
  test: {
    environment: 'jsdom',
  },
});

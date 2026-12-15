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

import react from '@vitejs/plugin-react';
import {defineConfig} from 'vitest/config';

export default defineConfig({
  plugins: [react()],
  // Exposes GEMINI_API_KEY from the environment as import.meta.env.GEMINI_API_KEY,
  // next to the VITE_ variables Vite exposes on its own.
  envPrefix: ['VITE_', 'GEMINI_API_KEY'],
  server: {
    port: 5173,
    strictPort: true,
    fs: {
      // The system prompt is read from the prototype's documents, which are
      // outside this package.
      allow: ['../../../prototype', '.'],
    },
  },
  test: {
    environment: 'jsdom',
    include: ['tests/**/*.test.{ts,tsx}'],
    setupFiles: ['./tests/setup.ts'],
  },
});

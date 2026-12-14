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

/**
 * Takes the key from `env`, the app's `import.meta.env`: `GEMINI_API_KEY`,
 * which Vite exposes from the environment when the app's config lists it in
 * `envPrefix`, or else `VITE_GEMINI_API_KEY`, which Vite exposes on its own.
 *
 * Returns an empty string when neither has it.
 */
export function loadGeminiApiKey(env: Readonly<Record<string, unknown>>): string {
  for (const name of ['GEMINI_API_KEY', 'VITE_GEMINI_API_KEY']) {
    const value = env[name];
    if (typeof value === 'string' && value.length > 0) return value;
  }
  return '';
}

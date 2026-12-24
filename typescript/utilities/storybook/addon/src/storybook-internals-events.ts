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
 * Internal compatibility shim isolating Storybook 11 event constants that are
 * currently only published under `storybook/internal/*` (even for first-party
 * Storybook addons). Kept private to this package so future Storybook upgrades
 * only need a single update site.
 *
 * Uses separate `import` and `export` statements (never `export ... from`)
 * because `@storybook/builder-vite`'s globals rewriter transforms `import`
 * declarations into `const { ... } = __STORYBOOK_MODULE_...__;` and rejects
 * direct re-exports.
 */
import {STORY_RENDERED, UPDATE_STORY_ARGS} from 'storybook/internal/core-events';
import {SNIPPET_RENDERED} from 'storybook/internal/docs-tools';

export {SNIPPET_RENDERED, STORY_RENDERED, UPDATE_STORY_ARGS};

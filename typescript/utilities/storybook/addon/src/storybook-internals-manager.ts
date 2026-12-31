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
 * Internal compatibility shim isolating Storybook 11 manager UI primitives that
 * are currently only published under `storybook/internal/components`. Kept
 * separate from preview/node modules and unexported from `package.json`.
 *
 * Uses separate `import` and `export` statements (never `export ... from`)
 * so Storybook's bundler globals rewriter transforms `import` cleanly.
 */
import {AddonPanel, Badge, Button, PopoverProvider} from 'storybook/internal/components';

export {AddonPanel, Badge, Button, PopoverProvider};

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

import type {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';

import type {CatalogSchemaFile} from '../../contract/index.js';
import type {A2uiApp} from './create_a2ui_app.js';

/** Package-internal handles associated with an {@link A2uiApp} instance. */
export interface A2uiAppInternals {
  readonly server: McpServer;
  readonly catalogSchema: CatalogSchemaFile;
}

const appInternals = new WeakMap<A2uiApp, A2uiAppInternals>();

/** Associates internal server and catalog metadata with `app`. */
export function registerAppInternals(app: A2uiApp, internals: A2uiAppInternals): void {
  appInternals.set(app, internals);
}

/**
 * Returns the internal server and catalog metadata for `app`.
 *
 * @throws {Error} If `app` was not created by {@link createA2uiApp}.
 */
export function getAppInternals(app: A2uiApp): A2uiAppInternals {
  const internals = appInternals.get(app);
  if (!internals) {
    throw new Error(
      'Expected an A2uiApp instance created by createA2uiApp() from @a2ui/embed/mcp/server.',
    );
  }
  return internals;
}

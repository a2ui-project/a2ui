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

import {MessageProcessor, type ProcessableMessage} from '@a2ui/web_core/processing';
import {DataContext} from '@a2ui/web_core/resolution';

import {FOUNDATION_V1_CATALOG_ID} from '../../index.js';
import {
  ColumnComponentApi,
  FOUNDATION_V1_SCHEMA_CATALOG,
  TextFieldComponentApi,
} from '../../v1/generated_apis.js';
import {
  createFoundationCatalogFunctions,
  FOUNDATION_FUNCTIONS,
  type FoundationCatalogFunctionOptions,
} from '../index.js';

const defaultTestFunctionCatalog = FOUNDATION_V1_SCHEMA_CATALOG.withEntries(
  [ColumnComponentApi, TextFieldComponentApi],
  [...FOUNDATION_FUNCTIONS],
);

/**
 * Creates a lightweight `MessageProcessor` + `DataContext` harness wired with
 * all Foundation Catalog (v1) functions for unit-testing function modules.
 */
export function createFunctionTestContext(
  data: Record<string, unknown> = {},
  components: unknown[] = [],
  options?: FoundationCatalogFunctionOptions,
) {
  const catalog = options
    ? FOUNDATION_V1_SCHEMA_CATALOG.withEntries(
        [ColumnComponentApi, TextFieldComponentApi],
        createFoundationCatalogFunctions(options),
      )
    : defaultTestFunctionCatalog;
  const processor = new MessageProcessor([catalog]);
  const messages: ProcessableMessage[] = [
    {
      version: '1.0',
      createSurface: {surfaceId: 'fn-test', catalogId: FOUNDATION_V1_CATALOG_ID},
    },
    {
      version: '1.0',
      updateDataModel: {surfaceId: 'fn-test', path: '/', value: data},
    },
  ];
  if (components.length > 0) {
    messages.push({
      version: '1.0',
      updateComponents: {surfaceId: 'fn-test', components: components as never},
    });
  }
  processor.processMessages(messages);
  const surface = processor.model.getSurface('fn-test')!;
  const errors: unknown[] = [];
  surface.onError.subscribe(err => {
    errors.push(err);
  });
  return {
    processor,
    surface,
    errors,
    ctx: new DataContext(surface, '/'),
    invoke: (name: string, args: Record<string, unknown>, userActivated = false) => {
      const before = errors.length;
      const result = new DataContext(surface, '/').resolveDynamicValue(
        {'@call': name, args},
        0,
        userActivated,
      );
      if (errors.length > before) {
        const details = errors
          .slice(before)
          .map(err => JSON.stringify(err))
          .join('; ');
        throw new Error(`Unexpected surface.onError during invoke('${name}'): ${details}`);
      }
      return result;
    },
    invokeExpectingError: (name: string, args: Record<string, unknown>, userActivated = false) => {
      const before = errors.length;
      const result = new DataContext(surface, '/').resolveDynamicValue(
        {'@call': name, args},
        0,
        userActivated,
      );
      const emitted = errors.slice(before);
      if (emitted.length === 0) {
        throw new Error(
          `Expected surface.onError during invokeExpectingError('${name}'), got none`,
        );
      }
      return {result, errors: emitted};
    },
  };
}

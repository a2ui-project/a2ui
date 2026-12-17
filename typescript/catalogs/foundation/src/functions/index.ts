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

import type {FunctionApi, FunctionImplementation} from '@a2ui/web_core/catalog';

/** Registered Foundation Catalog (v1) function API declarations. */
export const FOUNDATION_FUNCTION_APIS: FunctionApi[] = [];

/** Configuration options for {@link createFoundationCatalogFunctions}. */
export interface FoundationCatalogFunctionOptions {
  /**
   * Optional BCP 47 locale tag used by `Intl`-backed formatting and
   * pluralization functions (`formatNumber`, `formatCurrency`, `formatDate`,
   * `pluralize`). Defaults to `'en-US'`.
   */
  locale?: string;
}

/**
 * Creates Foundation Catalog (v1) function implementations configured with optional locale settings.
 */
export function createFoundationCatalogFunctions(
  _options?: FoundationCatalogFunctionOptions,
): FunctionImplementation[] {
  return [];
}

/** Default Foundation Catalog (v1) function implementations. */
export const FOUNDATION_FUNCTIONS: FunctionImplementation[] = createFoundationCatalogFunctions();

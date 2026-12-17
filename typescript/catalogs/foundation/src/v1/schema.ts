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
 * Component entry helper and catalog schema exports for Foundation Catalog v1.
 */

import {type ComponentApi, copyLoadedDefinition} from '@a2ui/web_core/catalog';
import type {
  A2uiWebComponentElement,
  WebComponentImplementation,
} from '@a2ui/web_core/universal/host';

export {
  FOUNDATION_V1_CATALOG_ID,
  FOUNDATION_V1_SCHEMA_CATALOG,
  type FoundationComponentName,
  type FoundationFunctionName,
} from './generated_apis.js';

/**
 * Strongly typed Foundation component catalog entry binding a {@link ComponentApi}
 * to its custom element tag name and constructor.
 */
export interface FoundationComponentEntry<
  Api extends ComponentApi = ComponentApi,
> extends WebComponentImplementation {
  readonly name: Api['name'];
  readonly schema: Api['schema'];
  readonly tagName: string;
  readonly element: {new (): A2uiWebComponentElement};
}

/**
 * Options passed to {@link defineFoundationComponent}.
 */
export interface DefineFoundationComponentOptions<Api extends ComponentApi = ComponentApi> {
  readonly api: Api;
  readonly tagName: string;
  readonly element: {new (): A2uiWebComponentElement};
}

/**
 * Creates a {@link FoundationComponentEntry} combining a Foundation {@link ComponentApi}
 * with its native Web Component tag name and element class while preserving
 * lazy `schema` getters, Closure Compiler property renaming, and any authored
 * `Catalog.fromJson` definition.
 */
export function defineFoundationComponent<Api extends ComponentApi>({
  api,
  tagName,
  element,
}: DefineFoundationComponentOptions<Api>): FoundationComponentEntry<Api> {
  const entry: FoundationComponentEntry<Api> = {
    name: api.name,
    get schema() {
      return api.schema;
    },
    get allowedParents() {
      return api.allowedParents;
    },
    get allowedChildren() {
      return api.allowedChildren;
    },
    get metadata() {
      return api.metadata;
    },
    tagName,
    element,
  };
  copyLoadedDefinition(api, entry);
  return entry;
}

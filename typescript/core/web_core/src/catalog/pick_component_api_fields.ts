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

import type {A2uiMetadata} from '../common/metadata.js';
import type {ComponentDefinition} from './model/catalog_model.js';
import {pickDefined} from './model/json_schema_codec.js';

/** Minimal structural shape of a `ComponentApi` entry (zero schema-library dependency). */
export interface ComponentApiFieldsShape {
  readonly name: string;
  readonly schema?: unknown;
  readonly definition?: ComponentDefinition;
  readonly allowedParents?: readonly string[];
  readonly allowedChildren?: readonly string[];
  readonly metadata?: A2uiMetadata;
}

type PickedApiKey =
  | 'name'
  | 'schema'
  | 'definition'
  | 'allowedParents'
  | 'allowedChildren'
  | 'metadata';

/** Copies canonical `ComponentApi` fields of `api`, stripping renderer implementation fields. */
export function pickComponentApiFields<T extends ComponentApiFieldsShape>(
  api: T,
): Pick<T, Extract<keyof T, PickedApiKey>> {
  const {name, schema, definition, allowedParents, allowedChildren, metadata} = api;
  return {
    name,
    ...pickDefined({schema, definition, allowedParents, allowedChildren, metadata}),
  } as Pick<T, Extract<keyof T, PickedApiKey>>;
}

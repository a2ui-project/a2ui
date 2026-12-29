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
 * Experimental utilities for `@a2ui/agent`.
 *
 * APIs exported from `@a2ui/agent/experimental` are subject to change or removal without
 * notice and emit a one-time runtime warning unless
 * `A2UI_SUPPRESS_EXPERIMENTAL_FEATURE_WARNINGS` is set.
 */

export {
  CatalogSchemaInspector,
  resolveDefaultCatalogId,
  type PropertyInfo,
  type PropertyKind,
  type PropertyValueType,
} from './utils/catalog-inspector.js';

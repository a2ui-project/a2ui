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
 * `@a2ui/catalog-foundation` — Standard native Web Component implementation of
 * the A2UI Foundation Catalog (`v1`, `1.0.0-alpha.12`) with Light DOM custom
 * elements and semantic CSS tokens.
 *
 * For versioned component/function APIs, element classes, and design token
 * constants, import from `@a2ui/catalog-foundation/v1`.
 */

export {setIconRenderer, type IconRenderer} from './icons/icons.js';
export {
  createFoundationV1Catalog,
  FOUNDATION_V1_CATALOG_ID,
  foundationV1Catalog,
  type FoundationCatalogOptions,
} from './v1/index.js';

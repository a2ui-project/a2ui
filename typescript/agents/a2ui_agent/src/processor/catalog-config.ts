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

import {type CatalogTransformer} from '../catalog-transformers/base.js';
import {type ProtocolVersion} from '../types.js';
import {CatalogConfig as BaseCatalogConfig} from './catalog-config-base.js';
import {FileSystemCatalogProvider} from './catalog-providers.js';

/**
 * Associates a catalog with the transformations to apply to it.
 */
export class CatalogConfig extends BaseCatalogConfig {
  /**
   * Loads a catalog from disk into a CatalogConfig.
   *
   * @param catalogPath Path to the catalog JSON file.
   * @param transformers Optional list of catalog transformers.
   * @param protocolVersion Protocol version to use when the document states none.
   * @param catalogId Catalog id to use when the document states none.
   * @returns A CatalogConfig instance.
   */
  static fromPath(
    catalogPath: string,
    transformers?: CatalogTransformer[],
    protocolVersion?: ProtocolVersion,
    catalogId?: string,
  ): CatalogConfig {
    const provider = new FileSystemCatalogProvider(catalogPath, protocolVersion, catalogId);
    const catalog = provider.load();
    return new CatalogConfig(catalog, transformers);
  }
}

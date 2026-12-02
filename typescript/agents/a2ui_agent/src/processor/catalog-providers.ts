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

import * as fs from 'fs';

import {A2uiCatalogError} from '../errors.js';
import {type CatalogApi} from '../internal/web-core.js';
import {type ProtocolVersion} from '../types.js';
import {
  catalogFromDocument,
  type CatalogProvider,
  InMemoryCatalogProvider,
} from './in-memory-catalog-provider.js';

export {catalogFromDocument, type CatalogProvider, InMemoryCatalogProvider};

/**
 * Loads a catalog from a JSON file on disk.
 */
export class FileSystemCatalogProvider implements CatalogProvider {
  /**
   * Initializes the filesystem catalog provider.
   *
   * @param path File path to load the catalog from.
   * @param protocolVersion Protocol version to use when the document states none, as v0.9
   *     documents do. Throws on load if the document states a different one.
   * @param catalogId Catalog id to use when the document states none, as v0.8 documents
   *     do. Throws on load if the document states a different one.
   */
  constructor(
    readonly path: string,
    readonly protocolVersion?: ProtocolVersion,
    readonly catalogId?: string,
  ) {}

  /**
   * Reads the catalog JSON file and returns a Catalog instance.
   *
   * @returns The catalog instance.
   * @throws {A2uiCatalogError} If the file cannot be read or parsed, if the id or version
   *     conflicts with the document, or if nothing states an id or a version.
   */
  load(): CatalogApi {
    let content: string;
    try {
      content = fs.readFileSync(this.path, 'utf8');
    } catch (e: unknown) {
      throw new A2uiCatalogError(
        `Failed to read catalog file at ${this.path}: ${(e as Error).message}`,
      );
    }

    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(content) as Record<string, unknown>;
    } catch (e: unknown) {
      throw new A2uiCatalogError(
        `Failed to parse JSON in catalog file at ${this.path}: ${(e as Error).message}`,
      );
    }

    return catalogFromDocument(parsed, this.path, this.protocolVersion, this.catalogId);
  }
}

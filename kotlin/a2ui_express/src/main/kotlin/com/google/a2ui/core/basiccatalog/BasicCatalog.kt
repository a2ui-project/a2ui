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

package com.google.a2ui.core.basiccatalog

import com.google.a2ui.core.catalog.Catalog
import com.google.a2ui.core.catalog.CatalogApi
import com.google.a2ui.core.common.ProtocolVersion
import com.google.a2ui.core.common.loadBundledJsonResource

/** Accessor for the bundled A2UI Basic Catalog (`catalogs/basic/v1/catalog.json`). */
object BasicCatalog {
  private val BASIC_V1_RESOURCES =
    listOf(
      "/com/google/a2ui/assets/1.0/catalogs/basic/catalog.json",
      "/third_party/a2ui/catalogs/basic/v1/catalog.json",
    )

  private val cachedV1: CatalogApi by lazy {
    Catalog.fromJson(
      loadBundledJsonResource(BASIC_V1_RESOURCES),
      expectedVersion = ProtocolVersion.V1_0,
    )
  }

  /** Returns the bundled v1.0 Basic Catalog. */
  fun v1(): CatalogApi = cachedV1
}

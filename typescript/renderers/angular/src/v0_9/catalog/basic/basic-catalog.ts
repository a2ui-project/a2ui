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

import {Inject, Injectable, InjectionToken, Optional} from '@angular/core';
import {
  AngularCatalog,
  type AngularComponentImplementation,
  ɵcreateBasicCatalogFactory,
} from '@a2ui/angular';
import type {WebComponentImplementation} from '@a2ui/web_core/universal';
import {
  BASIC_FUNCTIONS,
  createBasicCatalogFunctions,
  BasicCatalogThemeSchema,
  type BasicCatalogTheme,
  A2uiText,
  A2uiRow,
  A2uiColumn,
  A2uiButton,
  A2uiTextField,
  A2uiImage,
  A2uiIcon,
  A2uiVideo,
  A2uiAudioPlayer,
  A2uiList,
  A2uiCard,
  A2uiTabs,
  A2uiModal,
  A2uiDivider,
  A2uiCheckBox,
  A2uiChoicePicker,
  A2uiSlider,
  A2uiDateTimeInput,
} from '@a2ui/web_core/v0_9/basic_catalog';
import {FunctionImplementation} from '@a2ui/web_core/v0_9';
import {z} from 'zod';

const V09_BASIC_CATALOG = ɵcreateBasicCatalogFactory({
  defaultId: 'https://a2ui.org/specification/v0_9/catalogs/basic/catalog.json',
  protocolVersion: '0.9',
  components: {
    A2uiText,
    A2uiRow,
    A2uiColumn,
    A2uiButton,
    A2uiTextField,
    A2uiImage,
    A2uiIcon,
    A2uiVideo,
    A2uiAudioPlayer,
    A2uiList,
    A2uiCard,
    A2uiTabs,
    A2uiModal,
    A2uiDivider,
    A2uiCheckBox,
    A2uiChoicePicker,
    A2uiSlider,
    A2uiDateTimeInput,
  },
  createFunctions: createBasicCatalogFunctions,
  defaultThemeSchema: BasicCatalogThemeSchema,
});

const DEFAULT_COMPONENT_IMPLEMENTATIONS: Record<string, AngularComponentImplementation> =
  V09_BASIC_CATALOG.defaultComponents;

/**
 * Interface for specifying overrides and configuration for the basic catalog.
 */
export interface BasicCatalogOptions {
  /**
   * An optional override for the catalog's unique identifier.
   */
  id?: string;

  /**
   * An optional locale to configure catalog-level formatting.
   */
  locale?: string;

  /**
   * Optional overrides for individual components in the catalog.
   */
  components?: Partial<{
    [K in keyof typeof DEFAULT_COMPONENT_IMPLEMENTATIONS]:
      | AngularComponentImplementation
      | WebComponentImplementation;
  }>;

  /**
   * Optional additional components to include in the catalog beyond
   * the standard basic catalog components.
   *
   * @deprecated Use AngularCatalog constructor directly to combine BASIC_COMPONENTS with custom ones.
   */
  extraComponents?: Array<AngularComponentImplementation | WebComponentImplementation>;

  /**
   * An optional set of function implementations to use instead of the defaults.
   *
   * @deprecated Use AngularCatalog constructor directly to combine BASIC_FUNCTIONS with custom ones.
   */
  functions?: FunctionImplementation[];

  /**
   * Optional theme schema to override default basic catalog theme schema.
   */
  themeSchema?: z.ZodType<BasicCatalogTheme>;
}

/**
 * The set of UI components provided by the v0.9 basic catalog.
 */
export const BASIC_COMPONENTS: AngularComponentImplementation[] = Object.values(
  DEFAULT_COMPONENT_IMPLEMENTATIONS,
);

/**
 * The set of client-side functions provided by the basic catalog.
 */
export {BASIC_FUNCTIONS};

/**
 * A base class for basic catalogs, providing extensibility for non-DI use cases.
 */
export class BasicCatalogBase extends AngularCatalog {
  constructor(options: BasicCatalogOptions = {}) {
    super(...V09_BASIC_CATALOG.resolveCatalogArgs(options));
  }
}

export const BASIC_CATALOG_OPTIONS = new InjectionToken<BasicCatalogOptions>(
  'BASIC_CATALOG_OPTIONS',
);

/**
 * A basic catalog of components and functions for v0.9 verification.
 *
 * This catalog includes a wide range of UI components (Text, Button, Row, etc.)
 * and utility functions (formatString) defined in the A2UI v0.9
 * basic catalog specification.
 */
@Injectable({
  providedIn: 'root',
})
export class BasicCatalog extends BasicCatalogBase {
  constructor(@Optional() @Inject(BASIC_CATALOG_OPTIONS) options?: BasicCatalogOptions) {
    super(options ?? {});
  }
}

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
 * A2UI Foundation Catalog (v1, `1.0.0-alpha.12`) for protocol v1.0.
 *
 * Matches `catalogs/foundation/v1/catalog.json`.
 */

import type {Catalog} from '@a2ui/web_core/catalog';
import type {WebComponentImplementation} from '@a2ui/web_core/universal/host';

import {FOUNDATION_COMPONENTS} from '../components/index.js';
import {createFoundationCatalogFunctions, FOUNDATION_FUNCTIONS} from '../functions/index.js';
import {FOUNDATION_V1_CATALOG_ID, FOUNDATION_V1_SCHEMA_CATALOG} from './schema.js';

export {FOUNDATION_V1_CATALOG_ID};

/** Configuration options for {@link createFoundationV1Catalog}. */
export interface FoundationCatalogOptions {
  /**
   * Optional BCP 47 locale tag used by `Intl`-backed formatting and
   * pluralization functions (`formatNumber`, `formatCurrency`, `formatDate`,
   * `pluralize`). Defaults to `'en-US'`.
   */
  locale?: string;
}

/**
 * Creates a Foundation Catalog (v1) instance configured with optional catalog settings.
 */
export function createFoundationV1Catalog(
  options?: FoundationCatalogOptions,
): Catalog<WebComponentImplementation> {
  return FOUNDATION_V1_SCHEMA_CATALOG.withEntries(
    [...FOUNDATION_COMPONENTS],
    [...(options ? createFoundationCatalogFunctions(options) : FOUNDATION_FUNCTIONS)],
  );
}

/**
 * Default A2UI Foundation Catalog (v1) implemented as standard Web Components.
 */
export const foundationV1Catalog: Catalog<WebComponentImplementation> =
  /*#__PURE__*/ createFoundationV1Catalog();

export {FOUNDATION_COMPONENTS} from '../components/index.js';
export {
  AddFunctionApi,
  AddImplementation,
  AdjustValueFunctionApi,
  AdjustValueImplementation,
  AggregateFunctionApi,
  AggregateImplementation,
  AndFunctionApi,
  AndImplementation,
  AreComponentsValidFunctionApi,
  AreComponentsValidImplementation,
  ClampFunctionApi,
  ClampImplementation,
  CompareFunctionApi,
  CompareImplementation,
  createFormatCurrencyImplementation,
  createFormatDateImplementation,
  createFormatNumberImplementation,
  createFoundationCatalogFunctions,
  createPluralizeImplementation,
  DateEqualsFunctionApi,
  DateEqualsImplementation,
  DateIsBeforeFunctionApi,
  DateIsBeforeImplementation,
  DateIsBeforeOrEqualFunctionApi,
  DateIsBeforeOrEqualImplementation,
  DivideFunctionApi,
  DivideImplementation,
  EmailFunctionApi,
  EmailImplementation,
  EqualsFunctionApi,
  EqualsImplementation,
  FormatCurrencyFunctionApi,
  FormatDateFunctionApi,
  FormatNumberFunctionApi,
  FormatStringFunctionApi,
  FormatStringImplementation,
  FOUNDATION_FUNCTIONS,
  type FoundationCatalogFunctionOptions,
  LengthFunctionApi,
  LengthImplementation,
  MultiplyFunctionApi,
  MultiplyImplementation,
  NotFunctionApi,
  NotImplementation,
  NumericFunctionApi,
  NumericImplementation,
  OpenUrlFunctionApi,
  OpenUrlImplementation,
  OrFunctionApi,
  OrImplementation,
  PluralizeFunctionApi,
  RegexFunctionApi,
  RegexImplementation,
  RequiredFunctionApi,
  RequiredImplementation,
  RoundFunctionApi,
  RoundImplementation,
  SelectFunctionApi,
  SelectImplementation,
  SetValueFunctionApi,
  SetValueImplementation,
  SubtractFunctionApi,
  SubtractImplementation,
  ToggleValueFunctionApi,
  ToggleValueImplementation,
} from '../functions/index.js';
export {
  ICON_TOKENS,
  type CustomIcon,
  type IconSizePreset,
  type IconToken,
  type IconValue,
} from '../icons/icons.js';
export {
  COLOR_TOKENS,
  CONTAINER_PADDING_TOKENS,
  SHAPE_TOKENS,
  SPACING_TOKENS,
  TYPOGRAPHY_TOKENS,
  type ColorToken,
  type ColorValue,
  type ContainerPaddingToken,
  type CustomColor,
  type ShapeToken,
  type SpacingToken,
  type TypographyToken,
} from '../styles/tokens.js';

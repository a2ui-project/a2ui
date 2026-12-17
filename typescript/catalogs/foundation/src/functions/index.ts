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

import {
  AdjustValueFunctionApi,
  AdjustValueImplementation,
  OpenUrlFunctionApi,
  OpenUrlImplementation,
  SetValueFunctionApi,
  SetValueImplementation,
  ToggleValueFunctionApi,
  ToggleValueImplementation,
} from './actions.js';
import {
  AddFunctionApi,
  AddImplementation,
  AggregateFunctionApi,
  AggregateImplementation,
  ClampFunctionApi,
  ClampImplementation,
  DivideFunctionApi,
  DivideImplementation,
  MultiplyFunctionApi,
  MultiplyImplementation,
  RoundFunctionApi,
  RoundImplementation,
  SubtractFunctionApi,
  SubtractImplementation,
} from './arithmetic.js';
import {
  DateEqualsFunctionApi,
  DateEqualsImplementation,
  DateIsBeforeFunctionApi,
  DateIsBeforeImplementation,
  DateIsBeforeOrEqualFunctionApi,
  DateIsBeforeOrEqualImplementation,
} from './dates.js';
import {
  createFormatCurrencyImplementation,
  createFormatDateImplementation,
  createFormatNumberImplementation,
  createPluralizeImplementation,
  FormatCurrencyFunctionApi,
  FormatDateFunctionApi,
  FormatNumberFunctionApi,
  FormatStringFunctionApi,
  FormatStringImplementation,
  PluralizeFunctionApi,
} from './formatting.js';
import {
  AndFunctionApi,
  AndImplementation,
  CompareFunctionApi,
  CompareImplementation,
  EqualsFunctionApi,
  EqualsImplementation,
  NotFunctionApi,
  NotImplementation,
  OrFunctionApi,
  OrImplementation,
  SelectFunctionApi,
  SelectImplementation,
} from './logic.js';
import {
  AreComponentsValidFunctionApi,
  AreComponentsValidImplementation,
  EmailFunctionApi,
  EmailImplementation,
  LengthFunctionApi,
  LengthImplementation,
  NumericFunctionApi,
  NumericImplementation,
  RegexFunctionApi,
  RegexImplementation,
  RequiredFunctionApi,
  RequiredImplementation,
} from './validation.js';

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
  createFormatCurrencyImplementation,
  createFormatDateImplementation,
  createFormatNumberImplementation,
  createPluralizeImplementation,
};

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
 * All 31 Foundation Catalog (v1) function API schemas.
 */
export const FOUNDATION_FUNCTION_APIS: readonly FunctionApi[] = [
  AreComponentsValidFunctionApi,
  DateIsBeforeOrEqualFunctionApi,
  DateIsBeforeFunctionApi,
  DateEqualsFunctionApi,
  RequiredFunctionApi,
  RegexFunctionApi,
  LengthFunctionApi,
  NumericFunctionApi,
  EmailFunctionApi,
  FormatStringFunctionApi,
  FormatNumberFunctionApi,
  FormatCurrencyFunctionApi,
  FormatDateFunctionApi,
  PluralizeFunctionApi,
  OpenUrlFunctionApi,
  AndFunctionApi,
  OrFunctionApi,
  NotFunctionApi,
  SetValueFunctionApi,
  ToggleValueFunctionApi,
  AdjustValueFunctionApi,
  AddFunctionApi,
  SubtractFunctionApi,
  MultiplyFunctionApi,
  DivideFunctionApi,
  RoundFunctionApi,
  ClampFunctionApi,
  AggregateFunctionApi,
  EqualsFunctionApi,
  CompareFunctionApi,
  SelectFunctionApi,
];

/**
 * Creates all 31 Foundation Catalog (v1) function implementations.
 */
export function createFoundationCatalogFunctions(
  options?: FoundationCatalogFunctionOptions,
): FunctionImplementation[] {
  const locale = options?.locale;
  return [
    AreComponentsValidImplementation,
    DateIsBeforeOrEqualImplementation,
    DateIsBeforeImplementation,
    DateEqualsImplementation,
    RequiredImplementation,
    RegexImplementation,
    LengthImplementation,
    NumericImplementation,
    EmailImplementation,
    FormatStringImplementation,
    createFormatNumberImplementation(locale),
    createFormatCurrencyImplementation(locale),
    createFormatDateImplementation(locale),
    createPluralizeImplementation(locale),
    OpenUrlImplementation,
    AndImplementation,
    OrImplementation,
    NotImplementation,
    SetValueImplementation,
    ToggleValueImplementation,
    AdjustValueImplementation,
    AddImplementation,
    SubtractImplementation,
    MultiplyImplementation,
    DivideImplementation,
    RoundImplementation,
    ClampImplementation,
    AggregateImplementation,
    EqualsImplementation,
    CompareImplementation,
    SelectImplementation,
  ];
}

/**
 * Default Foundation Catalog (v1) function implementations (en-US locale).
 */
export const FOUNDATION_FUNCTIONS: FunctionImplementation[] = createFoundationCatalogFunctions();

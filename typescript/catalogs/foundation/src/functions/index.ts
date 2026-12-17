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

import type {FunctionImplementation} from '@a2ui/web_core/catalog';

import * as actions from './actions.js';
import * as arithmetic from './arithmetic.js';
import * as dates from './dates.js';
import * as formatting from './formatting.js';
import * as logic from './logic.js';
import * as validation from './validation.js';

export {
  AdjustValueFunctionApi,
  AdjustValueImplementation,
  OpenUrlFunctionApi,
  OpenUrlImplementation,
  SetValueFunctionApi,
  SetValueImplementation,
  ToggleValueFunctionApi,
  ToggleValueImplementation,
} from './actions.js';
export {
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
export {
  DateEqualsFunctionApi,
  DateEqualsImplementation,
  DateIsBeforeFunctionApi,
  DateIsBeforeImplementation,
  DateIsBeforeOrEqualFunctionApi,
  DateIsBeforeOrEqualImplementation,
} from './dates.js';
export {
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
export {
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
export {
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
 * Creates all 31 Foundation Catalog (v1) function implementations.
 */
export function createFoundationCatalogFunctions(
  options?: FoundationCatalogFunctionOptions,
): FunctionImplementation[] {
  const locale = options?.locale;
  return [
    validation.AreComponentsValidImplementation,
    dates.DateIsBeforeOrEqualImplementation,
    dates.DateIsBeforeImplementation,
    dates.DateEqualsImplementation,
    validation.RequiredImplementation,
    validation.RegexImplementation,
    validation.LengthImplementation,
    validation.NumericImplementation,
    validation.EmailImplementation,
    formatting.FormatStringImplementation,
    formatting.createFormatNumberImplementation(locale),
    formatting.createFormatCurrencyImplementation(locale),
    formatting.createFormatDateImplementation(locale),
    formatting.createPluralizeImplementation(locale),
    actions.OpenUrlImplementation,
    logic.AndImplementation,
    logic.OrImplementation,
    logic.NotImplementation,
    actions.SetValueImplementation,
    actions.ToggleValueImplementation,
    actions.AdjustValueImplementation,
    arithmetic.AddImplementation,
    arithmetic.SubtractImplementation,
    arithmetic.MultiplyImplementation,
    arithmetic.DivideImplementation,
    arithmetic.RoundImplementation,
    arithmetic.ClampImplementation,
    arithmetic.AggregateImplementation,
    logic.EqualsImplementation,
    logic.CompareImplementation,
    logic.SelectImplementation,
  ];
}

/**
 * Default Foundation Catalog (v1) function implementations (en-US locale).
 */
export const FOUNDATION_FUNCTIONS: FunctionImplementation[] = createFoundationCatalogFunctions();

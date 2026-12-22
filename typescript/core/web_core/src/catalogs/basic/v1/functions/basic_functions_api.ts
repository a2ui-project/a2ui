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

// AUTO-GENERATED FILE - DO NOT EDIT MANUALLY
// Generated from specification/ catalogs via scripts/generate-catalog-schemas.mjs
import {z} from 'zod';

import {spec} from '../../../../catalog/spec_annotations.js';
import {
  DataBindingSchema,
  DynamicBooleanSchema,
  DynamicNumberSchema,
  DynamicStringSchema,
  DynamicValueSchema,
  FunctionCallSchema,
} from '../../../../v1_0/schema/common-types.js';

/**
 * Checks that the value is not null, undefined, or empty.
 */
export const RequiredApi = {
  name: 'required' as const,
  returnType: 'validationResult' as const,
  description: 'Checks that the value is not null, undefined, or empty.',
  schema: spec(
    z
      .object({
        'value': z
          .any()
          .refine(v => v !== undefined, 'Required')
          .describe('The value to check.'),
      })
      .strict(),
    {closure: 'unevaluatedProperties'},
  ),
};

/**
 * Checks that the value matches a regular expression string.
 */
export const RegexApi = {
  name: 'regex' as const,
  returnType: 'validationResult' as const,
  description: 'Checks that the value matches a regular expression string.',
  schema: spec(
    z
      .object({
        'value': DynamicStringSchema.describe('REF:#/$defs/DynamicString'),
        'pattern': z
          .string()
          .describe(
            "The regular expression to search for in the value. Uses the A2UI regex dialect: a portable subset of ECMAScript pattern syntax in Unicode mode with no flags. Matching is case-sensitive, '.' excludes line terminators, and '^' and '$' match only at the ends of the value. Backreferences, lookbehind, named groups and '\\p{...}' are not allowed. Patterns longer than 256 code points or that could backtrack catastrophically are rejected.",
          ),
      })
      .strict(),
    {closure: 'unevaluatedProperties'},
  ),
};

/**
 * Checks string or array length constraints.
 */
export const LengthApi = {
  name: 'length' as const,
  returnType: 'validationResult' as const,
  description: 'Checks string or array length constraints.',
  schema: spec(
    z
      .object({
        'value': z
          .union([
            z.string(),
            z.array(z.any()),
            DataBindingSchema.describe('REF:#/$defs/DataBinding'),
            FunctionCallSchema.describe('REF:#/$defs/FunctionCall'),
          ])
          .describe('The string or array whose length to check.'),
        'min': z.number().int().min(0).describe('The minimum allowed length.').optional(),
        'max': z.number().int().min(0).describe('The maximum allowed length.').optional(),
      })
      .strict()
      .refine(args => args['min'] !== undefined || args['max'] !== undefined, {
        message: "At least one of 'min', 'max' must be provided.",
      }),
    {
      closure: 'unevaluatedProperties',
      keywords: {anyOf: [{required: ['min']}, {required: ['max']}]},
    },
  ),
};

/**
 * Checks numeric range constraints.
 */
export const NumericApi = {
  name: 'numeric' as const,
  returnType: 'validationResult' as const,
  description: 'Checks numeric range constraints.',
  schema: spec(
    z
      .object({
        'value': DynamicNumberSchema.describe('REF:#/$defs/DynamicNumber'),
        'min': z.number().describe('The minimum allowed value.').optional(),
        'max': z.number().describe('The maximum allowed value.').optional(),
      })
      .strict()
      .refine(args => args['min'] !== undefined || args['max'] !== undefined, {
        message: "At least one of 'min', 'max' must be provided.",
      }),
    {
      closure: 'unevaluatedProperties',
      keywords: {anyOf: [{required: ['min']}, {required: ['max']}]},
    },
  ),
};

/**
 * Checks that the value is a valid email address.
 */
export const EmailApi = {
  name: 'email' as const,
  returnType: 'validationResult' as const,
  description: 'Checks that the value is a valid email address.',
  schema: spec(
    z
      .object({
        'value': DynamicStringSchema.describe('REF:#/$defs/DynamicString'),
      })
      .strict(),
    {closure: 'unevaluatedProperties'},
  ),
};

/**
 * Performs string interpolation of data model values and other functions in the catalog functions list and returns the resulting string. The value string can contain interpolated expressions in the `${expression}` format. Supported expression types include: JSON Pointer paths to the data model (e.g., `${/absolute/path}` or `${relative/path}`), and renderer-side function calls (e.g., `${now()}`). Function arguments must be named (e.g., `${formatDate(value:${/currentDate}, format:'MM-dd')}`). To include a literal `${` sequence, escape it as `\${`.
 */
export const FormatStringApi = {
  name: 'formatString' as const,
  returnType: 'string' as const,
  description:
    "Performs string interpolation of data model values and other functions in the catalog functions list and returns the resulting string. The value string can contain interpolated expressions in the `${expression}` format. Supported expression types include: JSON Pointer paths to the data model (e.g., `${/absolute/path}` or `${relative/path}`), and renderer-side function calls (e.g., `${now()}`). Function arguments must be named (e.g., `${formatDate(value:${/currentDate}, format:'MM-dd')}`). To include a literal `${` sequence, escape it as `\\${`.",
  schema: spec(
    z
      .object({
        'value': DynamicStringSchema.describe('REF:#/$defs/DynamicString'),
      })
      .strict(),
    {closure: 'unevaluatedProperties'},
  ),
};

/**
 * Formats a number with the specified grouping and decimal precision.
 */
export const FormatNumberApi = {
  name: 'formatNumber' as const,
  returnType: 'string' as const,
  description: 'Formats a number with the specified grouping and decimal precision.',
  schema: spec(
    z
      .object({
        'value': DynamicNumberSchema.describe('REF:#/$defs/DynamicNumber|The number to format.'),
        'decimals': DynamicNumberSchema.describe(
          'REF:#/$defs/DynamicNumber|Optional. The number of decimal places to show, truncated to an integer and clamped to 0 through 100. When omitted, shows up to three fraction digits, or up to three significant digits for values with absolute magnitude below 0.001.',
        ).optional(),
        'grouping': DynamicBooleanSchema.describe(
          "REF:#/$defs/DynamicBoolean|Optional. If true, uses locale-specific grouping separators (e.g. '1,000'). If false, returns raw digits (e.g. '1000'). Defaults to true.",
        ).optional(),
      })
      .strict(),
    {closure: 'unevaluatedProperties'},
  ),
};

/**
 * Formats a number as a currency string.
 */
export const FormatCurrencyApi = {
  name: 'formatCurrency' as const,
  returnType: 'string' as const,
  description: 'Formats a number as a currency string.',
  schema: spec(
    z
      .object({
        'value': DynamicNumberSchema.describe('REF:#/$defs/DynamicNumber|The monetary amount.'),
        'currency': DynamicStringSchema.describe(
          "REF:#/$defs/DynamicString|The ISO 4217 currency code (e.g., 'USD', 'EUR').",
        ),
        'decimals': DynamicNumberSchema.describe(
          'REF:#/$defs/DynamicNumber|Optional. The number of decimal places to show, truncated to an integer and clamped to 0 through 100. Defaults to the ISO 4217 minor-unit digits for the currency (e.g., 2 for USD, 0 for JPY, 3 for BHD).',
        ).optional(),
        'grouping': DynamicBooleanSchema.describe(
          "REF:#/$defs/DynamicBoolean|Optional. If true, uses locale-specific grouping separators (e.g. '1,000'). If false, returns raw digits (e.g. '1000'). Defaults to true.",
        ).optional(),
      })
      .strict(),
    {required: ['currency', 'value'], closure: 'unevaluatedProperties'},
  ),
};

/**
 * Formats a timestamp into a string using a pattern.
 */
export const FormatDateApi = {
  name: 'formatDate' as const,
  returnType: 'string' as const,
  description: 'Formats a timestamp into a string using a pattern.',
  schema: spec(
    z
      .object({
        'value': DynamicValueSchema.describe('REF:#/$defs/DynamicValue|The date to format.'),
        'format': DynamicStringSchema.describe(
          "REF:#/$defs/DynamicString|A Unicode TR35 date pattern string.\n\nToken Reference:\n- Year: 'yy' (26), 'yyyy' (2026)\n- Month: 'M' (1), 'MM' (01), 'MMM' (Jan), 'MMMM' (January)\n- Day: 'd' (1), 'dd' (01), 'E' (Tue), 'EEEE' (Tuesday)\n- Hour (12h): 'h' (1-12), 'hh' (01-12) - requires 'a' for AM/PM\n- Hour (24h): 'H' (0-23), 'HH' (00-23) - Military Time\n- Minute: 'mm' (00-59)\n- Second: 'ss' (00-59)\n- Period: 'a' (AM/PM)\n\nExamples:\n- 'MMM dd, yyyy' -> 'Jan 16, 2026'\n- 'HH:mm' -> '14:30' (Military)\n- 'h:mm a' -> '2:30 PM'\n- 'EEEE, d MMMM' -> 'Friday, 16 January'",
        ),
      })
      .strict(),
    {required: ['format', 'value'], closure: 'unevaluatedProperties'},
  ),
};

/**
 * Returns a localized string based on the count. Explicit 'zero' (when value is 0), 'one' (when value is 1), and 'two' (when value is 2) arguments take precedence when provided; otherwise resolves the Common Locale Data Repository (CLDR) plural category (zero, one, two, few, many, other). Requires an 'other' fallback. For English, just use 'one' and 'other'.
 */
export const PluralizeApi = {
  name: 'pluralize' as const,
  returnType: 'string' as const,
  description:
    "Returns a localized string based on the count. Explicit 'zero' (when value is 0), 'one' (when value is 1), and 'two' (when value is 2) arguments take precedence when provided; otherwise resolves the Common Locale Data Repository (CLDR) plural category (zero, one, two, few, many, other). Requires an 'other' fallback. For English, just use 'one' and 'other'.",
  schema: spec(
    z
      .object({
        'value': DynamicNumberSchema.describe(
          'REF:#/$defs/DynamicNumber|The numeric value used to determine the plural category.',
        ),
        'zero': DynamicStringSchema.describe(
          "REF:#/$defs/DynamicString|String for the 'zero' category (e.g., 0 items).",
        ).optional(),
        'one': DynamicStringSchema.describe(
          "REF:#/$defs/DynamicString|String for the 'one' category (e.g., 1 item).",
        ).optional(),
        'two': DynamicStringSchema.describe(
          "REF:#/$defs/DynamicString|String for the 'two' category (used in Arabic, Welsh, etc.).",
        ).optional(),
        'few': DynamicStringSchema.describe(
          "REF:#/$defs/DynamicString|String for the 'few' category (e.g., small groups in Slavic languages).",
        ).optional(),
        'many': DynamicStringSchema.describe(
          "REF:#/$defs/DynamicString|String for the 'many' category (e.g., large groups in various languages).",
        ).optional(),
        'other': DynamicStringSchema.describe(
          'REF:#/$defs/DynamicString|The default/fallback string (used for general plural cases).',
        ),
      })
      .strict(),
    {closure: 'unevaluatedProperties'},
  ),
};

/**
 * Opens the specified URL in a browser or handler (requires user activation). This function has no return value.
 */
export const OpenUrlApi = {
  name: 'openUrl' as const,
  returnType: 'void' as const,
  requiresUserActivation: true as const,
  description:
    'Opens the specified URL in a browser or handler (requires user activation). This function has no return value.',
  schema: spec(
    z
      .object({
        'url': z
          .union([
            spec(
              z.string().refine(v => v.trim().length > 0 && !/\s/.test(v.trim()), 'Invalid URI'),
              {keywords: {format: 'uri'}},
            ),
            DataBindingSchema.describe('REF:#/$defs/DataBinding'),
            FunctionCallSchema.describe('REF:#/$defs/FunctionCall'),
          ])
          .describe('The URL to open.'),
      })
      .strict(),
    {closure: 'unevaluatedProperties'},
  ),
};

/**
 * Performs a logical AND operation on a list of boolean values.
 */
export const AndApi = {
  name: 'and' as const,
  returnType: 'boolean' as const,
  description: 'Performs a logical AND operation on a list of boolean values.',
  schema: spec(
    z
      .object({
        'values': z
          .array(DynamicBooleanSchema.describe('REF:#/$defs/DynamicBoolean'))
          .min(2)
          .describe('The list of boolean values to evaluate.'),
      })
      .strict(),
    {closure: 'unevaluatedProperties'},
  ),
};

/**
 * Performs a logical OR operation on a list of boolean values.
 */
export const OrApi = {
  name: 'or' as const,
  returnType: 'boolean' as const,
  description: 'Performs a logical OR operation on a list of boolean values.',
  schema: spec(
    z
      .object({
        'values': z
          .array(DynamicBooleanSchema.describe('REF:#/$defs/DynamicBoolean'))
          .min(2)
          .describe('The list of boolean values to evaluate.'),
      })
      .strict(),
    {closure: 'unevaluatedProperties'},
  ),
};

/**
 * Performs a logical NOT operation on a boolean value.
 */
export const NotApi = {
  name: 'not' as const,
  returnType: 'boolean' as const,
  description: 'Performs a logical NOT operation on a boolean value.',
  schema: spec(
    z
      .object({
        'value': DynamicBooleanSchema.describe(
          'REF:#/$defs/DynamicBoolean|The boolean value to negate.',
        ),
      })
      .strict(),
    {closure: 'unevaluatedProperties'},
  ),
};

export const BASIC_FUNCTION_APIS = [
  RequiredApi,
  RegexApi,
  LengthApi,
  NumericApi,
  EmailApi,
  FormatStringApi,
  FormatNumberApi,
  FormatCurrencyApi,
  FormatDateApi,
  PluralizeApi,
  OpenUrlApi,
  AndApi,
  OrApi,
  NotApi,
];

export const V10_SPEC_FUNCTION_APIS = BASIC_FUNCTION_APIS;

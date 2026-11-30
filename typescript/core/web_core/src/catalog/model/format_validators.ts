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

const RFC3339_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const RFC3339_TIME_RE = /^(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:[Zz]|([+-])(\d{2}):(\d{2}))$/;
const RFC3339_DATE_TIME_RE =
  /^(\d{4}-\d{2}-\d{2})[Tt](\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:[Zz]|[+-]\d{2}:\d{2}))$/;
const RFC3986_URI_RE = /^[A-Za-z][A-Za-z0-9+.-]*:\S*$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const SEMVER_RE =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)(?:\.(0|[1-9]\d*))?(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const DAYS_IN_MONTH = [0, 31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31] as const;

/** Returns true when `value` is a non-null, non-array object. */
export const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Returns a human-readable type label for validation diagnostics. */
export function describeValueType(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  return typeof value === 'number' && Number.isNaN(value) ? 'nan' : typeof value;
}

/** Strict RFC 3339 `full-date` check (`YYYY-MM-DD`, real calendar days including leap years). */
export function isValidRfc3339Date(value: string): boolean {
  const m = RFC3339_DATE_RE.exec(value);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (mo < 1 || mo > 12) return false;
  const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
  return d >= 1 && d <= (mo === 2 && leap ? 29 : DAYS_IN_MONTH[mo]);
}

/** Strict RFC 3339 `full-time` check (`HH:MM:SS(.frac)?(Z|±HH:MM)`). */
export function isValidRfc3339Time(value: string): boolean {
  const m = RFC3339_TIME_RE.exec(value);
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59 || Number(m[3]) > 60) return false;
  return m[4] === undefined || (Number(m[5]) <= 23 && Number(m[6]) <= 59);
}

/** Strict RFC 3339 `date-time` check without JS `Date.parse` calendar rollover. */
export function isValidRfc3339DateTime(value: string): boolean {
  const m = RFC3339_DATE_TIME_RE.exec(value);
  return Boolean(m && isValidRfc3339Date(m[1]) && isValidRfc3339Time(m[2]));
}

/** Strict RFC 3986 scheme-prefixed URI check with no whitespace. */
export const isValidUri = (value: string): boolean => RFC3986_URI_RE.test(value);
/** Lightweight email format check. */
export const isValidEmail = (value: string): boolean => EMAIL_RE.test(value);
/** Validates A2UI SemVer strings (`MAJOR.MINOR` or `MAJOR.MINOR.PATCH`). */
export const isValidSemVer = (value: string): boolean => SEMVER_RE.test(value);

/** Built-in string format validators shared across native and Zod validation spokes. */
export const STRING_FORMAT_VALIDATORS: Readonly<Record<string, (value: string) => boolean>> = {
  'uri': isValidUri,
  'url': isValidUri,
  'date': isValidRfc3339Date,
  'time': isValidRfc3339Time,
  'date-time': isValidRfc3339DateTime,
  'email': isValidEmail,
};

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

import type {NormalizedIssue} from '../common/zod_compat.js';

/**
 * Formats a single Zod issue (in the zod 4 shape produced by `issuesOf`) into a human-readable diagnostic message.
 *
 * Direct attribute extraction is used so that issue details (such as unrecognized
 * property keys or invalid enum options) are preserved even when running in
 * optimized/minified production builds where Zod's internal error map messages
 * may be obfuscated or stripped.
 *
 * @param err Zod validation issue to format.
 * @return Human-readable formatted error message.
 */
/**
 * The received type of an `invalid_type` issue. Zod 3 issues carry `received`; zod 4 issues
 * only carry it in the message (`Invalid input: expected X, received Y`).
 */
export function receivedTypeOfIssue(issue: {readonly message?: string}): string | undefined {
  const received = (issue as {received?: unknown}).received;
  if (typeof received === 'string') return received;
  return /received (\w+)$/.exec(issue.message ?? '')?.[1];
}

export function formatZodIssue(err: NormalizedIssue): string {
  const path = err.path.join('.') || 'root';

  switch (err.code) {
    case 'invalid_union': {
      const unionIssues = err.errors?.flatMap(branch => branch);
      if (unionIssues && unionIssues.length > 0) {
        return unionIssues.map(formatZodIssue).join('; ');
      }
      return `${path}: Invalid union`;
    }

    case 'unrecognized_keys': {
      const keysStr = err.keys.map(k => `'${k}'`).join(', ');
      return `${path}: Unrecognized key(s) in object: ${keysStr}`;
    }

    case 'invalid_value': {
      // A single accepted value is a literal: its own message is the clearest text.
      if (err.values.length === 1) return `${path}: ${err.message}`;
      const optionsStr = err.values.map(o => String(o)).join(' | ');
      const {received, input} = err as {received?: unknown; input?: unknown};
      const actual = received ?? input;
      return actual === undefined
        ? `${path}: Invalid enum value. Expected ${optionsStr}`
        : `${path}: Invalid enum value. Expected ${optionsStr}, received '${String(actual)}'`;
    }

    case 'invalid_type': {
      return `${path}: Expected ${err.expected}, received ${receivedTypeOfIssue(err) ?? 'unknown'}`;
    }

    case 'custom':
      return `${path}: ${err.message}`;

    default:
      return err.message ? `${path}: ${err.message}` : `${path}: Validation error (${err.code})`;
  }
}

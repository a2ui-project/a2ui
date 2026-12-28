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

// Writes the executed-case manifest that conformance/scripts/check_executed_cases.py
// reads. The conformance runner and the timing runners of web_core and the agent
// SDK share it.

import fs from 'node:fs';
import path from 'node:path';

/**
 * Returns a function that records the outcome of a conformance case.
 *
 * When `A2UI_CONFORMANCE_MANIFEST_DIR` is set, each call appends one JSON line
 * to `<harness>-<pid>.jsonl` in that directory. Otherwise the function does
 * nothing.
 *
 * @param {string} harness The harness name the manifest check is run for.
 * @return {(suite: string, name: string, status: 'passed' | 'failed' | 'skipped' | 'xfailed',
 *     reason?: string) => void} The recorder; `suite` is relative to `conformance/`.
 */
export function createManifestRecorder(harness) {
  const manifestDir = process.env.A2UI_CONFORMANCE_MANIFEST_DIR;
  if (!manifestDir) return () => {};
  fs.mkdirSync(manifestDir, {recursive: true});
  const manifestFile = path.join(manifestDir, `${harness}-${process.pid}.jsonl`);
  return (suite, name, status, reason) => {
    const entry = {
      harness,
      suite: suite.replaceAll('\\', '/'),
      case: name,
      status,
      ...(reason ? {reason} : {}),
    };
    fs.appendFileSync(manifestFile, `${JSON.stringify(entry)}\n`, 'utf8');
  };
}

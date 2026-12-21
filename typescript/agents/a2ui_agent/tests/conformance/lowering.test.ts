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

import {describe, expect, test} from 'vitest';

import {LoadedCase} from './loader.js';
import {targetsPreV1} from './lowering.js';

function makeCase(overrides: Partial<LoadedCase> = {}): LoadedCase {
  return {
    name: 'test_case',
    action: 'compile_express',
    sourceFile: 'agent/express/compiler.yaml',
    ...overrides,
  };
}

describe('targetsPreV1', () => {
  test.each([
    ['0.8', true],
    ['v0.9', true],
    ['0.9.1', true],
    ['1.0', false],
    ['2.0', false],
  ])('protocolVersion %s -> %s', (protocolVersion, expected) => {
    const testCase = makeCase({
      args: {catalog: {protocolVersion}},
    });
    expect(targetsPreV1(testCase)).toBe(expected);
  });

  test('reads top-level catalogs when args is absent', () => {
    const preV1 = makeCase({
      catalogs: [{catalog: {protocolVersion: 'v0.9'}}],
    });
    const v1 = makeCase({
      catalogs: [{catalog: {protocolVersion: '1.0'}}],
    });
    expect(targetsPreV1(preV1)).toBe(true);
    expect(targetsPreV1(v1)).toBe(false);
  });

  test('returns false when protocolVersion or catalog is missing', () => {
    expect(targetsPreV1(makeCase())).toBe(false);
    expect(targetsPreV1(makeCase({args: {catalog: {}}}))).toBe(false);
    expect(targetsPreV1(makeCase({args: {catalogs: []}}))).toBe(false);
  });

  test.each(['not-a-version', '', 'abc.def', 'v'])(
    'returns false for unparseable protocolVersion %j',
    protocolVersion => {
      const testCase = makeCase({
        args: {catalog: {protocolVersion}},
      });
      expect(targetsPreV1(testCase)).toBe(false);
    },
  );
});

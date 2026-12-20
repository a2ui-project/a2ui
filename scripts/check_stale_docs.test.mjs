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

// Tests for scripts/check_stale_docs.mjs. Run with `node --test scripts/`.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {describe, it} from 'node:test';

import {
  DEFAULT_DENYLIST_PATH,
  REPO_ROOT,
  findStaleReferences,
  isAllowlistedPath,
  loadDenylist,
  runCli,
  scanText,
  validateDenylist,
} from './check_stale_docs.mjs';

function withTempDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'a2ui-stale-docs-'));
  try {
    return fn(dir);
  } finally {
    fs.rmSync(dir, {recursive: true, force: true});
  }
}

function writeFixture(root, relativePath, content) {
  const fullPath = path.join(root, relativePath);
  fs.mkdirSync(path.dirname(fullPath), {recursive: true});
  fs.writeFileSync(fullPath, content, 'utf8');
}

describe('check_stale_docs', () => {
  it('loads and validates denylist files', () => {
    const entries = loadDenylist(DEFAULT_DENYLIST_PATH);
    const terms = entries.map(entry => entry.term);
    for (const requiredTerm of [
      'A2uiSchemaManager',
      'a2ui.basic_catalog',
      'parse_response_to_parts',
      'application/json+a2ui',
      'genui_a2a',
      'flutter_genui',
      'github.com/flutter/genui',
      'github.com/google/A2UI',
    ]) {
      assert.ok(terms.includes(requiredTerm), `Missing denylist term: ${requiredTerm}`);
    }

    assert.throws(() => validateDenylist({denylist: []}), /at least one entry/);
    assert.throws(() => validateDenylist({denylist: [{term: 'old'}]}), /non-empty "term"/);
    assert.throws(
      () =>
        validateDenylist({
          denylist: [
            {term: 'old', guidance: 'Use new.'},
            {term: 'old', guidance: 'Use newer.'},
          ],
        }),
      /duplicate term/,
    );
  });

  it('reports term locations and honors inline ignore markers', () => {
    const denylist = validateDenylist({
      denylist: [
        {term: 'A2uiSchemaManager', guidance: 'Use A2uiGenerator.'},
        {term: 'application/json+a2ui', guidance: 'Use application/a2ui+json.'},
        {term: 'parse_response_to_parts', guidance: 'Use to_a2a_parts.'},
        {term: 'flutter_genui', guidance: 'Use a2ui_flutter.'},
      ],
    });
    const text = [
      'keep this line',
      'use A2uiSchemaManager and A2uiSchemaManager here',
      '<!-- stale-docs-lint-ignore: intentional warning -->',
      'Do not use flutter_genui.',
      'Do not use flutter_genui again.',
      'application/json+a2ui <!-- stale-docs-lint-ignore: legacy example -->',
      '{/* stale-docs-lint-ignore */}',
      'parse_response_to_parts',
    ].join('\n');

    const findings = scanText(text, {fileName: 'docs/site/llms.txt', denylist});
    assert.deepEqual(
      findings.map(({line, column, term}) => ({line, column, term})),
      [
        {line: 2, column: 5, term: 'A2uiSchemaManager'},
        {line: 2, column: 27, term: 'A2uiSchemaManager'},
        {line: 5, column: 12, term: 'flutter_genui'},
      ],
    );
    assert.equal(findings[0].guidance, 'Use A2uiGenerator.');
  });

  it('recognizes legacy and migration path allowlist entries', () => {
    for (const allowlisted of [
      'specification/v0_8/docs/a2ui_protocol.md',
      'specification/v0_9/README.md',
      'specification/v0_9_1/docs/a2ui_protocol.md',
      'docs/site/src/content/docs/specification/v0.9.1-a2ui.md',
      'docs/site/src/content/docs/specification/v1.0-evolution-guide.md',
      'docs/migration/guide.md',
      'typescript/core/web_core/CHANGELOG.md',
    ]) {
      assert.equal(isAllowlistedPath(allowlisted), true, allowlisted);
    }
    for (const active of [
      'README.md',
      'docs/site/llms.txt',
      'docs/site/src/content/docs/guides/client-integration.mdx',
      'typescript/core/web_core/README.md',
    ]) {
      assert.equal(isAllowlistedPath(active), false, active);
    }
  });

  it('scans only active docs and package READMEs', () => {
    const term = 'A2uiSchemaManager';
    const denylist = validateDenylist({
      denylist: [{term, guidance: 'Use A2uiGenerator.'}],
    });

    withTempDir(root => {
      for (const scannedPath of [
        'README.md',
        'samples/README.md',
        'docs/site/llms.txt',
        'docs/site/src/content/docs/guides/guide.mdx',
        'python/a2ui_agent/README.md',
        'typescript/core/web_core/README.md',
        'dart/a2ui_core/README.md',
        'swift/core/README.md',
        'android/app/README.md',
      ]) {
        writeFixture(root, scannedPath, `${scannedPath} mentions ${term}.\n`);
      }
      writeFixture(
        root,
        'docs/site/src/content/docs/guides/ignored.mdx',
        `<!-- stale-docs-lint-ignore: warning -->\n${term}\n`,
      );
      for (const excludedPath of [
        'docs/contributing/release/release.md',
        'python/nested/package/README.md',
        'python/README.md',
        'docs/site/src/content/docs/specification/v0.9.1-a2ui.md',
        'docs/site/src/content/docs/specification/v1.0-evolution-guide.md',
        'docs/site/src/content/docs/guides/migration-guide.mdx',
        'docs/site/src/content/docs/guides/CHANGELOG.md',
      ]) {
        writeFixture(root, excludedPath, `${excludedPath} mentions ${term}.\n`);
      }

      const {filesScanned, findings} = findStaleReferences({repoRoot: root, denylist});
      assert.equal(filesScanned, 10);
      assert.equal(findings.length, 9);
      assert.deepEqual([...new Set(findings.map(finding => finding.file))].sort(), [
        'README.md',
        'android/app/README.md',
        'dart/a2ui_core/README.md',
        'docs/site/llms.txt',
        'docs/site/src/content/docs/guides/guide.mdx',
        'python/a2ui_agent/README.md',
        'samples/README.md',
        'swift/core/README.md',
        'typescript/core/web_core/README.md',
      ]);
    });
  });

  it('runCli prints findings, returns failure, and succeeds on the repository', () => {
    withTempDir(root => {
      const denylistPath = path.join(root, 'denylist.json');
      fs.writeFileSync(
        denylistPath,
        JSON.stringify({denylist: [{term: 'removedApi', guidance: 'Use newApi.'}]}),
      );
      writeFixture(root, 'README.md', 'line one\nremovedApi\n');
      const errors = [];
      const logs = [];
      const exitCode = runCli([], {
        repoRoot: root,
        denylistPath,
        log: message => logs.push(message),
        error: message => errors.push(message),
      });
      assert.equal(exitCode, 1);
      assert.match(errors[0], /README\.md:2:1: stale reference `removedApi`/);
      assert.equal(logs.length, 0);
    });

    const logs = [];
    const errors = [];
    const exitCode = runCli([], {
      repoRoot: REPO_ROOT,
      denylistPath: DEFAULT_DENYLIST_PATH,
      log: message => logs.push(message),
      error: message => errors.push(message),
    });
    assert.equal(exitCode, 0, errors.join('\n'));
    assert.match(logs[0], /no stale references found/);
  });
});

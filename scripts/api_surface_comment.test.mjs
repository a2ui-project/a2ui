/*
 * Copyright 2026 Google LLC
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

// Tests for scripts/api_surface_comment.mjs. Run with `node --test scripts/`.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {afterEach, beforeEach, describe, it} from 'node:test';

import postApiSurfaceAdvisoryComment, {
  MARKER,
  MAX_COMMENT_CHARS,
  MAX_ITEMS_PER_SECTION,
  MAX_PACKAGES,
  renderComment,
  resolveAndVerifyPullRequest,
  validateReport,
} from './api_surface_comment.mjs';

function makeWorkflowRun(overrides = {}) {
  return {
    id: 1001,
    workflow_id: 77,
    event: 'pull_request',
    conclusion: 'success',
    head_sha: 'abcdef1234567890',
    head_branch: 'feat/test',
    head_repository: {full_name: 'fork-user/a2ui'},
    pull_requests: [
      {
        number: 42,
        base: {repo: {full_name: 'a2ui-project/a2ui'}},
      },
    ],
    ...overrides,
  };
}

function makePull(overrides = {}) {
  return {
    number: 42,
    state: 'open',
    base: {repo: {full_name: 'a2ui-project/a2ui'}},
    head: {
      sha: 'abcdef1234567890',
      ref: 'feat/test',
      repo: {full_name: 'fork-user/a2ui'},
    },
    ...overrides,
  };
}

describe('api_surface_comment', () => {
  let tmpDir;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'a2ui-api-comment-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, {recursive: true, force: true});
  });

  it('fetches pull directly by number and rejects wrong head branch/repo', async () => {
    let calledWith = null;
    const github = {
      rest: {
        pulls: {
          get: async params => {
            calledWith = params;
            return {data: makePull()};
          },
        },
      },
    };
    const res = await resolveAndVerifyPullRequest(
      github,
      makeWorkflowRun(),
      'a2ui-project',
      'a2ui',
      42,
    );
    assert.equal(res.status, 'ok');
    assert.deepEqual(calledWith, {
      owner: 'a2ui-project',
      repo: 'a2ui',
      pull_number: 42,
    });

    await assert.rejects(
      () =>
        resolveAndVerifyPullRequest(
          github,
          makeWorkflowRun({head_branch: 'other-branch'}),
          'a2ui-project',
          'a2ui',
          42,
        ),
      /Head branch mismatch/,
    );
  });

  it('caps rendered comment length safely under 65,536 characters', () => {
    const packages = Array.from({length: MAX_PACKAGES}, (_, pIdx) => ({
      package: `pkg-${pIdx}`,
      status: 'ok',
      reason: null,
      removed: Array.from({length: MAX_ITEMS_PER_SECTION}, (__, iIdx) => ({
        symbol: `LongSymbolName_${pIdx}_${iIdx}_${'x'.repeat(110)}`,
        kind: 'function',
      })),
      changed: Array.from({length: MAX_ITEMS_PER_SECTION}, (__, iIdx) => ({
        symbol: `ChangedSymbolName_${pIdx}_${iIdx}_${'y'.repeat(110)}`,
        kind: 'method',
        breaking: true,
        before: 'a',
        after: 'b',
      })),
      added: Array.from({length: MAX_ITEMS_PER_SECTION}, (__, iIdx) => ({
        symbol: `AddedSymbolName_${pIdx}_${iIdx}_${'z'.repeat(110)}`,
        kind: 'property',
      })),
      removedTotal: MAX_ITEMS_PER_SECTION,
      changedTotal: MAX_ITEMS_PER_SECTION,
      addedTotal: MAX_ITEMS_PER_SECTION,
      publicFiles: [],
    }));

    const {hasFindings, body} = renderComment(packages, 'abcdef1234567');
    assert.equal(hasFindings, true);
    assert.ok(body.includes(MARKER));
    assert.ok(body.includes('Output truncated'));
    assert.ok(body.length <= MAX_COMMENT_CHARS);
    assert.ok(body.length <= 65536);
  });

  it('rejects symlinks in artifact directory and validates report payloads', async () => {
    fs.writeFileSync(path.join(tmpDir, 'pr-number'), '42\n');
    const target = path.join(tmpDir, 'real.json');
    fs.writeFileSync(target, '{}');
    fs.symlinkSync(target, path.join(tmpDir, 'api-surface.json'));

    const created = [];
    const github = {
      rest: {
        actions: {getWorkflow: async () => ({data: {id: 77}})},
        pulls: {get: async () => ({data: makePull()})},
        issues: {
          listComments: async () => [],
          createComment: async args => created.push(args),
        },
      },
      paginate: async fn => fn(),
    };
    const core = {info: () => {}};
    const context = {
      repo: {owner: 'a2ui-project', repo: 'a2ui'},
      payload: {workflow_run: makeWorkflowRun()},
    };

    await assert.rejects(
      () =>
        postApiSurfaceAdvisoryComment({
          github,
          context,
          core,
          reportDir: tmpDir,
        }),
      /must be a regular file/,
    );

    const validated = validateReport({
      schema_version: 1,
      packages: [
        {
          package: 'web_core',
          status: 'ok',
          removed: [],
          changed: [
            {
              symbol: 'Foo<bar>@baz',
              kind: 'class',
              breaking: true,
              before: 'a',
              after: 'b',
            },
          ],
          added: [],
        },
      ],
    });
    assert.equal(validated[0].changed[0].symbol, 'Foobarbaz');
    assert.equal(created.length, 0);
  });
});

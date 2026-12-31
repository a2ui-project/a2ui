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

import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {basename, dirname, join, relative, resolve, sep} from 'node:path';
import {describe, it} from 'node:test';
import {fileURLToPath} from 'node:url';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SELF_PATH = relative(REPO_ROOT, fileURLToPath(import.meta.url))
  .split(sep)
  .join('/');

const FORBIDDEN_SELECTOR = 'a2ui-v09-surface';
const REPLACEMENT_SELECTOR = 'a2ui-surface';
const FORBIDDEN_RE = new RegExp(FORBIDDEN_SELECTOR, 'i');
const BINARY_SNIFF_BYTES = 8000;
const MAX_GIT_LIST_BUFFER = 16 * 1024 * 1024;
const MAX_SNIPPET_LENGTH = 120;

// Release notes are generated from merged PR titles and descriptions, so they
// may reference the deprecated selector in historical entries.
const IGNORED_BASENAMES = new Set(['CHANGELOG.md']);

// Intentional references to the deprecated selector alias until it is removed.
const ALLOWLIST = new Set([
  'typescript/renderers/angular/README.md',
  'typescript/renderers/angular/src/core/surface.component.spec.ts',
  'typescript/renderers/angular/src/core/surface.component.ts',
]);

// Uses Git so `.git` and ignored directories (`node_modules`, `dist`, etc.) are
// excluded automatically while new untracked files and dotfiles like `.agents/`
// and `.github/` are still checked.
export function listRepositoryFiles(rootDir = REPO_ROOT) {
  try {
    const output = execFileSync(
      'git',
      ['ls-files', '-z', '--cached', '--others', '--exclude-standard'],
      {
        cwd: rootDir,
        encoding: 'utf8',
        maxBuffer: MAX_GIT_LIST_BUFFER,
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    return output.split('\0').filter(Boolean).sort();
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(
      `Failed to list repository files in ${rootDir} (requires git in a checkout): ${detail}`,
      {cause: err},
    );
  }
}

/**
 * Scans `relPaths` under `rootDir` for references to the deprecated Angular
 * surface selector, returning formatted `path:line: snippet` violations.
 *
 * @param {string} rootDir
 * @param {Iterable<string>} relPaths
 * @param {{
 *   allowlist?: Set<string>,
 *   ignoredBasenames?: Set<string>,
 *   skipPaths?: Set<string>,
 * }} [options]
 * @returns {string[]}
 */
export function findForbiddenReferences(
  rootDir,
  relPaths,
  {allowlist = ALLOWLIST, ignoredBasenames = IGNORED_BASENAMES, skipPaths = new Set()} = {},
) {
  const violations = [];

  for (const rawRelPath of relPaths) {
    const relPath = rawRelPath.split(sep).join('/');
    if (
      skipPaths.has(relPath) ||
      allowlist.has(relPath) ||
      ignoredBasenames.has(basename(relPath))
    ) {
      continue;
    }

    const fullPath = resolve(rootDir, relPath);
    const stat = lstatSync(fullPath, {throwIfNoEntry: false});
    if (!stat?.isFile()) {
      continue;
    }

    const buffer = readFileSync(fullPath);
    // Matches Git's heuristic for skipping binary files.
    if (buffer.subarray(0, BINARY_SNIFF_BYTES).includes(0)) {
      continue;
    }

    const content = buffer.toString('utf8');
    if (!FORBIDDEN_RE.test(content)) {
      continue;
    }

    const lines = content.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      if (FORBIDDEN_RE.test(lines[i])) {
        const trimmed = lines[i].trim();
        const snippet =
          trimmed.length > MAX_SNIPPET_LENGTH
            ? `${trimmed.slice(0, MAX_SNIPPET_LENGTH)}...`
            : trimmed;
        violations.push(`${relPath}:${i + 1}: ${snippet}`);
      }
    }
  }

  return violations;
}

describe('findForbiddenReferences', () => {
  it('flags deprecated selector references regardless of case and allows other selectors', () => {
    const dir = mkdtempSync(join(tmpdir(), 'a2ui-v09-surface-'));
    try {
      mkdirSync(join(dir, 'nested'), {recursive: true});
      writeFileSync(
        join(dir, 'nested/app.ts'),
        [
          "const ok = '<a2ui-surface />';",
          "const host = '<a2ui-v09-component-host />';",
          'const bad = \'<a2ui-v09-surface surfaceId="main" />\';',
          "const upper = '<A2UI-V09-SURFACE />';",
        ].join('\n'),
      );

      const violations = findForbiddenReferences(dir, ['nested/app.ts'], {allowlist: new Set()});
      assert.deepEqual(violations, [
        'nested/app.ts:3: const bad = \'<a2ui-v09-surface surfaceId="main" />\';',
        "nested/app.ts:4: const upper = '<A2UI-V09-SURFACE />';",
      ]);
    } finally {
      rmSync(dir, {recursive: true, force: true});
    }
  });

  it('skips allowlisted files, skipped paths, CHANGELOG.md, missing files, and binary files', () => {
    const dir = mkdtempSync(join(tmpdir(), 'a2ui-v09-surface-'));
    try {
      mkdirSync(join(dir, 'pkg'), {recursive: true});
      writeFileSync(join(dir, 'allowed.ts'), '<a2ui-v09-surface />');
      writeFileSync(join(dir, 'self.mjs'), '<a2ui-v09-surface />');
      writeFileSync(join(dir, 'pkg/CHANGELOG.md'), 'Replaced `<a2ui-v09-surface>`.');
      writeFileSync(
        join(dir, 'image.bin'),
        Buffer.from([0x00, ...Buffer.from(FORBIDDEN_SELECTOR)]),
      );

      const violations = findForbiddenReferences(
        dir,
        ['allowed.ts', 'self.mjs', 'pkg/CHANGELOG.md', 'deleted.ts', 'image.bin'],
        {allowlist: new Set(['allowed.ts']), skipPaths: new Set(['self.mjs'])},
      );
      assert.deepEqual(violations, []);
    } finally {
      rmSync(dir, {recursive: true, force: true});
    }
  });

  it('truncates matched line snippets exceeding 120 characters', () => {
    const dir = mkdtempSync(join(tmpdir(), 'a2ui-v09-surface-'));
    try {
      const longLine = `<a2ui-v09-surface data-pad="${'x'.repeat(150)}" />`;
      writeFileSync(join(dir, 'minified.js'), longLine);

      const violations = findForbiddenReferences(dir, ['minified.js'], {allowlist: new Set()});
      assert.deepEqual(violations, [`minified.js:1: ${longLine.slice(0, 120)}...`]);
    } finally {
      rmSync(dir, {recursive: true, force: true});
    }
  });
});

describe('repository a2ui-v09-surface selector ban', () => {
  it('keeps ALLOWLIST entries existing and still referencing the deprecated selector', () => {
    for (const relPath of ALLOWLIST) {
      const fullPath = resolve(REPO_ROOT, relPath);
      const stat = lstatSync(fullPath, {throwIfNoEntry: false});
      assert.ok(stat?.isFile(), `Allowlisted file does not exist: ${relPath}`);
      const content = readFileSync(fullPath, 'utf8');
      assert.ok(
        FORBIDDEN_RE.test(content),
        `Allowlisted file no longer mentions ${FORBIDDEN_SELECTOR}; remove it from ALLOWLIST: ${relPath}`,
      );
    }
  });

  it(`contains no ${FORBIDDEN_SELECTOR} references outside ALLOWLIST and CHANGELOG.md`, () => {
    const files = listRepositoryFiles(REPO_ROOT);
    assert.ok(files.length > 0, 'Expected git ls-files to discover repository files');

    const violations = findForbiddenReferences(REPO_ROOT, files, {
      skipPaths: new Set([SELF_PATH]),
    });

    assert.deepEqual(
      violations,
      [],
      [
        `Found deprecated \`${FORBIDDEN_SELECTOR}\` reference(s). Use \`<${REPLACEMENT_SELECTOR}>\` instead:`,
        ...violations.map(v => `  - ${v}`),
      ].join('\n'),
    );
  });
});

describe('listRepositoryFiles', () => {
  it('throws a contextual error when run outside a git repository', () => {
    const dir = mkdtempSync(join(tmpdir(), 'a2ui-v09-surface-nogit-'));
    try {
      assert.throws(
        () => listRepositoryFiles(dir),
        /Failed to list repository files in .* \(requires git in a checkout\):/,
      );
    } finally {
      rmSync(dir, {recursive: true, force: true});
    }
  });
});

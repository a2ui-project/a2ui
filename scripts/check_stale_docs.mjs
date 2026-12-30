#!/usr/bin/env node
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

// Checks active A2UI documentation and package READMEs for terms listed in
// scripts/stale_docs_denylist.json.

import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));

export const REPO_ROOT = path.resolve(SCRIPT_DIR, '..');
export const DEFAULT_DENYLIST_PATH = path.join(SCRIPT_DIR, 'stale_docs_denylist.json');

export const DEFAULT_SCAN_GLOBS = [
  'README.md',
  'samples/README.md',
  'docs/site/llms.txt',
  'docs/site/src/content/docs/**',
  'python/*/README.md',
  'typescript/**/README.md',
  'dart/**/README.md',
  'swift/**/README.md',
  'android/**/README.md',
];

const PRUNED_DIRS = new Set([
  '.angular',
  '.astro',
  '.dart_tool',
  '.git',
  '.next',
  '.venv',
  '.wireit',
  '.yarn',
  'build',
  'coverage',
  'dist',
  'node_modules',
  'venv',
]);

const LEGACY_VERSION_SEGMENTS = new Set(['v0_8', 'v0_9', 'v0_9_1']);

// A line containing this marker is skipped. A standalone marker also skips the
// line immediately after it. Markdown, MDX, and plain-text files can all use it.
const INLINE_IGNORE_RE =
  /<!--\s*stale-docs-lint-ignore(?:\s*:\s*.*?)?\s*-->|\{\/\*\s*stale-docs-lint-ignore(?:\s*:\s*.*?)?\s*\*\/\}/i;

function toPosixPath(filePath) {
  return filePath.replaceAll('\\', '/');
}

export function isAllowlistedPath(relativePath) {
  const normalized = toPosixPath(relativePath).replace(/^\.\//, '');
  const segments = normalized.split('/');
  if (segments.some(segment => LEGACY_VERSION_SEGMENTS.has(segment))) {
    return true;
  }
  if (segments.some(segment => segment.startsWith('v0.9.1-'))) {
    return true;
  }
  if (segments.some(segment => /(?:evolution|migration)/i.test(segment))) {
    return true;
  }
  return segments[segments.length - 1] === 'CHANGELOG.md';
}

function ignoredLineNumbers(lines) {
  const ignored = new Set();
  lines.forEach((line, index) => {
    if (!INLINE_IGNORE_RE.test(line)) {
      return;
    }
    ignored.add(index + 1);
    if (line.replace(INLINE_IGNORE_RE, '').trim() === '' && index + 1 < lines.length) {
      ignored.add(index + 2);
    }
  });
  return ignored;
}

export function scanText(text, {fileName = '<text>', denylist}) {
  if (!Array.isArray(denylist)) {
    throw new Error('denylist must be an array of entries');
  }
  if (isAllowlistedPath(fileName)) {
    return [];
  }

  const lines = text.split(/\r?\n/);
  const ignored = ignoredLineNumbers(lines);
  const findings = [];

  for (const [lineIndex, line] of lines.entries()) {
    if (ignored.has(lineIndex + 1)) {
      continue;
    }
    for (const entry of denylist) {
      let searchFrom = 0;
      while (searchFrom < line.length) {
        const matchIndex = line.indexOf(entry.term, searchFrom);
        if (matchIndex === -1) {
          break;
        }
        findings.push({
          file: fileName,
          line: lineIndex + 1,
          column: matchIndex + 1,
          term: entry.term,
          guidance: entry.guidance,
        });
        searchFrom = matchIndex + entry.term.length;
      }
    }
  }
  return findings;
}

export function validateDenylist(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data) || !Array.isArray(data.denylist)) {
    throw new Error('Denylist file must be a JSON object with a "denylist" array.');
  }
  if (data.denylist.length === 0) {
    throw new Error('Denylist must contain at least one entry.');
  }

  const seenTerms = new Set();
  return data.denylist.map((entry, index) => {
    if (
      !entry ||
      typeof entry !== 'object' ||
      typeof entry.term !== 'string' ||
      entry.term.trim() === '' ||
      typeof entry.guidance !== 'string' ||
      entry.guidance.trim() === ''
    ) {
      throw new Error(`Denylist entry ${index} must have non-empty "term" and "guidance" strings.`);
    }
    const term = entry.term.trim();
    if (seenTerms.has(term)) {
      throw new Error(`Denylist contains duplicate term: ${term}`);
    }
    seenTerms.add(term);
    return {term, guidance: entry.guidance.trim()};
  });
}

export function loadDenylist(denylistPath = DEFAULT_DENYLIST_PATH) {
  let data;
  try {
    data = JSON.parse(fs.readFileSync(denylistPath, 'utf8'));
  } catch (error) {
    throw new Error(`Failed to read denylist at ${denylistPath}: ${error.message}`, {
      cause: error,
    });
  }
  return validateDenylist(data);
}

function escapeRegexChar(char) {
  return /[\\^$.*+?()[\]{}|]/.test(char) ? `\\${char}` : char;
}

function globToRegExp(glob) {
  let pattern = '^';
  for (let index = 0; index < glob.length; index++) {
    const char = glob[index];
    if (char === '*') {
      if (glob[index + 1] === '*') {
        if (glob[index + 2] === '/') {
          pattern += '(?:.*/)?';
          index += 2;
        } else {
          pattern += '.*';
          index += 1;
        }
      } else {
        pattern += '[^/]*';
      }
    } else if (char === '?') {
      pattern += '[^/]';
    } else {
      pattern += escapeRegexChar(char);
    }
  }
  return new RegExp(`${pattern}$`);
}

function scanRootForGlob(glob) {
  const segments = glob.split('/');
  const wildcardIndex = segments.findIndex(segment => /[*?]/.test(segment));
  if (wildcardIndex === -1) {
    return null;
  }
  return segments.slice(0, wildcardIndex).join('/') || '.';
}

function walkFiles(dir, out = []) {
  let entries;
  try {
    entries = fs.readdirSync(dir, {withFileTypes: true});
  } catch (error) {
    if (error.code === 'ENOENT') {
      return out;
    }
    throw error;
  }

  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!PRUNED_DIRS.has(entry.name)) {
        walkFiles(fullPath, out);
      }
    } else if (entry.isFile()) {
      out.push(fullPath);
    }
  }
  return out;
}

export function findStaleReferences({
  repoRoot = REPO_ROOT,
  denylist = loadDenylist(),
  scanGlobs = DEFAULT_SCAN_GLOBS,
} = {}) {
  if (!Array.isArray(denylist)) {
    throw new Error('denylist must be an array of entries');
  }

  const matchedFiles = new Set();
  const walkedDirectories = new Map();

  for (const glob of scanGlobs) {
    const root = scanRootForGlob(glob);
    if (root === null) {
      const fullPath = path.resolve(repoRoot, glob);
      if (fs.existsSync(fullPath) && fs.statSync(fullPath).isFile()) {
        matchedFiles.add(toPosixPath(glob));
      }
      continue;
    }

    const rootPath = path.resolve(repoRoot, root);
    if (!fs.existsSync(rootPath) || !fs.statSync(rootPath).isDirectory()) {
      continue;
    }

    let files = walkedDirectories.get(rootPath);
    if (!files) {
      files = walkFiles(rootPath);
      walkedDirectories.set(rootPath, files);
    }

    const globPattern = globToRegExp(glob);
    for (const fullPath of files) {
      const relativePath = toPosixPath(path.relative(repoRoot, fullPath));
      if (globPattern.test(relativePath)) {
        matchedFiles.add(relativePath);
      }
    }
  }

  const findings = [];
  let filesScanned = 0;
  for (const relativePath of [...matchedFiles].sort()) {
    if (isAllowlistedPath(relativePath)) {
      continue;
    }
    filesScanned++;
    const text = fs.readFileSync(path.join(repoRoot, relativePath), 'utf8');
    findings.push(...scanText(text, {fileName: relativePath, denylist}));
  }

  return {filesScanned, findings};
}

export function formatFindings(findings) {
  return findings
    .map(
      finding =>
        `  ${finding.file}:${finding.line}:${finding.column}: stale reference \`${finding.term}\` (${finding.guidance})`,
    )
    .join('\n');
}

export function runCli(
  argv = process.argv.slice(2),
  {
    repoRoot = REPO_ROOT,
    denylistPath = DEFAULT_DENYLIST_PATH,
    log = console.log,
    error = console.error,
  } = {},
) {
  if (argv.length > 0) {
    throw new Error('Usage: node scripts/check_stale_docs.mjs');
  }

  const denylist = loadDenylist(denylistPath);
  const {filesScanned, findings} = findStaleReferences({repoRoot, denylist});
  if (findings.length > 0) {
    error(
      `[stale-docs-lint] Found ${findings.length} stale reference(s) in active documentation:\n${formatFindings(findings)}`,
    );
    return 1;
  }

  log(`[stale-docs-lint] Checked ${filesScanned} files; no stale references found.`);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = runCli();
  } catch (error) {
    console.error(`[stale-docs-lint] Error: ${error.message}`);
    process.exitCode = 1;
  }
}

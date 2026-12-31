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

// Stages, deploys, comments on, and cleans up per-PR `docs/site` previews
// hosted under `https://a2ui-project.github.io/a2ui/pr-preview/pr-<N>/` on the
// `gh-pages` branch. a2ui.org itself is served from Firebase Hosting, so the
// `gh-pages` branch only carries previews plus a root redirect to a2ui.org.
//
// Security invariants:
// 1. Untrusted PR code runs only in the unprivileged `pull_request` workflow
//    (`docs_site_preview.yml`), which calls the `stage` CLI subcommand to
//    produce a static HTML bundle.
// 2. Privileged reconciliation runs from `main`: `docs_site_preview_deploy.yml`
//    handles `workflow_run` PR deploys,
//    daily cleanup sweeps, and manual runs without checking out PR code,
//    validating that staged bundles contain no symlinks or `.git` directories
//    and resolving the PR number from GitHub's API rather than artifact
//    metadata alone.

import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

export const PREVIEW_COMMENT_MARKER = '<!-- a2ui-docs-site-preview -->';
export const PREVIEW_SUBDIR = 'pr-preview';
export const SITE_ORIGIN = 'https://a2ui.org';
// GitHub Pages project site for `a2ui-project/a2ui` (no custom domain): previews live here.
export const PREVIEW_SITE_ORIGIN = 'https://a2ui-project.github.io/a2ui';
// Top-level `gh-pages` entries the preview pipeline keeps; everything else is removed.
const GH_PAGES_KEEP = new Set(['.git', '.nojekyll', PREVIEW_SUBDIR, 'index.html']);
const GH_PAGES_ROOT_REDIRECT = [
  '<!doctype html>',
  '<html lang="en">',
  '<head>',
  '<meta charset="utf-8">',
  '<title>A2UI</title>',
  '<meta name="robots" content="noindex, nofollow">',
  `<link rel="canonical" href="${SITE_ORIGIN}/">`,
  `<meta http-equiv="refresh" content="0;url=${SITE_ORIGIN}/">`,
  '</head>',
  `<body><a href="${SITE_ORIGIN}/">A2UI documentation has moved to ${SITE_ORIGIN.replace('https://', '')}</a></body>`,
  '</html>',
  '',
].join('\n');
export const MAX_BUNDLE_BYTES = 200 * 1024 * 1024;
export const MAX_CHANGED_PAGE_LINKS = 10;
export const DEFAULT_STALE_PREVIEW_DAYS = 30;

const MS_PER_DAY = 86_400_000;
const NOINDEX_META_TAG = '<meta name="robots" content="noindex, nofollow">';
const GIT_BOT_NAME = 'github-actions[bot]';
const GIT_BOT_EMAIL = '41898282+github-actions[bot]@users.noreply.github.com';

export const isBot = user =>
  Boolean(user) && (user.type === 'Bot' || /\[bot\]$/.test(user.login || ''));

function parsePositivePrNumber(value) {
  const trimmed = String(value ?? '').trim();
  if (!/^[1-9]\d*$/.test(trimmed)) {
    throw new Error(`Invalid pull request number: "${value}"`);
  }
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(parsed)) {
    throw new Error(`Pull request number out of range: "${value}"`);
  }
  return parsed;
}

function validateHeadSha(value) {
  const trimmed = String(value ?? '')
    .trim()
    .toLowerCase();
  if (!/^[0-9a-f]{40}$/.test(trimmed)) {
    throw new Error(`Invalid 40-character git commit SHA: "${value}"`);
  }
  return trimmed;
}

/**
 * Verifies that `siteDir` is a real directory containing `index.html`, has no
 * symbolic links, special files, or `.git` directories, and stays within
 * `maxBytes`.
 */
export function validateSiteDirectory(siteDir, {maxBytes = MAX_BUNDLE_BYTES} = {}) {
  if (!fs.existsSync(siteDir)) {
    throw new Error(`Preview site directory does not exist: ${siteDir}`);
  }
  const rootStat = fs.lstatSync(siteDir);
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    throw new Error(`Preview site root must be a regular directory: ${siteDir}`);
  }

  let totalBytes = 0;

  function walk(dir) {
    for (const name of fs.readdirSync(dir)) {
      if (name === '.git') {
        throw new Error(`Forbidden .git entry inside preview bundle: ${path.join(dir, name)}`);
      }
      const fullPath = path.join(dir, name);
      const stat = fs.lstatSync(fullPath);
      if (stat.isSymbolicLink()) {
        throw new Error(`Symbolic links are forbidden in preview bundle: ${fullPath}`);
      }
      if (stat.isDirectory()) {
        walk(fullPath);
      } else if (stat.isFile()) {
        totalBytes += stat.size;
        if (totalBytes > maxBytes) {
          throw new Error(`Preview bundle exceeds size limit (${totalBytes} > ${maxBytes} bytes)`);
        }
      } else {
        throw new Error(`Unsupported special file in preview bundle: ${fullPath}`);
      }
    }
  }

  walk(siteDir);

  const indexHtml = path.join(siteDir, 'index.html');
  if (!fs.existsSync(indexHtml) || !fs.lstatSync(indexHtml).isFile()) {
    throw new Error(`Preview site directory is missing root index.html: ${siteDir}`);
  }

  return totalBytes;
}

const RAW_HTML_TEXT_TAGS = new Set(['script', 'style', 'textarea', 'title']);
const PREVIEW_CRAWLER_FILE_RE = /^(?:robots\.txt|sitemap(?:-index|-.*)?\.xml(?:\.gz)?)$/i;

function parseHtmlTagAttributes(rawAttrs) {
  const attrs = new Map();
  const attrRegex =
    /([a-zA-Z_:][a-zA-Z0-9_.:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  for (const match of rawAttrs.matchAll(attrRegex)) {
    const name = match[1].toLowerCase();
    const val = match[2] ?? match[3] ?? match[4] ?? '';
    if (!attrs.has(name)) {
      attrs.set(name, val);
    }
  }
  return attrs;
}

/**
 * Removes HTML opening/self-closing tags matching `shouldRemove(tagName, attrs)`
 * outside HTML comments, CDATA blocks, `<template>` subtrees, and raw-text elements.
 */
function stripHtmlTags(html, shouldRemove) {
  const removals = [];
  let templateDepth = 0;
  let i = 0;
  const len = html.length;

  while (i < len) {
    const lt = html.indexOf('<', i);
    if (lt === -1) break;

    if (html.startsWith('<!--', lt)) {
      const commentEnd = html.indexOf('-->', lt + 4);
      i = commentEnd === -1 ? len : commentEnd + 3;
      continue;
    }

    if (html.startsWith('<![CDATA[', lt)) {
      const cdataEnd = html.indexOf(']]>', lt + 9);
      i = cdataEnd === -1 ? len : cdataEnd + 3;
      continue;
    }

    const nextCh = html[lt + 1];
    if (!nextCh) break;

    if (nextCh === '!' || nextCh === '?') {
      const declEnd = html.indexOf('>', lt + 2);
      i = declEnd === -1 ? len : declEnd + 1;
      continue;
    }

    if (nextCh === '/') {
      if (!/[a-zA-Z]/.test(html[lt + 2] || '')) {
        i = lt + 1;
        continue;
      }
      const closeEnd = html.indexOf('>', lt + 2);
      if (closeEnd === -1) break;
      const closeNameMatch = /^\/\s*([a-zA-Z][a-zA-Z0-9:-]*)/.exec(html.slice(lt + 1, closeEnd));
      if (closeNameMatch && closeNameMatch[1].toLowerCase() === 'template' && templateDepth > 0) {
        templateDepth--;
      }
      i = closeEnd + 1;
      continue;
    }

    if (!/[a-zA-Z]/.test(nextCh)) {
      i = lt + 1;
      continue;
    }

    let cursor = lt + 1;
    let quote = null;
    while (cursor < len) {
      const ch = html[cursor];
      if (quote) {
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '>') {
        break;
      }
      cursor++;
    }
    if (cursor >= len) break;

    const tagInner = html.slice(lt + 1, cursor);
    const selfClosing = /^(?:[a-zA-Z][a-zA-Z0-9:-]*|[\s\S]*[\s"'])\/\s*$/.test(tagInner);
    const cleanedInner = selfClosing ? tagInner.replace(/\/\s*$/, '') : tagInner;
    const nameMatch = /^([a-zA-Z][a-zA-Z0-9:-]*)([\s\S]*)$/.exec(cleanedInner);
    const tagEnd = cursor + 1;
    i = tagEnd;
    if (!nameMatch) continue;

    const tagName = nameMatch[1].toLowerCase();
    if (tagName === 'template') {
      if (!selfClosing) {
        templateDepth++;
      }
      continue;
    }

    const attrs = parseHtmlTagAttributes(nameMatch[2]);
    if (templateDepth === 0 && shouldRemove(tagName, attrs)) {
      let start = lt;
      let end = tagEnd;
      const prevNewline = html.lastIndexOf('\n', lt - 1);
      const linePrefix = html.slice(prevNewline + 1, lt);
      if (/^[ \t]*$/.test(linePrefix)) {
        if (html.startsWith('\r\n', end)) {
          start = prevNewline + 1;
          end += 2;
        } else if (html[end] === '\n') {
          start = prevNewline + 1;
          end += 1;
        }
      }
      removals.push([start, end]);
    }

    if (RAW_HTML_TEXT_TAGS.has(tagName) && !selfClosing) {
      const closeRegex = new RegExp(`<\\/\\s*${tagName}\\b[^>]*>`, 'gi');
      closeRegex.lastIndex = i;
      const closeMatch = closeRegex.exec(html);
      i = closeMatch ? closeMatch.index + closeMatch[0].length : len;
    }
  }

  if (removals.length === 0) {
    return html;
  }

  let out = '';
  let lastIdx = 0;
  for (const [start, end] of removals) {
    if (start > lastIdx) {
      out += html.slice(lastIdx, start);
    }
    lastIdx = Math.max(lastIdx, end);
  }
  out += html.slice(lastIdx);
  return out;
}

/**
 * Replaces any existing `robots` meta tags with
 * `<meta name="robots" content="noindex, nofollow">`.
 */
export function injectNoindexMeta(html) {
  const withoutRobots = stripHtmlTags(
    html,
    (tagName, attrs) =>
      tagName === 'meta' && (attrs.get('name') || '').trim().toLowerCase() === 'robots',
  );

  if (/<\/head>/i.test(withoutRobots)) {
    return withoutRobots.replace(/<\/head>/i, `${NOINDEX_META_TAG}\n</head>`);
  }
  if (/<head\b[^>]*>/i.test(withoutRobots)) {
    return withoutRobots.replace(/<head\b[^>]*>/i, match => `${match}\n${NOINDEX_META_TAG}`);
  }
  if (/<body\b[^>]*>/i.test(withoutRobots)) {
    return withoutRobots.replace(/<body\b[^>]*>/i, match => `${NOINDEX_META_TAG}${match}`);
  }
  if (/<html\b[^>]*>/i.test(withoutRobots)) {
    return withoutRobots.replace(/<html\b[^>]*>/i, match => `${match}${NOINDEX_META_TAG}`);
  }
  if (/<!doctype\b[^>]*>/i.test(withoutRobots)) {
    return withoutRobots.replace(/<!doctype\b[^>]*>/i, match => `${match}\n${NOINDEX_META_TAG}`);
  }
  return withoutRobots ? `${NOINDEX_META_TAG}\n${withoutRobots}` : NOINDEX_META_TAG;
}

/**
 * Strips `<link rel="canonical">` and `<link rel="sitemap">` tags and enforces
 * `<meta name="robots" content="noindex, nofollow">` on a PR preview HTML page.
 */
export function sanitizePreviewHtml(html) {
  const withoutCanonicalOrSitemap = stripHtmlTags(html, (tagName, attrs) => {
    if (tagName !== 'link') return false;
    const relTokens = (attrs.get('rel') || '').toLowerCase().split(/\s+/).filter(Boolean);
    return relTokens.includes('canonical') || relTokens.includes('sitemap');
  });
  return injectNoindexMeta(withoutCanonicalOrSitemap);
}

function sanitizePreviewHtmlTree(dir) {
  for (const entry of fs.readdirSync(dir, {withFileTypes: true})) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      sanitizePreviewHtmlTree(fullPath);
    } else if (entry.isFile() && entry.name.endsWith('.html')) {
      const original = fs.readFileSync(fullPath, 'utf8');
      const updated = sanitizePreviewHtml(original);
      if (updated !== original) {
        fs.writeFileSync(fullPath, updated, 'utf8');
      }
    }
  }
}

function stripPreviewCrawlerFiles(dir) {
  for (const entry of fs.readdirSync(dir, {withFileTypes: true})) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      stripPreviewCrawlerFiles(fullPath);
    } else if (entry.isFile() && PREVIEW_CRAWLER_FILE_RE.test(entry.name)) {
      fs.rmSync(fullPath, {force: true});
    }
  }
}

/**
 * Stages `distDir` into `outDir/site` (stripping `CNAME`, `.nojekyll`,
 * `robots.txt`, and `sitemap*.xml`, and sanitizing all HTML pages with
 * `noindex, nofollow` and no canonical/sitemap links) alongside
 * `outDir/pr-metadata.json`.
 */
export function stagePreviewBundle({
  distDir,
  outDir,
  prNumber,
  headSha,
  maxBytes = MAX_BUNDLE_BYTES,
}) {
  if (typeof distDir !== 'string' || !distDir.trim()) {
    throw new Error('distDir must be a non-empty path string');
  }
  if (typeof outDir !== 'string' || !outDir.trim()) {
    throw new Error('outDir must be a non-empty path string');
  }

  const resolvedDist = path.resolve(distDir);
  const resolvedOut = path.resolve(outDir);
  const cwd = path.resolve(process.cwd());
  const rootDir = path.parse(resolvedOut).root;

  if (
    resolvedOut === rootDir ||
    resolvedOut === cwd ||
    cwd.startsWith(`${resolvedOut}${path.sep}`) ||
    resolvedOut === resolvedDist ||
    resolvedDist.startsWith(`${resolvedOut}${path.sep}`)
  ) {
    throw new Error(`Refusing to stage preview bundle into unsafe directory: ${resolvedOut}`);
  }

  const parsedPr = parsePositivePrNumber(prNumber);
  const normalizedSha = validateHeadSha(headSha);

  validateSiteDirectory(resolvedDist, {maxBytes});

  fs.rmSync(resolvedOut, {recursive: true, force: true});
  const stagedSiteDir = path.join(resolvedOut, 'site');
  fs.mkdirSync(resolvedOut, {recursive: true});
  fs.cpSync(resolvedDist, stagedSiteDir, {recursive: true, verbatimSymlinks: true});

  fs.rmSync(path.join(stagedSiteDir, 'CNAME'), {force: true});
  fs.rmSync(path.join(stagedSiteDir, '.nojekyll'), {force: true});
  stripPreviewCrawlerFiles(stagedSiteDir);
  sanitizePreviewHtmlTree(stagedSiteDir);

  validateSiteDirectory(stagedSiteDir, {maxBytes});

  const metadata = {
    pr_number: parsedPr,
    head_sha: normalizedSha,
  };
  fs.writeFileSync(
    path.join(resolvedOut, 'pr-metadata.json'),
    `${JSON.stringify(metadata, null, 2)}\n`,
  );

  return metadata;
}

/**
 * Resolves the authoritative open pull request for a `workflow_run` event.
 *
 * GitHub often omits `workflow_run.pull_requests` for pull requests originating
 * from forks, so this falls back to matching `head_repository.owner.login` +
 * `head_branch` (and then `head_sha`) against the repository's open PRs.
 */
export function resolveWorkflowRunPr({workflowRun, openPrs, repoFullName}) {
  if (!workflowRun) {
    return {pr: null, stale: false, reason: 'missing_workflow_run'};
  }

  const openByNumber = new Map(openPrs.map(pr => [pr.number, pr]));
  let matchedPr = null;

  for (const refPr of workflowRun.pull_requests || []) {
    const baseFullName = refPr.base?.repo?.full_name;
    if (baseFullName && repoFullName && baseFullName !== repoFullName) {
      continue;
    }
    const candidate = openByNumber.get(refPr.number);
    if (candidate) {
      matchedPr = candidate;
      break;
    }
  }

  if (!matchedPr) {
    const headOwner = workflowRun.head_repository?.owner?.login;
    const headBranch = workflowRun.head_branch;
    if (headOwner && headBranch) {
      matchedPr =
        openPrs.find(
          pr => pr.head?.repo?.owner?.login === headOwner && pr.head?.ref === headBranch,
        ) || null;
    }
  }

  if (!matchedPr && workflowRun.head_sha) {
    matchedPr =
      openPrs.find(
        pr =>
          String(pr.head?.sha || '').toLowerCase() === String(workflowRun.head_sha).toLowerCase(),
      ) || null;
  }

  if (!matchedPr) {
    return {pr: null, stale: false, reason: 'closed_or_not_found'};
  }

  const runSha = String(workflowRun.head_sha || '').toLowerCase();
  const currentPrSha = String(matchedPr.head?.sha || '').toLowerCase();
  if (runSha && currentPrSha && runSha !== currentPrSha) {
    return {pr: matchedPr, stale: true, reason: 'stale_sha'};
  }

  return {pr: matchedPr, stale: false, reason: 'matched'};
}

function candidateRoutesForChangedFile(filePath) {
  const normalized = String(filePath || '')
    .replace(/\\/g, '/')
    .replace(/^\/+/, '');

  if (normalized === 'docs/site/src/pages/index.astro') {
    return ['/'];
  }
  const customPageMatch = /^docs\/site\/src\/pages\/([A-Za-z0-9/_-]+)\.astro$/.exec(normalized);
  if (customPageMatch && customPageMatch[1] !== '404') {
    const slug = customPageMatch[1].replace(/\/index$/, '');
    return [`/${slug}/`];
  }

  const contentDocMatch = /^docs\/site\/src\/content\/docs\/(.+)\.(?:md|mdx)$/.exec(normalized);
  if (contentDocMatch) {
    const rawSlug = contentDocMatch[1];
    if (rawSlug === 'index') {
      return ['/'];
    }
    const schemaWrapperMatch = /^specification\/(v\d+\.\d+(?:\.\d+)?)-schemas$/.exec(rawSlug);
    if (schemaWrapperMatch) {
      return [`/specification/${schemaWrapperMatch[1]}/schemas/`];
    }
    const cleanSlug = rawSlug.replace(/\/index$/, '');
    return [`/${cleanSlug}/`];
  }

  const specJsonMatch = /^specification\/(v\d+_\d+(?:_\d+)?)\/json\/.+\.json$/.exec(normalized);
  if (specJsonMatch) {
    const dotVer = specJsonMatch[1].replace(/_/g, '.');
    return [`/specification/${dotVer}/schemas/`];
  }

  const specDocMatch = /^specification\/(v\d+_\d+(?:_\d+)?)\/docs\/([A-Za-z0-9_-]+)\.md$/.exec(
    normalized,
  );
  if (specDocMatch) {
    const dotVer = specDocMatch[1].replace(/_/g, '.');
    const docBase = specDocMatch[2];
    if (docBase === 'a2ui_protocol') {
      return [`/specification/${dotVer}-a2ui/`];
    }
    return [`/specification/${dotVer}-${docBase.replace(/_/g, '-')}/`];
  }

  if (normalized.startsWith('catalogs/basic/v1/')) {
    return ['/specification/v1.0-basic-catalog-implementation-guide/'];
  }
  if (normalized.startsWith('catalogs/basic/v0_9_1/')) {
    return ['/specification/v0.9.1-basic-catalog-implementation-guide/'];
  }
  if (normalized.startsWith('catalogs/mcp/v1/')) {
    return ['/guides/mcp-catalog/'];
  }

  return [];
}

/**
 * Maps modified PR files to built preview URLs, returning only routes whose
 * corresponding HTML file actually exists inside `previewSiteDir`.
 */
export function collectChangedPreviewLinks({
  prFiles,
  previewSiteDir,
  prNumber,
  siteOrigin = PREVIEW_SITE_ORIGIN,
  maxLinks = MAX_CHANGED_PAGE_LINKS,
}) {
  const parsedPr = parsePositivePrNumber(prNumber);
  const cleanOrigin = siteOrigin.replace(/\/+$/, '');
  const seenRoutes = new Set();
  const links = [];

  for (const file of prFiles || []) {
    if (file.status === 'removed') continue;
    for (const route of candidateRoutesForChangedFile(file.filename)) {
      if (seenRoutes.has(route)) continue;
      const relHtml =
        route === '/' ? 'index.html' : path.join(route.replace(/^\/+|\/+$/g, ''), 'index.html');
      const absHtml = path.join(previewSiteDir, relHtml);
      if (fs.existsSync(absHtml) && fs.lstatSync(absHtml).isFile()) {
        seenRoutes.add(route);
        links.push({
          route,
          url: `${cleanOrigin}/${PREVIEW_SUBDIR}/pr-${parsedPr}${route}`,
        });
        if (links.length >= maxLinks) {
          return links;
        }
      }
    }
  }

  return links;
}

function parseStaleAfterDays(value) {
  if (value === null || value === undefined || value === '') return null;
  const days = Number(value);
  return Number.isFinite(days) && days > 0 ? days : null;
}

function isStaleOpenPr(pr, prNum, keepNum, nowMs, maxAgeMs) {
  if (maxAgeMs === null || prNum === keepNum) return false;
  const updatedAt = pr?.updated_at;
  if (typeof updatedAt !== 'string' || !updatedAt.trim()) return false;
  const updatedMs = Date.parse(updatedAt);
  if (!Number.isFinite(updatedMs)) return false;
  return nowMs - updatedMs > maxAgeMs;
}

/**
 * Splits open PRs into active PR numbers to keep and stale PR numbers whose
 * `updated_at` timestamp is strictly older than `staleAfterDays`. PRs missing a
 * valid `updated_at` timestamp stay active so incomplete metadata never deletes
 * a live preview.
 */
export function partitionActiveOpenPrs(
  openPrs,
  {staleAfterDays = DEFAULT_STALE_PREVIEW_DAYS, now = new Date(), keepPrNumber = null} = {},
) {
  const nowMs =
    now instanceof Date ? now.getTime() : typeof now === 'number' ? now : Date.parse(String(now));
  const days = parseStaleAfterDays(staleAfterDays);
  const maxAgeMs = days !== null && Number.isFinite(nowMs) ? days * MS_PER_DAY : null;
  const keepNum = keepPrNumber == null ? null : parsePositivePrNumber(keepPrNumber);

  const activeSet = new Set();
  const staleSet = new Set();
  for (const pr of openPrs) {
    const prNum = parsePositivePrNumber(pr.number);
    if (isStaleOpenPr(pr, prNum, keepNum, nowMs, maxAgeMs)) {
      staleSet.add(prNum);
    } else {
      activeSet.add(prNum);
    }
  }

  return {
    activePrNumbers: [...activeSet].sort((a, b) => a - b),
    stalePrNumbers: [...staleSet].sort((a, b) => a - b),
  };
}

function prunePreviewSubdirs(previewRoot, keepSet) {
  const removedPrNumbers = [];
  if (!fs.existsSync(previewRoot) || !fs.statSync(previewRoot).isDirectory()) {
    return removedPrNumbers;
  }
  for (const entry of fs.readdirSync(previewRoot, {withFileTypes: true})) {
    const match = /^pr-([1-9]\d*)$/.exec(entry.name);
    if (!match) continue;
    const prNum = Number.parseInt(match[1], 10);
    if (!keepSet.has(prNum)) {
      fs.rmSync(path.join(previewRoot, entry.name), {recursive: true, force: true});
      removedPrNumbers.push(prNum);
    }
  }
  if (fs.readdirSync(previewRoot).length === 0) {
    fs.rmSync(previewRoot, {recursive: true, force: true});
  }
  removedPrNumbers.sort((a, b) => a - b);
  return removedPrNumbers;
}

function splitRemovedPrNumbers(removedPrNumbers, staleSet) {
  const closedRemovedPrNumbers = [];
  const staleRemovedPrNumbers = [];
  for (const prNum of removedPrNumbers) {
    if (staleSet.has(prNum)) {
      staleRemovedPrNumbers.push(prNum);
    } else {
      closedRemovedPrNumbers.push(prNum);
    }
  }
  return {closedRemovedPrNumbers, staleRemovedPrNumbers};
}

/**
 * Prunes closed and stale `pr-<M>` directories under `siteDir/pr-preview/` in
 * place without creating `.nojekyll`.
 */
export function prunePreviewDirectory({
  siteDir,
  openPrs,
  staleAfterDays = DEFAULT_STALE_PREVIEW_DAYS,
  now = new Date(),
}) {
  const {activePrNumbers, stalePrNumbers} = partitionActiveOpenPrs(openPrs, {
    staleAfterDays,
    now,
  });
  const removedPrNumbers = prunePreviewSubdirs(
    path.join(siteDir, PREVIEW_SUBDIR),
    new Set(activePrNumbers),
  );
  const {closedRemovedPrNumbers, staleRemovedPrNumbers} = splitRemovedPrNumbers(
    removedPrNumbers,
    new Set(stalePrNumbers),
  );
  return {removedPrNumbers, closedRemovedPrNumbers, staleRemovedPrNumbers};
}

/**
 * Makes the `gh-pages` root preview-only: removes every top-level entry except
 * `.nojekyll` and `pr-preview/` (old copies of the main site and its `CNAME`, which
 * would otherwise point GitHub Pages at a2ui.org) and writes an `index.html` that
 * redirects to a2ui.org.
 */
export function makeGhPagesPreviewOnly(ghPagesDir) {
  const removed = [];
  for (const entry of fs.readdirSync(ghPagesDir)) {
    if (GH_PAGES_KEEP.has(entry)) continue;
    fs.rmSync(path.join(ghPagesDir, entry), {recursive: true, force: true});
    removed.push(entry);
  }
  fs.writeFileSync(path.join(ghPagesDir, 'index.html'), GH_PAGES_ROOT_REDIRECT);
  return removed.sort();
}

/**
 * Updates `ghPagesDir/pr-preview/` on disk: deploys `deploy` (if provided) and
 * deletes any `pr-<M>` subdirectories whose PR number is not in `openPrNumbers`.
 * Also keeps the `gh-pages` root preview-only (see `makeGhPagesPreviewOnly`).
 */
export function syncGhPagesPreviewTree({
  ghPagesDir,
  openPrNumbers,
  deploy = null,
  maxBytes = MAX_BUNDLE_BYTES,
}) {
  const openSet = new Set(openPrNumbers.map(n => parsePositivePrNumber(n)));
  const previewRoot = path.join(ghPagesDir, PREVIEW_SUBDIR);
  let deployedPrNumber = null;

  const nojekyllPath = path.join(ghPagesDir, '.nojekyll');
  if (!fs.existsSync(nojekyllPath)) {
    fs.writeFileSync(nojekyllPath, '');
  }

  if (deploy) {
    const parsedPr = parsePositivePrNumber(deploy.prNumber);
    validateSiteDirectory(deploy.siteDir, {maxBytes});
    fs.mkdirSync(previewRoot, {recursive: true});
    const destDir = path.join(previewRoot, `pr-${parsedPr}`);
    fs.rmSync(destDir, {recursive: true, force: true});
    fs.cpSync(deploy.siteDir, destDir, {recursive: true, verbatimSymlinks: true});
    fs.rmSync(path.join(destDir, 'CNAME'), {force: true});
    fs.rmSync(path.join(destDir, '.nojekyll'), {force: true});
    stripPreviewCrawlerFiles(destDir);
    sanitizePreviewHtmlTree(destDir);
    deployedPrNumber = parsedPr;
    openSet.add(parsedPr);
  }

  const removedPrNumbers = prunePreviewSubdirs(previewRoot, openSet);
  makeGhPagesPreviewOnly(ghPagesDir);
  return {deployedPrNumber, removedPrNumbers};
}

function defaultExecGit(ghPagesDir) {
  return args =>
    execFileSync('git', args, {
      cwd: ghPagesDir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
}

function buildCommitMessage({
  deployedPrNumber,
  headSha,
  closedRemovedPrNumbers = [],
  staleRemovedPrNumbers = [],
}) {
  const parts = [];
  if (deployedPrNumber !== null) {
    const shortSha = headSha ? ` (${headSha.slice(0, 7)})` : '';
    parts.push(`Deploy docs/site preview for PR #${deployedPrNumber}${shortSha}`);
  }
  if (closedRemovedPrNumbers.length > 0) {
    const list = closedRemovedPrNumbers.map(n => `#${n}`).join(', ');
    parts.push(`prune closed PR previews (${list})`);
  }
  if (staleRemovedPrNumbers.length > 0) {
    const list = staleRemovedPrNumbers.map(n => `#${n}`).join(', ');
    parts.push(`prune stale PR previews (${list})`);
  }
  const message = parts.join('; ') || 'Reconcile docs/site PR previews';
  return message.charAt(0).toUpperCase() + message.slice(1);
}

/**
 * Applies `syncGhPagesPreviewTree`, commits `.nojekyll` and `pr-preview/`, and
 * pushes to `origin/gh-pages` with automatic fetch+reset retries on conflict.
 */
export function commitAndPushGhPages({
  ghPagesDir,
  openPrNumbers,
  stalePrNumbers = [],
  deploy = null,
  maxAttempts = 3,
  execGit = defaultExecGit(ghPagesDir),
}) {
  const staleSet = new Set(stalePrNumbers.map(n => parsePositivePrNumber(n)));
  execGit(['config', '--local', 'user.name', GIT_BOT_NAME]);
  execGit(['config', '--local', 'user.email', GIT_BOT_EMAIL]);

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (attempt > 1) {
      execGit(['fetch', 'origin', 'gh-pages', '--depth=1']);
      execGit(['reset', '--hard', 'origin/gh-pages']);
      execGit(['clean', '-fd']);
    }

    const syncResult = syncGhPagesPreviewTree({ghPagesDir, openPrNumbers, deploy});
    const {closedRemovedPrNumbers, staleRemovedPrNumbers} = splitRemovedPrNumbers(
      syncResult.removedPrNumbers,
      staleSet,
    );
    // The whole tree is managed: previews, `.nojekyll`, the root redirect, and removals.
    execGit(['add', '-A', '--', '.']);

    const stagedStatus = execGit(['status', '--porcelain', '--', '.']);
    if (!stagedStatus.trim()) {
      return {pushed: false, ...syncResult, closedRemovedPrNumbers, staleRemovedPrNumbers};
    }

    const commitMsg = buildCommitMessage({
      deployedPrNumber: syncResult.deployedPrNumber,
      headSha: deploy?.headSha,
      closedRemovedPrNumbers,
      staleRemovedPrNumbers,
    });
    execGit(['commit', '-m', commitMsg]);

    try {
      execGit(['push', 'origin', 'HEAD:gh-pages']);
      return {pushed: true, ...syncResult, closedRemovedPrNumbers, staleRemovedPrNumbers};
    } catch (error) {
      if (attempt === maxAttempts) {
        throw error;
      }
      console.warn(
        `[docs-site-preview] Push attempt ${attempt}/${maxAttempts} failed; refetching gh-pages and retrying.`,
      );
    }
  }

  throw new Error('Unreachable: maxAttempts must be >= 1');
}

export function formatActivePreviewComment({
  prNumber,
  headSha,
  runUrl,
  changedLinks = [],
  siteOrigin = PREVIEW_SITE_ORIGIN,
  staleAfterDays = DEFAULT_STALE_PREVIEW_DAYS,
}) {
  const parsedPr = parsePositivePrNumber(prNumber);
  const cleanOrigin = siteOrigin.replace(/\/+$/, '');
  const previewRootUrl = `${cleanOrigin}/${PREVIEW_SUBDIR}/pr-${parsedPr}/`;
  const shortSha = String(headSha || '').slice(0, 7);

  const lines = [
    PREVIEW_COMMENT_MARKER,
    '### 📖 Docs Site Preview Deployed',
    '',
    `Preview URL: **${previewRootUrl}**`,
  ];

  if (changedLinks.length > 0) {
    lines.push('', '**Modified pages in this PR:**');
    for (const {route, url} of changedLinks) {
      lines.push(`- [\`${route}\`](${url})`);
    }
  }

  const metaParts = [];
  if (shortSha) metaParts.push(`Built from commit \`${shortSha}\``);
  if (runUrl) metaParts.push(`[Workflow run](${runUrl})`);
  const days = parseStaleAfterDays(staleAfterDays);
  const expiryNotice =
    days !== null ? `when the PR closes or after ${days} days of inactivity` : 'when the PR closes';
  metaParts.push(
    `GitHub Pages may take ~30–60s to propagate updates. This preview is removed automatically ${expiryNotice}.`,
  );

  lines.push('', `<sub>${metaParts.join(' · ')}</sub>`);
  return lines.join('\n');
}

export function formatRemovedPreviewComment({
  prNumber,
  reason = 'closed',
  staleAfterDays = DEFAULT_STALE_PREVIEW_DAYS,
}) {
  const parsedPr = parsePositivePrNumber(prNumber);
  const days = parseStaleAfterDays(staleAfterDays) ?? DEFAULT_STALE_PREVIEW_DAYS;
  const detail =
    reason === 'stale'
      ? `The preview for PR #${parsedPr} has been cleaned up after ${days} days of inactivity. Pushing a new commit to this pull request will rebuild and publish a fresh preview.`
      : `The preview for PR #${parsedPr} has been cleaned up because the pull request is closed.`;
  return [PREVIEW_COMMENT_MARKER, '### 🧹 Docs Site Preview Removed', '', detail].join('\n');
}

async function findExistingPreviewComment({github, owner, repo, prNumber}) {
  const comments = await github.paginate(github.rest.issues.listComments, {
    owner,
    repo,
    issue_number: prNumber,
    per_page: 100,
  });
  return (
    comments.find(
      comment => isBot(comment.user) && comment.body?.includes(PREVIEW_COMMENT_MARKER),
    ) || null
  );
}

export async function upsertPreviewComment({github, owner, repo, prNumber, body}) {
  const existing = await findExistingPreviewComment({github, owner, repo, prNumber});
  if (existing) {
    if (existing.body === body) return {action: 'unchanged', commentId: existing.id};
    await github.rest.issues.updateComment({
      owner,
      repo,
      comment_id: existing.id,
      body,
    });
    return {action: 'updated', commentId: existing.id};
  }
  const created = await github.rest.issues.createComment({
    owner,
    repo,
    issue_number: prNumber,
    body,
  });
  return {action: 'created', commentId: created.data.id};
}

export async function markPreviewRemovedComment({
  github,
  owner,
  repo,
  prNumber,
  reason = 'closed',
  staleAfterDays = DEFAULT_STALE_PREVIEW_DAYS,
}) {
  const existing = await findExistingPreviewComment({github, owner, repo, prNumber});
  if (!existing) return {action: 'none', commentId: null};

  const body = formatRemovedPreviewComment({prNumber, reason, staleAfterDays});
  if (existing.body === body) return {action: 'unchanged', commentId: existing.id};

  await github.rest.issues.updateComment({
    owner,
    repo,
    comment_id: existing.id,
    body,
  });
  return {action: 'updated', commentId: existing.id};
}

/**
 * Updates sticky preview comments for closed and stale PRs whose preview
 * directories were removed from `gh-pages`. Per-PR API failures log a warning
 * without failing the remaining updates or the deployment workflow.
 */
export async function notifyRemovedPreviews({
  github,
  owner,
  repo,
  closedRemovedPrNumbers = [],
  staleRemovedPrNumbers = [],
  staleAfterDays = DEFAULT_STALE_PREVIEW_DAYS,
}) {
  const entries = [
    ...closedRemovedPrNumbers.map(prNumber => ({prNumber, reason: 'closed'})),
    ...staleRemovedPrNumbers.map(prNumber => ({prNumber, reason: 'stale'})),
  ];

  for (const {prNumber, reason} of entries) {
    try {
      await markPreviewRemovedComment({
        github,
        owner,
        repo,
        prNumber,
        reason,
        staleAfterDays,
      });
    } catch (error) {
      console.warn(
        `[docs-site-preview] Could not update ${reason} preview comment on PR #${prNumber}: ${error.message}`,
      );
    }
  }
}

function resolveDeployTargetFromWorkflowRun({bundleDir, workflowRun, openPrs, repoFullName}) {
  if (!bundleDir) {
    throw new Error('bundleDir is required when handling a workflow_run event');
  }
  const metadataPath = path.join(bundleDir, 'pr-metadata.json');
  if (!fs.existsSync(metadataPath)) {
    throw new Error(`Missing pr-metadata.json in downloaded artifact: ${metadataPath}`);
  }
  const metadata = JSON.parse(fs.readFileSync(metadataPath, 'utf8'));
  const artifactPrNumber = parsePositivePrNumber(metadata.pr_number);
  const artifactSha = validateHeadSha(metadata.head_sha);

  const runSha = validateHeadSha(workflowRun?.head_sha);
  if (artifactSha !== runSha) {
    throw new Error(
      `Artifact head_sha (${artifactSha}) does not match workflow_run.head_sha (${runSha})`,
    );
  }

  const resolution = resolveWorkflowRunPr({workflowRun, openPrs, repoFullName});
  if (!resolution.pr) {
    console.log(
      `[docs-site-preview] PR for workflow_run ${workflowRun?.id} is no longer open (${resolution.reason}); skipping deploy.`,
    );
    return null;
  }
  if (resolution.pr.number !== artifactPrNumber) {
    throw new Error(
      `Artifact pr_number (#${artifactPrNumber}) does not match authoritative open PR (#${resolution.pr.number})`,
    );
  }
  if (resolution.stale) {
    console.log(
      `[docs-site-preview] Skipping stale build ${artifactSha.slice(0, 7)} for PR #${resolution.pr.number} (head is now ${String(resolution.pr.head?.sha || '').slice(0, 7)}).`,
    );
    return null;
  }
  return {
    prNumber: resolution.pr.number,
    headSha: artifactSha,
    siteDir: path.join(bundleDir, 'site'),
    runUrl: workflowRun?.html_url || null,
  };
}

async function postDeployedPreviewComment({
  github,
  owner,
  repo,
  deployTarget,
  siteOrigin,
  staleAfterDays,
}) {
  let prFiles = [];
  try {
    prFiles = await github.paginate(github.rest.pulls.listFiles, {
      owner,
      repo,
      pull_number: deployTarget.prNumber,
      per_page: 100,
    });
  } catch (error) {
    console.warn(
      `[docs-site-preview] Could not list modified files for PR #${deployTarget.prNumber}: ${error.message}`,
    );
  }

  const changedLinks = collectChangedPreviewLinks({
    prFiles,
    previewSiteDir: deployTarget.siteDir,
    prNumber: deployTarget.prNumber,
    siteOrigin,
  });
  const body = formatActivePreviewComment({
    prNumber: deployTarget.prNumber,
    headSha: deployTarget.headSha,
    runUrl: deployTarget.runUrl,
    changedLinks,
    siteOrigin,
    staleAfterDays,
  });
  await upsertPreviewComment({
    github,
    owner,
    repo,
    prNumber: deployTarget.prNumber,
    body,
  });
}

/**
 * Prunes closed and stale previews from a local site tree's `pr-preview/`. Fails open
 * on GitHub API errors. (Used to run before main-site pushes to `gh-pages`; a2ui.org
 * is now deployed to Firebase Hosting, and `docs_site_preview_deploy.yml` prunes
 * `gh-pages` directly.)
 */
export async function reconcileMainSitePreviews({
  github,
  context,
  siteDir,
  staleAfterDays = DEFAULT_STALE_PREVIEW_DAYS,
  now = new Date(),
}) {
  if (typeof siteDir !== 'string' || !siteDir.trim()) {
    throw new Error('siteDir must be a non-empty path string');
  }

  const emptyResult = {
    removedPrNumbers: [],
    closedRemovedPrNumbers: [],
    staleRemovedPrNumbers: [],
  };
  if (!fs.existsSync(path.join(siteDir, PREVIEW_SUBDIR))) {
    return emptyResult;
  }

  const {owner, repo} = context.repo;
  let openPrs;
  try {
    openPrs = await github.paginate(github.rest.pulls.list, {
      owner,
      repo,
      state: 'open',
      per_page: 100,
    });
  } catch (error) {
    console.warn(
      `[docs-site-preview] Could not list open PRs; skipping preview pruning: ${error.message}`,
    );
    return emptyResult;
  }

  return prunePreviewDirectory({siteDir, openPrs, staleAfterDays, now});
}

/**
 * Main entrypoint invoked via `actions/github-script` in
 * `.github/workflows/docs_site_preview_deploy.yml` for PR preview deploys
 * (`workflow_run`), daily sweeps (`schedule`), and manual runs.
 */
export default async function reconcileDocsSitePreviews({
  github,
  context,
  ghPagesDir,
  bundleDir = null,
  siteOrigin = PREVIEW_SITE_ORIGIN,
  staleAfterDays = DEFAULT_STALE_PREVIEW_DAYS,
  now = new Date(),
  execGit,
}) {
  const {owner, repo} = context.repo;
  const repoFullName = `${owner}/${repo}`;

  const openPrs = await github.paginate(github.rest.pulls.list, {
    owner,
    repo,
    state: 'open',
    per_page: 100,
  });

  const deployTarget =
    context.eventName === 'workflow_run'
      ? resolveDeployTargetFromWorkflowRun({
          bundleDir,
          workflowRun: context.payload.workflow_run,
          openPrs,
          repoFullName,
        })
      : null;

  const {activePrNumbers, stalePrNumbers} = partitionActiveOpenPrs(openPrs, {
    staleAfterDays,
    now,
    keepPrNumber: deployTarget?.prNumber ?? null,
  });

  const pushResult = commitAndPushGhPages({
    ghPagesDir,
    openPrNumbers: activePrNumbers,
    stalePrNumbers,
    deploy: deployTarget,
    execGit,
  });

  if (deployTarget) {
    await postDeployedPreviewComment({
      github,
      owner,
      repo,
      deployTarget,
      siteOrigin,
      staleAfterDays,
    });
  }

  await notifyRemovedPreviews({
    github,
    owner,
    repo,
    closedRemovedPrNumbers: pushResult.closedRemovedPrNumbers,
    staleRemovedPrNumbers: pushResult.staleRemovedPrNumbers,
    staleAfterDays,
  });

  return pushResult;
}

function parseCliFlags(argv) {
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith('--') && i + 1 < argv.length && !argv[i + 1].startsWith('--')) {
      flags[arg.slice(2)] = argv[++i];
    }
  }
  return flags;
}

export function runCli(argv) {
  const [command, ...rest] = argv;
  if (command !== 'stage') {
    throw new Error(
      `Usage: node scripts/docs_site_preview.mjs stage --dist <dir> --out <dir> --pr <number> --sha <40-hex-sha>`,
    );
  }
  const flags = parseCliFlags(rest);
  if (!flags.dist?.trim() || !flags.out?.trim() || !flags.pr?.trim() || !flags.sha?.trim()) {
    throw new Error(
      'Missing required flags: --dist, --out, --pr, and --sha must all be specified and non-empty.',
    );
  }
  const metadata = stagePreviewBundle({
    distDir: path.resolve(flags.dist),
    outDir: path.resolve(flags.out),
    prNumber: flags.pr,
    headSha: flags.sha,
  });
  console.log(
    `[docs-site-preview] Staged preview bundle for PR #${metadata.pr_number} (${metadata.head_sha.slice(0, 7)}).`,
  );
  return metadata;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    runCli(process.argv.slice(2));
  } catch (error) {
    console.error(`[docs-site-preview] Error: ${error.message}`);
    process.exit(1);
  }
}

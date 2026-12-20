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

import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import {DEFAULT_SITE_ORIGIN} from './seo.mjs';
import {findRepoRoot} from './spec-schemas.mjs';

function walkDocSources(dir) {
  const out = [];
  function walk(currentDir) {
    if (!fs.existsSync(currentDir)) return;
    for (const entry of fs.readdirSync(currentDir, {withFileTypes: true})) {
      const abs = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        walk(abs);
      } else if (entry.isFile() && /\.(?:md|mdx)$/.test(entry.name)) {
        out.push(abs);
      }
    }
  }
  walk(dir);
  return out.sort();
}

function extractFrontmatterSlug(raw) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(raw);
  if (!match) return '';
  const slugMatch = /^slug:\s*['"]?([^\r\n'"]+)['"]?\s*$/m.exec(match[1]);
  return slugMatch ? slugMatch[1].trim() : '';
}

function extractIncludePaths(raw, repoRoot) {
  const included = [];
  for (const match of raw.matchAll(
    /^[ \t]*--8(?:<|&lt;|&#60;|&#x3c;)--\s+"([^":]+)(?::[^"]*)?"[ \t]*$/gim,
  )) {
    const abs = path.resolve(repoRoot, match[1]);
    if (abs.startsWith(repoRoot + path.sep) && fs.existsSync(abs)) {
      included.push(abs);
    }
  }
  return included;
}

function gitLastCommitIso(repoRoot, absPaths) {
  if (!absPaths.length) return '';
  try {
    const relPaths = absPaths.map(p => path.relative(repoRoot, p));
    const output = execFileSync('git', ['log', '-1', '--format=%cI', '--', ...relPaths], {
      cwd: repoRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    return output;
  } catch {
    return '';
  }
}

/**
 * Resolves a `canonical URL -> git commit ISO timestamp` map for Astro pages and
 * Starlight docs under `siteRoot`.
 *
 * @param {{repoRoot?: string, siteRoot?: string, siteOrigin?: string}} [options]
 * @returns {Map<string, string>}
 */
export function resolvePageLastmodMap({
  repoRoot = findRepoRoot(),
  siteRoot = path.join(repoRoot, 'docs/site'),
  siteOrigin = DEFAULT_SITE_ORIGIN,
} = {}) {
  const result = new Map();
  const origin = new URL('/', siteOrigin).href;

  // Custom Astro pages (index, built-with-a2ui, get-help, etc.)
  const pagesDir = path.join(siteRoot, 'src/pages');
  if (fs.existsSync(pagesDir)) {
    for (const entry of fs.readdirSync(pagesDir, {withFileTypes: true})) {
      if (!entry.isFile() || !entry.name.endsWith('.astro')) continue;
      const stem = entry.name.slice(0, -'.astro'.length);
      if (stem === '404') continue;
      const routePath = stem === 'index' ? '/' : `/${stem}/`;
      const iso = gitLastCommitIso(repoRoot, [path.join(pagesDir, entry.name)]);
      if (iso) {
        result.set(new URL(routePath, origin).href, iso);
      }
    }
  }

  // Starlight docs pages (including --8<-- included spec files)
  const docsDir = path.join(siteRoot, 'src/content/docs');
  for (const absFile of walkDocSources(docsDir)) {
    const raw = fs.readFileSync(absFile, 'utf8');
    const rel = path.relative(docsDir, absFile).replace(/\\/g, '/');
    const slug = (
      extractFrontmatterSlug(raw) || rel.replace(/\.(?:md|mdx)$/, '').replace(/(?:^|\/)index$/, '')
    ).replace(/^\/+|\/+$/g, '');
    if (!slug || slug === '404') continue;
    const sources = [absFile, ...extractIncludePaths(raw, repoRoot)];
    const iso = gitLastCommitIso(repoRoot, sources);
    if (iso) {
      result.set(new URL(`/${slug}/`, origin).href, iso);
    }
  }

  return result;
}

const cachedLastmodMaps = new Map();

/**
 * Cached `resolvePageLastmodMap()` for the repository's docs site, keyed by site origin.
 * Astro evaluates component frontmatter per page, so the cache lives in this module.
 *
 * @param {{siteOrigin?: string | URL}} [options]
 * @returns {Map<string, string>}
 */
export function getPageLastmodMap({siteOrigin = DEFAULT_SITE_ORIGIN} = {}) {
  const origin = new URL('/', siteOrigin).href;
  let lastmodMap = cachedLastmodMaps.get(origin);
  if (!lastmodMap) {
    lastmodMap = resolvePageLastmodMap({siteOrigin: origin});
    cachedLastmodMaps.set(origin, lastmodMap);
  }
  return lastmodMap;
}

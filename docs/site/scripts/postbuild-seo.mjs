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

/**
 * Post-build Search Console & SEO normalizer for `docs/site/dist`:
 * 1. On root builds (`!ASTRO_BASE`), injects git-commit `<lastmod>` timestamps into
 *    `dist/sitemap-0.xml` and copies `dist/sitemap-index.xml` to `dist/sitemap.xml`
 *    so legacy `/sitemap.xml` submissions continue resolving as valid `<sitemapindex>` XML.
 * 2. Normalizes `<meta http-equiv="refresh">` redirect HTML stubs: on root builds, strips
 *    conflicting `<meta name="robots" content="noindex...">` tags and `#fragment` anchors
 *    from `<link rel="canonical">` (while preserving `#fragment` in `meta[http-equiv="refresh"]`
 *    and `<a href="...">`); on subpath (`ASTRO_BASE`) builds, removes `<link rel="canonical">`
 *    and retains `noindex`.
 * 3. On root builds, emits clean 1-hop redirect stubs under `dist/preview/<slug>/index.html`
 *    so previously indexed `/preview/<slug>/` routes redirect cleanly to their canonical
 *    destinations instead of returning HTTP 404.
 */

import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

import {DEFAULT_SITE_ORIGIN, stripHashFromUrl} from '../src/lib/seo.mjs';
import {normalizeBasePrefix} from '../src/lib/spec-schemas.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const defaultSiteRoot = path.resolve(__dirname, '..');
const defaultRepoRoot = path.resolve(defaultSiteRoot, '../..');
const defaultDistDir = path.resolve(defaultSiteRoot, 'dist');

function escapeHtmlAttr(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

function walkHtmlFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, {withFileTypes: true})) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkHtmlFiles(fullPath, out);
    } else if (entry.isFile() && entry.name.endsWith('.html')) {
      out.push(fullPath);
    }
  }
  return out.sort();
}

export function isMetaRefreshHtml(html) {
  return /<meta\b[^>]*\bhttp-equiv\s*=\s*(?:"refresh"|'refresh'|refresh(?=[\s/>]|$))/i.test(html);
}

export function extractMetaRefreshTarget(html) {
  const metaMatch = html.match(
    /<meta\b[^>]*\bhttp-equiv\s*=\s*(?:"refresh"|'refresh'|refresh(?=[\s/>]|$))[^>]*>/i,
  );
  if (!metaMatch) return null;
  const contentMatch = metaMatch[0].match(
    /\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/i,
  );
  const content = contentMatch?.[1] ?? contentMatch?.[2] ?? contentMatch?.[3] ?? '';
  const urlMatch = content.match(/^\s*\d+\s*;\s*url\s*=\s*(.+?)\s*$/i);
  return urlMatch ? urlMatch[1] : null;
}

/**
 * Sanitizes `<meta http-equiv="refresh">` redirect HTML documents:
 * - On root builds: strips conflicting `<meta name="robots" content="noindex...">`
 *   tags and strips `#fragment` anchors from `<link rel="canonical">`.
 * - On subpath (`ASTRO_BASE`) builds: drops `<link rel="canonical">` and keeps `noindex`.
 *
 * @param {string} html
 * @param {{basePrefix?: string}} [options]
 * @returns {string}
 */
export function sanitizeRedirectStubHtml(html, {basePrefix = ''} = {}) {
  if (!isMetaRefreshHtml(html)) {
    return html;
  }
  const normalizedBase = normalizeBasePrefix(basePrefix);
  if (normalizedBase) {
    return html.replace(
      /<link\b[^>]*\brel\s*=\s*(?:"canonical"|'canonical'|canonical(?=[\s/>]|$))[^>]*>/gi,
      '',
    );
  }
  const withoutNoindex = html.replace(/<meta\b[^>]*>/gi, tag => {
    if (
      /\bname\s*=\s*(?:"robots"|'robots'|robots(?=[\s/>]|$))/i.test(tag) &&
      /\bcontent\s*=\s*(?:"[^"]*\bnoindex\b[^"]*"|'[^']*\bnoindex\b[^']*'|noindex(?=[\s/>]|$))/i.test(
        tag,
      )
    ) {
      return '';
    }
    return tag;
  });
  return withoutNoindex.replace(/<link\b[^>]*>/gi, tag => {
    if (!/\brel\s*=\s*(?:"canonical"|'canonical'|canonical(?=[\s/>]|$))/i.test(tag)) {
      return tag;
    }
    return tag.replace(
      /(\bhref\s*=\s*)(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/i,
      (_full, prefix, doubleQuoted, singleQuoted, unquoted) => {
        const rawHref = doubleQuoted ?? singleQuoted ?? unquoted ?? '';
        const stripped = stripHashFromUrl(rawHref);
        if (doubleQuoted !== undefined) return `${prefix}"${stripped}"`;
        if (singleQuoted !== undefined) return `${prefix}'${stripped}'`;
        return `${prefix}"${stripped}"`;
      },
    );
  });
}

/**
 * Builds a static 1-hop `<meta http-equiv="refresh">` redirect stub HTML document
 * with a fragmentless `<link rel="canonical">` and no conflicting `noindex` tag.
 *
 * @param {{fromPath: string, toUrl: string, siteOrigin?: string}} options
 * @returns {string}
 */
export function buildPreviewRedirectStubHtml({fromPath, toUrl, siteOrigin = DEFAULT_SITE_ORIGIN}) {
  const canonicalPath = stripHashFromUrl(toUrl) || '/';
  const canonicalHref = new URL(canonicalPath, siteOrigin).href;
  const escapedFrom = escapeHtmlAttr(fromPath);
  const escapedTo = escapeHtmlAttr(toUrl);
  const escapedCanonical = escapeHtmlAttr(canonicalHref);
  return [
    '<!doctype html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8">',
    `<title>Redirecting to: ${escapedTo}</title>`,
    `<meta http-equiv="refresh" content="0;url=${escapedTo}">`,
    `<link rel="canonical" href="${escapedCanonical}">`,
    '</head>',
    `<body><a href="${escapedTo}">Redirecting from <code>${escapedFrom}</code> to <code>${escapedTo}</code></a></body>`,
    '</html>',
    '',
  ].join('');
}

/**
 * Injects `<lastmod>` elements into `<url><loc>...</loc></url>` entries in a sitemap XML
 * string using the provided `url -> ISO timestamp` map.
 *
 * @param {string} sitemapXml
 * @param {Map<string, string> | Record<string, string>} lastmodByUrl
 * @returns {{xml: string, updatedCount: number}}
 */
export function injectSitemapLastmod(sitemapXml, lastmodByUrl) {
  const lookup =
    lastmodByUrl instanceof Map ? lastmodByUrl : new Map(Object.entries(lastmodByUrl || {}));
  let updatedCount = 0;
  const xml = sitemapXml.replace(
    /<url>\s*<loc>\s*([^<\s]+)\s*<\/loc>(?:\s*<lastmod>[^<]*<\/lastmod>)?/g,
    (match, loc) => {
      const lastmod = lookup.get(loc);
      if (!lastmod) return match;
      updatedCount++;
      return `<url><loc>${loc}</loc><lastmod>${lastmod}</lastmod>`;
    },
  );
  return {xml, updatedCount};
}

function walkDocSources(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, {withFileTypes: true})) {
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkDocSources(abs, out);
    } else if (entry.isFile() && /\.(?:md|mdx)$/.test(entry.name)) {
      out.push(abs);
    }
  }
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
 * @param {{siteRoot?: string, repoRoot?: string, siteOrigin?: string}} [options]
 * @returns {Map<string, string>}
 */
export function resolvePageLastmodMap({
  siteRoot = defaultSiteRoot,
  repoRoot = defaultRepoRoot,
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

/**
 * Runs post-build SEO tasks against `distDir`.
 *
 * @param {{
 *   distDir?: string,
 *   base?: string,
 *   siteOrigin?: string,
 *   siteRoot?: string,
 *   repoRoot?: string,
 *   lastmodByUrl?: Map<string, string> | Record<string, string>,
 * }} [options]
 */
export function runPostbuildSeo({
  distDir = defaultDistDir,
  base = process.env.ASTRO_BASE || '',
  siteOrigin = process.env.ASTRO_SITE || DEFAULT_SITE_ORIGIN,
  siteRoot = defaultSiteRoot,
  repoRoot = defaultRepoRoot,
  lastmodByUrl,
} = {}) {
  if (!fs.existsSync(distDir)) {
    throw new Error(`[postbuild-seo] Build directory does not exist: ${distDir}`);
  }

  const basePrefix = normalizeBasePrefix(base);
  const htmlFiles = walkHtmlFiles(distDir);
  let sanitizedRedirects = 0;

  for (const htmlFile of htmlFiles) {
    const original = fs.readFileSync(htmlFile, 'utf8');
    const sanitized = sanitizeRedirectStubHtml(original, {basePrefix});
    if (sanitized !== original) {
      fs.writeFileSync(htmlFile, sanitized, 'utf8');
      sanitizedRedirects++;
    }
  }

  if (basePrefix) {
    return {
      copiedSitemapAlias: false,
      sitemapLastmodUpdated: 0,
      sanitizedRedirects,
      previewRedirectsCreated: 0,
    };
  }

  // 1. Copy dist/sitemap-index.xml -> dist/sitemap.xml for legacy Search Console submissions.
  const sitemapIndexPath = path.join(distDir, 'sitemap-index.xml');
  const sitemapAliasPath = path.join(distDir, 'sitemap.xml');
  let copiedSitemapAlias = false;
  if (fs.existsSync(sitemapIndexPath)) {
    fs.copyFileSync(sitemapIndexPath, sitemapAliasPath);
    copiedSitemapAlias = true;
  }

  // 2. Inject git-commit <lastmod> timestamps into dist/sitemap-0.xml.
  const sitemapZeroPath = path.join(distDir, 'sitemap-0.xml');
  let sitemapLastmodUpdated = 0;
  if (fs.existsSync(sitemapZeroPath)) {
    const lastmodMap = lastmodByUrl ?? resolvePageLastmodMap({siteRoot, repoRoot, siteOrigin});
    const originalSitemap = fs.readFileSync(sitemapZeroPath, 'utf8');
    const {xml, updatedCount} = injectSitemapLastmod(originalSitemap, lastmodMap);
    if (xml !== originalSitemap) {
      fs.writeFileSync(sitemapZeroPath, xml, 'utf8');
    }
    sitemapLastmodUpdated = updatedCount;
  }

  // 3. Emit 1-hop dist/preview/<slug>/index.html redirect stubs for former /preview/* routes.
  let previewRedirectsCreated = 0;
  for (const htmlFile of htmlFiles) {
    const relPath = path.relative(distDir, htmlFile).split(path.sep).join('/');
    if (
      relPath === 'index.html' ||
      relPath === '404.html' ||
      relPath === 'preview/index.html' ||
      relPath.startsWith('preview/')
    ) {
      continue;
    }
    if (!relPath.endsWith('/index.html')) {
      continue;
    }

    const slug = relPath.slice(0, -'/index.html'.length);
    const previewStubPath = path.join(distDir, 'preview', slug, 'index.html');
    if (fs.existsSync(previewStubPath)) {
      continue;
    }

    const html = fs.readFileSync(htmlFile, 'utf8');
    const existingRefreshTarget = extractMetaRefreshTarget(html);
    const finalTarget = existingRefreshTarget || `/${slug}/`;

    fs.mkdirSync(path.dirname(previewStubPath), {recursive: true});
    fs.writeFileSync(
      previewStubPath,
      buildPreviewRedirectStubHtml({
        fromPath: `/preview/${slug}/`,
        toUrl: finalTarget,
        siteOrigin,
      }),
      'utf8',
    );
    previewRedirectsCreated++;
  }

  return {
    copiedSitemapAlias,
    sitemapLastmodUpdated,
    sanitizedRedirects,
    previewRedirectsCreated,
  };
}

const isCliEntry =
  process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;

if (isCliEntry) {
  const summary = runPostbuildSeo();
  console.log(
    `[postbuild-seo] sitemapAlias=${summary.copiedSitemapAlias}, sitemapLastmod=${summary.sitemapLastmodUpdated}, sanitizedRedirects=${summary.sanitizedRedirects}, previewRedirects=${summary.previewRedirectsCreated}`,
  );
}

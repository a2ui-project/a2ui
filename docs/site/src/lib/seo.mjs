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

import {normalizeBasePrefix} from './spec-schemas.mjs';

export const DEFAULT_SITE_ORIGIN = 'https://a2ui.org';
export const SITE_NAME = 'A2UI';
export const DEFAULT_OG_IMAGE_PATH = '/assets/a2ui_gallery_examples.png';
export const GOOGLE_FONTS_URL =
  'https://fonts.googleapis.com/css2?family=Manrope:wght@400..800&family=IBM+Plex+Mono:ital,wght@0,400;0,500;0,600;0,700;1,400&display=swap';

/**
 * Strips any `#fragment` suffix from a URL string while preserving path and query.
 *
 * @param {string} rawUrl
 * @returns {string}
 */
export function stripHashFromUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return '';
  const hashIndex = rawUrl.indexOf('#');
  return hashIndex === -1 ? rawUrl : rawUrl.slice(0, hashIndex);
}

/**
 * Builds the `robots.txt` body for root production builds vs subpath (`ASTRO_BASE`)
 * preview builds.
 *
 * @param {{site?: string | URL, base?: string}} [options]
 * @returns {string}
 */
export function buildRobotsTxt({site = DEFAULT_SITE_ORIGIN, base = ''} = {}) {
  const basePrefix = normalizeBasePrefix(base);
  if (basePrefix) {
    return ['User-agent: *', 'Disallow: /', ''].join('\n');
  }
  const sitemapHref = new URL('/sitemap-index.xml', site || DEFAULT_SITE_ORIGIN).href;
  return [
    'User-agent: Googlebot',
    'Allow: /',
    'Allow: /specification/extensions/a2a/docs/a2ui_extension_specification.md$',
    'Disallow: /pr-preview/',
    'Disallow: /*.md$',
    'Disallow: /llms-full.txt',
    'Disallow: /specification/*.json$',
    '',
    'User-agent: *',
    'Allow: /',
    'Disallow: /pr-preview/',
    '',
    `Sitemap: ${sitemapHref}`,
    '',
  ].join('\n');
}

const SECTION_BREADCRUMB_TARGETS = {
  '/quickstart/': {label: 'Quickstart', path: '/quickstart/'},
  '/concepts/': {label: 'Concepts', path: '/concepts/overview/'},
  '/guides/': {label: 'Guides', path: '/guides/client-integration/'},
  '/ecosystem/': {label: 'Ecosystem', path: '/ecosystem/renderers/'},
  '/specification/': {label: 'Specifications', path: '/specification/v1.0-a2ui/'},
  '/specification/v1.0/': {label: 'v1.0', path: '/specification/v1.0-a2ui/'},
  '/specification/v0.9.1/': {label: 'v0.9.1', path: '/specification/v0.9.1-a2ui/'},
};

/**
 * Builds a `BreadcrumbList` JSON-LD payload for a Starlight doc page.
 * Intermediate section crumbs resolve to their canonical landing pages and are
 * skipped when they would point to the current page or repeat the previous crumb.
 *
 * @param {{
 *   title: string,
 *   url: string,
 *   siteOrigin?: string | URL,
 * }} options
 * @returns {Record<string, unknown>}
 */
export function buildBreadcrumbJsonLd({title, url, siteOrigin = DEFAULT_SITE_ORIGIN}) {
  const originUrl = new URL('/', siteOrigin).href;
  const pageUrl = new URL(url, originUrl);
  const segments = pageUrl.pathname.split('/').filter(Boolean);

  const breadcrumbItems = [
    {
      '@type': 'ListItem',
      position: 1,
      name: SITE_NAME,
      item: originUrl,
    },
  ];

  // Add intermediate section segments (all segments except the leaf page itself).
  for (let i = 0; i < segments.length - 1; i++) {
    const seg = segments[i];
    const prefixPath = `/${segments.slice(0, i + 1).join('/')}/`;
    const mapped = SECTION_BREADCRUMB_TARGETS[prefixPath];
    const label =
      mapped?.label ||
      seg
        .split('-')
        .filter(Boolean)
        .map(part => part[0].toUpperCase() + part.slice(1))
        .join(' ');
    const targetHref = new URL(mapped?.path || prefixPath, originUrl).href;
    const prevHref = breadcrumbItems[breadcrumbItems.length - 1]?.item;
    if (!label || targetHref === pageUrl.href || targetHref === prevHref) {
      continue;
    }
    breadcrumbItems.push({
      '@type': 'ListItem',
      position: breadcrumbItems.length + 1,
      name: label,
      item: targetHref,
    });
  }

  breadcrumbItems.push({
    '@type': 'ListItem',
    position: breadcrumbItems.length + 1,
    name: title,
    item: pageUrl.href,
  });

  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: breadcrumbItems,
  };
}

function formatJsonLdDate(value) {
  return value instanceof Date ? value.toISOString() : value;
}

/**
 * Builds a `TechArticle` JSON-LD payload for an indexable Starlight doc page.
 *
 * @param {{
 *   title: string,
 *   description?: string,
 *   url: string,
 *   dateModified: string | Date,
 *   datePublished?: string | Date,
 *   siteOrigin?: string | URL,
 * }} options
 * @returns {Record<string, unknown>}
 */
export function buildDocJsonLd({
  title,
  description,
  url,
  dateModified,
  datePublished,
  siteOrigin = DEFAULT_SITE_ORIGIN,
}) {
  const originUrl = new URL('/', siteOrigin).href;
  const pageUrl = new URL(url, originUrl);
  const jsonLd = {
    '@context': 'https://schema.org',
    '@type': 'TechArticle',
    headline: title,
    ...(description ? {description} : {}),
    url: pageUrl.href,
    dateModified: formatJsonLdDate(dateModified),
  };
  if (datePublished) {
    jsonLd.datePublished = formatJsonLdDate(datePublished);
  }
  return jsonLd;
}

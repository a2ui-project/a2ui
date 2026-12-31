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
 * Renders the readable content of a built HTML page (its `<main>`) as Markdown.
 *
 * Used for the Astro pages that have no Markdown source (e.g. `/built-with-a2ui/`,
 * `/get-help/`) so they get the same `<page>.md` mirror as the docs pages. Only the elements
 * these pages use are mapped; interactive and decorative markup (scripts, SVG, video, buttons,
 * hidden or aria-hidden elements) is dropped.
 */

import {fromHtml} from 'hast-util-from-html';

import {normalizeBasePrefix} from '../src/lib/spec-schemas.mjs';

const SKIP_TAGS = new Set([
  'script',
  'style',
  'svg',
  'video',
  'audio',
  'iframe',
  'button',
  'template',
  'noscript',
  'nav',
  'form',
  'input',
  'select',
  'dialog',
]);
const BLOCK_TAGS = new Set([
  'p',
  'div',
  'section',
  'article',
  'header',
  'footer',
  'aside',
  'figure',
  'main',
]);

function isHidden(node) {
  const p = node.properties || {};
  return p.hidden === true || p.ariaHidden === 'true' || p.ariaHidden === true;
}

// Resolves an href to an absolute canonical URL. Root-relative links built under an
// `ASTRO_BASE` prefix (e.g. PR previews at `/pr-preview/pr-123/`) drop the prefix so the
// Markdown always points at the canonical site.
function absolutize(href, ctx) {
  if (!href) return '';
  let target = String(href);
  if (ctx.basePrefix && (target === ctx.basePrefix || target.startsWith(`${ctx.basePrefix}/`))) {
    target = target.slice(ctx.basePrefix.length) || '/';
  }
  try {
    return new URL(target, ctx.pageUrl).href;
  } catch {
    return target;
  }
}

function collapse(text) {
  return text.replace(/\s+/g, ' ');
}

// Joins inline children. Two adjacent elements with no text between them (e.g. a brand and a
// product name laid out by CSS as separate lines) get a space so their words don't run together.
function inlineChildren(node, ctx) {
  let out = '';
  let prevWasElement = false;
  let prevImgAlt = null;
  for (const child of node.children || []) {
    // Light/dark logo pairs: keep one copy of a repeated image.
    if (child.type === 'element' && child.tagName === 'img') {
      const alt = String(child.properties?.alt || '');
      if (alt && alt === prevImgAlt) continue;
      prevImgAlt = alt;
    } else if (child.type === 'element' || child.value?.trim()) {
      prevImgAlt = null;
    }
    const text = inline(child, ctx);
    const isElement = child.type === 'element';
    if (isElement && prevWasElement && text && out && !/\s$/.test(out) && !/^\s/.test(text)) {
      out += ' ';
    }
    out += text;
    if (text || !isElement) prevWasElement = isElement;
  }
  return out;
}

function inline(node, ctx) {
  if (node.type === 'text') return collapse(node.value);
  if (node.type !== 'element' || SKIP_TAGS.has(node.tagName) || isHidden(node)) return '';
  const kids = () => inlineChildren(node, ctx);
  switch (node.tagName) {
    case 'a': {
      const text = inlineChildren(node, {...ctx, inLink: true}).trim();
      const href = absolutize(node.properties?.href, ctx);
      if (!text) return '';
      return href && !href.startsWith('javascript:') ? `[${text}](${href})` : text;
    }
    case 'strong':
    case 'b': {
      const text = kids().trim();
      return text ? `**${text}**` : '';
    }
    case 'em':
    case 'i': {
      const text = kids().trim();
      return text ? `*${text}*` : '';
    }
    case 'code': {
      const text = kids().trim();
      return text ? `\`${text}\`` : '';
    }
    case 'br':
      return '\n';
    case 'img': {
      const alt = collapse(String(node.properties?.alt || '')).trim();
      if (!alt) return '';
      return ctx.inLink ? alt : `[Image: ${alt}]`;
    }
    default:
      return kids();
  }
}

function blocks(node, ctx, out) {
  if (node.type === 'text') {
    const text = collapse(node.value).trim();
    if (text) out.push(text);
    return;
  }
  if (node.type !== 'element' || SKIP_TAGS.has(node.tagName) || isHidden(node)) return;
  const tag = node.tagName;
  const heading = /^h([1-6])$/.exec(tag);
  if (heading) {
    const text = inline(node, ctx).trim();
    if (text) out.push(`${'#'.repeat(Number(heading[1]))} ${text}`);
    return;
  }
  if (tag === 'ul' || tag === 'ol') {
    const items = [];
    let n = 1;
    for (const child of node.children || []) {
      if (child.type !== 'element' || child.tagName !== 'li' || isHidden(child)) continue;
      const text = inline(child, ctx).trim().replace(/\n+/g, ' ');
      if (text) items.push(`${tag === 'ol' ? `${n++}.` : '-'} ${text}`);
    }
    if (items.length) out.push(items.join('\n'));
    return;
  }
  if (tag === 'blockquote') {
    const inner = [];
    for (const child of node.children || []) blocks(child, ctx, inner);
    if (inner.length) out.push(inner.join('\n\n').replace(/^/gm, '> '));
    return;
  }
  if (tag === 'pre') {
    const text = (node.children || []).map(child => textContent(child)).join('');
    out.push(`\`\`\`\n${text.replace(/\n+$/, '')}\n\`\`\``);
    return;
  }
  if (tag === 'table') {
    const rows = [];
    for (const row of tableRows(node)) {
      rows.push(
        (row.children || [])
          .filter(c => c.type === 'element' && (c.tagName === 'td' || c.tagName === 'th'))
          .map(c => inline(c, ctx).trim().replace(/\|/g, '\\|')),
      );
    }
    if (rows.length) {
      const width = Math.max(...rows.map(r => r.length));
      const fmt = r => `| ${[...r, ...Array(width - r.length).fill('')].join(' | ')} |`;
      out.push([fmt(rows[0]), fmt(Array(width).fill('---')), ...rows.slice(1).map(fmt)].join('\n'));
    }
    return;
  }
  if (tag === 'figcaption' || tag === 'p' || tag === 'dt' || tag === 'dd' || tag === 'summary') {
    const text = inline(node, ctx).trim();
    if (text) out.push(text);
    return;
  }
  const hasBlockChild = (node.children || []).some(
    c =>
      c.type === 'element' &&
      (BLOCK_TAGS.has(c.tagName) ||
        /^h[1-6]$/.test(c.tagName) ||
        ['ul', 'ol', 'blockquote', 'pre', 'table', 'figcaption', 'dl', 'details'].includes(
          c.tagName,
        )),
  );
  if (!hasBlockChild) {
    const text = inline(node, ctx).trim();
    if (text) out.push(text);
    return;
  }
  for (const child of node.children || []) blocks(child, ctx, out);
}

function textContent(node) {
  if (node.type === 'text') return node.value;
  return (node.children || []).map(textContent).join('');
}

// Rows of this table only (direct, or inside thead/tbody/tfoot), not rows of nested tables.
function tableRows(table) {
  const rows = [];
  for (const child of table.children || []) {
    if (child.type !== 'element') continue;
    if (child.tagName === 'tr') rows.push(child);
    if (['thead', 'tbody', 'tfoot'].includes(child.tagName)) {
      rows.push(...(child.children || []).filter(c => c.type === 'element' && c.tagName === 'tr'));
    }
  }
  return rows;
}

function findFirst(node, predicate) {
  if (predicate(node)) return node;
  for (const child of node.children || []) {
    const found = findFirst(child, predicate);
    if (found) return found;
  }
  return null;
}

function metaContent(tree, name) {
  const meta = findFirst(
    tree,
    n =>
      n.type === 'element' &&
      n.tagName === 'meta' &&
      (n.properties?.name === name || n.properties?.property === name),
  );
  return meta ? String(meta.properties.content || '').trim() : '';
}

/**
 * @param {string} html  Built HTML of the page.
 * @param {string} slug  Site path without slashes, e.g. `built-with-a2ui`.
 * @param {{siteOrigin?: string, base?: string}} [options]  `base` is the build's ASTRO_BASE.
 * @returns {string} Markdown with the same header shape as the docs `.md` mirrors.
 */
export function htmlPageToMarkdown(html, slug, {siteOrigin = 'https://a2ui.org', base = ''} = {}) {
  const tree = fromHtml(html);
  const pageUrl = `${siteOrigin}/${slug}/`;
  const main = findFirst(tree, n => n.type === 'element' && n.tagName === 'main');
  if (!main) {
    throw new Error(`[html-page-markdown] No <main> element in /${slug}/`);
  }
  const titleNode = findFirst(tree, n => n.type === 'element' && n.tagName === 'title');
  const title = (titleNode ? textContent(titleNode) : slug)
    .replace(/\s*[|·–-]\s*A2UI\s*$/, '')
    .trim();
  const description = metaContent(tree, 'description');

  const body = [];
  const basePrefix = normalizeBasePrefix(base);
  blocks(main, {pageUrl, basePrefix}, body);
  // The page's own <h1> repeats the title; keep the header's title only.
  if (body[0] && /^# /.test(body[0])) body.shift();

  const header = [`# ${title}`];
  if (description) header.push('', `> ${description}`);
  header.push('', `Canonical URL: ${pageUrl}`, '');
  return `${header.join('\n')}\n${body
    .join('\n\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()}\n`;
}

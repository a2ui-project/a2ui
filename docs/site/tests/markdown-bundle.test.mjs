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
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';

import {checkMarkdownBundle} from '../scripts/check-links.mjs';
import {resolveBundleLinkTarget, rewriteMarkdownLinks} from '../scripts/emit-markdown-bundle.mjs';
import {htmlPageToMarkdown} from '../scripts/html-page-markdown.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../../..');
const protocolDoc = path.join(repoRoot, 'specification/v1_0/docs/a2ui_protocol.md');

test('links in included specification files resolve against the included file, not the page', () => {
  // `../json/x.json` from specification/v1_0/docs/ is a v1.0 schema, not /json/x.json.
  const schema = resolveBundleLinkTarget('../json/renderer_data_model.json', protocolDoc);
  assert.match(
    schema,
    /^https:\/\/a2ui\.org\/specification\/v1\.0\/schemas\/#renderer_data_model\.json/,
  );

  // Repo-relative links to Starlight pages become their published route.
  assert.equal(
    resolveBundleLinkTarget(
      '../../../docs/site/src/content/docs/concepts/messages.mdx',
      protocolDoc,
    ),
    'https://a2ui.org/concepts/messages/',
  );

  // Source files that are not published become GitHub links.
  assert.equal(
    resolveBundleLinkTarget('../../../python/a2ui_a2a/src/a2ui/a2a/extension.py', protocolDoc),
    'https://github.com/a2ui-project/a2ui/blob/main/python/a2ui_a2a/src/a2ui/a2a/extension.py',
  );

  // Absolute URLs and in-page anchors are unchanged.
  assert.equal(
    resolveBundleLinkTarget('https://example.com/x', protocolDoc),
    'https://example.com/x',
  );
  assert.equal(resolveBundleLinkTarget('#anchor', protocolDoc), '#anchor');
});

test('rewriteMarkdownLinks leaves fenced code untouched', () => {
  const md = [
    'See [messages](../../../docs/site/src/content/docs/concepts/messages.mdx).',
    '```md',
    '[raw](../json/renderer_data_model.json)',
    '```',
  ].join('\n');
  const out = rewriteMarkdownLinks(md, protocolDoc);
  assert.match(out, /\[messages\]\(https:\/\/a2ui\.org\/concepts\/messages\/\)/);
  assert.match(out, /\[raw\]\(\.\.\/json\/renderer_data_model\.json\)/);
});

test('htmlPageToMarkdown renders <main> with a header and absolute links', () => {
  const html = `<!doctype html><html><head><title>Get Help</title>
    <meta name="description" content="Where to get help."></head>
    <body><nav><a href="/">Home</a></nav><main>
      <h1>Get Help</h1>
      <p>Add the <a href="/get-help/#skill">skill</a> to your agent.</p>
      <a href="https://example.com"><img alt="Logo" src="l.svg"><img alt="Logo" src="d.svg"></a>
      <ul><li><strong>One</strong></li><li>Two</li></ul>
      <button>Copy</button><script>bad()</script>
    </main></body></html>`;
  const md = htmlPageToMarkdown(html, 'get-help');
  assert.match(
    md,
    /^# Get Help\n\n> Where to get help\.\n\nCanonical URL: https:\/\/a2ui\.org\/get-help\/\n/,
  );
  assert.match(md, /\[skill\]\(https:\/\/a2ui\.org\/get-help\/#skill\)/);
  assert.match(md, /\[Logo\]\(https:\/\/example\.com\/?\)/);
  assert.match(md, /- \*\*One\*\*\n- Two/);
  assert.doesNotMatch(md, /Home|Copy|bad\(\)/);
  assert.equal((md.match(/^# /gm) || []).length, 1);
});

test('checkMarkdownBundle reports broken links and pages without a .md mirror', t => {
  const dist = fs.mkdtempSync(path.join(os.tmpdir(), 'a2ui-md-bundle-'));
  t.after(() => fs.rmSync(dist, {recursive: true, force: true}));
  const write = (rel, body) => {
    fs.mkdirSync(path.dirname(path.join(dist, rel)), {recursive: true});
    fs.writeFileSync(path.join(dist, rel), body);
  };
  write('index.html', '<html></html>');
  write('guide/index.html', '<html></html>');
  write('guide.md', '# Guide\n[ok](https://a2ui.org/guide/) [ok2](/guide.md#x)');
  write('page/index.html', '<html></html>'); // no page.md
  write('old/index.html', '<meta http-equiv="refresh" content="0;url=/guide/">'); // redirect stub
  write(
    'llms-full.txt',
    '[bad](https://a2ui.org/json/x.json)\n```\n[ignored](/nope/)\n```\n[home](https://a2ui.org/)',
  );

  const result = checkMarkdownBundle({distDir: dist});
  assert.equal(result.ok, false);
  assert.deepEqual(result.errors.sort(), [
    '/page/ has no Markdown mirror at /page.md',
    'llms-full.txt: link to https://a2ui.org/json/x.json does not resolve to a built file',
  ]);
});

test('htmlPageToMarkdown strips the ASTRO_BASE prefix, skips aria-hidden, and keeps nested tables apart', () => {
  const html = `<html><head><title>Built with A2UI</title></head><body><main>
    <a href="/pr-preview/pr-7/built-with-a2ui/#alation">Alation</a>
    <a href="/pr-preview/pr-7/quickstart/">Quickstart</a>
    <span aria-hidden="true">decorative</span>
    <table><tr><td>outer</td><td><table><tr><td>inner</td></tr></table></td></tr></table>
  </main></body></html>`;
  const md = htmlPageToMarkdown(html, 'built-with-a2ui', {base: '/pr-preview/pr-7/'});
  assert.match(md, /\[Alation\]\(https:\/\/a2ui\.org\/built-with-a2ui\/#alation\)/);
  assert.match(md, /\[Quickstart\]\(https:\/\/a2ui\.org\/quickstart\/\)/);
  assert.doesNotMatch(md, /pr-preview|decorative/);
  // One row for the outer table; the nested table's row is not merged into it.
  assert.equal((md.match(/^\| /gm) || []).length, 2);
});

test('checkMarkdownBundle handles ASTRO_BASE root-relative links and the bare site origin', t => {
  const dist = fs.mkdtempSync(path.join(os.tmpdir(), 'a2ui-md-bundle-base-'));
  t.after(() => fs.rmSync(dist, {recursive: true, force: true}));
  fs.writeFileSync(path.join(dist, 'index.html'), '<html></html>');
  fs.mkdirSync(path.join(dist, 'guide'));
  fs.writeFileSync(path.join(dist, 'guide/index.html'), '<html></html>');
  fs.writeFileSync(
    path.join(dist, 'guide.md'),
    '[a](/pr-preview/pr-7/guide/#x) [home](https://a2ui.org) [bad](https://a2ui.org/pr-preview/pr-7/guide/)',
  );
  const result = checkMarkdownBundle({distDir: dist, base: '/pr-preview/pr-7/'});
  // Base-prefixed root-relative links resolve; absolute links must stay canonical.
  assert.deepEqual(result.errors, [
    'guide.md: link to https://a2ui.org/pr-preview/pr-7/guide/ does not resolve to a built file',
  ]);
  assert.equal(result.checkedLinks, 3);
});

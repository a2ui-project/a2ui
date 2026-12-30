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

// Tests for scripts/docs_site_preview.mjs. Run with `node --test scripts/`.

import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {afterEach, beforeEach, describe, it} from 'node:test';

import reconcileDocsSitePreviews, {
  collectChangedPreviewLinks,
  commitAndPushGhPages,
  DEFAULT_STALE_PREVIEW_DAYS,
  formatActivePreviewComment,
  formatRemovedPreviewComment,
  injectNoindexMeta,
  notifyRemovedPreviews,
  partitionActiveOpenPrs,
  PREVIEW_COMMENT_MARKER,
  prunePreviewDirectory,
  reconcileMainSitePreviews,
  resolveWorkflowRunPr,
  runCli,
  sanitizePreviewHtml,
  stagePreviewBundle,
  syncGhPagesPreviewTree,
  validateSiteDirectory,
} from './docs_site_preview.mjs';

const SHA_A = 'a'.repeat(40);
const SHA_B = 'b'.repeat(40);

function writeFile(rootDir, relPath, content) {
  const fullPath = path.join(rootDir, relPath);
  fs.mkdirSync(path.dirname(fullPath), {recursive: true});
  fs.writeFileSync(fullPath, content, 'utf8');
  return fullPath;
}

describe('docs_site_preview', () => {
  let tmpDir;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'a2ui-docs-preview-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, {recursive: true, force: true});
  });

  describe('injectNoindexMeta & sanitizePreviewHtml', () => {
    it('inserts noindex meta tag before </head>', () => {
      const html = '<!doctype html><html><head><title>A2UI</title></head><body>Hi</body></html>';
      const out = injectNoindexMeta(html);
      assert.match(out, /<meta name="robots" content="noindex, nofollow">\n<\/head>/);
    });

    it('replaces any existing robots meta tag (quoted, unquoted, reversed, or index, follow) without duplicating', () => {
      for (const rawMeta of [
        '<meta name="robots" content="noindex">',
        '<meta name="robots" content="index, follow">',
        '<meta content="all" name=\'ROBOTS\'/>',
        '<meta name=robots content=index>',
        '<meta name="robots" content="index"><meta name="robots" content="follow">',
      ]) {
        const html = `<html><head>${rawMeta}<title>A2UI</title></head></html>`;
        const out = injectNoindexMeta(html);
        const matches = out.match(/<meta\b[^>]*\bname\s*=\s*["']?robots["']?[^>]*>/gi) || [];
        assert.deepEqual(matches, ['<meta name="robots" content="noindex, nofollow">']);
      }
    });

    it('injects noindex, nofollow into headless Astro redirect HTML stubs', () => {
      const redirectStub =
        '<!doctype html><title>Redirecting</title><meta http-equiv="refresh" content="0;url=/pr-preview/pr-42/quickstart/"><meta name="robots" content="noindex"><body><a href="/pr-preview/pr-42/quickstart/">Redirect</a></body>';
      const out = injectNoindexMeta(redirectStub);
      const matches = out.match(/<meta\b[^>]*\bname\s*=\s*["']?robots["']?[^>]*>/gi) || [];
      assert.deepEqual(matches, ['<meta name="robots" content="noindex, nofollow">']);
      assert.ok(out.indexOf('noindex, nofollow') < out.indexOf('<body>'));
    });

    it('strips canonical and sitemap <link> tags while preserving stylesheets, icons, scripts, templates, and comments', () => {
      const html = [
        '<!doctype html><html><head>',
        '  <link rel="canonical" href="https://a2ui.org/pr-preview/pr-42/quickstart/">',
        '  <link href="https://a2ui.org/pr-preview/pr-42/other/" rel="canonical"/>',
        '  <link rel=sitemap href=/pr-preview/pr-42/sitemap-index.xml>',
        '  <link rel="stylesheet" href="/pr-preview/pr-42/_astro/main.css">',
        '  <link rel="icon" href="/pr-preview/pr-42/assets/favicon.svg">',
        '  <link rel="alternate" type="text/markdown" href="/pr-preview/pr-42/llms.txt">',
        '  <meta name="robots" content="index, follow">',
        '  <!-- <link rel="canonical" href="https://keep-comment.example/"> -->',
        '  <template><link rel="canonical" href="https://keep-template.example/"></template>',
        '  <script>const snippet = \'<link rel="canonical" href="https://keep-script.example/"><meta name="robots" content="index">\';</script>',
        '</head><body></body></html>',
      ].join('\n');

      const out = sanitizePreviewHtml(html);
      assert.doesNotMatch(out, /pr-preview\/pr-42\/quickstart/);
      assert.doesNotMatch(out, /pr-preview\/pr-42\/other/);
      assert.doesNotMatch(out, /sitemap-index\.xml/);
      assert.doesNotMatch(out, /index,\s*follow/);
      assert.match(out, /<meta name="robots" content="noindex, nofollow">/);
      assert.match(out, /rel="stylesheet"/);
      assert.match(out, /rel="icon"/);
      assert.match(out, /rel="alternate"/);
      assert.match(out, /keep-comment\.example/);
      assert.match(out, /keep-template\.example/);
      assert.match(out, /keep-script\.example/);
    });
  });

  describe('stagePreviewBundle & validateSiteDirectory', () => {
    it('stages dist/, strips CNAME/.nojekyll/robots.txt/sitemaps, strips canonical & sitemap links, enforces noindex, and writes pr-metadata.json', () => {
      const distDir = path.join(tmpDir, 'dist');
      const outDir = path.join(tmpDir, 'bundle');

      writeFile(
        distDir,
        'index.html',
        '<html><head><title>Home</title><link rel="canonical" href="https://a2ui.org/pr-preview/pr-4055/"><link rel="sitemap" href="/pr-preview/pr-4055/sitemap-index.xml"></head><body></body></html>',
      );
      writeFile(
        distDir,
        'quickstart/index.html',
        '<html><head><meta name="robots" content="index, follow"><link href="https://a2ui.org/pr-preview/pr-4055/quickstart/" rel="canonical"/><title>Quickstart</title></head><body></body></html>',
      );
      writeFile(
        distDir,
        'actions/index.html',
        '<!doctype html><title>Redirecting</title><meta http-equiv="refresh" content="0;url=/pr-preview/pr-4055/concepts/actions-and-functions/"><meta name="robots" content="noindex"><link rel="canonical" href="https://a2ui.org/pr-preview/pr-4055/concepts/actions-and-functions/"><body></body>',
      );
      writeFile(distDir, 'CNAME', 'a2ui.org\n');
      writeFile(distDir, '.nojekyll', '');
      writeFile(distDir, 'robots.txt', 'User-agent: *\nAllow: /\n');
      writeFile(distDir, 'sitemap.xml', '<urlset/>');
      writeFile(distDir, 'sitemap.xml.gz', 'gz');
      writeFile(distDir, 'sitemap-index.xml', '<sitemapindex/>');
      writeFile(distDir, 'sitemap-0.xml', '<urlset/>');
      writeFile(distDir, 'nested/sitemap-extra.xml', '<urlset/>');

      const metadata = stagePreviewBundle({
        distDir,
        outDir,
        prNumber: '4055',
        headSha: SHA_A.toUpperCase(),
      });

      assert.deepEqual(metadata, {pr_number: 4055, head_sha: SHA_A});
      for (const removedRel of [
        'CNAME',
        '.nojekyll',
        'robots.txt',
        'sitemap.xml',
        'sitemap.xml.gz',
        'sitemap-index.xml',
        'sitemap-0.xml',
        'nested/sitemap-extra.xml',
      ]) {
        assert.equal(
          fs.existsSync(path.join(outDir, 'site', removedRel)),
          false,
          `Expected ${removedRel} to be stripped from staged preview`,
        );
      }

      for (const htmlRel of ['index.html', 'quickstart/index.html', 'actions/index.html']) {
        const stagedHtml = fs.readFileSync(path.join(outDir, 'site', htmlRel), 'utf8');
        assert.match(stagedHtml, /<meta name="robots" content="noindex, nofollow">/);
        assert.doesNotMatch(stagedHtml, /rel=["']?canonical["']?/i);
        assert.doesNotMatch(stagedHtml, /rel=["']?sitemap["']?/i);
        assert.doesNotMatch(stagedHtml, /index,\s*follow/i);
      }
      const stagedMeta = JSON.parse(fs.readFileSync(path.join(outDir, 'pr-metadata.json'), 'utf8'));
      assert.deepEqual(stagedMeta, {pr_number: 4055, head_sha: SHA_A});
    });

    it('rejects symbolic links and .git directories inside preview site', () => {
      const distDir = path.join(tmpDir, 'dist');
      writeFile(distDir, 'index.html', '<html><head></head></html>');
      fs.symlinkSync('/etc/passwd', path.join(distDir, 'escape.txt'));

      assert.throws(() => validateSiteDirectory(distDir), /Symbolic links are forbidden/);

      fs.unlinkSync(path.join(distDir, 'escape.txt'));
      fs.mkdirSync(path.join(distDir, '.git'));
      assert.throws(() => validateSiteDirectory(distDir), /Forbidden \.git entry/);
    });

    it('rejects bundles exceeding maxBytes', () => {
      const distDir = path.join(tmpDir, 'dist');
      writeFile(distDir, 'index.html', '<html><head></head><body>1234567890</body></html>');

      assert.throws(() => validateSiteDirectory(distDir, {maxBytes: 10}), /exceeds size limit/);
    });

    it('rejects empty or unsafe outDir paths (cwd, root, or distDir)', () => {
      const distDir = path.join(tmpDir, 'dist');
      writeFile(distDir, 'index.html', '<html><head></head></html>');

      assert.throws(
        () => stagePreviewBundle({distDir, outDir: '', prNumber: 1, headSha: SHA_A}),
        /outDir must be a non-empty path string/,
      );
      assert.throws(
        () => stagePreviewBundle({distDir, outDir: process.cwd(), prNumber: 1, headSha: SHA_A}),
        /Refusing to stage preview bundle into unsafe directory/,
      );
      assert.throws(
        () => stagePreviewBundle({distDir, outDir: '/', prNumber: 1, headSha: SHA_A}),
        /Refusing to stage preview bundle into unsafe directory/,
      );
      assert.throws(
        () => stagePreviewBundle({distDir, outDir: distDir, prNumber: 1, headSha: SHA_A}),
        /Refusing to stage preview bundle into unsafe directory/,
      );
      assert.throws(
        () => stagePreviewBundle({distDir, outDir: tmpDir, prNumber: 1, headSha: SHA_A}),
        /Refusing to stage preview bundle into unsafe directory/,
      );
      assert.equal(fs.existsSync(path.join(distDir, 'index.html')), true);
    });

    it('validates required CLI flags in runCli before resolving paths', () => {
      const distDir = path.join(tmpDir, 'dist');
      const outDir = path.join(tmpDir, 'bundle');
      writeFile(distDir, 'index.html', '<html><head></head></html>');

      assert.throws(
        () => runCli(['stage', '--dist', distDir, '--pr', '42', '--sha', SHA_A]),
        /Missing required flags/,
      );
      assert.throws(
        () => runCli(['stage', '--dist', distDir, '--out', '--pr', '42', '--sha', SHA_A]),
        /Missing required flags/,
      );
      assert.throws(
        () => runCli(['stage', '--dist', distDir, '--out', '   ', '--pr', '42', '--sha', SHA_A]),
        /Missing required flags/,
      );

      const meta = runCli([
        'stage',
        '--dist',
        distDir,
        '--out',
        outDir,
        '--pr',
        '42',
        '--sha',
        SHA_A,
      ]);
      assert.deepEqual(meta, {pr_number: 42, head_sha: SHA_A});
    });
  });

  describe('resolveWorkflowRunPr', () => {
    const forkPr = {
      number: 4055,
      state: 'open',
      head: {
        ref: 'docs/my-change',
        sha: SHA_A,
        repo: {owner: {login: 'contributor-fork'}},
      },
    };

    it('resolves fork PRs even when workflow_run.pull_requests is empty', () => {
      const result = resolveWorkflowRunPr({
        workflowRun: {
          id: 99,
          head_sha: SHA_A,
          head_branch: 'docs/my-change',
          head_repository: {owner: {login: 'contributor-fork'}},
          pull_requests: [],
        },
        openPrs: [forkPr],
        repoFullName: 'a2ui-project/a2ui',
      });

      assert.equal(result.pr?.number, 4055);
      assert.equal(result.stale, false);
    });

    it('marks build as stale if PR head moved to a newer commit', () => {
      const updatedPr = {
        ...forkPr,
        head: {...forkPr.head, sha: SHA_B},
      };
      const result = resolveWorkflowRunPr({
        workflowRun: {
          id: 99,
          head_sha: SHA_A,
          head_branch: 'docs/my-change',
          head_repository: {owner: {login: 'contributor-fork'}},
          pull_requests: [],
        },
        openPrs: [updatedPr],
        repoFullName: 'a2ui-project/a2ui',
      });

      assert.equal(result.pr?.number, 4055);
      assert.equal(result.stale, true);
      assert.equal(result.reason, 'stale_sha');
    });

    it('returns null PR when the PR was already closed', () => {
      const result = resolveWorkflowRunPr({
        workflowRun: {
          id: 99,
          head_sha: SHA_A,
          head_branch: 'docs/my-change',
          head_repository: {owner: {login: 'contributor-fork'}},
          pull_requests: [],
        },
        openPrs: [],
        repoFullName: 'a2ui-project/a2ui',
      });

      assert.equal(result.pr, null);
      assert.equal(result.reason, 'closed_or_not_found');
    });
  });

  describe('collectChangedPreviewLinks', () => {
    it('maps modified docs, landing page, and specification files to built routes', () => {
      const siteDir = path.join(tmpDir, 'site');
      writeFile(siteDir, 'index.html', '<html></html>');
      writeFile(siteDir, 'concepts/messages/index.html', '<html></html>');
      writeFile(siteDir, 'specification/v1.0-a2ui/index.html', '<html></html>');
      writeFile(siteDir, 'specification/v1.0/schemas/index.html', '<html></html>');

      const links = collectChangedPreviewLinks({
        prNumber: 4055,
        previewSiteDir: siteDir,
        prFiles: [
          {filename: 'docs/site/src/pages/index.astro', status: 'modified'},
          {filename: 'docs/site/src/content/docs/concepts/messages.mdx', status: 'modified'},
          {filename: 'specification/v1_0/docs/a2ui_protocol.md', status: 'modified'},
          {filename: 'specification/v1_0/json/server_to_client.json', status: 'modified'},
          {filename: 'docs/site/src/content/docs/missing-page.md', status: 'added'},
          {filename: 'docs/site/src/content/docs/concepts/deleted.md', status: 'removed'},
        ],
      });

      assert.deepEqual(links, [
        {route: '/', url: 'https://a2ui-project.github.io/a2ui/pr-preview/pr-4055/'},
        {
          route: '/concepts/messages/',
          url: 'https://a2ui-project.github.io/a2ui/pr-preview/pr-4055/concepts/messages/',
        },
        {
          route: '/specification/v1.0-a2ui/',
          url: 'https://a2ui-project.github.io/a2ui/pr-preview/pr-4055/specification/v1.0-a2ui/',
        },
        {
          route: '/specification/v1.0/schemas/',
          url: 'https://a2ui-project.github.io/a2ui/pr-preview/pr-4055/specification/v1.0/schemas/',
        },
      ]);
    });
  });

  describe('syncGhPagesPreviewTree & commitAndPushGhPages', () => {
    it('deploys active PR preview, keeps open PRs, prunes closed PRs, and makes the root preview-only', () => {
      const ghPagesDir = path.join(tmpDir, 'gh-pages');
      const newSiteDir = path.join(tmpDir, 'new-site');

      writeFile(ghPagesDir, 'CNAME', 'a2ui.org\n');
      writeFile(ghPagesDir, 'index.html', '<html>Production Root</html>');
      writeFile(ghPagesDir, 'quickstart/index.html', '<html>Old main site page</html>');
      writeFile(ghPagesDir, 'pr-preview/pr-100/index.html', '<html>Closed PR 100</html>');
      writeFile(ghPagesDir, 'pr-preview/pr-200/index.html', '<html>Open PR 200</html>');
      writeFile(newSiteDir, 'index.html', '<html><head></head><body>PR 300</body></html>');

      const result = syncGhPagesPreviewTree({
        ghPagesDir,
        openPrNumbers: [200, 300],
        deploy: {prNumber: 300, siteDir: newSiteDir},
      });

      assert.equal(result.deployedPrNumber, 300);
      assert.deepEqual(result.removedPrNumbers, [100]);
      // a2ui.org is served elsewhere: no CNAME, no old main-site copy, root redirects there.
      assert.equal(fs.existsSync(path.join(ghPagesDir, 'CNAME')), false);
      assert.equal(fs.existsSync(path.join(ghPagesDir, 'quickstart')), false);
      assert.match(
        fs.readFileSync(path.join(ghPagesDir, 'index.html'), 'utf8'),
        /http-equiv="refresh" content="0;url=https:\/\/a2ui\.org\/"/,
      );
      assert.equal(fs.existsSync(path.join(ghPagesDir, '.nojekyll')), true);
      assert.equal(fs.existsSync(path.join(ghPagesDir, 'pr-preview/pr-100')), false);
      assert.equal(fs.existsSync(path.join(ghPagesDir, 'pr-preview/pr-200/index.html')), true);
      assert.equal(fs.existsSync(path.join(ghPagesDir, 'pr-preview/pr-300/index.html')), true);
    });

    it('retries push on transient non-fast-forward conflict', () => {
      const ghPagesDir = path.join(tmpDir, 'gh-pages');
      const newSiteDir = path.join(tmpDir, 'new-site');
      fs.mkdirSync(ghPagesDir, {recursive: true});
      writeFile(newSiteDir, 'index.html', '<html><head></head><body>PR 300</body></html>');

      const calls = [];
      let pushCalls = 0;

      const execGit = args => {
        calls.push(args);
        if (args[0] === 'status') return 'A  pr-preview/pr-300/index.html\n';
        if (args[0] === 'push') {
          pushCalls++;
          if (pushCalls === 1) {
            throw new Error('! [rejected] HEAD -> gh-pages (fetch first)');
          }
        }
        return '';
      };

      const res = commitAndPushGhPages({
        ghPagesDir,
        openPrNumbers: [300],
        deploy: {prNumber: 300, headSha: SHA_A, siteDir: newSiteDir},
        execGit,
      });

      assert.equal(res.pushed, true);
      assert.equal(pushCalls, 2);
      assert.equal(
        calls.some(args => args[0] === 'fetch' && args[2] === 'gh-pages'),
        true,
      );
    });

    it('commits and pushes cleanly against a real git remote across deploy and full cleanup', () => {
      const remoteDir = path.join(tmpDir, 'remote.git');
      const ghPagesDir = path.join(tmpDir, 'gh-pages-clone');
      const siteDir = path.join(tmpDir, 'preview-site');

      execFileSync('git', ['init', '--bare', remoteDir]);
      execFileSync('git', ['init', '-b', 'gh-pages', ghPagesDir]);
      execFileSync('git', ['-C', ghPagesDir, 'config', 'user.name', 'Test']);
      execFileSync('git', ['-C', ghPagesDir, 'config', 'user.email', 'test@example.com']);
      execFileSync('git', ['-C', ghPagesDir, 'remote', 'add', 'origin', remoteDir]);

      writeFile(ghPagesDir, 'CNAME', 'a2ui.org\n');
      writeFile(ghPagesDir, '.nojekyll', '');
      writeFile(ghPagesDir, 'index.html', '<html>Main Site</html>');
      execFileSync('git', ['-C', ghPagesDir, 'add', '.']);
      execFileSync('git', ['-C', ghPagesDir, 'commit', '-m', 'Initial gh-pages']);
      execFileSync('git', ['-C', ghPagesDir, 'push', '-u', 'origin', 'gh-pages']);

      // 1. The first run removes the old main site and CNAME and writes the root redirect
      const rootRes = commitAndPushGhPages({ghPagesDir, openPrNumbers: []});
      assert.equal(rootRes.pushed, true);

      // 1b. Running again with nothing to change is a clean no-op
      const noopRes = commitAndPushGhPages({ghPagesDir, openPrNumbers: []});
      assert.equal(noopRes.pushed, false);

      // 2. Deploy PR #42
      writeFile(siteDir, 'index.html', '<html><head></head><body>PR 42</body></html>');
      const deployRes = commitAndPushGhPages({
        ghPagesDir,
        openPrNumbers: [42],
        deploy: {prNumber: 42, headSha: SHA_A, siteDir},
      });
      assert.equal(deployRes.pushed, true);
      assert.equal(deployRes.deployedPrNumber, 42);

      // 3. Re-running with identical content is a clean no-op
      const idempotentRes = commitAndPushGhPages({
        ghPagesDir,
        openPrNumbers: [42],
        deploy: {prNumber: 42, headSha: SHA_A, siteDir},
      });
      assert.equal(idempotentRes.pushed, false);

      // 4. Close PR #42 -> pr-preview/ removed from remote; the root redirect remains
      const cleanupRes = commitAndPushGhPages({ghPagesDir, openPrNumbers: []});
      assert.equal(cleanupRes.pushed, true);
      assert.deepEqual(cleanupRes.removedPrNumbers, [42]);

      const remoteTree = execFileSync(
        'git',
        ['--git-dir', remoteDir, 'ls-tree', '-r', 'gh-pages'],
        {
          encoding: 'utf8',
        },
      );
      assert.doesNotMatch(remoteTree, /\bCNAME\b/);
      assert.match(remoteTree, /\bindex\.html\b/);
      assert.match(remoteTree, /\.nojekyll/);
      assert.doesNotMatch(remoteTree, /pr-preview/);
    });
  });

  describe('reconcileDocsSitePreviews end-to-end orchestration', () => {
    it('deploys fork PR bundle, updates sticky comment, and marks closed PR comment removed', async () => {
      const ghPagesDir = path.join(tmpDir, 'gh-pages');
      const distDir = path.join(tmpDir, 'dist');
      const bundleDir = path.join(tmpDir, 'bundle');

      writeFile(ghPagesDir, 'pr-preview/pr-101/index.html', '<html>Old Closed PR</html>');
      writeFile(distDir, 'index.html', '<html><head></head><body>Landing</body></html>');
      writeFile(
        distDir,
        'quickstart/index.html',
        '<html><head></head><body>Quickstart</body></html>',
      );

      stagePreviewBundle({distDir, outDir: bundleDir, prNumber: 4055, headSha: SHA_A});

      const commentsByIssue = new Map([
        [
          101,
          [
            {
              id: 77,
              user: {login: 'github-actions[bot]', type: 'Bot'},
              body: formatActivePreviewComment({prNumber: 101, headSha: SHA_B}),
            },
          ],
        ],
        [4055, []],
      ]);
      const createdComments = [];
      const updatedComments = [];

      const paginatedEndpoints = [];
      const github = {
        paginate: async (fn, params) => {
          paginatedEndpoints.push(fn);
          return fn(params).then(r => r.data);
        },
        rest: {
          pulls: {
            list: async () => ({
              data: [
                {
                  number: 4055,
                  state: 'open',
                  head: {
                    ref: 'feat/docs-preview',
                    sha: SHA_A,
                    repo: {owner: {login: 'abdallahshaban557'}},
                  },
                },
              ],
            }),
            listFiles: async () => ({
              data: [{filename: 'docs/site/src/content/docs/quickstart.md', status: 'modified'}],
            }),
          },
          issues: {
            listComments: async ({issue_number}) => ({
              data: commentsByIssue.get(issue_number) || [],
            }),
            createComment: async ({issue_number, body}) => {
              createdComments.push({issue_number, body});
              return {data: {id: 88}};
            },
            updateComment: async ({comment_id, body}) => {
              updatedComments.push({comment_id, body});
              return {data: {id: comment_id}};
            },
          },
        },
      };

      const context = {
        eventName: 'workflow_run',
        repo: {owner: 'a2ui-project', repo: 'a2ui'},
        payload: {
          workflow_run: {
            id: 555,
            head_sha: SHA_A,
            head_branch: 'feat/docs-preview',
            head_repository: {owner: {login: 'abdallahshaban557'}},
            html_url: 'https://github.com/a2ui-project/a2ui/actions/runs/555',
            pull_requests: [],
          },
        },
      };

      const execGit = args => {
        if (args[0] === 'status') return 'M  pr-preview\n';
        return '';
      };

      const result = await reconcileDocsSitePreviews({
        github,
        context,
        ghPagesDir,
        bundleDir,
        execGit,
      });

      assert.equal(result.pushed, true);
      assert.equal(result.deployedPrNumber, 4055);
      assert.deepEqual(result.removedPrNumbers, [101]);
      assert.equal(paginatedEndpoints.includes(github.rest.pulls.listFiles), true);

      assert.equal(createdComments.length, 1);
      assert.equal(createdComments[0].issue_number, 4055);
      assert.match(createdComments[0].body, new RegExp(PREVIEW_COMMENT_MARKER));
      assert.match(
        createdComments[0].body,
        /https:\/\/a2ui-project\.github\.io\/a2ui\/pr-preview\/pr-4055\//,
      );
      assert.match(
        createdComments[0].body,
        /https:\/\/a2ui-project\.github\.io\/a2ui\/pr-preview\/pr-4055\/quickstart\//,
      );

      assert.equal(updatedComments.length, 1);
      assert.equal(updatedComments[0].comment_id, 77);
      assert.equal(updatedComments[0].body, formatRemovedPreviewComment({prNumber: 101}));
    });

    it('rejects spoofed pr-metadata.json that mismatches GitHub API PR number', async () => {
      const ghPagesDir = path.join(tmpDir, 'gh-pages');
      const distDir = path.join(tmpDir, 'dist');
      const bundleDir = path.join(tmpDir, 'bundle');
      fs.mkdirSync(ghPagesDir, {recursive: true});
      writeFile(distDir, 'index.html', '<html><head></head></html>');

      // Attacker stages PR #9999 inside PR #4055's build
      stagePreviewBundle({distDir, outDir: bundleDir, prNumber: 9999, headSha: SHA_A});

      const paginatedEndpoints = [];
      const github = {
        paginate: async (fn, params) => {
          paginatedEndpoints.push(fn);
          return fn(params).then(r => r.data);
        },
        rest: {
          pulls: {
            list: async () => ({
              data: [
                {
                  number: 4055,
                  state: 'open',
                  head: {ref: 'evil', sha: SHA_A, repo: {owner: {login: 'attacker'}}},
                },
              ],
            }),
          },
        },
      };

      const context = {
        eventName: 'workflow_run',
        repo: {owner: 'a2ui-project', repo: 'a2ui'},
        payload: {
          workflow_run: {
            id: 666,
            head_sha: SHA_A,
            head_branch: 'evil',
            head_repository: {owner: {login: 'attacker'}},
            pull_requests: [],
          },
        },
      };

      await assert.rejects(
        () =>
          reconcileDocsSitePreviews({
            github,
            context,
            ghPagesDir,
            bundleDir,
            execGit: () => '',
          }),
        /does not match authoritative open PR/,
      );
    });

    it('prunes stale open PR previews, uses distinct stale comments/commit messages, and keeps actively deploying PRs', async () => {
      const ghPagesDir = path.join(tmpDir, 'gh-pages');
      const distDir = path.join(tmpDir, 'dist');
      const bundleDir = path.join(tmpDir, 'bundle');
      const now = new Date('2026-12-11T00:00:00Z');

      writeFile(ghPagesDir, 'pr-preview/pr-101/index.html', '<html>Closed PR</html>');
      writeFile(ghPagesDir, 'pr-preview/pr-202/index.html', '<html>Stale Open PR</html>');
      writeFile(ghPagesDir, 'pr-preview/pr-303/index.html', '<html>Active Open PR</html>');
      writeFile(distDir, 'index.html', '<html><head></head><body>Deploying Stale PR</body></html>');
      stagePreviewBundle({distDir, outDir: bundleDir, prNumber: 404, headSha: SHA_A});

      const commentsByIssue = new Map([
        [
          101,
          [
            {
              id: 11,
              user: {login: 'github-actions[bot]', type: 'Bot'},
              body: formatActivePreviewComment({prNumber: 101, headSha: SHA_B}),
            },
          ],
        ],
        [
          202,
          [
            {
              id: 22,
              user: {login: 'github-actions[bot]', type: 'Bot'},
              body: formatActivePreviewComment({prNumber: 202, headSha: SHA_B}),
            },
          ],
        ],
        [404, []],
      ]);
      const updatedComments = [];
      const commitMessages = [];

      const github = {
        paginate: async (fn, params) => fn(params).then(r => r.data),
        rest: {
          pulls: {
            list: async () => ({
              data: [
                {number: 202, state: 'open', updated_at: '2026-11-01T00:00:00Z'},
                {number: 303, state: 'open', updated_at: '2026-12-01T00:00:00Z'},
                {
                  number: 404,
                  state: 'open',
                  updated_at: '2026-10-01T00:00:00Z',
                  head: {ref: 'rerun', sha: SHA_A, repo: {owner: {login: 'contrib'}}},
                },
              ],
            }),
            listFiles: async () => ({data: []}),
          },
          issues: {
            listComments: async ({issue_number}) => ({
              data: commentsByIssue.get(issue_number) || [],
            }),
            createComment: async () => ({data: {id: 44}}),
            updateComment: async ({comment_id, body}) => {
              updatedComments.push({comment_id, body});
              return {data: {id: comment_id}};
            },
          },
        },
      };

      const context = {
        eventName: 'workflow_run',
        repo: {owner: 'a2ui-project', repo: 'a2ui'},
        payload: {
          workflow_run: {
            id: 777,
            head_sha: SHA_A,
            head_branch: 'rerun',
            head_repository: {owner: {login: 'contrib'}},
            html_url: 'https://github.com/a2ui-project/a2ui/actions/runs/777',
            pull_requests: [],
          },
        },
      };

      const execGit = args => {
        if (args[0] === 'status') return 'M  pr-preview\n';
        if (args[0] === 'commit') commitMessages.push(args[2]);
        return '';
      };

      const result = await reconcileDocsSitePreviews({
        github,
        context,
        ghPagesDir,
        bundleDir,
        execGit,
        now,
      });

      assert.equal(result.deployedPrNumber, 404);
      assert.deepEqual(result.removedPrNumbers, [101, 202]);
      assert.deepEqual(result.closedRemovedPrNumbers, [101]);
      assert.deepEqual(result.staleRemovedPrNumbers, [202]);
      assert.equal(fs.existsSync(path.join(ghPagesDir, 'pr-preview/pr-101')), false);
      assert.equal(fs.existsSync(path.join(ghPagesDir, 'pr-preview/pr-202')), false);
      assert.equal(fs.existsSync(path.join(ghPagesDir, 'pr-preview/pr-303/index.html')), true);
      assert.equal(fs.existsSync(path.join(ghPagesDir, 'pr-preview/pr-404/index.html')), true);
      assert.match(commitMessages[0], /prune closed PR previews \(#101\)/);
      assert.match(commitMessages[0], /prune stale PR previews \(#202\)/);

      assert.equal(updatedComments.length, 2);
      assert.deepEqual(updatedComments[0], {
        comment_id: 11,
        body: formatRemovedPreviewComment({prNumber: 101, reason: 'closed'}),
      });
      assert.deepEqual(updatedComments[1], {
        comment_id: 22,
        body: formatRemovedPreviewComment({
          prNumber: 202,
          reason: 'stale',
          staleAfterDays: DEFAULT_STALE_PREVIEW_DAYS,
        }),
      });
      assert.match(updatedComments[1].body, /30 days of inactivity/);
      assert.match(updatedComments[1].body, /Pushing a new commit/);
    });
  });

  describe('partitionActiveOpenPrs', () => {
    const now = new Date('2026-12-11T00:00:00Z');

    it('partitions stale vs active PRs, keeps exact 30-day boundary and missing/invalid timestamps active', () => {
      const openPrs = [
        {number: 10, updated_at: '2026-11-10T23:59:59Z'}, // 30d + 1s -> stale
        {number: 20, updated_at: '2026-11-11T00:00:00Z'}, // exact 30d -> active
        {number: 30, updated_at: '2026-12-10T00:00:00Z'}, // 1d -> active
        {number: 40}, // missing updated_at -> active
        {number: 50, updated_at: 'not-a-date'}, // invalid updated_at -> active
      ];

      const result = partitionActiveOpenPrs(openPrs, {now});
      assert.deepEqual(result.activePrNumbers, [20, 30, 40, 50]);
      assert.deepEqual(result.stalePrNumbers, [10]);

      const numericNow = partitionActiveOpenPrs(openPrs, {now: now.getTime()});
      assert.deepEqual(numericNow, result);

      const stringDays = partitionActiveOpenPrs(openPrs, {now, staleAfterDays: '30'});
      assert.deepEqual(stringDays, result);
    });

    it('reflects numeric, string, or disabled staleAfterDays in preview comments', () => {
      const custom = formatActivePreviewComment({
        prNumber: 42,
        headSha: SHA_A,
        staleAfterDays: '14',
      });
      assert.match(custom, /when the PR closes or after 14 days of inactivity\./);

      const removed = formatRemovedPreviewComment({
        prNumber: 42,
        reason: 'stale',
        staleAfterDays: '14',
      });
      assert.match(removed, /after 14 days of inactivity/);

      const disabled = formatActivePreviewComment({
        prNumber: 42,
        headSha: SHA_A,
        staleAfterDays: null,
      });
      assert.match(disabled, /when the PR closes\./);
      assert.doesNotMatch(disabled, /days of inactivity/);
    });

    it('keeps keepPrNumber active even when stale, and disables staleness when staleAfterDays is null', () => {
      const openPrs = [
        {number: 10, updated_at: '2026-09-01T00:00:00Z'},
        {number: 20, updated_at: '2026-09-01T00:00:00Z'},
      ];

      const kept = partitionActiveOpenPrs(openPrs, {now, keepPrNumber: 10});
      assert.deepEqual(kept.activePrNumbers, [10]);
      assert.deepEqual(kept.stalePrNumbers, [20]);

      const disabled = partitionActiveOpenPrs(openPrs, {now, staleAfterDays: null});
      assert.deepEqual(disabled.activePrNumbers, [10, 20]);
      assert.deepEqual(disabled.stalePrNumbers, []);
    });
  });

  describe('prunePreviewDirectory, reconcileMainSitePreviews & notifyRemovedPreviews', () => {
    const now = new Date('2026-12-11T00:00:00Z');

    it('prunes closed and stale directories from siteDir without creating .nojekyll and removes empty pr-preview/', () => {
      const siteDir = path.join(tmpDir, 'dist');
      writeFile(siteDir, 'index.html', '<html>Main Site</html>');
      writeFile(siteDir, 'pr-preview/pr-10/index.html', '<html>Closed</html>');
      writeFile(siteDir, 'pr-preview/pr-20/index.html', '<html>Stale</html>');
      writeFile(siteDir, 'pr-preview/pr-30/index.html', '<html>Active</html>');

      const partial = prunePreviewDirectory({
        siteDir,
        openPrs: [
          {number: 20, updated_at: '2026-10-01T00:00:00Z'},
          {number: 30, updated_at: '2026-12-05T00:00:00Z'},
        ],
        now,
      });

      assert.deepEqual(partial, {
        removedPrNumbers: [10, 20],
        closedRemovedPrNumbers: [10],
        staleRemovedPrNumbers: [20],
      });
      assert.equal(fs.existsSync(path.join(siteDir, '.nojekyll')), false);
      assert.equal(fs.existsSync(path.join(siteDir, 'pr-preview/pr-10')), false);
      assert.equal(fs.existsSync(path.join(siteDir, 'pr-preview/pr-20')), false);
      assert.equal(fs.existsSync(path.join(siteDir, 'pr-preview/pr-30/index.html')), true);

      const full = prunePreviewDirectory({siteDir, openPrs: [], now});
      assert.deepEqual(full, {
        removedPrNumbers: [30],
        closedRemovedPrNumbers: [30],
        staleRemovedPrNumbers: [],
      });
      assert.equal(fs.existsSync(path.join(siteDir, 'pr-preview')), false);
      assert.equal(fs.existsSync(path.join(siteDir, 'index.html')), true);
    });

    it('skips GitHub API calls when pr-preview/ is absent in reconcileMainSitePreviews', async () => {
      const siteDir = path.join(tmpDir, 'dist');
      writeFile(siteDir, 'index.html', '<html>Main Site</html>');
      let apiCalls = 0;

      const github = {
        paginate: async () => {
          apiCalls++;
          return [];
        },
        rest: {pulls: {list: async () => ({data: []})}},
      };

      const result = await reconcileMainSitePreviews({
        github,
        context: {repo: {owner: 'a2ui-project', repo: 'a2ui'}},
        siteDir,
        now,
      });

      assert.equal(apiCalls, 0);
      assert.deepEqual(result, {
        removedPrNumbers: [],
        closedRemovedPrNumbers: [],
        staleRemovedPrNumbers: [],
      });

      await assert.rejects(
        () =>
          reconcileMainSitePreviews({
            github,
            context: {repo: {owner: 'a2ui-project', repo: 'a2ui'}},
            siteDir: '',
            now,
          }),
        /siteDir must be a non-empty path string/,
      );
    });

    it('fails open without deleting previews when pulls.list throws in reconcileMainSitePreviews', async () => {
      const siteDir = path.join(tmpDir, 'dist');
      writeFile(siteDir, 'pr-preview/pr-55/index.html', '<html>Keep Me</html>');

      const github = {
        paginate: async () => {
          throw new Error('GitHub API 503 Service Unavailable');
        },
        rest: {pulls: {list: async () => ({data: []})}},
      };

      const result = await reconcileMainSitePreviews({
        github,
        context: {repo: {owner: 'a2ui-project', repo: 'a2ui'}},
        siteDir,
        now,
      });

      assert.deepEqual(result, {
        removedPrNumbers: [],
        closedRemovedPrNumbers: [],
        staleRemovedPrNumbers: [],
      });
      assert.equal(fs.existsSync(path.join(siteDir, 'pr-preview/pr-55/index.html')), true);
    });

    it('isolates per-PR comment failures in notifyRemovedPreviews and handles JSON handoff from reconcileMainSitePreviews', async () => {
      const siteDir = path.join(tmpDir, 'dist');
      writeFile(siteDir, 'pr-preview/pr-10/index.html', '<html>Closed 10</html>');
      writeFile(siteDir, 'pr-preview/pr-11/index.html', '<html>Closed 11</html>');
      writeFile(siteDir, 'pr-preview/pr-20/index.html', '<html>Stale 20</html>');

      const commentsByIssue = new Map([
        [
          10,
          [
            {
              id: 100,
              user: {login: 'github-actions[bot]', type: 'Bot'},
              body: formatActivePreviewComment({prNumber: 10, headSha: SHA_A}),
            },
          ],
        ],
        [
          11,
          [
            {
              id: 110,
              user: {login: 'github-actions[bot]', type: 'Bot'},
              body: formatActivePreviewComment({prNumber: 11, headSha: SHA_A}),
            },
          ],
        ],
        [
          20,
          [
            {
              id: 200,
              user: {login: 'github-actions[bot]', type: 'Bot'},
              body: formatActivePreviewComment({prNumber: 20, headSha: SHA_A}),
            },
          ],
        ],
      ]);
      const updated = [];

      const github = {
        paginate: async (fn, params) => fn(params).then(r => r.data),
        rest: {
          pulls: {
            list: async () => ({
              data: [{number: 20, state: 'open', updated_at: '2026-10-01T00:00:00Z'}],
            }),
          },
          issues: {
            listComments: async ({issue_number}) => {
              if (issue_number === 10) {
                throw new Error('403 Resource not accessible');
              }
              return {data: commentsByIssue.get(issue_number) || []};
            },
            updateComment: async ({comment_id, body}) => {
              updated.push({comment_id, body});
              return {data: {id: comment_id}};
            },
          },
        },
      };

      const pruned = await reconcileMainSitePreviews({
        github,
        context: {repo: {owner: 'a2ui-project', repo: 'a2ui'}},
        siteDir,
        now,
      });

      // Mirror docs.yml job-output JSON serialization handoff.
      const closedJson = JSON.stringify(pruned.closedRemovedPrNumbers);
      const staleJson = JSON.stringify(pruned.staleRemovedPrNumbers);
      assert.equal(pruned.removedPrNumbers.length > 0, true);

      await notifyRemovedPreviews({
        github,
        owner: 'a2ui-project',
        repo: 'a2ui',
        closedRemovedPrNumbers: JSON.parse(closedJson),
        staleRemovedPrNumbers: JSON.parse(staleJson),
      });

      assert.equal(updated.length, 2);
      assert.deepEqual(updated[0], {
        comment_id: 110,
        body: formatRemovedPreviewComment({prNumber: 11, reason: 'closed'}),
      });
      assert.deepEqual(updated[1], {
        comment_id: 200,
        body: formatRemovedPreviewComment({prNumber: 20, reason: 'stale'}),
      });
    });
  });
});

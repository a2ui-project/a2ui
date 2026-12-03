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

// Privileged PR comment poster for `.github/workflows/api_surface_comment.yml`.
//
// Security boundary: this module is checked out exclusively from `main` by the
// privileged `workflow_run` workflow. It reads only bounded regular files from
// the uploaded artifact directory, verifies `workflow_id` and pull-request
// identity directly via `github.rest.pulls.get`, validates and sanitizes the
// `api-surface.json` payload, and caps the rendered comment under GitHub's
// 65,536-character limit.

import fs from 'node:fs';
import path from 'node:path';

export const MARKER = '<!-- a2ui-api-surface-advisory -->';
export const MAX_REPORT_BYTES = 512 * 1024;
export const MAX_PACKAGES = 20;
export const MAX_ITEMS_PER_SECTION = 25;
export const MAX_COMMENT_CHARS = 60000;

const VALID_STATUSES = new Set(['ok', 'unavailable']);
const VALID_REASONS = new Set([null, 'ecosystem_not_supported', 'anchor_build_failed']);
const VALID_BREAKING = new Set([true, false, 'unknown']);
const VALID_KINDS = new Set([
  'class',
  'interface',
  'enum',
  'enum_member',
  'function',
  'method',
  'property',
  'type',
  'const',
  'variable',
  'export',
]);
const PKG_RE = /^[A-Za-z0-9._/@-]{1,80}$/;
const PATH_RE = /^[A-Za-z0-9._/@-]{1,200}$/;

/**
 * Normalizes a reported API symbol kind against the allowlist.
 *
 * @param {unknown} value - Raw symbol kind from `api-surface.json`.
 * @return {string} Validated symbol kind or `'symbol'`.
 */
export function sanitizeKind(value) {
  return VALID_KINDS.has(value) ? value : 'symbol';
}

/**
 * Strips newlines, Markdown link delimiters, and `@` mentions from text.
 *
 * @param {unknown} value - Untrusted text field from `api-surface.json`.
 * @param {number} [maxLen] - Maximum permitted character length.
 * @return {string} Sanitized single-line inline string.
 */
export function sanitizeInline(value, maxLen = 140) {
  const raw = String(value ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[`<>[\]()]/g, '')
    .replace(/@/g, '')
    .trim();
  return raw.length > maxLen ? `${raw.slice(0, maxLen - 3)}...` : raw;
}

/**
 * Reads an artifact file safely, rejecting symlinks and oversized payloads.
 *
 * @param {string} dir - Artifact download directory.
 * @param {string} filename - File name relative to `dir`.
 * @param {number} maxBytes - Maximum permitted byte size.
 * @return {string | null} File contents or `null` when absent.
 */
export function readRegularFile(dir, filename, maxBytes) {
  const rootStat = fs.lstatSync(dir);
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    throw new Error('Artifact directory must be a regular directory');
  }
  const full = path.join(dir, filename);
  if (!fs.existsSync(full)) {
    return null;
  }
  const stat = fs.lstatSync(full);
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new Error(`Artifact entry ${filename} must be a regular file`);
  }
  if (stat.size > maxBytes) {
    throw new Error(`Artifact entry ${filename} exceeds size limit`);
  }
  return fs.readFileSync(full, 'utf8');
}

/**
 * Validates and sanitizes an `api-surface.json` payload.
 *
 * @param {unknown} data - Parsed JSON report object.
 * @return {Array<object>} Normalized and sanitized package reports.
 */
export function validateReport(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error('api-surface.json must be a JSON object');
  }
  if (data.schema_version !== 1 || !Array.isArray(data.packages)) {
    throw new Error('api-surface.json lacks schema_version=1 or packages array');
  }
  if (data.packages.length > MAX_PACKAGES) {
    throw new Error(`Too many packages in report (${data.packages.length})`);
  }
  return data.packages.map(pkg => {
    if (!pkg || typeof pkg !== 'object' || !PKG_RE.test(String(pkg.package || ''))) {
      throw new Error('Invalid package identifier in api-surface.json');
    }
    if (!VALID_STATUSES.has(pkg.status)) {
      throw new Error(`Invalid status for ${pkg.package}`);
    }
    const reason = pkg.reason === undefined ? null : pkg.reason;
    if (!VALID_REASONS.has(reason)) {
      throw new Error(`Invalid reason for ${pkg.package}`);
    }
    const removed = Array.isArray(pkg.removed)
      ? pkg.removed.slice(0, MAX_ITEMS_PER_SECTION).map(item => ({
          symbol: sanitizeInline(item?.symbol),
          kind: sanitizeKind(item?.kind),
        }))
      : [];
    const changed = Array.isArray(pkg.changed)
      ? pkg.changed.slice(0, MAX_ITEMS_PER_SECTION).map(item => {
          const breaking = VALID_BREAKING.has(item?.breaking) ? item.breaking : 'unknown';
          return {
            symbol: sanitizeInline(item?.symbol),
            kind: sanitizeKind(item?.kind),
            breaking,
            before: sanitizeInline(item?.before, 160),
            after: sanitizeInline(item?.after, 160),
          };
        })
      : [];
    const added = Array.isArray(pkg.added)
      ? pkg.added.slice(0, MAX_ITEMS_PER_SECTION).map(item => ({
          symbol: sanitizeInline(item?.symbol),
          kind: sanitizeKind(item?.kind),
        }))
      : [];
    const approx = Array.isArray(pkg.public_files_changed_approx)
      ? pkg.public_files_changed_approx
          .slice(0, MAX_ITEMS_PER_SECTION)
          .map(p => String(p || ''))
          .filter(p => PATH_RE.test(p))
      : [];
    return {
      package: String(pkg.package),
      status: pkg.status,
      reason,
      removed,
      changed,
      added,
      removedTotal: Array.isArray(pkg.removed) ? pkg.removed.length : 0,
      changedTotal: Array.isArray(pkg.changed) ? pkg.changed.length : 0,
      addedTotal: Array.isArray(pkg.added) ? pkg.added.length : 0,
      publicFiles: approx,
    };
  });
}

/**
 * Fetches `pullNumber` directly and validates repo, state, branch, and head SHA.
 *
 * @param {object} github - Authenticated Octokit REST client.
 * @param {object} workflowRun - GitHub Actions `workflow_run` event payload.
 * @param {string} owner - Target repository owner.
 * @param {string} repo - Target repository name.
 * @param {number} pullNumber - PR number parsed from `pr-number` artifact.
 * @return {Promise<{status: string, pr: object | null}>} Resolution outcome.
 */
export async function resolveAndVerifyPullRequest(github, workflowRun, owner, repo, pullNumber) {
  let pr;
  try {
    const resp = await github.rest.pulls.get({
      owner,
      repo,
      pull_number: pullNumber,
    });
    pr = resp.data;
  } catch (error) {
    if (error?.status === 404) {
      return {status: 'not_found', pr: null};
    }
    throw error;
  }
  if (!pr || pr.state !== 'open') {
    return {status: 'closed', pr: null};
  }
  const baseRepo = pr.base?.repo?.full_name;
  if (baseRepo !== `${owner}/${repo}`) {
    throw new Error(`Pull request #${pullNumber} targets unexpected repo "${baseRepo}"`);
  }
  const refPrs = Array.isArray(workflowRun.pull_requests) ? workflowRun.pull_requests : [];
  if (refPrs.length > 0) {
    const matchesRunPr = refPrs.some(refPr => {
      const refBase = refPr.base?.repo?.full_name;
      return refPr.number === pr.number && (!refBase || refBase === `${owner}/${repo}`);
    });
    if (!matchesRunPr) {
      throw new Error(
        `Artifact pr-number (#${pullNumber}) is absent from workflow_run.pull_requests`,
      );
    }
  }
  const wfHeadRepo = workflowRun.head_repository?.full_name;
  const prHeadRepo = pr.head?.repo?.full_name;
  if (wfHeadRepo && prHeadRepo && wfHeadRepo !== prHeadRepo) {
    throw new Error(`Head repo mismatch for #${pullNumber}: ${prHeadRepo} vs ${wfHeadRepo}`);
  }
  const wfBranch = workflowRun.head_branch;
  const prBranch = pr.head?.ref;
  if (wfBranch && prBranch && wfBranch !== prBranch) {
    throw new Error(`Head branch mismatch for #${pullNumber}: ${prBranch} vs ${wfBranch}`);
  }
  const runSha = String(workflowRun.head_sha || '').toLowerCase();
  const prSha = String(pr.head?.sha || '').toLowerCase();
  if (!runSha || !prSha || runSha !== prSha) {
    return {status: 'stale', pr};
  }
  return {status: 'ok', pr};
}

function renderPackageSection(pkg) {
  if (pkg.status === 'unavailable') {
    const lines = [`#### \`${pkg.package}\``, `- Static API diff unavailable (\`${pkg.reason}\`).`];
    if (pkg.publicFiles.length > 0) {
      lines.push(`- Changed public files: ${pkg.publicFiles.map(f => `\`${f}\``).join(', ')}`);
    }
    return {hasBreaking: false, text: lines.join('\n')};
  }
  if (pkg.removed.length === 0 && pkg.changed.length === 0 && pkg.added.length === 0) {
    return null;
  }
  let hasBreaking = false;
  const lines = [`#### \`${pkg.package}\``];
  for (const item of pkg.removed) {
    hasBreaking = true;
    lines.push(`- **Removed** \`${item.symbol}\` (${item.kind})`);
  }
  if (pkg.removedTotal > pkg.removed.length) {
    lines.push(`- ...and ${pkg.removedTotal - pkg.removed.length} more removed`);
  }
  for (const item of pkg.changed) {
    if (item.breaking === true) hasBreaking = true;
    const badge =
      item.breaking === true
        ? '**Breaking change**'
        : item.breaking === 'unknown'
          ? '**Review needed**'
          : 'Non-breaking change';
    lines.push(`- ${badge} \`${item.symbol}\` (${item.kind})`);
  }
  if (pkg.changedTotal > pkg.changed.length) {
    lines.push(`- ...and ${pkg.changedTotal - pkg.changed.length} more changed`);
  }
  for (const item of pkg.added) {
    lines.push(`- Added \`${item.symbol}\` (${item.kind})`);
  }
  if (pkg.addedTotal > pkg.added.length) {
    lines.push(`- ...and ${pkg.addedTotal - pkg.added.length} more added`);
  }
  return {hasBreaking, text: lines.join('\n')};
}

/**
 * Renders the advisory sticky Markdown comment, bounded within `maxChars`.
 *
 * @param {Array<object>} packages - Sanitized package reports.
 * @param {string} headSha - Head commit SHA inspected.
 * @param {number} [maxChars] - Maximum comment length under GitHub's 65,536-char cap.
 * @return {{hasFindings: boolean, body: string}} Comment render outcome.
 */
export function renderComment(packages, headSha, maxChars = MAX_COMMENT_CHARS) {
  const shortSha = String(headSha || '').slice(0, 7);
  let hasBreaking = false;
  const sections = [];

  for (const pkg of packages) {
    const rendered = renderPackageSection(pkg);
    if (!rendered) continue;
    if (rendered.hasBreaking) hasBreaking = true;
    sections.push(rendered.text);
  }

  if (sections.length === 0) {
    return {
      hasFindings: false,
      body: [
        MARKER,
        '### Public API Surface Summary (Advisory)',
        '',
        `No public API surface changes detected at commit \`${shortSha}\`.`,
      ].join('\n'),
    };
  }

  const header = [MARKER, '### Public API Surface Summary (Advisory)'];
  if (hasBreaking) {
    header.push(
      '',
      'Potential breaking public API changes were detected. If intentional, add `!` to the PR title and include a `BREAKING CHANGE:` footer in the description.',
    );
  }
  const footer = `<sub>Advisory check at commit \`${shortSha}\`.</sub>`;
  const fullBody = [...header, '', ...sections, '', footer].join('\n');
  if (fullBody.length <= maxChars) {
    return {hasFindings: true, body: fullBody};
  }

  const truncNote =
    '\n\n*(Output truncated to stay within GitHub comment size limits; inspect the workflow artifact for the full report.)*';
  const reserve = truncNote.length + footer.length + 2;
  const budget = Math.max(0, maxChars - reserve);
  const rawPrefix = [...header, '', ...sections].join('\n').slice(0, budget);
  const lastNewline = rawPrefix.lastIndexOf('\n');
  const trimmedPrefix = lastNewline > 0 ? rawPrefix.slice(0, lastNewline) : rawPrefix;
  return {
    hasFindings: true,
    body: `${trimmedPrefix}${truncNote}\n\n${footer}`,
  };
}

/**
 * Validates the `workflow_run` artifact and creates or updates the sticky comment.
 *
 * @param {object} params - Handler arguments supplied by `actions/github-script`.
 * @param {object} params.github - Authenticated Octokit REST client.
 * @param {object} params.context - GitHub Actions workflow context.
 * @param {object} params.core - GitHub Actions `@actions/core` logger.
 * @param {string} params.reportDir - Downloaded artifact directory path.
 * @return {Promise<void>}
 */
export default async function postApiSurfaceAdvisoryComment({github, context, core, reportDir}) {
  const {owner, repo} = context.repo;
  const workflowRun = context.payload.workflow_run;
  if (!workflowRun || workflowRun.conclusion !== 'success') {
    core.info('Workflow run did not succeed; skipping comment.');
    return;
  }

  const expectedWf = await github.rest.actions.getWorkflow({
    owner,
    repo,
    workflow_id: 'api_surface.yml',
  });
  if (workflowRun.workflow_id !== expectedWf.data.id) {
    throw new Error(
      `Unexpected workflow_id ${workflowRun.workflow_id} (expected ${expectedWf.data.id})`,
    );
  }

  const rawPr = readRegularFile(reportDir, 'pr-number', 64);
  const rawReport = readRegularFile(reportDir, 'api-surface.json', MAX_REPORT_BYTES);
  if (!rawPr || !rawReport) {
    core.info('Artifact is missing pr-number or api-surface.json; skipping comment.');
    return;
  }
  const trimmedPr = rawPr.trim();
  if (!/^[1-9]\d*$/.test(trimmedPr)) {
    throw new Error(`Invalid pr-number artifact value: ${trimmedPr}`);
  }
  const artifactPrNumber = Number.parseInt(trimmedPr, 10);

  const verification = await resolveAndVerifyPullRequest(
    github,
    workflowRun,
    owner,
    repo,
    artifactPrNumber,
  );
  if (verification.status === 'not_found' || verification.status === 'closed') {
    core.info('Pull request is no longer open; skipping comment.');
    return;
  }
  const matchedPr = verification.pr;
  const runSha = String(workflowRun.head_sha || '').toLowerCase();
  if (verification.status === 'stale') {
    const prSha = String(matchedPr?.head?.sha || '').toLowerCase();
    core.info(`Skipping stale run ${runSha.slice(0, 7)} (PR head is ${prSha.slice(0, 7)}).`);
    return;
  }

  const packages = validateReport(JSON.parse(rawReport));
  const {hasFindings, body} = renderComment(packages, runSha);

  const comments = await github.paginate(github.rest.issues.listComments, {
    owner,
    repo,
    issue_number: matchedPr.number,
    per_page: 100,
  });
  const existing = comments.find(
    c => c.user?.login === 'github-actions[bot]' && c.body?.includes(MARKER),
  );

  if (!hasFindings && !existing) {
    core.info('No API surface findings and no existing comment; nothing to post.');
    return;
  }
  if (existing) {
    if (existing.body === body) return;
    await github.rest.issues.updateComment({
      owner,
      repo,
      comment_id: existing.id,
      body,
    });
  } else {
    await github.rest.issues.createComment({
      owner,
      repo,
      issue_number: matchedPr.number,
      body,
    });
  }
}

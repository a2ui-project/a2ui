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

import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const defaultSiteRoot = path.resolve(__dirname, '..');
const defaultRepoRoot = path.resolve(defaultSiteRoot, '../..');

const SPEC_VERSION_DIR_RE = /^v\d+_\d+(?:_\d+)?$/;
const SKIPPED_SPEC_VERSION_SUBDIRS = new Set(['docs', 'scripts', 'test']);
const SPEC_ID_PREFIX = 'https://a2ui.org/specification/';

/**
 * Derives the relative staging path under `public/specification/` from a
 * catalog JSON schema's `$id` (falling back to `catalogId`).
 *
 * Validates that the URI points to a `.json` file under
 * `https://a2ui.org/specification/` and normalizes cleanly without escaping
 * the specification output directory.
 *
 * @param {string} catalogPath Absolute path to the source `catalog.json` file.
 * @return {string} POSIX path relative to `public/specification/`.
 */
function resolveCatalogPublishRelativePath(catalogPath) {
  const parsed = JSON.parse(fs.readFileSync(catalogPath, 'utf8'));
  const uri = typeof parsed.$id === 'string' ? parsed.$id : parsed.catalogId;
  if (typeof uri !== 'string' || !uri.startsWith(SPEC_ID_PREFIX) || !uri.endsWith('.json')) {
    throw new Error(
      `[prepare-spec-assets] Catalog ${catalogPath} has unsupported $id/catalogId URI: ${uri}`,
    );
  }
  const relativePath = uri.slice(SPEC_ID_PREFIX.length);
  const normalized = path.posix.normalize(relativePath);
  if (!normalized || normalized.startsWith('..') || path.posix.isAbsolute(normalized)) {
    throw new Error(
      `[prepare-spec-assets] Catalog ${catalogPath} resolved unsafe publish path: ${relativePath}`,
    );
  }
  return normalized;
}

function walkJsonFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, {withFileTypes: true})) {
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== 'node_modules') walkJsonFiles(abs, out);
    } else if (entry.isFile() && entry.name.endsWith('.json')) {
      out.push(abs);
    }
  }
  return out;
}

function readTopLevelId(file) {
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const uri = typeof parsed.$id === 'string' ? parsed.$id : parsed.catalogId;
  return typeof uri === 'string' ? uri : null;
}

/**
 * Publishes `<version>/catalog.json` (the version's basic catalog) for every version whose
 * root-level schemas reference a relative `catalog.json`.
 *
 * @return {string[]} Versions that got a default catalog.
 */
export function publishDefaultVersionCatalogs(specDest, versions) {
  const done = [];
  for (const version of versions) {
    const versionDir = path.join(specDest, version);
    const referencesRelativeCatalog = fs
      .readdirSync(versionDir, {withFileTypes: true})
      .filter(entry => entry.isFile() && entry.name.endsWith('.json'))
      .some(entry =>
        /"\$ref"\s*:\s*"catalog\.json(?:#|")/.test(
          fs.readFileSync(path.join(versionDir, entry.name), 'utf8'),
        ),
      );
    if (!referencesRelativeCatalog) continue;
    const dest = path.join(versionDir, 'catalog.json');
    if (fs.existsSync(dest)) continue;
    const basic = path.join(versionDir, 'catalogs/basic/catalog.json');
    if (!fs.existsSync(basic)) {
      throw new Error(
        `[prepare-spec-assets] ${version} schemas reference catalog.json, but no basic catalog is staged at ${basic}`,
      );
    }
    fs.copyFileSync(basic, dest);
    done.push(version);
  }
  return done;
}

/**
 * Copies each JSON document to the path its `$id` / `catalogId` declares under
 * https://a2ui.org/specification/, unless a file is already staged there.
 *
 * @return {string[]} Publish paths (relative to `specification/`) that were added.
 */
export function publishAtDeclaredIds(specDest, files) {
  const added = [];
  for (const file of files) {
    const uri = readTopLevelId(file);
    if (!uri || !uri.startsWith(SPEC_ID_PREFIX) || !uri.endsWith('.json')) continue;
    const rel = path.posix.normalize(uri.slice(SPEC_ID_PREFIX.length));
    if (!rel || rel.startsWith('..') || path.posix.isAbsolute(rel)) continue;
    const dest = path.join(specDest, rel);
    if (fs.existsSync(dest)) continue;
    fs.mkdirSync(path.dirname(dest), {recursive: true});
    fs.copyFileSync(file, dest);
    added.push(rel);
  }
  return added;
}

function copyRecursive(src, dest, {required = true} = {}) {
  if (!fs.existsSync(src)) {
    if (required) {
      throw new Error(`[prepare-spec-assets] Required source path not found: ${src}`);
    }
    return;
  }
  fs.cpSync(src, dest, {recursive: true, force: true});
}

function copyJsonTree(srcDir, destDir, {required = true, skipDirs = new Set()} = {}) {
  if (!fs.existsSync(srcDir)) {
    if (required) {
      throw new Error(`[prepare-spec-assets] Required source path not found: ${srcDir}`);
    }
    return;
  }

  for (const entry of fs.readdirSync(srcDir, {withFileTypes: true})) {
    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);
    if (entry.isDirectory()) {
      if (skipDirs.has(entry.name)) {
        continue;
      }
      copyJsonTree(srcPath, destPath, {required: false, skipDirs});
    } else if (entry.isFile() && entry.name.endsWith('.json')) {
      fs.mkdirSync(destDir, {recursive: true});
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

function stageCname(siteRoot, publicDir) {
  const cnameSrc = path.join(siteRoot, 'CNAME');
  if (!fs.existsSync(cnameSrc) || !fs.statSync(cnameSrc).isFile()) {
    throw new Error(`[prepare-spec-assets] Required CNAME file not found: ${cnameSrc}`);
  }
  const cnameValue = fs.readFileSync(cnameSrc, 'utf8').trim();
  if (!cnameValue) {
    throw new Error(`[prepare-spec-assets] CNAME file must not be empty: ${cnameSrc}`);
  }
  fs.copyFileSync(cnameSrc, path.join(publicDir, 'CNAME'));
}

export function prepareSpecAssets({
  siteRoot = defaultSiteRoot,
  repoRoot = defaultRepoRoot,
  publicDir = path.join(siteRoot, 'public'),
  clearAstroCache = true,
  log = console.log,
} = {}) {
  // 0. Clear Astro content layer cache so external --8<-- specification edits are always picked up
  if (clearAstroCache) {
    fs.rmSync(path.join(siteRoot, 'node_modules/.astro'), {recursive: true, force: true});
    fs.rmSync(path.join(siteRoot, '.astro'), {recursive: true, force: true});
  }

  // 1. Ensure public/ exists
  fs.mkdirSync(publicDir, {recursive: true});

  // 2. Copy static assets from docs/assets and docs/site/CNAME (fail-closed), and render llms.txt
  copyRecursive(path.join(repoRoot, 'docs/assets'), path.join(publicDir, 'assets'));
  stageCname(siteRoot, publicDir);

  // Render llms.txt from docs/site/llms.txt, filling version info from specification/versions.json
  // (the single source of truth for protocol version status).
  {
    const {versions} = JSON.parse(
      fs.readFileSync(path.join(repoRoot, 'specification/versions.json'), 'utf8'),
    );
    const placeholders = {
      '{{A2UI_PROTOCOL_VERSIONS}}': versions.map(v => `${v.version} (${v.status})`).join(', '),
      '{{A2UI_SPEC_LINKS}}': versions
        .filter(v => v.status !== 'deprecated')
        .map(v => `- [Specification ${v.version} (${v.status})](${v.spec})`)
        .join('\n'),
    };
    let llms = fs.readFileSync(path.join(siteRoot, 'llms.txt'), 'utf8');
    for (const [placeholder, value] of Object.entries(placeholders)) {
      if (!llms.includes(placeholder)) {
        throw new Error(`[prepare-spec-assets] Missing ${placeholder} in llms.txt`);
      }
      llms = llms.replaceAll(placeholder, value);
    }
    const unresolved = llms.match(/\{\{[A-Z0-9_]+\}\}/g);
    if (unresolved) {
      throw new Error(`[prepare-spec-assets] Unresolved placeholders in llms.txt: ${unresolved}`);
    }
    fs.writeFileSync(path.join(publicDir, 'llms.txt'), llms);
  }
  fs.writeFileSync(path.join(publicDir, '.nojekyll'), '');

  // 3. Stage specification JSON schemas, versions.json, and catalogs so canonical $id URLs resolve
  // without publishing internal scripts, proposals, grammars, Markdown docs, or test harnesses.
  const specSrcRoot = path.join(repoRoot, 'specification');
  if (!fs.existsSync(specSrcRoot)) {
    throw new Error(`[prepare-spec-assets] Required source path not found: ${specSrcRoot}`);
  }
  const specDest = path.join(publicDir, 'specification');
  fs.rmSync(specDest, {recursive: true, force: true});
  fs.mkdirSync(specDest, {recursive: true});

  copyRecursive(path.join(specSrcRoot, 'versions.json'), path.join(specDest, 'versions.json'));

  for (const entry of fs.readdirSync(specSrcRoot, {withFileTypes: true})) {
    if (entry.isDirectory() && SPEC_VERSION_DIR_RE.test(entry.name)) {
      copyJsonTree(path.join(specSrcRoot, entry.name), path.join(specDest, entry.name), {
        skipDirs: SKIPPED_SPEC_VERSION_SUBDIRS,
      });
    }
  }

  // Copy v1.0 basic, mcp, vegachart, and foundation catalogs under specification/v1_0/catalogs/
  const basicCatalogDest = path.join(specDest, 'v1_0/catalogs/basic');
  fs.mkdirSync(basicCatalogDest, {recursive: true});
  copyRecursive(
    path.join(repoRoot, 'catalogs/basic/v1/catalog.json'),
    path.join(basicCatalogDest, 'catalog.json'),
  );
  copyJsonTree(
    path.join(repoRoot, 'catalogs/basic/v1/examples'),
    path.join(basicCatalogDest, 'examples'),
  );

  const mcpCatalogV1Dest = path.join(specDest, 'v1_0/catalogs/mcp');
  fs.mkdirSync(mcpCatalogV1Dest, {recursive: true});
  copyRecursive(
    path.join(repoRoot, 'catalogs/mcp/v1/catalog.json'),
    path.join(mcpCatalogV1Dest, 'catalog.json'),
  );
  copyJsonTree(
    path.join(repoRoot, 'catalogs/mcp/v1/examples'),
    path.join(mcpCatalogV1Dest, 'examples'),
  );

  const vegaCatalogV1Src = path.join(repoRoot, 'catalogs/vegachart/v1/catalog.json');
  if (fs.existsSync(vegaCatalogV1Src)) {
    const vegaCatalogV1Dest = path.join(specDest, 'v1_0/catalogs/vegachart');
    fs.mkdirSync(vegaCatalogV1Dest, {recursive: true});
    copyRecursive(vegaCatalogV1Src, path.join(vegaCatalogV1Dest, 'catalog.json'), {
      required: false,
    });
  }

  const foundationCatalogV1Src = path.join(repoRoot, 'catalogs/foundation/v1/catalog.json');
  if (fs.existsSync(foundationCatalogV1Src)) {
    const foundationRelativePath = resolveCatalogPublishRelativePath(foundationCatalogV1Src);
    const foundationCatalogDest = path.join(specDest, foundationRelativePath);
    fs.mkdirSync(path.dirname(foundationCatalogDest), {recursive: true});
    copyRecursive(foundationCatalogV1Src, foundationCatalogDest);
  }

  // Copy v0.9 / v0.9.1 basic and minimal catalogs so $id URIs resolve cleanly
  for (const verDir of ['v0_9', 'v0_9_1']) {
    const basicDest = path.join(specDest, `${verDir}/catalogs/basic`);
    fs.mkdirSync(basicDest, {recursive: true});
    copyRecursive(
      path.join(repoRoot, `catalogs/basic/${verDir}/catalog.json`),
      path.join(basicDest, 'catalog.json'),
    );
    copyJsonTree(
      path.join(repoRoot, `catalogs/basic/${verDir}/examples`),
      path.join(basicDest, 'examples'),
    );
  }
  {
    const minimalDest = path.join(specDest, 'v0_9/catalogs/minimal');
    fs.mkdirSync(minimalDest, {recursive: true});
    copyRecursive(
      path.join(repoRoot, 'catalogs/minimal/v0_9/catalog.json'),
      path.join(minimalDest, 'catalog.json'),
    );
    copyJsonTree(
      path.join(repoRoot, 'catalogs/minimal/v0_9/examples'),
      path.join(minimalDest, 'examples'),
    );
  }

  // Copy v0.9 / v0.9.1 mcp and vegachart catalogs so $id URIs resolve cleanly
  for (const verDir of ['v0_9', 'v0_9_1']) {
    const mcpCatalogV09Dest = path.join(specDest, `${verDir}/catalogs/mcp`);
    fs.mkdirSync(mcpCatalogV09Dest, {recursive: true});
    copyRecursive(
      path.join(repoRoot, 'catalogs/mcp/catalog.json'),
      path.join(mcpCatalogV09Dest, 'mcp_catalog.json'),
    );
    copyRecursive(
      path.join(repoRoot, 'catalogs/mcp/catalog.json'),
      path.join(mcpCatalogV09Dest, 'catalog.json'),
    );

    const vegaCatalogV09Src = path.join(repoRoot, 'catalogs/vegachart/v0_9/catalog.json');
    if (fs.existsSync(vegaCatalogV09Src)) {
      const vegaCatalogV09Dest = path.join(specDest, `${verDir}/catalogs/vegachart`);
      fs.mkdirSync(vegaCatalogV09Dest, {recursive: true});
      copyRecursive(vegaCatalogV09Src, path.join(vegaCatalogV09Dest, 'catalog.json'), {
        required: false,
      });
    }
  }

  // Flatten JSON files to version roots (e.g. v0_8, v0_9, v0_9_1, v1_0, v1_1)
  const specVersions = fs
    .readdirSync(specDest, {withFileTypes: true})
    .filter(entry => entry.isDirectory() && SPEC_VERSION_DIR_RE.test(entry.name))
    .map(entry => entry.name);

  for (const version of specVersions) {
    const jsonDir = path.join(specDest, version, 'json');
    if (fs.existsSync(jsonDir)) {
      for (const file of fs.readdirSync(jsonDir)) {
        if (file.endsWith('.json')) {
          fs.copyFileSync(path.join(jsonDir, file), path.join(specDest, version, file));
        }
      }
    }
  }

  // Serve the relative `catalog.json` that version-root schemas `$ref` (e.g. v0.9's
  // `server_to_client.json` -> `catalog.json#/$defs/anyComponent`). Validators that fetch
  // `$ref`s resolve it to `<version>/catalog.json`; publish the version's basic catalog there
  // as the default so the URI resolves instead of returning 404.
  const defaultCatalogs = publishDefaultVersionCatalogs(specDest, specVersions);

  // Publish every staged or repo catalog/schema at its own `$id` / `catalogId` URI, so each
  // identifier under https://a2ui.org/specification/ resolves (e.g. the v0.8 minimal catalog).
  const published = publishAtDeclaredIds(specDest, [
    ...walkJsonFiles(specDest),
    ...walkJsonFiles(path.join(repoRoot, 'catalogs')).filter(
      file => path.basename(file) === 'catalog.json',
    ),
  ]);

  log(
    `[prepare-spec-assets] Staged assets, CNAME, llms.txt, and specification JSON schemas into public/ (default catalogs: ${defaultCatalogs.join(', ') || 'none'}; published at declared ids: ${published.length}).`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  prepareSpecAssets();
}

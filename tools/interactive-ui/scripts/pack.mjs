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
 * Packages `@a2ui/interactive-ui` into two self-contained v1 store distributions
 * sharing one zero-egress Node server (`server/index.mjs`) and one built HTML app:
 *
 *   1. Claude Desktop / Goose / Official MCP Registry `.mcpb` bundle + `server.json`
 *   2. Antigravity plugin directory + `.zip`
 */

import {createHash} from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseArgs} from 'node:util';

import {build as esbuild} from 'esbuild';

import {createZipArchive} from './zip.mjs';

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const CJS_SHIM_BANNER =
  "import {createRequire as __a2uiCreateRequire} from 'node:module'; const require = __a2uiCreateRequire(import.meta.url);";

const DISPLAY_NAME = 'Interactive UI';
const DESCRIPTION =
  'Zero-egress MCP App that renders interactive A2UI v1.0 comparison cards, sortable tables, inline SVG charts, KPI summaries, and parameter sliders inline in chat (no server-side LLM).';

const TOOLS_METADATA = [
  {
    name: 'get_ui_guide',
    description:
      'Get component signatures, layout patterns, and examples for rendering interactive comparison cards, decision pickers, sortable tables, inline SVG charts, KPI summaries, and parameter sliders via render_ui_card. Call once per session before rendering when comparing options (e.g. X vs Y), weighing trade-offs, or visualizing metrics.',
  },
  {
    name: 'render_ui_card',
    description:
      'Render an interactive inline UI card in chat (side-by-side product or option comparisons, decision pickers, sortable tables, inline SVG charts, KPI strips, budgets, or interactive parameter sliders). Use proactively whenever comparing 2+ options (e.g. "compare X vs Y"), weighing trade-offs, or exploring quantitative breakdowns.',
  },
];

const SUGGESTED_PROMPTS = [
  'Render an interactive decision card comparing Managed PostgreSQL vs Global Distributed SQL, with PostgreSQL recommended.',
  'Compare 4 backend runtimes with a KPI strip, grouped bar chart, sortable table, and collapsible benchmark notes.',
  'Build an interactive canary rollout settings card with a slider linked to a progress bar, auto-rollback toggle, and submit button.',
];

function sha256Hex(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

function writeJson(filePath, data) {
  mkdirSync(dirname(filePath), {recursive: true});
  writeFileSync(filePath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
}

function writeTreeAndZip(targetDir, entries, zipPath) {
  rmSync(targetDir, {recursive: true, force: true});
  for (const entry of entries) {
    const dest = join(targetDir, entry.name);
    mkdirSync(dirname(dest), {recursive: true});
    writeFileSync(dest, entry.data);
    if (entry.mode) {
      chmodSync(dest, entry.mode);
    }
  }
  if (zipPath) {
    const zipBuf = createZipArchive(entries);
    mkdirSync(dirname(zipPath), {recursive: true});
    writeFileSync(zipPath, zipBuf);
    return zipBuf;
  }
  return null;
}

/**
 * Bundles `src/stdio.ts` into one self-contained ESM Node script with zero
 * external runtime dependencies.
 */
export async function bundleStandaloneServer(packageRoot = PACKAGE_ROOT) {
  const result = await esbuild({
    entryPoints: [join(packageRoot, 'src', 'stdio.ts')],
    bundle: true,
    platform: 'node',
    target: 'node20',
    format: 'esm',
    write: false,
    banner: {js: CJS_SHIM_BANNER},
    minifySyntax: true,
    absWorkingDir: packageRoot,
    logLevel: 'silent',
  });
  return Buffer.from(result.outputFiles[0].contents);
}

/**
 * Builds the v1 store distributions (`.mcpb` + MCP Registry `server.json`, and
 * Antigravity plugin) into `outDir` and returns paths and sizes.
 */
export async function packStoreBundles(options = {}) {
  const packageRoot = options.packageRoot ?? PACKAGE_ROOT;
  const outDir = resolve(options.outDir ?? join(packageRoot, 'dist', 'packages'));
  const pkg = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8'));
  const version = options.version ?? pkg.version ?? '0.1.0';

  const htmlPath = join(packageRoot, 'dist', 'a2ui-app.html');
  const catalogPath = join(packageRoot, 'dist', 'a2ui-app.catalog.json');
  if (!existsSync(htmlPath) || !existsSync(catalogPath)) {
    throw new Error(
      `Missing built app artifacts in ${join(packageRoot, 'dist')}. Run "yarn build" before packing.`,
    );
  }

  const serverBundle = await bundleStandaloneServer(packageRoot);
  const appHtml = readFileSync(htmlPath);
  const appCatalog = readFileSync(catalogPath);
  const skillMd = readFileSync(join(packageRoot, 'skills', 'interactive-ui', 'SKILL.md'));
  const antigravityRule = readFileSync(
    join(packageRoot, 'packaging', 'antigravity', 'rules', 'interactive-ui.md'),
  );

  mkdirSync(outDir, {recursive: true});

  const sharedServerEntries = (prefix = 'server') => [
    {name: `${prefix}/index.mjs`, data: serverBundle, mode: 0o755},
    {name: `${prefix}/a2ui-app.html`, data: appHtml},
    {name: `${prefix}/a2ui-app.catalog.json`, data: appCatalog},
  ];

  // 1. Claude Desktop / Goose / Official MCP Registry (.mcpb + server.json)
  const mcpbManifest = {
    manifest_version: '0.3',
    name: 'interactive-ui',
    display_name: DISPLAY_NAME,
    version,
    description: DESCRIPTION,
    author: {
      name: 'A2UI Team',
      url: 'https://a2ui.org',
    },
    license: 'Apache-2.0',
    repository: {
      type: 'git',
      url: 'https://github.com/a2ui-project/a2ui',
    },
    server: {
      type: 'node',
      entry_point: 'server/index.mjs',
      mcp_config: {
        command: 'node',
        args: ['${__dirname}/server/index.mjs'],
        env: {
          A2UI_INTERACTIVE_UI_HTML: '${__dirname}/server/a2ui-app.html',
          A2UI_INTERACTIVE_UI_CATALOG: '${__dirname}/server/a2ui-app.catalog.json',
        },
      },
    },
    tools: TOOLS_METADATA,
    prompts: [
      {
        name: 'compare_options',
        description: 'Compare two or more options with an interactive decision card.',
        text: SUGGESTED_PROMPTS[0],
      },
    ],
  };

  const mcpbPath = join(outDir, `interactive-ui-${version}.mcpb`);
  const mcpbBuf = createZipArchive([
    {name: 'manifest.json', data: `${JSON.stringify(mcpbManifest, null, 2)}\n`},
    ...sharedServerEntries('server'),
  ]);
  writeFileSync(mcpbPath, mcpbBuf);
  const mcpbSha256 = sha256Hex(mcpbBuf);

  const registryServerJsonPath = join(outDir, 'mcp-registry', 'server.json');
  writeJson(registryServerJsonPath, {
    $schema: 'https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json',
    name: 'io.github.a2ui-project/interactive-ui',
    title: DISPLAY_NAME,
    description: DESCRIPTION,
    version,
    repository: {
      url: 'https://github.com/a2ui-project/a2ui',
      source: 'github',
      subfolder: 'tools/interactive-ui',
    },
    packages: [
      {
        registryType: 'mcpb',
        registryBaseUrl: 'https://github.com',
        identifier: `https://github.com/a2ui-project/a2ui/releases/download/interactive-ui-v${version}/interactive-ui-${version}.mcpb`,
        fileSha256: mcpbSha256,
        transport: {
          type: 'stdio',
        },
      },
    ],
  });

  // 2. Antigravity plugin (directory + .zip)
  const antigravityDir = join(outDir, 'antigravity');
  const antigravityZipPath = join(outDir, `interactive-ui-${version}-antigravity.zip`);
  const antigravityPluginJson = {
    name: 'interactive-ui',
    displayName: DISPLAY_NAME,
    description: DESCRIPTION,
    version,
    author: {name: 'A2UI Team'},
    suggestedPrompts: SUGGESTED_PROMPTS,
  };
  const antigravityMcpConfig = {
    mcpServers: {
      ui: {
        command: 'node',
        args: ['${PLUGIN_ROOT}/server/index.mjs'],
        env: {
          A2UI_INTERACTIVE_UI_HTML: '${PLUGIN_ROOT}/server/a2ui-app.html',
          A2UI_INTERACTIVE_UI_CATALOG: '${PLUGIN_ROOT}/server/a2ui-app.catalog.json',
        },
      },
    },
  };
  const antigravityZipBuf = writeTreeAndZip(
    antigravityDir,
    [
      {name: 'plugin.json', data: `${JSON.stringify(antigravityPluginJson, null, 2)}\n`},
      {name: 'mcp_config.json', data: `${JSON.stringify(antigravityMcpConfig, null, 2)}\n`},
      {name: 'skills/interactive-ui/SKILL.md', data: skillMd},
      {name: 'rules/interactive-ui.md', data: antigravityRule},
      ...sharedServerEntries('server'),
    ],
    antigravityZipPath,
  );

  return {
    version,
    outDir,
    serverBundleBytes: serverBundle.length,
    mcpb: {path: mcpbPath, bytes: mcpbBuf.length, sha256: mcpbSha256},
    mcpRegistry: {path: registryServerJsonPath},
    antigravity: {
      dir: antigravityDir,
      zipPath: antigravityZipPath,
      bytes: antigravityZipBuf.length,
    },
  };
}

function isExecutedDirectly() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1]);
  } catch {
    return false;
  }
}

if (isExecutedDirectly()) {
  const parsed = parseArgs({
    args: process.argv.slice(2),
    allowPositionals: false,
    options: {
      'out-dir': {type: 'string'},
    },
  });
  const result = await packStoreBundles({
    outDir: parsed.values['out-dir'],
  });
  const kb = bytes => `${(bytes / 1024).toFixed(1)} KiB`;
  console.log(`Bundled standalone server/index.mjs (${kb(result.serverBundleBytes)})`);
  console.log(`  Claude Desktop / Goose: ${result.mcpb.path} (${kb(result.mcpb.bytes)})`);
  console.log(`  Official MCP Registry:  ${result.mcpRegistry.path}`);
  console.log(
    `  Antigravity:            ${result.antigravity.dir} (${kb(result.antigravity.bytes)} zip)`,
  );
}

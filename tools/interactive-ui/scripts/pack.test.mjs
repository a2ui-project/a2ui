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
import {createHash} from 'node:crypto';
import {cpSync, existsSync, mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {describe, it} from 'node:test';
import {inflateRawSync} from 'node:zlib';

import {readEmbedPayload} from '@a2ui/embed/contract';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';

import {packStoreBundles} from './pack.mjs';

/** Minimal ZIP reader verifying local headers, CRC-less structure, and decompression. */
function readZipEntries(buffer) {
  const entries = new Map();
  let offset = 0;
  while (offset + 4 <= buffer.length && buffer.readUInt32LE(offset) === 0x04034b50) {
    const method = buffer.readUInt16LE(offset + 8);
    const compressedSize = buffer.readUInt32LE(offset + 18);
    const nameLen = buffer.readUInt16LE(offset + 26);
    const extraLen = buffer.readUInt16LE(offset + 28);
    const nameStart = offset + 30;
    const name = buffer.subarray(nameStart, nameStart + nameLen).toString('utf8');
    const dataStart = nameStart + nameLen + extraLen;
    const raw = buffer.subarray(dataStart, dataStart + compressedSize);
    const data = method === 8 ? inflateRawSync(raw) : raw;
    entries.set(name, data);
    offset = dataStart + compressedSize;
  }
  return entries;
}

describe('store packaging', () => {
  it('builds valid .mcpb, MCP Registry, and Antigravity packages and boots standalone server over stdio', async () => {
    const tmpRoot = mkdtempSync(join(tmpdir(), 'a2ui-interactive-ui-pack-'));
    try {
      const result = await packStoreBundles({outDir: join(tmpRoot, 'packages')});

      // 1. Validate .mcpb archive and Official MCP Registry server.json hash
      const mcpbBuf = readFileSync(result.mcpb.path);
      const mcpbEntries = readZipEntries(mcpbBuf);
      for (const required of [
        'manifest.json',
        'server/index.mjs',
        'server/a2ui-app.html',
        'server/a2ui-app.catalog.json',
      ]) {
        assert.ok(mcpbEntries.has(required), `MCPB missing ${required}`);
      }
      const mcpbManifest = JSON.parse(mcpbEntries.get('manifest.json').toString('utf8'));
      assert.equal(mcpbManifest.manifest_version, '0.3');
      assert.equal(mcpbManifest.server.entry_point, 'server/index.mjs');

      const registryServer = JSON.parse(readFileSync(result.mcpRegistry.path, 'utf8'));
      const computedSha = createHash('sha256').update(mcpbBuf).digest('hex');
      assert.equal(registryServer.packages[0].registryType, 'mcpb');
      assert.equal(registryServer.packages[0].fileSha256, computedSha);

      // 2. Validate Antigravity plugin tree and zip archive
      const antigravityEntries = readZipEntries(readFileSync(result.antigravity.zipPath));
      for (const rel of [
        'plugin.json',
        'mcp_config.json',
        'skills/interactive-ui/SKILL.md',
        'rules/interactive-ui.md',
        'server/index.mjs',
        'server/a2ui-app.html',
        'server/a2ui-app.catalog.json',
      ]) {
        assert.ok(existsSync(join(result.antigravity.dir, rel)), `Antigravity missing ${rel}`);
        assert.ok(antigravityEntries.has(rel), `Antigravity zip missing ${rel}`);
      }

      // 3. Spawn the standalone bundled server from an isolated directory (zero node_modules)
      const isolatedServerDir = join(tmpRoot, 'isolated-runtime');
      cpSync(join(result.antigravity.dir, 'server'), isolatedServerDir, {recursive: true});

      const client = new Client({name: 'pack-smoke-test', version: '0.0.0'});
      const transport = new StdioClientTransport({
        command: process.execPath,
        args: [join(isolatedServerDir, 'index.mjs')],
        cwd: isolatedServerDir,
        stderr: 'pipe',
      });
      await client.connect(transport);
      try {
        assert.ok((client.getInstructions() ?? '').includes('compare X vs Y'));
        const {tools} = await client.listTools();
        const toolNames = tools.map(t => t.name);
        assert.ok(toolNames.includes('get_ui_guide'));
        assert.ok(toolNames.includes('render_ui_card'));
        const renderTool = tools.find(t => t.name === 'render_ui_card');
        assert.ok((renderTool?.description ?? '').includes('compare X vs Y'));

        const guide = await client.callTool({name: 'get_ui_guide', arguments: {}});
        assert.equal(guide.isError, undefined);
        const guideText = guide.content.map(b => b.text ?? '').join('\n');
        assert.ok(guideText.includes('ChoiceCards'));

        const rendered = await client.callTool({
          name: 'render_ui_card',
          arguments: {
            express: 'surface("pack_ok")\nroot = Card(Badge(text="Standalone OK", tone="success"))',
            summary: 'Standalone packed server smoke test.',
          },
        });
        assert.equal(rendered.isError, undefined);
        const parsed = readEmbedPayload(rendered);
        assert.equal(parsed.ok, true);

        const resource = await client.readResource({uri: 'ui://a2ui/app.html'});
        assert.ok(
          resource.contents[0].text.includes('<!doctype html>') ||
            resource.contents[0].text.includes('<!DOCTYPE html>'),
        );
      } finally {
        await client.close();
      }
    } finally {
      rmSync(tmpRoot, {recursive: true, force: true});
    }
  });
});

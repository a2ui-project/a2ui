/*
 * Copyright 2024 Google LLC
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *      https://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import {webcrypto} from 'node:crypto';
import {existsSync, readFileSync} from 'node:fs';
import {builtinModules} from 'node:module';
import {dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {runInNewContext} from 'node:vm';

import {build} from 'esbuild';
import ts from 'typescript';
import {describe, expect, it} from 'vitest';

import {
  A2uiGenerator,
  A2uiValidationError,
  CatalogConfig,
  ExpressFormat,
  InMemoryCatalogProvider,
  RendererState,
  RendererToAgentMessageProcessor,
  Skill,
  SkillGenerator,
  SkillSet,
} from '../../src/browser.js';

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const BUILT_BROWSER_ENTRY = resolve(PACKAGE_ROOT, 'dist/src/browser.js');

const NODE_BUILTINS = new Set([
  ...builtinModules,
  ...builtinModules.map(mod => (mod.startsWith('node:') ? mod.slice(5) : `node:${mod}`)),
]);

const NODE_ONLY_EXPORTS = new Set(['FileSystemCatalogProvider']);
const NODE_EXTENDED_CLASSES = new Set(['CatalogConfig', 'SkillSet', 'SkillGenerator']);

function assertDistBuilt(): void {
  if (!existsSync(BUILT_BROWSER_ENTRY)) {
    throw new Error(
      'dist/src/browser.js is missing. Run `yarn workspace @a2ui/agent run build` before running unit tests.',
    );
  }
}

function getBarrelNamedExports(entryPath: string): Record<string, {isTypeOnly: boolean}> {
  const sourceText = readFileSync(entryPath, 'utf8');
  const sourceFile = ts.createSourceFile(entryPath, sourceText, ts.ScriptTarget.Latest, true);
  const exportsMap: Record<string, {isTypeOnly: boolean}> = {};

  for (const stmt of sourceFile.statements) {
    if (!ts.isExportDeclaration(stmt)) {
      continue;
    }
    expect(stmt.exportClause && ts.isNamedExports(stmt.exportClause)).toBe(true);
    if (!stmt.exportClause || !ts.isNamedExports(stmt.exportClause)) {
      continue;
    }
    for (const spec of stmt.exportClause.elements) {
      exportsMap[spec.name.text] = {
        isTypeOnly: Boolean(stmt.isTypeOnly || spec.isTypeOnly),
      };
    }
  }
  return exportsMap;
}

async function bundleForBrowser(
  specifier: string,
  exportedNames: string[],
  format: 'esm' | 'iife' = 'esm',
) {
  assertDistBuilt();
  const contents = [
    `import {${exportedNames.join(', ')}} from ${JSON.stringify(specifier)};`,
    format === 'esm'
      ? `export const symbols = [${exportedNames.join(', ')}];`
      : `globalThis.__a2uiBrowserExports = {${exportedNames.join(', ')}};`,
  ].join('\n');

  const result = await build({
    stdin: {
      contents,
      resolveDir: PACKAGE_ROOT,
      loader: 'js',
    },
    bundle: true,
    platform: 'browser',
    format,
    metafile: true,
    write: false,
  });

  const externalImports: string[] = [];
  for (const output of Object.values(result.metafile.outputs)) {
    for (const imp of output.imports) {
      if (imp.external) {
        externalImports.push(imp.path);
      }
    }
  }

  const nodeBuiltinInputs: string[] = [];
  for (const input of Object.values(result.metafile.inputs)) {
    for (const imp of input.imports) {
      if (NODE_BUILTINS.has(imp.path)) {
        nodeBuiltinInputs.push(imp.path);
      }
    }
  }

  return {
    outputText: result.outputFiles[0].text,
    inputFiles: Object.keys(result.metafile.inputs),
    externalImports,
    nodeBuiltinInputs,
  };
}

describe('Browser entrypoint and bundling', () => {
  it('matches root value and type exports minus Node-only filesystem APIs', async () => {
    const nodeAstExports = getBarrelNamedExports(resolve(PACKAGE_ROOT, 'src/index.ts'));
    const browserAstExports = getBarrelNamedExports(resolve(PACKAGE_ROOT, 'src/browser.ts'));

    const expectedAstKeys = Object.keys(nodeAstExports)
      .filter(key => !NODE_ONLY_EXPORTS.has(key))
      .sort();
    const actualAstKeys = Object.keys(browserAstExports).sort();

    expect(actualAstKeys).toEqual(expectedAstKeys);
    for (const key of actualAstKeys) {
      expect(browserAstExports[key], key).toEqual(nodeAstExports[key]);
    }

    const browserExports = (await import('../../src/browser.js')) as Record<string, unknown>;
    const nodeExports = (await import('../../src/index.js')) as Record<string, unknown>;

    const expectedRuntimeKeys = Object.keys(nodeExports)
      .filter(key => !NODE_ONLY_EXPORTS.has(key))
      .sort();
    const actualRuntimeKeys = Object.keys(browserExports).sort();

    expect(actualRuntimeKeys).toEqual(expectedRuntimeKeys);
    for (const key of NODE_ONLY_EXPORTS) {
      expect(key in browserExports).toBe(false);
    }

    for (const key of actualRuntimeKeys) {
      if (NODE_EXTENDED_CLASSES.has(key)) {
        expect(Object.getPrototypeOf(nodeExports[key])).toBe(browserExports[key]);
      } else {
        expect(browserExports[key]).toBe(nodeExports[key]);
      }
    }

    expect('fromPath' in CatalogConfig).toBe(false);
    expect('exportToDirectory' in SkillSet.prototype).toBe(false);
  });

  it('bundles every runtime export from @a2ui/agent/browser with esbuild --platform=browser', async () => {
    const browserExports = (await import('../../src/browser.js')) as Record<string, unknown>;
    const exportedNames = Object.keys(browserExports).sort();

    const bundle = await bundleForBrowser('@a2ui/agent/browser', exportedNames);

    expect(bundle.externalImports).toEqual([]);
    expect(bundle.nodeBuiltinInputs).toEqual([]);
    expect(bundle.inputFiles).toContain('dist/src/browser.js');
    expect(bundle.inputFiles).not.toContain('dist/src/index.js');
    expect(bundle.inputFiles).not.toContain('dist/src/processor/catalog-providers.js');
    expect(bundle.inputFiles).not.toContain('dist/src/skill/skill.js');
    expect(bundle.outputText.length).toBeGreaterThan(0);
  });

  it('resolves root @a2ui/agent to the browser entrypoint under esbuild --platform=browser', async () => {
    const browserExports = (await import('../../src/browser.js')) as Record<string, unknown>;
    const exportedNames = Object.keys(browserExports).sort();

    const bundle = await bundleForBrowser('@a2ui/agent', exportedNames);

    expect(bundle.externalImports).toEqual([]);
    expect(bundle.nodeBuiltinInputs).toEqual([]);
    expect(bundle.inputFiles).toContain('dist/src/browser.js');
    expect(bundle.inputFiles).not.toContain('dist/src/index.js');
    expect(bundle.inputFiles).not.toContain('dist/src/processor/catalog-providers.js');
    expect(bundle.inputFiles).not.toContain('dist/src/skill/skill.js');
    expect(bundle.outputText.length).toBeGreaterThan(0);
  });

  it('executes the bundled browser output in a Node-free VM context', async () => {
    const bundle = await bundleForBrowser(
      '@a2ui/agent/browser',
      [
        'A2uiGenerator',
        'CatalogConfig',
        'ExpressFormat',
        'InMemoryCatalogProvider',
        'RendererState',
        'SkillGenerator',
      ],
      'iife',
    );

    const sandbox: Record<string, unknown> = {
      console,
      setTimeout,
      clearTimeout,
      crypto: webcrypto,
      structuredClone,
    };
    sandbox.globalThis = sandbox;

    const vmProgram = `${bundle.outputText}
      (() => {
        const {
          A2uiGenerator,
          CatalogConfig,
          ExpressFormat,
          InMemoryCatalogProvider,
          RendererState,
          SkillGenerator,
        } = globalThis.__a2uiBrowserExports;

        const schema = {
          catalogId: 'https://example.com/vm-test/v1',
          protocolVersion: '1.0',
          components: {
            Text: {
              type: 'object',
              properties: {
                component: {const: 'Text'},
                id: {type: 'string'},
                text: {type: 'string'},
              },
              required: ['component', 'id', 'text'],
              additionalProperties: false,
            },
          },
          functions: {},
        };

        const catalog = new InMemoryCatalogProvider(schema).load();
        const generator = new A2uiGenerator([new CatalogConfig(catalog)]);
        const processor = generator.createProcessor({'1.0': {supportedCatalogIds: [catalog.id]}});
        const parts = processor.parseResponse('<a2ui>\\nsurface("main")\\nroot = Text("VM")\\n</a2ui>');
        const state = new RendererState([catalog]);
        state.apply(parts[0].a2ui);

        const skillDict = new SkillGenerator(new ExpressFormat([catalog]))
          .generateSkillSet()
          .toDict();

        return JSON.stringify({
          partCount: parts.length,
          partType: parts[0].type,
          rootProps: state.getSurface('main').componentsModel.get('root').properties,
          skillKeys: Object.keys(skillDict).sort(),
          hasProcess: typeof process !== 'undefined',
          hasBuffer: typeof Buffer !== 'undefined',
        });
      })();
    `;

    const result = JSON.parse(runInNewContext(vmProgram, sandbox) as string) as {
      partCount: number;
      partType: string;
      rootProps: Record<string, unknown>;
      skillKeys: string[];
      hasProcess: boolean;
      hasBuffer: boolean;
    };

    expect(result).toEqual({
      partCount: 1,
      partType: 'a2ui',
      rootProps: {text: 'VM'},
      skillKeys: ['a2ui-core/SKILL.md', 'a2ui-vm-test/SKILL.md'],
      hasProcess: false,
      hasBuffer: false,
    });
  });

  it('runs core agent workflows end-to-end from the browser entrypoint', async () => {
    const schema = {
      catalogId: 'https://example.com/browser-test/v1',
      protocolVersion: '1.0',
      components: {
        Text: {
          type: 'object',
          properties: {
            component: {const: 'Text'},
            id: {type: 'string'},
            text: {type: 'string'},
          },
          required: ['component', 'id', 'text'],
          additionalProperties: false,
        },
      },
      functions: {},
    };

    const catalog = new InMemoryCatalogProvider(schema).load();
    const config = new CatalogConfig(catalog);
    const generator = new A2uiGenerator([config]);
    const processor = generator.createProcessor({
      '1.0': {supportedCatalogIds: [catalog.id]},
    });

    const parts = processor.parseResponse('<a2ui>\nsurface("main")\nroot = Text("Hello")\n</a2ui>');
    expect(parts).toHaveLength(1);
    expect(parts[0].type).toBe('a2ui');

    const state = new RendererState([catalog]);
    if (parts[0].type === 'a2ui') {
      state.apply(parts[0].a2ui);
    }
    expect(state.getSurface('main')?.componentsModel.get('root')?.properties).toEqual({
      text: 'Hello',
    });

    const rpcProcessor = new RendererToAgentMessageProcessor({catalogs: [catalog]});
    const rpcResult = await rpcProcessor.processMessage({
      version: '1.0',
      action: {name: 'submit', surfaceId: 'main', sourceComponentId: 'root'},
    });
    expect(rpcResult.handled).toBe(false);

    const skillSet = new SkillGenerator(new ExpressFormat([catalog])).generateSkillSet();
    expect(skillSet.size).toBe(2);
    expect(Object.keys(skillSet.toDict()).sort()).toEqual([
      'a2ui-browser-test/SKILL.md',
      'a2ui-core/SKILL.md',
    ]);
    expect(new Skill({name: 'custom', description: 'd', content: 'body'}).toMarkdown()).toContain(
      'name: "custom"',
    );
  });

  it('validates skill filenames across POSIX and Windows paths without Node path', () => {
    for (const invalid of [
      '/abs/SKILL.md',
      '\\abs\\SKILL.md',
      '\\\\server\\share\\SKILL.md',
      'C:/abs/SKILL.md',
      'c:\\abs\\SKILL.md',
      '.',
      '..',
      '../escape/SKILL.md',
      'a\\..\\b.md',
      'a/./b.md',
      'a//b.md',
      'a/b/',
      'a\\b\\',
    ]) {
      expect(
        () => new Skill({name: 'bad', description: 'd', content: 'c', filename: invalid}),
        invalid,
      ).toThrow(A2uiValidationError);
      expect(
        () => new Skill({name: 'bad', description: 'd', content: 'c', filename: invalid}),
        invalid,
      ).toThrow(/must be a relative path/);
    }

    expect(
      () => new SkillSet({'': new Skill({name: 'ok', description: 'd', content: 'c'})}),
    ).toThrow(A2uiValidationError);

    for (const valid of ['FLAT.md', 'a2ui-core/SKILL.md', 'nested/dir/SKILL.md']) {
      expect(
        new Skill({name: 'ok', description: 'd', content: 'c', filename: valid}).filename,
        valid,
      ).toBe(valid);
    }
  });
});

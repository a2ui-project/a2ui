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
 * Compiles `@a2ui/web_core` and `closure_entry.ts` with Google Closure Compiler
 * in `ADVANCED` optimization mode (with ZERO externs) and runs the verification
 * suite against the compiled bundle.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createRequire} from 'node:module';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

import {JSDOM} from 'jsdom';

const require = createRequire(import.meta.url);
const esbuild = require('esbuild');
const {compiler: ClosureCompiler} = require('google-closure-compiler');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkgDir = path.resolve(__dirname, '../..');
const repoRoot = path.resolve(pkgDir, '../../..');
const entryJs = path.join(pkgDir, 'dist/tests/closure/closure_entry.js');

if (!fs.existsSync(entryJs)) {
  console.error(`Compiled entry not found at ${entryJs}. Run "yarn build" first.`);
  process.exit(1);
}

/**
 * Rewrites esbuild helper constructs and third-party Zod/Lit runtime idioms
 * that prevent clean Closure Compiler ADVANCED compilation without weakening
 * property renaming on `@a2ui/web_core` (zero externs required).
 */
function preprocessBundleForClosure(source) {
  let code = source;

  // Lit reactive-element references an undeclared free variable `litPropertyMetadata`.
  if (code.includes('litPropertyMetadata')) {
    code = code.replace(
      /[a-zA-Z0-9_$]+\.litPropertyMetadata\s*\?\?=\s*new\s+WeakMap/g,
      "globalThis['litPropertyMetadata'] = globalThis['litPropertyMetadata'] || new WeakMap",
    );
    code = code.replace(
      /(?<!\.)\blitPropertyMetadata\.get\(/g,
      "(globalThis['litPropertyMetadata'] = globalThis['litPropertyMetadata'] || new WeakMap()).get(",
    );
    code = code.replace(
      /(?<!\['|\w)\b(?:[a-zA-Z0-9_$]+\.)?litPropertyMetadata\b(?!'\])/g,
      "globalThis['litPropertyMetadata']",
    );
  }

  // Convert esbuild `__export(target, { prop: () => val })` into native
  // `Object.defineProperties` getters so Closure ADVANCED renames getter keys
  // consistently with dotted callers rather than inlining uncalled arrow getters.
  code = code.replace(/__export\(([a-zA-Z0-9_$]+),\s*\{([\s\S]*?)\}\);/g, (_m, target, body) => {
    const descriptors = body.replace(
      /([a-zA-Z0-9_$]+):\s*\(\)\s*=>\s*([^,\n}]+)/g,
      '$1: { enumerable: true, get: () => $2 }',
    );
    return `Object.defineProperties(${target}, {${descriptors}});`;
  });

  // Zod v3 constructs its internal `ZodParsedType` and `ZodIssueCode` enums via
  // `util.arrayToEnum([...])` (dynamic bracket assignments) and constructs
  // `ZodFirstPartyTypeKind` via TypeScript enum bracket assignments, while
  // reading members via dot notation. Rewriting those third-party initializers
  // to unquoted object literals / dot assignments lets Closure rename both
  // writes and reads consistently without declaring externs for common words
  // like `string`, `number`, `object`, `date`, or `custom`.
  code = code.replace(/util\.arrayToEnum\(\[([\s\S]*?)\]\)/g, (_m, body) => {
    const items = [...body.matchAll(/"([a-zA-Z0-9_$]+)"/g)].map(match => match[1]);
    return `({${items.map(key => `${key}: "${key}"`).join(', ')}})`;
  });
  code = code.replace(/\b(ZodFirstPartyTypeKind\d*)\["([A-Za-z0-9_$]+)"\]\s*=/g, '$1.$2 =');

  return code;
}

function loadJsonDirectory(dir) {
  const map = {};
  for (const file of fs.readdirSync(dir).sort()) {
    if (file.endsWith('.json')) {
      map[file] = fs.readFileSync(path.join(dir, file), 'utf8');
    }
  }
  return map;
}

function setupDomGlobals() {
  const dom = new JSDOM('<!doctype html><html><body></body></html>');
  const win = dom.window;
  if (!win.document.adoptedStyleSheets) {
    win.document.adoptedStyleSheets = [];
  }
  if (win.CSSStyleSheet && !win.CSSStyleSheet.prototype.replaceSync) {
    win.CSSStyleSheet.prototype.replaceSync = function () {};
  }
  const globals = {
    window: win,
    document: win.document,
    Document: win.Document,
    HTMLElement: win.HTMLElement,
    Element: win.Element,
    Node: win.Node,
    Event: win.Event,
    CustomEvent: win.CustomEvent,
    MutationObserver: win.MutationObserver,
    ShadowRoot: win.ShadowRoot,
    customElements: win.customElements,
    CSSStyleSheet:
      win.CSSStyleSheet ??
      class {
        replaceSync() {}
      },
    requestAnimationFrame: cb => setTimeout(cb, 0),
    cancelAnimationFrame: id => clearTimeout(id),
  };
  for (const [name, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, name, {value, configurable: true, writable: true});
  }
  return dom;
}

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'a2ui-web-core-closure-'));
try {
  const bundlePath = path.join(tmpDir, 'bundle.js');
  const compiledPath = path.join(tmpDir, 'compiled.js');

  const t0 = Date.now();
  await esbuild.build({
    entryPoints: [entryJs],
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: 'es2022',
    outfile: bundlePath,
  });
  const bundled = preprocessBundleForClosure(fs.readFileSync(bundlePath, 'utf8'));
  fs.writeFileSync(bundlePath, bundled, 'utf8');
  console.log(`Bundled @a2ui/web_core in ${Date.now() - t0}ms (${bundled.length} bytes).`);

  const t1 = Date.now();
  await new Promise((resolve, reject) => {
    const compiler = new ClosureCompiler({
      js: [bundlePath],
      compilation_level: 'ADVANCED',
      language_in: 'ECMASCRIPT_NEXT',
      language_out: 'ECMASCRIPT_NEXT',
      charset: 'UTF-8',
      js_output_file: compiledPath,
      warning_level: 'QUIET',
    });
    compiler.run((exitCode, stdout, stderr) => {
      if (exitCode !== 0) {
        reject(new Error(`Closure Compiler failed (exit ${exitCode}):\n${stderr || stdout}`));
      } else {
        resolve();
      }
    });
  });

  const compiledCode = fs.readFileSync(compiledPath, 'utf8');
  console.log(
    `Compiled with Closure ADVANCED in ${Date.now() - t1}ms (${compiledCode.length} bytes).`,
  );

  // Static renaming sentinel check: unquoted property identifier must not survive Closure ADVANCED.
  assert.ok(
    !compiledCode.includes('unquotedClosureSentinel'),
    'Closure Compiler ADVANCED failed to rename unquotedClosureSentinel',
  );

  const dom = setupDomGlobals();
  try {
    const executeBundle = new Function(compiledCode);
    executeBundle();

    const runner = globalThis['__runA2uiClosureTests'];
    assert.equal(
      typeof runner,
      'function',
      'Compiled bundle did not register __runA2uiClosureTests',
    );

    const host = {
      'sentinelValue': 987654321,
      'sentinelKey': 'unquotedClosureSentinel',
      'catalogs': {
        'basic_v1': fs.readFileSync(path.join(repoRoot, 'catalogs/basic/v1/catalog.json'), 'utf8'),
        'basic_v0_9': fs.readFileSync(
          path.join(repoRoot, 'catalogs/basic/v0_9/catalog.json'),
          'utf8',
        ),
        'mcp_v1': fs.readFileSync(path.join(repoRoot, 'catalogs/mcp/v1/catalog.json'), 'utf8'),
      },
      'v1Examples': loadJsonDirectory(path.join(repoRoot, 'catalogs/basic/v1/examples')),
      'v09Examples': loadJsonDirectory(path.join(repoRoot, 'catalogs/basic/v0_9/examples')),
    };

    const results = await runner(host);
    let failed = 0;
    for (const r of results) {
      if (r['ok']) {
        console.log(`  ✓ PASS: ${r['name']}`);
      } else {
        failed++;
        console.error(`  ✗ FAIL: ${r['name']}\n${r['error']}`);
      }
    }
    console.log(
      `\nClosure ADVANCED summary: ${results.length - failed}/${results.length} passed (${failed} failed).`,
    );
    if (failed > 0) {
      process.exit(1);
    }
  } finally {
    dom.window.close();
  }
} finally {
  fs.rmSync(tmpDir, {recursive: true, force: true});
}

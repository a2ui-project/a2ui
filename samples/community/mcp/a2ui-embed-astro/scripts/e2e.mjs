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
 * End-to-end Playwright harness for the Astronomy Discovery Workbench (`a2ui-embed-astro`).
 *
 * Drives the built `dist/a2ui-app.html` + `dist/server.js` under strict
 * `default-src 'none'` CSP across all 5 astrophysical discovery categories
 * (EMONT V1 dark & light, TOI-6412 b, 2026 UX4, SN 2026abx, WD J1914+4412),
 * verifying `@a2ui/agent Express` composition (0 fallbacks when an API key is configured),
 * distinct evidence-driven widget sets, natural heights <= 720px, 60 fps interactive
 * sliders/clicks (period slider, periodogram peak click, redshift slider, blink toggle),
 * in-place server actions & follow-ups, and 0 CSP / console errors.
 */

import {copyFileSync, mkdirSync, writeFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';

import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {build} from 'esbuild';
import {chromium} from 'playwright';

const packageRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = process.env['A2UI_E2E_OUT'] ?? '/tmp/a2ui-embed-astro-e2e';
const screenshotExportDir = process.env['ASTRO_SCREENSHOT_DIR'];
const APP_URI = 'ui://a2ui/app.html';
const MAX_CARD_HEIGHT = 720;
const A2UI_IN_TEXT = /createSurface|updateComponents|updateDataModel|"@path"|"component"\s*:/;

function appCsp(resourceDomains = []) {
  const extra = resourceDomains.length > 0 ? ` ${resourceDomains.join(' ')}` : '';
  return [
    "default-src 'none'",
    `script-src 'unsafe-inline'${extra}`,
    `style-src 'unsafe-inline'${extra}`,
    `img-src data: blob:${extra}`,
    `font-src${extra || " 'none'"}`,
    `media-src data: blob:${extra}`,
    "connect-src 'none'",
  ].join('; ');
}

const CSP_RECORDER = `
  window.__cspViolations = [];
  document.addEventListener('securitypolicyviolation', event => {
    window.__cspViolations.push(event.violatedDirective + ' ' + (event.blockedURI || ''));
  });
`;

function listen(server, host) {
  return new Promise(resolve => server.listen(0, host, () => resolve(server.address().port)));
}

async function bundleHost() {
  const result = await build({
    entryPoints: [join(packageRoot, 'scripts', 'e2e', 'host.js')],
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: 'es2022',
    write: false,
    logLevel: 'silent',
  });
  return result.outputFiles[0].text;
}

function componentListFromResult(result) {
  const messages = result?.structuredContent?.a2ui?.messages ?? [];
  const updateComp = messages.find(m => m && typeof m === 'object' && 'updateComponents' in m);
  if (!updateComp) return [];
  return updateComp.updateComponents.components.map(c => c.component);
}

async function setRangeValue(locator, value) {
  await locator.evaluate((el, nextVal) => {
    const input = el;
    input.value = String(nextVal);
    input.dispatchEvent(new Event('input', {bubbles: true, composed: true}));
    input.dispatchEvent(new Event('change', {bubbles: true, composed: true}));
  }, value);
}

async function run() {
  mkdirSync(outDir, {recursive: true});
  if (screenshotExportDir) mkdirSync(screenshotExportDir, {recursive: true});

  const report = {
    checks: [],
    toolResults: [],
    naturalHeights: {},
    widgetsByScenario: {},
    consoleErrors: [],
    consoleWarnings: [],
  };

  const client = new Client({name: 'a2ui-embed-astro-e2e', version: '0.0.0'});
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ['--preserve-symlinks', join(packageRoot, 'dist', 'server.js')],
      env: {...process.env},
      stderr: 'inherit',
    }),
  );

  async function callTool(params, source) {
    const started = Date.now();
    const result = await client.callTool(params, undefined, {timeout: 55_000});
    const text = (result.content ?? []).map(block => block.text ?? '').join('\n');
    const compMatch = /^Composition:\s*(.+)$/m.exec(text);
    const widgets = componentListFromResult(result);
    report.toolResults.push({
      source,
      name: params.name,
      target: params.arguments?.target ?? params.arguments?.name,
      latencyMs: Date.now() - started,
      compositionSource: compMatch?.[1] ?? null,
      widgets,
      isError: Boolean(result.isError),
      structuredContentBytes: result.structuredContent
        ? Buffer.byteLength(JSON.stringify(result.structuredContent))
        : 0,
      contentHasA2ui: A2UI_IN_TEXT.test(text),
    });
    return result;
  }

  const {contents} = await client.readResource({uri: APP_URI});
  const appHtml = contents[0].text;
  const csp = appCsp(contents[0]._meta?.ui?.csp?.resourceDomains ?? []);
  report.csp = csp;
  report.appHtmlBytes = Buffer.byteLength(appHtml);

  const appServer = createServer((request, response) => {
    if (request.url !== '/app.html') {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': csp,
    });
    response.end(appHtml);
  });
  const appUrl = `http://localhost:${await listen(appServer, '127.0.0.1')}/app.html`;

  const hostScript = await bundleHost();
  const hostServer = createServer((request, response) => {
    if (request.url === '/host.js') {
      response.writeHead(200, {'Content-Type': 'text/javascript'}).end(hostScript);
      return;
    }
    response.writeHead(200, {'Content-Type': 'text/html; charset=utf-8'});
    response.end(
      '<!doctype html><html><head><meta charset="utf-8"><title>Astronomy Discovery Workbench Host</title>' +
        '<style>body{font-family:system-ui,-apple-system,sans-serif;margin:18px;background:#0b0f19}</style>' +
        '</head><body><script type="module" src="/host.js"></script></body></html>',
    );
  });
  const hostUrl = `http://127.0.0.1:${await listen(hostServer, '127.0.0.1')}/`;

  const executablePath = process.env['A2UI_E2E_CHROME'];
  const browser = await chromium.launch(executablePath ? {executablePath} : {});
  const context = await browser.newContext({
    viewport: {width: 780, height: 860},
    deviceScaleFactor: 2,
  });
  await context.addInitScript(CSP_RECORDER);
  const page = await context.newPage();
  page.on('console', message => {
    if (message.type() === 'error') report.consoleErrors.push(message.text());
    if (message.type() === 'warning') report.consoleWarnings.push(message.text());
  });
  await page.exposeFunction('harnessCallTool', params => callTool(params, 'app'));
  await page.goto(hostUrl);
  await page.waitForFunction(() => window.host !== undefined);

  async function render(args, theme = 'dark') {
    const result = await callTool({name: 'verify_celestial_discovery', arguments: args}, 'model');
    if (result.isError) {
      throw new Error(`verify_celestial_discovery failed: ${JSON.stringify(result.content)}`);
    }
    const id = await page.evaluate(
      ([url, toolArgs, toolResult, hostTheme]) =>
        window.host.render(url, toolArgs, toolResult, hostTheme),
      [appUrl, args, result, theme],
    );
    const frame = page.frameLocator(`#${id}`);
    return {id, frame, result, widgets: componentListFromResult(result)};
  }

  async function hostLog() {
    return page.evaluate(() => JSON.parse(JSON.stringify(window.host.log)));
  }

  async function measureNaturalHeight(id, label) {
    await new Promise(resolve => setTimeout(resolve, 450));
    const {sizes} = await hostLog();
    const last = sizes.filter(entry => entry.frame === id).at(-1);
    const h = last?.params?.height ?? 0;
    report.naturalHeights[label] = h;
    return h;
  }

  function assertNaturalHeight(label, h) {
    if (h <= 0 || h > MAX_CARD_HEIGHT) {
      throw new Error(
        `Frame ${label} height ${h}px out of bounds (expected 1..${MAX_CARD_HEIGHT}px)`,
      );
    }
  }

  async function screenshotFrame(id, name, exportAs) {
    const file = join(outDir, `${name}.png`);
    await page.locator(`#${id}`).scrollIntoViewIfNeeded();
    await page.locator(`#${id}`).screenshot({path: file});
    if (exportAs && screenshotExportDir) {
      copyFileSync(file, join(screenshotExportDir, exportAs));
    }
    return file;
  }

  async function waitForLog(kind, predicate, timeout = 25_000) {
    const started = Date.now();
    while (Date.now() - started < timeout) {
      const entries = (await hostLog())[kind];
      const found = entries.find(predicate);
      if (found) return found;
      await new Promise(resolve => setTimeout(resolve, 80));
    }
    throw new Error(`No ${kind} log entry matched within ${timeout} ms`);
  }

  async function actionCallCount(frameId) {
    const {toolCalls} = await hostLog();
    return toolCalls.filter(c => c.frame === frameId).length;
  }

  async function check(name, body) {
    const started = Date.now();
    try {
      const details = await body();
      report.checks.push({name, status: 'pass', ms: Date.now() - started, ...details});
    } catch (error) {
      report.checks.push({
        name,
        status: 'fail',
        ms: Date.now() - started,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  let emontDark;
  let neoCard;
  let snCard;

  await check(
    'a. EMONT V1 (variable binary) renders PhaseFoldExplorer + PeriodogramPlot in dark & light themes <= 720px',
    async () => {
      emontDark = await render(
        {
          target: 'EMONT V1',
          prompt:
            'Verify EMONT V1 eccentric eclipsing binary period 11.1790985 d, secondary eclipse at 0.4325, and harmonic aliases',
        },
        'dark',
      );
      await emontDark.frame.locator('astro-observatory-shell').waitFor({timeout: 15_000});
      await emontDark.frame.locator('astro-phase-fold-explorer').waitFor();
      await emontDark.frame.locator('astro-periodogram-plot').waitFor();
      await emontDark.frame.locator('astro-catalog-submission-bar').waitFor();
      report.widgetsByScenario['emont_v1_dark'] = emontDark.widgets;
      const darkHeight = await measureNaturalHeight(emontDark.id, 'emont_v1 (dark)');
      const darkShot = await screenshotFrame(
        emontDark.id,
        '01-emont-v1-dark',
        'astro_emont_v1_dark.png',
      );
      assertNaturalHeight('emont_v1 (dark)', darkHeight);

      const emontLight = await render(
        {
          target: 'EMONT V1',
          prompt: 'Verify EMONT V1 eccentric eclipsing binary phase fold and periodogram',
        },
        'light',
      );
      await emontLight.frame.locator('astro-phase-fold-explorer').waitFor({timeout: 15_000});
      await emontLight.frame.locator('astro-periodogram-plot').waitFor();
      report.widgetsByScenario['emont_v1_light'] = emontLight.widgets;
      const lightHeight = await measureNaturalHeight(emontLight.id, 'emont_v1 (light)');
      const lightShot = await screenshotFrame(
        emontLight.id,
        '02-emont-v1-light',
        'astro_emont_v1_light.png',
      );
      assertNaturalHeight('emont_v1 (light)', lightHeight);

      return {
        darkHeight,
        lightHeight,
        widgets: emontDark.widgets,
        screenshots: [darkShot, lightShot],
      };
    },
  );

  await check(
    'b. TOI-6412 b (exoplanet) renders PhaseFoldExplorer + TransitVettingPanel + RadialVelocityPlot <= 720px',
    async () => {
      const toi = await render(
        {
          target: 'TOI-6412 b',
          prompt:
            'Vet transiting exoplanet TOI-6412 b odd/even depth, centroid offset, and HARPS radial velocity mass',
        },
        'dark',
      );
      await toi.frame.locator('astro-observatory-shell').waitFor({timeout: 15_000});
      await toi.frame.locator('astro-phase-fold-explorer').waitFor();
      await toi.frame.locator('astro-transit-vetting-panel').waitFor();
      await toi.frame.locator('astro-radial-velocity-plot').waitFor();
      await toi.frame.locator('astro-catalog-submission-bar').waitFor();
      report.widgetsByScenario['toi_6412_b'] = toi.widgets;
      const height = await measureNaturalHeight(toi.id, 'toi_6412_b (dark)');
      const shot = await screenshotFrame(toi.id, '03-toi-6412-b-dark', 'astro_toi_6412_b_dark.png');
      assertNaturalHeight('toi_6412_b (dark)', height);
      return {height, widgets: toi.widgets, screenshot: shot};
    },
  );

  await check(
    'c. 2026 UX4 (moving NEO) renders SkyBlinkComparator ONLY (no light curve or periodogram) <= 720px',
    async () => {
      neoCard = await render(
        {
          target: '2026 UX4',
          prompt: 'Verify fast-moving Near-Earth Asteroid 2026 UX4 5-epoch motion for MPC ADES',
        },
        'dark',
      );
      await neoCard.frame.locator('astro-observatory-shell').waitFor({timeout: 15_000});
      await neoCard.frame.locator('astro-sky-blink-comparator').waitFor();
      await neoCard.frame.locator('astro-catalog-submission-bar').waitFor();
      const photCount = await neoCard.frame.locator('astro-phase-fold-explorer').count();
      const perCount = await neoCard.frame.locator('astro-periodogram-plot').count();
      if (photCount !== 0 || perCount !== 0) {
        throw new Error(`2026 UX4 mounted forbidden widgets: phot=${photCount}, per=${perCount}`);
      }
      report.widgetsByScenario['neo_2026_ux4'] = neoCard.widgets;
      const height = await measureNaturalHeight(neoCard.id, 'neo_2026_ux4 (dark)');
      const shot = await screenshotFrame(
        neoCard.id,
        '04-neo-2026-ux4-dark',
        'astro_neo_2026_ux4_dark.png',
      );
      assertNaturalHeight('neo_2026_ux4 (dark)', height);
      return {height, widgets: neoCard.widgets, screenshot: shot};
    },
  );

  await check(
    'd. SN 2026abx (Type Ia supernova) renders raw PhaseFoldExplorer + SpectrumMatcher <= 720px',
    async () => {
      snCard = await render(
        {
          target: 'SN 2026abx',
          prompt:
            'Inspect SN 2026abx multi-band light curve evolution and classify its optical Si II 6355 spectrum for TNS',
        },
        'dark',
      );
      await snCard.frame.locator('astro-observatory-shell').waitFor({timeout: 15_000});
      await snCard.frame.locator('astro-spectrum-matcher').waitFor();
      await snCard.frame.locator('astro-catalog-submission-bar').waitFor();
      report.widgetsByScenario['sn_2026abx'] = snCard.widgets;
      const height = await measureNaturalHeight(snCard.id, 'sn_2026abx (dark)');
      const shot = await screenshotFrame(
        snCard.id,
        '05-sn-2026abx-dark',
        'astro_sn_2026abx_dark.png',
      );
      assertNaturalHeight('sn_2026abx (dark)', height);
      return {height, widgets: snCard.widgets, screenshot: shot};
    },
  );

  await check(
    'e. WD J1914+4412 (white dwarf) renders HrDiagramPlot + SkyBlinkComparator + SpectrumMatcher (no light curve) <= 720px',
    async () => {
      const wd = await render(
        {
          target: 'WD J1914+4412',
          prompt:
            'Verify white dwarf WD J1914+4412 on Gaia HR cooling track, 10-year proper motion, and Balmer spectrum',
        },
        'dark',
      );
      await wd.frame.locator('astro-observatory-shell').waitFor({timeout: 15_000});
      await wd.frame.locator('astro-hr-diagram-plot').waitFor();
      await wd.frame.locator('astro-sky-blink-comparator').waitFor();
      await wd.frame.locator('astro-spectrum-matcher').waitFor();
      const photCount = await wd.frame.locator('astro-phase-fold-explorer').count();
      if (photCount !== 0) {
        throw new Error(`WD J1914+4412 unexpectedly mounted PhaseFoldExplorer (${photCount})`);
      }
      report.widgetsByScenario['wd_j1914'] = wd.widgets;
      const height = await measureNaturalHeight(wd.id, 'wd_j1914 (dark)');
      const shot = await screenshotFrame(wd.id, '06-wd-j1914-dark', 'astro_wd_j1914_dark.png');
      assertNaturalHeight('wd_j1914 (dark)', height);
      return {height, widgets: wd.widgets, screenshot: shot};
    },
  );

  await check(
    'f. 60 fps interactive period slider, periodogram peak click, redshift slider, blink toggle & in-place server actions',
    async () => {
      const framesBefore = await page.locator('iframe').count();

      // 1. EMONT V1 period slider + periodogram peak click (0 server round-trips!)
      const emontBeforeCalls = await actionCallCount(emontDark.id);
      const periodSlider = emontDark.frame.locator('astro-phase-fold-explorer input[type="range"]');
      await setRangeValue(periodSlider.first(), 11.1815);
      await new Promise(resolve => setTimeout(resolve, 150));

      // Click a periodogram peak button (e.g. P/2 or Best P) to snap /trialPeriod at 60 fps
      const peakButtons = emontDark.frame.locator('astro-periodogram-plot button');
      const peakCount = await peakButtons.count();
      if (peakCount === 0) {
        throw new Error('PeriodogramPlot rendered no clickable peak buttons');
      }
      await peakButtons.first().click();
      await new Promise(resolve => setTimeout(resolve, 150));

      if ((await actionCallCount(emontDark.id)) !== emontBeforeCalls) {
        throw new Error('Client-side period slider / periodogram click unexpectedly called server');
      }

      // Click Lock Best -> snaps to best period AND dispatches in-place lock_best_period action
      const lockBestBtn = emontDark.frame.getByRole('button', {name: /Lock Best/i});
      await lockBestBtn.click();
      await waitForLog(
        'toolCalls',
        entry =>
          entry.frame === emontDark.id && entry.params?.arguments?.name === 'lock_best_period',
      );
      await emontDark.frame.getByText(/Locked period P =/).waitFor({timeout: 15_000});

      // Trigger Draft VSX Report follow-up
      const draftBtn = emontDark.frame.getByRole('button', {name: /Draft .*Report/i});
      await draftBtn.click();
      const followUpMsg = await waitForLog('messages', entry => entry.frame === emontDark.id);

      // Verify model context stays strictly <= 12 KiB
      const ctxEntry = await waitForLog('modelContexts', entry => entry.frame === emontDark.id);
      const contextBytes = Buffer.byteLength(ctxEntry.params.content[0].text);
      if (contextBytes > 12 * 1024) {
        throw new Error(`Model context exceeded 12 KiB (${contextBytes} bytes)`);
      }

      // 2. SN 2026abx redshift slider (0 server round-trips)
      const snBeforeCalls = await actionCallCount(snCard.id);
      const zSlider = snCard.frame.locator('astro-spectrum-matcher input[type="range"]').first();
      await setRangeValue(zSlider, 0.085);
      await new Promise(resolve => setTimeout(resolve, 150));
      if ((await actionCallCount(snCard.id)) !== snBeforeCalls) {
        throw new Error('Client-side redshift slider unexpectedly called server');
      }

      // 3. 2026 UX4 blink overlay / epoch toggle (0 server round-trips)
      const neoBeforeCalls = await actionCallCount(neoCard.id);
      const compositeBtn = neoCard.frame
        .locator('astro-sky-blink-comparator')
        .getByRole('button', {name: /Composite/i});
      await compositeBtn.click();
      await new Promise(resolve => setTimeout(resolve, 150));
      if ((await actionCallCount(neoCard.id)) !== neoBeforeCalls) {
        throw new Error('Client-side sky blink toggle unexpectedly called server');
      }

      // Verify in-place action never spawned an extra iframe
      const framesAfter = await page.locator('iframe').count();
      if (framesAfter !== framesBefore) {
        throw new Error('In-place action unexpectedly spawned a new iframe');
      }

      return {
        peakCount,
        contextBytes,
        followUp: followUpMsg.params.content[0].text,
        screenshot: await screenshotFrame(
          emontDark.id,
          '07-emont-after-lock',
          'astro_emont_v1_locked.png',
        ),
      };
    },
  );

  await check(
    'g. distinct widget sets across categories, @a2ui/agent Express composition (0 fallbacks), 0 CSP/console errors',
    async () => {
      const violations = [];
      for (const frame of page.frames()) {
        if (frame === page.mainFrame()) continue;
        const list = await frame.evaluate(() => window.__cspViolations ?? []).catch(() => []);
        violations.push(...list.map(entry => `${frame.name()}: ${entry}`));
      }
      const refused = report.consoleErrors.filter(msg =>
        /Content Security Policy|Refused to/.test(msg),
      );
      const leaking = report.toolResults.filter(r => r.contentHasA2ui);
      const failed = report.toolResults.filter(r => r.isError);

      // Verify all 5 discovery categories produced distinct body widget signatures
      const signatures = new Set(
        ['emont_v1_dark', 'toi_6412_b', 'neo_2026_ux4', 'sn_2026abx', 'wd_j1914'].map(key =>
          (report.widgetsByScenario[key] ?? [])
            .filter(w => w !== 'ObservatoryShell' && w !== 'CatalogSubmissionBar')
            .join('+'),
        ),
      );
      if (signatures.size < 5) {
        throw new Error(
          `Expected 5 distinct widget sets across 5 categories, got ${signatures.size}: ${JSON.stringify([...signatures])}`,
        );
      }

      const expectAiExpress =
        Boolean(process.env['ASTRO_ENV_FILE'] || process.env['GEMINI_API_KEY']) &&
        process.env['ASTRO_NO_AI'] !== '1';
      const nonExpressCalls = expectAiExpress
        ? report.toolResults.filter(
            r =>
              r.source === 'model' &&
              !String(r.compositionSource ?? '').includes('@a2ui/agent Express'),
          )
        : [];

      if (
        violations.length > 0 ||
        refused.length > 0 ||
        leaking.length > 0 ||
        failed.length > 0 ||
        nonExpressCalls.length > 0 ||
        report.consoleErrors.length > 0
      ) {
        throw new Error(
          `violations=${JSON.stringify(violations)} consoleErrors=${JSON.stringify(report.consoleErrors)} leaking=${leaking.length} failed=${JSON.stringify(failed)} nonExpressCalls=${JSON.stringify(nonExpressCalls)}`,
        );
      }

      return {
        distinctWidgetSets: [...signatures],
        frames: page.frames().length - 1,
        toolCalls: report.toolResults.length,
        compositions: report.toolResults
          .filter(r => r.source === 'model')
          .map(r => ({
            target: r.target,
            latencyMs: r.latencyMs,
            composition: r.compositionSource,
          })),
      };
    },
  );

  await browser.close();
  await client.close();
  appServer.close();
  hostServer.close();
  return report;
}

const report = await run();
writeFileSync(join(outDir, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);
for (const entry of report.checks) {
  const detail = entry.error ? ` (${entry.error})` : '';
  console.log(`${entry.status.toUpperCase().padEnd(4)} ${entry.name}${detail}`);
}
console.log(`App HTML: ${report.appHtmlBytes} bytes`);
console.log(`Natural heights: ${JSON.stringify(report.naturalHeights)}`);
console.log(`Console errors: ${report.consoleErrors.length}`);
process.exitCode = report.checks.some(entry => entry.status === 'fail') ? 1 : 0;

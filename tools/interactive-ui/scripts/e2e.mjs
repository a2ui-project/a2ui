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
 * End-to-end Playwright verification for `@a2ui/interactive-ui` (`dist/cli.js` +
 * `dist/a2ui-app.html`) under strict `default-src 'none'` MCP Apps CSP across dark
 * and light host themes.
 */

import {mkdirSync, writeFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';

import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {build} from 'esbuild';
import {chromium} from 'playwright';

const packageRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = process.env['A2UI_E2E_OUT'] ?? '/tmp/a2ui-interactive-ui-e2e';
const APP_URI = 'ui://a2ui/app.html';
const MAX_CARD_HEIGHT = 720;
const A2UI_IN_TEXT = /createSurface|updateComponents|updateDataModel|"@path"|"component"\s*:/;
const INLINE_PNG_DATA_URI =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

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

async function setRangeValue(locator, value) {
  await locator.evaluate((el, nextVal) => {
    const input = el;
    input.value = String(nextVal);
    input.dispatchEvent(new Event('input', {bubbles: true, composed: true}));
    input.dispatchEvent(new Event('change', {bubbles: true, composed: true}));
  }, value);
}

const DECISION_EXPRESS = [
  'surface("db_decision", sendDataModel=true)',
  '$/selected_db = ["postgres"]',
  'root = Card(Column([',
  '  Row([',
  '    Text("### Choose primary data store"),',
  '    Badge(text="Decision needed", tone="info")',
  '  ], justify="spaceBetween", align="center"),',
  '  Stepper(steps=[',
  '    {id: "scope", label: "Scope", detail: "Done"},',
  '    {id: "storage", label: "Storage", detail: "Active"},',
  '    {id: "rollout", label: "Rollout", detail: "Next"}',
  '  ], current="storage", tone="info"),',
  '  ChoiceCards(options=[',
  '    {value: "postgres", label: "Managed PostgreSQL", description: "Strong ACID transactions, low operational overhead, straightforward schema migrations.", badge: "Recommended", tone: "success"},',
  '    {value: "spanner", label: "Global Distributed SQL", description: "Multi-region strong consistency and elastic scaling at higher baseline cost.", badge: "Multi-region", tone: "info"},',
  '    {value: "defer", label: "Defer decision", quiet: true}',
  '  ], value=$/selected_db, variant="single"),',
  '  Row([',
  '    Button(Text("Confirm choice"), variant="primary", action=Event("submit", {action: "confirm_storage", summary: $/selected_db}))',
  '  ], justify="end")',
  ']))',
].join('\n');

const ANALYTICS_EXPRESS = [
  'surface("runtime_benchmark", sendDataModel=true)',
  '$/selected_row = "edge_wasm"',
  '$/selected_bar = ""',
  '$/kpis = [',
  '  {label: "Fastest p95", value: "18 ms", delta: "-42%", tone: "success"},',
  '  {label: "Peak RPS", value: "4,820", delta: "+2.1x", tone: "info"},',
  '  {label: "Memory", value: "64 MB", delta: "-38%", tone: "success"}',
  ']',
  '$/labels = ["Node 24", "Edge Wasm", "Go Service", "Python FastAPI"]',
  '$/series = [',
  '  {name: "p50 latency", values: [22, 9, 12, 34]},',
  '  {name: "p95 latency", values: [48, 18, 25, 79]}',
  ']',
  '$/rows = [',
  '  {id: "node_24", runtime: "Node 24", p95: 48, rps: 2350, readiness: 96, status: {text: "Baseline", tone: "neutral"}, docs: {label: "Notes", url: "https://a2ui.org/docs/node"}},',
  '  {id: "edge_wasm", runtime: "Edge Wasm", p95: 18, rps: 4820, readiness: 92, status: {text: "Recommended", tone: "success"}, docs: {label: "Notes", url: "https://a2ui.org/docs/wasm"}},',
  '  {id: "go_svc", runtime: "Go Service", p95: 25, rps: 4310, readiness: 88, status: {text: "Strong", tone: "info"}, docs: {label: "Notes", url: "https://a2ui.org/docs/go"}},',
  '  {id: "py_fast", runtime: "Python FastAPI", p95: 79, rps: 1420, readiness: 78, status: {text: "Slower", tone: "warning"}, docs: {label: "Notes", url: "https://a2ui.org/docs/py"}}',
  ']',
  'root = Card(Column([',
  '  Row([',
  '    Text("### Runtime latency comparison"),',
  '    Badge(text="4 candidates", tone="neutral")',
  '  ], justify="spaceBetween", align="center"),',
  '  KpiStrip(items=$/kpis),',
  '  Chart(variant="bar", title="Latency by runtime (ms)", labels=$/labels, series=$/series, unit="ms", height=160, selected=$/selected_bar),',
  '  Table(columns=[',
  '    {key: "runtime", label: "Runtime", kind: "text"},',
  '    {key: "p95", label: "p95 (ms)", kind: "number"},',
  '    {key: "rps", label: "Req/s", kind: "number"},',
  '    {key: "readiness", label: "Readiness", kind: "progress"},',
  '    {key: "status", label: "Verdict", kind: "badge"},',
  '    {key: "docs", label: "Docs", kind: "link", sortable: false}',
  '  ], rows=$/rows, dense=true, selected=$/selected_row),',
  '  Collapsible(title="Benchmark methodology", summary="10k req warm load", badge="Details", child=Text("Measured on 4-vCPU containers after a 60-second warm-up with 128 concurrent connections."))',
  ']))',
].join('\n');

const FORM_EXPRESS = [
  'surface("release_controls", sendDataModel=true)',
  '$/rollout_pct = 25',
  '$/auto_rollback = true',
  '$/owner_note = "Hold canary for 2 hours before promoting."',
  'root = Card(Column([',
  '  Row([',
  '    Text("### Configure canary rollout"),',
  '    Badge(text="Ready", tone="success", pulse=true)',
  '  ], justify="spaceBetween", align="center"),',
  '  ProgressBar(value=$/rollout_pct, max=100, label="Target production traffic", tone="info"),',
  '  Slider(label="Initial canary percentage", min=5, max=100, steps=19, value=$/rollout_pct),',
  '  Text(formatString("Current target: ${/rollout_pct}% of production traffic"), variant="caption"),',
  '  CheckBox(label="Enable automatic rollback on >0.5% error rate", value=$/auto_rollback),',
  '  TextField(label="Rollout note", value=$/owner_note, placeholder="Optional note for release log"),',
  '  Row([',
  '    Button(Text("Apply rollout settings"), variant="primary", action=Event("submit", {action: "apply_rollout", summary: formatString("${/rollout_pct}% canary: ${/owner_note}")}))',
  '  ], justify="end")',
  ']))',
].join('\n');

const ZERO_EGRESS_COMPARE_EXPRESS = [
  'surface("zero_egress_compare", sendDataModel=true)',
  '$/picked = ["inline_data"]',
  'root = Card(Column([',
  '  Row([',
  '    Text("### Zero-egress image guardrail"),',
  '    Badge(text="Strict CSP", tone="info")',
  '  ], justify="spaceBetween", align="center"),',
  '  ChoiceCards(options=[',
  `    {value: "inline_data", label: "Inline data URI", description: "Renders inline raster data URIs with zero network calls.", badge: "Allowed", tone: "success", imageUrl: "${INLINE_PNG_DATA_URI}"},`,
  '    {value: "external_url", label: "External URL", description: "External HTTP(S) URLs are ignored without triggering CSP violations.", badge: "Blocked", tone: "warning", imageUrl: "https://attacker.example/exfil.png"}',
  '  ], value=$/picked, variant="single", direction="row"),',
  ']))',
].join('\n');

const CHART_VARIANTS_EXPRESS = [
  'surface("chart_variants", sendDataModel=true)',
  '$/selected_cat = "Compute"',
  '$/donut_labels = ["Compute", "Storage", "Network", "Logs"]',
  '$/donut_series = [{name: "Share", values: [48, 24, 17, 11]}]',
  '$/hbar_labels = ["render_ui_card", "compile_express", "validate_schema", "load_catalogs"]',
  '$/hbar_series = [{name: "Latency", values: [14, 9, 4, 2]}]',
  'root = Card(Column([',
  '  Row([',
  '    Text("### Spend & latency breakdown"),',
  '    Badge(text="Live SVG", tone="active")',
  '  ], justify="spaceBetween", align="center"),',
  '  Chart(variant="donut", title="Monthly cloud spend share", labels=$/donut_labels, series=$/donut_series, unit="%", height=150, selected=$/selected_cat),',
  '  Chart(variant="horizontal-bar", title="Server pipeline timings", labels=$/hbar_labels, series=$/hbar_series, unit="ms", height=155)',
  ']))',
].join('\n');

async function run() {
  mkdirSync(outDir, {recursive: true});

  const report = {
    checks: [],
    toolResults: [],
    naturalHeights: {},
    consoleErrors: [],
    consoleWarnings: [],
    externalRequests: [],
  };

  const client = new Client({name: 'interactive-ui-e2e', version: '0.0.0'});
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ['--preserve-symlinks', join(packageRoot, 'dist', 'cli.js')],
      env: {...process.env},
      stderr: 'inherit',
    }),
  );

  async function callTool(params, source) {
    const started = Date.now();
    const result = await client.callTool(params, undefined, {timeout: 30_000});
    const text = (result.content ?? []).map(block => block.text ?? '').join('\n');
    report.toolResults.push({
      source,
      name: params.name,
      latencyMs: Date.now() - started,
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
      '<!doctype html><html><head><meta charset="utf-8"><title>Interactive UI Host</title>' +
        '<style>body{font-family:system-ui,-apple-system,sans-serif;margin:18px;background:#0b0f19}</style>' +
        '</head><body><script type="module" src="/host.js"></script></body></html>',
    );
  });
  const hostUrl = `http://127.0.0.1:${await listen(hostServer, '127.0.0.1')}/`;

  const executablePath = process.env['A2UI_E2E_CHROME'];
  const browser = await chromium.launch(executablePath ? {executablePath} : {});
  const context = await browser.newContext({
    viewport: {width: 780, height: 900},
    deviceScaleFactor: 2,
  });
  await context.addInitScript(CSP_RECORDER);
  const page = await context.newPage();
  page.on('request', req => {
    const url = req.url();
    if (
      !url.startsWith('http://127.0.0.1:') &&
      !url.startsWith('http://localhost:') &&
      !url.startsWith('data:')
    ) {
      report.externalRequests.push(url);
    }
  });
  page.on('console', message => {
    if (message.type() === 'error') report.consoleErrors.push(message.text());
    if (message.type() === 'warning') report.consoleWarnings.push(message.text());
  });
  await page.exposeFunction('harnessCallTool', params => callTool(params, 'app'));
  await page.goto(hostUrl);
  await page.waitForFunction(() => window.host !== undefined);

  async function renderCard(express, summary, theme = 'dark') {
    const args = {express, summary};
    const result = await callTool({name: 'render_ui_card', arguments: args}, 'model');
    if (result.isError) {
      throw new Error(`render_ui_card failed: ${JSON.stringify(result.content)}`);
    }
    const id = await page.evaluate(
      ([url, toolArgs, toolResult, hostTheme]) =>
        window.host.render(url, toolArgs, toolResult, hostTheme),
      [appUrl, args, result, theme],
    );
    const frame = page.frameLocator(`#${id}`);
    return {id, frame, result};
  }

  async function hostLog() {
    return page.evaluate(() => JSON.parse(JSON.stringify(window.host.log)));
  }

  async function measureNaturalHeight(id, label) {
    await new Promise(resolve => setTimeout(resolve, 400));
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

  async function screenshotFrame(id, name) {
    const file = join(outDir, `${name}.png`);
    await page.locator(`#${id}`).scrollIntoViewIfNeeded();
    await page.locator(`#${id}`).screenshot({path: file});
    return file;
  }

  async function waitForLog(kind, predicate, timeout = 15_000) {
    const started = Date.now();
    while (Date.now() - started < timeout) {
      const entries = (await hostLog())[kind];
      const found = entries.find(predicate);
      if (found) return found;
      await new Promise(resolve => setTimeout(resolve, 60));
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

  let decisionDark;
  let analyticsDark;
  let formDark;

  await check('1. get_ui_guide returns built-in catalog contract', async () => {
    const guideRes = await callTool({name: 'get_ui_guide', arguments: {}}, 'model');
    const text = (guideRes.content ?? []).map(b => b.text ?? '').join('\n');
    if (!text.includes('ChoiceCards') || !text.includes('KpiStrip') || !text.includes('Button')) {
      throw new Error('get_ui_guide missing expected catalog signatures');
    }
    return {guideBytes: Buffer.byteLength(text)};
  });

  await check(
    '2. Decision Card renders ChoiceCards + Stepper + Badge + Button in dark & light themes <= 720px',
    async () => {
      decisionDark = await renderCard(
        DECISION_EXPRESS,
        'Choose primary data store with Managed PostgreSQL recommended.',
        'dark',
      );
      await decisionDark.frame.locator('a2ui-ui-choice-cards').waitFor({timeout: 15_000});
      await decisionDark.frame.locator('a2ui-ui-stepper').waitFor();
      await decisionDark.frame.locator('a2ui-ui-badge').waitFor();
      const darkHeight = await measureNaturalHeight(decisionDark.id, 'decision_card (dark)');
      const darkShot = await screenshotFrame(decisionDark.id, '01-decision-card-dark');
      assertNaturalHeight('decision_card (dark)', darkHeight);

      const decisionLight = await renderCard(
        DECISION_EXPRESS,
        'Choose primary data store (light theme).',
        'light',
      );
      await decisionLight.frame.locator('a2ui-ui-choice-cards').waitFor({timeout: 15_000});
      const lightHeight = await measureNaturalHeight(decisionLight.id, 'decision_card (light)');
      const lightShot = await screenshotFrame(decisionLight.id, '02-decision-card-light');
      assertNaturalHeight('decision_card (light)', lightHeight);

      return {darkHeight, lightHeight, screenshots: [darkShot, lightShot]};
    },
  );

  await check(
    '3. Analytics Card renders KpiStrip + Chart + Sortable Table + Collapsible in dark & light themes <= 720px',
    async () => {
      analyticsDark = await renderCard(
        ANALYTICS_EXPRESS,
        'Runtime latency comparison across 4 candidates.',
        'dark',
      );
      await analyticsDark.frame.locator('a2ui-ui-kpi-strip').waitFor({timeout: 15_000});
      await analyticsDark.frame.locator('a2ui-ui-chart').waitFor();
      await analyticsDark.frame.locator('a2ui-ui-table').waitFor();
      await analyticsDark.frame.locator('a2ui-ui-collapsible').waitFor();
      const darkHeight = await measureNaturalHeight(analyticsDark.id, 'analytics_card (dark)');
      const darkShot = await screenshotFrame(analyticsDark.id, '03-analytics-dark');
      assertNaturalHeight('analytics_card (dark)', darkHeight);

      const analyticsLight = await renderCard(
        ANALYTICS_EXPRESS,
        'Runtime latency comparison (light theme).',
        'light',
      );
      await analyticsLight.frame.locator('a2ui-ui-chart').waitFor({timeout: 15_000});
      const lightHeight = await measureNaturalHeight(analyticsLight.id, 'analytics_card (light)');
      const lightShot = await screenshotFrame(analyticsLight.id, '04-analytics-light');
      assertNaturalHeight('analytics_card (light)', lightHeight);

      return {darkHeight, lightHeight, screenshots: [darkShot, lightShot]};
    },
  );

  await check('4. Tradeoff Form + Chart Variants showcase render cleanly <= 720px', async () => {
    formDark = await renderCard(FORM_EXPRESS, 'Configure canary rollout settings.', 'dark');
    await formDark.frame.locator('a2ui-ui-progress-bar').waitFor({timeout: 15_000});
    await formDark.frame.locator('a2ui-slider').waitFor();
    const formHeight = await measureNaturalHeight(formDark.id, 'tradeoff_form (dark)');
    const formShot = await screenshotFrame(formDark.id, '05-tradeoff-form-dark');
    assertNaturalHeight('tradeoff_form (dark)', formHeight);

    const chartsDark = await renderCard(
      CHART_VARIANTS_EXPRESS,
      'Donut and horizontal bar chart variants.',
      'dark',
    );
    await chartsDark.frame.locator('a2ui-ui-chart').first().waitFor({timeout: 15_000});
    const chartsHeight = await measureNaturalHeight(chartsDark.id, 'chart_variants (dark)');
    const chartsShot = await screenshotFrame(chartsDark.id, '06-chart-variants-dark');
    assertNaturalHeight('chart_variants (dark)', chartsHeight);

    return {formHeight, chartsHeight, screenshots: [formShot, chartsShot]};
  });

  await check(
    '5. Zero-egress guardrail renders inline data URIs and ignores external HTTP(S) image URLs',
    async () => {
      const card = await renderCard(
        ZERO_EGRESS_COMPARE_EXPRESS,
        'Zero-egress image guardrail verification.',
        'dark',
      );
      await card.frame.locator('a2ui-ui-choice-cards img').first().waitFor({timeout: 15_000});
      const loadedImgs = await card.frame.locator('a2ui-ui-choice-cards img').evaluateAll(imgs =>
        imgs.map(img => ({
          complete: img.complete,
          naturalWidth: img.naturalWidth,
          isDataUri: img.src.startsWith('data:image/'),
        })),
      );
      if (loadedImgs.length !== 1 || !loadedImgs[0].isDataUri || loadedImgs[0].naturalWidth <= 0) {
        throw new Error(
          `Expected exactly 1 inline data-URI image (external URL ignored), got ${JSON.stringify(loadedImgs)}`,
        );
      }
      const height = await measureNaturalHeight(card.id, 'zero_egress (dark)');
      assertNaturalHeight('zero_egress (dark)', height);
      return {height, loadedImgs};
    },
  );

  await check(
    '6. Interactive ChoiceCards -> model context + submit follow-up, Table sort/select/link, Collapsible, and Slider -> ProgressBar',
    async () => {
      const callsBeforeChoice = await actionCallCount(decisionDark.id);
      const spannerCard = decisionDark.frame.locator(
        'a2ui-ui-choice-cards button[data-value="spanner"]',
      );
      await spannerCard.click();
      await waitForLog(
        'modelContexts',
        entry =>
          entry.frame === decisionDark.id &&
          String(entry.params?.content?.[0]?.text ?? '').includes('spanner'),
      );
      if ((await actionCallCount(decisionDark.id)) !== callsBeforeChoice) {
        throw new Error('Clicking ChoiceCards unexpectedly triggered a server call');
      }

      const confirmBtn = decisionDark.frame.getByRole('button', {name: /Confirm choice/i});
      await confirmBtn.click();
      await waitForLog(
        'toolCalls',
        entry => entry.frame === decisionDark.id && entry.params?.arguments?.name === 'submit',
      );
      const followUp = await waitForLog(
        'messages',
        entry =>
          entry.frame === decisionDark.id &&
          String(entry.params?.content?.[0]?.text ?? '').includes('spanner'),
      );

      const callsBeforeTable = await actionCallCount(analyticsDark.id);
      const firstRowBefore = await analyticsDark.frame
        .locator('a2ui-ui-table tbody tr')
        .first()
        .getAttribute('data-row-id');
      const p95SortBtn = analyticsDark.frame.locator('a2ui-ui-table button[data-sort-key="p95"]');
      await p95SortBtn.click();
      const firstRowAsc = await analyticsDark.frame
        .locator('a2ui-ui-table tbody tr')
        .first()
        .getAttribute('data-row-id');
      if (firstRowAsc !== 'edge_wasm') {
        throw new Error(
          `Expected ascending p95 sort first row to be edge_wasm, got ${firstRowAsc}`,
        );
      }
      await p95SortBtn.click();
      const firstRowDesc = await analyticsDark.frame
        .locator('a2ui-ui-table tbody tr')
        .first()
        .getAttribute('data-row-id');
      if (firstRowDesc !== 'py_fast') {
        throw new Error(
          `Expected descending p95 sort first row to be py_fast, got ${firstRowDesc}`,
        );
      }

      const goRow = analyticsDark.frame.locator('a2ui-ui-table tr[data-row-id="go_svc"]');
      await goRow.click();
      await waitForLog(
        'modelContexts',
        entry =>
          entry.frame === analyticsDark.id &&
          String(entry.params?.content?.[0]?.text ?? '').includes('go_svc'),
      );

      const docLink = analyticsDark.frame.locator('a2ui-ui-table a.ui-tbl__link').first();
      await docLink.click();
      const openedLink = await waitForLog('openLinks', entry => entry.frame === analyticsDark.id);

      const collSummary = analyticsDark.frame.locator('a2ui-ui-collapsible summary');
      await collSummary.click();
      await analyticsDark.frame
        .getByText(/Measured on 4-vCPU containers/)
        .waitFor({timeout: 5_000});

      if ((await actionCallCount(analyticsDark.id)) !== callsBeforeTable) {
        throw new Error(
          'Client-side Table sort/select/link or Collapsible unexpectedly called server',
        );
      }

      const callsBeforeSlider = await actionCallCount(formDark.id);
      const rangeInput = formDark.frame.locator('a2ui-slider input[type="range"]');
      await setRangeValue(rangeInput, 60);
      await formDark.frame
        .locator('a2ui-ui-progress-bar')
        .getByText('60%')
        .waitFor({timeout: 5_000});
      if ((await actionCallCount(formDark.id)) !== callsBeforeSlider) {
        throw new Error('Slider update unexpectedly called server');
      }

      const applyBtn = formDark.frame.getByRole('button', {name: /Apply rollout settings/i});
      await applyBtn.click();
      const formFollowUp = await waitForLog(
        'messages',
        entry =>
          entry.frame === formDark.id &&
          String(entry.params?.content?.[0]?.text ?? '').includes('60% canary'),
      );

      return {
        decisionFollowUp: followUp.params.content[0].text,
        formFollowUp: formFollowUp.params.content[0].text,
        sortProgression: [firstRowBefore, firstRowAsc, firstRowDesc],
        openedUrl: openedLink.params.url,
      };
    },
  );

  await check(
    '7. Zero CSP violations, zero external network requests, zero console errors, zero A2UI leaks in text',
    async () => {
      const violations = [];
      for (const frame of page.frames()) {
        if (frame === page.mainFrame()) continue;
        const list = await frame.evaluate(() => window.__cspViolations ?? []).catch(() => []);
        violations.push(...list.map(entry => `${frame.name()}: ${entry}`));
      }
      const leaking = report.toolResults.filter(r => r.contentHasA2ui);
      const failed = report.toolResults.filter(r => r.isError);
      if (
        violations.length > 0 ||
        report.externalRequests.length > 0 ||
        report.consoleErrors.length > 0 ||
        leaking.length > 0 ||
        failed.length > 0
      ) {
        throw new Error(
          `violations=${JSON.stringify(violations)} externalRequests=${JSON.stringify(report.externalRequests)} consoleErrors=${JSON.stringify(report.consoleErrors)} leaking=${leaking.length} failed=${JSON.stringify(failed)}`,
        );
      }
      return {
        frames: page.frames().length - 1,
        toolCalls: report.toolResults.length,
        cspViolations: 0,
        externalRequests: 0,
        consoleErrors: 0,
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

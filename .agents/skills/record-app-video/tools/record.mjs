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
 * Records a web app going through a scenario.
 *
 * Usage:
 *   node record.mjs <url> <out.webm> [--scenario <file.mjs>] [--size <size>]
 *     [--shots <dir>] [-- <scenario args>...]
 *
 * --scenario is a module whose default export drives the app; see
 * scenarios/tour.mjs, the default, which scrolls through the page. It gets a
 * context with the page and helpers, described at `Context` below. Arguments
 * after `--` are passed to it as `args`.
 *
 * --size is phone (390x844, the default), tablet (820x1180), desktop
 * (1280x800), or <width>x<height>.
 *
 * --shots saves the screenshots the scenario takes with `shot()`, to check the
 * run without playing the video.
 *
 * Works for Flutter web apps, whose semantics tree is turned on so their
 * widgets can be found by role and name, and for any other web app.
 */
import {chromium} from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const SIZES = {
  phone: {width: 390, height: 844},
  tablet: {width: 820, height: 1180},
  desktop: {width: 1280, height: 800},
};
const USAGE =
  'Usage: node record.mjs <url> <out.webm> [--scenario <file.mjs>] [--size <size>] ' +
  '[--shots <dir>] [-- <scenario args>...]';

const argv = process.argv.slice(2);
const split = argv.indexOf('--');
const own = split === -1 ? argv : argv.slice(0, split);
const scenarioArgs = split === -1 ? [] : argv.slice(split + 1);
// An option given without a value is a mistake, not a request for the default.
const option = name => {
  if (!own.includes(name)) return null;
  const value = own[own.indexOf(name) + 1];
  if (value === undefined || value.startsWith('--')) throw new Error(USAGE);
  return value;
};

// The URL and the output come first, so an option in their place is a mistake.
const [url, out] = own;
if (!url || !out || url.startsWith('--') || out.startsWith('--')) throw new Error(USAGE);

// Videos and screenshots are attached to issues and pull requests, never
// committed, so they must be written outside any git checkout.
const refuseInsideCheckout = target => {
  for (let dir = path.resolve(target); ; dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, '.git'))) {
      throw new Error(
        `${target} is inside the git checkout ${dir}: record outside it, such as in a scratchpad.`,
      );
    }
    if (dir === path.dirname(dir)) break;
  }
};
refuseInsideCheckout(path.dirname(out));

const sizeName = option('--size') ?? 'phone';
const custom = sizeName.match(/^(\d+)x(\d+)$/);
const size =
  SIZES[sizeName] ?? (custom ? {width: Number(custom[1]), height: Number(custom[2])} : null);
if (!size) throw new Error(`Unknown size ${sizeName}. ${USAGE}`);

const here = path.dirname(fileURLToPath(import.meta.url));
const scenarioPath = path.resolve(option('--scenario') ?? path.join(here, 'scenarios/tour.mjs'));
const {default: scenario} = await import(pathToFileURL(scenarioPath).href);

const shotsDir = option('--shots');
if (shotsDir) {
  refuseInsideCheckout(shotsDir);
  fs.mkdirSync(shotsDir, {recursive: true});
}

// Playwright names the file itself, so it records into a directory of its own.
const recordDir = path.join(path.dirname(out), `.recording-${path.basename(out, '.webm')}`);
fs.rmSync(recordDir, {recursive: true, force: true});
fs.mkdirSync(recordDir, {recursive: true});

const browser = await chromium.launch();
let context;
let page;
try {
  context = await browser.newContext({
    viewport: size,
    deviceScaleFactor: 1,
    recordVideo: {dir: recordDir, size},
  });
  page = await context.newPage();
} catch (error) {
  await browser.close();
  fs.rmSync(recordDir, {recursive: true, force: true});
  throw error;
}

const beat = (ms = 1200) => new Promise(r => setTimeout(r, ms));
const note = m => console.log(`${new Date().toISOString().slice(11, 19)} ${m}`);
let shots = 0;

/**
 * What a scenario gets.
 *
 * @typedef {object} Context
 * @property {import('playwright').Page} page The page, already at the app.
 * @property {{width: number, height: number}} size The size of the page.
 * @property {string[]} args The arguments given after `--`.
 * @property {(message: string) => void} note Logs a step, with the time.
 * @property {(ms?: number) => Promise<void>} beat Waits, so a viewer can follow.
 * @property {() => Promise<void>} shot Saves a numbered screenshot to --shots.
 * @property {(name: string) => import('playwright').Locator} button The
 *   buttons with exactly this accessible name.
 * @property {(name: string) => Promise<void>} press Presses the newest button
 *   with exactly this accessible name.
 * @property {(text: string) => Promise<void>} type Types into the last
 *   enabled text field, at a speed a viewer can follow.
 * @property {(steps?: number) => Promise<void>} scroll Scrolls the middle of
 *   the page by `steps` wheel steps: down when positive, up when negative.
 */

const button = name => page.getByRole('button', {name, exact: true});

/** @type {Context} */
const ctx = {
  page,
  size,
  args: scenarioArgs,
  note,
  beat,
  async shot() {
    if (!shotsDir) return;
    await page.screenshot({path: path.join(shotsDir, `${String(++shots).padStart(2, '0')}.png`)});
  },
  button,
  // Flutter's semantics nodes overlap, so a pointer click can land on another
  // node and be lost. A click dispatched on the node itself reaches the
  // widget, and it works the same on an HTML button.
  async press(name) {
    await button(name)
      .last()
      .evaluate(el => el.click());
  },
  async type(text) {
    await page.getByRole('textbox', {disabled: false}).last().click();
    // A Flutter field drops a key typed right after it takes focus.
    await beat(500);
    await page.keyboard.type(text, {delay: 35});
    await beat(600);
  },
  async scroll(steps = 12) {
    await page.mouse.move(size.width / 2, size.height / 2);
    for (let i = 0; i < Math.abs(steps); i++) {
      await page.mouse.wheel(0, Math.sign(steps) * 120);
      await beat(250);
    }
  },
};

let failure = null;
try {
  await page.goto(url, {waitUntil: 'networkidle'});
  const placeholder = page.locator('flt-semantics-placeholder');
  if ((await placeholder.count()) > 0) {
    // Turns on Flutter's semantics tree, so widgets can be found by name.
    await placeholder.evaluate(el => el.click());
  }
  await scenario(ctx);
} catch (error) {
  failure = error;
}

// Keeps the video of a failed run too: it shows where the run stopped. The
// browser closes and the recording folder goes whatever fails here, and the
// scenario's own failure is the one reported.
let video = null;
try {
  video = await page.video()?.path();
  await context.close();
} catch (error) {
  failure ??= error;
} finally {
  await browser.close().catch(() => {});
  if (video && fs.existsSync(video)) {
    fs.renameSync(video, out);
    note(`saved ${out}`);
  }
  fs.rmSync(recordDir, {recursive: true, force: true});
}
if (failure) throw failure;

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

import {readFileSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

import {afterEach, beforeEach, describe, expect, it} from 'vitest';

import {GALLERY_ENTRIES} from './gallery-data.js';
import './main.js';
import type {FoundationGalleryApp} from './main.js';

const STRUCTURAL_OMITTED_PROPS = new Set(['component', 'children', 'items', 'options']);

async function flushRender(el: FoundationGalleryApp): Promise<void> {
  await el.updateComplete;
  await new Promise<void>(resolve => setTimeout(resolve, 0));
  await el.updateComplete;
}

describe('Foundation Catalog (v1) Lit Demo Gallery', () => {
  let app: FoundationGalleryApp;

  beforeEach(async () => {
    document.body.innerHTML = '';
    document.documentElement.className = '';
    app = document.createElement('foundation-gallery-app') as FoundationGalleryApp;
    document.body.appendChild(app);
    await flushRender(app);
  });

  afterEach(() => {
    app.remove();
    document.body.innerHTML = '';
    document.documentElement.className = '';
  });

  it('mounts <a2ui-surface> for Validated Signup Form, toggles theme, and updates bindings', async () => {
    expect(customElements.get('foundation-gallery-app')).toBeDefined();
    expect(app.innerHTML).not.toBe('');
    const catalogMeta = app.querySelector('.gallery-catalog-id');
    expect(catalogMeta?.textContent?.trim()).toBe('A2UI Foundation Catalog (v1.0.0-alpha.12)');
    expect(catalogMeta?.getAttribute('title')).toBe(
      'https://a2ui.org/specification/v1_0/catalogs/foundation/v1alpha/catalog.json',
    );
    const surfaceEl = app.querySelector('a2ui-surface');
    expect(surfaceEl).toBeTruthy();
    expect(app.querySelector('a2ui-foundation-card')).toBeTruthy();
    expect(app.querySelectorAll('a2ui-foundation-text-field').length).toBeGreaterThanOrEqual(2);

    // Toggle dark mode from topbar segmented control.
    expect(document.documentElement.classList.contains('a2ui-light')).toBe(true);
    expect(document.documentElement.classList.contains('a2ui-standard-contrast')).toBe(true);

    const themeGroup = app.querySelector('[role="group"][aria-label="Color theme"]');
    expect(themeGroup).toBeTruthy();
    const darkBtn = Array.from(themeGroup!.querySelectorAll('button')).find(
      b => b.textContent?.trim() === 'Dark',
    ) as HTMLButtonElement;
    expect(darkBtn).toBeTruthy();
    darkBtn.click();
    await flushRender(app);
    expect(document.documentElement.classList.contains('dark')).toBe(true);
    expect(darkBtn.getAttribute('aria-pressed')).toBe('true');

    // Fill signup form fields and accept terms to enable submit button.
    const fields = app.querySelectorAll('a2ui-foundation-text-field input');
    const nameInput = fields[0] as HTMLInputElement;
    const emailInput = fields[1] as HTMLInputElement;
    nameInput.value = 'Ada Lovelace';
    nameInput.dispatchEvent(new Event('input', {bubbles: true}));
    emailInput.value = 'ada@example.com';
    emailInput.dispatchEvent(new Event('input', {bubbles: true}));

    const termsCheck = app.querySelector('a2ui-foundation-checkbox input') as HTMLInputElement;
    termsCheck.checked = true;
    termsCheck.dispatchEvent(new Event('change', {bubbles: true}));
    await flushRender(app);

    const submitBtn = Array.from(app.querySelectorAll('a2ui-foundation-button button')).find(b =>
      b.textContent?.includes('Create Account'),
    ) as HTMLButtonElement;
    expect(submitBtn).toBeTruthy();
    expect(submitBtn.disabled).toBe(false);
    submitBtn.click();
    await flushRender(app);

    const logs = app.querySelectorAll('.gallery-log');
    expect(logs[0]?.textContent).toContain('"name": "Ada Lovelace"');
    expect(logs[1]?.textContent).toContain('submit_signup');
  });

  it('switches to Order Calculator & Functions and adjusts seat quantity via action functions', async () => {
    const navButtons = Array.from(app.querySelectorAll('button.gallery-nav-btn'));
    const calcBtn = navButtons.find(
      b => b.textContent?.trim() === 'Order Calculator & Functions',
    ) as HTMLButtonElement;
    expect(calcBtn).toBeTruthy();
    calcBtn.click();
    await flushRender(app);

    expect(app.querySelector('.gallery-log')?.textContent).toContain('"seats": 3');

    const incBtn = app.querySelector(
      'a2ui-foundation-icon-button button[aria-label="Add seat"]',
    ) as HTMLButtonElement;
    expect(incBtn).toBeTruthy();
    incBtn.click();
    await flushRender(app);

    expect(app.querySelector('.gallery-log')?.textContent).toContain('"seats": 4');
    expect(app.querySelector('.gallery-stage')?.textContent).toContain('$96.00');
  });

  it('renders every gallery entry without surface or validation errors', async () => {
    const navButtons = Array.from(app.querySelectorAll('button.gallery-nav-btn'));
    expect(navButtons.length).toBe(GALLERY_ENTRIES.length);

    for (const btn of navButtons) {
      (btn as HTMLButtonElement).click();
      await flushRender(app);
      const alertEl = app.querySelector(
        'main.gallery-main > .gallery-content .alert[data-variant="destructive"]',
      );
      expect(alertEl, `Unexpected error rendering "${btn.textContent?.trim()}"`).toBeNull();
      const surface = app.querySelector('.gallery-stage a2ui-surface');
      expect(
        surface?.children.length ?? 0,
        `Empty stage for "${btn.textContent?.trim()}"`,
      ).toBeGreaterThan(0);
      if (btn.textContent?.trim() === 'Image') {
        const img = surface?.querySelector('a2ui-foundation-image img');
        expect(img?.getAttribute('src')).toBe('/sample-image.svg');
      }
    }
  });

  it('exposes controls for every configurable schema property of all 26 Foundation components', () => {
    const testDir = dirname(fileURLToPath(import.meta.url));
    const canonicalPath = resolve(testDir, '../../../../../catalogs/foundation/v1/catalog.json');
    const canonical = JSON.parse(readFileSync(canonicalPath, 'utf8')) as {
      components: Record<
        string,
        {
          properties?: Record<string, unknown>;
          allOf?: Array<{properties?: Record<string, unknown>}>;
        }
      >;
    };

    for (const [componentName, schema] of Object.entries(canonical.components)) {
      const entry = GALLERY_ENTRIES.find(e => e.title === componentName);
      expect(entry, `Missing gallery entry for ${componentName}`).toBeDefined();

      const propsObj =
        schema.properties ?? schema.allOf?.find(branch => branch.properties)?.properties ?? {};
      const expectedKeys = Object.keys(propsObj).filter(k => !STRUCTURAL_OMITTED_PROPS.has(k));
      const controlKeys = new Set(entry!.controls.map(c => c.key));

      for (const propKey of expectedKeys) {
        expect(
          controlKeys.has(propKey),
          `Gallery entry "${componentName}" is missing control for schema property "${propKey}"`,
        ).toBe(true);
      }
    }
  });

  it('keeps rendered select, checkbox, text, and number controls synced with defaults and resets', async () => {
    const navButtons = Array.from(app.querySelectorAll('button.gallery-nav-btn'));
    expect(navButtons.length).toBe(GALLERY_ENTRIES.length);

    for (const entry of GALLERY_ENTRIES) {
      const btn = navButtons.find(b => b.textContent?.trim() === entry.title) as
        | HTMLButtonElement
        | undefined;
      expect(btn, `Missing nav button for ${entry.id}`).toBeTruthy();
      btn!.click();
      await flushRender(app);

      for (const ctrl of entry.controls) {
        const wrapper = app.querySelector(
          `.gallery-controls-grid [data-control-key="${ctrl.key}"]`,
        );
        expect(wrapper, `Missing control DOM for ${entry.id}.${ctrl.key}`).toBeTruthy();

        if (ctrl.type === 'select') {
          expect(
            ctrl.options.includes(ctrl.defaultValue),
            `${entry.id}.${ctrl.key} default "${ctrl.defaultValue}" missing from options`,
          ).toBe(true);
          const select = wrapper!.querySelector('select') as HTMLSelectElement;
          expect(select.value, `${entry.id}.${ctrl.key} select value mismatch`).toBe(
            ctrl.defaultValue,
          );
        } else if (ctrl.type === 'boolean') {
          const checkbox = wrapper!.querySelector('input[type="checkbox"]') as HTMLInputElement;
          expect(checkbox.checked, `${entry.id}.${ctrl.key} checkbox state mismatch`).toBe(
            ctrl.defaultValue,
          );
        } else if (ctrl.type === 'text') {
          const input = wrapper!.querySelector('input[type="text"]') as HTMLInputElement;
          expect(input.value, `${entry.id}.${ctrl.key} text input value mismatch`).toBe(
            ctrl.defaultValue,
          );
        } else if (ctrl.type === 'number') {
          const input = wrapper!.querySelector('input[type="number"]') as HTMLInputElement;
          const expected = ctrl.defaultValue === '' ? '' : String(ctrl.defaultValue);
          expect(input.value, `${entry.id}.${ctrl.key} number input value mismatch`).toBe(expected);
        }
      }
    }

    // Verify Text -> textStyle shows sys-typescale-title, renders lazy-loaded Markdown, updates on change, and resets cleanly.
    const textBtn = navButtons.find(b => b.textContent?.trim() === 'Text') as HTMLButtonElement;
    textBtn.click();
    await flushRender(app);
    expect(app.querySelector('a2ui-foundation-text strong')?.textContent).toBe('Markdown');

    const textStyleSelect = app.querySelector(
      '.gallery-controls-grid [data-control-key="textStyle"] select',
    ) as HTMLSelectElement;
    expect(textStyleSelect.value).toBe('sys-typescale-title');
    expect(app.querySelector('a2ui-foundation-text .a2ui-f-text')?.className).toContain(
      'sys-typescale-title',
    );

    textStyleSelect.value = 'sys-typescale-headline';
    textStyleSelect.dispatchEvent(new Event('change', {bubbles: true}));
    await flushRender(app);
    expect(textStyleSelect.value).toBe('sys-typescale-headline');
    expect(app.querySelector('a2ui-foundation-text .a2ui-f-text')?.className).toContain(
      'a2ui-f-sys-typescale-headline',
    );

    const resetBtn = Array.from(app.querySelectorAll('.gallery-panel-header button')).find(
      b => b.textContent?.trim() === 'Reset example',
    ) as HTMLButtonElement;
    expect(resetBtn).toBeTruthy();
    resetBtn.click();
    await flushRender(app);
    expect(textStyleSelect.value).toBe('sys-typescale-title');
    expect(app.querySelector('a2ui-foundation-text .a2ui-f-text')?.className).toContain(
      'sys-typescale-title',
    );
  });

  it('opens Dialog, dispatches confirm_deployment on Deploy, and closes the dialog', async () => {
    const navButtons = Array.from(app.querySelectorAll('button.gallery-nav-btn'));
    const dialogBtn = navButtons.find(b => b.textContent?.trim() === 'Dialog') as HTMLButtonElement;
    expect(dialogBtn).toBeTruthy();
    dialogBtn.click();
    await flushRender(app);

    const dialogEl = app.querySelector('a2ui-foundation-dialog dialog') as HTMLDialogElement;
    expect(dialogEl).toBeTruthy();
    expect(dialogEl.hasAttribute('open')).toBe(false);

    const openCtrl = app.querySelector(
      '.gallery-controls-grid [data-control-key="open"] input[type="checkbox"]',
    ) as HTMLInputElement;
    expect(openCtrl.checked).toBe(false);

    const openBtn = app.querySelector(
      '.a2ui-f-dialog-trigger a2ui-foundation-button button',
    ) as HTMLButtonElement;
    expect(openBtn).toBeTruthy();
    openBtn.click();
    await flushRender(app);

    expect(dialogEl.hasAttribute('open')).toBe(true);
    expect(openCtrl.checked).toBe(true);
    expect(app.querySelector('.gallery-log')?.textContent).toContain('"dialogOpen": true');

    const cancelBtn = Array.from(
      app.querySelectorAll('.a2ui-f-dialog-footer a2ui-foundation-button button'),
    ).find(b => b.textContent?.includes('Cancel')) as HTMLButtonElement;
    expect(cancelBtn).toBeTruthy();
    cancelBtn.click();
    await flushRender(app);
    expect(dialogEl.hasAttribute('open')).toBe(false);
    expect(openCtrl.checked).toBe(false);

    openBtn.click();
    await flushRender(app);
    expect(dialogEl.hasAttribute('open')).toBe(true);

    const deployBtn = Array.from(
      app.querySelectorAll('.a2ui-f-dialog-footer a2ui-foundation-button button'),
    ).find(b => b.textContent?.includes('Deploy')) as HTMLButtonElement;
    expect(deployBtn).toBeTruthy();
    deployBtn.click();
    await flushRender(app);

    const logs = app.querySelectorAll('.gallery-log');
    expect(logs[0]?.textContent).toContain('"dialogOpen": false');
    expect(logs[1]?.textContent).toContain('confirm_deployment');
    expect(dialogEl.hasAttribute('open')).toBe(false);
    expect(openCtrl.checked).toBe(false);
  });

  it('switches to Schedule Meeting (Date & Time), updates date/time bindings, toggles all-day, and dispatches schedule_meeting', async () => {
    const navButtons = Array.from(app.querySelectorAll('button.gallery-nav-btn'));
    const schedBtn = navButtons.find(
      b => b.textContent?.trim() === 'Schedule Meeting (Date & Time)',
    ) as HTMLButtonElement;
    expect(schedBtn).toBeTruthy();
    schedBtn.click();
    await flushRender(app);

    const dateInput = app.querySelector('a2ui-foundation-datepicker input') as HTMLInputElement;
    const timepickerEl = app.querySelector('a2ui-foundation-timepicker') as HTMLElement;
    const timeInput = timepickerEl.querySelector('input') as HTMLInputElement;
    expect(dateInput).toBeTruthy();
    expect(timeInput).toBeTruthy();

    dateInput.value = '2026-12-24';
    dateInput.dispatchEvent(new Event('change', {bubbles: true}));
    timeInput.value = '14:15';
    timeInput.dispatchEvent(new Event('change', {bubbles: true}));
    await flushRender(app);

    const stageText = app.querySelector('.gallery-stage')?.textContent ?? '';
    expect(stageText).toContain('2026-12-24 at 14:15');
    expect(app.querySelector('.gallery-log')?.textContent).toContain('"date": "2026-12-24"');
    expect(app.querySelector('.gallery-log')?.textContent).toContain('"startTime": "14:15"');

    const submitBtn = Array.from(app.querySelectorAll('a2ui-foundation-button button')).find(b =>
      b.textContent?.includes('Schedule Meeting'),
    ) as HTMLButtonElement;
    expect(submitBtn).toBeTruthy();
    submitBtn.click();
    await flushRender(app);

    const actionLog = app.querySelectorAll('.gallery-log')[1]?.textContent ?? '';
    expect(actionLog).toContain('schedule_meeting');
    expect(actionLog).toContain('2026-12-24');
    expect(actionLog).toContain('14:15');

    const tzEl = app.querySelector('a2ui-foundation-option-selector') as HTMLElement;
    expect(tzEl.hidden).toBe(false);

    const allDaySwitch = app.querySelector(
      'a2ui-foundation-switch input[type="checkbox"]',
    ) as HTMLInputElement;
    allDaySwitch.checked = true;
    allDaySwitch.dispatchEvent(new Event('change', {bubbles: true}));
    await flushRender(app);

    expect(timepickerEl.hidden).toBe(true);
    expect(tzEl.hidden).toBe(true);
    expect(app.querySelector('.gallery-stage')?.textContent).toContain('(All day)');
  });

  it('switches to Workspace Settings Panel, toggles dependent switches, and dispatches save_settings', async () => {
    const navButtons = Array.from(app.querySelectorAll('button.gallery-nav-btn'));
    const settingsBtn = navButtons.find(
      b => b.textContent?.trim() === 'Workspace Settings Panel',
    ) as HTMLButtonElement;
    expect(settingsBtn).toBeTruthy();
    settingsBtn.click();
    await flushRender(app);

    expect(app.querySelectorAll('a2ui-foundation-card').length).toBe(3);

    const pushSwitch = app.querySelector(
      '[data-a2ui-instance-id="push_switch"] input',
    ) as HTMLInputElement;
    const mentionsSwitch = app.querySelector(
      '[data-a2ui-instance-id="mentions_switch"] input',
    ) as HTMLInputElement;
    const quietSwitch = app.querySelector(
      '[data-a2ui-instance-id="quiet_switch"] input',
    ) as HTMLInputElement;
    expect(pushSwitch).toBeTruthy();
    expect(mentionsSwitch).toBeTruthy();
    expect(quietSwitch).toBeTruthy();
    expect(mentionsSwitch.getAttribute('aria-label')).toBe('Mentions & direct replies only');
    expect(mentionsSwitch.disabled).toBe(false);

    pushSwitch.checked = false;
    pushSwitch.dispatchEvent(new Event('change', {bubbles: true}));
    await flushRender(app);
    expect(mentionsSwitch.disabled).toBe(true);

    quietSwitch.checked = true;
    quietSwitch.dispatchEvent(new Event('change', {bubbles: true}));
    await flushRender(app);

    const saveBtn = Array.from(app.querySelectorAll('a2ui-foundation-button button')).find(b =>
      b.textContent?.includes('Save Settings'),
    ) as HTMLButtonElement;
    expect(saveBtn).toBeTruthy();
    saveBtn.click();
    await flushRender(app);

    const actionLog = app.querySelectorAll('.gallery-log')[1]?.textContent ?? '';
    expect(actionLog).toContain('save_settings');
    expect(actionLog).toContain('"quietHours":true');
  });

  it('filters sidebar navigation by query and toggles dark/light mode classes cleanly', async () => {
    const searchInput = app.querySelector(
      'aside.gallery-sidebar input[type="search"]',
    ) as HTMLInputElement;
    expect(searchInput).toBeTruthy();
    expect(searchInput.getAttribute('aria-label')).toBe('Filter components');

    searchInput.value = 'slider';
    searchInput.dispatchEvent(new Event('input', {bubbles: true}));
    await flushRender(app);

    const filtered = Array.from(app.querySelectorAll('button.gallery-nav-btn')).map(b =>
      b.textContent?.trim(),
    );
    expect(filtered).toEqual(['Slider']);

    searchInput.value = '';
    searchInput.dispatchEvent(new Event('input', {bubbles: true}));
    await flushRender(app);
    expect(app.querySelectorAll('button.gallery-nav-btn').length).toBe(GALLERY_ENTRIES.length);

    expect(document.documentElement.classList.contains('a2ui-light')).toBe(true);
    expect(document.documentElement.classList.contains('a2ui-standard-contrast')).toBe(true);

    const themeGroup = app.querySelector('[role="group"][aria-label="Color theme"]');
    expect(themeGroup).toBeTruthy();
    const themeButtons = Array.from(themeGroup!.querySelectorAll('button')) as HTMLButtonElement[];
    const lightBtn = themeButtons.find(b => b.textContent?.trim() === 'Light')!;
    const darkBtn = themeButtons.find(b => b.textContent?.trim() === 'Dark')!;
    expect(lightBtn.getAttribute('aria-pressed')).toBe('true');

    darkBtn.click();
    await flushRender(app);
    expect(darkBtn.getAttribute('aria-pressed')).toBe('true');
    expect(lightBtn.getAttribute('aria-pressed')).toBe('false');
    expect(document.documentElement.classList.contains('dark')).toBe(true);
    expect(document.documentElement.classList.contains('a2ui-dark')).toBe(true);
    expect(document.documentElement.classList.contains('a2ui-light')).toBe(false);

    lightBtn.click();
    await flushRender(app);
    expect(lightBtn.getAttribute('aria-pressed')).toBe('true');
    expect(darkBtn.getAttribute('aria-pressed')).toBe('false');
    expect(document.documentElement.classList.contains('dark')).toBe(false);
    expect(document.documentElement.classList.contains('a2ui-dark')).toBe(false);
    expect(document.documentElement.classList.contains('a2ui-light')).toBe(true);

    const contrastGroup = app.querySelector('[role="group"][aria-label="Contrast mode"]');
    expect(contrastGroup).toBeTruthy();
    const contrastButtons = Array.from(
      contrastGroup!.querySelectorAll('button'),
    ) as HTMLButtonElement[];
    expect(contrastButtons.map(b => b.textContent?.trim())).toEqual(['Standard', 'High']);
    const stdBtn = contrastButtons[0];
    const highBtn = contrastButtons[1];
    expect(stdBtn.getAttribute('aria-pressed')).toBe('true');

    highBtn.click();
    await flushRender(app);
    expect(highBtn.getAttribute('aria-pressed')).toBe('true');
    expect(stdBtn.getAttribute('aria-pressed')).toBe('false');
    expect(document.documentElement.classList.contains('a2ui-high-contrast')).toBe(true);
    expect(document.documentElement.classList.contains('a2ui-standard-contrast')).toBe(false);

    stdBtn.click();
    await flushRender(app);
    expect(stdBtn.getAttribute('aria-pressed')).toBe('true');
    expect(highBtn.getAttribute('aria-pressed')).toBe('false');
    expect(document.documentElement.classList.contains('a2ui-standard-contrast')).toBe(true);
    expect(document.documentElement.classList.contains('a2ui-high-contrast')).toBe(false);
  });

  it('applies valid JSON edits, reports invalid payloads via role=alert, and clears stale surfaces', async () => {
    const textarea = app.querySelector('textarea.gallery-json-box') as HTMLTextAreaElement;
    expect(textarea).toBeTruthy();
    expect(textarea.getAttribute('aria-label')).toBe('A2UI payload JSON');

    const applyBtn = Array.from(app.querySelectorAll('button')).find(
      b => b.textContent?.trim() === 'Apply JSON',
    ) as HTMLButtonElement;
    expect(applyBtn).toBeTruthy();

    // Invalid JSON syntax displays an alert banner.
    textarea.value = '{not valid json';
    textarea.dispatchEvent(new Event('input', {bubbles: true}));
    applyBtn.click();
    await flushRender(app);
    const syntaxAlert = app.querySelector('.alert[role="alert"]');
    expect(syntaxAlert).toBeTruthy();

    // Non-array JSON displays an alert banner.
    textarea.value = '{"version":"1.0"}';
    textarea.dispatchEvent(new Event('input', {bubbles: true}));
    applyBtn.click();
    await flushRender(app);
    const nonArrayAlert = app.querySelector('.alert[role="alert"]');
    expect(nonArrayAlert?.textContent).toContain('JSON array');

    // Empty array clears stale surface and data model snapshot.
    textarea.value = '[]';
    textarea.dispatchEvent(new Event('input', {bubbles: true}));
    applyBtn.click();
    await flushRender(app);
    expect(app.querySelector('.alert[role="alert"]')).toBeNull();
    expect(app.querySelector('a2ui-surface')).toBeNull();
    expect(app.querySelector('.gallery-log')?.textContent?.trim()).toBe('{}');

    // Valid custom payload renders the updated surface.
    const validPayload = JSON.stringify([
      {
        version: '1.0',
        createSurface: {
          surfaceId: 'custom_json_surface',
          catalogId: 'https://a2ui.org/specification/v1_0/catalogs/foundation/v1alpha/catalog.json',
        },
      },
      {
        version: '1.0',
        updateComponents: {
          surfaceId: 'custom_json_surface',
          components: [{id: 'root', component: 'Text', text: 'Applied from JSON editor'}],
        },
      },
    ]);
    textarea.value = validPayload;
    textarea.dispatchEvent(new Event('input', {bubbles: true}));
    applyBtn.click();
    await flushRender(app);
    expect(app.querySelector('.gallery-stage')?.textContent).toContain('Applied from JSON editor');
  });

  it('clears the mounted surface and data model snapshot when applying a deleteSurface message', async () => {
    const textarea = app.querySelector('textarea.gallery-json-box') as HTMLTextAreaElement;
    const applyBtn = Array.from(app.querySelectorAll('button')).find(
      b => b.textContent?.trim() === 'Apply JSON',
    ) as HTMLButtonElement;
    expect(textarea).toBeTruthy();
    expect(applyBtn).toBeTruthy();
    expect(app.querySelector('a2ui-surface')).toBeTruthy();

    textarea.value = JSON.stringify([
      {
        version: '1.0',
        createSurface: {
          surfaceId: 'deleted_surface',
          catalogId: 'https://a2ui.org/specification/v1_0/catalogs/foundation/v1alpha/catalog.json',
        },
      },
      {
        version: '1.0',
        updateComponents: {
          surfaceId: 'deleted_surface',
          components: [{id: 'root', component: 'Text', text: 'Temporary surface'}],
        },
      },
      {
        version: '1.0',
        updateDataModel: {
          surfaceId: 'deleted_surface',
          path: '/',
          value: {greeting: 'hello'},
        },
      },
      {
        version: '1.0',
        deleteSurface: {
          surfaceId: 'deleted_surface',
        },
      },
    ]);
    textarea.dispatchEvent(new Event('input', {bubbles: true}));
    applyBtn.click();
    await flushRender(app);

    expect(app.querySelector('.alert[role="alert"]')).toBeNull();
    expect(app.querySelector('a2ui-surface')).toBeNull();
    expect(app.querySelector('.gallery-log')?.textContent?.trim()).toBe('{}');
  });

  it('keeps cleared Slider number inputs empty during typing before updating on a valid number', async () => {
    const navButtons = Array.from(app.querySelectorAll('button.gallery-nav-btn'));
    const sliderBtn = navButtons.find(b => b.textContent?.trim() === 'Slider') as HTMLButtonElement;
    expect(sliderBtn).toBeTruthy();
    sliderBtn.click();
    await flushRender(app);

    const valueInput = app.querySelector(
      '.gallery-controls-grid [data-control-key="value"] input[type="number"]',
    ) as HTMLInputElement;
    expect(valueInput).toBeTruthy();
    expect(valueInput.value).toBe('35');
    expect(app.querySelector('.gallery-log')?.textContent).toContain('"val": 35');

    // Clearing the number input keeps '' while editing instead of snapping back to 35.
    valueInput.value = '';
    valueInput.dispatchEvent(new Event('input', {bubbles: true}));
    await flushRender(app);
    expect(valueInput.value).toBe('');
    expect(app.querySelector('.gallery-log')?.textContent).toContain('"val": 35');

    // Typing a valid number updates both the surface slider and the data model.
    valueInput.value = '60';
    valueInput.dispatchEvent(new Event('input', {bubbles: true}));
    await flushRender(app);
    expect(valueInput.value).toBe('60');
    expect(app.querySelector('.gallery-log')?.textContent).toContain('"val": 60');
    const stageSliderInput = app.querySelector(
      '.gallery-stage a2ui-foundation-slider input[type="range"]',
    ) as HTMLInputElement;
    expect(stageSliderInput?.value).toBe('60');
  });

  it('drives host theme presets, separate title/body fonts, CustomColor, and mode sync from Tokens & Theming A2UI controls', async () => {
    const navButtons = Array.from(app.querySelectorAll('button.gallery-nav-btn'));
    const themingBtn = navButtons.find(
      b => b.textContent?.trim() === 'Tokens & Theming',
    ) as HTMLButtonElement;
    expect(themingBtn).toBeTruthy();
    themingBtn.click();
    await flushRender(app);

    expect(app.querySelector('.alert[role="alert"]')).toBeNull();
    const stage = app.querySelector('.gallery-stage') as HTMLElement;
    expect(stage.getAttribute('data-theme-preset')).toBe('default');

    // CustomColor heading uses reactive CSS color-mix() for live contrast switching.
    const customHeading = Array.from(
      app.querySelectorAll('a2ui-foundation-text .a2ui-f-text'),
    ).find(el => el.textContent?.includes('Custom Violet Accent')) as HTMLElement;
    expect(customHeading).toBeTruthy();
    expect(customHeading.style.getPropertyValue('--a2ui-text-color')).toContain('color-mix(');
    expect(customHeading.style.getPropertyValue('--a2ui-text-color')).toContain(
      '--a2ui-contrast-high',
    );

    // Clicking Editorial preset inside A2UI SegmentedButton updates stage preset, radius, and fonts.
    const editorialBtn = Array.from(
      app.querySelectorAll('a2ui-foundation-segmented-button button'),
    ).find(b => b.textContent?.trim() === 'Editorial') as HTMLButtonElement;
    expect(editorialBtn).toBeTruthy();
    editorialBtn.click();
    await flushRender(app);

    expect(stage.getAttribute('data-theme-preset')).toBe('editorial');
    expect(stage.getAttribute('data-radius-preset')).toBe('sharp');
    expect(stage.style.getPropertyValue('--a2ui-font-family-title')).toContain('Condensed');
    expect(stage.style.getPropertyValue('--a2ui-font-family-body')).toContain('Georgia');

    // Changing Title, Body, and Code fonts via A2UI OptionSelectors overrides each token independently.
    const optionSelects = Array.from(
      app.querySelectorAll('a2ui-foundation-option-selector select'),
    ) as HTMLSelectElement[];
    expect(optionSelects.length).toBe(3);
    optionSelects[0].value = 'mono';
    optionSelects[0].dispatchEvent(new Event('change', {bubbles: true}));
    optionSelects[2].value = 'courier';
    optionSelects[2].dispatchEvent(new Event('change', {bubbles: true}));
    await flushRender(app);
    expect(stage.style.getPropertyValue('--a2ui-font-family-title')).toContain('monospace');
    expect(stage.style.getPropertyValue('--a2ui-font-family-body')).toContain('Georgia');
    expect(stage.style.getPropertyValue('--a2ui-font-family-monospace')).toContain('Courier');

    // Toggling Dark mode & High contrast A2UI Switches updates documentElement and topbar state.
    const switches = Array.from(
      app.querySelectorAll('a2ui-foundation-switch input[role="switch"]'),
    ) as HTMLInputElement[];
    expect(switches.length).toBe(2);
    switches[0].checked = true;
    switches[0].dispatchEvent(new Event('change', {bubbles: true}));
    switches[1].checked = true;
    switches[1].dispatchEvent(new Event('change', {bubbles: true}));
    await flushRender(app);

    expect(document.documentElement.classList.contains('a2ui-dark')).toBe(true);
    expect(document.documentElement.classList.contains('a2ui-high-contrast')).toBe(true);

    // Topbar toggles sync back into the A2UI Switches.
    const lightBtn = Array.from(
      app.querySelectorAll('[role="group"][aria-label="Color theme"] button'),
    ).find(b => b.textContent?.trim() === 'Light') as HTMLButtonElement;
    const stdBtn = Array.from(
      app.querySelectorAll('[role="group"][aria-label="Contrast mode"] button'),
    ).find(b => b.textContent?.trim() === 'Standard') as HTMLButtonElement;
    lightBtn.click();
    stdBtn.click();
    await flushRender(app);

    expect(switches[0].checked).toBe(false);
    expect(switches[1].checked).toBe(false);

    // Switching away resets stage theme overrides so other examples stay clean.
    const colBtn = navButtons.find(b => b.textContent?.trim() === 'Column') as HTMLButtonElement;
    colBtn.click();
    await flushRender(app);
    expect(stage.getAttribute('data-theme-preset')).toBe('default');
    expect(stage.getAttribute('data-radius-preset')).toBe('default');
    expect(stage.style.getPropertyValue('--a2ui-font-family-title')).toBe('');
    expect(stage.style.getPropertyValue('--a2ui-font-family-body')).toBe('');
    expect(stage.style.getPropertyValue('--a2ui-font-family-monospace')).toBe('');
  });

  it('clears indeterminate in both Live Data Model and controls panel when clicking an indeterminate Checkbox', async () => {
    const navButtons = Array.from(app.querySelectorAll('button.gallery-nav-btn'));
    const checkboxBtn = navButtons.find(
      b => b.textContent?.trim() === 'Checkbox',
    ) as HTMLButtonElement;
    expect(checkboxBtn).toBeTruthy();
    checkboxBtn.click();
    await flushRender(app);

    const indetCtrl = app.querySelector(
      '.gallery-controls-grid [data-control-key="indeterminate"] input[type="checkbox"]',
    ) as HTMLInputElement;
    expect(indetCtrl).toBeTruthy();
    expect(indetCtrl.checked).toBe(false);

    // Enable indeterminate from the controls panel.
    indetCtrl.checked = true;
    indetCtrl.dispatchEvent(new Event('change', {bubbles: true}));
    await flushRender(app);

    expect(indetCtrl.checked).toBe(true);
    expect(app.querySelector('.gallery-log')?.textContent).toContain('"indeterminate": true');

    // Clicking the stage checkbox clears indeterminate in both the data model and controls panel.
    const stageCheckbox = app.querySelector(
      '.gallery-stage a2ui-foundation-checkbox input[type="checkbox"]',
    ) as HTMLInputElement;
    expect(stageCheckbox).toBeTruthy();
    expect(stageCheckbox.indeterminate).toBe(true);

    stageCheckbox.click();
    await flushRender(app);

    expect(app.querySelector('.gallery-log')?.textContent).toContain('"indeterminate": false');
    expect(indetCtrl.checked).toBe(false);
  });
});

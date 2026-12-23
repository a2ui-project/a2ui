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

import '@a2ui/lit';
import {renderMarkdown} from '@a2ui/markdown-it';
import {type A2uiCatalogSchema, transformA2uiStorySource} from '@a2ui/storybook-addon';
import type {A2uiStoryHostElement} from '@a2ui/storybook-addon-web-components';
import {assertCatalogStoryParity, type CatalogStoryModule} from '@a2ui/storybook-addon/testing';
import {setMarkdownRenderer} from '@a2ui/web_core/universal/host';
import {combineParameters} from 'storybook/preview-api';
import {afterEach, beforeEach, describe, expect, it} from 'vitest';

import preview from '../../.storybook/preview.js';
import * as BadgeStories from './components/Badge.stories.js';
import * as BannerStories from './components/Banner.stories.js';
import * as ButtonStories from './components/Button.stories.js';
import * as ButtonGroupStories from './components/ButtonGroup.stories.js';
import * as CardStories from './components/Card.stories.js';
import * as CheckboxStories from './components/Checkbox.stories.js';
import * as ChipsStories from './components/Chips.stories.js';
import * as ColumnStories from './components/Column.stories.js';
import * as DatepickerStories from './components/Datepicker.stories.js';
import * as DialogStories from './components/Dialog.stories.js';
import * as DividerStories from './components/Divider.stories.js';
import * as IconStories from './components/Icon.stories.js';
import * as IconButtonStories from './components/IconButton.stories.js';
import * as ImageStories from './components/Image.stories.js';
import * as ListStories from './components/List.stories.js';
import * as OptionSelectorStories from './components/OptionSelector.stories.js';
import * as ProgressIndicatorStories from './components/ProgressIndicator.stories.js';
import * as RadioButtonStories from './components/RadioButton.stories.js';
import * as RowStories from './components/Row.stories.js';
import * as SearchStories from './components/Search.stories.js';
import * as SegmentedButtonStories from './components/SegmentedButton.stories.js';
import * as SliderStories from './components/Slider.stories.js';
import * as SwitchStories from './components/Switch.stories.js';
import * as TextStories from './components/Text.stories.js';
import * as TextFieldStories from './components/TextField.stories.js';
import * as TimepickerStories from './components/Timepicker.stories.js';
import * as OrderCalculatorStories from './flows/OrderCalculator.stories.js';
import * as ScheduleMeetingStories from './flows/ScheduleMeeting.stories.js';
import * as TokensAndThemingStories from './flows/TokensAndTheming.stories.js';
import * as ValidatedSignupStories from './flows/ValidatedSignup.stories.js';
import * as WorkspaceSettingsStories from './flows/WorkspaceSettings.stories.js';

setMarkdownRenderer(renderMarkdown);

interface StoryDefinition {
  args?: Record<string, unknown>;
  decorators?: unknown;
  parameters?: Record<string, unknown>;
  render?: (args: Record<string, unknown>, context: Record<string, unknown>) => Node | unknown;
}

interface CsfStoryMeta {
  title?: string;
  args?: Record<string, unknown>;
  argTypes?: Record<string, unknown>;
  decorators?: unknown;
  parameters?: Record<string, unknown>;
  render?: unknown;
}

interface CsfStoryModule {
  default: CsfStoryMeta;
  [exportName: string]: unknown;
}

const COMPONENT_STORY_MODULES: readonly CsfStoryModule[] = [
  BadgeStories,
  BannerStories,
  ButtonStories,
  ButtonGroupStories,
  CardStories,
  CheckboxStories,
  ChipsStories,
  ColumnStories,
  DatepickerStories,
  DialogStories,
  DividerStories,
  IconStories,
  IconButtonStories,
  ImageStories,
  ListStories,
  OptionSelectorStories,
  ProgressIndicatorStories,
  RadioButtonStories,
  RowStories,
  SearchStories,
  SegmentedButtonStories,
  SliderStories,
  SwitchStories,
  TextStories,
  TextFieldStories,
  TimepickerStories,
];

const FLOW_STORY_MODULES: readonly CsfStoryModule[] = [
  ValidatedSignupStories,
  OrderCalculatorStories,
  ScheduleMeetingStories,
  WorkspaceSettingsStories,
  TokensAndThemingStories,
];

const ALL_STORY_MODULES: readonly CsfStoryModule[] = [
  ...FLOW_STORY_MODULES,
  ...COMPONENT_STORY_MODULES,
];

interface MountStoryOptions {
  globals?: Record<string, unknown>;
  argsOverride?: Record<string, unknown>;
}

async function flushDom(): Promise<void> {
  await Promise.resolve();
  await new Promise<void>(resolveTimer => setTimeout(resolveTimer, 0));
  await Promise.resolve();
}

async function mountStory(
  container: HTMLElement,
  mod: CsfStoryModule,
  storyName: string,
  options?: MountStoryOptions,
): Promise<A2uiStoryHostElement> {
  const storyObj = mod[storyName] as StoryDefinition | undefined;
  const renderFn = (storyObj?.render ?? mod.default.render) as
    | ((args: Record<string, unknown>, context: Record<string, unknown>) => Node | unknown)
    | undefined;
  if (!storyObj || !renderFn) {
    throw new Error(`Story "${mod.default.title ?? 'unknown'}.${storyName}" is not renderable.`);
  }
  const mergedArgs: Record<string, unknown> = {
    ...(mod.default.args ?? {}),
    ...(storyObj.args ?? {}),
    ...(options?.argsOverride ?? {}),
  };
  const context: Record<string, unknown> = {
    id: `${mod.default.title ?? 'story'}--${storyName}`.toLowerCase().replace(/[^a-z0-9-]+/g, '-'),
    title: mod.default.title,
    canvasElement: container,
    globals: {
      theme: 'light',
      contrast: 'standard',
      preset: 'default',
      ...(options?.globals ?? {}),
    },
    parameters: combineParameters(preview.parameters, mod.default.parameters, storyObj.parameters),
  };

  const baseRender = () => renderFn(mergedArgs, context);
  const previewDecorators = Array.isArray(preview.decorators) ? preview.decorators : [];
  const metaDecorators = Array.isArray(mod.default.decorators)
    ? mod.default.decorators
    : mod.default.decorators
      ? [mod.default.decorators]
      : [];
  const storyDecorators = Array.isArray(storyObj.decorators)
    ? storyObj.decorators
    : storyObj.decorators
      ? [storyObj.decorators]
      : [];
  const decorators = [...storyDecorators, ...metaDecorators, ...previewDecorators];
  const decorated = decorators.reduce<() => unknown>(
    (next, decorator) => () =>
      (decorator as (storyFn: () => unknown, ctx: Record<string, unknown>) => unknown)(
        next,
        context,
      ),
    baseRender,
  );

  const rendered = decorated();
  if (rendered instanceof Node && container.firstChild !== rendered) {
    container.replaceChildren(rendered);
  }
  const host = container.querySelector('a2ui-story-host') as A2uiStoryHostElement;
  expect(host, `Missing <a2ui-story-host> for ${mod.default.title}.${storyName}`).toBeTruthy();
  await host.updateComplete;
  await flushDom();
  await host.updateComplete;
  return host;
}

describe('Foundation Catalog (v1) Storybook Stories', () => {
  let container: HTMLDivElement;

  function resetDocumentRoot(): void {
    document.body.innerHTML = '';
    document.documentElement.className = '';
    delete document.documentElement.dataset['a2uiThemeKey'];
    delete document.documentElement.dataset['themePreset'];
  }

  beforeEach(() => {
    resetDocumentRoot();
    container = document.createElement('div');
    document.body.appendChild(container);
  });

  afterEach(() => {
    container.replaceChildren();
    resetDocumentRoot();
  });

  it('maintains 100% component and schema argTypes parity with catalogs/foundation/v1/catalog.json', () => {
    const testDir = dirname(fileURLToPath(import.meta.url));
    const canonicalPath = resolve(testDir, '../../../../../../catalogs/foundation/v1/catalog.json');
    const canonical = JSON.parse(readFileSync(canonicalPath, 'utf8')) as A2uiCatalogSchema;

    const parity = assertCatalogStoryParity(
      canonical,
      COMPONENT_STORY_MODULES as unknown as readonly CatalogStoryModule[],
    );
    expect(parity.catalogComponents.length).toBe(26);
    expect(parity.coveredComponents.length).toBe(26);
    expect(parity.missingComponents).toEqual([]);
    expect(parity.missingArgTypes).toEqual({});
  });

  it('renders every exported story across all 26 components and 5 flows without errors and emits A2UI JSON for Docs', async () => {
    let totalStories = 0;

    for (const mod of ALL_STORY_MODULES) {
      const storyNames = Object.keys(mod).filter(key => key !== 'default');
      expect(storyNames.length, `No exported stories in ${mod.default.title}`).toBeGreaterThan(0);

      for (const storyName of storyNames) {
        totalStories += 1;
        const host = await mountStory(container, mod, storyName);
        expect(
          host.controller?.state.error,
          `Unexpected controller error in ${mod.default.title}.${storyName}`,
        ).toBe('');
        expect(
          container.querySelector('[role="alert"][data-a2ui-story-error]'),
          `Unexpected alert banner in ${mod.default.title}.${storyName}`,
        ).toBeNull();

        const surface = container.querySelector('a2ui-surface');
        expect(
          surface?.children.length ?? 0,
          `Empty <a2ui-surface> for ${mod.default.title}.${storyName}`,
        ).toBeGreaterThan(0);

        const storyObj = mod[storyName] as StoryDefinition;
        const mergedArgs = {...(mod.default.args ?? {}), ...(storyObj.args ?? {})};
        const docsJson = transformA2uiStorySource('<a2ui-story-host></a2ui-story-host>', {
          args: mergedArgs,
          originalStoryFn: storyObj.render ?? mod.default.render,
        });
        const parsed = JSON.parse(docsJson) as unknown[];
        expect(Array.isArray(parsed)).toBe(true);
        expect(parsed.length).toBeGreaterThanOrEqual(2);

        if (mod.default.title === 'Content & Feedback/Image' && storyName === 'Default') {
          const img = container.querySelector('a2ui-foundation-image img');
          expect(img?.getAttribute('src')).toBe('/sample-image.svg');
        }
        if (mod.default.title === 'Content & Feedback/Text' && storyName === 'Default') {
          expect(container.querySelector('a2ui-foundation-text strong')?.textContent).toBe(
            'Markdown',
          );
          expect(container.querySelector('a2ui-foundation-text .a2ui-f-text')?.className).toContain(
            'sys-typescale-title',
          );
        }
        container.replaceChildren();
      }
    }

    expect(totalStories).toBe(85);
  });

  it('applies Theme, Contrast, and Preset toolbar globals via preview decorator', async () => {
    await mountStory(container, ButtonStories, 'Default', {
      globals: {theme: 'dark', contrast: 'high', preset: 'default'},
    });
    expect(document.documentElement.classList.contains('dark')).toBe(true);
    expect(document.documentElement.classList.contains('a2ui-dark')).toBe(true);
    expect(document.documentElement.classList.contains('a2ui-light')).toBe(false);
    expect(document.documentElement.classList.contains('a2ui-high-contrast')).toBe(true);
    expect(document.documentElement.classList.contains('a2ui-standard-contrast')).toBe(false);
    expect(document.documentElement.classList.contains('a2ui-standalone')).toBe(true);
    expect(document.documentElement.classList.contains('a2ui-basecoat')).toBe(false);
    expect(document.documentElement.dataset['themePreset']).toBe('default');

    await mountStory(container, ButtonStories, 'Default', {
      globals: {theme: 'light', contrast: 'standard', preset: 'basecoat'},
    });
    expect(document.documentElement.classList.contains('a2ui-standalone')).toBe(false);
    expect(document.documentElement.classList.contains('a2ui-basecoat')).toBe(true);
    expect(document.documentElement.dataset['themePreset']).toBe('basecoat');
  });

  it('runs Validated Signup Form: updates bindings, enables Submit, and dispatches submit_signup', async () => {
    const host = await mountStory(container, ValidatedSignupStories, 'Default');
    expect(container.querySelector('a2ui-foundation-card')).toBeTruthy();

    const fields = container.querySelectorAll('a2ui-foundation-text-field input');
    expect(fields.length).toBe(2);
    const nameInput = fields[0] as HTMLInputElement;
    const emailInput = fields[1] as HTMLInputElement;
    nameInput.value = 'Ada Lovelace';
    nameInput.dispatchEvent(new Event('input', {bubbles: true}));
    emailInput.value = 'ada@example.com';
    emailInput.dispatchEvent(new Event('input', {bubbles: true}));

    const termsCheck = container.querySelector(
      'a2ui-foundation-checkbox input',
    ) as HTMLInputElement;
    termsCheck.checked = true;
    termsCheck.dispatchEvent(new Event('change', {bubbles: true}));
    await flushDom();

    const submitBtn = Array.from(container.querySelectorAll('a2ui-foundation-button button')).find(
      b => b.textContent?.includes('Create Account'),
    ) as HTMLButtonElement;
    expect(submitBtn).toBeTruthy();
    expect(submitBtn.disabled).toBe(false);
    submitBtn.click();
    await flushDom();

    expect(host.controller?.state.dataModelJson).toContain('"name": "Ada Lovelace"');
    expect(host.controller?.state.actions[0]?.name).toBe('submit_signup');
    expect(host.controller?.state.actions[0]?.payload).toMatchObject({
      name: 'Ada Lovelace',
      email: 'ada@example.com',
      dept: ['eng'],
      startDate: '2026-12-15',
      agreed: true,
    });

    // EmptyForm starts invalid with Submit disabled.
    await mountStory(container, ValidatedSignupStories, 'EmptyForm');
    const emptySubmit = Array.from(
      container.querySelectorAll('a2ui-foundation-button button'),
    ).find(b => b.textContent?.includes('Create Account')) as HTMLButtonElement;
    expect(emptySubmit.disabled).toBe(true);
  });

  it('runs Order Calculator: adjusts seat quantity and updates computed total', async () => {
    const host = await mountStory(container, OrderCalculatorStories, 'Default');
    expect(host.controller?.state.dataModelJson).toContain('"seats": 3');

    const incBtn = container.querySelector(
      'a2ui-foundation-icon-button button[aria-label="Add seat"]',
    ) as HTMLButtonElement;
    expect(incBtn).toBeTruthy();
    incBtn.click();
    await flushDom();

    expect(host.controller?.state.dataModelJson).toContain('"seats": 4');
    expect(container.textContent).toContain('$96.00');

    const checkoutBtn = Array.from(
      container.querySelectorAll('a2ui-foundation-button button'),
    ).find(b => b.textContent?.includes('Checkout Now')) as HTMLButtonElement;
    expect(checkoutBtn).toBeTruthy();
    checkoutBtn.click();
    await flushDom();

    expect(host.controller?.state.actions[0]?.name).toBe('checkout');
    expect(host.controller?.state.actions[0]?.payload).toMatchObject({seats: 4, total: 96});
  });

  it('runs Schedule Meeting: updates date/time bindings, dispatches schedule_meeting, and toggles all-day', async () => {
    const host = await mountStory(container, ScheduleMeetingStories, 'Default');

    const dateInput = container.querySelector(
      'a2ui-foundation-datepicker input',
    ) as HTMLInputElement;
    const timepickerEl = container.querySelector('a2ui-foundation-timepicker') as HTMLElement;
    const timeInput = timepickerEl.querySelector('input') as HTMLInputElement;

    dateInput.value = '2026-12-24';
    dateInput.dispatchEvent(new Event('change', {bubbles: true}));
    timeInput.value = '14:15';
    timeInput.dispatchEvent(new Event('change', {bubbles: true}));
    await flushDom();

    expect(container.textContent).toContain('2026-12-24 at 14:15');
    expect(host.controller?.state.dataModelJson).toContain('"date": "2026-12-24"');
    expect(host.controller?.state.dataModelJson).toContain('"startTime": "14:15"');

    const submitBtn = Array.from(container.querySelectorAll('a2ui-foundation-button button')).find(
      b => b.textContent?.includes('Schedule Meeting'),
    ) as HTMLButtonElement;
    submitBtn.click();
    await flushDom();

    expect(host.controller?.state.actions[0]?.name).toBe('schedule_meeting');
    expect(JSON.stringify(host.controller?.state.actions[0]?.payload)).toContain('2026-12-24');

    const tzEl = container.querySelector('a2ui-foundation-option-selector') as HTMLElement;
    expect(tzEl.hidden).toBe(false);

    const allDaySwitch = container.querySelector(
      'a2ui-foundation-switch input[type="checkbox"]',
    ) as HTMLInputElement;
    allDaySwitch.checked = true;
    allDaySwitch.dispatchEvent(new Event('change', {bubbles: true}));
    await flushDom();

    expect(timepickerEl.hidden).toBe(true);
    expect(tzEl.hidden).toBe(true);
    expect(container.textContent).toContain('(All day)');
  });

  it('runs Workspace Settings: toggles dependent switches and dispatches save_settings', async () => {
    const host = await mountStory(container, WorkspaceSettingsStories, 'Default');
    expect(container.querySelectorAll('a2ui-foundation-card').length).toBe(3);

    const pushSwitch = container.querySelector(
      '[data-a2ui-instance-id="push_switch"] input',
    ) as HTMLInputElement;
    const mentionsSwitch = container.querySelector(
      '[data-a2ui-instance-id="mentions_switch"] input',
    ) as HTMLInputElement;
    const quietSwitch = container.querySelector(
      '[data-a2ui-instance-id="quiet_switch"] input',
    ) as HTMLInputElement;
    expect(mentionsSwitch.getAttribute('aria-label')).toBe('Mentions & direct replies only');
    expect(mentionsSwitch.disabled).toBe(false);

    pushSwitch.checked = false;
    pushSwitch.dispatchEvent(new Event('change', {bubbles: true}));
    await flushDom();
    expect(mentionsSwitch.disabled).toBe(true);

    quietSwitch.checked = true;
    quietSwitch.dispatchEvent(new Event('change', {bubbles: true}));
    await flushDom();

    const saveBtn = Array.from(container.querySelectorAll('a2ui-foundation-button button')).find(
      b => b.textContent?.includes('Save Settings'),
    ) as HTMLButtonElement;
    saveBtn.click();
    await flushDom();

    expect(host.controller?.state.actions[0]?.name).toBe('save_settings');
    expect(JSON.stringify(host.controller?.state.actions[0]?.payload)).toContain(
      '"quietHours":true',
    );
  });

  it('runs Tokens & Theming: showcases agent-side brand & button mapping alongside host toolbar globals', async () => {
    const host = await mountStory(container, TokensAndThemingStories, 'Default', {
      globals: {theme: 'dark', contrast: 'high', preset: 'editorial'},
    });
    expect(document.documentElement.dataset['themePreset']).toBe('editorial');
    expect(document.documentElement.classList.contains('a2ui-dark')).toBe(true);
    expect(document.documentElement.classList.contains('a2ui-high-contrast')).toBe(true);

    // Nova AI preview card is visible initially with CustomColor color-mix() and pill buttons.
    const novaCard = container.querySelector(
      '[data-a2ui-instance-id="preview_nova_card"]',
    ) as HTMLElement;
    const verdantCard = container.querySelector(
      '[data-a2ui-instance-id="preview_verdant_card"]',
    ) as HTMLElement;
    expect(novaCard.hidden).toBe(false);
    expect(verdantCard.hidden).toBe(true);

    const novaHeading = novaCard.querySelector(
      '[data-a2ui-instance-id="preview_nova_heading"] .a2ui-f-text',
    ) as HTMLElement;
    expect(novaHeading.style.getPropertyValue('--a2ui-text-color')).toContain('color-mix(');
    expect(novaHeading.style.getPropertyValue('--a2ui-text-color')).toContain(
      '--a2ui-contrast-high',
    );

    const novaPrimaryBtn = novaCard.querySelector(
      '[data-a2ui-instance-id="preview_nova_btn_primary"] button',
    ) as HTMLButtonElement;
    expect(novaPrimaryBtn.style.getPropertyValue('--a2ui-btn-radius')).toBe(
      'var(--a2ui-sys-shape-full)',
    );

    // Switching brand via pure A2UI ButtonGroup updates /brand without mutating host classes.
    const verdantSelectorBtn = container.querySelector(
      '[data-a2ui-instance-id="select_brand_verdant"] button',
    ) as HTMLButtonElement;
    verdantSelectorBtn.click();
    await flushDom();

    expect(host.controller?.state.dataModelJson).toContain('"brand": "verdant"');
    expect(novaCard.hidden).toBe(true);
    expect(verdantCard.hidden).toBe(false);

    const verdantPrimaryBtn = verdantCard.querySelector(
      '[data-a2ui-instance-id="preview_verdant_btn_primary"] button',
    ) as HTMLButtonElement;
    expect(verdantPrimaryBtn.style.getPropertyValue('--a2ui-btn-radius')).toBe(
      'var(--a2ui-sys-shape-none)',
    );

    // Host toolbar classes stay untouched by in-story brand selection.
    expect(document.documentElement.dataset['themePreset']).toBe('editorial');
    expect(document.documentElement.classList.contains('a2ui-dark')).toBe(true);
    expect(document.documentElement.classList.contains('a2ui-high-contrast')).toBe(true);

    // CustomBrandPlayground reflects custom hex colors and semantic tokens from Storybook args.
    await mountStory(container, TokensAndThemingStories, 'CustomBrandPlayground', {
      argsOverride: {
        colorStrategy: 'custom-color',
        lightMode: '#123',
        darkMode: 'rgb(180, 220, 255)',
        buttonShape: 'sys-shape-none',
        buttonSize: 'large',
      },
    });
    const pgBtn = container.querySelector(
      '[data-a2ui-instance-id="pg_btn_filled"] button',
    ) as HTMLButtonElement;
    expect(pgBtn.style.getPropertyValue('--a2ui-btn-color')).toContain('#112233');
    expect(pgBtn.style.getPropertyValue('--a2ui-btn-color')).toContain('#b4dcff');
    expect(pgBtn.style.getPropertyValue('--a2ui-btn-radius')).toBe('var(--a2ui-sys-shape-none)');
    expect(pgBtn.getAttribute('data-f-size')).toBe('large');
  });

  it('keeps all Dialog stories closed initially and opens/closes via trigger and actions', async () => {
    for (const storyName of ['Default', 'DestructiveConfirmation', 'FullScreen']) {
      await mountStory(container, DialogStories, storyName);
      const dialog = container.querySelector('a2ui-foundation-dialog dialog') as HTMLDialogElement;
      expect(dialog, `Dialog element missing in ${storyName}`).toBeTruthy();
      expect(dialog.hasAttribute('open'), `Dialog ${storyName} should not auto-open`).toBe(false);
    }

    const host = await mountStory(container, DialogStories, 'Default');
    const dialogEl = container.querySelector('a2ui-foundation-dialog dialog') as HTMLDialogElement;
    expect(dialogEl).toBeTruthy();
    expect(dialogEl.hasAttribute('open')).toBe(false);

    const openBtn = container.querySelector(
      '.a2ui-f-dialog-trigger a2ui-foundation-button button',
    ) as HTMLButtonElement;
    openBtn.click();
    await flushDom();
    expect(dialogEl.hasAttribute('open')).toBe(true);
    expect(host.controller?.state.dataModelJson).toContain('"dialogOpen": true');

    const cancelBtn = Array.from(
      container.querySelectorAll('.a2ui-f-dialog-footer a2ui-foundation-button button'),
    ).find(b => b.textContent?.includes('Cancel')) as HTMLButtonElement;
    cancelBtn.click();
    await flushDom();
    expect(dialogEl.hasAttribute('open')).toBe(false);

    openBtn.click();
    await flushDom();
    expect(dialogEl.hasAttribute('open')).toBe(true);

    const deployBtn = Array.from(
      container.querySelectorAll('.a2ui-f-dialog-footer a2ui-foundation-button button'),
    ).find(b => b.textContent?.includes('Deploy')) as HTMLButtonElement;
    deployBtn.click();
    await flushDom();

    expect(host.controller?.state.actions[0]?.name).toBe('confirm_deployment');
    expect(host.controller?.state.dataModelJson).toContain('"dialogOpen": false');
    expect(dialogEl.hasAttribute('open')).toBe(false);

    const destructiveHost = await mountStory(container, DialogStories, 'DestructiveConfirmation');
    const destructiveDialog = container.querySelector(
      'a2ui-foundation-dialog dialog',
    ) as HTMLDialogElement;
    const destructiveOpenBtn = container.querySelector(
      '.a2ui-f-dialog-trigger a2ui-foundation-button button',
    ) as HTMLButtonElement;
    destructiveOpenBtn.click();
    await flushDom();
    expect(destructiveDialog.hasAttribute('open')).toBe(true);

    const deleteBtn = Array.from(
      container.querySelectorAll('.a2ui-f-dialog-footer a2ui-foundation-button button'),
    ).find(b => b.textContent?.includes('Delete')) as HTMLButtonElement;
    expect(deleteBtn).toBeTruthy();
    deleteBtn.click();
    await flushDom();

    expect(destructiveHost.controller?.state.actions[0]?.name).toBe('delete_workspace');
    expect(destructiveHost.controller?.state.actions[0]?.payload).toMatchObject({
      workspace: 'staging',
    });
    expect(destructiveHost.controller?.state.dataModelJson).toContain('"dialogOpen": false');
    expect(destructiveDialog.hasAttribute('open')).toBe(false);
  });

  it('clears indeterminate in Data Model when clicking an indeterminate Checkbox', async () => {
    const host = await mountStory(container, CheckboxStories, 'Indeterminate');
    const checkboxInput = container.querySelector(
      'a2ui-foundation-checkbox input[type="checkbox"]',
    ) as HTMLInputElement;
    expect(checkboxInput.indeterminate).toBe(true);
    expect(host.controller?.state.dataModelJson).toContain('"indeterminate": true');

    checkboxInput.click();
    await flushDom();
    expect(host.controller?.state.dataModelJson).toContain('"indeterminate": false');
    expect(host.controller?.state.actions[0]?.name).toBe('checkbox_changed');
    expect(host.controller?.state.actions[0]?.payload).toMatchObject({
      checked: true,
      indeterminate: false,
    });
  });

  it('omits range-only bindings in single-value Slider and Datepicker wire JSON', async () => {
    const singleSlider = await mountStory(container, SliderStories, 'Default');
    expect(singleSlider.controller?.state.wireJson).not.toContain('endValue');
    expect(singleSlider.controller?.state.dataModelJson).not.toContain('endVal');

    const rangeSlider = await mountStory(container, SliderStories, 'Range');
    expect(rangeSlider.controller?.state.wireJson).toContain('endValue');
    expect(rangeSlider.controller?.state.dataModelJson).toContain('endVal');

    const singleDate = await mountStory(container, DatepickerStories, 'SinglePicker');
    expect(singleDate.controller?.state.wireJson).not.toContain('endDate');
    expect(singleDate.controller?.state.dataModelJson).not.toContain('"end"');

    const rangeDate = await mountStory(container, DatepickerStories, 'Default');
    expect(rangeDate.controller?.state.wireJson).toContain('endDate');
    expect(rangeDate.controller?.state.dataModelJson).toContain('"end"');
  });

  it('omits dead mode-specific bindings in Chips, ProgressIndicator, TextField, and Dialog', async () => {
    const singleChips = await mountStory(container, ChipsStories, 'Default');
    expect(singleChips.controller?.state.wireJson).toContain('/selectedChip');
    expect(singleChips.controller?.state.dataModelJson).toContain('selectedChip');

    for (const storyName of ['FilterMultiple', 'InputChips', 'SuggestionChips']) {
      const host = await mountStory(container, ChipsStories, storyName);
      expect(host.controller?.state.wireJson).not.toContain('/selectedChip');
      expect(host.controller?.state.dataModelJson).not.toContain('selectedChip');
      container.replaceChildren();
    }

    const detProgress = await mountStory(container, ProgressIndicatorStories, 'Default');
    expect(detProgress.controller?.state.wireJson).toContain('"value": 68');
    container.replaceChildren();

    for (const storyName of ['Indeterminate', 'CircularIndeterminate']) {
      const host = await mountStory(container, ProgressIndicatorStories, storyName);
      expect(host.controller?.state.wireJson).not.toContain('"value"');
      container.replaceChildren();
    }

    const textFieldHost = await mountStory(container, TextFieldStories, 'Default');
    expect(textFieldHost.controller?.state.wireJson).toContain('/value');
    expect(textFieldHost.controller?.state.wireJson).not.toContain('/slug');
    container.replaceChildren();

    // Changing icon to sys-icon-delete without destructive:true keeps deployment confirmation mode.
    const nonDestructiveDialog = await mountStory(container, DialogStories, 'Default', {
      argsOverride: {icon: 'sys-icon-delete'},
    });
    expect(nonDestructiveDialog.controller?.state.wireJson).toContain('confirm_deployment');
    expect(nonDestructiveDialog.controller?.state.wireJson).not.toContain('delete_workspace');
  });

  it('configures explicit syncDataToArgs maps on interactive flow stories', async () => {
    const orderHost = await mountStory(container, OrderCalculatorStories, 'Default');
    expect(orderHost.syncDataToArgs).toEqual({seats: '/seats'});
    container.replaceChildren();

    const signupHost = await mountStory(container, ValidatedSignupStories, 'Default');
    expect(signupHost.syncDataToArgs).toEqual({
      name: '/name',
      email: '/email',
      startDate: '/startDate',
      agreed: '/agreed',
    });
    container.replaceChildren();

    const meetingHost = await mountStory(container, ScheduleMeetingStories, 'Default');
    expect(meetingHost.syncDataToArgs).toEqual({
      title: '/meeting/title',
      date: '/meeting/date',
      startTime: '/meeting/startTime',
      duration: '/meeting/duration',
      allDay: '/meeting/allDay',
    });
    container.replaceChildren();

    const settingsHost = await mountStory(container, WorkspaceSettingsStories, 'Default');
    expect(settingsHost.syncDataToArgs).toMatchObject({
      push: '/settings/notifications/push',
      fontSize: '/settings/appearance/fontSize',
      telemetry: '/settings/privacy/telemetry',
    });
  });

  it('keeps preview parameters non-invasive and applies scoped A2UI parameters per story with Image overrides', () => {
    expect(preview.parameters?.['actions']).toBeUndefined();
    expect(preview.parameters?.['docs']).toBeUndefined();
    expect(preview.parameters?.['toolbar']).toBeUndefined();

    for (const mod of ALL_STORY_MODULES) {
      expect(
        mod.default.parameters?.['a2ui'],
        `Missing scoped a2ui.enabled on ${mod.default.title}`,
      ).toMatchObject({enabled: true});
      expect(
        mod.default.parameters?.['docs'],
        `Missing scoped docs config on ${mod.default.title}`,
      ).toMatchObject({
        canvas: {withToolbar: false},
        source: {type: 'code', language: 'json'},
      });
      expect(
        mod.default.parameters?.['toolbar'],
        `Missing scoped toolbar zoom config on ${mod.default.title}`,
      ).toMatchObject({zoom: {hidden: true}});

      const expectedActionsDisable = mod !== ImageStories;
      expect(
        mod.default.parameters?.['actions'],
        `Unexpected actions config on ${mod.default.title}`,
      ).toEqual({disable: expectedActionsDisable});
    }

    expect(ImageStories.default.parameters?.['actions']).toEqual({disable: false});
    expect(ImageStories.Default.parameters?.['docs']).toMatchObject({canvas: {withToolbar: true}});
  });

  it('provides Docs descriptions for every component/flow meta and every exported story variant', () => {
    for (const mod of ALL_STORY_MODULES) {
      const metaDocs = mod.default.parameters?.['docs'] as
        | {description?: {component?: string}}
        | undefined;
      expect(
        metaDocs?.description?.component?.trim(),
        `Missing meta Docs description for ${mod.default.title}`,
      ).toBeTruthy();

      for (const storyName of Object.keys(mod).filter(key => key !== 'default')) {
        const storyObj = mod[storyName] as StoryDefinition;
        const storyDocsParam = storyObj.parameters?.['docs'] as
          | {description?: {story?: string}}
          | undefined;
        expect(
          storyDocsParam?.description?.story?.trim(),
          `Missing story Docs description for ${mod.default.title}.${storyName}`,
        ).toBeTruthy();
      }
    }
  });

  it('uses option/range/conditional controls instead of raw JSON or free text where options are fixed', () => {
    expect(RadioButtonStories.default.argTypes?.['value']).toMatchObject({
      control: {type: 'inline-radio'},
      options: ['instant', 'daily', 'muted'],
    });
    expect(ChipsStories.default.argTypes?.['value']).toMatchObject({
      control: {type: 'inline-radio'},
      options: ['all', 'open', 'merged', 'closed'],
      if: {arg: 'variant', eq: 'filter-single'},
    });
    expect(SegmentedButtonStories.default.argTypes?.['selectedValues']).toMatchObject({
      control: {type: 'inline-check'},
      options: ['list', 'grid', 'chart'],
    });
    expect(OptionSelectorStories.default.argTypes?.['selectedValues']).toMatchObject({
      control: {type: 'inline-check'},
      options: ['ts', 'react', 'angular', 'lit'],
    });
    expect(SliderStories.default.argTypes?.['endValue']).toMatchObject({
      if: {arg: 'variant', eq: 'range'},
    });
    expect(DatepickerStories.SinglePicker.argTypes?.['endDate']).toMatchObject({
      table: {disable: true},
    });
    expect(ValidatedSignupStories.default.argTypes?.['dept']).toMatchObject({
      control: {type: 'inline-radio'},
      options: ['eng', 'design', 'pm'],
    });
    expect(WorkspaceSettingsStories.default.argTypes?.['density']).toMatchObject({
      control: {type: 'inline-radio'},
      options: ['compact', 'comfortable', 'spacious'],
    });
    expect(WorkspaceSettingsStories.default.argTypes?.['fontSize']).toMatchObject({
      control: {type: 'range', min: 12, max: 20, step: 1},
    });
    expect(ScheduleMeetingStories.default.argTypes?.['timezone']).toMatchObject({
      control: {type: 'select'},
      if: {arg: 'allDay', truthy: false},
    });
    expect(ScheduleMeetingStories.default.argTypes?.['duration']).toMatchObject({
      control: {type: 'inline-radio'},
      options: ['15m', '30m', '45m', '60m'],
      if: {arg: 'allDay', truthy: false},
    });
    expect(ScheduleMeetingStories.default.argTypes?.['startTime']).toMatchObject({
      if: {arg: 'allDay', truthy: false},
    });
    expect(OrderCalculatorStories.default.argTypes?.['seats']).toMatchObject({
      control: {type: 'range', min: 1, max: 20, step: 1},
    });
    expect(ProgressIndicatorStories.default.argTypes?.['value']).toMatchObject({
      control: {type: 'range', min: 0, max: 100, step: 1},
      if: {arg: 'behavior', eq: 'determinate'},
    });
    expect(TextFieldStories.default.argTypes?.['rows']).toMatchObject({
      if: {arg: 'multiline', truthy: true},
    });
    expect(TextFieldStories.default.argTypes?.['type']).toMatchObject({
      if: {arg: 'multiline', truthy: false},
    });
    expect(BadgeStories.default.argTypes?.['anchored']).toMatchObject({
      control: {type: 'boolean'},
    });
    expect(BadgeStories.default.argTypes?.['text']).toMatchObject({
      if: {arg: 'variant', neq: 'small'},
    });
    expect(TokensAndThemingStories.CustomBrandPlayground.argTypes?.['semanticToken']).toMatchObject(
      {
        if: {arg: 'colorStrategy', eq: 'semantic-token'},
      },
    );
    expect(TokensAndThemingStories.CustomBrandPlayground.argTypes?.['lightMode']).toMatchObject({
      if: {arg: 'colorStrategy', eq: 'custom-color'},
    });
  });
});

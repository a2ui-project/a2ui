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

import {type A2uiCatalogSchema, transformA2uiStorySource} from '@a2ui/storybook-addon';
import {assertCatalogStoryParity, type CatalogStoryModule} from '@a2ui/storybook-addon/testing';
import type {A2uiStoryHostElement} from '@a2ui/storybook-addon-web-components';
import {combineParameters} from 'storybook/preview-api';
import {afterEach, describe, expect, it} from 'vitest';

import canonicalCatalog from '../../../../../../catalogs/foundation/v1/catalog.json' with {type: 'json'};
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

interface StoryDefinition {
  args?: Record<string, unknown>;
  argTypes?: Record<string, unknown>;
  parameters?: Record<string, unknown>;
  render?: (args: Record<string, unknown>, context: Record<string, unknown>) => unknown;
}

interface CsfStoryMeta {
  title?: string;
  args?: Record<string, unknown>;
  argTypes?: Record<string, unknown>;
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

function storyWireJson(
  mod: CsfStoryModule,
  storyName: string,
  argsOverride?: Record<string, unknown>,
): string {
  const storyObj = mod[storyName] as StoryDefinition;
  const mergedArgs = {
    ...(mod.default.args ?? {}),
    ...(storyObj.args ?? {}),
    ...(argsOverride ?? {}),
  };
  return transformA2uiStorySource('<a2ui-story-host></a2ui-story-host>', {
    args: mergedArgs,
    originalStoryFn: storyObj.render ?? mod.default.render,
  });
}

function createStoryHost(mod: CsfStoryModule, storyName: string): A2uiStoryHostElement {
  const storyObj = mod[storyName] as StoryDefinition;
  const renderFn = (storyObj.render ?? mod.default.render) as
    | ((args: Record<string, unknown>, context: Record<string, unknown>) => unknown)
    | undefined;
  if (!renderFn) {
    throw new Error(`Story "${mod.default.title ?? 'unknown'}.${storyName}" is not renderable.`);
  }
  const mergedArgs = {
    ...(mod.default.args ?? {}),
    ...(storyObj.args ?? {}),
  };
  const context = {
    id: `${mod.default.title ?? 'story'}--${storyName}`.toLowerCase().replace(/[^a-z0-9-]+/g, '-'),
    title: mod.default.title,
    parameters: combineParameters(preview.parameters, mod.default.parameters, storyObj.parameters),
  };
  return renderFn(mergedArgs, context) as A2uiStoryHostElement;
}

describe('Foundation Catalog (v1) Storybook Stories', () => {
  afterEach(() => {
    document.documentElement.className = '';
    delete document.documentElement.dataset['a2uiThemeKey'];
    delete document.documentElement.dataset['themePreset'];
  });

  it('maintains 100% component and schema argTypes parity with catalogs/foundation/v1/catalog.json', () => {
    const parity = assertCatalogStoryParity(
      canonicalCatalog as unknown as A2uiCatalogSchema,
      COMPONENT_STORY_MODULES as unknown as readonly CatalogStoryModule[],
    );
    expect(parity.catalogComponents.length).toBe(26);
    expect(parity.coveredComponents.length).toBe(26);
    expect(parity.missingComponents).toEqual([]);
    expect(parity.missingArgTypes).toEqual({});
  });

  it('emits valid A2UI wire JSON for Docs across all 26 components and 5 flows', () => {
    let totalStories = 0;

    for (const mod of ALL_STORY_MODULES) {
      const storyNames = Object.keys(mod).filter(key => key !== 'default');
      expect(storyNames.length, `No exported stories in ${mod.default.title}`).toBeGreaterThan(0);

      for (const storyName of storyNames) {
        totalStories += 1;
        const docsJson = storyWireJson(mod, storyName);
        const parsed = JSON.parse(docsJson) as unknown[];
        expect(Array.isArray(parsed)).toBe(true);
        expect(parsed.length).toBeGreaterThanOrEqual(2);
      }
    }

    expect(totalStories).toBe(85);
  });

  it('applies Theme, Contrast, and Preset toolbar globals via preview decorator', () => {
    const decorator = Array.isArray(preview.decorators) ? preview.decorators[0] : undefined;
    expect(decorator).toBeTypeOf('function');

    const canvas = document.createElement('div');
    const applyGlobals = (globals: Record<string, unknown>): void => {
      (decorator as (story: () => unknown, ctx: Record<string, unknown>) => unknown)(
        () => document.createElement('div'),
        {canvasElement: canvas, globals},
      );
    };

    applyGlobals({theme: 'dark', contrast: 'high', preset: 'default'});
    expect(document.documentElement.classList.contains('dark')).toBe(true);
    expect(document.documentElement.classList.contains('a2ui-dark')).toBe(true);
    expect(document.documentElement.classList.contains('a2ui-light')).toBe(false);
    expect(document.documentElement.classList.contains('a2ui-high-contrast')).toBe(true);
    expect(document.documentElement.classList.contains('a2ui-standard-contrast')).toBe(false);
    expect(document.documentElement.classList.contains('a2ui-standalone')).toBe(true);
    expect(document.documentElement.classList.contains('a2ui-basecoat')).toBe(false);
    expect(document.documentElement.dataset['themePreset']).toBe('default');

    applyGlobals({theme: 'light', contrast: 'standard', preset: 'basecoat'});
    expect(document.documentElement.classList.contains('a2ui-standalone')).toBe(false);
    expect(document.documentElement.classList.contains('a2ui-basecoat')).toBe(true);
    expect(document.documentElement.dataset['themePreset']).toBe('basecoat');
  });

  it('normalizes shorthand hex and rgb() colors in CustomBrandPlayground wire JSON', () => {
    const wireJson = storyWireJson(TokensAndThemingStories, 'CustomBrandPlayground', {
      colorStrategy: 'custom-color',
      lightMode: '#123',
      darkMode: 'rgb(180, 220, 255)',
      buttonShape: 'sys-shape-none',
      buttonSize: 'large',
    });
    expect(wireJson).toContain('#112233');
    expect(wireJson).toContain('#b4dcff');
    expect(wireJson).toContain('sys-shape-none');
    expect(wireJson).toContain('"size": "large"');
  });

  it('omits range-only bindings in single-value Slider and Datepicker wire JSON', () => {
    const singleSlider = storyWireJson(SliderStories, 'Default');
    expect(singleSlider).not.toContain('endValue');
    expect(singleSlider).not.toContain('endVal');

    const rangeSlider = storyWireJson(SliderStories, 'Range');
    expect(rangeSlider).toContain('endValue');
    expect(rangeSlider).toContain('endVal');

    const singleDate = storyWireJson(DatepickerStories, 'SinglePicker');
    expect(singleDate).not.toContain('endDate');
    expect(singleDate).not.toContain('"end"');

    const rangeDate = storyWireJson(DatepickerStories, 'Default');
    expect(rangeDate).toContain('endDate');
    expect(rangeDate).toContain('"end"');
  });

  it('omits dead mode-specific bindings in Chips, ProgressIndicator, TextField, and Dialog', () => {
    expect(storyWireJson(ChipsStories, 'Default')).toContain('/selectedChip');

    for (const storyName of ['FilterMultiple', 'InputChips', 'SuggestionChips']) {
      const wireJson = storyWireJson(ChipsStories, storyName);
      expect(wireJson).not.toContain('/selectedChip');
      expect(wireJson).not.toContain('selectedChip');
    }

    expect(storyWireJson(ProgressIndicatorStories, 'Default')).toContain('"value": 68');

    for (const storyName of ['Indeterminate', 'CircularIndeterminate']) {
      expect(storyWireJson(ProgressIndicatorStories, storyName)).not.toContain('"value"');
    }

    const textFieldJson = storyWireJson(TextFieldStories, 'Default');
    expect(textFieldJson).toContain('/value');
    expect(textFieldJson).not.toContain('/slug');

    // Changing icon to sys-icon-delete without destructive:true keeps deployment confirmation mode.
    const nonDestructiveDialog = storyWireJson(DialogStories, 'Default', {icon: 'sys-icon-delete'});
    expect(nonDestructiveDialog).toContain('confirm_deployment');
    expect(nonDestructiveDialog).not.toContain('delete_workspace');
  });

  it('configures explicit syncDataToArgs maps on interactive flow stories', () => {
    expect(createStoryHost(OrderCalculatorStories, 'Default').syncDataToArgs).toEqual({
      seats: '/seats',
    });

    expect(createStoryHost(ValidatedSignupStories, 'Default').syncDataToArgs).toEqual({
      name: '/name',
      email: '/email',
      startDate: '/startDate',
      agreed: '/agreed',
    });

    expect(createStoryHost(ScheduleMeetingStories, 'Default').syncDataToArgs).toEqual({
      title: '/meeting/title',
      date: '/meeting/date',
      startTime: '/meeting/startTime',
      duration: '/meeting/duration',
      allDay: '/meeting/allDay',
    });

    expect(createStoryHost(WorkspaceSettingsStories, 'Default').syncDataToArgs).toMatchObject({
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

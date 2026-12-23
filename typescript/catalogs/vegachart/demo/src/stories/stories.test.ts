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
import type {Meta} from '@storybook/web-components-vite';
import {describe, expect, it} from 'vitest';

import canonicalCatalog from '../../../../../../catalogs/vegachart/v1/catalog.json' with {type: 'json'};
import preview from '../../.storybook/preview.js';
import * as AnalyticsDashboardStories from './AnalyticsDashboard.stories.js';
import * as VegaChartStories from './VegaChart.stories.js';

interface StoryDefinition {
  args?: Record<string, unknown>;
  parameters?: Record<string, unknown>;
  render?: unknown;
}

interface CsfStoryModule {
  default: Meta;
  [exportName: string]: unknown;
}

const ALL_STORY_MODULES: readonly CsfStoryModule[] = [VegaChartStories, AnalyticsDashboardStories];

describe('VegaChart Catalog (v1) Storybook Stories', () => {
  it('maintains 100% component and schema argTypes parity with catalogs/vegachart/v1/catalog.json', () => {
    const parity = assertCatalogStoryParity(canonicalCatalog as unknown as A2uiCatalogSchema, [
      VegaChartStories as unknown as CatalogStoryModule,
    ]);
    expect(parity.catalogComponents).toEqual(['VegaChart']);
    expect(parity.coveredComponents).toEqual(['VegaChart']);
    expect(parity.missingComponents).toEqual([]);
    expect(parity.missingArgTypes).toEqual({});
  });

  it('emits valid A2UI wire JSON for Docs across every VegaChart and dashboard story', () => {
    let totalStories = 0;

    for (const mod of ALL_STORY_MODULES) {
      const storyNames = Object.keys(mod).filter(key => key !== 'default');
      expect(storyNames.length).toBeGreaterThan(0);

      for (const storyName of storyNames) {
        totalStories += 1;
        const storyObj = mod[storyName] as StoryDefinition;
        const mergedArgs = {...(mod.default.args ?? {}), ...(storyObj.args ?? {})};
        const docsJson = transformA2uiStorySource('<a2ui-story-host></a2ui-story-host>', {
          args: mergedArgs,
          originalStoryFn: storyObj.render ?? mod.default.render,
        });
        const parsed = JSON.parse(docsJson) as unknown[];
        expect(Array.isArray(parsed)).toBe(true);
        expect(parsed.length).toBeGreaterThanOrEqual(2);
      }
    }

    expect(totalStories).toBe(8);
  });

  it('keeps preview parameters non-invasive and applies scoped A2UI parameters per story', () => {
    expect(preview.parameters?.['actions']).toBeUndefined();
    expect(preview.parameters?.['docs']).toBeUndefined();
    expect(preview.parameters?.['toolbar']).toBeUndefined();

    for (const mod of ALL_STORY_MODULES) {
      expect(
        mod.default.parameters?.['a2ui'],
        `Missing scoped a2ui.enabled on ${mod.default.title}`,
      ).toMatchObject({enabled: true});
      expect(
        mod.default.parameters?.['actions'],
        `Missing scoped actions.disable on ${mod.default.title}`,
      ).toEqual({disable: true});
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
    }
  });

  it('provides Docs descriptions for every story and uses preset/range controls on the dashboard', () => {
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
        const storyDocs = storyObj.parameters?.['docs'] as
          | {description?: {story?: string}}
          | undefined;
        expect(
          storyDocs?.description?.story?.trim(),
          `Missing story Docs description for ${mod.default.title}.${storyName}`,
        ).toBeTruthy();
      }
    }

    expect(AnalyticsDashboardStories.default.argTypes?.['chartPreset']).toMatchObject({
      control: {type: 'inline-radio'},
      options: ['bar', 'line', 'donut'],
    });
    expect(AnalyticsDashboardStories.default.argTypes?.['chartHeight']).toMatchObject({
      control: {type: 'range', min: 220, max: 460, step: 20},
    });
  });
});

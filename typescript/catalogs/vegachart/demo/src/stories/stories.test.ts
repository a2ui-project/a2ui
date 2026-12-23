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

import {A2uiVegaChartElement, type VegaEmbedFn} from '@a2ui/catalog-vegachart';
import '@a2ui/lit';
import {type A2uiCatalogSchema, transformA2uiStorySource} from '@a2ui/storybook-addon';
import {assertCatalogStoryParity, type CatalogStoryModule} from '@a2ui/storybook-addon/testing';
import type {A2uiStoryHostElement} from '@a2ui/storybook-addon-web-components';
import type {Meta} from '@storybook/web-components-vite';
import {combineParameters} from 'storybook/preview-api';
import {afterEach, beforeEach, describe, expect, it} from 'vitest';

import preview from '../../.storybook/preview.js';
import * as AnalyticsDashboardStories from './AnalyticsDashboard.stories.js';
import * as VegaChartStories from './VegaChart.stories.js';

interface StoryDefinition {
  args?: Record<string, unknown>;
  decorators?: unknown;
  parameters?: Record<string, unknown>;
  render?: (args: Record<string, unknown>, context: Record<string, unknown>) => Node | unknown;
}

interface CsfStoryModule {
  default: Meta;
  [exportName: string]: unknown;
}

interface RecordedEmbed {
  spec: Record<string, unknown>;
}

const ALL_STORY_MODULES: readonly CsfStoryModule[] = [VegaChartStories, AnalyticsDashboardStories];

async function flushDom(): Promise<void> {
  await Promise.resolve();
  await new Promise<void>(resolveTimer => setTimeout(resolveTimer, 0));
  await Promise.resolve();
}

async function mountStory(
  container: HTMLElement,
  mod: CsfStoryModule,
  storyName: string,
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
  };
  const context: Record<string, unknown> = {
    id: `${mod.default.title ?? 'story'}--${storyName}`.toLowerCase().replace(/[^a-z0-9-]+/g, '-'),
    title: mod.default.title,
    canvasElement: container,
    globals: {},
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

describe('VegaChart Catalog (v1) Storybook Stories', () => {
  let container: HTMLDivElement;
  let originalEmbedFn: VegaEmbedFn;
  let originalResizeObserver: typeof ResizeObserver | undefined;
  let recordedEmbeds: RecordedEmbed[];

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    recordedEmbeds = [];
    originalEmbedFn = A2uiVegaChartElement.defaultEmbedFn;
    A2uiVegaChartElement.defaultEmbedFn = async (el, spec) => {
      recordedEmbeds.push({spec});
      const marker = document.createElement('div');
      marker.dataset['vegaEmbedded'] = String(spec['title'] ?? 'chart');
      el.appendChild(marker);
      return {finalize: () => undefined};
    };

    originalResizeObserver = globalThis.ResizeObserver;
    class ImmediateResizeObserver {
      private readonly cb: ResizeObserverCallback;
      constructor(cb: ResizeObserverCallback) {
        this.cb = cb;
      }
      observe(target: Element): void {
        this.cb(
          [
            {
              target,
              contentRect: {width: 640, height: 320} as DOMRectReadOnly,
            } as ResizeObserverEntry,
          ],
          this as unknown as ResizeObserver,
        );
      }
      unobserve(): void {}
      disconnect(): void {}
    }
    globalThis.ResizeObserver = ImmediateResizeObserver as unknown as typeof ResizeObserver;
  });

  afterEach(() => {
    container.replaceChildren();
    container.remove();
    A2uiVegaChartElement.defaultEmbedFn = originalEmbedFn;
    if (originalResizeObserver) {
      globalThis.ResizeObserver = originalResizeObserver;
    } else {
      delete (globalThis as {ResizeObserver?: typeof ResizeObserver}).ResizeObserver;
    }
  });

  it('maintains 100% component and schema argTypes parity with catalogs/vegachart/v1/catalog.json', () => {
    const testDir = dirname(fileURLToPath(import.meta.url));
    const canonicalPath = resolve(testDir, '../../../../../../catalogs/vegachart/v1/catalog.json');
    const canonical = JSON.parse(readFileSync(canonicalPath, 'utf8')) as A2uiCatalogSchema;

    const parity = assertCatalogStoryParity(canonical, [
      VegaChartStories as unknown as CatalogStoryModule,
    ]);
    expect(parity.catalogComponents).toEqual(['VegaChart']);
    expect(parity.coveredComponents).toEqual(['VegaChart']);
    expect(parity.missingComponents).toEqual([]);
    expect(parity.missingArgTypes).toEqual({});
  });

  it('renders every VegaChart and dashboard story without errors and emits A2UI JSON for Docs', async () => {
    let totalStories = 0;

    for (const mod of ALL_STORY_MODULES) {
      const storyNames = Object.keys(mod).filter(key => key !== 'default');
      expect(storyNames.length).toBeGreaterThan(0);

      for (const storyName of storyNames) {
        totalStories += 1;
        recordedEmbeds = [];
        const host = await mountStory(container, mod, storyName);

        expect(
          host.controller?.state.error,
          `Unexpected controller error in ${mod.default.title}.${storyName}`,
        ).toBe('');
        expect(container.querySelector('a2ui-vega-chart')).toBeTruthy();
        expect(
          recordedEmbeds.length,
          `Expected vega embed call for ${mod.default.title}.${storyName}`,
        ).toBeGreaterThan(0);

        const lastSpec = recordedEmbeds[recordedEmbeds.length - 1]!.spec;
        if (storyName === 'MultiSeriesLine') {
          const xAxis = (
            (lastSpec['encoding'] as Record<string, unknown>)['x'] as Record<string, unknown>
          )['axis'] as Record<string, unknown>;
          expect(xAxis['format']).toBe('%b %Y');
          expect(xAxis['labelAngle']).toBe(-45);
        }
        if (storyName === 'FacetedSmallMultiples') {
          expect(lastSpec['autosize']).toEqual({type: 'pad'});
        }

        const storyObj = mod[storyName] as StoryDefinition;
        const mergedArgs = {...(mod.default.args ?? {}), ...(storyObj.args ?? {})};
        const docsJson = transformA2uiStorySource('<a2ui-story-host></a2ui-story-host>', {
          args: mergedArgs,
          originalStoryFn: storyObj.render ?? mod.default.render,
        });
        const parsed = JSON.parse(docsJson) as unknown[];
        expect(Array.isArray(parsed)).toBe(true);
        expect(parsed.length).toBeGreaterThanOrEqual(2);

        container.replaceChildren();
      }
    }

    expect(totalStories).toBe(8);
  });

  it('runs Interactive Analytics Dashboard: switches chart presets, updates height, and exports chart spec', async () => {
    const host = await mountStory(container, AnalyticsDashboardStories, 'Default');
    expect(recordedEmbeds[recordedEmbeds.length - 1]?.spec['title']).toBe(
      'Quarterly Revenue by Region',
    );

    const latencyBtn = Array.from(container.querySelectorAll('a2ui-foundation-button button')).find(
      b => b.textContent?.includes('Latency Lines'),
    ) as HTMLButtonElement;
    expect(latencyBtn).toBeTruthy();
    latencyBtn.click();
    await flushDom();

    expect(recordedEmbeds[recordedEmbeds.length - 1]?.spec['title']).toBe(
      'API Latency Percentiles (2025-2026)',
    );

    const sliderInput = container.querySelector(
      'a2ui-foundation-slider input[type="range"]',
    ) as HTMLInputElement;
    expect(sliderInput).toBeTruthy();
    sliderInput.value = '420';
    sliderInput.dispatchEvent(new Event('input', {bubbles: true}));
    await flushDom();

    expect(host.controller?.state.dataModelJson).toContain('"chartHeight": 420');
    expect(recordedEmbeds[recordedEmbeds.length - 1]?.spec['height']).toBe(420);

    const exportBtn = Array.from(container.querySelectorAll('a2ui-foundation-button button')).find(
      b => b.textContent?.includes('Export Chart Spec'),
    ) as HTMLButtonElement;
    expect(exportBtn).toBeTruthy();
    exportBtn.click();
    await flushDom();

    expect(host.controller?.state.actions[0]?.name).toBe('export_chart');
    expect(host.controller?.state.actions[0]?.payload).toMatchObject({
      title: 'API Latency Percentiles (2025-2026)',
      height: 420,
    });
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

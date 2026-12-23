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

import '../src/styles/preview.css';

import {foundationV1Catalog} from '@a2ui/catalog-foundation';
import '@a2ui/lit';
import {renderMarkdown} from '@a2ui/markdown-it';
import {setMarkdownRenderer} from '@a2ui/web_core/universal/host';
import type {Preview} from '@storybook/web-components-vite';

setMarkdownRenderer(renderMarkdown);

let pendingThemeTransitionFrame: number | undefined;
const stagesByCanvas = new WeakMap<object, HTMLDivElement>();

function applyHostTheme(dark: boolean, high: boolean, preset: string): void {
  const root = document.documentElement;
  const cl = root.classList;
  const signature = `${dark ? 'dark' : 'light'}|${high ? 'high' : 'std'}|${preset}`;
  const previous = root.dataset['a2uiThemeKey'];
  const alreadyApplied =
    previous === signature &&
    cl.contains(dark ? 'a2ui-dark' : 'a2ui-light') &&
    cl.contains(high ? 'a2ui-high-contrast' : 'a2ui-standard-contrast');
  if (alreadyApplied) {
    return;
  }

  const isUpdate = previous !== undefined;
  if (isUpdate && typeof requestAnimationFrame === 'function') {
    cl.add('a2ui-theme-switching');
    if (pendingThemeTransitionFrame !== undefined) {
      cancelAnimationFrame(pendingThemeTransitionFrame);
    }
  }

  cl.toggle('dark', dark);
  cl.toggle('a2ui-dark', dark);
  cl.toggle('a2ui-light', !dark);
  cl.toggle('a2ui-high-contrast', high);
  cl.toggle('a2ui-standard-contrast', !high);
  cl.toggle('a2ui-standalone', preset === 'default');
  cl.toggle('a2ui-basecoat', preset === 'basecoat');
  root.dataset['themePreset'] = preset;
  root.dataset['a2uiThemeKey'] = signature;

  if (isUpdate && typeof requestAnimationFrame === 'function') {
    pendingThemeTransitionFrame = requestAnimationFrame(() => {
      pendingThemeTransitionFrame = requestAnimationFrame(() => {
        cl.remove('a2ui-theme-switching');
        pendingThemeTransitionFrame = undefined;
      });
    });
  }
}

const preview: Preview = {
  parameters: {
    a11y: {
      // Fail Vitest Storybook browser runs on axe-core accessibility violations.
      test: 'error',
    },
    a2ui: {
      catalogs: [foundationV1Catalog],
    },
  },
  globalTypes: {
    theme: {
      description: 'Color scheme',
      toolbar: {
        title: 'Theme',
        icon: 'mirror',
        items: ['light', 'dark'],
        dynamicTitle: true,
      },
    },
    contrast: {
      description: 'Contrast mode',
      toolbar: {
        title: 'Contrast',
        icon: 'contrast',
        items: ['standard', 'high'],
        dynamicTitle: true,
      },
    },
    preset: {
      description: 'Host theme preset',
      toolbar: {
        title: 'Preset',
        icon: 'paintbrush',
        items: [
          {value: 'default', title: 'Default Styles'},
          {value: 'basecoat', title: 'Basecoat Adapter'},
          {value: 'editorial', title: 'Editorial'},
          {value: 'ocean', title: 'Ocean'},
          {value: 'brutalist', title: 'Brutalist'},
        ],
        dynamicTitle: true,
      },
    },
  },
  initialGlobals: {
    theme: 'light',
    contrast: 'standard',
    preset: 'default',
  },
  decorators: [
    (story, context) => {
      const dark = context.globals['theme'] === 'dark';
      const high = context.globals['contrast'] === 'high';
      const preset = String(context.globals['preset'] ?? 'default');
      applyHostTheme(dark, high, preset);

      const canvas: unknown = context.canvasElement;
      let stage: HTMLDivElement;
      if (typeof canvas === 'object' && canvas !== null) {
        const existing = stagesByCanvas.get(canvas);
        if (existing) {
          stage = existing;
        } else {
          stage = document.createElement('div');
          stage.className = 'a2ui-story-stage';
          stagesByCanvas.set(canvas, stage);
        }
      } else {
        stage = document.createElement('div');
        stage.className = 'a2ui-story-stage';
      }

      const content = story();
      if (content instanceof Node) {
        if (stage.firstChild !== content) {
          stage.replaceChildren(content);
        }
      } else if (typeof content === 'string') {
        stage.innerHTML = content;
      }

      return stage;
    },
  ],
};

export default preview;

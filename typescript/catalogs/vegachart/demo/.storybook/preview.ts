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
import {vegachartV1Catalog} from '@a2ui/catalog-vegachart/v1';
import '@a2ui/lit';
import type {Preview} from '@storybook/web-components-vite';

const stagesByCanvas = new WeakMap<object, HTMLDivElement>();

const preview: Preview = {
  parameters: {
    a11y: {
      // Fail Vitest Storybook browser runs on axe-core accessibility violations.
      test: 'error',
    },
    a2ui: {
      catalogs: [vegachartV1Catalog, foundationV1Catalog],
    },
  },
  decorators: [
    (story, context) => {
      const canvas: unknown = context.canvasElement;
      let stage: HTMLDivElement;
      if (typeof canvas === 'object' && canvas !== null) {
        const existing = stagesByCanvas.get(canvas);
        if (existing) {
          stage = existing;
        } else {
          stage = document.createElement('div');
          stage.className = 'a2ui-chart-stage';
          stagesByCanvas.set(canvas, stage);
        }
      } else {
        stage = document.createElement('div');
        stage.className = 'a2ui-chart-stage';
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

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
 * Private built-in catalog extending `basicCatalog` with 8 CSP-safe Lit Web Components
 * (`ChoiceCards`, `Table`, `Chart`, `Badge`, `ProgressBar`, `Stepper`, `Collapsible`,
 * `KpiStrip`) for MCP Apps inline cards (`<= 720px`) in light and dark host themes.
 *
 * Keeping everything in one superset catalog lets `formatString`, `formatNumber`,
 * and validation checks work natively inside every component without cross-catalog overrides.
 */

import {BasicCatalogThemeSchema, basicCatalog} from '@a2ui/web_core/catalogs/basic/v1';
import type {WebComponentImplementation} from '@a2ui/web_core/universal';
import {Catalog} from '@a2ui/web_core/v1_0';

import {A2uiBadge} from './badge.js';
import {INTERACTIVE_UI_CATALOG_ID} from './catalog_id.js';
import {A2uiChart} from './chart.js';
import {A2uiChoiceCards} from './choice_cards.js';
import {A2uiCollapsible} from './collapsible.js';
import {A2uiKpiStrip} from './kpi_strip.js';
import {A2uiProgressBar} from './progress_bar.js';
import {A2uiStepper} from './stepper.js';
import {A2uiTable} from './table.js';

export {INTERACTIVE_UI_CATALOG_ID} from './catalog_id.js';
export {A2uiBadge, BadgeApi} from './badge.js';
export {A2uiChart, ChartApi} from './chart.js';
export {A2uiChoiceCards, ChoiceCardsApi} from './choice_cards.js';
export {A2uiCollapsible, CollapsibleApi} from './collapsible.js';
export {A2uiKpiStrip, KpiStripApi} from './kpi_strip.js';
export {A2uiProgressBar, ProgressBarApi} from './progress_bar.js';
export {A2uiStepper, StepperApi} from './stepper.js';
export {A2uiTable, TableApi} from './table.js';

/** Ordered list of the 8 extra components added on top of `basicCatalog`. */
export const INTERACTIVE_UI_EXTRA_COMPONENTS: readonly WebComponentImplementation[] = [
  A2uiChoiceCards,
  A2uiTable,
  A2uiChart,
  A2uiBadge,
  A2uiProgressBar,
  A2uiStepper,
  A2uiCollapsible,
  A2uiKpiStrip,
];

/** Catalog authoring instructions persisted into `a2ui-app.catalog.json`. */
export const INTERACTIVE_UI_CATALOG_INSTRUCTIONS = [
  'This catalog includes all Basic Catalog components and functions (`Column`, `Row`, `Card`, `Text` with Markdown, `Button`, `Slider`, `TextField`, `CheckBox`, `Tabs`, `Divider`, `formatString`, `formatNumber`, `formatCurrency`) plus 8 extra interactive components (`ChoiceCards`, `Table`, `Chart`, `KpiStrip`, `Stepper`, `ProgressBar`, `Badge`, `Collapsible`).',
  'Prefer `ChoiceCards` for user decisions and option comparisons: pre-select your recommended option in `$/...` as a string array (e.g. `$/choice = ["postgres"]`), add `badge: "Recommended"` with `tone: "success"` on the recommended option, and optionally include a `quiet: true` `"Defer"` option.',
  "This renderer is strictly zero-egress (`default-src 'none'` in the iframe and no outbound fetches in the server): do not pass external `http:` or `https:` image URLs and do not use `Icon` (external icon fonts are blocked). Use inline SVG `Chart`, `Badge`, `KpiStrip`, `ChoiceCards`, `Table`, and clean text instead.",
  'Use `Button(Text("..."), variant="primary", action=Event("submit", {action: "...", summary: $/...}))` to submit user choices or form state back into chat.',
  'Keep inline cards compact (<= 700px height): place secondary tables, raw notes, or reference checklists inside `Collapsible` or `Tabs`.',
].join(' ');

/** Private built-in superset of `basicCatalog` used by default in `@a2ui/interactive-ui`. */
export const interactiveUiCatalog = new Catalog<WebComponentImplementation>(
  INTERACTIVE_UI_CATALOG_ID,
  '1.0',
  [...basicCatalog.components.values(), ...INTERACTIVE_UI_EXTRA_COMPONENTS],
  [...basicCatalog.functions.values()],
  {
    schemaUri: 'https://json-schema.org/draft/2020-12/schema',
    schemaId: INTERACTIVE_UI_CATALOG_ID,
    title: 'Interactive UI Catalog',
    description:
      'Private v1.0 superset of the A2UI Basic Catalog plus 8 CSP-safe interactive decision, analytics, and status components for zero-egress MCP App rendering.',
    instructions: INTERACTIVE_UI_CATALOG_INSTRUCTIONS,
    themeSchema: BasicCatalogThemeSchema,
    defs: basicCatalog.defs,
  },
);

/** Minimal catalog containing only the 8 extra components (useful for `--config` custom builds). */
export const interactiveUiExtraCatalog = new Catalog<WebComponentImplementation>(
  'https://a2ui.org/tools/interactive-ui/v1/extra-catalog.json',
  '1.0',
  [...INTERACTIVE_UI_EXTRA_COMPONENTS],
  [],
  {
    schemaUri: 'https://json-schema.org/draft/2020-12/schema',
    schemaId: 'https://a2ui.org/tools/interactive-ui/v1/extra-catalog.json',
    title: 'Interactive UI Extra Components',
    description: 'Standalone 8-component catalog without Basic Catalog primitives.',
  },
);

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

// Every URL the decision models quickstart hands out, in one place.
//
// The helpers come from the Travel A2UI quickstart, so the URLs an agent is
// given are absolute and stay right on pull request previews too.

import {absolute, LABS_REPO} from '../travel-a2ui/site';

/** Where the samples live: A2UI Labs, on its main branch. */
export const CARD_DEALER_DIR = 'samples/card-dealer';
export const TYPEAHEAD_DIR = 'samples/typeahead';
export const CARD_DEALER_REPO = `${LABS_REPO}/tree/main/${CARD_DEALER_DIR}`;
export const TYPEAHEAD_REPO = `${LABS_REPO}/tree/main/${TYPEAHEAD_DIR}`;

/** The quickstart page, and its Typeahead section. */
export const OVERVIEW_PATH = 'quickstart/decision-models/';
export const TYPEAHEAD_SECTION_PATH = 'quickstart/decision-models/#full-tour-typeahead';
export const GUIDE_PATH = 'guides/decision-models/';

/** What a coding agent follows, served raw: one guide per sample. */
export const PROMPT_CARD_DEALER = 'quickstart/decision-models/agent/card-dealer.md';
export const PROMPT_TYPEAHEAD = 'quickstart/decision-models/agent/typeahead.md';

/**
 * The prompts the quickstart button copies: one line, one URL each. The first is the default.
 * `scripts/emit-markdown-bundle.mjs` repeats them for the page's Markdown edition: keep them in step.
 */
export const DECISION_PROMPTS = [
  {
    id: 'card-dealer',
    app: 'Card Dealer',
    stack: 'Quick: cards for a text agent, no key needed',
    prompt: `Follow the steps at ${absolute(PROMPT_CARD_DEALER)} to run the A2UI decision models quickstart with the Card Dealer sample and explain it to me.`,
    guide: PROMPT_CARD_DEALER,
  },
  {
    id: 'typeahead',
    app: 'Typeahead',
    stack: 'Full tour: a screen that forms as you type',
    prompt: `Follow the steps at ${absolute(PROMPT_TYPEAHEAD)} to run the A2UI decision models quickstart with the Typeahead sample and explain it to me.`,
    guide: PROMPT_TYPEAHEAD,
  },
];

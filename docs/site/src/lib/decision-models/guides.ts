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

// The decision models agent guides: one Markdown file per sample.
//
// `{{NAME}}` placeholders are filled from `site.ts`, so the URLs an agent is
// handed match where the site is deployed.

import cardDealer from './agent-card-dealer.md?raw';
import typeahead from './agent-typeahead.md?raw';
import {absolute, LABS_REPO} from '../travel-a2ui/site';
import {
  CARD_DEALER_DIR,
  CARD_DEALER_REPO,
  GUIDE_PATH,
  OVERVIEW_PATH,
  PROMPT_TYPEAHEAD,
  TYPEAHEAD_DIR,
  TYPEAHEAD_REPO,
  TYPEAHEAD_SECTION_PATH,
} from './site';

export type Sample = 'card-dealer' | 'typeahead';

const SOURCES: Record<Sample, string> = {'card-dealer': cardDealer, typeahead};

const VALUES: Record<string, string> = {
  LABS_REPO,
  CARD_DEALER_DIR,
  CARD_DEALER_REPO,
  TYPEAHEAD_DIR,
  TYPEAHEAD_REPO,
  OVERVIEW: absolute(OVERVIEW_PATH),
  TYPEAHEAD_SECTION: absolute(TYPEAHEAD_SECTION_PATH),
  GUIDE: absolute(GUIDE_PATH),
  TYPEAHEAD_PROMPT: absolute(PROMPT_TYPEAHEAD),
};

export function guide(sample: Sample): string {
  return SOURCES[sample]
    .replace(/\r\n/g, '\n')
    .replace(/\{\{([A-Z_]+)\}\}/g, (match, name: string) => {
      if (!(name in VALUES))
        throw new Error(`Unknown placeholder ${match} in the ${sample} agent guide`);
      return VALUES[name];
    });
}

/** Serves a guide as raw Markdown. */
export const markdownResponse = (sample: Sample) =>
  new Response(guide(sample), {headers: {'content-type': 'text/markdown; charset=utf-8'}});

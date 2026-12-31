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

export const ADDON_ID = 'a2ui/storybook-addon';
export const PANEL_ID = `${ADDON_ID}/inspector-panel`;
export const DOCS_ACTIONS_TOOL_ID = `${ADDON_ID}/docs-actions`;

/** Internal CSS selector locating mounted A2UI story host elements across adapters. */
export const DEFAULT_HOST_SELECTOR = 'a2ui-story-host, [data-a2ui-story-host]';

export const CHANNEL_EVENTS = {
  STATE: 'a2ui/state',
  ACTION: 'a2ui/action',
  REQUEST_STATE: 'a2ui/request-state',
  APPLY_JSON: 'a2ui/apply-json',
  RESET: 'a2ui/reset',
  STEP_RESET: 'a2ui/step-reset',
  STEP_NEXT: 'a2ui/step-next',
  APPLY_ALL: 'a2ui/apply-all',
  SET_DATA_MODEL: 'a2ui/set-data-model',
  CLEAR_ACTIONS: 'a2ui/clear-actions',
} as const;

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

import {provideA2UI, provideMarkdownRenderer} from '@a2ui/angular';
import {renderMarkdown} from '@a2ui/markdown-it';
import {ApplicationConfig, provideBrowserGlobalErrorListeners} from '@angular/core';

import {chatCatalog} from './a2ui';

export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    // The A2UI components the chat renders, for protocol 1.0. Actions are
    // handled per answer, by ModelAnswerComponent.
    provideA2UI({catalogs: [chatCatalog()], processorOptions: {version: '1.0'}}),
    provideMarkdownRenderer(renderMarkdown),
  ],
};

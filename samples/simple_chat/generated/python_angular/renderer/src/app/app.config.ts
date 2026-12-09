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

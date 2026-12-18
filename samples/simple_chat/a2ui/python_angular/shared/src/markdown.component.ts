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

import {renderMarkdown} from '@a2ui/markdown-it';
import {
  ChangeDetectionStrategy,
  Component,
  effect,
  inject,
  input,
  signal,
  ViewEncapsulation,
} from '@angular/core';
import {DomSanitizer, SafeHtml} from '@angular/platform-browser';

/**
 * Markdown rendered as formatted text, with links that open in a new tab.
 *
 * Rendering is asynchronous, so the text shows a moment after it changes;
 * while an answer streams, each chunk is rendered as it lands.
 */
@Component({
  selector: 'app-markdown',
  template: `<div class="markdown" [innerHTML]="html()" (click)="openLink($event)"></div>`,
  styles: `
    .markdown > :first-child {
      margin-top: 0;
    }
    .markdown > :last-child {
      margin-bottom: 0;
    }
    .markdown p,
    .markdown ul,
    .markdown ol {
      margin: 0.5em 0;
    }
    .markdown img {
      max-width: min(100%, 360px);
      border-radius: 8px;
    }
    .markdown pre {
      overflow-x: auto;
    }
    .markdown table {
      border-collapse: collapse;
    }
    .markdown td,
    .markdown th {
      border: 1px solid var(--outline, #bbb);
      padding: 4px 8px;
    }
  `,
  // The rendered HTML is not part of the template, so the styles reach it
  // only without view encapsulation.
  encapsulation: ViewEncapsulation.None,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MarkdownComponent {
  readonly text = input.required<string>();

  protected readonly html = signal<SafeHtml>('');

  private readonly sanitizer = inject(DomSanitizer);

  constructor() {
    effect(() => {
      const text = this.text();
      // renderMarkdown sanitizes its output with DOMPurify, so Angular does
      // not need to sanitize it again, which would strip parts of it.
      renderMarkdown(text).then(html => {
        if (this.text() === text) this.html.set(this.sanitizer.bypassSecurityTrustHtml(html));
      });
    });
  }

  /** Opens a link of the Markdown in a new tab, like the browser would. */
  protected openLink(event: MouseEvent) {
    const link = (event.target as HTMLElement).closest('a');
    if (!link?.href) return;
    event.preventDefault();
    // Links come from Markdown the model writes, where the text can hide the
    // target, so only web links open: not local files or other apps.
    if (!/^https?:$/.test(link.protocol)) {
      console.warn(`Ignoring a markdown link that is not a web URL: ${link.href}`);
      return;
    }
    window.open(link.href, '_blank', 'noopener');
  }
}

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

import {html, noChange} from 'lit';
import {AsyncDirective} from 'lit/async-directive.js';
import {directive, DirectiveParameters, Part} from 'lit/directive.js';
import {unsafeHTML} from 'lit/directives/unsafe-html.js';

import type {MarkdownRenderer, MarkdownRendererOptions} from '../../../common/markdown.js';
import {getMarkdownRenderer, setMarkdownRenderer} from '../../markdown_renderer.js';

export {getMarkdownRenderer, setMarkdownRenderer};

/** @internal For testing purposes only */
export function resetMarkdownWarningLoggedForTesting(): void {
  MarkdownDirective.resetWarningForTesting();
}

class MarkdownDirective extends AsyncDirective {
  private static defaultMarkdownWarningLogged = false;
  private renderToken = 0;
  private lastValue: string | null = null;
  private lastRenderer: MarkdownRenderer | undefined = undefined;
  private lastTagClassMap: string | null = null;
  private lastSanitizeUrl: MarkdownRendererOptions['sanitizeUrl'] = undefined;

  /** @internal For testing purposes only */
  static resetWarningForTesting(): void {
    MarkdownDirective.defaultMarkdownWarningLogged = false;
  }

  override update(
    _part: Part,
    [value, markdownRenderer, markdownOptions]: DirectiveParameters<this>,
  ) {
    const effectiveRenderer = markdownRenderer ?? getMarkdownRenderer();
    const jsonTagClassMap = JSON.stringify(markdownOptions?.tagClassMap);
    const sanitizeUrl = markdownOptions?.sanitizeUrl;
    if (
      this.lastValue === value &&
      this.lastRenderer === effectiveRenderer &&
      jsonTagClassMap === this.lastTagClassMap &&
      sanitizeUrl === this.lastSanitizeUrl
    ) {
      return noChange;
    }

    this.lastValue = value;
    this.lastRenderer = effectiveRenderer;
    this.lastTagClassMap = jsonTagClassMap;
    this.lastSanitizeUrl = sanitizeUrl;
    return this.render(value, effectiveRenderer, markdownOptions);
  }

  render(
    value: string,
    markdownRenderer?: MarkdownRenderer,
    markdownOptions?: MarkdownRendererOptions,
  ) {
    const effectiveRenderer = markdownRenderer ?? getMarkdownRenderer();

    if (effectiveRenderer) {
      // Discard stale results from previous in-flight asynchronous renders
      // if a newer render request is initiated before earlier promises resolve.
      const token = ++this.renderToken;
      try {
        Promise.resolve(effectiveRenderer(value, markdownOptions))
          .then((renderedStr: string) => {
            if (this.isConnected && token === this.renderToken) {
              this.setValue(unsafeHTML(renderedStr));
            }
          })
          .catch(err => {
            console.error('[MarkdownDirective] Error rendering markdown:', err);
          });
      } catch (err) {
        console.error('[MarkdownDirective] Synchronous error rendering markdown:', err);
      }
      return html`<span class="no-markdown-renderer">${value}</span>`;
    }

    if (!MarkdownDirective.defaultMarkdownWarningLogged) {
      console.warn(
        '[MarkdownDirective]',
        "can't render markdown because no markdown renderer is configured.\n",
        'Use `@a2ui/markdown-it`, or your own markdown renderer.',
      );
      MarkdownDirective.defaultMarkdownWarningLogged = true;
    }

    return html`<span class="no-markdown-renderer">${value}</span>`;
  }
}

export const markdown = directive(MarkdownDirective);

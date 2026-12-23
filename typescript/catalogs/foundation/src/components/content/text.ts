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

import {getMarkdownRenderer} from '@a2ui/web_core/universal/host';

import {A2uiFoundationElement} from '../../base/foundation-element.js';
import {typographyClass} from '../../styles/tokens.js';
import {TextComponentApi} from '../../v1/generated_apis.js';
import {defineFoundationComponent} from '../../v1/schema.js';

/** Native Web Component rendering the Foundation `Text` typography and Markdown block. */
export class A2uiFoundationTextElement extends A2uiFoundationElement {
  static readonly tagName = 'a2ui-foundation-text';
  private textEl?: HTMLDivElement;
  private renderToken = 0;
  private lastRenderedText?: string;
  private lastMarkdownRenderer?: ReturnType<typeof getMarkdownRenderer>;

  protected override onTeardown(): void {
    this.renderToken++;
    this.lastRenderedText = undefined;
    this.lastMarkdownRenderer = undefined;
  }

  protected override renderProps(props: Record<string, unknown>): void {
    if (!this.textEl) {
      this.textEl = this.ownerDocument.createElement('div');
      this.replaceChildren(this.textEl);
    }
    const el = this.textEl;
    const text = props['text'] !== undefined && props['text'] !== null ? String(props['text']) : '';
    const styleClass = typographyClass(props['textStyle']);
    el.className = `a2ui-f-text ${styleClass}`;

    this.applyColorVars(el, '--a2ui-text-color', props['textColor']);

    const mdRenderer = getMarkdownRenderer();
    if (text === this.lastRenderedText && mdRenderer === this.lastMarkdownRenderer) {
      return;
    }
    this.lastRenderedText = text;
    this.lastMarkdownRenderer = mdRenderer;

    const token = ++this.renderToken;
    if (mdRenderer && text.length > 0) {
      el.textContent = text;
      try {
        void Promise.resolve(mdRenderer(text, {renderMode: 'block'}))
          .then(html => {
            if (this.renderToken === token && this.isConnected) {
              el.innerHTML = html;
            }
          })
          .catch(() => {
            // Keep plain textContent fallback when the host markdown renderer rejects.
          });
      } catch {
        // Keep plain textContent fallback when the host markdown renderer throws synchronously.
      }
    } else {
      el.textContent = text;
    }
  }
}

/** Catalog implementation entry binding {@link TextComponentApi} to {@link A2uiFoundationTextElement}. */
export const A2uiFoundationText = defineFoundationComponent({
  api: TextComponentApi,
  tagName: A2uiFoundationTextElement.tagName,
  element: A2uiFoundationTextElement,
});

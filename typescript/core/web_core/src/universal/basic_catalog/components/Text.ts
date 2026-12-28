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

import {html, nothing, css} from 'lit';
import {consume} from '@lit/context';
import {getAccessibilityDescription, getAccessibilityLabel} from './accessibility.js';
import {BasicCatalogA2uiLitElement} from './basic-catalog-a2ui-lit-element.js';
import type {TextSupportedApis} from './supported_apis.js';
import type {MarkdownRenderer, MarkdownRendererOptions} from '../../../common/markdown.js';
import {Context} from '../context/context.js';
import {markdown} from '../directives/directives.js';

const NON_MARKDOWN_VARIANTS = new Set<string>(['h1', 'h2', 'h3', 'h4', 'h5', 'caption']);

export class A2uiBasicTextElement extends BasicCatalogA2uiLitElement<TextSupportedApis> {
  /** @nocollapse */
  static readonly tagName = 'a2ui-basic-text';
  /**
   * The styles of the text component can be customized by redefining the following
   * CSS variables:
   *
   * - `--a2ui-text-color-text`: Text color of body and heading variants. Defaults to `--a2ui-color-on-background`.
   * - `--a2ui-text-caption-color`: Text color of the `caption` variant. Defaults to `light-dark(#666, #aaa)`.
   * - `--a2ui-text-a-color`: Text color of rendered Markdown links. Defaults to `inherit`.
   * - `--a2ui-text-a-font-weight`: Font weight of rendered Markdown links. Defaults to `inherit`.
   *
   * Global theme variables read by this component:
   *
   * - `--a2ui-color-on-background`: Fallback text color when `--a2ui-text-color-text` is unset.
   * - `--a2ui-font-family-title`: Font family of `h1` through `h6` headings. Defaults to `inherit`.
   * - `--a2ui-line-height-headings`: Line height of `h1` through `h6` headings. Defaults to `1.2`.
   * - `--a2ui-line-height-body`: Line height of paragraph text. Defaults to `1.5`.
   * - `--a2ui-font-size-2xl`: Font size of `h1` headings.
   * - `--a2ui-font-size-xl`: Font size of `h2` headings.
   * - `--a2ui-font-size-l`: Font size of `h3` headings.
   * - `--a2ui-font-size-m`: Font size of paragraphs and `h4` headings.
   * - `--a2ui-font-size-s`: Font size of `h5` headings.
   * - `--a2ui-font-size-xs`: Font size of `caption` text.
   *
   * @nocollapse
   */
  static override styles = css`
    :host {
      display: contents;
    }
    .a2ui-text p,
    .a2ui-text h1,
    .a2ui-text h2,
    .a2ui-text h3,
    .a2ui-text h4,
    .a2ui-text h5,
    .a2ui-text h6,
    .a2ui-text ol,
    .a2ui-text ul,
    .a2ui-text li,
    .a2ui-text blockquote,
    .a2ui-text pre {
      margin: var(--_a2ui-text-margin, 0);
    }
    .a2ui-text {
      color: var(--_a2ui-text-color, var(--a2ui-text-color-text, var(--a2ui-color-on-background)));
    }
    .a2ui-text h1,
    .a2ui-text h2,
    .a2ui-text h3,
    .a2ui-text h4,
    .a2ui-text h5,
    .a2ui-text h6 {
      font-family: var(--a2ui-font-family-title, inherit);
      line-height: var(--a2ui-line-height-headings, 1.2);
    }
    .a2ui-text h1 {
      font-size: var(--a2ui-font-size-2xl);
    }
    .a2ui-text h2 {
      font-size: var(--a2ui-font-size-xl);
    }
    .a2ui-text h3 {
      font-size: var(--a2ui-font-size-l);
    }
    .a2ui-text p,
    .a2ui-text h4 {
      font-size: var(--a2ui-font-size-m);
    }
    .a2ui-text h5 {
      font-size: var(--a2ui-font-size-s);
    }
    .a2ui-text p {
      line-height: var(--a2ui-line-height-body, 1.5);
    }
    .a2ui-text.a2ui-text-caption {
      font-size: var(--a2ui-font-size-xs);
      color: var(--a2ui-text-caption-color, light-dark(#666, #aaa));
    }
    .a2ui-text a {
      color: var(--a2ui-text-a-color, inherit);
      font-weight: var(--a2ui-text-a-font-weight, inherit);
    }
  `;

  @consume({context: Context.markdown, subscribe: true})
  markdownRenderer: MarkdownRenderer | undefined;

  private lastSanitizeSurface?: unknown;
  private lastSanitizeModel?: unknown;
  private cachedSanitizeUrl?: MarkdownRendererOptions['sanitizeUrl'];

  private getSanitizeUrl(): MarkdownRendererOptions['sanitizeUrl'] {
    const ctx = this.context;
    const surface = ctx?.dataContext?.surface;
    const model = ctx?.componentModel;
    if (
      surface !== this.lastSanitizeSurface ||
      model !== this.lastSanitizeModel ||
      !this.cachedSanitizeUrl
    ) {
      this.lastSanitizeSurface = surface;
      this.lastSanitizeModel = model;
      this.cachedSanitizeUrl =
        ctx && surface && model
          ? (url, context) => ctx.sanitizeUrl(url, context, {propertyName: 'text'})
          : undefined;
    }
    return this.cachedSanitizeUrl;
  }

  override render() {
    const props = this.controller.props;
    if (!props) return nothing;

    const variant = props.variant || 'body';
    const text = typeof props.text === 'string' ? props.text : String(props.text ?? '');

    const flexStyle = typeof props.weight === 'number' ? `flex: ${props.weight};` : nothing;

    const a11yLabel = getAccessibilityLabel(props.accessibility);
    const a11yDescription = getAccessibilityDescription(props.accessibility);

    if (NON_MARKDOWN_VARIANTS.has(variant)) {
      let content = html`${text}`;
      switch (variant) {
        case 'h1':
          content = html`<h1 aria-label=${a11yLabel} aria-description=${a11yDescription}>
            ${text}
          </h1>`;
          break;
        case 'h2':
          content = html`<h2 aria-label=${a11yLabel} aria-description=${a11yDescription}>
            ${text}
          </h2>`;
          break;
        case 'h3':
          content = html`<h3 aria-label=${a11yLabel} aria-description=${a11yDescription}>
            ${text}
          </h3>`;
          break;
        case 'h4':
          content = html`<h4 aria-label=${a11yLabel} aria-description=${a11yDescription}>
            ${text}
          </h4>`;
          break;
        case 'h5':
          content = html`<h5 aria-label=${a11yLabel} aria-description=${a11yDescription}>
            ${text}
          </h5>`;
          break;
        case 'caption':
          return html`<span
            class="a2ui-text a2ui-text-caption"
            style=${flexStyle}
            role=${a11yLabel !== nothing ? 'note' : nothing}
            aria-label=${a11yLabel}
            aria-description=${a11yDescription}
            ><em>${text}</em></span
          >`;
      }
      return html`<span class="a2ui-text a2ui-text-${variant}" style=${flexStyle}
        >${content}</span
      >`;
    }

    // Renderers that support links and images check each URL against the
    // surface's URL security policy.
    const renderedMarkdown = markdown(text, this.markdownRenderer, {
      sanitizeUrl: this.getSanitizeUrl(),
    });
    return html`<span
      class="a2ui-text a2ui-text-${variant}"
      style=${flexStyle}
      role=${a11yLabel !== nothing ? 'note' : nothing}
      aria-label=${a11yLabel}
      aria-description=${a11yDescription}
      >${renderedMarkdown}</span
    >`;
  }
}

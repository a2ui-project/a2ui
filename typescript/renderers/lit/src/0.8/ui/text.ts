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

import {html, css, nothing} from 'lit';
import {customElement, property} from 'lit/decorators.js';
import {markdown} from './directives/directives.js';
import {Root} from './root.js';
import {A2uiMessageProcessor} from '@a2ui/web_core/data/model-processor';
import {isObject} from '@a2ui/web_core/data/guards';
import * as Primitives from '@a2ui/web_core/types/primitives';
import * as Types from '@a2ui/web_core/types/types';
import * as Context from './context/context.js';
import {consume} from '@lit/context';
import {classMap} from 'lit/directives/class-map.js';
import {styleMap} from 'lit/directives/style-map.js';
import {structuralStyles} from './styles.js';
import {Styles} from '../index.js';

type UsageHint = NonNullable<Types.ResolvedText['usageHint']>;

interface HintedStyles {
  h1?: Record<string, string>;
  h2?: Record<string, string>;
  h3?: Record<string, string>;
  h4?: Record<string, string>;
  h5?: Record<string, string>;
  body?: Record<string, string>;
  caption?: Record<string, string>;
}

const HINT_KEYS: readonly UsageHint[] = ['h1', 'h2', 'h3', 'h4', 'h5', 'caption', 'body'];

@customElement('a2ui-text')
export class Text extends Root {
  @property()
  accessor text: Primitives.StringValue | null = null;

  @property({reflect: true, attribute: 'usage-hint'})
  accessor usageHint: Types.ResolvedText['usageHint'] | null = null;

  // Allow users to specify their own markdown renderer,
  // or the one provided by @a2ui/markdown-it.
  @consume({context: Context.markdown})
  accessor markdownRenderer: Types.MarkdownRenderer | undefined = undefined;

  static override styles = [
    structuralStyles,
    css`
      :host {
        display: block;
        flex: var(--weight);
      }

      h1,
      h2,
      h3,
      h4,
      h5 {
        line-height: inherit;
        font: inherit;
      }
    `,
  ];

  #renderText() {
    let textValue: string | null | undefined = null;

    if (this.text && typeof this.text === 'object') {
      if ('literalString' in this.text && this.text.literalString) {
        textValue = this.text.literalString;
      } else if ('literal' in this.text && this.text.literal !== undefined) {
        textValue = this.text.literal;
      } else if (this.text && 'path' in this.text && this.text.path) {
        if (!this.processor || !this.component) {
          return html`(no model)`;
        }

        const value = this.processor.getData(
          this.component,
          this.text.path,
          this.surfaceId ?? A2uiMessageProcessor.DEFAULT_SURFACE_ID,
        );

        if (value !== null && value !== undefined) {
          textValue = value.toString();
        }
      }
    }

    if (textValue === null || textValue === undefined) {
      return html`(empty)`;
    }

    let markdownText = textValue;
    switch (this.usageHint) {
      case 'h1':
        markdownText = `# ${markdownText}`;
        break;
      case 'h2':
        markdownText = `## ${markdownText}`;
        break;
      case 'h3':
        markdownText = `### ${markdownText}`;
        break;
      case 'h4':
        markdownText = `#### ${markdownText}`;
        break;
      case 'h5':
        markdownText = `##### ${markdownText}`;
        break;
      case 'caption':
        markdownText = `*${markdownText}*`;
        break;
      default:
        break; // Body.
    }

    return html`${markdown(markdownText, this.markdownRenderer, {
      tagClassMap: Styles.appendToAll(this.theme.markdown, ['ol', 'ul', 'li'], {}),
      mode: 'basicCatalog',
    })}`;
  }

  #areHintedStyles(styles: unknown): styles is HintedStyles {
    if (!isObject(styles)) return false;

    return (
      HINT_KEYS.some(key => isObject(styles[key])) &&
      HINT_KEYS.every(key => styles[key] == null || isObject(styles[key]))
    );
  }

  #getAdditionalStyles(): Record<string, string> {
    const styles = this.theme.additionalStyles?.Text;
    if (!styles) return {};

    if (this.#areHintedStyles(styles)) {
      const hint: UsageHint = this.usageHint ?? 'body';
      return styles[hint] ?? {};
    }

    if (
      isObject(styles) &&
      Object.values(styles).every(v => v == null || typeof v === 'string' || typeof v === 'number')
    ) {
      return styles as Record<string, string>;
    }

    return {};
  }

  override render() {
    const classes = Styles.merge(
      this.theme.components.Text.all,
      this.usageHint ? this.theme.components.Text[this.usageHint] : {},
    );

    return html`<section
      class=${classMap(classes)}
      style=${this.theme.additionalStyles?.Text ? styleMap(this.#getAdditionalStyles()) : nothing}
    >
      ${this.#renderText()}
    </section>`;
  }
}

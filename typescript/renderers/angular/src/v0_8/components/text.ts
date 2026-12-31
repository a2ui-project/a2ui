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

import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  ViewEncapsulation,
} from '@angular/core';
import {AsyncPipe} from '@angular/common';
import {DynamicComponent} from '../rendering/dynamic-component';
import {isObject} from '@a2ui/web_core/data/guards';
import * as Primitives from '@a2ui/web_core/types/primitives';
import * as Styles from '@a2ui/web_core/styles/index';
import type {ResolvedText, TextNode} from '../types';
import {MarkdownRenderer} from '../data/markdown';

type UsageHint = NonNullable<ResolvedText['usageHint']>;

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

@Component({
  selector: 'a2ui-text',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section
      [class]="classes()"
      [style]="additionalStyles()"
      [innerHTML]="resolvedText() | async"
    ></section>
  `,
  encapsulation: ViewEncapsulation.None,
  imports: [AsyncPipe],
  styles: `
    a2ui-text {
      display: block;
      flex: var(--weight);
    }

    a2ui-text h1,
    a2ui-text h2,
    a2ui-text h3,
    a2ui-text h4,
    a2ui-text h5 {
      line-height: inherit;
      font: inherit;
    }
  `,
})
export class Text extends DynamicComponent<TextNode> {
  private markdownRenderer = inject(MarkdownRenderer);
  readonly text = input.required<Primitives.StringValue | null>();
  readonly usageHint = input<ResolvedText['usageHint'] | null>(null);

  protected resolvedText = computed(() => {
    const usageHint = this.usageHint();
    let value = super.resolvePrimitive(this.text());

    if (value === null || value === undefined) {
      return Promise.resolve('');
    }

    switch (usageHint) {
      case 'h1':
        value = `# ${value}`;
        break;
      case 'h2':
        value = `## ${value}`;
        break;
      case 'h3':
        value = `### ${value}`;
        break;
      case 'h4':
        value = `#### ${value}`;
        break;
      case 'h5':
        value = `##### ${value}`;
        break;
      case 'caption':
        value = `*${value}*`;
        break;
      default:
        value = String(value);
        break;
    }

    return this.markdownRenderer.render(value, {
      tagClassMap: Styles.appendToAll(this.theme.markdown, ['ol', 'ul', 'li'], {}),
      mode: 'basicCatalog',
    });
  });

  protected classes = computed(() => {
    const usageHint = this.usageHint();

    return Styles.merge(
      this.theme.components.Text.all,
      usageHint ? this.theme.components.Text[usageHint] : {},
    );
  });

  protected additionalStyles = computed(() => {
    const usageHint = this.usageHint();
    const styles = this.theme.additionalStyles?.Text;

    if (!styles) {
      return null;
    }

    if (this.areHintedStyles(styles)) {
      const hint: UsageHint = usageHint ?? 'body';
      return styles[hint] ?? {};
    }

    if (
      isObject(styles) &&
      Object.values(styles).every(v => v == null || typeof v === 'string' || typeof v === 'number')
    ) {
      return styles as Record<string, string>;
    }

    return {};
  });

  private areHintedStyles(styles: unknown): styles is HintedStyles {
    if (!isObject(styles)) {
      return false;
    }

    return (
      HINT_KEYS.some(key => isObject(styles[key])) &&
      HINT_KEYS.every(key => styles[key] == null || isObject(styles[key]))
    );
  }
}

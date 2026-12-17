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

import {peekValue} from '@a2ui/web_core/reactivity';
import {isWritable, ResolvedBinding} from '@a2ui/web_core/resolution';

import {A2uiFoundationElement, disambiguateKey} from '../../base/foundation-element.js';
import {renderIconElement} from '../../icons/icons.js';
import {ChipsComponentApi} from '../../v1/generated_apis.js';
import {defineFoundationComponent} from '../../v1/schema.js';

interface ResolvedChipOption {
  label?: unknown;
  value?: unknown;
  icon?: unknown;
  trailingIcon?: unknown;
  selected?: unknown;
  disabled?: unknown;
  action?: unknown;
}

/** Native `<a2ui-foundation-chips>` custom element rendering the Foundation `Chips` group across filter, assist, suggestion, and input variants. */
export class A2uiFoundationChipsElement extends A2uiFoundationElement {
  static readonly tagName = 'a2ui-foundation-chips';
  protected readonly api = ChipsComponentApi;

  private containerEl?: HTMLDivElement;
  private readonly chipByKey = new Map<string, HTMLButtonElement>();
  private readonly chipState = new Map<
    string,
    {idx: number; optValue: string; isSelected: boolean; disabled: boolean; action: unknown}
  >();

  private updateOptionSelected(index: number, nextSelected: boolean): void {
    if (!this.node) {
      return;
    }
    const rawOptions = peekValue(this.node.props)['options'];
    if (!Array.isArray(rawOptions) || !rawOptions[index] || typeof rawOptions[index] !== 'object') {
      return;
    }
    const rawSelected = (rawOptions[index] as Record<string, unknown>)['selected'];
    if (rawSelected instanceof ResolvedBinding && isWritable(rawSelected)) {
      rawSelected.set(nextSelected);
    }
  }

  protected override renderProps(props: Record<string, unknown>): void {
    const variant = typeof props['variant'] === 'string' ? props['variant'] : 'filter-single';
    const currentValue = typeof props['value'] === 'string' ? props['value'] : undefined;
    const options = Array.isArray(props['options'])
      ? (props['options'] as ResolvedChipOption[])
      : [];

    if (!this.containerEl) {
      this.containerEl = this.ownerDocument.createElement('div');
      this.containerEl.className = 'a2ui-f-chips';
      this.containerEl.setAttribute('role', 'group');
      this.replaceChildren(this.containerEl);
      this.setAccessibilityTarget(this.containerEl);
    }

    const container = this.containerEl;
    this.applyColorVars(
      container,
      '--a2ui-selection-color',
      props['selectionColor'],
      '--a2ui-selection-fg',
    );
    this.applyShapeVar(container, '--a2ui-chip-radius', props['containerShape']);

    const isFilterVariant = variant === 'filter-single' || variant === 'filter-multiple';
    const hasValueProp = this.hasProp('value');
    const keyCounts = new Map<string, number>();
    const activeKeys = new Set<string>();
    const desiredChips: HTMLButtonElement[] = [];

    options.forEach((opt, idx) => {
      const label = typeof opt.label === 'string' ? opt.label : '';
      const optValue = typeof opt.value === 'string' ? opt.value : label;
      const key = disambiguateKey(optValue, keyCounts);
      activeKeys.add(key);

      const disabled = opt.disabled === true;
      const isSelected = isFilterVariant
        ? variant === 'filter-single' && hasValueProp
          ? currentValue === optValue
          : opt.selected === true
        : false;

      this.chipState.set(key, {idx, optValue, isSelected, disabled, action: opt.action});

      let chip = this.chipByKey.get(key);
      if (!chip) {
        chip = this.ownerDocument.createElement('button');
        chip.type = 'button';
        chip.className = 'a2ui-f-chip';
        chip.addEventListener('click', () => {
          const state = this.chipState.get(key);
          if (!state || state.disabled) return;
          const curVariant =
            typeof this.currentProps['variant'] === 'string'
              ? this.currentProps['variant']
              : 'filter-single';
          if (curVariant === 'filter-single') {
            if (this.hasProp('value')) {
              this.setProp('value', state.isSelected ? '' : state.optValue);
            } else {
              const curOpts = Array.isArray(this.currentProps['options'])
                ? (this.currentProps['options'] as ResolvedChipOption[])
                : [];
              curOpts.forEach((_, optIdx) => {
                this.updateOptionSelected(optIdx, optIdx === state.idx ? !state.isSelected : false);
              });
            }
          } else if (curVariant === 'filter-multiple') {
            this.updateOptionSelected(state.idx, !state.isSelected);
          } else if (curVariant === 'assist' || curVariant === 'suggestion') {
            this.setProp('value', state.optValue);
          }
          this.dispatchAction(state.action);
        });
        this.chipByKey.set(key, chip);
      }

      chip.disabled = disabled;
      chip.setAttribute('data-variant', variant);
      if (isFilterVariant) {
        chip.setAttribute('aria-pressed', String(isSelected));
      } else {
        chip.removeAttribute('aria-pressed');
      }

      const parts: Node[] = [];
      if (typeof opt.icon === 'string' && opt.icon) {
        parts.push(renderIconElement(this.ownerDocument, opt.icon, 14));
      } else if (isSelected && isFilterVariant) {
        parts.push(renderIconElement(this.ownerDocument, 'sys-icon-check', 14));
      }

      const span = this.ownerDocument.createElement('span');
      span.textContent = label;
      parts.push(span);

      const trailingIcon =
        typeof opt.trailingIcon === 'string' && opt.trailingIcon
          ? opt.trailingIcon
          : variant === 'input'
            ? 'sys-icon-close'
            : undefined;
      if (trailingIcon) {
        parts.push(renderIconElement(this.ownerDocument, trailingIcon, 14));
      }
      chip.replaceChildren(...parts);
      desiredChips.push(chip);
    });

    for (const [key, chip] of this.chipByKey) {
      if (!activeKeys.has(key)) {
        chip.remove();
        this.chipByKey.delete(key);
        this.chipState.delete(key);
      }
    }

    for (let i = 0; i < desiredChips.length; i++) {
      const chip = desiredChips[i];
      if (container.children[i] !== chip) {
        container.insertBefore(chip, container.children[i] ?? null);
      }
    }
  }
}

/** Catalog implementation entry binding {@link ChipsComponentApi} to {@link A2uiFoundationChipsElement}. */
export const A2uiFoundationChips = defineFoundationComponent({
  api: ChipsComponentApi,
  tagName: A2uiFoundationChipsElement.tagName,
  element: A2uiFoundationChipsElement,
});

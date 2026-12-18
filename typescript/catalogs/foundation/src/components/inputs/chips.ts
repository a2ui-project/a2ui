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

import {reconcileKeyedChildren} from '../../base/dom.js';
import {A2uiFoundationElement, disambiguateKey} from '../../base/foundation-element.js';
import {renderIconElement} from '../../icons/icons.js';
import {ChipsComponentApi} from '../../v1/generated_apis.js';
import {defineFoundationComponent} from '../../v1/schema.js';

interface ChipItemState {
  idx: number;
  optValue: string;
  isSelected: boolean;
  disabled: boolean;
  action: unknown;
}

interface ChipEntry {
  btn: HTMLButtonElement;
  state: ChipItemState;
}

interface ChipRenderSpec {
  label: string;
  variant: string;
  isFilterVariant: boolean;
  isSelected: boolean;
  disabled: boolean;
  icon: unknown;
  trailingIcon: unknown;
}

interface ChipSelectionContext {
  variant: string;
  isFilterVariant: boolean;
  hasValueProp: boolean;
  currentValue: string | undefined;
}

/**
 * Resolves whether a chip option is selected for the active chips variant and bindings.
 *
 * @return True when the chip should render in its selected state.
 */
function isChipSelected(
  opt: Record<string, unknown>,
  optValue: string,
  ctx: ChipSelectionContext,
): boolean {
  if (!ctx.isFilterVariant) {
    return false;
  }
  if (ctx.variant === 'filter-single' && ctx.hasValueProp) {
    return ctx.currentValue === optValue;
  }
  return opt['selected'] === true;
}

/** Native `<a2ui-foundation-chips>` custom element rendering the Foundation `Chips` group across filter, assist, suggestion, and input variants. */
export class A2uiFoundationChipsElement extends A2uiFoundationElement {
  static readonly tagName = 'a2ui-foundation-chips';

  private containerEl?: HTMLDivElement;
  private readonly chipByKey = new Map<string, ChipEntry>();

  protected override renderProps(props: Record<string, unknown>): void {
    const variant = typeof props['variant'] === 'string' ? props['variant'] : 'filter-single';
    const currentValue = typeof props['value'] === 'string' ? props['value'] : undefined;
    const options = Array.isArray(props['options']) ? props['options'] : [];

    const container = this.ensureContainer();
    this.applyColorVars(
      container,
      '--a2ui-selection-color',
      props['selectionColor'],
      '--a2ui-selection-fg',
    );
    this.applyShapeVar(container, '--a2ui-chip-radius', props['containerShape']);
    this.syncChipOptions(container, options, variant, currentValue);
  }

  /**
   * Lazily initializes the persistent `role="group"` Light DOM container for chips.
   *
   * @return The chip group container element.
   */
  private ensureContainer(): HTMLDivElement {
    if (!this.containerEl) {
      this.containerEl = this.ownerDocument.createElement('div');
      this.containerEl.className = 'a2ui-f-chips';
      this.containerEl.setAttribute('role', 'group');
      this.replaceChildren(this.containerEl);
      this.setAccessibilityTarget(this.containerEl);
    }
    return this.containerEl;
  }

  /** Reconciles chip option buttons, state entries, and DOM order inside `container`. */
  private syncChipOptions(
    container: HTMLDivElement,
    options: readonly unknown[],
    variant: string,
    currentValue: string | undefined,
  ): void {
    const selectionCtx: ChipSelectionContext = {
      variant,
      isFilterVariant: variant === 'filter-single' || variant === 'filter-multiple',
      hasValueProp: this.hasProp('value'),
      currentValue,
    };
    const keyCounts = new Map<string, number>();
    const activeKeys = new Set<string>();
    const desiredChips: HTMLButtonElement[] = [];

    options.forEach((rawOpt, idx) => {
      if (!rawOpt || typeof rawOpt !== 'object' || Array.isArray(rawOpt)) {
        return;
      }
      const opt = rawOpt as Record<string, unknown>;
      const label = typeof opt['label'] === 'string' ? opt['label'] : '';
      const optValue = typeof opt['value'] === 'string' ? opt['value'] : label;
      const key = disambiguateKey(optValue, keyCounts);
      activeKeys.add(key);

      const disabled = opt['disabled'] === true;
      const isSelected = isChipSelected(opt, optValue, selectionCtx);

      const state: ChipItemState = {
        idx,
        optValue,
        isSelected,
        disabled,
        action: opt['action'],
      };
      const entry = this.getOrCreateChip(key, state);
      entry.state = state;
      this.updateChipContent(entry.btn, {
        label,
        variant,
        isFilterVariant: selectionCtx.isFilterVariant,
        isSelected,
        disabled,
        icon: opt['icon'],
        trailingIcon: opt['trailingIcon'],
      });
      desiredChips.push(entry.btn);
    });

    reconcileKeyedChildren(container, this.chipByKey, activeKeys, desiredChips, entry => entry.btn);
  }

  /**
   * Returns the cached chip entry for `key`, or creates and binds a new button element.
   *
   * @return The cached or newly created chip entry.
   */
  private getOrCreateChip(key: string, initialState: ChipItemState): ChipEntry {
    let entry = this.chipByKey.get(key);
    if (!entry) {
      const btn = this.ownerDocument.createElement('button');
      btn.type = 'button';
      btn.className = 'a2ui-f-chip';
      btn.addEventListener('click', () => this.handleChipClick(key));
      entry = {btn, state: initialState};
      this.chipByKey.set(key, entry);
    }
    return entry;
  }

  /** Updates button attributes, leading/trailing icons, and label content for a chip. */
  private updateChipContent(chip: HTMLButtonElement, spec: ChipRenderSpec): void {
    chip.disabled = spec.disabled;
    chip.setAttribute('data-variant', spec.variant);
    if (spec.isFilterVariant) {
      chip.setAttribute('aria-pressed', String(spec.isSelected));
    } else {
      chip.removeAttribute('aria-pressed');
    }

    const parts: Node[] = [];
    if (typeof spec.icon === 'string' && spec.icon) {
      parts.push(renderIconElement(this.ownerDocument, spec.icon, 14));
    } else if (spec.isSelected && spec.isFilterVariant) {
      parts.push(renderIconElement(this.ownerDocument, 'sys-icon-check', 14));
    }

    const span = this.ownerDocument.createElement('span');
    span.textContent = spec.label;
    parts.push(span);

    let trailingIcon: string | undefined;
    if (typeof spec.trailingIcon === 'string' && spec.trailingIcon) {
      trailingIcon = spec.trailingIcon;
    } else if (spec.variant === 'input') {
      trailingIcon = 'sys-icon-close';
    }
    if (trailingIcon) {
      parts.push(renderIconElement(this.ownerDocument, trailingIcon, 14));
    }
    chip.replaceChildren(...parts);
  }

  /** Handles click selection updates across filter, assist, suggestion, and input variants. */
  private handleChipClick(key: string): void {
    const state = this.chipByKey.get(key)?.state;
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
          ? (this.currentProps['options'] as unknown[])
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
  }

  /** Writes a two-way bound `options[index].selected` property back to the data model when writable. */
  private updateOptionSelected(index: number, nextSelected: boolean): void {
    if (!this.node) {
      return;
    }
    const rawOptions = peekValue(this.node.props)['options'];
    if (!Array.isArray(rawOptions)) {
      return;
    }
    const rawOption = rawOptions[index];
    if (!rawOption || typeof rawOption !== 'object' || Array.isArray(rawOption)) {
      return;
    }
    const rawSelected = (rawOption as Record<string, unknown>)['selected'];
    if (rawSelected instanceof ResolvedBinding && isWritable(rawSelected)) {
      rawSelected.set(nextSelected);
    }
  }
}

/** Catalog implementation entry binding {@link ChipsComponentApi} to {@link A2uiFoundationChipsElement}. */
export const A2uiFoundationChips = defineFoundationComponent({
  api: ChipsComponentApi,
  tagName: A2uiFoundationChipsElement.tagName,
  element: A2uiFoundationChipsElement,
});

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

import type {CheckableResolvedProps} from '@a2ui/web_core/universal/host';

import {A2uiFoundationElement, disambiguateKey} from '../../base/foundation-element.js';
import {renderIconElement} from '../../icons/icons.js';
import {OptionSelectorComponentApi} from '../../v1/generated_apis.js';
import {defineFoundationComponent} from '../../v1/schema.js';

interface NormalizedOption {
  label: string;
  value: string;
}

function normalizeOptions(raw: unknown): NormalizedOption[] {
  if (!Array.isArray(raw)) return [];
  const out: NormalizedOption[] = [];
  for (const item of raw) {
    if (typeof item === 'string') {
      out.push({label: item, value: item});
    } else if (item && typeof item === 'object') {
      const rec = item as {label?: unknown; value?: unknown};
      const val = typeof rec.value === 'string' ? rec.value : String(rec.label ?? '');
      const label = typeof rec.label === 'string' ? rec.label : val;
      out.push({label, value: val});
    }
  }
  return out;
}

/** Native `<a2ui-foundation-option-selector>` custom element rendering the Foundation `OptionSelector` as a single-select dropdown or multi-select listbox. */
export class A2uiFoundationOptionSelectorElement extends A2uiFoundationElement {
  static readonly tagName = 'a2ui-foundation-option-selector';
  protected readonly api = OptionSelectorComponentApi;

  private menuOpen = false;
  private placeholderValue = '';
  private fieldEl?: HTMLDivElement;
  private labelEl?: HTMLLabelElement;
  private selectWrap?: HTMLDivElement;
  private selectEl?: HTMLSelectElement;
  private multiWrap?: HTMLDivElement;
  private triggerEl?: HTMLButtonElement;
  private triggerTextEl?: HTMLSpanElement;
  private listboxEl?: HTMLDivElement;
  private errorEl?: HTMLDivElement;
  private readonly optBtnByValue = new Map<
    string,
    {btn: HTMLButtonElement; check: HTMLSpanElement; label: HTMLSpanElement}
  >();

  private readonly handleDocumentClick = (e: Event): void => {
    if (!this.menuOpen) return;
    if (!e.composedPath().includes(this)) {
      this.closeMenu(false);
    }
  };

  private readonly handleDocumentKeydown = (e: Event): void => {
    if (!this.menuOpen) return;
    const ke = e as KeyboardEvent;
    if (ke.key === 'Escape') {
      ke.preventDefault();
      this.closeMenu(true);
    } else if (ke.key === 'Tab') {
      this.closeMenu(true);
    }
  };

  private setMenuOpen(open: boolean): void {
    if (this.menuOpen === open) return;
    this.menuOpen = open;
    if (open) {
      this.ownerDocument.addEventListener('click', this.handleDocumentClick, true);
      this.ownerDocument.addEventListener('keydown', this.handleDocumentKeydown);
    } else {
      this.ownerDocument.removeEventListener('click', this.handleDocumentClick, true);
      this.ownerDocument.removeEventListener('keydown', this.handleDocumentKeydown);
    }
  }

  private closeMenu(restoreFocus: boolean): void {
    this.setMenuOpen(false);
    if (this.triggerEl) {
      this.triggerEl.setAttribute('aria-expanded', 'false');
    }
    if (restoreFocus) {
      this.triggerEl?.focus();
    }
    if (this.listboxEl) {
      this.listboxEl.hidden = true;
    }
  }

  protected override onVisibilityChange(visible: boolean): void {
    if (!visible && this.menuOpen) {
      this.closeMenu(false);
    }
  }

  override disconnectedCallback(): void {
    this.setMenuOpen(false);
    super.disconnectedCallback();
  }

  private ensureDom(): void {
    if (this.fieldEl) return;

    this.fieldEl = this.ownerDocument.createElement('div');
    this.fieldEl.className = 'a2ui-f-field';

    this.labelEl = this.ownerDocument.createElement('label');
    this.labelEl.id = `${this.domId}-label`;
    this.labelEl.className = 'a2ui-f-label';
    this.labelEl.htmlFor = `${this.domId}-select`;

    // Single-select branch
    this.selectWrap = this.ownerDocument.createElement('div');
    this.selectWrap.className = 'a2ui-f-input-wrap a2ui-f-select-wrap';

    this.selectEl = this.ownerDocument.createElement('select');
    this.selectEl.id = `${this.domId}-select`;
    this.selectEl.className = 'a2ui-f-control a2ui-f-select-control';
    this.selectEl.addEventListener('change', () => {
      const raw = this.selectEl!.value;
      const next = raw === this.placeholderValue ? [] : [raw];
      this.setProp('selectedValues', next);
      this.dispatchAction(this.currentProps['action']);
    });

    const singleChevron = renderIconElement(this.ownerDocument, 'sys-icon-chevron-down', 16);
    singleChevron.classList.add('a2ui-f-select-chevron');
    this.selectWrap.appendChild(this.selectEl);
    this.selectWrap.appendChild(singleChevron);

    // Multi-select branch
    this.multiWrap = this.ownerDocument.createElement('div');
    this.multiWrap.className = 'a2ui-f-select-multi';

    const listboxId = `${this.domId}-listbox`;
    this.triggerEl = this.ownerDocument.createElement('button');
    this.triggerEl.type = 'button';
    this.triggerEl.className = 'a2ui-f-btn a2ui-f-select-trigger';
    this.triggerEl.setAttribute('data-variant', 'outlined');
    this.triggerEl.setAttribute('aria-haspopup', 'listbox');
    this.triggerEl.setAttribute('aria-expanded', 'false');
    this.triggerEl.setAttribute('aria-controls', listboxId);

    this.triggerTextEl = this.ownerDocument.createElement('span');
    this.triggerEl.appendChild(this.triggerTextEl);
    const multiChevron = renderIconElement(this.ownerDocument, 'sys-icon-chevron-down', 16);
    multiChevron.classList.add('a2ui-f-select-chevron');
    this.triggerEl.appendChild(multiChevron);

    this.triggerEl.addEventListener('click', () => {
      if (this.currentProps['disabled'] === true) return;
      this.setMenuOpen(!this.menuOpen);
      this.renderProps(this.currentProps);
      if (this.menuOpen) {
        const firstOpt = this.listboxEl?.querySelector(
          'button.a2ui-f-select-option',
        ) as HTMLButtonElement | null;
        firstOpt?.focus();
      }
    });
    this.triggerEl.addEventListener('keydown', (e: Event) => {
      const ke = e as KeyboardEvent;
      if (
        (ke.key === 'ArrowDown' || ke.key === 'ArrowUp') &&
        !this.menuOpen &&
        this.currentProps['disabled'] !== true
      ) {
        ke.preventDefault();
        this.setMenuOpen(true);
        this.renderProps(this.currentProps);
        const items = Array.from(
          this.listboxEl!.querySelectorAll<HTMLButtonElement>(
            'button.a2ui-f-select-option:not(:disabled)',
          ),
        );
        const target = ke.key === 'ArrowUp' ? items[items.length - 1] : items[0];
        target?.focus();
      }
    });

    this.listboxEl = this.ownerDocument.createElement('div');
    this.listboxEl.id = listboxId;
    this.listboxEl.className = 'a2ui-f-select-menu';
    this.listboxEl.setAttribute('role', 'listbox');
    this.listboxEl.setAttribute('aria-multiselectable', 'true');
    this.listboxEl.hidden = true;
    this.listboxEl.addEventListener('keydown', (e: Event) => {
      const ke = e as KeyboardEvent;
      if (ke.key !== 'ArrowDown' && ke.key !== 'ArrowUp' && ke.key !== 'Home' && ke.key !== 'End') {
        return;
      }
      const items = Array.from(
        this.listboxEl!.querySelectorAll<HTMLButtonElement>(
          'button.a2ui-f-select-option:not(:disabled)',
        ),
      );
      if (items.length === 0) return;
      const root = this.getRootNode();
      const activeEl =
        'activeElement' in root
          ? (root as Document | ShadowRoot).activeElement
          : this.ownerDocument.activeElement;
      const curIdx = items.indexOf(activeEl as HTMLButtonElement);
      let nextIdx = 0;
      if (ke.key === 'ArrowDown') nextIdx = curIdx >= 0 ? (curIdx + 1) % items.length : 0;
      else if (ke.key === 'ArrowUp')
        nextIdx = curIdx >= 0 ? (curIdx - 1 + items.length) % items.length : items.length - 1;
      else if (ke.key === 'End') nextIdx = items.length - 1;
      ke.preventDefault();
      items[nextIdx].focus();
    });

    this.multiWrap.appendChild(this.triggerEl);
    this.multiWrap.appendChild(this.listboxEl);

    this.errorEl = this.ownerDocument.createElement('div');
    this.errorEl.className = 'a2ui-f-error a2ui-validation-errors';

    this.fieldEl.appendChild(this.labelEl);
    this.fieldEl.appendChild(this.selectWrap);
    this.fieldEl.appendChild(this.multiWrap);
    this.fieldEl.appendChild(this.errorEl);
    this.replaceChildren(this.fieldEl);
  }

  protected override renderProps(props: Record<string, unknown>): void {
    this.ensureDom();

    const labelText = typeof props['label'] === 'string' ? props['label'] : '';
    const options = normalizeOptions(props['options']);
    const selectedValues = Array.isArray(props['selectedValues'])
      ? (props['selectedValues'] as unknown[]).map(String)
      : [];
    const selectedSet = new Set(selectedValues);
    const multiSelect = props['multiSelect'] === true;
    const placeholder =
      typeof props['placeholder'] === 'string' ? props['placeholder'] : 'Select...';
    const disabled = props['disabled'] === true;

    this.applyColorVars(
      this.fieldEl!,
      '--a2ui-selection-color',
      props['selectionColor'],
      '--a2ui-selection-fg',
    );
    this.applyColorVars(this.fieldEl!, '--a2ui-focus-color', props['selectionColor']);

    const hasLabel = labelText !== '';
    this.labelEl!.textContent = labelText;
    this.labelEl!.hidden = !hasLabel;
    this.applyAriaLabelledBy(this.listboxEl!, `${this.domId}-label`, hasLabel, props);

    if (!multiSelect) {
      this.setMenuOpen(false);
      this.selectWrap!.hidden = false;
      this.multiWrap!.hidden = true;
      this.selectEl!.id = `${this.domId}-select`;
      this.triggerEl!.removeAttribute('id');
      this.labelEl!.htmlFor = this.selectEl!.id;

      this.selectWrap!.setAttribute('data-disabled', String(disabled));
      this.selectEl!.disabled = disabled;

      const optionValues = new Set(options.map(o => o.value));
      let placeholderVal = '';
      if (optionValues.has('')) {
        placeholderVal = '__a2ui_placeholder__';
        while (optionValues.has(placeholderVal)) {
          placeholderVal += '_';
        }
      }
      this.placeholderValue = placeholderVal;

      const currentVal = selectedValues.length > 0 ? selectedValues[0] : placeholderVal;
      const desiredOptions: Array<{value: string; label: string; disabled: boolean}> = [];
      if (selectedValues.length === 0 || placeholder) {
        desiredOptions.push({value: placeholderVal, label: placeholder, disabled: false});
      }
      for (const opt of options) {
        desiredOptions.push({value: opt.value, label: opt.label, disabled: false});
      }

      // Patch <option> nodes in place so <select> preserves focus across updates.
      while (this.selectEl!.options.length > desiredOptions.length) {
        this.selectEl!.remove(this.selectEl!.options.length - 1);
      }
      for (let i = 0; i < desiredOptions.length; i++) {
        const specOpt = desiredOptions[i];
        let optionEl = this.selectEl!.options[i];
        if (!optionEl) {
          optionEl = this.ownerDocument.createElement('option');
          this.selectEl!.appendChild(optionEl);
        }
        optionEl.value = specOpt.value;
        optionEl.textContent = specOpt.label;
        optionEl.disabled = specOpt.disabled;
        optionEl.selected = currentVal === specOpt.value;
      }
      if (this.selectEl!.value !== currentVal) {
        this.selectEl!.value = currentVal;
      }

      this.setAccessibilityTarget(this.selectEl!);
      this.syncValidationErrors(this.errorEl!, props as CheckableResolvedProps);
      return;
    }

    // Multi-select popover listbox
    if (disabled && this.menuOpen) {
      this.setMenuOpen(false);
    }
    this.selectWrap!.hidden = true;
    this.multiWrap!.hidden = false;
    this.selectEl!.removeAttribute('id');
    this.triggerEl!.id = `${this.domId}-select`;
    this.labelEl!.htmlFor = this.triggerEl!.id;

    this.triggerEl!.disabled = disabled;
    this.triggerEl!.setAttribute('aria-expanded', String(this.menuOpen));
    const selectedLabels = options.filter(o => selectedSet.has(o.value)).map(o => o.label);
    this.triggerTextEl!.textContent =
      selectedLabels.length > 0 ? selectedLabels.join(', ') : placeholder;

    this.listboxEl!.hidden = !this.menuOpen;

    const keyCounts = new Map<string, number>();
    const activeKeys = new Set<string>();
    const desiredButtons: HTMLButtonElement[] = [];

    for (const opt of options) {
      const val = opt.value;
      const key = disambiguateKey(val, keyCounts);
      activeKeys.add(key);
      const checked = selectedSet.has(val);

      let entry = this.optBtnByValue.get(key);
      if (!entry) {
        const btn = this.ownerDocument.createElement('button');
        btn.type = 'button';
        btn.className = 'a2ui-f-select-option';
        btn.setAttribute('role', 'option');

        const check = this.ownerDocument.createElement('span');
        check.className = 'a2ui-f-option-check';
        check.setAttribute('aria-hidden', 'true');

        const label = this.ownerDocument.createElement('span');
        btn.appendChild(check);
        btn.appendChild(label);
        btn.addEventListener('click', () => {
          if (this.currentProps['disabled'] === true) return;
          const curSelected = Array.isArray(this.currentProps['selectedValues'])
            ? (this.currentProps['selectedValues'] as unknown[]).map(String)
            : [];
          const nextSet = new Set(curSelected);
          if (nextSet.has(val)) nextSet.delete(val);
          else nextSet.add(val);
          this.setProp('selectedValues', Array.from(nextSet));
          this.dispatchAction(this.currentProps['action']);
        });
        entry = {btn, check, label};
        this.optBtnByValue.set(key, entry);
      }

      entry.btn.disabled = disabled;
      entry.btn.setAttribute('aria-selected', String(checked));
      entry.btn.setAttribute('data-selected', String(checked));
      entry.label.textContent = opt.label;
      if (checked) {
        if (!entry.check.firstElementChild) {
          entry.check.replaceChildren(renderIconElement(this.ownerDocument, 'sys-icon-check', 12));
        }
      } else {
        entry.check.replaceChildren();
      }
      desiredButtons.push(entry.btn);
    }

    for (const [key, entry] of this.optBtnByValue) {
      if (!activeKeys.has(key)) {
        entry.btn.remove();
        this.optBtnByValue.delete(key);
      }
    }

    for (let i = 0; i < desiredButtons.length; i++) {
      const btn = desiredButtons[i];
      if (this.listboxEl!.children[i] !== btn) {
        this.listboxEl!.insertBefore(btn, this.listboxEl!.children[i] ?? null);
      }
    }

    this.setAccessibilityTarget(this.triggerEl!);
    this.syncValidationErrors(this.errorEl!, props as CheckableResolvedProps);
  }
}

/** Catalog implementation entry binding {@link OptionSelectorComponentApi} to {@link A2uiFoundationOptionSelectorElement}. */
export const A2uiFoundationOptionSelector = defineFoundationComponent({
  api: OptionSelectorComponentApi,
  tagName: A2uiFoundationOptionSelectorElement.tagName,
  element: A2uiFoundationOptionSelectorElement,
});

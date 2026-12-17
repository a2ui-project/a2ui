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

interface RawOptionInput {
  label?: unknown;
  value?: unknown;
}

interface NormalizedOption {
  label: string;
  value: string;
}

interface MultiOptionEntry {
  btn: HTMLButtonElement;
  check: HTMLSpanElement;
  label: HTMLSpanElement;
}

interface SingleSelectDom {
  selectWrap: HTMLDivElement;
  selectEl: HTMLSelectElement;
}

interface MultiSelectDom {
  multiWrap: HTMLDivElement;
  triggerEl: HTMLButtonElement;
  triggerTextEl: HTMLSpanElement;
  listboxEl: HTMLDivElement;
}

interface OptionSelectorDom extends SingleSelectDom, MultiSelectDom {
  fieldEl: HTMLDivElement;
  labelEl: HTMLLabelElement;
  errorEl: HTMLDivElement;
}

interface OptionSelectorRenderState {
  options: readonly NormalizedOption[];
  selectedValues: readonly string[];
  placeholder: string;
  disabled: boolean;
}

/**
 * Normalizes raw string or object option entries into `{label, value}` pairs.
 *
 * @return The normalized list of selectable options.
 */
function normalizeOptions(raw: unknown): NormalizedOption[] {
  if (!Array.isArray(raw)) return [];
  const out: NormalizedOption[] = [];
  for (const item of raw) {
    if (typeof item === 'string') {
      out.push({label: item, value: item});
    } else if (item && typeof item === 'object' && !Array.isArray(item)) {
      const rec = item as RawOptionInput;
      const val = typeof rec.value === 'string' ? rec.value : String(rec.label ?? '');
      const label = typeof rec.label === 'string' ? rec.label : val;
      out.push({label, value: val});
    }
  }
  return out;
}

/**
 * Picks a sentinel value for the native `<select>` placeholder `<option>` that
 * does not collide with any real option value (including an explicit `""` value).
 *
 * @return A collision-free placeholder option value.
 */
function resolvePlaceholderValue(options: readonly NormalizedOption[]): string {
  const optionValues = new Set(options.map(o => o.value));
  if (!optionValues.has('')) return '';
  let placeholderVal = '__a2ui_placeholder__';
  while (optionValues.has(placeholderVal)) {
    placeholderVal += '_';
  }
  return placeholderVal;
}

/**
 * Computes the next focus index inside a listbox for ArrowDown, ArrowUp, Home, and End keys.
 *
 * @return The wrapped target option index.
 */
function resolveNextListboxIndex(key: string, curIdx: number, count: number): number {
  if (key === 'ArrowDown') {
    return curIdx >= 0 ? (curIdx + 1) % count : 0;
  }
  if (key === 'ArrowUp') {
    return curIdx >= 0 ? (curIdx - 1 + count) % count : count - 1;
  }
  if (key === 'End') {
    return count - 1;
  }
  return 0;
}

/** Native `<a2ui-foundation-option-selector>` custom element rendering the Foundation `OptionSelector` as a single-select dropdown or multi-select listbox. */
export class A2uiFoundationOptionSelectorElement extends A2uiFoundationElement {
  static readonly tagName = 'a2ui-foundation-option-selector';
  protected readonly api = OptionSelectorComponentApi;

  private menuOpen = false;
  private placeholderValue = '';
  private dom?: OptionSelectorDom;
  private readonly optBtnByValue = new Map<string, MultiOptionEntry>();

  private readonly handleDocumentClick = (e: Event): void => {
    if (!this.menuOpen) return;
    if (!e.composedPath().includes(this)) {
      this.closeMenu(false);
    }
  };

  private readonly handleDocumentKeydown = (e: KeyboardEvent): void => {
    if (!this.menuOpen) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      this.closeMenu(true);
    } else if (e.key === 'Tab') {
      this.closeMenu(true);
    }
  };

  protected override onVisibilityChange(visible: boolean): void {
    if (!visible && this.menuOpen) {
      this.closeMenu(false);
    }
  }

  override disconnectedCallback(): void {
    this.setMenuOpen(false);
    super.disconnectedCallback();
  }

  protected override renderProps(props: Record<string, unknown>): void {
    const dom = this.ensureDom();

    const labelText = typeof props['label'] === 'string' ? props['label'] : '';
    const multiSelect = props['multiSelect'] === true;
    const state: OptionSelectorRenderState = {
      options: normalizeOptions(props['options']),
      selectedValues: Array.isArray(props['selectedValues'])
        ? (props['selectedValues'] as unknown[]).map(String)
        : [],
      placeholder: typeof props['placeholder'] === 'string' ? props['placeholder'] : 'Select...',
      disabled: props['disabled'] === true,
    };

    this.applyColorVars(
      dom.fieldEl,
      '--a2ui-selection-color',
      props['selectionColor'],
      '--a2ui-selection-fg',
    );
    this.applyColorVars(dom.fieldEl, '--a2ui-focus-color', props['selectionColor']);

    const hasLabel = labelText !== '';
    dom.labelEl.textContent = labelText;
    dom.labelEl.hidden = !hasLabel;
    this.applyAriaLabelledBy(dom.listboxEl, `${this.domId}-label`, hasLabel, props);

    if (!multiSelect) {
      this.renderSingleSelect(dom, state);
    } else {
      this.renderMultiSelect(dom, state);
    }

    this.syncValidationErrors(dom.errorEl, props as CheckableResolvedProps);
  }

  /** Toggles open state and attaches or removes document-level dismissal listeners. */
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

  /** Closes the multi-select listbox and optionally restores focus to the trigger before hiding. */
  private closeMenu(restoreFocus: boolean): void {
    this.setMenuOpen(false);
    if (!this.dom) return;
    this.dom.triggerEl.setAttribute('aria-expanded', 'false');
    if (restoreFocus) {
      this.dom.triggerEl.focus();
    }
    this.dom.listboxEl.hidden = true;
  }

  /**
   * Returns the active element in the current shadow or document root.
   *
   * @return The currently focused element, or `null` if none is focused.
   */
  private getActiveElement(): Element | null {
    const root = this.getRootNode();
    return 'activeElement' in root
      ? (root as Document | ShadowRoot).activeElement
      : this.ownerDocument.activeElement;
  }

  /**
   * Queries all currently enabled option buttons in the multi-select listbox.
   *
   * @return Enabled option button elements in DOM order.
   */
  private getEnabledListboxOptions(): HTMLButtonElement[] {
    if (!this.dom) return [];
    return Array.from(
      this.dom.listboxEl.querySelectorAll<HTMLButtonElement>(
        'button.a2ui-f-select-option:not(:disabled)',
      ),
    );
  }

  /** Commits single-select native `<select>` changes to `selectedValues` and dispatches `action`. */
  private handleSelectChange(selectEl: HTMLSelectElement): void {
    const raw = selectEl.value;
    const next = raw === this.placeholderValue ? [] : [raw];
    this.setProp('selectedValues', next);
    this.dispatchAction(this.currentProps['action']);
  }

  /** Toggles the multi-select listbox menu when the trigger button is clicked. */
  private handleTriggerClick(): void {
    if (this.currentProps['disabled'] === true) return;
    this.setMenuOpen(!this.menuOpen);
    this.renderProps(this.currentProps);
    if (this.menuOpen) {
      const firstOpt = this.dom?.listboxEl.querySelector<HTMLButtonElement>(
        'button.a2ui-f-select-option',
      );
      firstOpt?.focus();
    }
  }

  /** Opens the closed multi-select listbox on ArrowDown or ArrowUp and focuses the edge option. */
  private handleTriggerKeydown(e: KeyboardEvent): void {
    if (
      (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') ||
      this.menuOpen ||
      this.currentProps['disabled'] === true
    ) {
      return;
    }
    e.preventDefault();
    this.setMenuOpen(true);
    this.renderProps(this.currentProps);
    const items = this.getEnabledListboxOptions();
    const target = e.key === 'ArrowUp' ? items[items.length - 1] : items[0];
    target?.focus();
  }

  /** Moves keyboard focus across enabled options inside the open multi-select listbox. */
  private handleListboxKeydown(e: KeyboardEvent): void {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'Home' && e.key !== 'End') {
      return;
    }
    const items = this.getEnabledListboxOptions();
    if (items.length === 0) return;
    const activeEl = this.getActiveElement();
    const curIdx = items.findIndex(item => item === activeEl);
    const nextIdx = resolveNextListboxIndex(e.key, curIdx, items.length);
    e.preventDefault();
    items[nextIdx].focus();
  }

  /**
   * Creates the native single-select `<select>` wrapper and chevron icon.
   *
   * @return The single-select wrapper and `<select>` element references.
   */
  private createSingleSelectDom(): SingleSelectDom {
    const selectWrap = this.ownerDocument.createElement('div');
    selectWrap.className = 'a2ui-f-input-wrap a2ui-f-select-wrap';

    const selectEl = this.ownerDocument.createElement('select');
    selectEl.id = `${this.domId}-select`;
    selectEl.className = 'a2ui-f-control a2ui-f-select-control';
    selectEl.addEventListener('change', () => this.handleSelectChange(selectEl));

    const singleChevron = renderIconElement(this.ownerDocument, 'sys-icon-chevron-down', 16);
    singleChevron.classList.add('a2ui-f-select-chevron');
    selectWrap.appendChild(selectEl);
    selectWrap.appendChild(singleChevron);
    return {selectWrap, selectEl};
  }

  /**
   * Creates the multi-select trigger button and custom `role="listbox"` popover menu.
   *
   * @return The multi-select container, trigger, trigger label, and listbox references.
   */
  private createMultiSelectDom(): MultiSelectDom {
    const multiWrap = this.ownerDocument.createElement('div');
    multiWrap.className = 'a2ui-f-select-multi';

    const listboxId = `${this.domId}-listbox`;
    const triggerEl = this.ownerDocument.createElement('button');
    triggerEl.type = 'button';
    triggerEl.className = 'a2ui-f-btn a2ui-f-select-trigger';
    triggerEl.setAttribute('data-variant', 'outlined');
    triggerEl.setAttribute('aria-haspopup', 'listbox');
    triggerEl.setAttribute('aria-expanded', 'false');
    triggerEl.setAttribute('aria-controls', listboxId);

    const triggerTextEl = this.ownerDocument.createElement('span');
    triggerEl.appendChild(triggerTextEl);
    const multiChevron = renderIconElement(this.ownerDocument, 'sys-icon-chevron-down', 16);
    multiChevron.classList.add('a2ui-f-select-chevron');
    triggerEl.appendChild(multiChevron);

    triggerEl.addEventListener('click', () => this.handleTriggerClick());
    triggerEl.addEventListener('keydown', e => this.handleTriggerKeydown(e));

    const listboxEl = this.ownerDocument.createElement('div');
    listboxEl.id = listboxId;
    listboxEl.className = 'a2ui-f-select-menu';
    listboxEl.setAttribute('role', 'listbox');
    listboxEl.setAttribute('aria-multiselectable', 'true');
    listboxEl.hidden = true;
    listboxEl.addEventListener('keydown', e => this.handleListboxKeydown(e));

    multiWrap.appendChild(triggerEl);
    multiWrap.appendChild(listboxEl);
    return {multiWrap, triggerEl, triggerTextEl, listboxEl};
  }

  /**
   * Lazily initializes the persistent Light DOM scaffold shared by single and multi-select modes.
   *
   * @return The initialized DOM element references.
   */
  private ensureDom(): OptionSelectorDom {
    if (this.dom) {
      return this.dom;
    }

    const fieldEl = this.ownerDocument.createElement('div');
    fieldEl.className = 'a2ui-f-field';

    const labelEl = this.ownerDocument.createElement('label');
    labelEl.id = `${this.domId}-label`;
    labelEl.className = 'a2ui-f-label';
    labelEl.htmlFor = `${this.domId}-select`;

    const singleDom = this.createSingleSelectDom();
    const multiDom = this.createMultiSelectDom();

    const errorEl = this.ownerDocument.createElement('div');
    errorEl.className = 'a2ui-f-error a2ui-validation-errors';

    fieldEl.appendChild(labelEl);
    fieldEl.appendChild(singleDom.selectWrap);
    fieldEl.appendChild(multiDom.multiWrap);
    fieldEl.appendChild(errorEl);
    this.replaceChildren(fieldEl);

    this.dom = {fieldEl, labelEl, ...singleDom, ...multiDom, errorEl};
    return this.dom;
  }

  /** Patches `<option>` nodes in place so `<select>` preserves focus across updates. */
  private patchSelectOptions(selectEl: HTMLSelectElement, state: OptionSelectorRenderState): void {
    const currentVal =
      state.selectedValues.length > 0 ? state.selectedValues[0] : this.placeholderValue;
    const desiredOptions: NormalizedOption[] = [];
    if (state.selectedValues.length === 0 || state.placeholder) {
      desiredOptions.push({value: this.placeholderValue, label: state.placeholder});
    }
    for (const opt of state.options) {
      desiredOptions.push({value: opt.value, label: opt.label});
    }

    while (selectEl.options.length > desiredOptions.length) {
      selectEl.remove(selectEl.options.length - 1);
    }
    for (let i = 0; i < desiredOptions.length; i++) {
      const specOpt = desiredOptions[i];
      let optionEl = selectEl.options[i];
      if (!optionEl) {
        optionEl = this.ownerDocument.createElement('option');
        selectEl.appendChild(optionEl);
      }
      optionEl.value = specOpt.value;
      optionEl.textContent = specOpt.label;
      optionEl.disabled = false;
      optionEl.selected = currentVal === specOpt.value;
    }
    if (selectEl.value !== currentVal) {
      selectEl.value = currentVal;
    }
  }

  /** Updates single-select native `<select>` visibility, label association, and option nodes. */
  private renderSingleSelect(dom: OptionSelectorDom, state: OptionSelectorRenderState): void {
    this.setMenuOpen(false);
    dom.selectWrap.hidden = false;
    dom.multiWrap.hidden = true;
    dom.selectEl.id = `${this.domId}-select`;
    dom.triggerEl.removeAttribute('id');
    dom.labelEl.htmlFor = dom.selectEl.id;

    dom.selectWrap.setAttribute('data-disabled', String(state.disabled));
    dom.selectEl.disabled = state.disabled;

    this.placeholderValue = resolvePlaceholderValue(state.options);
    this.patchSelectOptions(dom.selectEl, state);
    this.setAccessibilityTarget(dom.selectEl);
  }

  /** Toggles `val` in `selectedValues` for multi-select mode and dispatches `action`. */
  private toggleMultiOption(val: string): void {
    if (this.currentProps['disabled'] === true) return;
    const curSelected = Array.isArray(this.currentProps['selectedValues'])
      ? (this.currentProps['selectedValues'] as unknown[]).map(String)
      : [];
    const nextSet = new Set(curSelected);
    if (nextSet.has(val)) nextSet.delete(val);
    else nextSet.add(val);
    this.setProp('selectedValues', Array.from(nextSet));
    this.dispatchAction(this.currentProps['action']);
  }

  /**
   * Creates a multi-select `role="option"` button with its check indicator and label slot.
   *
   * @return The created multi-select option DOM entry.
   */
  private createMultiOptionEntry(val: string): MultiOptionEntry {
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
    btn.addEventListener('click', () => this.toggleMultiOption(val));
    return {btn, check, label};
  }

  /** Updates selection attributes, text, disabled state, and check icon for a listbox option. */
  private updateMultiOptionEntry(
    entry: MultiOptionEntry,
    label: string,
    checked: boolean,
    disabled: boolean,
  ): void {
    entry.btn.disabled = disabled;
    entry.btn.setAttribute('aria-selected', String(checked));
    entry.btn.setAttribute('data-selected', String(checked));
    entry.label.textContent = label;
    if (checked) {
      if (!entry.check.firstElementChild) {
        entry.check.replaceChildren(renderIconElement(this.ownerDocument, 'sys-icon-check', 12));
      }
    } else {
      entry.check.replaceChildren();
    }
  }

  /** Removes dropped option buttons and reorders surviving buttons inside `listboxEl` in place. */
  private syncListboxDomOrder(
    listboxEl: HTMLDivElement,
    activeKeys: ReadonlySet<string>,
    desiredButtons: readonly HTMLButtonElement[],
  ): void {
    for (const [key, entry] of this.optBtnByValue) {
      if (!activeKeys.has(key)) {
        entry.btn.remove();
        this.optBtnByValue.delete(key);
      }
    }

    for (let i = 0; i < desiredButtons.length; i++) {
      const btn = desiredButtons[i];
      if (listboxEl.children[i] !== btn) {
        listboxEl.insertBefore(btn, listboxEl.children[i] ?? null);
      }
    }
  }

  /** Reconciles multi-select listbox option buttons in place to preserve focus and DOM identity. */
  private reconcileListboxOptions(
    listboxEl: HTMLDivElement,
    options: readonly NormalizedOption[],
    selectedSet: ReadonlySet<string>,
    disabled: boolean,
  ): void {
    const keyCounts = new Map<string, number>();
    const activeKeys = new Set<string>();
    const desiredButtons: HTMLButtonElement[] = [];

    for (const opt of options) {
      const val = opt.value;
      const key = disambiguateKey(val, keyCounts);
      activeKeys.add(key);

      let entry = this.optBtnByValue.get(key);
      if (!entry) {
        entry = this.createMultiOptionEntry(val);
        this.optBtnByValue.set(key, entry);
      }

      this.updateMultiOptionEntry(entry, opt.label, selectedSet.has(val), disabled);
      desiredButtons.push(entry.btn);
    }

    this.syncListboxDomOrder(listboxEl, activeKeys, desiredButtons);
  }

  /** Updates multi-select trigger summary, menu visibility, and reconciled listbox options. */
  private renderMultiSelect(dom: OptionSelectorDom, state: OptionSelectorRenderState): void {
    const selectedSet = new Set(state.selectedValues);
    if (state.disabled && this.menuOpen) {
      this.setMenuOpen(false);
    }
    dom.selectWrap.hidden = true;
    dom.multiWrap.hidden = false;
    dom.selectEl.removeAttribute('id');
    dom.triggerEl.id = `${this.domId}-select`;
    dom.labelEl.htmlFor = dom.triggerEl.id;

    dom.triggerEl.disabled = state.disabled;
    dom.triggerEl.setAttribute('aria-expanded', String(this.menuOpen));
    const selectedLabels = state.options.filter(o => selectedSet.has(o.value)).map(o => o.label);
    dom.triggerTextEl.textContent =
      selectedLabels.length > 0 ? selectedLabels.join(', ') : state.placeholder;

    dom.listboxEl.hidden = !this.menuOpen;
    this.reconcileListboxOptions(dom.listboxEl, state.options, selectedSet, state.disabled);
    this.setAccessibilityTarget(dom.triggerEl);
  }
}

/** Catalog implementation entry binding {@link OptionSelectorComponentApi} to {@link A2uiFoundationOptionSelectorElement}. */
export const A2uiFoundationOptionSelector = defineFoundationComponent({
  api: OptionSelectorComponentApi,
  tagName: A2uiFoundationOptionSelectorElement.tagName,
  element: A2uiFoundationOptionSelectorElement,
});

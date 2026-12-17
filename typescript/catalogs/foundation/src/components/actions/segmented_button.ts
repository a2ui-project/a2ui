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

import {A2uiFoundationElement, disambiguateKey} from '../../base/foundation-element.js';
import {humanizeIconName, renderIconElement} from '../../icons/icons.js';
import {SegmentedButtonComponentApi} from '../../v1/generated_apis.js';
import {defineFoundationComponent} from '../../v1/schema.js';

interface SegmentOption {
  value: string;
  labelText?: unknown;
  icon?: unknown;
  tooltip?: unknown;
}

interface SegmentButtonState {
  option: SegmentOption;
  value: string;
  isSelected: boolean;
  disabled: boolean;
}

/** Native Web Component rendering the Foundation `SegmentedButton` single- or multi-select option group. */
export class A2uiFoundationSegmentedButtonElement extends A2uiFoundationElement {
  static readonly tagName = 'a2ui-foundation-segmented-button';
  protected readonly api = SegmentedButtonComponentApi;
  private groupEl?: HTMLDivElement;
  private readonly btnByValue = new Map<string, HTMLButtonElement>();

  protected override renderProps(props: Record<string, unknown>): void {
    const options = Array.isArray(props['options']) ? (props['options'] as SegmentOption[]) : [];
    const selectedValues = Array.isArray(props['selectedValues'])
      ? (props['selectedValues'] as string[])
      : [];
    const selectedSet = new Set(selectedValues.map(String));
    const disabled = props['disabled'] === true;

    const group = this.ensureGroup();
    this.applyColorVars(
      group,
      '--a2ui-selection-color',
      props['selectionColor'],
      '--a2ui-selection-fg',
    );

    const activeKeys = new Set<string>();
    const keyCounts = new Map<string, number>();
    const desiredButtons: HTMLButtonElement[] = [];

    for (const opt of options) {
      if (!opt || typeof opt !== 'object') continue;
      const val = String(opt.value);
      const key = disambiguateKey(val, keyCounts);
      activeKeys.add(key);

      const btn = this.getOrCreateSegmentButton(key, val);
      this.syncSegmentButton(btn, {
        option: opt,
        value: val,
        isSelected: selectedSet.has(val),
        disabled,
      });
      desiredButtons.push(btn);
    }

    this.reconcileSegmentButtons(group, desiredButtons, activeKeys);
  }

  /**
   * Creates the `role="group"` container element once and mounts it on the host.
   *
   * @return The persistent segment group container.
   */
  private ensureGroup(): HTMLDivElement {
    if (!this.groupEl) {
      this.groupEl = this.ownerDocument.createElement('div');
      this.groupEl.className = 'a2ui-f-segmented';
      this.groupEl.setAttribute('role', 'group');
      this.replaceChildren(this.groupEl);
      this.setAccessibilityTarget(this.groupEl);
    }
    return this.groupEl;
  }

  /**
   * Returns a cached segment `<button>` for `key`, creating and wiring one if needed.
   *
   * @return The segment button element.
   */
  private getOrCreateSegmentButton(key: string, value: string): HTMLButtonElement {
    let btn = this.btnByValue.get(key);
    if (!btn) {
      btn = this.ownerDocument.createElement('button');
      btn.type = 'button';
      btn.className = 'a2ui-f-segment-btn';
      btn.setAttribute('data-value', value);
      btn.addEventListener('click', () => this.handleSegmentClick(value));
      this.btnByValue.set(key, btn);
    }
    return btn;
  }

  /**
   * Updates `selectedValues` for single- or multi-select mode and dispatches the action.
   */
  private handleSegmentClick(value: string): void {
    const p = this.currentProps;
    if (p['disabled'] === true) return;
    const curSelected = Array.isArray(p['selectedValues'])
      ? (p['selectedValues'] as string[]).map(String)
      : [];
    let next: string[];
    if (p['multiSelect'] === true) {
      const nextSet = new Set(curSelected);
      if (nextSet.has(value)) {
        nextSet.delete(value);
      } else {
        nextSet.add(value);
      }
      next = Array.from(nextSet);
    } else {
      next = [value];
    }
    this.setProp('selectedValues', next);
    this.dispatchAction(p['action']);
  }

  /**
   * Syncs disabled state, selection ARIA attributes, tooltip, and inner content on `btn`.
   */
  private syncSegmentButton(btn: HTMLButtonElement, state: SegmentButtonState): void {
    const {option, isSelected, disabled} = state;
    btn.disabled = disabled;
    btn.setAttribute('aria-pressed', String(isSelected));
    const tooltip =
      typeof option.tooltip === 'string' && option.tooltip ? option.tooltip : undefined;
    if (tooltip) {
      btn.title = tooltip;
    } else {
      btn.removeAttribute('title');
    }
    this.renderSegmentContent(btn, state, tooltip);
  }

  /**
   * Renders the icon/checkmark, label span, and fallback `aria-label` inside `btn`.
   */
  private renderSegmentContent(
    btn: HTMLButtonElement,
    state: SegmentButtonState,
    tooltip: string | undefined,
  ): void {
    const {option, value, isSelected} = state;
    const iconName = typeof option.icon === 'string' && option.icon ? option.icon : undefined;
    const labelText =
      typeof option.labelText === 'string' && option.labelText.length > 0
        ? option.labelText
        : undefined;

    const parts: Node[] = [];
    if (iconName) {
      parts.push(renderIconElement(this.ownerDocument, iconName, 16));
    } else if (isSelected) {
      parts.push(renderIconElement(this.ownerDocument, 'sys-icon-check', 14));
    }

    if (labelText) {
      const span = this.ownerDocument.createElement('span');
      span.textContent = labelText;
      parts.push(span);
      btn.removeAttribute('aria-label');
    } else if (!iconName) {
      const span = this.ownerDocument.createElement('span');
      span.textContent = value;
      parts.push(span);
      btn.removeAttribute('aria-label');
    } else {
      const fallbackLabel = tooltip ?? (humanizeIconName(iconName) || value);
      btn.setAttribute('aria-label', fallbackLabel);
    }
    btn.replaceChildren(...parts);
  }

  /**
   * Removes stale segment buttons and reorders `desiredButtons` in place within `group`.
   */
  private reconcileSegmentButtons(
    group: HTMLDivElement,
    desiredButtons: HTMLButtonElement[],
    activeKeys: Set<string>,
  ): void {
    for (const [key, btn] of this.btnByValue) {
      if (!activeKeys.has(key)) {
        btn.remove();
        this.btnByValue.delete(key);
      }
    }

    for (let i = 0; i < desiredButtons.length; i++) {
      const btn = desiredButtons[i];
      if (group.children[i] !== btn) {
        group.insertBefore(btn, group.children[i] ?? null);
      }
    }
  }
}

/** Catalog implementation entry binding {@link SegmentedButtonComponentApi} to {@link A2uiFoundationSegmentedButtonElement}. */
export const A2uiFoundationSegmentedButton = defineFoundationComponent({
  api: SegmentedButtonComponentApi,
  tagName: A2uiFoundationSegmentedButtonElement.tagName,
  element: A2uiFoundationSegmentedButtonElement,
});

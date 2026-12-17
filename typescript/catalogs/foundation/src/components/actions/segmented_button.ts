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

export {SegmentedButtonComponentApi};

interface SegmentOption {
  value: string;
  labelText?: unknown;
  icon?: unknown;
  tooltip?: unknown;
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

    if (!this.groupEl) {
      this.groupEl = this.ownerDocument.createElement('div');
      this.groupEl.className = 'a2ui-f-segmented';
      this.groupEl.setAttribute('role', 'group');
      this.replaceChildren(this.groupEl);
      this.setAccessibilityTarget(this.groupEl);
    }

    const group = this.groupEl;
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
      const isSelected = selectedSet.has(val);

      let btn = this.btnByValue.get(key);
      if (!btn) {
        btn = this.ownerDocument.createElement('button');
        btn.type = 'button';
        btn.className = 'a2ui-f-segment-btn';
        btn.setAttribute('data-value', val);
        btn.addEventListener('click', () => {
          const p = this.currentProps;
          if (p['disabled'] === true) return;
          const curSelected = Array.isArray(p['selectedValues'])
            ? (p['selectedValues'] as string[]).map(String)
            : [];
          let next: string[];
          if (p['multiSelect'] === true) {
            const nextSet = new Set(curSelected);
            if (nextSet.has(val)) {
              nextSet.delete(val);
            } else {
              nextSet.add(val);
            }
            next = Array.from(nextSet);
          } else {
            next = [val];
          }
          this.setProp('selectedValues', next);
          this.dispatchAction(p['action']);
        });
        this.btnByValue.set(key, btn);
      }

      btn.disabled = disabled;
      btn.setAttribute('aria-pressed', String(isSelected));
      const tooltip = typeof opt.tooltip === 'string' && opt.tooltip ? opt.tooltip : undefined;
      if (tooltip) {
        btn.title = tooltip;
      } else {
        btn.removeAttribute('title');
      }

      const iconName = typeof opt.icon === 'string' && opt.icon ? opt.icon : undefined;
      const labelText =
        typeof opt.labelText === 'string' && opt.labelText.length > 0 ? opt.labelText : undefined;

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
        span.textContent = val;
        parts.push(span);
        btn.removeAttribute('aria-label');
      } else {
        const fallbackLabel = tooltip ?? (humanizeIconName(iconName) || val);
        btn.setAttribute('aria-label', fallbackLabel);
      }
      btn.replaceChildren(...parts);

      desiredButtons.push(btn);
    }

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

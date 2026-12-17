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

import {A2uiFoundationElement, sanitizeImageUrl} from '../../base/foundation-element.js';
import {isValidIconName, renderIconElement} from '../../icons/icons.js';
import {ListComponentApi} from '../../v1/generated_apis.js';
import {defineFoundationComponent} from '../../v1/schema.js';

interface ResolvedListItem {
  headline?: unknown;
  supportingText?: unknown;
  trailingSupportingText?: unknown;
  badge?: unknown;
  leadingIcon?: unknown;
  trailingIcon?: unknown;
  leadingAvatar?: unknown;
  selected?: unknown;
  disabled?: unknown;
  action?: unknown;
}

/** Native Web Component rendering the Foundation `List` vertical item and selection list. */
export class A2uiFoundationListElement extends A2uiFoundationElement {
  static readonly tagName = 'a2ui-foundation-list';
  protected readonly api = ListComponentApi;

  private ulEl?: HTMLUListElement;
  private readonly liPool: HTMLLIElement[] = [];
  private readonly itemState = new Map<
    number,
    {
      disabled: boolean;
      selected: boolean;
      hasSelected: boolean;
      useOptionRole: boolean;
      action: unknown;
    }
  >();

  private itemHasSelectedProp(idx: number, item: ResolvedListItem): boolean {
    if (item.selected !== undefined) {
      return true;
    }
    const rawItems = this.node?.context?.componentModel.properties['items'];
    if (Array.isArray(rawItems)) {
      const rawItem = rawItems[idx];
      if (rawItem && typeof rawItem === 'object' && 'selected' in rawItem) {
        return (rawItem as Record<string, unknown>)['selected'] !== undefined;
      }
    }
    return false;
  }

  private toggleItemSelected(index: number, nextSelected: boolean): void {
    if (!this.node) {
      return;
    }
    const rawItems = peekValue(this.node.props)['items'];
    if (!Array.isArray(rawItems) || !rawItems[index] || typeof rawItems[index] !== 'object') {
      return;
    }
    const rawSelected = (rawItems[index] as Record<string, unknown>)['selected'];
    if (rawSelected instanceof ResolvedBinding && isWritable(rawSelected)) {
      rawSelected.set(nextSelected);
    }
  }

  private createListItem(idx: number): HTMLLIElement {
    const li = this.ownerDocument.createElement('li');
    li.className = 'a2ui-f-list-item';
    const activateOption = () => {
      const state = this.itemState.get(idx);
      if (!state || state.disabled || !state.useOptionRole) return;
      this.toggleItemSelected(idx, !state.selected);
      this.dispatchAction(state.action);
    };
    li.addEventListener('click', activateOption);
    li.addEventListener('keydown', (e: KeyboardEvent) => {
      if (e.key === 'Enter' || e.key === ' ') {
        const state = this.itemState.get(idx);
        if (!state || state.disabled || !state.useOptionRole) return;
        e.preventDefault();
        activateOption();
      }
    });
    return li;
  }

  private getOrCreateItemButton(li: HTMLLIElement, idx: number): HTMLButtonElement {
    const existing = li.firstElementChild;
    if (
      existing &&
      existing.tagName.toLowerCase() === 'button' &&
      existing.classList.contains('a2ui-f-list-item-btn')
    ) {
      return existing as HTMLButtonElement;
    }
    const btn = this.ownerDocument.createElement('button');
    btn.type = 'button';
    btn.className = 'a2ui-f-list-item-btn';
    btn.addEventListener('click', () => {
      const state = this.itemState.get(idx);
      if (!state || state.disabled) return;
      if (state.hasSelected) {
        this.toggleItemSelected(idx, !state.selected);
      }
      this.dispatchAction(state.action);
    });
    return btn;
  }

  protected override renderProps(props: Record<string, unknown>): void {
    const variant = props['variant'] === 'segmented' ? 'segmented' : 'standard';
    const size = typeof props['size'] === 'string' ? props['size'] : 'one-line';
    const divider = props['divider'] === true;
    const items = Array.isArray(props['items']) ? (props['items'] as ResolvedListItem[]) : [];
    const itemSelectable = items.map((item, idx) => this.itemHasSelectedProp(idx, item));
    const allSelectable = items.length > 0 && itemSelectable.every(Boolean);

    if (!this.ulEl) {
      this.ulEl = this.ownerDocument.createElement('ul');
      this.ulEl.className = 'a2ui-f-list';
      this.replaceChildren(this.ulEl);
      this.setAccessibilityTarget(this.ulEl);
    }

    const ul = this.ulEl;
    ul.setAttribute('data-variant', variant);
    ul.setAttribute('data-size', size);
    ul.setAttribute('data-divider', String(divider));
    if (allSelectable) {
      ul.setAttribute('role', 'listbox');
      ul.setAttribute('aria-multiselectable', 'true');
    } else {
      ul.removeAttribute('role');
      ul.removeAttribute('aria-multiselectable');
    }

    this.applyColorVars(ul, '--a2ui-list-bg', props['containerColor'], '--a2ui-list-fg');

    while (this.liPool.length > items.length) {
      const removed = this.liPool.pop()!;
      removed.remove();
      this.itemState.delete(this.liPool.length);
    }

    items.forEach((item, idx) => {
      let li = this.liPool[idx];
      if (!li) {
        li = this.createListItem(idx);
        this.liPool.push(li);
        ul.appendChild(li);
      }

      const disabled = item.disabled === true;
      const selected = item.selected === true;
      const hasSelected = itemSelectable[idx];
      const hasAction = typeof item.action === 'function';
      const useOptionRole = allSelectable && hasSelected;
      const useItemButton = hasAction || (hasSelected && !allSelectable);

      this.itemState.set(idx, {
        disabled,
        selected,
        hasSelected,
        useOptionRole,
        action: item.action,
      });

      li.setAttribute('data-selected', String(selected));
      li.setAttribute('data-clickable', String(!disabled && useOptionRole));

      if (useOptionRole) {
        li.setAttribute('role', 'option');
        li.setAttribute('aria-selected', String(selected));
        if (disabled) {
          li.setAttribute('aria-disabled', 'true');
          li.removeAttribute('tabindex');
        } else {
          li.removeAttribute('aria-disabled');
          li.tabIndex = 0;
        }
      } else {
        li.removeAttribute('role');
        li.removeAttribute('aria-selected');
        li.removeAttribute('aria-disabled');
        li.removeAttribute('tabindex');
      }

      const parts: Node[] = [];
      if (typeof item.leadingAvatar === 'string' && item.leadingAvatar) {
        if (isValidIconName(item.leadingAvatar)) {
          parts.push(renderIconElement(this.ownerDocument, item.leadingAvatar, 24));
        } else {
          const safeAvatar = sanitizeImageUrl(item.leadingAvatar);
          if (safeAvatar) {
            const img = this.ownerDocument.createElement('img');
            img.className = 'a2ui-f-list-avatar';
            img.src = safeAvatar;
            img.alt = '';
            parts.push(img);
          }
        }
      } else if (typeof item.leadingIcon === 'string' && item.leadingIcon) {
        parts.push(renderIconElement(this.ownerDocument, item.leadingIcon, 20));
      }

      const main = this.ownerDocument.createElement('div');
      main.className = 'a2ui-f-list-main';
      const headline = this.ownerDocument.createElement('div');
      headline.className = 'a2ui-f-list-headline';
      headline.textContent = typeof item.headline === 'string' ? item.headline : '';
      main.appendChild(headline);

      if (typeof item.supportingText === 'string' && item.supportingText) {
        const sub = this.ownerDocument.createElement('div');
        sub.className = 'a2ui-f-list-supporting';
        sub.textContent = item.supportingText;
        main.appendChild(sub);
      }
      parts.push(main);

      const hasTrailing =
        Boolean(item.trailingSupportingText) || Boolean(item.badge) || Boolean(item.trailingIcon);
      if (hasTrailing) {
        const trailing = this.ownerDocument.createElement('div');
        trailing.className = 'a2ui-f-list-trailing';
        if (typeof item.trailingSupportingText === 'string' && item.trailingSupportingText) {
          const meta = this.ownerDocument.createElement('span');
          meta.textContent = item.trailingSupportingText;
          trailing.appendChild(meta);
        }
        if (typeof item.badge === 'string' && item.badge) {
          const badge = this.ownerDocument.createElement('span');
          badge.className = 'a2ui-f-badge';
          badge.setAttribute('data-variant', 'large');
          badge.textContent = item.badge.slice(0, 4);
          trailing.appendChild(badge);
        }
        if (typeof item.trailingIcon === 'string' && item.trailingIcon) {
          trailing.appendChild(renderIconElement(this.ownerDocument, item.trailingIcon, 18));
        }
        parts.push(trailing);
      }

      if (useItemButton) {
        const btn = this.getOrCreateItemButton(li, idx);
        btn.disabled = disabled;
        if (hasSelected) {
          btn.setAttribute('aria-pressed', String(selected));
        } else {
          btn.removeAttribute('aria-pressed');
        }
        btn.replaceChildren(...parts);
        if (li.firstElementChild !== btn || li.childElementCount !== 1) {
          li.replaceChildren(btn);
        }
      } else {
        li.replaceChildren(...parts);
      }
    });
  }
}

/** Catalog implementation entry binding {@link ListComponentApi} to {@link A2uiFoundationListElement}. */
export const A2uiFoundationList = defineFoundationComponent({
  api: ListComponentApi,
  tagName: A2uiFoundationListElement.tagName,
  element: A2uiFoundationListElement,
});

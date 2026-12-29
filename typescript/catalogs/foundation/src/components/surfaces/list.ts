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

interface NormalizedListItem {
  rawIndex: number;
  item: Record<string, unknown>;
}

interface ListItemState {
  rawIndex: number;
  disabled: boolean;
  selected: boolean;
  hasSelected: boolean;
  useOptionRole: boolean;
  action: unknown;
}

interface ListItemRenderContext {
  idx: number;
  rawIndex: number;
  item: Record<string, unknown>;
  hasSelected: boolean;
  allSelectable: boolean;
}

/** Native Web Component rendering the Foundation `List` vertical item and selection list. */
export class A2uiFoundationListElement extends A2uiFoundationElement {
  static readonly tagName = 'a2ui-foundation-list';

  private ulEl?: HTMLUListElement;
  private readonly liPool: HTMLLIElement[] = [];
  private readonly itemState = new Map<number, ListItemState>();

  protected override renderProps(props: Record<string, unknown>): void {
    const rawItems = Array.isArray(props['items']) ? props['items'] : [];
    const items: NormalizedListItem[] = [];
    for (let i = 0; i < rawItems.length; i++) {
      const entry = rawItems[i];
      if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
        items.push({rawIndex: i, item: entry as Record<string, unknown>});
      }
    }
    const itemSelectable = items.map(({rawIndex, item}) =>
      this.itemHasSelectedProp(rawIndex, item),
    );
    const allSelectable = items.length > 0 && itemSelectable.every(Boolean);

    const ul = this.ensureList();
    this.syncListContainer(ul, props, allSelectable);
    this.syncListItems(ul, items, itemSelectable, allSelectable);
  }

  /**
   * Lazily initializes the persistent Light DOM `<ul>` container for list rows.
   *
   * @return The list container element.
   */
  private ensureList(): HTMLUListElement {
    if (!this.ulEl) {
      this.ulEl = this.ownerDocument.createElement('ul');
      this.ulEl.className = 'a2ui-f-list';
      this.replaceChildren(this.ulEl);
      this.setAccessibilityTarget(this.ulEl);
    }
    return this.ulEl;
  }

  /** Applies variant, size, divider, listbox ARIA, and color attributes to `ul`. */
  private syncListContainer(
    ul: HTMLUListElement,
    props: Record<string, unknown>,
    allSelectable: boolean,
  ): void {
    const variant = props['variant'] === 'segmented' ? 'segmented' : 'standard';
    const size = typeof props['size'] === 'string' ? props['size'] : 'one-line';
    const divider = props['divider'] === true;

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
  }

  /** Reconciles the pooled `<li>` elements, ARIA state, and content slots inside `ul`. */
  private syncListItems(
    ul: HTMLUListElement,
    items: readonly NormalizedListItem[],
    itemSelectable: readonly boolean[],
    allSelectable: boolean,
  ): void {
    while (this.liPool.length > items.length) {
      const removed = this.liPool.pop()!;
      removed.remove();
      this.itemState.delete(this.liPool.length);
    }

    items.forEach(({rawIndex, item}, idx) => {
      let li = this.liPool[idx];
      if (!li) {
        li = this.createListItem(idx);
        this.liPool.push(li);
        ul.appendChild(li);
      }
      this.renderListItem(li, {
        idx,
        rawIndex,
        item,
        hasSelected: itemSelectable[idx],
        allSelectable,
      });
    });
  }

  /** Updates selection state, ARIA attributes, and rendered content for a single list row. */
  private renderListItem(li: HTMLLIElement, ctx: ListItemRenderContext): void {
    const {idx, rawIndex, item, hasSelected, allSelectable} = ctx;
    const itemAction = item['action'];
    const state: ListItemState = {
      rawIndex,
      disabled: item['disabled'] === true,
      selected: item['selected'] === true,
      hasSelected,
      useOptionRole: allSelectable && hasSelected,
      action: itemAction,
    };
    const useItemButton = !allSelectable && (typeof itemAction === 'function' || hasSelected);

    this.itemState.set(idx, state);
    this.syncListItemAria(li, state);

    const parts = this.buildItemParts(item);
    if (useItemButton) {
      this.mountItemButton(li, idx, state, parts);
    } else {
      li.replaceChildren(...parts);
    }
  }

  /** Updates selection data attributes and `role="option"` ARIA state on a list row. */
  private syncListItemAria(li: HTMLLIElement, state: ListItemState): void {
    li.setAttribute('data-selected', String(state.selected));
    li.setAttribute('data-clickable', String(!state.disabled && state.useOptionRole));

    if (state.useOptionRole) {
      li.setAttribute('role', 'option');
      li.setAttribute('aria-selected', String(state.selected));
      if (state.disabled) {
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
  }

  /**
   * Builds the leading, main text, and trailing content nodes for a list item.
   *
   * @return Ordered child nodes for the row content.
   */
  private buildItemParts(item: Record<string, unknown>): Node[] {
    const parts: Node[] = [];
    const leading = this.buildItemLeading(item);
    if (leading) {
      parts.push(leading);
    }
    parts.push(this.buildItemMain(item));
    const trailing = this.buildItemTrailing(item);
    if (trailing) {
      parts.push(trailing);
    }
    return parts;
  }

  /**
   * Builds the optional leading avatar or leading icon node for a list item.
   *
   * @return The leading avatar or icon node, or `undefined` when none applies.
   */
  private buildItemLeading(item: Record<string, unknown>): Node | undefined {
    const leadingAvatar = item['leadingAvatar'];
    if (typeof leadingAvatar === 'string' && leadingAvatar) {
      if (isValidIconName(leadingAvatar)) {
        return renderIconElement(this.ownerDocument, leadingAvatar, 24);
      }
      const safeAvatar = sanitizeImageUrl(leadingAvatar);
      if (safeAvatar) {
        const img = this.ownerDocument.createElement('img');
        img.className = 'a2ui-f-list-avatar';
        img.src = safeAvatar;
        img.alt = '';
        return img;
      }
      return undefined;
    }
    const leadingIcon = item['leadingIcon'];
    if (typeof leadingIcon === 'string' && leadingIcon) {
      return renderIconElement(this.ownerDocument, leadingIcon, 20);
    }
    return undefined;
  }

  /**
   * Builds the main headline and optional supporting-text container for a list item.
   *
   * @return The main text container element.
   */
  private buildItemMain(item: Record<string, unknown>): HTMLDivElement {
    const main = this.ownerDocument.createElement('div');
    main.className = 'a2ui-f-list-main';
    const headline = this.ownerDocument.createElement('div');
    headline.className = 'a2ui-f-list-headline';
    const headlineVal = item['headline'];
    headline.textContent = typeof headlineVal === 'string' ? headlineVal : '';
    main.appendChild(headline);

    const supportingText = item['supportingText'];
    if (typeof supportingText === 'string' && supportingText) {
      const sub = this.ownerDocument.createElement('div');
      sub.className = 'a2ui-f-list-supporting';
      sub.textContent = supportingText;
      main.appendChild(sub);
    }
    return main;
  }

  /**
   * Builds the optional trailing metadata, badge, and icon container for a list item.
   *
   * @return The trailing slot element, or `undefined` when no trailing props are set.
   */
  private buildItemTrailing(item: Record<string, unknown>): HTMLDivElement | undefined {
    const trailingText = item['trailingSupportingText'];
    const badgeVal = item['badge'];
    const trailingIcon = item['trailingIcon'];
    if (!trailingText && !badgeVal && !trailingIcon) {
      return undefined;
    }
    const trailing = this.ownerDocument.createElement('div');
    trailing.className = 'a2ui-f-list-trailing';
    if (typeof trailingText === 'string' && trailingText) {
      const meta = this.ownerDocument.createElement('span');
      meta.textContent = trailingText;
      trailing.appendChild(meta);
    }
    if (typeof badgeVal === 'string' && badgeVal) {
      const badge = this.ownerDocument.createElement('span');
      badge.className = 'a2ui-f-badge';
      badge.setAttribute('data-variant', 'large');
      badge.textContent = badgeVal.slice(0, 4);
      trailing.appendChild(badge);
    }
    if (typeof trailingIcon === 'string' && trailingIcon) {
      trailing.appendChild(renderIconElement(this.ownerDocument, trailingIcon, 18));
    }
    return trailing;
  }

  /** Wraps row content in the item's persistent `<button>` and syncs disabled and pressed state. */
  private mountItemButton(
    li: HTMLLIElement,
    idx: number,
    state: ListItemState,
    parts: readonly Node[],
  ): void {
    const btn = this.getOrCreateItemButton(li, idx);
    btn.disabled = state.disabled;
    if (state.hasSelected) {
      btn.setAttribute('aria-pressed', String(state.selected));
    } else {
      btn.removeAttribute('aria-pressed');
    }
    btn.replaceChildren(...parts);
    if (li.firstElementChild !== btn || li.childElementCount !== 1) {
      li.replaceChildren(btn);
    }
  }

  /**
   * Creates a pooled `<li>` element wired for listbox option click and keyboard activation.
   *
   * @return The configured list item element.
   */
  private createListItem(idx: number): HTMLLIElement {
    const li = this.ownerDocument.createElement('li');
    li.className = 'a2ui-f-list-item';
    const activateOption = () => {
      const state = this.itemState.get(idx);
      if (!state || state.disabled || !state.useOptionRole) return;
      this.toggleItemSelected(state.rawIndex, !state.selected);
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

  /**
   * Returns the existing row `<button>` inside `li`, or creates and wires a new one.
   *
   * @return The row's interactive button element.
   */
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
        this.toggleItemSelected(state.rawIndex, !state.selected);
      }
      this.dispatchAction(state.action);
    });
    return btn;
  }

  /**
   * Reads the raw unresolved item object at `index` from `node.props` without tracking reactivity.
   *
   * @return The raw item record, or `undefined` when unavailable or not an object.
   */
  private getRawItem(index: number): Record<string, unknown> | undefined {
    const rawItems = this.node ? peekValue(this.node.props)['items'] : undefined;
    if (!Array.isArray(rawItems)) {
      return undefined;
    }
    const rawItem = rawItems[index];
    if (!rawItem || Array.isArray(rawItem) || typeof rawItem !== 'object') {
      return undefined;
    }
    return rawItem as Record<string, unknown>;
  }

  /**
   * Determines whether item at `rawIndex` declares a `selected` prop, including an unset binding.
   *
   * @return True when the item participates in selection state.
   */
  private itemHasSelectedProp(rawIndex: number, item: Record<string, unknown>): boolean {
    if (item['selected'] !== undefined) {
      return true;
    }
    const rawItem = this.getRawItem(rawIndex);
    if (!rawItem) {
      return false;
    }
    const rawSelected = rawItem['selected'];
    // `NodeResolver` synthesizes a read-only `ResolvedBinding(undefined)` for omitted dynamic
    // properties, whereas an explicit unset `@path` binding resolves to a `WritableBinding`.
    if (rawSelected instanceof ResolvedBinding) {
      return isWritable(rawSelected) || rawSelected.value !== undefined;
    }
    return rawSelected !== undefined;
  }

  /** Writes a two-way bound `items[index].selected` property back to the data model when writable. */
  private toggleItemSelected(index: number, nextSelected: boolean): void {
    const rawItem = this.getRawItem(index);
    if (!rawItem) {
      return;
    }
    const rawSelected = rawItem['selected'];
    if (rawSelected instanceof ResolvedBinding && isWritable(rawSelected)) {
      rawSelected.set(nextSelected);
    }
  }
}

/** Catalog implementation entry binding {@link ListComponentApi} to {@link A2uiFoundationListElement}. */
export const A2uiFoundationList = defineFoundationComponent({
  api: ListComponentApi,
  tagName: A2uiFoundationListElement.tagName,
  element: A2uiFoundationListElement,
});

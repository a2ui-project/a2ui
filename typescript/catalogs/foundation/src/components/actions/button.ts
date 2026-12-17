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

import {A2uiFoundationElement} from '../../base/foundation-element.js';
import {renderIconElement} from '../../icons/icons.js';
import {ButtonComponentApi} from '../../v1/generated_apis.js';
import {defineFoundationComponent} from '../../v1/schema.js';

/** Native Web Component rendering the Foundation `Button` action and toggle button. */
export class A2uiFoundationButtonElement extends A2uiFoundationElement {
  static readonly tagName = 'a2ui-foundation-button';
  protected readonly api = ButtonComponentApi;
  private btnEl?: HTMLButtonElement;

  protected override renderProps(props: Record<string, unknown>): void {
    const btn = this.ensureButton();
    this.syncButtonAttributes(btn, props);
    this.applyColorVars(btn, '--a2ui-btn-color', props['color'], '--a2ui-btn-fg');
    this.applyShapeVar(btn, '--a2ui-btn-radius', props['containerShape']);
    this.renderButtonContent(btn, props);
  }

  /**
   * Creates the inner `<button>` element once and mounts it on the host.
   *
   * @return The persistent button element.
   */
  private ensureButton(): HTMLButtonElement {
    if (!this.btnEl) {
      this.btnEl = this.ownerDocument.createElement('button');
      this.btnEl.type = 'button';
      this.btnEl.className = 'a2ui-f-btn';
      this.btnEl.addEventListener('click', () => this.handleClick());
      this.replaceChildren(this.btnEl);
      this.setAccessibilityTarget(this.btnEl);
    }
    return this.btnEl;
  }

  /**
   * Toggles bound `selected` state (when configured) and dispatches the button action.
   */
  private handleClick(): void {
    const p = this.currentProps;
    if (p['disabled'] === true) return;
    if (this.hasProp('selected')) {
      this.setProp('selected', !(p['selected'] === true));
    }
    this.dispatchAction(p['action']);
  }

  /**
   * Syncs variant, size, disabled, toggle selection, and tooltip attributes onto `btn`.
   */
  private syncButtonAttributes(btn: HTMLButtonElement, props: Record<string, unknown>): void {
    const variant = typeof props['variant'] === 'string' ? props['variant'] : 'filled';
    const size = typeof props['size'] === 'string' ? props['size'] : 'medium';
    const isToggle = this.hasProp('selected');
    const selected = props['selected'] === true;

    btn.disabled = props['disabled'] === true;
    btn.setAttribute('data-variant', variant);
    btn.setAttribute('data-f-size', size);

    if (isToggle) {
      btn.setAttribute('aria-pressed', String(selected));
      btn.setAttribute('data-selected', String(selected));
    } else {
      btn.removeAttribute('aria-pressed');
      btn.removeAttribute('data-selected');
    }

    if (typeof props['tooltip'] === 'string' && props['tooltip']) {
      btn.title = props['tooltip'];
    } else {
      btn.removeAttribute('title');
    }
  }

  /**
   * Renders the optional leading icon and label span inside `btn`.
   */
  private renderButtonContent(btn: HTMLButtonElement, props: Record<string, unknown>): void {
    const parts: Node[] = [];
    if (typeof props['leadingIcon'] === 'string' && props['leadingIcon']) {
      parts.push(renderIconElement(this.ownerDocument, props['leadingIcon'], 16));
    }
    if (typeof props['labelText'] === 'string' && props['labelText']) {
      const span = this.ownerDocument.createElement('span');
      span.textContent = props['labelText'];
      parts.push(span);
    }
    btn.replaceChildren(...parts);
  }
}

/** Catalog implementation entry binding {@link ButtonComponentApi} to {@link A2uiFoundationButtonElement}. */
export const A2uiFoundationButton = defineFoundationComponent({
  api: ButtonComponentApi,
  tagName: A2uiFoundationButtonElement.tagName,
  element: A2uiFoundationButtonElement,
});

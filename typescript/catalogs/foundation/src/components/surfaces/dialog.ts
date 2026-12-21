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
import {DialogComponentApi} from '../../v1/generated_apis.js';
import {defineFoundationComponent} from '../../v1/schema.js';

interface DialogHeaderDom {
  headerEl: HTMLElement;
  iconSlot: HTMLSpanElement;
  titleEl: HTMLHeadingElement;
  supportingEl: HTMLParagraphElement;
}

interface DialogDom extends DialogHeaderDom {
  triggerSlot: HTMLDivElement;
  dialogEl: HTMLDialogElement;
  bodySlot: HTMLElement;
  actionsSlot: HTMLElement;
}

/** Native Web Component rendering the Foundation `Dialog` modal dialog and optional trigger. */
export class A2uiFoundationDialogElement extends A2uiFoundationElement {
  static readonly tagName = 'a2ui-foundation-dialog';

  private dom?: DialogDom;
  private pointerDownTarget: EventTarget | null = null;

  private createTriggerSlot(): HTMLDivElement {
    const triggerSlot = this.ownerDocument.createElement('div');
    triggerSlot.className = 'a2ui-f-dialog-trigger';
    triggerSlot.addEventListener('click', (e: MouseEvent) => {
      if (e.target === triggerSlot) {
        return;
      }
      const target = e.target as Element | null;
      if (target?.closest(':disabled, [aria-disabled="true"]')) {
        return;
      }
      this.setProp('open', true);
    });
    return triggerSlot;
  }

  private createHeaderDom(): DialogHeaderDom {
    const headerEl = this.ownerDocument.createElement('header');
    headerEl.className = 'a2ui-f-dialog-header';

    const titleRow = this.ownerDocument.createElement('div');
    titleRow.className = 'a2ui-f-dialog-title-row';

    const iconSlot = this.ownerDocument.createElement('span');
    const titleEl = this.ownerDocument.createElement('h2');
    titleEl.className = 'a2ui-f-dialog-title';
    titleRow.appendChild(iconSlot);
    titleRow.appendChild(titleEl);

    const supportingEl = this.ownerDocument.createElement('p');
    supportingEl.className = 'a2ui-f-dialog-supporting';

    headerEl.appendChild(titleRow);
    headerEl.appendChild(supportingEl);
    return {headerEl, iconSlot, titleEl, supportingEl};
  }

  private attachDialogListeners(dialogEl: HTMLDialogElement): void {
    dialogEl.addEventListener('close', () => {
      if (
        !dialogEl.open &&
        this.currentProps['open'] === true &&
        this.currentProps['visible'] !== false
      ) {
        this.setProp('open', false);
      }
    });

    dialogEl.addEventListener('pointerdown', (e: Event) => {
      this.pointerDownTarget = e.target;
    });

    dialogEl.addEventListener('click', (e: MouseEvent) => {
      const downTarget = this.pointerDownTarget;
      this.pointerDownTarget = null;
      if (e.target === dialogEl && (downTarget === null || downTarget === dialogEl)) {
        const usedNativeClose = this.closeDialog(dialogEl);
        if (!usedNativeClose && this.currentProps['open'] === true) {
          this.setProp('open', false);
        }
      }
    });
  }

  private ensureDom(): DialogDom {
    if (this.dom) return this.dom;

    const triggerSlot = this.createTriggerSlot();
    const dialogEl = this.ownerDocument.createElement('dialog');
    dialogEl.className = 'a2ui-f-dialog';

    const inner = this.ownerDocument.createElement('div');
    inner.className = 'a2ui-f-dialog-inner';

    const header = this.createHeaderDom();
    const bodySlot = this.ownerDocument.createElement('section');
    bodySlot.className = 'a2ui-f-dialog-body';
    const actionsSlot = this.ownerDocument.createElement('footer');
    actionsSlot.className = 'a2ui-f-dialog-footer';

    inner.appendChild(header.headerEl);
    inner.appendChild(bodySlot);
    inner.appendChild(actionsSlot);
    dialogEl.appendChild(inner);
    this.attachDialogListeners(dialogEl);

    this.replaceChildren(triggerSlot, dialogEl);
    this.setAccessibilityTarget(dialogEl);

    this.dom = {triggerSlot, dialogEl, ...header, bodySlot, actionsSlot};
    return this.dom;
  }

  private openDialog(dialog: HTMLDialogElement): void {
    if (dialog.open) return;
    if (typeof dialog.showModal === 'function') {
      try {
        dialog.showModal();
        return;
      } catch {
        // Fallback for non-browser DOM shims.
      }
    }
    dialog.setAttribute('open', '');
  }

  private closeDialog(dialog: HTMLDialogElement): boolean {
    if (!dialog.open && !dialog.hasAttribute('open')) return true;
    if (typeof dialog.close === 'function') {
      try {
        dialog.close();
        return true;
      } catch {
        // Fallback for non-browser DOM shims.
      }
    }
    dialog.removeAttribute('open');
    return false;
  }

  protected override onVisibilityChange(visible: boolean): void {
    if (!visible && this.dom) {
      this.closeDialog(this.dom.dialogEl);
    }
  }

  protected override onTeardown(): void {
    if (this.dom) {
      this.closeDialog(this.dom.dialogEl);
    }
  }

  private syncHeader(dom: DialogDom, props: Record<string, unknown>): void {
    const iconName = typeof props['icon'] === 'string' ? props['icon'] : undefined;
    dom.iconSlot.hidden = !iconName;
    if (iconName) {
      dom.iconSlot.replaceChildren(renderIconElement(this.ownerDocument, iconName, 20));
    } else {
      dom.iconSlot.replaceChildren();
    }

    const title = typeof props['title'] === 'string' ? props['title'] : undefined;
    dom.titleEl.textContent = title ?? '';
    dom.titleEl.hidden = !title;
    const titleId = `${this.domId}-dialog-title`;
    if (title) {
      dom.titleEl.id = titleId;
    }
    this.applyAriaLabelledBy(dom.dialogEl, titleId, Boolean(title), props);

    const supporting =
      typeof props['supportingText'] === 'string' ? props['supportingText'] : undefined;
    dom.supportingEl.textContent = supporting ?? '';
    dom.supportingEl.hidden = !supporting;
    if (supporting) {
      const supportingId = `${this.domId}-dialog-supporting`;
      dom.supportingEl.id = supportingId;
      dom.dialogEl.setAttribute('aria-describedby', supportingId);
    } else {
      dom.dialogEl.removeAttribute('aria-describedby');
    }

    dom.headerEl.hidden = !title && !iconName && !supporting;
  }

  private syncSlots(dom: DialogDom, props: Record<string, unknown>): void {
    const hasTrigger = props['trigger'] !== undefined && props['trigger'] !== null;
    dom.triggerSlot.hidden = !hasTrigger;
    this.reconcileChildSlot(dom.triggerSlot, props['trigger']);

    this.reconcileChildList(dom.bodySlot, props['children']);
    dom.bodySlot.hidden = dom.bodySlot.children.length === 0;
    this.reconcileChildList(dom.actionsSlot, props['actions']);
    dom.actionsSlot.hidden = dom.actionsSlot.children.length === 0;
  }

  protected override renderProps(props: Record<string, unknown>): void {
    const dom = this.ensureDom();
    const {dialogEl} = dom;

    const variant = props['variant'] === 'full-screen' ? 'full-screen' : 'basic';
    dialogEl.setAttribute('data-variant', variant);

    this.applyColorVars(dialogEl, '--a2ui-dialog-bg', props['containerColor'], '--a2ui-dialog-fg');
    this.applyShapeVar(dialogEl, '--a2ui-dialog-radius', props['containerShape']);

    this.syncHeader(dom, props);
    this.syncSlots(dom, props);

    if (props['open'] === true) {
      this.openDialog(dialogEl);
    } else {
      this.closeDialog(dialogEl);
    }
  }
}

/** Catalog implementation entry binding {@link DialogComponentApi} to {@link A2uiFoundationDialogElement}. */
export const A2uiFoundationDialog = defineFoundationComponent({
  api: DialogComponentApi,
  tagName: A2uiFoundationDialogElement.tagName,
  element: A2uiFoundationDialogElement,
});

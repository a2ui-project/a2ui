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

/** Native Web Component rendering the Foundation `Dialog` modal dialog and optional trigger. */
export class A2uiFoundationDialogElement extends A2uiFoundationElement {
  static readonly tagName = 'a2ui-foundation-dialog';
  protected readonly api = DialogComponentApi;

  private triggerSlot?: HTMLDivElement;
  private dialogEl?: HTMLDialogElement;
  private headerEl?: HTMLElement;
  private iconSlot?: HTMLSpanElement;
  private titleEl?: HTMLHeadingElement;
  private supportingEl?: HTMLParagraphElement;
  private bodySlot?: HTMLElement;
  private actionsSlot?: HTMLElement;
  private pointerDownTarget: EventTarget | null = null;

  private ensureDom(): void {
    if (this.dialogEl) return;

    this.triggerSlot = this.ownerDocument.createElement('div');
    this.triggerSlot.className = 'a2ui-f-dialog-trigger';
    this.triggerSlot.addEventListener('click', (e: MouseEvent) => {
      if (e.target === this.triggerSlot) {
        return;
      }
      const target = e.target as Element | null;
      if (target?.closest(':disabled, [aria-disabled="true"]')) {
        return;
      }
      this.setProp('open', true);
    });

    const dialog = this.ownerDocument.createElement('dialog');
    dialog.className = 'a2ui-f-dialog';

    const inner = this.ownerDocument.createElement('div');
    inner.className = 'a2ui-f-dialog-inner';

    const header = this.ownerDocument.createElement('header');
    header.className = 'a2ui-f-dialog-header';
    this.headerEl = header;

    const titleRow = this.ownerDocument.createElement('div');
    titleRow.className = 'a2ui-f-dialog-title-row';

    this.iconSlot = this.ownerDocument.createElement('span');
    this.titleEl = this.ownerDocument.createElement('h2');
    this.titleEl.className = 'a2ui-f-dialog-title';
    titleRow.appendChild(this.iconSlot);
    titleRow.appendChild(this.titleEl);

    this.supportingEl = this.ownerDocument.createElement('p');
    this.supportingEl.className = 'a2ui-f-dialog-supporting';

    header.appendChild(titleRow);
    header.appendChild(this.supportingEl);

    const bodySlot = this.ownerDocument.createElement('section');
    bodySlot.className = 'a2ui-f-dialog-body';
    this.bodySlot = bodySlot;

    const actionsSlot = this.ownerDocument.createElement('footer');
    actionsSlot.className = 'a2ui-f-dialog-footer';
    this.actionsSlot = actionsSlot;

    inner.appendChild(header);
    inner.appendChild(bodySlot);
    inner.appendChild(actionsSlot);
    dialog.appendChild(inner);

    dialog.addEventListener('close', () => {
      if (this.currentProps['open'] === true) {
        this.setProp('open', false);
      }
    });

    dialog.addEventListener('pointerdown', (e: Event) => {
      this.pointerDownTarget = e.target;
    });

    dialog.addEventListener('click', (e: MouseEvent) => {
      const downTarget = this.pointerDownTarget;
      this.pointerDownTarget = null;
      if (e.target === dialog && (downTarget === null || downTarget === dialog)) {
        const usedNativeClose = this.closeDialog(dialog);
        if (!usedNativeClose && this.currentProps['open'] === true) {
          this.setProp('open', false);
        }
      }
    });

    this.dialogEl = dialog;
    this.replaceChildren(this.triggerSlot, dialog);
    this.setAccessibilityTarget(dialog);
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
    if (!visible && this.dialogEl) {
      this.closeDialog(this.dialogEl);
    }
  }

  protected override renderProps(props: Record<string, unknown>): void {
    this.ensureDom();
    const dialog = this.dialogEl!;
    const triggerSlot = this.triggerSlot!;

    const variant = props['variant'] === 'full-screen' ? 'full-screen' : 'basic';
    dialog.setAttribute('data-variant', variant);

    this.applyColorVars(dialog, '--a2ui-dialog-bg', props['containerColor'], '--a2ui-dialog-fg');
    this.applyShapeVar(dialog, '--a2ui-dialog-radius', props['containerShape']);

    const iconName = typeof props['icon'] === 'string' ? props['icon'] : undefined;
    this.iconSlot!.hidden = !iconName;
    if (iconName) {
      this.iconSlot!.replaceChildren(renderIconElement(this.ownerDocument, iconName, 20));
    } else {
      this.iconSlot!.replaceChildren();
    }

    const title = typeof props['title'] === 'string' ? props['title'] : undefined;
    this.titleEl!.textContent = title ?? '';
    this.titleEl!.hidden = !title;
    const titleId = `${this.domId}-dialog-title`;
    if (title) {
      this.titleEl!.id = titleId;
    }
    this.applyAriaLabelledBy(dialog, titleId, Boolean(title), props);

    const supporting =
      typeof props['supportingText'] === 'string' ? props['supportingText'] : undefined;
    this.supportingEl!.textContent = supporting ?? '';
    this.supportingEl!.hidden = !supporting;
    if (supporting) {
      const supportingId = `${this.domId}-dialog-supporting`;
      this.supportingEl!.id = supportingId;
      dialog.setAttribute('aria-describedby', supportingId);
    } else {
      dialog.removeAttribute('aria-describedby');
    }

    this.headerEl!.hidden = !title && !iconName && !supporting;

    const hasTrigger = props['trigger'] !== undefined && props['trigger'] !== null;
    triggerSlot.hidden = !hasTrigger;
    this.reconcileChildSlot(triggerSlot, props['trigger']);

    this.reconcileChildList(this.bodySlot!, props['children']);
    this.bodySlot!.hidden = this.bodySlot!.children.length === 0;
    this.reconcileChildList(this.actionsSlot!, props['actions']);
    this.actionsSlot!.hidden = this.actionsSlot!.children.length === 0;

    if (props['open'] === true) {
      this.openDialog(dialog);
    } else {
      this.closeDialog(dialog);
    }
  }
}

/** Catalog implementation entry binding {@link DialogComponentApi} to {@link A2uiFoundationDialogElement}. */
export const A2uiFoundationDialog = defineFoundationComponent({
  api: DialogComponentApi,
  tagName: A2uiFoundationDialogElement.tagName,
  element: A2uiFoundationDialogElement,
});

/*
 * Copyright 2024 Google LLC
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     https://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import type {ComponentContext, ComponentNode} from '@a2ui/web_core';
import {type A2uiWebComponentElement, bindHostAccessibility} from '@a2ui/web_core/universal/host';
import {HostRegistry, isReactRendered, ownerAbove} from '../host_registry';
import type {ReactComponentImplementationLike} from '../react_component_implementation';
import {hostRefsOf} from './host_accessibility';

/**
 * The custom element that stands in the DOM for a node implemented in React
 * (for example `<a2ui-react-badge>`). It holds no implementation. When React
 * creates it, React renders the node's content as its children. When another
 * renderer creates it (a Lit `Column` rendering its children), it registers
 * with its surface's `HostRegistry` under the nearest React-rendered element
 * above it, whose React content portals the node's content into it.
 *
 * The host applies the node's `accessibility` attributes and validation
 * state itself, so every React implementation gets them (see
 * `host_accessibility.ts`).
 */
export interface ReactHostElement extends A2uiWebComponentElement {
  node?: ComponentNode<ReactComponentImplementationLike>;
}

// Importing this module must not need a DOM, so it can load during server-side rendering and in
// plain Node. Without `HTMLElement` the base is an empty class. Nothing can define or create the
// element there, because `customElements` is missing too.
const ElementBase: typeof HTMLElement =
  typeof HTMLElement === 'undefined' ? (class {} as unknown as typeof HTMLElement) : HTMLElement;

/** The behaviour every host shares; `toWebComponent` derives one subclass per tag name. */
export class ReactWcHost extends ElementBase implements ReactHostElement {
  /** @deprecated Assign `node` instead. */
  context?: ComponentContext;
  private _node?: ComponentNode<ReactComponentImplementationLike>;
  private registry?: HostRegistry;
  private accessibilityNode?: ComponentNode<ReactComponentImplementationLike>;
  private stopAccessibility?: () => void;

  connectedCallback() {
    this.style.display = 'contents';
    this.register();
    this.bindAccessibility();
  }

  disconnectedCallback() {
    // Deferred, so re-parenting (a disconnect and a connect in the same
    // task) keeps the portal and its React state.
    queueMicrotask(() => {
      if (!this.isConnected) {
        this.registry?.delete(this);
        this.registry = undefined;
        this.unbindAccessibility();
      }
    });
  }

  set node(node: ComponentNode<ReactComponentImplementationLike> | undefined) {
    this._node = node;
    this.context = node?.context;
    this.register();
    this.bindAccessibility();
  }

  get node(): ComponentNode<ReactComponentImplementationLike> | undefined {
    return this._node;
  }

  private register() {
    const node = this._node;
    if (!this.isConnected || !node || isReactRendered(this)) return;
    const owner = ownerAbove(this);
    const surface = owner?.surface ?? node.context?.dataContext.surface;
    if (!surface) return;
    const registry = HostRegistry.forSurface(surface);
    // A node from another surface moves the host to that surface.
    if (this.registry !== registry) {
      this.registry?.delete(this);
      this.registry = registry;
    }
    registry.add(this, node, owner);
  }

  /** Keeps the ARIA attributes in step with the node while the host is connected. */
  private bindAccessibility() {
    const node = this._node;
    if (!this.isConnected || node === this.accessibilityNode) return;
    this.unbindAccessibility();
    this.accessibilityNode = node;
    if (node) {
      this.stopAccessibility = bindHostAccessibility(this, node, hostRefsOf(node));
    }
  }

  private unbindAccessibility() {
    this.stopAccessibility?.();
    this.stopAccessibility = undefined;
    this.accessibilityNode = undefined;
  }
}

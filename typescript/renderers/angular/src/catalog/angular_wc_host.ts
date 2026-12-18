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

import {
  Injector,
  EnvironmentInjector,
  ApplicationRef,
  createComponent,
  ComponentRef,
  NgZone,
} from '@angular/core';
import {
  ComponentContext,
  type ComponentNode,
  type SurfaceGroupModel,
  effect,
  getValue,
} from '@a2ui/web_core';
import {
  type AccessibilityTargets,
  bindHostAccessibility,
  createAccessibilityTargets,
} from '@a2ui/web_core/universal';
import {isAngularComponentImplementation} from './is_angular_component_implementation';
import type {AngularCatalog, AngularCatalogComponent} from './types';

import {A2UI_ACCESSIBILITY_TARGETS} from '../core/accessibility';
import {ComponentBinder} from '../core/component-binder.service';
import type {BoundProperty} from '../core/types';

const activeInjectors: Injector[] = [];
const hostInjectors = new WeakMap<Node, Injector>();
const surfaceGroupInjectors = new Map<SurfaceGroupModel<AngularCatalogComponent>, Injector>();

/**
 * Sets the Angular `Injector` used by wrapped Angular components whose host element was not
 * given one explicitly and cannot resolve one from a DOM ancestor or `SurfaceGroupModel`.
 *
 * Wrapped components are created at catalog definition time, before any injector exists, so the
 * injector is resolved when the element connects: the element's own `injector` property wins
 * (the Angular `ComponentHostComponent` sets it on the elements it mounts), followed by the
 * nearest registered DOM host ancestor, the `SurfaceGroupModel` owning the surface, and finally
 * the most recently registered active injector.
 *
 * @param injector The injector to use as a fallback, or `undefined` to clear all fallback injectors.
 */
export function setDefaultUniversalInjector(injector: Injector | undefined): void {
  if (!injector) {
    activeInjectors.length = 0;
    return;
  }
  const existingIndex = activeInjectors.indexOf(injector);
  if (existingIndex !== -1) {
    activeInjectors.splice(existingIndex, 1);
  }
  activeInjectors.push(injector);
}

/**
 * Removes `injector` from the active fallback injector stack so that a destroyed injector is not
 * handed to elements connected later while preserving other live renderer injectors.
 */
export function clearDefaultUniversalInjector(injector: Injector): void {
  const index = activeInjectors.indexOf(injector);
  if (index !== -1) {
    activeInjectors.splice(index, 1);
  }
}

/**
 * Associates a DOM host node (such as `ComponentHostComponent`'s host element) with its Angular
 * `Injector` so descendant universal elements can discover their enclosing component-tree injector.
 *
 * @param host The DOM host node.
 * @param injector The host's injector, or `undefined` to drop the association.
 */
export function registerUniversalHostInjector(host: Node, injector: Injector | undefined): void {
  if (injector) {
    hostInjectors.set(host, injector);
  } else {
    hostInjectors.delete(host);
  }
}

/**
 * Associates an `A2uiRendererService`'s `SurfaceGroupModel` with its Angular `Injector` so
 * universal elements can resolve the owning renderer's injector even when detached from a host.
 *
 * @param group The surface group model.
 * @param injector The renderer's injector, or `undefined` to drop the association.
 */
export function registerSurfaceGroupInjector(
  group: SurfaceGroupModel<AngularCatalogComponent>,
  injector: Injector | undefined,
): void {
  if (injector) {
    surfaceGroupInjectors.set(group, injector);
  } else {
    surfaceGroupInjectors.delete(group);
  }
}

/**
 * Resolves the Angular `Injector` for a universal custom element from its DOM ancestry, its
 * owning `SurfaceGroupModel`, or the active fallback injector stack.
 */
export function resolveUniversalInjector(
  node: Node | null,
  context?: ComponentContext,
): Injector | undefined {
  let current: Node | null = node;
  while (current) {
    const hostInjector = hostInjectors.get(current);
    if (hostInjector) {
      return hostInjector;
    }
    current =
      current.parentNode ??
      (typeof ShadowRoot !== 'undefined' && current instanceof ShadowRoot ? current.host : null);
  }

  const surface = context?.dataContext.surface;
  if (surface) {
    for (const [group, groupInjector] of surfaceGroupInjectors) {
      if (group.getSurface(surface.id) === surface) {
        return groupInjector;
      }
    }
  }

  return activeInjectors[activeInjectors.length - 1];
}

/**
 * Custom Element host that mounts and manages the lifecycle of an Angular component inside the
 * DOM for universal A2UI rendering.
 *
 * The Angular component to mount is resolved from the catalog entry of the element's `node` or
 * `context` (the entry that owns this element): when the element connects, or, for an element
 * connected without either, when one is first assigned. `customElements` refuses to define one
 * class under two tag names, so {@link toWebComponent} derives an empty subclass per Angular
 * component.
 *
 * While connected with a `node`, the element applies the node's `accessibility` attributes and
 * validation state, on itself or on the elements the component marks with
 * `a2uiAccessibilityTarget` and `a2uiValidationErrors`.
 */
export class AngularWcHost extends HTMLElement {
  private componentRef?: ComponentRef<object>;
  private appRef?: ApplicationRef;
  private binder?: ComponentBinder;
  private ngZone?: NgZone | null;
  private _node?: ComponentNode;
  private _context?: ComponentContext;
  private boundProps?: Record<string, BoundProperty>;
  private contextSubscription?: {unsubscribe: () => void};
  private _injector?: Injector;
  /**
   * Created on the first connect, once `ComponentBinder` has set up Angular reactivity, so its
   * signals are Angular signals.
   */
  private accessibilityTargets?: AccessibilityTargets;
  private accessibilityNode?: ComponentNode;
  private stopAccessibility?: () => void;

  set injector(inj: Injector | undefined) {
    this._injector = inj;
  }

  get injector(): Injector | undefined {
    return this._injector ?? resolveUniversalInjector(this.parentNode, this._context);
  }

  connectedCallback() {
    this.style.display = 'contents';

    if (!this.componentRef) {
      const node = this._node;
      const context = this._context;
      if (!node && !context) {
        // Mounted once `node` or `context` is assigned; a host may assign it after inserting the
        // element, as `@a2ui/react` does from its ref callback.
        return;
      }
      const injector = this.injector;
      if (!injector) {
        throw new Error(
          `Cannot instantiate Web Component '${this.tagName.toLowerCase()}': no Angular Injector ` +
            `available. Set the element's 'injector' property or configure the renderer with ` +
            `'provideA2Ui'.`,
        );
      }
      registerUniversalHostInjector(this, injector);
      // The catalog entry that owns this element pairs it with the Angular component to mount.
      const entry = node
        ? (node.impl as AngularCatalogComponent | undefined)
        : (context!.componentModel.catalog as AngularCatalog).components.get(
            context!.componentModel.type,
          );
      const type = node?.type ?? context!.componentModel.type;
      if (!isAngularComponentImplementation(entry)) {
        throw new Error(
          `Cannot instantiate Web Component '${this.tagName.toLowerCase()}': catalog entry ` +
            `'${type}' has no Angular component.`,
        );
      }
      this.appRef = injector.get(ApplicationRef);
      this.binder = injector.get(ComponentBinder);
      this.ngZone = injector.get(NgZone, null);
      this.accessibilityTargets ??= createAccessibilityTargets();
      this.componentRef = createComponent(entry.component, {
        environmentInjector: injector.get(EnvironmentInjector),
        // The component marks its elements in this element's targets, not in
        // those of the `ComponentHostComponent` that may have created it.
        elementInjector: Injector.create({
          providers: [{provide: A2UI_ACCESSIBILITY_TARGETS, useValue: this.accessibilityTargets}],
          parent: injector,
        }),
      });
      this.appendChild(this.componentRef.location.nativeElement);
      this.appRef.attachView(this.componentRef.hostView);
    }

    // `disconnectedCallback` drops the subscription and a moved element reconnects without
    // `node` or `context` being set again, so (re)subscribe on every connect.
    if (this._node) {
      this.subscribeToNode(this._node);
    } else if (this._context) {
      this.subscribeToContext(this._context);
    }
    this.updateContext();
    this.bindAccessibility();
  }

  private subscribeToNode(node: ComponentNode) {
    this.contextSubscription?.unsubscribe();
    let lastProps = getValue(node.props);
    const stop = effect(() => {
      const nextProps = getValue(node.props);
      if (nextProps === lastProps) return;
      lastProps = nextProps;
      const notify = () => {
        if (this.hasSameBoundKeys(nextProps, node.context?.componentModel.properties)) {
          this.componentRef?.changeDetectorRef.detectChanges();
        } else {
          this.updateContext();
        }
      };
      if (this.ngZone) {
        this.ngZone.run(notify);
      } else {
        notify();
      }
    });
    this.contextSubscription = {unsubscribe: stop};
  }

  private hasSameBoundKeys(
    nextProps: Record<string, unknown>,
    rawProps?: Record<string, unknown>,
  ): boolean {
    if (!this.boundProps) return false;
    const boundKeys = Object.keys(this.boundProps);
    const nextKeys = Object.keys(nextProps);
    if (boundKeys.length !== nextKeys.length) return false;
    return nextKeys.every(
      key =>
        Object.prototype.hasOwnProperty.call(this.boundProps, key) &&
        (!rawProps || this.boundProps![key].raw === rawProps[key]),
    );
  }

  private subscribeToContext(ctx: ComponentContext) {
    this.contextSubscription?.unsubscribe();
    this.contextSubscription = ctx.componentModel.onUpdated.subscribe(() => {
      if (this.ngZone) {
        this.ngZone.run(() => {
          this.updateContext();
        });
      } else {
        this.updateContext();
      }
    });
  }

  set node(node: ComponentNode | undefined) {
    if (node === this._node) {
      return;
    }
    this._node = node;
    if (!node) {
      // Parents assign `node` (possibly undefined) and then `context`; `set context`
      // rebinds, so clearing the node must not tear down the current bindings. The
      // accessibility binding follows the node, so it stops here.
      this.unbindAccessibility();
      return;
    }
    if (node.context) {
      this._context = node.context;
    }
    if (!this.componentRef && this.isConnected) {
      this.connectedCallback();
      return;
    }
    if (this.componentRef) {
      this.subscribeToNode(node);
      this.updateContext();
    }
    this.bindAccessibility();
  }

  get node(): ComponentNode | undefined {
    return this._node;
  }

  /** @deprecated Assign `node` instead. */
  set context(ctx: ComponentContext) {
    if (this._node && this._node.context !== ctx) {
      this._node = undefined;
    }
    this._context = ctx;
    if (!this.componentRef && this.isConnected) {
      this.connectedCallback();
      return;
    }
    if (this._node) {
      this.subscribeToNode(this._node);
    } else {
      this.subscribeToContext(ctx);
    }
    this.updateContext();
    this.bindAccessibility();
  }

  /** @deprecated Read `node` instead. */
  get context(): ComponentContext {
    return this._context!;
  }

  private updateContext() {
    const node = this._node;
    const context = this._context ?? node?.context;
    if (!this.componentRef || !this.binder || (!node && !context)) return;

    this.binder.unbind(this.boundProps);
    const boundProps = node ? this.binder.bindNode(node) : this.binder.bind(context!);
    this.boundProps = boundProps;

    this.componentRef.setInput('props', boundProps);
    this.componentRef.setInput('surfaceId', context?.dataContext.surface?.id);
    this.componentRef.setInput('componentId', node?.componentId ?? context!.componentModel.id);
    this.componentRef.setInput('dataContextPath', node?.dataPath ?? context!.dataContext.path);

    this.componentRef.changeDetectorRef.detectChanges();
  }

  /** Keeps the ARIA attributes in step with the node while the element is connected. */
  private bindAccessibility() {
    const node = this._node;
    const targets = this.accessibilityTargets;
    if (!this.isConnected || !targets || node === this.accessibilityNode) return;
    this.unbindAccessibility();
    this.accessibilityNode = node;
    if (node) {
      this.stopAccessibility = bindHostAccessibility(this, node, targets);
    }
  }

  private unbindAccessibility() {
    this.stopAccessibility?.();
    this.stopAccessibility = undefined;
    this.accessibilityNode = undefined;
  }

  disconnectedCallback() {
    registerUniversalHostInjector(this, undefined);
    this.unbindAccessibility();
    this.contextSubscription?.unsubscribe();
    this.contextSubscription = undefined;
    this.binder?.unbind(this.boundProps);
    this.boundProps = undefined;
    const ref = this.componentRef;
    const appRef = this.appRef;
    this.componentRef = undefined;
    this.appRef = undefined;
    this.binder = undefined;
    this.ngZone = undefined;
    if (ref) {
      const nativeElement = ref.location.nativeElement;
      try {
        appRef?.detachView(ref.hostView);
        ref.destroy();
      } finally {
        nativeElement.remove();
      }
    }
  }
}

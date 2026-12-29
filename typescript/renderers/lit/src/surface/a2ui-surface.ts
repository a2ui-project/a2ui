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

import {html, nothing, LitElement, PropertyValues, render, type TemplateResult} from 'lit';
import {customElement, property, state} from 'lit/decorators.js';
import {
  NodeResolver,
  buildFallback,
  effect,
  getValue,
  rootPendingRequest,
  type A2uiFallbacks,
  type ComponentNode,
  type SurfaceModel,
} from '@a2ui/web_core';
import {
  notifyFallbacksChanged,
  registerFallbackRenderer,
  renderFallback,
} from '@a2ui/web_core/universal';
import {renderA2uiNode} from './render-a2ui-node.js';
import type {LitComponentApi} from '../types.js';

/**
 * A Lit component that renders an A2UI Surface.
 *
 * This component takes a `SurfaceModel` and dynamically renders the root component
 * and its children using the provided catalog. A node that can't render yet, or at
 * all, renders the matching builder of `fallbacks`, or nothing.
 *
 * @element a2ui-surface
 */
@customElement('a2ui-surface')
export class A2uiSurface extends LitElement {
  /**
   * The surface model containing the component tree and catalog.
   */
  @property({type: Object}) accessor surface: SurfaceModel<LitComponentApi> | undefined;

  /**
   * The UI for nodes that can't render yet (`pending`, including the root before it
   * arrives) or at all (`error`). A missing builder, or one that returns null or
   * undefined, renders nothing. Assigning new fallbacks re-renders the elements that show
   * one (or nothing) in place of an unresolved child.
   */
  @property({attribute: false}) accessor fallbacks: A2uiFallbacks<TemplateResult> | undefined;

  /**
   * Resolved root component node from `NodeResolver`.
   * @internal
   */
  @state() private accessor _rootNode: ComponentNode<LitComponentApi> | undefined;
  /**
   * Subscription cleanup function.
   * @internal
   */
  private unsubscribe?: () => void;

  /**
   * Returns the currently resolved root component node for this surface, if any.
   */
  get rootNode(): ComponentNode<LitComponentApi> | undefined {
    return this._rootNode;
  }

  /**
   * Renders into the element's direct children (Light DOM) instead of a ShadowRoot
   * so host stylesheets can target components inside the surface.
   */
  override createRenderRoot() {
    return this;
  }

  /**
   * Handles lifecycle updates, specifically when the `surface` property changes.
   *
   * It subscribes to the components model so the surface re-renders whenever
   * the 'root' component is created or deleted.
   *
   * @param changedProperties Map of changed properties.
   */
  protected override willUpdate(changedProperties: PropertyValues) {
    if (changedProperties.has('surface')) {
      this.subscribeToRoot();
    } else if (changedProperties.has('fallbacks') && this.surface) {
      // The registered renderer reads `fallbacks` live; elements showing one render again.
      notifyFallbacksChanged(this.surface);
    }
  }

  /**
   * Restores the root subscriptions when the element is reattached.
   */
  override connectedCallback() {
    super.connectedCallback();
    if (this.surface && !this.unsubscribe) {
      this.subscribeToRoot();
    }
  }

  /**
   * Cleans up subscriptions.
   */
  override disconnectedCallback() {
    super.disconnectedCallback();
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this._rootNode = undefined;
  }

  /**
   * Tracks the 'root' component of the current surface via `NodeResolver` for
   * as long as the surface is shown.
   *
   * The processor replaces a component's model when an update changes its
   * type or catalog, deleting the old model and creating a new one, so the
   * subscription outlives the first creation of the root: the surface then
   * renders the new model.
   */
  private subscribeToRoot() {
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this._rootNode = undefined;

    if (!this.surface) {
      return;
    }

    // The surface's elements render their unresolved children through this.
    // Components written without Lit mount the views into their own element (`mount`).
    const unregisterFallbacks = registerFallbackRenderer(
      this.surface,
      request => buildFallback(this.fallbacks, request),
      (view, host) => render(view, host),
    );
    const resolver = new NodeResolver(this.surface);
    const stopEffect = effect(() => {
      this._rootNode = getValue(resolver.rootNode);
    });

    this.unsubscribe = () => {
      stopEffect();
      resolver.dispose();
      unregisterFallbacks();
    };
  }

  /**
   * Renders the surface.
   *
   * Before the root arrives, renders the `pending` fallback for it, or nothing.
   * Once it is present, renders it with `renderA2uiNode`, which renders the
   * fallback for a root that is unresolved (unknown type, cycle).
   */
  override render() {
    const surface = this.surface;
    if (!surface) return nothing;
    const root = this._rootNode;
    if (!root) {
      return renderFallback(surface, rootPendingRequest(surface.rootId)) ?? nothing;
    }

    try {
      return renderA2uiNode(root, {surface});
    } catch (e) {
      console.error('Error rendering root node:', e);
      return html`<div>Error rendering surface</div>`;
    }
  }
}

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

import {nothing} from 'lit';
import {Directive, directive, type DirectiveResult} from 'lit/directive.js';
import type {A2uiFallbackRequest} from '../resolution/fallbacks.js';

/**
 * Turns a fallback request into something Lit can render (a `TemplateResult`, a DOM node, a
 * directive such as `fallbackHost`), or into null, undefined or `nothing` to render nothing.
 * Universal elements can't render a framework's views themselves, so the adapter that renders
 * a surface registers one of these for it.
 */
export type A2uiFallbackRenderer = (request: A2uiFallbackRequest) => unknown;

/** Keyed by surface object; core's `SurfaceModel` stays unchanged. */
const renderers = new WeakMap<object, A2uiFallbackRenderer>();

/** Elements of each surface that rendered a placeholder child, to re-render on a change. */
const listeners = new WeakMap<object, Set<() => void>>();

/**
 * Makes `renderer` the fallback renderer of `surface`, replacing any other, and returns the
 * function that removes it again (unless another has replaced it since). Either way, the
 * elements listening through `onFallbacksChanged` re-render.
 */
export function registerFallbackRenderer(
  surface: object,
  renderer: A2uiFallbackRenderer,
): () => void {
  renderers.set(surface, renderer);
  notifyFallbacksChanged(surface);
  return () => {
    if (renderers.get(surface) !== renderer) return;
    renderers.delete(surface);
    notifyFallbacksChanged(surface);
  };
}

/**
 * Calls `listener` whenever what the fallback renderer of `surface` returns may have changed,
 * until the returned function is called.
 */
export function onFallbacksChanged(surface: object, listener: () => void): () => void {
  let set = listeners.get(surface);
  if (!set) {
    set = new Set();
    listeners.set(surface, set);
  }
  set.add(listener);
  return () => void set.delete(listener);
}

/**
 * Tells the elements of `surface` that its fallbacks changed, so those showing a fallback (or
 * nothing in place of an unresolved child) render again. Adapters call this when the app
 * passes new fallbacks to an already registered renderer.
 */
export function notifyFallbacksChanged(surface: object): void {
  for (const listener of [...(listeners.get(surface) ?? [])]) listener();
}

/**
 * What the fallback renderer of `surface` returns for `request`, or `null` when the surface
 * has none, it returns nothing, or it throws (which is logged).
 */
export function renderFallback(surface: object, request: A2uiFallbackRequest): unknown {
  const renderer = renderers.get(surface);
  if (!renderer) return null;
  try {
    const view = renderer(request);
    return view === undefined || view === nothing ? null : view;
  } catch (e) {
    console.error(`A2UI ${request.category} fallback for '${request.info.componentId}' threw:`, e);
    return null;
  }
}

/** Marks the elements `fallbackHost` creates. */
const FALLBACK_HOST_ATTRIBUTE = 'data-a2ui-fallback-host';

/**
 * Keeps one element per position, so a parent re-render updates the host instead of
 * remounting what the adapter rendered into it.
 */
class FallbackHostDirective extends Directive {
  private tagName?: string;
  private element?: HTMLElement;

  render(tagName: string, properties: Record<string, unknown>) {
    if (!this.element || this.tagName !== tagName) {
      this.tagName = tagName;
      this.element = document.createElement(tagName);
      // Lets a container hide the slot of a host its adapter left empty (see List).
      this.element.setAttribute(FALLBACK_HOST_ATTRIBUTE, '');
    }
    Object.assign(this.element, properties);
    return this.element;
  }
}

const fallbackHostDirective = directive(FallbackHostDirective);

/**
 * For a fallback renderer: renders an element named `tagName` with `properties` assigned, for
 * an adapter to fill with its own fallback view (through a portal or an embedded view). A
 * parent re-render keeps the element at its position and assigns `properties` again. A host
 * the adapter leaves `:empty` (an Angular template that rendered no node) takes no List item.
 *
 * `properties` are JavaScript properties the adapter's host element reads (for example the
 * view to mount), assigned as Lit's `.prop` bindings would be. They are not HTML attributes:
 * `class` or `style` here would not set the attribute.
 */
export function fallbackHost(
  tagName: string,
  properties: Record<string, unknown>,
): DirectiveResult<typeof FallbackHostDirective> {
  return fallbackHostDirective(tagName, properties);
}

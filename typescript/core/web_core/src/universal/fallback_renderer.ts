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

import type {ComponentNode} from '../resolution/component-node.js';
import {type A2uiFallbackRequest, fallbackRequestFor} from '../resolution/fallbacks.js';

/**
 * Turns a fallback request into something Lit can render (a `TemplateResult`, a DOM node, a
 * directive), or into null, undefined or `nothing` to render nothing.
 * Universal elements can't render a framework's views themselves, so the adapter that renders
 * a surface registers one of these for it.
 */
export type A2uiFallbackRenderer = (request: A2uiFallbackRequest) => unknown;

/**
 * Puts a view the surface's renderer returned into `host`, an element a component owns, for
 * components that don't render with Lit. The Lit adapter registers `render` from `lit`.
 */
export type A2uiFallbackMount = (view: unknown, host: HTMLElement) => void;

/** Keyed by surface object; core's `SurfaceModel` stays unchanged. */
const renderers = new WeakMap<
  object,
  {renderer: A2uiFallbackRenderer; mount?: A2uiFallbackMount}
>();

/** Elements of each surface that rendered a placeholder child, to re-render on a change. */
const listeners = new WeakMap<object, Set<() => void>>();

/**
 * Makes `renderer` the fallback renderer of `surface`, replacing any other, and returns the
 * function that removes it again (unless another has replaced it since). Either way, the
 * elements listening through `onFallbacksChanged` re-render. `mount` puts the renderer's views
 * into an element for `renderFallbackInto`; without it, only DOM nodes can be mounted.
 */
export function registerFallbackRenderer(
  surface: object,
  renderer: A2uiFallbackRenderer,
  mount?: A2uiFallbackMount,
): () => void {
  const entry = {renderer, mount};
  renderers.set(surface, entry);
  notifyFallbacksChanged(surface);
  return () => {
    if (renderers.get(surface) !== entry) return;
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
  const renderer = renderers.get(surface)?.renderer;
  if (!renderer) return null;
  try {
    const view = renderer(request);
    // Lit's `nothing` stays as is here, so this module stays Lit-free; renderA2uiNode treats
    // it as nothing.
    return view === undefined ? null : view;
  } catch (e) {
    console.error(`A2UI ${request.category} fallback for '${request.info.componentId}' threw:`, e);
    return null;
  }
}

/**
 * For a universal component that doesn't render with Lit: mounts the surface's fallback for
 * `child`, an unresolved child of `parent`, into `host`, an element the component owns and
 * places where the child goes. Returns `false` when the child has resolved or there is no
 * fallback (the component then gives the child no slot), `true` once mounted. Call it again
 * from each render; when the child arrives, put its element where `host` was.
 *
 * @param child The child node to render a fallback for.
 * @param parent The component's own node, which gives the surface and `parentComponentType`.
 * @param host The element to mount the fallback into.
 * @return Whether a fallback was mounted.
 */
export function renderFallbackInto(
  child: ComponentNode,
  parent: ComponentNode,
  host: HTMLElement,
): boolean {
  // A placeholder has no context of its own; its parent's says which surface it is on.
  const surface = parent.context?.dataContext.surface;
  const request = fallbackRequestFor(child, parent.type);
  if (!surface || !request) return false;
  const view = renderFallback(surface, request);
  if (view === null) return false;
  const mount = renderers.get(surface)?.mount;
  if (mount) {
    mount(view, host);
  } else if (typeof Node !== 'undefined' && view instanceof Node) {
    host.replaceChildren(view);
  } else {
    console.warn(
      `A2UI fallback for '${request.info.componentId}' can't be mounted: the surface's ` +
        'fallback renderer was registered without a mount function.',
    );
    return false;
  }
  return true;
}

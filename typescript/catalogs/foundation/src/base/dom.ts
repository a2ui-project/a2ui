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

/**
 * Prunes stale entries from `cache` whose keys are not in `activeKeys` (removing
 * their DOM elements) and reconciles `orderedElements` inside `container` using
 * minimal `insertBefore` moves so existing elements keep DOM identity and focus.
 */
export function reconcileKeyedChildren<T extends Element>(
  container: Element,
  cache: Map<string, T>,
  activeKeys: ReadonlySet<string>,
  orderedElements: readonly T[],
): void;
export function reconcileKeyedChildren<T>(
  container: Element,
  cache: Map<string, T>,
  activeKeys: ReadonlySet<string>,
  orderedElements: readonly Element[],
  getElement: (entry: T) => Element,
): void;
export function reconcileKeyedChildren<T>(
  container: Element,
  cache: Map<string, T>,
  activeKeys: ReadonlySet<string>,
  orderedElements: readonly Element[],
  getElement?: (entry: T) => Element,
): void {
  for (const [key, entry] of cache) {
    if (!activeKeys.has(key)) {
      const el = getElement ? getElement(entry) : (entry as unknown as Element);
      el.remove();
      cache.delete(key);
    }
  }

  for (let i = 0; i < orderedElements.length; i++) {
    const el = orderedElements[i];
    if (container.children[i] !== el) {
      container.insertBefore(el, container.children[i] ?? null);
    }
  }
}

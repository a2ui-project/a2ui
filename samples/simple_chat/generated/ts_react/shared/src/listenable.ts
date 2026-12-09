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

import {useSyncExternalStore} from 'react';

/**
 * State that React components read with `useListenable`.
 *
 * A subclass changes its fields and calls `notifyListeners`. The version
 * grows with each change, so React sees a new snapshot and renders again.
 */
export class Listenable {
  private readonly listeners = new Set<() => void>();
  private _version = 0;

  /** How many times the state has changed. */
  get version(): number {
    return this._version;
  }

  /** Calls `listener` on every change, until the returned function is called. */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  protected notifyListeners(): void {
    this._version++;
    for (const listener of [...this.listeners]) listener();
  }

  /** Drops the listeners. Subclasses release what else they hold. */
  dispose(): void {
    this.listeners.clear();
  }
}

/** Renders the calling component again whenever `listenable` changes. */
export function useListenable(listenable: Listenable): void {
  useSyncExternalStore(
    listener => listenable.subscribe(listener),
    () => listenable.version,
    () => listenable.version,
  );
}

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

import {A2uiValidationError} from '../internal/web-core.js';

/**
 * Allocates deterministic component IDs inside one scope.
 *
 * An allocated ID is `<prefix>__<component>_<n>`, with the component name lowercased and
 * `n` counted per component name, skipping IDs that are already taken. An ID the author
 * set is namespaced as `<prefix>__<id>`.
 *
 * `reserved` holds the IDs that allocated IDs skip, and `external` the IDs that components
 * outside the scope already have, which an author's namespaced ID must not take.
 */
export class IdAllocator {
  private readonly counters = new Map<string, number>();
  private readonly taken: Set<string>;
  private readonly authored = new Set<string>();

  constructor(
    private readonly prefix: string,
    reserved: Iterable<string> = [],
    private readonly external: ReadonlySet<string> = new Set(),
  ) {
    this.taken = new Set(reserved);
  }

  /**
   * @throws {A2uiValidationError} If `preferredId` was already given for another
   *     component, or its namespaced form is an ID in `external`.
   */
  allocate(componentName: string, preferredId?: string): string {
    if (preferredId) {
      const namespaced = `${this.prefix}__${preferredId}`;
      if (this.authored.has(namespaced)) {
        throw new A2uiValidationError(`Two components in the tree have the ID '${preferredId}'.`);
      }
      if (this.external.has(namespaced)) {
        throw new A2uiValidationError(
          `The ID '${preferredId}' becomes '${namespaced}', which a component outside the ` +
            'tree already has.',
        );
      }
      this.authored.add(namespaced);
      this.taken.add(namespaced);
      return namespaced;
    }
    const name = componentName.toLowerCase();
    for (;;) {
      const next = (this.counters.get(name) ?? 0) + 1;
      this.counters.set(name, next);
      const candidate = `${this.prefix}__${name}_${next}`;
      if (!this.taken.has(candidate)) {
        this.taken.add(candidate);
        return candidate;
      }
    }
  }
}

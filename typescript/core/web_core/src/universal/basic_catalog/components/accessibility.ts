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

import {html, nothing, type TemplateResult} from 'lit';

import {
  type CheckableResolvedProps,
  hasValidationErrors,
  type ResolvedAccessibilityAttributes,
  setHostAccessibilityAttributes,
} from '../../host_accessibility.js';

// The host-level setter and checkable types live with the host bindings that
// frameworks share, so that they do not depend on the basic catalog.
export {
  type CheckableResolvedProps,
  hasValidationErrors,
  type ResolvedAccessibilityAttributes,
  setHostAccessibilityAttributes,
};

/**
 * Sets group-level `role`, `aria-label`, and `aria-description` directly onto
 * wrapperless layout host elements (`Column` and `Row`) only when explicitly set.
 */
export function setContainerAccessibilityAttributes(
  host: HTMLElement,
  a11y?: ResolvedAccessibilityAttributes,
): void {
  const record = a11y as Record<string, unknown> | undefined;
  const label = record?.['label'];
  const description = record?.['description'];
  if (hasAttributeValue(label)) {
    host.setAttribute('role', 'group');
    host.setAttribute('aria-label', String(label));
  } else {
    host.removeAttribute('role');
    host.removeAttribute('aria-label');
  }
  if (hasAttributeValue(description)) {
    host.setAttribute('aria-description', String(description));
  } else {
    host.removeAttribute('aria-description');
  }
}

export function hasAttributeValue(value: unknown): boolean {
  return value !== undefined && value !== null && value !== '';
}

export function getAccessibilityLabel(
  a11y?: ResolvedAccessibilityAttributes,
): string | typeof nothing {
  const label = (a11y as Record<string, unknown> | undefined)?.['label'];
  return hasAttributeValue(label) ? String(label) : nothing;
}

export function getAccessibilityDescription(
  a11y?: ResolvedAccessibilityAttributes,
): string | typeof nothing {
  const description = (a11y as Record<string, unknown> | undefined)?.['description'];
  return hasAttributeValue(description) ? String(description) : nothing;
}

export function getValidationErrorId(
  domId: string,
  props?: CheckableResolvedProps,
): string | typeof nothing {
  return hasValidationErrors(props) ? `${domId}-error` : nothing;
}

export function renderValidationErrors(
  domId: string,
  props?: CheckableResolvedProps,
): TemplateResult | typeof nothing {
  if (hasValidationErrors(props)) {
    return html`
      <div id="${domId}-error" class="a2ui-validation-errors">
        ${((props as Record<string, unknown>)['validationErrors'] as string[]).map(
          (msg: string) => html`<div class="a2ui-error-message">${msg}</div>`,
        )}
      </div>
    `;
  }
  return nothing;
}

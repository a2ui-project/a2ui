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

export {sanitizeMediaUrl} from '../common/sanitize_media_url.js';
export {A2uiController} from './a2ui-controller.js';
export {
  type A2uiChildRef,
  A2uiLitElement,
  type ResolvedChildList,
  type ResolvedChildRef,
} from './a2ui-lit-element.js';
export {markdown} from './basic_catalog/directives/directives.js';
export {
  A2UI_ELEMENT_CONNECTED_EVENT,
  type A2uiWebComponentElement,
  type AccessibilityTargets,
  bindHostAccessibility,
  type CheckableResolvedProps,
  createAccessibilityTargets,
  dispatchA2uiElementConnected,
  getMarkdownRenderer,
  isWebComponentImplementation,
  registerUniversalElement,
  type ResolvedAccessibilityAttributes,
  setMarkdownRenderer,
  type WebComponentImplementation,
} from './host.js';
export {type A2uiFallbackContext, renderA2uiNode} from './render-a2ui-node.js';
export {
  type A2uiFallbackRenderer,
  notifyFallbacksChanged,
  onFallbacksChanged,
  registerFallbackRenderer,
  renderFallback,
  renderFallbackInto,
  type A2uiFallbackMount,
} from './fallback_renderer.js';

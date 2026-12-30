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
 * Lit-free entry point for framework renderers and host applications that
 * register universal Web Components, bind host accessibility attributes, register a surface's
 * fallback renderer, or configure the shared Markdown renderer without importing Lit.
 */

export type {A2uiWebComponentElement} from './a2ui_web_component_element.js';
export {
  A2UI_ELEMENT_CONNECTED_EVENT,
  dispatchA2uiElementConnected,
} from './element_connected_event.js';
export {
  type AccessibilityTargets,
  bindHostAccessibility,
  type CheckableResolvedProps,
  createAccessibilityTargets,
  type ResolvedAccessibilityAttributes,
} from './host_accessibility.js';
export {
  type A2uiFallbackMount,
  type A2uiFallbackRenderer,
  notifyFallbacksChanged,
  onFallbacksChanged,
  registerFallbackRenderer,
  renderFallback,
  renderFallbackInto,
} from './fallback_renderer.js';
export {isWebComponentImplementation} from './is_web_component_implementation.js';
export {getMarkdownRenderer, setMarkdownRenderer} from './markdown_renderer.js';
export {registerUniversalElement} from './register_universal_element.js';
export type {WebComponentImplementation} from './web_component_implementation.js';

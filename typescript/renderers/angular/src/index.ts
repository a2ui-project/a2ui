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

// Core Services and Components
export {
  A2UI_RENDERER_CONFIG,
  A2uiRendererService,
  provideA2Ui,
  provideA2UI,
  type RendererConfiguration,
} from './core/a2ui-renderer.service';
export {ComponentHostComponent, type ComponentKey} from './core/component-host.component';
export {AccessibilityTargetDirective, ValidationErrorsDirective} from './core/accessibility';
export {SurfaceComponent} from './core/surface.component';
export {SurfaceNodeResolver} from './core/surface-node-resolver.service';
export {CatalogComponent} from './core/catalog_component';
export {type CatalogComponentInstance} from './core/catalog_component_instance';
export {ComponentBinder, type Child} from './core/component-binder.service';
export {
  type BoundProperty,
  type ComponentApiToProps,
  type ComponentTemplate,
  type ExtendedProps,
} from './core/types';
export {getNormalizedPath} from './core/utils';
export {DefaultMarkdownRenderer, MarkdownRenderer, provideMarkdownRenderer} from './core/markdown';

// Catalog Types and Web Component utilities
export {
  AngularCatalog,
  type AngularCatalogComponent,
  type AngularComponentImplementation,
  type AngularWebComponentImplementation,
  type AnyDuringSchemaAlignment,
  type OnElementConnectedCallback,
  createComponentImplementation,
} from './catalog/types';
export {isAngularComponentImplementation} from './catalog/is_angular_component_implementation';
export {toWebComponent} from './catalog/to_web_component';

// v1.0 BasicCatalog
export {
  BASIC_CATALOG_OPTIONS,
  BASIC_COMPONENTS,
  BASIC_FUNCTIONS,
  BasicCatalog,
  BasicCatalogBase,
  type BasicCatalogOptions,
} from './basic-catalog';

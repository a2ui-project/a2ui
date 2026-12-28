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

import {Injector, Type} from '@angular/core';
import {Catalog, ComponentApi, ComponentContext, FunctionImplementation} from '@a2ui/web_core';
import type {WebComponentImplementation} from '@a2ui/web_core/universal';
import {z} from 'zod';
import {CatalogComponentInstance} from '../core/catalog_component_instance';
import {isAngularComponentImplementation} from './is_angular_component_implementation';
import {
  componentApiFields,
  isAngularWcHostImplementation,
  toWebComponent,
} from './to_web_component';

/**
 * Called once when a universal Web Component rendering a catalog entry first connects to the DOM,
 * with the element, its context, and the injector of the enclosing `ComponentHostComponent`.
 *
 * Lets hosts decorate elements they do not own (for example, to add analytics attributes)
 * without subclassing them. It runs for every universal element the renderers create, whatever
 * its base class. A custom container that is not an `A2uiLitElement` and creates child elements
 * by hand reports each child by calling `dispatchA2uiElementConnected` from
 * `@a2ui/web_core/universal` after inserting it.
 */
export type OnElementConnectedCallback = (
  element: HTMLElement,
  context: ComponentContext,
  injector: Injector,
) => void;

/**
 * Temporary type used during basic catalog schema alignment to bypass strict type checking.
 *
 * To be removed once all properties implemented in Angular basic catalog components conform
 * to the basic catalog schema.
 * @see https://github.com/a2ui-project/a2ui/issues/1303
 */
export type AnyDuringSchemaAlignment = any;

/**
 * Extends the generic {@link ComponentApi} to include Angular-specific component metadata.
 */
export interface AngularComponentImplementation extends ComponentApi {
  /**
   * The Angular component class used to render this component.
   *
   * This class must be an Angular {@link Type} (e.g., a standalone component class)
   * that accepts `props`, `surfaceId`, and `dataContextPath` as inputs.
   */
  readonly component: Type<CatalogComponentInstance>;

  /**
   * Optional hook invoked once when a universal Web Component rendering this entry connects.
   */
  readonly onElementConnected?: OnElementConnectedCallback;
}

/**
 * A universal {@link WebComponentImplementation} entry in an {@link AngularCatalog},
 * optionally carrying an `onElementConnected` hook.
 */
export interface AngularWebComponentImplementation extends WebComponentImplementation {
  /**
   * Optional hook invoked once when the universal Web Component rendering this entry connects.
   */
  readonly onElementConnected?: OnElementConnectedCallback;
}

/**
 * Any entry an {@link AngularCatalog} can hold: a native Angular component
 * (`AngularComponentImplementation`) or a universal Web Component
 * (`AngularWebComponentImplementation`).
 */
export type AngularCatalogComponent =
  | AngularComponentImplementation
  | AngularWebComponentImplementation;

/**
 * A collection of component and function implementations mapped to
 * A2UI protocol types.
 *
 * Accepts native Angular components (`AngularComponentImplementation`) and
 * universal Web Components (`AngularWebComponentImplementation`).
 *
 * Catalogs are used by the {@link MessageProcessor} to resolve component
 * definitions and by {@link ComponentHostComponent} to instantiate the
 * matching Angular component or universal Web Component.
 */
export class AngularCatalog extends Catalog<AngularCatalogComponent> {
  constructor(
    id: string,
    protocolVersion: string,
    components?: ReadonlyArray<AngularCatalogComponent>,
    functions?: FunctionImplementation[],
    themeSchema?: z.ZodTypeAny,
    instructions?: string,
  );
  /**
   * Initializes a new v0.9 `AngularCatalog` with the pre-1.0 argument order.
   *
   * @deprecated Pass the protocol version as the second argument instead.
   *   Kept so catalogs written against `@a2ui/angular` 0.9.x keep
   *   constructing without a `protocolVersion`.
   */
  constructor(
    id: string,
    components?: ReadonlyArray<AngularCatalogComponent>,
    functions?: FunctionImplementation[],
    themeSchema?: z.ZodTypeAny,
    instructions?: string,
  );
  constructor(
    id: string,
    protocolVersionOrComponents?: string | ReadonlyArray<AngularCatalogComponent>,
    componentsOrFunctions?: ReadonlyArray<AngularCatalogComponent> | FunctionImplementation[],
    functionsOrThemeSchema?: FunctionImplementation[] | z.ZodTypeAny,
    themeSchemaOrInstructions?: z.ZodTypeAny | string,
    instructions?: string,
  ) {
    if (typeof protocolVersionOrComponents !== 'string') {
      // Pre-1.0 (v0.9) signature: `new AngularCatalog(id, components, functions, ...)`.
      super(
        id,
        '0.9',
        (protocolVersionOrComponents ?? []).map(prepareCatalogComponent),
        componentsOrFunctions as FunctionImplementation[] | undefined,
        functionsOrThemeSchema as z.ZodTypeAny | undefined,
        themeSchemaOrInstructions as string | undefined,
      );
    } else {
      const components = (componentsOrFunctions ?? []) as ReadonlyArray<AngularCatalogComponent>;
      super(
        id,
        protocolVersionOrComponents,
        components.map(prepareCatalogComponent),
        functionsOrThemeSchema as FunctionImplementation[] | undefined,
        themeSchemaOrInstructions as z.ZodTypeAny | undefined,
        instructions,
      );
    }
  }
}

function prepareCatalogComponent(entry: AngularCatalogComponent): AngularCatalogComponent {
  if (!isAngularComponentImplementation(entry)) {
    return entry;
  }
  if (!isAngularWcHostImplementation(entry)) {
    // Attach a lazy Web Component wrapper to plain `{...api, component}` entries (and replace
    // any foreign universal `tagName`/`element` carried over from spreading a
    // `WebComponentImplementation` like `{...A2uiText, component: CustomText}`) so universal
    // container elements (`a2ui-basic-column`, `a2ui-card`, etc.) resolve them to `AngularWcHost`
    // via `renderA2uiNode` without requiring callers to wrap with `createComponentImplementation`.
    // The fields are added to the entry itself so callers keep entry identity (for example
    // `catalog.components.get('X') === X_IMPL`); only non-extensible entries are copied.
    const webComponent = toWebComponent(entry);
    const fields = {tagName: webComponent.tagName, element: webComponent.element};
    return Object.isExtensible(entry) ? Object.assign(entry, fields) : {...entry, ...fields};
  }
  return entry;
}

/**
 * Creates a catalog entry for an Angular component that can be rendered both natively and inside
 * universal Web Component containers.
 *
 * The entry carries a generated Custom Element wrapper (`tagName`, `element`) created with
 * {@link toWebComponent}, so universal container components can render it by tag name.
 * `ComponentHostComponent` mounts `component` directly via `NgComponentOutlet`.
 *
 * @param componentApi The ComponentApi defining the schema and name.
 * @param component The Angular Component class.
 * @return The catalog entry for the Angular component.
 */
export function createComponentImplementation(
  componentApi: ComponentApi,
  component: Type<CatalogComponentInstance>,
): AngularComponentImplementation {
  const fields = componentApiFields(componentApi);
  const webComponent = toWebComponent({...fields, component});

  // Annotated wider than the return type so the Custom Element fields pass the object literal
  // check; to consumers the entry is an AngularComponentImplementation that also satisfies
  // `isWebComponentImplementation`.
  const implementation: AngularComponentImplementation & WebComponentImplementation = {
    ...fields,
    tagName: webComponent.tagName,
    element: webComponent.element,
    component,
  };
  return implementation;
}

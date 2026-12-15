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

import {Directive, computed, HostBinding, inject} from '@angular/core';
import {injectBasicCatalogStyles, isValidCssColor} from '@a2ui/web_core/v0_9/basic_catalog';
import {A2uiRendererService} from '@a2ui/angular';
import {PermissiveUrlSecurityPolicy} from '@a2ui/web_core';
import {ComponentApi} from '@a2ui/web_core/v0_9';
import {CatalogComponent} from '@a2ui/angular';
import {BoundProperty} from '@a2ui/angular';

/**
 * Base class for A2UI basic catalog components in Angular.
 *
 * Automatically injects the basic catalog styles when the component is instantiated.
 * Also binds the primary brand color to the host element.
 */
@Directive()
export abstract class BasicCatalogComponent<
  Api extends ComponentApi,
> extends CatalogComponent<Api> {
  protected rendererService = inject(A2uiRendererService);

  private static readonly baselinePolicy = new PermissiveUrlSecurityPolicy();

  readonly surface = computed(() => {
    return this.rendererService.surfaceGroup.getSurface(this.surfaceId());
  });

  readonly theme = computed(() => {
    return this.surface()?.theme;
  });

  readonly primaryColor = computed(() => {
    return this.theme()?.primaryColor;
  });

  /**
   * Reads `componentId()` when the host provided it, or `undefined` if the
   * required input has not been set (e.g. in isolated component unit tests).
   */
  protected optionalComponentId(): string | undefined {
    try {
      return this.componentId();
    } catch {
      return undefined;
    }
  }

  /**
   * Runs the URL baseline on a media URL prop before the component loads it.
   * Keeps the baseline in force for catalogs whose schema doesn't mark the
   * property, while returning an allowed or rewritten URL unchanged.
   */
  protected checkedMediaUrl(url: unknown): string | undefined {
    if (typeof url !== 'string' || !url) {
      return undefined;
    }
    const allowedMediaDataTypes = this.surface()?.urlSecurityPolicy?.allowedMediaDataTypes;
    const policy = allowedMediaDataTypes?.length
      ? new PermissiveUrlSecurityPolicy({allowedMediaDataTypes})
      : BasicCatalogComponent.baselinePolicy;
    return policy.sanitizeUrl(url, 'media') ?? undefined;
  }

  /**
   * Weight is applied as flex css property on the component host HTML element.
   */
  protected readonly weight = computed(() => {
    const props = this.props() as {weight?: BoundProperty<number | undefined>};
    return props['weight']?.value() ?? null;
  });

  constructor() {
    super();
    injectBasicCatalogStyles();
  }

  /**
   * Binds the flex style to the host element based on the weight.
   */
  @HostBinding('style.flex')
  get flexStyle() {
    return this.weight() !== null ? `${this.weight()}` : null;
  }

  @HostBinding('style.--a2ui-color-primary')
  get primaryColorStyle(): string | null {
    const color = this.primaryColor();
    if (typeof color === 'string' && isValidCssColor(color)) {
      return color;
    }
    return null;
  }
}

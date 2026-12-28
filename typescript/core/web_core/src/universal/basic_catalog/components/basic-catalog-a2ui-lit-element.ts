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

import {ComponentApi, type InferredComponentApiSchemaType} from '../../../catalog/types.js';
import {
  resolvedUrlContextForProperty,
  resolvedUrlContextForSchema,
  type ResolveA2uiProps,
} from '../../../resolution/generic-binder.js';
import {checkUrlBaseline, sanitizeCustomOptIns} from '../../../security/url_security_policy.js';
import {A2uiLitElement} from '../../index.js';
import {computeColorVariant, injectBasicCatalogStyles} from '../styles/default.js';
import {isValidCssColor} from '../theme.js';
import {
  type CheckableResolvedProps,
  type ResolvedAccessibilityAttributes,
  setHostAccessibilityAttributes,
} from './accessibility.js';

/**
 * The resolved props this base class reads. Not every protocol version
 * defines all of them, so each one is optional.
 */
interface CommonResolvedProps {
  weight?: number;
  accessibility?: ResolvedAccessibilityAttributes;
}

/**
 * Internal base class for the built-in Basic Catalog components.
 *
 * Extends `A2uiLitElement` to inject global basic catalog CSS, map `props.weight` to flex,
 * and calculate `--a2ui-color-primary` CSS variables from the surface theme.
 *
 * @template Api The component API, or a union of the APIs of every protocol
 *     version the element supports. Props are inferred from each API's schema.
 * @internal
 */
export abstract class BasicCatalogA2uiLitElement<Api extends ComponentApi> extends A2uiLitElement<
  Api,
  ResolveA2uiProps<InferredComponentApiSchemaType<Api>>
> {
  private fallbackUrlCache?: Map<
    string,
    {
      rawUrl: string;
      policy: unknown;
      surface: unknown;
      model: unknown;
      result: string | undefined;
    }
  >;

  /**
   * Checks a media URL prop before the element loads it.
   *
   * When the schema bound by the controller already enforced a URL policy
   * context (`'media'`, `'navigation'`, or `'embed'`), this runs only the
   * built-in baseline so a proxy-rewritten URL is not checked against the
   * allowlist a second time. When the bound schema has no active URL mark (for
   * example, an unmarked custom catalog, a property marked `'none'`, or a
   * subclass pinning its own unmarked `api`), this delegates to
   * `this.context.sanitizeUrl(url, 'media', {propertyName})` and memoizes the
   * result per `(propertyName, surface, model, url, policy)` so re-renders do
   * not re-invoke rewriting hooks.
   *
   * @param url The resolved prop value.
   * @param propertyName Name of the component property (defaults to `'url'`).
   * @return The URL, or `undefined` if blocked.
   */
  protected checkedMediaUrl(url: unknown, propertyName = 'url'): string | undefined {
    const context = this.context;
    const binderUrlContext =
      !this.node && this.api
        ? resolvedUrlContextForSchema(this.api.schema, propertyName)
        : context
          ? resolvedUrlContextForProperty(context, propertyName)
          : undefined;
    const binderChecked =
      binderUrlContext === 'media' ||
      binderUrlContext === 'navigation' ||
      binderUrlContext === 'embed';
    const surface = context?.dataContext?.surface;
    const model = context?.componentModel;
    const policy = surface?.urlSecurityPolicy;
    if (!binderChecked && context) {
      if (typeof url !== 'string') {
        this.fallbackUrlCache?.delete(propertyName);
        return undefined;
      }
      const cached = this.fallbackUrlCache?.get(propertyName);
      if (
        cached &&
        cached.rawUrl === url &&
        cached.policy === policy &&
        cached.surface === surface &&
        cached.model === model
      ) {
        return cached.result;
      }
      const result = context.sanitizeUrl(url, 'media', {propertyName});
      this.fallbackUrlCache ??= new Map();
      this.fallbackUrlCache.set(propertyName, {rawUrl: url, policy, surface, model, result});
      return result;
    }
    let allowedMediaDataTypes: readonly string[] | undefined;
    let allowRelative: readonly ('media' | 'navigation' | 'embed')[] | undefined;
    if (policy) {
      try {
        ({allowedMediaDataTypes, allowRelative} = sanitizeCustomOptIns(policy));
      } catch {
        return undefined;
      }
    }
    const baselineContext = binderChecked ? binderUrlContext : 'media';
    return checkUrlBaseline(url, baselineContext, allowedMediaDataTypes, allowRelative);
  }

  /**
   * Lifecycle hook invoked when the element is connected to the DOM.
   * Injects global basic catalog CSS.
   */
  override connectedCallback() {
    super.connectedCallback();
    injectBasicCatalogStyles();
  }

  /**
   * Lifecycle hook invoked before rendering.
   * Resolves the component flex weight and calculates theme color CSS variables.
   *
   * @param changedProperties Map of changed properties with their previous values.
   */
  override willUpdate(changedProperties: Map<string, any>) {
    super.willUpdate(changedProperties);

    const props = this.controller?.props as CommonResolvedProps | undefined;
    if (props && props.weight !== undefined) {
      this.style.flex = String(props.weight);
    } else {
      this.style.removeProperty('flex');
    }

    const primaryColor = this.context?.theme?.primaryColor;
    if (typeof primaryColor === 'string' && isValidCssColor(primaryColor)) {
      this.style.setProperty('--a2ui-color-primary', primaryColor);
      this.style.setProperty(
        '--a2ui-color-primary-light',
        computeColorVariant('light', {colorVar: '--a2ui-color-primary'}),
      );
      this.style.setProperty(
        '--a2ui-color-primary-dark',
        computeColorVariant('dark', {colorVar: '--a2ui-color-primary'}),
      );
      this.style.setProperty(
        '--a2ui-color-primary-hover',
        computeColorVariant('hover', {
          darkVar: '--a2ui-color-primary-dark',
          lightVar: '--a2ui-color-primary-light',
        }),
      );
    } else {
      this.style.removeProperty('--a2ui-color-primary');
      this.style.removeProperty('--a2ui-color-primary-light');
      this.style.removeProperty('--a2ui-color-primary-dark');
      this.style.removeProperty('--a2ui-color-primary-hover');
    }
  }

  /**
   * Built-in Basic Catalog components bind `accessibility.label`,
   * `accessibility.description`, and validation attributes directly in their
   * `render()` templates (or via `setContainerAccessibilityAttributes` on
   * `Column` and `Row`), so only host-level `aria-live` and `aria-hidden`
   * are applied on the host when `accessibilityTarget()` is not overridden.
   */
  protected override applyAccessibilityAttributes(
    accessibility?: ResolvedAccessibilityAttributes,
    checkable?: CheckableResolvedProps,
  ): void {
    if (this.accessibilityTarget() !== null) {
      super.applyAccessibilityAttributes(accessibility, checkable);
      return;
    }
    setHostAccessibilityAttributes(this, accessibility);
  }
}

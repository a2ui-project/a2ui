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

import {Injectable, inject, Signal as AngularSignal, EnvironmentInjector} from '@angular/core';
import type {z} from 'zod';
import {
  scrapeComponentBehavior,
  type BehaviorNode,
  type UrlContext,
  type UrlPropertyMap,
} from '@a2ui/web_core';
import {
  ComponentContext,
  type ComponentNode,
  GenericBinder,
  ResolvedBinding,
  computed,
  getValue,
  isAtLeastVersion,
  isComponentNode,
  isWritable,
  peekValue,
  setValue,
  signal,
} from '@a2ui/web_core';
import {BoundProperty, ComponentTemplate} from './types';
import {assertAngularSignal, initializeAngularReactivity} from './reactivity';

/** Represents a reference to a child component. */
export interface Child {
  id: string;
  basePath: string;
  /**
   * The resolved node for this child when the parent was bound from a
   * `ComponentNode`. Hosts render it directly instead of searching the tree.
   */
  node?: ComponentNode;
}

/**
 * Binds the resolved properties of a `ComponentNode` to reactive Angular Signals.
 *
 * `NodeResolver` already resolves every property of a node: dynamic values arrive
 * as `ResolvedBinding` instances (writable ones carry their setter), actions as
 * ready-to-call closures, child properties as live `ComponentNode` references, and
 * `checks` as `isValid`, `validationErrors`, and `validationResults`. This service
 * is a thin adapter that exposes each entry of `node.props` as a {@link BoundProperty}
 * for {@link ComponentHostComponent} and {@link AngularWcHost}.
 */
@Injectable({
  providedIn: 'root',
})
export class ComponentBinder {
  private readonly boundCleanups = new WeakMap<Record<string, BoundProperty>, Array<() => void>>();

  constructor() {
    initializeAngularReactivity(inject(EnvironmentInjector));
  }

  /**
   * Binds all properties of a resolved `ComponentNode` to an object of Angular Signals.
   *
   * Reads only from `node.props`; no additional `DataContext` subscriptions are created.
   *
   * @param node The resolved ComponentNode.
   * @return A map of property names to reactive `BoundProperty` wrappers.
   */
  bindNode(node: ComponentNode): Record<string, BoundProperty> {
    const rawProps = node.context?.componentModel.properties ?? {};
    const bound: Record<string, BoundProperty<unknown>> = {};
    for (const key of Object.keys(peekValue(node.props))) {
      bound[key] = this.bindNodeProperty(node, key, rawProps[key]);
    }
    return bound;
  }

  private bindNodeProperty(
    node: ComponentNode,
    key: string,
    rawVal: unknown,
  ): BoundProperty<unknown> {
    const valueSignal = computed(() =>
      this.unwrapNodePropValue(key, getValue(node.props)[key], node.dataPath),
    );
    assertAngularSignal(valueSignal);
    return {
      value: valueSignal as AngularSignal<unknown>,
      raw: rawVal,
      template: this.extractNodeTemplate(key, rawVal),
      onUpdate: (newValue: unknown) => {
        const binding = peekValue(node.props)[key];
        if (binding instanceof ResolvedBinding && isWritable(binding)) {
          binding.set(newValue);
        }
      },
    };
  }

  private extractNodeTemplate(key: string, rawVal: unknown): ComponentTemplate | undefined {
    if (key !== 'children' || !isChildListTemplateObject(rawVal)) {
      return undefined;
    }
    return rawVal.componentId && rawVal.path
      ? {id: rawVal.componentId, path: rawVal.path}
      : undefined;
  }

  private unwrapNodePropValue(key: string, val: unknown, defaultBasePath: string): unknown {
    if (val instanceof ResolvedBinding) {
      return this.unwrapNodePropValue(key, val.value, defaultBasePath);
    }
    if (isComponentNode(val)) {
      return toChild(val);
    }
    if (Array.isArray(val)) {
      if (key === 'children') {
        return val.map(item =>
          isComponentNode(item) ? toChild(item) : this.normalizeChildItem(item, defaultBasePath),
        );
      }
      return val.map(item => this.unwrapNodePropValue(key, item, defaultBasePath));
    }
    if (['child', 'trigger', 'content'].includes(key)) {
      return this.normalizeChildItem(val, defaultBasePath);
    }
    if (val && typeof val === 'object' && Object.getPrototypeOf(val) === Object.prototype) {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(val)) {
        out[k] = this.unwrapNodePropValue(k, v, defaultBasePath);
      }
      return out;
    }
    return val;
  }

  /**
   * Unsubscribes any reactive signal subscriptions created by {@link bind}.
   *
   * Property maps returned by {@link bindNode} hold no subscriptions of their own, so
   * calling this with one of them is a no-op.
   *
   * @param bound The bound property map returned by {@link bind} or {@link bindNode}.
   */
  unbind(bound: Record<string, BoundProperty> | undefined): void {
    if (!bound) return;
    const cleanups = this.boundCleanups.get(bound);
    if (!cleanups) return;
    this.boundCleanups.delete(bound);
    for (const cleanup of cleanups) {
      cleanup();
    }
  }

  /**
   * Binds all properties of a component to an object of Angular Signals from its
   * `ComponentContext`, resolving data bindings through the `DataContext` directly.
   *
   * @deprecated Use {@link bindNode}. Hosts bind from the resolved `ComponentNode` via
   *   `bindNode(node)`. This path remains for elements that are given a `ComponentContext`
   *   without a node and will be removed in a future release.
   * @param context The ComponentContext containing the model and data context.
   * @return An object where each key corresponds to a component prop and its value is an Angular Signal.
   */
  bind(context: ComponentContext): Record<string, BoundProperty> {
    const props = context.componentModel.properties;
    const bound: Record<string, BoundProperty<unknown>> = {};
    const cleanups: Array<() => void> = [];
    const nestedUrls = new NestedUrlProperties(context, cleanups);
    const checksKey = isAtLeastVersion(
      context.dataContext.surface?.protocolVersion ??
        context.dataContext.surface?.defaultCatalog?.protocolVersion,
      '1.0',
    )
      ? '@checks'
      : 'checks';

    try {
      for (const key of Object.keys(props)) {
        const value = props[key];
        bound[key] = this.bindProperty(key, value, context, cleanups, nestedUrls);

        // Below v1.0 a component's check rules are `checks`; from v1.0 the
        // processor stores them under `@checks`, while any bare `checks` entry
        // is an ordinary custom component property.
        if (key === checksKey) {
          const checkProps = this.bindChecks(value, context, cleanups);
          bound['isValid'] = checkProps.isValid;
          bound['validationErrors'] = checkProps.validationErrors;
        }
      }
    } catch (err) {
      for (const cleanup of cleanups) {
        cleanup();
      }
      throw err;
    }

    if (cleanups.length > 0) {
      this.boundCleanups.set(bound, cleanups);
    }
    return bound;
  }

  private bindProperty(
    key: string,
    value: any,
    context: ComponentContext,
    cleanups: Array<() => void>,
    nestedUrls: NestedUrlProperties,
  ): BoundProperty<unknown> {
    const isChildListTemplate =
      value && typeof value === 'object' && 'componentId' in value && 'path' in value;
    const isBoundPath =
      value && typeof value === 'object' && 'path' in value && !('componentId' in value);

    const urlAnnotation = urlContextOfProperty(context, key);
    const urlContext = urlAnnotation === 'none' ? undefined : urlAnnotation;
    if (urlAnnotation === undefined && !['child', 'trigger', 'content', 'children'].includes(key)) {
      const nestedSignal = nestedUrls.signalFor(key);
      if (nestedSignal) {
        return {
          value: nestedSignal as AngularSignal<unknown>,
          raw: value,
          template: undefined,
          onUpdate: isBoundPath
            ? (newValue: unknown) => context.dataContext.set(value.path, newValue)
            : () => {},
        };
      }
    }

    const baseSignal = isChildListTemplate
      ? this.createChildListSignal(value, context, cleanups)
      : context.dataContext.resolveSignal(value);

    const {valueSignal: structuralSignal, template} = this.transformStructuralSignal(
      key,
      value,
      baseSignal,
      context,
    );

    if (structuralSignal?.unsubscribe) {
      cleanups.push(() => structuralSignal.unsubscribe!());
    }
    const valueSignal = urlContext
      ? this.filterUrlSignal(structuralSignal, key, urlContext, context)
      : structuralSignal;

    return {
      value: valueSignal as AngularSignal<unknown>,
      raw: value,
      template,
      onUpdate: isBoundPath
        ? (newValue: unknown) => context.dataContext.set(value.path, newValue)
        : () => {}, // No-op for non-bound values
    };
  }

  /**
   * Passes every value of a URL property through the surface's URL security policy, as
   * `GenericBinder` does on the `bindNode` path.
   */
  private filterUrlSignal(
    valueSignal: unknown,
    key: string,
    urlContext: UrlContext,
    context: ComponentContext,
  ) {
    assertAngularSignal(valueSignal);
    const filter = (value: unknown, propertyName: string): unknown => {
      if (value === undefined || value === null) return value;
      if (Array.isArray(value)) {
        const filtered: unknown[] = [];
        for (const item of value) {
          if (typeof item === 'string') {
            const allowed = context.sanitizeUrl(item, urlContext, {
              propertyName: `${propertyName}[]`,
            });
            if (allowed !== undefined) filtered.push(allowed);
          } else {
            filtered.push(filter(item, `${propertyName}[]`));
          }
        }
        return filtered;
      }
      if (typeof value !== 'string') return value;
      return context.sanitizeUrl(value, urlContext, {propertyName});
    };
    return computed(() => filter(valueSignal(), key));
  }

  private createChildListSignal(
    value: {componentId: string; path: string},
    context: ComponentContext,
    cleanups: Array<() => void>,
  ) {
    const listSig = context.dataContext.resolveSignal({path: value.path});
    if (listSig?.unsubscribe) {
      cleanups.push(() => listSig.unsubscribe!());
    }
    assertAngularSignal(listSig);

    const listContext = context.dataContext.nested(value.path);
    return computed(() => {
      const arr = listSig();
      const currentArr = Array.isArray(arr) ? arr : [];
      return currentArr.map((_, i) => ({
        id: value.componentId,
        basePath: listContext.nested(String(i)).path,
      }));
    });
  }

  private transformStructuralSignal(
    key: string,
    value: any,
    valueSignal: any,
    context: ComponentContext,
  ): {valueSignal: any; template: ComponentTemplate | undefined} {
    if (['child', 'trigger', 'content'].includes(key)) {
      assertAngularSignal(valueSignal);
      return {
        template: undefined,
        valueSignal: computed(() =>
          this.normalizeChildItem(valueSignal(), context.dataContext.path),
        ),
      };
    }

    if (key === 'children') {
      assertAngularSignal(valueSignal);
      const id = value?.componentId;
      const path = value?.path;
      const template = id && path ? {id, path} : undefined;
      return {
        template,
        valueSignal: computed(() => {
          const val = valueSignal();
          const arr = Array.isArray(val) ? val : [];
          return arr.map(item => this.normalizeChildItem(item, context.dataContext.path));
        }),
      };
    }

    return {valueSignal, template: undefined};
  }

  private normalizeChildItem(val: unknown, basePath: string): unknown {
    if (!val) return null;
    if (typeof val === 'object' && 'id' in val) {
      return val;
    }
    return {id: val, basePath};
  }

  private bindChecks(
    value: unknown,
    context: ComponentContext,
    cleanups: Array<() => void>,
  ): {isValid: BoundProperty<unknown>; validationErrors: BoundProperty<unknown>} {
    const checksArray = Array.isArray(value) ? value : [];

    const ruleResults = checksArray.map(rule => {
      const condition = rule.condition ?? rule;
      const message = rule.message ?? 'Validation failed';
      const conditionSig = context.dataContext.resolveSignal(condition);
      const messageSig = context.dataContext.resolveSignal(message);
      if (conditionSig?.unsubscribe) {
        cleanups.push(() => conditionSig.unsubscribe!());
      }
      if (messageSig?.unsubscribe) {
        cleanups.push(() => messageSig.unsubscribe!());
      }
      return {conditionSig, messageSig};
    });

    const isValidSignal = computed(() =>
      ruleResults.every(r => !this.evaluateCheckRule(r.conditionSig, r.messageSig).isBlockingError),
    );

    const validationErrorsSignal = computed(() => {
      const errors: string[] = [];
      for (const r of ruleResults) {
        const result = this.evaluateCheckRule(r.conditionSig, r.messageSig);
        if (result.isBlockingError) {
          errors.push(result.errorMessage);
        }
      }
      return errors;
    });

    return {
      isValid: {
        value: isValidSignal as AngularSignal<unknown>,
        raw: null,
        onUpdate: () => {},
      },
      validationErrors: {
        value: validationErrorsSignal as AngularSignal<unknown>,
        raw: null,
        onUpdate: () => {},
      },
    };
  }

  private evaluateCheckRule(
    conditionSig: unknown,
    messageSig: unknown,
  ): {isBlockingError: boolean; errorMessage: string} {
    assertAngularSignal(conditionSig);
    assertAngularSignal(messageSig);
    const rawResult = conditionSig();

    if (typeof rawResult === 'object' && rawResult !== null && 'valid' in rawResult) {
      const resObj = rawResult as Record<string, unknown>;
      const isValid = Boolean(resObj['valid']);
      const severity = typeof resObj['severity'] === 'string' ? resObj['severity'] : 'error';
      const dynamicMsg =
        typeof resObj['message'] === 'string' && resObj['message'] ? resObj['message'] : undefined;
      return {
        isBlockingError: !isValid && severity === 'error',
        errorMessage: dynamicMsg || (messageSig() as string) || 'Validation failed',
      };
    }

    const isValid = Boolean(rawResult);
    return {
      isBlockingError: !isValid,
      errorMessage: (messageSig() as string) || 'Validation failed',
    };
  }
}

/**
 * Resolves the properties whose schema marks URLs below the top level (for example
 * `items: z.array(z.object({thumbUrl: mediaUrl()}))`) through a `GenericBinder`, which applies
 * the surface's URL security policy to every marked value, as `bindNode(node)` does.
 */
class NestedUrlProperties {
  private binder?: GenericBinder<Record<string, unknown>>;
  private readonly schema: z.ZodTypeAny | undefined;
  private readonly behavior: BehaviorNode | undefined;

  constructor(
    private readonly context: ComponentContext,
    private readonly cleanups: Array<() => void>,
  ) {
    const {catalog, type} = context.componentModel;
    this.schema = catalog?.components.get(type)?.schema;
    this.behavior = this.schema ? scrapeComponentBehavior(this.schema) : undefined;
  }

  /** Returns a signal of the filtered value, or undefined when the property marks no nested URL. */
  signalFor(key: string) {
    const propertyBehavior = propertyBehaviorOf(this.behavior, key);
    if (!this.schema || !hasUrlContextInBehavior(propertyBehavior)) return undefined;
    // The binder disposes itself when its last listener unsubscribes.
    this.binder ??= new GenericBinder<Record<string, unknown>>(this.context, this.schema);
    const binder = this.binder;
    const valueSignal = signal<unknown>(binder.snapshot[key]);
    const subscription = binder.subscribe(props => setValue(valueSignal, props[key]));
    this.cleanups.push(() => subscription.unsubscribe());
    return valueSignal;
  }
}

function propertyBehaviorOf(
  behavior: BehaviorNode | undefined,
  key: string,
): BehaviorNode | undefined {
  if (behavior?.type !== 'OBJECT') return undefined;
  return Object.hasOwn(behavior.shape, key) ? behavior.shape[key] : behavior.catchall;
}

function hasUrlContextInBehavior(node: BehaviorNode | undefined): boolean {
  if (!node) return false;
  switch (node.type) {
    case 'DYNAMIC':
    case 'STATIC':
      return node.urlContext !== undefined && node.urlContext !== 'none';
    case 'ARRAY':
      return (
        (node.urlContext !== undefined && node.urlContext !== 'none') ||
        hasUrlContextInBehavior(node.element)
      );
    case 'OBJECT':
      return (
        hasUrlContextInBehavior(node.catchall) ||
        Object.values(node.shape).some(hasUrlContextInBehavior)
      );
    default:
      return false;
  }
}

/**
 * Returns the URL context of a top-level property, with the precedence `GenericBinder` uses: the
 * host's `UrlSecurityPolicy.urlProperties`, then the schema's mark (see `mediaUrl()`).
 */
function urlContextOfProperty(
  context: ComponentContext,
  key: string,
): UrlContext | 'none' | undefined {
  const {catalog, type} = context.componentModel;
  if (!catalog) return undefined;
  const lookup = (map: UrlPropertyMap | undefined) => {
    const properties = map && Object.hasOwn(map, catalog.id) ? map[catalog.id] : undefined;
    const component = properties && Object.hasOwn(properties, type) ? properties[type] : undefined;
    return component && Object.hasOwn(component, key) ? component[key] : undefined;
  };
  const rootSchema = catalog.components.get(type)?.schema;
  const node = rootSchema
    ? propertyBehaviorOf(scrapeComponentBehavior(rootSchema), key)
    : undefined;
  const schemaContext =
    node && (node.type === 'DYNAMIC' || node.type === 'STATIC' || node.type === 'ARRAY')
      ? node.urlContext
      : undefined;
  const hostAnnotation = lookup(context.dataContext.surface?.urlSecurityPolicy?.urlProperties);
  // Host urlProperties can add or tighten checks, but never downgrade a schema's URL mark to 'none'.
  if (hostAnnotation === 'none' && schemaContext && schemaContext !== 'none') {
    return schemaContext;
  }
  return hostAnnotation ?? schemaContext;
}

function toChild(node: ComponentNode): Child {
  return {id: node.componentId, basePath: node.dataPath, node};
}

function isChildListTemplateObject(value: unknown): value is {componentId: string; path?: string} {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    Object.hasOwn(value, 'componentId') &&
    Object.hasOwn(value, 'path')
  );
}

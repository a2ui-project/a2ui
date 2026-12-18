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

import {sanitizeMediaUrl} from '@a2ui/web_core';
import {
  computed,
  effect,
  getValue,
  peekValue,
  setValue,
  type Signal,
  signal,
} from '@a2ui/web_core/reactivity';
import {
  type ComponentNode,
  isComponentNode,
  isWritable,
  ResolvedBinding,
} from '@a2ui/web_core/resolution';
import {
  type A2uiWebComponentElement,
  type AccessibilityTargets,
  bindHostAccessibility,
  type CheckableResolvedProps,
  createAccessibilityTargets,
  dispatchA2uiElementConnected,
  isWebComponentImplementation,
  registerUniversalElement,
  type WebComponentImplementation,
} from '@a2ui/web_core/universal/host';

import {injectFoundationStyles} from '../styles/inject.js';
import {resolveColorCss, resolvePairedForegroundCss, resolveShapeCss} from '../styles/tokens.js';

/**
 * Generates a collision-free reconciliation key for repeated option lists
 * when multiple options share the same `value` string.
 */
export function disambiguateKey(base: string, counts: Map<string, number>): string {
  let n = counts.get(base) ?? 0;
  let candidate = n === 0 ? base : `${base}#${n}`;
  while (counts.has(candidate)) {
    n++;
    candidate = `${base}#${n}`;
  }
  counts.set(base, n + 1);
  if (candidate !== base) {
    counts.set(candidate, 1);
  }
  return candidate;
}

function hasAsciiControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

/**
 * Validates an image URL for `<img src>`, rejecting ASCII control characters,
 * delegating to `@a2ui/web_core`'s `sanitizeMediaUrl`, and restricting `data:`
 * URLs to non-SVG `image/*` payloads with a concrete media subtype.
 */
export function sanitizeImageUrl(url: unknown): string | undefined {
  if (typeof url !== 'string' || hasAsciiControlChar(url)) {
    return undefined;
  }
  const safe = sanitizeMediaUrl(url);
  if (!safe || hasAsciiControlChar(safe)) {
    return undefined;
  }
  let parsed: URL;
  try {
    parsed = new URL(safe, 'https://example.invalid/');
  } catch {
    return undefined;
  }
  if (parsed.protocol === 'data:') {
    if (
      !/^image\/[a-z0-9.+-]+[,;]/i.test(parsed.pathname) ||
      /^image\/svg\+xml[,;]/i.test(parsed.pathname) ||
      !parsed.pathname.includes(',')
    ) {
      return undefined;
    }
    return parsed.href;
  }
  return safe;
}

let fallbackDomSeq = 0;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object') {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function unwrapResolvedValue(value: unknown, seen = new WeakSet<object>()): unknown {
  if (isComponentNode(value)) {
    return value;
  }
  if (value instanceof ResolvedBinding) {
    return unwrapResolvedValue(value.value, seen);
  }
  if (Array.isArray(value)) {
    if (seen.has(value)) {
      return [];
    }
    seen.add(value);
    const out = value.map(item => unwrapResolvedValue(item, seen));
    seen.delete(value);
    return out;
  }
  if (isPlainObject(value)) {
    if (seen.has(value)) {
      return {};
    }
    seen.add(value);
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = unwrapResolvedValue(v, seen);
    }
    seen.delete(value);
    return out;
  }
  return value;
}

function unwrapNodeProps(props: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(props)) {
    out[key] = unwrapResolvedValue(val);
  }
  return out;
}

/**
 * Creates a `ComponentNode`-typed view over `boundNode` with overridden `props`
 * so Closure Compiler `--disambiguate_properties` renames `props` consistently
 * with `ComponentNode.props` when passed to `bindHostAccessibility`.
 */
function createA11yNode(boundNode: ComponentNode, props: ComponentNode['props']): ComponentNode {
  return {
    get instanceId() {
      return boundNode.instanceId;
    },
    get id() {
      return boundNode.id;
    },
    get componentId() {
      return boundNode.componentId;
    },
    get type() {
      return boundNode.type;
    },
    get dataPath() {
      return boundNode.dataPath;
    },
    get impl() {
      return boundNode.impl;
    },
    get context() {
      return boundNode.context;
    },
    get state() {
      return boundNode.state;
    },
    props,
    get metadata() {
      return boundNode.metadata;
    },
    get onDestroyed() {
      return boundNode.onDestroyed;
    },
    get disposed() {
      return boundNode.disposed;
    },
    get isPlaceholder() {
      return boundNode.isPlaceholder;
    },
    addCleanup(cleanup: () => void) {
      boundNode.addCleanup(cleanup);
    },
    toJSON() {
      return boundNode.toJSON();
    },
  };
}

const BaseHtmlElement: typeof HTMLElement =
  typeof globalThis.HTMLElement === 'function'
    ? globalThis.HTMLElement
    : (class {} as unknown as typeof HTMLElement);

/**
 * Base class for Light DOM custom elements implementing the A2UI Foundation Catalog.
 *
 * Implementation detail: exported without `@internal` so package declarations
 * remain valid when referenced by concrete Foundation component elements.
 */
export abstract class A2uiFoundationElement<
  Props extends Record<string, unknown> = Record<string, unknown>,
>
  extends BaseHtmlElement
  implements A2uiWebComponentElement
{
  private _node?: ComponentNode;
  private _stopNodeEffect?: () => void;
  private _stopHostA11y?: () => void;
  private _fallbackDomId?: string;
  private _lastVisible = true;
  private _latestProps: Props = {} as Props;
  private _extraErrorText?: Signal<string | undefined>;
  private _a11yTarget: Element | null = null;
  private _accessibilityTargets?: AccessibilityTargets;

  /** Document-unique ID prefix for internal ARIA associations across surfaces and repeated items. */
  protected get domId(): string {
    if (!this._fallbackDomId) {
      const rawId = this._node?.instanceId ?? this._node?.id;
      const safe = rawId ? rawId.replace(/[^A-Za-z0-9_-]+/g, '-').slice(0, 48) : 'el';
      this._fallbackDomId = `a2ui-f-${++fallbackDomSeq}-${safe}`;
    }
    return this._fallbackDomId;
  }

  /**
   * Resolved component node assigned by the host renderer (`NodeResolver` path).
   */
  get node(): ComponentNode | undefined {
    return this._node;
  }

  set node(value: ComponentNode | undefined) {
    if (this._node === value) {
      return;
    }
    this._node = value;
    this.teardownBindings();
    this.removeAttribute('data-invalid');
    if (value === undefined) {
      this.hidden = false;
      this._lastVisible = true;
      if (this.style.flex) {
        this.style.flex = '';
      }
      return;
    }
    if (this.isConnected) {
      this.setupBindings();
    }
  }

  connectedCallback(): void {
    const root = typeof this.getRootNode === 'function' ? this.getRootNode() : this.ownerDocument;
    injectFoundationStyles(root).catch((err: unknown) => {
      console.warn('[a2ui/catalog-foundation] Failed to load fallback styles:', err);
    });
    this.setupBindings();
  }

  disconnectedCallback(): void {
    this.teardownBindings();
  }

  /**
   * Subclasses implement this to update Light DOM from the latest resolved props.
   */
  protected abstract renderProps(props: Props): void;

  /**
   * Returns whether a component property was explicitly provided on the node or
   * component model (including a data binding whose target is currently unset).
   */
  protected hasProp(key: string): boolean {
    const ctx = this._node?.context;
    if (ctx) {
      return ctx.componentModel.properties[key] !== undefined;
    }
    return this._latestProps[key] !== undefined;
  }

  /**
   * Updates a two-way bound property in the surface data model if writable.
   */
  protected setProp(key: string, value: unknown): void {
    if (!this._node) {
      return;
    }
    const raw = peekValue(this._node.props)[key];
    if (raw instanceof ResolvedBinding && isWritable(raw)) {
      raw.set(value);
    }
  }

  /**
   * Invokes an action closure resolved on `props`.
   */
  protected dispatchAction(action: unknown): void {
    if (typeof action === 'function') {
      void (action as () => void | Promise<void>)();
    }
  }

  /**
   * Returns the current resolved properties snapshot.
   */
  protected get currentProps(): Props {
    return this._latestProps;
  }

  /**
   * Optional lifecycle hook invoked whenever `visible` toggles.
   */
  protected onVisibilityChange(_visible: boolean): void {}

  /**
   * Optional lifecycle hook invoked when active bindings are torn down
   * (on disconnect, node reassignment, or `node = undefined`).
   */
  protected onTeardown(): void {}

  /**
   * Resolves `@accessibility` attributes from v1.0 resolved props.
   */
  protected resolveAccessibility(
    props: Record<string, unknown>,
  ): {label?: string; description?: string; hidden?: boolean} | undefined {
    const rawAt = props['@accessibility'];
    if (rawAt && typeof rawAt === 'object' && !Array.isArray(rawAt)) {
      const rec = rawAt as Record<string, unknown>;
      return {
        label: typeof rec['label'] === 'string' ? rec['label'] : undefined,
        description: typeof rec['description'] === 'string' ? rec['description'] : undefined,
        hidden: typeof rec['hidden'] === 'boolean' ? rec['hidden'] : undefined,
      };
    }
    return undefined;
  }

  /**
   * Updates host visibility (`visible`) and flex weight (`weight`) before calling `renderProps`.
   */
  private applyAndRender(props: Props): void {
    this._latestProps = props;
    const isVisible = props['visible'] !== false;
    this.hidden = !isVisible;
    if (isVisible !== this._lastVisible) {
      this._lastVisible = isVisible;
      this.onVisibilityChange(isVisible);
    }

    const weight = props['weight'];
    if (typeof weight === 'number' && Number.isFinite(weight)) {
      this.style.flex = String(weight);
    } else if (this.style.flex) {
      this.style.flex = '';
    }

    if (!isVisible) {
      return;
    }
    this.renderProps(props);
  }

  private setupBindings(): void {
    this.teardownBindings();

    if (this._node) {
      const boundNode = this._node;
      const accessibilityTargets = createAccessibilityTargets();
      if (this._a11yTarget !== null) {
        setValue(accessibilityTargets.target, this._a11yTarget);
      }
      this._accessibilityTargets = accessibilityTargets;
      const extraErrorText = signal<string | undefined>(undefined);
      this._extraErrorText = extraErrorText;
      const a11yProps = computed(() => {
        const rawProps = getValue(boundNode.props);
        const extra = getValue(extraErrorText);
        if (!extra) {
          return rawProps;
        }
        const existingErrors = rawProps['validationErrors'];
        const unwrappedErrors =
          existingErrors instanceof ResolvedBinding ? existingErrors.value : existingErrors;
        const errorsList = Array.isArray(unwrappedErrors) ? [...unwrappedErrors] : [];
        if (!errorsList.includes(extra)) {
          errorsList.push(extra);
        }
        return {
          ...rawProps,
          // Quoted to prevent property renaming during minification; read via bracket notation in hostAccessibilityState.
          'isValid': false,
          'validationErrors': errorsList,
        };
      });
      const a11yNode = createA11yNode(boundNode, a11yProps);
      this._stopHostA11y = bindHostAccessibility(this, a11yNode, accessibilityTargets);
      this._stopNodeEffect = effect(() => {
        const rawProps = getValue(boundNode.props);
        const unwrapped = unwrapNodeProps(rawProps) as Props;
        this.applyAndRender(unwrapped);
      });
      if (this.isConnected) {
        dispatchA2uiElementConnected(this);
      }
    }
  }

  private teardownBindings(): void {
    this._stopNodeEffect?.();
    this._stopNodeEffect = undefined;
    this._stopHostA11y?.();
    this._stopHostA11y = undefined;
    this._extraErrorText = undefined;
    if (this._accessibilityTargets) {
      if (peekValue(this._accessibilityTargets.errors) !== null) {
        setValue(this._accessibilityTargets.errors, null);
      }
      this._accessibilityTargets = undefined;
    }
    this._latestProps = {} as Props;
    this.onTeardown();
  }

  /**
   * Reconciles a single child slot into `container`, preserving the existing
   * element instance when the tag name and instance ID match.
   */
  protected reconcileChildSlot(container: Element, childValue: unknown): void {
    const items = childValue === undefined || childValue === null ? [] : [childValue];
    this.reconcileChildList(container, items);
  }

  /**
   * Reconciles an array of resolved `ComponentNode`s into `container` in place
   * so child inputs keep focus and internal state across reactive updates.
   */
  protected reconcileChildList(container: Element, childrenValue: unknown): void {
    const rawList = Array.isArray(childrenValue) ? childrenValue : [];
    const nodes: ComponentNode[] = [];

    for (const item of rawList) {
      if (isComponentNode(item) && !item.isPlaceholder && !item.disposed && item.context) {
        nodes.push(item);
      }
    }

    const existingByInstance = new Map<string, A2uiWebComponentElement>();
    for (const child of Array.from(container.children)) {
      const key = child.getAttribute('data-a2ui-instance-id');
      if (key) {
        existingByInstance.set(key, child as A2uiWebComponentElement);
      }
    }

    const desiredElements: A2uiWebComponentElement[] = [];

    for (const childNode of nodes) {
      const impl = childNode.impl as Partial<WebComponentImplementation> | undefined;
      if (!impl?.tagName) {
        continue;
      }
      if (isWebComponentImplementation(impl)) {
        registerUniversalElement(impl);
      }

      const tagLower = impl.tagName.toLowerCase();
      let el = existingByInstance.get(childNode.instanceId);
      if (!el || el.tagName.toLowerCase() !== tagLower) {
        el = this.ownerDocument.createElement(impl.tagName) as A2uiWebComponentElement;
        el.setAttribute('data-a2ui-instance-id', childNode.instanceId);
      } else {
        existingByInstance.delete(childNode.instanceId);
      }

      el.setAttribute('data-a2ui-id', childNode.componentId);
      el.node = childNode;
      desiredElements.push(el);
    }

    // Remove stale children not in desiredElements.
    const desiredSet = new Set<Element>(desiredElements);
    for (const child of Array.from(container.children)) {
      if (!desiredSet.has(child)) {
        child.remove();
      }
    }

    // Reorder / insert desired elements with minimal DOM churn.
    for (let i = 0; i < desiredElements.length; i++) {
      const el = desiredElements[i];
      const currentAtIdx = container.children[i];
      if (currentAtIdx !== el) {
        container.insertBefore(el, currentAtIdx ?? null);
        // `A2uiFoundationElement.connectedCallback` dispatches connected itself upon insertion;
        // only dispatch explicitly for non-Foundation custom elements once connected.
        if (el.isConnected && !(el instanceof A2uiFoundationElement)) {
          dispatchA2uiElementConnected(el);
        }
      }
    }
  }

  /**
   * Applies a `ColorValue` CSS variable (and optional paired foreground variable)
   * onto `el`, clearing stale custom properties when omitted or switched to a
   * `CustomColor` without a paired role.
   */
  protected applyColorVars(
    el: HTMLElement,
    bgVar: string,
    colorValue: unknown,
    fgVar?: string,
    explicitFgValue?: unknown,
  ): {bg?: string; fg?: string} {
    const bg = resolveColorCss(colorValue);
    if (bg) {
      el.style.setProperty(bgVar, bg);
    } else {
      el.style.removeProperty(bgVar);
    }

    let fg: string | undefined;
    if (fgVar) {
      fg = resolveColorCss(explicitFgValue) ?? resolvePairedForegroundCss(colorValue);
      if (fg) {
        el.style.setProperty(fgVar, fg);
      } else {
        el.style.removeProperty(fgVar);
      }
    }
    return {bg, fg};
  }

  /**
   * Applies or clears a `ShapeToken` CSS border-radius custom property on `el`.
   */
  protected applyShapeVar(
    el: HTMLElement,
    shapeVar: string,
    shapeValue: unknown,
  ): string | undefined {
    const shape = resolveShapeCss(shapeValue);
    if (shape) {
      el.style.setProperty(shapeVar, shape);
    } else {
      el.style.removeProperty(shapeVar);
    }
    return shape;
  }

  /**
   * Sets `aria-labelledby` on `el` only when a visible label/title exists and
   * `@accessibility.label` is not explicitly overriding the accessible name.
   */
  protected applyAriaLabelledBy(
    el: Element,
    labelId: string,
    hasVisibleLabel: boolean,
    props: Record<string, unknown>,
  ): void {
    const explicitLabel = this.resolveAccessibility(props)?.label;
    if (hasVisibleLabel && !explicitLabel) {
      el.setAttribute('aria-labelledby', labelId);
    } else {
      el.removeAttribute('aria-labelledby');
    }
  }

  /**
   * Renders or clears checkable validation errors in `errorSlot`, updates host
   * `data-invalid` state, and coordinates component-only `extraErrorText` ARIA
   * attributes so `HostAccessibility` never strips them when `@checks` clears.
   */
  protected syncValidationErrors(
    errorSlot: HTMLElement,
    props: CheckableResolvedProps,
    extraErrorText?: string,
  ): boolean {
    const propsRecord = props as unknown as Record<string, unknown>;
    const rawErrors = propsRecord['validationErrors'];
    const checkErrors =
      propsRecord['isValid'] === false && Array.isArray(rawErrors)
        ? rawErrors.filter((msg): msg is string => typeof msg === 'string')
        : [];
    const messages = [...checkErrors];
    if (extraErrorText && !messages.includes(extraErrorText)) {
      messages.push(extraErrorText);
    }

    const errorId = `${this.domId}-error`;
    errorSlot.id = errorId;
    const isInvalid = messages.length > 0;
    this.toggleAttribute('data-invalid', isInvalid);

    if (isInvalid) {
      errorSlot.hidden = false;
      errorSlot.replaceChildren(
        ...messages.map(msg => {
          const line = this.ownerDocument.createElement('div');
          line.textContent = msg;
          return line;
        }),
      );
      if (this._accessibilityTargets) {
        setValue(this._accessibilityTargets.errors, errorSlot);
      }
    } else {
      errorSlot.hidden = true;
      errorSlot.replaceChildren();
      if (this._accessibilityTargets) {
        setValue(this._accessibilityTargets.errors, null);
      }
    }

    if (this._extraErrorText) {
      // Feed `extraErrorText` into the computed props observed by `bindHostAccessibility`
      // so `HostAccessibility` owns `aria-invalid` and `aria-describedby` without racing
      // async effect flushes when `@checks` transitions `isValid: false -> true`.
      setValue(this._extraErrorText, extraErrorText || undefined);
    }

    return isInvalid;
  }

  /**
   * Marks the primary interactive target for host accessibility attributes.
   */
  protected setAccessibilityTarget(el: Element | null): void {
    this._a11yTarget = el;
    if (this._accessibilityTargets) {
      setValue(this._accessibilityTargets.target, el);
    }
  }
}

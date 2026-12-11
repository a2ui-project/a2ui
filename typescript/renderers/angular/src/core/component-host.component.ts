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

import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  Type,
  computed,
  inject,
  input,
  effect,
  reflectComponentType,
  signal,
  untracked,
  NgZone,
} from '@angular/core';
import {NgComponentOutlet} from '@angular/common';
import {
  type A2uiMetadata,
  ComponentContext,
  type ComponentNode,
  type MarkdownRenderer as MarkdownRendererFn,
  ResolvedBinding,
  SurfaceModel,
  Subscription,
  effect as webCoreEffect,
  getValue,
  isComponentNode,
} from '@a2ui/web_core';
import {Context} from '@a2ui/web_core/catalogs/basic/v1';
import {
  A2UI_ELEMENT_CONNECTED_EVENT,
  bindHostAccessibility,
  dispatchA2uiElementConnected,
  isWebComponentImplementation,
  registerUniversalElement,
  type A2uiWebComponentElement,
  type WebComponentImplementation,
} from '@a2ui/web_core/universal';
import {A2UI_ACCESSIBILITY_TARGETS, provideAccessibilityTargets} from './accessibility';
import {A2uiRendererService} from './a2ui-renderer.service';
import {Child, ComponentBinder} from './component-binder.service';
import {MarkdownRenderer} from './markdown';
import {SurfaceNodeResolver} from './surface-node-resolver.service';
import {BoundProperty} from './types';

import {registerUniversalHostInjector} from '../catalog/angular_wc_host';
import {isAngularComponentImplementation} from '../catalog/is_angular_component_implementation';
import {isAngularWcHostImplementation} from '../catalog/to_web_component';
import type {AngularCatalog, AngularComponentImplementation} from '../catalog/types';
import {UniversalOnlyComponent} from '../catalog/universal_only.component';
import {CatalogComponentInstance} from './catalog_component_instance';

interface UniversalComponentHostElement extends HTMLElement {
  node?: ComponentNode;
  /** @deprecated Assign `node` instead. */
  context?: ComponentContext;
  injector?: Injector;
}

/**
 * Structural shape of `@lit/context`'s `ContextRequestEvent`.
 * Properties are accessed via dot notation to match `@lit/context`'s own property names under
 * Closure Compiler renaming.
 */
interface LitContextRequestEvent extends Event {
  readonly context?: unknown;
  readonly callback?: (value: unknown, unsubscribe?: () => void) => void;
}

/**
 * Connected events a `ComponentHostComponent` already handed to `onElementConnected`.
 * Ancestor hosts skip these instead of stopping propagation, so other listeners still see them.
 */
const handledConnectedEvents = new WeakSet<Event>();

/** The key of the component to render: an ID string or a {@link Child} reference. */
export type ComponentKey = string | Child;

type AngularNode = ComponentNode<AngularComponentImplementation>;

/**
 * Finds the node for `componentId` at `dataPath` in the tree below `value`.
 *
 * Reads child props with `getValue`, so a reactive context that calls this
 * re-runs when any visited node's props change.
 */
function findNodeInTree(
  value: unknown,
  componentId: string,
  dataPath: string,
): AngularNode | undefined {
  if (isComponentNode(value)) {
    if (value.componentId === componentId && value.dataPath === dataPath && !value.isPlaceholder) {
      return value as AngularNode;
    }
    return findNodeInList(Object.values(getValue(value.props)), componentId, dataPath);
  }
  if (value instanceof ResolvedBinding) {
    return findNodeInTree(value.value, componentId, dataPath);
  }
  if (Array.isArray(value)) {
    return findNodeInList(value, componentId, dataPath);
  }
  if (value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    return findNodeInList(Object.values(value), componentId, dataPath);
  }
  return undefined;
}

function findNodeInList(
  items: unknown[],
  componentId: string,
  dataPath: string,
): AngularNode | undefined {
  for (const item of items) {
    const found = findNodeInTree(item, componentId, dataPath);
    if (found) return found;
  }
  return undefined;
}

/**
 * Dynamically renders an A2UI component as defined in the current surface model.
 *
 * This component acts as a bridge between the A2UI surface model and UI components.
 * It can render both native Angular `@Component` implementations (via `NgComponentOutlet`)
 * and universal W3C Web Components (by instantiating and appending the custom element tag).
 *
 * The component to render is the resolved `ComponentNode` for `componentKey`: a
 * {@link Child} reference produced by a parent's bound props carries its node
 * directly, while a bare id (or a child reference without a node) is resolved from
 * the surface's `NodeResolver` root tree and tracked until it appears.
 *
 * Usually, you'll use the higher-level {@link SurfaceComponent} which automatically
 * sets up a host for the 'root' component.
 */
@Component({
  selector: 'a2ui-v09-component-host',
  imports: [NgComponentOutlet],
  // The Angular component this host mounts marks its elements in these.
  providers: [provideAccessibilityTargets()],
  host: {
    style: 'display: contents;',
    // Marks a host that renders nothing (its component has not resolved), so a container that
    // wraps each child in an item element can hide that item too.
    '[attr.data-a2ui-empty]': 'componentType() || hasWebComponent() ? null : ""',
  },
  // The quotes around the input keys passed to *ngComponentOutlet are critical to survive Closure
  // minification. Prettier keeps them (`quoteProps: "preserve"` in the root `.prettierrc`).
  template: `
    @if (componentType()) {
      <ng-container *ngComponentOutlet="componentType()!; inputs: componentInputs()"></ng-container>
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ComponentHostComponent {
  /** The key of the component to render, either an ID string or a child reference. Defaults to 'root'. */
  componentKey = input<ComponentKey>('root');

  /** The unique identifier of the surface this component belongs to. */
  surfaceId = input.required<string>();

  private readonly elementRef = inject(ElementRef<HTMLElement>);
  private readonly rendererService = inject(A2uiRendererService);
  private readonly binder = inject(ComponentBinder);
  private readonly destroyRef = inject(DestroyRef);
  private readonly ngZone = inject(NgZone);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly injector = inject(Injector);
  private readonly sharedResolver = inject(SurfaceNodeResolver, {optional: true});
  private readonly accessibilityTargets = inject(A2UI_ACCESSIBILITY_TARGETS, {self: true});
  private readonly markdownRenderer = inject(MarkdownRenderer, {optional: true});
  private readonly markdownRendererFn: MarkdownRendererFn | undefined = this.markdownRenderer
    ? (markdown, options) => this.markdownRenderer!.render(markdown, options)
    : undefined;
  private ownResolver?: SurfaceNodeResolver;

  protected readonly componentType = signal<Type<CatalogComponentInstance> | null>(null);
  protected readonly hasWebComponent = signal(false);
  protected readonly props = signal<Record<string, BoundProperty>>({});
  protected readonly metadata = signal<A2uiMetadata | undefined>(undefined);
  protected readonly acceptsMetadata = computed(() => {
    const type = this.componentType();
    if (!type) return false;
    const mirror = reflectComponentType(type);
    return mirror?.inputs.some(i => i.templateName === 'metadata') ?? false;
  });
  protected readonly componentInputs = computed<Record<string, unknown>>(() => {
    // prettier-ignore
    const inputs: Record<string, unknown> = {
      // Quoted to prevent property renaming under Closure Compiler.
      'props': this.props(),
      'surfaceId': this.surfaceId(),
      'componentId': this.resolvedComponentId,
      'dataContextPath': this.resolvedDataContextPath,
    };
    if (this.acceptsMetadata()) {
      inputs['metadata'] = this.metadata();
    }
    return inputs;
  });
  /** Bumped when a surface that was missing is created, so the setup effect re-runs. */
  private readonly surfaceRetry = signal(0);
  private currentBoundProps?: Record<string, BoundProperty>;
  private resolvedNode?: AngularNode;
  private activeSurface?: SurfaceModel<AngularComponentImplementation>;
  private mountedWcEl: UniversalComponentHostElement | null = null;

  protected resolvedComponentId: string = '';
  protected resolvedDataContextPath: string = '/';

  private stopProps?: () => void;
  private stopMetadata?: () => void;
  private surfaceSub?: Subscription;
  private stopAccessibility?: () => void;

  constructor() {
    registerUniversalHostInjector(this.elementRef.nativeElement, this.injector);
    this.elementRef.nativeElement.addEventListener(
      A2UI_ELEMENT_CONNECTED_EVENT,
      this.onElementConnected,
    );
    if (this.markdownRendererFn) {
      this.elementRef.nativeElement.addEventListener('context-request', this.onContextRequest);
    }

    effect(() => {
      const key = this.componentKey();
      const surfaceId = this.surfaceId();
      this.surfaceRetry();
      if (!key || !surfaceId) return;

      const surface = untracked(() => this.rendererService.surfaceGroup?.getSurface(surfaceId));
      if (!surface) {
        untracked(() => this.waitForSurface(surfaceId));
        return;
      }
      const {id, basePath} = parseKey(key);
      // Tracked: re-runs when the resolved node for this key changes.
      const node = this.resolveNode(surface, key, id, basePath);
      untracked(() => this.mount(surface, node, id, basePath));
    });

    this.destroyRef.onDestroy(() => {
      registerUniversalHostInjector(this.elementRef.nativeElement, undefined);
      this.elementRef.nativeElement.removeEventListener(
        A2UI_ELEMENT_CONNECTED_EVENT,
        this.onElementConnected,
      );
      if (this.markdownRendererFn) {
        this.elementRef.nativeElement.removeEventListener('context-request', this.onContextRequest);
      }
      this.resetState();
      this.ownResolver?.ngOnDestroy();
      this.ownResolver = undefined;
    });
  }

  /**
   * Hands a universal element that connected below this host to its catalog entry's
   * `onElementConnected` callback. The nearest host marks the event as handled, so ancestor
   * hosts skip it while other listeners above can still observe it.
   */
  private readonly onElementConnected = (event: Event): void => {
    if (handledConnectedEvents.has(event)) return;
    // The event is composed, so `event.target` is retargeted to the outermost shadow host
    // in this tree. The first entry of the composed path is the element that dispatched it.
    const element = event.composedPath()[0] as A2uiWebComponentElement | undefined;
    const context = element?.context ?? element?.node?.context;
    const componentModel = context?.componentModel;
    if (!element || !context || !componentModel) return;
    handledConnectedEvents.add(event);
    const catalog = componentModel.catalog as AngularCatalog;
    const entry = catalog?.components?.get(componentModel.type);
    entry?.onElementConnected?.(element, context, this.injector);
  };

  /**
   * Answers Lit `context-request` events for `Context.markdown` using this host's Angular DI
   * `MarkdownRenderer`, scoping markdown rendering to the component tree without mutating
   * `@a2ui/web_core`'s global singleton.
   */
  private readonly onContextRequest = (event: Event): void => {
    const request = event as LitContextRequestEvent;
    if (
      request.context !== Context.markdown ||
      typeof request.callback !== 'function' ||
      !this.markdownRendererFn
    ) {
      return;
    }
    event.stopPropagation();
    request.callback(this.markdownRendererFn);
  };

  private waitForSurface(surfaceId: string): void {
    this.resetState();
    console.warn(`Surface ${surfaceId} not found. Waiting for it...`);
    this.surfaceSub?.unsubscribe();
    let unsubscribed = false;
    const sub = this.rendererService.surfaceGroup?.onSurfaceCreated?.subscribe(s => {
      if (s.id === surfaceId) {
        unsubscribed = true;
        if (this.surfaceSub) {
          this.surfaceSub.unsubscribe();
          this.surfaceSub = undefined;
        }
        this.ngZone.run(() => this.surfaceRetry.update(n => n + 1));
      }
    });
    if (sub) {
      this.surfaceSub = sub;
      if (unsubscribed) {
        this.surfaceSub.unsubscribe();
        this.surfaceSub = undefined;
      }
    }
  }

  private resolverFor(surface: SurfaceModel<AngularComponentImplementation>) {
    if (this.sharedResolver) {
      return this.sharedResolver.resolverFor(surface);
    }
    this.ownResolver ??= new SurfaceNodeResolver();
    return this.ownResolver.resolverFor(surface);
  }

  /**
   * Resolves the node to render. A child reference that already carries its node is
   * used as is; otherwise the node is looked up from the surface root (tracked).
   */
  private resolveNode(
    surface: SurfaceModel<AngularComponentImplementation>,
    key: ComponentKey,
    id: string,
    basePath: string,
  ): AngularNode | undefined {
    if (typeof key === 'object' && key.node) {
      return key.node as AngularNode;
    }
    const root = getValue(this.resolverFor(surface).rootNode);
    if (!root) return undefined;
    if (root.componentId === id && root.dataPath === basePath) {
      return root;
    }
    return findNodeInTree(root, id, basePath) ?? (root.componentId === id ? root : undefined);
  }

  private mount(
    surface: SurfaceModel<AngularComponentImplementation>,
    node: AngularNode | undefined,
    id: string,
    basePath: string,
  ): void {
    if (node && node === this.resolvedNode && surface === this.activeSurface) {
      return;
    }
    this.resetState();
    this.activeSurface = surface;
    this.resolvedComponentId = id;
    this.resolvedDataContextPath = basePath;

    if (!node || node.isPlaceholder || !node.impl || !node.context) {
      this.reportUnresolved(surface, node, id);
      return;
    }
    this.resolvedNode = node;
    this.resolvedDataContextPath = node.dataPath;

    // Entries backed by a universal Web Component (such as the basic catalog) mount as that
    // Custom Element; Angular-backed entries whose `element` is an `AngularWcHost` adapter mount
    // natively via `NgComponentOutlet` here and use `AngularWcHost` only when rendered inside a
    // universal container.
    if (isWebComponentImplementation(node.impl) && !isAngularWcHostImplementation(node.impl)) {
      this.setupWebComponent(node.impl, node);
    } else if (isAngularComponentImplementation(node.impl)) {
      this.setupAngularComponent(node.impl.component, node);
    } else {
      console.error(
        `Component "${id}" (type "${node.type}") has neither a universal Web Component nor an Angular component.`,
      );
    }
  }

  private reportUnresolved(
    surface: SurfaceModel<AngularComponentImplementation>,
    node: AngularNode | undefined,
    id: string,
  ): void {
    if (node?.state === 'unknown-type') {
      const catalog =
        surface.componentsModel.get(id)?.catalog ?? surface.defaultCatalog ?? surface.catalog;
      console.error(`Component type "${node.type}" not found in catalog "${catalog?.id}"`);
      return;
    }
    if (node?.state === 'cyclic') {
      console.error(`Component ${id} references one of its own ancestors in surface ${surface.id}`);
      return;
    }
    console.warn(`Component ${id} not found in surface ${surface.id}. Waiting for it...`);
  }

  private setupAngularComponent(
    componentClass: Type<CatalogComponentInstance>,
    node: AngularNode,
  ): void {
    this.componentType.set(componentClass);
    // Set here rather than in a host binding so it changes in step with the mounted element. A
    // mounted Web Component carries the id itself, and the placeholder renders nothing.
    if (componentClass !== UniversalOnlyComponent) {
      this.elementRef.nativeElement.setAttribute('data-a2ui-id', node.componentId);
    }
    this.updateProps();
    this.metadata.set(getValue(node.metadata));
    // A Web Component applies its own accessibility attributes; an Angular
    // component gets them on this host.
    this.stopAccessibility = bindHostAccessibility(
      this.elementRef.nativeElement,
      node,
      this.accessibilityTargets,
    );

    let lastProps = getValue(node.props);
    this.stopProps = webCoreEffect(() => {
      const nextProps = getValue(node.props);
      if (nextProps === lastProps) return;
      lastProps = nextProps;
      this.ngZone.run(() => {
        if (this.hasSameBoundKeys(nextProps, node.context?.componentModel.properties)) {
          this.cdr.markForCheck();
        } else {
          this.updateProps();
        }
      });
    });
    let lastMeta = getValue(node.metadata);
    this.stopMetadata = webCoreEffect(() => {
      const nextMeta = getValue(node.metadata);
      if (nextMeta === lastMeta) return;
      lastMeta = nextMeta;
      this.ngZone.run(() => {
        this.metadata.set(nextMeta);
        this.cdr.markForCheck();
      });
    });
  }

  /** Re-binds the props of the mounted Angular component and schedules change detection. */
  private updateProps(): void {
    if (!this.resolvedNode) return;
    if (this.currentBoundProps) {
      this.binder.unbind(this.currentBoundProps);
    }
    const nextProps = this.binder.bindNode(this.resolvedNode);
    this.currentBoundProps = nextProps;
    this.props.set(nextProps);
    this.cdr.markForCheck();
  }

  private hasSameBoundKeys(
    nextProps: Record<string, unknown>,
    rawProps?: Record<string, unknown>,
  ): boolean {
    if (!this.currentBoundProps) return false;
    const boundKeys = Object.keys(this.currentBoundProps);
    const nextKeys = Object.keys(nextProps);
    if (boundKeys.length !== nextKeys.length) return false;
    return nextKeys.every(
      key =>
        Object.prototype.hasOwnProperty.call(this.currentBoundProps, key) &&
        (!rawProps || this.currentBoundProps![key].raw === rawProps[key]),
    );
  }

  private setupWebComponent(implementation: WebComponentImplementation, node: AngularNode): void {
    this.componentType.set(null);
    this.props.set({});

    registerUniversalElement(implementation);
    const tagName = implementation.tagName;

    const el = document.createElement(tagName) as UniversalComponentHostElement;
    el.injector = this.injector;
    el.node = node;
    el.setAttribute('data-a2ui-id', node.componentId);
    this.mountedWcEl = el;
    this.hasWebComponent.set(true);
    this.elementRef.nativeElement.appendChild(el);
    // Lit elements report themselves on connect; this covers elements of any other base class.
    dispatchA2uiElementConnected(el);
  }

  /**
   * Resets the component host state, unsubscribing from active subscriptions
   * and clearing component properties to avoid rendering stale data while
   * a new component is being loaded.
   */
  private resetState(): void {
    this.stopProps?.();
    this.stopProps = undefined;
    this.stopMetadata?.();
    this.stopMetadata = undefined;
    this.surfaceSub?.unsubscribe();
    this.surfaceSub = undefined;
    this.stopAccessibility?.();
    this.stopAccessibility = undefined;

    this.resolvedNode = undefined;
    this.activeSurface = undefined;
    this.elementRef.nativeElement.removeAttribute('data-a2ui-id');

    this.componentType.set(null);
    this.hasWebComponent.set(false);
    if (this.currentBoundProps) {
      this.binder.unbind(this.currentBoundProps);
      this.currentBoundProps = undefined;
    }
    this.props.set({});
    this.metadata.set(undefined);
    this.resolvedDataContextPath = '/';

    if (this.mountedWcEl) {
      this.mountedWcEl.remove();
      this.mountedWcEl = null;
    }
  }
}

function parseKey(key: ComponentKey): {id: string; basePath: string} {
  if (typeof key === 'object' && key !== null && 'id' in key) {
    return {id: key.id, basePath: key.basePath || '/'};
  }
  return {id: key, basePath: '/'};
}

# Authoring Universal Web Components

> Write a custom A2UI Web Component once with A2uiLitElement and register it across Lit, React, and Angular catalogs.

Canonical URL: https://a2ui.org/guides/authoring-universal-components/

Universal components let you write a custom A2UI Web Component once with `A2uiLitElement` and register it directly in Lit, React, and Angular catalogs without per-framework wrappers. You declare the component's property contract with a Zod schema, and `@a2ui/web_core` resolves data bindings, function calls, child references, and actions before passing values to your element.

Install `@a2ui/web_core`, `lit`, and `zod` alongside the renderer package for your host framework (`@a2ui/lit`, `@a2ui/react`, or `@a2ui/angular`):

```bash
npm install @a2ui/web_core lit zod
```

## Step 1: Define the component schema

Create a `ComponentApi` object with the component `name` used in A2UI JSON payloads and a Zod `schema` describing its properties. Use `DynamicStringSchema` so each field accepts either a literal string or a data-model binding (see [Catalogs, Components, and Functions](https://a2ui.org/concepts/catalogs/) and [How to Define a Catalog](https://a2ui.org/guides/defining-a-catalog/)).

#### v1.0

```typescript
// stat-card.api.ts
import {z} from 'zod';
import {type ComponentApi} from '@a2ui/web_core';
import {DynamicStringSchema} from '@a2ui/web_core/v1_0';

export const StatCardApi = {
  name: 'StatCard',
  schema: z.object({
    label: DynamicStringSchema,
    value: DynamicStringSchema,
  }),
} satisfies ComponentApi;
```

#### v0.9.1

```typescript
// stat-card.api.ts
import {z} from 'zod';
import {type ComponentApi, DynamicStringSchema} from '@a2ui/web_core/v0_9';

export const StatCardApi = {
  name: 'StatCard',
  schema: z.object({
    label: DynamicStringSchema,
    value: DynamicStringSchema,
  }),
} satisfies ComponentApi;
```

## Step 2: Build the custom element

Extend `A2uiLitElement` parameterized with `typeof StatCardApi`, read resolved values from `this.controller.props`, and export a `WebComponentImplementation` pairing the API with `tagName` and `element`.

HTML custom element `tagName` values such as `'a2ui-stat-card'` require a hyphen under the W3C Custom Elements specification. By contrast, A2UI v1.0 surface component `id` values in JSON payloads must be valid Unicode identifiers ([UAX #31](https://www.unicode.org/reports/tr31/)) such as `'revenue_card'` or `'revenueCard'`, without hyphens.

#### v1.0

```typescript
// stat-card.ts
import {css, html} from 'lit';
import {A2uiLitElement, type WebComponentImplementation} from '@a2ui/web_core/universal';
import {StatCardApi} from './stat-card.api.js';

export class StatCardElement extends A2uiLitElement<typeof StatCardApi> {
  static override styles = css`
    :host {
      display: block;
      padding: 16px;
      border: 1px solid var(--border-color, #e2e8f0);
      border-radius: 8px;
    }
    .label {
      font-size: 0.875rem;
      color: #64748b;
    }
    .value {
      font-size: 1.5rem;
      font-weight: 700;
    }
  `;

  protected override readonly api = StatCardApi;

  override render() {
    const {label, value} = this.controller.props;
    return html`
      <div class="label">${typeof label === 'string' ? label : ''}</div>
      <div class="value">${typeof value === 'string' ? value : ''}</div>
    `;
  }
}

export const statCardComponent: WebComponentImplementation<typeof StatCardApi.schema> = {
  ...StatCardApi,
  tagName: 'a2ui-stat-card',
  element: StatCardElement,
};
```

#### v0.9.1

```typescript
// stat-card.ts
import {css, html} from 'lit';
import {A2uiLitElement, type WebComponentImplementation} from '@a2ui/web_core/v0_9/universal';
import {StatCardApi} from './stat-card.api.js';

export class StatCardElement extends A2uiLitElement<typeof StatCardApi> {
  static override styles = css`
    :host {
      display: block;
      padding: 16px;
      border: 1px solid var(--border-color, #e2e8f0);
      border-radius: 8px;
    }
    .label {
      font-size: 0.875rem;
      color: #64748b;
    }
    .value {
      font-size: 1.5rem;
      font-weight: 700;
    }
  `;

  protected override readonly api = StatCardApi;

  override render() {
    const {label, value} = this.controller.props;
    return html`
      <div class="label">${label}</div>
      <div class="value">${value}</div>
    `;
  }
}

export const statCardComponent: WebComponentImplementation<typeof StatCardApi.schema> = {
  ...StatCardApi,
  tagName: 'a2ui-stat-card',
  element: StatCardElement,
};
```

## Step 3: Register the component in your app

Add `statCardComponent` to a catalog alongside the optional Basic Catalog components (or your own custom component set) and pass that catalog to your framework's renderer. Host renderers register `a2ui-stat-card` in `customElements` automatically when mounting the surface.

#### Lit

```typescript
import {html, render} from 'lit';
import '@a2ui/lit';
import {Catalog, MessageProcessor} from '@a2ui/web_core';
import {BASIC_FUNCTIONS, basicCatalog} from '@a2ui/web_core/catalogs/basic/v1';
import {statCardComponent} from './stat-card.js';

const analyticsCatalog = new Catalog(
  'https://example.com/catalogs/analytics/v1/catalog.json',
  '1.0',
  [...basicCatalog.components.values(), statCardComponent],
  BASIC_FUNCTIONS,
);

export const processor = new MessageProcessor([analyticsCatalog], undefined, {
  outboundListener: message => {
    console.log('Outbound:', message);
  },
  unifiedOutbound: true,
});

processor.onSurfaceCreated(surface => {
  render(html`<a2ui-surface .surface=${surface}></a2ui-surface>`, document.body);
});
```

#### React

```tsx
import {useEffect, useMemo, useState} from 'react';
import {A2uiSurface, type ReactCatalogComponent} from '@a2ui/react';
import {Catalog, MessageProcessor, type SurfaceModel} from '@a2ui/web_core';
import {BASIC_FUNCTIONS, basicCatalog} from '@a2ui/web_core/catalogs/basic/v1';
import {statCardComponent} from './stat-card.js';

const analyticsCatalog = new Catalog<ReactCatalogComponent>(
  'https://example.com/catalogs/analytics/v1/catalog.json',
  '1.0',
  [...basicCatalog.components.values(), statCardComponent],
  BASIC_FUNCTIONS,
);

export function App() {
  const [surface, setSurface] = useState<SurfaceModel<ReactCatalogComponent>>();
  const processor = useMemo(
    () =>
      new MessageProcessor([analyticsCatalog], undefined, {
        outboundListener: message => console.log('Outbound:', message),
        unifiedOutbound: true,
      }),
    [],
  );

  useEffect(() => {
    const sub = processor.onSurfaceCreated(setSurface);
    return () => sub.unsubscribe();
  }, [processor]);

  return surface ? <A2uiSurface surface={surface} /> : null;
}
```

#### Angular

```typescript
import {ApplicationConfig, Component} from '@angular/core';
import {
  AngularCatalog,
  BASIC_COMPONENTS,
  BASIC_FUNCTIONS,
  SurfaceComponent,
  provideA2UI,
} from '@a2ui/angular';
import {statCardComponent} from './stat-card.js';

const analyticsCatalog = new AngularCatalog(
  'https://example.com/catalogs/analytics/v1/catalog.json',
  '1.0',
  [...BASIC_COMPONENTS, statCardComponent],
  BASIC_FUNCTIONS,
);

export const appConfig: ApplicationConfig = {
  providers: [
    provideA2UI({
      catalogs: [analyticsCatalog],
      processorOptions: {
        outboundListener: message => console.log('Outbound:', message),
        unifiedOutbound: true,
      },
    }),
  ],
};

@Component({
  selector: 'app-root',
  standalone: true,
  imports: [SurfaceComponent],
  template: `<a2ui-surface surfaceId="main" />`,
})
export class AppComponent {}
```

If your app targets v0.9.1, pass `'0.9'` as the catalog version and import from `'@a2ui/lit/v0_9'`, `'@a2ui/react/v0_9'`, `'@a2ui/web_core/v0_9'`, `'@a2ui/web_core/v0_9/basic_catalog'`, or `provideA2Ui(...)` from `'@a2ui/angular/v0_9'`. For agent transport setup, see [How to Integrate A2UI into a Client](https://a2ui.org/guides/client-integration/).

When your agent streams surface creation, data model, and component messages, the host renderer mounts `<a2ui-stat-card>` with the resolved properties:

#### v1.0

```json
[
  {
    "version": "1.0",
    "createSurface": {
      "surfaceId": "main",
      "catalogId": "https://example.com/catalogs/analytics/v1/catalog.json",
      "dataModel": {
        "monthlyRevenue": "$12,400"
      }
    }
  },
  {
    "version": "1.0",
    "updateComponents": {
      "surfaceId": "main",
      "components": [
        {
          "id": "root",
          "component": "StatCard",
          "label": "Monthly revenue",
          "value": {"@path": "/monthlyRevenue"}
        }
      ]
    }
  }
]
```

#### v0.9.1

```json
[
  {
    "version": "v0.9",
    "createSurface": {
      "surfaceId": "main",
      "catalogId": "https://example.com/catalogs/analytics/v1/catalog.json"
    }
  },
  {
    "version": "v0.9",
    "updateDataModel": {
      "surfaceId": "main",
      "path": "/monthlyRevenue",
      "value": "$12,400"
    }
  },
  {
    "version": "v0.9",
    "updateComponents": {
      "surfaceId": "main",
      "components": [
        {
          "id": "root",
          "component": "StatCard",
          "label": "Monthly revenue",
          "value": {"path": "/monthlyRevenue"}
        }
      ]
    }
  }
]
```

## Resolved property types

`@a2ui/lit` re-exports `A2uiLitElement` from `@a2ui/web_core/universal`, so universal components and [`@a2ui/lit` custom components](https://github.com/a2ui-project/a2ui/blob/main/typescript/renderers/lit/README.md) access resolved schema properties on `this.controller.props` in the same way:

- **Actions** (`ActionSchema` / [`Action`](https://a2ui.org/specification/v1.0/schemas/#common_types.json/$defs/Action)): resolves to an async `() => Promise<void>` callback (`props.action?.()`) that dispatches an agent `event` or executes a catalog `functionCall` (see [Actions and Functions](https://a2ui.org/concepts/actions-and-functions/)).
- **Child components** (`ChildSchema` / [`ComponentId`](https://a2ui.org/specification/v1.0/schemas/#common_types.json/$defs/ComponentId) and `ChildListSchema` / [`ChildList`](https://a2ui.org/specification/v1.0/schemas/#common_types.json/$defs/ChildList)): resolves to a child reference or array of references. Pass each entry to `this.renderNode(ref)` inside `render()` to mount Basic Catalog, universal, or native React and Angular children.
- **Two-way data binding** (`DynamicStringSchema`, `DynamicNumberSchema`, `DynamicBooleanSchema`, `DynamicStringListSchema`, `DynamicValueSchema` / [`DynamicValue`](https://a2ui.org/specification/v1.0/schemas/#common_types.json/$defs/DynamicValue)): generates a `props.set<CapitalizedProp>(nextValue)` setter (such as `props.setValue(e.target.value)`) that writes to the bound JSON Pointer (`@path` in v1.0, `path` in v0.9.1) in the surface `DataModel` (see [Data Model and Data Binding](https://a2ui.org/concepts/data-binding/)).
- **Validation checks** (`z.object({...}).merge(CheckableSchema)` / [`Checkable`](https://a2ui.org/specification/v1.0/schemas/#common_types.json/$defs/Checkable)): evaluates `@checks` rules (`checks` in v0.9.1) reactively and populates `props.isValid` (`boolean`) and `props.validationErrors` (`string[]`). Bind `aria-invalid` and `aria-describedby` on the inner input control rather than `role="alert"` so initial validation checks do not trigger unsolicited screen-reader announcements on mount.

## Advanced topics

### Light DOM, Shadow DOM, and host CSS theming

Unlike a standard `LitElement`, `A2uiLitElement` renders into the Light DOM by default (`createRenderRoot()` returns `this`) so the host application's global stylesheet, design system, and utility classes (such as Tailwind CSS) apply directly inside your component. `A2uiLitElement.adoptLightDomStyles()` still applies `static override styles` on connection: it rewrites `:host` selectors to the custom element's tag name, prefixes descendant rules with that tag name to prevent style leaks, and adopts the scoped `CSSStyleSheet` once into the enclosing `Document` or `ShadowRoot`.

You can theme the component from the host application using CSS custom properties:

#### Lit

Set custom properties in the enclosing Lit component's `static override styles` (or on `:root` in a global stylesheet):

```typescript
static override styles = css`
  a2ui-stat-card {
    --border-color: #3b82f6;
  }
`;
```

#### React

Set custom properties in your application stylesheet (such as `App.css`):

```css
a2ui-stat-card {
  --border-color: #3b82f6;
}
```

> **Note**
  `@a2ui/react` wraps each native `ReactComponentImplementation` catalog entry in an `<a2ui-react-<name>>` custom element, using the lowercased component name (for example, `<a2ui-react-mybadge>`). If two distinct implementations share a name, later entries gain a numeric suffix (`-2`, `-3`, and so on). Universal `WebComponentImplementation` entries already supply `tagName` and `element`, so they render directly with no `<a2ui-react-*>` wrapper.

When connected, the wrapper sets `display: contents` on itself. Inside a Web Component container such as a Lit `Row` or `Column`, `@a2ui/react` renders the React output through a portal. The `display: contents` rule omits the wrapper from CSS layout boxes, yet the element stays in the DOM tree. Direct-child selectors such as `.row > .my-badge` do not match across component boundaries, and DOM test queries still see `<a2ui-react-<name>>`. Use descendant selectors (`.row .my-badge`) or target the host element tag directly.

#### Angular

Set custom properties in global `styles.css` (Angular's default emulated view encapsulation scopes component rules away from dynamically created elements):

```css
a2ui-stat-card {
  --border-color: #3b82f6;
}
```

If your component requires style encapsulation or native `<slot>` projection, opt into Shadow DOM by overriding `createRenderRoot()`:

```typescript
override createRenderRoot() {
  return this.attachShadow({mode: 'open'});
}
```

### Sharing one element across protocol versions

A single `A2uiLitElement` subclass can back catalogs for both v1.0 and v0.9.1 without duplicating the element class:

1. Leave `protected readonly api` unset on the class instead of assigning one version's schema. When `this.api` is absent, `createController()` reads the `ComponentApi` from the catalog entry that rendered the element (`this.node.impl`, or the catalog lookup for `this.context.componentModel.type` when mounted with the deprecated `context` property).
2. Parameterize `A2uiLitElement` with the union of supported API types, and narrow union prop values inside `render()`.
3. Declare `static readonly tagName` on the element class and export one `WebComponentImplementation` per catalog version by spreading each version's `ComponentApi` alongside `tagName` and `element`.

```typescript
// stat-card.shared.ts
import {html} from 'lit';
import {A2uiLitElement, type WebComponentImplementation} from '@a2ui/web_core/universal';
import {StatCardApi as StatCardApiV1} from './stat-card.v1.api.js';
import {StatCardApi as StatCardApiV09} from './stat-card.v09.api.js';

type SupportedStatCardApi = typeof StatCardApiV1 | typeof StatCardApiV09;

export class StatCardElement extends A2uiLitElement<SupportedStatCardApi> {
  static readonly tagName = 'a2ui-stat-card';

  override render() {
    const {label, value} = this.controller.props;
    return html`
      <div class="label">${typeof label === 'string' ? label : ''}</div>
      <div class="value">${typeof value === 'string' ? value : ''}</div>
    `;
  }
}

export const statCardComponentV1: WebComponentImplementation<typeof StatCardApiV1.schema> = {
  ...StatCardApiV1,
  tagName: StatCardElement.tagName,
  element: StatCardElement,
};

export const statCardComponentV09: WebComponentImplementation<typeof StatCardApiV09.schema> = {
  ...StatCardApiV09,
  tagName: StatCardElement.tagName,
  element: StatCardElement,
};
```

`registerUniversalElement` allows registering the same constructor under the same `tagName` more than once, so both catalogs can coexist on the same page. Registering a different, unrelated class under an already defined `tagName` throws a `Custom element tag name collision` error, so the two per-version classes from Step 2 cannot share a page.

### Writing a universal component without Lit

Lit simplifies templates, but the renderer contract has no Lit dependency. Any class extending `HTMLElement` and implementing `A2uiWebComponentElement` works across Lit, React, and Angular. The element below imports from `@a2ui/web_core` and `@a2ui/web_core/universal/host`, which do not import Lit. Its `ComponentApi` file still imports schema helpers from `@a2ui/web_core/v1_0` or `@a2ui/web_core/v0_9`, which (along with `@a2ui/web_core/universal` and `@a2ui/web_core/v0_9/universal`) do import Lit. To write the element:

1. Extend `HTMLElement` and implement `A2uiWebComponentElement` with a `node` getter and setter accepting `ComponentNode` from the host renderer, returning early when the same node is reassigned. Lit, React, and Angular assign `node` (not the deprecated `context` property) when mounting resolved nodes.
2. When connected with a `node`, subscribe to `node.props` using `effect()` and `getValue()`, and schedule DOM rendering in a guarded microtask so child signal reads during connect do not attach to the parent effect.
3. Call the `effect()` cleanup function in `disconnectedCallback()` and before rebinding when `node` changes.
4. For each resolved child `ComponentNode`, register the element with `registerUniversalElement` when `isWebComponentImplementation(impl)` is true, assign `el.node = child`, reconcile children in place with `insertBefore` and `remove` (avoiding `replaceChildren`, which detaches and destroys reused child host components), and call `dispatchA2uiElementConnected(el)` so host renderers observe manually created children.
5. Export a `WebComponentImplementation` pairing the element with your v1.0 or v0.9.1 `ComponentApi` (defined as in Step 1) and `tagName`.

The example below implements `StatBadgeElement` for a `StatBadgeApi` schema with `label`, `value`, and optional `children` properties, and works unchanged with both v1.0 and v0.9.1 catalogs. Caching child elements by `child.instanceId` reuses DOM nodes across in-place data updates at the same list position (`instanceId` is positional, so array insertions or reorders can remap positions):

```typescript
// stat-badge.ts
import {
  type ComponentNode,
  type NodeProps,
  ResolvedBinding,
  effect,
  getValue,
  isComponentNode,
} from '@a2ui/web_core';
import {
  type A2uiWebComponentElement,
  type WebComponentImplementation,
  dispatchA2uiElementConnected,
  isWebComponentImplementation,
  registerUniversalElement,
} from '@a2ui/web_core/universal/host';
import {StatBadgeApi} from './stat-badge.api.js';

function unwrapValue(value: unknown): unknown {
  return value instanceof ResolvedBinding ? value.value : value;
}

export class StatBadgeElement extends HTMLElement implements A2uiWebComponentElement {
  private currentNode?: ComponentNode;
  private stopEffect?: () => void;
  private readonly labelEl = document.createElement('span');
  private readonly childElements = new Map<string, A2uiWebComponentElement>();

  get node(): ComponentNode | undefined {
    return this.currentNode;
  }

  set node(node: ComponentNode | undefined) {
    if (node === this.currentNode) return;
    this.currentNode = node;
    this.bind();
  }

  connectedCallback() {
    this.bind();
  }

  disconnectedCallback() {
    this.unbind();
  }

  private bind() {
    this.unbind();
    const node = this.currentNode;
    if (!node || !this.isConnected) return;
    let active = true;
    let pending = false;
    let latestProps: NodeProps | undefined;
    const stop = effect(() => {
      latestProps = getValue(node.props);
      if (pending) return;
      pending = true;
      queueMicrotask(() => {
        pending = false;
        if (active && latestProps !== undefined && this.isConnected && this.currentNode === node) {
          this.render(latestProps);
        }
      });
    });
    this.stopEffect = () => {
      active = false;
      stop();
    };
  }

  private unbind() {
    this.stopEffect?.();
    this.stopEffect = undefined;
  }

  private render(props: NodeProps) {
    const rawLabel = unwrapValue(props['label']);
    const rawValue = unwrapValue(props['value']);
    const label = typeof rawLabel === 'string' ? rawLabel : '';
    const value = typeof rawValue === 'string' ? rawValue : '';
    this.labelEl.textContent = `${label}: ${value}`;

    const rawChildren = unwrapValue(props['children']);
    const childNodes = Array.isArray(rawChildren) ? rawChildren.filter(isComponentNode) : [];
    const elements = this.renderChildren(childNodes);
    this.reconcileChildren([this.labelEl, ...elements]);
    for (const el of elements) {
      dispatchA2uiElementConnected(el);
    }
  }

  private reconcileChildren(nextNodes: Node[]) {
    let cursor: ChildNode | null = this.firstChild;
    for (const next of nextNodes) {
      if (cursor === next) {
        cursor = cursor.nextSibling;
      } else {
        this.insertBefore(next, cursor);
      }
    }
    while (cursor) {
      const toRemove = cursor;
      cursor = cursor.nextSibling;
      toRemove.remove();
    }
  }

  private renderChildren(children: ComponentNode[]): A2uiWebComponentElement[] {
    const activeKeys = new Set<string>();
    const elements: A2uiWebComponentElement[] = [];
    for (const child of children) {
      if (child.isPlaceholder || child.disposed) continue;
      const impl = child.impl as Partial<WebComponentImplementation> | undefined;
      const tagName = impl?.tagName;
      if (!tagName) continue;
      if (isWebComponentImplementation(impl)) {
        registerUniversalElement(impl);
      }
      activeKeys.add(child.instanceId);
      let el = this.childElements.get(child.instanceId);
      if (!el || el.localName !== tagName) {
        el = document.createElement(tagName) as A2uiWebComponentElement;
        this.childElements.set(child.instanceId, el);
      }
      el.node = child;
      elements.push(el);
    }
    for (const key of this.childElements.keys()) {
      if (!activeKeys.has(key)) {
        this.childElements.delete(key);
      }
    }
    return elements;
  }
}

export const statBadgeComponent: WebComponentImplementation<typeof StatBadgeApi.schema> = {
  ...StatBadgeApi,
  tagName: 'a2ui-stat-badge',
  element: StatBadgeElement,
};
```

The example leaves out children that have not resolved. To show the surface's fallback for one instead (a spinner while it loads, an error for an unknown type), create an element of your own in the child's place and call `renderFallbackInto(child, this.node, host)` from `@a2ui/web_core/universal/host` on each render. The adapter mounts its fallback view into `host` (Lit renders its template there), and the call returns `false` when there is no fallback, so you can give that child no slot. When the child arrives, put its element where `host` was.

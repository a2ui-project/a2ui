# A2UI Angular Renderer

The Angular implementation of the A2UI framework, providing seamless integration of agent-generated UI into Angular applications.

## Features

- **Reactive Rendering**: Uses Angular Signals for efficient, fine-grained UI updates.
- **Dynamic Component Resolution**: Maps A2UI component types to Angular components via extensible catalogs.
- **Surface Management**: Built-in support for multiple independent UI surfaces within a single session.
- **Action Handling**: Simple callback-based integration for handling agent-dispatched actions.

## Installation

```bash
yarn add @a2ui/angular @a2ui/web_core
```

## Protocol Versioning

A2UI supports multiple protocol versions to ensure backward compatibility as the framework evolves. The root `@a2ui/angular` package provides version-agnostic surface management, component hosting, and the latest standard catalog.

```typescript
import {A2uiRendererService, A2UI_RENDERER_CONFIG, BasicCatalog} from '@a2ui/angular';
```

For backward compatibility with prior protocol versions, version-specific subpaths are available:

- `@a2ui/angular/v0_9`: v0.9 protocol and basic catalog
- `@a2ui/angular/v0_8`: v0.8 protocol and native catalog

## Basic Setup

Configure the renderer in your `app.config.ts` with `provideA2UI`:

```typescript
import {ApplicationConfig} from '@angular/core';
import {BasicCatalog, provideA2UI} from '@a2ui/angular';

export const appConfig: ApplicationConfig = {
  providers: [
    provideA2UI({
      catalogs: [new BasicCatalog()],
      processorOptions: {
        outboundListener: message => {
          console.log('Outbound message:', message);
        },
        unifiedOutbound: true,
      },
    }),
  ],
};
```

`provideA2UI` provides the `A2UI_RENDERER_CONFIG` injection token. It also registers an environment initializer that switches `@a2ui/web_core` to Angular signals before any `MessageProcessor` or `NodeResolver` is created, so use `provideA2UI` rather than providing `A2UI_RENDERER_CONFIG` yourself. `A2uiRendererService` is provided in root, so it needs no provider entry.

The v1.0 basic catalog's components are universal Web Components, which the renderer mounts as Custom Elements.

### Custom components

A v1.0 custom component is an Angular component that extends `CatalogComponent`, paired with its API through `createComponentImplementation`. Add it to the basic catalog with `extraComponents`, and give the extended catalog its own `id`. Without one it keeps the standard basic catalog ID, so agents that negotiate `supportedCatalogIds` cannot tell it apart from `new BasicCatalog()`, and registering both collides on the same ID:

```typescript
import {Component} from '@angular/core';
import {
  BasicCatalogBase,
  CatalogComponent,
  createComponentImplementation,
  provideA2UI,
} from '@a2ui/angular';
import {ComponentApi} from '@a2ui/web_core';
import {DynamicStringSchema} from '@a2ui/web_core/v1_0';
import {z} from 'zod';

const BadgeApi = {
  name: 'Badge',
  schema: z.object({label: DynamicStringSchema}),
} satisfies ComponentApi;

@Component({
  selector: 'app-badge',
  standalone: true,
  template: `<span class="badge">{{ props().label?.value() }}</span>`,
})
export class BadgeComponent extends CatalogComponent<typeof BadgeApi> {}

export const a2uiProviders = provideA2UI({
  catalogs: [
    new BasicCatalogBase({
      id: 'https://example.com/catalogs/basic-with-badge.json',
      extraComponents: [createComponentImplementation(BadgeApi, BadgeComponent)],
    }),
  ],
});
```

With dependency injection, provide the same options through `BASIC_CATALOG_OPTIONS` and resolve `BasicCatalog` inside a `provideA2UI` factory. `new BasicCatalog()` in a plain configuration object bypasses the injector, so it ignores `BASIC_CATALOG_OPTIONS`:

```typescript
import {inject} from '@angular/core';
import {BASIC_CATALOG_OPTIONS, BasicCatalog, provideA2UI} from '@a2ui/angular';

export const a2uiProviders = [
  {
    provide: BASIC_CATALOG_OPTIONS,
    useValue: {
      id: 'https://example.com/catalogs/basic-with-badge.json',
      extraComponents: [createComponentImplementation(BadgeApi, BadgeComponent)],
    },
  },
  provideA2UI(() => ({catalogs: [inject(BasicCatalog)]})),
];
```

## Usage

### Rendering a Surface

The simplest way to render an A2UI surface is using the `SurfaceComponent`. This component handles setting up the root `ComponentHost` for you.

```typescript
import {Component} from '@angular/core';
import {SurfaceComponent} from '@a2ui/angular/v0_9';

@Component({
  selector: 'app-root',
  standalone: true,
  imports: [SurfaceComponent],
  template: ` <a2ui-surface surfaceId="main-surface" /> `,
})
export class AppComponent {}
```

The deprecated `<a2ui-v09-surface>` selector alias remains supported for
backwards compatibility. The deprecated v0.8 `Surface` from
`@a2ui/angular/v0_8` also uses `<a2ui-surface>`, so a single component cannot
import both; wrap the v0.8 `Surface` in its own standalone component to render
both side by side.

### Dynamic Component Hosting

For more fine-grained control, use the `ComponentHostComponent` to render specific components within a surface:

```typescript
import {Component} from '@angular/core';
import {ComponentHostComponent} from '@a2ui/angular/v0_9';

@Component({
  selector: 'app-custom-layout',
  standalone: true,
  imports: [ComponentHostComponent],
  template: `
    <div class="user-sidebar">
      <a2ui-component-host surfaceId="main-surface" componentKey="sidebar-config" />
    </div>
  `,
})
export class CustomLayoutComponent {}
```

The deprecated `<a2ui-v09-component-host>` selector alias remains supported for
backwards compatibility.

### Accessibility of custom components

A catalog component renders inside a host element: `<a2ui-component-host>` (or `<a2ui-v09-component-host>`, which `SurfaceComponent` still emits during the transition), or `<a2ui-ng-<name>>` when a Web Component such as the basic catalog's `Column` renders it. The host maps the component's `accessibility` attributes to ARIA without help from the component. It sets `aria-live` from `live`, and `aria-hidden` and `inert` from `hidden`, on itself. By default it also puts `label` and `description` on itself as `aria-label` and `aria-description`, with `role="group"` unless the host already has a `role`.

If the label belongs on an element inside the component, such as its input, mark that element with `a2uiAccessibilityTarget`. The host then puts `aria-label` and `aria-description` there instead, and `aria-invalid="true"` while a check fails. Mark the element that shows the validation errors with `a2uiValidationErrors`. While there are errors, the target gets `aria-describedby` pointing at it, and the element gets an `id` if it has none:

```typescript
import {Component} from '@angular/core';
import {
  AccessibilityTargetDirective,
  CatalogComponent,
  ValidationErrorsDirective,
} from '@a2ui/angular';

@Component({
  selector: 'app-email-field',
  imports: [AccessibilityTargetDirective, ValidationErrorsDirective],
  template: `
    <input a2uiAccessibilityTarget [value]="props().value?.value() ?? ''" />
    @if (props().validationErrors?.value()?.length) {
      <div a2uiValidationErrors>{{ props().validationErrors?.value()?.join(' ') }}</div>
    }
  `,
})
export class EmailFieldComponent extends CatalogComponent<typeof EmailFieldApi> {}
```

## Core Service: `A2uiRendererService`

The `A2uiRendererService` is the heart of the Angular renderer. It bridges the A2UI `MessageProcessor` to Angular's reactive system.

- **`processMessages(messages: Message[])`**: Ingest messages from the agent to update the UI surfaces.
- **`surfaceGroup`**: A read-only property holding the `SurfaceGroupModel` with the current state of all surfaces.

## Basic Catalog Components

The `@a2ui/angular/v0_9` package includes a `BasicCatalog` with the following standard components:

- **Layout**: `Row`, `Column`, `List`, `Card`, `Tabs`, `Modal`, `Divider`
- **Content**: `Text`, `Image`, `Icon`, `Video`, `AudioPlayer`
- **Input**: `Button`, `TextField`, `CheckBox`, `ChoicePicker`, `Slider`, `DateTimeInput`

## Security

> [!IMPORTANT]
> The sample code provided is for demonstration purposes and illustrates the mechanics of A2UI and the Agent-to-Agent (A2A) protocol. When building production applications, it is critical to treat any agent operating outside of your direct control as a potentially untrusted entity.

All operational data received from an external agent—including its AgentCard, messages, artifacts, and task statuses—should be handled as untrusted input. For example, a malicious agent could provide crafted data in its fields (e.g., name, skills.description) that, if used without sanitization to construct prompts for a Large Language Model (LLM), could expose your application to prompt injection attacks.

Similarly, any UI definition or data stream received must be treated as untrusted. Malicious agents could attempt to spoof legitimate interfaces to deceive users (phishing), inject malicious scripts via property values (XSS), or generate excessive layout complexity to degrade client performance (DoS). If your application supports optional embedded content (such as iframes or web views), additional care must be taken to prevent exposure to malicious external sites.

**Developer Responsibility**: Failure to properly validate data and strictly sandbox rendered content can introduce severe vulnerabilities. Developers are responsible for implementing appropriate security measures—such as input sanitization, Content Security Policies (CSP), strict isolation for optional embedded content, and secure credential handling—to protect their systems and users.

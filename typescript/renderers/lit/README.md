# @a2ui/lit

Lit renderer for [A2UI](https://a2ui.org/) (Agent-to-User Interface) - enables
AI agents to generate rich, interactive user interfaces through declarative JSON.

A basic catalog implementation is included to help you get started right away.

Additional custom components can be defined with type-safe properties inferred
from [Zod](https://zod.dev) schemas, and can be added to your own custom catalogs
for total control over the generated code.

## Installation

```bash
yarn add @a2ui/lit @a2ui/web_core
```

## Protocol Versioning

A2UI supports multiple protocol versions. For new projects, use the **v1.0**
protocol: import the renderer from the package root (`@a2ui/lit`), the
`MessageProcessor` from `@a2ui/web_core`, and the basic catalog for your
target protocol version:

```typescript
import {A2uiSurface} from '@a2ui/lit';
import {MessageProcessor} from '@a2ui/web_core';

// Basic catalog for v1.0:
import {basicCatalog} from '@a2ui/web_core/catalogs/basic/v1';
// ...or for v0.9 and v0.9.1:
// import {basicCatalog} from '@a2ui/web_core/v0_9/basic_catalog';
```

The `@a2ui/lit/v0_9` entry point remains available for backward compatibility.

## Quick Start

The Lit renderer works alongside the `MessageProcessor` from `@a2ui/web_core`.

```typescript
import {LitElement, html} from 'lit';
import {customElement, state} from 'lit/decorators.js';
import {MessageProcessor} from '@a2ui/web_core';
import {basicCatalog} from '@a2ui/web_core/catalogs/basic/v1';
import {A2uiSurface} from '@a2ui/lit';

@customElement('my-app')
export class MyApp extends LitElement {
  private processor = new MessageProcessor([basicCatalog]);

  @state()
  private surface: any;

  connectedCallback() {
    super.connectedCallback();

    // Listen for surface creation
    this.processor.onSurfaceCreated(s => {
      if (s.id === 'main-chat') {
        this.surface = s;
      }
    });

    // The message objects should come from your agent
    this.processor.processMessages([
      {
        version: '1.0',
        createSurface: {
          surfaceId: 'main-chat',
          catalogId: basicCatalog.id,
        },
      },
    ]);
  }

  render() {
    return html`
      <div class="a2ui-container">
        ${this.surface
          ? html`<a2ui-surface .surface=${this.surface}></a2ui-surface>`
          : html`<div>Initializing Agent UI...</div>`}
      </div>
    `;
  }
}
```

### Fallbacks

A component that hasn't arrived yet, or can't render (an unknown type, a cycle), renders nothing by default. Set `fallbacks` to show your own UI instead. Each builder gets `info` (`componentId`, `parentComponentType`, and for errors `error.type`) and returns a template, or `null` to render nothing:

```typescript
html`<a2ui-surface
  .surface=${this.surface}
  .fallbacks=${{
    pending: (info: A2uiPendingInfo) =>
      info.parentComponentType === 'List'
        ? html`<div class="skeleton-row"></div>`
        : html`<my-spinner></my-spinner>`,
    error: (info: A2uiErrorInfo) => html`<div class="error">${info.error.type}</div>`,
  }}
></a2ui-surface>`;
```

`pending` also covers the root before it arrives. A fallback takes a child's place in any container and is replaced in place when the component arrives. Errors still reach `surface.onError`; builders don't need to report them.

Containers decide which children get a slot when they render, so a builder that returns a view holds its slot from the start, even while that view shows nothing yet (for example a spinner that waits before appearing): a `List` gives it an item. To take no slot until the fallback is ready, return `null` and assign new `fallbacks` later; elements showing a fallback, or nothing in place of a pending child, render again when `fallbacks` changes.

## Markdown in `Text`

`Text` renders Markdown with a renderer the app provides. Without one, it shows
the raw source (`## Title`, `**bold**`) and logs a warning. To render it, install
`@a2ui/markdown-it` and register its renderer once at startup:

```bash
yarn add @a2ui/markdown-it
```

```typescript
import {setMarkdownRenderer} from '@a2ui/web_core/catalogs/basic/v1';
import {renderMarkdown} from '@a2ui/markdown-it';

setMarkdownRenderer(renderMarkdown);
```

For v0.9 and v0.9.1, import `setMarkdownRenderer` from
`@a2ui/web_core/v0_9/basic_catalog` instead.

## Defining Custom Components

A2UI separates a component's API (Schema) from its implementation.

### 1. Define the Component API

Use Zod to define the properties.

```typescript
import {z} from 'zod';
import {CommonSchemas} from '@a2ui/web_core/v1_0';

export const MyProfileApi = {
  name: 'Profile',
  schema: z.object({
    username: CommonSchemas.DynamicString,
    bio: CommonSchemas.DynamicString,
    onEdit: CommonSchemas.Action,
  }),
};
```

### 2. Create the Lit Implementation

Extend `A2uiLitElement` and implement `render`.

```typescript
import {A2uiLitElement} from '@a2ui/lit';
import {customElement} from 'lit/decorators.js';
import {html, nothing} from 'lit';
import {MyProfileApi} from './my-profile-api';

@customElement('my-profile')
export class MyProfileElement extends A2uiLitElement<typeof MyProfileApi> {
  protected readonly api = MyProfileApi;

  render() {
    const props = this.controller?.props;
    if (!props) return nothing;

    return html`
      <div class="profile-widget">
        <h2>${props.username}</h2>
        <p>${props.bio}</p>
        <button @click=${props.onEdit}>Edit</button>
      </div>
    `;
  }
}

// Export the catalog entry
export const MyProfile = {
  ...MyProfileApi,
  tagName: 'my-profile',
  element: MyProfileElement,
};
```

### 3. Define the Catalog

Group your custom components into a `Catalog` from `@a2ui/web_core`.

```typescript
import {Catalog} from '@a2ui/web_core';
import {MyProfile} from './my-profile';

export const myCatalog = new Catalog('https://example.com/catalogs/my-catalog.json', '1.0', [
  MyProfile,
]);
```

### 4. Use the Custom Catalog

Pass your custom catalog to the `MessageProcessor` alongside the basic catalog
in your app setup (as seen in the Quick Start).

```typescript
import {MessageProcessor} from '@a2ui/web_core';
import {basicCatalog} from '@a2ui/web_core/catalogs/basic/v1';
import {myCatalog} from './my-catalog';

// Initialize the MessageProcessor with both catalogs
const processor = new MessageProcessor([basicCatalog, myCatalog]);
```

## Basic Catalog Components

`@a2ui/web_core/catalogs/basic/v1` (v1.0) and `@a2ui/web_core/v0_9/basic_catalog` (v0.9 and v0.9.1) each provide a `basicCatalog` with standard components.
You can find the full specification of the basic catalog in the [GitHub repository](../../../catalogs/basic/v1/catalog.json).

- **Layout**: `Row`, `Column`, `List`, `Card`, `Tabs`, `Modal`, `Divider`
- **Content**: `Text`, `Image`, `Icon`, `Video`, `AudioPlayer`
- **Input**: `Button`, `TextField`, `CheckBox`, `ChoicePicker`, `Slider`, `DateTimeInput`

The standard basic catalog components are implemented as framework-agnostic universal Custom Elements in `@a2ui/web_core` ([source code on GitHub](../../core/web_core/src/universal/basic_catalog/components)).

## Migration from v0.8

If you are migrating an existing application from v0.8 to v1.0, read the [v1.0 evolution guide](../../../specification/v1_0/docs/evolution_guide.md) (or use the `a2ui-migration` agent skill). You can also reference the earlier shell sample migration in [Pull Request #1105](https://github.com/a2ui-project/a2ui/pull/1105) (commit `a5ad0c328628df6fd8f53aef86f5b3db452ba3a8`).

Key changes when moving from v0.8 to v1.0 include:

- **Header Update in `client.ts`**: Update the `X-A2A-Extensions` header to request the v1.0 protocol: `https://a2ui.org/a2a-extension/a2ui/v1.0`.
- **Removal of Manual Action Handling in `app.ts`**: In v0.8, applications had to listen for custom action events (like `@a2uiaction`) and manually resolve context paths to build action messages. In v1.0, the `MessageProcessor` and the Generic Binder handle this automatically, so you can remove those event listeners from your templates.
- **CSS-based Basic Catalog Theming**: The Basic Catalog widgets can now be styled
  by overriding CSS variables, like `--a2ui-color-primary`.

**We strongly discourage starting new projects with v0.8.**

## Security

> [!IMPORTANT]
> The sample code provided is for demonstration purposes and illustrates the mechanics of A2UI and the Agent-to-Agent (A2A) protocol. When building production applications, it is critical to treat any agent operating outside of your direct control as a potentially untrusted entity.

All operational data received from an external agent—including its AgentCard, messages, artifacts, and task statuses—should be handled as untrusted input. For example, a malicious agent could provide crafted data in its fields (e.g., name, skills.description) that, if used without sanitization to construct prompts for a Large Language Model (LLM), could expose your application to prompt injection attacks.

Similarly, any UI definition or data stream received must be treated as untrusted. Malicious agents could attempt to spoof legitimate interfaces to deceive users (phishing), inject malicious scripts via property values (XSS), or generate excessive layout complexity to degrade client performance (DoS). If your application supports optional embedded content (such as iframes or web views), additional care must be taken to prevent exposure to malicious external sites.

**Developer Responsibility**: Failure to properly validate data and strictly sandbox rendered content can introduce severe vulnerabilities. Developers are responsible for implementing appropriate security measures—such as input sanitization, Content Security Policies (CSP), strict isolation for optional embedded content, and secure credential handling—to protect their systems and users.

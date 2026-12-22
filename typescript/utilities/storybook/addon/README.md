# @a2ui/storybook-addon

Framework-agnostic Storybook 11 core addon for building interactive component galleries and demos for A2UI v1.0 web catalogs.

Pair `@a2ui/storybook-addon` with a renderer adapter package for your Storybook framework (for example `@a2ui/storybook-addon-web-components` for `@storybook/web-components-vite` and `@a2ui/lit`).

## Capabilities

1. **A2UI Inspector panel and Docs action feed**: 3-column Storybook bottom/right panel on story pages displaying editable Wire Payload JSON (with Apply JSON and Reset JSON), a live bidirectional Data Model editor, a timestamped Actions and Errors log, A2UI message stream stepping (`Reset`, `Next`, `Play All`), and catalog metadata with declared functions. Hides Storybook's built-in **Actions** tab by default (`parameters.actions.disable: true`, overridable in `.storybook/preview.ts` or per story via `parameters: {actions: {disable: false}}`). On Docs pages (where Storybook hides addon panels), dispatched A2UI actions surface as auto-dismissing toast notifications and accumulate in an **A2UI Actions** toolbar popover.
2. **Schema-driven controls and story helpers**: `argTypesFromCatalog(catalogJson, componentName, options?)` and `createCatalogStoryHelpers({catalog, renderSurface})` derive Storybook Controls, Docs descriptions, prop picking, and CSF3 `Meta` objects directly from any A2UI v1.0 `catalog.json` or `@a2ui/web_core` `Catalog` instance.
3. **Framework-agnostic story runtime**: `A2uiStoryRuntime` encapsulates `A2uiSurfaceController` lifecycle management, Storybook action forwarding, and microtask-coalesced two-way `DataModel -> UPDATE_STORY_ARGS` synchronization so framework adapters (`@a2ui/storybook-addon-web-components`, React, Angular) stay thin and consistent.
4. **A2UI JSON Docs code view**: transforms Storybook Docs "Show code" panels to show formatted A2UI wire JSON for stories rendered through the addon.
5. **Responsive viewport presets**: configures default Storybook Viewport presets (`Chat Compact (360px)`, `Side Panel (480px)`, mobile, tablet, and desktop) on story pages and hides the built-in pixel Zoom buttons on both story toolbars (`parameters.toolbar.zoom.hidden: true`) and Docs primary previews (`parameters.docs.canvas.withToolbar: false`), both overridable per project or story.
6. **Flicker-free Docs global toggles**: automatically wraps `@storybook/addon-docs`'s `DocsRenderer` with `createStableDocsRenderer()` when `@storybook/addon-docs` is registered before `@a2ui/storybook-addon` in `addons`, so switching toolbar globals updates inline previews in place without remounting the Docs page (overridable via `parameters.docs.renderer` or preset option `{stableDocsRenderer: false}`).
7. **Catalog story parity checks**: `@a2ui/storybook-addon/testing` provides `assertCatalogStoryParity()` to check that every component in a `catalog.json` has a story and matching schema `argTypes`.

## Usage

Register the addon in `.storybook/main.ts` (list `@a2ui/storybook-addon` after `@storybook/addon-docs` so the flicker-free Docs renderer is applied automatically):

```ts
import type {StorybookConfig} from '@storybook/web-components-vite';

const config: StorybookConfig = {
  stories: ['../src/stories/**/*.stories.ts'],
  addons: ['@storybook/addon-docs', '@storybook/addon-a11y', '@a2ui/storybook-addon'],
  framework: '@storybook/web-components-vite',
};

export default config;
```

Provide one or more A2UI catalogs in `.storybook/preview.ts`:

```ts
import {foundationV1Catalog} from '@a2ui/catalog-foundation';
import type {Preview} from '@storybook/web-components-vite';

const preview: Preview = {
  parameters: {
    a2ui: {
      catalogs: [foundationV1Catalog],
    },
  },
};

export default preview;
```

Create a shared catalog story helper module (for example `src/stories/helpers.ts`) combining `@a2ui/storybook-addon` with your framework adapter such as `@a2ui/storybook-addon-web-components`:

```ts
import {foundationV1Catalog} from '@a2ui/catalog-foundation';
import {createCatalogStoryHelpers} from '@a2ui/storybook-addon';
import {renderA2uiSurface} from '@a2ui/storybook-addon-web-components';

export const foundationStories = createCatalogStoryHelpers({
  catalog: foundationV1Catalog,
  renderSurface: renderA2uiSurface,
});
```

Author a CSF3 component story by declaring static `title` and `tags` on the default export object literal and spreading `componentMeta()`:

```ts
import type {Meta, StoryObj} from '@storybook/web-components-vite';

import {foundationStories} from './helpers.js';

const meta: Meta = {
  title: 'Actions/Button',
  tags: ['autodocs'],
  ...foundationStories.componentMeta({
    component: 'Button',
    args: {variant: 'filled', labelText: 'Save', action: 'save_changes'},
  }),
};

export default meta;
export const Default: StoryObj = {};
```

Any hoisted default can be overridden globally in `.storybook/preview.ts` or per story (for example `parameters: {actions: {disable: false}}` to re-enable Storybook's Actions tab for a specific story).

## Development

```bash
yarn workspace @a2ui/storybook-addon run build
yarn workspace @a2ui/storybook-addon run test
yarn workspace @a2ui/storybook-addon run lint
yarn workspace @a2ui/storybook-addon run format:check
```

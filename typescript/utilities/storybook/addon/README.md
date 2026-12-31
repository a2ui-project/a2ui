# @a2ui/storybook-addon

Framework-agnostic Storybook 11 core addon for building interactive component galleries and demos for A2UI v1.0 web catalogs.

Pair `@a2ui/storybook-addon` with a renderer adapter package for your Storybook framework (for example `@a2ui/storybook-addon-web-components` for `@storybook/web-components-vite` and `@a2ui/lit`).

## Capabilities

1. **A2UI Inspector panel and Docs action feed (scoped to A2UI stories)**: 3-column Storybook bottom/right panel on story pages displaying editable Wire Payload JSON (with Apply JSON and Reset JSON), a live bidirectional Data Model editor, a timestamped Actions and Errors log, A2UI message stream stepping (`Reset`, `Next`, `Play All`), and catalog metadata with declared functions. On Docs pages (where Storybook hides addon panels), dispatched A2UI actions surface as auto-dismissing toast notifications and accumulate in an **A2UI Actions** toolbar popover. Both UI surfaces activate only on A2UI stories (`componentMeta()`, `a2uiStoryParameters()`, or MDX pages rendering an A2UI surface) so non-A2UI stories in mixed or composed Storybooks stay clean.
2. **Schema-driven controls and story helpers**: `argTypesFromCatalog(catalogJson, componentName, options?)`, `createCatalogStoryHelpers({catalog, renderSurface})`, and `a2uiStoryParameters(overrides?)` derive Storybook Controls, Docs descriptions, prop picking, and CSF3 `Meta` objects directly from any A2UI v1.0 `catalog.json` or `@a2ui/web_core` `Catalog` instance.
3. **Framework-agnostic story runtime**: `A2uiStoryRuntime` encapsulates `A2uiSurfaceController` lifecycle management, Storybook action forwarding, and microtask-coalesced two-way `DataModel -> UPDATE_STORY_ARGS` synchronization so framework adapters (`@a2ui/storybook-addon-web-components`, React, Angular) stay thin and consistent.
4. **Non-invasive mixed-Storybook defaults**: `componentMeta()` and `a2uiStoryParameters()` apply A2UI story defaults per story — hiding Storybook's redundant built-in **Actions** tab (`actions.disable: true`), hiding pixel Zoom controls (`toolbar.zoom.hidden: true`, `docs.canvas.withToolbar: false`), and configuring Docs "Show code" to display live A2UI wire JSON — without altering non-A2UI stories in the same Storybook. Every default can be overridden per story (for example `parameters: {actions: {disable: false}}`).
5. **Responsive viewport presets**: adds A2UI viewport presets (`Chat Compact (360px)`, `Side Panel (480px)`) alongside Storybook's minimal mobile, tablet, and desktop breakpoints.
6. **Flicker-free Docs global toggles**: automatically wraps `@storybook/addon-docs`'s `DocsRenderer` with `createStableDocsRenderer()` when `@storybook/addon-docs` is registered before `@a2ui/storybook-addon` in `addons`, so switching toolbar globals updates inline previews in place without remounting the Docs page. Pass preset option `{stableDocsRenderer: false}` (or override `parameters.docs.renderer`) if your Storybook contains custom MDX prose outside `<Canvas>` that re-renders directly from `globals`.
7. **Catalog story parity, automatic browser render checks, and `play()` testing helpers**: `@a2ui/storybook-addon/testing` provides `assertCatalogStoryParity()` to check catalog coverage and `waitForA2uiSurface(canvasElement)` for Storybook `play()` functions and `@storybook/addon-vitest` browser tests (handling async surface hydration, open shadow DOM queries, DataModel assertions, and action waiting). During automated `@storybook/addon-vitest` runs, `@a2ui/storybook-addon/preview` also runs an `afterEach` hook on A2UI stories that fails the test if the surface emits a wire/controller error, renders an error alert banner, or mounts empty (opt out on intentional error-state stories with `parameters: {a2ui: {test: 'off'}}`).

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

For custom wire-message or multi-catalog flow stories, pass `parameters: a2uiStoryParameters(...)` so the A2UI Inspector, Docs JSON code view, and scoped defaults apply without affecting non-A2UI stories in the same Storybook. Any per-story default can be overridden via `parameters` (for example `parameters: {actions: {disable: false}}` to re-enable Storybook's Actions tab for a specific story).

## Development

```bash
yarn workspace @a2ui/storybook-addon run build
yarn workspace @a2ui/storybook-addon run test
yarn workspace @a2ui/storybook-addon run lint
yarn workspace @a2ui/storybook-addon run format:check
```

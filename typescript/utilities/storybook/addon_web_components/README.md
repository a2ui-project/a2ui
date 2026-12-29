# @a2ui/storybook-addon-web-components

Web Components adapter for `@a2ui/storybook-addon`, connecting Storybook's Web Components renderer (`@storybook/web-components-vite`) with `@a2ui/lit`'s `<a2ui-surface>` element.

## Usage

Register `@a2ui/storybook-addon` in `.storybook/main.ts` and configure your A2UI catalogs in `.storybook/preview.ts`, then create catalog story helpers in `src/stories/helpers.ts`:

```ts
import {foundationV1Catalog} from '@a2ui/catalog-foundation';
import {createCatalogStoryHelpers} from '@a2ui/storybook-addon-web-components';

export const foundationStories = createCatalogStoryHelpers({
  catalog: foundationV1Catalog,
});
```

Author component stories by declaring static `title` and `tags` on the CSF3 default export object literal and spreading `componentMeta()`:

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

For custom wire-message or multi-catalog flow stories, combine `a2uiStoryParameters()` with `renderA2uiSurface`:

```ts
import type {Meta, StoryObj} from '@storybook/web-components-vite';
import {a2uiStoryParameters} from '@a2ui/storybook-addon';
import {renderA2uiSurface} from '@a2ui/storybook-addon-web-components';

import {foundationStories} from './helpers.js';

const meta: Meta<{label: string}> = {
  title: 'Flows/Custom Surface',
  tags: ['autodocs'],
  parameters: a2uiStoryParameters(),
  args: {label: 'Submit'},
  render: renderA2uiSurface({
    buildMessages: args =>
      foundationStories.wrapSurface('custom-surface', [
        {id: 'root', component: 'Button', labelText: args.label},
      ]),
  }),
};

export default meta;
export const Default: StoryObj = {};
```

## Development

```bash
yarn workspace @a2ui/storybook-addon-web-components run build
yarn workspace @a2ui/storybook-addon-web-components run test
yarn workspace @a2ui/storybook-addon-web-components run lint
yarn workspace @a2ui/storybook-addon-web-components run format:check
```

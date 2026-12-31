Markdown renderer for A2UI using markdown-it and dompurify.

This is used across all JS renderers, so the configuration is consistent. This
package provides a pre-configured `renderMarkdown` function that is injected
into the respective Markdown Renderer service of each renderer.

`renderMarkdown` defaults to full Markdown, including links and images. The
basic catalog's `Text` calls the renderer with `{mode: 'basicCatalog'}`, which
renders links as their text and images as their alt text, matching the
catalog's Markdown subset.

(See the `samples` directory for examples and the README of each renderer on
how to use this package.)

## Development

### Build

Run `yarn build` to build the project. The build artifacts will be stored in the `dist/` directory.

### Running unit tests

Run `yarn test` to execute the unit tests.

> [!NOTE]
> This package uses `dompurify` which requires a Window object. For unit testing in a Node.js environment, `jsdom` must be provided globally before importing the renderer.

### Code Formatting

This project uses [Prettier](https://prettier.io/) for code formatting. The configuration is defined in `../.prettierrc`.

To format all files in the project:

```bash
yarn format
```

To check the format, run:

```bash
npx run format:check
```

Most IDEs (like VS Code) can be configured to **Format On Save** using the local Prettier version and configuration. This is the recommended workflow.

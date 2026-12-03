# Interactive UI (`tools/interactive-ui`)

Zero-egress MCP App server built on [`@a2ui/embed`](../../typescript/embed) that lets any MCP Apps host render interactive A2UI v1.0 surfaces inline with no server-side LLM and no outbound network requests.

## What is included

1. **Private superset of `basicCatalog` (`src/catalog/`)**: Combines all standard A2UI v1.0 Basic Catalog components and functions with 8 strict-CSP Lit Web Components (`ChoiceCards`, sortable `Table`, inline-SVG `Chart`, `Badge`, `ProgressBar`, `Stepper`, `Collapsible`, `KpiStrip`).
2. **Zero-egress MCP server (`src/server.ts`, `src/stdio.ts`, `src/cli.ts`)**: Exposes `get_ui_guide` and `render_ui_card` over `@a2ui/embed/mcp/express` with built-in safe `submit` follow-up handling and zero outbound HTTP requests.
3. **Companion agent skill (`skills/interactive-ui/SKILL.md`)**: Guides host assistants on when and how to compose compact cards.

## Commands

Run from this directory (or via `yarn workspace @a2ui/interactive-ui ...`):

```bash
yarn build        # Compile TypeScript and build dist/a2ui-app.html + dist/a2ui-app.catalog.json
yarn test         # Run unit and integration tests (Vitest)
yarn e2e          # Run Playwright strict-CSP browser E2E suite (light + dark themes)
yarn lint         # Run ESLint
yarn format:check # Verify Prettier formatting
yarn start        # Start the stdio MCP server
```

You can also test a custom `a2ui-embed.config.ts` with the local CLI:

```bash
node dist/cli.js --config ./path/to/a2ui-embed.config.ts
```

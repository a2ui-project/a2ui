# A2UI Website & Documentation (`docs/site`)

This directory houses the next-generation **a2ui.org** website and documentation portal, built with **[Astro](https://astro.build/) + [Starlight](https://starlight.astro.build/)**.

It is designed to replace the legacy MkDocs Material site (`docs/public/` and `mkdocs.yaml`) while preserving:

- The existing GitHub Pages deployment model (`gh-pages` branch serving `https://a2ui.org`)
- All canonical JSON Schema `$id` URLs published under `https://a2ui.org/specification/...`
- Single-source-of-truth Markdown authoring (zero duplication between `specification/` and `docs/`)
- Existing documentation URL paths so bookmarks and external links continue to resolve

---

## 1. Architecture & Technology Stack

| Layer                       | Technology                                                               | Purpose                                                                                                                                                                                                           |
| :-------------------------- | :----------------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Core Framework**          | **Astro 5** (`astro`)                                                    | Static site generation (SSG), file-based routing for custom marketing pages, and Islands Architecture for interactive UI demos.                                                                                   |
| **Documentation Engine**    | **Starlight** (`@astrojs/starlight`)                                     | Sidebar navigation, table of contents, dark/light theme synchronization, i18n-ready docs layout, and **Pagefind** full-text static search.                                                                        |
| **Styling & Design System** | **Custom CSS Tokens & Scoped Styles** (with optional Tailwind utilities) | High-contrast, modern developer-tool aesthetic for the bespoke landing page (`src/pages/index.astro`) and unified typography/color tokens across Starlight docs.                                                  |
| **Interactive Visual Aids** | **Astro Components & Client Scripts**                                    | Interactive hero surface, Generative UI Spectrum explorer, Real Use Cases logo & screenshot tabs, Express vs. JSON compiler comparison, `@macro` expansion explorer, and Multi-Platform Client Renderer switcher. |
| **Code Highlighting**       | **Expressive Code** (built into Starlight)                               | Terminal/editor frames, file tabs, diff markers, copy buttons, and syntax highlighting for **A2UI Express** (`.a2ui`), Python, TypeScript, Swift, Kotlin, and Dart.                                               |
| **Includes & Callouts**     | `src/plugins/remark-a2ui-includes.mjs`                                   | Zero-duplication `--8<-- "specification/..."` file inclusions, relative spec link rewriting, and native rendering of GitHub `> [!NOTE]` alerts.                                                                   |

---

## 2. Site Architecture & Content Outline

The complete information architecture and content outline covering the **Landing Page**, **Docs Section**, and **Specifications Section** is maintained in the internal planning metadoc:

👉 **[`SITE_OUTLINE.md`](./SITE_OUTLINE.md)**

Please update and iterate on [`SITE_OUTLINE.md`](./SITE_OUTLINE.md) when planning site navigation, sections, concepts, and guides.

---

## 3. Markdown Authoring & Single-Source-of-Truth Specifications

### 3.1 Avoiding Duplication Between `specification/` and `docs/`

Protocol specifications live in the top-level [`specification/`](../../specification/) directory (`v0_8`, `v0_9`, `v0_9_1`, `v1_0`).
To include every specification version on `a2ui.org` **without duplicating Markdown files**:

1. Wrapper files in `src/content/docs/specification/` (e.g., `v1.0-a2ui.md`) contain YAML frontmatter and an include directive:
    ```markdown
    ---
    title: A2UI Protocol v1.0
    ---
    --8<-- "specification/v1_0/docs/a2ui_protocol.md"
    ```
2. During the Astro build, `src/plugins/remark-a2ui-includes.mjs` expands `--8<-- "<path>"` directly from `<repo_root>/<path>`, converts GitHub blockquote alerts, and rewrites relative inter-spec links (`./a2ui_extension_specification.md`, `../json/*.json`).

---

## 4. Preserving Canonical Schema URLs & Deployment to `a2ui.org`

1. **Canonical JSON Schema `$id` Hosting (`scripts/prepare-spec-assets.mjs`)**:
    - Copies `specification/*`, `catalogs/{basic,mcp}/v1/{catalog.json,examples}` (plus `catalogs/mcp/catalog.json` for v0.9), and `catalogs/{vegachart,foundation}/v1/catalog.json` into `docs/site/public/specification/` (staging Foundation at its declared `$id` path) and flattens `<version>/json/*.json` to `<version>/*.json` before `astro build` runs, so `https://a2ui.org/specification/...` schema `$id` URLs resolve as static JSON.
2. **Release Asset Pipeline for Screenshots and Videos (`scripts/upload-doc-asset.mjs`)**:
    - Prevents binary bloat in Git commit history: raster screenshots (`.png`, `.jpg`, `.webp`) and videos must **never** be committed to `docs/site/src/assets/`.
    - Converts images to optimized `.webp` and assigns immutable, content-addressed filenames (`<namespace--name>.<sha256_8>.webp`).
    - Uploads assets to the `docs-assets` GitHub Release tag without `--clobber`, and records entries (dimensions, SHA-256, URL) in `docs/site/assets-manifest.json`.
    - Run `node scripts/upload-doc-asset.mjs --verify` (enforced during `npm run build` prebuild) to guarantee that all assets are tracked and no binary raster files are committed in `src/assets/`.
    - The build serves its own copies: `node scripts/fetch-doc-assets.mjs` (run in `prebuild` and `predev`) downloads every manifest asset into `public/docs-assets/` and checks it against its SHA-256, retrying failed downloads. Pages still write the release URL from the manifest; `src/plugins/rehype-local-doc-assets.mjs` points Markdown and MDX images at `/docs-assets/<filename>`, and Astro pages build the same path from the manifest `filename`.
3. **Deployment & Legacy Redirects (`docs/site/cloudbuild.yaml`, `docs/site/firebase.hosting.json` & `astro.config.mjs`)**:
    - On pushes to `main`, Cloud Build builds `docs/site/dist/` (including Astro `redirects` for renamed legacy MkDocs paths) and deploys it to Firebase Hosting, which serves `https://a2ui.org/`.
4. **Pull Request Previews (`.github/workflows/docs_site_preview.yml` & `.github/workflows/docs_site_preview_deploy.yml`)**:
    - Pull requests touching `docs/site/`, `specification/`, `catalogs/`, or `docs/public/assets/` build with `ASTRO_BASE=/a2ui/pr-preview/pr-<PR_NUMBER>/` and publish a `noindex` preview to `https://a2ui-project.github.io/a2ui/pr-preview/pr-<PR_NUMBER>/` on `gh-pages`, posting a sticky comment on the pull request and removing the preview directory after the pull request closes. `gh-pages` holds only previews and a root redirect to `https://a2ui.org/`; old `https://a2ui.org/pr-preview/...` links redirect to the GitHub Pages copy.

---

## 5. Phased Implementation Plan

1. **Phase 1 — Scaffold Astro + Starlight in `docs/site/`**
    - Initialize `docs/site/package.json`, `astro.config.mjs`, `tsconfig.json`, `src/content.config.ts`, `scripts/prepare-spec-assets.mjs`, and `src/plugins/remark-a2ui-includes.mjs`.
2. **Phase 2 — Build the Landing Page (`src/pages/index.astro`)**
    - Implement the landing page following the Part I & Part II outline (_Give your agents UI on every surface_, _The Generative UI Spectrum_, _Real Use Cases_ with Alation/ByteDance/Atlassian/Gemini Notebook logos & screenshots, and _Why A2UI_: Express, Macros, Multi-Platform Client Rendering).
    - Visually inspect every section in Light and Dark modes using Playwright screenshots.
3. **Phase 3 — Pilot Markdown Pages Verification (2 Pilot Pages)**
    - Add **two representative pilot Markdown pages** before migrating the rest of `docs/public/`:
        1. **`src/content/docs/quickstart.md`**: Tests standard Starlight Markdown rendering, callout alerts (`> [!NOTE]`), step lists, and syntax-highlighted code blocks.
        2. **`src/content/docs/specification/v1.0-a2ui.md`**: Tests zero-duplication `--8<-- "specification/v1_0/docs/a2ui_protocol.md"` inclusion, relative link rewriting, tables, and JSON schema links.
    - Screenshot and review both pilot pages in Light and Dark mode to refine Starlight typography and theme overrides.
4. **Phase 4 — Full Documentation Migration (`src/content/docs/`)**
    - Migrate the remaining Markdown pages from `docs/public/` once the pilot pages are signed off.
5. **Phase 5 — Cutover `.github/workflows/docs.yml` & Retire MkDocs**
    - Point `.github/workflows/docs.yml` to build and deploy `docs/site/dist/`.

---

## 6. Local Development

`docs/site` is currently a standalone `npm` package (outside the root Yarn workspaces, with its own `package-lock.json`), so use `npm` rather than `yarn` (tracked for possible Yarn Berry migration in [#4220](https://github.com/a2ui-project/a2ui/issues/4220)). Because the root `package.json` declares `yarn` as `packageManager`, set `COREPACK_ENABLE_STRICT=0` when running `npm` inside the repository.

```bash
# Install dependencies
COREPACK_ENABLE_STRICT=0 npm --prefix docs/site ci

# Start local Astro dev server (stages assets, CNAME, llms.txt, and schemas first)
COREPACK_ENABLE_STRICT=0 npm --prefix docs/site run dev

# Run unit tests and asset/spec checks
COREPACK_ENABLE_STRICT=0 npm --prefix docs/site test
COREPACK_ENABLE_STRICT=0 npm --prefix docs/site run check

# Build production bundle (includes link/anchor/CNAME checks) and preview locally
COREPACK_ENABLE_STRICT=0 npm --prefix docs/site run build
COREPACK_ENABLE_STRICT=0 npm --prefix docs/site run preview
```

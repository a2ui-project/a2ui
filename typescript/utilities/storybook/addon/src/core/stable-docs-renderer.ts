/*
 * Copyright 2024 Google LLC
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *      https://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

/** Minimal Storybook Docs renderer interface returned by `parameters.docs.renderer()`. */
export interface StorybookDocsRenderer {
  render(context: unknown, docsParameter: unknown, element: HTMLElement): void | Promise<void>;
  unmount(element: HTMLElement): void;
}

/** Factory returning a Storybook Docs renderer instance. */
export type StorybookDocsRendererFactory = () =>
  | StorybookDocsRenderer
  | Promise<StorybookDocsRenderer>;

interface DocsRenderTuple {
  context: unknown;
  docsParameter: unknown;
  element: HTMLElement;
}

function sameRenderTuple(a: DocsRenderTuple | undefined, b: DocsRenderTuple): boolean {
  return (
    a !== undefined &&
    a.context === b.context &&
    a.docsParameter === b.docsParameter &&
    a.element === b.element
  );
}

/**
 * Wraps Storybook's `DocsRenderer` factory so global toolbar updates (such as
 * switching light/dark mode, contrast, or theme presets) do not tear down and
 * remount the entire Docs page DOM and all inline story previews.
 *
 * Storybook 11's `PreviewWithSelection.onUpdateGlobals` re-renders every inline
 * story in place and emits `GLOBALS_UPDATED`, and then invokes
 * `CsfDocsRender.rerender()` with the exact same `(context, docsParameter, element)`
 * tuple. Because `@storybook/addon-docs`'s default `DocsRenderer` passes
 * `key: Math.random()` to its root `ErrorBoundary`, that redundant call unmounts
 * the entire Docs tree and every inline `<a2ui-story-host>` ~180ms after the
 * globals toggle. Skipping duplicate renders for the same mounted tuple keeps
 * Docs pages and previews flicker-free while still rendering normally on initial
 * load, navigation between Docs pages, HMR, and view-mode transitions.
 */
export function createStableDocsRenderer(
  loadRenderer: StorybookDocsRendererFactory,
): () => Promise<StorybookDocsRenderer> {
  return async () => {
    const inner = await loadRenderer();
    let rendered: DocsRenderTuple | undefined;
    let inFlight: {tuple: DocsRenderTuple; promise: Promise<void>} | undefined;

    return {
      render: async (context, docsParameter, element) => {
        const tuple: DocsRenderTuple = {context, docsParameter, element};

        if (inFlight && sameRenderTuple(inFlight.tuple, tuple)) {
          await inFlight.promise;
          return;
        }

        if (
          sameRenderTuple(rendered, tuple) &&
          element.isConnected &&
          element.childElementCount > 0
        ) {
          return;
        }

        if (rendered?.element === element) {
          rendered = undefined;
        }
        const promise = Promise.resolve(inner.render(context, docsParameter, element)).then(() => {
          if (inFlight?.promise === promise) {
            rendered = tuple;
          }
        });
        inFlight = {tuple, promise};
        try {
          await promise;
        } finally {
          if (inFlight?.promise === promise) {
            inFlight = undefined;
          }
        }
      },
      unmount: element => {
        if (rendered?.element === element) {
          rendered = undefined;
        }
        if (inFlight?.tuple.element === element) {
          inFlight = undefined;
        }
        inner.unmount(element);
      },
    };
  };
}

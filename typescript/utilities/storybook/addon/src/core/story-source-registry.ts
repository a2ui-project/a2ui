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

/** Minimal Storybook context passed to `parameters.docs.source.transform`. */
export interface A2uiDocsSourceContext {
  id?: string;
  args?: Record<string, unknown>;
  unmappedArgs?: Record<string, unknown>;
  originalStoryFn?: unknown;
  undecoratedStoryFn?: unknown;
  parameters?: Record<string, unknown>;
}

/** Function that builds an A2UI wire message array from story args. */
export type A2uiStoryMessageBuilder = (
  args: Record<string, unknown>,
  context: A2uiDocsSourceContext,
) => readonly unknown[];

const renderedMessagesByStoryId = new Map<string, readonly unknown[]>();
const buildersByRenderFn = new WeakMap<object, A2uiStoryMessageBuilder>();

/** Associates a Storybook render function with its A2UI message builder. */
export function registerStoryMessageBuilder(
  renderFn: object,
  builder: A2uiStoryMessageBuilder,
): void {
  buildersByRenderFn.set(renderFn, builder);
}

/** Records the latest rendered wire messages for a given Storybook story ID. */
export function recordStoryMessages(
  storyId: string | undefined,
  messages: readonly unknown[],
): void {
  if (!storyId) {
    return;
  }
  renderedMessagesByStoryId.set(storyId, messages);
}

/** Clears all recorded story messages (primarily useful in unit tests). */
export function clearRecordedStoryMessages(): void {
  renderedMessagesByStoryId.clear();
}

/**
 * Resolves the formatted A2UI wire JSON for Storybook Docs "Show code".
 * Returns the original rendered source unchanged for non-A2UI stories.
 */
export function transformA2uiStorySource(source: string, context: A2uiDocsSourceContext): string {
  const candidates = [context.originalStoryFn, context.undecoratedStoryFn];
  for (const candidate of candidates) {
    if (typeof candidate === 'function' || (typeof candidate === 'object' && candidate !== null)) {
      const builder = buildersByRenderFn.get(candidate);
      if (builder) {
        const messages = builder(context.args ?? {}, context);
        return JSON.stringify(messages, null, 2);
      }
    }
  }

  if (context.id) {
    const recorded = renderedMessagesByStoryId.get(context.id);
    if (recorded) {
      return JSON.stringify(recorded, null, 2);
    }
  }

  return source;
}

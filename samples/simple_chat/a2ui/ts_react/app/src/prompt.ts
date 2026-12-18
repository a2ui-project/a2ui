/*
 * Copyright 2024 Google LLC
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     https://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

/**
 * The documents that make up the system prompt, bundled from the prototype's
 * folders at build time, by path.
 */
const documents: Record<string, string> = {
  ...import.meta.glob('../../../../prototype/blueprints/conversation.md', {
    query: '?raw',
    import: 'default',
    eager: true,
  }),
  ...import.meta.glob('../../../../prototype/domain/**/*.md', {
    query: '?raw',
    import: 'default',
    eager: true,
  }),
};

/** The paths of the bundled documents, relative to the prototype. */
const PROTOTYPE = '../../../../prototype/';
const CHAT_BLUEPRINT = `${PROTOTYPE}blueprints/conversation.md`;
const KNOWLEDGE = `${PROTOTYPE}domain/just_shining.md`;
const LANDING_PAGES = `${PROTOTYPE}domain/landing_pages/`;
const PRODUCT_CARDS = `${PROTOTYPE}domain/product_cards/`;

/** The products in `folder`, sorted by path. */
function productsIn(folder: string): string[] {
  return (
    Object.keys(documents)
      .filter(path => path.startsWith(folder))
      // A folder's README describes the folder, not a product.
      .filter(path => !path.endsWith('README.md'))
      .sort()
  );
}

/**
 * Reads the system prompt: how to guide the user, then the domain knowledge,
 * then every landing page and every product card.
 */
export function loadSystemPrompt(): string {
  const paths = [
    CHAT_BLUEPRINT,
    KNOWLEDGE,
    ...productsIn(LANDING_PAGES),
    ...productsIn(PRODUCT_CARDS),
  ];
  return paths
    .map(path => {
      const text = documents[path];
      if (text === undefined) throw new Error(`The prompt document ${path} is not bundled.`);
      return text;
    })
    .join('\n\n---\n\n');
}

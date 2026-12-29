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

import {
  A2uiGenerator,
  type A2uiRequestProcessor,
  type AnswerPart,
  type CatalogApi,
  CatalogConfig,
  ExpressFormatFactory,
  StreamedAnswer,
} from '@a2ui/agent';
import {createComponentImplementation, type ReactCatalogComponent} from '@a2ui/react';
import {MdCarouselView} from '@a2ui/simple-chat-react-shared';
import {
  type ActionPayload,
  type Catalog,
  type ComponentApi,
  MessageProcessor,
} from '@a2ui/web_core';
import {basicCatalog} from '@a2ui/web_core/catalogs/basic/v1';
import {ActionSchema, DynamicStringSchema} from '@a2ui/web_core/v1_0';
import {z} from 'zod';

/**
 * The catalog this chat renders: a few components of the A2UI basic catalog
 * and `mdCarousel`, under an id of its own.
 */
export const chatCatalogId = 'https://a2ui.org/samples/simple_chat/catalog.json';

/**
 * The basic components the model may use. Text and layout are enough for
 * the questions it asks; the carousel does the rest.
 */
const basicComponents = ['Text', 'Column', 'Row', 'Button'];

/**
 * How the model uses the chat's UI, added to the system prompt before the
 * agent SDK's description of the catalog.
 */
export const uiInstructions = `
# Generated UI

Your answers are Markdown. Besides Markdown, you can add UI to an answer with
A2UI, as described below. Use it in two places only:

- When you ask a question whose answers are a few short options, follow the
  question with a Row of Buttons, one per option, so the user can tap one
  instead of typing. A Button's child is a Text with the option, and its
  action is Event("answer", userMessage=<the option>), so a tap is sent as if
  the user typed the option. The user may still type something else.
- When you recommend products, follow your text with an MdCarousel, one card
  per product. The card's title is the product name. Its markdown is a few
  lines: the price, the two or three characteristics that matter to this user,
  and a link to the product's landing page. Set selected=$/selected and
  onSelect=Event("select", {product: $/selected}, userMessage=$/selected),
  so pressing Select sends the product name as the user's message.

Each surface has an id that is new in the conversation, like surface("q1"),
surface("q2") or surface("products"), and comes after the text it belongs to.
Keep what you write in UI out of the text: do not repeat the options or the
products in Markdown.
`;

/** The API of the prototype's carousel of Markdown cards as an A2UI component. */
export const mdCarouselApi = {
  name: 'MdCarousel',
  schema: z
    .object({
      items: z
        .array(
          z.object({
            title: z.string().describe('The name above the card.'),
            markdown: z.string().describe('The Markdown of the card: a few short lines.'),
          }),
        )
        .describe('The cards, in order. Titles are unique.'),
      selected: DynamicStringSchema.optional(),
      onSelect: ActionSchema,
    })
    .describe(
      'A horizontally scrolling row of cards, each a title above Markdown and a Select ' +
        'button. Shows a few options, such as recommended products, side by side.',
    ),
} satisfies ComponentApi;

/**
 * The prototype's carousel of Markdown cards as an A2UI component.
 *
 * Pressing Select on a card writes its title to the `selected` path, then
 * fires `onSelect`, whose context and userMessage can read that path.
 */
export const mdCarousel = createComponentImplementation(mdCarouselApi, ({props}) => (
  <MdCarouselView
    items={props.items}
    onSelect={title => {
      props.setSelected(title);
      props.onSelect?.();
    }}
  />
));

/** The chat's catalog. */
export const chatCatalog: Catalog<ReactCatalogComponent> = basicCatalog.derive({
  catalogId: chatCatalogId,
  components: [...basicComponents, mdCarousel],
  functions: [],
});

/**
 * The A2UI side of the chat: the catalog the app renders, the prompt that
 * teaches the model to write for it, and an `AnswerUi` per answer.
 *
 * The app is both the agent and the renderer, so the agent SDK reads the
 * model's answers and the React renderer shows them in one process.
 */
export class ChatA2ui {
  readonly catalog = chatCatalog;

  private readonly agent: A2uiRequestProcessor = new A2uiGenerator(
    [new CatalogConfig(chatCatalog as unknown as CatalogApi)],
    undefined,
    new ExpressFormatFactory(),
  ).createProcessor({supportedCatalogIds: [chatCatalogId]});

  /**
   * The agent SDK's description of the catalog and of the A2UI Express
   * format, for the system prompt.
   */
  get promptSnippet(): string {
    return this.agent.promptSnippet;
  }

  /** The UI of a new answer. `onAction` gets what the user does on it. */
  newAnswer(onAction: (action: ActionPayload) => void): AnswerUi {
    return new AnswerUi(this.agent, this.catalog, onAction);
  }
}

/**
 * The text and surfaces of one answer, read from the answer as it streams.
 *
 * The answer is Markdown with `<a2ui>` blocks in A2UI Express. The text
 * between the blocks and the surface each block creates come out as `parts`,
 * in the order the model wrote them.
 */
export class AnswerUi {
  private renderer!: MessageProcessor<ReactCatalogComponent>;
  private answer!: StreamedAnswer<ReactCatalogComponent>;

  /** The answer text read so far. */
  private read = '';

  constructor(
    private readonly agent: A2uiRequestProcessor,
    private readonly catalog: Catalog<ReactCatalogComponent>,
    private readonly onAction: (action: ActionPayload) => void,
  ) {
    this.open();
  }

  /**
   * The parts of the answer so far: text, surfaces, and an error where a
   * block could not be shown. The list is replaced, not changed, when the
   * parts change.
   */
  get parts(): readonly AnswerPart<ReactCatalogComponent>[] {
    return this.answer.parts;
  }

  private open(): void {
    // Each answer has a renderer of its own, so its surfaces keep working
    // after later answers, and an id reused by mistake clashes with nothing.
    this.renderer = new MessageProcessor([this.catalog], this.onAction, {version: '1.0'});
    this.answer = new StreamedAnswer(this.agent, {renderer: this.renderer});
    this.read = '';
  }

  /**
   * Reads `text`, the whole answer so far.
   *
   * Usually `text` extends what was read, and only the new end is read. A
   * resumed answer may have been joined to its first part differently than
   * it was read; then the answer is read again from the start.
   */
  sync(text: string): void {
    if (!text.startsWith(this.read)) {
      this.renderer.dispose();
      this.open();
    }
    if (text.length > this.read.length) {
      this.answer.feed(text.slice(this.read.length));
      this.read = text;
    }
  }

  /**
   * Reads the end of the answer. A block left open is reported as an error
   * part.
   */
  close(): void {
    this.answer.close();
  }

  dispose(): void {
    this.renderer.dispose();
  }
}

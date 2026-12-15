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

import {act, fireEvent, render, screen, waitFor} from '@testing-library/react';
import {afterEach, beforeEach, describe, expect, test} from 'vitest';

import {type AnswerUi, ChatA2ui} from '../src/a2ui.js';
import {ChatController} from '../src/chat-controller.js';
import {ChatPage, FIRST_PROMPT} from '../src/chat-page.js';
import {FakeAssistant, settle} from './fake-assistant.js';

/** Built once: the catalog and the prompt do not change between tests. */
const a2ui = new ChatA2ui();

/** A question with its options as buttons, as the model writes it. */
const question = `Is the dishwasher for a kitchen you own, or one you rent?
<a2ui>
surface("q1")
root = Row([
  Button(Text("I own it"), action=Event("answer", userMessage="I own it")),
  Button(Text("I rent"), action=Event("answer", userMessage="I rent")),
])
</a2ui>`;

/** A recommendation with a carousel, as the model writes it. */
const recommendation = `Two of our dishwashers fit a 45 cm gap.
<a2ui>
surface("products")
root = MdCarousel(
  [
    {title: "Slim", markdown: "**$549**\\n\\n45 cm wide, 9 place settings."},
    {title: "Mini", markdown: "**$399**\\n\\nSits on the counter."},
  ],
  selected=$/selected,
  onSelect=Event("select", {product: $/selected}, userMessage=$/selected),
)
</a2ui>
Both are quiet.`;

const types = (ui: AnswerUi) => ui.parts.map(part => part.type);

describe('prompt', () => {
  test('describes the chat catalog in Express, for protocol 1.0', () => {
    const prompt = a2ui.promptSnippet;
    expect(prompt).toContain('MdCarousel');
    expect(prompt).toContain('Button');
    // Pruned.
    expect(prompt).not.toContain('Slider');
    expect(prompt).not.toContain('TextField');
    // Express blocks.
    expect(prompt).toContain('<a2ui>');
  });
});

describe('AnswerUi', () => {
  let assistant: FakeAssistant;
  let chat: ChatController;

  beforeEach(() => {
    assistant = new FakeAssistant();
    chat = new ChatController(assistant, a2ui);
  });

  afterEach(() => chat.dispose());

  test('splits an answer into text and surfaces as it streams', async () => {
    chat.send('hi');
    assistant.write(question.slice(0, 60));
    await settle();
    const ui = chat.messages.at(-1)!.ui!;
    expect(types(ui)).toEqual(['text']);

    assistant.write(question.slice(60));
    await assistant.finish();

    expect(types(ui)).toEqual(['text', 'surface']);
    const [text, surface] = ui.parts;
    expect(text.type === 'text' && text.text).toBe(
      'Is the dishwasher for a kitchen you own, or one you rent?',
    );
    expect(surface.type === 'surface' && surface.surface.id).toBe('q1');
    // Kept for the model.
    expect(chat.messages.at(-1)!.text).toBe(question);
  });

  test('keeps text after a surface as a part of its own', async () => {
    chat.send('45 cm');
    assistant.write(recommendation);
    await assistant.finish();

    const ui = chat.messages.at(-1)!.ui!;
    expect(types(ui)).toEqual(['text', 'surface', 'text']);
    const last = ui.parts.at(-1)!;
    expect(last.type === 'text' && last.text).toBe('Both are quiet.');
  });

  test('reports a block that cannot be shown and goes on', async () => {
    chat.send('hi');
    assistant.write('Sorry.\n<a2ui>\nroot = Slider(1)\n</a2ui>\nAgain?');
    await assistant.finish();

    const ui = chat.messages.at(-1)!.ui!;
    expect(types(ui)).toEqual(['text', 'error', 'text']);
  });

  test('reports a block left open when the answer ends', async () => {
    chat.send('hi');
    assistant.write('Sorry.\n<a2ui>\nsurface("q1")\nroot = Row([');
    await assistant.finish();

    const ui = chat.messages.at(-1)!.ui!;
    expect(types(ui)).toEqual(['text', 'error']);
  });

  test('reads the answer again when the text does not extend it', () => {
    const ui = a2ui.newAnswer(() => {});
    ui.sync('Hello');
    expect(types(ui)).toEqual(['text']);
    expect(ui.parts[0].type === 'text' && ui.parts[0].text).toBe('Hello');

    ui.sync(question);
    ui.close();

    expect(types(ui)).toEqual(['text', 'surface']);
    expect(ui.parts[0].type === 'text' && ui.parts[0].text).toMatch(/^Is the/);
    ui.dispose();
  });
});

describe('ChatPage', () => {
  let assistant: FakeAssistant;

  beforeEach(() => {
    assistant = new FakeAssistant();
  });

  async function renderAnswer(answer: string) {
    render(<ChatPage assistant={assistant} a2ui={a2ui} />);
    fireEvent.click(screen.getByRole('button', {name: 'Send'}));
    await act(() => (assistant.write(answer), assistant.finish()));
  }

  test('renders the surface after the text', async () => {
    await renderAnswer(question);

    expect(document.querySelectorAll('.message-bubble')).toHaveLength(2);
    await screen.findByRole('button', {name: 'I own it'});
    await screen.findByRole('button', {name: 'I rent'});
    expect(document.body.textContent).not.toContain('<a2ui>');
  });

  test('a button sends its message for the user', async () => {
    await renderAnswer(question);

    fireEvent.click(await screen.findByRole('button', {name: 'I rent'}));

    // The tap starts the next answer.
    await waitFor(() => expect(assistant.requests).toHaveLength(2));
    const last = assistant.requests.at(-1)!.at(-1)!;
    expect(last.role).toBe('user');
    expect(last.text).toBe('I rent');
    expect(screen.getByRole('button', {name: 'Pause'})).toBeInTheDocument();
  });

  test('an action without a message sends its name and context', async () => {
    await renderAnswer(`Which one?
<a2ui>
surface("q2")
root = Row([
  Button(Text("Rent"), action=Event("answer", {choice: "rent"})),
  Button(Text("Skip"), action=Event("skip")),
])
</a2ui>`);

    fireEvent.click(await screen.findByRole('button', {name: 'Rent'}));
    await waitFor(() => expect(assistant.requests).toHaveLength(2));
    expect(assistant.requests.at(-1)!.at(-1)!.text).toBe('answer: {"choice":"rent"}');

    await act(() => assistant.finish());
    fireEvent.click(await screen.findByRole('button', {name: 'Skip'}));
    await waitFor(() => expect(assistant.requests).toHaveLength(3));
    expect(assistant.requests.at(-1)!.at(-1)!.text).toBe('skip');
  });

  test('selecting a card sends the product name', async () => {
    await renderAnswer(recommendation);

    expect(document.querySelector('.md-carousel')).not.toBeNull();
    expect(screen.getByText('Slim')).toBeInTheDocument();
    await screen.findByText('Both are quiet.');

    fireEvent.click(screen.getAllByRole('button', {name: 'Select'})[0]);

    await waitFor(() => expect(assistant.requests).toHaveLength(2));
    expect(assistant.requests.at(-1)!.at(-1)!.text).toBe('Slim');
  });

  test('the first prompt is still the start', () => {
    render(<ChatPage assistant={assistant} a2ui={a2ui} />);

    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe(FIRST_PROMPT);
  });
});

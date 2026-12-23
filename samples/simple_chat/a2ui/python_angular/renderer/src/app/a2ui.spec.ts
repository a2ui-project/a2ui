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

import {ComponentFixture, TestBed} from '@angular/core/testing';

import {AnswerUi, chatCatalogId, UiEvent} from './a2ui';
import {appConfig} from './app.config';
import {ChatPageComponent} from './chat-page.component';
import {FakeAssistant, settle} from './fake-assistant';

/** A question with its options as buttons, as the model writes it. */
const question = `Is the dishwasher for a kitchen you own, or one you rent?
<a2ui>
surface("q1")
root = Row([
  Button(Text("I own it"), action=Event("answer", userMessage="I own it")),
  Button(Text("I rent"), action=Event("answer", userMessage="I rent")),
])
</a2ui>`;

/** The parts the agent reads out of `question`. */
const questionParts: UiEvent[] = [
  {type: 'text', text: 'Is the dishwasher for a kitchen you own, or one you rent?'},
  {
    type: 'a2ui',
    messages: [
      {
        version: '1.0',
        createSurface: {
          surfaceId: 'q1',
          catalogId: chatCatalogId,
          components: [
            {id: 'root', component: 'Row', children: ['own', 'rent']},
            {
              id: 'own',
              component: 'Button',
              child: 'own_text',
              action: {event: {name: 'answer', userMessage: 'I own it'}},
            },
            {id: 'own_text', component: 'Text', text: 'I own it'},
            {
              id: 'rent',
              component: 'Button',
              child: 'rent_text',
              action: {event: {name: 'answer', userMessage: 'I rent'}},
            },
            {id: 'rent_text', component: 'Text', text: 'I rent'},
          ],
        },
      },
    ],
  },
];

/** The parts of a recommendation with a carousel, then more text. */
const recommendationParts: UiEvent[] = [
  {type: 'text', text: 'Two of our dishwashers fit a 45 cm gap.'},
  {
    type: 'a2ui',
    messages: [
      {
        version: '1.0',
        createSurface: {
          surfaceId: 'products',
          catalogId: chatCatalogId,
          components: [
            {
              id: 'root',
              component: 'MdCarousel',
              items: [
                {title: 'Slim', markdown: '**$549**\n\n45 cm wide, 9 place settings.'},
                {title: 'Mini', markdown: '**$399**\n\nSits on the counter.'},
              ],
              selected: {'@path': '/selected'},
              onSelect: {
                event: {
                  name: 'select',
                  userMessage: {'@path': '/selected'},
                  context: {product: {'@path': '/selected'}},
                },
              },
            },
          ],
        },
      },
    ],
  },
  {type: 'text', text: 'Both are quiet.'},
];

/** The text of `node`, through shadow roots and slots. */
function deepText(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? '';
  if (node instanceof HTMLSlotElement) {
    return node.assignedNodes({flatten: true}).map(deepText).join('');
  }
  const root = node instanceof Element && node.shadowRoot ? node.shadowRoot : node;
  return Array.from(root.childNodes).map(deepText).join('');
}

/** The buttons under `node`, through shadow roots, by their text or label. */
function deepButtons(node: Node, name: string): HTMLButtonElement[] {
  const found: HTMLButtonElement[] = [];
  const walk = (node: Node) => {
    if (node instanceof HTMLButtonElement) {
      if (node.ariaLabel === name || deepText(node).trim() === name) found.push(node);
    }
    if (node instanceof Element && node.shadowRoot) walk(node.shadowRoot);
    for (const child of Array.from(node.childNodes)) walk(child);
  };
  walk(node);
  return found;
}

describe('AnswerUi', () => {
  it('merges runs of text and keeps a surface per block', () => {
    const ui = new AnswerUi();

    ui.add({type: 'text', text: 'Is the dishwasher '});
    ui.add({type: 'text', text: 'for a kitchen you own?'});
    ui.add(questionParts[1]);
    ui.add({type: 'a2ui_error', message: "Unknown component 'Slider'"});
    ui.add({type: 'text', text: 'Again?'});

    expect(ui.parts()).toEqual([
      {kind: 'text', text: 'Is the dishwasher for a kitchen you own?'},
      {kind: 'surface', surfaceId: 'q1'},
      {kind: 'error', message: "Unknown component 'Slider'"},
      {kind: 'text', text: 'Again?'},
    ]);
    expect(ui.messages().length).toBe(1);
  });

  it('shows each surface a block creates and drops a deleted one', () => {
    const ui = new AnswerUi();
    const surface = (surfaceId: string) => ({
      version: '1.0',
      createSurface: {
        surfaceId,
        catalogId: chatCatalogId,
        components: [{id: 'root', component: 'Text', text: surfaceId}],
      },
    });

    ui.add({type: 'a2ui', messages: [surface('a'), surface('b')]});
    ui.add({
      type: 'a2ui',
      messages: [
        {
          version: '1.0',
          updateComponents: {
            surfaceId: 'a',
            components: [{id: 'root', component: 'Text', text: 'A'}],
          },
        },
      ],
    });
    expect(ui.parts()).toEqual([
      {kind: 'surface', surfaceId: 'a'},
      {kind: 'surface', surfaceId: 'b'},
    ]);

    ui.add({type: 'a2ui', messages: [{version: '1.0', deleteSurface: {surfaceId: 'a'}}]});
    expect(ui.parts()).toEqual([{kind: 'surface', surfaceId: 'b'}]);
    expect(ui.messages().length).toBe(3);
  });
});

describe('ChatPageComponent', () => {
  let assistant: FakeAssistant;
  let fixture: ComponentFixture<ChatPageComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [ChatPageComponent],
      providers: appConfig.providers,
    }).compileComponents();
    assistant = new FakeAssistant();
    fixture = TestBed.createComponent(ChatPageComponent);
    fixture.componentRef.setInput('assistant', assistant);
    await fixture.whenStable();
  });

  const page = () => fixture.nativeElement as HTMLElement;
  const field = () => page().querySelector('textarea') as HTMLTextAreaElement;

  /** Sends the first prompt and streams `answer`, written as `parts`. */
  async function pumpAnswer(answer: string, parts: UiEvent[]) {
    deepButtons(page(), 'Send')[0].click();
    await fixture.whenStable();
    assistant.write(answer, ...parts);
    await assistant.finish();
    await fixture.whenStable();
    // The universal components render their Markdown asynchronously.
    await settle();
    await fixture.whenStable();
  }

  it('renders the surface after the text', async () => {
    await pumpAnswer(question, questionParts);

    expect(page().querySelectorAll('app-message-bubble').length).toBe(2);
    expect(deepButtons(page(), 'I own it').length).toBe(1);
    expect(deepButtons(page(), 'I rent').length).toBe(1);
    expect(deepText(page())).not.toContain('<a2ui>');
    expect(assistant.requests[0][0].text()).toBe(ChatPageComponent.firstPrompt);
  });

  it('a button sends its message for the user', async () => {
    await pumpAnswer(question, questionParts);

    deepButtons(page(), 'I rent')[0].click();
    await settle();
    await fixture.whenStable();

    expect(assistant.requests.length).toBe(2);
    const sent = assistant.requests[1].at(-1)!;
    expect(sent.role).toBe('user');
    expect(sent.text()).toBe('I rent');
    expect(deepButtons(page(), 'Pause').length).toBe(1);
    // The answer is kept as the model wrote it, blocks included.
    expect(assistant.requests[1][1].text()).toBe(question);
  });

  it('selecting a card sends the product name', async () => {
    await pumpAnswer('Two of our dishwashers...', recommendationParts);

    expect(page().querySelectorAll('app-md-carousel-view').length).toBe(1);
    expect(deepText(page())).toContain('Slim');
    expect(deepText(page())).toContain('Both are quiet.');

    deepButtons(page(), 'Select')[0].click();
    await settle();
    await fixture.whenStable();

    expect(assistant.requests.at(-1)!.at(-1)!.text()).toBe('Slim');
  });

  it('the first prompt is still the start', () => {
    expect(field().value).toBe(ChatPageComponent.firstPrompt);
  });
});

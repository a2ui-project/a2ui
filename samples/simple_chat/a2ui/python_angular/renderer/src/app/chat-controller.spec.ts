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

import {ChatController} from './chat-controller';
import {FakeAssistant, settle} from './fake-assistant';

describe('ChatController', () => {
  let assistant: FakeAssistant;
  let chat: ChatController;

  beforeEach(() => {
    assistant = new FakeAssistant();
    chat = new ChatController(assistant);
  });

  afterEach(() => chat.dispose());

  const texts = () => chat.messages().map(m => m.text());
  const lastRequest = () => assistant.requests.at(-1)!;

  it('sending starts an answer that streams into one message', async () => {
    chat.send('hi');
    expect(chat.status()).toBe('streaming');
    expect(assistant.requests.length).toBe(1);
    expect(lastRequest()[0].text()).toBe('hi');

    assistant.write('Hello');
    assistant.write(', there');
    await assistant.finish();

    expect(texts()).toEqual(['hi', 'Hello, there']);
    expect(chat.status()).toBe('idle');
  });

  it('thinking shows until the answer starts', async () => {
    chat.send('hi');
    expect(chat.thinking.isVisible()).toBeTrue();

    assistant.think('Let me see');
    await settle();
    expect(chat.thinking.text()).toBe('Let me see');
    expect(texts()).toEqual(['hi', ''], 'thoughts are not the answer');

    assistant.write('Hello');
    await settle();
    expect(chat.thinking.isVisible()).toBeFalse();
  });

  it('pausing keeps the partial answer and stops the stream', async () => {
    chat.send('hi');
    assistant.write('Hel');
    await settle();

    chat.pause();

    expect(chat.status()).toBe('paused');
    expect(assistant.cancelled).toBeTrue();
    expect(texts()).toEqual(['hi', 'Hel']);
    expect(chat.messages().at(-1)!.interrupted()).toBeTrue();
  });

  it('pausing while thinking keeps the box, stopped', async () => {
    chat.send('hi');
    assistant.think('Let me see');
    await settle();

    chat.pause();

    expect(chat.thinking.isVisible()).toBeTrue();
    expect(chat.thinking.isPaused()).toBeTrue();
    expect(chat.thinking.text()).toBe('Let me see');

    chat.resume();
    expect(chat.thinking.isPaused()).toBeFalse();
  });

  it('cancelling while thinking drops the empty answer and the box', () => {
    chat.send('hi');
    chat.pause();

    chat.cancel();

    expect(texts()).toEqual(['hi']);
    expect(chat.thinking.isVisible()).toBeFalse();
  });

  it('context after a pause while thinking replaces the empty answer', () => {
    chat.send('hi');
    chat.pause();

    chat.send('I rent');

    expect(texts()).toEqual(['hi', 'I rent', '']);
  });

  it('resuming with nothing added continues the same message', async () => {
    chat.send('hi');
    assistant.write('A space with dedicated');
    await settle();
    chat.pause();

    chat.resume();

    expect(lastRequest().at(-1)!.text()).toBe('A space with dedicated');
    // A resumed turn often starts without the space it needs.
    assistant.write('water');
    assistant.write(' and a drain?');
    await assistant.finish();

    expect(texts()).toEqual(['hi', 'A space with dedicated water and a drain?']);
    expect(chat.messages().at(-1)!.interrupted()).toBeFalse();
  });

  it('chunks of one answer are joined as they come', async () => {
    chat.send('hi');
    assistant.write('Hel');
    assistant.write('lo');
    await assistant.finish();

    expect(texts()).toEqual(['hi', 'Hello']);
  });

  it('context sent while streaming waits, then gets its own answer', async () => {
    chat.send('hi');
    assistant.write('Hello');
    await settle();

    chat.send('I rent');
    expect(assistant.requests.length).toBe(1, 'the answer goes on');
    assistant.write(', there');
    await assistant.finish();

    expect(texts()).toEqual(['hi', 'Hello, there', 'I rent', '']);
    expect(chat.status()).toBe('streaming');
    expect(lastRequest().at(-1)!.text()).toBe('I rent');
  });

  it('resuming after context sent before the pause writes a new answer', async () => {
    chat.send('hi');
    assistant.write('Hel');
    await settle();
    chat.send('I rent');
    chat.pause();

    chat.resume();

    expect(lastRequest().at(-1)!.text()).toBe('I rent');
    assistant.write('Then the Mini.');
    await assistant.finish();
    expect(texts()).toEqual(['hi', 'Hel', 'I rent', 'Then the Mini.']);
  });

  it('context sent while paused starts a new answer', async () => {
    chat.send('hi');
    assistant.write('Hel');
    await settle();
    chat.pause();

    chat.send('I have a 45 cm gap');
    expect(chat.status()).toBe('streaming');
    expect(assistant.requests.length).toBe(2);

    assistant.write('Then the Slim.');
    await assistant.finish();

    expect(texts()).toEqual(['hi', 'Hel', 'I have a 45 cm gap', 'Then the Slim.']);
    expect(chat.messages()[1].interrupted()).toBeTrue();
  });

  it('cancelling keeps the partial answer and waits for the user', async () => {
    chat.send('hi');
    assistant.write('Hel');
    await settle();
    chat.pause();

    chat.cancel();

    expect(chat.status()).toBe('idle');
    expect(texts()).toEqual(['hi', 'Hel']);
    expect(chat.messages().at(-1)!.interrupted()).toBeTrue();
    expect(assistant.requests.length).toBe(1);
  });

  it('a failed answer can be resumed', async () => {
    chat.send('hi');
    assistant.fail('Gemini returned 503.');
    await settle();

    expect(chat.status()).toBe('paused');
    expect(chat.error()).toContain('503');

    chat.resume();
    expect(chat.error()).toBeNull();
    expect(assistant.requests.length).toBe(2);
  });

  it('a resume that fails keeps the parts already on screen', async () => {
    chat.send('hi');
    assistant.write('Hel', {type: 'text', text: 'Hel'});
    await settle();
    chat.pause();

    chat.resume();
    assistant.fail('Gemini returned 503.');
    await settle();

    expect(chat.messages().at(-1)!.ui()!.parts()).toEqual([{kind: 'text', text: 'Hel'}]);
  });

  it('a resumed answer replaces its parts once the agent reads them again', async () => {
    chat.send('hi');
    assistant.write('Hel', {type: 'text', text: 'Hel'});
    await settle();
    chat.pause();

    chat.resume();
    // The agent reads the partial answer again, then what the model adds.
    assistant.write('lo', {type: 'text', text: 'Hel'}, {type: 'text', text: 'lo'});
    await assistant.finish();

    expect(chat.messages().at(-1)!.ui()!.parts()).toEqual([{kind: 'text', text: 'Hello'}]);
  });

  it('sends the history as the server reads it', () => {
    chat.send('hi');

    expect(JSON.parse(JSON.stringify({history: lastRequest()}))).toEqual({
      history: [{role: 'user', text: 'hi', interrupted: false}],
    });
  });

  it('an action without a message sends its name and context', async () => {
    const action = (name: string, context: Record<string, unknown>) => ({
      name,
      context,
      surfaceId: 'q1',
      sourceComponentId: 'button',
      timestamp: '2026-01-01T00:00:00Z',
    });

    chat.onAction(action('answer', {choice: 'rent'}));
    expect(lastRequest().at(-1)!.text()).toBe('answer: {"choice":"rent"}');
    await assistant.finish();

    chat.onAction(action('skip', {}));
    expect(lastRequest().at(-1)!.text()).toBe('skip');
  });

  it('ignores a late or repeated click', async () => {
    chat.pause();
    chat.resume();
    chat.cancel();
    expect(chat.status()).toBe('idle');
    expect(assistant.requests.length).toBe(0);

    chat.send('hi');
    chat.pause();
    chat.resume();
    chat.resume();
    expect(assistant.requests.length).toBe(2, 'one resume only');

    assistant.write('Hello');
    await assistant.finish();
    chat.pause();
    expect(chat.status()).toBe('idle');
  });
});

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

import {loadGeminiApiKey} from '@a2ui/simple-chat-react-shared';
import '@a2ui/simple-chat-react-shared/styles.css';
import {StrictMode} from 'react';
import {createRoot} from 'react-dom/client';

import {ChatA2ui, uiInstructions} from './a2ui.js';
import {ChatPage} from './chat-page.js';
import {GeminiAssistant} from './gemini.js';
import {loadSystemPrompt} from './prompt.js';

const apiKey = loadGeminiApiKey(import.meta.env);

/** The chat, or the notice that it needs a key. */
function app() {
  if (apiKey.length === 0) {
    return <p className="chat-notice">Set GEMINI_API_KEY to start a chat.</p>;
  }
  const a2ui = new ChatA2ui();
  // The prototype's prompt first: who the assistant is and what it knows.
  // Then how it uses UI, and the agent SDK's description of the catalog.
  const systemPrompt = [loadSystemPrompt(), uiInstructions, a2ui.promptSnippet].join('\n\n---\n\n');
  return <ChatPage assistant={new GeminiAssistant(apiKey, systemPrompt)} a2ui={a2ui} />;
}

createRoot(document.getElementById('root')!).render(<StrictMode>{app()}</StrictMode>);

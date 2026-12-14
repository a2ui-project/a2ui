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

import {ChatPage} from './chat-page.js';
import {GeminiAssistant} from './gemini.js';
import {loadSystemPrompt} from './prompt.js';

const apiKey = loadGeminiApiKey(import.meta.env);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {apiKey.length === 0 ? (
      <p className="chat-notice">Set GEMINI_API_KEY to start a chat.</p>
    ) : (
      <ChatPage assistant={new GeminiAssistant(apiKey, loadSystemPrompt())} />
    )}
  </StrictMode>,
);

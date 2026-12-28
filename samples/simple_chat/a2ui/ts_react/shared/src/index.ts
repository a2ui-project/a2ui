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

/** UI components shared by the simple chat examples. */

export {AnimatedEllipsis} from './animated-ellipsis.js';
export {ChatInputPane, type ChatInputPaneProps, type ChatStatus} from './chat-input-pane.js';
export {ChatLayout, type ChatLayoutProps} from './chat-layout.js';
export {loadGeminiApiKey} from './gemini-api-key.js';
export {joinContinuation} from './join-continuation.js';
export {Listenable, useListenable} from './listenable.js';
export {Markdown, type MarkdownProps} from './markdown.js';
export {MdCarouselView, type MdCarouselItem, type MdCarouselViewProps} from './md-carousel-view.js';
export {MessageBubble, type MessageBubbleProps} from './message-bubble.js';
export {openLink, openLinksInNewTab} from './open-link.js';
export {ThinkingBox, ThinkingBoxController, type ThinkingBoxProps} from './thinking-box.js';

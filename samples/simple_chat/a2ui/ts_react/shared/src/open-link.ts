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

import type {MouseEvent as ReactMouseEvent} from 'react';

/**
 * Opens `href` in a new tab.
 *
 * A link that cannot be parsed or opened is logged and dropped: clicking a
 * broken link should do nothing, not tear down the component it sits in.
 */
export function openLink(href: string | null | undefined): void {
  if (!href) return;
  let url: URL;
  try {
    url = new URL(href, window.location.href);
  } catch {
    console.warn(`Ignoring a markdown link that is not a URL: ${href}`);
    return;
  }
  // Links come from Markdown the model writes, where the text can hide the
  // target, so only web links open: not local files or other apps.
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    console.warn(`Ignoring a markdown link that is not a web URL: ${href}`);
    return;
  }
  if (!window.open(url, '_blank', 'noopener,noreferrer')) {
    console.warn(`Could not open ${url}.`);
  }
}

/**
 * A click handler that opens every link under the element it is set on in a
 * new tab, so that following a link in an answer does not leave the chat.
 *
 * Finds the link through the composed path, so links inside web components
 * are handled too.
 */
export function openLinksInNewTab(event: ReactMouseEvent<HTMLElement>): void {
  const anchor = event.nativeEvent
    .composedPath()
    .find((target): target is HTMLAnchorElement => target instanceof HTMLAnchorElement);
  if (!anchor?.href) return;
  event.preventDefault();
  openLink(anchor.href);
}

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

/** The schemes of the links the app asks the host to open. */
const OPENABLE_PROTOCOLS = new Set(['http:', 'https:', 'mailto:']);
const HTTP_WITH_AUTHORITY = /^https?:\/\/[^/\\\s]/i;

/** Returns the link `event` follows, or `undefined` when it follows none. */
export function clickedLink(event: Event): HTMLAnchorElement | undefined {
  for (const target of event.composedPath()) {
    if (target instanceof HTMLAnchorElement && target.hasAttribute('href')) return target;
  }
  return undefined;
}

/** Tells whether the host may open `url`: an absolute `http:`, `https:` or `mailto:` URL. */
export function isOpenableUrl(url: string): boolean {
  const trimmed = url.trim();
  try {
    const {protocol} = new URL(trimmed);
    if (!OPENABLE_PROTOCOLS.has(protocol)) return false;
    // Reject single-slash or authority-less http(s) links (such as `https:/docs`) that browsers
    // resolve against `document.baseURI` and `new URL()` coerces to `https://docs/`.
    return protocol === 'mailto:' || HTTP_WITH_AUTHORITY.test(trimmed);
  } catch {
    return false;
  }
}

/** Scrolls to the element matching fragment `rawId` inside `link`'s document or shadow root. */
export function scrollToFragment(link: HTMLAnchorElement, rawId: string): void {
  if (!rawId) return;
  const root = link.getRootNode();
  if (!(root instanceof Document) && !(root instanceof ShadowRoot)) return;
  let id = rawId;
  try {
    id = decodeURIComponent(rawId);
  } catch {
    // Keep the raw fragment when percent-encoding is malformed.
  }
  (root.getElementById(rawId) ?? (id !== rawId ? root.getElementById(id) : null))?.scrollIntoView();
}

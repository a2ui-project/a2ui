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
 * Renders the Markdown of web_core's `Text` through the component in
 * `MarkdownComponentContext`.
 *
 * web_core's basic catalog `Text` renders Markdown with a function that
 * returns HTML. When the app gives `MarkdownComponentContext` a component,
 * `A2uiSurface` registers `renderMarkdownHost`, which returns an
 * `<a2ui-react-markdown>` element holding the Markdown in an attribute. The
 * element registers under the nearest element React rendered above it (see
 * `HostOwner`), and the `ChildElement` that rendered that element portals the
 * component into it, so the component renders in the app's React tree and
 * reads the app's context. The `Text`'s URL check can't go in an attribute, so
 * it waits in `pendingUrlCheckers` under an ID the element carries until the
 * element connects.
 */

import React, {type ComponentType, useCallback, useContext} from 'react';
import {createPortal} from 'react-dom';
import {
  PermissiveUrlSecurityPolicy,
  type MarkdownRenderer,
  type MarkdownRendererOptions,
} from '@a2ui/web_core';
import {getMarkdownRenderer, setMarkdownRenderer} from '@a2ui/web_core/universal/host';
import {type HostOwner, ownerAbove} from './host_registry';
import {MarkdownComponentContext, type MarkdownComponentProps} from './markdown-context';
import {useSyncExternalStore} from './use_sync_external_store';

const TAG = 'a2ui-react-markdown';
const ATTRIBUTE = 'data-markdown';
const URL_CHECK_ATTRIBUTE = 'data-url-check';

type UrlChecker = MarkdownComponentProps['sanitizeUrl'];

/** The most URL checks kept for hosts that haven't connected yet. */
const MAX_PENDING_URL_CHECKERS = 1024;

/**
 * URL checks of rendered hosts that haven't connected yet, by the ID in their
 * `data-url-check` attribute, oldest first. A host whose HTML is never
 * inserted leaves its entry until newer ones push it out.
 */
const pendingUrlCheckers = new Map<string, UrlChecker>();
let nextUrlCheckId = 0;

const baselinePolicy = new PermissiveUrlSecurityPolicy();
/** For hosts rendered without a URL check: the built-in baseline checks. */
const baselineUrlChecker: UrlChecker = (url, context) => baselinePolicy.sanitizeUrl(url, context);
/** For hosts whose URL check is gone: every URL is blocked. */
const blockAllUrls: UrlChecker = () => undefined;

/** URL checks of hosts that have connected, kept while they are moved. */
const hostUrlCheckers = new WeakMap<Element, UrlChecker>();

/** The URL check a host was rendered with. */
function urlCheckerOf(host: Element, owner: HostOwner): UrlChecker {
  let checker = hostUrlCheckers.get(host);
  if (!checker) {
    const id = host.getAttribute(URL_CHECK_ATTRIBUTE);
    const surface = owner.surface;
    if (id === null) {
      checker = surface ? (url, context) => surface.sanitizeUrl(url, context) : baselineUrlChecker;
    } else {
      const pending = pendingUrlCheckers.get(id);
      pendingUrlCheckers.delete(id);
      checker =
        pending ??
        (surface
          ? (url, context) =>
              surface.sanitizeUrl(url, context, {componentType: 'Text', propertyName: 'text'})
          : blockAllUrls);
    }
    hostUrlCheckers.set(host, checker);
  }
  return checker;
}

/** A connected Markdown host and the Markdown it holds. */
interface MarkdownHostEntry {
  readonly host: Element;
  readonly markdown: string;
  /** Checks the URLs of links and images in the Markdown. */
  readonly sanitizeUrl: UrlChecker;
  /** Tells the portals apart, since a host's Markdown never changes. */
  readonly key: string;
}

/** The Markdown hosts currently connected, by the owner whose content portals them. */
class MarkdownHosts {
  private readonly hosts = new Map<Element, {entry: MarkdownHostEntry; owner: HostOwner}>();
  private readonly snapshots = new Map<HostOwner, readonly MarkdownHostEntry[]>();
  private readonly listeners = new Map<HostOwner, Set<() => void>>();
  private nextKey = 0;

  add(host: Element, markdown: string, owner: HostOwner): void {
    const current = this.hosts.get(host);
    if (current?.owner === owner) return;
    const key = current?.entry.key ?? String(this.nextKey++);
    const sanitizeUrl = urlCheckerOf(host, owner);
    this.hosts.set(host, {entry: {host, markdown, sanitizeUrl, key}, owner});
    if (current) this.publish(current.owner);
    this.publish(owner);
  }

  delete(host: Element): void {
    const current = this.hosts.get(host);
    if (!current) return;
    this.hosts.delete(host);
    this.publish(current.owner);
  }

  subscribe(owner: HostOwner, listener: () => void): () => void {
    let listeners = this.listeners.get(owner);
    if (!listeners) {
      listeners = new Set();
      this.listeners.set(owner, listeners);
    }
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) {
        this.listeners.delete(owner);
        this.snapshots.delete(owner);
      }
    };
  }

  /** The hosts owned by `owner`; the same array until they change. */
  getSnapshot(owner: HostOwner): readonly MarkdownHostEntry[] {
    let snapshot = this.snapshots.get(owner);
    if (!snapshot) {
      snapshot = this.compute(owner);
      this.snapshots.set(owner, snapshot);
    }
    return snapshot;
  }

  private compute(owner: HostOwner): readonly MarkdownHostEntry[] {
    const result: MarkdownHostEntry[] = [];
    for (const {entry, owner: entryOwner} of this.hosts.values()) {
      if (entryOwner === owner) result.push(entry);
    }
    return result;
  }

  private publish(owner: HostOwner): void {
    if (!this.listeners.has(owner)) {
      this.snapshots.delete(owner);
      return;
    }
    this.snapshots.set(owner, this.compute(owner));
    for (const listener of this.listeners.get(owner) ?? []) listener();
  }
}

const markdownHosts = new MarkdownHosts();

/**
 * Defines `<a2ui-react-markdown>` on first use, so importing the package does
 * not need a DOM.
 */
function defineMarkdownHost(): void {
  if (customElements.get(TAG)) return;
  customElements.define(
    TAG,
    class extends HTMLElement {
      connectedCallback() {
        this.style.display = 'contents';
        const owner = ownerAbove(this);
        if (owner) markdownHosts.add(this, this.getAttribute(ATTRIBUTE) ?? '', owner);
      }

      disconnectedCallback() {
        // Deferred, so re-parenting keeps the portal and its React state.
        queueMicrotask(() => {
          if (!this.isConnected) markdownHosts.delete(this);
        });
      }
    },
  );
}

/** Escapes text for a double-quoted HTML attribute value. */
function escapeAttribute(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/** The Markdown renderer `A2uiSurface` registers with web_core for `MarkdownComponentContext`. */
export const renderMarkdownHost: MarkdownRenderer = async (
  markdown: string,
  options?: MarkdownRendererOptions,
) => {
  defineMarkdownHost();
  let urlCheck = '';
  if (options?.sanitizeUrl) {
    const id = String(nextUrlCheckId++);
    pendingUrlCheckers.set(id, options.sanitizeUrl);
    if (pendingUrlCheckers.size > MAX_PENDING_URL_CHECKERS) {
      pendingUrlCheckers.delete(pendingUrlCheckers.keys().next().value!);
    }
    urlCheck = ` ${URL_CHECK_ATTRIBUTE}="${id}"`;
  }
  return `<${TAG} ${ATTRIBUTE}="${escapeAttribute(markdown)}"${urlCheck}></${TAG}>`;
};

/** How many mounted surfaces have registered `renderMarkdownHost`. */
let hostRendererUsers = 0;
/** The renderer web_core had before the first of those surfaces registered it. */
let rendererBeforeHosts: MarkdownRenderer | undefined;

/**
 * Registers `renderMarkdownHost` with web_core for a surface that has a
 * Markdown component, and returns the function that releases it. When the last
 * such surface releases it, the renderer web_core had before comes back, unless
 * something replaced `renderMarkdownHost` in the meantime.
 */
export function registerMarkdownHostRenderer(): () => void {
  if (hostRendererUsers++ === 0) {
    rendererBeforeHosts = getMarkdownRenderer();
  }
  setMarkdownRenderer(renderMarkdownHost);
  return () => {
    if (--hostRendererUsers === 0) {
      pendingUrlCheckers.clear();
      if (getMarkdownRenderer() === renderMarkdownHost) {
        setMarkdownRenderer(rendererBeforeHosts);
      }
    }
  };
}

/**
 * Portals the component in `MarkdownComponentContext` into each Markdown host
 * owned by `owner`. Renders nothing when the context has no component.
 */
export const HostedMarkdown: React.FC<{owner: HostOwner}> = ({owner}) => {
  const Component = useContext(MarkdownComponentContext);
  return Component ? <MarkdownPortals owner={owner} component={Component} /> : null;
};

const MarkdownPortals: React.FC<{
  owner: HostOwner;
  component: ComponentType<MarkdownComponentProps>;
}> = ({owner, component: Component}) => {
  const subscribe = useCallback(
    (listener: () => void) => markdownHosts.subscribe(owner, listener),
    [owner],
  );
  const getSnapshot = useCallback(() => markdownHosts.getSnapshot(owner), [owner]);
  const hosts = useSyncExternalStore(subscribe, getSnapshot);
  return (
    <>
      {hosts.map(({host, markdown, sanitizeUrl, key}) =>
        createPortal(<Component markdown={markdown} sanitizeUrl={sanitizeUrl} />, host, key),
      )}
    </>
  );
};

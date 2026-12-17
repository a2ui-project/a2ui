/*
 * Copyright 2024 Google LLC
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *      https://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import assert from 'node:assert/strict';
import {after, afterEach, before, describe, it} from 'node:test';

import {JSDOM} from 'jsdom';

import {
  Catalog,
  createFunctionImplementation,
  type FunctionImplementation,
} from '@a2ui/web_core/catalog';
import {MessageProcessor} from '@a2ui/web_core/processing';
import {
  _PRIVATE_DEFAULT_SIGNAL_IMPLEMENTATION,
  getValue,
  setSignalImplementation,
} from '@a2ui/web_core/reactivity';
import {NodeResolver} from '@a2ui/web_core/resolution';
import {
  A2UI_ELEMENT_CONNECTED_EVENT,
  type A2uiWebComponentElement,
  type CheckableResolvedProps,
  isWebComponentImplementation,
  registerUniversalElement,
  type WebComponentImplementation,
} from '@a2ui/web_core/universal/host';

import {injectFoundationStyles} from '../styles/inject.js';
import {defineFoundationComponent} from '../v1/schema.js';

const DOM_GLOBAL_KEYS = [
  'window',
  'document',
  'HTMLElement',
  'HTMLInputElement',
  'customElements',
  'Node',
  'Element',
  'Event',
  'CustomEvent',
] as const;

const TEST_CATALOG_ID = 'https://a2ui.org/test/foundation-element-test';

interface TestMount {
  rootEl: A2uiWebComponentElement;
  resolver: NodeResolver;
  updateComponents: (components: unknown[]) => void;
  updateData: (path: string, value: unknown) => void;
}

describe('A2uiFoundationElement & injectFoundationStyles', () => {
  let dom: JSDOM;
  let origGlobals: Record<string, unknown>;
  let testCatalog: Catalog<WebComponentImplementation>;
  let sanitizeImageUrl: typeof import('./foundation-element.js').sanitizeImageUrl;
  let seq = 0;
  const cleanups: Array<() => void> = [];

  before(async () => {
    dom = new JSDOM('<!doctype html><html><head></head><body></body></html>');
    origGlobals = {};
    for (const k of DOM_GLOBAL_KEYS) {
      origGlobals[k] = (globalThis as Record<string, unknown>)[k];
      (globalThis as Record<string, unknown>)[k] = dom.window[k];
    }

    const baseMod = await import('./foundation-element.js');
    const {A2uiFoundationElement} = baseMod;
    sanitizeImageUrl = baseMod.sanitizeImageUrl;

    const testSchemaCatalog = Catalog.fromJson({
      catalogId: TEST_CATALOG_ID,
      protocolVersion: '1.0',
      components: {
        TestText: {
          type: 'object',
          properties: {
            component: {const: 'TestText'},
            text: {$ref: 'common_types.json#/$defs/DynamicString'},
            visible: {$ref: 'common_types.json#/$defs/DynamicBoolean'},
          },
        },
        TestColumn: {
          type: 'object',
          properties: {
            component: {const: 'TestColumn'},
            children: {$ref: 'common_types.json#/$defs/ChildList'},
            visible: {$ref: 'common_types.json#/$defs/DynamicBoolean'},
          },
        },
        TestField: {
          allOf: [
            {$ref: 'common_types.json#/$defs/Checkable'},
            {
              type: 'object',
              properties: {
                component: {const: 'TestField'},
                label: {$ref: 'common_types.json#/$defs/DynamicString'},
                value: {$ref: 'common_types.json#/$defs/DynamicString'},
                errorText: {$ref: 'common_types.json#/$defs/DynamicString'},
                visible: {$ref: 'common_types.json#/$defs/DynamicBoolean'},
              },
            },
          ],
        },
      },
      functions: {
        required: {
          type: 'object',
          returnType: 'boolean',
          properties: {
            call: {const: 'required'},
            args: {
              type: 'object',
              properties: {
                value: {},
              },
            },
          },
        },
      },
    });

    const TestTextApi = testSchemaCatalog.components.get('TestText')!;

    class TestTextElement extends A2uiFoundationElement {
      static readonly tagName = 'a2ui-foundation-test-text';
      protected readonly api = TestTextApi;
      private spanEl?: HTMLSpanElement;

      protected override renderProps(props: Record<string, unknown>): void {
        if (!this.spanEl) {
          this.spanEl = this.ownerDocument.createElement('span');
          this.replaceChildren(this.spanEl);
        }
        this.spanEl.textContent = typeof props['text'] === 'string' ? props['text'] : '';
      }
    }

    const TestColumnApi = testSchemaCatalog.components.get('TestColumn')!;

    class TestColumnElement extends A2uiFoundationElement {
      static readonly tagName = 'a2ui-foundation-test-column';
      protected readonly api = TestColumnApi;

      protected override renderProps(props: Record<string, unknown>): void {
        this.reconcileChildList(this, props['children']);
      }
    }

    const TestFieldApi = testSchemaCatalog.components.get('TestField')!;

    class TestFieldElement extends A2uiFoundationElement {
      static readonly tagName = 'a2ui-foundation-test-field';
      protected readonly api = TestFieldApi;
      private labelEl?: HTMLLabelElement;
      private inputEl?: HTMLInputElement;
      private errorEl?: HTMLDivElement;

      protected override renderProps(props: Record<string, unknown>): void {
        if (!this.labelEl || !this.inputEl || !this.errorEl) {
          this.labelEl = this.ownerDocument.createElement('label');
          this.inputEl = this.ownerDocument.createElement('input');
          this.inputEl.id = `${this.domId}-input`;
          this.labelEl.htmlFor = this.inputEl.id;
          this.errorEl = this.ownerDocument.createElement('div');
          this.replaceChildren(this.labelEl, this.inputEl, this.errorEl);
          this.setAccessibilityTarget(this.inputEl);
        }
        this.labelEl.textContent = typeof props['label'] === 'string' ? props['label'] : '';
        const extra =
          typeof props['errorText'] === 'string' && props['errorText'].trim()
            ? props['errorText']
            : undefined;
        this.syncValidationErrors(this.errorEl, props as CheckableResolvedProps, extra);
      }
    }

    const testComponents = [
      defineFoundationComponent({
        api: TestTextApi,
        tagName: TestTextElement.tagName,
        element: TestTextElement,
      }),
      defineFoundationComponent({
        api: TestColumnApi,
        tagName: TestColumnElement.tagName,
        element: TestColumnElement,
      }),
      defineFoundationComponent({
        api: TestFieldApi,
        tagName: TestFieldElement.tagName,
        element: TestFieldElement,
      }),
    ];
    for (const comp of testComponents) {
      registerUniversalElement(comp);
    }

    const requiredFn: FunctionImplementation = createFunctionImplementation(
      testSchemaCatalog.functions.get('required')!,
      (args: Record<string, unknown>) => {
        const v = args['value'];
        return v !== null && v !== undefined && v !== '';
      },
    );
    testCatalog = testSchemaCatalog.withEntries(testComponents, [requiredFn]);
  });

  function mountSurface(
    components: unknown[],
    data: Record<string, unknown> = {},
    options?: {surfaceId?: string; container?: ParentNode},
  ): TestMount {
    const surfaceId = options?.surfaceId ?? `base-test-${++seq}`;
    const processor = new MessageProcessor([testCatalog]);
    processor.processMessages([
      {version: '1.0', createSurface: {surfaceId, catalogId: TEST_CATALOG_ID}},
      {version: '1.0', updateComponents: {surfaceId, components: components as never}},
      {version: '1.0', updateDataModel: {surfaceId, path: '/', value: data}},
    ]);
    const surface = processor.model.getSurface(surfaceId)!;
    const resolver = new NodeResolver(surface, testCatalog);
    const rootNode = getValue(resolver.rootNode)!;
    assert.ok(rootNode.impl && isWebComponentImplementation(rootNode.impl));
    const rootEl = document.createElement(rootNode.impl.tagName) as A2uiWebComponentElement;
    rootEl.node = rootNode;
    (options?.container ?? document.body).appendChild(rootEl);

    cleanups.push(() => {
      rootEl.remove();
      resolver.dispose();
      processor.dispose();
    });

    return {
      rootEl,
      resolver,
      updateComponents: next => {
        processor.processMessages([
          {version: '1.0', updateComponents: {surfaceId, components: next as never}},
        ]);
      },
      updateData: (path, value) => {
        processor.processMessages([{version: '1.0', updateDataModel: {surfaceId, path, value}}]);
      },
    };
  }

  afterEach(() => {
    while (cleanups.length > 0) {
      cleanups.pop()!();
    }
    document.body.innerHTML = '';
    document.head.querySelectorAll('style[data-a2ui-foundation-styles]').forEach(el => el.remove());
  });

  after(() => {
    for (const [k, v] of Object.entries(origGlobals)) {
      (globalThis as Record<string, unknown>)[k] = v;
    }
    dom.window.close();
  });

  it('toggles host hidden attribute and defers renderProps while visible is false', () => {
    const surface = mountSurface(
      [{id: 'root', component: 'TestText', text: 'Revealed', visible: {'@path': '/show'}}],
      {show: false},
    );

    const el = surface.rootEl;
    assert.equal(el.hidden, true);
    assert.equal(el.hasAttribute('hidden'), true);
    assert.equal(el.children.length, 0);

    surface.updateData('/show', true);
    assert.equal(el.hidden, false);
    assert.equal(el.hasAttribute('hidden'), false);
    assert.equal(el.children.length, 1);
    assert.equal(el.textContent, 'Revealed');

    surface.updateData('/show', false);
    assert.equal(el.hidden, true);
    assert.equal(el.hasAttribute('hidden'), true);
  });

  it('generates unique domIds across multiple surfaces and repeated template list items', () => {
    const s1 = mountSurface(
      [
        {id: 'root', component: 'TestColumn', children: ['sharedField']},
        {id: 'sharedField', component: 'TestField', label: 'Email'},
      ],
      {},
      {surfaceId: 'surface-a'},
    );
    const s2 = mountSurface(
      [
        {id: 'root', component: 'TestColumn', children: ['sharedField']},
        {id: 'sharedField', component: 'TestField', label: 'Email'},
      ],
      {},
      {surfaceId: 'surface-b'},
    );

    const input1 = s1.rootEl.querySelector('input')!;
    const label1 = s1.rootEl.querySelector('label')!;
    const input2 = s2.rootEl.querySelector('input')!;
    const label2 = s2.rootEl.querySelector('label')!;

    assert.ok(input1.id.length > 0);
    assert.ok(input2.id.length > 0);
    assert.notEqual(input1.id, input2.id);
    assert.equal(label1.htmlFor, input1.id);
    assert.equal(label2.htmlFor, input2.id);

    const listSurface = mountSurface(
      [
        {id: 'root', component: 'TestColumn', children: {componentId: 'itemField', path: '/items'}},
        {id: 'itemField', component: 'TestField', label: {'@path': 'label'}},
      ],
      {items: [{label: 'One'}, {label: 'Two'}, {label: 'Three'}]},
    );

    const listInputs = Array.from(listSurface.rootEl.querySelectorAll('input'));
    const listLabels = Array.from(listSurface.rootEl.querySelectorAll('label'));
    assert.equal(listInputs.length, 3);
    assert.equal(listLabels.length, 3);

    const ids = listInputs.map(input => input.id);
    assert.equal(new Set(ids).size, 3);
    for (let i = 0; i < 3; i++) {
      assert.equal(listLabels[i]!.htmlFor, listInputs[i]!.id);
    }

    const reconciledChildren = Array.from(listSurface.rootEl.querySelectorAll('[data-a2ui-id]'));
    assert.equal(reconciledChildren.length, 3);
    assert.deepEqual(
      reconciledChildren.map(el => el.getAttribute('data-a2ui-id')),
      ['itemField', 'itemField', 'itemField'],
    );
  });

  it('injects foundation styles into ShadowRoot and ownerDocument.head idempotently', async () => {
    document.head.querySelectorAll('style[data-a2ui-foundation-styles]').forEach(el => el.remove());

    const host = document.createElement('div');
    document.body.appendChild(host);
    const shadowRoot = host.attachShadow({mode: 'open'});

    mountSurface(
      [{id: 'root', component: 'TestText', text: 'In Shadow DOM'}],
      {},
      {container: shadowRoot},
    );
    await injectFoundationStyles(shadowRoot);

    const shadowStyles = shadowRoot.querySelectorAll('style[data-a2ui-foundation-styles="true"]');
    assert.equal(shadowStyles.length, 1);
    assert.equal(shadowRoot.firstElementChild, shadowStyles[0]);
    assert.ok((shadowStyles[0]!.textContent ?? '').length > 0);
    assert.equal(
      document.head.querySelectorAll('style[data-a2ui-foundation-styles="true"]').length,
      1,
    );

    mountSurface(
      [{id: 'root', component: 'TestText', text: 'Second'}],
      {},
      {container: shadowRoot},
    );
    await injectFoundationStyles(shadowRoot);
    assert.equal(
      shadowRoot.querySelectorAll('style[data-a2ui-foundation-styles="true"]').length,
      1,
    );
    assert.equal(
      document.head.querySelectorAll('style[data-a2ui-foundation-styles="true"]').length,
      1,
    );

    const hostStyle = document.createElement('style');
    hostStyle.textContent = '.host-override { color: red; }';
    document.head.appendChild(hostStyle);
    document.head.querySelectorAll('style[data-a2ui-foundation-styles]').forEach(el => el.remove());
    await injectFoundationStyles(document);
    await injectFoundationStyles(document);
    const injected = document.head.querySelectorAll('style[data-a2ui-foundation-styles="true"]');
    assert.equal(injected.length, 1);
    assert.equal(document.head.firstElementChild, injected[0]);
    hostStyle.remove();
  });

  it('uses Constructable Stylesheets (adoptedStyleSheets) when supported and skips injection if styles.css is loaded', async () => {
    const win = dom.window as unknown as {
      CSSStyleSheet?: new () => {cssText: string; replaceSync(css: string): void};
    };
    const origCssSheet = win.CSSStyleSheet;
    let createdCount = 0;
    class FakeSheet {
      cssText = '';
      constructor() {
        createdCount++;
      }
      replaceSync(css: string) {
        this.cssText = css;
      }
    }
    win.CSSStyleSheet = FakeSheet;

    const existingHostSheet = new FakeSheet();
    const fakeShadow = {
      nodeType: 11,
      host: document.createElement('div'),
      ownerDocument: document,
      adoptedStyleSheets: [existingHostSheet],
      querySelector: () => null,
      prepend: () => {
        throw new Error('Should not inject <style> when adoptedStyleSheets is available');
      },
    } as unknown as ShadowRoot & {adoptedStyleSheets: unknown[]};

    const origDocAdopted = Object.getOwnPropertyDescriptor(document, 'adoptedStyleSheets');
    Object.defineProperty(document, 'adoptedStyleSheets', {
      configurable: true,
      writable: true,
      value: [existingHostSheet],
    });

    try {
      await injectFoundationStyles(fakeShadow);
      await injectFoundationStyles(fakeShadow);
      assert.equal(createdCount, 2);
      assert.equal(fakeShadow.adoptedStyleSheets.length, 2);
      assert.equal(fakeShadow.adoptedStyleSheets[1], existingHostSheet);
      const docSheets = (document as unknown as {adoptedStyleSheets: unknown[]}).adoptedStyleSheets;
      assert.equal(docSheets.length, 2);
      assert.equal(docSheets[1], existingHostSheet);
    } finally {
      win.CSSStyleSheet = origCssSheet;
      if (origDocAdopted) {
        Object.defineProperty(document, 'adoptedStyleSheets', origDocAdopted);
      } else {
        delete (document as unknown as Record<string, unknown>)['adoptedStyleSheets'];
      }
    }

    document.head.querySelectorAll('style[data-a2ui-foundation-styles]').forEach(el => el.remove());
    document.documentElement.style.setProperty('--a2ui-foundation-styles-loaded', '1');
    try {
      await injectFoundationStyles(document);
      assert.equal(
        document.head.querySelectorAll('style[data-a2ui-foundation-styles="true"]').length,
        0,
      );
    } finally {
      document.documentElement.style.removeProperty('--a2ui-foundation-styles-loaded');
    }
  });

  it('dispatches A2UI_ELEMENT_CONNECTED_EVENT even when node is assigned after DOM connection', () => {
    const surface = mountSurface([{id: 'root', component: 'TestText', text: 'Late bind'}]);
    const rootNode = getValue(surface.resolver.rootNode)!;

    let events = 0;
    const listener = () => {
      events++;
    };
    document.body.addEventListener(A2UI_ELEMENT_CONNECTED_EVENT, listener);
    const lateEl = document.createElement('a2ui-foundation-test-text') as A2uiWebComponentElement;
    try {
      document.body.appendChild(lateEl);
      assert.equal(events, 0);
      lateEl.node = rootNode;
      assert.equal(events, 1);
    } finally {
      lateEl.remove();
      document.body.removeEventListener(A2UI_ELEMENT_CONNECTED_EVENT, listener);
    }
  });

  it('wires @accessibility label, description, live, and hidden attributes on host and target', () => {
    const bannerSurface = mountSurface(
      [
        {
          id: 'root',
          component: 'TestText',
          text: 'Notification',
          '@accessibility': {
            label: {'@path': '/label'},
            description: 'Live status region',
            live: 'polite',
            hidden: {'@path': '/hidden'},
          },
        },
      ],
      {label: 'Status', hidden: true},
    );

    const host = bannerSurface.rootEl;
    assert.equal(host.getAttribute('role'), 'group');
    assert.equal(host.getAttribute('aria-label'), 'Status');
    assert.equal(host.getAttribute('aria-description'), 'Live status region');
    assert.equal(host.getAttribute('aria-live'), 'polite');
    assert.equal(host.getAttribute('aria-hidden'), 'true');
    assert.equal(host.inert, true);
    assert.equal(host.hasAttribute('inert'), true);

    bannerSurface.updateData('/label', 'Updated status');
    bannerSurface.updateData('/hidden', false);
    assert.equal(host.getAttribute('aria-label'), 'Updated status');
    assert.equal(host.getAttribute('aria-hidden'), 'false');
    assert.equal(host.inert, false);
    assert.equal(host.hasAttribute('inert'), false);

    bannerSurface.updateComponents([{id: 'root', component: 'TestText', text: 'Notification'}]);
    assert.equal(host.getAttribute('role'), null);
    assert.equal(host.getAttribute('aria-label'), null);
    assert.equal(host.getAttribute('aria-description'), null);
    assert.equal(host.getAttribute('aria-live'), null);
    assert.equal(host.getAttribute('aria-hidden'), null);

    const fieldSurface = mountSurface([
      {
        id: 'root',
        component: 'TestField',
        '@accessibility': {
          label: 'Username',
          description: 'Enter your account handle',
          live: 'assertive',
        },
      },
    ]);

    const fieldHost = fieldSurface.rootEl;
    const input = fieldHost.querySelector('input')!;
    assert.equal(fieldHost.getAttribute('aria-live'), 'assertive');
    assert.equal(fieldHost.getAttribute('role'), null);
    assert.equal(fieldHost.getAttribute('aria-label'), null);
    assert.equal(input.getAttribute('aria-label'), 'Username');
    assert.equal(input.getAttribute('aria-description'), 'Enter your account handle');
  });

  it('sanitizeImageUrl rejects tab/newline/control obfuscated non-image data URLs', () => {
    assert.equal(sanitizeImageUrl('da\tta:text/html,<script>alert(1)</script>'), undefined);
    assert.equal(sanitizeImageUrl('data\n:text/html,<h1>x</h1>'), undefined);
    assert.equal(sanitizeImageUrl('\x01data:text/html,<script>alert(1)</script>'), undefined);
    assert.equal(sanitizeImageUrl('data:text/plain;base64,SGVsbG8='), undefined);

    assert.equal(
      sanitizeImageUrl('data\r:image/svg+xml,%3Csvg/%3E'),
      'data\r:image/svg+xml,%3Csvg/%3E',
    );
    assert.equal(sanitizeImageUrl('data:image/png;base64,AAAA'), 'data:image/png;base64,AAAA');
  });

  it('injectFoundationStyles handles detached documents, throwing adoptedStyleSheets, and caches getComputedStyle', async () => {
    const win = dom.window as unknown as {
      CSSStyleSheet?: new () => {replaceSync(css: string): void};
      getComputedStyle: typeof window.getComputedStyle;
    };
    const origCssSheet = win.CSSStyleSheet;
    class FakeSheet {
      replaceSync(_css: string) {}
    }
    win.CSSStyleSheet = FakeSheet;
    try {
      const detached = document.implementation.createHTMLDocument('detached');
      Object.defineProperty(detached, 'adoptedStyleSheets', {
        configurable: true,
        get: () => [],
        set: () => {
          throw new DOMException('NotAllowedError');
        },
      });
      await assert.doesNotReject(() => injectFoundationStyles(detached));
      assert.equal(
        detached.head.querySelectorAll('style[data-a2ui-foundation-styles="true"]').length,
        1,
      );

      const host = document.createElement('div');
      document.body.appendChild(host);
      const shadow = host.attachShadow({mode: 'open'});
      Object.defineProperty(shadow, 'adoptedStyleSheets', {
        configurable: true,
        get: () => [],
        set: () => {
          throw new DOMException('Read-only adoptedStyleSheets');
        },
      });
      await assert.doesNotReject(() => injectFoundationStyles(shadow));
      assert.equal(shadow.querySelectorAll('style[data-a2ui-foundation-styles="true"]').length, 1);
      host.remove();
    } finally {
      win.CSSStyleSheet = origCssSheet;
    }

    document.head.querySelectorAll('style[data-a2ui-foundation-styles]').forEach(el => el.remove());
    const origGetComputedStyle = win.getComputedStyle;
    let computedStyleCalls = 0;
    win.getComputedStyle = ((...args: Parameters<typeof window.getComputedStyle>) => {
      computedStyleCalls++;
      return origGetComputedStyle.apply(win, args);
    }) as typeof window.getComputedStyle;

    try {
      await injectFoundationStyles(document);
      assert.equal(computedStyleCalls, 1);
      await injectFoundationStyles(document);
      await injectFoundationStyles(document);
      assert.equal(computedStyleCalls, 1);

      document.head
        .querySelectorAll('style[data-a2ui-foundation-styles]')
        .forEach(el => el.remove());
      const extStyle = document.createElement('style');
      extStyle.textContent = ':root { --a2ui-foundation-styles-loaded: 1; }';
      document.head.appendChild(extStyle);
      try {
        computedStyleCalls = 0;
        await injectFoundationStyles(document);
        assert.equal(computedStyleCalls, 1);
        await injectFoundationStyles(document);
        await injectFoundationStyles(document);
        assert.equal(computedStyleCalls, 1);
        assert.equal(
          document.head.querySelectorAll('style[data-a2ui-foundation-styles="true"]').length,
          0,
        );
      } finally {
        extStyle.remove();
      }

      // Some browsers (e.g., Firefox in a hidden iframe) return null from getComputedStyle.
      document.head
        .querySelectorAll('style[data-a2ui-foundation-styles]')
        .forEach(el => el.remove());
      win.getComputedStyle = (() => null) as unknown as typeof window.getComputedStyle;
      await assert.doesNotReject(() => injectFoundationStyles(document));
      assert.equal(
        document.head.querySelectorAll('style[data-a2ui-foundation-styles="true"]').length,
        1,
      );
    } finally {
      win.getComputedStyle = origGetComputedStyle;
    }
  });

  it('preserves aria-invalid and aria-describedby across async HostAccessibility flushes when @checks clears with active extraErrorText', () => {
    const pendingFlushes: Array<() => void> = [];
    const flushEffects = () => {
      while (pendingFlushes.length > 0) {
        const batch = pendingFlushes.splice(0);
        for (const run of batch) {
          run();
        }
      }
    };
    setSignalImplementation({
      ..._PRIVATE_DEFAULT_SIGNAL_IMPLEMENTATION,
      effect: fn => {
        let disposed = false;
        let queued = false;
        let innerStop: (() => void) | undefined;
        const schedule = () => {
          if (queued || disposed) {
            return;
          }
          queued = true;
          pendingFlushes.push(() => {
            queued = false;
            if (!disposed) {
              runTracked();
            }
          });
        };
        const runTracked = () => {
          innerStop?.();
          let first = true;
          innerStop = _PRIVATE_DEFAULT_SIGNAL_IMPLEMENTATION.effect(() => {
            if (first) {
              first = false;
              fn();
            } else {
              schedule();
            }
          });
        };
        schedule();
        return () => {
          disposed = true;
          innerStop?.();
        };
      },
    });

    try {
      const surface = mountSurface(
        [
          {
            id: 'root',
            component: 'TestField',
            label: 'Code',
            value: {'@path': '/val'},
            errorText: {'@path': '/err'},
            '@checks': [
              {
                condition: {call: 'required', args: {value: {'@path': '/val'}}},
                message: 'Value is required',
              },
            ],
          },
        ],
        {val: '', err: 'Custom server error'},
      );
      flushEffects();

      const input = surface.rootEl.querySelector('input')!;
      assert.equal(input.getAttribute('aria-invalid'), 'true');
      assert.ok(input.getAttribute('aria-describedby'));

      surface.updateData('/val', 'ABC');
      flushEffects();

      assert.equal(input.getAttribute('aria-invalid'), 'true');
      assert.ok(input.getAttribute('aria-describedby'));

      surface.updateData('/err', '');
      flushEffects();

      assert.equal(input.getAttribute('aria-invalid'), null);
      assert.equal(input.getAttribute('aria-describedby'), null);
    } finally {
      setSignalImplementation(_PRIVATE_DEFAULT_SIGNAL_IMPLEMENTATION);
    }
  });

  it('cleans up extra validation ARIA state in teardownBindings when node is reassigned', () => {
    const surfaceA = mountSurface(
      [{id: 'root', component: 'TestField', label: 'Field A', errorText: 'Server rejected'}],
      {},
      {surfaceId: 'teardown-a'},
    );
    const surfaceB = mountSurface(
      [{id: 'root', component: 'TestField', label: 'Field B'}],
      {},
      {surfaceId: 'teardown-b'},
    );

    const el = surfaceA.rootEl as A2uiWebComponentElement;
    const input = el.querySelector('input')!;
    assert.equal(input.getAttribute('aria-invalid'), 'true');
    assert.ok(input.getAttribute('aria-describedby'));

    el.node = getValue(surfaceB.resolver.rootNode)!;
    assert.equal(input.getAttribute('aria-invalid'), null);
    assert.equal(input.getAttribute('aria-describedby'), null);
    assert.equal(el.hasAttribute('data-invalid'), false);
  });
});

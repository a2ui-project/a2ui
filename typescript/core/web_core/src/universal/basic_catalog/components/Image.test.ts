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

import * as assert from 'node:assert';
import {describe, it, before, after, beforeEach, afterEach} from 'node:test';
import {setupTestDom, teardownTestDom, asyncUpdate} from '../../../test/dom-setup.js';
import {
  ComponentContext,
  MessageProcessor,
  Catalog,
  SurfaceModel,
  Subscription,
} from '../../../v0_9/index.js';
import {
  type A2uiWebComponentElement,
  registerUniversalElement,
  type WebComponentImplementation,
} from '../../index.js';
import {ImageApi} from '../../../v0_9/basic_catalog/components/basic_components.js';
import {AllowlistUrlSecurityPolicy, PermissiveUrlSecurityPolicy} from '../../../security/index.js';

describe('Image Component', () => {
  let basicCatalog: Catalog<WebComponentImplementation>;

  before(async () => {
    setupTestDom();
    basicCatalog = (await import('../../../v0_9/basic_catalog/index.js')).basicCatalog;
    basicCatalog.components.forEach(c => registerUniversalElement(c));
  });

  after(teardownTestDom);

  let processor: MessageProcessor<WebComponentImplementation>;
  let surface: SurfaceModel;
  let element: A2uiWebComponentElement | null = null;
  let subscription: Subscription | null = null;

  beforeEach(() => {
    processor = new MessageProcessor([basicCatalog]);
    processor.processMessages([
      {
        version: 'v0.9',
        createSurface: {
          surfaceId: 'test-surface',
          catalogId: basicCatalog.id,
        },
      },
      {
        version: 'v0.9',
        updateComponents: {
          surfaceId: 'test-surface',
          components: [
            {
              id: 'comp1',
              component: 'Image',
              url: 'http://example.com/image.png',
              description: 'An example image',
              variant: 'avatar',
            },
          ],
        },
      },
    ]);
    surface = processor.model.getSurface('test-surface')!;
  });

  afterEach(() => {
    subscription?.unsubscribe();
    subscription = null;
    if (element) {
      element.remove();
      element = null;
    }
  });

  it('should render img element with correct attributes and classes', async () => {
    const el = document.createElement('a2ui-image') as A2uiWebComponentElement;
    element = el;
    document.body.appendChild(el);

    const context = new ComponentContext(surface, 'comp1');
    await asyncUpdate(el, e => {
      e.context = context;
    });

    assert.notStrictEqual(el, null);
    const img = el.querySelector('img');
    assert.notStrictEqual(img, null);
    assert.strictEqual(img?.getAttribute('src'), 'http://example.com/image.png');
    assert.strictEqual(img?.getAttribute('alt'), 'An example image');
    assert.strictEqual(img?.classList.contains('a2ui-image'), true);
    assert.strictEqual(img?.classList.contains('a2ui-image-avatar'), true);
  });

  it('should map fit="scaleDown" to valid CSS object-fit: scale-down', async () => {
    processor.processMessages([
      {
        version: 'v0.9',
        updateComponents: {
          surfaceId: 'test-surface',
          components: [
            {
              id: 'img_scaledown',
              component: 'Image',
              url: 'http://example.com/image.png',
              fit: 'scaleDown',
            },
          ],
        },
      },
    ]);

    const el = document.createElement('a2ui-image') as A2uiWebComponentElement;
    element = el;
    document.body.appendChild(el);

    const context = new ComponentContext(surface, 'img_scaledown');
    await asyncUpdate(el, e => {
      e.context = context;
    });

    const img = el.querySelector('img') as HTMLImageElement;
    assert.notStrictEqual(img, null);
    assert.strictEqual(img.style.objectFit, 'scale-down');
  });

  it('should allow data: URLs for inline images', async () => {
    const dataUrl =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    processor.processMessages([
      {
        version: 'v0.9',
        updateComponents: {
          surfaceId: 'test-surface',
          components: [
            {
              id: 'comp1',
              component: 'Image',
              url: dataUrl,
            },
          ],
        },
      },
    ]);

    const el = document.createElement('a2ui-image') as A2uiWebComponentElement;
    element = el;
    document.body.appendChild(el);

    const context = new ComponentContext(surface, 'comp1');
    await asyncUpdate(el, e => {
      e.context = context;
    });

    const img = el.querySelector('img');
    assert.notStrictEqual(img, null);
    assert.strictEqual(img?.getAttribute('src'), dataUrl);
  });

  it('should omit the img element when url uses a disallowed scheme', async () => {
    const disallowedUrls = [
      'javascript:alert(1)',
      'vbscript:msgbox(1)',
      'file:///etc/passwd',
      'blob:https://example.com/123',
      '//evil.example.com/pixel.png',
      '/\\evil.example.com/pixel.png',
      '/\t/evil.example.com/pixel.png',
      'http:evil.example.com/pixel.png',
      'https:evil.example.com/pixel.png',
    ];

    const el = document.createElement('a2ui-image') as A2uiWebComponentElement;
    element = el;
    document.body.appendChild(el);

    for (const badUrl of disallowedUrls) {
      processor.processMessages([
        {
          version: 'v0.9',
          updateComponents: {
            surfaceId: 'test-surface',
            components: [
              {
                id: 'comp1',
                component: 'Image',
                url: badUrl,
              },
            ],
          },
        },
      ]);

      const context = new ComponentContext(surface, 'comp1');
      await asyncUpdate(el, e => {
        e.context = context;
      });

      const img = el.querySelector('img');
      assert.strictEqual(img, null, `Expected img not to render for ${badUrl}`);
    }
  });

  describe('ImageApi schema validation', () => {
    it('should parse valid image with description', () => {
      const validImage = {
        url: 'https://example.com/image.png',
        description: 'An example image',
      };
      const parsed = ImageApi.schema.parse(validImage);
      assert.strictEqual(parsed.url, 'https://example.com/image.png');
      assert.strictEqual(parsed.description, 'An example image');
    });

    it('should parse valid image without description', () => {
      const validImage = {
        url: 'https://example.com/image.png',
      };
      const parsed = ImageApi.schema.parse(validImage);
      assert.strictEqual(parsed.url, 'https://example.com/image.png');
      assert.strictEqual(parsed.description, undefined);
    });

    it('should throw on invalid image', () => {
      const invalidImage = {
        url: 123, // Invalid type
      };
      assert.throws(() => ImageApi.schema.parse(invalidImage));
    });
  });

  it('resolves alt from accessibility.label with ?? so explicit empty string stays decorative', async () => {
    processor.processMessages([
      {
        version: 'v0.9',
        updateComponents: {
          surfaceId: 'test-surface',
          components: [
            {
              id: 'img_override',
              component: 'Image',
              url: 'https://example.com/photo.jpg',
              description: 'Fallback description',
              accessibility: {
                label: 'Accessible photo title',
                description: 'Detailed visual description',
              },
            },
            {
              id: 'img_decorative',
              component: 'Image',
              url: 'https://example.com/divider.jpg',
              description: 'Fallback description',
              accessibility: {
                label: '',
              },
            },
          ],
        },
      },
    ]);

    const el = document.createElement('a2ui-image') as A2uiWebComponentElement;
    element = el;
    document.body.appendChild(el);

    await asyncUpdate(el, e => {
      e.context = new ComponentContext(surface, 'img_override');
    });

    assert.strictEqual(el.hasAttribute('aria-label'), false);
    let img = el.querySelector('img');
    assert.strictEqual(img?.getAttribute('alt'), 'Accessible photo title');
    assert.strictEqual(img?.hasAttribute('aria-label'), false);
    assert.strictEqual(img?.getAttribute('aria-description'), 'Detailed visual description');

    await asyncUpdate(el, e => {
      e.context = new ComponentContext(surface, 'img_decorative');
    });

    img = el.querySelector('img');
    assert.strictEqual(img?.getAttribute('alt'), '');
    assert.strictEqual(img?.hasAttribute('aria-label'), false);
    assert.strictEqual(img?.hasAttribute('aria-description'), false);
  });
  it('runs the URL baseline even when the resolver does not check url', async () => {
    const svg = 'data:image/svg+xml,%3Csvg%20onload%3Dalert(1)%2F%3E';
    const unmarkedCatalog = Catalog.fromJson(
      {
        catalogId: 'https://example.com/unmarked-image/v0.9',
        components: {
          Image: {
            type: 'object',
            properties: {
              component: {const: 'Image'},
              url: {$ref: 'common_types.json#/$defs/DynamicString'},
            },
            required: ['component', 'url'],
          },
        },
      },
      '0.9',
    );
    for (const allowSvg of [false, true]) {
      const policy = new PermissiveUrlSecurityPolicy(
        allowSvg ? {allowedMediaDataTypes: ['image/svg+xml']} : undefined,
      );
      const svgProcessor = new MessageProcessor([unmarkedCatalog], undefined, {
        urlSecurityPolicy: policy,
      });
      try {
        svgProcessor.processMessages([
          {version: 'v0.9', createSurface: {surfaceId: 's', catalogId: unmarkedCatalog.id}},
          {
            version: 'v0.9',
            updateComponents: {
              surfaceId: 's',
              components: [{id: 'img', component: 'Image', url: svg}],
            },
          },
        ]);
        const el = document.createElement('a2ui-image') as A2uiWebComponentElement;
        element = el;
        document.body.appendChild(el);
        await asyncUpdate(el, e => {
          e.context = new ComponentContext(svgProcessor.model.getSurface('s')!, 'img');
        });
        assert.strictEqual(
          el.querySelector('img')?.getAttribute('src') ?? null,
          allowSvg ? svg : null,
        );
        el.remove();
        element = null;
      } finally {
        svgProcessor.dispose();
      }
    }
  });

  it('renders the rewritten URL, and no src while the bound URL is blocked', async () => {
    const policy = new AllowlistUrlSecurityPolicy({
      media: ['cdn.example.com'],
      rewrite: {media: url => `https://proxy.example/?u=${encodeURIComponent(url)}`},
    });
    const policyProcessor = new MessageProcessor([basicCatalog], undefined, {
      urlSecurityPolicy: policy,
    });
    policyProcessor.processMessages([
      {version: 'v0.9', createSurface: {surfaceId: 's', catalogId: basicCatalog.id}},
      {
        version: 'v0.9',
        updateComponents: {
          surfaceId: 's',
          components: [{id: 'img', component: 'Image', url: {path: '/photo'}}],
        },
      },
      {
        version: 'v0.9',
        updateDataModel: {surfaceId: 's', path: '/photo', value: 'https://cdn.example.com/a.png'},
      },
    ]);
    const policySurface = policyProcessor.model.getSurface('s')!;
    const warnings: Array<{code: string; redactedUrl?: unknown}> = [];
    policySurface.onWarning.subscribe(w => {
      warnings.push(w as never);
    });
    const el = document.createElement('a2ui-image') as A2uiWebComponentElement;
    element = el;
    document.body.appendChild(el);
    await asyncUpdate(el, e => {
      e.context = new ComponentContext(policySurface, 'img');
    });
    const src = () => el.querySelector('img')?.getAttribute('src') ?? null;
    const proxied = (url: string) => `https://proxy.example/?u=${encodeURIComponent(url)}`;
    assert.strictEqual(src(), proxied('https://cdn.example.com/a.png'));

    const steps: Array<[string, string | null]> = [
      ['https://evil.example/?d=secret', null],
      ['https://cdn.example.com/b.png', proxied('https://cdn.example.com/b.png')],
      ['https://evil.example/?d=secret', null],
    ];
    for (const [url, expected] of steps) {
      await asyncUpdate(el, () => {
        policySurface.dataModel.set('/photo', url);
      });
      await new Promise(r => setTimeout(r, 0));
      await asyncUpdate(el);
      assert.strictEqual(src(), expected, url);
    }
    // Reported once, redacted.
    assert.deepStrictEqual(
      warnings.map(w => [w.code, w.redactedUrl]),
      [['URL_BLOCKED', 'https://evil.example']],
    );
    policyProcessor.dispose();
  });

  it('enforces the host allowlist on unmarked and none-marked catalogs and avoids double-checking embed-marked props', async () => {
    const policy = new AllowlistUrlSecurityPolicy({
      media: ['cdn.example.com'],
      embed: ['cdn.example.com'],
      rewrite: {
        embed: url => `https://proxy.example/?u=${encodeURIComponent(url)}`,
      },
    });
    const cases: Array<{
      name: string;
      urlSchema: Record<string, unknown>;
      url: string;
      expectedSrc: string | null;
    }> = [
      {
        name: 'unmarked blocks disallowed host',
        urlSchema: {$ref: 'common_types.json#/$defs/DynamicString'},
        url: 'https://evil.example/a.png',
        expectedSrc: null,
      },
      {
        name: 'unmarked allows allowlisted host',
        urlSchema: {$ref: 'common_types.json#/$defs/DynamicString'},
        url: 'https://cdn.example.com/a.png',
        expectedSrc: 'https://cdn.example.com/a.png',
      },
      {
        name: 'none-marked still enforces host allowlist',
        urlSchema: {$ref: 'common_types.json#/$defs/DynamicString', 'x-a2ui-url-context': 'none'},
        url: 'https://evil.example/a.png',
        expectedSrc: null,
      },
      {
        name: 'embed-marked keeps binder rewrite without double-checking',
        urlSchema: {$ref: 'common_types.json#/$defs/DynamicString', 'x-a2ui-url-context': 'embed'},
        url: 'https://cdn.example.com/a.png',
        expectedSrc: `https://proxy.example/?u=${encodeURIComponent('https://cdn.example.com/a.png')}`,
      },
    ];
    for (const tc of cases) {
      const cat = Catalog.fromJson(
        {
          catalogId: `https://example.com/img-case/${encodeURIComponent(tc.name)}`,
          components: {
            Image: {
              type: 'object',
              properties: {component: {const: 'Image'}, url: tc.urlSchema},
              required: ['component', 'url'],
            },
          },
        },
        '0.9',
      );
      const mp = new MessageProcessor([cat], undefined, {urlSecurityPolicy: policy});
      try {
        mp.processMessages([
          {version: 'v0.9', createSurface: {surfaceId: 's', catalogId: cat.id}},
          {
            version: 'v0.9',
            updateComponents: {
              surfaceId: 's',
              components: [{id: 'img', component: 'Image', url: tc.url}],
            },
          },
        ]);
        const el = document.createElement('a2ui-image') as A2uiWebComponentElement;
        element = el;
        document.body.appendChild(el);
        await asyncUpdate(el, e => {
          e.context = new ComponentContext(mp.model.getSurface('s')!, 'img');
        });
        assert.strictEqual(
          el.querySelector('img')?.getAttribute('src') ?? null,
          tc.expectedSrc,
          tc.name,
        );
        el.remove();
        element = null;
      } finally {
        mp.dispose();
      }
    }
  });
});

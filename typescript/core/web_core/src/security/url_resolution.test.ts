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
import {describe, it} from 'node:test';

import {z} from 'zod';

import {basicCatalog} from '../catalogs/basic/v1/catalog.js';
import {
  A2uiCatalogError,
  A2uiExpressionError,
  A2uiUrlBlockedError,
  AgentFunction,
  AllowlistUrlSecurityPolicy,
  Catalog,
  ComponentContext,
  ComponentModel,
  createFunctionImplementation,
  DataContext,
  DataModel,
  GenericBinder,
  getValue,
  embedUrl,
  mapErrorToRendererMessage,
  mediaUrl,
  MessageProcessor,
  NodeResolver,
  PermissiveUrlSecurityPolicy,
  ResolvedBinding,
  RpcErrorCode,
  spec,
  specDef,
  SurfaceModel,
  navigationUrl,
  nonUrl,
  type A2uiErrorPayload,
  type A2uiWarningPayload,
  type ComponentApi,
  type UrlCheckInfo,
  type UrlContext,
  type ResolveA2uiProp,
  type ResolveA2uiProps,
  type UrlSecurityPolicy,
} from '../index.js';
import {ImageApi as v1ImageApi} from '../catalogs/basic/v1/components/basic_components.js';
import {ImageApi as v09ImageApi} from '../v0_9/basic_catalog/components/basic_components.js';
import {basicCatalog as v09BasicCatalog} from '../v0_9/basic_catalog/catalog.js';
import {executeOpenUrl} from '../common/basic_functions.js';
import {
  ChildListSchema,
  DataBindingSchema,
  DynamicStringListSchema,
  DynamicStringSchema,
  FunctionCallSchema,
} from '../v1_0/schema/common-types.js';
import {RpcHandler} from '../rpc/index.js';
import {filterUrls, scrapeUrlFilter, unwrapLazyUrlFilter} from './url_filter.js';
import {strictestUrlContext} from './url_schema.js';
import {resolvedUrlContextForProperty} from '../resolution/generic-binder.js';

const BASIC_ID = 'https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json';
const CUSTOM_ID = 'https://example.com/custom/catalog.json';

const ProductCardApi = {
  name: 'ProductCard',
  schema: z.object({
    title: z.string().optional(),
    imageUrl: mediaUrl('Product photo.'),
    items: z.array(z.object({thumbUrl: mediaUrl(), label: z.string()})).optional(),
    tileUrl: z.string().optional(),
  }),
} satisfies ComponentApi;

const customCatalog = new Catalog(CUSTOM_ID, '1.0', [ProductCardApi]);

/** A policy that records what it sees and allows only `cdn.example.com`. */
class RecordingPolicy implements UrlSecurityPolicy {
  readonly calls: Array<{url: string; context: UrlContext; info?: UrlCheckInfo}> = [];
  private readonly inner = new AllowlistUrlSecurityPolicy({media: ['cdn.example.com']});
  sanitizeUrl(url: string, context: UrlContext, info?: UrlCheckInfo) {
    this.calls.push({url, context, info});
    return this.inner.sanitizeUrl(url, context, info);
  }
}

function createProcessor(urlSecurityPolicy?: UrlSecurityPolicy, extra = {}) {
  const errors: A2uiErrorPayload[] = [];
  const catalogs: Catalog<any>[] = [basicCatalog, customCatalog];
  const processor = new MessageProcessor<ComponentApi>(catalogs, undefined, {
    urlSecurityPolicy,
    ...extra,
  });
  return {processor, errors};
}

function createSurface(
  processor: MessageProcessor<any>,
  components: Array<Record<string, unknown>>,
  options: {catalogId?: string; dataModel?: Record<string, unknown>} = {},
) {
  processor.processMessages([
    {
      version: '1.0',
      createSurface: {surfaceId: 's1', catalogId: options.catalogId ?? BASIC_ID},
    },
    {version: '1.0', updateComponents: {surfaceId: 's1', components}},
    ...(options.dataModel
      ? [{version: '1.0', updateDataModel: {surfaceId: 's1', path: '/', value: options.dataModel}}]
      : []),
  ] as never);
  const surface = processor.model.getSurface('s1')!;
  const warnings: A2uiWarningPayload[] = [];
  const errors: A2uiErrorPayload[] = [];
  surface.onWarning.subscribe(w => {
    warnings.push(w);
  });
  surface.onError.subscribe(e => {
    errors.push(e);
  });
  return {surface, warnings, errors};
}

function bind(surface: SurfaceModel<any>, componentId: string) {
  const model = surface.componentsModel.get(componentId)!;
  const api = model.catalog.components.get(model.type)!;
  const binder = new GenericBinder<any>(new ComponentContext(surface, componentId), api.schema);
  binder.subscribe(() => {});
  return binder;
}

const flush = () => new Promise(resolve => setTimeout(resolve, 0));

function surfaceWithPolicy(catalog: Catalog<any>, urlSecurityPolicy: UrlSecurityPolicy) {
  return new SurfaceModel(
    's',
    catalog,
    undefined,
    undefined,
    false,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    {urlSecurityPolicy},
  );
}

describe('URL security policy plumbing', () => {
  it('gives every surface the processor policy', () => {
    const policy = new RecordingPolicy();
    const {processor} = createProcessor(policy);
    const {surface} = createSurface(processor, [{id: 'root', component: 'Text', text: 'hi'}]);
    assert.strictEqual(surface.urlSecurityPolicy, policy);
  });

  it('defaults to the permissive policy', () => {
    const {processor} = createProcessor();
    const {surface} = createSurface(processor, [{id: 'root', component: 'Text', text: 'hi'}]);
    assert.ok(surface.urlSecurityPolicy instanceof PermissiveUrlSecurityPolicy);
    const standalone = new SurfaceModel('x', basicCatalog);
    assert.ok(standalone.urlSecurityPolicy instanceof PermissiveUrlSecurityPolicy);
    assert.strictEqual(
      standalone.sanitizeUrl('https://any.example/', 'media'),
      'https://any.example/',
    );
    assert.strictEqual(standalone.sanitizeUrl('javascript:alert(1)', 'navigation'), undefined);
  });

  it('fills in the component details on ComponentContext.sanitizeUrl', () => {
    const policy = new RecordingPolicy();
    const {processor} = createProcessor(policy);
    const {surface} = createSurface(processor, [{id: 'root', component: 'Text', text: 'hi'}]);
    const context = new ComponentContext(surface, 'root');
    assert.strictEqual(
      context.sanitizeUrl('https://cdn.example.com/t.png', 'media', {propertyName: 'tile'}),
      'https://cdn.example.com/t.png',
    );
    assert.deepStrictEqual(policy.calls.at(-1), {
      url: 'https://cdn.example.com/t.png',
      context: 'media',
      info: {
        catalogId: BASIC_ID,
        componentType: 'Text',
        componentId: 'root',
        propertyName: 'tile',
        surfaceId: 's1',
      },
    });
  });

  it('applies the default policy on a DataContext without a surface', () => {
    const ctx = new DataContext(new DataModel({}), '/');
    assert.strictEqual(
      ctx.sanitizeUrl('https://any.example/', 'navigation'),
      'https://any.example/',
    );
    assert.strictEqual(ctx.sanitizeUrl('javascript:alert(1)', 'navigation'), undefined);
  });

  it('reports a blocked URL once as a URL_BLOCKED warning', async () => {
    const {processor} = createProcessor(new RecordingPolicy());
    const {surface, warnings} = createSurface(processor, [
      {id: 'root', component: 'Text', text: 'hi'},
    ]);
    const context = new ComponentContext(surface, 'root');
    context.sanitizeUrl('https://evil.example/a.png', 'media', {propertyName: 'p'});
    context.sanitizeUrl('https://evil.example/a.png', 'media', {propertyName: 'p'});
    await flush();
    assert.strictEqual(warnings.length, 1);
    assert.strictEqual(warnings[0].code, 'URL_BLOCKED');
    assert.strictEqual(warnings[0]['redactedUrl'], 'https://evil.example');
    assert.strictEqual(warnings[0]['url'], undefined);
    assert.strictEqual(warnings[0]['componentId'], 'root');
    assert.strictEqual(warnings[0].surfaceId, 's1');
  });

  it('drops a blocked basic theme iconUrl and warns', async () => {
    const policy = new AllowlistUrlSecurityPolicy({media: ['cdn.example.com']});
    const processor = new MessageProcessor([v09BasicCatalog], undefined, {
      urlSecurityPolicy: policy,
    });
    const warnings: A2uiWarningPayload[] = [];
    processor.model.onSurfaceCreated.subscribe(s => {
      s.onWarning.subscribe(w => {
        warnings.push(w);
      });
    });
    processor.processMessages([
      {
        version: 'v0.9',
        createSurface: {
          surfaceId: 'blocked',
          catalogId: v09BasicCatalog.id,
          theme: {iconUrl: 'https://evil.example/i.png', agentDisplayName: 'A'},
        },
      },
      {
        version: 'v0.9',
        createSurface: {
          surfaceId: 'allowed',
          catalogId: v09BasicCatalog.id,
          theme: {iconUrl: 'https://cdn.example.com/i.png'},
        },
      },
    ] as never);
    await flush();
    assert.deepStrictEqual(processor.model.getSurface('blocked')!.theme, {agentDisplayName: 'A'});
    assert.deepStrictEqual(processor.model.getSurface('allowed')!.theme, {
      iconUrl: 'https://cdn.example.com/i.png',
    });
    assert.deepStrictEqual(
      warnings.map(w => [w.code, w.surfaceId, w['propertyName']]),
      [['URL_BLOCKED', 'blocked', 'theme.iconUrl']],
    );
  });

  it('asks the policy once about a blocked theme iconUrl', async () => {
    const policy = new RecordingPolicy();
    const processor = new MessageProcessor([v09BasicCatalog], undefined, {
      urlSecurityPolicy: policy,
    });
    const warnings: A2uiWarningPayload[] = [];
    processor.model.onSurfaceCreated.subscribe(s => {
      s.onWarning.subscribe(w => {
        warnings.push(w);
      });
    });
    processor.processMessages([
      {
        version: 'v0.9',
        createSurface: {
          surfaceId: 's',
          catalogId: v09BasicCatalog.id,
          theme: {iconUrl: 'https://evil.example/i.png'},
        },
      },
    ] as never);
    await flush();
    assert.deepStrictEqual(
      policy.calls.map(c => c.info?.propertyName),
      ['theme.iconUrl'],
    );
    assert.strictEqual(warnings.length, 1);
  });

  it('applies a rewritten basic theme iconUrl', async () => {
    const processor = new MessageProcessor([v09BasicCatalog], undefined, {
      urlSecurityPolicy: {
        sanitizeUrl: url => `https://proxy.example/?u=${encodeURIComponent(url)}`,
      },
    });
    processor.processMessages([
      {
        version: 'v0.9',
        createSurface: {
          surfaceId: 's',
          catalogId: v09BasicCatalog.id,
          theme: {iconUrl: 'https://cdn.example.com/i.png', agentDisplayName: 'A'},
        },
      },
    ] as never);
    await flush();
    assert.deepStrictEqual(processor.model.getSurface('s')!.theme, {
      iconUrl: 'https://proxy.example/?u=https%3A%2F%2Fcdn.example.com%2Fi.png',
      agentDisplayName: 'A',
    });
  });
});

describe('URL property resolution', () => {
  it('filters basic catalog media props through the policy', () => {
    const {processor} = createProcessor(new RecordingPolicy());
    const {surface} = createSurface(processor, [
      {id: 'root', component: 'Column', children: ['ok', 'bad', 'video', 'audio']},
      {id: 'ok', component: 'Image', url: 'https://cdn.example.com/a.png'},
      {id: 'bad', component: 'Image', url: 'https://evil.example/a.png'},
      {
        id: 'video',
        component: 'Video',
        url: 'https://evil.example/v.mp4',
        posterUrl: 'https://cdn.example.com/p.png',
      },
      {id: 'audio', component: 'AudioPlayer', url: 'https://evil.example/a.mp3'},
    ]);
    assert.strictEqual(bind(surface, 'ok').snapshot.url, 'https://cdn.example.com/a.png');
    assert.strictEqual(bind(surface, 'bad').snapshot.url, undefined);
    const video = bind(surface, 'video').snapshot;
    assert.strictEqual(video.url, undefined);
    assert.strictEqual(video.posterUrl, 'https://cdn.example.com/p.png');
    assert.strictEqual(bind(surface, 'audio').snapshot.url, undefined);
  });

  it('filters the basic media props of a catalog with another ID', () => {
    const demo = new Catalog(CUSTOM_ID, '1.0', [...basicCatalog.components.values()]);
    const processor = new MessageProcessor([demo], undefined, {
      urlSecurityPolicy: new RecordingPolicy(),
    });
    const {surface} = createSurface(
      processor,
      [{id: 'root', component: 'Image', url: 'https://evil.example/a.png'}],
      {catalogId: CUSTOM_ID},
    );
    assert.strictEqual(bind(surface, 'root').snapshot.url, undefined);
  });

  it('filters the media props of the basic catalog loaded from its JSON document', () => {
    const loaded = Catalog.fromJson(basicCatalog.toJson());
    const processor = new MessageProcessor(
      [loaded as unknown as Catalog<ComponentApi>],
      undefined,
      {
        urlSecurityPolicy: new RecordingPolicy(),
      },
    );
    const {surface} = createSurface(processor, [
      {id: 'root', component: 'Image', url: 'https://evil.example/a.png'},
    ]);
    assert.strictEqual(bind(surface, 'root').snapshot.url, undefined);
  });

  it('filters data-bound values and recomputes them when the data changes', async () => {
    const {processor} = createProcessor(new RecordingPolicy());
    const {surface, warnings} = createSurface(
      processor,
      [{id: 'root', component: 'Image', url: {'@path': '/photo'}}],
      {dataModel: {photo: 'https://cdn.example.com/a.png'}},
    );
    const binder = bind(surface, 'root');
    assert.strictEqual(binder.snapshot.url, 'https://cdn.example.com/a.png');

    surface.dataModel.set('/photo', 'https://evil.example/?d=secret');
    await flush();
    assert.strictEqual(binder.snapshot.url, undefined);
    assert.deepStrictEqual(
      warnings.map(w => [w.code, w['componentId'], w['propertyName'], w['context']]),
      [['URL_BLOCKED', 'root', 'url', 'media']],
    );

    surface.dataModel.set('/photo', 'https://cdn.example.com/b.png');
    await flush();
    assert.strictEqual(binder.snapshot.url, 'https://cdn.example.com/b.png');
  });

  it('filters formatString results after they resolve', async () => {
    const {processor} = createProcessor(new RecordingPolicy());
    const {surface} = createSurface(
      processor,
      [
        {
          id: 'root',
          component: 'Image',
          url: {'@call': 'formatString', args: {value: 'https://${/host}/x.png?d=${/secret}'}},
        },
      ],
      {dataModel: {host: 'cdn.example.com', secret: 's3cr3t'}},
    );
    const binder = bind(surface, 'root');
    assert.strictEqual(binder.snapshot.url, 'https://cdn.example.com/x.png?d=s3cr3t');
    surface.dataModel.set('/host', 'evil.example');
    await flush();
    assert.strictEqual(binder.snapshot.url, undefined);
  });

  it('filters annotated props of custom components, including nested ones', () => {
    const policy = new RecordingPolicy();
    const {processor} = createProcessor(policy);
    const {surface} = createSurface(
      processor,
      [
        {
          id: 'root',
          component: 'ProductCard',
          imageUrl: 'https://evil.example/a.png',
          items: [
            {thumbUrl: 'https://cdn.example.com/1.png', label: 'one'},
            {thumbUrl: 'https://evil.example/2.png', label: 'two'},
          ],
          tileUrl: 'https://evil.example/tile.png',
        },
      ],
      {catalogId: CUSTOM_ID},
    );
    const props = bind(surface, 'root').snapshot;
    assert.strictEqual(props.imageUrl, undefined);
    assert.deepStrictEqual(
      props.items.map((i: {thumbUrl?: string}) => i.thumbUrl),
      ['https://cdn.example.com/1.png', undefined],
    );
    // `tileUrl` is not annotated, so it is not a URL as far as the resolver knows.
    assert.strictEqual(props.tileUrl, 'https://evil.example/tile.png');
    assert.ok(
      policy.calls.some(c => c.info?.propertyName === 'items[].thumbUrl'),
      JSON.stringify(policy.calls.map(c => c.info?.propertyName)),
    );
  });

  it('checks each resolved value once, so a rewritten URL is not checked again', () => {
    const policy = new AllowlistUrlSecurityPolicy({
      media: ['cdn.other.com'],
      rewrite: {media: url => `https://proxy.example.com/?u=${encodeURIComponent(url)}`},
    });
    const calls: string[] = [];
    const recording: UrlSecurityPolicy = {
      sanitizeUrl: (url, context, info) => {
        calls.push(url);
        return policy.sanitizeUrl(url, context, info);
      },
    };
    const {processor} = createProcessor(recording);
    const {surface} = createSurface(processor, [
      {id: 'root', component: 'Image', url: 'https://cdn.other.com/a.png'},
    ]);
    const binder = bind(surface, 'root');
    assert.strictEqual(
      binder.snapshot.url,
      'https://proxy.example.com/?u=https%3A%2F%2Fcdn.other.com%2Fa.png',
    );
    assert.ok(
      calls.every(url => url === 'https://cdn.other.com/a.png'),
      JSON.stringify(calls),
    );
  });

  it('leaves components outside any annotation untouched without a policy', () => {
    const {processor} = createProcessor();
    const {surface} = createSurface(processor, [
      {id: 'root', component: 'Image', url: 'https://any.example/a.png'},
    ]);
    assert.strictEqual(bind(surface, 'root').snapshot.url, 'https://any.example/a.png');
  });

  it('applies the baseline without a policy', () => {
    const {processor} = createProcessor();
    const {surface} = createSurface(processor, [
      {id: 'root', component: 'Image', url: 'javascript:alert(1)'},
    ]);
    assert.strictEqual(bind(surface, 'root').snapshot.url, undefined);
  });

  it('works on a standalone surface built without a processor', () => {
    const withComponent = (surface: SurfaceModel<any>) => {
      surface.componentsModel.addComponent(
        new ComponentModel(
          'c',
          'ProductCard',
          {imageUrl: 'https://evil.example/a.png'},
          customCatalog,
        ),
      );
      return surface;
    };
    const permissive = withComponent(new SurfaceModel('s', customCatalog));
    assert.strictEqual(bind(permissive, 'c').snapshot.imageUrl, 'https://evil.example/a.png');
    const strict = withComponent(
      surfaceWithPolicy(
        customCatalog,
        new AllowlistUrlSecurityPolicy({media: ['cdn.example.com']}),
      ),
    );
    assert.strictEqual(bind(strict, 'c').snapshot.imageUrl, undefined);
  });
});

describe('URL marks in composite schemas', () => {
  const BAD = 'https://evil.example/x.png?d=secret';
  const GOOD = 'https://cdn.example.com/a.png';
  const staticUrl = () => mediaUrl({base: z.string()});

  function resolveWith(schema: z.ZodTypeAny, props: Record<string, unknown>) {
    const catalog = new Catalog(CUSTOM_ID, '1.0', [{name: 'Probe', schema}]);
    const processor = new MessageProcessor<ComponentApi>([catalog], undefined, {
      urlSecurityPolicy: new AllowlistUrlSecurityPolicy({media: ['cdn.example.com']}),
    });
    const {surface} = createSurface(processor, [{id: 'root', component: 'Probe', ...props}], {
      catalogId: CUSTOM_ID,
    });
    return bind(surface, 'root').snapshot;
  }

  const shapes: Array<[string, z.ZodTypeAny, (url: string) => Record<string, unknown>, string]> = [
    [
      'object variants that both declare the URL',
      z.object({
        item: z.union([
          z.object({kind: z.literal('a'), src: mediaUrl()}),
          z.object({kind: z.literal('b'), src: mediaUrl()}),
        ]),
      }),
      url => ({item: {kind: 'a', src: url}}),
      'item.src',
    ],
    [
      'object variants with a static URL',
      z.object({
        item: z.union([
          z.object({kind: z.literal('a'), src: staticUrl()}),
          z.object({kind: z.literal('b')}),
        ]),
      }),
      url => ({item: {kind: 'a', src: url}}),
      'item.src',
    ],
    [
      'a record of static URLs',
      z.object({imgs: z.record(staticUrl())}),
      url => ({imgs: {a: url}}),
      'imgs.a',
    ],
    [
      'a record of bindable URLs',
      z.object({imgs: z.record(mediaUrl())}),
      url => ({imgs: {a: url}}),
      'imgs.a',
    ],
    ['a URL or null', z.object({src: mediaUrl().or(z.null())}), url => ({src: url}), 'src'],
    ['a static URL or null', z.object({src: staticUrl().or(z.null())}), url => ({src: url}), 'src'],
    [
      'a static URL or a list',
      z.object({src: z.union([staticUrl(), z.array(staticUrl())])}),
      url => ({src: url}),
      'src',
    ],
    [
      'an intersection where one side marks the URL',
      z.object({item: z.object({src: z.string().optional()}).and(z.object({src: mediaUrl()}))}),
      url => ({item: {src: url}}),
      'item.src',
    ],
    [
      'a catchall of URLs',
      z.object({map: z.object({}).catchall(mediaUrl())}),
      url => ({map: {foo: url}}),
      'map.foo',
    ],
    [
      'a marked list',
      z.object({imgs: mediaUrl({base: z.array(z.string())})}),
      url => ({imgs: [url]}),
      'imgs.0',
    ],
    [
      'an intersection of a marked static prop with a dynamic catchall',
      z.object({
        item: z.object({src: staticUrl()}).and(z.object({}).catchall(DynamicStringSchema)),
      }),
      url => ({item: {src: url}}),
      'item.src',
    ],
    [
      'a union of a marked string with an object holding a marked URL',
      z.object({src: z.union([staticUrl(), z.object({url: staticUrl()})])}),
      url => ({src: {url}}),
      'src.url',
    ],
  ];
  for (const [name, schema, props, path] of shapes) {
    it(`checks ${name}`, () => {
      const read = (snapshot: unknown) =>
        path.split('.').reduce<unknown>((v, k) => (v as Record<string, unknown>)?.[k], snapshot);
      assert.strictEqual(read(resolveWith(schema, props(BAD))), undefined);
      assert.strictEqual(read(resolveWith(schema, props(GOOD))), GOOD);
    });
  }

  it('checks a JSON catalog URL prop written as anyOf with null', () => {
    const catalog = Catalog.fromJson(
      {
        catalogId: CUSTOM_ID,
        components: {
          Probe: {
            type: 'object',
            properties: {
              src: {anyOf: [{type: 'string', 'x-a2ui-url-context': 'media'}, {type: 'null'}]},
            },
          },
        },
      },
      '1.0',
    );
    const processor = new MessageProcessor<ComponentApi>([catalog], undefined, {
      urlSecurityPolicy: new AllowlistUrlSecurityPolicy({media: ['cdn.example.com']}),
    });
    const {surface} = createSurface(
      processor,
      [
        {id: 'bad', component: 'Probe', src: BAD},
        {id: 'good', component: 'Probe', src: GOOD},
      ],
      {catalogId: CUSTOM_ID},
    );
    assert.strictEqual(bind(surface, 'bad').snapshot.src, undefined);
    assert.strictEqual(bind(surface, 'good').snapshot.src, GOOD);
  });

  it('rejects JSON catalogs with URL marks it could not apply', () => {
    for (const src of [
      {type: 'object', unevaluatedProperties: {type: 'string', 'x-a2ui-url-context': 'media'}},
      {type: 'object', patternProperties: {'^i': {type: 'string', 'x-a2ui-url-context': 'media'}}},
      {type: 'string', 'x-a2ui-url-context': 'Media'},
    ]) {
      assert.throws(
        () =>
          Catalog.fromJson({
            catalogId: CUSTOM_ID,
            components: {Probe: {type: 'object', properties: {src}}},
          }),
        /x-a2ui-url-context/,
        JSON.stringify(src),
      );
    }
    // Top-level component additionalProperties uses passthrough(), so marks there are rejected.
    assert.throws(
      () =>
        Catalog.fromJson({
          catalogId: CUSTOM_ID,
          components: {
            Probe: {
              type: 'object',
              properties: {},
              additionalProperties: {type: 'string', 'x-a2ui-url-context': 'media'},
            },
          },
        }),
      /x-a2ui-url-context/,
    );
  });
});

describe('openUrl and the URL security policy', () => {
  function withWindow<T>(fn: (opened: string[]) => T): T {
    const hadWindow = 'window' in globalThis;
    const original = (globalThis as {window?: unknown}).window;
    const restore = () => {
      if (hadWindow) (globalThis as {window?: unknown}).window = original;
      else delete (globalThis as {window?: unknown}).window;
    };
    const opened: string[] = [];
    (globalThis as {window?: unknown}).window = {
      location: {href: 'https://host.example/page'},
      open: (url: string) => {
        opened.push(url);
      },
    };
    try {
      const result = fn(opened);
      if (result && typeof (result as unknown as PromiseLike<unknown>).then === 'function') {
        return (result as unknown as Promise<unknown>).finally(restore) as unknown as T;
      }
      restore();
      return result;
    } catch (err) {
      restore();
      throw err;
    }
  }

  function surfaceWithButton(url: string, extra = {}) {
    const {processor} = createProcessor(
      new AllowlistUrlSecurityPolicy({navigation: ['*.example.com']}),
      extra,
    );
    return createSurface(processor, [
      {
        id: 'root',
        component: 'Button',
        child: 'label',
        action: {functionCall: {'@call': 'openUrl', args: {url}}},
      },
      {id: 'label', component: 'Text', text: 'Go'},
    ]);
  }

  it('opens an allowed URL', async () => {
    await withWindow(async opened => {
      const {surface, errors} = surfaceWithButton('https://shop.example.com/p/1');
      await bind(surface, 'root').snapshot.action();
      assert.deepStrictEqual(opened, ['https://shop.example.com/p/1']);
      assert.deepStrictEqual(errors, []);
    });
  });

  it('reports a blocked URL as URL_BLOCKED and never opens it', async () => {
    await withWindow(async opened => {
      const {surface, errors, warnings} = surfaceWithButton('https://evil.example/?d=1');
      await bind(surface, 'root').snapshot.action();
      await flush();
      assert.deepStrictEqual(opened, []);
      assert.deepStrictEqual(
        errors.map(e => [e.code, e.surfaceId]),
        [['URL_BLOCKED', 's1']],
      );
      // Reported once, as the error, not also as a warning.
      assert.deepStrictEqual(warnings, []);
    });
  });

  it('allows hosts to customize openUrl by overriding it on the catalog', async () => {
    await withWindow(async opened => {
      const handled: Array<[string, UrlCheckInfo]> = [];
      const openUrlApi = basicCatalog.functions.get('openUrl')!;
      const customOpenUrl = createFunctionImplementation(openUrlApi, (args, ctx) => {
        const raw = typeof args['url'] === 'string' ? args['url'] : '';
        const allowed = ctx.sanitizeUrl(raw, 'navigation', {functionName: 'openUrl'});
        if (allowed) {
          handled.push([allowed, {functionName: 'openUrl', surfaceId: ctx.surface?.id}]);
        }
      });
      const customCatalog = new Catalog(
        basicCatalog.id,
        [...basicCatalog.components.values()],
        [...basicCatalog.functions.values()].map(fn =>
          fn.name === 'openUrl' ? customOpenUrl : fn,
        ),
        basicCatalog.themeSchema,
      );
      const processor = new MessageProcessor([customCatalog], undefined, {
        urlSecurityPolicy: new AllowlistUrlSecurityPolicy({navigation: ['shop.example.com']}),
      });
      processor.processMessages([
        {version: 'v0.9', createSurface: {surfaceId: 's1', catalogId: basicCatalog.id}},
        {
          version: 'v0.9',
          updateComponents: {
            surfaceId: 's1',
            components: [
              {
                id: 'root',
                component: 'Button',
                child: 'label',
                action: {
                  functionCall: {call: 'openUrl', args: {url: 'https://shop.example.com/p/1'}},
                },
              },
              {id: 'label', component: 'Text', text: 'Go'},
            ],
          },
        },
      ]);
      const surface = processor.model.getSurface('s1')!;
      await bind(surface, 'root').snapshot.action();
      assert.deepStrictEqual(opened, []);
      assert.deepStrictEqual(handled, [
        ['https://shop.example.com/p/1', {functionName: 'openUrl', surfaceId: 's1'}],
      ]);
    });
  });

  it('keeps the user activation rule', () => {
    withWindow(opened => {
      assert.throws(
        () =>
          basicCatalog.invoker('openUrl', {url: 'https://shop.example.com/'}, {
            isPassiveEvaluation: true,
          } as never),
        (err: unknown) =>
          err instanceof A2uiExpressionError && /requires user activation/.test(err.message),
      );
      assert.deepStrictEqual(opened, []);
    });
  });

  it('throws URL_BLOCKED from executeOpenUrl', () => {
    withWindow(opened => {
      const surface = surfaceWithPolicy(
        basicCatalog,
        new AllowlistUrlSecurityPolicy({navigation: []}),
      );
      assert.throws(
        () => executeOpenUrl('https://example.com/', new DataContext(surface, '/')),
        (err: unknown) => err instanceof A2uiExpressionError && err.code === 'URL_BLOCKED',
      );
      assert.deepStrictEqual(opened, []);
    });
  });

  it('lets a custom function check a URL with one call on its DataContext', () => {
    const shared: string[] = [];
    const ShareApi = {
      name: 'share',
      returnType: 'void' as const,
      schema: z.object({url: z.string()}),
    };
    const share = createFunctionImplementation(ShareApi, (args, context) => {
      const url = context.sanitizeUrl(args.url, 'navigation', {functionName: 'share'});
      if (url !== undefined) shared.push(url);
    });
    const surface = surfaceWithPolicy(
      basicCatalog,
      new AllowlistUrlSecurityPolicy({navigation: ['*.example.com']}),
    );
    const ctx = new DataContext(surface, '/');
    share.execute({url: 'https://a.example.com/'}, ctx);
    share.execute({url: 'https://evil.example/'}, ctx);
    assert.deepStrictEqual(shared, ['https://a.example.com/']);
  });
});

describe('URL security edge cases and regressions', () => {
  it('reports only a redacted form of a blocked URL', async () => {
    const surface = surfaceWithPolicy(basicCatalog, new AllowlistUrlSecurityPolicy({media: []}));
    const warnings: A2uiWarningPayload[] = [];
    surface.onWarning.subscribe(w => {
      warnings.push(w);
    });
    const cases: Array<[string, UrlContext, string]> = [
      ['https://evil.example:8443/c?d=SECRET#SECRET', 'media', 'https://evil.example:8443'],
      ['https://user:SECRET@evil.example/x', 'media', 'https:'],
      ['data:image/svg+xml;base64,SECRET', 'media', 'data:image/svg+xml'],
      ['data:,SECRET', 'media', 'data:'],
      ['javascript:alert("SECRET")', 'navigation', 'javascript:'],
      ['/SECRET/path', 'embed', 'relative'],
      ['https:SECRET.example', 'media', 'https:'],
      ['mailto:SECRET@example.com', 'media', 'mailto:'],
    ];
    for (const [url, context] of cases) surface.sanitizeUrl(url, context);
    await flush();
    assert.deepStrictEqual(
      warnings.map(w => w['redactedUrl']),
      cases.map(c => c[2]),
    );
    assert.ok(!JSON.stringify(warnings).includes('SECRET'), JSON.stringify(warnings));
  });

  it('resolves a relative URL against window.location before window.open when opted in', () => {
    const hadWindow = 'window' in globalThis;
    const originalWindow = (globalThis as {window?: unknown}).window;
    const opened: string[] = [];
    try {
      (globalThis as {window?: unknown}).window = {
        location: {href: 'https://host.example/app/page'},
        open: (url: string) => {
          opened.push(url);
        },
      };
      const surface = surfaceWithPolicy(
        basicCatalog,
        new PermissiveUrlSecurityPolicy({allowRelative: ['navigation']}),
      );
      const ctx = new DataContext(surface, '/');
      executeOpenUrl('../help?x=1', ctx);
      executeOpenUrl('mailto:help@example.com', ctx);
      assert.deepStrictEqual(opened, ['https://host.example/help?x=1', 'mailto:help@example.com']);
    } finally {
      if (hadWindow) (globalThis as {window?: unknown}).window = originalWindow;
      else delete (globalThis as {window?: unknown}).window;
    }
  });

  it('forgets the oldest reported URL first once the report memory is full', async () => {
    const surface = surfaceWithPolicy(basicCatalog, new AllowlistUrlSecurityPolicy({media: []}));
    const warnings: A2uiWarningPayload[] = [];
    surface.onWarning.subscribe(w => {
      warnings.push(w);
    });
    // One more distinct URL than the surface remembers.
    for (let i = 0; i <= 256; i++) surface.sanitizeUrl(`https://evil.example/${i}`, 'media');
    await flush();
    assert.strictEqual(warnings.length, 257);
    // The second URL is still remembered; only the first was forgotten.
    surface.sanitizeUrl('https://evil.example/1', 'media');
    await flush();
    assert.strictEqual(warnings.length, 257);
    surface.sanitizeUrl('https://evil.example/0', 'media');
    await flush();
    assert.strictEqual(warnings.length, 258);
  });

  it('resolves a value that is not a string to undefined without a warning', async () => {
    const {processor} = createProcessor(new PermissiveUrlSecurityPolicy());
    const {surface, warnings} = createSurface(processor, [
      {id: 'root', component: 'Text', text: 'hi'},
    ]);
    const context = new ComponentContext(surface, 'root');
    for (const value of [undefined, null, 42, {href: 'https://cdn.example.com/a'}]) {
      // A custom component may pass an optional prop or a data model value as is.
      assert.strictEqual(context.sanitizeUrl(value as unknown as string, 'media'), undefined);
      assert.strictEqual(
        context.dataContext.sanitizeUrl(value as unknown as string, 'media'),
        undefined,
      );
    }
    await flush();
    assert.deepStrictEqual(warnings, []);
  });

  it('types URL props as string | undefined and preserves setters, chaining, lists, and unions', () => {
    type Equal<A, B> =
      (<V>() => V extends A ? 1 : 2) extends <V>() => V extends B ? 1 : 2 ? true : false;
    const expectType = <T extends true>(): T => true as T;
    type Props = ResolveA2uiProps<z.infer<typeof ProductCardApi.schema>>;
    expectType<Equal<Props['imageUrl'], string | undefined>>();
    expectType<Equal<ResolveA2uiProp<z.infer<ReturnType<typeof mediaUrl>>>, string | undefined>>();
    // Two-way binding setters are preserved on v1.0 URL props.
    const setImageUrl: Props['setImageUrl'] = (_v: string) => {};
    type ImageProps = ResolveA2uiProps<z.infer<typeof v1ImageApi.schema>>;
    expectType<Equal<ImageProps['url'], string | undefined>>();
    const setUrl: ImageProps['setUrl'] = (_v: string) => {};
    type V09ImageProps = ResolveA2uiProps<z.infer<typeof v09ImageApi.schema>>;
    expectType<Equal<V09ImageProps['url'], string | undefined>>();
    // Subtype constraints apply on `base` before marking.
    const minStr = mediaUrl({base: z.string().min(1)});
    // List URL schemas resolve to string[] (blocked items are omitted).
    const listSchema = z.object({srcs: mediaUrl({base: DynamicStringListSchema})});
    type ListProps = ResolveA2uiProps<z.infer<typeof listSchema>>;
    expectType<Equal<ListProps['srcs'], string[]>>();
    // Non-null union branches such as number are preserved.
    const unionSchema = z.object({val: mediaUrl({base: z.string()}).or(z.number())});
    type UnionProps = ResolveA2uiProps<z.infer<typeof unionSchema>>;
    expectType<Equal<UnionProps['val'], string | number | undefined>>();
    const url: Props['imageUrl'] = undefined;
    const title: Props['title'] = 'x';
    // @ts-expect-error A required prop that is not a URL still resolves to a string.
    const required: ResolveA2uiProps<{label: string}>['label'] = undefined;
    const imageUrl: ImageProps['url'] = undefined;
    // Payloads still take plain strings.
    const payload: z.input<typeof ProductCardApi.schema> = {imageUrl: 'https://cdn.example.com/a'};
    assert.ok([
      url,
      title,
      required,
      imageUrl,
      payload,
      setImageUrl,
      setUrl,
      minStr,
      listSchema,
      unionSchema,
    ]);
  });
});

describe('URL security edge cases', () => {
  const BAD = 'https://evil.example/x.png?d=secret';
  const GOOD = 'https://cdn.example.com/a.png';
  const allowlist = () => new AllowlistUrlSecurityPolicy({media: ['cdn.example.com']});

  function resolveCustom(
    schema: z.ZodTypeAny,
    props: Record<string, unknown>,
    policy: UrlSecurityPolicy = allowlist(),
    dataModel?: Record<string, unknown>,
  ) {
    const catalog = new Catalog(CUSTOM_ID, '1.0', [{name: 'Probe', schema}]);
    const processor = new MessageProcessor<ComponentApi>([catalog], undefined, {
      urlSecurityPolicy: policy,
    });
    const created = createSurface(processor, [{id: 'root', component: 'Probe', ...props}], {
      catalogId: CUSTOM_ID,
      dataModel,
    });
    return {...created, snapshot: bind(created.surface, 'root').snapshot};
  }

  it('checks each item of a bound list for a marked list prop and omits blocked items', async () => {
    const {snapshot, warnings} = resolveCustom(
      z.object({srcs: mediaUrl({base: DynamicStringListSchema})}),
      {srcs: {'@path': '/srcs'}},
      allowlist(),
      {srcs: [GOOD, BAD]},
    );
    assert.deepStrictEqual(snapshot.srcs, [GOOD]);
    await flush();
    assert.deepStrictEqual(
      warnings.map(w => [w.code, w['propertyName']]),
      [['URL_BLOCKED', 'srcs[]']],
    );
  });

  it('enforces URL policies through NodeResolver end-to-end', () => {
    const catalog = new Catalog(CUSTOM_ID, '1.0', [
      {
        name: 'Gallery',
        schema: z.object({
          hero: mediaUrl(),
          slides: mediaUrl({base: DynamicStringListSchema}),
          boundEmbeds: z.union([z.array(embedUrl()), DataBindingSchema]),
        }),
      },
    ]);
    const processor = new MessageProcessor<ComponentApi>([catalog], undefined, {
      urlSecurityPolicy: new AllowlistUrlSecurityPolicy({
        media: ['cdn.example.com'],
        embed: ['apps.example.com'],
      }),
    });
    const {surface} = createSurface(
      processor,
      [
        {
          id: 'root',
          component: 'Gallery',
          hero: {'@path': '/hero'},
          slides: {'@path': '/slides'},
          boundEmbeds: {'@path': '/embeds'},
        },
      ],
      {
        catalogId: CUSTOM_ID,
        dataModel: {
          hero: BAD,
          slides: [GOOD, BAD],
          embeds: ['https://apps.example.com/ok', BAD],
        },
      },
    );
    const resolver = new NodeResolver(surface);
    try {
      const root = getValue(resolver.rootNode);
      assert.ok(root);
      const props = getValue(root.props);
      const hero = props['hero'];
      assert.ok(hero instanceof ResolvedBinding);
      assert.strictEqual(hero.value, undefined);
      const slides = props['slides'];
      assert.ok(slides instanceof ResolvedBinding);
      assert.deepStrictEqual(slides.value, [GOOD]);
      const embeds = props['boundEmbeds'];
      assert.ok(embeds instanceof ResolvedBinding);
      assert.deepStrictEqual(embeds.value, ['https://apps.example.com/ok']);
      surface.dataModel.set('/hero', GOOD);
      const updatedHero = getValue(root.props)['hero'];
      assert.ok(updatedHero instanceof ResolvedBinding);
      assert.strictEqual(updatedHero.value, GOOD);
    } finally {
      resolver.dispose();
    }
  });

  it('preserves a bound value that is not a string', () => {
    const {processor} = createProcessor(new PermissiveUrlSecurityPolicy());
    const {surface} = createSurface(
      processor,
      [{id: 'root', component: 'Image', url: {'@path': '/u'}}],
      {dataModel: {u: {href: GOOD}}},
    );
    assert.deepStrictEqual(bind(surface, 'root').snapshot.url, {href: GOOD});
  });

  it('uses the strictest context of union branches', () => {
    const permissive = new PermissiveUrlSecurityPolicy();
    const either = z.object({
      src: mediaUrl({base: z.string()}).or(embedUrl({base: z.string()})),
    });
    // Both are fine as media, but an embed takes neither.
    for (const url of ['data:image/png;base64,AA', '/a.png']) {
      assert.strictEqual(
        resolveCustom(either, {src: url}, permissive).snapshot.src,
        undefined,
        url,
      );
    }

    const catalog = Catalog.fromJson(
      {
        catalogId: CUSTOM_ID,
        components: {
          Probe: {
            type: 'object',
            properties: {
              src: {
                anyOf: [
                  {type: 'number', 'x-a2ui-url-context': 'none'},
                  {type: 'string', 'x-a2ui-url-context': 'media'},
                ],
              },
            },
          },
        },
      },
      '1.0',
    );
    const processor = new MessageProcessor<ComponentApi>([catalog], undefined, {
      urlSecurityPolicy: permissive,
    });
    const {surface} = createSurface(
      processor,
      [{id: 'root', component: 'Probe', src: 'javascript:alert(1)'}],
      {catalogId: CUSTOM_ID},
    );
    assert.strictEqual(bind(surface, 'root').snapshot.src, undefined);
  });

  it('enforces a stricter embed mark on an Image catalog override', () => {
    const catalog = Catalog.fromJson(
      {
        catalogId: BASIC_ID,
        components: {
          Image: {
            type: 'object',
            properties: {url: {type: 'string', 'x-a2ui-url-context': 'embed'}},
          },
        },
      },
      '1.0',
    );
    const processor = new MessageProcessor<ComponentApi>([catalog], undefined, {
      urlSecurityPolicy: new PermissiveUrlSecurityPolicy(),
    });
    const {surface} = createSurface(processor, [{id: 'root', component: 'Image', url: '/a.png'}]);
    // Unlike media, embed blocks relative URLs even under the permissive policy.
    assert.strictEqual(bind(surface, 'root').snapshot.url, undefined);
  });

  it('rejects URL marks nested under unnamed properties or in definitions', () => {
    const mark = {type: 'string', 'x-a2ui-url-context': 'media'};
    const documents = [
      {
        catalogId: CUSTOM_ID,
        components: {
          Probe: {
            type: 'object',
            properties: {
              src: {type: 'object', unevaluatedProperties: {type: 'object', properties: {u: mark}}},
            },
          },
        },
      },
      ...['$defs', 'definitions'].map(keyword => ({
        catalogId: CUSTOM_ID,
        [keyword]: {M: {type: 'object', unevaluatedProperties: mark}},
        components: {
          Probe: {type: 'object', properties: {m: {$ref: `#/${keyword}/M`}}},
        },
      })),
    ];
    for (const document of documents) {
      assert.throws(
        () => Catalog.fromJson(document),
        /x-a2ui-url-context/,
        JSON.stringify(document),
      );
    }
  });

  describe('openUrl with a rewrite', () => {
    const rewriting = () =>
      new AllowlistUrlSecurityPolicy({
        navigation: ['*.example.com'],
        rewrite: {navigation: url => `https://go.example.com/?u=${encodeURIComponent(url)}`},
      });
    const target = 'https://shop.example.com/p/1';
    const proxied = `https://go.example.com/?u=${encodeURIComponent(target)}`;

    it('opens the rewritten URL with window.open', () => {
      const original = (globalThis as {window?: unknown}).window;
      const opened: string[] = [];
      (globalThis as {window?: unknown}).window = {
        location: {href: 'https://host.example/page'},
        open: (url: string) => {
          opened.push(url);
        },
      };
      try {
        executeOpenUrl(target, new DataContext(surfaceWithPolicy(basicCatalog, rewriting()), '/'));
      } finally {
        (globalThis as {window?: unknown}).window = original;
      }
      assert.deepStrictEqual(opened, [proxied]);
    });
  });

  describe('blocked URL reports', () => {
    function reportingSurface() {
      const {processor} = createProcessor(
        new AllowlistUrlSecurityPolicy({media: [], navigation: []}),
      );
      return createSurface(processor, [
        {id: 'a', component: 'Text', text: 'a'},
        {id: 'b', component: 'Text', text: 'b'},
      ]);
    }

    it('reports the same URL again for another context, component, or source', async () => {
      const {surface, warnings} = reportingSurface();
      const a = new ComponentContext(surface, 'a');
      const b = new ComponentContext(surface, 'b');
      a.sanitizeUrl(BAD, 'media', {propertyName: 'src'});
      a.sanitizeUrl(BAD, 'navigation', {propertyName: 'src'});
      b.sanitizeUrl(BAD, 'media', {propertyName: 'src'});
      a.sanitizeUrl(BAD, 'media', {functionName: 'share'});
      await flush();
      assert.deepStrictEqual(
        warnings.map(w => [w['context'], w['componentId'], w['propertyName'], w['functionName']]),
        [
          ['media', 'a', 'src', undefined],
          ['navigation', 'a', 'src', undefined],
          ['media', 'b', 'src', undefined],
          ['media', 'a', undefined, 'share'],
        ],
      );
    });

    it('tells apart long URLs that share their first 2048 characters', async () => {
      const {surface, warnings} = reportingSurface();
      const long = `https://evil.example/${'a'.repeat(3000)}`;
      surface.sanitizeUrl(`${long}a`, 'media');
      surface.sanitizeUrl(`${long}b`, 'media');
      surface.sanitizeUrl(`${long}a`, 'media');
      await flush();
      assert.strictEqual(warnings.length, 2);
    });

    it("always reports the surface's own ID", async () => {
      const {surface, warnings} = reportingSurface();
      surface.sanitizeUrl(BAD, 'media', {surfaceId: 'other'});
      await flush();
      assert.deepStrictEqual(
        warnings.map(w => w.surfaceId),
        ['s1'],
      );
    });

    it("gives the policy the surface's own ID", () => {
      const policy = new RecordingPolicy();
      const {processor} = createProcessor(policy);
      const {surface} = createSurface(processor, [{id: 'a', component: 'Text', text: 'a'}]);
      surface.sanitizeUrl(GOOD, 'media', {surfaceId: 'other'});
      assert.strictEqual(policy.calls.at(-1)?.info?.surfaceId, 's1');
    });

    it('reports the same URL again for another function', async () => {
      const {surface, warnings} = reportingSurface();
      const context = new DataContext(surface, '/');
      context.sanitizeUrl(BAD, 'navigation', {functionName: 'a'});
      context.sanitizeUrl(BAD, 'navigation', {functionName: 'b'});
      await flush();
      assert.deepStrictEqual(
        warnings.map(w => w['functionName']),
        ['a', 'b'],
      );
    });
  });

  describe('edge-case regressions', () => {
    it('rejects a custom policy with invalid opt-ins when creating MessageProcessor or SurfaceModel', () => {
      const badEmbedPolicy: UrlSecurityPolicy = {
        allowRelative: ['embed'] as unknown as Array<'media' | 'navigation'>,
        sanitizeUrl: url => url,
      };
      const badMimePolicy: UrlSecurityPolicy = {
        allowedMediaDataTypes: ['image/png;charset=utf-8'],
        sanitizeUrl: url => url,
      };
      assert.throws(
        () => new MessageProcessor([basicCatalog], undefined, {urlSecurityPolicy: badEmbedPolicy}),
        TypeError,
      );
      assert.throws(
        () => new MessageProcessor([basicCatalog], undefined, {urlSecurityPolicy: badMimePolicy}),
        TypeError,
      );
    });

    it('omits blocked URLs from z.array(mediaUrl()) on initial load and reactive updates', async () => {
      const GalleryApi = {
        name: 'Gallery',
        schema: z.object({urls: z.array(mediaUrl())}),
      } satisfies ComponentApi;
      const catalog = new Catalog('https://example.com/gallery/v1', '1.0', [GalleryApi]);
      const policy = new AllowlistUrlSecurityPolicy({media: ['cdn.example.com']});
      const processor = new MessageProcessor([catalog], undefined, {urlSecurityPolicy: policy});
      processor.processMessages([
        {
          version: '1.0',
          createSurface: {
            surfaceId: 's1',
            catalogId: catalog.id,
            dataModel: {second: BAD},
            components: [
              {
                id: 'root',
                component: 'Gallery',
                urls: [GOOD, {'@path': '/second'}, 'https://cdn.example.com/c.png'],
              },
            ],
          },
        },
      ]);
      const surface = processor.model.getSurface('s1')!;
      const binder = new GenericBinder<Record<string, unknown>>(
        new ComponentContext(surface, 'root'),
        GalleryApi.schema,
      );
      binder.subscribe(() => {});
      assert.deepStrictEqual(binder.snapshot['urls'], [GOOD, 'https://cdn.example.com/c.png']);

      processor.processMessages([
        {
          version: '1.0',
          updateDataModel: {
            surfaceId: 's1',
            path: '/second',
            value: 'https://cdn.example.com/b.png',
          },
        },
      ]);
      await flush();
      assert.deepStrictEqual(binder.snapshot['urls'], [
        GOOD,
        'https://cdn.example.com/b.png',
        'https://cdn.example.com/c.png',
      ]);
      binder.dispose();
      processor.dispose();
    });

    it('filters object+array unions and nullable object/array JSON schemas without dropping marks', () => {
      const catalog = Catalog.fromJson(
        {
          catalogId: 'https://example.com/union-nullable/v1',
          protocolVersion: '1.0',
          components: {
            MediaBox: {
              type: 'object',
              properties: {
                component: {const: 'MediaBox'},
                payload: {
                  oneOf: [
                    {
                      type: 'object',
                      properties: {url: {type: 'string', 'x-a2ui-url-context': 'media'}},
                    },
                    {
                      type: 'array',
                      items: {type: 'string', 'x-a2ui-url-context': 'media'},
                    },
                  ],
                },
                nullableObj: {
                  type: ['object', 'null'],
                  properties: {url: {type: 'string', 'x-a2ui-url-context': 'media'}},
                },
              },
              required: ['component'],
            },
          },
        },
        '1.0',
      );
      const policy = new AllowlistUrlSecurityPolicy({media: ['cdn.example.com']});
      const processor = new MessageProcessor([catalog], undefined, {urlSecurityPolicy: policy});
      processor.processMessages([
        {
          version: '1.0',
          createSurface: {
            surfaceId: 's1',
            catalogId: catalog.id,
            components: [
              {id: 'a', component: 'MediaBox', payload: {url: BAD}, nullableObj: {url: BAD}},
              {id: 'b', component: 'MediaBox', payload: [GOOD, BAD], nullableObj: null},
            ],
          },
        },
      ]);
      const surface = processor.model.getSurface('s1')!;
      const compSchema = catalog.components.get('MediaBox')!.schema;
      const binderA = new GenericBinder<Record<string, unknown>>(
        new ComponentContext(surface, 'a'),
        compSchema,
      );
      const binderB = new GenericBinder<Record<string, unknown>>(
        new ComponentContext(surface, 'b'),
        compSchema,
      );
      assert.deepStrictEqual(binderA.snapshot['payload'], {url: undefined});
      assert.deepStrictEqual(binderA.snapshot['nullableObj'], {url: undefined});
      assert.deepStrictEqual(binderB.snapshot['payload'], [GOOD]);
      assert.strictEqual(binderB.snapshot['nullableObj'], null);
      binderA.dispose();
      binderB.dispose();
      processor.dispose();
    });

    it('filters nested objects and arrays in pre-1.0 theme schemas', () => {
      const catalog = Catalog.fromJson(
        {
          catalogId: 'https://example.com/nested-theme/v0.9',
          $defs: {
            theme: {
              type: 'object',
              properties: {
                brand: {
                  type: 'object',
                  properties: {
                    logoUrl: {type: 'string', 'x-a2ui-url-context': 'media'},
                  },
                },
                backgrounds: {
                  type: 'array',
                  items: {type: 'string', 'x-a2ui-url-context': 'media'},
                },
              },
            },
          },
          components: {
            Box: {type: 'object', properties: {component: {const: 'Box'}}, required: ['component']},
          },
        },
        '0.9',
      );
      const policy = new AllowlistUrlSecurityPolicy({media: ['cdn.example.com']});
      const processor = new MessageProcessor([catalog], undefined, {urlSecurityPolicy: policy});
      processor.processMessages([
        {
          version: 'v0.9',
          createSurface: {
            surfaceId: 's1',
            catalogId: catalog.id,
            theme: {
              brand: {logoUrl: BAD},
              backgrounds: [GOOD, BAD],
            },
          },
        },
      ]);
      const surface = processor.model.getSurface('s1')!;
      assert.deepStrictEqual(surface.theme, {
        brand: {},
        backgrounds: [GOOD],
      });
      processor.dispose();
    });

    it('does not recursively filter unmarked nested arrays inside a marked array', () => {
      const MatrixApi = {
        name: 'Matrix',
        schema: z.object({
          rows: mediaUrl({base: z.array(z.union([z.string(), z.array(z.string())]))}),
        }),
      } satisfies ComponentApi;
      const catalog = new Catalog('https://example.com/matrix/v1', '1.0', [MatrixApi]);
      const policy = new AllowlistUrlSecurityPolicy({media: ['cdn.example.com']});
      const processor = new MessageProcessor([catalog], undefined, {urlSecurityPolicy: policy});
      processor.processMessages([
        {
          version: '1.0',
          createSurface: {
            surfaceId: 's1',
            catalogId: catalog.id,
            components: [{id: 'root', component: 'Matrix', rows: [GOOD, BAD, [BAD]]}],
          },
        },
      ]);
      const surface = processor.model.getSurface('s1')!;
      const binder = new GenericBinder<Record<string, unknown>>(
        new ComponentContext(surface, 'root'),
        MatrixApi.schema,
      );
      assert.deepStrictEqual(binder.snapshot['rows'], [GOOD, [BAD]]);
      binder.dispose();
      processor.dispose();
    });

    it('rejects marks in closed allow-list violations (unevaluatedItems, tuple items, $ref siblings, root oneOf)', () => {
      const mark = {type: 'string', 'x-a2ui-url-context': 'media'};
      const invalidDocs = [
        {
          catalogId: 'https://example.com/bad-uneval-items/v1',
          protocolVersion: '1.0',
          components: {
            Box: {
              type: 'object',
              properties: {component: {const: 'Box'}, xs: {type: 'array', unevaluatedItems: mark}},
            },
          },
        },
        {
          catalogId: 'https://example.com/bad-tuple-items/v1',
          protocolVersion: '1.0',
          components: {
            Box: {
              type: 'object',
              properties: {component: {const: 'Box'}, xs: {type: 'array', items: [mark]}},
            },
          },
        },
        {
          catalogId: 'https://example.com/bad-ref-sibling/v1',
          protocolVersion: '1.0',
          $defs: {Base: {type: 'object', properties: {a: {type: 'string'}}}},
          components: {
            Box: {
              type: 'object',
              properties: {
                component: {const: 'Box'},
                nested: {$ref: '#/$defs/Base', properties: {url: mark}},
              },
            },
          },
        },
        {
          catalogId: 'https://example.com/bad-root-oneof/v1',
          protocolVersion: '1.0',
          components: {
            Box: {
              oneOf: [
                {type: 'object', properties: {component: {const: 'Box'}, url: mark}},
                {type: 'object', properties: {component: {const: 'Box'}, text: {type: 'string'}}},
              ],
            },
          },
        },
      ];
      for (const doc of invalidDocs) {
        assert.throws(() => Catalog.fromJson(doc, '1.0'), A2uiCatalogError, doc.catalogId);
      }
    });

    it('preserves strictest mark when allOf members redeclare the same property', () => {
      const catalog = Catalog.fromJson(
        {
          catalogId: 'https://example.com/allof-redeclare/v1',
          protocolVersion: '1.0',
          components: {
            Frame: {
              allOf: [
                {
                  type: 'object',
                  properties: {
                    component: {const: 'Frame'},
                    src: {type: 'string', 'x-a2ui-url-context': 'embed'},
                    img: {type: 'string', 'x-a2ui-url-context': 'media'},
                  },
                },
                {
                  type: 'object',
                  properties: {
                    src: {type: 'string', 'x-a2ui-url-context': 'media'},
                    img: {type: 'string'},
                  },
                },
              ],
            },
          },
        },
        '1.0',
      );
      const policy = new AllowlistUrlSecurityPolicy({media: ['cdn.example.com'], embed: []});
      const processor = new MessageProcessor([catalog], undefined, {urlSecurityPolicy: policy});
      processor.processMessages([
        {
          version: '1.0',
          createSurface: {
            surfaceId: 's1',
            catalogId: catalog.id,
            components: [
              {id: 'root', component: 'Frame', src: 'data:image/png;base64,AAAA', img: BAD},
            ],
          },
        },
      ]);
      const binder = new GenericBinder<Record<string, unknown>>(
        new ComponentContext(processor.model.getSurface('s1')!, 'root'),
        catalog.components.get('Frame')!.schema,
      );
      assert.strictEqual(binder.snapshot['src'], undefined);
      assert.strictEqual(binder.snapshot['img'], undefined);
      binder.dispose();
      processor.dispose();
    });

    it('checks a marked array inside a data-binding union only once under a rewrite policy', () => {
      const catalog = Catalog.fromJson(
        {
          catalogId: 'https://example.com/rewrite-bound-array/v1',
          protocolVersion: '1.0',
          components: {
            List: {
              type: 'object',
              properties: {
                component: {const: 'List'},
                embeds: {
                  oneOf: [
                    {
                      type: 'array',
                      items: {
                        $ref: 'common_types.json#/$defs/DynamicString',
                        'x-a2ui-url-context': 'embed',
                      },
                    },
                    {$ref: 'common_types.json#/$defs/DataBinding'},
                  ],
                },
              },
              required: ['component'],
            },
          },
        },
        '1.0',
      );
      const policy = new AllowlistUrlSecurityPolicy({
        embed: ['apps.example.com'],
        rewrite: {embed: url => `https://proxy.example/?u=${encodeURIComponent(url)}`},
      });
      const processor = new MessageProcessor([catalog], undefined, {urlSecurityPolicy: policy});
      processor.processMessages([
        {
          version: '1.0',
          createSurface: {
            surfaceId: 's1',
            catalogId: catalog.id,
            dataModel: {urls: ['https://apps.example.com/ok', BAD]},
            components: [{id: 'root', component: 'List', embeds: {'@path': '/urls'}}],
          },
        },
      ]);
      const binder = new GenericBinder<Record<string, unknown>>(
        new ComponentContext(processor.model.getSurface('s1')!, 'root'),
        catalog.components.get('List')!.schema,
      );
      assert.deepStrictEqual(binder.snapshot['embeds'], [
        'https://proxy.example/?u=https%3A%2F%2Fapps.example.com%2Fok',
      ]);
      binder.dispose();
      processor.dispose();
    });

    it('filters z.array(mediaUrl({base: DynamicStringListSchema})) and marked outer arrays with ARRAY elements', () => {
      const GroupsApi = {
        name: 'Groups',
        schema: z.object({groups: z.array(mediaUrl({base: DynamicStringListSchema}))}),
      } satisfies ComponentApi;
      const catalog = new Catalog('https://example.com/groups/v1', '1.0', [GroupsApi]);
      const policy = new AllowlistUrlSecurityPolicy({media: ['cdn.example.com']});
      const processor = new MessageProcessor([catalog], undefined, {urlSecurityPolicy: policy});
      processor.processMessages([
        {
          version: '1.0',
          createSurface: {
            surfaceId: 's1',
            catalogId: catalog.id,
            dataModel: {g: [GOOD, BAD]},
            components: [{id: 'root', component: 'Groups', groups: [[GOOD, BAD], {'@path': '/g'}]}],
          },
        },
      ]);
      const binder = new GenericBinder<Record<string, unknown>>(
        new ComponentContext(processor.model.getSurface('s1')!, 'root'),
        GroupsApi.schema,
      );
      assert.deepStrictEqual(binder.snapshot['groups'], [[GOOD], [GOOD]]);
      binder.dispose();
      processor.dispose();

      const mixedCatalog = Catalog.fromJson(
        {
          catalogId: 'https://example.com/mixed-rows/v1',
          protocolVersion: '1.0',
          components: {
            Mixed: {
              type: 'object',
              properties: {
                component: {const: 'Mixed'},
                rows: {
                  type: 'array',
                  'x-a2ui-url-context': 'media',
                  items: {
                    type: ['string', 'array'],
                    items: {type: 'string', 'x-a2ui-url-context': 'embed'},
                  },
                },
              },
              required: ['component'],
            },
          },
        },
        '1.0',
      );
      const mixedProc = new MessageProcessor([mixedCatalog], undefined, {
        urlSecurityPolicy: new AllowlistUrlSecurityPolicy({media: ['cdn.example.com'], embed: []}),
      });
      mixedProc.processMessages([
        {
          version: '1.0',
          createSurface: {
            surfaceId: 's1',
            catalogId: mixedCatalog.id,
            components: [{id: 'root', component: 'Mixed', rows: [GOOD, BAD, [BAD]]}],
          },
        },
      ]);
      const mixedBinder = new GenericBinder<Record<string, unknown>>(
        new ComponentContext(mixedProc.model.getSurface('s1')!, 'root'),
        mixedCatalog.components.get('Mixed')!.schema,
      );
      assert.deepStrictEqual(mixedBinder.snapshot['rows'], [GOOD, []]);
      mixedBinder.dispose();
      mixedProc.dispose();
    });

    it('filters recursive $ref inside oneOf and mixed OBJECT/ARRAY variant properties', () => {
      const catalog = Catalog.fromJson(
        {
          catalogId: 'https://example.com/rec-union/v1',
          protocolVersion: '1.0',
          $defs: {
            Node: {
              type: 'object',
              properties: {
                url: {type: 'string', 'x-a2ui-url-context': 'media'},
                next: {oneOf: [{$ref: '#/$defs/Node'}, {type: 'null'}]},
              },
            },
          },
          components: {
            Tree: {
              type: 'object',
              properties: {
                component: {const: 'Tree'},
                tree: {$ref: '#/$defs/Node'},
                variant: {
                  oneOf: [
                    {
                      type: 'object',
                      properties: {
                        kind: {const: 'a'},
                        payload: {
                          type: 'object',
                          properties: {url: {type: 'string', 'x-a2ui-url-context': 'media'}},
                        },
                      },
                    },
                    {
                      type: 'object',
                      properties: {
                        kind: {const: 'b'},
                        payload: {
                          type: 'array',
                          items: {type: 'string', 'x-a2ui-url-context': 'media'},
                        },
                      },
                    },
                  ],
                },
              },
              required: ['component'],
            },
          },
        },
        '1.0',
      );
      const policy = new AllowlistUrlSecurityPolicy({media: ['cdn.example.com']});
      const processor = new MessageProcessor([catalog], undefined, {urlSecurityPolicy: policy});
      processor.processMessages([
        {
          version: '1.0',
          createSurface: {
            surfaceId: 's1',
            catalogId: catalog.id,
            components: [
              {
                id: 'a',
                component: 'Tree',
                tree: {url: BAD, next: {url: BAD, next: null}},
                variant: {kind: 'a', payload: {url: BAD}},
              },
              {
                id: 'b',
                component: 'Tree',
                variant: {kind: 'b', payload: [GOOD, BAD]},
              },
            ],
          },
        },
      ]);
      const surface = processor.model.getSurface('s1')!;
      const compSchema = catalog.components.get('Tree')!.schema;
      const binderA = new GenericBinder<Record<string, unknown>>(
        new ComponentContext(surface, 'a'),
        compSchema,
      );
      const binderB = new GenericBinder<Record<string, unknown>>(
        new ComponentContext(surface, 'b'),
        compSchema,
      );
      assert.deepStrictEqual(binderA.snapshot['tree'], {
        url: undefined,
        next: {url: undefined, next: null},
      });
      assert.deepStrictEqual(binderA.snapshot['variant'], {kind: 'a', payload: {url: undefined}});
      assert.deepStrictEqual(binderB.snapshot['variant'], {kind: 'b', payload: [GOOD]});
      binderA.dispose();
      binderB.dispose();
      processor.dispose();
    });

    it('maps A2uiUrlBlockedError to EXECUTION_ERROR on v1.0 wire messages', () => {
      const err = new A2uiUrlBlockedError('blocked', 'openUrl', {surfaceId: 's1'});
      const v1Msg = mapErrorToRendererMessage(err, {version: '1.0'});
      assert.strictEqual(v1Msg.error.code, 'EXECUTION_ERROR');
      const v09Msg = mapErrorToRendererMessage(err, {version: 'v0.9'});
      assert.strictEqual(v09Msg.error.code, 'URL_BLOCKED');
    });

    it('does not leak x-a2ui-url-context onto non-string branches of type arrays on reload', () => {
      const catalog = Catalog.fromJson(
        {
          catalogId: 'https://example.com/type-array-reload/v1',
          protocolVersion: '1.0',
          components: {
            Box: {
              type: 'object',
              properties: {
                component: {const: 'Box'},
                val: {
                  type: ['string', 'object'],
                  'x-a2ui-url-context': 'media',
                  properties: {label: {type: 'string'}},
                },
              },
              required: ['component'],
            },
          },
        },
        '1.0',
      );
      const serialized = catalog.toJson();
      const reloaded = Catalog.fromJson(serialized, '1.0');
      assert.ok(reloaded.components.has('Box'));
    });

    it('preserves nested marks across allOf redeclarations, combinator siblings, and chained $defs', () => {
      const catalog = Catalog.fromJson(
        {
          catalogId: 'https://example.com/allof-nested/v1',
          protocolVersion: '1.0',
          $defs: {
            Target: {
              type: 'object',
              properties: {url: {type: 'string', 'x-a2ui-url-context': 'media'}},
            },
            Alias: {$ref: '#/$defs/Target'},
          },
          components: {
            Redeclared: {
              type: 'object',
              allOf: [
                {
                  properties: {
                    images: {type: 'array', items: {type: 'string', 'x-a2ui-url-context': 'media'}},
                    icons: {
                      type: 'object',
                      additionalProperties: {type: 'string', 'x-a2ui-url-context': 'media'},
                    },
                    child: {type: 'string', 'x-a2ui-url-context': 'media'},
                  },
                },
                {
                  properties: {
                    images: {type: 'array', items: {type: 'string'}},
                    icons: {type: 'object', additionalProperties: {type: 'string'}},
                  },
                },
              ],
            },
            Combinators: {
              type: 'object',
              allOf: [{$ref: '#/$defs/Alias'}],
              properties: {
                meta: {
                  type: 'object',
                  allOf: [
                    {
                      properties: {title: {type: 'string'}},
                      additionalProperties: {type: 'string', 'x-a2ui-url-context': 'media'},
                    },
                  ],
                },
                imgs: {
                  type: 'array',
                  items: {type: 'string', 'x-a2ui-url-context': 'media'},
                  anyOf: [{minItems: 1}, {maxItems: 5}],
                },
              },
            },
          },
        },
        '1.0',
      );
      const processor = new MessageProcessor<ComponentApi>([catalog], undefined, {
        urlSecurityPolicy: new AllowlistUrlSecurityPolicy({media: ['cdn.example.com']}),
      });
      const {surface} = createSurface(
        processor,
        [
          {
            id: 'r',
            component: 'Redeclared',
            images: [GOOD, BAD],
            icons: {ok: GOOD, bad: BAD},
            child: BAD,
          },
          {
            id: 'c',
            component: 'Combinators',
            url: BAD,
            meta: {title: 'hi', evil: BAD, good: GOOD},
            imgs: [GOOD, BAD],
          },
        ],
        {catalogId: 'https://example.com/allof-nested/v1'},
      );
      const rSnap = bind(surface, 'r').snapshot;
      assert.deepStrictEqual(rSnap['images'], [GOOD]);
      assert.deepStrictEqual(rSnap['icons'], {ok: GOOD, bad: undefined});
      assert.strictEqual(rSnap['child'], undefined);

      const cSnap = bind(surface, 'c').snapshot;
      assert.strictEqual(cSnap['url'], undefined);
      assert.deepStrictEqual(cSnap['meta'], {title: 'hi', evil: undefined, good: GOOD});
      assert.deepStrictEqual(cSnap['imgs'], [GOOD]);
      processor.dispose();
    });

    it('keeps disjoint string and array branch URL contexts isolated in unions', () => {
      const catalog = Catalog.fromJson(
        {
          catalogId: 'https://example.com/union-isolation/v1',
          protocolVersion: '1.0',
          components: {
            Mixed: {
              type: 'object',
              properties: {
                embedOrMediaList: {
                  oneOf: [
                    {type: 'string', 'x-a2ui-url-context': 'embed'},
                    {type: 'array', items: {type: 'string', 'x-a2ui-url-context': 'media'}},
                  ],
                },
                navOrTags: {
                  oneOf: [
                    {type: 'string', 'x-a2ui-url-context': 'navigation'},
                    {type: 'array', items: {type: 'string'}},
                  ],
                },
                inlineListArr: {
                  type: 'array',
                  items: {
                    'x-a2ui-url-context': 'media',
                    oneOf: [
                      {type: 'array', items: {type: 'string'}},
                      {$ref: 'common_types.json#/$defs/DataBinding'},
                    ],
                  },
                },
              },
            },
          },
        },
        '1.0',
      );
      const processor = new MessageProcessor<ComponentApi>([catalog], undefined, {
        urlSecurityPolicy: new AllowlistUrlSecurityPolicy({
          media: ['cdn.example.com'],
          navigation: ['nav.example.com'],
          embed: ['embed.example.com'],
        }),
      });
      const {surface} = createSurface(
        processor,
        [
          {
            id: 'm1',
            component: 'Mixed',
            embedOrMediaList: [GOOD, BAD],
            navOrTags: ['tag-one', 'tag-two'],
            inlineListArr: [[GOOD, BAD]],
          },
          {
            id: 'm2',
            component: 'Mixed',
            embedOrMediaList: GOOD,
          },
        ],
        {catalogId: 'https://example.com/union-isolation/v1'},
      );
      const s1 = bind(surface, 'm1').snapshot;
      assert.deepStrictEqual(s1['embedOrMediaList'], [GOOD]);
      assert.deepStrictEqual(s1['navOrTags'], ['tag-one', 'tag-two']);
      assert.deepStrictEqual(s1['inlineListArr'], [[GOOD]]);
      // As a string, embedOrMediaList uses the embed context (cdn.example.com is not in embed list).
      assert.strictEqual(bind(surface, 'm2').snapshot['embedOrMediaList'], undefined);
      processor.dispose();
    });

    it('rejects marks on typeless component/theme roots and on $defs.anyComponent', () => {
      assert.throws(
        () =>
          Catalog.fromJson(
            {
              catalogId: 'https://example.com/typeless-root/v1',
              protocolVersion: '1.0',
              components: {
                Bad: {
                  'x-a2ui-url-context': 'media',
                  properties: {url: {type: 'string'}},
                },
              },
            },
            '1.0',
          ),
        A2uiCatalogError,
      );
      assert.throws(
        () =>
          Catalog.fromJson(
            {
              catalogId: 'https://example.com/bad-any-comp/v1',
              protocolVersion: '1.0',
              $defs: {
                anyComponent: {
                  'x-a2ui-url-context': 'invalid',
                  oneOf: [{$ref: '#/components/Ok'}],
                },
                anyFunction: {oneOf: []},
              },
              components: {
                Ok: {
                  type: 'object',
                  properties: {url: {type: 'string', 'x-a2ui-url-context': 'media'}},
                },
              },
            },
            '1.0',
          ),
        A2uiCatalogError,
      );
      // Draft-07 `definitions.anyComponent` referencing a marked component must load cleanly.
      const draft7 = Catalog.fromJson(
        {
          catalogId: 'https://example.com/draft7-any-comp/v1',
          protocolVersion: '1.0',
          definitions: {
            anyComponent: {oneOf: [{$ref: '#/components/Ok'}]},
            anyFunction: {oneOf: []},
          },
          components: {
            Ok: {
              type: 'object',
              properties: {url: {type: 'string', 'x-a2ui-url-context': 'media'}},
            },
          },
        },
        '1.0',
      );
      assert.ok(draft7.components.has('Ok'));
    });

    it('enforces nested arrays/objects inside array-of-unions, preserves recursive allOf and optional defaults, and keeps array prop types', () => {
      // Compile-time assertions for ResolveA2uiProp array items.
      type AssertEqual<A, B> =
        (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
      const _arrMedia: AssertEqual<
        ResolveA2uiProp<z.infer<ReturnType<typeof z.array<ReturnType<typeof mediaUrl>>>>>,
        string[]
      > = true;
      const _nullableMediaArr = z.array(mediaUrl().nullable());
      const _arrNullableMedia: AssertEqual<
        ResolveA2uiProp<z.infer<typeof _nullableMediaArr>>,
        Array<string | null>
      > = true;
      const _refinedListSchema = mediaUrl({base: DynamicStringListSchema.refine(() => true)});
      const _refinedList: AssertEqual<
        ResolveA2uiProp<z.infer<typeof _refinedListSchema>>,
        string[]
      > = true;
      const _mixedArrSchema = mediaUrl({base: z.array(z.union([z.string(), z.null()]))});
      const _mixedArr: AssertEqual<
        ResolveA2uiProp<z.infer<typeof _mixedArrSchema>>,
        Array<string | null>
      > = true;
      assert.ok(_arrMedia && _arrNullableMedia && _refinedList && _mixedArr);

      // 1. Array of union(mediaUrl, array<{u: embedUrl}>) and array of oneOf([DynamicString(media), array<embed>]).
      const api = {
        name: 'UnionArray',
        schema: z.object({
          items: z.array(z.union([mediaUrl(), z.array(z.object({u: embedUrl()}))])),
          embeds: z.array(z.union([mediaUrl(), z.array(embedUrl({base: z.string()}))])),
          navOrTags: z.union([mediaUrl({base: DynamicStringSchema}), z.array(z.string())]),
        }),
      } satisfies ComponentApi;
      const codeCatalog = new Catalog('https://example.com/union-arr/v1', '1.0', [api]);
      const p1 = new MessageProcessor<ComponentApi>([codeCatalog], undefined, {
        urlSecurityPolicy: new AllowlistUrlSecurityPolicy({
          media: ['cdn.example.com'],
          embed: ['embed.example.com'],
        }),
      });
      const {surface: s1} = createSurface(
        p1,
        [
          {
            id: 'u1',
            component: 'UnionArray',
            items: [[{u: 'javascript:alert(1)'}, {u: 'https://embed.example.com/ok'}]],
            embeds: [[GOOD, 'https://embed.example.com/ok']],
            navOrTags: ['not-a-url'],
          },
        ],
        {catalogId: 'https://example.com/union-arr/v1'},
      );
      const snap1 = bind(s1, 'u1').snapshot;
      assert.deepStrictEqual(snap1['items'], [
        [{u: undefined}, {u: 'https://embed.example.com/ok'}],
      ]);
      assert.deepStrictEqual(snap1['embeds'], [['https://embed.example.com/ok']]);
      assert.deepStrictEqual(snap1['navOrTags'], ['not-a-url']);
      p1.dispose();

      // 2. Recursive ZodLazy + ZodDefault+optional redeclared in allOf.
      const jsonCatalog = Catalog.fromJson(
        {
          catalogId: 'https://example.com/recursive-allof/v1',
          protocolVersion: '1.0',
          $defs: {
            Node: {
              type: 'object',
              properties: {
                u: {type: 'string', 'x-a2ui-url-context': 'media'},
                next: {$ref: '#/$defs/Node'},
              },
            },
          },
          components: {
            Tree: {
              type: 'object',
              allOf: [
                {
                  properties: {
                    root: {
                      type: 'object',
                      allOf: [
                        {$ref: '#/$defs/Node'},
                        {
                          properties: {
                            next: {type: 'object', properties: {tag: {type: 'string'}}},
                          },
                        },
                      ],
                    },
                    cfg: {
                      type: 'object',
                      default: {u: GOOD},
                      properties: {u: {type: 'string', 'x-a2ui-url-context': 'media'}},
                    },
                  },
                },
                {
                  properties: {
                    cfg: {type: 'object', properties: {label: {type: 'string'}}},
                  },
                },
              ],
            },
          },
        },
        '1.0',
      );
      const treeApi = jsonCatalog.components.get('Tree')!;
      // Omitting `cfg` must still pass schema validation (default preserved).
      assert.ok(treeApi.schema.safeParse({root: {u: GOOD}}).success);
      const p2 = new MessageProcessor<ComponentApi>([jsonCatalog], undefined, {
        urlSecurityPolicy: new AllowlistUrlSecurityPolicy({media: ['cdn.example.com']}),
      });
      const {surface: s2} = createSurface(
        p2,
        [{id: 't1', component: 'Tree', root: {u: GOOD, next: {u: BAD, tag: 'x'}}}],
        {catalogId: 'https://example.com/recursive-allof/v1'},
      );
      assert.deepStrictEqual(bind(s2, 't1').snapshot['root'], {
        u: GOOD,
        next: {u: undefined, tag: 'x'},
      });
      p2.dispose();
    });

    it('preserves URL marks through ZodLazy unions, transform.pipe, sibling oneOf+anyOf, and allOf defaults/required', () => {
      // 1. ZodLazy wrapping mediaUrl() and ZodPipeline variants (including transform.pipe).
      const codeApi = {
        name: 'LazyAndPipe',
        schema: z.object({
          lazyUrl: z.lazy(() => mediaUrl()),
          lazyPipedUrl: z.lazy(() => mediaUrl().pipe(z.any())),
          pipedUrl: z
            .string()
            .transform(x => x)
            .pipe(mediaUrl({base: z.string()})),
          mediaPipedAny: mediaUrl().pipe(z.any()),
          mediaTransformPipeEmbed: mediaUrl()
            .transform(v => v)
            .pipe(embedUrl()),
          unionTransformPipe: z
            .union([mediaUrl(), z.object({a: z.string()})])
            .transform(v => v)
            .pipe(z.union([z.string(), z.object({a: embedUrl({base: z.string()})})])),
          containerUnionPipe: z
            .union([
              z.object({a: mediaUrl({base: z.string()})}),
              z.array(mediaUrl({base: z.string()})),
            ])
            .transform(v => v)
            .pipe(
              z.union([
                z.object({a: embedUrl({base: z.string()})}),
                z.array(embedUrl({base: z.string()})),
              ]),
            ),
          objPipeUnion: z
            .object({a: z.string()})
            .pipe(z.union([z.string(), z.object({a: embedUrl({base: z.string()})})])),
          allOfAnyOf: z.intersection(
            z.union([z.string(), z.object({a: mediaUrl({base: z.string()})})]),
            z.union([
              z.string(),
              z.object({a: embedUrl({base: z.string()})}),
              z.array(embedUrl({base: z.string()})),
            ]),
          ),
        }),
      } satisfies ComponentApi;
      const codeCatalog = new Catalog('https://example.com/lazy-pipe/v1', '1.0', [codeApi]);
      const p1 = new MessageProcessor<ComponentApi>([codeCatalog], undefined, {
        urlSecurityPolicy: new AllowlistUrlSecurityPolicy({
          media: ['cdn.example.com'],
          embed: ['embed.example.com'],
        }),
      });
      const {surface: s1} = createSurface(
        p1,
        [
          {
            id: 'lp',
            component: 'LazyAndPipe',
            lazyUrl: BAD,
            lazyPipedUrl: BAD,
            pipedUrl: BAD,
            mediaPipedAny: BAD,
            mediaTransformPipeEmbed: GOOD,
            unionTransformPipe: {a: BAD},
            containerUnionPipe: {a: GOOD},
            objPipeUnion: {a: BAD},
            allOfAnyOf: {a: BAD},
          },
        ],
        {catalogId: 'https://example.com/lazy-pipe/v1'},
      );
      const lpSnap = bind(s1, 'lp').snapshot;
      assert.strictEqual(lpSnap['lazyUrl'], undefined);
      assert.strictEqual(lpSnap['lazyPipedUrl'], undefined);
      assert.strictEqual(lpSnap['pipedUrl'], undefined);
      assert.strictEqual(lpSnap['mediaPipedAny'], undefined);
      // embed context from pipe output outranks media context from pipe input.
      assert.strictEqual(lpSnap['mediaTransformPipeEmbed'], undefined);
      assert.deepStrictEqual(lpSnap['unionTransformPipe'], {a: undefined});
      assert.deepStrictEqual(lpSnap['containerUnionPipe'], {a: undefined});
      assert.deepStrictEqual(lpSnap['objPipeUnion'], {a: undefined});
      assert.deepStrictEqual(lpSnap['allOfAnyOf'], {a: undefined});
      p1.dispose();

      // 2. Sibling oneOf + anyOf, marked primitive default in allOf, and required nested allOf field.
      const jsonCatalog = Catalog.fromJson(
        {
          catalogId: 'https://example.com/oneof-anyof-allof/v1',
          protocolVersion: '1.0',
          components: {
            Combo: {
              type: 'object',
              allOf: [
                {
                  properties: {
                    both: {
                      oneOf: [{type: 'string'}, {type: 'number'}],
                      anyOf: [{type: 'string', 'x-a2ui-url-context': 'media'}, {type: 'number'}],
                    },
                    defPrim: {
                      type: 'string',
                      'x-a2ui-url-context': 'media',
                      default: GOOD,
                    },
                    nested: {
                      type: 'object',
                      properties: {
                        v: {
                          type: 'object',
                          default: {x: GOOD},
                          properties: {x: {type: 'string', 'x-a2ui-url-context': 'media'}},
                        },
                      },
                    },
                  },
                },
                {
                  properties: {
                    defPrim: {type: 'string'},
                    nested: {
                      type: 'object',
                      required: ['v'],
                      properties: {
                        v: {
                          type: 'object',
                          properties: {x: {type: 'string'}},
                        },
                      },
                    },
                  },
                },
              ],
            },
          },
        },
        '1.0',
      );
      const comboApi = jsonCatalog.components.get('Combo')!;
      const parsedDefault = comboApi.schema.safeParse({});
      assert.ok(parsedDefault.success);
      assert.strictEqual((parsedDefault.data as Record<string, unknown>)['defPrim'], GOOD);
      assert.strictEqual(comboApi.schema.safeParse({nested: {}}).success, false);

      const p2 = new MessageProcessor<ComponentApi>([jsonCatalog], undefined, {
        urlSecurityPolicy: new AllowlistUrlSecurityPolicy({media: ['cdn.example.com']}),
      });
      const {surface: s2} = createSurface(p2, [{id: 'c1', component: 'Combo', both: BAD}], {
        catalogId: 'https://example.com/oneof-anyof-allof/v1',
      });
      assert.strictEqual(bind(s2, 'c1').snapshot['both'], undefined);
      p2.dispose();
    });

    it('enforces URL marks across orthogonal union, intersection, pipeline, catchall, and action/child-list compositions', () => {
      const jsonCatalog = Catalog.fromJson(
        {
          catalogId: 'https://example.com/orthogonal-url-filter/v1',
          protocolVersion: '1.0',
          components: {
            Ortho: {
              type: 'object',
              properties: {
                component: {const: 'Ortho'},
                // DataBinding unioned with allOf[string, media]
                boundAllOf: {
                  anyOf: [
                    {$ref: 'common_types.json#/$defs/DataBinding'},
                    {
                      allOf: [{type: 'string'}, {'x-a2ui-url-context': 'media'}],
                    },
                  ],
                },
                // Discriminated union where target is either a marked URL string or an object
                discriminated: {
                  oneOf: [
                    {
                      type: 'object',
                      properties: {
                        kind: {const: 'url'},
                        target: {type: 'string', 'x-a2ui-url-context': 'media'},
                      },
                    },
                    {
                      type: 'object',
                      properties: {
                        kind: {const: 'obj'},
                        target: {type: 'object', properties: {label: {type: 'string'}}},
                      },
                    },
                  ],
                },
                // Union of object with unmarked prop and object with marked additionalProperties
                catchallUnion: {
                  anyOf: [
                    {type: 'object', properties: {kind: {const: 'a'}, hero: {type: 'string'}}},
                    {
                      type: 'object',
                      properties: {kind: {const: 'b'}},
                      additionalProperties: {type: 'string', 'x-a2ui-url-context': 'media'},
                    },
                  ],
                },
                // Intersection of object with nested marked union and dynamic catchall
                intersectedNested: {
                  allOf: [
                    {
                      type: 'object',
                      properties: {
                        x: {
                          anyOf: [
                            {type: 'string'},
                            {
                              type: 'object',
                              properties: {img: {type: 'string', 'x-a2ui-url-context': 'media'}},
                            },
                          ],
                        },
                      },
                    },
                    {
                      type: 'object',
                      additionalProperties: {
                        anyOf: [
                          {$ref: 'common_types.json#/$defs/DataBinding'},
                          {type: 'object'},
                          {type: 'string'},
                        ],
                      },
                    },
                  ],
                },
                // Action | navigationUrl and ChildList | mediaUrl
                actionOrUrl: {
                  anyOf: [
                    {$ref: 'common_types.json#/$defs/Action'},
                    {type: 'string', 'x-a2ui-url-context': 'navigation'},
                  ],
                },
                childOrUrl: {
                  anyOf: [
                    {$ref: 'common_types.json#/$defs/ChildList'},
                    {type: 'string', 'x-a2ui-url-context': 'media'},
                  ],
                },
              },
              required: ['component'],
            },
          },
        },
        '1.0',
      );
      const p1 = new MessageProcessor<ComponentApi>([jsonCatalog], undefined, {
        urlSecurityPolicy: new AllowlistUrlSecurityPolicy({
          media: ['cdn.example.com'],
          navigation: ['nav.example.com'],
        }),
      });
      const {surface: s1} = createSurface(
        p1,
        [
          {
            id: 'c1',
            component: 'Ortho',
            boundAllOf: {'@path': '/img'},
            discriminated: {kind: 'url', target: BAD},
            catchallUnion: {kind: 'a', hero: BAD},
            intersectedNested: {x: {img: BAD}},
            actionOrUrl: BAD,
            childOrUrl: BAD,
          },
        ],
        {catalogId: 'https://example.com/orthogonal-url-filter/v1', dataModel: {img: BAD}},
      );
      const snap = bind(s1, 'c1').snapshot;
      assert.strictEqual(snap['boundAllOf'], undefined);
      assert.deepStrictEqual(snap['discriminated'], {kind: 'url', target: undefined});
      assert.deepStrictEqual(snap['catchallUnion'], {kind: 'a', hero: undefined});
      assert.deepStrictEqual((snap['intersectedNested'] as Record<string, unknown>)['x'], {
        img: undefined,
      });
      assert.strictEqual(snap['actionOrUrl'], undefined);
      assert.strictEqual(snap['childOrUrl'], undefined);
      p1.dispose();

      // Zod pipeline: z.union([DataBinding, z.string().pipe(mediaUrl())])
      const PipeApi = {
        name: 'PipeComp',
        schema: z.object({
          src: z.union([
            z.object({'@path': z.string()}).describe('REF:common_types.json#/$defs/DataBinding'),
            z.string().pipe(mediaUrl({base: z.string()})),
          ]),
        }),
      } satisfies ComponentApi;
      const pipeCatalog = new Catalog('https://example.com/pipe-union/v1', '1.0', [PipeApi]);
      const p2 = new MessageProcessor([pipeCatalog], undefined, {
        urlSecurityPolicy: new AllowlistUrlSecurityPolicy({media: ['cdn.example.com']}),
      });
      const {surface: s2} = createSurface(
        p2,
        [{id: 'c1', component: 'PipeComp', src: {'@path': '/u'}}],
        {catalogId: 'https://example.com/pipe-union/v1', dataModel: {u: BAD}},
      );
      assert.strictEqual(bind(s2, 'c1').snapshot['src'], undefined);
      p2.dispose();
    });

    it('handles v1.0 DataBinding/FunctionCall refs, custom {path} objects, recursive lazy unions, structural/checkable URL arrays, compacted reactive indices, and __proto__ keys', () => {
      // v1.0 DataBindingSchema and FunctionCallSchema (ZodEffects with REF:)
      const bindingFilter = scrapeUrlFilter(mediaUrl({base: DataBindingSchema}));
      assert.strictEqual(bindingFilter?.scalar, 'media');
      const fnFilter = scrapeUrlFilter(mediaUrl({base: FunctionCallSchema}));
      assert.strictEqual(fnFilter?.scalar, 'media');

      // Custom object with single `path` URL property is NOT misclassified as DataBinding
      const customPathObj = z.object({
        link: z.object({path: mediaUrl({base: z.string()})}),
      });
      const customPathFilter = scrapeUrlFilter(customPathObj);
      assert.strictEqual(
        customPathFilter?.object?.shape['link']?.object?.shape['path']?.scalar,
        'media',
      );

      // Self-recursive ZodLazy union does not stack overflow
      const recursiveUnion: z.ZodTypeAny = z.lazy(() =>
        z.union([z.object({url: mediaUrl({base: z.string()})}), recursiveUnion]),
      );
      const unwrapped = unwrapLazyUrlFilter(scrapeUrlFilter(recursiveUnion));
      assert.strictEqual(unwrapped?.object?.shape['url']?.scalar, 'media');

      // STRUCTURAL (ChildList | mediaUrl(string[])) filters array values
      const structApi = {
        name: 'StructUrl',
        schema: z.object({
          items: z.union([ChildListSchema, mediaUrl({base: z.array(z.string())})]),
        }),
      } satisfies ComponentApi;
      const structCatalog = new Catalog('https://example.com/struct-url/v1', '1.0', [structApi]);
      const p1 = new MessageProcessor([structCatalog], undefined, {
        urlSecurityPolicy: new AllowlistUrlSecurityPolicy({media: ['cdn.example.com']}),
      });
      const {surface: s1} = createSurface(
        p1,
        [{id: 'c1', component: 'StructUrl', items: [BAD, GOOD]}],
        {catalogId: structCatalog.id},
      );
      assert.deepStrictEqual(bind(s1, 'c1').snapshot['items'], [GOOD]);
      p1.dispose();

      // Non-DYNAMIC array compaction uses compacted index for reactive child updates
      const mixedArrApi = {
        name: 'MixedArr',
        schema: z.object({
          entries: z.array(z.union([mediaUrl({base: z.string()}), ChildListSchema])),
        }),
      } satisfies ComponentApi;
      const mixedArrCatalog = new Catalog('https://example.com/mixed-arr/v1', '1.0', [mixedArrApi]);
      const p2 = new MessageProcessor([mixedArrCatalog], undefined, {
        urlSecurityPolicy: new AllowlistUrlSecurityPolicy({media: ['cdn.example.com']}),
      });
      const {surface: s2} = createSurface(
        p2,
        [
          {
            id: 'c1',
            component: 'MixedArr',
            entries: [BAD, {componentId: 'row', path: '/rows'}],
          },
        ],
        {catalogId: mixedArrCatalog.id, dataModel: {rows: ['a']}},
      );
      const mixedBinder = bind(s2, 'c1');
      const unsub = mixedBinder.subscribe(() => {});
      assert.deepStrictEqual(mixedBinder.snapshot['entries'], [[{id: 'row', basePath: '/rows/0'}]]);
      s2.dataModel.set('/rows', ['a', 'b']);
      assert.deepStrictEqual(mixedBinder.snapshot['entries'], [
        [
          {id: 'row', basePath: '/rows/0'},
          {id: 'row', basePath: '/rows/1'},
        ],
      ]);
      unsub.unsubscribe();
      mixedBinder.dispose();
      p2.dispose();

      // resolvedUrlContextForProperty does not return arrayElement.scalar for scalar checks
      const scalarOrListApi = {
        name: 'ScalarOrList',
        schema: z.object({
          url: z.union([z.string(), mediaUrl({base: z.array(z.string())})]),
        }),
      } satisfies ComponentApi;
      const scalarOrListCatalog = new Catalog('https://example.com/scalar-or-list/v1', '1.0', [
        scalarOrListApi,
      ]);
      const p3 = new MessageProcessor([scalarOrListCatalog]);
      const {surface: s3} = createSurface(p3, [{id: 'c1', component: 'ScalarOrList', url: BAD}], {
        catalogId: scalarOrListCatalog.id,
      });
      assert.strictEqual(
        resolvedUrlContextForProperty(new ComponentContext(s3, 'c1'), 'url'),
        undefined,
      );
      p3.dispose();

      // __proto__ property name keeps its URL filter as an own property
      const protoObj = z.object({['__proto__']: mediaUrl({base: z.string()})});
      const protoFilter = scrapeUrlFilter(protoObj);
      assert.ok(protoFilter?.object && Object.hasOwn(protoFilter.object.shape, '__proto__'));
      assert.strictEqual(protoFilter.object.shape['__proto__']?.scalar, 'media');
    });

    it('covers nested union/$defs/allOf marks, object+array outer embed marks, bound strings on marked lists, local $defs shadowing, allOf array minItems/maxItems, .or(z.null()) toJson, and URL_BLOCKED mapper payloads', () => {
      // Nested union marks, object+array container union, bound list scalars, allOf array bounds, and shadowed $defs
      const extCatalog = Catalog.fromJson(
        {
          catalogId: 'https://example.com/external-review-regressions/v1',
          protocolVersion: '1.0',
          $defs: {
            UrlOrUrls: {
              'x-a2ui-url-context': 'media',
              anyOf: [{type: 'string'}, {type: 'array', items: {type: 'string'}}],
            },
            // Local $defs entry sharing a protocol common type name
            DynamicString: {
              type: 'string',
              'x-a2ui-url-context': 'media',
            },
          },
          components: {
            Ext: {
              type: 'object',
              properties: {
                component: {const: 'Ext'},
                // Nested union and $defs union mark shapes
                nullableBound: {
                  oneOf: [
                    {type: ['string', 'null'], 'x-a2ui-url-context': 'media'},
                    {$ref: 'common_types.json#/$defs/DataBinding'},
                  ],
                },
                defBound: {
                  oneOf: [
                    {$ref: '#/$defs/UrlOrUrls'},
                    {$ref: 'common_types.json#/$defs/DataBinding'},
                  ],
                },
                allOfBound: {
                  oneOf: [
                    {
                      allOf: [
                        {type: 'string', 'x-a2ui-url-context': 'media'},
                        {type: 'string', minLength: 1},
                      ],
                    },
                    {$ref: 'common_types.json#/$defs/DataBinding'},
                  ],
                },
                // Outer embed mark over object(src: media) + array(items: media) + DataBinding
                objOrList: {
                  'x-a2ui-url-context': 'embed',
                  anyOf: [
                    {
                      type: 'object',
                      properties: {src: {type: 'string', 'x-a2ui-url-context': 'media'}},
                    },
                    {type: 'array', items: {type: 'string', 'x-a2ui-url-context': 'media'}},
                    {$ref: 'common_types.json#/$defs/DataBinding'},
                  ],
                },
                // Plain string bound to marked list property
                listBound: {
                  oneOf: [
                    {type: 'array', 'x-a2ui-url-context': 'media', items: {type: 'string'}},
                    {$ref: 'common_types.json#/$defs/DataBinding'},
                  ],
                },
                // allOf array minItems/maxItems preserved
                boundedList: {
                  allOf: [
                    {type: 'array', items: {type: 'string'}},
                    {type: 'array', minItems: 1, maxItems: 2, items: {type: 'string'}},
                  ],
                },
                // References local #/$defs/DynamicString
                shadowedDef: {$ref: '#/$defs/DynamicString'},
              },
              required: ['component'],
            },
          },
        },
        '1.0',
      );

      // allOf array bounds: boundedList rejects 0 and 3 items
      const extSchema = extCatalog.components.get('Ext')!.schema;
      assert.strictEqual(extSchema.safeParse({boundedList: []}).success, false);
      assert.strictEqual(extSchema.safeParse({boundedList: ['a', 'b', 'c']}).success, false);
      assert.strictEqual(extSchema.safeParse({boundedList: ['a', 'b']}).success, true);

      const p = new MessageProcessor<ComponentApi>([extCatalog], undefined, {
        urlSecurityPolicy: new AllowlistUrlSecurityPolicy({
          media: ['cdn.example.com'],
          embed: ['embed.example.com'],
        }),
      });
      const {surface} = createSurface(
        p,
        [
          {
            id: 'c1',
            component: 'Ext',
            nullableBound: {'@path': '/u'},
            defBound: {'@path': '/u'},
            allOfBound: {'@path': '/u'},
            objOrList: ['data:image/png;base64,AA', '/rel.png', 'https://embed.example.com/ok'],
            listBound: {'@path': '/u'},
            shadowedDef: BAD,
          },
        ],
        {catalogId: extCatalog.id, dataModel: {u: BAD}},
      );
      const b = bind(surface, 'c1');
      const unsub = b.subscribe(() => {});
      assert.strictEqual(b.snapshot['nullableBound'], undefined);
      assert.strictEqual(b.snapshot['defBound'], undefined);
      assert.strictEqual(b.snapshot['allOfBound'], undefined);
      assert.deepStrictEqual(b.snapshot['objOrList'], ['https://embed.example.com/ok']);
      assert.strictEqual(b.snapshot['listBound'], undefined);
      assert.strictEqual(b.snapshot['shadowedDef'], undefined);
      // Reactive re-check on bound list item update (M6 survivor)
      surface.dataModel.set('/u', [GOOD, BAD]);
      assert.deepStrictEqual(b.snapshot['listBound'], [GOOD]);
      unsub.unsubscribe();
      b.dispose();
      p.dispose();

      // mediaUrl().or(z.null()) preserves x-a2ui-url-context in Catalog.toJson()
      const OrNullApi = {
        name: 'OrNull',
        schema: z.object({src: mediaUrl().or(z.null())}),
      } satisfies ComponentApi;
      const orNullDoc = new Catalog('https://example.com/or-null/v1', '1.0', [OrNullApi]).toJson();
      const srcProp = (
        orNullDoc.components as Record<string, {properties: Record<string, {anyOf?: unknown[]}>}>
      )['OrNull'].properties['src'];
      assert.deepStrictEqual(srcProp.anyOf?.[0], {
        $ref: 'common_types.json#/$defs/DynamicString',
        'x-a2ui-url-context': 'media',
        description: 'Represents a string',
      });

      // mapErrorToRendererMessage handles URL_BLOCKED payloads and functionCallId
      const fromPayload = mapErrorToRendererMessage(
        {code: 'URL_BLOCKED', message: 'Blocked'},
        {version: '1.0', surfaceId: 's1'},
      );
      assert.strictEqual(fromPayload.error.code, 'EXECUTION_ERROR');
      const withCallId = mapErrorToRendererMessage(
        new A2uiUrlBlockedError('Blocked', 'javascript:'),
        {version: '1.0', functionCallId: 'fc-1'},
      );
      assert.strictEqual(withCallId.error.code, 'EXECUTION_ERROR');
    });

    it('preserves bundled protocol refs, handles marked array(object)|DataBinding, {path}+catchall, .and()/SpecShaper toJson, NodeResolver compaction alignment, nested unions, and plain URL_BLOCKED payload metadata', () => {
      // High #1: bundled catalog defining standard protocol names keeps protocol REF: behavior
      const bundled = Catalog.fromJson(
        {
          catalogId: 'https://example.com/bundled-defs/v1',
          protocolVersion: '1.0',
          $defs: {
            ComponentId: {type: 'string'},
            DynamicString: {type: 'string'},
          },
          components: {
            Card: {
              type: 'object',
              properties: {
                component: {const: 'Card'},
                title: {$ref: '#/$defs/DynamicString'},
              },
              required: ['component'],
            },
          },
        },
        '1.0',
      );
      const bundledProc = new MessageProcessor<ComponentApi>([bundled]);
      const {surface: bundledSurface} = createSurface(
        bundledProc,
        [{id: 'c1', component: 'Card', title: {'@path': '/t'}}],
        {catalogId: bundled.id, dataModel: {t: 'Hello'}},
      );
      assert.strictEqual(bind(bundledSurface, 'c1').snapshot['title'], 'Hello');
      bundledProc.dispose();

      // High #2: marked union of [array(object), DataBinding] enforces outer embed context
      const arrayObjUnion = embedUrl({
        base: z.union([z.array(z.object({icon: mediaUrl({base: z.string()})})), DataBindingSchema]),
      });
      const arrayObjFilter = scrapeUrlFilter(arrayObjUnion);
      assert.strictEqual(arrayObjFilter?.scalar, 'embed');
      assert.strictEqual(arrayObjFilter?.arrayElement?.scalar, 'embed');
      assert.strictEqual(arrayObjFilter?.arrayElement?.object?.shape['icon']?.scalar, 'media');

      // High #3: custom {path} object with catchall keeps catchall URL filter
      const pathWithCatchall = z.object({path: z.string()}).catchall(mediaUrl({base: z.string()}));
      const pathCatchallFilter = scrapeUrlFilter(pathWithCatchall);
      assert.strictEqual(pathCatchallFilter?.object?.catchall?.scalar, 'media');

      // High #4: mediaUrl().and(...) round-trips x-a2ui-url-context through toJson() -> fromJson()
      const AndApi = {
        name: 'AndComp',
        schema: z.object({
          src: mediaUrl().and(z.union([z.string().min(5), z.object({'@path': z.string()})])),
        }),
      } satisfies ComponentApi;
      const andCatalog = new Catalog('https://example.com/and-comp/v1', '1.0', [AndApi]);
      const andReloaded = Catalog.fromJson(andCatalog.toJson(), '1.0');
      const andFilter = scrapeUrlFilter(andReloaded.components.get('AndComp')!.schema);
      assert.strictEqual(andFilter?.object?.shape['src']?.scalar, 'media');

      // Medium #5: NodeResolver keeps WritableBinding paths aligned after URL list compaction
      const ListApi = {
        name: 'UrlList',
        schema: z.object({urls: z.array(mediaUrl())}),
      } satisfies ComponentApi;
      const listCatalog = new Catalog('https://example.com/node-compact/v1', '1.0', [ListApi]);
      const p = new MessageProcessor([listCatalog], undefined, {
        urlSecurityPolicy: new AllowlistUrlSecurityPolicy({media: ['cdn.example.com']}),
      });
      const {surface} = createSurface(
        p,
        [{id: 'root', component: 'UrlList', urls: [{'@path': '/bad'}, {'@path': '/good'}]}],
        {catalogId: listCatalog.id, dataModel: {bad: BAD, good: GOOD}},
      );
      const resolver = new NodeResolver(surface);
      const rootNode = getValue(resolver.rootNode);
      assert.ok(rootNode);
      const resolvedUrls = getValue(rootNode.props)['urls'] as Array<
        ResolvedBinding<string> & {path?: string; set?: (v: string) => void}
      >;
      assert.strictEqual(resolvedUrls.length, 1);
      assert.strictEqual(resolvedUrls[0].value, GOOD);
      assert.strictEqual(resolvedUrls[0].path, '/good');
      resolvedUrls[0].set?.('https://cdn.example.com/updated.png');
      assert.strictEqual(surface.dataModel.get('/bad'), BAD);
      assert.strictEqual(surface.dataModel.get('/good'), 'https://cdn.example.com/updated.png');
      resolver.dispose();
      p.dispose();

      // Medium #6: nested unions flatten binding branches and unmarked string branches
      const nestedBinding = scrapeUrlFilter(
        z.union([
          z.array(mediaUrl({base: z.string()})),
          z.union([DataBindingSchema, FunctionCallSchema]),
        ]),
      );
      assert.strictEqual(nestedBinding?.scalar, 'media');
      assert.strictEqual(nestedBinding?.arrayElement?.scalar, 'media');
      const nestedUnmarkedString = scrapeUrlFilter(
        z.union([
          z.union([z.string(), z.number()]),
          z.array(mediaUrl({base: z.string()})),
          DataBindingSchema,
        ]),
      );
      assert.strictEqual(nestedUnmarkedString?.scalar, undefined);
      assert.strictEqual(nestedUnmarkedString?.arrayElement?.scalar, 'media');

      // Low #8: mapErrorToRendererMessage preserves surfaceId & functionCallId from plain URL_BLOCKED payload
      const withSurface = mapErrorToRendererMessage(
        {code: 'URL_BLOCKED', message: 'Blocked', surfaceId: 's42'},
        {version: '1.0'},
      );
      assert.strictEqual(withSurface.error.code, 'EXECUTION_ERROR');
      assert.strictEqual((withSurface.error as {surfaceId?: string}).surfaceId, 's42');
      const withFnCall = mapErrorToRendererMessage(
        {code: 'URL_BLOCKED', message: 'Blocked', functionCallId: 'fc-9'},
        {version: '1.0'},
      );
      assert.strictEqual(withFnCall.error.code, 'EXECUTION_ERROR');
      assert.strictEqual((withFnCall.error as {functionCallId?: string}).functionCallId, 'fc-9');
    });

    it('covers cloneAndUpdate compaction preservation, .or()/.and() toJson branches, record-in-call/wrapper/lazy-binding filters, typeless/allOf/$dynamicRef loader shapes, and policy wiring', async () => {
      // GenericBinder.cloneAndUpdate preserves COMPACTED_ARRAY_SOURCE_INDICES on reactive update
      const NestedCompactedApi = {
        name: 'NestedCompacted',
        schema: z.object({
          items: z.array(z.union([mediaUrl({base: z.string()}), z.array(DynamicStringSchema)])),
        }),
      } satisfies ComponentApi;
      const ncCatalog = new Catalog('https://example.com/nc/v1', '1.0', [NestedCompactedApi]);
      const p1 = new MessageProcessor([ncCatalog], undefined, {
        urlSecurityPolicy: new AllowlistUrlSecurityPolicy({media: ['cdn.example.com']}),
      });
      const {surface: s1} = createSurface(
        p1,
        [{id: 'root', component: 'NestedCompacted', items: [BAD, [{'@path': '/label'}]]}],
        {catalogId: ncCatalog.id, dataModel: {label: 'initial'}},
      );
      const r1 = new NodeResolver(s1);
      const root1 = getValue(r1.rootNode);
      assert.ok(root1);
      const before = getValue(root1.props)['items'] as Array<Array<{value: string; path?: string}>>;
      assert.strictEqual(before[0][0].path, '/label');
      s1.dataModel.set('/label', 'updated');
      const after = getValue(root1.props)['items'] as Array<Array<{value: string; path?: string}>>;
      assert.strictEqual(after[0][0].value, 'updated');
      assert.strictEqual(after[0][0].path, '/label');
      r1.dispose();
      p1.dispose();

      // mediaUrl().or(object) and mediaUrl().and(regex) preserve branches and marks in toJson()
      const OrObjApi = {
        name: 'OrObj',
        schema: z.object({
          a: mediaUrl().or(z.object({href: embedUrl({base: z.string()})})),
          b: mediaUrl().and(z.union([z.string().regex(/^https:/), DataBindingSchema])),
        }),
      } satisfies ComponentApi;
      const orObjReloaded = Catalog.fromJson(
        new Catalog('https://example.com/or-obj/v1', '1.0', [OrObjApi]).toJson(),
        '1.0',
      );
      const orObjSchema = orObjReloaded.components.get('OrObj')!.schema;
      assert.strictEqual(
        orObjSchema.safeParse({a: {href: 'https://embed.example/x'}, b: 'https://cdn.example/a'})
          .success,
        true,
      );
      assert.strictEqual(
        orObjSchema.safeParse({a: GOOD, b: 'http://cdn.example/a'}).success,
        false,
      );
      const orObjFilter = scrapeUrlFilter(orObjSchema);
      assert.strictEqual(orObjFilter?.object?.shape['a']?.scalar, 'media');
      assert.strictEqual(orObjFilter?.object?.shape['a']?.object?.shape['href']?.scalar, 'embed');
      assert.strictEqual(orObjFilter?.object?.shape['b']?.scalar, 'media');

      // {call, args: z.record(nested mediaUrl)} is NOT misclassified as unmarked FunctionCall
      const callNested = scrapeUrlFilter(
        z.object({call: z.string(), args: z.record(z.object({url: mediaUrl({base: z.string()})}))}),
      );
      assert.strictEqual(
        callNested?.object?.shape['args']?.object?.catchall?.object?.shape['url']?.scalar,
        'media',
      );

      // Intermediate wrapper mark inside nested union is preserved
      const interWrap = scrapeUrlFilter(
        z.union([
          mediaUrl({base: z.union([z.string(), z.number()]).optional()}).nullable(),
          z.boolean(),
        ]),
      );
      assert.strictEqual(interWrap?.scalar, 'media');

      // Recursive ZodLazy union with DataBinding promotes listScalar -> scalar
      const recBound: z.ZodTypeAny = z.lazy(() =>
        z.union([z.array(mediaUrl({base: z.string()})), recBound, DataBindingSchema]),
      );
      const recBoundUnwrapped = unwrapLazyUrlFilter(scrapeUrlFilter(recBound));
      assert.strictEqual(recBoundUnwrapped?.scalar, 'media');
      assert.strictEqual(recBoundUnwrapped?.arrayElement?.scalar, 'media');

      // Local $defs nested mark, items allOf [array, {media}], typeless mark on array
      const m1Catalog = Catalog.fromJson(
        {
          catalogId: 'https://example.com/m1-shapes/v1',
          protocolVersion: '1.0',
          $defs: {
            DynamicString: {
              oneOf: [
                {type: 'string', 'x-a2ui-url-context': 'embed'},
                {$ref: 'common_types.json#/$defs/DataBinding'},
              ],
            },
          },
          components: {
            M1: {
              type: 'object',
              properties: {
                component: {const: 'M1'},
                nestedShadow: {$ref: '#/$defs/DynamicString'},
                nestedAllOfArr: {
                  type: 'array',
                  items: {
                    allOf: [
                      {type: 'array', items: {type: 'string'}},
                      {'x-a2ui-url-context': 'media'},
                    ],
                  },
                },
                typelessMarked: {'x-a2ui-url-context': 'media'},
              },
              required: ['component'],
            },
          },
        },
        '1.0',
      );
      const p2 = new MessageProcessor<ComponentApi>([m1Catalog], undefined, {
        urlSecurityPolicy: new AllowlistUrlSecurityPolicy({
          media: ['cdn.example.com'],
          embed: ['embed.example.com'],
        }),
      });
      const {surface: s2} = createSurface(
        p2,
        [
          {
            id: 'c1',
            component: 'M1',
            nestedShadow: BAD,
            nestedAllOfArr: [[GOOD, BAD]],
            typelessMarked: [GOOD, BAD],
          },
        ],
        {catalogId: m1Catalog.id},
      );
      const snap2 = bind(s2, 'c1').snapshot;
      assert.strictEqual(snap2['nestedShadow'], undefined);
      assert.deepStrictEqual(snap2['nestedAllOfArr'], [[GOOD]]);
      assert.deepStrictEqual(snap2['typelessMarked'], [GOOD]);
      p2.dispose();

      // Reject $dynamicRef with marked $defs and mark on object-only allOf
      assert.throws(
        () =>
          Catalog.fromJson(
            {
              catalogId: 'https://example.com/bad-dynref/v1',
              protocolVersion: '1.0',
              $defs: {M: {type: 'string', 'x-a2ui-url-context': 'media'}},
              components: {
                X: {type: 'object', properties: {u: {$dynamicRef: '#M'}}},
              },
            },
            '1.0',
          ),
        A2uiCatalogError,
      );
      assert.throws(
        () =>
          Catalog.fromJson(
            {
              catalogId: 'https://example.com/bad-obj-allof/v1',
              protocolVersion: '1.0',
              components: {
                X: {
                  type: 'object',
                  properties: {
                    u: {
                      'x-a2ui-url-context': 'media',
                      allOf: [{type: 'object', properties: {a: {type: 'string'}}}],
                    },
                  },
                },
              },
            },
            '1.0',
          ),
        A2uiCatalogError,
      );

      // Bound list item reactive block, surface-less RPC fallback policy, SurfaceModel opt-in validation, navigation vs embed strictness
      // 1. Bound list item changing from allowed -> blocked
      const ListItemApi = {
        name: 'ItemList',
        schema: z.object({urls: z.array(mediaUrl())}),
      } satisfies ComponentApi;
      const liCatalog = new Catalog('https://example.com/li/v1', '1.0', [ListItemApi]);
      const p3 = new MessageProcessor([liCatalog], undefined, {
        urlSecurityPolicy: new AllowlistUrlSecurityPolicy({media: ['cdn.example.com']}),
      });
      const {surface: s3} = createSurface(
        p3,
        [{id: 'c1', component: 'ItemList', urls: [{'@path': '/u0'}]}],
        {catalogId: liCatalog.id, dataModel: {u0: GOOD}},
      );
      const b3 = bind(s3, 'c1');
      const unsub3 = b3.subscribe(() => {});
      assert.deepStrictEqual(b3.snapshot['urls'], [GOOD]);
      s3.dataModel.set('/u0', BAD);
      assert.deepStrictEqual(b3.snapshot['urls'], []);
      unsub3.unsubscribe();
      b3.dispose();
      p3.dispose();

      // 2. Surface-less RPC fallback receives surfaceOptions.urlSecurityPolicy
      const checkUrlFn = createFunctionImplementation(
        {
          name: 'checkMediaUrl',
          returnType: 'string',
          schema: z.object({url: z.string()}),
          allowedCallers: 'rendererOrAgent',
        },
        (args, ctx) => ctx.sanitizeUrl(args.url, 'media') ?? 'BLOCKED',
      );
      const rpcCatalog = new Catalog('https://example.com/rpc-url/v1', '1.0', [], [checkUrlFn]);
      const outbound: unknown[] = [];
      const rpcProc = new MessageProcessor([rpcCatalog], undefined, {
        urlSecurityPolicy: new AllowlistUrlSecurityPolicy({media: ['cdn.example.com']}),
        outboundListener: msg => {
          outbound.push(msg);
        },
      });
      rpcProc.processMessages([
        {
          version: '1.0',
          callRendererFunction: {
            functionCallId: 'fc-surfaceless',
            callFunction: {
              '@call': 'checkMediaUrl',
              catalogId: rpcCatalog.id,
              args: {url: BAD},
            },
          },
        },
      ]);
      await new Promise(resolve => setTimeout(resolve, 10));
      assert.strictEqual(outbound.length, 1);
      const rpcResp = outbound[0] as {
        rendererFunctionResponse?: {functionCallId?: string; value?: unknown};
      };
      assert.strictEqual(rpcResp.rendererFunctionResponse?.functionCallId, 'fc-surfaceless');
      assert.strictEqual(rpcResp.rendererFunctionResponse?.value, 'BLOCKED');
      rpcProc.dispose();

      // 3. SurfaceModel constructor validates invalid policy opt-ins
      assert.throws(
        () =>
          new SurfaceModel(
            's-bad',
            basicCatalog,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            {
              urlSecurityPolicy: {
                sanitizeUrl: u => u,
                allowRelative: ['embed'] as unknown as Array<'media' | 'navigation'>,
              },
            },
          ),
        TypeError,
      );

      // 4. navigation vs embed strictness (mailto: allowed in navigation, blocked when merged with embed)
      const navOrEmbed = z.object({
        href: z.union([
          z.string().pipe(embedUrl({base: z.string()})),
          z.string().pipe(mediaUrl({base: z.string()})),
        ]),
      });
      assert.strictEqual(
        resolveCustom(
          navOrEmbed,
          {href: 'mailto:user@example.com'},
          new PermissiveUrlSecurityPolicy(),
        ).snapshot.href,
        undefined,
      );
    });

    it('covers R16 findings: .or().optional() & chained .or() toJson, wrapped ZodLazy unions, local $defs object marks, marked DynamicStringList union, lazy record in call, nested allOf object rejection, and component $dynamicAnchor', () => {
      // mediaUrl().or(z.null()).optional() and chained .or() preserve marks & branches
      const ChainApi = {
        name: 'Chain',
        schema: z.object({
          opt: mediaUrl().or(z.null()).optional(),
          chained: mediaUrl().or(z.null()).or(z.number()),
        }),
      } satisfies ComponentApi;
      const chainReloaded = Catalog.fromJson(
        new Catalog('https://example.com/chain/v1', '1.0', [ChainApi]).toJson(),
        '1.0',
      );
      const chainSchema = chainReloaded.components.get('Chain')!.schema;
      assert.strictEqual(chainSchema.safeParse({chained: 42}).success, true);
      const chainFilter = scrapeUrlFilter(chainSchema);
      assert.strictEqual(chainFilter?.object?.shape['opt']?.scalar, 'media');
      assert.strictEqual(chainFilter?.object?.shape['chained']?.scalar, 'media');

      // Wrapped ZodLazy union inside union preserves mark
      const wrappedLazy = scrapeUrlFilter(
        z.union([z.lazy(() => mediaUrl()).optional(), z.number()]),
      );
      assert.strictEqual(wrappedLazy?.scalar, 'media');

      // Local $defs.Action with marked property enforces the property mark
      const localObjCatalog = Catalog.fromJson(
        {
          catalogId: 'https://example.com/local-action/v1',
          protocolVersion: '1.0',
          $defs: {
            Action: {
              type: 'object',
              properties: {href: {type: 'string', 'x-a2ui-url-context': 'navigation'}},
            },
          },
          components: {
            Btn: {
              type: 'object',
              properties: {component: {const: 'Btn'}, action: {$ref: '#/$defs/Action'}},
              required: ['component'],
            },
          },
        },
        '1.0',
      );
      const localObjFilter = scrapeUrlFilter(localObjCatalog.components.get('Btn')!.schema);
      assert.strictEqual(
        localObjFilter?.object?.shape['action']?.object?.shape['href']?.scalar,
        'navigation',
      );

      // z.union([z.string(), embedUrl({base: DynamicStringListSchema})]) enforces embed on bound strings too
      const strOrEmbedList = scrapeUrlFilter(
        z.union([z.string(), embedUrl({base: DynamicStringListSchema})]),
      );
      assert.strictEqual(strOrEmbedList?.scalar, 'embed');
      assert.strictEqual(strOrEmbedList?.arrayElement?.scalar, 'embed');

      // {call, args: z.record(z.lazy(() => mediaUrl()))} keeps its object filter
      const lazyRecordCall = scrapeUrlFilter(
        z.object({call: z.string(), args: z.record(z.lazy(() => mediaUrl()))}),
      );
      assert.strictEqual(lazyRecordCall?.object?.shape['args']?.object?.catchall?.scalar, 'media');

      // Nested object-only allOf with URL mark is rejected
      assert.throws(
        () =>
          Catalog.fromJson(
            {
              catalogId: 'https://example.com/nested-obj-allof/v1',
              protocolVersion: '1.0',
              components: {
                X: {
                  type: 'object',
                  properties: {
                    u: {
                      'x-a2ui-url-context': 'media',
                      allOf: [{allOf: [{type: 'object', properties: {a: {type: 'string'}}}]}],
                    },
                  },
                },
              },
            },
            '1.0',
          ),
        A2uiCatalogError,
      );

      // $dynamicRef targeting component-level $dynamicAnchor with mark is rejected
      assert.throws(
        () =>
          Catalog.fromJson(
            {
              catalogId: 'https://example.com/comp-dynanchor/v1',
              protocolVersion: '1.0',
              components: {
                A: {
                  $dynamicAnchor: 'a',
                  type: 'object',
                  properties: {u: {type: 'string', 'x-a2ui-url-context': 'media'}},
                },
                B: {type: 'object', properties: {x: {$dynamicRef: '#a'}}},
              },
            },
            '1.0',
          ),
        A2uiCatalogError,
      );
    });

    it('covers R17 findings: STRUCTURAL array URL filtering in NodeResolver, .or()/.and().optional().describe() toJson, stricter nested-union binding promotion, and local $defs $ref indirection', () => {
      // NodeResolver.pruneOmittedValue preserves GenericBinder URL filtering on STRUCTURAL arrays
      const structTabCatalog = Catalog.fromJson(
        {
          catalogId: 'https://example.com/struct-tabs/v1',
          protocolVersion: '1.0',
          components: {
            Tabs: {
              type: 'object',
              properties: {
                component: {const: 'Tabs'},
                tabs: {
                  anyOf: [
                    {$ref: 'common_types.json#/$defs/ChildList'},
                    {
                      type: 'array',
                      items: {
                        type: 'object',
                        properties: {
                          child: {$ref: 'common_types.json#/$defs/ComponentId'},
                          iconUrl: {type: 'string', 'x-a2ui-url-context': 'media'},
                        },
                      },
                    },
                  ],
                },
              },
              required: ['component'],
            },
            Leaf: {
              type: 'object',
              properties: {component: {const: 'Leaf'}},
              required: ['component'],
            },
          },
        },
        '1.0',
      );
      const p1 = new MessageProcessor<ComponentApi>([structTabCatalog], undefined, {
        urlSecurityPolicy: new AllowlistUrlSecurityPolicy({media: ['cdn.example.com']}),
      });
      const {surface: s1} = createSurface(
        p1,
        [
          {id: 'root', component: 'Tabs', tabs: [{child: 'c1', iconUrl: 'javascript:alert(1)'}]},
          {id: 'c1', component: 'Leaf'},
        ],
        {catalogId: structTabCatalog.id},
      );
      const r1 = new NodeResolver(s1);
      const root1 = getValue(r1.rootNode);
      assert.ok(root1);
      const tabs = getValue(root1.props)['tabs'] as Array<{iconUrl?: unknown}>;
      assert.strictEqual(tabs[0].iconUrl, undefined);
      r1.dispose();
      p1.dispose();

      // .or()/.and() wrapped in .optional().describe(...) preserves branches & x-a2ui-url-context
      const DescCombApi = {
        name: 'DescComb',
        schema: z.object({
          a: mediaUrl().or(z.number()).optional().describe('custom desc'),
          b: mediaUrl().or(z.null()).optional().describe('nullable desc'),
          c: mediaUrl().and(z.string().min(1)).optional().describe('and desc'),
        }),
      } satisfies ComponentApi;
      const descReloaded = Catalog.fromJson(
        new Catalog('https://example.com/desc-comb/v1', '1.0', [DescCombApi]).toJson(),
        '1.0',
      );
      const descSchema = descReloaded.components.get('DescComb')!.schema;
      assert.strictEqual(descSchema.safeParse({a: 42}).success, true);
      const descFilter = scrapeUrlFilter(descSchema);
      assert.strictEqual(descFilter?.object?.shape['a']?.scalar, 'media');
      assert.strictEqual(descFilter?.object?.shape['b']?.scalar, 'media');
      assert.strictEqual(descFilter?.object?.shape['c']?.scalar, 'media');

      // Stricter nested-union context upgrades weaker sibling scalar context (embed > media)
      const stricterNested = Catalog.fromJson(
        {
          catalogId: 'https://example.com/stricter-nested/v1',
          protocolVersion: '1.0',
          components: {
            Box: {
              type: 'object',
              properties: {
                component: {const: 'Box'},
                target: {
                  anyOf: [
                    {$ref: 'common_types.json#/$defs/DynamicString', 'x-a2ui-url-context': 'media'},
                    {
                      'x-a2ui-url-context': 'embed',
                      anyOf: [
                        {type: 'array', items: {type: 'string'}},
                        {$ref: 'common_types.json#/$defs/DataBinding'},
                      ],
                    },
                  ],
                },
              },
              required: ['component'],
            },
          },
        },
        '1.0',
      );
      const stricterFilter = scrapeUrlFilter(stricterNested.components.get('Box')!.schema);
      assert.strictEqual(stricterFilter?.object?.shape['target']?.scalar, 'embed');

      // Local $defs.Action -> $ref #/$defs/MyAction preserves MyAction's marked properties
      const indirectAction = Catalog.fromJson(
        {
          catalogId: 'https://example.com/indirect-action/v1',
          protocolVersion: '1.0',
          $defs: {
            MyAction: {
              type: 'object',
              properties: {url: {type: 'string', 'x-a2ui-url-context': 'navigation'}},
            },
            Action: {$ref: '#/$defs/MyAction'},
          },
          components: {
            Btn: {
              type: 'object',
              properties: {component: {const: 'Btn'}, action: {$ref: '#/$defs/Action'}},
              required: ['component'],
            },
          },
        },
        '1.0',
      );
      const indirectFilter = scrapeUrlFilter(indirectAction.components.get('Btn')!.schema);
      assert.strictEqual(
        indirectFilter?.object?.shape['action']?.object?.shape['url']?.scalar,
        'navigation',
      );

      // Local $defs colliding with a CommonSchemas name whose items carry URL marks
      const localItemsCollision = Catalog.fromJson(
        {
          catalogId: 'https://example.com/local-items-collision/v1',
          protocolVersion: '1.0',
          $defs: {
            DynamicValue: {
              type: 'array',
              items: {
                type: 'object',
                properties: {href: {type: 'string', 'x-a2ui-url-context': 'navigation'}},
              },
            },
            DynamicString: {
              oneOf: [
                {type: 'string'},
                {type: 'array', items: {type: 'string', 'x-a2ui-url-context': 'media'}},
              ],
            },
          },
          components: {
            Card: {
              type: 'object',
              properties: {
                component: {const: 'Card'},
                links: {$ref: '#/$defs/DynamicValue'},
                val: {$ref: '#/$defs/DynamicString'},
              },
              required: ['component'],
            },
          },
        },
        '1.0',
      );
      const localItemsFilter = scrapeUrlFilter(localItemsCollision.components.get('Card')!.schema);
      assert.strictEqual(
        localItemsFilter?.object?.shape['links']?.arrayElement?.object?.shape['href']?.scalar,
        'navigation',
      );
      assert.strictEqual(localItemsFilter?.object?.shape['val']?.scalar, undefined);
      assert.strictEqual(localItemsFilter?.object?.shape['val']?.arrayElement?.scalar, 'media');

      // NodeResolver.pruneOmittedValue preserves object keys in filterUrls-compacted arrays
      const compactFallbackCat = new Catalog('https://example.com/compact-fallback/v1', '1.0', [
        {
          name: 'Card',
          schema: z.object({
            items: z.union([
              z.number(),
              z.array(
                z.union([
                  mediaUrl({base: z.string()}),
                  z.object({a: z.string().optional(), b: z.string().optional()}),
                ]),
              ),
            ]),
          }),
        },
      ]);
      const mpCompact = new MessageProcessor([compactFallbackCat], undefined, {
        urlSecurityPolicy: new AllowlistUrlSecurityPolicy({media: ['good.example']}),
      });
      mpCompact.processMessages([
        {version: '1.0', createSurface: {surfaceId: 's', catalogId: compactFallbackCat.id}},
        {
          version: '1.0',
          updateComponents: {
            surfaceId: 's',
            components: [
              {
                id: 'root',
                component: 'Card',
                items: ['https://evil.example/x.png', {a: '1'}, {b: '2'}],
              },
            ],
          },
        },
      ]);
      const compactResolver = new NodeResolver(
        mpCompact.model.getSurface('s')!,
        compactFallbackCat,
      );
      assert.deepStrictEqual(getValue(getValue(compactResolver.rootNode)!.props), {
        items: [{a: '1'}, {b: '2'}],
      });
      compactResolver.dispose();
      mpCompact.dispose();

      // allOf refining an unmarked DynamicString/array property with x-a2ui-url-context preserves binding and validation
      const allOfRefineCat = Catalog.fromJson(
        {
          catalogId: 'https://example.com/allof-refine/v1',
          protocolVersion: '1.0',
          components: {
            Card: {
              allOf: [
                {
                  type: 'object',
                  properties: {
                    component: {const: 'Card'},
                    imageUrl: {$ref: 'common_types.json#/$defs/DynamicString'},
                    urls: {
                      type: 'array',
                      items: {$ref: 'common_types.json#/$defs/DynamicString'},
                    },
                    strictUrl: {type: 'string', minLength: 5},
                  },
                  required: ['component'],
                },
                {
                  type: 'object',
                  properties: {
                    imageUrl: {'x-a2ui-url-context': 'media'},
                    urls: {type: 'array', 'x-a2ui-url-context': 'media'},
                    strictUrl: {'x-a2ui-url-context': 'media'},
                  },
                },
              ],
            },
          },
        },
        '1.0',
      );
      const cardSchema = allOfRefineCat.components.get('Card')!.schema;
      assert.strictEqual(cardSchema.safeParse({component: 'Card', strictUrl: 'a'}).success, false);
      const mpRefine = new MessageProcessor([allOfRefineCat], undefined, {
        urlSecurityPolicy: new AllowlistUrlSecurityPolicy({media: ['cdn.example.com']}),
      });
      mpRefine.processMessages([
        {version: '1.0', createSurface: {surfaceId: 's', catalogId: allOfRefineCat.id}},
        {
          version: '1.0',
          updateComponents: {
            surfaceId: 's',
            components: [
              {
                id: 'root',
                component: 'Card',
                imageUrl: {'@path': '/bad'},
                urls: [{'@path': '/bad'}, {'@path': '/good'}],
              },
            ],
          },
        },
        {
          version: '1.0',
          updateDataModel: {
            surfaceId: 's',
            value: {bad: 'https://evil.example/a.png', good: 'https://cdn.example.com/ok.png'},
          },
        },
      ]);
      const refineSnap = bind(mpRefine.model.getSurface('s')!, 'root').snapshot;
      assert.strictEqual(refineSnap.imageUrl, undefined);
      assert.deepStrictEqual(refineSnap.urls, ['https://cdn.example.com/ok.png']);
      mpRefine.dispose();

      // allOf object merge preserves per-branch additionalProperties URL marks on sibling keys
      const allOfCatchallCat = Catalog.fromJson(
        {
          catalogId: 'https://example.com/allof-catchall/v1',
          protocolVersion: '1.0',
          components: {
            Box: {
              allOf: [
                {
                  type: 'object',
                  properties: {
                    component: {const: 'Box'},
                    meta: {type: 'object', properties: {a: {type: 'string'}}},
                  },
                  required: ['component'],
                },
                {
                  type: 'object',
                  properties: {
                    meta: {
                      type: 'object',
                      properties: {b: {type: 'string'}},
                      additionalProperties: {type: 'string', 'x-a2ui-url-context': 'embed'},
                    },
                  },
                },
              ],
            },
          },
        },
        '1.0',
      );
      const mpCatchall = new MessageProcessor([allOfCatchallCat], undefined, {
        urlSecurityPolicy: new AllowlistUrlSecurityPolicy({embed: ['allowed.example']}),
      });
      mpCatchall.processMessages([
        {version: '1.0', createSurface: {surfaceId: 's', catalogId: allOfCatchallCat.id}},
        {
          version: '1.0',
          updateComponents: {
            surfaceId: 's',
            components: [
              {
                id: 'root',
                component: 'Box',
                meta: {
                  a: 'https://evil.example/a',
                  b: 'https://evil.example/b',
                  c: 'https://evil.example/c',
                },
              },
            ],
          },
        },
      ]);
      const catchallSnap = bind(mpCatchall.model.getSurface('s')!, 'root').snapshot;
      assert.deepStrictEqual(catchallSnap.meta, {
        a: undefined,
        b: 'https://evil.example/b',
        c: undefined,
      });
      mpCatchall.dispose();
    });

    it('rejects unsupported URL marks on code-defined catalogs and round-trips supported ones', () => {
      assert.throws(
        () => mediaUrl({base: z.object({src: z.string()})}),
        A2uiCatalogError,
        'object base rejected',
      );
      assert.throws(
        () => mediaUrl({base: z.record(z.string(), z.string())}),
        A2uiCatalogError,
        'record base rejected',
      );
      assert.throws(
        () => mediaUrl({base: z.array(z.object({src: z.string()}))}),
        A2uiCatalogError,
        'array of object base rejected',
      );
      assert.throws(
        () => mediaUrl({base: z.array(z.array(z.string()))}),
        A2uiCatalogError,
        'nested array base rejected',
      );
      assert.throws(
        () =>
          new Catalog('https://example.com/tuple/v1', '1.0', [
            {name: 'TupleComp', schema: z.object({pair: z.tuple([mediaUrl()])})},
          ]),
        A2uiCatalogError,
        'tuple item mark rejected',
      );
      assert.throws(
        () =>
          new Catalog(
            'https://example.com/fn-mark/v1',
            '1.0',
            [],
            [
              createFunctionImplementation(
                {
                  name: 'go',
                  returnType: 'void',
                  schema: z.object({url: navigationUrl()}),
                },
                () => {},
              ),
            ],
          ),
        A2uiCatalogError,
        'marked function arg rejected',
      );
      assert.throws(
        () =>
          new Catalog('https://example.com/typo/v1', '1.0', [
            {
              name: 'TypoComp',
              schema: z.object({
                url: spec(z.string(), {keywords: {'x-a2ui-url-context': 'Media'}}),
              }),
            },
          ]),
        A2uiCatalogError,
        'unknown mark value rejected',
      );

      assert.throws(
        () =>
          new Catalog('https://example.com/record-key/v1', '1.0', [
            {
              name: 'RecKey',
              schema: z.object({m: z.record(mediaUrl({base: z.string()}), z.string())}),
            },
          ]),
        A2uiCatalogError,
        'record keyType mark rejected',
      );
      assert.throws(
        () =>
          new Catalog('https://example.com/theme-catchall/v09', '0.9', [], [], {
            themeSchema: z.object({}).catchall(mediaUrl()),
          }),
        A2uiCatalogError,
        'themeSchema root catchall rejected',
      );
      assert.throws(
        () =>
          new Catalog('https://example.com/def-reserved/v1', '1.0', [], [], {
            defModels: [specDef('anyComponent', z.object({u: mediaUrl()}))],
          }),
        A2uiCatalogError,
        'reserved defModel anyComponent mark rejected',
      );
      assert.throws(
        () =>
          new Catalog('https://example.com/intersection-obj/v1', '1.0', [
            {
              name: 'ObjWild',
              schema: z.object({
                p: z.intersection(z.object({a: z.string()}), mediaUrl({base: z.unknown()})),
              }),
            },
          ]),
        A2uiCatalogError,
        'object intersected with marked wildcard rejected',
      );
      assert.throws(
        () =>
          new Catalog('https://example.com/root-array/v1', '1.0', [
            {name: 'ArrComp', schema: z.array(mediaUrl())},
          ]),
        A2uiCatalogError,
        'component root array with mark rejected',
      );
      assert.throws(
        () =>
          new Catalog('https://example.com/def-theme-rec/v09', '0.9', [], [], {
            defModels: [specDef('theme', z.record(z.string(), mediaUrl()))],
          }),
        A2uiCatalogError,
        'v0.9 defModel theme root record rejected',
      );
      assert.throws(
        () =>
          new Catalog('https://example.com/pipe-num/v1', '1.0', [
            {
              name: 'PipeNum',
              schema: z.object({x: mediaUrl({base: z.unknown()}).pipe(z.number())}),
            },
          ]),
        A2uiCatalogError,
        'pipeline narrowing marked wildcard to number rejected',
      );
      assert.throws(
        () =>
          new Catalog('https://example.com/nested-pipe/v1', '1.0', [
            {
              name: 'NestedPipe',
              schema: z.object({
                x: z.number().pipe(z.unknown().pipe(mediaUrl({base: z.unknown()}))),
              }),
            },
          ]),
        A2uiCatalogError,
        'nested pipeline with non-string input rejected',
      );
      assert.throws(
        () =>
          new Catalog(
            'https://example.com/agent-fn-json/v1',
            '1.0',
            [],
            [
              new AgentFunction({
                name: 'fetchUrl',
                returnType: 'string',
                schema: {
                  type: 'object',
                  properties: {url: {type: 'string', 'x-a2ui-url-context': 123}},
                },
                handler: async () => '',
              }),
            ],
          ),
        A2uiCatalogError,
        'AgentFunction raw JSON Schema invalid URL mark rejected',
      );
      const markedDefCat = Catalog.fromJson({
        catalogId: 'https://example.com/marked-def-af/v1',
        protocolVersion: '1.0',
        $defs: {MarkedUrl: {type: 'string', 'x-a2ui-url-context': 'media'}},
        components: {Img: {type: 'object', properties: {url: {$ref: '#/$defs/MarkedUrl'}}}},
      });
      assert.throws(
        () =>
          markedDefCat.copyWith({
            agentFunctions: [
              new AgentFunction({
                name: 'fetchUrl',
                returnType: 'string',
                schema: {type: 'object', properties: {target: {$ref: '#/$defs/MarkedUrl'}}},
                handler: async () => 'ok',
              }),
            ],
          }),
        A2uiCatalogError,
        'AgentFunction referencing marked catalog $defs rejected',
      );
      assert.throws(
        () =>
          new Catalog('https://example.com/raw-defs/v1', '1.0', [], [], {
            defs: {BadDef: {type: 'string', 'x-a2ui-url-context': 'Media'}},
          }),
        A2uiCatalogError,
        'raw options.defs invalid URL mark rejected',
      );
      assert.throws(
        () =>
          new Catalog('https://example.com/raw-ext/v1', '1.0', [], [], {
            extensionFields: {custom: {'x-a2ui-url-context': 'media'}},
          }),
        A2uiCatalogError,
        'raw options.extensionFields stray URL mark rejected',
      );
      assert.throws(
        () =>
          new Catalog('https://example.com/raw-ext-theme/v09', '0.9', [], [], {
            extensionFields: {theme: {iconUrl: {type: 'string', 'x-a2ui-url-context': 'BOGUS'}}},
          }),
        A2uiCatalogError,
        'raw options.extensionFields.theme without themeSchema rejected',
      );
      // Non-string ZodLiteral in a marked-array + DataBinding union still promotes scalar URL check
      const litUnionFilter = scrapeUrlFilter(
        z.union([z.literal(42), z.array(mediaUrl({base: z.string()})), DataBindingSchema]),
      );
      assert.strictEqual(litUnionFilter?.scalar, 'media');

      // Outer array URL context does not leak into nested arrays marked 'none' or a weaker context
      const nestedNoneFilter = scrapeUrlFilter(
        mediaUrl({base: z.array(z.union([z.string(), nonUrl({base: z.array(z.string())})]))}),
      );
      assert.strictEqual(nestedNoneFilter?.arrayElement?.scalar, 'media');
      assert.strictEqual(nestedNoneFilter?.arrayElement?.arrayElement?.scalar, 'none');

      const nestedMediaFilter = scrapeUrlFilter(
        embedUrl({base: z.array(z.union([z.string(), mediaUrl({base: z.array(z.string())})]))}),
      );
      assert.strictEqual(nestedMediaFilter?.arrayElement?.scalar, 'embed');
      assert.strictEqual(nestedMediaFilter?.arrayElement?.arrayElement?.scalar, 'media');

      const nestedUnknownNoneFilter = scrapeUrlFilter(
        mediaUrl({base: z.array(nonUrl({base: z.unknown()}))}),
      );
      assert.strictEqual(nestedUnknownNoneFilter?.arrayElement?.scalar, 'media');
      assert.strictEqual(nestedUnknownNoneFilter?.arrayElement?.arrayElement, undefined);

      // Valid code-defined catalog round-trips through toJson() -> fromJson().
      const validCat = new Catalog('https://example.com/code-valid/v1', '1.0', [
        {
          name: 'Card',
          schema: z.object({
            photo: mediaUrl('Photo'),
            href: navigationUrl('Link'),
            frame: embedUrl('Embed'),
            label: nonUrl('Label'),
            gallery: mediaUrl({base: DynamicStringListSchema}),
          }),
        },
      ]);
      const roundTripped = Catalog.fromJson(validCat.toJson(), '1.0');
      assert.ok(roundTripped.components.has('Card'));
    });

    it('rejects object-shaped marked JSON schemas, anchor refs to marked defs, and stray root/v1 theme marks', () => {
      const load = (doc: Record<string, unknown>, version = '1.0') =>
        Catalog.fromJson(
          {
            catalogId: 'https://example.com/bad-json/v1',
            protocolVersion: version,
            ...doc,
          },
          version,
        );

      // allOf with object sibling and direct mark
      assert.throws(
        () =>
          load({
            components: {
              C: {
                type: 'object',
                properties: {
                  p: {
                    allOf: [
                      {type: 'object', properties: {a: {type: 'string'}}},
                      {'x-a2ui-url-context': 'media'},
                    ],
                  },
                },
              },
            },
          }),
        A2uiCatalogError,
      );
      // allOf with $ref to object def and direct mark
      assert.throws(
        () =>
          load({
            $defs: {Obj: {type: 'object', properties: {a: {type: 'string'}}}},
            components: {
              C: {
                type: 'object',
                properties: {
                  p: {allOf: [{$ref: '#/$defs/Obj'}, {'x-a2ui-url-context': 'media'}]},
                },
              },
            },
          }),
        A2uiCatalogError,
      );
      // Marked oneOf/anyOf with all non-string branches
      assert.throws(
        () =>
          load({
            components: {
              C: {
                type: 'object',
                properties: {
                  p: {
                    'x-a2ui-url-context': 'media',
                    oneOf: [{type: 'object', properties: {a: {type: 'string'}}}],
                  },
                },
              },
            },
          }),
        A2uiCatalogError,
      );
      assert.throws(
        () =>
          load({
            components: {
              C: {
                type: 'object',
                properties: {
                  p: {'x-a2ui-url-context': 'media', anyOf: [{type: 'number'}, {type: 'boolean'}]},
                },
              },
            },
          }),
        A2uiCatalogError,
      );
      // Typeless marked object schema with properties
      assert.throws(
        () =>
          load({
            components: {
              C: {
                type: 'object',
                properties: {
                  p: {'x-a2ui-url-context': 'media', properties: {a: {type: 'string'}}},
                },
              },
            },
          }),
        A2uiCatalogError,
      );
      // $anchor ref when catalog has marked defs
      assert.throws(
        () =>
          load({
            $defs: {
              Anchored: {$anchor: 'urlAnchor', type: 'string', 'x-a2ui-url-context': 'media'},
            },
            components: {
              C: {type: 'object', properties: {p: {$ref: '#urlAnchor'}}},
            },
          }),
        A2uiCatalogError,
      );
      // Tuple-form array rejection
      assert.throws(
        () =>
          load({
            components: {
              C: {
                type: 'object',
                properties: {
                  p: {
                    type: 'array',
                    'x-a2ui-url-context': 'media',
                    items: [{type: 'string'}],
                  },
                },
              },
            },
          }),
        A2uiCatalogError,
      );
      // Theme placement validation (v0.9)
      assert.throws(
        () =>
          load(
            {
              $defs: {
                theme: {
                  type: 'object',
                  properties: {iconUrl: {type: 'string', 'x-a2ui-url-context': 'bogus'}},
                },
              },
              components: {},
            },
            '0.9',
          ),
        A2uiCatalogError,
      );
      // Stray mark at document root or under v1.0 theme
      assert.throws(() => load({'x-a2ui-url-context': 'Media', components: {}}), A2uiCatalogError);
      assert.throws(
        () =>
          load({
            $defs: {
              theme: {
                type: 'object',
                properties: {iconUrl: {type: 'string', 'x-a2ui-url-context': 'media'}},
              },
            },
            components: {},
          }),
        A2uiCatalogError,
      );
      // Legacy definitions.theme in v1.0+
      assert.throws(
        () =>
          load({
            definitions: {
              theme: {
                type: 'object',
                properties: {iconUrl: {type: 'string', 'x-a2ui-url-context': 'media'}},
              },
            },
            components: {},
          }),
        A2uiCatalogError,
      );
      // Shadowed pre-v1.0 top-level theme key (styles ignored when theme is present)
      assert.throws(
        () =>
          load(
            {
              theme: {type: 'object', properties: {}},
              styles: {iconUrl: {type: 'string', 'x-a2ui-url-context': 'media'}},
              components: {},
            },
            '0.9',
          ),
        A2uiCatalogError,
      );
      // Shadowed pre-v1.0 $defs.theme and unused Draft-07 definitions.theme
      assert.throws(
        () =>
          load(
            {
              theme: {type: 'object', properties: {primaryColor: {type: 'string'}}},
              $defs: {
                theme: {
                  type: 'object',
                  properties: {iconUrl: {type: 'string', 'x-a2ui-url-context': 'media'}},
                },
              },
              components: {},
            },
            '0.9',
          ),
        A2uiCatalogError,
      );
      assert.throws(
        () =>
          load(
            {
              definitions: {
                theme: {
                  type: 'object',
                  properties: {iconUrl: {type: 'string', 'x-a2ui-url-context': 'media'}},
                },
              },
              components: {},
            },
            '0.9',
          ),
        A2uiCatalogError,
      );
      // theme: null falls through to themeSchema without false-rejecting it
      const nullThemeFallback = load(
        {
          theme: null,
          themeSchema: {
            type: 'object',
            properties: {iconUrl: {type: 'string', 'x-a2ui-url-context': 'media'}},
          },
          components: {},
        },
        '0.9',
      );
      assert.strictEqual(
        scrapeUrlFilter(nullThemeFallback.themeSchema)?.object?.shape['iconUrl']?.scalar,
        'media',
      );
      // catalog.json#/$defs/... is enforced and catalog.json#anchor is rejected
      const selfCatalogRef = load({
        $defs: {MyUrl: {type: 'string', 'x-a2ui-url-context': 'media'}},
        components: {
          C: {
            type: 'object',
            properties: {component: {const: 'C'}, img: {$ref: 'catalog.json#/$defs/MyUrl'}},
          },
        },
      });
      assert.strictEqual(
        scrapeUrlFilter(selfCatalogRef.components.get('C')!.schema)?.object?.shape['img']?.scalar,
        'media',
      );
      assert.throws(
        () =>
          load({
            $defs: {
              MyUrl: {$anchor: 'myAnchor', type: 'string', 'x-a2ui-url-context': 'media'},
            },
            components: {
              C: {type: 'object', properties: {img: {$ref: 'catalog.json#myAnchor'}}},
            },
          }),
        A2uiCatalogError,
      );
      // Marked object with properties + oneOf
      assert.throws(
        () =>
          load({
            components: {
              C: {
                type: 'object',
                properties: {
                  p: {
                    'x-a2ui-url-context': 'media',
                    properties: {a: {type: 'string'}, b: {type: 'string'}},
                    oneOf: [{required: ['a']}, {required: ['b']}],
                  },
                },
              },
            },
          }),
        A2uiCatalogError,
      );
      // Marked array with non-string items lacking a top-level type
      for (const badItems of [
        {oneOf: [{type: 'number'}, {type: 'boolean'}]},
        {allOf: [{type: 'object', properties: {a: {type: 'string'}}}]},
        {properties: {a: {type: 'string'}}},
      ]) {
        assert.throws(
          () =>
            load({
              components: {
                C: {
                  type: 'object',
                  properties: {p: {type: 'array', 'x-a2ui-url-context': 'media', items: badItems}},
                },
              },
            }),
          A2uiCatalogError,
        );
      }
      // Marked array with marked array items is rejected (mark nested items instead)
      assert.throws(
        () =>
          load({
            components: {
              C: {
                type: 'object',
                properties: {
                  grid: {
                    type: 'array',
                    'x-a2ui-url-context': 'embed',
                    items: {
                      type: 'array',
                      'x-a2ui-url-context': 'media',
                      items: {type: 'string'},
                    },
                  },
                },
              },
            },
          }),
        A2uiCatalogError,
      );
      // v0.9 theme with $ref enforces target's URL marks; unsupported root keywords/marks are rejected
      const refThemeCat = load(
        {
          $defs: {
            MyTheme: {
              type: 'object',
              properties: {iconUrl: {type: 'string', 'x-a2ui-url-context': 'media'}},
            },
            theme: {$ref: '#/$defs/MyTheme'},
          },
          components: {},
        },
        '0.9',
      );
      assert.strictEqual(
        scrapeUrlFilter(refThemeCat.themeSchema)?.object?.shape['iconUrl']?.scalar,
        'media',
      );
      for (const badTheme of [
        {additionalProperties: {type: 'string', 'x-a2ui-url-context': 'media'}},
        {
          oneOf: [
            {
              type: 'object',
              properties: {iconUrl: {type: 'string', 'x-a2ui-url-context': 'media'}},
            },
          ],
        },
        {type: 'string', 'x-a2ui-url-context': 'media'},
      ]) {
        assert.throws(() => load({theme: badTheme, components: {}}, '0.9'), A2uiCatalogError);
      }
      // const/enum with sibling marked properties is rejected
      for (const badProp of [
        {
          const: {url: 'https://evil.example/c'},
          properties: {url: {type: 'string', 'x-a2ui-url-context': 'media'}},
        },
        {
          enum: [{url: 'https://evil.example/e'}],
          properties: {url: {type: 'string', 'x-a2ui-url-context': 'media'}},
        },
      ]) {
        assert.throws(
          () =>
            load({
              components: {
                C: {type: 'object', properties: {x: badProp}},
              },
            }),
          A2uiCatalogError,
        );
      }
      // Nested allOf bare mark + object sibling
      assert.throws(
        () =>
          load({
            components: {
              C: {
                type: 'object',
                properties: {
                  p: {
                    allOf: [
                      {allOf: [{'x-a2ui-url-context': 'media'}]},
                      {type: 'object', properties: {a: {type: 'string'}}},
                    ],
                  },
                },
              },
            },
          }),
        A2uiCatalogError,
      );
    });

    it('filters bound arrays on marked DynamicString props while preserving explicit unmarked array branches', () => {
      const policy = new AllowlistUrlSecurityPolicy({media: ['cdn.example.com']});
      const {processor} = createProcessor(policy);
      const {surface} = createSurface(
        processor,
        [{id: 'root', component: 'Image', url: {'@path': '/photo'}}],
        {dataModel: {photo: ['https://evil.example/x.png', 'https://cdn.example.com/ok.png']}},
      );
      assert.deepStrictEqual(bind(surface, 'root').snapshot.url, [
        'https://cdn.example.com/ok.png',
      ]);

      // Explicit unmarked array branch alongside a marked string branch stays unfiltered.
      const mixedCat = Catalog.fromJson(
        {
          catalogId: 'https://example.com/mixed-array/v1',
          protocolVersion: '1.0',
          components: {
            Mixed: {
              type: 'object',
              properties: {
                component: {const: 'Mixed'},
                val: {
                  oneOf: [
                    {type: 'string', 'x-a2ui-url-context': 'media'},
                    {type: 'array', items: {type: 'string'}},
                    {$ref: 'common_types.json#/$defs/DataBinding'},
                  ],
                },
              },
              required: ['component'],
            },
          },
        },
        '1.0',
      );
      const mp = new MessageProcessor([mixedCat], undefined, {urlSecurityPolicy: policy});
      mp.processMessages([
        {version: '1.0', createSurface: {surfaceId: 's', catalogId: mixedCat.id}},
        {
          version: '1.0',
          updateComponents: {
            surfaceId: 's',
            components: [{id: 'root', component: 'Mixed', val: {'@path': '/tags'}}],
          },
        },
        {
          version: '1.0',
          updateDataModel: {surfaceId: 's', path: '/tags', value: ['https://evil.example/tag']},
        },
      ]);
      assert.deepStrictEqual(bind(mp.model.getSurface('s')!, 'root').snapshot.val, [
        'https://evil.example/tag',
      ]);
    });

    it('accepts @call values in inferred v1.0 marked prop types while resolving to string | undefined', () => {
      type InferredUrl = z.infer<typeof v1ImageApi.schema>['url'];
      const callVal: InferredUrl = {
        '@call': 'formatString',
        args: {value: 'https://cdn.example.com/a.png'},
      };
      const pathVal: InferredUrl = {'@path': '/photo'};
      const litVal: InferredUrl = 'https://cdn.example.com/a.png';
      type AssertEqual<A, B> =
        (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
      const _resolved: AssertEqual<ResolveA2uiProp<InferredUrl>, string | undefined> = true;
      assert.ok(callVal && pathVal && litVal && _resolved);
    });

    it('pins RpcHandler surfaceOptions, MessageProcessor forwarding, URL_BLOCKED arg capture, embed > navigation, wildcard suffix, and policy shape checks', async () => {
      const opened: string[] = [];
      const g = globalThis as {window?: {open?: unknown}};
      const prevWindow = g.window;
      const prevOpen = prevWindow?.open;
      const mockOpen = (url: string) => {
        opened.push(url);
      };
      if (!prevWindow) {
        g.window = {open: mockOpen};
      } else {
        prevWindow.open = mockOpen;
      }
      try {
        const allowlist = new AllowlistUrlSecurityPolicy({navigation: ['allowed.example.com']});

        // 1. Direct RpcHandler with surfaceOptions on a surface-less call
        const checkUrlCat = new Catalog(
          'https://example.com/check-url/v1',
          '1.0',
          [],
          [
            createFunctionImplementation(
              {
                name: 'checkNav',
                returnType: 'string',
                allowedCallers: 'rendererOrAgent',
                schema: z.object({url: z.string()}),
              },
              (args, ctx) => ctx.sanitizeUrl(args.url, 'navigation') ?? 'BLOCKED',
            ),
          ],
        );
        const rpc = new RpcHandler({
          catalogs: [checkUrlCat],
          surfaceOptions: {urlSecurityPolicy: allowlist},
        });
        const blockedRes = await rpc.handleCallRendererFunction({
          version: '1.0',
          callRendererFunction: {
            functionCallId: 'c1',
            callFunction: {
              call: 'checkNav',
              catalogId: checkUrlCat.id,
              args: {url: 'https://evil.example/phish'},
            },
          },
        });
        assert.strictEqual(blockedRes.rendererFunctionResponse.value, 'BLOCKED');

        const allowedRes = await rpc.handleCallRendererFunction({
          version: '1.0',
          callRendererFunction: {
            functionCallId: 'c2',
            callFunction: {
              call: 'checkNav',
              catalogId: checkUrlCat.id,
              args: {url: 'https://allowed.example.com/ok'},
            },
          },
        });
        assert.strictEqual(
          allowedRes.rendererFunctionResponse.value,
          'https://allowed.example.com/ok',
        );

        // 2. MessageProcessor forwards urlSecurityPolicy to RpcHandler for surface-less calls
        const outbound: unknown[] = [];
        const mp = new MessageProcessor([checkUrlCat], undefined, {
          urlSecurityPolicy: allowlist,
          outboundListener: msg => {
            outbound.push(msg);
          },
        });
        await mp.processMessagesAsync([
          {
            version: '1.0',
            callRendererFunction: {
              functionCallId: 'mp-c1',
              callFunction: {
                call: 'checkNav',
                catalogId: checkUrlCat.id,
                args: {url: 'https://evil.example/mp-phish'},
              },
            },
          },
        ]);
        const mpReply = outbound.find(
          (m): m is {rendererFunctionResponse: {functionCallId: string; value?: unknown}} =>
            typeof m === 'object' &&
            m !== null &&
            'rendererFunctionResponse' in m &&
            (m as {rendererFunctionResponse: {functionCallId: string}}).rendererFunctionResponse
              .functionCallId === 'mp-c1',
        );
        assert.strictEqual(mpReply?.rendererFunctionResponse.value, 'BLOCKED');

        // 3. RpcHandler.resolveDynamicArguments captures URL_BLOCKED from a nested @call
        const echoCat = new Catalog(
          'https://example.com/echo/v1',
          '1.0',
          [],
          [
            createFunctionImplementation(
              {
                name: 'openUrlRpc',
                returnType: 'void',
                allowedCallers: 'rendererOrAgent',
                schema: z.object({url: z.string()}),
              },
              (args, ctx) => executeOpenUrl(args, ctx),
            ),
            createFunctionImplementation(
              {
                name: 'echoArg',
                returnType: 'any',
                allowedCallers: 'rendererOrAgent',
                schema: z.object({val: z.any().optional()}),
              },
              args => args.val,
            ),
          ],
        );
        const rpcNested = new RpcHandler({
          catalogs: [echoCat],
          surfaceOptions: {urlSecurityPolicy: allowlist},
        });
        const nestedRes = await rpcNested.handleCallRendererFunction(
          {
            version: '1.0',
            callRendererFunction: {
              functionCallId: 'c3',
              callFunction: {
                call: 'echoArg',
                catalogId: echoCat.id,
                args: {
                  val: {
                    '@call': 'openUrlRpc',
                    catalogId: echoCat.id,
                    args: {url: 'https://evil.example/'},
                  },
                },
              },
            },
          },
          undefined,
          true,
        );
        assert.strictEqual(
          nestedRes.rendererFunctionResponse.error?.code,
          RpcErrorCode.EXECUTION_ERROR,
        );
      } finally {
        if (!prevWindow) {
          delete g.window;
        } else {
          prevWindow.open = prevOpen;
        }
      }

      // 4. strictestUrlContext embed > navigation (both orders) + runtime binder enforcement
      assert.strictEqual(strictestUrlContext('navigation', 'embed'), 'embed');
      assert.strictEqual(strictestUrlContext('embed', 'navigation'), 'embed');
      const navVsEmbedCat = Catalog.fromJson(
        {
          catalogId: 'https://example.com/nav-vs-embed/v1',
          protocolVersion: '1.0',
          components: {
            Frame: {
              type: 'object',
              properties: {
                component: {const: 'Frame'},
                src: {
                  anyOf: [
                    {type: 'string', 'x-a2ui-url-context': 'navigation'},
                    {type: 'string', 'x-a2ui-url-context': 'embed'},
                  ],
                },
              },
              required: ['component'],
            },
          },
        },
        '1.0',
      );
      const mpOrder = new MessageProcessor([navVsEmbedCat], undefined, {
        urlSecurityPolicy: new PermissiveUrlSecurityPolicy(),
      });
      mpOrder.processMessages([
        {version: '1.0', createSurface: {surfaceId: 's', catalogId: navVsEmbedCat.id}},
        {
          version: '1.0',
          updateComponents: {
            surfaceId: 's',
            components: [{id: 'root', component: 'Frame', src: 'mailto:user@example.com'}],
          },
        },
      ]);
      // mailto: is allowed by navigation but blocked by embed; embed must win.
      assert.strictEqual(bind(mpOrder.model.getSurface('s')!, 'root').snapshot.src, undefined);

      // 5. Wildcard suffix matching requires endsWith, not includes
      const wild = new AllowlistUrlSecurityPolicy({media: ['*.example.com']});
      assert.strictEqual(
        wild.sanitizeUrl('https://a.example.com.evil.com/x.png', 'media'),
        undefined,
      );
      assert.strictEqual(
        wild.sanitizeUrl('https://sub.example.com/x.png', 'media'),
        'https://sub.example.com/x.png',
      );

      // 6. Invalid urlSecurityPolicy shape fails fast with TypeError
      assert.throws(
        () =>
          new MessageProcessor([basicCatalog], undefined, {
            urlSecurityPolicy: null as unknown as UrlSecurityPolicy,
          }),
        TypeError,
      );
      assert.throws(
        () =>
          new MessageProcessor([basicCatalog], undefined, {
            urlSecurityPolicy: {media: ['example.com']} as unknown as UrlSecurityPolicy,
          }),
        TypeError,
      );
      assert.throws(
        () =>
          new SurfaceModel(
            's',
            basicCatalog,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            {
              urlSecurityPolicy: {media: ['example.com']} as unknown as UrlSecurityPolicy,
            },
          ),
        TypeError,
      );
      assert.throws(
        () =>
          new RpcHandler({
            catalogs: [basicCatalog],
            surfaceOptions: {
              urlSecurityPolicy: {media: ['example.com']} as unknown as UrlSecurityPolicy,
            },
          }),
        TypeError,
      );
    });

    it('normalizes self-catalog $refs in allOf branches and validates raw constructor theme metadata', () => {
      // 1. allOf combining a properties branch with catalog.json#/$defs/... additionalProperties
      const selfRefAllOfCatalog = Catalog.fromJson(
        {
          catalogId: 'https://example.com/self-ref-allof/v1',
          protocolVersion: '1.0',
          $defs: {
            UrlMap: {
              type: 'object',
              additionalProperties: {type: 'string', 'x-a2ui-url-context': 'media'},
            },
          },
          components: {
            Panel: {
              type: 'object',
              properties: {
                component: {const: 'Panel'},
                meta: {
                  allOf: [
                    {type: 'object', properties: {label: {type: 'string'}}},
                    {$ref: 'catalog.json#/$defs/UrlMap'},
                  ],
                },
              },
              required: ['component'],
            },
          },
        },
        '1.0',
      );
      const mp = new MessageProcessor([selfRefAllOfCatalog], undefined, {
        urlSecurityPolicy: new AllowlistUrlSecurityPolicy({media: ['cdn.example.com']}),
      });
      mp.processMessages([
        {version: '1.0', createSurface: {surfaceId: 's', catalogId: selfRefAllOfCatalog.id}},
        {
          version: '1.0',
          updateComponents: {
            surfaceId: 's',
            components: [
              {
                id: 'root',
                component: 'Panel',
                meta: {
                  label: 'https://cdn.example.com/hero.png',
                  good: 'https://cdn.example.com/a.png',
                  bad: 'https://evil.example.com/b.png',
                },
              },
            ],
          },
        },
      ]);
      const resolvedMeta = bind(mp.model.getSurface('s')!, 'root').snapshot.meta as Record<
        string,
        unknown
      >;
      assert.strictEqual(resolvedMeta.label, 'https://cdn.example.com/hero.png');
      assert.strictEqual(resolvedMeta.good, 'https://cdn.example.com/a.png');
      assert.strictEqual(resolvedMeta.bad, undefined);
      mp.dispose();

      // 2. Direct Catalog constructor rejects URL marks in v1.0 stripped legacy theme defs/extensionFields
      assert.throws(
        () =>
          new Catalog('https://example.com/v1-legacy-theme-def', '1.0', [], [], {
            defs: {
              theme: {
                type: 'object',
                properties: {
                  iconUrl: {type: 'string', 'x-a2ui-url-context': 'media'},
                },
              },
            },
          }),
        A2uiCatalogError,
      );
      assert.throws(
        () =>
          new Catalog('https://example.com/v1-legacy-theme-ext', '1.0', [], [], {
            extensionFields: {
              theme: {
                type: 'object',
                properties: {
                  iconUrl: {type: 'string', 'x-a2ui-url-context': 'media'},
                },
              },
            },
          }),
        A2uiCatalogError,
      );

      // 3. Direct Catalog constructor rejects pre-v1.0 defs.theme marks when themeSchema is unset,
      // and rejects unsupported root placements in defs.theme when themeSchema is set.
      assert.throws(
        () =>
          new Catalog('https://example.com/v09-unwired-theme-def', '0.9', [], [], {
            defs: {
              theme: {
                type: 'object',
                properties: {
                  iconUrl: {type: 'string', 'x-a2ui-url-context': 'media'},
                },
              },
            },
          }),
        A2uiCatalogError,
      );
      assert.throws(
        () =>
          new Catalog('https://example.com/v09-root-ap-theme-def', '0.9', [], [], {
            themeSchema: z.object({iconUrl: mediaUrl().optional()}),
            defs: {
              theme: {
                type: 'object',
                additionalProperties: {type: 'string', 'x-a2ui-url-context': 'media'},
              },
            },
          }),
        A2uiCatalogError,
      );

      // 4. Rejects x-a2ui-url-context on non-string CommonSchemas $ref, enforces locally shadowed
      // protocol $defs carrying string URL marks, rejects mismatched container keywords on primitive
      // types, preserves mark on unresolvable local $ref, validates consumed extensionFields theme,
      // and rejects marked root intersections/pipelines.
      assert.throws(
        () =>
          Catalog.fromJson(
            {
              catalogId: 'https://example.com/non-string-protocol-ref/v1',
              protocolVersion: '1.0',
              components: {
                Btn: {
                  type: 'object',
                  properties: {
                    component: {const: 'Btn'},
                    action: {
                      $ref: 'common_types.json#/$defs/Action',
                      'x-a2ui-url-context': 'navigation',
                    },
                  },
                  required: ['component'],
                },
              },
            },
            '1.0',
          ),
        A2uiCatalogError,
      );

      const shadowedProtocolCat = Catalog.fromJson(
        {
          catalogId: 'https://example.com/shadowed-action-string/v1',
          protocolVersion: '1.0',
          $defs: {
            Action: {type: 'string', 'x-a2ui-url-context': 'navigation'},
          },
          components: {
            Link: {
              type: 'object',
              properties: {
                component: {const: 'Link'},
                url: {$ref: '#/$defs/Action'},
              },
              required: ['component'],
            },
          },
        },
        '1.0',
      );
      assert.strictEqual(
        scrapeUrlFilter(shadowedProtocolCat.components.get('Link')!.schema)?.object?.shape['url']
          ?.scalar,
        'navigation',
      );

      for (const badProp of [
        {type: 'string', properties: {u: {type: 'string', 'x-a2ui-url-context': 'media'}}},
        {type: 'object', items: {type: 'string', 'x-a2ui-url-context': 'media'}},
        {
          type: 'array',
          additionalProperties: {type: 'string', 'x-a2ui-url-context': 'media'},
        },
      ]) {
        assert.throws(
          () =>
            Catalog.fromJson(
              {
                catalogId: 'https://example.com/mismatched-container-type/v1',
                protocolVersion: '1.0',
                components: {
                  Bad: {
                    type: 'object',
                    properties: {component: {const: 'Bad'}, p: badProp},
                    required: ['component'],
                  },
                },
              },
              '1.0',
            ),
          A2uiCatalogError,
        );
      }

      const missingRefCat = Catalog.fromJson(
        {
          catalogId: 'https://example.com/missing-ref/v1',
          protocolVersion: '1.0',
          components: {
            Broken: {
              type: 'object',
              properties: {
                component: {const: 'Broken'},
                u: {$ref: '#/$defs/Missing', 'x-a2ui-url-context': 'media'},
              },
              required: ['component'],
            },
          },
        },
        '1.0',
      );
      assert.strictEqual(
        scrapeUrlFilter(missingRefCat.components.get('Broken')!.schema)?.object?.shape['u']?.scalar,
        'media',
      );

      assert.throws(
        () =>
          new Catalog('https://example.com/bad-ext-styles', '0.9', [], [], {
            themeSchema: z.object({}),
            extensionFields: {
              styles: {
                iconUrl: {type: 'string', 'x-a2ui-url-context': 'typo_not_a_context'},
              },
            },
          }),
        A2uiCatalogError,
      );

      assert.throws(
        () =>
          new Catalog('https://example.com/root-intersection', '1.0', [
            {
              name: 'C',
              schema: z.object({title: z.string()}).and(z.object({imageUrl: mediaUrl()})),
            },
          ]),
        A2uiCatalogError,
      );
      assert.throws(
        () =>
          new Catalog('https://example.com/root-theme-intersection', '0.9', [], [], {
            themeSchema: z
              .object({primaryColor: z.string().optional()})
              .and(z.object({iconUrl: mediaUrl({base: z.string()}).optional()})),
          }),
        A2uiCatalogError,
      );

      // 5. Rejects non-string protocol $ref via local $defs alias or allOf, supports Draft-07
      // definitions carrying URL marks, and preserves mark on direct self-referential $ref cycle.
      assert.throws(
        () =>
          Catalog.fromJson(
            {
              catalogId: 'https://example.com/aliased-action-ref/v1',
              protocolVersion: '1.0',
              $defs: {MyActionAlias: {$ref: 'common_types.json#/$defs/Action'}},
              components: {
                Comp: {
                  type: 'object',
                  properties: {
                    component: {const: 'Comp'},
                    p: {$ref: '#/$defs/MyActionAlias', 'x-a2ui-url-context': 'media'},
                  },
                  required: ['component'],
                },
              },
            },
            '1.0',
          ),
        A2uiCatalogError,
      );
      assert.throws(
        () =>
          Catalog.fromJson(
            {
              catalogId: 'https://example.com/allof-action-ref/v1',
              protocolVersion: '1.0',
              components: {
                Comp: {
                  type: 'object',
                  properties: {
                    component: {const: 'Comp'},
                    p: {
                      'x-a2ui-url-context': 'media',
                      allOf: [{$ref: 'common_types.json#/$defs/Action'}],
                    },
                  },
                  required: ['component'],
                },
              },
            },
            '1.0',
          ),
        A2uiCatalogError,
      );

      const draft7Cat = Catalog.fromJson(
        {
          catalogId: 'https://example.com/draft7-defs/v1',
          protocolVersion: '1.0',
          definitions: {MyUrl: {type: 'string', 'x-a2ui-url-context': 'media'}},
          components: {
            Img: {
              type: 'object',
              properties: {component: {const: 'Img'}, url: {$ref: '#/definitions/MyUrl'}},
              required: ['component'],
            },
          },
        },
        '1.0',
      );
      assert.strictEqual(
        scrapeUrlFilter(draft7Cat.components.get('Img')!.schema)?.object?.shape['url']?.scalar,
        'media',
      );

      const selfCycleCat = Catalog.fromJson(
        {
          catalogId: 'https://example.com/self-cycle/v1',
          protocolVersion: '1.0',
          $defs: {Self: {$ref: '#/$defs/Self', 'x-a2ui-url-context': 'media'}},
          components: {
            Loop: {
              type: 'object',
              properties: {component: {const: 'Loop'}, p: {$ref: '#/$defs/Self'}},
              required: ['component'],
            },
          },
        },
        '1.0',
      );
      const loopNode = scrapeUrlFilter(selfCycleCat.components.get('Loop')!.schema)?.object?.shape[
        'p'
      ];
      assert.strictEqual(
        filterUrls('https://evil.example/a', loopNode, ['p'], () => undefined),
        undefined,
      );

      // 6. Enforces x-a2ui-url-context beside $ref to an unmarked local $defs entry shadowing a
      // non-string CommonSchemas name, rejects marks on component envelope fields, and validates
      // spec() mixins on code-defined components.
      const shadowedUnmarkedTarget = Catalog.fromJson(
        {
          catalogId: 'https://example.com/shadowed-unmarked-action/v1',
          protocolVersion: '1.0',
          $defs: {Action: {type: 'string'}},
          components: {
            Link: {
              type: 'object',
              properties: {
                component: {const: 'Link'},
                href: {$ref: '#/$defs/Action', 'x-a2ui-url-context': 'navigation'},
              },
              required: ['component'],
            },
          },
        },
        '1.0',
      );
      assert.strictEqual(
        scrapeUrlFilter(shadowedUnmarkedTarget.components.get('Link')!.schema)?.object?.shape[
          'href'
        ]?.scalar,
        'navigation',
      );

      assert.throws(
        () =>
          Catalog.fromJson(
            {
              catalogId: 'https://example.com/envelope-mark/v1',
              protocolVersion: '1.0',
              components: {
                Bad: {
                  type: 'object',
                  properties: {
                    component: {const: 'Bad'},
                    id: {type: 'string', 'x-a2ui-url-context': 'media'},
                  },
                  required: ['component'],
                },
              },
            },
            '1.0',
          ),
        A2uiCatalogError,
      );

      assert.throws(
        () =>
          new Catalog('https://example.com/bad-mixin', '1.0', [
            {
              name: 'Comp',
              schema: spec(z.object({ok: z.string()}), {
                mixins: [
                  specDef(
                    'BadMixin',
                    z.object({
                      bad: spec(z.number(), {keywords: {'x-a2ui-url-context': 'media'}}),
                    }),
                  ),
                ],
              }),
            },
          ]),
        A2uiCatalogError,
      );

      // 7. Nested ZodArray mark does not leak into enclosing array's direct scalar string elements;
      // multi-type allOf branches preserve URL marks; code-defined component envelope fields and
      // mixin root containers are rejected; optional string marks inside arrays/records round-trip cleanly.
      const nestedArrayMatrixCat = Catalog.fromJson(
        {
          catalogId: 'https://example.com/nested-array-matrix/v1',
          protocolVersion: '1.0',
          components: {
            Grid: {
              type: 'object',
              properties: {
                component: {const: 'Grid'},
                matrix: {
                  type: 'array',
                  'x-a2ui-url-context': 'media',
                  items: {
                    oneOf: [
                      {type: 'string'},
                      {
                        type: 'array',
                        'x-a2ui-url-context': 'navigation',
                        items: {type: 'string'},
                      },
                    ],
                  },
                },
              },
              required: ['component'],
            },
          },
        },
        '1.0',
      );
      const mpMatrix = new MessageProcessor([nestedArrayMatrixCat], undefined, {
        urlSecurityPolicy: new AllowlistUrlSecurityPolicy({
          media: ['allowed.example'],
          navigation: ['allowed.example'],
        }),
      });
      mpMatrix.processMessages([
        {version: '1.0', createSurface: {surfaceId: 's', catalogId: nestedArrayMatrixCat.id}},
        {
          version: '1.0',
          updateComponents: {
            surfaceId: 's',
            components: [
              {
                id: 'root',
                component: 'Grid',
                matrix: ['mailto:attacker@evil.example', ['https://allowed.example/p']],
              },
            ],
          },
        },
      ]);
      assert.deepStrictEqual(bind(mpMatrix.model.getSurface('s')!, 'root').snapshot.matrix, [
        ['https://allowed.example/p'],
      ]);
      mpMatrix.dispose();

      const multiTypeAllOfCat = Catalog.fromJson(
        {
          catalogId: 'https://example.com/multi-type-allof/v1',
          protocolVersion: '1.0',
          components: {
            Widget: {
              type: 'object',
              properties: {
                component: {const: 'Widget'},
                target: {
                  allOf: [
                    {type: ['object', 'string'], properties: {a: {type: 'string'}}},
                    {type: 'string', 'x-a2ui-url-context': 'media'},
                  ],
                },
              },
              required: ['component'],
            },
          },
        },
        '1.0',
      );
      assert.strictEqual(
        scrapeUrlFilter(multiTypeAllOfCat.components.get('Widget')!.schema)?.object?.shape['target']
          ?.scalar,
        'media',
      );

      assert.throws(
        () =>
          new Catalog('https://example.com/code-envelope-mark', '1.0', [
            {
              name: 'Widget',
              schema: z.object({
                id: mediaUrl({base: z.string()}),
                title: z.string(),
              }),
            },
          ]),
        A2uiCatalogError,
      );
      assert.throws(
        () =>
          new Catalog('https://example.com/mixin-root-catchall', '1.0', [
            {
              name: 'Widget',
              schema: spec(z.object({a: z.string()}), {
                mixins: [
                  specDef(
                    'MyMixin',
                    z.object({a: z.string()}).catchall(mediaUrl({base: z.string()})),
                  ),
                ],
              }),
            },
          ]),
        A2uiCatalogError,
      );

      const optArrCat = new Catalog('https://example.com/opt-arr', '1.0', [
        {
          name: 'Gallery',
          schema: z.object({
            items: z.array(mediaUrl({base: z.string().optional()})),
          }),
        },
      ]);
      const optArrReloaded = Catalog.fromJson(optArrCat.toJson(), '1.0');
      assert.deepStrictEqual(
        scrapeUrlFilter(optArrReloaded.components.get('Gallery')!.schema)?.object?.shape['items'],
        {arrayElement: {scalar: 'media'}},
      );
    });
  });
});

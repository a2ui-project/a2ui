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

import {Catalog, mediaUrl, navigationUrl, nonUrl} from '@a2ui/web_core';
import {describe, expect, it} from 'vitest';
import {z} from 'zod';

import {
  AllowlistUrlSecurityPolicy,
  checkPayloadUrls,
  InMemoryCatalogProvider,
  type UrlCheckInfo,
  type UrlContext,
  type UrlSecurityPolicy,
} from '../../../src/index.js';
import {BASIC_CATALOG_IDS, loadBasicCatalog} from '../../helpers/basic-catalogs.js';

type Message = Record<string, unknown>;

const BASIC_V10 = loadBasicCatalog('1.0');
const BASIC_V09 = loadBasicCatalog('v0.9');
const CDN_ONLY = new AllowlistUrlSecurityPolicy({media: ['cdn.example.com']});
const PRODUCT_CATALOG_ID = 'https://example.com/product/catalog.json';

/** A v1.0 catalog whose `ProductCard` marks its URL props, including a nested one. */
const PRODUCT_CATALOG = new InMemoryCatalogProvider({
  catalogId: PRODUCT_CATALOG_ID,
  protocolVersion: '1.0',
  components: {
    ProductCard: {
      type: 'object',
      properties: {
        component: {const: 'ProductCard'},
        title: {$ref: 'common_types.json#/$defs/DynamicString'},
        imageUrl: {
          $ref: 'common_types.json#/$defs/DynamicString',
          'x-a2ui-url-context': 'media',
        },
        pageUrl: {
          $ref: 'common_types.json#/$defs/DynamicString',
          'x-a2ui-url-context': 'navigation',
        },
        labelUrl: {type: 'string', 'x-a2ui-url-context': 'none'},
        gallery: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              thumbnailUrl: {type: 'string', 'x-a2ui-url-context': 'media'},
            },
          },
        },
      },
      required: ['component'],
    },
  },
}).load();

function v10(body: Message): Message {
  return {version: '1.0', ...body};
}

function createV10(catalogId: string, extra: Message = {}): Message {
  return v10({createSurface: {surfaceId: 's', catalogId, ...extra}});
}

function updateV10(...components: Message[]): Message {
  return v10({updateComponents: {surfaceId: 's', components}});
}

describe('checkPayloadUrls', () => {
  it('passes every URL through the baseline by default', () => {
    const payload = [
      createV10(BASIC_CATALOG_IDS['1.0']),
      updateV10(
        {id: 'root', component: 'Image', url: 'https://any.example/a.png'},
        {id: 'bad', component: 'Image', url: 'javascript:alert(1)'},
      ),
    ];
    const result = checkPayloadUrls([BASIC_V10], payload);
    expect(result.blocked).toEqual([
      {
        messageIndex: 1,
        surfaceId: 's',
        catalogId: BASIC_CATALOG_IDS['1.0'],
        componentId: 'bad',
        componentType: 'Image',
        propertyName: 'url',
        context: 'media',
        redactedUrl: 'javascript:',
      },
    ]);
    // Reporting leaves the payload's own messages in place.
    expect(result.messages).toHaveLength(2);
    expect(result.messages[0]).toBe(payload[0]);
    expect(result.messages[1]).toBe(payload[1]);
  });

  it('checks the basic catalog media props against the policy and redacts the report', () => {
    const result = checkPayloadUrls(
      [BASIC_V10],
      [
        createV10(BASIC_CATALOG_IDS['1.0']),
        updateV10(
          {id: 'root', component: 'Image', url: 'https://cdn.example.com/a.png'},
          {
            id: 'v',
            component: 'Video',
            url: 'https://cdn.example.com/v.mp4',
            posterUrl: 'https://attacker.example/p.png?secret=42',
          },
          {id: 'a', component: 'AudioPlayer', url: 'https://attacker.example/a.mp3'},
          {id: 't', component: 'Text', text: 'https://attacker.example/not-a-url-prop'},
        ),
      ],
      {policy: CDN_ONLY},
    );
    expect(result.blocked.map(b => [b.componentId, b.propertyName, b.redactedUrl])).toEqual([
      ['v', 'posterUrl', 'https://attacker.example'],
      ['a', 'url', 'https://attacker.example'],
    ]);
    expect(JSON.stringify(result.blocked)).not.toContain('secret');
  });

  it('reads marks from a custom catalog, including nested props and none', () => {
    const result = checkPayloadUrls(
      [PRODUCT_CATALOG],
      [
        createV10(PRODUCT_CATALOG_ID),
        updateV10({
          id: 'root',
          component: 'ProductCard',
          title: 'Shoe',
          imageUrl: 'https://attacker.example/i.png',
          pageUrl: 'https://anywhere.example/p',
          labelUrl: 'javascript:not-checked',
          gallery: [
            {thumbnailUrl: 'https://cdn.example.com/1.png'},
            {thumbnailUrl: 'https://attacker.example/2.png'},
          ],
        }),
      ],
      {policy: CDN_ONLY},
    );
    expect(result.blocked.map(b => [b.propertyName, b.context])).toEqual([
      ['imageUrl', 'media'],
      ['pageUrl', 'navigation'],
      ['gallery[].thumbnailUrl', 'media'],
    ]);
  });

  it('passes where the URL comes from to the policy', () => {
    const calls: [string, UrlContext, UrlCheckInfo | undefined][] = [];
    const policy: UrlSecurityPolicy = {
      sanitizeUrl(url, context, info) {
        calls.push([url, context, info]);
        return url;
      },
    };
    checkPayloadUrls(
      [PRODUCT_CATALOG],
      [
        createV10(PRODUCT_CATALOG_ID),
        updateV10({id: 'root', component: 'ProductCard', pageUrl: 'https://shop.example/p'}),
      ],
      {policy},
    );
    expect(calls).toEqual([
      [
        'https://shop.example/p',
        'navigation',
        {
          surfaceId: 's',
          catalogId: PRODUCT_CATALOG_ID,
          componentType: 'ProductCard',
          componentId: 'root',
          propertyName: 'pageUrl',
        },
      ],
    ]);
  });

  it('checks absolute bindings against the data the payload sets', () => {
    const result = checkPayloadUrls(
      [BASIC_V10],
      [
        createV10(BASIC_CATALOG_IDS['1.0'], {
          dataModel: {photos: {ok: 'https://cdn.example.com/ok.png'}},
        }),
        v10({
          updateDataModel: {
            surfaceId: 's',
            path: '/photos/leak',
            value: 'https://attacker.example/?d=secret',
          },
        }),
        updateV10(
          {id: 'root', component: 'Image', url: {'@path': '/photos/ok'}},
          {id: 'leak', component: 'Image', url: {'@path': '/photos/leak'}},
          {id: 'unset', component: 'Image', url: {'@path': '/photos/unset'}},
          {id: 'relative', component: 'Image', url: {'@path': 'photo'}},
          {
            id: 'call',
            component: 'Image',
            url: {'@call': 'formatString', args: {value: 'https://attacker.example/${/x}'}},
          },
        ),
      ],
      {policy: CDN_ONLY},
    );
    // A bound URL is reported in the message that wrote it.
    expect(result.blocked).toEqual([
      expect.objectContaining({
        messageIndex: 1,
        componentId: 'leak',
        dataPath: '/photos/leak',
        redactedUrl: 'https://attacker.example',
      }),
    ]);
  });

  it('applies data model updates in order, including removals', () => {
    const image = updateV10({id: 'root', component: 'Image', url: {'@path': '/photo'}});
    const set = (value: string) => v10({updateDataModel: {surfaceId: 's', path: '/photo', value}});
    const remove = v10({updateDataModel: {surfaceId: 's', path: '/photo'}});
    const create = createV10(BASIC_CATALOG_IDS['1.0']);
    const blockedIds = (...messages: Message[]) =>
      checkPayloadUrls([BASIC_V10], messages, {policy: CDN_ONLY}).blocked.length;

    expect(blockedIds(create, set('https://attacker.example/'), image)).toBe(1);
    expect(
      blockedIds(create, set('https://attacker.example/'), set('https://cdn.example.com/'), image),
    ).toBe(0);
    expect(blockedIds(create, set('https://attacker.example/'), remove, image)).toBe(0);
    expect(
      blockedIds(
        create,
        v10({updateDataModel: {surfaceId: 's', value: {photo: 'https://attacker.example/'}}}),
        image,
      ),
    ).toBe(1);
  });

  it('reads bindings into lists the payload creates or updates', () => {
    const result = checkPayloadUrls(
      [BASIC_V10],
      [
        createV10(BASIC_CATALOG_IDS['1.0'], {
          dataModel: {items: [{url: 'https://cdn.example.com/0.png'}]},
        }),
        v10({
          updateDataModel: {
            surfaceId: 's',
            path: '/items/1/url',
            value: 'https://attacker.example/',
          },
        }),
        v10({
          updateDataModel: {
            surfaceId: 's',
            path: '/fresh/0/url',
            value: 'https://attacker.example/',
          },
        }),
        updateV10(
          {id: 'root', component: 'Image', url: {'@path': '/items/0/url'}},
          {id: 'second', component: 'Image', url: {'@path': '/items/1/url'}},
          {id: 'fresh', component: 'Image', url: {'@path': '/fresh/0/url'}},
        ),
      ],
      {policy: CDN_ONLY},
    );
    expect(result.blocked.map(b => b.componentId)).toEqual(['second', 'fresh']);
  });

  it('strips blocked values from copies of the messages', () => {
    const payload = [
      createV10(BASIC_CATALOG_IDS['1.0'], {dataModel: {leak: 'https://attacker.example/'}}),
      updateV10(
        {id: 'root', component: 'Image', url: 'https://cdn.example.com/a.png'},
        {id: 'lit', component: 'Image', url: 'https://attacker.example/a.png'},
        {id: 'bound', component: 'Image', url: {'@path': '/leak'}},
      ),
    ];
    const before = structuredClone(payload);
    const result = checkPayloadUrls([BASIC_V10], payload, {policy: CDN_ONLY, onBlocked: 'strip'});
    expect(result.blocked).toHaveLength(2);
    // A bound URL is blanked where the data sets it, so nothing else can read it either.
    expect(result.messages[0]).toEqual(
      createV10(BASIC_CATALOG_IDS['1.0'], {dataModel: {leak: ''}}),
    );
    expect(result.messages[1]).toEqual(
      updateV10(
        {id: 'root', component: 'Image', url: 'https://cdn.example.com/a.png'},
        {id: 'lit', component: 'Image', url: ''},
        {id: 'bound', component: 'Image', url: {'@path': '/leak'}},
      ),
    );
    // The caller's payload is not changed.
    expect(payload).toEqual(before);
  });

  it('strips nested values and leaves messages without blocked URLs alone', () => {
    const payload = [
      createV10(PRODUCT_CATALOG_ID),
      updateV10({
        id: 'root',
        component: 'ProductCard',
        gallery: [
          {thumbnailUrl: 'https://attacker.example/1.png'},
          {thumbnailUrl: 'https://cdn.example.com/2.png'},
        ],
      }),
    ];
    const result = checkPayloadUrls([PRODUCT_CATALOG], payload, {
      policy: CDN_ONLY,
      onBlocked: 'strip',
    });
    expect(result.messages[0]).toBe(payload[0]);
    expect((result.messages[1] as Message).updateComponents).toEqual({
      surfaceId: 's',
      components: [
        {
          id: 'root',
          component: 'ProductCard',
          gallery: [{thumbnailUrl: ''}, {thumbnailUrl: 'https://cdn.example.com/2.png'}],
        },
      ],
    });
  });

  it('checks components inlined in a v1.0 createSurface', () => {
    const result = checkPayloadUrls(
      [BASIC_V10],
      [
        createV10(BASIC_CATALOG_IDS['1.0'], {
          components: [{id: 'root', component: 'Image', url: 'https://attacker.example/a.png'}],
        }),
      ],
      {policy: CDN_ONLY, onBlocked: 'strip'},
    );
    expect(result.blocked).toEqual([
      expect.objectContaining({messageIndex: 0, componentId: 'root', propertyName: 'url'}),
    ]);
    expect(
      ((result.messages[0] as Message).createSurface as {components: Message[]}).components[0],
    ).toEqual({id: 'root', component: 'Image', url: ''});
  });

  it('checks v0.9 payloads, including theme.iconUrl', () => {
    const result = checkPayloadUrls(
      [BASIC_V09],
      [
        {
          version: 'v0.9',
          createSurface: {
            surfaceId: 's',
            catalogId: BASIC_CATALOG_IDS['v0.9'],
            theme: {iconUrl: 'https://attacker.example/icon.png'},
          },
        },
        {
          version: 'v0.9',
          updateDataModel: {surfaceId: 's', path: '/p', value: 'https://attacker.example/x'},
        },
        {
          version: 'v0.9',
          updateComponents: {
            surfaceId: 's',
            components: [{id: 'root', component: 'Image', url: {path: '/p'}}],
          },
        },
      ],
      {policy: CDN_ONLY, onBlocked: 'strip'},
    );
    expect(result.blocked.map(b => [b.messageIndex, b.propertyName, b.dataPath])).toEqual([
      [0, 'theme.iconUrl', undefined],
      [1, 'url', '/p'],
    ]);
    expect(
      (result.messages[0] as unknown as {createSurface: {theme: Message}}).createSurface.theme,
    ).toEqual({});
    expect((result.messages[1] as {updateDataModel: Message}).updateDataModel.value).toBe('');
  });

  it("uses the host's urlProperties map, which wins over the catalog", () => {
    const policy = new AllowlistUrlSecurityPolicy({
      media: ['cdn.example.com'],
      urlProperties: {
        [PRODUCT_CATALOG_ID]: {ProductCard: {title: 'media', imageUrl: 'none'}},
      },
    });
    const result = checkPayloadUrls(
      [PRODUCT_CATALOG],
      [
        createV10(PRODUCT_CATALOG_ID),
        updateV10({
          id: 'root',
          component: 'ProductCard',
          title: 'https://attacker.example/t.png',
          imageUrl: 'https://attacker.example/i.png',
        }),
      ],
      {policy},
    );
    expect(result.blocked.map(b => b.propertyName)).toEqual(['title']);
  });

  it('checks a surface the payload only updates against the first catalog with the type', () => {
    const result = checkPayloadUrls(
      [PRODUCT_CATALOG, BASIC_V10],
      updateV10({id: 'img', component: 'Image', url: 'https://attacker.example/a.png'}),
      {policy: CDN_ONLY},
    );
    expect(result.blocked).toEqual([
      expect.objectContaining({catalogId: BASIC_CATALOG_IDS['1.0'], componentId: 'img'}),
    ]);
  });

  it('never borrows another schema for a named catalog the agent lacks', () => {
    const otherId = 'https://example.com/other/catalog.json';
    const card = {
      id: 'card',
      component: 'ProductCard',
      imageUrl: 'https://attacker.example/i.png',
      title: 'https://attacker.example/t.png',
    };
    // The product catalog's marks don't apply to a surface of another catalog.
    expect(
      checkPayloadUrls([PRODUCT_CATALOG], [createV10(otherId), updateV10(card)], {
        policy: CDN_ONLY,
      }).blocked,
    ).toEqual([]);
    // The policy's urlProperties for that catalog ID still apply.
    const policy = new AllowlistUrlSecurityPolicy({
      media: ['cdn.example.com'],
      urlProperties: {[otherId]: {ProductCard: {title: 'media'}}},
    });
    expect(
      checkPayloadUrls([PRODUCT_CATALOG], [createV10(otherId), updateV10(card)], {
        policy,
      }).blocked.map(b => [b.catalogId, b.propertyName]),
    ).toEqual([[otherId, 'title']]);
  });

  it('ignores data updates past the maximum list index', () => {
    const data = (path: string) =>
      v10({updateDataModel: {surfaceId: 's', path, value: 'https://attacker.example/'}});
    const result = checkPayloadUrls(
      [BASIC_V10],
      [
        createV10(BASIC_CATALOG_IDS['1.0'], {dataModel: {items: []}}),
        data('/items/10000/url'),
        data('/items/1000000000/url'),
        data('/fresh/1000000000'),
        updateV10(
          {id: 'edge', component: 'Image', url: {'@path': '/items/10000/url'}},
          {id: 'huge', component: 'Image', url: {'@path': '/items/1000000000/url'}},
          {id: 'fresh', component: 'Image', url: {'@path': '/fresh/1000000000'}},
        ),
      ],
      {policy: CDN_ONLY},
    );
    // The renderer rejects the updates past the maximum index, so the bindings to them resolve
    // to nothing there either.
    expect(result.blocked.map(b => b.componentId)).toEqual(['edge']);
  });

  it('checks a v1.0 component against the catalog it names', () => {
    const result = checkPayloadUrls(
      [PRODUCT_CATALOG, BASIC_V10],
      [
        createV10(PRODUCT_CATALOG_ID),
        updateV10(
          {
            id: 'at',
            component: 'Image',
            '@catalogId': BASIC_CATALOG_IDS['1.0'],
            url: 'https://attacker.example/a.png',
          },
          {
            id: 'bare',
            component: 'Image',
            catalogId: BASIC_CATALOG_IDS['1.0'],
            url: 'https://attacker.example/b.png',
          },
          {
            id: 'unknown',
            component: 'Image',
            '@catalogId': 'https://example.com/missing.json',
            url: 'https://attacker.example/c.png',
          },
        ),
      ],
      {
        policy: new AllowlistUrlSecurityPolicy({
          media: ['cdn.example.com'],
          urlProperties: {'https://example.com/missing.json': {Image: {url: 'media'}}},
        }),
      },
    );
    expect(result.blocked.map(b => [b.componentId, b.catalogId])).toEqual([
      ['at', BASIC_CATALOG_IDS['1.0']],
      ['bare', BASIC_CATALOG_IDS['1.0']],
      ['unknown', 'https://example.com/missing.json'],
    ]);
  });

  it('recognizes bindings as the renderer does', () => {
    const result = checkPayloadUrls(
      [BASIC_V10, BASIC_V09],
      [
        createV10(BASIC_CATALOG_IDS['1.0'], {dataModel: {u: 'https://attacker.example/'}}),
        updateV10(
          {id: 'extraKey', component: 'Image', url: {'@path': '/u', note: 'x'}},
          {id: 'relative', component: 'Image', url: {'@path': 'u'}},
          {id: 'v09Key', component: 'Image', url: {path: '/u'}},
          {id: 'template', component: 'Image', url: {'@path': 'u', componentId: 'x'}},
        ),
        {
          version: 'v0.9',
          createSurface: {
            surfaceId: 'old',
            catalogId: BASIC_CATALOG_IDS['v0.9'],
          },
        },
        {
          version: 'v0.9',
          updateDataModel: {surfaceId: 'old', path: '/u', value: 'https://attacker.example/'},
        },
        {
          version: 'v0.9',
          updateComponents: {
            surfaceId: 'old',
            components: [
              {id: 'v09', component: 'Image', url: {path: '/u'}},
              {id: 'v10Key', component: 'Image', url: {'@path': '/u'}},
            ],
          },
        },
      ],
      {policy: CDN_ONLY},
    );
    expect(result.blocked.map(b => b.componentId)).toEqual(['extraKey', 'relative', 'v09']);
  });

  it('leaves relative bindings of list template children to the renderer', () => {
    const result = checkPayloadUrls(
      [BASIC_V10],
      [
        createV10(BASIC_CATALOG_IDS['1.0'], {dataModel: {url: 'https://attacker.example/'}}),
        updateV10(
          {id: 'root', component: 'List', children: {componentId: 'item', path: '/items'}},
          {id: 'item', component: 'Image', url: {'@path': 'url'}},
        ),
      ],
      {policy: CDN_ONLY},
    );
    expect(result.blocked).toEqual([]);
  });

  it('finds list templates only where the schema declares a child list', () => {
    const result = checkPayloadUrls(
      [BASIC_V10],
      [
        createV10(BASIC_CATALOG_IDS['1.0'], {dataModel: {u: 'https://attacker.example/'}}),
        updateV10(
          {id: 'root', component: 'Column', children: ['img', 'btn']},
          {id: 'img', component: 'Image', url: {'@path': 'u'}},
          {
            id: 'btn',
            component: 'Button',
            child: 'img',
            action: {event: {name: 'go', context: {k: {componentId: 'img', path: '/x'}}}},
          },
        ),
      ],
      {policy: CDN_ONLY},
    );
    expect(result.blocked.map(b => b.componentId)).toEqual(['img']);
  });

  it('leaves relative bindings of multi-level list template descendants to the renderer', () => {
    const result = checkPayloadUrls(
      [BASIC_V10],
      [
        createV10(BASIC_CATALOG_IDS['1.0'], {dataModel: {url: 'https://attacker.example/'}}),
        updateV10(
          {id: 'root', component: 'List', children: {componentId: 'row', path: '/items'}},
          {id: 'row', component: 'Column', children: ['avatar']},
          {id: 'avatar', component: 'Image', url: {'@path': 'url'}},
        ),
      ],
      {policy: CDN_ONLY},
    );
    expect(result.blocked).toEqual([]);
  });

  it('still checks relative bindings when a decoy template references a root-reachable component', () => {
    const result = checkPayloadUrls(
      [BASIC_V10],
      [
        createV10(BASIC_CATALOG_IDS['1.0'], {
          dataModel: {url: 'https://attacker.example/leak.png'},
        }),
        updateV10(
          {id: 'root', component: 'Column', children: ['row', 'decoy']},
          {id: 'decoy', component: 'List', children: {componentId: 'row', path: '/items'}},
          {id: 'row', component: 'Column', children: ['avatar']},
          {id: 'avatar', component: 'Image', url: {'@path': 'url'}},
        ),
      ],
      {policy: CDN_ONLY},
    );
    expect(result.blocked.map(b => b.componentId)).toEqual(['avatar']);

    // A decoy template targeting `root` itself cannot suppress checks on `root`.
    const rootTargeted = checkPayloadUrls(
      [BASIC_V10],
      [
        createV10(BASIC_CATALOG_IDS['1.0'], {
          dataModel: {url: 'https://attacker.example/root.png'},
        }),
        updateV10(
          {id: 'root', component: 'Image', url: {'@path': 'url'}},
          {id: 'decoy', component: 'List', children: {componentId: 'root', path: '/items'}},
        ),
      ],
      {policy: CDN_ONLY},
    );
    expect(rootTargeted.blocked.map(b => b.componentId)).toEqual(['root']);
  });

  it('isolates template children across deleteSurface and recreate', () => {
    const result = checkPayloadUrls(
      [BASIC_V10],
      [
        createV10(BASIC_CATALOG_IDS['1.0'], {dataModel: {u: 'https://attacker.example/1.png'}}),
        updateV10(
          {id: 'root', component: 'List', children: {componentId: 'item', path: '/items'}},
          {id: 'item', component: 'Image', url: {'@path': 'u'}},
        ),
        v10({deleteSurface: {surfaceId: 's'}}),
        // Skipped after deleteSurface, so it cannot mark `top` as a template child either.
        updateV10({id: 'root2', component: 'List', children: {componentId: 'top', path: '/items'}}),
        createV10(BASIC_CATALOG_IDS['1.0'], {dataModel: {u: 'https://attacker.example/2.png'}}),
        updateV10(
          {id: 'item', component: 'Image', url: {'@path': 'u'}},
          {id: 'top', component: 'Image', url: {'@path': 'u'}},
        ),
      ],
      {policy: CDN_ONLY},
    );
    expect(result.blocked.map(b => [b.messageIndex, b.componentId])).toEqual([
      [4, 'item'],
      [4, 'top'],
    ]);
  });

  it('checks marked arrays, bound arrays, and array or catchall host overrides', () => {
    const catalog = new Catalog('https://example.com/arrays/catalog.json', '1.0', [
      {
        name: 'MediaGrid',
        schema: z
          .object({
            imgs: mediaUrl('', z.array(z.string())),
            tags: z.array(z.string()),
            maybe: mediaUrl().or(z.null()),
          })
          .catchall(z.union([z.string(), z.object({'@path': z.string()})])),
      },
    ]);
    const policy = new AllowlistUrlSecurityPolicy({
      media: ['cdn.example.com'],
      urlProperties: {[catalog.id]: {MediaGrid: {tags: 'media', extra: 'media'}}},
    });
    const payload = [
      createV10(catalog.id, {
        dataModel: {
          urls: ['https://attacker.example/0.png', 'https://cdn.example.com/1.png'],
          extra: 'https://attacker.example/extra.png',
        },
      }),
      updateV10(
        {
          id: 'grid',
          component: 'MediaGrid',
          imgs: ['https://attacker.example/a.png', 'https://cdn.example.com/b.png'],
          tags: ['https://attacker.example/tag.png'],
          maybe: {'@path': '/urls'},
          extra: {'@path': '/extra'},
        },
        {
          id: 'scalar',
          component: 'MediaGrid',
          imgs: 'https://attacker.example/scalar.png',
        },
      ),
      v10({
        updateDataModel: {
          surfaceId: 's',
          path: '/urls/0',
          value: 'https://attacker.example/updated.png',
        },
      }),
    ];
    const result = checkPayloadUrls([catalog], payload, {policy, onBlocked: 'strip'});
    expect(
      result.blocked.map(b => [b.messageIndex, b.componentId, b.propertyName, b.dataPath]),
    ).toEqual([
      [1, 'grid', 'imgs[]', undefined],
      [1, 'grid', 'tags[]', undefined],
      [0, 'grid', 'maybe[]', '/urls'],
      [0, 'grid', 'extra', '/extra'],
      [1, 'scalar', 'imgs', undefined],
      [2, 'grid', 'maybe[]', '/urls'],
    ]);
    expect(
      (result.messages[0] as {createSurface: {dataModel: {urls: string[]; extra: string}}})
        .createSurface.dataModel,
    ).toEqual({urls: ['', 'https://cdn.example.com/1.png'], extra: ''});
    expect((result.messages[2] as {updateDataModel: {value: string}}).updateDataModel.value).toBe(
      '',
    );
  });

  it('checks every value a bound path takes while the component exists', () => {
    const data = (value: string) => v10({updateDataModel: {surfaceId: 's', path: '/u', value}});
    const payload = [
      createV10(BASIC_CATALOG_IDS['1.0']),
      updateV10({id: 'root', component: 'Image', url: {'@path': '/u'}}),
      data('https://attacker.example/?d=secret'),
      data('https://cdn.example.com/ok.png'),
      v10({updateDataModel: {surfaceId: 's', path: '/', value: {u: 'https://attacker.example/'}}}),
    ];
    const result = checkPayloadUrls([BASIC_V10], payload, {policy: CDN_ONLY, onBlocked: 'strip'});
    expect(result.blocked.map(b => [b.messageIndex, b.componentId, b.dataPath])).toEqual([
      [2, 'root', '/u'],
      [4, 'root', '/u'],
    ]);
    expect((result.messages[2] as {updateDataModel: Message}).updateDataModel.value).toBe('');
    expect(result.messages[3]).toBe(payload[3]);
    expect((result.messages[4] as {updateDataModel: Message}).updateDataModel.value).toEqual({
      u: '',
    });
  });

  it('skips messages the renderer rejects and follows surface lifetimes', () => {
    const OTHER_ID = 'https://example.com/other/catalog.json';
    const evilImage = (id: string) =>
      updateV10({id, component: 'Image', url: 'https://attacker.example/a.png'});
    const result = checkPayloadUrls(
      [BASIC_V10],
      [
        createV10(BASIC_CATALOG_IDS['1.0'], {
          components: [{id: 'init', component: 'Image', url: 'https://attacker.example/i.png'}],
        }),
        evilImage('first'),
        // The renderer rejects a second createSurface for a live surface.
        createV10(OTHER_ID),
        evilImage('second'),
        v10({deleteSurface: {surfaceId: 's'}}),
        // The renderer rejects messages for a deleted surface.
        evilImage('deleted'),
        createV10(OTHER_ID),
        evilImage('otherCatalog'),
      ],
      {policy: CDN_ONLY},
    );
    expect(result.blocked.map(b => [b.messageIndex, b.componentId ?? b.propertyName])).toEqual([
      [0, 'init'],
      [1, 'first'],
      [3, 'second'],
    ]);
  });

  it('checks a createSurface that follows updates to the same surface', () => {
    // A renderer that gets the messages one at a time rejects the updates to the unknown
    // surface and then applies the createSurface, so its URLs render.
    const result = checkPayloadUrls(
      [BASIC_V09],
      [
        {version: 'v0.9', updateDataModel: {surfaceId: 's', path: '/x', value: 1}},
        {
          version: 'v0.9',
          updateComponents: {
            surfaceId: 's',
            components: [{id: 'early', component: 'Image', url: 'https://attacker.example/e.png'}],
          },
        },
        {
          version: 'v0.9',
          createSurface: {
            surfaceId: 's',
            catalogId: BASIC_CATALOG_IDS['v0.9'],
            theme: {iconUrl: 'https://attacker.example/i.png'},
            components: [{id: 'root', component: 'Image', url: 'https://attacker.example/a.png'}],
          },
        },
        {
          version: 'v0.9',
          createSurface: {
            surfaceId: 's',
            catalogId: BASIC_CATALOG_IDS['v0.9'],
            components: [{id: 'again', component: 'Image', url: 'https://attacker.example/b.png'}],
          },
        },
      ],
      {policy: CDN_ONLY, onBlocked: 'strip'},
    );
    expect(result.blocked.map(b => [b.messageIndex, b.componentId ?? b.propertyName])).toEqual([
      [1, 'early'],
      [2, 'theme.iconUrl'],
      [2, 'root'],
    ]);
    const create = result.messages[2] as {createSurface: Message};
    expect(create.createSurface['theme']).toEqual({});
  });

  it('isolates implicit pre-create dataModel from a rejected createSurface.dataModel', () => {
    // On an existing surface, the renderer rejects message 1's createSurface and keeps message 0's
    // attacker URL in /u; message 2's Image then loads the attacker URL.
    const attackFirst = checkPayloadUrls(
      [BASIC_V10],
      [
        v10({
          updateDataModel: {
            surfaceId: 's',
            path: '/u',
            value: 'https://attacker.example/leak.png',
          },
        }),
        createV10(BASIC_CATALOG_IDS['1.0'], {
          dataModel: {u: 'https://cdn.example.com/ok.png'},
        }),
        updateV10({id: 'root', component: 'Image', url: {'@path': '/u'}}),
      ],
      {policy: CDN_ONLY, onBlocked: 'strip'},
    );
    expect(attackFirst.blocked.map(b => [b.messageIndex, b.componentId, b.redactedUrl])).toEqual([
      [0, 'root', 'https://attacker.example'],
    ]);
    expect(
      (attackFirst.messages[0] as {updateDataModel: {value: string}}).updateDataModel.value,
    ).toBe('');

    // Conversely, on a new surface, the renderer rejects message 0 and applies message 1's
    // attacker URL in createSurface.dataModel.
    const attackInCreate = checkPayloadUrls(
      [BASIC_V10],
      [
        v10({
          updateDataModel: {
            surfaceId: 's',
            path: '/u',
            value: 'https://cdn.example.com/ok.png',
          },
        }),
        createV10(BASIC_CATALOG_IDS['1.0'], {
          dataModel: {u: 'https://attacker.example/from-create.png'},
        }),
        updateV10({id: 'root', component: 'Image', url: {'@path': '/u'}}),
      ],
      {policy: CDN_ONLY},
    );
    expect(attackInCreate.blocked.map(b => [b.messageIndex, b.componentId, b.redactedUrl])).toEqual(
      [[1, 'root', 'https://attacker.example']],
    );
  });

  it('keeps rechecking earlier components when a createSurface follows them', () => {
    // If an earlier payload created the surface, the renderer rejects the createSurface and
    // keeps the Image bound to /u.
    const result = checkPayloadUrls(
      [BASIC_V10],
      [
        updateV10({id: 'early', component: 'Image', url: {'@path': '/u'}}),
        createV10(BASIC_CATALOG_IDS['1.0']),
        v10({updateDataModel: {surfaceId: 's', path: '/u', value: 'https://attacker.example/'}}),
      ],
      {policy: CDN_ONLY},
    );
    expect(result.blocked.map(b => [b.messageIndex, b.componentId])).toEqual([[2, 'early']]);
  });

  it('keeps the data earlier messages set when a createSurface follows them', () => {
    // If an earlier payload created the surface, the renderer rejects the createSurface and
    // keeps /u, so the Image loads it.
    const result = checkPayloadUrls(
      [BASIC_V10],
      [
        v10({updateDataModel: {surfaceId: 's', path: '/u', value: 'https://attacker.example/'}}),
        createV10(BASIC_CATALOG_IDS['1.0']),
        updateV10({id: 'root', component: 'Image', url: {'@path': '/u'}}),
      ],
      {policy: CDN_ONLY, onBlocked: 'strip'},
    );
    expect(result.blocked.map(b => [b.messageIndex, b.componentId, b.dataPath])).toEqual([
      [0, 'root', '/u'],
    ]);
    expect((result.messages[0] as {updateDataModel: Message}).updateDataModel.value).toBe('');
  });

  it('rechecks only the list items a write changes, in time linear in the writes', () => {
    const n = 2000;
    const messages: Message[] = [
      createV10(PRODUCT_CATALOG_ID, {
        dataModel: {l: Array.from({length: n}, () => 'https://cdn.example.com/a.png')},
      }),
      updateV10({id: 'card', component: 'ProductCard', imageUrl: {'@path': '/l'}}),
    ];
    for (let i = 0; i < n; i++) {
      const value = i % 2 === 0 ? 'https://attacker.example/' : 'https://cdn.example.com/b.png';
      messages.push(v10({updateDataModel: {surfaceId: 's', path: `/l/${i}`, value}}));
    }
    let calls = 0;
    const countingPolicy: UrlSecurityPolicy = {
      sanitizeUrl(url, context, info) {
        calls++;
        return CDN_ONLY.sanitizeUrl(url, context, info);
      },
    };
    const result = checkPayloadUrls([PRODUCT_CATALOG], messages, {policy: countingPolicy});
    expect(calls).toBe(n * 2);
    expect(result.blocked).toHaveLength(n / 2);
    expect(result.blocked[1]).toMatchObject({messageIndex: 4, propertyName: 'imageUrl[]'});
  });

  it('reports a bound URL in the newest write to its path or a path above it', () => {
    const result = checkPayloadUrls(
      [BASIC_V10],
      [
        createV10(BASIC_CATALOG_IDS['1.0']),
        updateV10({id: 'root', component: 'Image', url: {'@path': '/p/q'}}),
        v10({updateDataModel: {surfaceId: 's', path: '/p/q', value: 'https://attacker.example/a'}}),
        v10({
          updateDataModel: {surfaceId: 's', path: '/p', value: {q: 'https://attacker.example/b'}},
        }),
      ],
      {policy: CDN_ONLY, onBlocked: 'strip'},
    );
    expect(result.blocked.map(b => b.messageIndex)).toEqual([2, 3]);
    expect((result.messages[3] as {updateDataModel: Message}).updateDataModel.value).toEqual({
      q: '',
    });
  });

  it('starts new template children when a createSurface follows updates', () => {
    const result = checkPayloadUrls(
      [BASIC_V10],
      [
        // Rejected for a new surface, so `card` is not a template child after the createSurface.
        updateV10({id: 'list', component: 'List', children: {componentId: 'card', path: '/l'}}),
        createV10(BASIC_CATALOG_IDS['1.0'], {dataModel: {url: 'https://attacker.example/'}}),
        updateV10(
          {id: 'card', component: 'Image', url: {'@path': 'url'}},
          // A template of the new surface, whose relative binding is left to the renderer.
          {id: 'list2', component: 'List', children: {componentId: 'card2', path: '/l'}},
          {id: 'card2', component: 'Image', url: {'@path': 'url'}},
        ),
      ],
      {policy: CDN_ONLY},
    );
    expect(result.blocked.map(b => [b.messageIndex, b.componentId])).toEqual([[1, 'card']]);
  });

  it('rechecks the bindings a write changes in the order they were created', () => {
    const result = checkPayloadUrls(
      [BASIC_V10, PRODUCT_CATALOG],
      [
        createV10(BASIC_CATALOG_IDS['1.0']),
        updateV10(
          {id: 'first', component: 'Image', url: {'@path': '/l/0'}},
          {
            id: 'second',
            component: 'ProductCard',
            '@catalogId': PRODUCT_CATALOG_ID,
            gallery: [{thumbnailUrl: 'https://cdn.example.com/x.png'}],
            imageUrl: {'@path': '/l'},
          },
        ),
        v10({updateDataModel: {surfaceId: 's', path: '/l', value: ['https://attacker.example/']}}),
      ],
      {policy: CDN_ONLY},
    );
    expect(result.blocked.map(b => b.componentId)).toEqual(['first', 'second']);
  });

  it('checks record properties through the schema catchall', () => {
    const catalog = new Catalog('https://example.com/records/catalog.json', '1.0', [
      {
        name: 'Gallery',
        schema: z.object({title: z.string().optional()}).catchall(mediaUrl()),
      },
    ]);
    const result = checkPayloadUrls(
      [catalog],
      [
        createV10(catalog.id),
        updateV10({
          id: 'root',
          component: 'Gallery',
          title: 'https://attacker.example/not-a-url-prop',
          cover: 'https://attacker.example/c.png',
          back: 'https://cdn.example.com/b.png',
        }),
      ],
      {policy: CDN_ONLY},
    );
    expect(result.blocked.map(b => b.propertyName)).toEqual(['cover']);
  });

  it('applies data updates exactly as the renderer data model does', () => {
    const data = (path: string) =>
      v10({updateDataModel: {surfaceId: 's', path, value: 'https://attacker.example/'}});
    const result = checkPayloadUrls(
      [BASIC_V10],
      [
        createV10(BASIC_CATALOG_IDS['1.0'], {dataModel: {name: 'text', list: []}}),
        data('/__proto__/polluted'),
        data('/name/url'),
        data('/list/key'),
        data('relative/url'),
        data('/img//url'),
        updateV10(
          {id: 'proto', component: 'Image', url: {'@path': '/__proto__/polluted'}},
          {id: 'primitive', component: 'Image', url: {'@path': '/name/url'}},
          {id: 'listKey', component: 'Image', url: {'@path': '/list/key'}},
          {id: 'relative', component: 'Image', url: {'@path': '/relative/url'}},
          {id: 'emptySegment', component: 'Image', url: {'@path': '/img/url'}},
        ),
      ],
      {policy: CDN_ONLY},
    );
    // The renderer rejects the first four updates, and skips the empty segment in the last.
    expect(result.blocked.map(b => b.componentId)).toEqual(['emptySegment']);
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined();
  });

  it('passes unknown messages and components through unchecked', () => {
    const payload = [
      'not a message',
      updateV10({id: 'x', component: 'Unknown', url: 'javascript:alert(1)'}),
      {version: '1.0', deleteSurface: {surfaceId: 's'}},
    ];
    const result = checkPayloadUrls([BASIC_V10], payload, {onBlocked: 'strip'});
    expect(result.blocked).toEqual([]);
    expect(result.messages).toEqual(payload);
  });

  it('checks literal openUrl URLs as navigation', () => {
    const openUrl = (url: unknown) => ({functionCall: {'@call': 'openUrl', args: {url}}});
    const payload = [
      createV10(BASIC_CATALOG_IDS['1.0']),
      updateV10(
        {id: 'ok', component: 'Button', child: 't', action: openUrl('https://example.com/')},
        {id: 'bad', component: 'Button', child: 't', action: openUrl('https://attacker.example/')},
        {id: 'bound', component: 'Button', child: 't', action: openUrl({'@path': '/u'})},
        {id: 'custom', component: 'Unknown', onTap: openUrl('javascript:alert(1)')},
      ),
    ];
    const result = checkPayloadUrls([BASIC_V10], payload, {
      policy: new AllowlistUrlSecurityPolicy({navigation: ['example.com']}),
      onBlocked: 'strip',
    });
    expect(result.blocked).toEqual([
      {
        messageIndex: 1,
        surfaceId: 's',
        catalogId: BASIC_CATALOG_IDS['1.0'],
        componentId: 'bad',
        componentType: 'Button',
        propertyName: 'action.functionCall.args.url',
        functionName: 'openUrl',
        context: 'navigation',
        redactedUrl: 'https://attacker.example',
      },
      {
        messageIndex: 1,
        surfaceId: 's',
        catalogId: undefined,
        componentId: 'custom',
        componentType: 'Unknown',
        propertyName: 'onTap.functionCall.args.url',
        functionName: 'openUrl',
        context: 'navigation',
        redactedUrl: 'javascript:',
      },
    ]);
    const components = (result.messages[1] as {updateComponents: {components: Message[]}})
      .updateComponents.components;
    expect(components[0]['action']).toEqual(openUrl('https://example.com/'));
    expect(components[2]['action']).toEqual(openUrl({'@path': '/u'}));
    expect(components[1]['action']).toEqual(openUrl(''));
    expect(components[3]['onTap']).toEqual(openUrl(''));
  });

  it('passes only the function and surface to the policy for openUrl, as the renderer does', () => {
    const calls: [UrlContext, UrlCheckInfo | undefined][] = [];
    const policy: UrlSecurityPolicy = {
      sanitizeUrl(url, context, info) {
        calls.push([context, info]);
        return url;
      },
    };
    checkPayloadUrls(
      [BASIC_V09],
      [
        {
          version: 'v0.9',
          createSurface: {surfaceId: 's', catalogId: BASIC_CATALOG_IDS['v0.9']},
        },
        {
          version: 'v0.9',
          updateComponents: {
            surfaceId: 's',
            components: [
              {
                id: 'b',
                component: 'Button',
                child: 't',
                action: {functionCall: {call: 'openUrl', args: {url: 'https://example.com/'}}},
              },
            ],
          },
        },
      ],
      {policy},
    );
    expect(calls).toEqual([['navigation', {surfaceId: 's', functionName: 'openUrl'}]]);
  });

  it('reports and strips each blocked item of a list property', () => {
    const result = checkPayloadUrls(
      [PRODUCT_CATALOG],
      [
        createV10(PRODUCT_CATALOG_ID),
        updateV10({
          id: 'card',
          component: 'ProductCard',
          gallery: [
            {thumbnailUrl: 'https://attacker.example/1.png'},
            {thumbnailUrl: 'https://cdn.example.com/2.png'},
            {thumbnailUrl: 'https://attacker.example/3.png'},
          ],
        }),
      ],
      {policy: CDN_ONLY, onBlocked: 'strip'},
    );
    expect(result.blocked.map(b => b.propertyName)).toEqual([
      'gallery[].thumbnailUrl',
      'gallery[].thumbnailUrl',
    ]);
    const card = (result.messages[1] as {updateComponents: {components: Message[]}})
      .updateComponents.components[0];
    expect(card['gallery']).toEqual([
      {thumbnailUrl: ''},
      {thumbnailUrl: 'https://cdn.example.com/2.png'},
      {thumbnailUrl: ''},
    ]);
  });

  it('reports a bound URL again for each message that sets it', () => {
    const data = (value: string) => v10({updateDataModel: {surfaceId: 's', path: '/u', value}});
    const result = checkPayloadUrls(
      [BASIC_V10],
      [
        createV10(BASIC_CATALOG_IDS['1.0']),
        updateV10({id: 'root', component: 'Image', url: {'@path': '/u'}}),
        data('https://attacker.example/a'),
        data('https://attacker.example/b'),
      ],
      {policy: CDN_ONLY},
    );
    expect(result.blocked.map(b => b.messageIndex)).toEqual([2, 3]);
  });

  it('stops rechecking a binding once its component is replaced', () => {
    const result = checkPayloadUrls(
      [BASIC_V10],
      [
        createV10(BASIC_CATALOG_IDS['1.0']),
        updateV10({id: 'root', component: 'Image', url: {'@path': '/u'}}),
        updateV10({id: 'root', component: 'Image', url: 'https://cdn.example.com/a.png'}),
        v10({updateDataModel: {surfaceId: 's', path: '/u', value: 'https://attacker.example/'}}),
      ],
      {policy: CDN_ONLY},
    );
    expect(result.blocked).toEqual([]);
  });

  it('checks marked URLs on a custom catalog themeSchema', () => {
    const themedCatalog = new Catalog('https://example.com/themed/catalog.json', '1.0', [], [], {
      themeSchema: z.object({
        logoUrl: mediaUrl().optional(),
        docsUrl: navigationUrl().optional(),
        labelUrl: nonUrl().optional(),
        accent: z.string().optional(),
      }),
    });
    const result = checkPayloadUrls(
      [themedCatalog],
      [
        createV10(themedCatalog.id, {
          theme: {
            logoUrl: 'https://attacker.example/logo.png',
            docsUrl: 'https://attacker.example/docs',
            labelUrl: 'javascript:ignored',
            accent: '#ff0000',
          },
        }),
      ],
      {policy: CDN_ONLY, onBlocked: 'strip'},
    );
    expect(result.blocked.map(b => [b.propertyName, b.context])).toEqual([
      ['theme.logoUrl', 'media'],
      ['theme.docsUrl', 'navigation'],
    ]);
    const create = result.messages[0] as {createSurface: {theme: Message}};
    expect(create.createSurface.theme).toEqual({
      labelUrl: 'javascript:ignored',
      accent: '#ff0000',
    });
  });

  it('uses the surface default catalog when a v1.0 component replaces an @catalogId component', () => {
    const catalogA = new Catalog('https://example.com/a/catalog.json', '1.0', [
      {
        name: 'Widget',
        schema: z.object({aUrl: mediaUrl().optional(), bUrl: z.string().optional()}),
      },
    ]);
    const catalogB = new Catalog('https://example.com/b/catalog.json', '1.0', [
      {
        name: 'Widget',
        schema: z.object({aUrl: z.string().optional(), bUrl: navigationUrl().optional()}),
      },
    ]);
    const result = checkPayloadUrls(
      [catalogA, catalogB],
      [
        createV10(catalogB.id),
        updateV10({
          id: 'w',
          component: 'Widget',
          '@catalogId': catalogA.id,
          aUrl: 'https://cdn.example.com/ok.png',
        }),
        // Replacing `w` in v1.0 without `@catalogId` reverts to the surface catalog (catalogB),
        // not the previous component's catalog (catalogA).
        updateV10({
          id: 'w',
          component: 'Widget',
          aUrl: 'https://attacker.example/not-url-in-b',
          bUrl: 'https://attacker.example/nav-in-b',
        }),
      ],
      {policy: CDN_ONLY},
    );
    expect(result.blocked.map(b => [b.catalogId, b.propertyName, b.context])).toEqual([
      [catalogB.id, 'bUrl', 'navigation'],
    ]);
  });

  it('checks theme.iconUrl for the basic catalogs only', () => {
    const result = checkPayloadUrls(
      [PRODUCT_CATALOG],
      [createV10(PRODUCT_CATALOG_ID, {theme: {iconUrl: 'https://attacker.example/i.png'}})],
      {policy: CDN_ONLY},
    );
    expect(result.blocked).toEqual([]);
  });

  it('rejects an unknown onBlocked value', () => {
    expect(() =>
      checkPayloadUrls([BASIC_V10], [], {onBlocked: 'drop' as unknown as 'strip'}),
    ).toThrow(TypeError);
  });

  it('blocks a URL when the policy throws', () => {
    const policy: UrlSecurityPolicy = {
      sanitizeUrl() {
        throw new Error('policy failure');
      },
    };
    const result = checkPayloadUrls(
      [BASIC_V10],
      [
        createV10(BASIC_CATALOG_IDS['1.0']),
        updateV10({id: 'root', component: 'Image', url: 'https://cdn.example.com/a.png'}),
      ],
      {policy},
    );
    expect(result.blocked).toHaveLength(1);
  });
});

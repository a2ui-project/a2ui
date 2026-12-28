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

import {A2uiCatalogError} from '../errors.js';
import {basicCatalog as v10BasicCatalog} from '../catalogs/basic/v1/catalog.js';
import {
  Catalog,
  embedUrl,
  mediaUrl,
  navigationUrl,
  nonUrl,
  spec,
  URL_CONTEXT_KEYWORD,
  type ComponentApi,
} from '../index.js';
import {exclusiveUnion} from '../catalog/exclusive_union.js';
import {getSpecAnnotation} from '../catalog/spec_annotations.js';
import {basicCatalog as v09BasicCatalog} from '../v0_9/basic_catalog/catalog.js';
import {DynamicStringSchema as V09DynamicStringSchema} from '../v0_9/schema/common-types.js';
import {scrapeUrlFilter} from './url_filter.js';

const CATALOG_ID = 'https://example.com/product/catalog.json';

const ProductCardApi = {
  name: 'ProductCard',
  schema: z.object({
    title: V09DynamicStringSchema,
    imageUrl: mediaUrl('Product photo.'),
    productPageUrl: navigationUrl().describe('Opened when the card is tapped.'),
    previewUrl: embedUrl().optional(),
    gallery: z.array(z.object({imageUrl: mediaUrl()})).optional(),
  }),
} satisfies ComponentApi;

function properties(doc: Record<string, any>, component: string): Record<string, any> {
  return doc['components'][component]['properties'];
}

describe('URL schema helpers', () => {
  it('mark the schema with its URL context through describe and optional', () => {
    assert.strictEqual(scrapeUrlFilter(mediaUrl())?.scalar, 'media');
    assert.strictEqual(scrapeUrlFilter(navigationUrl().describe('x'))?.scalar, 'navigation');
    assert.strictEqual(scrapeUrlFilter(embedUrl().optional())?.scalar, 'embed');
    assert.strictEqual(scrapeUrlFilter(mediaUrl({base: V09DynamicStringSchema}))?.scalar, 'media');
    assert.strictEqual(scrapeUrlFilter(nonUrl('Not a URL'))?.scalar, 'none');
    assert.strictEqual(scrapeUrlFilter(mediaUrl().or(z.null()))?.scalar, 'media');
    assert.strictEqual(
      scrapeUrlFilter(exclusiveUnion([mediaUrl({base: z.string()}), z.null()]))?.scalar,
      'media',
    );
  });

  it('keep the DynamicString reference when described with plain prose', () => {
    assert.strictEqual(
      mediaUrl().describe('Product photo.').description,
      'REF:#/$defs/DynamicString|Product photo.',
    );
    assert.strictEqual(
      mediaUrl('Product photo.').description,
      'REF:#/$defs/DynamicString|Product photo.',
    );
  });

  it('keep the DynamicString reference when the description is cleared', () => {
    const schema = mediaUrl('Product photo.').describe(undefined as unknown as string);
    assert.strictEqual(schema.description, 'REF:#/$defs/DynamicString');
    assert.strictEqual(scrapeUrlFilter(schema)?.scalar, 'media');
  });

  it('validate exactly as the base schema does', () => {
    const schema = mediaUrl();
    assert.ok(schema.safeParse('https://example.com/a.png').success);
    assert.ok(schema.safeParse({'@path': '/photo'}).success);
    assert.ok(!schema.safeParse(42).success);
  });

  it('leave the shared base schema unmarked', () => {
    mediaUrl({base: V09DynamicStringSchema});
    assert.strictEqual(scrapeUrlFilter(V09DynamicStringSchema)?.scalar, undefined);
  });

  it('record the URL context in the URL filter tree, including nested props', () => {
    const tree = scrapeUrlFilter(ProductCardApi.schema);
    assert.ok(tree?.object);
    assert.strictEqual(tree.object.shape['imageUrl']?.scalar, 'media');
    assert.strictEqual(tree.object.shape['productPageUrl']?.scalar, 'navigation');
    assert.strictEqual(tree.object.shape['previewUrl']?.scalar, 'embed');
    assert.strictEqual(tree.object.shape['title'], undefined);
    const gallery = tree.object.shape['gallery'];
    assert.ok(gallery?.arrayElement?.object);
    assert.strictEqual(gallery.arrayElement.object.shape['imageUrl']?.scalar, 'media');
  });
});

describe('x-a2ui-url-context in catalog documents', () => {
  it('is written next to the $ref of a component defined from its Zod schema', () => {
    const doc = new Catalog(CATALOG_ID, '0.9', [ProductCardApi]).toJson();
    const props = properties(doc, 'ProductCard');
    assert.deepStrictEqual(props['imageUrl'], {
      $ref: 'common_types.json#/$defs/DynamicString',
      [URL_CONTEXT_KEYWORD]: 'media',
      description: 'Product photo.',
    });
    assert.strictEqual(props['productPageUrl'][URL_CONTEXT_KEYWORD], 'navigation');
    assert.strictEqual(props['previewUrl'][URL_CONTEXT_KEYWORD], 'embed');
    assert.strictEqual(props['title'][URL_CONTEXT_KEYWORD], undefined);
    assert.strictEqual(
      props['gallery']['items']['properties']['imageUrl'][URL_CONTEXT_KEYWORD],
      'media',
    );
  });

  it('is written for a component in the specification layout', () => {
    const api = {
      name: 'Banner',
      schema: spec(z.object({src: mediaUrl('Banner image.')}).strict(), {mixins: []}),
    } satisfies ComponentApi;
    const doc = new Catalog(CATALOG_ID, '1.0', [api]).toJson();
    assert.deepStrictEqual(properties(doc, 'Banner')['src'], {
      $ref: 'common_types.json#/$defs/DynamicString',
      [URL_CONTEXT_KEYWORD]: 'media',
      description: 'Banner image.',
    });
  });

  it('is read back by the loader, so JSON-defined catalogs keep their URL props', () => {
    const doc = new Catalog(CATALOG_ID, '0.9', [ProductCardApi]).toJson();
    const loaded = Catalog.fromJson(doc);
    const schema = loaded.components.get('ProductCard')!.schema;
    const tree = scrapeUrlFilter(schema);
    assert.ok(tree?.object);
    assert.strictEqual(tree.object.shape['imageUrl']?.scalar, 'media');
    assert.strictEqual(tree.object.shape['productPageUrl']?.scalar, 'navigation');
    assert.strictEqual(tree.object.shape['title'], undefined);
    const gallery = tree.object.shape['gallery'];
    assert.ok(gallery?.arrayElement?.object);
    assert.strictEqual(gallery.arrayElement.object.shape['imageUrl']?.scalar, 'media');
    assert.deepStrictEqual(loaded.toJson(), doc);
  });

  it('reads `none` as an explicit statement that a property is not a URL', () => {
    const loaded = Catalog.fromJson({
      catalogId: CATALOG_ID,
      protocolVersion: '1.0',
      components: {
        Link: {
          type: 'object',
          properties: {
            component: {const: 'Link'},
            urlLabel: {
              $ref: 'common_types.json#/$defs/DynamicString',
              [URL_CONTEXT_KEYWORD]: 'none',
            },
          },
          required: ['component'],
        },
      },
    });
    const tree = scrapeUrlFilter(loaded.components.get('Link')!.schema);
    assert.ok(tree?.object);
    assert.strictEqual(tree.object.shape['urlLabel']?.scalar, 'none');
  });

  it('preserves $ref when .describe() is called after .optional()', () => {
    const api = {
      name: 'OptBanner',
      schema: z.object({src: mediaUrl().optional().describe('Optional banner.')}),
    } satisfies ComponentApi;
    const doc = new Catalog(CATALOG_ID, '0.9', [api]).toJson();
    assert.deepStrictEqual(properties(doc, 'OptBanner')['src'], {
      $ref: 'common_types.json#/$defs/DynamicString',
      [URL_CONTEXT_KEYWORD]: 'media',
      description: 'Optional banner.',
    });
  });

  it('preserves x-a2ui-url-context on exclusiveUnion and spec fallbackJson composites', () => {
    const api = {
      name: 'Composite',
      schema: spec(
        z
          .object({
            oneOfUrl: mediaUrl({base: exclusiveUnion([z.string(), z.array(z.string())])}),
            inter: z.object({a: mediaUrl({base: z.string()})}).and(z.object({b: z.string()})),
          })
          .strict(),
        {mixins: []},
      ),
    } satisfies ComponentApi;
    const doc = new Catalog(CATALOG_ID, '1.0', [api]).toJson();
    const props = properties(doc, 'Composite');
    assert.strictEqual(props['oneOfUrl'][URL_CONTEXT_KEYWORD], 'media');
    const serialized = JSON.stringify(props['inter']);
    assert.ok(serialized.includes(`"${URL_CONTEXT_KEYWORD}":"media"`), serialized);
  });

  it('is written into the basic catalog documents', () => {
    const componentProps = (doc: Record<string, any>, name: string): Record<string, any> => {
      const comp = doc['components'][name];
      if (comp['properties']) return comp['properties'];
      const own = (comp['allOf'] as Array<Record<string, any>>).find(
        branch => branch['properties'],
      );
      return own!['properties'];
    };
    for (const catalog of [v09BasicCatalog, v10BasicCatalog]) {
      const doc = catalog.toJson() as Record<string, any>;
      assert.strictEqual(
        componentProps(doc, 'Image')['url'][URL_CONTEXT_KEYWORD],
        'media',
        catalog.id,
      );
      assert.strictEqual(
        componentProps(doc, 'Video')['url'][URL_CONTEXT_KEYWORD],
        'media',
        catalog.id,
      );
      assert.strictEqual(
        componentProps(doc, 'AudioPlayer')['url'][URL_CONTEXT_KEYWORD],
        'media',
        catalog.id,
      );
    }
  });
});

describe('basic catalog URL marks', () => {
  it('are present on generated v0.9 and v1.0 schemas', () => {
    const expectedV09 = {
      Image: {url: 'media'},
      Video: {url: 'media'},
      AudioPlayer: {url: 'media'},
    };
    const expectedV10 = {
      Image: {url: 'media'},
      Video: {url: 'media', posterUrl: 'media'},
      AudioPlayer: {url: 'media'},
    };
    for (const [catalog, expected] of [
      [v09BasicCatalog, expectedV09],
      [v10BasicCatalog, expectedV10],
    ] as const) {
      const marked: Record<string, Record<string, string>> = {};
      for (const [type, api] of catalog.components) {
        const shape = (api.schema as z.AnyZodObject).shape as Record<string, z.ZodTypeAny>;
        for (const [property, schema] of Object.entries(shape ?? {})) {
          const context = scrapeUrlFilter(schema)?.scalar;
          if (context !== undefined) (marked[type] ??= {})[property] = context;
        }
      }
      assert.deepStrictEqual(marked, expected, catalog.id);
    }
  });

  it('preserves null and x-a2ui-url-context on nullable() schemas across toJson and fromJson', () => {
    const api = {
      name: 'NullablePhoto',
      schema: z.object({
        src: mediaUrl().nullable(),
        descSrc: mediaUrl().nullable().describe('Optional nullable photo.'),
        unmarkedRef: V09DynamicStringSchema.nullable().describe('Nullable unmarked ref.'),
      }),
    } satisfies ComponentApi;
    const doc = new Catalog(CATALOG_ID, '1.0', [api]).toJson();
    const reloaded = Catalog.fromJson(doc, '1.0');
    const reloadedApi = reloaded.components.get('NullablePhoto')!;
    assert.strictEqual(
      scrapeUrlFilter((reloadedApi.schema as z.AnyZodObject).shape['src'])?.scalar,
      'media',
    );
    assert.strictEqual(
      scrapeUrlFilter((reloadedApi.schema as z.AnyZodObject).shape['descSrc'])?.scalar,
      'media',
    );
    assert.ok(reloadedApi.schema.safeParse({src: null, descSrc: null, unmarkedRef: null}).success);
  });

  it('preserves stricter marks and existing spec() keywords across layering and describe()', () => {
    assert.strictEqual(
      scrapeUrlFilter(nonUrl({base: embedUrl()}).describe('desc'))?.scalar,
      'embed',
    );
    assert.strictEqual(
      scrapeUrlFilter(mediaUrl({base: embedUrl()}).describe('desc'))?.scalar,
      'embed',
    );
    const annotatedBase = spec(z.string(), {
      keywords: {format: 'uri', [URL_CONTEXT_KEYWORD]: 'embed'},
    });
    const layered = mediaUrl({base: annotatedBase});
    assert.strictEqual(scrapeUrlFilter(layered)?.scalar, 'embed');
    assert.strictEqual(getSpecAnnotation(layered)?.keywords?.['format'], 'uri');
    const api = {
      name: 'Layered',
      schema: spec(z.object({u: layered}).strict(), {mixins: []}),
    } satisfies ComponentApi;
    const doc = new Catalog(CATALOG_ID, '1.0', [api]).toJson();
    assert.strictEqual(properties(doc, 'Layered')['u']['format'], 'uri');
    assert.strictEqual(properties(doc, 'Layered')['u'][URL_CONTEXT_KEYWORD], 'embed');
  });

  it('preserves nullable/nullish/optional marks across SpecShaper and container round-trips without REF leaks', () => {
    const specApi = {
      name: 'SpecNullable',
      schema: spec(
        z
          .object({
            a: mediaUrl().nullable(),
            b: mediaUrl().nullish(),
            c: mediaUrl().nullable().describe('hero'),
            d: exclusiveUnion([mediaUrl(), z.number()]),
          })
          .strict(),
        {mixins: []},
      ),
    } satisfies ComponentApi;
    const containerApi = {
      name: 'ContainerOptional',
      schema: z.object({
        arrOpt: z.array(mediaUrl().optional()),
        arrNullish: z.array(mediaUrl().nullish()),
        recOpt: z.record(mediaUrl().optional()),
        recNullish: z.record(mediaUrl().nullish()),
      }),
    } satisfies ComponentApi;
    const doc = new Catalog(CATALOG_ID, '1.0', [specApi, containerApi]).toJson();
    const rawJson = JSON.stringify(doc);
    assert.ok(!rawJson.includes('REF:'), `leaked REF marker in ${rawJson}`);
    const reloaded = Catalog.fromJson(doc, '1.0');
    const reloadedSpec = reloaded.components.get('SpecNullable')!;
    const specShape = (reloadedSpec.schema as z.AnyZodObject).shape;
    assert.strictEqual(scrapeUrlFilter(specShape['a'])?.scalar, 'media');
    assert.strictEqual(scrapeUrlFilter(specShape['b'])?.scalar, 'media');
    assert.strictEqual(scrapeUrlFilter(specShape['c'])?.scalar, 'media');
    assert.strictEqual(scrapeUrlFilter(specShape['d'])?.scalar, 'media');
    assert.ok(reloadedSpec.schema.safeParse({a: null, b: null, c: null, d: 1}).success);

    const reloadedContainer = reloaded.components.get('ContainerOptional')!;
    const contShape = (reloadedContainer.schema as z.AnyZodObject).shape;
    assert.strictEqual(
      scrapeUrlFilter((contShape['arrOpt'] as z.ZodArray<z.ZodTypeAny>).element)?.scalar,
      'media',
    );
    assert.strictEqual(
      scrapeUrlFilter((contShape['arrNullish'] as z.ZodArray<z.ZodTypeAny>).element)?.scalar,
      'media',
    );
    assert.strictEqual(
      scrapeUrlFilter((contShape['recOpt']._def as {valueType: z.ZodTypeAny}).valueType)?.scalar,
      'media',
    );
    assert.strictEqual(
      scrapeUrlFilter((contShape['recNullish']._def as {valueType: z.ZodTypeAny}).valueType)
        ?.scalar,
      'media',
    );
  });

  it('preserves unknown x-a2ui-url-context strings across mediaUrl({base, description})', () => {
    const badBase = spec(z.string(), {keywords: {[URL_CONTEXT_KEYWORD]: 'INVALID'}});
    const described = mediaUrl({base: badBase, description: 'Photo'});
    assert.strictEqual(getSpecAnnotation(described)?.keywords?.[URL_CONTEXT_KEYWORD], 'INVALID');
  });

  it('rejects marked root catchall, record, and union component schemas and upgrades v0.9 basicCatalog cleanly', () => {
    assert.throws(
      () =>
        new Catalog('https://example.com/root-catchall', '1.0', [
          {name: 'C', schema: z.object({title: z.string()}).catchall(mediaUrl())},
        ]),
      A2uiCatalogError,
    );
    assert.throws(
      () =>
        new Catalog('https://example.com/root-record', '1.0', [
          {name: 'C', schema: z.record(mediaUrl())},
        ]),
      A2uiCatalogError,
    );
    assert.throws(
      () =>
        new Catalog('https://example.com/root-union', '1.0', [
          {
            name: 'C',
            schema: z.union([
              z.object({kind: z.literal('img'), url: mediaUrl()}),
              z.object({kind: z.literal('txt'), text: z.string()}),
            ]),
          },
        ]),
      A2uiCatalogError,
    );

    const upgraded = v09BasicCatalog.copyWith({protocolVersion: '1.0'});
    assert.strictEqual(upgraded.protocolVersion, '1.0');

    const defaultNullApi = {
      name: 'DefaultNull',
      schema: z.object({
        src: mediaUrl({base: z.string().min(1)})
          .optional()
          .nullable()
          .default(null),
      }),
    } satisfies ComponentApi;
    const reloaded = Catalog.fromJson(
      new Catalog('https://example.com/default-null', '1.0', [defaultNullApi]).toJson(),
      '1.0',
    );
    const filter = scrapeUrlFilter(reloaded.components.get('DefaultNull')!.schema);
    assert.deepStrictEqual(filter?.object?.shape['src'], {scalar: 'media'});
  });
});

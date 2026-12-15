// Copyright 2024 Google LLC
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     https://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import 'package:a2ui_core/a2ui_core.dart';
import 'package:json_schema_builder/json_schema_builder.dart';
import 'package:test/test.dart';

/// Completes after the microtask that delivers errors and warnings.
Future<void> _flush() => Future<void>.delayed(Duration.zero);

const String _productCatalogId = 'https://example.com/catalogs/product.json';

/// A v1.0 catalog with a `ProductCard` whose URL props use [UrlSchema].
Catalog<ComponentApi, FunctionImplementation> _productCatalog() =>
    Catalog<ComponentApi, FunctionImplementation>(
      id: _productCatalogId,
      protocolVersion: A2uiProtocolVersion.v1_0,
      components: [
        ComponentApi(
          name: 'ProductCard',
          schema: Schema.object(
            properties: {
              'component': Schema.fromMap({'const': 'ProductCard'}),
              'title': CommonSchemasV1.dynamicString,
              'imageUrl': UrlSchema.media(description: 'Product photo.'),
              'pageUrl': UrlSchema.navigation(),
              'tileUrl': CommonSchemasV1.dynamicString,
            },
            required: ['component'],
          ),
        ),
      ],
    );

/// Resolves the props of component [id] on [surface].
Map<String, Object?> _props(SurfaceModel<ComponentApi> surface, String id) {
  final ComponentModel model = surface.componentsModel.get(id)!;
  final binder = GenericBinder(
    ComponentContext(surface, model),
    surface.resolveCatalog(model.catalog).components[model.type]!.schema,
  );
  addTearDown(binder.dispose);
  return {
    for (final MapEntry<String, dynamic> entry
        in binder.resolvedProps.value.entries)
      entry.key: entry.value is ResolvedBinding
          ? (entry.value as ResolvedBinding).value
          : entry.value,
  };
}

void main() {
  group('baseline', () {
    test('blocks http(s) URLs with a port above 65535', () {
      final surface = SurfaceModel<ComponentApi>('s');
      addTearDown(surface.dispose);
      expect(
        surface.sanitizeUrl(
          'https://cdn.example.com:65535/a.png',
          UrlContext.media,
        ),
        'https://cdn.example.com:65535/a.png',
      );
      expect(
        surface.sanitizeUrl(
          'https://cdn.example.com:65536/a.png',
          UrlContext.media,
        ),
        isNull,
      );
    });

    test('reads hosts after decoding them and dropping a trailing dot', () {
      const policy = PermissiveUrlSecurityPolicy();
      for (final url in [
        'https://127.1./a.png',
        'https://%31%32%37.1/a.png',
        'https://127%2E1/a.png',
        'HTTPS://0X7F.0.0.1/a.png',
        'https://0x/a.png',
        'https://1.2.3.04/a.png',
        'https://[v1.x]/a.png',
        'https://cdn.example.com:99999999999999999999/a.png',
        'https://cdn.example.com:8080\u00a0/a.png',
        'https://cdn.example.com:80\ufeff/a.png',
        'https://cdn.example.com:+80/a.png',
        'https://bad%ZZhost/a.png',
        'https://a%25b.example/a.png',
        'https://a%40b.example/a.png',
        'https://a%00b.example/a.png',
        'https://a%C3.example/a.png',
        'https://[fe80::1%25eth0]/a.png',
        'https://fa%C3%9F.de/a.png',
        'https://fa\u00df.de/a.png',
        'https://\u{1D7CF}\u{1D7D0}\u{1D7D5}.\u{1D7CF}/a.png',
        'https://1\u24881/a.png',
      ]) {
        expect(policy.sanitizeUrl(url, UrlContext.media), isNull, reason: url);
      }
      for (final url in [
        'https://127.0.0.1./a.png',
        'https://a.1b/a.png',
        'https://[::1]/a.png',
        'https://fass%2Ede/a.png',
      ]) {
        expect(policy.sanitizeUrl(url, UrlContext.media), url, reason: url);
      }
    });
  });

  group('AllowlistUrlSecurityPolicy', () {
    test('compares IPv6 addresses with their ports', () {
      final policy = AllowlistUrlSecurityPolicy(
        media: ['[::1]:8080', '[FE80::1]', '[::ffff:7f00:1]'],
      );
      String? check(String url) => policy.sanitizeUrl(url, UrlContext.media);

      expect(check('https://[0::1]:8080/a.png'), 'https://[0::1]:8080/a.png');
      expect(check('https://[::1]/a.png'), isNull);
      expect(check('https://[fe80:0::1]/a.png'), 'https://[fe80:0::1]/a.png');
      expect(
        check('https://[::ffff:127.0.0.1]/a.png'),
        'https://[::ffff:127.0.0.1]/a.png',
      );
    });

    test('never matches a non-ASCII host', () {
      final policy = AllowlistUrlSecurityPolicy(
        media: ['xn--fa-hia.de', 'fass.de'],
      );

      expect(
        policy.sanitizeUrl('https://fa\u00df.de/', UrlContext.media),
        isNull,
      );
      expect(
        policy.sanitizeUrl('https://b%C3%BCcher.example/', UrlContext.media),
        isNull,
      );
      expect(
        policy.sanitizeUrl('https://xn--fa-hia.de/', UrlContext.media),
        'https://xn--fa-hia.de/',
      );
      expect(
        policy.sanitizeUrl('https://fass%2Ede/', UrlContext.media),
        'https://fass%2Ede/',
      );
    });

    test('rejects numeric host entries the baseline blocks', () {
      for (final entry in ['127.1', '0x7f.0.0.1', '256.0.0.1:8080', '*.0x10']) {
        expect(
          () => AllowlistUrlSecurityPolicy(media: [entry]),
          throwsArgumentError,
          reason: entry,
        );
      }
      expect(
        AllowlistUrlSecurityPolicy(media: ['127.0.0.1:8080', '[::1]'])
            .sanitizeUrl('https://127.0.0.1:8080/', UrlContext.media),
        'https://127.0.0.1:8080/',
      );
    });

    test('rejects non-ASCII host entries', () {
      for (final entry in ['fa\u00df.de', 'fa%c3%9f.de', '*.b\u00fccher.de']) {
        expect(
          () => AllowlistUrlSecurityPolicy(media: [entry]),
          throwsA(
            isA<ArgumentError>().having(
              (e) => e.message,
              'message',
              contains('punycode'),
            ),
          ),
          reason: entry,
        );
      }
    });

    test('rejects host entries that are not hosts', () {
      for (final entry in [
        'https://cdn.example.com',
        'a/b',
        '*',
        'a@b',
        '',
        '.example.com',
        '*.[::1]',
        '*.1.2.3.4',
        '[v1.x]',
        'example.com:99999',
        'example.com:99999999999999999999',
        'example.com:+80',
        'example.com:-1',
        '[::1%25eth0]',
        'a%41.example',
      ]) {
        expect(
          () => AllowlistUrlSecurityPolicy(media: [entry]),
          throwsArgumentError,
          reason: entry,
        );
      }
    });

    test('rejects entries with empty labels, trailing dots, or bad ports', () {
      for (final entry in [
        'a..b',
        'example.com.',
        'example.com.:443',
        'example.com:',
        'example.com:080',
        '*.com',
      ]) {
        expect(
          () => AllowlistUrlSecurityPolicy(media: [entry]),
          throwsArgumentError,
          reason: entry,
        );
      }
      expect(
        applyUrlSecurityPolicy(
          const PermissiveUrlSecurityPolicy(),
          'https://a..b/x.png',
          UrlContext.media,
        ),
        isNull,
      );
      expect(
        applyUrlSecurityPolicy(
          const PermissiveUrlSecurityPolicy(),
          '\u00a0javascript:alert(1)',
          UrlContext.navigation,
        ),
        isNull,
      );
      expect(
        applyUrlSecurityPolicy(
          const PermissiveUrlSecurityPolicy(),
          'data:image/png;base64',
          UrlContext.media,
        ),
        isNull,
      );
      expect(redactUrl('data:token/SECRET'), 'data:');
      expect(
        UrlSchema.embed().value[urlContextKeyword],
        UrlContext.embed.jsonValue,
      );
    });

    test('checks what the rewrite hook returns with the baseline', () {
      final policy = AllowlistUrlSecurityPolicy(
        media: ['cdn.example.com'],
        rewrite: {UrlContext.media: (_, _, _) => 'javascript:alert(1)'},
      );

      expect(
        policy.sanitizeUrl('https://cdn.example.com/a.png', UrlContext.media),
        isNull,
      );
    });

    test('passes the context and info to the rewrite hook', () {
      final seen = <(UrlContext, UrlCheckInfo?)>[];
      final policy = AllowlistUrlSecurityPolicy(
        media: ['a.example'],
        rewrite: {
          UrlContext.media: (url, context, info) {
            seen.add((context, info));
            return url;
          },
        },
      );
      const info = UrlCheckInfo(propertyName: 'url');
      policy.sanitizeUrl(
        'https://a.example/x.png',
        UrlContext.media,
        info: info,
      );
      expect(seen, [(UrlContext.media, info)]);
    });

    test('requires https by default and allows http only via allowHttp', () {
      final httpsOnly = AllowlistUrlSecurityPolicy(media: ['cdn.example.com']);
      expect(
        httpsOnly.sanitizeUrl('http://cdn.example.com/a.png', UrlContext.media),
        isNull,
      );
      final withHttp = AllowlistUrlSecurityPolicy(
        media: ['cdn.example.com'],
        allowHttp: {UrlContext.media},
      );
      expect(
        withHttp.sanitizeUrl('http://cdn.example.com/a.png', UrlContext.media),
        'http://cdn.example.com/a.png',
      );
    });

    test('blocks omitted contexts by default (fail-closed)', () {
      final mediaOnly = AllowlistUrlSecurityPolicy(media: ['cdn.example.com']);
      expect(
        mediaOnly.sanitizeUrl(
          'https://anywhere.example/',
          UrlContext.navigation,
        ),
        isNull,
      );
      expect(mediaOnly.sanitizeUrl('/page', UrlContext.navigation), isNull);
      expect(
        mediaOnly.sanitizeUrl('mailto:a@example.org', UrlContext.navigation),
        'mailto:a@example.org',
      );
    });
  });

  group('SurfaceModel.sanitizeUrl', () {
    test('defaults to the permissive policy', () {
      final surface = SurfaceModel<ComponentApi>('s');
      addTearDown(surface.dispose);
      expect(surface.urlSecurityPolicy, isA<PermissiveUrlSecurityPolicy>());
      expect(
        surface.sanitizeUrl('https://any.example/a.png', UrlContext.media),
        'https://any.example/a.png',
      );
      expect(
        surface.sanitizeUrl('javascript:x', UrlContext.navigation),
        isNull,
      );
    });

    test('asks a subclass of the permissive policy', () {
      final surface = SurfaceModel<ComponentApi>(
        's',
        urlSecurityPolicy: _NoMediaPolicy(),
      );
      addTearDown(surface.dispose);
      expect(
        surface.sanitizeUrl('https://a.example/a.png', UrlContext.media),
        isNull,
      );
      expect(
        surface.sanitizeUrl('https://a.example/', UrlContext.navigation),
        'https://a.example/',
      );
    });

    test('blocks a URL when the policy throws', () {
      final surface = SurfaceModel<ComponentApi>(
        's',
        urlSecurityPolicy: _ThrowingPolicy(),
      );
      addTearDown(surface.dispose);
      expect(
        surface.sanitizeUrl('https://a.example/', UrlContext.media),
        isNull,
      );
    });

    test('reports a blocked URL once, redacted', () async {
      final surface = SurfaceModel<ComponentApi>(
        's',
        urlSecurityPolicy: AllowlistUrlSecurityPolicy(media: []),
      );
      addTearDown(surface.dispose);
      final warnings = <A2uiWarning>[];
      surface.onWarning.subscribe(warnings.add);
      const info = UrlCheckInfo(componentId: 'img', propertyName: 'url');
      const url = 'https://evil.example:8443/collect?d=secret#frag';
      surface.sanitizeUrl(url, UrlContext.media, info: info);
      surface.sanitizeUrl(url, UrlContext.media, info: info);
      await _flush();

      expect(warnings, hasLength(1));
      final A2uiWarning warning = warnings.single;
      expect(warning.code, 'URL_BLOCKED');
      expect(warning.surfaceId, 's');
      expect(warning.message, isNot(contains('secret')));
      expect(warning.details, {
        'surfaceId': 's',
        'componentId': 'img',
        'propertyName': 'url',
        'redactedUrl': 'https://evil.example:8443',
        'context': 'media',
      });
    });

    test('redacts IPv6 hosts in brackets, as browsers write them', () async {
      final surface = SurfaceModel<ComponentApi>(
        's',
        urlSecurityPolicy: AllowlistUrlSecurityPolicy(media: []),
      );
      addTearDown(surface.dispose);
      final warnings = <A2uiWarning>[];
      surface.onWarning.subscribe(warnings.add);
      for (final url in [
        'http://[::1]:8080/a?d=secret',
        'http://[0:0::1]/a',
        'http://[2001:DB8:0:0:1:0:0:1]/a',
        'http://[::ffff:127.0.0.1]/a',
      ]) {
        surface.sanitizeUrl(url, UrlContext.media);
      }
      await _flush();
      expect(warnings.map((w) => w.details?['redactedUrl']), [
        'http://[::1]:8080',
        'http://[::1]',
        'http://[2001:db8::1:0:0:1]',
        'http://[::ffff:7f00:1]',
      ]);
    });

    test('redacts data, relative and host-less URLs', () async {
      final surface = SurfaceModel<ComponentApi>('s');
      addTearDown(surface.dispose);
      final redacted = <Object?>[];
      surface.onWarning.subscribe(
        (w) => redacted.add(w.details!['redactedUrl']),
      );
      surface.sanitizeUrl('data:text/html;base64,PHA+', UrlContext.media);
      surface.sanitizeUrl('/a?d=secret', UrlContext.embed);
      surface.sanitizeUrl('https:evil.example/?d=secret', UrlContext.media);
      surface.sanitizeUrl('javascript:alert(1)', UrlContext.navigation);
      await _flush();
      expect(redacted, ['data:text/html', 'relative', 'https:', 'javascript:']);
    });
  });

  group('contexts', () {
    test('a DataContext without a sanitizer applies the baseline', () {
      final context = DataContext(DataModel(), (_, _, _) => null, '/');
      expect(
        context.sanitizeUrl('https://a.example/', UrlContext.embed),
        'https://a.example/',
      );
      expect(context.sanitizeUrl('/x', UrlContext.embed), isNull);
    });

    test('ComponentContext.sanitizeUrl fills in where the URL comes from', () {
      final infos = <UrlCheckInfo?>[];
      final surface = SurfaceModel<ComponentApi>(
        's',
        defaultCatalog: _productCatalog(),
        protocolVersion: '1.0',
        urlSecurityPolicy: _RecordingPolicy(infos),
      );
      addTearDown(surface.dispose);
      final model = ComponentModel('card', 'ProductCard', {});
      surface.componentsModel.addComponent(model);
      ComponentContext(surface, model).sanitizeUrl(
        'https://a.example/',
        UrlContext.media,
        info: const UrlCheckInfo(propertyName: 'markdown'),
      );
      expect(infos.single!.toJson(), {
        'surfaceId': 's',
        'catalogId': _productCatalogId,
        'componentType': 'ProductCard',
        'componentId': 'card',
        'propertyName': 'markdown',
      });
    });
  });

  group('URL properties', () {
    test('UrlSchema marks the property in the catalog document', () {
      final Map<String, Object?> document = _productCatalog().toJson();
      final properties =
          ((document['components']! as Map)['ProductCard']!
                  as Map)['properties']!
              as Map;
      expect(properties['imageUrl'], {
        r'$ref': r'common_types.json#/$defs/DynamicString',
        'description': 'Product photo.',
        urlContextKeyword: 'media',
      });
      expect((properties['pageUrl']! as Map)[urlContextKeyword], 'navigation');
      final CatalogApi read = Catalog.fromJson(document);
      expect(
        read.components['ProductCard']!.schema.value['properties'],
        containsPair('imageUrl', containsPair(urlContextKeyword, 'media')),
      );
    });

    test('the resolver filters annotated props and host-listed props', () {
      final surface = SurfaceModel<ComponentApi>(
        's',
        defaultCatalog: _productCatalog(),
        protocolVersion: '1.0',
        urlSecurityPolicy: AllowlistUrlSecurityPolicy(
          media: ['cdn.example.com'],
          navigation: ['*.example.com'],
          urlProperties: {
            _productCatalogId: {
              'ProductCard': {'tileUrl': UrlContext.media, 'pageUrl': null},
            },
          },
        ),
      );
      addTearDown(surface.dispose);
      surface.componentsModel.addComponent(
        ComponentModel('card', 'ProductCard', {
          'title': 'javascript:alert(1)',
          'imageUrl': 'https://evil.example/a.png',
          'pageUrl': 'https://evil.example/p',
          'tileUrl': 'https://evil.example/t.png',
        }),
      );
      final Map<String, Object?> props = _props(surface, 'card');
      expect(props['title'], 'javascript:alert(1)');
      expect(props['imageUrl'], isNull);
      // The host's map wins over the schema, and null means "not a URL".
      expect(props['pageUrl'], 'https://evil.example/p');
      expect(props['tileUrl'], isNull);
    });

    test('Catalog.fromJson rejects marks renderers would not apply', () {
      Map<String, Object?> document(Map<String, Object?> prop) => {
        'catalogId': _productCatalogId,
        'components': {
          'Gallery': {
            'type': 'object',
            'properties': {
              'component': {'const': 'Gallery'},
              'p': prop,
            },
          },
        },
      };
      final Map<String, Object?> mark = {
        'type': 'string',
        urlContextKeyword: 'media',
      };
      for (final prop in <Map<String, Object?>>[
        {'type': 'string', urlContextKeyword: 'Media'},
        {'type': 'object', 'unevaluatedProperties': mark},
      ]) {
        expect(
          () => Catalog.fromJson(document(prop)),
          throwsA(isA<A2uiCatalogError>()),
          reason: '$prop',
        );
      }
      for (final prop in <Map<String, Object?>>[
        mark,
        {'type': 'object', 'additionalProperties': mark},
        {
          'type': 'object',
          'patternProperties': {'^img': mark},
        },
        {
          'type': 'array',
          'items': {
            'type': 'object',
            'additionalProperties': {
              'type': 'object',
              'properties': {'src': mark},
            },
          },
        },
        // A property named like a keyword, data values and "none" under a
        // map keyword are fine.
        {
          'type': 'object',
          'properties': {'additionalProperties': mark},
        },
        {
          'type': 'object',
          'default': {urlContextKeyword: 'Media'},
          'additionalProperties': {'type': 'string', urlContextKeyword: 'none'},
        },
      ]) {
        expect(
          Catalog.fromJson(document(prop)).components,
          contains('Gallery'),
          reason: '$prop',
        );
      }
    });

    test('a non-string value of a URL prop is preserved', () {
      final surface = SurfaceModel<ComponentApi>(
        's',
        defaultCatalog: _productCatalog(),
        protocolVersion: '1.0',
      );
      addTearDown(surface.dispose);
      surface.dataModel.set('/photo', 42);
      surface.componentsModel.addComponent(
        ComponentModel('card', 'ProductCard', {
          'imageUrl': {'@path': '/photo'},
        }),
      );
      expect(_props(surface, 'card')['imageUrl'], 42);
    });

    test('basic components keep their URL props in a derived catalog', () {
      final Catalog<ComponentApi, FunctionImplementation> derived =
          BasicCatalog.v1_0().derive(
            catalogId: _productCatalogId,
            components: ['Image', 'Video'],
          );
      final surface = SurfaceModel<ComponentApi>(
        's',
        defaultCatalog: derived,
        protocolVersion: '1.0',
        urlSecurityPolicy: AllowlistUrlSecurityPolicy(
          media: ['cdn.example.com'],
        ),
      );
      addTearDown(surface.dispose);
      surface.componentsModel
        ..addComponent(
          ComponentModel('i', 'Image', {'url': 'https://evil.example/a.png'}),
        )
        ..addComponent(
          ComponentModel('v', 'Video', {
            'url': 'https://cdn.example.com/a.mp4',
            'posterUrl': 'https://evil.example/p.png',
          }),
        );

      expect(_props(surface, 'i')['url'], isNull);
      expect(_props(surface, 'v')['url'], 'https://cdn.example.com/a.mp4');
      expect(_props(surface, 'v')['posterUrl'], isNull);
    });

    group('marks in nested and union schemas', () {
      const bad = 'https://evil.example/a.png?d=secret';
      const good = 'https://cdn.example.com/a.png';
      final Map<String, Object?> url = {
        r'$ref': 'common_types.json#/\$defs/DynamicString',
        urlContextKeyword: 'media',
      };
      final Map<String, Object?> staticUrl = {
        'type': 'string',
        urlContextKeyword: 'media',
      };

      Object? unwrap(Object? value) => switch (value) {
        ResolvedBinding(:final Object? value) => unwrap(value),
        Map() => {
          for (final MapEntry<Object?, Object?> e in value.entries)
            e.key: unwrap(e.value),
        },
        List() => value.map(unwrap).toList(),
        _ => value,
      };

      Object? resolve(Map<String, Object?> schema, Object? value) {
        final catalog = Catalog<ComponentApi, FunctionImplementation>(
          id: _productCatalogId,
          protocolVersion: A2uiProtocolVersion.v1_0,
          components: [
            ComponentApi(
              name: 'Gallery',
              schema: Schema.fromMap({
                'type': 'object',
                'properties': {
                  'component': {'const': 'Gallery'},
                  'p': schema,
                },
              }),
            ),
          ],
        );
        final surface = SurfaceModel<ComponentApi>(
          's',
          defaultCatalog: catalog,
          protocolVersion: '1.0',
          urlSecurityPolicy: AllowlistUrlSecurityPolicy(
            media: ['cdn.example.com'],
          ),
        );
        addTearDown(surface.dispose);
        surface.dataModel.set('/good', good);
        surface.componentsModel.addComponent(
          ComponentModel('g', 'Gallery', {'p': value}),
        );
        return unwrap(_props(surface, 'g')['p']);
      }

      test('checks additionalProperties and patternProperties values', () {
        final Map<String, Object?> additional = {
          'type': 'object',
          'additionalProperties': url,
        };
        expect(resolve(additional, {'a': bad}), {'a': null});
        expect(
          resolve(additional, {
            'a': {'@path': '/good'},
          }),
          {'a': good},
        );
        expect(
          resolve(
            {
              'type': 'object',
              'patternProperties': {'^img': staticUrl},
            },
            {'img1': bad, 'other': bad},
          ),
          {'img1': null, 'other': bad},
        );
      });

      test('checks every value of a union with a URL branch', () {
        final Map<String, Object?> union = {
          'oneOf': [
            staticUrl,
            {'type': 'array', 'items': staticUrl},
          ],
        };
        expect(resolve(union, bad), isNull);
        expect(resolve(union, [bad, good]), [null, good]);
        expect(
          resolve({
            'anyOf': [
              staticUrl,
              {'type': 'null'},
            ],
          }, bad),
          isNull,
        );
      });

      test('differing marks resolve to the stricter context', () {
        // A relative URL passes as media but not as an iframe.
        expect(
          resolve({
            'anyOf': [
              staticUrl,
              {'type': 'string', urlContextKeyword: 'embed'},
            ],
          }, '/a.html'),
          isNull,
        );
        expect(
          resolve({
            'allOf': [
              staticUrl,
              {urlContextKeyword: 'none'},
            ],
          }, bad),
          isNull,
        );
        // An unknown value in a schema written in code counts as iframe.
        expect(
          resolve({'type': 'string', urlContextKeyword: 'Media'}, '/a.png'),
          isNull,
        );
      });

      test('a host override marks a list property', () {
        final catalog = Catalog<ComponentApi, FunctionImplementation>(
          id: _productCatalogId,
          protocolVersion: A2uiProtocolVersion.v1_0,
          components: [
            ComponentApi(
              name: 'Gallery',
              schema: Schema.fromMap({
                'type': 'object',
                'properties': {
                  'component': {'const': 'Gallery'},
                  'urls': {
                    'type': 'array',
                    'items': {
                      r'$ref': 'common_types.json#/\$defs/DynamicString',
                    },
                  },
                },
              }),
            ),
          ],
        );
        final surface = SurfaceModel<ComponentApi>(
          's',
          defaultCatalog: catalog,
          protocolVersion: '1.0',
          urlSecurityPolicy: AllowlistUrlSecurityPolicy(
            media: ['cdn.example.com'],
            urlProperties: {
              _productCatalogId: {
                'Gallery': {'urls': UrlContext.media},
              },
            },
          ),
        );
        addTearDown(surface.dispose);
        surface.componentsModel.addComponent(
          ComponentModel('g', 'Gallery', {
            'urls': [bad, good],
          }),
        );
        expect(unwrap(_props(surface, 'g')['urls']), [null, good]);
      });

      test('a mark on a list or object applies to the values inside', () {
        expect(
          resolve(
            {
              'type': 'array',
              'items': {'type': 'string'},
              urlContextKeyword: 'media',
            },
            [bad, good],
          ),
          [null, good],
        );
        expect(
          resolve(
            {
              'type': 'object',
              'properties': {
                'src': {'type': 'string'},
                'label': {'type': 'string', urlContextKeyword: 'none'},
              },
              urlContextKeyword: 'media',
            },
            {'src': bad, 'label': bad, 'extra': bad},
          ),
          {'src': null, 'label': bad, 'extra': null},
        );
      });

      test('checks a binding that resolves to a list item by item', () async {
        final catalog = Catalog<ComponentApi, FunctionImplementation>(
          id: _productCatalogId,
          protocolVersion: A2uiProtocolVersion.v1_0,
          components: [
            ComponentApi(
              name: 'Gallery',
              schema: Schema.fromMap({
                'type': 'object',
                'properties': {
                  'component': {'const': 'Gallery'},
                  'p': url,
                },
              }),
            ),
          ],
        );
        final surface = SurfaceModel<ComponentApi>(
          's',
          defaultCatalog: catalog,
          protocolVersion: '1.0',
          urlSecurityPolicy: AllowlistUrlSecurityPolicy(
            media: ['cdn.example.com'],
          ),
        );
        addTearDown(surface.dispose);
        final warnings = <A2uiWarning>[];
        surface.onWarning.subscribe(warnings.add);
        surface.dataModel.set('/list', [bad, good, 3]);
        surface.componentsModel.addComponent(
          ComponentModel('g', 'Gallery', {
            'p': {'@path': '/list'},
          }),
        );
        expect(unwrap(_props(surface, 'g')['p']), [good, 3]);
        await _flush();
        expect(warnings.single.details, containsPair('propertyName', 'p[]'));
      });

      test('surfaces sharing a catalog keep their own URL overrides', () {
        final Catalog<ComponentApi, FunctionImplementation> catalog =
            _productCatalog();
        Object? tileUrlOn(UrlContext? tileContext) {
          final surface = SurfaceModel<ComponentApi>(
            's',
            defaultCatalog: catalog,
            protocolVersion: '1.0',
            urlSecurityPolicy: AllowlistUrlSecurityPolicy(
              media: ['cdn.example.com'],
              urlProperties: {
                _productCatalogId: {
                  'ProductCard': {'tileUrl': tileContext},
                },
              },
            ),
          );
          addTearDown(surface.dispose);
          surface.componentsModel.addComponent(
            ComponentModel('card', 'ProductCard', {'tileUrl': bad}),
          );
          return _props(surface, 'card')['tileUrl'];
        }

        expect(tileUrlOn(UrlContext.media), isNull);
        expect(tileUrlOn(null), bad);
        expect(tileUrlOn(UrlContext.media), isNull);
      });
    });
  });

  group('MessageProcessor', () {
    Map<String, Object?> createV09(Map<String, Object?> theme) => {
      'version': 'v0.9',
      'createSurface': {
        'surfaceId': 'main',
        'catalogId': BasicCatalog.v0_9Id,
        'theme': theme,
      },
    };

    test('removes a blocked theme iconUrl and reports it', () async {
      final processor = MessageProcessor<ComponentApi>(
        catalogs: [BasicCatalog.v0_9()],
        urlSecurityPolicy: AllowlistUrlSecurityPolicy(media: []),
      );
      addTearDown(processor.dispose);
      final warnings = <A2uiWarning>[];
      processor.model.onSurfaceCreated.subscribe(
        (surface) => surface.onWarning.subscribe(warnings.add),
      );
      processor.processMessages(
        createV09({
          'primaryColor': '#FF0000',
          'iconUrl': 'https://evil.example/i.png?d=secret',
        }),
      );
      await _flush();
      expect(processor.model.getSurface('main')!.theme, {
        'primaryColor': '#FF0000',
      });
      expect(
        warnings.single.details,
        containsPair('propertyName', 'theme.iconUrl'),
      );
    });

    test('replaces a rewritten theme iconUrl', () {
      final processor = MessageProcessor<ComponentApi>(
        catalogs: [BasicCatalog.v0_9()],
        urlSecurityPolicy: AllowlistUrlSecurityPolicy(
          media: ['cdn.example.com'],
          rewrite: {
            UrlContext.media: (url, _, _) =>
                'https://proxy.example.com/?u=${Uri.encodeComponent(url)}',
          },
        ),
      );
      addTearDown(processor.dispose);
      processor.processMessages(
        createV09({'iconUrl': 'https://cdn.example.com/i.png'}),
      );
      expect(
        processor.model.getSurface('main')!.theme['iconUrl'],
        'https://proxy.example.com/?u=https%3A%2F%2Fcdn.example.com%2Fi.png',
      );
    });

    test('openUrl refuses a relative URL that reads as another host', () async {
      final opened = <Uri>[];
      final errors = <A2uiRendererError>[];
      final processor = MessageProcessor<ComponentApi>(
        catalogs: [BasicCatalog.v1_0(openUrl: opened.add)],
        urlSecurityPolicy: const PermissiveUrlSecurityPolicy(
          allowRelative: {UrlContext.navigation},
        ),
        onError: errors.add,
      );
      addTearDown(processor.dispose);
      processor.processMessages({
        'version': '1.0',
        'createSurface': {
          'surfaceId': 'main',
          'catalogId': BasicCatalog.v1_0Id,
          'components': [
            for (final id in ['dots', 'escaped', 'fine'])
              {
                'id': id,
                'component': 'Button',
                'child': 'label',
                'action': {
                  'functionCall': {
                    '@call': 'openUrl',
                    // Bound, since the payload schema wants an absolute URL
                    // written in the message.
                    'args': {
                      'url': {'@path': '/urls/$id'},
                    },
                  },
                },
              },
            {'id': 'label', 'component': 'Text', 'text': 'Open'},
          ],
          'dataModel': {
            'urls': {
              'dots': '/.//evil.example/p',
              'escaped': '/%2E//evil.example/p',
              'fine': '/help/./page',
            },
          },
        },
      });
      final SurfaceModel<ComponentApi> surface = processor.model.getSurface(
        'main',
      )!;
      final warnings = <A2uiWarning>[];
      surface.onWarning.subscribe(warnings.add);
      for (final id in ['dots', 'escaped', 'fine']) {
        final binder = GenericBinder(
          ComponentContext(surface, surface.componentsModel.get(id)!),
          surface.defaultCatalog!.components['Button']!.schema,
        );
        addTearDown(binder.dispose);
        await (binder.resolvedProps.value['action'] as NodeAction)();
      }
      await _flush();

      expect(opened, [Uri.parse('/help/page')]);
      // Reported once each, as the error, not also as a warning.
      expect(errors.map((e) => e.code), ['URL_BLOCKED', 'URL_BLOCKED']);
      expect(warnings, isEmpty);
    });

    test(
      'checks a theme iconUrl once and survives an oversized port',
      () async {
        final calls = <String>[];
        final processor = MessageProcessor<ComponentApi>(
          catalogs: [BasicCatalog.v0_9()],
          urlSecurityPolicy: _BlockingPolicy(calls),
        );
        addTearDown(processor.dispose);
        final warnings = <A2uiWarning>[];
        processor.model.onSurfaceCreated.subscribe(
          (surface) => surface.onWarning.subscribe(warnings.add),
        );
        processor.processMessages(
          createV09({'iconUrl': 'https://evil.example/i.png'}),
        );
        processor.processMessages({
          'version': 'v0.9',
          'createSurface': {
            'surfaceId': 'port',
            'catalogId': BasicCatalog.v0_9Id,
            'theme': {
              'iconUrl': 'https://cdn.example.com:99999999999999999999/',
            },
          },
        });
        await _flush();

        expect(calls, ['https://evil.example/i.png']);
        expect(warnings.map((w) => w.details?['redactedUrl']), [
          'https://evil.example',
          'https:',
        ]);
        expect(processor.model.getSurface('port')!.theme, isEmpty);
      },
    );

    test('an agent call checks URLs with the policy of its target', () async {
      final checked = <String?>[];
      final catalog = Catalog<ComponentApi, FunctionImplementation>(
        id: 'https://example.com/catalogs/share.json',
        protocolVersion: A2uiProtocolVersion.v1_0,
        components: const [],
        functions: [_ShareFunction(checked.add)],
      );
      final processor = MessageProcessor<ComponentApi>(
        catalogs: [catalog],
        urlSecurityPolicy: AllowlistUrlSecurityPolicy(
          navigation: ['example.com'],
        ),
      );
      addTearDown(processor.dispose);
      processor.processMessages({
        'version': '1.0',
        'createSurface': {'surfaceId': 'main', 'catalogId': catalog.id},
      });
      final SurfaceModel<ComponentApi> surface = processor.model.getSurface(
        'main',
      )!;
      final warnings = <A2uiWarning>[];
      surface.onWarning.subscribe(warnings.add);
      for (final String? surfaceId in [null, 'main']) {
        for (final url in ['https://example.com/a', 'https://evil.example/b']) {
          await processor.rpc.handleCallRendererFunction(
            CallRendererFunctionMessage(
              version: '1.0',
              surfaceId: surfaceId,
              functionCallId: 'f',
              callFunction: {
                '@call': 'share',
                'catalogId': catalog.id,
                'args': {'url': url},
              },
            ),
            surface: surfaceId == null ? null : surface,
          );
        }
      }
      await _flush();
      expect(checked, [
        'https://example.com/a',
        null,
        'https://example.com/a',
        null,
      ]);
      // Only the call on the surface has a surface to report on.
      expect(warnings.single.details, containsPair('functionName', 'share'));
    });
  });

  group('URL_BLOCKED memory', () {
    test('reports a URL again once 256 newer ones pushed it out', () async {
      final surface = SurfaceModel<ComponentApi>(
        's',
        urlSecurityPolicy: AllowlistUrlSecurityPolicy(media: []),
      );
      addTearDown(surface.dispose);
      final warnings = <A2uiWarning>[];
      surface.onWarning.subscribe(warnings.add);
      void check(int i) =>
          surface.sanitizeUrl('https://evil.example/$i', UrlContext.media);

      check(0);
      check(0);
      for (var i = 1; i <= 256; i++) {
        check(i);
      }
      check(0);
      await _flush();

      expect(warnings, hasLength(258));
    });

    test('tells long URLs apart by their length', () async {
      final surface = SurfaceModel<ComponentApi>(
        's',
        urlSecurityPolicy: AllowlistUrlSecurityPolicy(media: []),
      );
      addTearDown(surface.dispose);
      final warnings = <A2uiWarning>[];
      surface.onWarning.subscribe(warnings.add);
      final long = 'https://evil.example/${'a' * 5000}';

      surface
        ..sanitizeUrl(long, UrlContext.media)
        ..sanitizeUrl(long, UrlContext.media)
        ..sanitizeUrl('${long}b', UrlContext.media);
      await _flush();

      expect(warnings, hasLength(2));
    });

    test('tells apart the context and where the URL comes from', () async {
      final surface = SurfaceModel<ComponentApi>(
        's',
        urlSecurityPolicy: AllowlistUrlSecurityPolicy(media: [], embed: []),
      );
      addTearDown(surface.dispose);
      final warnings = <A2uiWarning>[];
      surface.onWarning.subscribe(warnings.add);
      const url = 'https://evil.example/a';

      for (final info in const [
        UrlCheckInfo(componentId: 'a', propertyName: 'url'),
        UrlCheckInfo(componentId: 'a', propertyName: 'url'),
        UrlCheckInfo(componentId: 'b', propertyName: 'url'),
        UrlCheckInfo(componentId: 'a', propertyName: 'poster'),
        UrlCheckInfo(functionName: 'share'),
      ]) {
        surface.sanitizeUrl(url, UrlContext.media, info: info);
      }
      surface.sanitizeUrl(
        url,
        UrlContext.embed,
        info: const UrlCheckInfo(componentId: 'a', propertyName: 'url'),
      );
      await _flush();

      expect(warnings, hasLength(5));
    });
  });

  test('openUrl opens the URL the policy rewrote', () async {
    final opened = <Uri>[];
    final processor = MessageProcessor<ComponentApi>(
      catalogs: [BasicCatalog.v1_0(openUrl: opened.add)],
      urlSecurityPolicy: AllowlistUrlSecurityPolicy(
        navigation: ['example.com'],
        rewrite: {
          UrlContext.navigation: (url, _, _) =>
              'https://go.example.com/?u=${Uri.encodeComponent(url)}',
        },
      ),
    );
    addTearDown(processor.dispose);
    processor.processMessages({
      'version': '1.0',
      'createSurface': {
        'surfaceId': 'main',
        'catalogId': BasicCatalog.v1_0Id,
        'components': [
          {
            'id': 'root',
            'component': 'Button',
            'child': 'label',
            'action': {
              'functionCall': {
                '@call': 'openUrl',
                'args': {'url': 'https://example.com/a'},
              },
            },
          },
          {'id': 'label', 'component': 'Text', 'text': 'Open'},
        ],
      },
    });
    final SurfaceModel<ComponentApi> surface = processor.model.getSurface(
      'main',
    )!;
    final binder = GenericBinder(
      ComponentContext(surface, surface.componentsModel.get('root')!),
      surface.defaultCatalog!.components['Button']!.schema,
    );
    addTearDown(binder.dispose);
    await (binder.resolvedProps.value['action'] as NodeAction)();
    expect(opened, [
      Uri.parse('https://go.example.com/?u=https%3A%2F%2Fexample.com%2Fa'),
    ]);
  });

  test('reads the host after the last @ of the authority', () {
    const policy = PermissiveUrlSecurityPolicy();
    for (final url in [
      'https://u@x:p@127.1/a.png',
      'https://u@x:p@fa%C3%9F.de/a.png',
    ]) {
      expect(policy.sanitizeUrl(url, UrlContext.media), isNull, reason: url);
    }
  });
}

class _BlockingPolicy extends UrlSecurityPolicy {
  _BlockingPolicy(this.calls);

  final List<String> calls;

  @override
  String? sanitizeUrl(String url, UrlContext context, {UrlCheckInfo? info}) {
    calls.add(url);
    return null;
  }
}

class _NoMediaPolicy extends PermissiveUrlSecurityPolicy {
  @override
  String? sanitizeUrl(String url, UrlContext context, {UrlCheckInfo? info}) =>
      context == UrlContext.media ? null : url;
}

class _ThrowingPolicy extends UrlSecurityPolicy {
  @override
  String? sanitizeUrl(String url, UrlContext context, {UrlCheckInfo? info}) =>
      throw StateError('policy failed');
}

class _RecordingPolicy extends UrlSecurityPolicy {
  _RecordingPolicy(this.infos);

  final List<UrlCheckInfo?> infos;

  @override
  String? sanitizeUrl(String url, UrlContext context, {UrlCheckInfo? info}) {
    infos.add(info);
    return url;
  }
}

/// An agent-callable `share` function that checks its `url` as
/// `navigation` and records the result.
class _ShareFunction extends FunctionImplementation {
  _ShareFunction(this.onChecked)
    : super(
        name: 'share',
        argumentSchema: Schema.object(properties: {'url': Schema.string()}),
        allowedCallers: AllowedCallers.rendererOrAgent,
      );

  final void Function(String?) onChecked;

  @override
  Object? execute(
    Map<String, dynamic> args,
    DataContext context, [
    CancellationSignal? cancellationSignal,
  ]) {
    onChecked(
      context.sanitizeUrl(
        args['url'] as String,
        UrlContext.navigation,
        info: const UrlCheckInfo(functionName: 'share'),
      ),
    );
    return null;
  }
}

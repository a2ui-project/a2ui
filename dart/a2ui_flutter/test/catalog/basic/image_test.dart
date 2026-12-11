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

import 'dart:convert';

import 'package:a2ui_core/a2ui_core.dart';
import 'package:a2ui_flutter/a2ui_flutter.dart';
import 'package:a2ui_flutter/v0_9/basic_catalog.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

import '../../support/basic_test_catalog.dart';
import '../../support/image_server.dart';
import '../../support/surface_harness.dart';

final CatalogImplementation _catalog = basicTestCatalog([
  BasicComponents.column,
  BasicComponents.image,
]);

const String _wide = 'https://images.test/wide.png';
const String _tall = 'https://images.test/tall.png';
const String _missing = 'https://images.test/missing.png';

final Map<String, List<int>> _images = {_wide: widePng, _tall: tallPng};

/// A 1x1 PNG.
const String _pixelPng =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB'
    '0C8AAAAASUVORK5CYII=';
const String _pixelDataUrl = 'data:image/png;base64,$_pixelPng';

/// Runs [body] with network images served from [_images] and an empty image
/// cache.
void _testImages(
  String description,
  Future<void> Function(WidgetTester tester, ImageServer server) body,
) {
  testWidgets(description, (tester) async {
    final server = ImageServer(_images);
    await withImageServer(server, () => body(tester, server));
  });
}

/// Pumps [components] and waits for every image on screen to load or fail.
Future<SurfaceHarness> _pumpImages(
  WidgetTester tester,
  List<Map<String, Object?>> components, {
  Map<String, Object?>? data,
}) async {
  final SurfaceHarness harness = await pumpComponents(
    tester,
    components,
    catalog: _catalog,
    data: data,
  );
  await settleImages(tester);
  return harness;
}

Map<String, Object?> _image(Map<String, Object?> properties) => {
  'id': 'root',
  'component': 'Image',
  ...properties,
};

/// The size of one image of [variant] at [url], alone in a Column aligned by
/// [align]. The surface is 800 wide.
Future<Size> _sizeOf(
  WidgetTester tester,
  String? variant, {
  String url = _wide,
  String align = 'start',
}) async {
  await _pumpImages(tester, [
    {
      'id': 'root',
      'component': 'Column',
      'align': align,
      'children': ['image'],
    },
    {'id': 'image', 'component': 'Image', 'url': url, 'variant': ?variant},
  ]);
  return tester.getSize(find.byType(Image));
}

Image _imageWidget(WidgetTester tester) =>
    tester.widget<Image>(find.byType(Image));

void main() {
  _testImages('loads a network URL', (tester, server) async {
    await _pumpImages(tester, [
      _image({'url': _wide}),
    ]);

    expect(_imageWidget(tester).image, const NetworkImage(_wide));
    expect(server.requested, [_wide]);
    expect(find.byIcon(Icons.broken_image), findsNothing);
    expect(tester.takeException(), isNull);
  });

  group('fit', () {
    for (final (String? fit, String? variant, BoxFit expected) in [
      (null, null, BoxFit.fill),
      ('contain', null, BoxFit.contain),
      ('cover', null, BoxFit.cover),
      ('fill', null, BoxFit.fill),
      ('none', null, BoxFit.none),
      ('scaleDown', null, BoxFit.scaleDown),
      (null, 'header', BoxFit.cover),
      ('contain', 'header', BoxFit.contain),
    ]) {
      final on = variant == null ? '' : ' on a $variant';
      _testImages('${fit ?? 'omitted'}$on maps to $expected', (
        tester,
        _,
      ) async {
        await _pumpImages(tester, [
          _image({'url': _wide, 'fit': ?fit, 'variant': ?variant}),
        ]);

        expect(_imageWidget(tester).fit, expected);
      });
    }
  });

  group('description', () {
    _testImages('labels the image for accessibility', (tester, _) async {
      final SemanticsHandle semantics = tester.ensureSemantics();
      await _pumpImages(tester, [
        _image({'url': _wide, 'description': 'A wide test image'}),
      ]);

      expect(_imageWidget(tester).semanticLabel, 'A wide test image');
      expect(_imageWidget(tester).excludeFromSemantics, isFalse);
      expect(find.bySemanticsLabel('A wide test image'), findsOneWidget);
      semantics.dispose();
    });

    _testImages('keeps the description when the load fails', (tester, _) async {
      final SemanticsHandle semantics = tester.ensureSemantics();
      await _pumpImages(tester, [
        _image({'url': _missing, 'description': 'A missing test image'}),
      ]);

      expect(find.byIcon(Icons.broken_image), findsOneWidget);
      expect(
        tester.getSemantics(find.bySemanticsLabel('A missing test image')),
        matchesSemantics(label: 'A missing test image', isImage: true),
      );
      semantics.dispose();
    });

    _testImages('keeps the description for a URL it does not load', (
      tester,
      _,
    ) async {
      final SemanticsHandle semantics = tester.ensureSemantics();
      await _pumpImages(tester, [
        _image({'url': 'assets/photo.png', 'description': 'A local photo'}),
      ]);

      expect(
        tester.getSemantics(find.bySemanticsLabel('A local photo')),
        matchesSemantics(label: 'A local photo', isImage: true),
      );
      semantics.dispose();
    });

    _testImages('leaves an undescribed image out of semantics', (
      tester,
      _,
    ) async {
      await _pumpImages(tester, [
        _image({'url': _wide}),
      ]);

      expect(_imageWidget(tester).excludeFromSemantics, isTrue);
    });
  });

  _testImages('shows a placeholder when the load fails', (tester, _) async {
    final SurfaceHarness harness = await _pumpImages(tester, [
      _image({'url': _missing}),
    ]);

    expect(find.byIcon(Icons.broken_image), findsOneWidget);
    expect(tester.takeException(), isNull);
    expect(harness.errors, isEmpty);
  });

  for (final url in [
    'file:///tmp/photo.png',
    'javascript:alert(1)',
    'data:image/svg+xml;base64,PHN2Zz4=',
    'data:text/plain;base64,aGVsbG8=',
    'data:;base64,$_pixelPng',
    'https:images.test/wide.png',
  ]) {
    _testImages('renders nothing for $url, which the policy blocks', (
      tester,
      server,
    ) async {
      final SurfaceHarness harness = await _pumpImages(tester, [
        _image({'url': url, 'description': 'Blocked'}),
      ]);

      expect(find.byType(Image), findsNothing);
      expect(find.byIcon(Icons.broken_image), findsNothing);
      expect(server.requested, isEmpty);
      expect(harness.warnings.map((w) => w.code), ['URL_BLOCKED']);
      expect(tester.takeException(), isNull);
    });
  }

  _testImages('loads only the hosts an allowlist policy names', (
    tester,
    server,
  ) async {
    final SurfaceHarness harness = await pumpComponents(
      tester,
      [
        {
          'id': 'root',
          'component': 'Column',
          'children': ['allowed', 'blocked'],
        },
        {'id': 'allowed', 'component': 'Image', 'url': _wide},
        {
          'id': 'blocked',
          'component': 'Image',
          'url': 'https://evil.test/a.png?d=secret',
        },
      ],
      catalog: _catalog,
      urlSecurityPolicy: AllowlistUrlSecurityPolicy(media: ['images.test']),
    );
    await settleImages(tester);

    expect(server.requested, [_wide]);
    expect(find.byType(Image), findsOneWidget);
    expect(
      harness.warnings.single.details?['redactedUrl'],
      'https://evil.test',
    );
  });

  _testImages('loads the rewritten URL a policy returns', (
    tester,
    server,
  ) async {
    await pumpComponents(
      tester,
      [
        _image({'url': 'https://cdn.test/wide.png'}),
      ],
      catalog: _catalog,
      urlSecurityPolicy: AllowlistUrlSecurityPolicy(
        media: ['cdn.test'],
        rewrite: {UrlContext.media: (url, _, _) => _wide},
      ),
    );
    await settleImages(tester);

    expect(server.requested, [_wide]);
  });

  group('data URL', () {
    _testImages('renders an image/* data URL from its bytes', (
      tester,
      server,
    ) async {
      final SurfaceHarness harness = await _pumpImages(tester, [
        _image({'url': _pixelDataUrl, 'fit': 'contain'}),
      ]);

      final Image image = _imageWidget(tester);
      expect(image.image, isA<MemoryImage>());
      expect((image.image as MemoryImage).bytes, base64Decode(_pixelPng));
      expect(image.fit, BoxFit.contain);
      expect(server.requested, isEmpty);
      expect(find.byIcon(Icons.broken_image), findsNothing);
      expect(tester.takeException(), isNull);
      expect(harness.errors, isEmpty);
    });

    _testImages('keeps the natural size', (tester, _) async {
      expect(await _sizeOf(tester, null, url: _pixelDataUrl), const Size(1, 1));
    });

    _testImages('accepts an upper-case scheme and MIME type', (
      tester,
      _,
    ) async {
      await _pumpImages(tester, [
        _image({'url': 'DATA:IMAGE/PNG;base64,$_pixelPng'}),
      ]);

      expect(_imageWidget(tester).image, isA<MemoryImage>());
      expect(find.byIcon(Icons.broken_image), findsNothing);
    });

    _testImages('labels a data URL image for accessibility', (tester, _) async {
      final SemanticsHandle semantics = tester.ensureSemantics();
      await _pumpImages(tester, [
        _image({'url': _pixelDataUrl, 'description': 'A pixel'}),
      ]);

      expect(_imageWidget(tester).semanticLabel, 'A pixel');
      expect(_imageWidget(tester).excludeFromSemantics, isFalse);
      expect(find.bySemanticsLabel('A pixel'), findsOneWidget);
      semantics.dispose();
    });

    _testImages('keeps the decoded image when the component rebuilds', (
      tester,
      _,
    ) async {
      final SurfaceHarness harness = await _pumpImages(
        tester,
        [
          _image({
            'url': _pixelDataUrl,
            'description': {'path': '/description'},
          }),
        ],
        data: {'description': 'Before'},
      );
      final ImageProvider before = _imageWidget(tester).image;

      await harness.send([updateDataModel('After', path: '/description')]);

      expect(_imageWidget(tester).semanticLabel, 'After');
      expect(_imageWidget(tester).image, before);
    });

    for (final (String description, String url) in [
      ('malformed base64', 'data:image/png;base64,%%%'),
      ('a malformed data: URL', 'data:image/png;base64,!!!!'),
    ]) {
      _testImages('shows a placeholder for $description', (
        tester,
        server,
      ) async {
        final SemanticsHandle semantics = tester.ensureSemantics();
        await _pumpImages(tester, [
          _image({'url': url, 'description': 'Not an image'}),
        ]);

        expect(find.byType(Image), findsNothing);
        expect(server.requested, isEmpty);
        expect(find.byIcon(Icons.broken_image), findsOneWidget);
        expect(
          tester.getSemantics(find.bySemanticsLabel('Not an image')),
          matchesSemantics(label: 'Not an image', isImage: true),
        );
        expect(tester.takeException(), isNull);
        semantics.dispose();
      });
    }

    _testImages('shows a placeholder for image bytes that do not decode', (
      tester,
      _,
    ) async {
      final SurfaceHarness harness = await _pumpImages(tester, [
        _image({'url': 'data:image/png;base64,aGVsbG8='}),
      ]);

      expect(find.byIcon(Icons.broken_image), findsOneWidget);
      expect(tester.takeException(), isNull);
      expect(harness.errors, isEmpty);
    });
  });

  for (final url in ['assets/photo.png']) {
    _testImages('shows a placeholder for $url', (tester, server) async {
      await _pumpImages(tester, [
        _image({'url': url}),
      ]);

      expect(find.byType(Image), findsNothing);
      expect(server.requested, isEmpty);
      expect(find.byIcon(Icons.broken_image), findsOneWidget);
      expect(tester.takeException(), isNull);
    });
  }

  for (final (String description, Map<String, Object?> data) in [
    ('an empty URL', {'url': ''}),
    ('missing URL data', <String, Object?>{}),
  ]) {
    _testImages('renders nothing for $description', (tester, server) async {
      await _pumpImages(tester, [
        _image({
          'url': {'path': '/url'},
        }),
      ], data: data);

      expect(find.byType(Image), findsNothing);
      expect(server.requested, isEmpty);
    });
  }

  group('variant', () {
    _testImages('mediumFeature, the default, keeps the natural size', (
      tester,
      _,
    ) async {
      expect(await _sizeOf(tester, null), const Size(200, 100));
      expect(await _sizeOf(tester, 'mediumFeature'), const Size(200, 100));
    });

    for (final align in ['start', 'stretch']) {
      _testImages('icon is 24 square under $align', (tester, _) async {
        expect(
          await _sizeOf(tester, 'icon', align: align),
          const Size.square(24),
        );
      });

      _testImages('avatar is a 40 circle under $align', (tester, _) async {
        expect(
          await _sizeOf(tester, 'avatar', align: align),
          const Size.square(40),
        );
        expect(
          find.ancestor(
            of: find.byType(Image),
            matching: find.byType(ClipOval),
          ),
          findsOneWidget,
        );
      });

      _testImages('smallFeature is at most 100 wide under $align', (
        tester,
        _,
      ) async {
        expect(
          await _sizeOf(tester, 'smallFeature', align: align),
          const Size(100, 50),
        );
      });
    }

    _testImages('largeFeature is at most 400 tall', (tester, _) async {
      expect(
        await _sizeOf(tester, 'largeFeature', url: _tall, align: 'stretch'),
        const Size(800, 400),
      );
      expect(
        await _sizeOf(tester, 'largeFeature', url: _tall),
        const Size(100, 200),
      );
    });

    _testImages('header is 200 tall and fills a stretched width', (
      tester,
      _,
    ) async {
      expect(
        await _sizeOf(tester, 'header', align: 'stretch'),
        const Size(800, 200),
      );
    });

    _testImages('header keeps its aspect ratio in a loose width', (
      tester,
      _,
    ) async {
      expect(await _sizeOf(tester, 'header'), const Size(400, 200));
    });
  });
}

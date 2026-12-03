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

import 'package:a2ui_flutter/basic_catalog.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

import '../../support/image_server.dart';

Widget _error(BuildContext context, Object error, StackTrace? stackTrace) =>
    const Text('error');

void main() {
  testWidgets('reads a ;BASE64 marker in any case', (tester) async {
    await tester.pumpWidget(
      A2uiMediaImage(
        'data:image/png;BASE64,${base64Encode(widePng)}',
        errorBuilder: _error,
      ),
    );

    expect(tester.widget<Image>(find.byType(Image)).image, isA<MemoryImage>());
  });

  testWidgets('decodes a data: URL in memory', (tester) async {
    await tester.pumpWidget(
      A2uiMediaImage(
        'DATA:image/png;base64,${base64Encode(widePng)}',
        errorBuilder: _error,
      ),
    );

    expect(tester.widget<Image>(find.byType(Image)).image, isA<MemoryImage>());
    expect(find.text('error'), findsNothing);
  });

  testWidgets('decodes a data: URL again only when it changes', (tester) async {
    final first = 'data:image/png;base64,${base64Encode(widePng)}';
    late StateSetter setUrl;
    var url = first;
    await tester.pumpWidget(
      Directionality(
        textDirection: TextDirection.ltr,
        child: StatefulBuilder(
          builder: (context, setState) {
            setUrl = setState;
            return A2uiMediaImage(url, errorBuilder: _error);
          },
        ),
      ),
    );
    final ImageProvider initial = tester
        .widget<Image>(find.byType(Image))
        .image;

    setUrl(() => url = String.fromCharCodes(first.codeUnits));
    await tester.pump();
    expect(
      identical(tester.widget<Image>(find.byType(Image)).image, initial),
      isTrue,
    );

    setUrl(() => url = 'images/wide.png');
    await tester.pump();
    expect(find.text('error'), findsOneWidget);

    setUrl(() => url = first);
    await tester.pump();
    expect(find.text('error'), findsNothing);
    expect(
      identical(tester.widget<Image>(find.byType(Image)).image, initial),
      isFalse,
    );
  });

  for (final url in [
    'data:image/png;base64,!!!!',
    'data:image/png;base64,a',
    'data:',
    'data:text/plain;base64,aGVsbG8=',
    'images/wide.png',
    'ftp://images.test/wide.png',
    'javascript:alert(1)',
    'data:image/svg+xml;base64,PHN2Zz4=',
    'https://fa\u00df.de/wide.png',
  ]) {
    testWidgets('builds the error widget for $url, which it does not load', (
      tester,
    ) async {
      await tester.pumpWidget(
        Directionality(
          textDirection: TextDirection.ltr,
          child: A2uiMediaImage(url, errorBuilder: _error),
        ),
      );

      expect(find.text('error'), findsOneWidget);
      expect(find.byType(Image), findsNothing);
      expect(tester.takeException(), isNull);
    });
  }

  for (final url in [
    'https://images.test/wide.png',
    'HTTP://images.test/wide.png',
  ]) {
    testWidgets('fetches $url over the network', (tester) async {
      await tester.pumpWidget(A2uiMediaImage(url, errorBuilder: _error));

      final ImageProvider image = tester
          .widget<Image>(find.byType(Image))
          .image;
      expect(image, isA<NetworkImage>());
      expect((image as NetworkImage).url, url);
    });
  }
}

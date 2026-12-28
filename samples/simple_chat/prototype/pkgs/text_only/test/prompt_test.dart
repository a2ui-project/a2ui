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

import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:text_only/prompt.dart';

void main() {
  test(
    'joins the blueprint, the knowledge, then the sorted products',
    () async {
      final bundle = _FakeBundle({
        'assets/domain/product_cards/b.md': 'card b',
        'assets/domain/landing_pages/z.md': 'page z',
        'assets/domain/just_shining.md': 'knowledge',
        'assets/domain/landing_pages/a.md': 'page a',
        'assets/blueprints/conversation.md': 'blueprint',
        'assets/domain/product_cards/a.md': 'card a',
      });

      final String prompt = await loadSystemPrompt(bundle: bundle);

      expect(prompt.split('\n\n---\n\n'), [
        'blueprint',
        'knowledge',
        'page a',
        'page z',
        'card a',
        'card b',
      ]);
    },
  );

  test('leaves out folder READMEs and assets of other folders', () async {
    final bundle = _FakeBundle({
      'assets/blueprints/conversation.md': 'blueprint',
      'assets/blueprints/text-only-chat.md': 'another blueprint',
      'assets/domain/just_shining.md': 'knowledge',
      'assets/domain/landing_pages/README.md': 'about the landing pages',
      'assets/domain/landing_pages/a.md': 'page a',
      'assets/domain/product_cards/README.md': 'about the product cards',
      'assets/domain/product_cards/a.md': 'card a',
    });

    final String prompt = await loadSystemPrompt(bundle: bundle);

    expect(prompt.split('\n\n---\n\n'), [
      'blueprint',
      'knowledge',
      'page a',
      'card a',
    ]);
  });
}

/// A bundle that holds [documents] by path, and the manifest that lists them.
class _FakeBundle extends CachingAssetBundle {
  _FakeBundle(this.documents);

  final Map<String, String> documents;

  @override
  Future<ByteData> load(String key) async {
    if (key == 'AssetManifest.bin') {
      return const StandardMessageCodec().encodeMessage({
        for (final String path in documents.keys)
          path: [
            {'asset': path},
          ],
      })!;
    }
    final String? document = documents[key];
    if (document == null) throw StateError('No asset at $key.');
    return ByteData.sublistView(utf8.encode(document));
  }
}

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

import 'package:flutter/services.dart';

/// Paths of the bundled documents that make up the system prompt.
class _Assets {
  static const String chatBlueprint = 'assets/blueprints/conversation.md';
  static const String knowledge = 'assets/domain/just_shining.md';
  static const String landingPages = 'assets/domain/landing_pages/';
  static const String productCards = 'assets/domain/product_cards/';
}

/// Reads the system prompt: how to guide the user, then the domain knowledge,
/// then every landing page and every product card.
///
/// The documents come from [bundle], which is the app's own assets unless a
/// test passes another.
Future<String> loadSystemPrompt({AssetBundle? bundle}) async {
  final AssetBundle assets = bundle ?? rootBundle;
  final AssetManifest manifest = await AssetManifest.loadFromAssetBundle(
    assets,
  );

  /// The products in [folder], sorted by path.
  List<String> productsIn(String folder) =>
      manifest
          .listAssets()
          .where((path) => path.startsWith(folder))
          // A folder's README describes the folder, not a product.
          .where((path) => !path.endsWith('README.md'))
          .toList()
        ..sort();

  final List<String> documents = [];
  for (final String path in [
    _Assets.chatBlueprint,
    _Assets.knowledge,
    ...productsIn(_Assets.landingPages),
    ...productsIn(_Assets.productCards),
  ]) {
    documents.add(await assets.loadString(path));
  }
  return documents.join('\n\n---\n\n');
}

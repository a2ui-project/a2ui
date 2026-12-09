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
Future<String> loadSystemPrompt() async {
  final AssetManifest manifest = await AssetManifest.loadFromAssetBundle(
    rootBundle,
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
  for (final path in [
    _Assets.chatBlueprint,
    _Assets.knowledge,
    ...productsIn(_Assets.landingPages),
    ...productsIn(_Assets.productCards),
  ]) {
    documents.add(await rootBundle.loadString(path));
  }
  return documents.join('\n\n---\n\n');
}

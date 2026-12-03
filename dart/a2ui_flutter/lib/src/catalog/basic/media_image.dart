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

import 'dart:typed_data';

import 'package:a2ui_core/a2ui_core.dart';
import 'package:material_ui/material_ui.dart';

/// Shows the image at [url], a media URL the URL security policy already
/// allowed: fetched with [NetworkImage] for an `http` or `https` URL, and
/// decoded in memory for a `data:` URL of an `image/*` type.
///
/// Any other URL, such as a relative one, or a `data:` URL of another type or
/// with content that doesn't decode, builds [errorBuilder] without loading
/// anything.
///
/// Use it in an `A2uiMarkdownBuilder` to load the image sources the
/// sanitizer returns, so an allowed `data:` image shows too:
///
/// ```dart
/// imageBuilder: (uri, title, alt) {
///   final String? src = sanitizeUrl('$uri', UrlContext.media);
///   return src == null
///       ? Text(alt ?? '')
///       : A2uiMediaImage(src, errorBuilder: (_, _, _) => Text(alt ?? ''));
/// },
/// ```
class A2uiMediaImage extends StatelessWidget {
  /// Shows the image at [url], building [errorBuilder] when it can't.
  const A2uiMediaImage(
    this.url, {
    super.key,
    this.fit,
    this.semanticLabel,
    this.excludeFromSemantics = false,
    required this.errorBuilder,
  });

  /// The URL of the image, already checked against the URL security policy.
  final String url;

  /// How the image fills its layout box.
  final BoxFit? fit;

  /// The semantic description of the image.
  final String? semanticLabel;

  /// Whether to leave the image out of the semantics tree.
  final bool excludeFromSemantics;

  /// Builds the widget shown when the image can't be loaded or decoded,
  /// including for a URL this widget doesn't load.
  final ImageErrorWidgetBuilder errorBuilder;

  @override
  Widget build(BuildContext context) {
    final String lower = url.toLowerCase();
    // The baseline check keeps an image built by hand from loading what the
    // policy would never allow; the resolver already checked [url]. Parsing a
    // data: URL runs during build, so a malformed one builds the error widget
    // here instead of throwing before Image can report it.
    final ImageProvider? provider =
        const PermissiveUrlSecurityPolicy().sanitizeUrl(
              url,
              UrlContext.media,
            ) ==
            null
        ? null
        : lower.startsWith('http://') || lower.startsWith('https://')
        ? NetworkImage(url)
        : _DataUrlImage.tryParse(url);
    if (provider == null) {
      return errorBuilder(
        context,
        FormatException('Unsupported image URL', url),
        null,
      );
    }
    return Image(
      image: provider,
      fit: fit,
      semanticLabel: semanticLabel,
      excludeFromSemantics: excludeFromSemantics,
      errorBuilder: errorBuilder,
    );
  }
}

/// The image inline in a `data:` URL.
///
/// Two are equal when their URLs are, unlike [MemoryImage], so a rebuild with
/// the same URL finds the decoded image in the image cache.
class _DataUrlImage extends MemoryImage {
  _DataUrlImage._(this._url, super.bytes);

  /// The image in [url], or null when [url] is not a valid `data:` URL of an
  /// `image/*` type.
  static _DataUrlImage? tryParse(String url) {
    final UriData? data;
    final Uint8List bytes;
    try {
      data = Uri.tryParse(_lowerCaseBase64Marker(url))?.data;
      if (data == null || !data.mimeType.toLowerCase().startsWith('image/')) {
        return null;
      }
      bytes = data.contentAsBytes();
    } on FormatException {
      return null;
    }
    return _DataUrlImage._(url, bytes);
  }

  /// [url] with a `;BASE64` marker in another case written `;base64`, which
  /// is the only spelling `UriData` reads, while browsers read any.
  static String _lowerCaseBase64Marker(String url) {
    final int comma = url.indexOf(',');
    if (comma < 7) return url;
    final String marker = url.substring(comma - 7, comma);
    return marker.toLowerCase() == ';base64' && marker != ';base64'
        ? '${url.substring(0, comma - 7)};base64${url.substring(comma)}'
        : url;
  }

  final String _url;

  @override
  bool operator ==(Object other) =>
      other is _DataUrlImage && other._url == _url && other.scale == scale;

  @override
  int get hashCode => Object.hash(_url, scale);
}

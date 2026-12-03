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
class A2uiMediaImage extends StatefulWidget {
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
  State<A2uiMediaImage> createState() => _A2uiMediaImageState();
}

class _A2uiMediaImageState extends State<A2uiMediaImage> {
  /// The image to show, or null when [A2uiMediaImage.url] can't be loaded.
  /// Worked out only when the URL changes, since checking and decoding a
  /// large `data:` URL on every build would cost a frame each time.
  ImageProvider? _provider;

  @override
  void initState() {
    super.initState();
    _provider = _providerFor(widget.url);
  }

  @override
  void didUpdateWidget(A2uiMediaImage oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.url != widget.url) _provider = _providerFor(widget.url);
  }

  @override
  Widget build(BuildContext context) {
    final ImageProvider? provider = _provider;
    if (provider == null) {
      return widget.errorBuilder(
        context,
        FormatException('Unsupported image URL', widget.url),
        null,
      );
    }
    return Image(
      image: provider,
      fit: widget.fit,
      semanticLabel: widget.semanticLabel,
      excludeFromSemantics: widget.excludeFromSemantics,
      errorBuilder: widget.errorBuilder,
    );
  }
}

/// The image at [url], or null when it isn't one this widget loads.
///
/// The baseline check keeps an image built by hand from loading what the
/// policy would never allow; the resolver already checked [url]. A malformed
/// `data:` URL is parsed here, so it builds the error widget instead of
/// throwing before `Image` can report it.
ImageProvider? _providerFor(String url) {
  if (const PermissiveUrlSecurityPolicy().sanitizeUrl(url, UrlContext.media) ==
      null) {
    return null;
  }
  // Only the scheme is lowercased, since a `data:` URL can be megabytes long.
  final int colon = url.indexOf(':');
  final String scheme = colon < 0 ? '' : url.substring(0, colon).toLowerCase();
  return scheme == 'http' || scheme == 'https'
      ? NetworkImage(url)
      : _DataUrlImage.tryParse(url);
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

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

/// The URL security policy contract, the built-in baseline checks every
/// policy runs, and the default permissive policy.
library;

import 'dart:async';

/// How a renderer uses a URL, which decides the rules it is checked against.
enum UrlContext {
  /// Loaded automatically without a click, such as an image, video, or audio
  /// source.
  media('media'),

  /// Opened when the user acts, such as a link or `openUrl`.
  navigation('navigation'),

  /// Embedded in the surface.
  embed('embed');

  const UrlContext(this.jsonValue);

  /// The context as catalogs write it in `x-a2ui-url-context`.
  final String jsonValue;

  /// The context whose [jsonValue] is [value], or null for any other value,
  /// including `'none'`.
  static UrlContext? tryParse(Object? value) {
    for (final UrlContext context in values) {
      if (context.jsonValue == value) return context;
    }
    return null;
  }
}

/// Details about where a URL comes from, for logging and per-component
/// rules.
///
/// Contexts fill in what they know: `ComponentContext.sanitizeUrl` adds the
/// catalog, component type, and component ID, the surface adds its ID, and
/// the resolver adds the property name.
class UrlCheckInfo {
  /// Creates check details. Every field is optional.
  const UrlCheckInfo({
    this.surfaceId,
    this.catalogId,
    this.componentType,
    this.componentId,
    this.propertyName,
    this.functionName,
  });

  /// Identifier of the surface the URL appears on.
  final String? surfaceId;

  /// Identifier of the catalog of the component or function using the URL.
  final String? catalogId;

  /// Type of the component using the URL, such as `'Image'`.
  final String? componentType;

  /// Identifier of the component instance using the URL.
  final String? componentId;

  /// Name of the property holding the URL. Nested properties are written as
  /// a path, with `[]` for list items, such as `'items[].imageUrl'`.
  final String? propertyName;

  /// Name of the function using the URL, such as `'openUrl'`.
  final String? functionName;

  /// These details, with each field of [other] that is set taking the place
  /// of the field here.
  UrlCheckInfo merge(UrlCheckInfo? other) => other == null
      ? this
      : UrlCheckInfo(
          surfaceId: other.surfaceId ?? surfaceId,
          catalogId: other.catalogId ?? catalogId,
          componentType: other.componentType ?? componentType,
          componentId: other.componentId ?? componentId,
          propertyName: other.propertyName ?? propertyName,
          functionName: other.functionName ?? functionName,
        );

  /// The fields that are set, keyed by name.
  Map<String, Object?> toJson() => {
    if (surfaceId != null) 'surfaceId': surfaceId,
    if (catalogId != null) 'catalogId': catalogId,
    if (componentType != null) 'componentType': componentType,
    if (componentId != null) 'componentId': componentId,
    if (propertyName != null) 'propertyName': propertyName,
    if (functionName != null) 'functionName': functionName,
  };

  @override
  String toString() => 'UrlCheckInfo(${toJson()})';
}

/// URL properties of catalogs that a host can't annotate itself, keyed by
/// catalog ID, then component type, then property name.
///
/// A null context states that a property is not a URL, as
/// `"x-a2ui-url-context": "none"` does in a catalog.
///
/// ```dart
/// const UrlPropertyMap urlProperties = {
///   'https://maps.example.com/catalog.json': {
///     'MapTile': {'tileUrl': UrlContext.media},
///   },
/// };
/// ```
typedef UrlPropertyMap = Map<String, Map<String, Map<String, UrlContext?>>>;

/// Checks a URL a component or function is about to load, open, or embed,
/// and returns the URL to use, or null when it is blocked.
typedef UrlSanitizer = String? Function(
  String url,
  UrlContext context, {
  UrlCheckInfo? info,
});

/// Opens [url] on behalf of the basic catalog's `openUrl` function.
///
/// It only receives URLs the URL security policy allowed (and possibly
/// rewrote) as `navigation`, so it is for presentation, such as a
/// confirmation dialog or an in-app browser, not for security decisions. A
/// relative URL is passed as the policy returned it. A returned future is
/// passed back to the caller, which may await it.
typedef OpenUrlCallback = FutureOr<void> Function(Uri url);

/// Decides which URLs a renderer may load, open, or embed.
///
/// Set one with `MessageProcessor`'s `urlSecurityPolicy`. Every URL a policy
/// sees has already passed the built-in baseline checks, and whatever it
/// returns is checked by the baseline again, so a policy can only narrow or
/// rewrite what the baseline allows. A policy that throws blocks the URL.
///
/// Implement [sanitizeUrl], or use [PermissiveUrlSecurityPolicy] (the
/// default) or `AllowlistUrlSecurityPolicy`.
abstract class UrlSecurityPolicy {
  /// Const constructor for subclasses.
  const UrlSecurityPolicy();

  /// Returns the URL to use, possibly rewritten (for example through a media
  /// proxy), or null to block it.
  ///
  /// [url] is exactly as the agent or data model gave it, [context] says how
  /// the renderer uses it, and [info] says where it comes from, when known.
  String? sanitizeUrl(String url, UrlContext context, {UrlCheckInfo? info});

  /// Extra `data:` media types (such as `'image/svg+xml'`) allowed as `media`,
  /// matched case-insensitively without parameters. Empty by default.
  List<String> get allowedMediaDataTypes => const <String>[];

  /// Contexts that opt into relative URLs. Under the default baseline,
  /// `media` allows relative URLs, `navigation` requires opt-in via
  /// `allowRelative`, and `embed` never allows relative URLs. Empty by
  /// default.
  Set<UrlContext> get allowRelative => const <UrlContext>{};

  /// URL properties of catalogs the host can't annotate. An entry here wins
  /// over a catalog's own `x-a2ui-url-context` annotation. Null by default.
  UrlPropertyMap? get urlProperties => null;
}

/// The default policy: allows every URL that passes the built-in baseline
/// checks, unchanged.
///
/// ```dart
/// // Same as leaving urlSecurityPolicy unset, but also allows SVG data URLs.
/// MessageProcessor(
///   catalogs: [BasicCatalog.v1_0()],
///   urlSecurityPolicy: const PermissiveUrlSecurityPolicy(
///     allowedMediaDataTypes: ['image/svg+xml'],
///   ),
/// );
/// ```
class PermissiveUrlSecurityPolicy extends UrlSecurityPolicy {
  /// Creates a permissive policy, optionally allowing extra `data:` media
  /// types as `media`, opting into relative URLs for specific contexts
  /// (such as `navigation`), and listing URL properties of catalogs the host
  /// can't edit.
  const PermissiveUrlSecurityPolicy({
    this.allowedMediaDataTypes = const <String>[],
    this.allowRelative = const <UrlContext>{},
    this.urlProperties,
  });

  @override
  final List<String> allowedMediaDataTypes;

  @override
  final Set<UrlContext> allowRelative;

  @override
  final UrlPropertyMap? urlProperties;

  @override
  String? sanitizeUrl(String url, UrlContext context, {UrlCheckInfo? info}) =>
      checkUrlBaseline(
        url,
        context,
        allowedMediaDataTypes: allowedMediaDataTypes,
        allowRelative: allowRelative,
      );
}

/// The policy used where none is configured.
///
/// Package-internal.
const UrlSecurityPolicy defaultUrlSecurityPolicy =
    PermissiveUrlSecurityPolicy();

/// The scheme-level kind of a URL that passed the baseline checks.
///
/// Package-internal.
enum BaselineUrlKind { http, relative, data, mailto, tel }

/// Whether [url] has a C0/C1 control character, ASCII or Unicode
/// `White_Space` character, Unicode format character (`Cf`, including
/// `U+FEFF`), DEL, or backslash. URL parsers strip or ignore some of them
/// and browsers treat backslashes as path separators, either of which can
/// hide a different host from a check.
///
/// A loop over the code units rather than a regular expression, which is
/// several times slower on a `data:` URL megabytes long.
bool _hasUnsafeCharacter(String url) {
  for (var i = 0; i < url.length; i++) {
    final int unit = url.codeUnitAt(i);
    if (unit < 0x80) {
      if (unit <= 0x20 || unit == 0x7f || unit == 0x5c) return true;
      continue;
    }
    // C1 control characters (U+0080..U+009F, including U+0085 NEL).
    if (unit <= 0x9f) return true;
    if (_isUnsafeBmpUnit(unit)) return true;
    if (unit >= 0xd800 && unit <= 0xdbff && i + 1 < url.length) {
      final int low = url.codeUnitAt(i + 1);
      if (low >= 0xdc00 && low <= 0xdfff) {
        final int rune = 0x10000 + ((unit - 0xd800) << 10) + (low - 0xdc00);
        if (_isUnsafeSupplementaryRune(rune)) return true;
        i++;
      }
    }
  }
  return false;
}

/// Whether BMP code unit [unit] (>= 0xA0) is Unicode `White_Space` or `Cf`
/// (Format, including U+FEFF BOM).
bool _isUnsafeBmpUnit(int unit) =>
    unit == 0x00a0 ||
    unit == 0x00ad ||
    (unit >= 0x0600 && unit <= 0x0605) ||
    unit == 0x061c ||
    unit == 0x06dd ||
    unit == 0x070f ||
    unit == 0x0890 ||
    unit == 0x0891 ||
    unit == 0x08e2 ||
    unit == 0x1680 ||
    unit == 0x180e ||
    (unit >= 0x2000 && unit <= 0x200f) ||
    (unit >= 0x2028 && unit <= 0x202f) ||
    unit == 0x205f ||
    (unit >= 0x2060 && unit <= 0x2064) ||
    (unit >= 0x2066 && unit <= 0x206f) ||
    unit == 0x3000 ||
    unit == 0xfeff ||
    (unit >= 0xfff9 && unit <= 0xfffb);

/// Whether supplementary code point [rune] is Unicode `Cf` (Format).
bool _isUnsafeSupplementaryRune(int rune) =>
    rune == 0x110bd ||
    rune == 0x110cd ||
    (rune >= 0x13430 && rune <= 0x1343f) ||
    (rune >= 0x1bca0 && rune <= 0x1bca3) ||
    (rune >= 0x1d173 && rune <= 0x1d17a) ||
    rune == 0xe0001 ||
    (rune >= 0xe0020 && rune <= 0xe007f);

final RegExp _scheme = RegExp(r'^([a-zA-Z][a-zA-Z0-9+.-]*):');
// `https://` followed by a host, not by another slash (which a WHATWG URL
// parser would skip, turning `https:///evil.example` into a host).
final RegExp _httpWithAuthority = RegExp(
  r'^https?://[^/?#]',
  caseSensitive: false,
);
// The authority of a URL written with `//`, as written.
final RegExp _rawAuthority = RegExp(r'^[a-zA-Z][a-zA-Z0-9+.-]*://([^/?#]*)');
final RegExp _asciiDigits = RegExp(r'^(?:0|[1-9][0-9]*)$');
final RegExp _dataMediaTypeWithSep = RegExp(
  r'^data:([a-z0-9!#$&^_.+-]+/[a-z0-9!#$&^_.+-]+)[;,]',
  caseSensitive: false,
);

bool _isAllowedDataMediaUrl(String url, List<String> allowedMediaDataTypes) {
  if (!url.contains(',')) return false;
  final String? mediaType = _dataMediaTypeWithSep
      .firstMatch(url)
      ?.group(1)
      ?.toLowerCase();
  if (mediaType == null) return false;
  if (allowedMediaDataTypes.any((t) => t.toLowerCase() == mediaType)) {
    return true;
  }
  return (mediaType.startsWith('image/') ||
          mediaType.startsWith('audio/') ||
          mediaType.startsWith('video/')) &&
      mediaType != 'image/svg+xml';
}

/// Runs the built-in baseline checks every URL passes before and after a
/// policy, whatever the policy is, and returns the kind of URL, or null when
/// the baseline rejects it.
///
/// 1. Control characters, spaces, and backslashes are rejected anywhere in
///    the URL, including at its ends.
/// 2. `http:` and `https:` URLs need `//`, a host, and no userinfo (`@` in
///    the authority is rejected, as are `https:evil.example` and
///    protocol-relative `//evil.example`). A host whose last label is a
///    number must be a dotted-decimal IPv4 address (see
///    [isAmbiguousNumericHost]), and a host may not contain non-ASCII
///    characters or escapes browsers reject.
/// 3. `data:` URLs are allowed only as `media`, only with an `image/*`,
///    `audio/*`, or `video/*` type (excluding `image/svg+xml` unless opted in
///    via [allowedMediaDataTypes]), or another type listed in
///    [allowedMediaDataTypes].
/// 4. `mailto:` and `tel:` are allowed only as `navigation`.
/// 5. Relative URLs are allowed as `media`, allowed as `navigation` only
///    when [allowRelative] includes [UrlContext.navigation], and never
///    allowed as `embed`.
/// 6. Every other scheme (`javascript:`, `file:`, `blob:`, and so on) is
///    rejected.
///
/// Package-internal.
BaselineUrlKind? classifyBaselineUrl(
  Object? url,
  UrlContext context, {
  List<String> allowedMediaDataTypes = const <String>[],
  Set<UrlContext> allowRelative = const <UrlContext>{},
}) {
  if (url is! String || url.isEmpty || _hasUnsafeCharacter(url)) {
    return null;
  }
  final String? scheme = _scheme.firstMatch(url)?.group(1)?.toLowerCase();
  if (scheme == null) {
    if (url.startsWith('//')) return null;
    if (context == UrlContext.media) return BaselineUrlKind.relative;
    if (context == UrlContext.navigation &&
        allowRelative.contains(UrlContext.navigation)) {
      return BaselineUrlKind.relative;
    }
    return null;
  }
  switch (scheme) {
    case 'http':
    case 'https':
      return _baselineHttpUrl(url) == null ? null : BaselineUrlKind.http;
    case 'data':
      if (context != UrlContext.media) return null;
      return _isAllowedDataMediaUrl(url, allowedMediaDataTypes)
          ? BaselineUrlKind.data
          : null;
    case 'mailto':
      return context == UrlContext.navigation ? BaselineUrlKind.mailto : null;
    case 'tel':
      return context == UrlContext.navigation ? BaselineUrlKind.tel : null;
    default:
      return null;
  }
}

// A decimal number, or a `0x` hexadecimal one (which may have no digits), as
// the WHATWG URL parser reads the last label of a host.
final RegExp _numericLabel = RegExp(r'^(?:[0-9]+|0x[0-9a-f]*)$');
final RegExp _ipv4Part = RegExp(r'^(?:0|[1-9][0-9]{0,2})$');

/// Whether [host], as `Uri` parsed it (lower case), ends in a number without
/// being a dotted-decimal IPv4 address: four parts from 0 to 255 without
/// leading zeros.
///
/// Browsers read shorthand, octal, and hexadecimal forms such as `127.1`,
/// `0177.0.0.1`, `0x7f.0.0.1`, and `2130706433` as `127.0.0.1`, and reject
/// other hosts ending in a number (`256.0.0.1`, `1.2.3.4.5`, `foo.0x10`),
/// while `Uri` keeps them all as names. One trailing dot is ignored, as
/// browsers do, so `127.1.` is caught too. IPv6 addresses never match.
///
/// Package-internal.
bool isAmbiguousNumericHost(String host) {
  if (host.contains(':')) return false;
  final List<String> labels = host.split('.');
  if (labels.length > 1 && labels.last.isEmpty) labels.removeLast();
  if (!_numericLabel.hasMatch(labels.last)) return false;
  return labels.length != 4 ||
      !labels.every(
        (label) => _ipv4Part.hasMatch(label) && int.parse(label) <= 255,
      );
}

/// Whether [host], as `Uri` parsed it, keeps a percent escape, which the
/// baseline blocks.
///
/// `Uri` decodes escapes of unreserved characters (`%2E` is `.`), and keeps
/// or adds one for everything else: other ASCII characters (`%40`, `%00`),
/// a `%` that starts no valid escape (as `%25`), and every non-ASCII
/// character (`faß.de` is `fa%C3%9F.de`). Browsers reject the ASCII ones in a
/// host, and convert non-ASCII hosts with IDNA rules `Uri` doesn't follow,
/// some of them (fullwidth digits and dots, soft hyphens) into numeric IPv4
/// hosts.
bool _hasEscapedHostCharacter(String host) => host.contains('%');

/// Returns [url] if it passes the baseline checks of [classifyBaselineUrl],
/// or null if it does not.
///
/// Package-internal.
String? checkUrlBaseline(
  Object? url,
  UrlContext context, {
  List<String> allowedMediaDataTypes = const <String>[],
  Set<UrlContext> allowRelative = const <UrlContext>{},
}) =>
    classifyBaselineUrl(
          url,
          context,
          allowedMediaDataTypes: allowedMediaDataTypes,
          allowRelative: allowRelative,
        ) ==
        null
    ? null
    : url! as String;

/// The parsed URL of an absolute `http(s)` [url] with a non-empty host, or
/// null when it can't be parsed, has userinfo (`@` in the authority), has no
/// host, or has a port above 65535 or with characters other than ASCII digits
/// (both of which `Uri` accepts, as `:8080\u00a0`, but the other SDKs' URL
/// parsers reject).
///
/// Package-internal.
Uri? parseUrlHost(String url) {
  final String authority = _rawAuthority.firstMatch(url)?.group(1) ?? '';
  if (authority.contains('@')) return null;
  final int portStart = authority.lastIndexOf(':');
  if (portStart > authority.lastIndexOf(']') &&
      !_asciiDigits.hasMatch(authority.substring(portStart + 1))) {
    return null;
  }
  final Uri? parsed = Uri.tryParse(url);
  if (parsed == null || parsed.host.isEmpty) return null;
  if (parsed.hasPort) {
    // `Uri.port` parses the port on read and throws when it doesn't fit in
    // an int, such as `:99999999999999999999`.
    final int? port = int.tryParse(
      RegExp(r':(\d*)$').firstMatch(parsed.authority)?.group(1) ?? '',
    );
    if (port == null || port > 65535) return null;
  }
  return parsed;
}

/// Checks [url] with the baseline, then [policy], then the baseline again
/// on what the policy returned, and returns the URL to use or null when it
/// is blocked. A policy that throws blocks the URL.
///
/// It reports nothing, so it suits code outside a surface, such as an agent
/// checking a payload before sending it. Components and functions call
/// `sanitizeUrl` on the context they receive instead, which also reports a
/// blocked URL.
String? applyUrlSecurityPolicy(
  UrlSecurityPolicy policy,
  Object? url,
  UrlContext context, {
  UrlCheckInfo? info,
}) {
  final List<String> allowedTypes = policy.allowedMediaDataTypes;
  final Set<UrlContext> allowRelative = policy.allowRelative;
  if (checkUrlBaseline(
        url,
        context,
        allowedMediaDataTypes: allowedTypes,
        allowRelative: allowRelative,
      ) ==
      null) {
    return null;
  }
  // A permissive policy only repeats the baseline, which a long `data:` URL
  // makes costly.
  if (policy.runtimeType == PermissiveUrlSecurityPolicy) return url! as String;
  final String? result;
  try {
    result = policy.sanitizeUrl(url! as String, context, info: info);
  } catch (_) {
    return null;
  }
  if (result == null) return null;
  return result == url
      ? result
      : checkUrlBaseline(
          result,
          context,
          allowedMediaDataTypes: allowedTypes,
          allowRelative: allowRelative,
        );
}

bool _hasEmptyHostLabel(String host) {
  if (host.contains(':')) return false;
  final String trimmed = host.endsWith('.')
      ? host.substring(0, host.length - 1)
      : host;
  if (trimmed.isEmpty) return true;
  return trimmed.split('.').any((label) => label.isEmpty);
}

/// The parsed form of the `http(s)` [url] when its host passes the baseline
/// checks of [classifyBaselineUrl], or null.
Uri? _baselineHttpUrl(String url) {
  // Without `//` (as in `https:evil.example`) a URL has no host.
  if (!_httpWithAuthority.hasMatch(url)) return null;
  final Uri? parsed = parseUrlHost(url);
  // `Uri` keeps an IPvFuture literal such as `[v1.x]` in brackets as the
  // host; browsers reject it.
  return parsed == null ||
          parsed.host.startsWith('[') ||
          _hasEscapedHostCharacter(parsed.host) ||
          _hasEmptyHostLabel(parsed.host) ||
          isAmbiguousNumericHost(parsed.host)
      ? null
      : parsed;
}

/// Returns a form of [url] that is safe to log, as `URL_BLOCKED` warnings
/// carry it in `redactedUrl`.
///
/// 1. An `http(s)` URL without unsafe characters whose host passes the
///    baseline host checks gives `scheme://host[:port]`, with the host
///    written as the allowlist compares it (percent-decoded, lower case, one
///    trailing dot dropped, an IPv6 address in brackets in compressed form)
///    and a default port left out. Any other `http(s)` URL gives `scheme:`.
/// 2. A `data:` URL gives `data:<type>/<subtype>`, or `data:` without one.
/// 3. Any other scheme gives `scheme:`, and a relative URL gives `relative`.
///
/// The user info, path, query, fragment, and `data:` payload, any of which
/// may carry exfiltrated data, never appear.
String redactUrl(String url) {
  final String? scheme = _scheme.firstMatch(url)?.group(1)?.toLowerCase();
  if (scheme == null) return 'relative';
  if (scheme == 'data') {
    final String? mediaType = !_hasUnsafeCharacter(url) && url.contains(',')
        ? _dataMediaTypeWithSep.firstMatch(url)?.group(1)
        : null;
    return mediaType == null ? 'data:' : 'data:${mediaType.toLowerCase()}';
  }
  final Uri? parsed =
      (scheme == 'http' || scheme == 'https') && !_hasUnsafeCharacter(url)
      ? _baselineHttpUrl(url)
      : null;
  if (parsed == null) return '$scheme:';
  final String lower = parsed.host.toLowerCase();
  final String host = lower.contains(':')
      ? '[${_compressIPv6(lower)}]'
      : lower.endsWith('.')
      ? lower.substring(0, lower.length - 1)
      : lower;
  return parsed.hasPort && parsed.port != (scheme == 'http' ? 80 : 443)
      ? '$scheme://$host:${parsed.port}'
      : '$scheme://$host';
}

/// The IPv6 address [host] (without brackets) in the form browsers write it
/// (RFC 5952): lower-case hex groups without leading zeros, and the longest
/// run of two or more zero groups written `::`.
String _compressIPv6(String host) {
  final List<int> bytes;
  try {
    bytes = Uri.parseIPv6Address(host);
  } on FormatException {
    return host.toLowerCase();
  }
  final List<int> groups = [
    for (var i = 0; i < bytes.length; i += 2) (bytes[i] << 8) | bytes[i + 1],
  ];
  var bestStart = -1;
  var bestLength = 1;
  for (var i = 0; i < groups.length;) {
    if (groups[i] != 0) {
      i++;
      continue;
    }
    var end = i;
    while (end < groups.length && groups[end] == 0) {
      end++;
    }
    if (end - i > bestLength) {
      bestStart = i;
      bestLength = end - i;
    }
    i = end;
  }
  String hex(Iterable<int> part) =>
      part.map((group) => group.toRadixString(16)).join(':');
  if (bestStart < 0) return hex(groups);
  return '${hex(groups.take(bestStart))}::'
      '${hex(groups.skip(bestStart + bestLength))}';
}

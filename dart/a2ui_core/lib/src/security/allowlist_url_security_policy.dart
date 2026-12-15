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

import 'url_security_policy.dart';

/// Rewrites an allowed URL, for example to route it through a proxy.
/// Returns the URL to use, or null to block it.
typedef UrlRewriteHook = String? Function(
  String url,
  UrlContext context,
  UrlCheckInfo? info,
);

/// A policy that limits each URL context to a list of hosts.
///
/// Host entries are exact hosts (`cdn.example.com`) or subdomain wildcards
/// (`*.example.com`, which matches `a.example.com` and `a.b.example.com` but
/// not `example.com`), compared case-insensitively. An entry with a port
/// (`localhost:8080`) matches only that port; one without matches any port.
/// Entries match ASCII hosts only (the baseline blocks a host such as
/// `faß.de`), so list an internationalized name in its punycode form and
/// expect only URLs written that way to pass. An IPv6 entry (`[::1]`)
/// matches the same address in any valid form (`[0:0::1]`).
///
/// Omitted contexts fail closed: leaving out `media`, `navigation`, or
/// `embed` defaults to an empty list, blocking every `http(s)` and relative
/// URL in that context (unless `allowRelative` opts in). Only `https:` URLs
/// are allowed by default; list a context in `allowHttp` to opt into
/// plaintext `http:` for that context. URLs without a host (`data:` media,
/// `mailto:` and `tel:` links) make no request to a server, so the lists
/// don't apply to them; the baseline still limits them to their contexts.
///
/// ```dart
/// MessageProcessor(
///   catalogs: [BasicCatalog.v1_0()],
///   urlSecurityPolicy: AllowlistUrlSecurityPolicy(
///     media: ['cdn.example.com', '*.googleusercontent.com'],
///     navigation: ['*.example.com'],
///     rewrite: {
///       UrlContext.media: (url, _, __) =>
///           'https://proxy.example.com/?u=${Uri.encodeComponent(url)}',
///     },
///   ),
/// );
/// ```
class AllowlistUrlSecurityPolicy extends UrlSecurityPolicy {
  /// Creates an allowlist policy from host lists per context (omitted
  /// contexts default to empty lists), plus the contexts that allow relative
  /// URLs ([allowRelative]), the contexts that opt into plaintext `http:`
  /// ([allowHttp]), rewrite hooks per context ([rewrite], whose output still
  /// has to pass the baseline), the SVG data URL opt-in, and URL properties
  /// of catalogs the host can't edit.
  ///
  /// Throws [ArgumentError] if a host entry is not a host, a host with a
  /// port, or a `*.` subdomain wildcard, if it has non-ASCII characters
  /// (list the punycode form instead), or if it is a numeric host other than
  /// a dotted-decimal IPv4 address (such as `127.1`), which the baseline
  /// blocks.
  AllowlistUrlSecurityPolicy({
    List<String>? media,
    List<String>? navigation,
    List<String>? embed,
    Set<UrlContext> allowRelative = const {},
    Set<UrlContext> allowHttp = const {},
    Map<UrlContext, UrlRewriteHook> rewrite = const {},
    this.allowedMediaDataTypes = const <String>[],
    this.urlProperties,
  }) : _allowRelative = Set.unmodifiable(allowRelative),
       _allowHttp = Set.unmodifiable(allowHttp),
       _rewrite = Map.unmodifiable(rewrite),
       _matchers = Map.unmodifiable({
         UrlContext.media: _HostMatcher.compile(
           media ?? const <String>[],
           UrlContext.media,
         ),
         UrlContext.navigation: _HostMatcher.compile(
           navigation ?? const <String>[],
           UrlContext.navigation,
         ),
         UrlContext.embed: _HostMatcher.compile(
           embed ?? const <String>[],
           UrlContext.embed,
         ),
       });

  @override
  final List<String> allowedMediaDataTypes;

  @override
  Set<UrlContext> get allowRelative => _allowRelative;

  @override
  final UrlPropertyMap? urlProperties;

  final Map<UrlContext, _HostMatcher> _matchers;
  final Set<UrlContext> _allowRelative;
  final Set<UrlContext> _allowHttp;
  final Map<UrlContext, UrlRewriteHook> _rewrite;

  @override
  String? sanitizeUrl(String url, UrlContext context, {UrlCheckInfo? info}) {
    final BaselineUrlKind? kind = classifyBaselineUrl(
      url,
      context,
      allowedMediaDataTypes: allowedMediaDataTypes,
      allowRelative: _allowRelative,
    );
    if (kind == null) return null;
    final _HostMatcher matcher = _matchers[context]!;
    if (kind == BaselineUrlKind.relative && !_allowRelative.contains(context)) {
      return null;
    }
    if (kind == BaselineUrlKind.http) {
      if (url.length >= 5 &&
          url.substring(0, 5).toLowerCase() == 'http:' &&
          !_allowHttp.contains(context)) {
        return null;
      }
      if (!matcher.matches(url)) return null;
    }
    final UrlRewriteHook? rewrite = _rewrite[context];
    if (rewrite == null) return url;
    // The SDK checks the result again anyway; this covers hosts that call
    // the policy themselves.
    return checkUrlBaseline(
      rewrite(url, context, info),
      context,
      allowedMediaDataTypes: allowedMediaDataTypes,
      allowRelative: _allowRelative,
    );
  }
}

/// The compiled host list of one context.
class _HostMatcher {
  _HostMatcher(this._exact, this._suffixes, this._withPort);

  /// Compiles [hosts], the list for [context].
  factory _HostMatcher.compile(List<String> hosts, UrlContext context) {
    final exact = <String>{};
    final suffixes = <String>[];
    var withPort = false;
    for (final entry in hosts) {
      final bool isWildcard = entry.startsWith('*.');
      final String bare = isWildcard ? entry.substring(2) : entry;
      if (bare.runes.any((rune) => rune > 0x7f) ||
          _escapedNonAscii.hasMatch(bare)) {
        throw ArgumentError.value(
          entry,
          context.jsonValue,
          'Hosts with non-ASCII characters never match. List an '
          'internationalized host in its punycode form, such as '
          "'xn--fa-hia.de'.",
        );
      }
      final String? host = _normalizeHostEntry(bare);
      if (host == null) {
        throw ArgumentError.value(
          entry,
          context.jsonValue,
          "Use a host such as 'cdn.example.com', a host with a port, or a "
          "subdomain wildcard such as '*.example.com'.",
        );
      }
      _rejectUnmatchable(entry, bare, host, isWildcard, context);
      if (_explicitPort.hasMatch(entry)) withPort = true;
      if (isWildcard) {
        suffixes.add('.$host');
      } else {
        exact.add(host);
      }
    }
    return _HostMatcher(exact, suffixes, withPort);
  }

  /// Throws [ArgumentError] for an entry that is a host but could never
  /// match one: one with a percent escape, a port above 65535, an address in
  /// brackets that isn't IPv6, a numeric host the baseline blocks, or a
  /// wildcard over an IP address.
  static void _rejectUnmatchable(
    String entry,
    String bare,
    String host,
    bool isWildcard,
    UrlContext context,
  ) {
    String? problem;
    final String? bareHost = Uri.tryParse('https://$bare')?.host;
    final String? port = _explicitPort.firstMatch(bare)?.group(1);
    if (bareHost == null ||
        bareHost.contains('%') ||
        bareHost.startsWith('[')) {
      problem =
          'The entry is not a host a URL can have: it has a percent escape '
          'or an address in brackets that is not IPv6.';
    } else if (port != null && (int.tryParse(port) ?? 65536) > 65535) {
      problem = 'A port must be at most 65535.';
    } else if (isAmbiguousNumericHost(bareHost)) {
      problem =
          'Numeric hosts must be IPv4 addresses in dotted-decimal form, such '
          "as '127.0.0.1'.";
    } else if (isWildcard &&
        (bareHost.contains(':') ||
            _dottedDecimal.hasMatch(bareHost) ||
            !bareHost.contains('.'))) {
      problem =
          'A subdomain wildcard needs a multi-label domain name, not an IP '
          'address or single-label TLD.';
    }
    if (problem != null) {
      throw ArgumentError.value(entry, context.jsonValue, problem);
    }
  }

  static final RegExp _dottedDecimal = RegExp(r'^[0-9.]+$');
  static final RegExp _escapedNonAscii = RegExp(
    '%[89a-f][0-9a-f]',
    caseSensitive: false,
  );

  /// Exact hosts.
  final Set<String> _exact;

  /// Subdomain suffixes, with a leading dot, for wildcards.
  final List<String> _suffixes;

  /// Whether an entry has a port, so the comparison also tries `host:port`.
  final bool _withPort;

  static final RegExp _invalidEntryCharacters = RegExp(r'[/?#@*%\s\\]');
  static final RegExp _explicitPort = RegExp(r':(\d+)$');
  static final RegExp _portDigits = RegExp(r'^(?:0|[1-9][0-9]*)$');

  /// Normalizes a host entry the way the URL parser normalizes hosts (lower
  /// case, no trailing dot), keeping a port written out even when it is the
  /// scheme's default, or returns null if the entry is not a bare host with
  /// an optional port.
  static String? _normalizeHostEntry(String entry) {
    if (entry.isEmpty ||
        entry.startsWith('.') ||
        _invalidEntryCharacters.hasMatch(entry)) {
      return null;
    }
    // `Uri` reads a port such as `+80` or `-1` as no port at all, which
    // would let the entry match every port.
    final int portStart = entry.lastIndexOf(':');
    final bool hasPort = portStart > entry.lastIndexOf(']');
    if (hasPort && !_portDigits.hasMatch(entry.substring(portStart + 1))) {
      return null;
    }
    final String rawHost = hasPort ? entry.substring(0, portStart) : entry;
    if (rawHost.isEmpty || rawHost.endsWith('.') || rawHost.contains('..')) {
      return null;
    }
    final Uri? parsed = Uri.tryParse('https://$entry');
    if (parsed == null) return null;
    final String host = _canonicalHost(parsed.host);
    if (host.isEmpty) return null;
    final String? port = _explicitPort.firstMatch(entry)?.group(1);
    if (port == null) return host;
    final int? number = int.tryParse(port);
    return number == null ? null : '$host:$number';
  }

  /// [host] as `Uri` parsed it, in the form both sides of a comparison use:
  /// lower case without a trailing dot, and an IPv6 address written out in
  /// full (`0:0:0:0:0:0:0:1` for `::1` and `0:0::1`), so every valid form of
  /// one address compares equal.
  static String _canonicalHost(String host) {
    final String lower = host.toLowerCase();
    if (lower.contains(':')) {
      try {
        final List<int> bytes = Uri.parseIPv6Address(lower);
        return [
          for (var i = 0; i < bytes.length; i += 2)
            ((bytes[i] << 8) | bytes[i + 1]).toRadixString(16),
        ].join(':');
      } on FormatException {
        return lower;
      }
    }
    return lower.endsWith('.') ? lower.substring(0, lower.length - 1) : lower;
  }

  /// Whether the host of [url], an `http(s)` URL that passed the baseline,
  /// is on the list.
  bool matches(String url) {
    final Uri? parsed = parseUrlHost(url);
    // The baseline already blocked hosts with non-ASCII characters, which
    // `Uri` percent-encodes; this keeps them from ever matching.
    if (parsed == null || parsed.host.contains('%')) return false;
    final String host = _canonicalHost(parsed.host);
    final candidates = [host, if (_withPort) '$host:${parsed.port}'];
    return candidates.any(
      (candidate) =>
          _exact.contains(candidate) ||
          _suffixes.any((suffix) => candidate.endsWith(suffix)),
    );
  }
}

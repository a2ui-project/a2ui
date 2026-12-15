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

/// The built-in checks that every URL passes before and after a ``URLSecurityPolicy``, whatever
/// the policy is.
///
/// The baseline blocks a URL that:
///
/// 1. Is empty.
/// 2. Contains an ASCII control character, a space, or a backslash anywhere. URL parsers drop or
///    trim some of these and read `\` as `/`, which can hide a scheme or a host.
/// 3. Uses `http:` or `https:` without `//` followed by a host, such as `https:evil.example` or
///    `https:///evil.example`, or includes userinfo (`@` in the authority).
/// 4. Starts with `//` (a protocol-relative URL).
/// 5. Uses `http:` or `https:` with a host that, once percent-decoded, has a non-ASCII character,
///    or whose last label is a number while the host isn't a dotted-decimal IPv4 address such as
///    `127.0.0.1`. URL parsers disagree on these hosts (see ``IPAddressHost``).
///
/// What passes then depends on the context:
///
/// - ``URLContext/media``: `http(s)` URLs with a host, `data:` URLs with an `image/*`, `audio/*`,
///   or `video/*` media type (except `data:image/svg+xml` unless allowed), and relative URLs.
/// - ``URLContext/navigation``: `http(s)` URLs with a host, `mailto:`, and `tel:` (relative URLs
///   are blocked by default unless opted in via `allowRelative`).
/// - ``URLContext/embed``: `http(s)` URLs with a host.
///
/// Every other scheme, such as `javascript:`, `file:`, or `blob:`, is blocked. An allowed URL is
/// returned exactly as written.
public enum URLBaseline {
  /// The scheme-level kind of a URL that passed the baseline checks.
  enum Kind: Equatable, Sendable {
    case http
    case relative
    case data
    case mailto
    case tel
  }

  /// Returns `url` if it passes the baseline checks for `context`, or `nil` if it does not.
  ///
  /// - Parameters:
  ///   - url: The URL to check.
  ///   - context: How the renderer uses the URL.
  ///   - allowedMediaDataTypes: Extra `data:` media types allowed as media.
  ///   - allowRelative: Contexts where relative URLs are opted in (such as
  ///     ``URLContext/navigation``).
  /// - Returns: `url` unchanged, or `nil` when the baseline blocks it.
  public static func check(
    _ url: String,
    context: URLContext,
    allowedMediaDataTypes: [String] = [],
    allowRelative: Set<URLContext> = []
  ) -> String? {
    classify(
      url,
      context: context,
      allowedMediaDataTypes: allowedMediaDataTypes,
      allowRelative: allowRelative
    ) == nil ? nil : url
  }

  /// Returns the kind of `url`, or `nil` when the baseline blocks it in `context`.
  static func classify(
    _ url: String,
    context: URLContext,
    allowedMediaDataTypes: [String],
    allowRelative: Set<URLContext> = []
  ) -> Kind? {
    guard !url.isEmpty, !containsUnsafeCharacter(url) else { return nil }
    guard let scheme = scheme(of: url) else {
      if url.utf8.starts(with: "//".utf8) { return nil }
      if context == .media || (context == .navigation && allowRelative.contains(.navigation)) {
        return .relative
      }
      return nil
    }
    switch scheme {
    case "http", "https":
      return HTTPAuthority(url) == nil ? nil : .http
    case "data":
      guard context == .media,
        let mediaType = dataMediaType(of: url),
        mediaType.isTerminated
      else {
        return nil
      }
      let normalized = "\(mediaType.type)/\(mediaType.subtype)".lowercased()
      if allowedMediaDataTypes.contains(where: { $0.lowercased() == normalized }) {
        return .data
      }
      guard ["image", "audio", "video"].contains(mediaType.type),
        mediaType.subtype != "svg+xml"
      else {
        return nil
      }
      return .data
    case "mailto":
      return context == .navigation ? .mailto : nil
    case "tel":
      return context == .navigation ? .tel : nil
    default:
      return nil
    }
  }

  /// Returns a form of `url` that is safe to log, as ``URLBlockedWarning/redactedURL`` carries
  /// it.
  ///
  /// - An `http(s)` URL without unsafe characters whose host passes the baseline host checks
  ///   becomes `scheme://host[:port]`, with the host written as an allowlist compares it
  ///   (percent-decoded, lowercase, without one trailing dot, IPv6 in compressed form) and
  ///   without a default port. Any other `http(s)` URL becomes `scheme:`.
  /// - A `data:` URL becomes `data:<type>/<subtype>`, or `data:` without a media type.
  /// - A relative URL becomes `relative`, and any other URL `<scheme>:`.
  ///
  /// The path, query, fragment, user info, and `data:` payload, any of which may carry
  /// exfiltrated data, are dropped.
  ///
  /// ```swift
  /// // "https://cdn.example.com"
  /// URLBaseline.redact("https://CDN.example.com:443/a.png?t=1")
  /// ```
  public static func redact(_ url: String) -> String {
    guard let scheme = scheme(of: url) else { return "relative" }
    if scheme == "data" {
      guard !containsUnsafeCharacter(url),
        let mediaType = dataMediaType(of: url),
        mediaType.isTerminated
      else {
        return "data:"
      }
      return "data:\(mediaType.type)/\(mediaType.subtype)"
    }
    if scheme == "http" || scheme == "https", !containsUnsafeCharacter(url),
      let authority = HTTPAuthority(url)
    {
      return authority.origin
    }
    return "\(scheme):"
  }

  /// Returns the lowercased scheme `url` starts with, or `nil` if it has none (a relative URL).
  ///
  /// A scheme is an ASCII letter followed by letters, digits, `+`, `-`, or `.`, and ends at the
  /// first `:`.
  static func scheme(of url: String) -> String? {
    var scheme: [UInt8] = []
    for byte in url.utf8 {
      if byte == UInt8(ascii: ":") {
        return scheme.isEmpty ? nil : String(decoding: scheme, as: UTF8.self).lowercased()
      }
      let isSchemeByte =
        scheme.isEmpty
        ? isASCIILetter(byte)
        : isASCIILetter(byte) || isASCIIDigit(byte) || byte == UInt8(ascii: "+")
          || byte == UInt8(ascii: "-") || byte == UInt8(ascii: ".")
      guard isSchemeByte else { return nil }
      scheme.append(byte)
    }
    return nil
  }

  /// The media type at the start of a `data:` URL.
  struct DataMediaType {
    /// The lowercased type, such as `image`.
    let type: String
    /// The lowercased subtype, such as `png`.
    let subtype: String
    /// Whether `;` or `,` follows the media type, as the baseline requires.
    let isTerminated: Bool
  }

  /// Returns the media type that follows `data:` in `url`, or `nil` if there is none.
  private static func dataMediaType(of url: String) -> DataMediaType? {
    var bytes = url.utf8.dropFirst("data:".utf8.count).makeIterator()
    var type: [UInt8] = []
    var subtype: [UInt8] = []
    var isInSubtype = false
    while let byte = bytes.next() {
      if !isInSubtype, byte == UInt8(ascii: "/"), !type.isEmpty {
        isInSubtype = true
        continue
      }
      guard isMediaTypeByte(byte) else {
        guard isInSubtype, !subtype.isEmpty else { return nil }
        let hasComma: Bool
        if byte == UInt8(ascii: ",") {
          hasComma = true
        } else if byte == UInt8(ascii: ";") {
          var foundComma = false
          while let next = bytes.next() {
            if next == UInt8(ascii: ",") {
              foundComma = true
              break
            }
          }
          hasComma = foundComma
        } else {
          hasComma = false
        }
        return DataMediaType(
          type: String(decoding: type, as: UTF8.self).lowercased(),
          subtype: String(decoding: subtype, as: UTF8.self).lowercased(),
          isTerminated: hasComma
        )
      }
      if isInSubtype {
        subtype.append(byte)
      } else {
        type.append(byte)
      }
    }
    guard isInSubtype, !subtype.isEmpty else { return nil }
    return DataMediaType(
      type: String(decoding: type, as: UTF8.self).lowercased(),
      subtype: String(decoding: subtype, as: UTF8.self).lowercased(),
      isTerminated: false
    )
  }

  /// Whether `url` contains a C0/C1 control character, DEL, Unicode whitespace, Unicode format
  /// character (`Cf`, including BOM U+FEFF), or backslash.
  static func containsUnsafeCharacter(_ url: String) -> Bool {
    url.unicodeScalars.contains { scalar in
      scalar.value <= 0x20
        || (0x7F...0x9F).contains(scalar.value)
        || scalar.value == 0x5C
        || scalar.properties.isWhitespace
        || scalar.properties.generalCategory == .format
    }
  }

  private static func isMediaTypeByte(_ byte: UInt8) -> Bool {
    isASCIILetter(byte) || isASCIIDigit(byte) || "!#$&^_.+-".utf8.contains(byte)
  }

  private static func isASCIILetter(_ byte: UInt8) -> Bool {
    (UInt8(ascii: "a")...UInt8(ascii: "z")).contains(byte)
      || (UInt8(ascii: "A")...UInt8(ascii: "Z")).contains(byte)
  }

  private static func isASCIIDigit(_ byte: UInt8) -> Bool {
    (UInt8(ascii: "0")...UInt8(ascii: "9")).contains(byte)
  }
}

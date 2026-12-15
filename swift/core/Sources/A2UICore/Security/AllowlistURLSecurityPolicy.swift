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

/// Rewrites a URL an ``AllowlistURLSecurityPolicy`` allowed, for example to route it through a
/// proxy. Returns the URL to use, or `nil` to block it.
public typealias URLRewriteHook = @Sendable (String, URLContext, URLCheckInfo?) -> String?

/// A policy that limits each URL context to a list of hosts.
///
/// Host entries are exact hosts (`cdn.example.com`) or subdomain wildcards (`*.example.com`,
/// which matches `a.example.com` and `a.b.example.com` but not `example.com`), compared without
/// regard to case. An entry with a port (`localhost:8080`) matches only that port; one without
/// matches any port.
///
/// Omitted contexts fail closed: leaving out `media`, `navigation`, or `embed` defaults to an
/// empty host list, blocking every `http(s)` and relative URL in that context (unless
/// `allowRelative` opts in). Only `https:` URLs are allowed by default; list a context in
/// `allowHTTP` to opt into plaintext `http:` for that context. URLs without a host (`data:` media,
/// `mailto:` and `tel:` links) make no request to a server, so the lists don't apply to them; the
/// baseline still limits them to their contexts.
///
/// A rewrite hook runs after the host check, and the baseline checks what it returns again.
///
/// ```swift
/// let policy = try AllowlistURLSecurityPolicy(
///   media: ["cdn.example.com", "*.googleusercontent.com"],
///   navigation: ["*.example.com"],
///   rewrite: [
///     .media: { url, _, _ in
///       let encoded = url.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? url
///       return "https://proxy.example.com/?u=\(encoded)"
///     }
///   ]
/// )
/// ```
public struct AllowlistURLSecurityPolicy: URLSecurityPolicy {
  public let allowedMediaDataTypes: [String]
  public let allowRelative: Set<URLContext>
  public let urlProperties: URLPropertyMap?
  private let hostLists: [URLContext: [AllowlistHostEntry]]
  private let allowHTTP: Set<URLContext>
  private let rewrite: [URLContext: URLRewriteHook]

  /// Creates an allowlist policy.
  ///
  /// - Parameters:
  ///   - media: Hosts that media URLs may point to. `nil` defaults to an empty list, blocking
  ///     every `http(s)` and relative media URL.
  ///   - navigation: Hosts that navigation URLs may point to. Defaults to an empty list when `nil`.
  ///   - embed: Hosts that embed URLs may point to. Defaults to an empty list when `nil`.
  ///   - allowRelative: Contexts that allow relative URLs. Blocked in every context by default.
  ///   - allowHTTP: Contexts that allow plaintext `http:` URLs in addition to `https:`. Only
  ///     `https:` is allowed by default.
  ///   - rewrite: Hooks that rewrite allowed URLs, per context.
  ///   - allowedMediaDataTypes: Extra `data:` media types allowed as media.
  ///   - urlProperties: URL properties of catalogs the host can't annotate.
  /// - Throws: `A2UIValidationError` if an entry is not a host, a host with a port, or a `*.`
  ///   wildcard.
  public init(
    media: [String]? = nil,
    navigation: [String]? = nil,
    embed: [String]? = nil,
    allowRelative: Set<URLContext> = [],
    allowHTTP: Set<URLContext> = [],
    rewrite: [URLContext: URLRewriteHook] = [:],
    allowedMediaDataTypes: [String] = [],
    urlProperties: URLPropertyMap? = nil
  ) throws {
    var hostLists: [URLContext: [AllowlistHostEntry]] = [:]
    let lists: [(URLContext, [String]?)] = [
      (.media, media), (.navigation, navigation), (.embed, embed),
    ]
    for (context, hosts) in lists {
      hostLists[context] = try (hosts ?? []).map { entry -> AllowlistHostEntry in
        guard let parsed = AllowlistHostEntry(entry) else {
          throw A2UIValidationError(
            "Invalid \(context.rawValue) host entry '\(entry)': use a host such as "
              + "'cdn.example.com', a host with a port, or a subdomain wildcard such as "
              + "'*.example.com'."
          )
        }
        return parsed
      }
    }
    self.hostLists = hostLists
    self.allowRelative = allowRelative
    self.allowHTTP = allowHTTP
    self.rewrite = rewrite
    self.allowedMediaDataTypes = allowedMediaDataTypes
    self.urlProperties = urlProperties
  }

  public func sanitizeURL(_ url: String, context: URLContext, info: URLCheckInfo?) -> String? {
    guard
      let kind = URLBaseline.classify(
        url,
        context: context,
        allowedMediaDataTypes: allowedMediaDataTypes,
        allowRelative: allowRelative
      )
    else {
      return nil
    }
    let entries = hostLists[context] ?? []
    switch kind {
    case .relative:
      guard allowRelative.contains(context) else { return nil }
    case .http:
      guard let authority = HTTPAuthority(url),
        authority.scheme == "https" || allowHTTP.contains(context),
        entries.contains(where: { $0.matches(authority) })
      else {
        return nil
      }
    case .data, .mailto, .tel:
      break
    }
    guard let hook = rewrite[context] else { return url }
    guard let rewritten = hook(url, context, info) else { return nil }
    // The baseline checks the rewritten URL here too, for hosts that call the policy directly
    // instead of through a surface.
    return rewritten == url
      ? url
      : URLBaseline.check(
        rewritten,
        context: context,
        allowedMediaDataTypes: allowedMediaDataTypes,
        allowRelative: allowRelative
      )
  }
}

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

/// The default policy: allows every URL that passes the built-in ``URLBaseline`` checks,
/// unchanged.
///
/// ```swift
/// // Same as leaving `urlSecurityPolicy` unset, but also allows SVG data URLs.
/// let processor = MessageProcessor(
///   catalogs: [catalog],
///   urlSecurityPolicy: PermissiveURLSecurityPolicy(allowedMediaDataTypes: ["image/svg+xml"])
/// )
/// ```
public struct PermissiveURLSecurityPolicy: URLSecurityPolicy {
  public let allowedMediaDataTypes: [String]
  public let allowRelative: Set<URLContext>
  public let urlProperties: URLPropertyMap?

  /// Creates a permissive policy.
  ///
  /// - Parameters:
  ///   - allowedMediaDataTypes: Extra `data:` media types allowed as media.
  ///   - allowRelative: Contexts where relative URLs are opted in (such as
  ///     ``URLContext/navigation``).
  ///   - urlProperties: URL properties of catalogs the host can't annotate.
  public init(
    allowedMediaDataTypes: [String] = [],
    allowRelative: Set<URLContext> = [],
    urlProperties: URLPropertyMap? = nil
  ) {
    self.allowedMediaDataTypes = allowedMediaDataTypes
    self.allowRelative = allowRelative
    self.urlProperties = urlProperties
  }

  public func sanitizeURL(_ url: String, context: URLContext, info: URLCheckInfo?) -> String? {
    URLBaseline.check(
      url,
      context: context,
      allowedMediaDataTypes: allowedMediaDataTypes,
      allowRelative: allowRelative
    )
  }
}

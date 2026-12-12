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

import A2UICore
import A2UISwiftUI
import Foundation

/// How ``A2UIText`` treats the targets of Markdown links.
struct MarkdownLinkPolicy {
  /// Strips every link target, so link syntax renders as plain text.
  static let stripped = MarkdownLinkPolicy(sanitizer: nil, info: nil)

  /// Checks link targets as navigation, or `nil` to strip them.
  let sanitizer: A2UIURLSanitizer?
  /// Where the links come from, for the policy and its warnings.
  let info: URLCheckInfo?

  /// Returns the target to keep for a link, or `nil` to render the link as plain text.
  ///
  /// A link without a scheme, such as `/docs`, has no base URL to resolve against here, so it
  /// renders as plain text without asking the policy.
  @MainActor
  func allowedTarget(for url: URL) -> URL? {
    guard let sanitizer, url.scheme != nil,
      let allowed = sanitizer(url.absoluteString, context: .navigation, info: info),
      let target = URL(string: allowed), target.scheme != nil
    else {
      return nil
    }
    return target
  }
}

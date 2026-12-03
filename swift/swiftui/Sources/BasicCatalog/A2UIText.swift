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
import BasicCatalog
import Foundation
import OrderedJSON
import SwiftUI

// MARK: - Component Implementation

@MainActor
extension BasicCatalogImplementation {
  public static let text = ComponentImplementation(api: BasicCatalogComponents.text) { node in
    A2UIText(node: node)
  }
}

// MARK: - View

/// SwiftUI component view for the A2UI Basic Catalog `Text` component.
///
/// Markdown link and image syntax renders as plain text by default. Set
/// ``A2UIMarkdownURLOptions/links`` (with `.environment(\.a2uiMarkdownURLOptions, .links)` or the
/// initializer) to render links whose targets the surface's URL security policy allows as
/// navigation; a blocked target stays plain text. Image syntax always renders as plain text,
/// since SwiftUI `Text` doesn't display Markdown images.
public struct A2UIText: View {
  /// Summary of the visible text and semantic formatting constructs rendered by ``A2UIText``.
  @_spi(Testing)
  public struct RenderedMarkdown: Sendable, Equatable {
    public let visibleText: String
    public let presentSemantics: Set<String>

    public init(visibleText: String, presentSemantics: Set<String>) {
      self.visibleText = visibleText
      self.presentSemantics = presentSemantics
    }
  }

  public let node: Node
  private let markdownURLOptions: A2UIMarkdownURLOptions?
  private let urlSanitizerOverride: A2UIURLSanitizer?
  @Environment(\.a2uiMarkdownURLOptions) private var environmentMarkdownURLOptions
  @Environment(\.a2uiURLSanitizer) private var urlSanitizer

  /// Creates the view.
  ///
  /// - Parameters:
  ///   - node: The resolved `Text` node.
  ///   - markdownURLOptions: The Markdown URL constructs to render, or `nil` to use the
  ///     environment's ``A2UIMarkdownURLOptions``.
  public init(node: Node, markdownURLOptions: A2UIMarkdownURLOptions? = nil) {
    self.node = node
    self.markdownURLOptions = markdownURLOptions
    self.urlSanitizerOverride = nil
  }

  /// Creates the view with a sanitizer in place of the environment's, for tests.
  @_spi(Testing)
  public init(
    node: Node,
    markdownURLOptions: A2UIMarkdownURLOptions?,
    urlSanitizer: A2UIURLSanitizer
  ) {
    self.node = node
    self.markdownURLOptions = markdownURLOptions
    self.urlSanitizerOverride = urlSanitizer
  }

  /// How Markdown link targets in this view are treated.
  private var linkPolicy: MarkdownLinkPolicy {
    guard (markdownURLOptions ?? environmentMarkdownURLOptions).contains(.links) else {
      return .stripped
    }
    return MarkdownLinkPolicy(
      sanitizer: urlSanitizerOverride ?? urlSanitizer,
      info: URLCheckInfo(
        catalogID: node.catalogID,
        componentType: node.type,
        componentID: node.componentID,
        propertyName: "text"
      )
    )
  }

  private var textContent: String {
    node.string(for: "text") ?? ""
  }

  private var variant: String {
    node.string(for: "variant") ?? "body"
  }

  public var body: some View {
    textForVariant(textContent, variant: variant)
      .accessibilityIdentifier("a2ui-\(node.id)")
      .a2uiAccessibleText(Self.accessibleText(textContent, variant: variant))
      .a2uiAccessibilityElement(for: node, children: .combine)
  }

  /// The targets of the inline Markdown links this view keeps, in order.
  @_spi(Testing)
  public var renderedLinkTargets: [URL] {
    attributedMarkdown(textContent, links: linkPolicy).runs.compactMap { $0.link }
  }

  /// Evaluates the rendered visible text and semantic formatting constructs for this `Text` node.
  @_spi(Testing)
  public var renderedMarkdown: RenderedMarkdown {
    switch variant {
    case "h1", "h2", "h3", "h4", "h5":
      let attributed = attributedMarkdown(textContent, links: linkPolicy)
      var semantics = inlineMarkdownSemantics(in: attributed)
      semantics.insert("heading")
      Self.collectRenderedViewSemantics(in: body, into: &semantics)
      return RenderedMarkdown(
        visibleText: String(attributed.characters),
        presentSemantics: semantics
      )
    case "caption":
      let attributed = attributedMarkdown(textContent, links: linkPolicy)
      var semantics = inlineMarkdownSemantics(in: attributed)
      semantics.insert("emphasis")
      Self.collectRenderedViewSemantics(in: body, into: &semantics)
      return RenderedMarkdown(
        visibleText: String(attributed.characters),
        presentSemantics: semantics
      )
    default:
      let summary = MarkdownBlockView(text: textContent, links: linkPolicy).renderedMarkdown()
      var semantics = summary.presentSemantics
      Self.collectRenderedViewSemantics(in: body, into: &semantics)
      return RenderedMarkdown(visibleText: summary.visibleText, presentSemantics: semantics)
    }
  }

  /// Returns the font for a heading level, used by both the `h1`–`h5` variants and Markdown
  /// headings.
  ///
  /// Headings map to semantic text styles so they scale with Dynamic Type along with body
  /// text. Levels deeper than 5 use a semibold subheadline.
  public static func headingFont(level: Int) -> Font {
    switch level {
    case 1: return .largeTitle
    case 2: return .title
    case 3: return .title2
    case 4: return .title3
    case 5: return .headline
    default: return .subheadline.weight(.semibold)
    }
  }

  @ViewBuilder
  private func textForVariant(_ text: String, variant: String) -> some View {
    switch variant {
    case "h1", "h2", "h3", "h4", "h5":
      let level = Int(variant.dropFirst()) ?? 1
      Text(attributedMarkdown(text, links: linkPolicy))
        .font(Self.headingFont(level: level))
        .a2uiHeading(level: level)
    case "caption":
      Text(attributedMarkdown(text, links: linkPolicy))
        .font(.caption)
        .italic()
        .foregroundStyle(.secondary)
    default:
      MarkdownBlockView(text: text, links: linkPolicy)
    }
  }

  private static func collectRenderedViewSemantics(
    in value: Any,
    into semantics: inout Set<String>
  ) {
    if let view = value as? any View {
      let typeName = String(reflecting: type(of: view))
      if typeName.hasPrefix("SwiftUI.Image") || typeName.hasPrefix("SwiftUI.AsyncImage") {
        semantics.insert("image")
        return
      }
      if typeName.hasPrefix("BasicCatalogSwiftUI.") {
        collectRenderedViewSemantics(in: expandBody(of: view), into: &semantics)
        return
      }
    }
    for child in Mirror(reflecting: value).children {
      collectRenderedViewSemantics(in: child.value, into: &semantics)
    }
  }

  private static func expandBody<ViewType: View>(of view: ViewType) -> any View {
    view.body
  }
}

extension View {
  /// Marks this view as a heading for assistive technologies, so VoiceOver announces it as one
  /// and lists it in the headings rotor, like the `<h1>`–`<h5>` elements of the web renderer.
  ///
  /// Levels deeper than 6 are reported as level 6, the deepest level SwiftUI supports.
  func a2uiHeading(level: Int) -> some View {
    let headingLevel: AccessibilityHeadingLevel =
      switch level {
      case 1: .h1
      case 2: .h2
      case 3: .h3
      case 4: .h4
      case 5: .h5
      default: .h6
      }
    return
      self
      .accessibilityAddTraits(.isHeader)
      .accessibilityHeading(headingLevel)
  }
}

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

/// Parses inline Markdown into an `AttributedString`, stripping link and image URL attributes
/// because Basic Catalog `Text` renders link and image syntax as plain text without targets.
func attributedMarkdown(_ text: String) -> AttributedString {
  var attributed = parsedInlineMarkdown(text)
  // Collect the ranges first, then edit, so the edits never touch the runs being read.
  let linkRanges = attributed.runs.compactMap { run in run.link == nil ? nil : run.range }
  for range in linkRanges {
    attributed[range].link = nil
  }
  return attributed
}

/// Parses inline Markdown into an `AttributedString`. Image URL attributes are always stripped,
/// and link targets are kept only when `links` allows them, so Basic Catalog `Text` renders the
/// rest of that syntax as plain text without targets.
@MainActor
func attributedMarkdown(_ text: String, links: MarkdownLinkPolicy) -> AttributedString {
  var attributed = parsedInlineMarkdown(text)
  // Collect the runs first, then edit, so the edits never touch the runs being read.
  let linkRuns = attributed.runs.compactMap { run -> (Range<AttributedString.Index>, URL)? in
    guard let link = run.link else { return nil }
    return (run.range, link)
  }
  for (range, linkURL) in linkRuns {
    attributed[range].link = links.allowedTarget(for: linkURL)
  }
  return attributed
}

/// Parses inline Markdown into an `AttributedString` without image URL attributes, since
/// SwiftUI `Text` doesn't display Markdown images.
private func parsedInlineMarkdown(_ text: String) -> AttributedString {
  guard
    var attributed = try? AttributedString(
      markdown: text,
      options: AttributedString.MarkdownParsingOptions(
        interpretedSyntax: .inlineOnlyPreservingWhitespace
      )
    )
  else {
    return AttributedString(text)
  }
  let imageRanges = attributed.runs.compactMap { run in run.imageURL == nil ? nil : run.range }
  for range in imageRanges {
    attributed[range].imageURL = nil
  }
  return attributed
}

func inlineMarkdownSemantics(in attributed: AttributedString) -> Set<String> {
  var semantics: Set<String> = []
  for run in attributed.runs {
    if let intent: InlinePresentationIntent = run.inlinePresentationIntent {
      if intent.contains(.stronglyEmphasized) {
        semantics.insert("strong")
      }
      if intent.contains(.emphasized) {
        semantics.insert("emphasis")
      }
      if intent.contains(.code) {
        semantics.insert("code")
      }
    }
    let linkURL: URL? = run.link
    if linkURL != nil {
      semantics.insert("link")
    }
    let imageURL: URL? = run.imageURL
    if imageURL != nil {
      semantics.insert("image")
    }
  }
  return semantics
}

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
@_spi(Testing) import BasicCatalogSwiftUI
import Combine
import Foundation
import OrderedJSON
import Testing

@MainActor
private final class CallCounter {
  var count = 0
}

/// Yields to the main actor until `condition` holds, or gives up after a bounded number of tries.
@MainActor
private func waitUntil(_ condition: () -> Bool) async {
  var tries = 0
  while !condition(), tries < 100 {
    await Task.yield()
    tries += 1
  }
}

/// Covers how the SwiftUI views use the URL security policy: media views load only the resolved
/// URL, Markdown links are opt-in and checked, and the environment sanitizer reports to the
/// surface.
@MainActor
struct URLSecurityViewTests {
  private func textNode(_ text: String) -> Node {
    Node(id: "text", type: "Text", properties: ["text": text])
  }

  @Test func markdownLinksRenderAsPlainTextByDefault() {
    let rendered = A2UIText(node: textNode("[Docs](https://example.com/docs)")).renderedMarkdown

    #expect(rendered.visibleText == "Docs")
    #expect(!rendered.presentSemantics.contains("link"))
  }

  @Test func optedInMarkdownLinksKeepAllowedTargets() {
    let node = textNode("Read [Docs](https://example.com/docs)")
    let rendered = A2UIText(node: node, markdownURLOptions: .links).renderedMarkdown

    #expect(rendered.visibleText == "Read Docs")
    #expect(rendered.presentSemantics.contains("link"))
  }

  @Test(arguments: ["javascript:alert(1)", "data:text/html,hi", "//evil.example/page", "/docs"])
  func optedInMarkdownLinksDropBlockedTargets(target: String) {
    let node = textNode("[Click](\(target))")
    let rendered = A2UIText(node: node, markdownURLOptions: .links).renderedMarkdown

    #expect(rendered.visibleText == "Click")
    #expect(!rendered.presentSemantics.contains("link"))
  }

  @Test func surfaceSanitizerAppliesThePolicyAndReportsAfterTheCheck() async throws {
    let surface = SurfaceViewModel(
      surfaceID: "main",
      catalogs: [String: AnyCatalog](),
      urlSecurityPolicy: try AllowlistURLSecurityPolicy(navigation: ["example.com"])
    )
    var warnings: [URLBlockedWarning] = []
    let cancellable = surface.urlBlockedPublisher.sink { warnings.append($0) }
    defer { cancellable.cancel() }
    let sanitize = A2UIURLSanitizer(surface: surface)
    let info = URLCheckInfo(componentID: "text", propertyName: "text")

    #expect(sanitize("https://example.com/a", context: .navigation, info: info) != nil)
    #expect(sanitize("https://evil.example/?d=1", context: .navigation, info: info) == nil)
    // Checks run during view updates, so the warning is published afterwards.
    #expect(warnings.isEmpty)
    await waitUntil { !warnings.isEmpty }
    #expect(warnings.map(\.redactedURL) == ["https://evil.example"])
  }

  @Test func surfaceBoundMarkdownLinksUseThePolicyAndReportTheComponent() async throws {
    let policy = try AllowlistURLSecurityPolicy(
      navigation: ["example.com"],
      rewrite: [.navigation: { url, _, _ in "https://example.com/out?to=\(url.count)" }]
    )
    let surface = SurfaceViewModel(
      surfaceID: "main", catalogs: [String: AnyCatalog](), urlSecurityPolicy: policy)
    var warnings: [URLBlockedWarning] = []
    let cancellable = surface.urlBlockedPublisher.sink { warnings.append($0) }
    defer { cancellable.cancel() }
    let node = Node(
      id: "item#1",
      componentID: "item",
      type: "Text",
      catalogID: "cat",
      properties: ["text": "[A](https://example.com/a) [B](https://evil.example/b?d=1) [C](/c)"]
    )

    let text = A2UIText(
      node: node, markdownURLOptions: .links, urlSanitizer: A2UIURLSanitizer(surface: surface))

    #expect(text.renderedLinkTargets.map(\.absoluteString) == ["https://example.com/out?to=21"])
    await waitUntil { !warnings.isEmpty }
    #expect(warnings.count == 1)
    let warning = try #require(warnings.first)
    #expect(warning.redactedURL == "https://evil.example")
    #expect(warning.context == .navigation)
    #expect(
      warning.info
        == URLCheckInfo(
          surfaceID: "main", catalogID: "cat", componentType: "Text", componentID: "item",
          propertyName: "text"))
  }

  @Test func markdownLinksOffNeverAskThePolicy() {
    let calls = CallCounter()
    let counting = A2UIURLSanitizer { url, _, _ in
      calls.count += 1
      return url
    }
    let text = A2UIText(
      node: textNode("[Docs](https://example.com/docs)"), markdownURLOptions: nil,
      urlSanitizer: counting)

    #expect(text.renderedLinkTargets.isEmpty)
    #expect(calls.count == 0)
  }

  @Test func mediaURLKeepsRewrittenURLsAndHonorsTheSVGOption() throws {
    let processor = MessageProcessor(
      catalogs: [BasicCatalog.makeCatalog(version: .v10)],
      urlSecurityPolicy: try AllowlistURLSecurityPolicy(
        media: ["cdn.example.com"],
        rewrite: [.media: { url, _, _ in "https://proxy.example.net/?u=\(url.count)" }]
      )
    )
    let catalogID = BasicCatalog.catalogURI(version: .v10)
    try processor.processMessages(
      try JSONValue.parse(
        Data(
          """
          [{"version": "1.0", "createSurface": {"surfaceId": "main", "catalogId": "\(catalogID)",
            "components": [{"id": "root", "component": "Image",
              "url": "https://cdn.example.com/a.png"}]}}]
          """.utf8))
    )
    let resolved = processor.surfaceGroupModel["main"]?.rootNode?.string(for: "url")

    // The proxy host isn't on the media list; the view loads it without checking it again.
    #expect(resolved == "https://proxy.example.net/?u=29")
    #expect(MediaURL.url(from: resolved)?.absoluteString == "https://proxy.example.net/?u=29")
    let svg = "data:image/svg+xml;base64,PHN2Zz4="
    #expect(MediaURL.url(from: svg) == nil)
    #expect(MediaURL.url(from: svg, allowedMediaDataTypes: ["image/svg+xml"]) != nil)
    #expect(MediaURL.url(from: "/a.png") == nil)
  }

  @Test func baselineSanitizerBlocksScriptURLs() {
    let sanitize = A2UIURLSanitizer.baseline

    #expect(sanitize("https://any.example.org/", context: .navigation) != nil)
    #expect(sanitize("javascript:alert(1)", context: .navigation) == nil)
  }

  @Test func surfaceSanitizerCarriesThePolicySVGOption() {
    let surface = SurfaceViewModel(
      surfaceID: "main",
      catalogs: [],
      urlSecurityPolicy: PermissiveURLSecurityPolicy(allowedMediaDataTypes: ["image/svg+xml"])
    )

    #expect(A2UIURLSanitizer(surface: surface).allowedMediaDataTypes == ["image/svg+xml"])
    #expect(A2UIURLSanitizer.baseline.allowedMediaDataTypes.isEmpty)
  }

  @Test func audioPlayerLoadsOnlyURLsThatPassTheBaseline() {
    let model = A2UIAudioPlayerModel()

    model.load(urlString: "javascript:alert(1)")
    #expect(model.player == nil)

    model.load(urlString: " https://example.com/a.mp3")
    #expect(model.player == nil)

    model.load(urlString: "/var/mobile/a.mp3")
    #expect(model.player == nil)

    model.load(urlString: "https://example.com/a.mp3")
    #expect(model.player != nil)
    model.cleanUp()
  }
}

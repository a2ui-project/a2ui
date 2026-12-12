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
import A2UIJSON
import BasicCatalog
import Combine
import Foundation
import JSONSchema
import OrderedJSON
import Testing

private final class RecordingActionHandler: ActionHandling, @unchecked Sendable {
  var errors: [RendererError] = []

  func handle(action: ResolvedAction, from surfaceID: String) {}

  func handle(error: RendererError, from surfaceID: String) {
    errors.append(error)
  }
}

private final class RecordingOpenURLHandler: OpenURLHandler, @unchecked Sendable {
  var openedURLs: [URL] = []

  func open(_ url: URL) {
    openedURLs.append(url)
  }
}

@MainActor
private final class WarningRecorder {
  var warnings: [URLBlockedWarning] = []
  private var cancellable: AnyCancellable?

  init(_ publisher: AnyPublisher<URLBlockedWarning, Never>) {
    cancellable = publisher.sink { [weak self] warning in
      self?.warnings.append(warning)
    }
  }
}

@MainActor
private final class EmptyFunctionHandler: FunctionHandler {
  func function(named: String, catalogID: String?) -> (any FunctionImplementation)? {
    nil
  }
}

@MainActor
private final class PolicyFunctionHandler: FunctionHandler {
  let urlSecurityPolicy: any URLSecurityPolicy

  init(policy: any URLSecurityPolicy) {
    urlSecurityPolicy = policy
  }

  func function(named: String, catalogID: String?) -> (any FunctionImplementation)? {
    nil
  }
}

/// Covers the parts of the URL security policy that the shared conformance suite doesn't: host
/// entry validation, warnings, the theme icon, the host's property map, and rewritten links.
@MainActor
struct URLSecurityPolicyTests {
  private static let v10CatalogID = BasicCatalog.catalogURI(version: .v10)
  private static let v09CatalogID = BasicCatalog.catalogURI(version: .v09)

  private func messages(_ json: String) throws -> JSONValue {
    try JSONValue.parse(Data(json.utf8))
  }

  private func createV10Surface(components: String) throws -> JSONValue {
    try messages(
      """
      [{"version": "1.0", "createSurface": {"surfaceId": "main",
        "catalogId": "\(Self.v10CatalogID)", "components": \(components)}}]
      """
    )
  }

  @Test(
    arguments: [
      "", "https://cdn.example.com", "cdn.example.com/a", "*.*.example.com",
      "user@cdn.example.com", "exa mple.com", "m\u{FC}nchen.example", "*.", "cdn.example.com:x",
      ".example.com", "%2a.example.com", "*.[::1]", "*.10.0.0.1", "127.1", "0x7f.0.0.1",
    ])
  func allowlistRejectsInvalidHostEntries(entry: String) {
    #expect(throws: A2UIValidationError.self) {
      try AllowlistURLSecurityPolicy(media: [entry])
    }
  }

  @Test func allowlistChecksRewrittenURLsWhenCalledDirectly() throws {
    let policy = try AllowlistURLSecurityPolicy(
      media: ["cdn.example.com"],
      rewrite: [.media: { url, _, _ in url.hasSuffix(".svg") ? "javascript:alert(1)" : url }]
    )
    let allowed = "https://cdn.example.com/a.png"
    #expect(policy.sanitizeURL(allowed, context: .media, info: nil) == allowed)
    #expect(
      policy.sanitizeURL("https://cdn.example.com/a.svg", context: .media, info: nil) == nil)
  }

  @Test func allowlistRejectsLeadingZeroAndEmptyPorts() throws {
    let policy = try AllowlistURLSecurityPolicy(media: ["localhost:8080"], allowHTTP: [.media])
    for url in [
      "http://localhost:0008080/a.png",
      "http://localhost:080/a.png",
      "http://localhost:/a.png",
      "https://example.com:080/a.png",
    ] {
      #expect(policy.sanitizeURL(url, context: .media, info: nil) == nil)
    }
    #expect(throws: (any Error).self) {
      try AllowlistURLSecurityPolicy(media: ["example.com:"])
    }
    #expect(throws: (any Error).self) {
      try AllowlistURLSecurityPolicy(media: ["example.com:080"])
    }
    #expect(throws: (any Error).self) {
      try AllowlistURLSecurityPolicy(media: ["*.com"])
    }
    #expect(throws: (any Error).self) {
      try AllowlistURLSecurityPolicy(media: ["cdn.example.com."])
    }
    #expect(URLBaseline.check("\u{00A0}javascript:alert(1)", context: .navigation) == nil)
    #expect(URLBaseline.check("https://example.com/a\u{00A0}b", context: .media) == nil)
    #expect(URLBaseline.check("data:image/png;base64", context: .media) == nil)
    #expect(URLBaseline.redact("data:token/SECRET") == "data:")
    #expect(URLBaseline.redact("data:image/png;base64") == "data:")
  }

  @Test(
    arguments: [
      ("https://0.0.0.0/", true), ("https://255.255.255.255:8080/", true),
      ("https://127.0.0.1./", true), ("https://example.com/", true),
      ("https://123.example/", true), ("https://0x7g/", true), ("https://127.0.0.01/", false),
      ("https://127.0.0.1.1/", false), ("https://127.0.1/", false), ("https://0X7F.0.0.1/", false),
      ("https://example.0x/", false), ("https://example.0xFF./", false), ("https://1/", false),
      ("https://00.0.0.1/", false), ("https://127%2E1/", false), ("https://%31%32%37.1/", false),
      ("https://0x/", false), ("https://1.2.3.04/", false), ("https://1.2.3.4../", false),
      ("https://.example.com/", false), ("https://a..b/", false),
      ("https://a.1b/", true), ("https://ex%zzample.com/", false), ("https://%25.example/", false),
      ("https://a%2F.example/", false), ("https://good.example@127.1:443/", false),
      ("https://fa\u{DF}.de/", false), ("https://\u{FF11}\u{FF12}\u{FF17}.\u{FF11}/", false),
      ("https://127.1\u{AD}/", false), ("https://b%C3%BCcher.example/", false),
      ("https://user:p\u{E4}ss@example.com/", false),
    ])
  func baselineAcceptsOnlyDottedDecimalNumericHosts(url: String, isAllowed: Bool) {
    #expect((URLBaseline.check(url, context: .navigation) != nil) == isAllowed)
  }

  @Test func allowlistComparesIPv6AddressesByValue() throws {
    let policy = try AllowlistURLSecurityPolicy(
      media: ["[0:0:0:0:0:ffff:7f00:1]", "*.example.com", "[2001:db8::1]:8443"])
    let allowed = [
      "https://[::ffff:127.0.0.1]/a.png", "https://[::FFFF:7F00:1]/a.png",
      "https://[2001:0db8:0:0:0:0:0:1]:8443/a.png", "https://cdn.example.com/a.png",
      "https://cdn%2Eexample%2ecom/a.png",
    ]
    for url in allowed {
      #expect(policy.sanitizeURL(url, context: .media, info: nil) == url)
    }
    let blocked = [
      "https://[2001:db8::1]/a.png", "https://[::ffff:127.0.0.2]/a.png", "https://[1::2::3]/a.png",
      "https://[::1%25lo0]/a.png", "https://c\u{F6}.example.com/a.png",
      "https://c%C3%B6.example.com/a.png",
    ]
    for url in blocked {
      #expect(policy.sanitizeURL(url, context: .media, info: nil) == nil)
    }
  }

  @Test func blockedURLIsReportedOnceAndRedacted() throws {
    let processor = MessageProcessor(
      catalogs: [BasicCatalog.makeCatalog(version: .v10)],
      urlSecurityPolicy: try AllowlistURLSecurityPolicy(media: ["cdn.example.com"])
    )
    let recorder = WarningRecorder(processor.urlBlockedPublisher)
    let image = """
      [{"id": "root", "component": "Image",
        "url": "https://evil.example/collect?d=s3cr3t#frag"}]
      """
    try processor.processMessages(try createV10Surface(components: image))
    try processor.processMessages(
      try messages(
        """
        [{"version": "1.0", "updateComponents": {"surfaceId": "main", "components": \(image)}}]
        """
      )
    )

    let surface = try #require(processor.surfaceGroupModel["main"])
    #expect(surface.rootNode?.string(for: "url") == nil)
    #expect(recorder.warnings.count == 1)
    let warning = try #require(recorder.warnings.first)
    #expect(warning.code == "URL_BLOCKED")
    #expect(warning.surfaceID == "main")
    #expect(warning.context == .media)
    #expect(warning.redactedURL == "https://evil.example")
    #expect(
      warning.info
        == URLCheckInfo(
          surfaceID: "main",
          catalogID: Self.v10CatalogID,
          componentType: "Image",
          componentID: "root",
          propertyName: "url"
        )
    )
    #expect(warning.message.contains("https://evil.example"))
    #expect(!warning.message.contains("s3cr3t"))
    #expect(!warning.message.contains("frag"))
  }

  @Test func hostPropertyMapOverridesSchemaAndBuiltInList() throws {
    let policy = try AllowlistURLSecurityPolicy(
      media: ["cdn.example.com"],
      urlProperties: [Self.v10CatalogID: ["Text": ["text": .media], "Image": ["url": .notURL]]]
    )
    let processor = MessageProcessor(
      catalogs: [BasicCatalog.makeCatalog(version: .v10)],
      urlSecurityPolicy: policy
    )
    try processor.processMessages(
      try createV10Surface(
        components: """
          [{"id": "root", "component": "Column", "children": ["text", "image"]},
           {"id": "text", "component": "Text", "text": "https://evil.example/a.png"},
           {"id": "image", "component": "Image", "url": "https://evil.example/b.png"}]
          """
      )
    )

    let root = try #require(processor.surfaceGroupModel["main"]?.rootNode)
    let children = root.children(for: "children")
    let text = try #require(children.first { $0.id == "text" })
    let image = try #require(children.first { $0.id == "image" })
    #expect(text.string(for: "text") == nil)
    #expect(image.string(for: "url") == "https://evil.example/b.png")
  }

  @Test func urlMarksInBranchesAndMapValuesAreApplied() throws {
    let heroSchema = """
      {
        "type": "object",
        "allOf": [
          {"properties": {"src": {"type": "string", "x-a2ui-url-context": "media"}}},
          {"properties": {"src": {"description": "The hero image."}}}
        ],
        "properties": {
          "component": {"const": "Hero"},
          "poster": {
            "oneOf": [{"type": "string", "x-a2ui-url-context": "media"}, {"type": "null"}]
          },
          "images": {
            "type": "object",
            "additionalProperties": {"type": "string", "x-a2ui-url-context": "media"}
          },
          "gallery": {"type": "array", "items": {"type": "string"}, "x-a2ui-url-context": "media"}
        }
      }
      """
    let catalog = Catalog(
      id: "custom",
      protocolVersion: .v10,
      components: [AnyComponentAPI(name: "Hero", schema: try Schema(instance: heroSchema))]
    )
    let processor = MessageProcessor(
      catalogs: [catalog],
      urlSecurityPolicy: try AllowlistURLSecurityPolicy(media: ["cdn.example.com"])
    )
    try processor.processMessages(
      try messages(
        """
        [{"version": "1.0", "createSurface": {"surfaceId": "main", "catalogId": "custom",
          "components": [{"id": "root", "component": "Hero", "src": "https://evil.example/a.png",
            "poster": "https://evil.example/p.png",
            "images": {"bad": "https://evil.example/i.png", "ok": "https://cdn.example.com/i.png"},
            "gallery": ["https://evil.example/g.png", "https://cdn.example.com/g.png"]
          }]}}]
        """
      )
    )

    let root = try #require(processor.surfaceGroupModel["main"]?.rootNode)
    #expect(root.string(for: "src") == nil)
    #expect(root.string(for: "poster") == nil)
    let images = try #require(root.dictionary(for: "images"))
    #expect(images["bad"] as? JSONValue == .null)
    #expect(images["ok"] as? String == "https://cdn.example.com/i.png")
    let gallery = try #require(root.properties["gallery"] as? ResolvedArray)
    #expect(gallery.elements.count == 2)
    #expect(gallery.elements.first as? JSONValue == .null)
    #expect(gallery.elements.last as? String == "https://cdn.example.com/g.png")
  }

  @Test func dataBoundListOfURLsIsCheckedItemByItem() throws {
    let gallerySchema = """
      {
        "type": "object",
        "properties": {
          "component": {"const": "Gallery"},
          "srcs": {
            "$ref": "https://a2ui.org/specification/v1_0/common_types.json#/$defs/DynamicValue",
            "x-a2ui-url-context": "media"
          }
        }
      }
      """
    let schema = try Schema(instance: gallerySchema, remoteSchemas: A2UICommonSchema.allSchemas)
    let catalog = Catalog(
      id: "custom",
      protocolVersion: .v10,
      components: [AnyComponentAPI(name: "Gallery", schema: schema)]
    )
    let processor = MessageProcessor(
      catalogs: [catalog],
      urlSecurityPolicy: try AllowlistURLSecurityPolicy(media: ["cdn.example.com"])
    )
    let recorder = WarningRecorder(processor.urlBlockedPublisher)
    try processor.processMessages(
      try messages(
        """
        [{"version": "1.0", "createSurface": {"surfaceId": "main", "catalogId": "custom",
          "dataModel": {"l": ["https://evil.example/a.png", "https://cdn.example.com/b.png",
            ["https://evil.example/c.png", "https://cdn.example.com/d.png"], 7]},
          "components": [{"id": "root", "component": "Gallery", "srcs": {"@path": "/l"}}]}}]
        """
      )
    )

    let root = try #require(processor.surfaceGroupModel["main"]?.rootNode)
    let srcs = try #require(root.properties["srcs"] as? JSONValue)
    #expect(
      srcs
        == .array([
          .null, .string("https://cdn.example.com/b.png"),
          .array([.null, .string("https://cdn.example.com/d.png")]), .number(7),
        ])
    )
    #expect(recorder.warnings.map(\.info.propertyName) == ["srcs[]", "srcs[][]"])
  }

  @Test func dataChangesBetweenBlockedAndAllowedURLsReResolve() throws {
    let policy = try AllowlistURLSecurityPolicy(
      media: ["cdn.example.com"],
      rewrite: [.media: { url, _, _ in "https://proxy.example.com/?u=\(url.count)" }]
    )
    let processor = MessageProcessor(
      catalogs: [BasicCatalog.makeCatalog(version: .v10)],
      urlSecurityPolicy: policy
    )
    let recorder = WarningRecorder(processor.urlBlockedPublisher)
    try processor.processMessages(
      try createV10Surface(
        components: """
          [{"id": "root", "component": "Image", "url": {"@path": "/img"}}]
          """
      )
    )
    let surface = try #require(processor.surfaceGroupModel["main"])
    func setImage(_ url: String) throws {
      try processor.processMessages(
        try messages(
          """
          [{"version": "1.0", "updateDataModel": {"surfaceId": "main", "path": "/img",
            "value": "\(url)"}}]
          """
        )
      )
    }

    let allowed = "https://cdn.example.com/a.png"
    let blocked = "https://evil.example/a.png"
    try setImage(allowed)
    #expect(surface.rootNode?.string(for: "url") == "https://proxy.example.com/?u=29")
    try setImage(blocked)
    #expect(surface.rootNode?.string(for: "url") == nil)
    try setImage(allowed)
    #expect(surface.rootNode?.string(for: "url") == "https://proxy.example.com/?u=29")
    try setImage(blocked)
    #expect(surface.rootNode?.string(for: "url") == nil)
    // The same URL in the same place is reported once; another blocked URL is reported again.
    #expect(recorder.warnings.count == 1)
    try setImage("https://evil.example/b.png")
    #expect(surface.rootNode?.string(for: "url") == nil)
    #expect(recorder.warnings.count == 2)
  }

  @Test func templateInstancesReportTheirComponentID() throws {
    let processor = MessageProcessor(
      catalogs: [BasicCatalog.makeCatalog(version: .v10)],
      urlSecurityPolicy: try AllowlistURLSecurityPolicy(media: ["cdn.example.com"])
    )
    let recorder = WarningRecorder(processor.urlBlockedPublisher)
    try processor.processMessages(
      try messages(
        """
        [{"version": "1.0", "createSurface": {"surfaceId": "main",
          "catalogId": "\(Self.v10CatalogID)",
          "dataModel": {"items": [{"u": "https://evil.example/a.png"},
            {"u": "https://evil.example/a.png"}]},
          "components": [
            {"id": "root", "component": "Column",
             "children": {"componentId": "item", "path": "/items"}},
            {"id": "item", "component": "Image", "url": {"@path": "u"}}]}}]
        """
      )
    )

    let root = try #require(processor.surfaceGroupModel["main"]?.rootNode)
    let items = root.children(for: "children")
    #expect(items.count == 2)
    #expect(items.map(\.componentID) == ["item", "item"])
    #expect(Set(items.map(\.id)).count == 2)
    #expect(items.allSatisfy { $0.string(for: "url") == nil })
    // Both instances render the same component with the same URL, so it is reported once.
    #expect(recorder.warnings.map(\.info.componentID) == ["item"])
  }

  @Test func basicMediaMarksFollowComponentsIntoDerivedCatalogs() throws {
    let derived = try BasicCatalog.makeCatalog(version: .v10).derive(
      id: "https://example.com/catalogs/chat.json",
      components: ["Column", "Image", "Video"]
    )
    let processor = MessageProcessor(
      catalogs: [derived],
      urlSecurityPolicy: try AllowlistURLSecurityPolicy(media: ["cdn.example.com"])
    )
    try processor.processMessages(
      try messages(
        """
        [{"version": "1.0", "createSurface": {"surfaceId": "main",
          "catalogId": "https://example.com/catalogs/chat.json", "components": [
            {"id": "root", "component": "Column", "children": ["image", "video"]},
            {"id": "image", "component": "Image", "url": "https://evil.example/a.png"},
            {"id": "video", "component": "Video", "url": "https://cdn.example.com/v.mp4",
             "posterUrl": "https://evil.example/p.png"}]}}]
        """
      )
    )

    let root = try #require(processor.surfaceGroupModel["main"]?.rootNode)
    let children = root.children(for: "children")
    let image = try #require(children.first { $0.id == "image" })
    let video = try #require(children.first { $0.id == "video" })
    #expect(image.string(for: "url") == nil)
    #expect(video.string(for: "url") == "https://cdn.example.com/v.mp4")
    #expect(video.string(for: "posterUrl") == nil)
  }

  @Test func conflictingAndUnknownMarksUseTheStricterContext() throws {
    let frameSchema = """
      {
        "type": "object",
        "properties": {
          "component": {"const": "Frame"},
          "src": {
            "anyOf": [
              {"type": "string", "x-a2ui-url-context": "media"},
              {"type": "string", "x-a2ui-url-context": "embed"}
            ]
          },
          "typo": {"type": "string", "x-a2ui-url-context": "Media"},
          "label": {"anyOf": [{"type": "string", "x-a2ui-url-context": "none"}]}
        }
      }
      """
    let catalog = Catalog(
      id: "custom",
      protocolVersion: .v10,
      components: [AnyComponentAPI(name: "Frame", schema: try Schema(instance: frameSchema))]
    )
    let processor = MessageProcessor(
      catalogs: [catalog],
      urlSecurityPolicy: try AllowlistURLSecurityPolicy(
        media: ["cdn.example.com"], embed: ["embed.example.com"])
    )
    try processor.processMessages(
      try messages(
        """
        [{"version": "1.0", "createSurface": {"surfaceId": "main", "catalogId": "custom",
          "components": [{"id": "root", "component": "Frame",
            "src": "https://cdn.example.com/a", "typo": "https://cdn.example.com/b",
            "label": "https://cdn.example.com/c"}]}}]
        """
      )
    )

    // Both are checked as iframe URLs, which the media list doesn't cover.
    let root = try #require(processor.surfaceGroupModel["main"]?.rootNode)
    #expect(root.string(for: "src") == nil)
    #expect(root.string(for: "typo") == nil)
    #expect(root.string(for: "label") == "https://cdn.example.com/c")
  }

  @Test func blockedThemeIconIsRemovedAndReported() throws {
    let processor = MessageProcessor(
      catalogs: [BasicCatalog.makeCatalog(version: .v09)],
      urlSecurityPolicy: try AllowlistURLSecurityPolicy(media: ["cdn.example.com"])
    )
    let recorder = WarningRecorder(processor.urlBlockedPublisher)
    try processor.processMessages(
      try messages(
        """
        [{"version": "v0.9", "createSurface": {"surfaceId": "main",
          "catalogId": "\(Self.v09CatalogID)",
          "theme": {"iconUrl": "https://evil.example/i.png", "agentDisplayName": "Agent"}}}]
        """
      )
    )

    let surface = try #require(processor.surfaceGroupModel["main"])
    #expect(surface.theme?["iconUrl"] == nil)
    #expect(surface.theme?["agentDisplayName"] == .string("Agent"))
    #expect(recorder.warnings.map(\.info.propertyName) == ["theme.iconUrl"])
  }

  @Test func rewrittenThemeIconReplacesTheOriginal() throws {
    let policy = try AllowlistURLSecurityPolicy(
      media: ["cdn.example.com"],
      rewrite: [.media: { url, _, _ in "https://proxy.example.com/?u=\(url.count)" }]
    )
    let processor = MessageProcessor(
      catalogs: [BasicCatalog.makeCatalog(version: .v09)],
      urlSecurityPolicy: policy
    )
    try processor.processMessages(
      try messages(
        """
        [{"version": "v0.9", "createSurface": {"surfaceId": "main",
          "catalogId": "\(Self.v09CatalogID)",
          "theme": {"iconUrl": "https://cdn.example.com/i.png"}}}]
        """
      )
    )

    let surface = try #require(processor.surfaceGroupModel["main"])
    #expect(surface.theme?["iconUrl"] == .string("https://proxy.example.com/?u=29"))
  }

  @Test func openURLPassesTheRewrittenURLToTheHandler() throws {
    let opener = RecordingOpenURLHandler()
    let errors = RecordingActionHandler()
    let policy = try AllowlistURLSecurityPolicy(
      navigation: ["shop.example.com"],
      rewrite: [.navigation: { _, _, _ in "https://shop.example.com/redirect" }]
    )
    let processor = MessageProcessor(
      catalogs: [BasicCatalog.makeCatalog(version: .v10, openURLHandler: opener)],
      actionHandler: errors,
      urlSecurityPolicy: policy
    )
    try processor.processMessages(
      try createV10Surface(
        components: """
          [{"id": "root", "component": "Button", "child": "label",
            "action": {"functionCall": {"@call": "openUrl",
              "args": {"url": "https://shop.example.com/p/1"}}}},
           {"id": "label", "component": "Text", "text": "Shop"}]
          """
      )
    )

    let root = try #require(processor.surfaceGroupModel["main"]?.rootNode)
    let action = try #require(root.action(for: "action", userActivation: true))
    action()

    #expect(opener.openedURLs.map(\.absoluteString) == ["https://shop.example.com/redirect"])
    #expect(errors.errors.isEmpty)
  }

  @Test func blockedOpenURLReportsURLBlockedWithoutTheURL() throws {
    let opener = RecordingOpenURLHandler()
    let errors = RecordingActionHandler()
    let processor = MessageProcessor(
      catalogs: [BasicCatalog.makeCatalog(version: .v10, openURLHandler: opener)],
      actionHandler: errors,
      urlSecurityPolicy: try AllowlistURLSecurityPolicy(navigation: ["shop.example.com"])
    )
    let recorder = WarningRecorder(processor.urlBlockedPublisher)
    try processor.processMessages(
      try createV10Surface(
        components: """
          [{"id": "root", "component": "Button", "child": "label",
            "action": {"functionCall": {"@call": "openUrl",
              "args": {"url": "https://evil.example/?d=s3cr3t"}}}},
           {"id": "label", "component": "Text", "text": "Go"}]
          """
      )
    )

    let root = try #require(processor.surfaceGroupModel["main"]?.rootNode)
    let action = try #require(root.action(for: "action", userActivation: true))
    action()

    #expect(opener.openedURLs.isEmpty)
    guard case .generic(let error) = try #require(errors.errors.first) else {
      Issue.record("expected a generic error, got \(errors.errors)")
      return
    }
    #expect(errors.errors.count == 1)
    #expect(error.code == "URL_BLOCKED")
    #expect(error.surfaceID == "main")
    #expect(!error.message.contains("s3cr3t"))
    // The error reports the blocked URL, so there is no warning as well.
    #expect(recorder.warnings.isEmpty)
  }

  @Test func surfaceCanCheckNowAndReportLater() throws {
    let surface = SurfaceViewModel(
      surfaceID: "main",
      catalogs: [String: AnyCatalog](),
      urlSecurityPolicy: try AllowlistURLSecurityPolicy(navigation: ["app.example.com"])
    )
    let recorder = WarningRecorder(surface.urlBlockedPublisher)
    let info = URLCheckInfo(componentID: "text", propertyName: "text")
    let blocked = "https://evil.example/?d=s3cr3t"

    let allowed = "https://app.example.com/a"
    #expect(
      surface.sanitizeURL(allowed, context: .navigation, info: info, reportsBlockedURL: false)
        == allowed)
    #expect(
      surface.sanitizeURL(blocked, context: .navigation, info: info, reportsBlockedURL: false)
        == nil)
    #expect(recorder.warnings.isEmpty)

    surface.reportBlockedURL(blocked, context: .navigation, info: info)
    surface.reportBlockedURL(blocked, context: .navigation, info: info)
    #expect(recorder.warnings.map(\.redactedURL) == ["https://evil.example"])
    #expect(recorder.warnings.first?.info.surfaceID == "main")
  }

  @Test func eachPartOfTheDedupeKeyReportsSeparately() throws {
    let resolver = NodeResolver(
      surfaceID: "main",
      catalogs: [:],
      urlSecurityPolicy: try AllowlistURLSecurityPolicy(
        media: ["cdn.example.com"], navigation: ["cdn.example.com"])
    )
    let recorder = WarningRecorder(resolver.urlBlockedPublisher)
    let base = "https://evil.example/" + String(repeating: "a", count: 2100)
    let image = URLCheckInfo(componentID: "image", propertyName: "url")

    _ = resolver.sanitizeURL(base, context: .media, info: image)
    _ = resolver.sanitizeURL(base, context: .media, info: image)
    #expect(recorder.warnings.count == 1)
    // A different context, component, function, or length past the 2048-character prefix.
    _ = resolver.sanitizeURL(base, context: .navigation, info: image)
    _ = resolver.sanitizeURL(
      base, context: .media, info: URLCheckInfo(componentID: "other", propertyName: "url"))
    _ = resolver.sanitizeURL(base, context: .media, info: URLCheckInfo(functionName: "openUrl"))
    _ = resolver.sanitizeURL(base + "b", context: .media, info: image)
    #expect(recorder.warnings.count == 5)
  }

  @Test func dataContextWithoutASurfaceRunsTheBaseline() {
    let context = DataContext(
      dataModel: DataModel(), path: "", functionHandler: EmptyFunctionHandler())

    #expect(context.sanitizeURL("https://any.example.org/a", context: .navigation) != nil)
    #expect(context.sanitizeURL("javascript:alert(1)", context: .navigation) == nil)
    #expect(context.sanitizeURL("data:image/svg+xml;base64,PHN2Zz4=", context: .media) == nil)
  }

  @Test func dataContextKeepsThePolicyAfterItsHandlerIsGone() throws {
    let policy = try AllowlistURLSecurityPolicy(navigation: ["app.example.com"])
    let context = DataContext(
      dataModel: DataModel(), path: "", functionHandler: PolicyFunctionHandler(policy: policy))

    #expect(context.functionHandler == nil)
    let allowed = "https://app.example.com/a"
    #expect(context.sanitizeURL(allowed, context: .navigation) == allowed)
    #expect(context.sanitizeURL("https://evil.example/a", context: .navigation) == nil)
  }
}

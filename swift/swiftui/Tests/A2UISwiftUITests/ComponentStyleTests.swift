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
import BasicCatalogSwiftUI
import OrderedJSON
import SwiftUI
import Testing

#if canImport(AppKit)
  import AppKit
#elseif canImport(UIKit)
  import UIKit
#endif

private final class StyleInvocationTracker: @unchecked Sendable {
  var cardStyleInvoked = false
  var cardColorSchemes: [ColorScheme] = []
  var buttonVariants: [A2UIButtonStyleConfiguration.Variant] = []
  var buttonColorSchemes: [ColorScheme] = []
  var textFieldConfigurations: [TextFieldSnapshot] = []
  var textFieldColorSchemes: [ColorScheme] = []
}

private struct TextFieldSnapshot: Equatable {
  let hasLabel: Bool
  let variant: A2UITextFieldStyleConfiguration.Variant
  let errorMessage: String?
  let hasError: Bool
  let isDisabled: Bool
  let nodeID: String
}

/// The accessibility label and hint a hosted element exposes, read from the platform
/// accessibility tree with no fallback to the node's values.
struct ExposedAccessibility: Equatable, Sendable {
  let label: String?
  let hint: String?
}

private struct ProbeCardStyle: A2UICardStyle {
  @Environment(\.colorScheme) private var colorScheme
  let tracker: StyleInvocationTracker

  func makeBody(configuration: Configuration) -> some View {
    let _ = {
      tracker.cardStyleInvoked = true
      tracker.cardColorSchemes.append(colorScheme)
    }()
    configuration.content
  }
}

private struct ProbeButtonStyle: A2UIButtonStyle {
  @Environment(\.colorScheme) private var colorScheme
  let tracker: StyleInvocationTracker

  func makeBody(configuration: Configuration) -> some View {
    let _ = {
      tracker.buttonVariants.append(configuration.variant)
      tracker.buttonColorSchemes.append(colorScheme)
    }()
    configuration.label
      .padding(4)
  }
}

private struct ProbeTextFieldStyle: A2UITextFieldStyle {
  @Environment(\.colorScheme) private var colorScheme
  let tracker: StyleInvocationTracker
  var showsCheckMessage = false

  func makeBody(configuration: Configuration) -> some View {
    let _ = {
      tracker.textFieldConfigurations.append(
        TextFieldSnapshot(
          hasLabel: configuration.label != nil,
          variant: configuration.variant,
          errorMessage: configuration.errorMessage,
          hasError: configuration.hasError,
          isDisabled: configuration.isDisabled,
          nodeID: configuration.node.id
        )
      )
      tracker.textFieldColorSchemes.append(colorScheme)
    }()
    VStack {
      configuration.field
        .padding(2)
      if showsCheckMessage {
        configuration.checkMessage
      }
    }
  }
}

@Suite(.serialized)
@MainActor
struct ComponentStyleTests {

  #if canImport(AppKit)
    private func host(_ view: some View) -> NSWindow {
      let hostingView = NSHostingView(rootView: view)
      hostingView.frame = NSRect(x: 0, y: 0, width: 320, height: 240)
      let window = NSWindow(
        contentRect: NSRect(x: 0, y: 0, width: 320, height: 240),
        styleMask: [.borderless],
        backing: .buffered,
        defer: false
      )
      window.isReleasedWhenClosed = false
      window.contentView = hostingView
      window.makeKeyAndOrderFront(nil)
      RunLoop.main.run(until: Date())
      hostingView.needsLayout = true
      hostingView.layoutSubtreeIfNeeded()
      window.displayIfNeeded()
      RunLoop.main.run(until: Date())
      hostingView.layoutSubtreeIfNeeded()
      return window
    }
  #elseif canImport(UIKit)
    private func host(_ view: some View) -> UIWindow {
      let controller = UIHostingController(rootView: view)
      let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 320, height: 240))
      window.rootViewController = controller
      window.makeKeyAndVisible()
      RunLoop.main.run(until: Date())
      controller.view.setNeedsLayout()
      controller.view.layoutIfNeeded()
      return window
    }
  #endif

  @Test func customCardAndButtonStylesReceiveConfiguration() {
    let tracker = StyleInvocationTracker()
    let coreCatalog = BasicCatalog.makeCatalog(version: .v091)
    let viewModel = SurfaceViewModel(surfaceID: "styles", catalog: coreCatalog)
    viewModel.componentsModel.applyBatch(adding: [
      ComponentModel(
        id: "root",
        type: "Card",
        properties: ["child": .string("btn")]
      ),
      ComponentModel(
        id: "btn",
        type: "Button",
        properties: [
          "child": .string("lbl"),
          "variant": .string("primary"),
          "action": .object(["name": .string("confirm")]),
        ]
      ),
      ComponentModel(
        id: "lbl",
        type: "Text",
        properties: ["text": .string("Confirm")]
      ),
    ])

    let rootView = Surface.makeWithBasicCatalogs(viewModel: viewModel)
      .a2uiCardStyle(ProbeCardStyle(tracker: tracker))
      .a2uiButtonStyle(ProbeButtonStyle(tracker: tracker))

    let window = host(rootView)
    defer { window.close() }
    withExtendedLifetime(window) {
      #expect(tracker.cardStyleInvoked)
      #expect(Set(tracker.buttonVariants) == [.primary])
    }
  }

  @Test func customStylesResolveEnvironmentInDarkMode() {
    let tracker = StyleInvocationTracker()
    let coreCatalog = BasicCatalog.makeCatalog(version: .v091)
    let viewModel = SurfaceViewModel(surfaceID: "dark-mode", catalog: coreCatalog)
    viewModel.componentsModel.applyBatch(adding: [
      ComponentModel(
        id: "root",
        type: "Card",
        properties: ["child": .string("btn")]
      ),
      ComponentModel(
        id: "btn",
        type: "Button",
        properties: [
          "child": .string("lbl"),
          "variant": .string("borderless"),
          "action": .object(["name": .string("dismiss")]),
        ]
      ),
      ComponentModel(
        id: "lbl",
        type: "Text",
        properties: ["text": .string("Dismiss")]
      ),
    ])

    let rootView = Surface.makeWithBasicCatalogs(viewModel: viewModel)
      .a2uiCardStyle(ProbeCardStyle(tracker: tracker))
      .a2uiButtonStyle(ProbeButtonStyle(tracker: tracker))
      .environment(\.colorScheme, .dark)

    let window = host(rootView)
    defer { window.close() }
    withExtendedLifetime(window) {
      #expect(tracker.cardColorSchemes.contains(.dark))
      #expect(tracker.buttonColorSchemes.contains(.dark))
      #expect(Set(tracker.buttonVariants) == [.borderless])
    }
  }

  @Test func builtInCardAndButtonStylesConstructAndRender() {
    let cardNode = Node(
      id: "card",
      type: "Card",
      properties: ["child": Node(id: "txt", type: "Text", properties: ["text": "Body"])]
    )
    let buttonNode = Node(
      id: "btn",
      type: "Button",
      properties: ["child": Node(id: "lbl", type: "Text", properties: ["text": "Action"])]
    )

    let automaticCard = A2UICard(node: cardNode).a2uiCardStyle(.automatic)
    let elevatedCard = A2UICard(node: cardNode).a2uiCardStyle(.elevated)
    let outlinedCard = A2UICard(node: cardNode).a2uiCardStyle(.outlined)
    let automaticButton = A2UIButton(node: buttonNode).a2uiButtonStyle(.automatic)

    let w1 = host(automaticCard)
    let w2 = host(elevatedCard)
    let w3 = host(outlinedCard)
    let w4 = host(automaticButton)
    defer {
      w1.close()
      w2.close()
      w3.close()
      w4.close()
    }
    withExtendedLifetime((w1, w2, w3, w4)) {}
  }

  private func failingCheck(_ message: String) -> ResolvedCheck {
    ResolvedCheck(
      condition: DataBinding<Bool>(identity: .literal(.boolean(false)), value: false),
      message: message,
      validationResult: ValidationResult(valid: false, message: message, severity: .error)
    )
  }

  @Test func customTextFieldStyleReceivesConfiguration() {
    let tracker = StyleInvocationTracker()
    let node = Node(
      id: "pin",
      type: "TextField",
      properties: [
        "label": "PIN",
        "variant": "obscured",
        "checks": [failingCheck("Required")],
      ]
    )

    let window = host(
      A2UITextField(node: node).a2uiTextFieldStyle(ProbeTextFieldStyle(tracker: tracker)))
    defer { window.close() }
    withExtendedLifetime(window) {
      let snapshot = TextFieldSnapshot(
        hasLabel: true,
        variant: .obscured,
        errorMessage: "Required",
        hasError: true,
        isDisabled: false,
        nodeID: "pin"
      )
      #expect(tracker.textFieldConfigurations.last == snapshot)
    }
  }

  @Test func customTextFieldStyleSeesDisabledStateAndUnknownVariant() {
    let tracker = StyleInvocationTracker()
    let node = Node(id: "note", type: "TextField", properties: ["variant": "unknown"])

    let rootView = A2UITextField(node: node)
      .a2uiTextFieldStyle(ProbeTextFieldStyle(tracker: tracker))
      .disabled(true)

    let window = host(rootView)
    defer { window.close() }
    withExtendedLifetime(window) {
      let snapshot = TextFieldSnapshot(
        hasLabel: false,
        variant: .shortText,
        errorMessage: nil,
        hasError: false,
        isDisabled: true,
        nodeID: "note"
      )
      #expect(tracker.textFieldConfigurations.last == snapshot)
    }
  }

  @Test func customTextFieldStyleResolvesEnvironmentInDarkMode() {
    let tracker = StyleInvocationTracker()
    let coreCatalog = BasicCatalog.makeCatalog(version: .v091)
    let viewModel = SurfaceViewModel(surfaceID: "text-field-dark", catalog: coreCatalog)
    viewModel.componentsModel.applyBatch(adding: [
      ComponentModel(
        id: "root",
        type: "TextField",
        properties: [
          "label": .string("Notes"),
          "variant": .string("longText"),
          "value": .string(""),
        ]
      )
    ])

    let rootView = Surface.makeWithBasicCatalogs(viewModel: viewModel)
      .a2uiTextFieldStyle(ProbeTextFieldStyle(tracker: tracker))
      .environment(\.colorScheme, .dark)

    let window = host(rootView)
    defer { window.close() }
    withExtendedLifetime(window) {
      #expect(tracker.textFieldColorSchemes.contains(.dark))
      #expect(tracker.textFieldConfigurations.map(\.variant).contains(.longText))
    }
  }

  @Test(arguments: ["shortText", "longText", "number", "obscured"])
  func builtInTextFieldStyleRendersEveryVariant(variant: String) {
    let node = Node(
      id: "tf_\(variant)",
      type: "TextField",
      properties: [
        "label": "Field",
        "variant": variant,
        "checks": [failingCheck("Required")],
      ]
    )

    let window = host(A2UITextField(node: node).a2uiTextFieldStyle(.automatic))
    defer { window.close() }
    withExtendedLifetime(window) {
      #expect(exposedAccessibility(identifier: "a2ui-tf_\(variant)", in: window) != nil)
      #expect(exposesText("Required", in: window))
    }
  }

  @Test(arguments: [true, false])
  func customTextFieldStyleShowsCheckMessageOnlyWhenItRendersIt(showsCheckMessage: Bool) {
    let tracker = StyleInvocationTracker()
    let node = Node(
      id: "pin",
      type: "TextField",
      properties: ["label": "PIN", "checks": [failingCheck("Required")]]
    )
    let style = ProbeTextFieldStyle(tracker: tracker, showsCheckMessage: showsCheckMessage)

    let window = host(A2UITextField(node: node).a2uiTextFieldStyle(style))
    defer { window.close() }
    withExtendedLifetime(window) {
      #expect(tracker.textFieldConfigurations.last?.errorMessage == "Required")
      #expect(exposesText("Required", in: window) == showsCheckMessage)
    }
  }

  #if canImport(AppKit)
    @Test func customTextFieldStyleWritesTypedValueAndUpdatesChecks() throws {
      let tracker = StyleInvocationTracker()
      let viewModel = SurfaceViewModel(
        surfaceID: "text-field-typing",
        catalog: BasicCatalog.makeCatalog(version: .v10)
      )
      viewModel.dataModel.set("/name", value: .string(""))
      let nameBinding = JSONValue.object(["@path": .string("/name")])
      viewModel.componentsModel.applyBatch(adding: [
        ComponentModel(
          id: "root",
          type: "TextField",
          properties: [
            "label": .string("Name"),
            "value": nameBinding,
            "checks": .array([
              .object([
                "condition": .object([
                  "@call": .string("required"),
                  "args": .object(["value": nameBinding]),
                ]),
                "message": .string("Name is required"),
              ])
            ]),
          ]
        )
      ])
      let style = ProbeTextFieldStyle(tracker: tracker, showsCheckMessage: true)
      let driver = HostedViewDriver(
        surface: Surface.makeWithBasicCatalogs(viewModel: viewModel),
        decorate: { AnyView($0.a2uiTextFieldStyle(style)) }
      )
      defer { driver.tearDown() }

      #expect(tracker.textFieldConfigurations.last?.errorMessage == "Name is required")
      #expect(driver.exposesAccessibilityElement(withText: "Name is required"))

      try driver.enterText("Ada", componentID: "root")

      #expect(viewModel.dataModel.get("/name")?.stringValue == "Ada")
      #expect(tracker.textFieldConfigurations.last?.hasError == false)
      #expect(tracker.textFieldConfigurations.last?.errorMessage == nil)
      #expect(!driver.exposesAccessibilityElement(withText: "Name is required"))
    }
  #endif

  #if canImport(AppKit)
    private func exposedAccessibility(
      identifier: String,
      in window: NSWindow
    ) -> ExposedAccessibility? {
      guard
        let element = accessibilityElement(
          in: window,
          where: { stringValue(of: $0, forKey: "accessibilityIdentifier") == identifier })
      else {
        return nil
      }
      return ExposedAccessibility(
        label: element.accessibilityLabel?(),
        hint: element.accessibilityHelp?()
      )
    }

    /// Whether the window's accessibility tree has an element showing `text` as its label or, as
    /// a static text does, as its value.
    private func exposesText(_ text: String, in window: NSWindow) -> Bool {
      accessibilityElement(in: window) {
        $0.accessibilityLabel?() == text
          || stringValue(of: $0, forKey: "accessibilityValue") == text
      } != nil
    }

    private func stringValue(of element: AnyObject, forKey key: String) -> String? {
      guard let object = element as? NSObject, object.responds(to: NSSelectorFromString(key))
      else { return nil }
      return object.value(forKey: key) as? String
    }

    /// Walks the window's accessibility tree and views, including SwiftUI elements that are only
    /// reachable through `accessibilityChildren`.
    private func accessibilityElement(
      in window: NSWindow,
      where matches: (AnyObject) -> Bool
    ) -> AnyObject? {
      let application = NSApplication.shared
      let key = "accessibilityEnhancedUserInterface"
      let wasEnhanced = (application.value(forKey: key) as? Bool) ?? false
      application.setValue(true, forKey: key)
      defer { application.setValue(wasEnhanced, forKey: key) }
      for _ in 0..<5 {
        RunLoop.main.run(until: Date())
        window.contentView?.layoutSubtreeIfNeeded()
        window.displayIfNeeded()
      }

      var visited: Set<ObjectIdentifier> = []
      func find(_ element: AnyObject) -> AnyObject? {
        guard visited.count < 4000, visited.insert(ObjectIdentifier(element)).inserted else {
          return nil
        }
        if matches(element) {
          return element
        }
        var children: [Any] = element.accessibilityChildren?() ?? []
        if let view = element as? NSView {
          children += view.subviews
        }
        for child in children {
          if let found = find(child as AnyObject) {
            return found
          }
        }
        return nil
      }

      guard let contentView = window.contentView else { return nil }
      return find(contentView)
    }
  #elseif canImport(UIKit)
    private func exposedAccessibility(
      identifier: String,
      in window: UIWindow
    ) -> ExposedAccessibility? {
      func find(_ view: UIView) -> UIView? {
        if view.accessibilityIdentifier == identifier {
          return view
        }
        for subview in view.subviews {
          if let found = find(subview) {
            return found
          }
        }
        return nil
      }

      guard let element = find(window) else { return nil }
      return ExposedAccessibility(
        label: element.accessibilityLabel, hint: element.accessibilityHint)
    }

    /// Whether a view in the window shows `text` as its accessibility label.
    private func exposesText(_ text: String, in window: UIWindow) -> Bool {
      func find(_ view: UIView) -> Bool {
        view.accessibilityLabel == text || view.subviews.contains(where: find)
      }
      return find(window)
    }
  #endif

  @Test(arguments: [
    (
      JSONValue.object(["label": .string("Full name"), "description": .string("As on your ID")]),
      ExposedAccessibility(label: "Full name", hint: "As on your ID")
    ),
    (nil, ExposedAccessibility(label: "Name", hint: nil)),
  ])
  func customTextFieldStyleKeepsInputAccessibility(
    accessibility: JSONValue?,
    expected: ExposedAccessibility
  ) {
    let tracker = StyleInvocationTracker()
    let coreCatalog = BasicCatalog.makeCatalog(version: .v10)
    let viewModel = SurfaceViewModel(surfaceID: "text-field-a11y", catalog: coreCatalog)
    var properties: [String: JSONValue] = [
      "label": .string("Name"),
      "value": .string(""),
    ]
    properties["@accessibility"] = accessibility
    viewModel.componentsModel.applyBatch(adding: [
      ComponentModel(id: "root", type: "TextField", properties: properties)
    ])

    let rootView = Surface.makeWithBasicCatalogs(viewModel: viewModel)
      .a2uiTextFieldStyle(ProbeTextFieldStyle(tracker: tracker))

    let window = host(rootView)
    defer { window.close() }
    withExtendedLifetime(window) {
      #expect(!tracker.textFieldConfigurations.isEmpty)
      #expect(exposedAccessibility(identifier: "a2ui-root", in: window) == expected)
    }
  }
}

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
import Foundation
import JSONSchema
import SwiftUI
import Testing

#if canImport(AppKit)
  import AppKit
#elseif canImport(UIKit)
  import UIKit
#endif

private final class RowFrameRecorder: @unchecked Sendable {
  var frames: [String: CGRect] = [:]
}

@Suite(.serialized)
@MainActor
struct A2UIRowTests {
  @Test func allocatesRowWidthByNumericWeightAndSwaps() throws {
    let forward = try measureColumnRow(weights: [3, 7])
    #expect(abs(try #require(forward["c0"]).width - 96) < 0.5)
    #expect(abs(try #require(forward["c1"]).width - 224) < 0.5)
    #expect(abs(try #require(forward["c1"]).minX - 104) < 0.5)

    let swapped = try measureColumnRow(weights: [7, 3])
    #expect(abs(try #require(swapped["c0"]).width - 224) < 0.5)
    #expect(abs(try #require(swapped["c1"]).width - 96) < 0.5)
    #expect(abs(try #require(swapped["c1"]).minX - 232) < 0.5)
  }

  @Test func allocatesRowWidthWithSpaceBetween() throws {
    let frames = try measureColumnRow(weights: [3, 7], justify: "spaceBetween")
    #expect(abs(try #require(frames["c0"]).width - 96) < 0.5)
    #expect(abs(try #require(frames["c1"]).width - 224) < 0.5)
  }

  @Test func allocatesEqualWidthsForEqualAndVeryLargeWeights() throws {
    let equal = try measureColumnRow(weights: [1, 1])
    #expect(abs(try #require(equal["c0"]).width - 160) < 0.5)
    #expect(abs(try #require(equal["c1"]).width - 160) < 0.5)

    let large = try measureColumnRow(weights: [1e308, 1e308])
    #expect(abs(try #require(large["c0"]).width - 160) < 0.5)
    #expect(abs(try #require(large["c1"]).width - 160) < 0.5)
  }

  @Test func leavesFreeSpaceAndJustifiesWhenWeightsSumBelowOne() throws {
    let start = try measureColumnRow(weights: [0.25, 0.25], justify: "start")
    #expect(abs(try #require(start["c0"]).width - 80) < 0.5)
    #expect(abs(try #require(start["c1"]).width - 80) < 0.5)
    #expect(abs(try #require(start["c0"]).minX - 0) < 0.5)

    let center = try measureColumnRow(weights: [0.25, 0.25], justify: "center")
    #expect(abs(try #require(center["c0"]).minX - 80) < 0.5)
    #expect(abs(try #require(center["c1"]).minX - 168) < 0.5)

    let end = try measureColumnRow(weights: [0.25, 0.25], justify: "end")
    #expect(abs(try #require(end["c0"]).minX - 160) < 0.5)
    #expect(abs(try #require(end["c1"]).minX - 248) < 0.5)

    let between = try measureColumnRow(weights: [0.25, 0.25], justify: "spaceBetween")
    #expect(abs(try #require(between["c0"]).minX - 0) < 0.5)
    #expect(abs(try #require(between["c1"]).minX - 248) < 0.5)
  }

  @Test func givesZeroWeightEmptyColumnZeroWidth() throws {
    let frames = try measureColumnRow(weights: [0, 1])
    #expect(abs(try #require(frames["c0"]).width - 0) < 0.5)
    #expect(abs(try #require(frames["c1"]).width - 320) < 0.5)
  }

  @Test func distributesRemainingWidthAroundFixedSibling() throws {
    let fixedSchema = try Schema(instance: #"{"type": "object"}"#)
    let fixedWidth: CGFloat = 48
    let fixedComponent = ComponentImplementation(name: "FixedBox", schema: fixedSchema) { _ in
      Color.clear.frame(width: fixedWidth, height: 20)
    }
    let components = [
      ComponentModel(
        id: "root",
        type: "Row",
        properties: ["children": .array([.string("fixed"), .string("c0"), .string("c1")])]
      ),
      ComponentModel(id: "fixed", type: "FixedBox", properties: [:]),
      ComponentModel(
        id: "c0", type: "Column", properties: ["weight": .number(1), "children": .array([])]),
      ComponentModel(
        id: "c1", type: "Column", properties: ["weight": .number(2), "children": .array([])]),
    ]
    let frames = measureComponents(
      components,
      extraCore: [AnyComponentAPI(name: "FixedBox", schema: fixedSchema)],
      extraUI: [fixedComponent]
    )
    #expect(abs(try #require(frames["c0"]).width - 88) < 0.5)
    #expect(abs(try #require(frames["c1"]).width - 176) < 0.5)
  }

  @Test(arguments: ["start", "center", "end", "stretch"])
  func expandsWeightedColumnAcrossAlignments(columnAlign: String) throws {
    let forward = try measureColumnRow(weights: [3, 7], columnAlign: columnAlign, label: "Hi")
    #expect(abs(try #require(forward["c0"]).width - 96) < 0.5)
    #expect(abs(try #require(forward["c1"]).width - 224) < 0.5)

    let swapped = try measureColumnRow(weights: [7, 3], columnAlign: columnAlign, label: "Hi")
    #expect(abs(try #require(swapped["c0"]).width - 224) < 0.5)
    #expect(abs(try #require(swapped["c1"]).width - 96) < 0.5)
  }

  @Test func doesNotExpandNestedNonStretchColumn() throws {
    let components = [
      ComponentModel(
        id: "root",
        type: "Row",
        properties: ["children": .array([.string("outerLeft"), .string("outerRight")])]
      ),
      ComponentModel(
        id: "outerLeft",
        type: "Column",
        properties: [
          "weight": .number(3),
          "align": .string("start"),
          "children": .array([.string("inner")]),
        ]
      ),
      ComponentModel(
        id: "inner",
        type: "Column",
        properties: [
          "align": .string("start"),
          "children": .array([.string("label")]),
        ]
      ),
      ComponentModel(id: "label", type: "Text", properties: ["text": .string("Hi")]),
      ComponentModel(
        id: "outerRight",
        type: "Column",
        properties: ["weight": .number(7), "children": .array([])]
      ),
    ]
    let frames = measureComponents(components)
    let outerLeft = try #require(frames["outerLeft"]).width
    let inner = try #require(frames["inner"]).width
    let outerRight = try #require(frames["outerRight"]).width
    #expect(abs(outerLeft - 96) < 0.5)
    #expect(abs(outerRight - 224) < 0.5)
    #expect(inner < outerLeft)
  }

  private func measureColumnRow(
    weights: [Double?],
    justify: String = "start",
    columnAlign: String? = nil,
    label: String? = nil,
    rowWidth: CGFloat = 328
  ) throws -> [String: CGRect] {
    var components: [ComponentModel] = []
    var childIDs: [JSONValue] = []
    for (index, weight) in weights.enumerated() {
      let id = "c\(index)"
      childIDs.append(.string(id))
      var props: [String: JSONValue] = [:]
      if let weight {
        props["weight"] = .number(weight)
      }
      if let columnAlign {
        props["align"] = .string(columnAlign)
      }
      if let label {
        let textID = "t\(index)"
        props["children"] = .array([.string(textID)])
        components.append(
          ComponentModel(id: textID, type: "Text", properties: ["text": .string(label)])
        )
      } else {
        props["children"] = .array([])
      }
      components.append(ComponentModel(id: id, type: "Column", properties: props))
    }
    components.insert(
      ComponentModel(
        id: "root",
        type: "Row",
        properties: ["justify": .string(justify), "children": .array(childIDs)]
      ),
      at: 0
    )
    return measureComponents(components, rowWidth: rowWidth)
  }

  private func measureComponents(
    _ components: [ComponentModel],
    extraCore: [AnyComponentAPI] = [],
    extraUI: [ComponentImplementation] = [],
    rowWidth: CGFloat = 328
  ) -> [String: CGRect] {
    let recorder = RowFrameRecorder()
    let base = BasicCatalogImplementation.makeCatalog(version: .v091)
    let measuredColumn = ComponentImplementation(api: BasicCatalogComponents.column) { node in
      A2UIColumn(node: node)
        .background(
          GeometryReader { proxy in
            let rect = proxy.frame(in: .named("row-test-space"))
            let _ = MainActor.assumeIsolated { recorder.frames[node.id] = rect }
            Color.clear
          }
        )
    }
    let catalog = Catalog(
      id: base.id,
      protocolVersion: .v091,
      components: base.components.values.filter { $0.name != "Column" } + [measuredColumn] + extraUI
    )
    let coreBase = BasicCatalog.makeCatalog(version: .v091)
    let coreCatalog = Catalog(
      id: coreBase.id,
      protocolVersion: .v091,
      components: Array(coreBase.components.values) + extraCore
    )
    let viewModel = SurfaceViewModel(surfaceID: "row-surface", catalog: coreCatalog)
    for component in components {
      viewModel.componentsModel.addComponent(component)
    }

    let size = CGSize(width: rowWidth, height: 80)
    let rootView =
      Surface(viewModel: viewModel, catalog: catalog)
      .frame(width: size.width, height: size.height, alignment: .topLeading)
      .coordinateSpace(.named("row-test-space"))

    #if canImport(AppKit)
      let hostingView = NSHostingView(rootView: rootView)
      hostingView.frame = CGRect(origin: .zero, size: size)
      let window = NSWindow(
        contentRect: hostingView.frame,
        styleMask: [.borderless],
        backing: .buffered,
        defer: false
      )
      window.isReleasedWhenClosed = false
      window.contentView = hostingView
      hostingView.layoutSubtreeIfNeeded()
      window.displayIfNeeded()
      RunLoop.main.run(until: Date())
      hostingView.layoutSubtreeIfNeeded()
    #elseif canImport(UIKit)
      let controller = UIHostingController(rootView: rootView)
      let window = UIWindow(frame: CGRect(origin: .zero, size: size))
      window.rootViewController = controller
      window.makeKeyAndVisible()
      controller.view.frame = window.bounds
      controller.view.layoutIfNeeded()
    #endif

    return withExtendedLifetime(window) { recorder.frames }
  }
}

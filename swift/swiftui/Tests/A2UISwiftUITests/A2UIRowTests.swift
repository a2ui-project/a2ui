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
import JSONSchema
import SwiftUI
import Testing

@MainActor
private final class RowFrameRecorder {
  var frames: [String: CGRect] = [:]
}

@Suite(.serialized)
@MainActor
struct A2UIRowTests {
  @Test func allocatesRowWidthByNumericWeightAndSwaps() throws {
    let forward = measureColumnRow(weights: [3, 7])
    #expect(abs(try #require(forward["c0"]).width - 96) < 0.5)
    #expect(abs(try #require(forward["c1"]).width - 224) < 0.5)
    #expect(abs(try #require(forward["c1"]).minX - 104) < 0.5)

    let swapped = measureColumnRow(weights: [7, 3])
    #expect(abs(try #require(swapped["c0"]).width - 224) < 0.5)
    #expect(abs(try #require(swapped["c1"]).width - 96) < 0.5)
    #expect(abs(try #require(swapped["c1"]).minX - 232) < 0.5)
  }

  @Test func allocatesRowWidthWithSpaceBetween() throws {
    let frames = measureColumnRow(weights: [3, 7], justify: "spaceBetween")
    #expect(abs(try #require(frames["c0"]).width - 96) < 0.5)
    #expect(abs(try #require(frames["c1"]).width - 224) < 0.5)
  }

  @Test func allocatesEqualWidthsForEqualAndVeryLargeWeights() throws {
    let equal = measureColumnRow(weights: [1, 1])
    #expect(abs(try #require(equal["c0"]).width - 160) < 0.5)
    #expect(abs(try #require(equal["c1"]).width - 160) < 0.5)

    let large = measureColumnRow(weights: [1e308, 1e308])
    #expect(abs(try #require(large["c0"]).width - 160) < 0.5)
    #expect(abs(try #require(large["c1"]).width - 160) < 0.5)
  }

  @Test func leavesFreeSpaceAndJustifiesWhenWeightsSumBelowOne() throws {
    let start = measureColumnRow(weights: [0.25, 0.25], justify: "start")
    #expect(abs(try #require(start["c0"]).width - 80) < 0.5)
    #expect(abs(try #require(start["c1"]).width - 80) < 0.5)
    #expect(abs(try #require(start["c0"]).minX - 0) < 0.5)

    let center = measureColumnRow(weights: [0.25, 0.25], justify: "center")
    #expect(abs(try #require(center["c0"]).minX - 80) < 0.5)
    #expect(abs(try #require(center["c1"]).minX - 168) < 0.5)

    let end = measureColumnRow(weights: [0.25, 0.25], justify: "end")
    #expect(abs(try #require(end["c0"]).minX - 160) < 0.5)
    #expect(abs(try #require(end["c1"]).minX - 248) < 0.5)

    let between = measureColumnRow(weights: [0.25, 0.25], justify: "spaceBetween")
    #expect(abs(try #require(between["c0"]).minX - 0) < 0.5)
    #expect(abs(try #require(between["c1"]).minX - 248) < 0.5)

    let around = measureColumnRow(weights: [0.25, 0.25], justify: "spaceAround")
    #expect(abs(try #require(around["c0"]).minX - 40) < 0.5)
    #expect(abs(try #require(around["c1"]).minX - 208) < 0.5)

    let evenly = measureColumnRow(weights: [0.25, 0.25], justify: "spaceEvenly")
    #expect(abs(try #require(evenly["c0"]).minX - (160.0 / 3.0)) < 0.5)
    #expect(abs(try #require(evenly["c1"]).minX - (80.0 + 8.0 + 320.0 / 3.0)) < 0.5)
  }

  @Test func givesZeroWeightEmptyColumnZeroWidth() throws {
    let frames = measureColumnRow(weights: [0, 1])
    #expect(abs(try #require(frames["c0"]).width - 0) < 0.5)
    #expect(abs(try #require(frames["c1"]).width - 320) < 0.5)
  }

  @Test func ignoresNegativeWeights() throws {
    let (fixedAPI, fixedUI) = try makeFixedBoxComponent()
    let mixedComponents = [
      ComponentModel(
        id: "root",
        type: "Row",
        properties: ["children": .array([.string("negative"), .string("weighted")])]
      ),
      ComponentModel(
        id: "negative",
        type: "FixedBox",
        properties: ["width": .number(48), "weight": .number(-1)]
      ),
      ComponentModel(
        id: "weighted",
        type: "Column",
        properties: ["weight": .number(1), "children": .array([])]
      ),
    ]
    let mixed = measureComponents(
      mixedComponents,
      extraCore: [fixedAPI],
      extraUI: [fixedUI]
    )
    #expect(abs(try #require(mixed["negative"]).width - 48) < 0.5)
    #expect(abs(try #require(mixed["weighted"]).width - 272) < 0.5)

    let allNegativeComponents = [
      ComponentModel(
        id: "root",
        type: "Row",
        properties: ["children": .array([.string("first"), .string("second")])]
      ),
      ComponentModel(
        id: "first",
        type: "FixedBox",
        properties: ["width": .number(48), "weight": .number(-1)]
      ),
      ComponentModel(
        id: "second",
        type: "FixedBox",
        properties: ["width": .number(48), "weight": .number(-2)]
      ),
    ]
    let allNegative = measureComponents(
      allNegativeComponents,
      extraCore: [fixedAPI],
      extraUI: [fixedUI]
    )
    #expect(abs(try #require(allNegative["first"]).width - 48) < 0.5)
    #expect(abs(try #require(allNegative["second"]).width - 48) < 0.5)
    #expect(abs(try #require(allNegative["second"]).minX - 56) < 0.5)
  }

  @Test func distributesRemainingWidthAroundFixedSibling() throws {
    let (fixedAPI, fixedUI) = try makeFixedBoxComponent()
    let components = [
      ComponentModel(
        id: "root",
        type: "Row",
        properties: ["children": .array([.string("fixed"), .string("c0"), .string("c1")])]
      ),
      ComponentModel(id: "fixed", type: "FixedBox", properties: ["width": .number(48)]),
      ComponentModel(
        id: "c0", type: "Column", properties: ["weight": .number(1), "children": .array([])]),
      ComponentModel(
        id: "c1", type: "Column", properties: ["weight": .number(2), "children": .array([])]),
    ]
    let frames = measureComponents(
      components,
      extraCore: [fixedAPI],
      extraUI: [fixedUI]
    )
    #expect(abs(try #require(frames["c0"]).width - 88) < 0.5)
    #expect(abs(try #require(frames["c1"]).width - 176) < 0.5)
  }

  @Test func clampsWeightedChildAtMinimumWidthAndRedistributes() throws {
    let (fixedAPI, fixedUI) = try makeFixedBoxComponent()
    let components = [
      ComponentModel(
        id: "root",
        type: "Row",
        properties: ["children": .array([.string("c0"), .string("c1"), .string("c2")])]
      ),
      ComponentModel(
        id: "c0",
        type: "Column",
        properties: ["weight": .number(1), "children": .array([.string("minBox")])]
      ),
      ComponentModel(id: "minBox", type: "FixedBox", properties: ["width": .number(120)]),
      ComponentModel(
        id: "c1", type: "Column", properties: ["weight": .number(1), "children": .array([])]),
      ComponentModel(
        id: "c2", type: "Column", properties: ["weight": .number(3), "children": .array([])]),
    ]
    let frames = measureComponents(
      components,
      extraCore: [fixedAPI],
      extraUI: [fixedUI]
    )
    #expect(abs(try #require(frames["c0"]).width - 120) < 0.5)
    #expect(abs(try #require(frames["c1"]).width - 48) < 0.5)
    #expect(abs(try #require(frames["c2"]).width - 144) < 0.5)
  }

  @Test func shrinksOverflowingUnweightedSiblingsProportionally() throws {
    let (flexibleAPI, flexibleUI) = try makeFlexibleBoxComponent()
    let components = [
      ComponentModel(
        id: "root",
        type: "Row",
        properties: ["children": .array([.string("u0"), .string("u1"), .string("w0")])]
      ),
      ComponentModel(
        id: "u0",
        type: "FlexibleBox",
        properties: ["minWidth": .number(20), "idealWidth": .number(100)]
      ),
      ComponentModel(
        id: "u1",
        type: "FlexibleBox",
        properties: ["minWidth": .number(20), "idealWidth": .number(300)]
      ),
      ComponentModel(
        id: "w0", type: "Column", properties: ["weight": .number(1), "children": .array([])]),
    ]
    let frames = measureComponents(
      components,
      extraCore: [flexibleAPI],
      extraUI: [flexibleUI],
      rowWidth: 216
    )
    #expect(abs(try #require(frames["u0"]).width - 50) < 0.5)
    #expect(abs(try #require(frames["u1"]).width - 150) < 0.5)
    #expect(abs(try #require(frames["w0"]).width - 0) < 0.5)
  }

  @Test func preservesNestedWeightedRowMinimumWidthWithoutOverlap() throws {
    let (fixedAPI, fixedUI) = try makeFixedBoxComponent()
    let weightedOuterComponents = [
      ComponentModel(
        id: "root",
        type: "Row",
        properties: ["children": .array([.string("innerRow"), .string("right")])]
      ),
      ComponentModel(
        id: "innerRow",
        type: "Row",
        properties: [
          "weight": .number(1),
          "children": .array([.string("fixed"), .string("innerFlex")]),
        ]
      ),
      ComponentModel(id: "fixed", type: "FixedBox", properties: ["width": .number(150)]),
      ComponentModel(
        id: "innerFlex", type: "Column", properties: ["weight": .number(1), "children": .array([])]
      ),
      ComponentModel(
        id: "right", type: "Column", properties: ["weight": .number(9), "children": .array([])]
      ),
    ]
    let weightedOuter = measureComponents(
      weightedOuterComponents,
      extraCore: [fixedAPI],
      extraUI: [fixedUI]
    )
    let innerRow = try #require(weightedOuter["innerRow"])
    let right = try #require(weightedOuter["right"])
    let fixed = try #require(weightedOuter["fixed"])
    #expect(abs(innerRow.width - 158) < 0.5)
    #expect(abs(right.width - 162) < 0.5)
    #expect(abs(right.minX - 166) < 0.5)
    #expect(fixed.maxX <= right.minX + 0.5)

    let unweightedOuterComponents = [
      ComponentModel(
        id: "root",
        type: "Row",
        properties: ["children": .array([.string("innerRow"), .string("label")])]
      ),
      ComponentModel(
        id: "innerRow",
        type: "Row",
        properties: ["children": .array([.string("fixed"), .string("innerFlex")])]
      ),
      ComponentModel(id: "fixed", type: "FixedBox", properties: ["width": .number(150)]),
      ComponentModel(
        id: "innerFlex", type: "Column", properties: ["weight": .number(1), "children": .array([])]
      ),
      ComponentModel(id: "label", type: "Text", properties: ["text": .string("Sibling Label")]),
    ]
    let unweightedOuter = measureComponents(
      unweightedOuterComponents,
      extraCore: [fixedAPI],
      extraUI: [fixedUI],
      rowWidth: 200
    )
    let nestedInHStack = try #require(unweightedOuter["innerRow"])
    let siblingLabel = try #require(unweightedOuter["label"])
    #expect(nestedInHStack.width >= 157.5)
    #expect(nestedInHStack.maxX <= siblingLabel.minX + 0.5)
  }

  @Test func preservesIdealWidthsInHorizontalScrollableList() throws {
    let unweightedReference = measureComponents([
      ComponentModel(
        id: "root",
        type: "List",
        properties: [
          "direction": .string("horizontal"),
          "children": .array([.string("row")]),
        ]
      ),
      ComponentModel(
        id: "row",
        type: "Row",
        properties: ["children": .array([.string("short"), .string("long")])]
      ),
      ComponentModel(id: "short", type: "Text", properties: ["text": .string("Hi")]),
      ComponentModel(
        id: "long",
        type: "Text",
        properties: ["text": .string("Hello World Long Label")]
      ),
    ])
    let weighted = measureComponents([
      ComponentModel(
        id: "root",
        type: "List",
        properties: [
          "direction": .string("horizontal"),
          "children": .array([.string("row")]),
        ]
      ),
      ComponentModel(
        id: "row",
        type: "Row",
        properties: ["children": .array([.string("short"), .string("long")])]
      ),
      ComponentModel(
        id: "short",
        type: "Text",
        properties: ["text": .string("Hi"), "weight": .number(7)]
      ),
      ComponentModel(
        id: "long",
        type: "Text",
        properties: ["text": .string("Hello World Long Label"), "weight": .number(3)]
      ),
    ])
    let refShort = try #require(unweightedReference["short"])
    let refLong = try #require(unweightedReference["long"])
    let short = try #require(weighted["short"])
    let long = try #require(weighted["long"])
    #expect(abs(short.width - refShort.width) < 0.5)
    #expect(abs(long.width - refLong.width) < 0.5)
    #expect(long.width > short.width)
    #expect(abs(long.minX - (short.maxX + 8)) < 0.5)

    let fractionalReference = measureComponents([
      ComponentModel(
        id: "root",
        type: "List",
        properties: [
          "direction": .string("horizontal"),
          "children": .array([.string("row")]),
        ]
      ),
      ComponentModel(
        id: "row",
        type: "Row",
        properties: ["children": .array([.string("first"), .string("second")])]
      ),
      ComponentModel(id: "first", type: "Text", properties: ["text": .string("First Label")]),
      ComponentModel(id: "second", type: "Text", properties: ["text": .string("Second Label")]),
    ])
    let fractional = measureComponents([
      ComponentModel(
        id: "root",
        type: "List",
        properties: [
          "direction": .string("horizontal"),
          "children": .array([.string("row")]),
        ]
      ),
      ComponentModel(
        id: "row",
        type: "Row",
        properties: ["children": .array([.string("first"), .string("second")])]
      ),
      ComponentModel(
        id: "first",
        type: "Text",
        properties: ["text": .string("First Label"), "weight": .number(0.25)]
      ),
      ComponentModel(
        id: "second",
        type: "Text",
        properties: ["text": .string("Second Label"), "weight": .number(0.25)]
      ),
    ])
    let refFirst = try #require(fractionalReference["first"])
    let refSecond = try #require(fractionalReference["second"])
    let first = try #require(fractional["first"])
    let second = try #require(fractional["second"])
    #expect(abs(first.width - refFirst.width) < 0.5)
    #expect(abs(second.width - refSecond.width) < 0.5)
  }

  @Test(arguments: ["start", "center", "end"])
  func alignsChildrenVerticallyAcrossCrossAxis(rowAlign: String) throws {
    let (fixedAPI, fixedUI) = try makeFixedBoxComponent()
    let components = [
      ComponentModel(
        id: "root",
        type: "Row",
        properties: [
          "align": .string(rowAlign),
          "children": .array([.string("short"), .string("tall")]),
        ]
      ),
      ComponentModel(
        id: "short",
        type: "FixedBox",
        properties: ["height": .number(20), "weight": .number(1)]
      ),
      ComponentModel(
        id: "tall",
        type: "FixedBox",
        properties: ["height": .number(60), "weight": .number(1)]
      ),
    ]
    let frames = measureComponents(
      components,
      extraCore: [fixedAPI],
      extraUI: [fixedUI]
    )
    let short = try #require(frames["short"])
    let tall = try #require(frames["tall"])
    #expect(abs(short.height - 20) < 0.5)
    #expect(abs(tall.height - 60) < 0.5)
    switch rowAlign {
    case "start":
      #expect(abs(short.minY - tall.minY) < 0.5)
    case "center":
      #expect(abs(short.midY - tall.midY) < 0.5)
    case "end":
      #expect(abs(short.maxY - tall.maxY) < 0.5)
    default:
      Issue.record("Unexpected row alignment: \(rowAlign)")
    }
  }

  @Test(arguments: ["start", "center", "end", "stretch"])
  func expandsWeightedColumnAcrossAlignments(columnAlign: String) throws {
    let forward = measureColumnRow(weights: [3, 7], columnAlign: columnAlign, label: "Hi")
    #expect(abs(try #require(forward["c0"]).width - 96) < 0.5)
    #expect(abs(try #require(forward["c1"]).width - 224) < 0.5)

    let swapped = measureColumnRow(weights: [7, 3], columnAlign: columnAlign, label: "Hi")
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

  private func makeFixedBoxComponent() throws -> (AnyComponentAPI, ComponentImplementation) {
    let schema = try Schema(instance: #"{"type": "object"}"#)
    let api = AnyComponentAPI(name: "FixedBox", schema: schema)
    let implementation = ComponentImplementation(api: api) { node in
      let width = node.double(for: "width").map { CGFloat($0) }
      let height = CGFloat(node.double(for: "height") ?? 20)
      return Color.clear.frame(width: width, height: height)
    }
    return (api, implementation)
  }

  private func makeFlexibleBoxComponent() throws -> (AnyComponentAPI, ComponentImplementation) {
    let schema = try Schema(instance: #"{"type": "object"}"#)
    let api = AnyComponentAPI(name: "FlexibleBox", schema: schema)
    let implementation = ComponentImplementation(api: api) { node in
      let minWidth = CGFloat(node.double(for: "minWidth") ?? 0)
      let idealWidth = CGFloat(node.double(for: "idealWidth") ?? 0)
      let height = CGFloat(node.double(for: "height") ?? 20)
      return Color.clear.frame(
        minWidth: minWidth,
        idealWidth: idealWidth,
        maxWidth: idealWidth,
        minHeight: height,
        maxHeight: height
      )
    }
    return (api, implementation)
  }

  private func frameProbe(id: String, recorder: RowFrameRecorder) -> some View {
    GeometryReader { proxy in
      let rect = proxy.frame(in: .named("row-test-space"))
      let _ = MainActor.assumeIsolated { recorder.frames[id] = rect }
      Color.clear
    }
  }

  private func measureColumnRow(
    weights: [Double?],
    justify: String = "start",
    columnAlign: String? = nil,
    label: String? = nil,
    rowWidth: CGFloat = 328
  ) -> [String: CGRect] {
    var components: [ComponentModel] = []
    var childIDs: [JSONValue] = []
    for (index, weight) in weights.enumerated() {
      let id = "c\(index)"
      childIDs.append(.string(id))
      var properties: [String: JSONValue] = [:]
      if let weight {
        properties["weight"] = .number(weight)
      }
      if let columnAlign {
        properties["align"] = .string(columnAlign)
      }
      if let label {
        let textID = "t\(index)"
        properties["children"] = .array([.string(textID)])
        components.append(
          ComponentModel(id: textID, type: "Text", properties: ["text": .string(label)])
        )
      } else {
        properties["children"] = .array([])
      }
      components.append(ComponentModel(id: id, type: "Column", properties: properties))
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
    let base = BasicCatalogImplementation.makeCatalog(version: .v10)
    let measuredNames: Set<String> = ["Column", "Row", "Text"]
    let measuredBase = base.components.values.map { component -> ComponentImplementation in
      guard measuredNames.contains(component.name) else { return component }
      return ComponentImplementation(api: component) { node in
        component.builder(node)
          .background(frameProbe(id: node.id, recorder: recorder))
      }
    }
    let measuredExtra = extraUI.map { component in
      ComponentImplementation(api: component) { node in
        component.builder(node)
          .background(frameProbe(id: node.id, recorder: recorder))
      }
    }
    let catalog = Catalog(
      id: base.id,
      protocolVersion: .v10,
      components: measuredBase + measuredExtra
    )
    let coreBase = BasicCatalog.makeCatalog(version: .v10)
    let coreCatalog = Catalog(
      id: coreBase.id,
      protocolVersion: .v10,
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

    let host = HostSession(rootView)
    defer { host.tearDown() }
    return recorder.frames
  }
}

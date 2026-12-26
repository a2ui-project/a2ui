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

@Suite(.serialized)
@MainActor
struct A2UIColumnTests {
  @Test func dividesRemainingHeightAfterFixedContentAndGaps() throws {
    let frames = measure([nil, 1, 3])
    #expect(try #require(frames["0"]).height == 20)
    #expect(try #require(frames["1"]).height == 20)
    #expect(try #require(frames["2"]).height == 60)
    #expect(try #require(frames["2"]).minY == 56)
  }

  @Test func dividesHeightByRelativeWeight() throws {
    for weights in [[0.3, 0.1], [1.5e308, 5e307]] {
      let frames = measure(weights, justify: "spaceBetween")
      #expect(abs(try #require(frames["0"]).height - 87) < 0.5)
      #expect(abs(try #require(frames["1"]).height - 29) < 0.5)
    }
  }

  @Test func keepsNonpositiveWeightsAtNaturalHeight() throws {
    let frames = measure([0, -1, 2])
    #expect(try #require(frames["0"]).height == 20)
    #expect(try #require(frames["1"]).height == 20)
    #expect(try #require(frames["2"]).height == 60)
  }

  @Test func leavesNoSpaceWhenFixedChildrenFillTheColumn() throws {
    let frames = measure([nil, 1], height: 28)
    #expect(try #require(frames["0"]).height == 20)
    #expect(try #require(frames["1"]).height == 0)
  }

  @Test func usesNaturalHeightsInVerticalList() throws {
    let frames = measure([1, 3], scroll: true)
    let first = try #require(frames["0"])
    let second = try #require(frames["1"])
    #expect(first.height == 20)
    #expect(second.height == 20)
    #expect(second.minY - first.maxY == 8)
  }

  private func measure(
    _ weights: [Double?], justify: String = "start", scroll: Bool = false, height: CGFloat = 116
  ) -> [String: CGRect] {
    var frames: [String: CGRect] = [:]
    let base = BasicCatalogImplementation.makeCatalog(version: .v10)
    let components = base.components.values.map { component -> ComponentImplementation in
      guard component.name == "Text" else { return component }
      return ComponentImplementation(api: component) { node in
        Color.clear
          .frame(idealHeight: 20)
          .background {
            GeometryReader { proxy in
              let rect = proxy.frame(in: .named("column"))
              let _ = MainActor.assumeIsolated { frames[node.id] = rect }
              Color.clear
            }
          }
      }
    }
    let catalog = Catalog(id: base.id, protocolVersion: .v10, components: components)
    let model = SurfaceViewModel(
      surfaceID: "test", catalog: BasicCatalog.makeCatalog(version: .v10))
    if scroll {
      model.componentsModel.addComponent(
        ComponentModel(id: "root", type: "List", properties: ["children": .array([.string("box")])])
      )
    }
    model.componentsModel.addComponent(
      ComponentModel(
        id: scroll ? "box" : "root", type: "Column",
        properties: [
          "children": .array(weights.indices.map { .string(String($0)) }),
          "justify": .string(justify),
        ]))
    for (index, weight) in weights.enumerated() {
      var properties: [String: JSONValue] = ["text": .string("probe")]
      if let weight { properties["weight"] = .number(weight) }
      model.componentsModel.addComponent(
        ComponentModel(id: String(index), type: "Text", properties: properties))
    }
    let host = HostSession(
      Surface(viewModel: model, catalog: catalog)
        .frame(width: 200, height: height)
        .coordinateSpace(.named("column")))
    defer { host.tearDown() }
    return frames
  }
}

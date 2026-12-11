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

@MainActor
struct WeightedRowTests {
  @Test func weightedColumnsShareTheWidthAfterGaps() throws {
    #expect(try widths([3, 7]) == [96, 224])
    #expect(try widths([3, 7], justify: "spaceBetween") == [96, 224])
    #expect(try widths([7, 3]) == [224, 96])
    #expect(try widths([1, 1]) == [160, 160])
    #expect(try widths([1e308, 1e308]) == [160, 160])
    #expect(try widths([0.25, 0.25]) == [80, 80])
    #expect(try widths([0, 1]) == [0, 320])
    #expect(try widths([nil, 1, 2]) == [48, 88, 176])
  }

  @Test(arguments: ["start", "center", "end", "stretch"])
  func shortTextColumnsFillTheirAllocatedWidths(align: String) throws {
    #expect(try widths([3, 7], columnAlignment: align) == [96, 224])
    #expect(try widths([7, 3], columnAlignment: align) == [224, 96])
  }

  private func widths(
    _ weights: [Double?], justify: String = "start", columnAlignment: String? = nil
  ) throws -> [CGFloat] {
    var measured: [String: CGFloat] = [:]
    let base = BasicCatalogImplementation.makeCatalog(version: .v091)
    let probe = ComponentImplementation(api: BasicCatalogComponents.column) { node in
      Group {
        if columnAlignment != nil {
          A2UIColumn(node: node)
        } else {
          Color.red
            .frame(
              width: node.double(for: "weight") == nil && node.int(for: "weight") == nil ? 48 : nil
            )
        }
      }
      .background {
        GeometryReader { geometry in
          let _ = MainActor.assumeIsolated { measured[node.id] = geometry.size.width }
          Color.clear
        }
      }
    }
    let catalog = Catalog(
      id: base.id, protocolVersion: .v091,
      components: [BasicCatalogImplementation.row, BasicCatalogImplementation.text, probe])
    let model = SurfaceViewModel(
      surfaceID: "weights", catalog: BasicCatalog.makeCatalog(version: .v091))
    let ids = weights.indices.map { "column-\($0)" }
    for (id, weight) in zip(ids, weights) {
      var properties: [String: JSONValue] = ["children": .array([])]
      if let columnAlignment {
        let label = id + "-text"
        model.componentsModel.addComponent(
          ComponentModel(id: label, type: "Text", properties: ["text": .string("Hi")]))
        properties["children"] = .array([.string(label)])
        properties["align"] = .string(columnAlignment)
      }
      if let weight { properties["weight"] = .number(weight) }
      model.componentsModel.addComponent(
        ComponentModel(id: id, type: "Column", properties: properties))
    }
    model.componentsModel.addComponent(
      ComponentModel(
        id: "root", type: "Row",
        properties: ["children": .array(ids.map(JSONValue.string)), "justify": .string(justify)]))
    let renderer = ImageRenderer(
      content: Surface(viewModel: model, catalog: catalog)
        .frame(width: 328, height: 32))
    _ = try #require(renderer.cgImage)
    return try ids.map { id in try #require(measured[id]) }
  }
}

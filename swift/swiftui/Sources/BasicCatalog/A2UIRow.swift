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
import OrderedJSON
import SwiftUI

// MARK: - Component Implementation

@MainActor
extension BasicCatalogImplementation {
  public static let row = ComponentImplementation(api: BasicCatalogComponents.row) { node in
    A2UIRow(node: node)
  }
}

// MARK: - View

/// SwiftUI component view for the A2UI Basic Catalog `Row` layout component.
public struct A2UIRow: View {
  public let node: Node

  @Environment(\.a2uiCatalogs) private var catalogs
  @Environment(\.a2uiDefaultCatalogID) private var defaultCatalogID

  private static let defaultSpacing: CGFloat = 8

  public init(node: Node) {
    self.node = node
  }

  private var children: [Node] {
    node.renderedChildren(for: "children", in: catalogs, defaultCatalogID: defaultCatalogID)
  }

  private var align: String {
    node.string(for: "align") ?? "stretch"
  }

  private var justify: String {
    node.string(for: "justify") ?? "start"
  }

  private var isDistributed: Bool {
    justify == "spaceBetween" || justify == "spaceAround" || justify == "spaceEvenly"
  }

  private func childWeight(for childNode: Node) -> Double? {
    let value = childNode.double(for: "weight") ?? childNode.int(for: "weight").map(Double.init)
    guard let value, value.isFinite, value >= 0 else { return nil }
    return value
  }

  public var body: some View {
    let renderedChildren = children
    let weightedChildren = renderedChildren.map { (node: $0, weight: childWeight(for: $0)) }
    Group {
      if weightedChildren.contains(where: { $0.weight != nil }) {
        FlexRowLayout(align: align, justify: justify, gap: Self.defaultSpacing) {
          ForEach(weightedChildren, id: \.node.id) { child in
            let isWeighted = child.weight != nil
            ComponentNodeView(node: child.node)
              .frame(maxWidth: isWeighted ? .infinity : nil, alignment: .leading)
              .environment(\.a2uiWeightedRowChildID, isWeighted ? child.node.identity : nil)
              .layoutValue(key: FlexRowLayout.WeightKey.self, value: child.weight)
          }
        }
      } else {
        unweightedRow(renderedChildren)
      }
    }
    .a2uiAccessibilityElement(for: node, children: .contain)
  }

  private func unweightedRow(_ renderedChildren: [Node]) -> some View {
    HStack(alignment: verticalAlignment, spacing: spacing) {
      if justify == "end" || justify == "center" || justify == "spaceAround"
        || justify == "spaceEvenly"
      {
        Spacer(minLength: 0)
      }

      ForEach(Array(renderedChildren.enumerated()), id: \.element.id) { index, childNode in
        ComponentNodeView(node: childNode)
          .frame(maxWidth: justify == "stretch" ? .infinity : nil)

        if isDistributed, index < renderedChildren.count - 1 {
          Spacer(minLength: 0)
          if justify == "spaceAround" {
            Spacer(minLength: 0)
          }
        }
      }

      if justify == "center" || justify == "spaceAround" || justify == "spaceEvenly" {
        Spacer(minLength: 0)
      }
    }
    .frame(maxWidth: (isDistributed || justify == "stretch") ? .infinity : nil)
  }

  private var verticalAlignment: VerticalAlignment {
    switch align {
    case "start", "stretch": return .top
    case "end": return .bottom
    case "center": return .center
    default: return .top
    }
  }

  private var spacing: CGFloat? {
    if isDistributed {
      return 0
    }
    return Self.defaultSpacing
  }
}

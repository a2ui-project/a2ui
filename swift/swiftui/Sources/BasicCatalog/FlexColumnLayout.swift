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

import SwiftUI

/// Like Flutter's vertical Flex, only divide space when the parent bounds the height.
struct FlexColumnLayout: Layout {
  struct WeightKey: LayoutValueKey {
    static let defaultValue: CGFloat = 0
  }

  let gap: CGFloat
  let alignment: HorizontalAlignment

  private func heights(for proposal: ProposedViewSize, subviews: Subviews) -> [CGFloat] {
    let natural = ProposedViewSize(width: proposal.width, height: nil)
    let weights = subviews.map { $0[WeightKey.self] }
    guard let height = proposal.height, height.isFinite,
      let scale = weights.max(), scale > 0
    else {
      return subviews.map { $0.sizeThatFits(natural).height }
    }

    var result = subviews.indices.map { index in
      weights[index] > 0 ? 0 : subviews[index].sizeThatFits(natural).height
    }
    let remaining = max(0, height - gap * CGFloat(subviews.count - 1) - result.reduce(0, +))
    // Normalize before adding so large finite weights cannot overflow the sum.
    let total = weights.reduce(CGFloat.zero) { $0 + $1 / scale }
    for index in result.indices where weights[index] > 0 {
      result[index] = remaining * (weights[index] / scale) / total
    }
    return result
  }

  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout Void) -> CGSize {
    let heights = heights(for: proposal, subviews: subviews)
    var width: CGFloat = 0
    for (child, height) in zip(subviews, heights) {
      let size = child.sizeThatFits(.init(width: proposal.width, height: height))
      width = max(width, size.width)
    }
    return CGSize(
      width: width, height: heights.reduce(0, +) + gap * CGFloat(max(0, heights.count - 1)))
  }

  func placeSubviews(
    in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout Void
  ) {
    let bounded = proposal.height?.isFinite == true
    let size = ProposedViewSize(width: bounds.width, height: bounded ? bounds.height : nil)
    let heights = heights(for: size, subviews: subviews)
    let anchor: UnitPoint =
      alignment == .leading ? .topLeading : (alignment == .trailing ? .topTrailing : .top)
    let x = bounds.minX + anchor.x * bounds.width
    var y = bounds.minY
    for (child, height) in zip(subviews, heights) {
      child.place(
        at: CGPoint(x: x, y: y), anchor: anchor,
        proposal: .init(width: bounds.width, height: height))
      y += height + gap
    }
  }
}

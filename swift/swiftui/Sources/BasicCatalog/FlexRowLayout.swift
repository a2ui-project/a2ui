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

/// Horizontal layout for ``A2UIRow`` when at least one direct child declares a numeric `weight`,
/// matching CSS numeric `flex` shorthand allocation (`flex-basis: 0` for weighted items).
struct FlexRowLayout: Layout {
  enum WeightKey: LayoutValueKey {
    static let defaultValue: Double? = nil
  }

  let align: String
  let justify: String
  let gap: CGFloat

  private func resolveWidths(
    maxWidth: CGFloat?,
    proposedHeight: CGFloat?,
    subviews: Subviews
  ) -> [CGFloat] {
    guard !subviews.isEmpty else { return [] }
    let idealWidths = subviews.map {
      $0.sizeThatFits(ProposedViewSize(width: nil, height: proposedHeight)).width
    }
    guard let maxWidth, maxWidth.isFinite else { return idealWidths }

    let totalGap = gap * CGFloat(max(0, subviews.count - 1))
    let availableWidth = max(0, maxWidth - totalGap)
    let minWidths = subviews.map {
      $0.sizeThatFits(ProposedViewSize(width: 0, height: proposedHeight)).width
    }
    let weights = subviews.map { $0[WeightKey.self] }
    let baseWidths = idealWidths.indices.map { weights[$0] == nil ? idealWidths[$0] : 0 }
    let hypotheticalTotal = zip(baseWidths, minWidths).reduce(CGFloat.zero) {
      $0 + max($1.0, $1.1)
    }
    let isGrowing = hypotheticalTotal < availableWidth
    let factors = isGrowing ? weights.map { CGFloat($0 ?? 0) } : baseWidths

    var resolved = baseWidths
    var active: [Int] = []
    active.reserveCapacity(subviews.count)
    for index in baseWidths.indices {
      if factors[index] > 0 {
        active.append(index)
      } else {
        resolved[index] = max(minWidths[index], baseWidths[index])
      }
    }

    let initialFree = availableWidth - resolved.reduce(0, +)
    while !active.isEmpty {
      let currentFree = availableWidth - resolved.reduce(0, +)
      let maxFactor = active.map { factors[$0] }.max() ?? 1
      let scaledSum = active.reduce(CGFloat.zero) { $0 + factors[$1] / maxFactor }
      guard scaledSum > 0 else {
        for index in active {
          resolved[index] = max(minWidths[index], baseWidths[index])
        }
        break
      }

      let growCap: CGFloat =
        if maxFactor >= 1 || scaledSum >= 1 / maxFactor {
          1
        } else {
          scaledSum * maxFactor
        }
      let distributable = isGrowing ? min(currentFree, initialFree * growCap) : currentFree

      var nextActive: [Int] = []
      var clampedAny = false
      for index in active {
        let ratio = (factors[index] / maxFactor) / scaledSum
        let candidate = baseWidths[index] + distributable * ratio
        if candidate < minWidths[index] {
          resolved[index] = minWidths[index]
          clampedAny = true
        } else {
          nextActive.append(index)
        }
      }

      if !clampedAny {
        for index in active {
          let ratio = (factors[index] / maxFactor) / scaledSum
          resolved[index] = max(0, baseWidths[index] + distributable * ratio)
        }
        break
      }
      active = nextActive
    }

    return resolved
  }

  private func horizontalDistribution(extraSpace: CGFloat, count: Int) -> (CGFloat, CGFloat) {
    let itemCount = CGFloat(count)
    switch justify {
    case "end":
      return (extraSpace, gap)
    case "center":
      return (extraSpace / 2, gap)
    case "spaceBetween" where count > 1:
      return (0, gap + extraSpace / (itemCount - 1))
    case "spaceAround" where count > 0:
      let slot = extraSpace / itemCount
      return (slot / 2, gap + slot)
    case "spaceEvenly":
      let slot = extraSpace / (itemCount + 1)
      return (slot, gap + slot)
    default:
      return (0, gap)
    }
  }

  private var placementAnchor: UnitPoint {
    switch align {
    case "end": return .bottomLeading
    case "center": return .leading
    default: return .topLeading
    }
  }

  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
    guard !subviews.isEmpty else { return .zero }
    let widths = resolveWidths(
      maxWidth: proposal.width,
      proposedHeight: proposal.height,
      subviews: subviews
    )
    let height =
      zip(subviews, widths).map { subview, width in
        subview.sizeThatFits(ProposedViewSize(width: width, height: proposal.height)).height
      }.max() ?? 0
    let totalGap = gap * CGFloat(max(0, widths.count - 1))
    let contentWidth = widths.reduce(0, +) + totalGap
    let resolvedWidth =
      proposal.width.flatMap { $0.isFinite ? max($0, contentWidth) : nil } ?? contentWidth
    return CGSize(width: resolvedWidth, height: height)
  }

  func placeSubviews(
    in bounds: CGRect,
    proposal: ProposedViewSize,
    subviews: Subviews,
    cache: inout ()
  ) {
    guard !subviews.isEmpty else { return }
    let widths = resolveWidths(
      maxWidth: proposal.width.flatMap { $0.isFinite ? bounds.width : nil },
      proposedHeight: bounds.height,
      subviews: subviews
    )
    let totalGap = gap * CGFloat(max(0, subviews.count - 1))
    let extraSpace = max(0, bounds.width - widths.reduce(0, +) - totalGap)
    let (leadingOffset, itemGap) = horizontalDistribution(
      extraSpace: extraSpace,
      count: subviews.count
    )
    let anchor = placementAnchor
    let originY = bounds.minY + anchor.y * bounds.height
    var cursorX = bounds.minX + leadingOffset

    for (subview, width) in zip(subviews, widths) {
      let childProposal = ProposedViewSize(width: width, height: bounds.height)
      subview.place(at: CGPoint(x: cursorX, y: originY), anchor: anchor, proposal: childProposal)
      cursorX += width + itemGap
    }
  }
}

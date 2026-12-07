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

/// Lays out direct Row children using the numeric CSS flex shorthand.
struct WeightedRowLayout: Layout {
  enum Weight: LayoutValueKey {
    static let defaultValue: Double? = nil
  }

  let align: String
  let justify: String
  let gap: CGFloat

  private func widths(for proposal: ProposedViewSize, subviews: Subviews) -> [CGFloat] {
    let ideal = subviews.map { $0.sizeThatFits(.init(width: nil, height: proposal.height)).width }
    guard let width = proposal.width, width.isFinite else { return ideal }

    let available = max(0, width - gap * CGFloat(max(0, subviews.count - 1)))
    let minimum = subviews.map { $0.sizeThatFits(.init(width: 0, height: proposal.height)).width }
    let weights = subviews.map { $0[Weight.self] }
    let basis = ideal.indices.map { weights[$0] == nil ? ideal[$0] : 0 }
    let grows = zip(basis, minimum).map(max).reduce(0, +) < available
    let factors = grows ? weights.map { CGFloat($0 ?? 0) } : basis
    var widths = basis
    var flexible = Set(basis.indices.filter { factors[$0] > 0 })
    for index in basis.indices where !flexible.contains(index) {
      widths[index] = max(minimum[index], basis[index])
    }
    let initialFree = available - widths.reduce(0, +)
    // Freeze children at their minimum width and redistribute the remaining space.
    while !flexible.isEmpty {
      let free = available - widths.reduce(0, +)
      // Scaling first also handles finite weights whose sum would overflow.
      let scale = flexible.map { factors[$0] }.max() ?? 1
      let normalizedSum = flexible.reduce(CGFloat.zero) { $0 + factors[$1] / scale }
      let sum = normalizedSum * scale
      let distributable = grows ? min(free, initialFree * min(1, sum)) : free
      var frozen: [Int] = []
      for index in flexible {
        let share = basis[index] + distributable * (factors[index] / scale / normalizedSum)
        if share < minimum[index] {
          widths[index] = minimum[index]
          frozen.append(index)
        }
      }
      if frozen.isEmpty {
        for index in flexible {
          widths[index] = basis[index] + distributable * (factors[index] / scale / normalizedSum)
        }
        break
      }
      flexible.subtract(frozen)
    }
    return widths
  }

  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout Void) -> CGSize {
    let widths = widths(for: proposal, subviews: subviews)
    let height =
      zip(subviews, widths).map {
        $0.sizeThatFits(.init(width: $1, height: proposal.height)).height
      }.max() ?? 0
    let idealWidth = widths.reduce(0, +) + gap * CGFloat(max(0, widths.count - 1))
    let width = proposal.width.flatMap { $0.isFinite ? $0 : nil } ?? idealWidth
    return CGSize(width: width, height: height)
  }

  func placeSubviews(
    in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout Void
  ) {
    guard !subviews.isEmpty else { return }
    let widths = widths(for: ProposedViewSize(bounds.size), subviews: subviews)
    let count = CGFloat(subviews.count)
    let extra = max(0, bounds.width - widths.reduce(0, +) - gap * (count - 1))
    var x = bounds.minX
    var spacing = gap
    switch justify {
    case "end": x += extra
    case "center": x += extra / 2
    case "spaceBetween" where count > 1: spacing += extra / (count - 1)
    case "spaceAround":
      x += extra / (2 * count)
      spacing += extra / count
    case "spaceEvenly":
      x += extra / (count + 1)
      spacing += extra / (count + 1)
    default: break
    }
    let anchor: UnitPoint =
      align == "end" ? .bottomLeading : align == "center" ? .leading : .topLeading
    for (child, width) in zip(subviews, widths) {
      child.place(
        at: CGPoint(x: x, y: bounds.minY + anchor.y * bounds.height), anchor: anchor,
        proposal: .init(width: width, height: align == "stretch" ? bounds.height : proposal.height))
      x += width + spacing
    }
  }
}

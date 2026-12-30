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
  public static let slider = ComponentImplementation(api: BasicCatalogComponents.slider) { node in
    A2UISlider(node: node)
  }
}

// MARK: - View

/// SwiftUI component view for the A2UI Basic Catalog `Slider` range input component.
public struct A2UISlider: View {
  public let node: Node

  public init(node: Node) {
    self.node = node
  }

  private var labelText: String {
    node.string(for: "label") ?? ""
  }

  private var minValue: Double {
    node.double(for: "min") ?? 0
  }

  private var maxValue: Double {
    node.double(for: "max") ?? 100
  }

  /// The snapping increment derived from the v1.0 `steps` property, or `nil` for a continuous
  /// slider. `steps` is the number of divisions across `min...max`, so the increment is
  /// `(max - min) / steps`. Missing, non-positive, or non-integer `steps` and `max <= min`
  /// all keep the slider continuous.
  public var stepValue: Double? {
    guard let steps = node.int(for: "steps"), steps > 0, maxValue > minValue else {
      return nil
    }
    let step = (maxValue - minValue) / Double(steps)
    return step > 0 ? step : nil
  }

  private var sliderBinding: Binding<Double> {
    node.binding(for: "value", default: minValue)
  }

  /// The value shown next to the label and used as the slider's accessibility value. Whole
  /// numbers that fit in `Int` print without a decimal point; anything else, including whole
  /// numbers beyond `Int`'s range, uses `Double`'s description.
  public var formattedValueText: String {
    let value = sliderBinding.wrappedValue
    if let whole = Int(exactly: value) {
      return String(whole)
    }
    return String(value)
  }

  public var body: some View {
    VStack(alignment: .leading, spacing: 6) {
      if !labelText.isEmpty {
        HStack {
          Text(labelText)
            .font(.subheadline.weight(.medium))
            .foregroundStyle(!node.isValid ? Color.red : Color.secondary)
            .accessibilityHidden(true)
          Spacer()
          Text(formattedValueText)
            .font(.subheadline.monospacedDigit())
            .foregroundStyle(.secondary)
            .accessibilityHidden(true)
        }
      }

      sliderControl
        .accessibilityValue(formattedValueText)
        .a2uiAccessibilityControl(for: node, defaultLabel: labelText)

      A2UICheckMessage(node: node, identifierPrefix: "A2UISlider")
    }
  }

  /// The bounds used by both continuous and stepped controls.
  public var sliderRange: ClosedRange<Double> {
    let lower = minValue
    let upper = maxValue
    if upper > lower { return lower...upper }

    // The largest finite Double has no finite successor.
    if lower == Double.greatestFiniteMagnitude { return lower.nextDown...lower }
    return lower...max(lower + 0.001, lower.nextUp)
  }

  @ViewBuilder
  private var sliderControl: some View {
    if let stepValue {
      Slider(value: sliderBinding, in: sliderRange, step: stepValue)
    } else {
      Slider(value: sliderBinding, in: sliderRange)
    }
  }
}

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

import Foundation
import JSONSchema

extension JSONValue {
  /// Parses a finite `Double` from a numeric value or a trimmed decimal string.
  ///
  /// Non-decimal formats (such as `"0x10"` or `"0x1p4"`), blank strings, and
  /// non-finite values return `nil`.
  var parsedFiniteNumber: Double? {
    if let val = doubleValue, val.isFinite {
      return val
    }
    if let valStr = stringValue {
      let trimmed = valStr.trimmingCharacters(in: .whitespacesAndNewlines)
      let decimalRegex = /^[+-]?(?:[0-9]+\.?[0-9]*|\.[0-9]+)(?:[eE][+-]?[0-9]+)?$/
      if (try? decimalRegex.wholeMatch(in: trimmed)) != nil,
        let parsed = Double(trimmed),
        parsed.isFinite
      {
        return parsed
      }
    }
    return nil
  }
}

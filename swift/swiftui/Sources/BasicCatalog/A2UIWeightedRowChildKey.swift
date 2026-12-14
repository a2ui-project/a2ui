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

/// Environment key passing the identity of a direct weighted child from ``A2UIRow`` so
/// ``A2UIColumn`` expands across its allocated slot width even when `align` is not `"stretch"`.
struct A2UIWeightedRowChildKey: EnvironmentKey {
  static let defaultValue: ObjectIdentifier? = nil
}

extension EnvironmentValues {
  /// Identity of the direct weighted ``A2UIRow`` child, or `nil` outside one.
  var a2uiWeightedRowChildID: ObjectIdentifier? {
    get { self[A2UIWeightedRowChildKey.self] }
    set { self[A2UIWeightedRowChildKey.self] = newValue }
  }
}

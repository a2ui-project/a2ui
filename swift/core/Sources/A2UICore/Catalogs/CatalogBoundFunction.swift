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

import OrderedJSON

/// Wraps an existing ``FunctionImplementation`` with a catalog-authored ``FunctionAPI``
/// so runtime evaluation preserves authored descriptions, caller metadata, and JSON definitions.
package struct CatalogBoundFunction: FunctionImplementation, Sendable {
  package let api: FunctionAPI
  private let implementation: any FunctionImplementation

  package init(api: FunctionAPI, implementation: any FunctionImplementation) {
    self.api = api
    self.implementation = implementation
  }

  package var hasLocalImplementation: Bool {
    implementation.hasLocalImplementation
  }

  @MainActor
  package func evaluate(
    arguments: [String: JSONValue],
    context: DataContext
  ) throws -> JSONValue {
    try implementation.evaluate(arguments: arguments, context: context)
  }
}

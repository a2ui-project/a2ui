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
import SwiftUI

/// The root SwiftUI view for a single A2UI surface.
///
/// `Surface` observes a ``SurfaceViewModel`` and renders the resolved
/// component tree using registered component view builders from the provided
/// SwiftUI component catalogs. The active theme and catalogs are propagated through
/// the SwiftUI environment.
public struct Surface: View {
  @ObservedObject public var viewModel: SurfaceViewModel
  @Environment(\.a2uiProvidedCatalogs) private var providedCatalogs

  private let localCatalogRegistry: CatalogRegistry

  /// Component catalogs passed directly to this surface's initializer.
  ///
  /// When rendered, catalogs provided by ancestor views via ``SwiftUI/View/a2uiCatalog(_:)`` or
  /// ``SwiftUI/View/a2uiCatalogs(_:)`` are merged beneath these, with initializer catalogs winning
  /// on catalog ID collisions.
  public var catalogs: [String: Catalog<ComponentImplementation>] {
    localCatalogRegistry.catalogs
  }

  public let defaultCatalogID: String?
  public let surfaceID: String

  public init(
    viewModel: SurfaceViewModel,
    catalogs: [Catalog<ComponentImplementation>],
    defaultCatalogID: String? = nil
  ) {
    self.viewModel = viewModel
    self.localCatalogRegistry = CatalogRegistry(catalogs: catalogs)
    self.defaultCatalogID = defaultCatalogID ?? viewModel.defaultCatalogID ?? catalogs.first?.id
    self.surfaceID = viewModel.surfaceID
  }

  public init(
    viewModel: SurfaceViewModel,
    catalogs: [String: Catalog<ComponentImplementation>],
    defaultCatalogID: String? = nil
  ) {
    self.viewModel = viewModel
    self.localCatalogRegistry = CatalogRegistry(catalogs: catalogs)
    self.defaultCatalogID =
      defaultCatalogID ?? viewModel.defaultCatalogID ?? catalogs.keys.sorted().first
    self.surfaceID = viewModel.surfaceID
  }

  public init(
    viewModel: SurfaceViewModel,
    catalog: Catalog<ComponentImplementation>
  ) {
    self.init(viewModel: viewModel, catalogs: [catalog], defaultCatalogID: catalog.id)
  }

  public var body: some View {
    if let rootNode = viewModel.rootNode {
      let activeCatalogs = providedCatalogs.merging(localCatalogRegistry)
      ComponentNodeView(node: rootNode)
        .environment(\.a2uiTheme, viewModel.theme)
        .environment(\.a2uiSurfaceMetadata, viewModel.metadata)
        .environment(\.a2uiActiveCatalogRegistry, activeCatalogs)
        .environment(\.a2uiDefaultCatalogID, defaultCatalogID)
        .environment(\.a2uiURLSanitizer, A2UIURLSanitizer(surface: viewModel))
    } else {
      // Nothing to show until the root component arrives.
      EmptyView()
    }
  }
}

extension Surface {
  /// Resolves the view builder for a node from available component catalogs and invokes it to render.
  ///
  /// - Parameters:
  ///   - node: The resolved engine node to render.
  ///   - catalogs: The dictionary of available component catalogs.
  ///   - defaultCatalogID: The fallback default catalog ID.
  /// - Returns: The rendered `AnyView`, or `nil` if no corresponding view builder was found or
  ///   the node is a placeholder (its state is not `resolved`).
  public static func render(
    node: Node,
    using catalogs: [String: Catalog<ComponentImplementation>],
    defaultCatalogID: String? = nil
  ) -> AnyView? {
    implementation(for: node, using: catalogs, defaultCatalogID: defaultCatalogID)?.builder(node)
  }

  /// Finds the component implementation that `render(node:using:defaultCatalogID:)` uses for a
  /// node.
  ///
  /// Looks in the node's own catalog, then in `defaultCatalogID`, then in any catalog (in sorted
  /// catalog-ID order) that has the node's type.
  ///
  /// - Parameters:
  ///   - node: The resolved engine node.
  ///   - catalogs: The dictionary of available component catalogs.
  ///   - defaultCatalogID: The fallback default catalog ID.
  /// - Returns: The implementation, or `nil` if no catalog has the node's type or the node is a
  ///   placeholder (its state is not `resolved`).
  public static func implementation(
    for node: Node,
    using catalogs: [String: Catalog<ComponentImplementation>],
    defaultCatalogID: String? = nil
  ) -> ComponentImplementation? {
    if node.state != .resolved || node.type == "Placeholder" {
      return nil
    }
    if let catalogID = node.catalogID,
      let component = catalogs[catalogID]?.components[node.type]
    {
      return component
    }
    if let defaultCatalogID,
      let component = catalogs[defaultCatalogID]?.components[node.type]
    {
      return component
    }
    for key in catalogs.keys.sorted() {
      if let component = catalogs[key]?.components[node.type] {
        return component
      }
    }
    return nil
  }
}

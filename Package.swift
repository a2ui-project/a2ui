// swift-tools-version: 6.1
// The swift-tools-version declares the minimum version of Swift required to build this package.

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

import PackageDescription

let package = Package(
  name: "A2UISwiftCore",
  platforms: [
    .iOS(.v17),
    .macOS(.v14),
  ],
  products: [
    .library(
      name: "A2UISwiftCore",
      targets: ["A2UIJSON", "A2UICore"]
    ),
    .library(
      name: "A2UISwiftUI",
      targets: ["A2UISwiftUI"]
    ),
    .library(
      name: "BasicCatalog",
      targets: ["BasicCatalog"]
    ),
    .library(
      name: "BasicCatalogSwiftUI",
      targets: ["BasicCatalogSwiftUI"]
    ),
  ],
  dependencies: [
    .package(
      url: "https://github.com/ajevans99/swift-json-schema",
      .upToNextMinor(from: "0.13.1")
    ),
    .package(
      url: "https://github.com/jpsim/Yams",
      from: "6.2.2"
    ),
  ],
  targets: [
    // ── Build Tools & Plugins ──
    .target(
      name: "A2UISchemaGeneratorCore",
      path: "swift/core/Tools/A2UISchemaGeneratorCore"
    ),
    .executableTarget(
      name: "A2UISchemaGenerator",
      dependencies: ["A2UISchemaGeneratorCore"],
      path: "swift/core/Tools/A2UISchemaGenerator"
    ),
    .plugin(
      name: "A2UISchemaGeneratorPlugin",
      capability: .buildTool(),
      dependencies: ["A2UISchemaGenerator"],
      path: "swift/core/Plugins/A2UISchemaGeneratorPlugin"
    ),

    // ── Core ──
    .target(
      name: "A2UIJSON",
      dependencies: [
        .product(name: "JSONSchema", package: "swift-json-schema"),
        .product(name: "OrderedJSON", package: "swift-json-schema"),
      ],
      path: "swift/core/Sources/A2UIJSON",
      plugins: ["A2UISchemaGeneratorPlugin"]
    ),
    .target(
      name: "A2UICore",
      dependencies: [
        "A2UIJSON",
        .product(name: "JSONSchema", package: "swift-json-schema"),
        .product(name: "OrderedJSON", package: "swift-json-schema"),
      ],
      path: "swift/core/Sources/A2UICore"
    ),
    .target(
      name: "BasicCatalog",
      dependencies: [
        "A2UICore",
        .product(name: "JSONSchema", package: "swift-json-schema"),
        .product(name: "OrderedJSON", package: "swift-json-schema"),
      ],
      path: "swift/core/Sources/BasicCatalog",
      resources: [.process("Resources")],
      plugins: ["A2UISchemaGeneratorPlugin"]
    ),

    // ── SwiftUI ──
    .target(
      name: "A2UISwiftUI",
      dependencies: ["A2UICore"],
      path: "swift/swiftui/Sources/A2UISwiftUI"
    ),
    .target(
      name: "BasicCatalogSwiftUI",
      dependencies: [
        "A2UICore",
        "A2UISwiftUI",
        "BasicCatalog",
        .product(name: "OrderedJSON", package: "swift-json-schema"),
      ],
      path: "swift/swiftui/Sources/BasicCatalog",
      linkerSettings: [
        .linkedFramework("AVKit")
      ]
    ),

    // ── Tests ──
    .testTarget(
      name: "A2UISchemaGeneratorTests",
      dependencies: ["A2UISchemaGeneratorCore"],
      path: "swift/core/Tests/A2UISchemaGeneratorTests"
    ),
    .testTarget(
      name: "A2UIJSONTests",
      dependencies: ["A2UIJSON"],
      path: "swift/core/Tests/A2UIJSONTests"
    ),
    .testTarget(
      name: "A2UICoreTests",
      dependencies: ["A2UICore", "A2UIJSON"],
      path: "swift/core/Tests/A2UICoreTests"
    ),
    .testTarget(
      name: "A2UISwiftUITests",
      dependencies: [
        "A2UISwiftUI",
        "A2UICore",
        "BasicCatalog",
        "BasicCatalogSwiftUI",
        .product(name: "Yams", package: "Yams"),
      ],
      path: "swift/swiftui/Tests/A2UISwiftUITests"
    ),
    .testTarget(
      name: "BasicCatalogTests",
      dependencies: ["BasicCatalog"],
      path: "swift/core/Tests/BasicCatalogTests"
    ),
    .testTarget(
      name: "A2UIConformanceTests",
      dependencies: [
        "A2UICore",
        "A2UIJSON",
        "BasicCatalog",
        .product(name: "Yams", package: "Yams"),
      ],
      path: "swift/core/Tests/A2UIConformanceTests"
    ),
  ]
)

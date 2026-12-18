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
import A2UIJSON
import Foundation
import JSONSchema
import Observation
import OrderedJSON
import Testing

@MainActor
struct NodeResolverTests {

  private func makeCatalog() throws -> AnyCatalog {
    let containerSchema = try Schema(
      instance: """
        {
          "allOf": [
            { "$ref": "https://a2ui.org/schemas/v0_9_1/common.json#/$defs/ComponentCommon" },
            {
              "type": "object",
              "properties": {
                "id": { "type": "string" },
                "component": { "type": "string" },
                "child": {
                  "$ref": "https://a2ui.org/schemas/v0_9_1/common.json#/$defs/ComponentId"
                },
                "children": {
                  "$ref": "https://a2ui.org/schemas/v0_9_1/common.json#/$defs/ChildList"
                }
              }
            }
          ]
        }
        """,
      remoteSchemas: A2UICommonSchema.allSchemas
    )

    let textSchema = try Schema(
      instance: """
        {
          "allOf": [
            { "$ref": "https://a2ui.org/schemas/v0_9_1/common.json#/$defs/ComponentCommon" },
            {
              "type": "object",
              "properties": {
                "id": { "type": "string" },
                "component": { "type": "string" },
                "text": {
                  "$ref": "https://a2ui.org/schemas/v0_9_1/common.json#/$defs/DynamicString"
                }
              }
            }
          ]
        }
        """,
      remoteSchemas: A2UICommonSchema.allSchemas
    )

    return Catalog(
      id: "test",
      components: [
        AnyComponentAPI(name: "Container", schema: containerSchema),
        AnyComponentAPI(name: "Text", schema: textSchema),
      ]
    )
  }

  @Test func resolveTreeReturnsNilWhenRootMissing() throws {
    let catalog = try makeCatalog()
    let resolver = NodeResolver(
      surfaceID: "s1",
      catalogs: [catalog.id: catalog],
      defaultCatalogID: catalog.id,
      componentsModel: SurfaceComponentsModel(),
      dataModel: DataModel()
    )

    let rootNode = resolver.resolveTree()
    #expect(rootNode == nil)
  }

  @Test func resolveTreeBuildsHierarchy() throws {
    let catalog = try makeCatalog()
    let components: [String: ComponentModel] = [
      "root": ComponentModel(
        id: "root",
        type: "Container",
        properties: ["children": .array([.string("child1")])]
      ),
      "child1": ComponentModel(
        id: "child1",
        type: "Text",
        properties: ["text": .string("Hello World")]
      ),
    ]

    let resolver = NodeResolver(
      surfaceID: "s1",
      catalogs: [catalog.id: catalog],
      defaultCatalogID: catalog.id,
      componentsModel: SurfaceComponentsModel(components: components),
      dataModel: DataModel()
    )

    let rootNode = try #require(resolver.resolveTree())
    #expect(rootNode.id == "root")
    #expect(rootNode.type == "Container")

    let children = rootNode.children(for: "children")
    #expect(children.count == 1)
    #expect(children[0].id == "child1")
    #expect(children[0].type == "Text")
    #expect(children[0].string(for: "text") == "Hello World")
  }

  @Test func stringBoundToNumberIsWrittenLikeJavaScript() throws {
    let catalog = try makeCatalog()
    let components: [String: ComponentModel] = [
      "root": ComponentModel(
        id: "root",
        type: "Container",
        properties: ["children": .array([.string("small"), .string("large")])]
      ),
      "small": ComponentModel(
        id: "small", type: "Text", properties: ["text": .object(["path": .string("/small")])]),
      "large": ComponentModel(
        id: "large", type: "Text", properties: ["text": .object(["path": .string("/large")])]),
    ]
    let dataModel = DataModel()
    dataModel.set("/small", value: .number(0.00001))
    dataModel.set("/large", value: .number(1e20))

    let resolver = NodeResolver(
      surfaceID: "s1",
      catalogs: [catalog.id: catalog],
      defaultCatalogID: catalog.id,
      componentsModel: SurfaceComponentsModel(components: components),
      dataModel: dataModel
    )

    let children = try #require(resolver.resolveTree()).children(for: "children")
    #expect(children.map { $0.string(for: "text") } == ["0.00001", "100000000000000000000"])
  }

  @Test func childListMaterializesPendingPlaceholderForUnarrivedComponents() throws {
    let catalog = try makeCatalog()
    // child1 not in components dictionary yet
    let components: [String: ComponentModel] = [
      "root": ComponentModel(
        id: "root",
        type: "Container",
        properties: ["children": .array([.string("child1"), .string("child2")])]
      ),
      "child2": ComponentModel(
        id: "child2",
        type: "Text",
        properties: ["text": .string("Second")]
      ),
    ]

    let resolver = NodeResolver(
      surfaceID: "s1",
      catalogs: [catalog.id: catalog],
      defaultCatalogID: catalog.id,
      componentsModel: SurfaceComponentsModel(components: components),
      dataModel: DataModel()
    )

    let rootNode = try #require(resolver.resolveTree())
    let children = rootNode.children(for: "children")
    #expect(children.count == 2)
    #expect(children[0].id == "child1")
    #expect(children[0].type == "Placeholder")
    #expect(children[0].state == .pending)
    #expect(children[1].id == "child2")
    #expect(children[1].type == "Text")
    #expect(children[1].state == .resolved)
  }

  @Test func cyclicReferencesReturnCyclicPlaceholderAndReportErrorOnce() throws {
    let catalog = try makeCatalog()
    let handler = ExpressionErrorCaptureHandler()
    let components: [String: ComponentModel] = [
      "root": ComponentModel(
        id: "root",
        type: "Container",
        properties: ["children": .array([.string("a")])]
      ),
      "a": ComponentModel(
        id: "a",
        type: "Container",
        properties: ["children": .array([.string("b")])]
      ),
      "b": ComponentModel(
        id: "b",
        type: "Container",
        properties: ["children": .array([.string("a")])]
      ),
    ]

    let dataModel = DataModel()
    let resolver = NodeResolver(
      surfaceID: "s1",
      catalogs: [catalog.id: catalog],
      defaultCatalogID: catalog.id,
      componentsModel: SurfaceComponentsModel(components: components),
      dataModel: dataModel,
      actionHandler: handler
    )

    let rootNode = try #require(resolver.resolveTree())
    let aNode = try #require(rootNode.children(for: "children").first)
    let bNode = try #require(aNode.children(for: "children").first)
    let cyclicChild = try #require(bNode.children(for: "children").first)
    #expect(cyclicChild.id == "a")
    #expect(cyclicChild.type == "Placeholder")
    #expect(cyclicChild.state == .cyclic)
    #expect(handler.capturedErrors.count == 1)
    if case .generic(let genericError) = handler.capturedErrors.first {
      #expect(genericError.code == "CYCLIC_REFERENCE")
      #expect(genericError.surfaceID == "s1")
    } else {
      Issue.record("Expected CYCLIC_REFERENCE generic error")
    }

    // Subsequent incremental passes do not re-emit CYCLIC_REFERENCE for the same cyclic node key.
    dataModel.set("/unrelated", value: .string("updated"))
    _ = try #require(resolver.resolveTree())
    #expect(handler.capturedErrors.count == 1)
  }

  @Test func repeatedCyclicReferencesGetDistinctPlaceholders() throws {
    let catalog = try makeCatalog()
    let components: [String: ComponentModel] = [
      "root": ComponentModel(
        id: "root",
        type: "Container",
        properties: ["children": .array([.string("card")])]
      ),
      "card": ComponentModel(
        id: "card",
        type: "Container",
        properties: [
          "child": .string("root"),
          "children": .array([.string("root"), .string("root")]),
        ]
      ),
    ]
    let resolver = NodeResolver(
      surfaceID: "s1",
      catalogs: [catalog.id: catalog],
      defaultCatalogID: catalog.id,
      componentsModel: SurfaceComponentsModel(components: components),
      dataModel: DataModel()
    )

    let rootNode = try #require(resolver.resolveTree())
    let card = try #require(rootNode.children(for: "children").first)
    let single = try #require(card.child(for: "child"))
    let listed = card.children(for: "children")
    #expect(listed.count == 2)
    let placeholders = [single] + listed
    #expect(placeholders.allSatisfy { $0.state == .cyclic })
    #expect(Set(placeholders.map(\.identity)).count == 3)
    #expect(placeholders.map(\.id) == ["root", "root#2", "root#3"])
  }

  @Test func cycleRemovedAndRestoredGetsFreshPlaceholder() throws {
    let catalog = try makeCatalog()
    let componentsModel = SurfaceComponentsModel(components: [
      "root": ComponentModel(
        id: "root",
        type: "Container",
        properties: ["children": .array([.string("a")])]
      ),
      "a": ComponentModel(
        id: "a",
        type: "Container",
        properties: ["children": .array([.string("root")])]
      ),
    ])
    let resolver = NodeResolver(
      surfaceID: "s1",
      catalogs: [catalog.id: catalog],
      defaultCatalogID: catalog.id,
      componentsModel: componentsModel,
      dataModel: DataModel()
    )

    func cyclicChild() throws -> Node? {
      let rootNode = try #require(resolver.resolveTree())
      let aNode = try #require(rootNode.children(for: "children").first)
      return aNode.children(for: "children").first
    }

    let first = try #require(try cyclicChild())
    #expect(first.state == .cyclic)

    componentsModel.addComponent(
      ComponentModel(id: "a", type: "Container", properties: ["children": .array([])])
    )
    #expect(try cyclicChild() == nil)

    componentsModel.addComponent(
      ComponentModel(
        id: "a",
        type: "Container",
        properties: ["children": .array([.string("root")])]
      )
    )
    let restored = try #require(try cyclicChild())
    #expect(restored.state == .cyclic)
    #expect(restored.identity != first.identity)
  }

  @Test func placeholdersInDifferentScopesAreNotEqual() {
    let first = Node.pending(id: "item", scopeKey: "/items/0", dataContextPath: "/items/0")
    let second = Node.pending(id: "item", scopeKey: "/items/1", dataContextPath: "/items/1")
    let same = Node.pending(id: "item", scopeKey: "/items/0", dataContextPath: "/items/0")
    #expect(first != second)
    #expect(first == same)
    #expect(Node.cyclic(id: "item") != Node.pending(id: "item"))
  }

  @Test func unknownTypeInUnregisteredCatalogIsReported() throws {
    let catalog = try makeCatalog()
    let handler = ExpressionErrorCaptureHandler()
    let components: [String: ComponentModel] = [
      "root": ComponentModel(
        id: "root",
        type: "Container",
        properties: ["child": .string("orphan")]
      ),
      "orphan": ComponentModel(
        id: "orphan",
        type: "Text",
        catalogID: "unregistered",
        properties: ["text": .string("x")]
      ),
    ]
    let resolver = NodeResolver(
      surfaceID: "s1",
      catalogs: [catalog.id: catalog],
      defaultCatalogID: catalog.id,
      componentsModel: SurfaceComponentsModel(components: components),
      dataModel: DataModel(),
      actionHandler: handler
    )

    let rootNode = try #require(resolver.resolveTree())
    let orphan = try #require(rootNode.child(for: "child"))
    #expect(orphan.state == .unknownType)
    #expect(orphan.properties.isEmpty)
    let errors = genericErrors(handler)
    #expect(errors.map(\.code) == ["UNKNOWN_COMPONENT_TYPE"])
    #expect(
      errors.first?.message
        == "Component 'orphan' has type 'Text', which is not in catalog 'unregistered'."
    )
  }

  @Test func cyclicReferenceIsReportedOnce() throws {
    let catalog = try makeCatalog()
    let components = SurfaceComponentsModel(components: [
      "root": ComponentModel(
        id: "root",
        type: "Container",
        properties: ["children": .array([.string("a")])]
      ),
      "a": ComponentModel(
        id: "a",
        type: "Container",
        properties: ["children": .array([.string("b")])]
      ),
      "b": ComponentModel(
        id: "b",
        type: "Container",
        properties: [
          "children": .array([.string("a")]),
          "accessibility": .object(["label": .object(["path": .string("/label")])]),
        ]
      ),
    ])
    let dataModel = DataModel(initial: .object(["label": .string("One")]))
    let handler = ExpressionErrorCaptureHandler()
    let resolver = NodeResolver(
      surfaceID: "s1",
      catalogs: [catalog.id: catalog],
      defaultCatalogID: catalog.id,
      componentsModel: components,
      dataModel: dataModel,
      actionHandler: handler
    )

    _ = resolver.resolveTree()
    let errors = genericErrors(handler)
    #expect(errors.map(\.code) == ["CYCLIC_REFERENCE"])
    #expect(
      errors.first?.message
        == "Component 'a' at '/' is referenced by one of its own descendants; "
        + "omitting the reference."
    )
    #expect(errors.first?.surfaceID == "s1")

    // `b` resolves again for its new label and still hits the cycle, which stays reported once.
    dataModel.set("/label", value: .string("Two"))
    let bNode = try #require(
      resolver.resolveTree()?.children(for: "children").first?.children(for: "children").first
    )
    #expect(bNode.id == "b")
    #expect(bNode.explicitAccessibilityAttributes?.label == "Two")
    #expect(handler.capturedErrors.count == 1)

    // Re-rendering the root reuses `b`, so the cycle is not reported again.
    components.addComponent(
      ComponentModel(id: "t1", type: "Text", properties: ["text": .string("Hi")])
    )
    components.addComponent(
      ComponentModel(
        id: "root",
        type: "Container",
        properties: ["children": .array([.string("a"), .string("t1")])]
      )
    )
    _ = resolver.resolveTree()
    #expect(handler.capturedErrors.count == 1)

    // Breaking the cycle on `b` and reintroducing it reports `CYCLIC_REFERENCE` again.
    components.addComponent(
      ComponentModel(id: "b", type: "Container", properties: ["children": .array([])])
    )
    _ = resolver.resolveTree()
    #expect(handler.capturedErrors.count == 1)
    components.addComponent(
      ComponentModel(
        id: "b",
        type: "Container",
        properties: ["children": .array([.string("a")])]
      )
    )
    _ = resolver.resolveTree()
    #expect(genericErrors(handler).map(\.code) == ["CYCLIC_REFERENCE", "CYCLIC_REFERENCE"])
  }

  @Test func cyclicReferenceFromSeveralDescendantsIsReportedOnce() throws {
    let catalog = try makeCatalog()
    let components = SurfaceComponentsModel(components: [
      "root": ComponentModel(
        id: "root",
        type: "Container",
        properties: ["children": .array([.string("a")])]
      ),
      "a": ComponentModel(
        id: "a",
        type: "Container",
        properties: ["children": .array([.string("b1"), .string("b2")])]
      ),
      "b1": ComponentModel(
        id: "b1",
        type: "Container",
        properties: ["children": .array([.string("a")])]
      ),
      "b2": ComponentModel(
        id: "b2",
        type: "Container",
        properties: ["children": .array([.string("a")])]
      ),
    ])
    let handler = ExpressionErrorCaptureHandler()
    let resolver = NodeResolver(
      surfaceID: "s1",
      catalogs: [catalog.id: catalog],
      defaultCatalogID: catalog.id,
      componentsModel: components,
      dataModel: DataModel(),
      actionHandler: handler
    )

    // `b1` and `b2` both reference `a`, which is one cycle on `a` at `/`.
    _ = resolver.resolveTree()
    #expect(genericErrors(handler).map(\.code) == ["CYCLIC_REFERENCE"])

    // `b2` still references `a`, so breaking and restoring the edge on `b1` reports nothing new.
    components.addComponent(
      ComponentModel(id: "b1", type: "Container", properties: ["children": .array([])])
    )
    _ = resolver.resolveTree()
    components.addComponent(
      ComponentModel(
        id: "b1",
        type: "Container",
        properties: ["children": .array([.string("a")])]
      )
    )
    _ = resolver.resolveTree()
    #expect(handler.capturedErrors.count == 1)
  }

  @Test func cyclicReferenceRevisitedAsSiblingIsNotReportedAgain() throws {
    let catalog = try makeCatalog()
    let components = SurfaceComponentsModel(components: [
      "root": ComponentModel(
        id: "root",
        type: "Container",
        properties: ["children": .array([.string("b"), .string("a")])]
      ),
      "a": ComponentModel(
        id: "a",
        type: "Container",
        properties: ["children": .array([.string("b")])]
      ),
      "b": ComponentModel(
        id: "b",
        type: "Container",
        properties: ["children": .array([.string("a")])]
      ),
    ])
    let handler = ExpressionErrorCaptureHandler()
    let resolver = NodeResolver(
      surfaceID: "s1",
      catalogs: [catalog.id: catalog],
      defaultCatalogID: catalog.id,
      componentsModel: components,
      dataModel: DataModel(),
      actionHandler: handler
    )

    // `root -> b -> a` repeats `b`, and the second visit `root -> a -> b` repeats `a`.
    _ = resolver.resolveTree()
    let errors = genericErrors(handler)
    #expect(errors.map(\.code) == ["CYCLIC_REFERENCE", "CYCLIC_REFERENCE"])
    #expect(
      Set(errors.map(\.message)) == [
        "Component 'a' at '/' is referenced by one of its own descendants; "
          + "omitting the reference.",
        "Component 'b' at '/' is referenced by one of its own descendants; "
          + "omitting the reference.",
      ]
    )

    // Re-rendering the root keeps both cycles reported once.
    for text in ["One", "Two"] {
      components.addComponent(
        ComponentModel(id: "t1", type: "Text", properties: ["text": .string(text)])
      )
      components.addComponent(
        ComponentModel(
          id: "root",
          type: "Container",
          properties: ["children": .array([.string("b"), .string("a"), .string("t1")])]
        )
      )
      _ = resolver.resolveTree()
    }
    #expect(handler.capturedErrors.count == 2)
  }

  @Test func unknownComponentTypeIsReportedOncePerComponent() throws {
    let catalog = try makeCatalog()
    let components = SurfaceComponentsModel(components: [
      "root": ComponentModel(
        id: "root",
        type: "Container",
        properties: ["children": .array([.string("u1"), .string("u2")])]
      ),
      "u1": ComponentModel(id: "u1", type: "Widget", properties: [:]),
      "u2": ComponentModel(
        id: "u2",
        type: "Widget",
        properties: [
          "accessibility": .object(["label": .object(["path": .string("/label")])])
        ]
      ),
    ])
    let dataModel = DataModel(initial: .object(["label": .string("One")]))
    let handler = ExpressionErrorCaptureHandler()
    let resolver = NodeResolver(
      surfaceID: "s1",
      catalogs: [catalog.id: catalog],
      defaultCatalogID: catalog.id,
      componentsModel: components,
      dataModel: dataModel,
      actionHandler: handler
    )

    _ = resolver.resolveTree()
    let errors = genericErrors(handler)
    #expect(errors.map(\.code) == ["UNKNOWN_COMPONENT_TYPE", "UNKNOWN_COMPONENT_TYPE"])
    #expect(
      Set(errors.map(\.message)) == [
        "Component 'u1' has type 'Widget', which is not in catalog 'test'.",
        "Component 'u2' has type 'Widget', which is not in catalog 'test'.",
      ]
    )

    // `u2` stays inert, so it reads no data and a data change neither labels nor reports it.
    dataModel.set("/label", value: .string("Two"))
    let u2Node = try #require(resolver.resolveTree()?.children(for: "children").last)
    #expect(u2Node.state == .unknownType)
    #expect(u2Node.explicitAccessibilityAttributes?.label == nil)
    #expect(handler.capturedErrors.count == 2)

    // Re-rendering the root reuses `u1` and `u2`, so neither is reported again.
    components.addComponent(
      ComponentModel(id: "t1", type: "Text", properties: ["text": .string("Hi")])
    )
    components.addComponent(
      ComponentModel(
        id: "root",
        type: "Container",
        properties: ["children": .array([.string("u1"), .string("u2"), .string("t1")])]
      )
    )
    _ = resolver.resolveTree()
    #expect(handler.capturedErrors.count == 2)

    // Fixing `u1` and breaking it again reports it again.
    components.addComponent(
      ComponentModel(id: "u1", type: "Text", properties: ["text": .string("Fixed")])
    )
    _ = resolver.resolveTree()
    #expect(handler.capturedErrors.count == 2)
    components.addComponent(ComponentModel(id: "u1", type: "Widget", properties: [:]))
    _ = resolver.resolveTree()
    #expect(handler.capturedErrors.count == 3)
  }

  @Test func unknownComponentTypeIsReportedOncePerDataPath() throws {
    let catalog = try makeCatalog()
    let components = SurfaceComponentsModel(components: [
      "root": ComponentModel(
        id: "root",
        type: "Container",
        properties: [
          "children": .object([
            "componentId": .string("item"),
            "path": .string("/items"),
          ])
        ]
      ),
      "item": ComponentModel(id: "item", type: "Widget", properties: [:]),
    ])
    let dataModel = DataModel(
      initial: .object(["items": .array([.string("a"), .string("b")])])
    )
    let handler = ExpressionErrorCaptureHandler()
    let resolver = NodeResolver(
      surfaceID: "s1",
      catalogs: [catalog.id: catalog],
      defaultCatalogID: catalog.id,
      componentsModel: components,
      dataModel: dataModel,
      actionHandler: handler
    )

    _ = resolver.resolveTree()
    #expect(handler.capturedErrors.count == 2)

    // Only the new item is reported when the list grows.
    dataModel.set("/items", value: .array([.string("a"), .string("b"), .string("c")]))
    _ = resolver.resolveTree()
    #expect(
      genericErrors(handler).map(\.code) == Array(repeating: "UNKNOWN_COMPONENT_TYPE", count: 3))
  }

  @Test func unknownComponentTypeResolvesWithUnknownTypeStateAndReportsErrorOnce() throws {
    let catalog = try makeCatalog()
    let handler = ExpressionErrorCaptureHandler()
    let components: [String: ComponentModel] = [
      "root": ComponentModel(
        id: "root",
        type: "Container",
        properties: ["child": .string("unknownChild")]
      ),
      "unknownChild": ComponentModel(
        id: "unknownChild",
        type: "NonExistentWidget",
        properties: ["someProp": .string("unclassifiedValue")]
      ),
    ]

    let dataModel = DataModel()
    let resolver = NodeResolver(
      surfaceID: "s1",
      catalogs: [catalog.id: catalog],
      defaultCatalogID: catalog.id,
      componentsModel: SurfaceComponentsModel(components: components),
      dataModel: dataModel,
      actionHandler: handler
    )

    let rootNode = try #require(resolver.resolveTree())
    let childNode = try #require(rootNode.child(for: "child"))
    #expect(childNode.id == "unknownChild")
    #expect(childNode.type == "NonExistentWidget")
    #expect(childNode.state == .unknownType)
    // An unknown-type node stays inert, so its properties are not resolved.
    #expect(childNode.properties.isEmpty)
    #expect(handler.capturedErrors.count == 1)
    if case .generic(let genericError) = handler.capturedErrors.first {
      #expect(genericError.code == "UNKNOWN_COMPONENT_TYPE")
      #expect(genericError.surfaceID == "s1")
    } else {
      Issue.record("Expected UNKNOWN_COMPONENT_TYPE generic error")
    }

    // Subsequent incremental passes do not re-emit UNKNOWN_COMPONENT_TYPE for the same node key.
    dataModel.set("/unrelated", value: .string("updated"))
    _ = try #require(resolver.resolveTree())
    #expect(handler.capturedErrors.count == 1)
  }

  @Test func standardArrayPreservesNullElements() throws {
    let arrayComponentSchema = try Schema(
      instance: """
        {
          "allOf": [
            { "$ref": "https://a2ui.org/schemas/v0_9_1/common.json#/$defs/ComponentCommon" },
            {
              "type": "object",
              "properties": {
                "id": { "type": "string" },
                "component": { "type": "string" },
                "tags": {
                  "type": "array",
                  "items": { "type": ["string", "null"] }
                }
              }
            }
          ]
        }
        """,
      remoteSchemas: A2UICommonSchema.allSchemas
    )

    let catalog = Catalog(
      id: "test",
      components: [
        AnyComponentAPI(name: "TagList", schema: arrayComponentSchema)
      ]
    )

    let components: [String: ComponentModel] = [
      "root": ComponentModel(
        id: "root",
        type: "TagList",
        properties: [
          "tags": .array([.string("first"), .null, .string("third")])
        ]
      )
    ]

    let resolver = NodeResolver(
      surfaceID: "s1",
      catalogs: [catalog.id: catalog],
      defaultCatalogID: catalog.id,
      componentsModel: SurfaceComponentsModel(components: components),
      dataModel: DataModel()
    )

    let rootNode = try #require(resolver.resolveTree())
    let tagsArray = try #require(rootNode.properties["tags"] as? ResolvedArray)
    #expect(tagsArray.elements.count == 3)
    #expect(tagsArray.elements[0] as? String == "first")
    #expect((tagsArray.elements[1] as? JSONValue) == .null)
    #expect(tagsArray.elements[2] as? String == "third")
  }

  @Test func dynamicTemplateResolvesWithData() throws {
    let catalog = try makeCatalog()
    let components: [String: ComponentModel] = [
      "root": ComponentModel(
        id: "root",
        type: "Container",
        properties: [
          "children": .object([
            "componentId": .string("itemTemplate"),
            "path": .string("/items"),
          ])
        ]
      ),
      "itemTemplate": ComponentModel(
        id: "itemTemplate",
        type: "Text",
        properties: ["text": .object(["path": .string("name")])]
      ),
    ]

    let data: JSONValue = .object([
      "items": .array([
        .object(["name": .string("First Item")]),
        .object(["name": .string("Second Item")]),
      ])
    ])

    let resolver = NodeResolver(
      surfaceID: "s1",
      catalogs: [catalog.id: catalog],
      defaultCatalogID: catalog.id,
      componentsModel: SurfaceComponentsModel(components: components),
      dataModel: DataModel(initial: data)
    )

    let rootNode = try #require(resolver.resolveTree())
    let children = rootNode.children(for: "children")

    #expect(children.count == 2)
    #expect(children[0].id == "itemTemplate_0")
    #expect(children[0].string(for: "text") == "First Item")
    #expect(children[1].id == "itemTemplate_1")
    #expect(children[1].string(for: "text") == "Second Item")
  }

  @Test func convenienceInitFromSurfaceViewModel() throws {
    let catalog = try makeCatalog()
    let surface = SurfaceViewModel(
      surfaceID: "testSurface",
      catalogs: [catalog.id: catalog],
      defaultCatalogID: catalog.id
    )
    surface.componentsModel.addComponent(
      ComponentModel(
        id: "root",
        type: "Text",
        properties: ["text": .string("From Surface")]
      )
    )

    let resolver = NodeResolver(surface: surface)
    let rootNode = try #require(resolver.resolveTree())
    #expect(rootNode.id == "root")
    #expect(rootNode.type == "Text")
    #expect(rootNode.string(for: "text") == "From Surface")
  }

  @Test func nestedDynamicTemplateGeneratesDistinctNodeIDs() throws {
    let catalog = try makeCatalog()
    let components: [String: ComponentModel] = [
      "root": ComponentModel(
        id: "root",
        type: "Container",
        properties: [
          "children": .object([
            "componentId": .string("outerGroup"),
            "path": .string("/groups"),
          ])
        ]
      ),
      "outerGroup": ComponentModel(
        id: "outerGroup",
        type: "Container",
        properties: [
          "children": .object([
            "componentId": .string("innerItem"),
            "path": .string("items"),
          ])
        ]
      ),
      "innerItem": ComponentModel(
        id: "innerItem",
        type: "Text",
        properties: ["text": .object(["path": .string("label")])]
      ),
    ]

    let data: JSONValue = .object([
      "groups": .array([
        .object([
          "items": .array([
            .object(["label": .string("G0-I0")]),
            .object(["label": .string("G0-I1")]),
          ])
        ]),
        .object([
          "items": .array([
            .object(["label": .string("G1-I0")]),
            .object(["label": .string("G1-I1")]),
          ])
        ]),
      ])
    ])

    let resolver = NodeResolver(
      surfaceID: "s1",
      catalogs: [catalog.id: catalog],
      defaultCatalogID: catalog.id,
      componentsModel: SurfaceComponentsModel(components: components),
      dataModel: DataModel(initial: data)
    )

    let rootNode = try #require(resolver.resolveTree())
    let outerNodes = rootNode.children(for: "children")
    #expect(outerNodes.count == 2)
    #expect(outerNodes[0].id == "outerGroup_0")
    #expect(outerNodes[1].id == "outerGroup_1")

    let inner0 = outerNodes[0].children(for: "children")
    let inner1 = outerNodes[1].children(for: "children")
    #expect(inner0.map(\.id) == ["innerItem_0_0", "innerItem_0_1"])
    #expect(inner1.map(\.id) == ["innerItem_1_0", "innerItem_1_1"])
    #expect(inner0[0].string(for: "text") == "G0-I0")
    #expect(inner1[1].string(for: "text") == "G1-I1")
  }

  @Test func expressionErrorsEmitPerComponentAndReEmitAfterRecovery() throws {
    let textSchema = try Schema(
      instance: """
        {
          "type": "object",
          "properties": {
            "id": { "type": "string" },
            "component": { "type": "string" },
            "text": {
              "$ref": "https://a2ui.org/schemas/v1_0/common_types.json#/$defs/DynamicString"
            }
          }
        }
        """,
      remoteSchemas: A2UICommonSchema.allSchemas
    )
    let containerSchema = try Schema(
      instance: """
        {
          "type": "object",
          "properties": {
            "id": { "type": "string" },
            "component": { "type": "string" },
            "children": {
              "$ref": "https://a2ui.org/schemas/v1_0/common_types.json#/$defs/ChildList"
            }
          }
        }
        """,
      remoteSchemas: A2UICommonSchema.allSchemas
    )
    let positiveNumberFunction = NonNegativeStringFunction()
    let catalog = Catalog(
      id: "cat-v10",
      protocolVersion: .v10,
      components: [
        AnyComponentAPI(name: "Container", schema: containerSchema),
        AnyComponentAPI(name: "Text", schema: textSchema),
      ],
      functions: [positiveNumberFunction]
    )

    let handler = ExpressionErrorCaptureHandler()
    let componentsModel = SurfaceComponentsModel(
      components: [
        "root": ComponentModel(
          id: "root",
          type: "Container",
          properties: ["children": .array([.string("t1"), .string("t2")])]
        ),
        "t1": ComponentModel(
          id: "t1",
          type: "Text",
          properties: [
            "text": .object([
              "@call": .string("nonNegative"),
              "args": .object(["value": .object(["@path": .string("/val")])]),
            ])
          ]
        ),
        "t2": ComponentModel(
          id: "t2",
          type: "Text",
          properties: [
            "text": .object([
              "@call": .string("nonNegative"),
              "args": .object(["value": .object(["@path": .string("/val")])]),
            ])
          ]
        ),
      ]
    )
    let dataModel = DataModel(initial: .object(["val": .integer(-1)]))
    let resolver = NodeResolver(
      surfaceID: "s1",
      catalogs: [catalog.id: catalog],
      defaultCatalogID: catalog.id,
      componentsModel: componentsModel,
      dataModel: dataModel,
      actionHandler: handler,
      protocolVersion: .v10
    )

    // Pass 1: Both t1 and t2 fail with the same function error; both must emit EXPRESSION_ERROR.
    _ = resolver.resolveTree()
    #expect(handler.capturedErrors.count == 2)

    // Pass 2: Unrelated data change while /val is still -1; errors should be deduplicated.
    dataModel.set("/unrelated", value: .string("ok"))
    _ = resolver.resolveTree()
    #expect(handler.capturedErrors.count == 2)

    // Pass 3: /val recovers to a valid non-negative integer; no new errors and active set clears.
    dataModel.set("/val", value: .integer(10))
    _ = resolver.resolveTree()
    #expect(handler.capturedErrors.count == 2)

    // Pass 4: /val fails again in the exact same way; both t1 and t2 must emit EXPRESSION_ERROR again.
    dataModel.set("/val", value: .integer(-1))
    _ = resolver.resolveTree()
    #expect(handler.capturedErrors.count == 4)
  }

  @Test func customComponentResolvesAccessibilityBindings() throws {
    // Like most custom schemas, this one leaves `accessibility` to `ComponentCommon`.
    let schema = try Schema(
      instance: """
        {
          "type": "object",
          "properties": {
            "component": { "const": "ProductCard" },
            "title": { "$ref": "\(A2UICommonSchema.v10URI(for: "DynamicString"))" }
          }
        }
        """,
      remoteSchemas: A2UICommonSchema.allSchemas
    )
    let catalog = Catalog(
      id: "shop",
      protocolVersion: .v10,
      components: [AnyComponentAPI(name: "ProductCard", schema: schema)]
    ).eraseToAnyCatalog()
    let dataModel = DataModel(
      initial: .object(["productName": .string("iPhone 17"), "hidden": .boolean(false)])
    )
    let resolver = NodeResolver(
      surfaceID: "s1",
      catalogs: [catalog.id: catalog],
      defaultCatalogID: catalog.id,
      componentsModel: SurfaceComponentsModel(components: [
        "root": ComponentModel(
          id: "root",
          type: "ProductCard",
          properties: [
            "title": .string("iPhone"),
            "@accessibility": .object([
              "label": .object(["@path": .string("/productName")]),
              "hidden": .object(["@path": .string("/hidden")]),
              "live": .string("polite"),
            ]),
          ]
        )
      ]),
      dataModel: dataModel,
      protocolVersion: .v10
    )

    let node = try #require(resolver.resolveTree())
    #expect(
      node.explicitAccessibilityAttributes
        == AccessibilityAttributes(label: "iPhone 17", live: "polite", hidden: false)
    )

    dataModel.set("/productName", value: .string("iPhone 17 Pro"))
    let updated = try #require(resolver.resolveTree())
    #expect(updated.explicitAccessibilityAttributes?.label == "iPhone 17 Pro")
  }

  /// A v1.0 catalog whose `Table` declares `accessibility` and `checks` properties of its own.
  private func makeTableCatalog() throws -> AnyCatalog {
    let schema = try Schema(
      instance: """
        {
          "type": "object",
          "properties": {
            "component": { "const": "Table" },
            "accessibility": { "type": "string" },
            "checks": { "type": "array", "items": { "type": "string" } }
          }
        }
        """,
      remoteSchemas: A2UICommonSchema.allSchemas
    )
    return Catalog(
      id: "tables",
      protocolVersion: .v10,
      components: [AnyComponentAPI(name: "Table", schema: schema)]
    ).eraseToAnyCatalog()
  }

  @Test func prefixedAccessibilityMixinResolvesBesideCustomAccessibilityProperty() throws {
    let catalog = try makeTableCatalog()
    let dataModel = DataModel(initial: .object(["caption": .string("Revenue")]))
    let resolver = NodeResolver(
      surfaceID: "s1",
      catalogs: [catalog.id: catalog],
      defaultCatalogID: catalog.id,
      componentsModel: SurfaceComponentsModel(components: [
        "root": ComponentModel(
          id: "root",
          type: "Table",
          properties: [
            "accessibility": .string("compact"),
            "@accessibility": .object([
              "label": .object(["@path": .string("/caption")])
            ]),
          ]
        )
      ]),
      dataModel: dataModel,
      protocolVersion: .v10
    )

    let node = try #require(resolver.resolveTree())
    #expect(node.explicitAccessibilityAttributes == AccessibilityAttributes(label: "Revenue"))
    #expect(node.string(for: "accessibility") == "compact")

    dataModel.set("/caption", value: .string("Quarterly revenue"))
    let updated = try #require(resolver.resolveTree())
    #expect(updated.explicitAccessibilityAttributes?.label == "Quarterly revenue")
  }

  @Test func v10CustomObjectAccessibilityPropertyIsNotReadAsExplicitAccessibility() throws {
    let schema = try Schema(
      instance: """
        {
          "type": "object",
          "properties": {
            "component": { "const": "VenueCard" },
            "accessibility": {
              "type": "object",
              "properties": {
                "label": { "type": "string" },
                "description": { "type": "string" },
                "live": { "type": "string" },
                "hidden": { "type": "boolean" }
              }
            }
          }
        }
        """,
      remoteSchemas: A2UICommonSchema.allSchemas
    )
    let catalog = Catalog(
      id: "venues",
      protocolVersion: .v10,
      components: [AnyComponentAPI(name: "VenueCard", schema: schema)]
    ).eraseToAnyCatalog()
    let resolver = NodeResolver(
      surfaceID: "s1",
      catalogs: [catalog.id: catalog],
      defaultCatalogID: catalog.id,
      componentsModel: SurfaceComponentsModel(components: [
        "root": ComponentModel(
          id: "root",
          type: "VenueCard",
          properties: [
            "accessibility": .object([
              "label": .string("Step-free entrance"),
              "description": .string("Ramp at main door"),
              "live": .string("polite"),
              "hidden": .boolean(true),
            ])
          ]
        )
      ]),
      dataModel: DataModel(),
      protocolVersion: .v10
    )

    let node = try #require(resolver.resolveTree())
    #expect(node.explicitAccessibilityAttributes == nil)
    let custom = try #require(node.dictionary(for: "accessibility"))
    #expect((custom["label"] as? String) == "Step-free entrance")
  }

  @Test func preV10BareAccessibilityPropertyResolvesAsExplicitAccessibility() throws {
    let schema = try Schema(
      instance: """
        {
          "type": "object",
          "properties": {
            "component": { "const": "Card" },
            "title": { "type": "string" }
          }
        }
        """,
      remoteSchemas: A2UICommonSchema.allSchemas
    )
    let catalog = Catalog(
      id: "legacy",
      protocolVersion: .v09,
      components: [AnyComponentAPI(name: "Card", schema: schema)]
    ).eraseToAnyCatalog()
    let resolver = NodeResolver(
      surfaceID: "s1",
      catalogs: [catalog.id: catalog],
      defaultCatalogID: catalog.id,
      componentsModel: SurfaceComponentsModel(components: [
        "root": ComponentModel(
          id: "root",
          type: "Card",
          properties: [
            "title": .string("Deal"),
            "accessibility": .object([
              "label": .string("Featured Deal"),
              "live": .string("polite"),
            ]),
          ]
        )
      ]),
      dataModel: DataModel(),
      protocolVersion: .v09
    )

    let node = try #require(resolver.resolveTree())
    #expect(
      node.explicitAccessibilityAttributes
        == AccessibilityAttributes(label: "Featured Deal", live: "polite")
    )
  }

  @Test func prefixedChecksMixinResolvesBesideCustomChecksProperty() throws {
    let catalog = try makeTableCatalog()
    let dataModel = DataModel(initial: .object(["accepted": .boolean(false)]))
    let resolver = NodeResolver(
      surfaceID: "s1",
      catalogs: [catalog.id: catalog],
      defaultCatalogID: catalog.id,
      componentsModel: SurfaceComponentsModel(components: [
        "root": ComponentModel(
          id: "root",
          type: "Table",
          properties: [
            "checks": .array([.string("non_empty_rows")]),
            "@checks": .array([
              .object([
                "condition": .object(["@path": .string("/accepted")]),
                "message": .string("Accept the terms"),
              ])
            ]),
          ]
        )
      ]),
      dataModel: dataModel,
      protocolVersion: .v10
    )

    let node = try #require(resolver.resolveTree())
    #expect(node.checks.map(\.message) == ["Accept the terms"])
    #expect(node.validationErrors == ["Accept the terms"])

    dataModel.set("/accepted", value: .boolean(true))
    let updated = try #require(resolver.resolveTree())
    #expect(updated.validationErrors.isEmpty)
  }

  @Test func incrementalScopedBindingWriteAndNoOpDataSet() throws {
    let catalog = try makeCatalog()
    let componentsModel = SurfaceComponentsModel(
      components: [
        "root": ComponentModel(
          id: "root",
          type: "Container",
          properties: [
            "children": .object([
              "componentId": .string("personText"),
              "path": .string("/people"),
            ])
          ]
        ),
        "personText": ComponentModel(
          id: "personText",
          type: "Text",
          properties: ["text": .object(["path": .string("name")])]
        ),
      ]
    )
    let dataModel = DataModel(
      initial: .object([
        "people": .array([
          .object(["name": .string("Ada")]),
          .object(["name": .string("Lin")]),
        ])
      ])
    )
    let resolver = NodeResolver(
      surfaceID: "s1",
      catalogs: [catalog.id: catalog],
      defaultCatalogID: catalog.id,
      componentsModel: componentsModel,
      dataModel: dataModel
    )

    let root = try #require(resolver.resolveTree())
    #expect(resolver.lastResolvedNodeCount == 3)
    let children = root.children(for: "children")
    #expect(children.count == 2)
    let item0 = children[0]
    let item1 = children[1]

    // Write through item0's scoped DataBinding: only item0 should resolve.
    let binding0 = try #require(item0.properties["text"] as? DataBinding<String>)
    binding0.set("Grace")
    let rootAfterWrite = try #require(resolver.resolveTree())
    #expect(resolver.lastResolvedNodeCount == 1)
    #expect(rootAfterWrite.box === root.box)
    #expect(rootAfterWrite.box.revision == 0)
    #expect(item0.box.revision == 1)
    #expect(item0.string(for: "text") == "Grace")
    #expect(item1.box.revision == 0)
    #expect(item1.string(for: "text") == "Lin")

    // Setting /people/0/name to the same value "Grace" is a no-op for resolution.
    dataModel.set("/people/0/name", value: .string("Grace"))
    _ = try #require(resolver.resolveTree())
    #expect(resolver.lastResolvedNodeCount == 0)
    #expect(item0.box.revision == 1)
  }

  @Test func incrementalTemplateDefinitionUpdateAndMiddleInsertion() throws {
    let catalog = try makeCatalog()
    let componentsModel = SurfaceComponentsModel(
      components: [
        "root": ComponentModel(
          id: "root",
          type: "Container",
          properties: [
            "children": .object([
              "componentId": .string("personText"),
              "path": .string("/people"),
            ])
          ]
        ),
        "personText": ComponentModel(
          id: "personText",
          type: "Text",
          properties: ["text": .object(["path": .string("name")])]
        ),
      ]
    )
    let dataModel = DataModel(
      initial: .object([
        "people": .array([
          .object(["name": .string("Ada")]),
          .object(["name": .string("Lin")]),
        ])
      ])
    )
    let resolver = NodeResolver(
      surfaceID: "s1",
      catalogs: [catalog.id: catalog],
      defaultCatalogID: catalog.id,
      componentsModel: componentsModel,
      dataModel: dataModel
    )

    let root = try #require(resolver.resolveTree())
    let initialChildren = root.children(for: "children")
    let item0 = initialChildren[0]
    let item1 = initialChildren[1]

    // 1. Update shared template definition to a literal: both instances resolve, root stays silent.
    componentsModel.addComponent(
      ComponentModel(
        id: "personText",
        type: "Text",
        properties: ["text": .string("Fixed")]
      )
    )
    _ = try #require(resolver.resolveTree())
    #expect(resolver.lastResolvedNodeCount == 2)
    #expect(root.box.revision == 0)
    #expect(item0.box.revision == 1)
    #expect(item1.box.revision == 1)
    #expect(item0.string(for: "text") == "Fixed")
    #expect(item1.string(for: "text") == "Fixed")

    // Restore path binding on template definition.
    componentsModel.addComponent(
      ComponentModel(
        id: "personText",
        type: "Text",
        properties: ["text": .object(["path": .string("name")])]
      )
    )
    _ = try #require(resolver.resolveTree())
    #expect(resolver.lastResolvedNodeCount == 2)
    let rev0BeforeInsert = item0.box.revision
    let rev1BeforeInsert = item1.box.revision

    // 2. Insert "New" at index 1 ([Ada, Lin] -> [Ada, New, Lin]):
    // root resolves (count 2 -> 3), item0 is untouched ("Ada" == "Ada"),
    // item1 updates ("Lin" -> "New"), and item2 is created ("Lin").
    dataModel.set(
      "/people",
      value: .array([
        .object(["name": .string("Ada")]),
        .object(["name": .string("New")]),
        .object(["name": .string("Lin")]),
      ])
    )
    _ = try #require(resolver.resolveTree())
    #expect(resolver.lastResolvedNodeCount == 3)
    #expect(root.box.revision == 1)
    #expect(item0.box.revision == rev0BeforeInsert)
    #expect(item1.box.revision == rev1BeforeInsert + 1)
    #expect(item1.string(for: "text") == "New")
    let afterInsertChildren = root.children(for: "children")
    #expect(afterInsertChildren.count == 3)
    #expect(afterInsertChildren[0].box === item0.box)
    #expect(afterInsertChildren[1].box === item1.box)
    #expect(afterInsertChildren[2].string(for: "text") == "Lin")

    // 3. Shrink /people to 1 item ([Ada]): only root resolves, and pruned items ignore later writes.
    dataModel.set(
      "/people",
      value: .array([
        .object(["name": .string("Ada")])
      ])
    )
    _ = try #require(resolver.resolveTree())
    #expect(resolver.lastResolvedNodeCount == 1)
    #expect(root.children(for: "children").count == 1)

    // Writing to pruned item1's path does not resolve any node.
    dataModel.set("/people/0/name", value: .string("Ada"))
    _ = try #require(resolver.resolveTree())
    #expect(resolver.lastResolvedNodeCount == 0)
  }

  @Test func incrementalDelayedChildArrivalTypeChangeAndRemoval() throws {
    let catalog = try makeCatalog()
    // Start with root referencing "greeting", which has not arrived yet.
    let componentsModel = SurfaceComponentsModel(
      components: [
        "root": ComponentModel(
          id: "root",
          type: "Container",
          properties: ["child": .string("greeting")]
        )
      ]
    )
    let dataModel = DataModel(initial: .object(["msg": .string("Hello")]))
    let resolver = NodeResolver(
      surfaceID: "s1",
      catalogs: [catalog.id: catalog],
      defaultCatalogID: catalog.id,
      componentsModel: componentsModel,
      dataModel: dataModel
    )

    let root = try #require(resolver.resolveTree())
    #expect(resolver.lastResolvedNodeCount == 1)
    let pendingGreeting = try #require(root.child(for: "child"))
    #expect(pendingGreeting.id == "greeting")
    #expect(pendingGreeting.type == "Placeholder")
    #expect(pendingGreeting.state == .pending)

    // 1. Delayed arrival of "greeting": only greeting resolves, root patches its child slot
    // in place, and root's property revision advances without re-resolving root.
    componentsModel.addComponent(
      ComponentModel(
        id: "greeting",
        type: "Text",
        properties: ["text": .object(["path": .string("/msg")])]
      )
    )
    let rootAfterArrival = try #require(resolver.resolveTree())
    #expect(resolver.lastResolvedNodeCount == 1)
    #expect(rootAfterArrival.box === root.box)
    #expect(root.box.propsRevision == 1)
    let greetingText = try #require(root.child(for: "child"))
    #expect(greetingText.type == "Text")
    #expect(greetingText.state == .resolved)
    #expect(greetingText.box !== pendingGreeting.box)
    #expect(greetingText.string(for: "text") == "Hello")

    // 2. Type change on child ("Text" -> "Container"): only greeting resolves, root patches
    // its child slot in place, and child gets a new NodeBox.
    componentsModel.addComponent(
      ComponentModel(
        id: "greeting",
        type: "Container",
        properties: [:]
      )
    )
    _ = try #require(resolver.resolveTree())
    #expect(resolver.lastResolvedNodeCount == 1)
    #expect(root.box.propsRevision == 2)
    let greetingContainer = try #require(root.child(for: "child"))
    #expect(greetingContainer.type == "Container")
    #expect(greetingContainer.state == .resolved)
    #expect(greetingContainer.box !== greetingText.box)

    // 3. Remove "greeting": child becomes pending without re-resolving root,
    // root patches its child slot in place, and old /msg dependency is pruned.
    componentsModel.removeComponent("greeting")
    _ = try #require(resolver.resolveTree())
    #expect(resolver.lastResolvedNodeCount == 0)
    #expect(root.box.propsRevision == 3)
    let removedGreeting = try #require(root.child(for: "child"))
    #expect(removedGreeting.state == .pending)
    #expect(removedGreeting.type == "Placeholder")
    #expect(removedGreeting.box !== greetingContainer.box)

    dataModel.set("/msg", value: .string("Updated"))
    _ = try #require(resolver.resolveTree())
    #expect(resolver.lastResolvedNodeCount == 0)

    // 4. Remove "root" and re-add: tree becomes nil then resolves fresh root.
    componentsModel.removeComponent("root")
    #expect(resolver.resolveTree() == nil)
    componentsModel.addComponent(
      ComponentModel(
        id: "root",
        type: "Text",
        properties: ["text": .string("Reborn")]
      )
    )
    let rebornRoot = try #require(resolver.resolveTree())
    #expect(rebornRoot.box !== root.box)
    #expect(rebornRoot.string(for: "text") == "Reborn")
  }

  @Test func incrementalReparentingUpdatesVisitedAndPreservesNodeIdentity() throws {
    let catalog = try makeCatalog()
    // Initial hierarchy: root -> a -> b -> c
    let componentsModel = SurfaceComponentsModel(
      components: [
        "root": ComponentModel(
          id: "root",
          type: "Container",
          properties: ["child": .string("a")]
        ),
        "a": ComponentModel(
          id: "a",
          type: "Container",
          properties: ["child": .string("b")]
        ),
        "b": ComponentModel(
          id: "b",
          type: "Container",
          properties: ["child": .string("c")]
        ),
        "c": ComponentModel(
          id: "c",
          type: "Container",
          properties: [:]
        ),
      ]
    )
    let resolver = NodeResolver(
      surfaceID: "s1",
      catalogs: [catalog.id: catalog],
      defaultCatalogID: catalog.id,
      componentsModel: componentsModel,
      dataModel: DataModel()
    )

    let root = try #require(resolver.resolveTree())
    let initialA = try #require(root.child(for: "child"))
    let initialB = try #require(initialA.child(for: "child"))
    let initialC = try #require(initialB.child(for: "child"))

    // Reparent to: root -> b -> c -> a
    // "a" is no longer an ancestor of "c", so "c" referencing "a" is valid and not a cycle.
    componentsModel.applyBatch(adding: [
      ComponentModel(
        id: "root",
        type: "Container",
        properties: ["child": .string("b")]
      ),
      ComponentModel(
        id: "a",
        type: "Container",
        properties: [:]
      ),
      ComponentModel(
        id: "c",
        type: "Container",
        properties: ["child": .string("a")]
      ),
    ])

    let updatedRoot = try #require(resolver.resolveTree())
    let updatedB = try #require(updatedRoot.child(for: "child"))
    let updatedC = try #require(updatedB.child(for: "child"))
    let reparentedA = try #require(updatedC.child(for: "child"))

    #expect(updatedB.id == "b")
    #expect(updatedC.id == "c")
    #expect(reparentedA.id == "a")
    #expect(reparentedA.state == .resolved)
    #expect(updatedB.box !== initialB.box)
    #expect(updatedC.box !== initialC.box)
    #expect(reparentedA.box !== initialA.box)
    #expect(initialA.box.disposeCount == 1)
    #expect(initialB.box.disposeCount == 1)
    #expect(initialC.box.disposeCount == 1)
  }

  @Test func siblingTemplateListsSharingComponentIDMaintainIsolatedNodes() throws {
    let catalog = try makeCatalog()
    let componentsModel = SurfaceComponentsModel(
      components: [
        "root": ComponentModel(
          id: "root",
          type: "Container",
          properties: ["children": .array([.string("activeList"), .string("completedList")])]
        ),
        "activeList": ComponentModel(
          id: "activeList",
          type: "Container",
          properties: [
            "children": .object([
              "componentId": .string("itemCard"),
              "path": .string("/activeItems"),
            ])
          ]
        ),
        "completedList": ComponentModel(
          id: "completedList",
          type: "Container",
          properties: [
            "children": .object([
              "componentId": .string("itemCard"),
              "path": .string("/completedItems"),
            ])
          ]
        ),
        "itemCard": ComponentModel(
          id: "itemCard",
          type: "Text",
          properties: ["text": .object(["path": .string("title")])]
        ),
      ]
    )
    let dataModel = DataModel(
      initial: .object([
        "activeItems": .array([
          .object(["title": .string("Write tests")])
        ]),
        "completedItems": .array([
          .object(["title": .string("Review PR")])
        ]),
      ])
    )
    let resolver = NodeResolver(
      surfaceID: "s1",
      catalogs: [catalog.id: catalog],
      defaultCatalogID: catalog.id,
      componentsModel: componentsModel,
      dataModel: dataModel
    )

    let root = try #require(resolver.resolveTree())
    let lists = root.children(for: "children")
    #expect(lists.count == 2)
    let activeItem0 = try #require(lists[0].children(for: "children").first)
    let completedItem0 = try #require(lists[1].children(for: "children").first)

    #expect(activeItem0.id == "itemCard_0")
    #expect(completedItem0.id == "itemCard_0")
    #expect(activeItem0.box !== completedItem0.box)
    #expect(activeItem0.string(for: "text") == "Write tests")
    #expect(completedItem0.string(for: "text") == "Review PR")

    // Updating /activeItems/0/title only re-resolves activeItem0 and leaves completedItem0 untouched.
    dataModel.set("/activeItems/0/title", value: .string("Ship fix"))
    _ = try #require(resolver.resolveTree())
    #expect(resolver.lastResolvedNodeCount == 1)
    #expect(activeItem0.string(for: "text") == "Ship fix")
    #expect(activeItem0.box.revision == 1)
    #expect(completedItem0.string(for: "text") == "Review PR")
    #expect(completedItem0.box.revision == 0)
  }

  @Test func redundantSlashesInBindingPathReceiveIncrementalUpdates() throws {
    let catalog = try makeCatalog()
    let componentsModel = SurfaceComponentsModel(
      components: [
        "root": ComponentModel(
          id: "root",
          type: "Text",
          properties: ["text": .object(["path": .string("//user/name/")])]
        )
      ]
    )
    let dataModel = DataModel(
      initial: .object([
        "user": .object(["name": .string("Alice")])
      ])
    )
    let resolver = NodeResolver(
      surfaceID: "s1",
      catalogs: [catalog.id: catalog],
      defaultCatalogID: catalog.id,
      componentsModel: componentsModel,
      dataModel: dataModel
    )

    let root = try #require(resolver.resolveTree())
    #expect(root.string(for: "text") == "Alice")

    dataModel.set("/user/name", value: .string("Bob"))
    _ = try #require(resolver.resolveTree())
    #expect(resolver.lastResolvedNodeCount == 1)
    #expect(root.string(for: "text") == "Bob")
  }

  @Test func actionUserMessagePathDoesNotTriggerButtonReResolutionOnDataChange() throws {
    let buttonSchema = try Schema(
      instance: """
        {
          "type": "object",
          "properties": {
            "id": { "type": "string" },
            "component": { "type": "string" },
            "action": {
              "$ref": "https://a2ui.org/schemas/v1_0/common_types.json#/$defs/Action"
            }
          }
        }
        """,
      remoteSchemas: A2UICommonSchema.allSchemas
    )
    let catalog = Catalog(
      id: "cat-v10",
      protocolVersion: .v10,
      components: [AnyComponentAPI(name: "Button", schema: buttonSchema)]
    ).eraseToAnyCatalog()

    let handler = ExpressionErrorCaptureHandler()
    let componentsModel = SurfaceComponentsModel(
      components: [
        "root": ComponentModel(
          id: "root",
          type: "Button",
          properties: [
            "action": .object([
              "event": .object([
                "name": .string("send"),
                "userMessage": .object(["@path": .string("/draft")]),
              ])
            ])
          ]
        )
      ]
    )
    let dataModel = DataModel(initial: .object(["draft": .string("Initial draft")]))
    let resolver = NodeResolver(
      surfaceID: "s1",
      catalogs: [catalog.id: catalog],
      defaultCatalogID: catalog.id,
      componentsModel: componentsModel,
      dataModel: dataModel,
      actionHandler: handler,
      protocolVersion: .v10
    )

    let root = try #require(resolver.resolveTree())
    #expect(resolver.lastResolvedNodeCount == 1)
    #expect(root.box.revision == 0)

    // Updating /draft should not re-resolve the Button node or bump its revision.
    dataModel.set("/draft", value: .string("Updated draft"))
    _ = try #require(resolver.resolveTree())
    #expect(resolver.lastResolvedNodeCount == 0)
    #expect(root.box.revision == 0)

    // Triggering the action evaluates userMessage against the latest data model state.
    let action = try #require(root.action(for: "action"))
    action()
    #expect(handler.capturedActions.count == 1)
    #expect(
      handler.capturedActions.first?.identity
        == .event(name: "send", context: [:], userMessage: "Updated draft")
    )
  }

  @Test func nodeMetadataRecoversAndUpdatesInPlaceWithoutReResolvingTree() throws {
    let buttonSchema = try Schema(
      instance: """
        {
          "type": "object",
          "properties": {
            "id": { "type": "string" },
            "component": { "type": "string" },
            "label": { "type": "string" },
            "action": { "$ref": "https://a2ui.org/specification/v1_0/json/common_types.json#/$defs/Action" }
          }
        }
        """,
      remoteSchemas: A2UICommonSchema.allSchemas
    )
    let catalog = Catalog(
      id: "cat",
      protocolVersion: "1.0",
      components: [AnyComponentAPI(name: "Button", schema: buttonSchema)]
    )
    let handler = ExpressionErrorCaptureHandler()
    let componentsModel = SurfaceComponentsModel(
      components: [
        "root": ComponentModel(
          id: "root",
          type: "Button",
          properties: [
            "label": .string("Submit"),
            "action": .object([
              "event": .object(["name": .string("submit")]),
              "metadata": .object([
                "extensions": .object(["baseExt": .integer(1)])
              ]),
            ]),
          ],
          metadata: ["extensions": .object(["badge": .string("new")])]
        )
      ]
    )
    let resolver = NodeResolver(
      surfaceID: "s1",
      catalogs: [catalog.id: catalog],
      defaultCatalogID: catalog.id,
      componentsModel: componentsModel,
      dataModel: DataModel(),
      actionHandler: handler,
      protocolVersion: .v10
    )

    let root = try #require(resolver.resolveTree())
    #expect(root.extensions == ["badge": .string("new")])
    #expect(resolver.lastResolvedNodeCount == 1)

    try componentsModel.setExtension("badge", value: .string("updated"), forComponentID: "root")
    let updatedRoot = try #require(resolver.resolveTree())
    #expect(updatedRoot.box === root.box)
    #expect(updatedRoot.extensions == ["badge": .string("updated")])
    #expect(resolver.lastResolvedNodeCount == 0)

    let action = try #require(updatedRoot.action(for: "action"))
    try action(metadata: ["extensions": .object(["callExt": .integer(2)])])
    #expect(handler.capturedActions.count == 1)
    #expect(
      MetadataValidator.areEqual(
        handler.capturedActions.first?.metadata,
        [
          "extensions": .object([
            "baseExt": .integer(1),
            "callExt": .integer(2),
          ])
        ]
      )
    )
    #expect(throws: A2UIValidationError.self) {
      try action(metadata: ["extensions": .object(["invalid-key": .integer(1)])])
    }
  }

  @Test func observationTrackingFiresOnlyForMutatedNode() throws {
    let catalog = try makeCatalog()
    let componentsModel = SurfaceComponentsModel(
      components: [
        "root": ComponentModel(
          id: "root",
          type: "Container",
          properties: ["children": .array([.string("first"), .string("second")])]
        ),
        "first": ComponentModel(
          id: "first",
          type: "Text",
          properties: ["text": .object(["path": .string("/first")])]
        ),
        "second": ComponentModel(
          id: "second",
          type: "Text",
          properties: ["text": .object(["path": .string("/second")])]
        ),
      ]
    )
    let dataModel = DataModel(
      initial: .object([
        "first": .string("One"),
        "second": .string("Two"),
        "unused": .string("Idle"),
      ])
    )
    let resolver = NodeResolver(
      surfaceID: "s1",
      catalogs: [catalog.id: catalog],
      defaultCatalogID: catalog.id,
      componentsModel: componentsModel,
      dataModel: dataModel
    )

    let root = try #require(resolver.resolveTree())
    let children = root.children(for: "children")
    #expect(children.count == 2)
    let first = children[0]
    let second = children[1]

    let rootChanges = ObservationCounterBox()
    let firstChanges = ObservationCounterBox()
    let firstMetadataChanges = ObservationCounterBox()
    let secondChanges = ObservationCounterBox()

    func observeRoot() -> [Node] {
      withObservationTracking {
        root.children(for: "children")
      } onChange: {
        rootChanges.increment()
      }
    }

    func observeFirst() -> String? {
      withObservationTracking {
        first.string(for: "text")
      } onChange: {
        firstChanges.increment()
      }
    }

    func observeFirstMetadata() -> [String: JSONValue]? {
      withObservationTracking {
        first.extensions
      } onChange: {
        firstMetadataChanges.increment()
      }
    }

    func observeSecond() -> String? {
      withObservationTracking {
        second.string(for: "text")
      } onChange: {
        secondChanges.increment()
      }
    }

    #expect(observeRoot().map(\.id) == ["first", "second"])
    #expect(observeFirst() == "One")
    #expect(observeFirstMetadata() == nil)
    #expect(observeSecond() == "Two")

    // 1. Mutating sibling /second fires only second's tracker (not first, not root).
    dataModel.set("/second", value: .string("Two Updated"))
    _ = try #require(resolver.resolveTree())
    #expect(firstChanges.count == 0)
    #expect(firstMetadataChanges.count == 0)
    #expect(secondChanges.count == 1)
    #expect(rootChanges.count == 0)
    #expect(observeSecond() == "Two Updated")

    // 2. Mutating /first fires only first's property tracker (not metadata, second, or root).
    dataModel.set("/first", value: .string("One Updated"))
    _ = try #require(resolver.resolveTree())
    #expect(firstChanges.count == 1)
    #expect(firstMetadataChanges.count == 0)
    #expect(secondChanges.count == 1)
    #expect(rootChanges.count == 0)
    #expect(observeFirst() == "One Updated")

    // 3. Updating first's metadata fires only firstMetadataChanges (not firstChanges!).
    try componentsModel.setExtension("badge", value: .string("new"), forComponentID: "first")
    #expect(firstMetadataChanges.count == 1)
    #expect(firstChanges.count == 1)
    #expect(observeFirstMetadata() == ["badge": .string("new")])

    // 4. No-op data writes and re-resolutions producing shallow-equal properties do not fire.
    dataModel.set("/first", value: .string("One Updated"))
    dataModel.set("/unused", value: .string("Still Unused"))
    _ = try #require(resolver.resolveTree())
    #expect(firstChanges.count == 1)
    #expect(firstMetadataChanges.count == 1)
    #expect(secondChanges.count == 1)
    #expect(rootChanges.count == 0)

    componentsModel.addComponent(
      ComponentModel(
        id: "first",
        type: "Text",
        properties: [
          "text": .object(["path": .string("/first")]),
          "ignoredNull": .null,
        ],
        metadata: ["extensions": .object(["badge": .string("new")])]
      )
    )
    _ = try #require(resolver.resolveTree())
    #expect(resolver.lastResolvedNodeCount == 1)
    #expect(firstChanges.count == 1)
    #expect(firstMetadataChanges.count == 1)

    // 5. Changing root's child list fires only root's tracker, leaving first and second untouched.
    componentsModel.addComponent(
      ComponentModel(
        id: "third",
        type: "Text",
        properties: ["text": .string("Three")]
      )
    )
    componentsModel.addComponent(
      ComponentModel(
        id: "root",
        type: "Container",
        properties: [
          "children": .array([.string("first"), .string("second"), .string("third")])
        ]
      )
    )
    _ = try #require(resolver.resolveTree())
    #expect(rootChanges.count == 1)
    #expect(firstChanges.count == 1)
    #expect(firstMetadataChanges.count == 1)
    #expect(secondChanges.count == 1)
    #expect(observeRoot().map(\.id) == ["first", "second", "third"])
  }

  @Test func incrementalChildListArrivalCoalescesSlotsAndDuplicates() throws {
    let catalog = try makeCatalog()
    let componentsModel = SurfaceComponentsModel(components: [
      "root": ComponentModel(
        id: "root",
        type: "Container",
        properties: ["children": .array([.string("first"), .string("second"), .string("first")])]
      )
    ])
    let resolver = NodeResolver(
      surfaceID: "s1",
      catalogs: [catalog.id: catalog],
      defaultCatalogID: catalog.id,
      componentsModel: componentsModel,
      dataModel: DataModel()
    )

    let root = try #require(resolver.resolveTree())
    #expect(resolver.lastResolvedNodeCount == 1)
    #expect(root.box.propsRevision == 0)
    let pendingChildren = root.children(for: "children")
    #expect(pendingChildren.count == 3)
    #expect(pendingChildren.allSatisfy { $0.state == .pending })
    #expect(pendingChildren[0].box !== pendingChildren[2].box)
    #expect(pendingChildren.map(\.id) == ["first", "second", "first#2"])

    let rootPropChanges = ObservationCounterBox()
    let rootMetaChanges = ObservationCounterBox()
    _ = withObservationTracking {
      root.children(for: "children")
    } onChange: {
      rootPropChanges.increment()
    }
    _ = withObservationTracking {
      root.extensions
    } onChange: {
      rootMetaChanges.increment()
    }

    componentsModel.addComponent(
      ComponentModel(id: "first", type: "Text", properties: ["text": .string("One")])
    )
    componentsModel.addComponent(
      ComponentModel(id: "second", type: "Text", properties: ["text": .string("Two")])
    )

    _ = try #require(resolver.resolveTree())
    #expect(resolver.lastResolvedNodeCount == 3)
    #expect(root.box.propsRevision == 1)
    #expect(rootPropChanges.count == 1)
    #expect(rootMetaChanges.count == 0)

    let resolvedChildren = root.children(for: "children")
    #expect(resolvedChildren.count == 3)
    #expect(resolvedChildren.map(\.id) == ["first", "second", "first#2"])
    #expect(resolvedChildren.allSatisfy { $0.state == .resolved })
    #expect(resolvedChildren[0].box !== resolvedChildren[2].box)
    #expect(resolvedChildren[0].string(for: "text") == "One")
    #expect(resolvedChildren[1].string(for: "text") == "Two")
  }

  @Test func incrementalNestedAndTemplateChildSlotReplacement() throws {
    let tabsSchema = try Schema(
      instance: """
        {
          "allOf": [
            { "$ref": "https://a2ui.org/schemas/v0_9_1/common.json#/$defs/ComponentCommon" },
            {
              "type": "object",
              "properties": {
                "id": { "type": "string" },
                "component": { "type": "string" },
                "ui/header": {
                  "$ref": "https://a2ui.org/schemas/v0_9_1/common.json#/$defs/ComponentId"
                },
                "tabs": {
                  "type": "array",
                  "items": {
                    "type": "object",
                    "properties": {
                      "title": { "type": "string" },
                      "child": {
                        "$ref": "https://a2ui.org/schemas/v0_9_1/common.json#/$defs/ComponentId"
                      }
                    }
                  }
                },
                "children": {
                  "$ref": "https://a2ui.org/schemas/v0_9_1/common.json#/$defs/ChildList"
                }
              }
            }
          ]
        }
        """,
      remoteSchemas: A2UICommonSchema.allSchemas
    )
    let baseCatalog = try makeCatalog()
    let textAPI = try #require(baseCatalog.components["Text"])
    let catalog: AnyCatalog = Catalog(
      id: "tabs-test",
      components: [
        AnyComponentAPI(name: "Tabs", schema: tabsSchema),
        textAPI,
      ]
    )

    let dataModel = DataModel()
    dataModel.set(
      "/items",
      value: .array([
        .object(["label": .string("Alpha")]),
        .object(["label": .string("Beta")]),
      ])
    )
    let componentsModel = SurfaceComponentsModel(components: [
      "root": ComponentModel(
        id: "root",
        type: "Tabs",
        properties: [
          "ui/header": .string("header"),
          "tabs": .array([
            .object(["title": .string("Tab A"), "child": .string("paneA")]),
            .object(["title": .string("Tab B"), "child": .string("paneB")]),
          ]),
          "children": .object([
            "componentId": .string("row"),
            "path": .string("/items"),
          ]),
        ]
      )
    ])
    let resolver = NodeResolver(
      surfaceID: "s1",
      catalogs: [catalog.id: catalog],
      defaultCatalogID: catalog.id,
      componentsModel: componentsModel,
      dataModel: dataModel
    )

    let root = try #require(resolver.resolveTree())
    #expect(resolver.lastResolvedNodeCount == 1)
    #expect(root.allChildNodes.count == 5)
    #expect(root.allChildNodes.allSatisfy { $0.state == .pending })

    componentsModel.addComponent(
      ComponentModel(id: "header", type: "Text", properties: ["text": .string("Header")])
    )
    componentsModel.addComponent(
      ComponentModel(id: "paneA", type: "Text", properties: ["text": .string("Pane A Body")])
    )
    componentsModel.addComponent(
      ComponentModel(id: "paneB", type: "Text", properties: ["text": .string("Pane B Body")])
    )
    _ = try #require(resolver.resolveTree())
    #expect(resolver.lastResolvedNodeCount == 3)
    #expect(root.box.propsRevision == 1)
    let headerNode = try #require(root.child(for: "ui/header"))
    #expect(headerNode.state == .resolved)
    #expect(headerNode.string(for: "text") == "Header")
    let paneANode = try #require(root.allChildNodes.first { $0.id == "paneA" })
    let paneBNode = try #require(root.allChildNodes.first { $0.id == "paneB" })
    #expect(paneANode.state == .resolved)
    #expect(paneANode.string(for: "text") == "Pane A Body")
    #expect(paneBNode.state == .resolved)
    #expect(paneBNode.string(for: "text") == "Pane B Body")

    componentsModel.addComponent(
      ComponentModel(
        id: "row",
        type: "Text",
        properties: ["text": .object(["path": .string("label")])]
      )
    )
    _ = try #require(resolver.resolveTree())
    #expect(resolver.lastResolvedNodeCount == 2)
    #expect(root.box.propsRevision == 2)
    let templateRows = root.children(for: "children")
    #expect(templateRows.count == 2)
    #expect(templateRows.allSatisfy { $0.state == .resolved })
    #expect(templateRows.map { $0.string(for: "text") } == ["Alpha", "Beta"])
  }

  @Test func incrementalSharedChildArrivalMatchesFullResolution() throws {
    let catalog = try makeCatalog()
    let incrementalHandler = ExpressionErrorCaptureHandler()
    let componentsModel = SurfaceComponentsModel(components: [
      "root": ComponentModel(
        id: "root",
        type: "Container",
        properties: ["children": .array([.string("p1"), .string("wrapper")])]
      ),
      "p1": ComponentModel(
        id: "p1",
        type: "Container",
        properties: ["children": .array([.string("shared")])]
      ),
      "wrapper": ComponentModel(
        id: "wrapper",
        type: "Container",
        properties: ["children": .array([.string("p2")])]
      ),
      "p2": ComponentModel(
        id: "p2",
        type: "Container",
        properties: ["children": .array([.string("shared")])]
      ),
    ])
    let resolver = NodeResolver(
      surfaceID: "s1",
      catalogs: [catalog.id: catalog],
      defaultCatalogID: catalog.id,
      componentsModel: componentsModel,
      dataModel: DataModel(),
      actionHandler: incrementalHandler
    )

    _ = try #require(resolver.resolveTree())

    componentsModel.addComponent(
      ComponentModel(id: "shared", type: "Text", properties: ["text": .string("Shared")])
    )
    let afterArrival = try #require(resolver.resolveTree())
    let p1AfterArrival = try #require(afterArrival.children(for: "children").first)
    let wrapperAfterArrival = try #require(afterArrival.children(for: "children").last)
    let p2AfterArrival = try #require(wrapperAfterArrival.children(for: "children").first)
    let p1Shared = try #require(p1AfterArrival.children(for: "children").first)
    let p2Shared = try #require(p2AfterArrival.children(for: "children").first)
    #expect(p1Shared.state == .resolved)
    #expect(p1Shared.string(for: "text") == "Shared")
    #expect(p1Shared.box !== p2Shared.box)

    let cyclicShared = ComponentModel(
      id: "shared",
      type: "Container",
      properties: ["children": .array([.string("p1")])]
    )
    componentsModel.addComponent(cyclicShared)
    let incrementalRoot = try #require(resolver.resolveTree())

    let fullHandler = ExpressionErrorCaptureHandler()
    let fullResolver = NodeResolver(
      surfaceID: "s1",
      catalogs: [catalog.id: catalog],
      defaultCatalogID: catalog.id,
      componentsModel: SurfaceComponentsModel(components: [
        "root": try #require(componentsModel.get("root")),
        "p1": try #require(componentsModel.get("p1")),
        "wrapper": try #require(componentsModel.get("wrapper")),
        "p2": try #require(componentsModel.get("p2")),
        "shared": cyclicShared,
      ]),
      dataModel: DataModel(),
      actionHandler: fullHandler
    )
    let fullRoot = try #require(fullResolver.resolveTree())

    #expect(incrementalRoot == fullRoot)
    #expect(
      genericErrors(incrementalHandler).map(\.code) == genericErrors(fullHandler).map(\.code)
    )

    let recoveredShared = ComponentModel(
      id: "shared",
      type: "Text",
      properties: ["text": .string("Recovered")]
    )
    componentsModel.addComponent(recoveredShared)
    let recoveredIncrementalRoot = try #require(resolver.resolveTree())
    let recoveredFullResolver = NodeResolver(
      surfaceID: "s1",
      catalogs: [catalog.id: catalog],
      defaultCatalogID: catalog.id,
      componentsModel: SurfaceComponentsModel(components: [
        "root": try #require(componentsModel.get("root")),
        "p1": try #require(componentsModel.get("p1")),
        "wrapper": try #require(componentsModel.get("wrapper")),
        "p2": try #require(componentsModel.get("p2")),
        "shared": recoveredShared,
      ]),
      dataModel: DataModel()
    )
    let recoveredFullRoot = try #require(recoveredFullResolver.resolveTree())
    #expect(recoveredIncrementalRoot == recoveredFullRoot)
  }

  @Test func incrementalSingleParentChildCycleAndCloserRecoveryMatchesFullResolution() throws {
    let catalog = try makeCatalog()
    let incrementalHandler = ExpressionErrorCaptureHandler()
    let componentsModel = SurfaceComponentsModel(components: [
      "root": ComponentModel(
        id: "root",
        type: "Container",
        properties: ["children": .array([.string("p1")])]
      ),
      "p1": ComponentModel(
        id: "p1",
        type: "Container",
        properties: ["children": .array([.string("leaf")])]
      ),
    ])
    let resolver = NodeResolver(
      surfaceID: "s1",
      catalogs: [catalog.id: catalog],
      defaultCatalogID: catalog.id,
      componentsModel: componentsModel,
      dataModel: DataModel(),
      actionHandler: incrementalHandler
    )

    let initialRoot = try #require(resolver.resolveTree())
    let p1Node = try #require(initialRoot.children(for: "children").first)
    #expect(p1Node.box.propsRevision == 0)

    componentsModel.addComponent(
      ComponentModel(id: "leaf", type: "Text", properties: ["text": .string("Leaf")])
    )
    _ = try #require(resolver.resolveTree())
    #expect(resolver.lastResolvedNodeCount == 1)
    #expect(p1Node.box.propsRevision == 1)
    #expect(p1Node.children(for: "children").first?.string(for: "text") == "Leaf")

    let cyclicLeaf = ComponentModel(
      id: "leaf",
      type: "Container",
      properties: ["children": .array([.string("p1")])]
    )
    componentsModel.addComponent(cyclicLeaf)
    let incrementalRoot = try #require(resolver.resolveTree())
    #expect(resolver.lastResolvedNodeCount == 1)
    #expect(p1Node.box.propsRevision == 2)

    let fullHandler = ExpressionErrorCaptureHandler()
    let fullResolver = NodeResolver(
      surfaceID: "s1",
      catalogs: [catalog.id: catalog],
      defaultCatalogID: catalog.id,
      componentsModel: SurfaceComponentsModel(components: [
        "root": try #require(componentsModel.get("root")),
        "p1": try #require(componentsModel.get("p1")),
        "leaf": cyclicLeaf,
      ]),
      dataModel: DataModel(),
      actionHandler: fullHandler
    )
    let fullRoot = try #require(fullResolver.resolveTree())
    #expect(incrementalRoot == fullRoot)
    #expect(
      genericErrors(incrementalHandler).map(\.code) == genericErrors(fullHandler).map(\.code)
    )
  }

  @Test func incrementalBatchNewSiblingReferenceAndChildArrivalPatchesExistingParent() throws {
    let catalog = try makeCatalog()
    let componentsModel = SurfaceComponentsModel(components: [
      "root": ComponentModel(
        id: "root",
        type: "Container",
        properties: ["children": .array([.string("a"), .string("wrapper")])]
      ),
      "a": ComponentModel(id: "a", type: "Container", properties: [:]),
      "wrapper": ComponentModel(
        id: "wrapper",
        type: "Container",
        properties: ["child": .string("b")]
      ),
    ])
    let resolver = NodeResolver(
      surfaceID: "s1",
      catalogs: [catalog.id: catalog],
      defaultCatalogID: catalog.id,
      componentsModel: componentsModel,
      dataModel: DataModel()
    )

    let root = try #require(resolver.resolveTree())
    let wrapperBefore = try #require(root.children(for: "children").last)
    #expect(wrapperBefore.child(for: "child")?.state == .pending)

    componentsModel.addComponent(
      ComponentModel(id: "a", type: "Container", properties: ["child": .string("b")])
    )
    componentsModel.addComponent(
      ComponentModel(id: "b", type: "Text", properties: ["text": .string("Hello")])
    )

    let updatedRoot = try #require(resolver.resolveTree())
    let aAfter = try #require(updatedRoot.children(for: "children").first)
    let wrapperAfter = try #require(updatedRoot.children(for: "children").last)
    let aChild = try #require(aAfter.child(for: "child"))
    let wrapperChild = try #require(wrapperAfter.child(for: "child"))
    #expect(aChild.state == .resolved)
    #expect(wrapperChild.state == .resolved)
    #expect(wrapperChild.string(for: "text") == "Hello")
    #expect(aChild.box !== wrapperChild.box)
  }

  @Test func incrementalFormerlySharedChildUsesLiveVisitedOnTypeAndPropertyChanges() throws {
    let catalog = try makeCatalog()
    let incrementalHandler = ExpressionErrorCaptureHandler()
    let componentsModel = SurfaceComponentsModel(components: [
      "root": ComponentModel(
        id: "root",
        type: "Container",
        properties: ["children": .array([.string("p1"), .string("p2")])]
      ),
      "p1": ComponentModel(
        id: "p1",
        type: "Container",
        properties: ["children": .array([.string("shared")])]
      ),
      "p2": ComponentModel(
        id: "p2",
        type: "Container",
        properties: ["children": .array([.string("shared")])]
      ),
      "shared": ComponentModel(
        id: "shared",
        type: "Text",
        properties: ["text": .string("Initial")]
      ),
    ])
    let resolver = NodeResolver(
      surfaceID: "s1",
      catalogs: [catalog.id: catalog],
      defaultCatalogID: catalog.id,
      componentsModel: componentsModel,
      dataModel: DataModel(),
      actionHandler: incrementalHandler
    )

    let initialRoot = try #require(resolver.resolveTree())
    let p1Node = try #require(initialRoot.children(for: "children").first)
    #expect(p1Node.box.propsRevision == 0)

    componentsModel.addComponent(
      ComponentModel(id: "p2", type: "Container", properties: ["children": .array([])])
    )
    _ = try #require(resolver.resolveTree())

    componentsModel.addComponent(
      ComponentModel(
        id: "shared",
        type: "Container",
        properties: ["children": .array([.string("p2")])]
      )
    )
    let acyclicRoot = try #require(resolver.resolveTree())
    #expect(resolver.lastResolvedNodeCount == 2)
    #expect(p1Node.box.propsRevision == 1)
    #expect(genericErrors(incrementalHandler).isEmpty)

    let acyclicFullResolver = NodeResolver(
      surfaceID: "s1",
      catalogs: [catalog.id: catalog],
      defaultCatalogID: catalog.id,
      componentsModel: SurfaceComponentsModel(components: componentsModel.components),
      dataModel: DataModel()
    )
    #expect(acyclicRoot == acyclicFullResolver.resolveTree())

    componentsModel.addComponent(
      ComponentModel(
        id: "shared",
        type: "Container",
        properties: ["children": .array([.string("p1")])]
      )
    )
    let cyclicRoot = try #require(resolver.resolveTree())
    #expect(genericErrors(incrementalHandler).map(\.code) == ["CYCLIC_REFERENCE"])

    let cyclicFullHandler = ExpressionErrorCaptureHandler()
    let cyclicFullResolver = NodeResolver(
      surfaceID: "s1",
      catalogs: [catalog.id: catalog],
      defaultCatalogID: catalog.id,
      componentsModel: SurfaceComponentsModel(components: componentsModel.components),
      dataModel: DataModel(),
      actionHandler: cyclicFullHandler
    )
    #expect(cyclicRoot == cyclicFullResolver.resolveTree())
    #expect(
      genericErrors(incrementalHandler).map(\.code) == genericErrors(cyclicFullHandler).map(\.code)
    )
  }

  @Test func incrementalCycleCloserReResolvesWhenCycleBreaks() throws {
    let catalog = try makeCatalog()
    let componentsModel = SurfaceComponentsModel(components: [
      "root": ComponentModel(
        id: "root",
        type: "Container",
        properties: ["children": .array([.string("b1"), .string("b2"), .string("a")])]
      ),
      "b1": ComponentModel(
        id: "b1",
        type: "Container",
        properties: ["children": .array([.string("closer")])]
      ),
      "b2": ComponentModel(
        id: "b2",
        type: "Container",
        properties: ["children": .array([.string("closer")])]
      ),
      "a": ComponentModel(
        id: "a",
        type: "Container",
        properties: ["children": .array([.string("mid")])]
      ),
      "mid": ComponentModel(
        id: "mid",
        type: "Container",
        properties: ["children": .array([.string("closer")])]
      ),
      "closer": ComponentModel(
        id: "closer",
        type: "Container",
        properties: ["children": .array([.string("a")])]
      ),
    ])
    let resolver = NodeResolver(
      surfaceID: "s1",
      catalogs: [catalog.id: catalog],
      defaultCatalogID: catalog.id,
      componentsModel: componentsModel,
      dataModel: DataModel()
    )

    let initialRoot = try #require(resolver.resolveTree())
    let b1Initial = try #require(initialRoot.children(for: "children").first)
    let b1Closer = try #require(b1Initial.children(for: "children").first)
    let b1CloserA = try #require(b1Closer.children(for: "children").first)
    let b1CloserMid = try #require(b1CloserA.children(for: "children").first)
    #expect(b1CloserA.state == .resolved)
    #expect(b1CloserMid.children(for: "children").first?.state == .cyclic)
    let aInitial = try #require(initialRoot.children(for: "children").last)
    let aMidInitial = try #require(aInitial.children(for: "children").first)
    let aCloserInitial = try #require(aMidInitial.children(for: "children").first)
    #expect(aCloserInitial.children(for: "children").first?.state == .cyclic)

    // Breaking the cycle at `mid` while two non-cyclic parents (`b1`, `b2`) still reference
    // `closer` must re-resolve `closer` from `.cyclic` to `.resolved`.
    componentsModel.addComponent(
      ComponentModel(id: "mid", type: "Container", properties: ["children": .array([])])
    )
    let afterMidBreak = try #require(resolver.resolveTree())
    let fullAfterMidBreak = NodeResolver(
      surfaceID: "s1",
      catalogs: [catalog.id: catalog],
      defaultCatalogID: catalog.id,
      componentsModel: SurfaceComponentsModel(components: componentsModel.components),
      dataModel: DataModel()
    )
    #expect(afterMidBreak == fullAfterMidBreak.resolveTree())

    // Re-closing the cycle and then changing `a` to a leaf `Text` must also re-resolve `closer`.
    componentsModel.addComponent(
      ComponentModel(
        id: "mid",
        type: "Container",
        properties: ["children": .array([.string("closer")])]
      )
    )
    _ = try #require(resolver.resolveTree())

    componentsModel.addComponent(
      ComponentModel(id: "a", type: "Text", properties: ["text": .string("Leaf A")])
    )
    let afterTargetLeaf = try #require(resolver.resolveTree())
    let fullAfterTargetLeaf = NodeResolver(
      surfaceID: "s1",
      catalogs: [catalog.id: catalog],
      defaultCatalogID: catalog.id,
      componentsModel: SurfaceComponentsModel(components: componentsModel.components),
      dataModel: DataModel()
    )
    #expect(afterTargetLeaf == fullAfterTargetLeaf.resolveTree())
  }

  @Test func incrementalBatchSharedAncestorDisconnectAndDescendantChanges() throws {
    let catalog = try makeCatalog()
    let componentsModel = SurfaceComponentsModel(components: [
      "root": ComponentModel(
        id: "root",
        type: "Container",
        properties: ["children": .array([.string("p2"), .string("p1")])]
      ),
      "p2": ComponentModel(
        id: "p2",
        type: "Container",
        properties: ["children": .array([.string("s")])]
      ),
      "p1": ComponentModel(
        id: "p1",
        type: "Container",
        properties: ["children": .array([.string("s")])]
      ),
      "s": ComponentModel(
        id: "s",
        type: "Container",
        properties: ["children": .array([.string("leaf")])]
      ),
    ])
    let resolver = NodeResolver(
      surfaceID: "s1",
      catalogs: [catalog.id: catalog],
      defaultCatalogID: catalog.id,
      componentsModel: componentsModel,
      dataModel: DataModel()
    )

    let initialRoot = try #require(resolver.resolveTree())
    let p1Initial = try #require(initialRoot.children(for: "children").last)
    let sInitial = try #require(p1Initial.children(for: "children").first)
    #expect(sInitial.children(for: "children").first?.state == .pending)

    // Disconnecting `p2` from `s` in the same batch that `leaf` arrives must still resolve `leaf`
    // and patch `s` even though `p1` hits the cache fast path on `s`.
    componentsModel.addComponent(
      ComponentModel(id: "p2", type: "Container", properties: ["children": .array([])])
    )
    componentsModel.addComponent(
      ComponentModel(id: "leaf", type: "Text", properties: ["text": .string("Arrived")])
    )
    let afterArrival = try #require(resolver.resolveTree())
    let fullAfterArrival = NodeResolver(
      surfaceID: "s1",
      catalogs: [catalog.id: catalog],
      defaultCatalogID: catalog.id,
      componentsModel: SurfaceComponentsModel(components: componentsModel.components),
      dataModel: DataModel()
    )
    #expect(afterArrival == fullAfterArrival.resolveTree())

    // Re-share `s` under `p2`, then disconnect `p2` in the same batch that `leaf` changes type.
    componentsModel.addComponent(
      ComponentModel(id: "p2", type: "Container", properties: ["children": .array([.string("s")])])
    )
    _ = try #require(resolver.resolveTree())

    componentsModel.addComponent(
      ComponentModel(id: "p2", type: "Container", properties: ["children": .array([])])
    )
    componentsModel.addComponent(
      ComponentModel(id: "leaf", type: "Container", properties: ["children": .array([])])
    )
    let afterTypeChange = try #require(resolver.resolveTree())
    let fullAfterTypeChange = NodeResolver(
      surfaceID: "s1",
      catalogs: [catalog.id: catalog],
      defaultCatalogID: catalog.id,
      componentsModel: SurfaceComponentsModel(components: componentsModel.components),
      dataModel: DataModel()
    )
    #expect(afterTypeChange == fullAfterTypeChange.resolveTree())

    // Re-share `s` under `p2`, then disconnect `p2` in the same batch that `leaf` is removed.
    componentsModel.addComponent(
      ComponentModel(id: "p2", type: "Container", properties: ["children": .array([.string("s")])])
    )
    _ = try #require(resolver.resolveTree())

    componentsModel.addComponent(
      ComponentModel(id: "p2", type: "Container", properties: ["children": .array([])])
    )
    componentsModel.removeComponent("leaf")
    let afterRemoval = try #require(resolver.resolveTree())
    let fullAfterRemoval = NodeResolver(
      surfaceID: "s1",
      catalogs: [catalog.id: catalog],
      defaultCatalogID: catalog.id,
      componentsModel: SurfaceComponentsModel(components: componentsModel.components),
      dataModel: DataModel()
    )
    #expect(afterRemoval == fullAfterRemoval.resolveTree())
  }

  @Test func incrementalThreeParentSharedContainerDropsOneParentAndReferencesIt() throws {
    let catalog = try makeCatalog()
    let incrementalHandler = ExpressionErrorCaptureHandler()
    let componentsModel = SurfaceComponentsModel(components: [
      "root": ComponentModel(
        id: "root",
        type: "Container",
        properties: ["children": .array([.string("p1"), .string("p3"), .string("p2")])]
      ),
      "p1": ComponentModel(
        id: "p1",
        type: "Container",
        properties: ["children": .array([.string("shared")])]
      ),
      "p3": ComponentModel(
        id: "p3",
        type: "Container",
        properties: ["children": .array([.string("shared")])]
      ),
      "p2": ComponentModel(
        id: "p2",
        type: "Container",
        properties: ["children": .array([.string("shared")])]
      ),
      "shared": ComponentModel(
        id: "shared",
        type: "Container",
        properties: ["children": .array([])]
      ),
    ])
    let resolver = NodeResolver(
      surfaceID: "s1",
      catalogs: [catalog.id: catalog],
      defaultCatalogID: catalog.id,
      componentsModel: componentsModel,
      dataModel: DataModel(),
      actionHandler: incrementalHandler
    )

    _ = try #require(resolver.resolveTree())

    componentsModel.addComponent(
      ComponentModel(id: "p2", type: "Container", properties: ["children": .array([])])
    )
    _ = try #require(resolver.resolveTree())

    componentsModel.addComponent(
      ComponentModel(
        id: "shared",
        type: "Container",
        properties: ["children": .array([.string("p2")])]
      )
    )
    let updatedRoot = try #require(resolver.resolveTree())
    #expect(genericErrors(incrementalHandler).isEmpty)

    let fullResolver = NodeResolver(
      surfaceID: "s1",
      catalogs: [catalog.id: catalog],
      defaultCatalogID: catalog.id,
      componentsModel: SurfaceComponentsModel(components: componentsModel.components),
      dataModel: DataModel()
    )
    #expect(updatedRoot == fullResolver.resolveTree())
  }

  @Test func removingFirstOrSecondDuplicateSiblingDisposesRetiredBox() throws {
    let catalog = try makeCatalog()

    // Removing the first duplicate `[a, b, a]` -> `[b, a]` retires occurrence 1 (`a#2`).
    let firstModel = SurfaceComponentsModel(components: [
      "root": ComponentModel(
        id: "root",
        type: "Container",
        properties: ["children": .array([.string("a"), .string("b"), .string("a")])]
      ),
      "a": ComponentModel(id: "a", type: "Text", properties: ["text": .string("A")]),
      "b": ComponentModel(id: "b", type: "Text", properties: ["text": .string("B")]),
    ])
    let firstResolver = NodeResolver(
      surfaceID: "s1",
      catalogs: [catalog.id: catalog],
      defaultCatalogID: catalog.id,
      componentsModel: firstModel,
      dataModel: DataModel()
    )
    let initialRoot1 = try #require(firstResolver.resolveTree())
    let initialChildren1 = initialRoot1.children(for: "children")
    #expect(initialChildren1.map(\.id) == ["a", "b", "a#2"])
    let firstA1 = initialChildren1[0]
    let b1 = initialChildren1[1]
    let secondA1 = initialChildren1[2]
    #expect(firstA1.box !== secondA1.box)

    firstModel.addComponent(
      ComponentModel(
        id: "root",
        type: "Container",
        properties: ["children": .array([.string("b"), .string("a")])]
      )
    )
    let afterRemoveFirst = try #require(firstResolver.resolveTree())
    let updatedChildren1 = afterRemoveFirst.children(for: "children")
    #expect(updatedChildren1.map(\.id) == ["b", "a"])
    #expect(updatedChildren1[0].box === b1.box)
    #expect(updatedChildren1[1].box === firstA1.box)
    #expect(firstA1.box.disposeCount == 0)
    #expect(b1.box.disposeCount == 0)
    #expect(secondA1.box.disposeCount == 1)

    // Removing the second duplicate `[a, b, a]` -> `[a, b]` also disposes occurrence 1 (`a#2`).
    let secondModel = SurfaceComponentsModel(components: [
      "root": ComponentModel(
        id: "root",
        type: "Container",
        properties: ["children": .array([.string("a"), .string("b"), .string("a")])]
      ),
      "a": ComponentModel(id: "a", type: "Text", properties: ["text": .string("A")]),
      "b": ComponentModel(id: "b", type: "Text", properties: ["text": .string("B")]),
    ])
    let secondResolver = NodeResolver(
      surfaceID: "s2",
      catalogs: [catalog.id: catalog],
      defaultCatalogID: catalog.id,
      componentsModel: secondModel,
      dataModel: DataModel()
    )
    let initialRoot2 = try #require(secondResolver.resolveTree())
    let initialChildren2 = initialRoot2.children(for: "children")
    let firstA2 = initialChildren2[0]
    let b2 = initialChildren2[1]
    let secondA2 = initialChildren2[2]

    secondModel.addComponent(
      ComponentModel(
        id: "root",
        type: "Container",
        properties: ["children": .array([.string("a"), .string("b")])]
      )
    )
    let afterRemoveSecond = try #require(secondResolver.resolveTree())
    let updatedChildren2 = afterRemoveSecond.children(for: "children")
    #expect(updatedChildren2.map(\.id) == ["a", "b"])
    #expect(updatedChildren2[0].box === firstA2.box)
    #expect(updatedChildren2[1].box === b2.box)
    #expect(firstA2.box.disposeCount == 0)
    #expect(b2.box.disposeCount == 0)
    #expect(secondA2.box.disposeCount == 1)
  }

  @Test func breakingCycleDisposesRetiredCyclicPlaceholderBoxes() throws {
    let catalog = try makeCatalog()

    // Case 1: closer node drops its cyclic reference in `registerNodeDependencies`.
    let directModel = SurfaceComponentsModel(components: [
      "root": ComponentModel(
        id: "root",
        type: "Container",
        properties: ["children": .array([.string("a")])]
      ),
      "a": ComponentModel(
        id: "a",
        type: "Container",
        properties: ["children": .array([.string("root")])]
      ),
    ])
    let directResolver = NodeResolver(
      surfaceID: "s1",
      catalogs: [catalog.id: catalog],
      defaultCatalogID: catalog.id,
      componentsModel: directModel,
      dataModel: DataModel()
    )
    let root1 = try #require(directResolver.resolveTree())
    let aNode1 = try #require(root1.children(for: "children").first)
    let cyclic1 = try #require(aNode1.children(for: "children").first)
    #expect(cyclic1.state == .cyclic)
    #expect(cyclic1.box.disposeCount == 0)

    directModel.addComponent(
      ComponentModel(id: "a", type: "Container", properties: ["children": .array([])])
    )
    _ = try #require(directResolver.resolveTree())
    #expect(cyclic1.box.disposeCount == 1)

    // Case 2: ancestor subtree is pruned in `pruneSubtree`.
    let pruneModel = SurfaceComponentsModel(components: [
      "root": ComponentModel(
        id: "root",
        type: "Container",
        properties: ["children": .array([.string("a")])]
      ),
      "a": ComponentModel(
        id: "a",
        type: "Container",
        properties: ["children": .array([.string("b")])]
      ),
      "b": ComponentModel(
        id: "b",
        type: "Container",
        properties: ["children": .array([.string("a")])]
      ),
    ])
    let pruneResolver = NodeResolver(
      surfaceID: "s2",
      catalogs: [catalog.id: catalog],
      defaultCatalogID: catalog.id,
      componentsModel: pruneModel,
      dataModel: DataModel()
    )
    let root2 = try #require(pruneResolver.resolveTree())
    let aNode2 = try #require(root2.children(for: "children").first)
    let bNode2 = try #require(aNode2.children(for: "children").first)
    let cyclic2 = try #require(bNode2.children(for: "children").first)
    #expect(cyclic2.state == .cyclic)
    #expect(cyclic2.box.disposeCount == 0)

    pruneModel.addComponent(
      ComponentModel(id: "root", type: "Container", properties: ["children": .array([])])
    )
    _ = try #require(pruneResolver.resolveTree())
    #expect(cyclic2.box.disposeCount == 1)
  }

  @Test func selfCyclicNodeStaysStableOnUnrelatedUpdate() throws {
    let catalog = try makeCatalog()

    // Non-root self-cycle (`a -> a`) is not misclassified as a broken cycle closer.
    let childSelfCycleModel = SurfaceComponentsModel(components: [
      "root": ComponentModel(
        id: "root",
        type: "Container",
        properties: ["children": .array([.string("a"), .string("leaf")])]
      ),
      "a": ComponentModel(
        id: "a",
        type: "Container",
        properties: ["child": .string("a")]
      ),
      "leaf": ComponentModel(
        id: "leaf",
        type: "Text",
        properties: ["text": .object(["path": .string("/label")])]
      ),
    ])
    let childData = DataModel(initial: .object(["label": .string("Before")]))
    let childResolver = NodeResolver(
      surfaceID: "s1",
      catalogs: [catalog.id: catalog],
      defaultCatalogID: catalog.id,
      componentsModel: childSelfCycleModel,
      dataModel: childData
    )
    let root1 = try #require(childResolver.resolveTree())
    let aNode1 = try #require(root1.children(for: "children").first)
    let selfRef1 = try #require(aNode1.child(for: "child"))
    #expect(selfRef1.state == .cyclic)
    #expect(selfRef1.id == "a")

    childData.set("/label", value: .string("After"))
    let updatedRoot1 = try #require(childResolver.resolveTree())
    #expect(childResolver.lastResolvedNodeCount == 1)
    #expect(updatedRoot1.children(for: "children").last?.string(for: "text") == "After")
    #expect(aNode1.box.revision == 0)
    #expect(selfRef1.box.disposeCount == 0)

    // Root self-cycle (`root -> root`) is also stable on unrelated updates.
    let rootSelfCycleModel = SurfaceComponentsModel(components: [
      "root": ComponentModel(
        id: "root",
        type: "Container",
        properties: ["children": .array([.string("root"), .string("leaf")])]
      ),
      "leaf": ComponentModel(
        id: "leaf",
        type: "Text",
        properties: ["text": .object(["path": .string("/label")])]
      ),
    ])
    let rootData = DataModel(initial: .object(["label": .string("Before")]))
    let rootResolver = NodeResolver(
      surfaceID: "s2",
      catalogs: [catalog.id: catalog],
      defaultCatalogID: catalog.id,
      componentsModel: rootSelfCycleModel,
      dataModel: rootData
    )
    let root2 = try #require(rootResolver.resolveTree())
    let selfRef2 = try #require(root2.children(for: "children").first)
    #expect(selfRef2.state == .cyclic)
    #expect(selfRef2.id == "root")

    rootData.set("/label", value: .string("After"))
    let updatedRoot2 = try #require(rootResolver.resolveTree())
    #expect(rootResolver.lastResolvedNodeCount == 1)
    #expect(updatedRoot2.children(for: "children").last?.string(for: "text") == "After")
    #expect(root2.box.revision == 0)
    #expect(selfRef2.box.disposeCount == 0)
  }

  @Test func crossPropertyDuplicateSiblingsReceiveDeterministicDistinctIDs() throws {
    let modalSchema = try Schema(
      instance: """
        {
          "allOf": [
            { "$ref": "https://a2ui.org/schemas/v0_9_1/common.json#/$defs/ComponentCommon" },
            {
              "type": "object",
              "properties": {
                "id": { "type": "string" },
                "component": { "type": "string" },
                "trigger": {
                  "$ref": "https://a2ui.org/schemas/v0_9_1/common.json#/$defs/ComponentId"
                },
                "content": {
                  "$ref": "https://a2ui.org/schemas/v0_9_1/common.json#/$defs/ComponentId"
                }
              }
            }
          ]
        }
        """,
      remoteSchemas: A2UICommonSchema.allSchemas
    )
    let tabsSchema = try Schema(
      instance: """
        {
          "allOf": [
            { "$ref": "https://a2ui.org/schemas/v0_9_1/common.json#/$defs/ComponentCommon" },
            {
              "type": "object",
              "properties": {
                "id": { "type": "string" },
                "component": { "type": "string" },
                "tabs": {
                  "type": "array",
                  "items": {
                    "type": "object",
                    "properties": {
                      "title": {
                        "$ref": "https://a2ui.org/schemas/v0_9_1/common.json#/$defs/DynamicString"
                      },
                      "child": {
                        "$ref": "https://a2ui.org/schemas/v0_9_1/common.json#/$defs/ComponentId"
                      }
                    }
                  }
                }
              }
            }
          ]
        }
        """,
      remoteSchemas: A2UICommonSchema.allSchemas
    )
    let baseCatalog = try makeCatalog()
    let catalog = Catalog(
      id: "multi-slot",
      components: Array(baseCatalog.components.values) + [
        AnyComponentAPI(name: "Modal", schema: modalSchema),
        AnyComponentAPI(name: "Tabs", schema: tabsSchema),
      ]
    )

    let componentsModel = SurfaceComponentsModel(components: [
      "root": ComponentModel(
        id: "root",
        type: "Container",
        properties: ["children": .array([.string("modal"), .string("tabs")])]
      ),
      "modal": ComponentModel(
        id: "modal",
        type: "Modal",
        properties: ["trigger": .string("shared"), "content": .string("shared")]
      ),
      "tabs": ComponentModel(
        id: "tabs",
        type: "Tabs",
        properties: [
          "tabs": .array([
            .object(["title": .string("Tab 1"), "child": .string("shared")]),
            .object(["title": .string("Tab 2"), "child": .string("shared")]),
          ])
        ]
      ),
      "shared": ComponentModel(
        id: "shared",
        type: "Text",
        properties: ["text": .string("Initial")]
      ),
    ])
    let resolver = NodeResolver(
      surfaceID: "s1",
      catalogs: [catalog.id: catalog],
      defaultCatalogID: catalog.id,
      componentsModel: componentsModel,
      dataModel: DataModel()
    )

    let root = try #require(resolver.resolveTree())
    let modalNode = try #require(root.children(for: "children").first)
    let initialContent = try #require(modalNode.child(for: "content"))
    let initialTrigger = try #require(modalNode.child(for: "trigger"))
    // Sorted property keys resolve `content` before `trigger` deterministically.
    #expect(initialContent.id == "shared")
    #expect(initialTrigger.id == "shared#2")
    #expect(initialContent.box !== initialTrigger.box)

    let tabsNode = try #require(root.children(for: "children").last)
    let tabItems = try #require((tabsNode.properties["tabs"] as? ResolvedArray)?.elements)
    let tab0Child = try #require((tabItems[0] as? ResolvedDictionary)?["child"] as? Node)
    let tab1Child = try #require((tabItems[1] as? ResolvedDictionary)?["child"] as? Node)
    #expect(tab0Child.id == "shared")
    #expect(tab1Child.id == "shared#2")
    #expect(tab0Child.box !== tab1Child.box)

    // Re-resolving `modal` preserves deterministic `#2` assignment and node identities.
    componentsModel.addComponent(
      ComponentModel(
        id: "modal",
        type: "Modal",
        properties: [
          "trigger": .string("shared"),
          "content": .string("shared"),
          "extra": .string("changed"),
        ]
      )
    )
    let updatedRoot = try #require(resolver.resolveTree())
    let updatedModal = try #require(updatedRoot.children(for: "children").first)
    let updatedContent = try #require(updatedModal.child(for: "content"))
    let updatedTrigger = try #require(updatedModal.child(for: "trigger"))
    #expect(updatedContent.id == "shared")
    #expect(updatedTrigger.id == "shared#2")
    #expect(updatedContent.box === initialContent.box)
    #expect(updatedTrigger.box === initialTrigger.box)
  }

  @Test func delimiterCharactersInComponentIDsAreEscapedBeforeOccurrenceSuffix() throws {
    let catalog = try makeCatalog()
    let componentsModel = SurfaceComponentsModel(components: [
      "root": ComponentModel(
        id: "root",
        type: "Container",
        properties: [
          "children": .array([
            .string("a"),
            .string("a#2"),
            .string("a"),
            .string("a~12"),
            .string("x~#[]>@y"),
            .string("x~#[]>@y"),
            .string("cyc#1"),
          ])
        ]
      ),
      "a": ComponentModel(id: "a", type: "Text", properties: ["text": .string("A")]),
      "a#2": ComponentModel(id: "a#2", type: "Text", properties: ["text": .string("LiteralHash")]),
      "a~12": ComponentModel(
        id: "a~12",
        type: "Text",
        properties: ["text": .string("LiteralTilde")]
      ),
      "x~#[]>@y": ComponentModel(
        id: "x~#[]>@y",
        type: "Text",
        properties: ["text": .string("AllDelimiters")]
      ),
      "cyc#1": ComponentModel(
        id: "cyc#1",
        type: "Container",
        properties: ["children": .array([.string("cyc#1"), .string("cyc#1")])]
      ),
    ])
    let resolver = NodeResolver(
      surfaceID: "s1",
      catalogs: [catalog.id: catalog],
      defaultCatalogID: catalog.id,
      componentsModel: componentsModel,
      dataModel: DataModel()
    )

    let root = try #require(resolver.resolveTree())
    let children = root.children(for: "children")
    #expect(
      children.map(\.id) == [
        "a",
        "a~12",
        "a#2",
        "a~012",
        "x~0~1~2~3~4~5y",
        "x~0~1~2~3~4~5y#2",
        "cyc~11",
      ]
    )
    #expect(Set(children.map(\.id)).count == children.count)

    let cyclicParent = try #require(children.last)
    let cyclicChildren = cyclicParent.children(for: "children")
    #expect(cyclicChildren.allSatisfy { $0.state == .cyclic })
    #expect(cyclicChildren.map(\.id) == ["cyc~11", "cyc~11#2"])
  }

  @Test func duplicateUnknownComponentTypeEmitsOnceAndReemitsAfterFullRemoval() throws {
    let catalog = try makeCatalog()
    let handler = ExpressionErrorCaptureHandler()
    let componentsModel = SurfaceComponentsModel(components: [
      "root": ComponentModel(
        id: "root",
        type: "Container",
        properties: ["children": .array([.string("x"), .string("x")])]
      ),
      "x": ComponentModel(id: "x", type: "MissingWidget", properties: [:]),
    ])
    let resolver = NodeResolver(
      surfaceID: "s1",
      catalogs: [catalog.id: catalog],
      defaultCatalogID: catalog.id,
      componentsModel: componentsModel,
      dataModel: DataModel(),
      actionHandler: handler
    )

    let initialRoot = try #require(resolver.resolveTree())
    let initialChildren = initialRoot.children(for: "children")
    #expect(initialChildren.map(\.id) == ["x", "x#2"])
    #expect(initialChildren.allSatisfy { $0.state == .unknownType })
    #expect(genericErrors(handler).map(\.code) == ["UNKNOWN_COMPONENT_TYPE"])

    // Removing one position keeps the remaining mounted position suppressed.
    componentsModel.addComponent(
      ComponentModel(
        id: "root",
        type: "Container",
        properties: ["children": .array([.string("x")])]
      )
    )
    _ = try #require(resolver.resolveTree())
    #expect(handler.capturedErrors.count == 1)

    // Re-adding a second position while the first remained mounted does not re-emit.
    componentsModel.addComponent(
      ComponentModel(
        id: "root",
        type: "Container",
        properties: ["children": .array([.string("x"), .string("x")])]
      )
    )
    _ = try #require(resolver.resolveTree())
    #expect(handler.capturedErrors.count == 1)

    // Removing all positions clears the shared deduplication count so re-adding emits again.
    componentsModel.addComponent(
      ComponentModel(id: "root", type: "Container", properties: ["children": .array([])])
    )
    _ = try #require(resolver.resolveTree())
    #expect(handler.capturedErrors.count == 1)

    componentsModel.addComponent(
      ComponentModel(
        id: "root",
        type: "Container",
        properties: ["children": .array([.string("x")])]
      )
    )
    _ = try #require(resolver.resolveTree())
    #expect(handler.capturedErrors.count == 2)
  }

  @Test func distinctDefinitionIDPreventsCollisionBetweenStaticAndTemplateChildren() throws {
    let catalog = try makeCatalog()
    let componentsModel = SurfaceComponentsModel(components: [
      "root": ComponentModel(
        id: "root",
        type: "Container",
        properties: [
          "children": .object([
            "componentId": .string("card"),
            "path": .string("/items"),
          ])
        ]
      ),
      "card": ComponentModel(
        id: "card",
        type: "Container",
        properties: ["children": .array([.string("foo_0")])]
      ),
      "foo_0": ComponentModel(
        id: "foo_0",
        type: "Text",
        properties: ["text": .string("Static")]
      ),
      "foo": ComponentModel(
        id: "foo",
        type: "Text",
        properties: ["text": .string("Templated")]
      ),
    ])
    let dataModel = DataModel(initial: .object(["items": .array([.object([:])])]))
    let resolver = NodeResolver(
      surfaceID: "s1",
      catalogs: [catalog.id: catalog],
      defaultCatalogID: catalog.id,
      componentsModel: componentsModel,
      dataModel: dataModel
    )

    let initialRoot = try #require(resolver.resolveTree())
    let cardNode = try #require(initialRoot.children(for: "children").first)
    let staticNode = try #require(cardNode.children(for: "children").first)
    #expect(staticNode.id == "foo_0_0")
    #expect(staticNode.string(for: "text") == "Static")
    #expect(staticNode.box.disposeCount == 0)

    componentsModel.addComponent(
      ComponentModel(
        id: "card",
        type: "Container",
        properties: [
          "children": .object([
            "componentId": .string("foo"),
            "path": .string("/items"),
          ])
        ]
      )
    )
    let updatedRoot = try #require(resolver.resolveTree())
    let updatedCard = try #require(updatedRoot.children(for: "children").first)
    let templateNode = try #require(updatedCard.children(for: "children").first)
    #expect(templateNode.id == "foo_0_0")
    #expect(templateNode.string(for: "text") == "Templated")
    #expect(templateNode.box !== staticNode.box)
    #expect(staticNode.box.disposeCount == 1)
  }

  // MARK: - maxNodes Runtime Cap

  @Test func maxNodesHaltsDagBombAndEmitsErrorOnce() throws {
    let catalog = try makeCatalog()
    let handler = ExpressionErrorCaptureHandler()
    var components: [String: ComponentModel] = [
      "root": ComponentModel(
        id: "root",
        type: "Container",
        properties: [
          "children": .array([.string("L11"), .string("L11"), .string("L11"), .string("L11")])
        ]
      )
    ]
    for level in stride(from: 11, through: 2, by: -1) {
      let id = String(format: "L%02d", level)
      let next = String(format: "L%02d", level - 1)
      components[id] = ComponentModel(
        id: id,
        type: "Container",
        properties: [
          "children": .array([.string(next), .string(next), .string(next), .string(next)])
        ]
      )
    }
    components["L01"] = ComponentModel(
      id: "L01",
      type: "Container",
      properties: [
        "children": .array([.string("leaf"), .string("leaf"), .string("leaf"), .string("leaf")])
      ]
    )
    components["leaf"] = ComponentModel(
      id: "leaf",
      type: "Text",
      properties: ["text": .string("x")]
    )

    let resolver = NodeResolver(
      surfaceID: "s-dag",
      catalogs: [catalog.id: catalog],
      defaultCatalogID: catalog.id,
      componentsModel: SurfaceComponentsModel(components: components),
      dataModel: DataModel(),
      actionHandler: handler,
      maxNodes: 25
    )

    let root = try #require(resolver.resolveTree())
    #expect(root.id == "root")
    #expect(resolver.activeNodeCount == 25)
    #expect(genericErrors(handler).map(\.code) == ["MAX_NODES_EXCEEDED"])
  }

  @Test func maxNodesCapsDynamicTemplateAndRecoversAfterShrinking() throws {
    let catalog = try makeCatalog()
    let handler = ExpressionErrorCaptureHandler()
    let componentsModel = SurfaceComponentsModel(components: [
      "root": ComponentModel(
        id: "root",
        type: "Container",
        properties: [
          "children": .object([
            "componentId": .string("item"),
            "path": .string("/items"),
          ])
        ]
      ),
      "item": ComponentModel(
        id: "item",
        type: "Text",
        properties: ["text": .object(["path": .string("label")])]
      ),
    ])
    let dataModel = DataModel()
    dataModel.set(
      "/items",
      value: .array((0..<20).map { .object(["label": .string("item \($0)")]) })
    )

    let resolver = NodeResolver(
      surfaceID: "s-template-cap",
      catalogs: [catalog.id: catalog],
      defaultCatalogID: catalog.id,
      componentsModel: componentsModel,
      dataModel: dataModel,
      actionHandler: handler,
      maxNodes: 5
    )

    let root = try #require(resolver.resolveTree())
    #expect(resolver.activeNodeCount == 5)
    #expect(root.children(for: "children").count == 4)
    #expect(genericErrors(handler).map(\.code) == ["MAX_NODES_EXCEEDED"])

    // Updating while still at cap does not re-emit MAX_NODES_EXCEEDED.
    dataModel.set(
      "/items",
      value: .array((0..<15).map { .object(["label": .string("item \($0)")]) })
    )
    _ = try #require(resolver.resolveTree())
    #expect(resolver.activeNodeCount == 5)
    #expect(genericErrors(handler).map(\.code) == ["MAX_NODES_EXCEEDED"])

    // Shrinking below maxNodes resets the episode.
    dataModel.set(
      "/items",
      value: .array((0..<2).map { .object(["label": .string("item \($0)")]) })
    )
    let shrunkRoot = try #require(resolver.resolveTree())
    #expect(resolver.activeNodeCount == 3)
    #expect(shrunkRoot.children(for: "children").count == 2)

    // Growing past maxNodes again emits MAX_NODES_EXCEEDED once for the new episode.
    dataModel.set(
      "/items",
      value: .array((0..<10).map { .object(["label": .string("item \($0)")]) })
    )
    let regrownRoot = try #require(resolver.resolveTree())
    #expect(resolver.activeNodeCount == 5)
    #expect(regrownRoot.children(for: "children").count == 4)
    #expect(genericErrors(handler).map(\.code) == ["MAX_NODES_EXCEEDED", "MAX_NODES_EXCEEDED"])
  }

  @Test func maxNodesAllowsReplacingChildAtCap() throws {
    let catalog = try makeCatalog()
    let handler = ExpressionErrorCaptureHandler()
    let componentsModel = SurfaceComponentsModel(components: [
      "root": ComponentModel(
        id: "root",
        type: "Container",
        properties: ["child": .string("a")]
      ),
      "a": ComponentModel(id: "a", type: "Text", properties: ["text": .string("A")]),
      "b": ComponentModel(id: "b", type: "Text", properties: ["text": .string("B")]),
    ])

    let resolver = NodeResolver(
      surfaceID: "s-replace",
      catalogs: [catalog.id: catalog],
      defaultCatalogID: catalog.id,
      componentsModel: componentsModel,
      dataModel: DataModel(),
      actionHandler: handler,
      maxNodes: 2
    )

    let root = try #require(resolver.resolveTree())
    #expect(resolver.activeNodeCount == 2)
    #expect(root.child(for: "child")?.id == "a")

    componentsModel.addComponent(
      ComponentModel(
        id: "root",
        type: "Container",
        properties: ["child": .string("b")]
      )
    )
    let updatedRoot = try #require(resolver.resolveTree())
    #expect(resolver.activeNodeCount == 2)
    #expect(updatedRoot.child(for: "child")?.id == "b")
    #expect(genericErrors(handler).isEmpty)
  }

  @Test func maxNodesAllowsUpgradingPendingPlaceholderAtCap() throws {
    let catalog = try makeCatalog()
    let handler = ExpressionErrorCaptureHandler()
    let componentsModel = SurfaceComponentsModel(components: [
      "root": ComponentModel(
        id: "root",
        type: "Container",
        properties: ["child": .string("late")]
      )
    ])

    let resolver = NodeResolver(
      surfaceID: "s-upgrade",
      catalogs: [catalog.id: catalog],
      defaultCatalogID: catalog.id,
      componentsModel: componentsModel,
      dataModel: DataModel(),
      actionHandler: handler,
      maxNodes: 2
    )

    let root = try #require(resolver.resolveTree())
    #expect(resolver.activeNodeCount == 2)
    #expect(root.child(for: "child")?.state == .pending)

    componentsModel.addComponent(
      ComponentModel(id: "late", type: "Text", properties: ["text": .string("Arrived")])
    )
    let updatedRoot = try #require(resolver.resolveTree())
    #expect(resolver.activeNodeCount == 2)
    #expect(updatedRoot.child(for: "child")?.state == .resolved)
    #expect(updatedRoot.child(for: "child")?.string(for: "text") == "Arrived")
    #expect(genericErrors(handler).isEmpty)
  }

  @Test func maxNodesPrependAtCapPreservesExistingTrailingChildren() throws {
    let catalog = try makeCatalog()
    let handler = ExpressionErrorCaptureHandler()
    let componentsModel = SurfaceComponentsModel(components: [
      "root": ComponentModel(
        id: "root",
        type: "Container",
        properties: ["children": .array([.string("a"), .string("b")])]
      ),
      "a": ComponentModel(id: "a", type: "Text", properties: ["text": .string("A")]),
      "b": ComponentModel(id: "b", type: "Text", properties: ["text": .string("B")]),
      "new1": ComponentModel(id: "new1", type: "Text", properties: ["text": .string("N1")]),
      "new2": ComponentModel(id: "new2", type: "Text", properties: ["text": .string("N2")]),
      "new3": ComponentModel(id: "new3", type: "Text", properties: ["text": .string("N3")]),
    ])

    let resolver = NodeResolver(
      surfaceID: "s-prepend",
      catalogs: [catalog.id: catalog],
      defaultCatalogID: catalog.id,
      componentsModel: componentsModel,
      dataModel: DataModel(),
      actionHandler: handler,
      maxNodes: 3
    )

    let root = try #require(resolver.resolveTree())
    #expect(resolver.activeNodeCount == 3)
    #expect(root.children(for: "children").map(\.id) == ["a", "b"])

    componentsModel.addComponent(
      ComponentModel(
        id: "root",
        type: "Container",
        properties: [
          "children": .array([
            .string("new1"), .string("new2"), .string("a"), .string("b"), .string("new3"),
          ])
        ]
      )
    )
    let updatedRoot = try #require(resolver.resolveTree())
    #expect(resolver.activeNodeCount == 3)
    #expect(updatedRoot.children(for: "children").map(\.id) == ["a", "b"])
    #expect(genericErrors(handler).map(\.code) == ["MAX_NODES_EXCEEDED"])
  }

  @Test func maxNodesOmitsCappedSingleAndNestedRefsCleanly() throws {
    let tabsSchema = try Schema(
      instance: """
        {
          "type": "object",
          "properties": {
            "id": { "type": "string" },
            "component": { "type": "string" },
            "header": {
              "$ref": "https://a2ui.org/schemas/v0_9_1/common.json#/$defs/ComponentId"
            },
            "tabs": {
              "type": "array",
              "items": {
                "type": "object",
                "properties": {
                  "title": { "type": "string" },
                  "child": {
                    "$ref": "https://a2ui.org/schemas/v0_9_1/common.json#/$defs/ComponentId"
                  }
                }
              }
            }
          }
        }
        """,
      remoteSchemas: A2UICommonSchema.allSchemas
    )
    let textSchema = try Schema(
      instance: """
        {
          "type": "object",
          "properties": {
            "id": { "type": "string" },
            "component": { "type": "string" },
            "text": {
              "$ref": "https://a2ui.org/schemas/v0_9_1/common.json#/$defs/DynamicString"
            }
          }
        }
        """,
      remoteSchemas: A2UICommonSchema.allSchemas
    )
    let catalog = Catalog(
      id: "tabs-test",
      components: [
        AnyComponentAPI(name: "Tabs", schema: tabsSchema),
        AnyComponentAPI(name: "Text", schema: textSchema),
      ]
    )
    let handler = ExpressionErrorCaptureHandler()
    let componentsModel = SurfaceComponentsModel(components: [
      "root": ComponentModel(
        id: "root",
        type: "Tabs",
        properties: [
          "header": .string("hdr"),
          "tabs": .array([
            .object(["title": .string("First"), "child": .string("t1")]),
            .object(["title": .string("Second"), "child": .string("t2")]),
          ]),
        ]
      ),
      "hdr": ComponentModel(id: "hdr", type: "Text", properties: ["text": .string("Header")]),
      "t1": ComponentModel(id: "t1", type: "Text", properties: ["text": .string("Tab 1")]),
      "t2": ComponentModel(id: "t2", type: "Text", properties: ["text": .string("Tab 2")]),
    ])

    // Cap at 2 nodes: root + header ("hdr" sorts before "tabs"). Both tab children are capped.
    let resolver = NodeResolver(
      surfaceID: "s-nested",
      catalogs: [catalog.id: catalog],
      defaultCatalogID: catalog.id,
      componentsModel: componentsModel,
      dataModel: DataModel(),
      actionHandler: handler,
      maxNodes: 2
    )

    let root = try #require(resolver.resolveTree())
    #expect(resolver.activeNodeCount == 2)
    #expect(root.child(for: "header")?.id == "hdr")
    let resolvedTabs = try #require(root.array(for: "tabs"))
    #expect(resolvedTabs.count == 2)
    for item in resolvedTabs {
      let tabDictionary = try #require(item as? ResolvedDictionary)
      #expect(tabDictionary["child"] == nil)
      #expect(tabDictionary.string(for: "child") == nil)
    }
    #expect(genericErrors(handler).map(\.code) == ["MAX_NODES_EXCEEDED"])

    // Cap at 1 node: root only. Single-child "header" ref must be omitted cleanly without leaking
    // the raw component ID string.
    let singleCapHandler = ExpressionErrorCaptureHandler()
    let singleCapResolver = NodeResolver(
      surfaceID: "s-single",
      catalogs: [catalog.id: catalog],
      defaultCatalogID: catalog.id,
      componentsModel: componentsModel,
      dataModel: DataModel(),
      actionHandler: singleCapHandler,
      maxNodes: 1
    )
    let cappedRoot = try #require(singleCapResolver.resolveTree())
    #expect(singleCapResolver.activeNodeCount == 1)
    #expect(cappedRoot.child(for: "header") == nil)
    #expect(cappedRoot.string(for: "header") == nil)
    #expect(genericErrors(singleCapHandler).map(\.code) == ["MAX_NODES_EXCEEDED"])
  }

  @Test func cyclicPlaceholdersCountTowardMaxNodesAndAreCappedCleanly() throws {
    let catalog = try makeCatalog()
    let handler = ExpressionErrorCaptureHandler()
    let componentsModel = SurfaceComponentsModel(components: [
      "root": ComponentModel(
        id: "root",
        type: "Container",
        properties: ["children": .array([.string("a")])]
      ),
      "a": ComponentModel(
        id: "a",
        type: "Container",
        properties: ["children": .array([.string("a"), .string("a"), .string("a")])]
      ),
    ])

    // Cap at 3 nodes: root + a + first cyclic placeholder; subsequent cyclic placeholders are capped.
    let resolver = NodeResolver(
      surfaceID: "s-cyclic-cap",
      catalogs: [catalog.id: catalog],
      defaultCatalogID: catalog.id,
      componentsModel: componentsModel,
      dataModel: DataModel(),
      actionHandler: handler,
      maxNodes: 3
    )

    let rootNode = try #require(resolver.resolveTree())
    #expect(resolver.activeNodeCount == 3)
    let aNode = try #require(rootNode.children(for: "children").first)
    let cyclicChildren = aNode.children(for: "children")
    #expect(cyclicChildren.count == 1)
    #expect(cyclicChildren.first?.state == .cyclic)
    #expect(genericErrors(handler).map(\.code) == ["CYCLIC_REFERENCE", "MAX_NODES_EXCEEDED"])

    // Retiring the cyclic children drops activeNodeCount below maxNodes and resets the episode.
    componentsModel.addComponent(
      ComponentModel(
        id: "a",
        type: "Container",
        properties: ["children": .array([])]
      )
    )
    let recoveredRoot = try #require(resolver.resolveTree())
    let recoveredA = try #require(recoveredRoot.children(for: "children").first)
    #expect(recoveredA.children(for: "children").isEmpty)
    #expect(resolver.activeNodeCount == 2)
  }

  @Test func maxNodesRecoversTruncatedSiblingWhenListShrinks() throws {
    let catalog = try makeCatalog()
    let componentsModel = SurfaceComponentsModel(components: [
      "row": ComponentModel(
        id: "row",
        type: "Text",
        properties: ["text": .object(["path": .string("v")])]
      ),
      "footer": ComponentModel(
        id: "footer",
        type: "Text",
        properties: ["text": .string("footer")]
      ),
      "rows": ComponentModel(
        id: "rows",
        type: "Container",
        properties: [
          "children": .object([
            "componentId": .string("row"),
            "path": .string("/rows"),
          ])
        ]
      ),
      "root": ComponentModel(
        id: "root",
        type: "Container",
        properties: ["children": .array([.string("rows"), .string("footer")])]
      ),
    ])
    let dataModel = DataModel()
    dataModel.set(
      "/rows",
      value: .array((0..<20).map { .object(["v": .string("r\($0)")]) })
    )

    let resolver = NodeResolver(
      surfaceID: "s-rows-footer",
      catalogs: [catalog.id: catalog],
      defaultCatalogID: catalog.id,
      componentsModel: componentsModel,
      dataModel: dataModel,
      maxNodes: 8
    )

    let initialRoot = try #require(resolver.resolveTree())
    #expect(resolver.activeNodeCount == 8)
    #expect(initialRoot.children(for: "children").map(\.id) == ["rows"])

    // Shrink /rows so footer fits again; root must recover parity with a fresh resolver.
    dataModel.set(
      "/rows",
      value: .array((0..<3).map { .object(["v": .string("r\($0)")]) })
    )
    let recoveredRoot = try #require(resolver.resolveTree())
    let fresh = NodeResolver(
      surfaceID: "s-rows-footer-fresh",
      catalogs: [catalog.id: catalog],
      defaultCatalogID: catalog.id,
      componentsModel: componentsModel,
      dataModel: dataModel,
      maxNodes: 8
    )
    let freshRoot = try #require(fresh.resolveTree())
    #expect(resolver.activeNodeCount == fresh.activeNodeCount)
    #expect(resolver.activeNodeCount == 6)
    #expect(recoveredRoot.children(for: "children").map(\.id) == ["rows", "footer"])
    #expect(
      recoveredRoot.children(for: "children").map(\.id)
        == freshRoot.children(for: "children").map(\.id)
    )
  }

  @Test func maxNodesRecoversMovedChildBetweenParentsAtCapAndResetsEpisode() throws {
    let catalog = try makeCatalog()
    let handler = ExpressionErrorCaptureHandler()
    let componentsModel = SurfaceComponentsModel(components: [
      "c1": ComponentModel(id: "c1", type: "Text", properties: ["text": .string("moved")]),
      "A": ComponentModel(
        id: "A",
        type: "Container",
        properties: ["children": .array([.string("c1")])]
      ),
      "B": ComponentModel(
        id: "B",
        type: "Container",
        properties: ["children": .array([])]
      ),
      "root": ComponentModel(
        id: "root",
        type: "Container",
        properties: ["children": .array([.string("A"), .string("B")])]
      ),
    ])

    let resolver = NodeResolver(
      surfaceID: "s-move-at-cap",
      catalogs: [catalog.id: catalog],
      defaultCatalogID: catalog.id,
      componentsModel: componentsModel,
      dataModel: DataModel(),
      actionHandler: handler,
      maxNodes: 4
    )

    _ = try #require(resolver.resolveTree())
    #expect(resolver.activeNodeCount == 4)
    #expect(genericErrors(handler).isEmpty)

    // Move c1 from A to B with B updated first while at cap=4.
    componentsModel.addComponent(
      ComponentModel(
        id: "B",
        type: "Container",
        properties: ["children": .array([.string("c1")])]
      )
    )
    _ = try #require(resolver.resolveTree())
    #expect(genericErrors(handler).map(\.code) == ["MAX_NODES_EXCEEDED"])

    componentsModel.addComponent(
      ComponentModel(
        id: "A",
        type: "Container",
        properties: ["children": .array([])]
      )
    )
    let recoveredRoot = try #require(resolver.resolveTree())

    let fresh = NodeResolver(
      surfaceID: "s-move-at-cap-fresh",
      catalogs: [catalog.id: catalog],
      defaultCatalogID: catalog.id,
      componentsModel: componentsModel,
      dataModel: DataModel(),
      maxNodes: 4
    )
    let freshRoot = try #require(fresh.resolveTree())
    #expect(resolver.activeNodeCount == fresh.activeNodeCount)
    #expect(resolver.activeNodeCount == 4)
    let rootChildren = recoveredRoot.children(for: "children")
    let freshChildren = freshRoot.children(for: "children")
    #expect(rootChildren.count == 2)
    #expect(rootChildren[0].children(for: "children").map(\.id) == [])
    #expect(rootChildren[1].children(for: "children").map(\.id) == ["c1"])
    #expect(
      rootChildren[1].children(for: "children").map(\.id)
        == freshChildren[1].children(for: "children").map(\.id)
    )

    // Recovery to exact cap (nothing truncated) resets the episode flag so a new overflow reports.
    let errorsBefore = genericErrors(handler).filter { $0.code == "MAX_NODES_EXCEEDED" }.count
    componentsModel.addComponent(
      ComponentModel(id: "c2", type: "Text", properties: ["text": .string("extra")])
    )
    componentsModel.addComponent(
      ComponentModel(
        id: "A",
        type: "Container",
        properties: ["children": .array([.string("c2")])]
      )
    )
    _ = try #require(resolver.resolveTree())
    let errorsAfter = genericErrors(handler).filter { $0.code == "MAX_NODES_EXCEEDED" }.count
    #expect(errorsAfter == errorsBefore + 1)
  }

  @Test func maxNodesReplacesStaleChildrenWithContainerBelowCapWithoutSpuriousError() throws {
    let catalog = try makeCatalog()
    let handler = ExpressionErrorCaptureHandler()
    let componentsModel = SurfaceComponentsModel(components: [
      "old_a": ComponentModel(id: "old_a", type: "Text", properties: ["text": .string("old a")]),
      "old_b": ComponentModel(id: "old_b", type: "Text", properties: ["text": .string("old b")]),
      "x1": ComponentModel(id: "x1", type: "Text", properties: ["text": .string("x1")]),
      "x2": ComponentModel(id: "x2", type: "Text", properties: ["text": .string("x2")]),
      "x": ComponentModel(
        id: "x",
        type: "Container",
        properties: ["children": .array([.string("x1"), .string("x2")])]
      ),
      "root": ComponentModel(
        id: "root",
        type: "Container",
        properties: ["children": .array([.string("old_a"), .string("old_b")])]
      ),
    ])

    let resolver = NodeResolver(
      surfaceID: "s-container-swap",
      catalogs: [catalog.id: catalog],
      defaultCatalogID: catalog.id,
      componentsModel: componentsModel,
      dataModel: DataModel(),
      actionHandler: handler,
      maxNodes: 4
    )

    _ = try #require(resolver.resolveTree())
    #expect(resolver.activeNodeCount == 3)
    #expect(genericErrors(handler).isEmpty)

    // Replace [old_a, old_b] with [x] where x -> [x1, x2] (final active count == 4 == maxNodes).
    // Deferred MAX_NODES_EXCEEDED dispatch + post-recovery must avoid any spurious error.
    componentsModel.addComponent(
      ComponentModel(
        id: "root",
        type: "Container",
        properties: ["children": .array([.string("x")])]
      )
    )
    let updatedRoot = try #require(resolver.resolveTree())
    #expect(resolver.activeNodeCount == 4)
    let rootChildren = updatedRoot.children(for: "children")
    #expect(rootChildren.map(\.id) == ["x"])
    #expect(rootChildren[0].children(for: "children").map(\.id) == ["x1", "x2"])
    #expect(genericErrors(handler).filter { $0.code == "MAX_NODES_EXCEEDED" }.isEmpty)
  }

  @Test func maxNodesResetsEpisodeAtExactCapWithoutOmissions() throws {
    let catalog = try makeCatalog()
    let handler = ExpressionErrorCaptureHandler()
    let componentsModel = SurfaceComponentsModel(components: [
      "row": ComponentModel(
        id: "row",
        type: "Text",
        properties: ["text": .object(["path": .string("v")])]
      ),
      "root": ComponentModel(
        id: "root",
        type: "Container",
        properties: [
          "children": .object([
            "componentId": .string("row"),
            "path": .string("/rows"),
          ])
        ]
      ),
    ])
    let dataModel = DataModel()

    let resolver = NodeResolver(
      surfaceID: "s-exact-cap-reset",
      catalogs: [catalog.id: catalog],
      defaultCatalogID: catalog.id,
      componentsModel: componentsModel,
      dataModel: dataModel,
      actionHandler: handler,
      maxNodes: 6
    )

    for count in [8, 9, 7, 10] {
      dataModel.set(
        "/rows",
        value: .array((0..<count).map { .object(["v": .string("r-\($0)")]) })
      )
      _ = try #require(resolver.resolveTree())
    }
    #expect(resolver.activeNodeCount == 6)
    #expect(genericErrors(handler).map(\.code) == ["MAX_NODES_EXCEEDED"])

    // Recover to exact cap (root + 5 rows = 6) with nothing omitted -> episode resets.
    dataModel.set(
      "/rows",
      value: .array((0..<5).map { .object(["v": .string("r-\($0)")]) })
    )
    _ = try #require(resolver.resolveTree())
    #expect(resolver.activeNodeCount == 6)

    // Exceeding cap again emits a fresh MAX_NODES_EXCEEDED for the new episode.
    dataModel.set(
      "/rows",
      value: .array((0..<8).map { .object(["v": .string("r-\($0)")]) })
    )
    _ = try #require(resolver.resolveTree())
    #expect(genericErrors(handler).map(\.code) == ["MAX_NODES_EXCEEDED", "MAX_NODES_EXCEEDED"])
  }

  @Test func largeTemplateBeforeAnotherActiveChildPropertyBreaksEarlyAtCap() throws {
    let layoutSchema = try Schema(
      instance: """
        {
          "allOf": [
            { "$ref": "https://a2ui.org/schemas/v0_9_1/common.json#/$defs/ComponentCommon" },
            {
              "type": "object",
              "properties": {
                "id": { "type": "string" },
                "component": { "type": "string" },
                "a_rows": {
                  "$ref": "https://a2ui.org/schemas/v0_9_1/common.json#/$defs/ChildList"
                },
                "z_footer": {
                  "$ref": "https://a2ui.org/schemas/v0_9_1/common.json#/$defs/ComponentId"
                }
              }
            }
          ]
        }
        """,
      remoteSchemas: A2UICommonSchema.allSchemas
    )
    let baseCatalog = try makeCatalog()
    let catalog = Catalog(
      id: "template-before-footer",
      components: Array(baseCatalog.components.values) + [
        AnyComponentAPI(name: "Layout", schema: layoutSchema)
      ]
    )
    let handler = ExpressionErrorCaptureHandler()
    let dataModel = DataModel(initial: [
      "rows": .array((0..<5).map { .object(["v": .string("r-\($0)")]) })
    ])
    let componentsModel = SurfaceComponentsModel(components: [
      "root": ComponentModel(
        id: "root",
        type: "Layout",
        properties: [
          "a_rows": .object(["path": .string("/rows"), "componentId": .string("row")]),
          "z_footer": .string("footer"),
        ]
      ),
      "row": ComponentModel(
        id: "row",
        type: "Text",
        properties: ["text": .object(["path": .string("v")])]
      ),
      "footer": ComponentModel(
        id: "footer",
        type: "Text",
        properties: ["text": .string("Footer")]
      ),
    ])

    let resolver = NodeResolver(
      surfaceID: "s-template-before-footer",
      catalogs: [catalog.id: catalog],
      defaultCatalogID: catalog.id,
      componentsModel: componentsModel,
      dataModel: dataModel,
      actionHandler: handler,
      maxNodes: 8
    )

    let initialRoot = try #require(resolver.resolveTree())
    #expect(initialRoot.children(for: "a_rows").count == 5)
    #expect(initialRoot.child(for: "z_footer")?.id == "footer")
    #expect(resolver.activeNodeCount == 7)

    // Expand a_rows well past maxNodes while z_footer remains active after it.
    dataModel.set(
      "/rows",
      value: .array((0..<1000).map { .object(["v": .string("r-\($0)")]) })
    )
    let cappedRoot = try #require(resolver.resolveTree())
    #expect(resolver.activeNodeCount == 8)
    #expect(cappedRoot.children(for: "a_rows").count == 6)
    #expect(cappedRoot.child(for: "z_footer")?.id == "footer")
    #expect(genericErrors(handler).map(\.code) == ["MAX_NODES_EXCEEDED"])
  }

  @Test func truncatedParentTransitioningToPendingResetsNodeLimitEpisode() throws {
    let catalog = try makeCatalog()
    let handler = ExpressionErrorCaptureHandler()
    let componentsModel = SurfaceComponentsModel(components: [
      "root": ComponentModel(
        id: "root",
        type: "Container",
        properties: ["children": .array([.string("A"), .string("B")])]
      ),
      "A": ComponentModel(
        id: "A",
        type: "Container",
        properties: ["children": .array([.string("a1")])]
      ),
      "B": ComponentModel(
        id: "B",
        type: "Container",
        properties: ["children": .array([.string("b1")])]
      ),
      "a1": ComponentModel(id: "a1", type: "Text", properties: ["text": .string("a1")]),
      "b1": ComponentModel(id: "b1", type: "Text", properties: ["text": .string("b1")]),
      "a2": ComponentModel(id: "a2", type: "Text", properties: ["text": .string("a2")]),
    ])

    let resolver = NodeResolver(
      surfaceID: "s-pending-reset",
      catalogs: [catalog.id: catalog],
      defaultCatalogID: catalog.id,
      componentsModel: componentsModel,
      dataModel: DataModel(),
      actionHandler: handler,
      maxNodes: 4
    )

    // Initial resolve: root, A, a1, B (4 nodes) -> B's child b1 is truncated.
    _ = try #require(resolver.resolveTree())
    #expect(resolver.activeNodeCount == 4)
    #expect(genericErrors(handler).map(\.code) == ["MAX_NODES_EXCEEDED"])

    // Delete B's definition while root still references it -> B becomes .pending,
    // clearing truncatedParentKeys even while activeNodeCount remains == maxNodes (4).
    componentsModel.removeComponent("B")
    let afterDelete = try #require(resolver.resolveTree())
    #expect(afterDelete.children(for: "children").last?.state == .pending)
    #expect(resolver.activeNodeCount == 4)

    // A subsequent overflow must report a fresh MAX_NODES_EXCEEDED for the new episode.
    componentsModel.addComponent(
      ComponentModel(
        id: "A",
        type: "Container",
        properties: ["children": .array([.string("a1"), .string("a2")])]
      )
    )
    _ = try #require(resolver.resolveTree())
    #expect(genericErrors(handler).map(\.code) == ["MAX_NODES_EXCEEDED", "MAX_NODES_EXCEEDED"])
  }

  @Test func partialCapacityRecoveryFollowsInsertionOrderAcrossTruncatedParents() throws {
    let catalog = try makeCatalog()
    let componentsModel = SurfaceComponentsModel(components: [
      "root": ComponentModel(
        id: "root",
        type: "Container",
        properties: ["children": .array([.string("A"), .string("B"), .string("C")])]
      ),
      "A": ComponentModel(
        id: "A",
        type: "Container",
        properties: ["children": .array([.string("a1")])]
      ),
      "B": ComponentModel(
        id: "B",
        type: "Container",
        properties: ["children": .array([])]
      ),
      "C": ComponentModel(
        id: "C",
        type: "Container",
        properties: ["children": .array([])]
      ),
      "a1": ComponentModel(id: "a1", type: "Text", properties: ["text": .string("a1")]),
      "b1": ComponentModel(id: "b1", type: "Text", properties: ["text": .string("b1")]),
      "c1": ComponentModel(id: "c1", type: "Text", properties: ["text": .string("c1")]),
    ])

    let resolver = NodeResolver(
      surfaceID: "s-multi-parent-order",
      catalogs: [catalog.id: catalog],
      defaultCatalogID: catalog.id,
      componentsModel: componentsModel,
      dataModel: DataModel(),
      maxNodes: 5
    )

    // Initial resolve fills exact cap: root, A, a1, B, C (5 nodes).
    _ = try #require(resolver.resolveTree())
    #expect(resolver.activeNodeCount == 5)

    // Truncate B first, then C second, so truncatedParentKeys records [B, C].
    componentsModel.addComponent(
      ComponentModel(id: "B", type: "Container", properties: ["children": .array([.string("b1")])])
    )
    _ = try #require(resolver.resolveTree())
    componentsModel.addComponent(
      ComponentModel(id: "C", type: "Container", properties: ["children": .array([.string("c1")])])
    )
    let truncatedRoot = try #require(resolver.resolveTree())
    #expect(resolver.activeNodeCount == 5)
    let truncatedChildren = truncatedRoot.children(for: "children")
    #expect(truncatedChildren.count == 3)
    #expect(truncatedChildren[1].children(for: "children").isEmpty)
    #expect(truncatedChildren[2].children(for: "children").isEmpty)

    // Free exactly 1 slot by clearing A's children -> B must recover its child before C.
    componentsModel.addComponent(
      ComponentModel(id: "A", type: "Container", properties: ["children": .array([])])
    )
    let recoveredRoot = try #require(resolver.resolveTree())
    #expect(resolver.activeNodeCount == 5)
    let recoveredChildren = recoveredRoot.children(for: "children")
    #expect(recoveredChildren[0].children(for: "children").isEmpty)
    #expect(recoveredChildren[1].children(for: "children").map(\.id) == ["b1"])
    #expect(recoveredChildren[2].children(for: "children").isEmpty)
  }

  @Test func largeStaticChildListBeforeAnotherActiveChildPropertyBreaksEarlyAtCap() throws {
    let layoutSchema = try Schema(
      instance: """
        {
          "allOf": [
            { "$ref": "https://a2ui.org/schemas/v0_9_1/common.json#/$defs/ComponentCommon" },
            {
              "type": "object",
              "properties": {
                "id": { "type": "string" },
                "component": { "type": "string" },
                "a_children": {
                  "$ref": "https://a2ui.org/schemas/v0_9_1/common.json#/$defs/ChildList"
                },
                "z_footer": {
                  "$ref": "https://a2ui.org/schemas/v0_9_1/common.json#/$defs/ComponentId"
                }
              }
            }
          ]
        }
        """,
      remoteSchemas: A2UICommonSchema.allSchemas
    )
    let baseCatalog = try makeCatalog()
    let catalog = Catalog(
      id: "static-before-footer",
      components: Array(baseCatalog.components.values) + [
        AnyComponentAPI(name: "Layout", schema: layoutSchema)
      ]
    )
    let handler = ExpressionErrorCaptureHandler()
    let componentsModel = SurfaceComponentsModel(components: [
      "root": ComponentModel(
        id: "root",
        type: "Layout",
        properties: [
          "a_children": .array([.string("item0"), .string("item1")]),
          "z_footer": .string("footer"),
        ]
      ),
      "item0": ComponentModel(id: "item0", type: "Text", properties: ["text": .string("0")]),
      "item1": ComponentModel(id: "item1", type: "Text", properties: ["text": .string("1")]),
      "item2": ComponentModel(id: "item2", type: "Text", properties: ["text": .string("2")]),
      "footer": ComponentModel(
        id: "footer",
        type: "Text",
        properties: ["text": .string("Footer")]
      ),
    ])

    let resolver = NodeResolver(
      surfaceID: "s-static-before-footer",
      catalogs: [catalog.id: catalog],
      defaultCatalogID: catalog.id,
      componentsModel: componentsModel,
      dataModel: DataModel(),
      actionHandler: handler,
      maxNodes: 6
    )

    let initialRoot = try #require(resolver.resolveTree())
    #expect(initialRoot.children(for: "a_children").count == 2)
    #expect(initialRoot.child(for: "z_footer")?.id == "footer")
    #expect(resolver.activeNodeCount == 4)

    // Update a_children to a large static list while z_footer remains active after it.
    let largeList: [JSONValue] =
      [.string("item0"), .string("item1")]
      + Array(repeating: JSONValue.string("item2"), count: 1_000)
    componentsModel.addComponent(
      ComponentModel(
        id: "root",
        type: "Layout",
        properties: [
          "a_children": .array(largeList),
          "z_footer": .string("footer"),
        ]
      )
    )

    let cappedRoot = try #require(resolver.resolveTree())
    #expect(resolver.activeNodeCount == 6)
    #expect(cappedRoot.children(for: "a_children").count == 4)
    #expect(cappedRoot.child(for: "z_footer")?.id == "footer")
    #expect(genericErrors(handler).map(\.code) == ["MAX_NODES_EXCEEDED"])
  }
}

@MainActor
private final class ObservationCounterBox {
  private(set) var count = 0

  nonisolated func increment() {
    MainActor.assumeIsolated {
      count += 1
    }
  }
}

private func genericErrors(_ handler: ExpressionErrorCaptureHandler) -> [GenericError] {
  handler.capturedErrors.compactMap { error in
    guard case .generic(let genericError) = error else { return nil }
    return genericError
  }
}

private final class ExpressionErrorCaptureHandler: ActionHandling, @unchecked Sendable {
  var capturedActions: [ResolvedAction] = []
  var capturedErrors: [RendererError] = []

  func handle(action: ResolvedAction, from surfaceID: String) {
    capturedActions.append(action)
  }

  func handle(error: RendererError, from surfaceID: String) {
    capturedErrors.append(error)
  }
}

private struct NonNegativeStringFunction: FunctionImplementation {
  let api = FunctionAPI(
    name: "nonNegative",
    returnType: .string,
    schema: try! Schema(instance: "{\"type\": \"object\"}")
  )

  @MainActor
  func evaluate(arguments: [String: JSONValue], context: DataContext) throws -> JSONValue {
    let val = arguments["value"]?.intValue ?? 0
    if val < 0 {
      throw FunctionError.executionFailed(
        name: "nonNegative", message: "Value must be non-negative")
    }
    return .string("\(val)")
  }
}

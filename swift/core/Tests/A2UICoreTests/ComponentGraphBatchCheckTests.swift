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
import OrderedCollections
import OrderedJSON
import Testing

/// Checks that ``MessageProcessor``, which checks an `updateComponents` batch under a relaxed
/// config against what the batch changes, accepts and rejects the batches that a check of the
/// whole surface by ``GraphTopologyValidator`` accepts and rejects, with the same kind of error.
@MainActor
struct ComponentGraphBatchCheckTests {
  private static let catalogID = "c"

  @Test func childArrivesAfterItsContainer() throws {
    try expectSameOutcomes(
      [
        [column("root", children: ["a"])],
        [text("a")],
      ],
      catalog: try compositionCatalog()
    )
  }

  @Test func containerArrivesAfterItsChild() throws {
    try expectSameOutcomes(
      [
        [card("a", child: "b")],
        [text("b")],
        [column("root", children: ["a"])],
      ],
      catalog: try compositionCatalog()
    )
  }

  @Test func disallowedChildAddedInLaterMessageIsRejected() throws {
    let outcomes = try expectSameOutcomes(
      [
        [card("a", child: "b")],
        [column("b", children: [])],
      ],
      catalog: try compositionCatalog()
    )
    #expect(outcomes == [true, false])
  }

  @Test func containerRewrittenToDropDisallowedChild() throws {
    let outcomes = try expectSameOutcomes(
      [
        [column("root", children: ["a"]), card("b", child: "c")],
        [card("a", child: "x")],
        [column("x", children: [])],
        [card("a", child: "y")],
        [column("x", children: [])],
      ],
      catalog: try compositionCatalog()
    )
    #expect(outcomes == [true, true, false, true, true])
  }

  @Test func heldChildWhoseTypeChanges() throws {
    let outcomes = try expectSameOutcomes(
      [
        [card("a", child: "b"), text("b")],
        [column("b", children: [])],
        [row("b", children: [])],
      ],
      catalog: try compositionCatalog()
    )
    #expect(outcomes == [true, false, false])
  }

  @Test func holderThatChildDoesNotAllow() throws {
    let outcomes = try expectSameOutcomes(
      [
        [row("r", children: ["a"])],
        [card("a", child: nil)],
      ],
      catalog: try compositionCatalog()
    )
    #expect(outcomes == [true, false])
  }

  @Test func rootTheSurfaceMayNotHold() throws {
    let outcomes = try expectSameOutcomes(
      [
        [column("a", children: ["root"])],
        [card("root", child: nil)],
        [row("root", children: [])],
      ],
      catalog: try compositionCatalog()
    )
    #expect(outcomes == [true, false, true])
  }

  @Test func cycleClosedByLaterMessageIsRejected() throws {
    let outcomes = try expectSameOutcomes(
      [
        [column("a", children: ["b"])],
        [column("b", children: ["c"])],
        [column("c", children: ["a"])],
        [column("c", children: ["b"])],
        [column("c", children: [])],
      ],
      catalog: try plainCatalog()
    )
    #expect(outcomes == [true, true, false, false, true])
  }

  @Test func selfReferenceIsRejected() throws {
    let outcomes = try expectSameOutcomes(
      [[column("a", children: [])], [column("a", children: ["a"])]],
      catalog: try plainCatalog()
    )
    #expect(outcomes == [true, false])
  }

  @Test func duplicateIDInBatchIsRejectedWithoutCorruptingBound() throws {
    let processor = try makeProcessor(catalog: try plainCatalog())
    try send([column("a", children: ["b"])], to: processor)
    #expect(throws: A2UIIntegrityError.self) {
      try send([text("b"), text("b")], to: processor)
    }
    #expect(throws: A2UIRecursionError.self) {
      try send([column("b", children: ["a"])], to: processor)
    }
    try send([text("b")], to: processor)
    let surface = try #require(processor.surfaceGroupModel.surfacesMap["s"])
    #expect(Set(surface.componentsModel.components.keys) == ["a", "b"])
  }

  @Test func chainDeeperThanDepthLimitIsRejected() throws {
    // c0 references c1, which references c2, and so on; the chain arrives from its end.
    let batches = (0...55).reversed().map { index in
      [column("c\(index)", children: ["c\(index + 1)"])]
    }
    let outcomes = try expectSameOutcomes(batches, catalog: try plainCatalog())
    #expect(outcomes.contains(false))
  }

  @Test func chainJoinedInTheMiddleIsChecked() throws {
    // Two chains of 30 joined by one reference make a chain of 61.
    var batches = (0..<30).map { [column("a\($0)", children: ["a\($0 + 1)"])] }
    batches += (0..<30).map { [column("b\($0)", children: ["b\($0 + 1)"])] }
    batches.append([column("a30", children: ["b0"])])
    let outcomes = try expectSameOutcomes(batches, catalog: try plainCatalog())
    #expect(outcomes.last == false)
  }

  @Test func cycleClosedThroughArrayOfComponentIdIsRejected() throws {
    // `slots` is declared as an array of ComponentId, which the whole-surface check reads as
    // child references, and so must the check of a batch.
    let outcomes = try expectSameOutcomes(
      [
        [stack("a", slots: ["b"])],
        [stack("b", slots: ["c"])],
        [stack("c", slots: ["a"])],
        [stack("c", slots: [])],
      ],
      catalog: try plainCatalog()
    )
    #expect(outcomes == [true, true, false, true])
  }

  @Test(arguments: [false, true])
  func sameCountChangeOutsideProcessorIsChecked(throughApplyBatch: Bool) throws {
    let processor = try makeProcessor(catalog: try plainCatalog())
    try send([column("a", children: ["b"])], to: processor)
    try send([column("b", children: [])], to: processor)

    // The host closes a cycle by replacing `b`, which leaves the number of components as it was.
    let surface = try #require(processor.surfaceGroupModel.surfacesMap["s"])
    let replacement = ComponentModel(
      id: "b",
      type: "Column",
      catalogID: Self.catalogID,
      properties: ["children": .array([.string("a")])]
    )
    if throughApplyBatch {
      surface.componentsModel.applyBatch(adding: [replacement])
    } else {
      surface.componentsModel.addComponent(replacement)
    }
    #expect(surface.componentsModel.components.count == 2)

    // The next batch is checked against the surface as it is, which holds the cycle.
    #expect(throws: A2UIRecursionError.self) {
      try send([text("t")], to: processor)
    }
  }

  @Test func randomSequencesUnderCompositionConstraints() throws {
    try runRandomSequences(catalog: try compositionCatalog(), seed: 1)
  }

  @Test func randomSequencesWithoutConstraints() throws {
    try runRandomSequences(catalog: try plainCatalog(), seed: 2)
  }

  @Test func cyclesAcceptedWhenConfigAllowsCyclicReferences() throws {
    let processor = try makeProcessor(catalog: try plainCatalog(), allowsCycles: true)
    try send([column("root", children: ["a"]), column("a", children: ["root"])], to: processor)
    try send([column("a", children: ["a"])], to: processor)
    let surface = try #require(processor.surfaceGroupModel.surfacesMap["s"])
    #expect(Set(surface.componentsModel.components.keys) == ["root", "a"])
  }

  @Test func depthLimitStillAppliesWhenConfigAllowsCyclicReferences() throws {
    let processor = try makeProcessor(catalog: try plainCatalog(), allowsCycles: true)
    let chain = (0...55).map { column("c\($0)", children: ["c\($0 + 1)"]) }
    #expect(throws: A2UIRecursionError.self) {
      try send(chain, to: processor)
    }
  }

  @Test func compositionStillAppliesWhenConfigAllowsCyclicReferences() throws {
    let processor = try makeProcessor(catalog: try compositionCatalog(), allowsCycles: true)
    do {
      try send([card("c", child: "c")], to: processor)
      Issue.record("Expected the self-nested Card to break a composition rule")
    } catch let error as A2UIValidationError {
      // A recursion error is also a validation error, so check that the composition rule fired.
      #expect(!(error is A2UIRecursionError))
      #expect(error.message.contains("cannot contain child"))
    }
  }

  @Test func dagBombDepth12IsRejectedByGraphTopologyValidator() throws {
    let catalog = try plainCatalog()
    var components: [[String: JSONValue]] = [
      column("root", children: ["L11", "L11", "L11", "L11"])
    ]
    for level in stride(from: 11, through: 2, by: -1) {
      let id = String(format: "L%02d", level)
      let next = String(format: "L%02d", level - 1)
      components.append(column(id, children: [next, next, next, next]))
    }
    components.append(column("L01", children: ["leaf", "leaf", "leaf", "leaf"]))
    components.append(text("leaf"))

    do {
      try GraphTopologyValidator.validate(
        components: components,
        rootID: "root",
        config: .strict,
        catalogs: [Self.catalogID: catalog],
        defaultCatalogID: Self.catalogID
      )
      Issue.record("Expected A2UIRecursionError for depth-12 4-way DAG bomb")
    } catch let error as A2UIRecursionError {
      #expect(error.message.contains("Expanded component tree limit exceeded"))
    }
  }

  @Test func cycleDetectionVisitsRootFirstUnderRelaxedConfig() throws {
    let catalog = try plainCatalog()
    let components: [[String: JSONValue]] = [
      column("root", children: ["child1"]),
      column("child1", children: ["root"]),
    ]

    do {
      try GraphTopologyValidator.validate(
        components: components,
        rootID: "root",
        config: .relaxed,
        catalogs: [Self.catalogID: catalog],
        defaultCatalogID: Self.catalogID
      )
      Issue.record("Expected A2UIRecursionError for root <-> child1 cycle")
    } catch let error as A2UIRecursionError {
      #expect(error.message.contains("'root'"))
    }

    let absentRootComponents: [[String: JSONValue]] = [
      column("b", children: ["a"]),
      column("a", children: ["b"]),
    ]

    do {
      try GraphTopologyValidator.validate(
        components: absentRootComponents,
        rootID: "root",
        config: .relaxed,
        catalogs: [Self.catalogID: catalog],
        defaultCatalogID: Self.catalogID
      )
      Issue.record("Expected A2UIRecursionError for absent-root a <-> b cycle")
    } catch let error as A2UIRecursionError {
      #expect(error.message.contains("'a'"))
    }
  }

  @Test func maxExpandedNodesExactBoundary() throws {
    let catalog = try plainCatalog()
    // root -> [c1, c1], c1 -> [leaf, leaf] => 1 + 2 * (1 + 2 * 1) = 7 expanded nodes.
    let components: [[String: JSONValue]] = [
      column("root", children: ["c1", "c1"]),
      column("c1", children: ["leaf", "leaf"]),
      text("leaf"),
    ]

    try GraphTopologyValidator.validate(
      components: components,
      rootID: "root",
      config: ValidationConfig(maxExpandedNodes: 7),
      catalogs: [Self.catalogID: catalog],
      defaultCatalogID: Self.catalogID
    )

    do {
      try GraphTopologyValidator.validate(
        components: components,
        rootID: "root",
        config: ValidationConfig(maxExpandedNodes: 6),
        catalogs: [Self.catalogID: catalog],
        defaultCatalogID: Self.catalogID
      )
      Issue.record("Expected A2UIRecursionError at maxExpandedNodes == 6")
    } catch let error as A2UIRecursionError {
      #expect(error.message.contains("Expanded component tree limit exceeded: node count > 6"))
    }
  }

  @Test func maxExpandedNodesCountsDanglingPlaceholdersWithAllowMissingRoot() throws {
    let catalog = try plainCatalog()
    // L2 -> [L1, L1], L1 -> [missing, missing] => 1 + 2 * (1 + 2 * 1) = 7 expanded nodes.
    let components: [[String: JSONValue]] = [
      column("L2", children: ["L1", "L1"]),
      column("L1", children: ["missing", "missing"]),
    ]

    try GraphTopologyValidator.validate(
      components: components,
      rootID: "root",
      config: ValidationConfig(
        allowDanglingReferences: true,
        allowMissingRoot: true,
        maxExpandedNodes: 7
      ),
      catalogs: [Self.catalogID: catalog],
      defaultCatalogID: Self.catalogID
    )

    do {
      try GraphTopologyValidator.validate(
        components: components,
        rootID: "root",
        config: ValidationConfig(
          allowDanglingReferences: true,
          allowMissingRoot: true,
          maxExpandedNodes: 6
        ),
        catalogs: [Self.catalogID: catalog],
        defaultCatalogID: Self.catalogID
      )
      Issue.record("Expected A2UIRecursionError at maxExpandedNodes == 6")
    } catch let error as A2UIRecursionError {
      #expect(error.message.contains("Expanded component tree limit exceeded"))
    }
  }

  @Test(arguments: [0, -1])
  func invalidMaxExpandedNodesThrowsValidationError(badLimit: Int) throws {
    let catalog = try plainCatalog()
    let components: [[String: JSONValue]] = [text("root")]
    do {
      try GraphTopologyValidator.validate(
        components: components,
        rootID: "root",
        config: ValidationConfig(maxExpandedNodes: badLimit),
        catalogs: [Self.catalogID: catalog],
        defaultCatalogID: Self.catalogID
      )
      Issue.record("Expected A2UIValidationError for maxExpandedNodes == \(badLimit)")
    } catch let error as A2UIValidationError {
      #expect(!(error is A2UIRecursionError))
      #expect(error.message.contains("maxExpandedNodes"))
    }
  }

  @Test func createSurfaceForwardsMaxExpandedNodesAndRejectsInvalidValues() throws {
    let catalog = try plainCatalog()
    let processor = try makeProcessor(catalog: catalog, maxExpandedNodes: 42)
    let surface = try #require(processor.surfaceGroupModel.surfacesMap["s"])
    #expect(surface.nodeResolver.maxNodes == 42)

    for badLimit in [0, -1] {
      do {
        _ = try makeProcessor(catalog: catalog, maxExpandedNodes: badLimit)
        Issue.record("Expected A2UIValidationError for maxExpandedNodes == \(badLimit)")
      } catch let error as A2UIValidationError {
        #expect(!(error is A2UIRecursionError))
        #expect(error.message.contains("maxExpandedNodes"))
      }
    }
  }

  @Test func maxExpandedNodesWithAllowCyclicReferencesDoesNotMemoizeCyclePath() throws {
    let catalog = try plainCatalog()
    // root -> [a, b], a -> [b], b -> [a].
    // Under a: a -> b -> a(cycle: 1) => 3 nodes (hitCycle = true, so b is not memoized as 2).
    // Under b: b -> a -> b(cycle: 1) => 3 nodes.
    // Total from root: 1 + 3 + 3 = 7.
    let components: [[String: JSONValue]] = [
      column("root", children: ["a", "b"]),
      column("a", children: ["b"]),
      column("b", children: ["a"]),
    ]

    try GraphTopologyValidator.validate(
      components: components,
      rootID: "root",
      config: ValidationConfig(allowCyclicReferences: true, maxExpandedNodes: 7),
      catalogs: [Self.catalogID: catalog],
      defaultCatalogID: Self.catalogID
    )

    do {
      try GraphTopologyValidator.validate(
        components: components,
        rootID: "root",
        config: ValidationConfig(allowCyclicReferences: true, maxExpandedNodes: 6),
        catalogs: [Self.catalogID: catalog],
        defaultCatalogID: Self.catalogID
      )
      Issue.record("Expected A2UIRecursionError at maxExpandedNodes == 6")
    } catch let error as A2UIRecursionError {
      #expect(error.message.contains("Expanded component tree limit exceeded: node count > 6"))
    }
  }

  @Test func maxExpandedNodesHandlesDeepLeafFirstChainBoundary() throws {
    // Validates the 5,000-node leaf-first boundary (the companion cycle test below
    // exercises deep explicit-stack traversal above a cycle in sorted ID order).
    let catalog = try plainCatalog()
    let depth = 5_000
    var components: [[String: JSONValue]] = [text("n0000")]
    components.reserveCapacity(depth)
    for index in 1..<depth {
      let id = String(format: "n%04d", index)
      let childID = String(format: "n%04d", index - 1)
      components.append(column(id, children: [childID]))
    }

    try GraphTopologyValidator.validate(
      components: components,
      rootID: "root",
      config: ValidationConfig(
        allowMissingRoot: true,
        allowCyclicReferences: true,
        maxExpandedNodes: depth
      ),
      catalogs: [Self.catalogID: catalog],
      defaultCatalogID: Self.catalogID
    )

    do {
      try GraphTopologyValidator.validate(
        components: components,
        rootID: "root",
        config: ValidationConfig(
          allowMissingRoot: true,
          allowCyclicReferences: true,
          maxExpandedNodes: depth - 1
        ),
        catalogs: [Self.catalogID: catalog],
        defaultCatalogID: Self.catalogID
      )
      Issue.record("Expected A2UIRecursionError at maxExpandedNodes == \(depth - 1)")
    } catch let error as A2UIRecursionError {
      #expect(
        error.message.contains("Expanded component tree limit exceeded: node count > \(depth - 1)")
      )
    }
  }

  @Test func maxExpandedNodesHandlesDeepLeafFirstChainAboveSmallCycleIteratively() throws {
    let catalog = try plainCatalog()
    let chainLength = 5_000
    // Small 2-node cycle: a -> b -> a (expands to 3 nodes from a: a, b, a(cycle)).
    // Leaf-first chain n0000 -> a, n0001 -> n0000, ..., n4999 -> n4998 expands to 5000 + 3 = 5003.
    var components: [[String: JSONValue]] = [
      column("a", children: ["b"]),
      column("b", children: ["a"]),
      column("n0000", children: ["a"]),
    ]
    components.reserveCapacity(chainLength + 2)
    for index in 1..<chainLength {
      let id = String(format: "n%04d", index)
      let childID = String(format: "n%04d", index - 1)
      components.append(column(id, children: [childID]))
    }

    let expectedTotal = chainLength + 3
    try GraphTopologyValidator.validate(
      components: components,
      rootID: "root",
      config: ValidationConfig(
        allowMissingRoot: true,
        allowCyclicReferences: true,
        maxExpandedNodes: expectedTotal
      ),
      catalogs: [Self.catalogID: catalog],
      defaultCatalogID: Self.catalogID
    )

    do {
      try GraphTopologyValidator.validate(
        components: components,
        rootID: "root",
        config: ValidationConfig(
          allowMissingRoot: true,
          allowCyclicReferences: true,
          maxExpandedNodes: expectedTotal - 1
        ),
        catalogs: [Self.catalogID: catalog],
        defaultCatalogID: Self.catalogID
      )
      Issue.record("Expected A2UIRecursionError at maxExpandedNodes == \(expectedTotal - 1)")
    } catch let error as A2UIRecursionError {
      #expect(
        error.message.contains(
          "Expanded component tree limit exceeded: node count > \(expectedTotal - 1)"
        )
      )
    }
  }

  @Test func streamedDagBombIsRejectedByIncrementalGraphBound() throws {
    let processor = try makeProcessor(catalog: try plainCatalog(), maxExpandedNodes: 50)

    // Stream leaf and levels one batch at a time so ComponentGraphBound.admits runs on each update.
    try send([text("leaf")], to: processor)
    try send([column("L1", children: ["leaf", "leaf", "leaf", "leaf"])], to: processor)
    try send([column("L2", children: ["L1", "L1", "L1", "L1"])], to: processor)
    // L2 has 1 + 4 * 5 = 21 expanded nodes; L3 -> [L2 x 4] has 1 + 4 * 21 = 85 > 50.
    do {
      try send([column("L3", children: ["L2", "L2", "L2", "L2"])], to: processor)
      Issue.record("Expected A2UIRecursionError for streamed DAG bomb")
    } catch let error as A2UIRecursionError {
      #expect(error.message.contains("Expanded component tree limit exceeded"))
    }
  }

  @Test func topDownStreamedDagBombTriggersDeltaPropagationInGraphBound() throws {
    let processor = try makeProcessor(catalog: try plainCatalog(), maxExpandedNodes: 50)

    // Stream parents before children so deltas propagate upward via parentMultiplicity.
    try send([column("L3", children: ["L2", "L2", "L2", "L2"])], to: processor)
    try send([column("L2", children: ["L1", "L1", "L1", "L1"])], to: processor)
    do {
      try send([column("L1", children: ["leaf", "leaf", "leaf", "leaf"])], to: processor)
      Issue.record("Expected A2UIRecursionError when upward delta propagation exceeds 50")
    } catch let error as A2UIRecursionError {
      #expect(error.message.contains("Expanded component tree limit exceeded"))
    }
  }

  @Test func depth12DagBombRejectedBeforeNodeResolverAllocates() throws {
    let processor = try makeProcessor(catalog: try plainCatalog())
    let surface = try #require(processor.surfaceGroupModel.surfacesMap["s"])

    var components: [[String: JSONValue]] = [
      column("root", children: ["L11", "L11", "L11", "L11"])
    ]
    for level in stride(from: 11, through: 2, by: -1) {
      let id = String(format: "L%02d", level)
      let next = String(format: "L%02d", level - 1)
      components.append(column(id, children: [next, next, next, next]))
    }
    components.append(column("L01", children: ["leaf", "leaf", "leaf", "leaf"]))
    components.append(text("leaf"))

    do {
      try send(components, to: processor)
      Issue.record("Expected A2UIRecursionError for depth-12 4-way DAG bomb")
    } catch let error as A2UIRecursionError {
      #expect(error.message.contains("Expanded component tree limit exceeded"))
    }
    #expect(surface.nodeResolver.activeNodeCount == 0)
  }

  // MARK: - Helpers

  private func runRandomSequences(catalog: AnyCatalog, seed: UInt64) throws {
    var generator = SplitMix64(seed: seed)
    let ids = ["root", "a", "b", "c", "d", "e", "f"]
    for _ in 0..<200 {
      var batches: [[[String: JSONValue]]] = []
      for _ in 0..<20 {
        let count = Int.random(in: 1...3, using: &generator)
        let batchIDs = ids.shuffled(using: &generator).prefix(count)
        batches.append(
          batchIDs.map { id in
            let children = (0..<Int.random(in: 0...3, using: &generator)).compactMap { _ in
              ids.randomElement(using: &generator)
            }
            switch Int.random(in: 0..<4, using: &generator) {
            case 0: return column(id, children: Array(Set(children)).sorted())
            case 1: return row(id, children: Array(Set(children)).sorted())
            case 2: return card(id, child: children.first)
            default: return text(id)
            }
          }
        )
      }
      try expectSameOutcomes(batches, catalog: catalog)
    }
  }

  /// Sends each batch to a processor under the relaxed config and checks the whole surface with
  /// the batch applied through ``GraphTopologyValidator``, expecting both to accept the batch or
  /// both to reject it with the same kind of error. Returns whether each batch was accepted.
  @discardableResult
  private func expectSameOutcomes(
    _ batches: [[[String: JSONValue]]],
    catalog: AnyCatalog
  ) throws -> [Bool] {
    let processor = try makeProcessor(catalog: catalog)
    var held: [String: [String: JSONValue]] = [:]
    var outcomes: [Bool] = []
    for batch in batches {
      var applied = held
      for component in batch {
        if let id = component["id"]?.stringValue { applied[id] = component }
      }
      var expectedError: Error?
      do {
        try GraphTopologyValidator.validate(
          components: Array(applied.values),
          rootID: "root",
          config: .relaxed,
          catalogs: [Self.catalogID: catalog],
          defaultCatalogID: Self.catalogID
        )
      } catch {
        expectedError = error
      }
      var actualError: Error?
      do {
        try send(batch, to: processor)
      } catch {
        actualError = error
      }
      // A surface can break several rules at once, and the whole-surface check reports the
      // first it meets in dictionary order, so only the kind of error is compared.
      #expect(
        actualError.map { "\(type(of: $0))" } == expectedError.map { "\(type(of: $0))" },
        "batch \(outcomes.count): \(batch), \(String(describing: actualError))"
      )
      if expectedError == nil { held = applied }
      outcomes.append(actualError == nil)
      let surface = try #require(processor.surfaceGroupModel.surfacesMap["s"])
      #expect(Set(surface.componentsModel.components.keys) == Set(held.keys))
    }
    return outcomes
  }

  /// A processor under the relaxed config holding surface `s` in the catalog `catalog`.
  ///
  /// - Parameter allowsCycles: Whether the config also sets
  ///   ``ValidationConfig/allowCyclicReferences``.
  private func makeProcessor(
    catalog: AnyCatalog,
    allowsCycles: Bool = false,
    maxExpandedNodes: Int? = nil
  ) throws -> MessageProcessor {
    var config = ValidationConfig.relaxed
    config.allowCyclicReferences = allowsCycles
    config.maxExpandedNodes = maxExpandedNodes
    let processor = MessageProcessor(catalogs: [catalog], validationConfig: config)
    try processor.processMessages(
      .array([
        .object([
          "version": "1.0",
          "createSurface": .object([
            "surfaceId": "s", "catalogId": .string(Self.catalogID),
          ]),
        ])
      ])
    )
    return processor
  }

  /// Sends `batch` to surface `s` of `processor` in an `updateComponents` message.
  private func send(_ batch: [[String: JSONValue]], to processor: MessageProcessor) throws {
    try processor.processMessages(
      .array([
        .object([
          "version": "1.0",
          "updateComponents": .object([
            "surfaceId": "s",
            "components": .array(batch.map(object)),
          ]),
        ])
      ])
    )
  }

  private func object(_ component: [String: JSONValue]) -> JSONValue {
    .object(OrderedDictionary(uniqueKeysWithValues: component.sorted { $0.key < $1.key }))
  }

  private func column(_ id: String, children: [String]) -> [String: JSONValue] {
    ["id": .string(id), "component": "Column", "children": .array(children.map { .string($0) })]
  }

  private func row(_ id: String, children: [String]) -> [String: JSONValue] {
    ["id": .string(id), "component": "Row", "children": .array(children.map { .string($0) })]
  }

  private func card(_ id: String, child: String?) -> [String: JSONValue] {
    var component: [String: JSONValue] = ["id": .string(id), "component": "Card"]
    if let child { component["child"] = .string(child) }
    return component
  }

  private func stack(_ id: String, slots: [String]) -> [String: JSONValue] {
    ["id": .string(id), "component": "Stack", "slots": .array(slots.map { .string($0) })]
  }

  private func text(_ id: String) -> [String: JSONValue] {
    ["id": .string(id), "component": "Text", "text": "Hello"]
  }

  /// A catalog whose components declare `allowedParents` and `allowedChildren`.
  ///
  /// A `Column` holds any component, a `Row` may sit on the surface or in a `Column`, a `Card`
  /// sits in a `Column` and holds a `Text`, and a `Text` sits in a `Column` or a `Card`.
  private func compositionCatalog() throws -> AnyCatalog {
    try catalog(
      constraints: [
        "Column": (nil, ["Column", "Row", "Card", "Text"]),
        "Row": (["Surface", "Column"], nil),
        "Card": (["Column"], ["Text"]),
        "Text": (["Column", "Card"], nil),
      ]
    )
  }

  private func plainCatalog() throws -> AnyCatalog {
    try catalog(constraints: [:])
  }

  private func catalog(
    constraints: [String: (allowedParents: [String]?, allowedChildren: [String]?)]
  ) throws -> AnyCatalog {
    let listSchema = try Schema(
      instance: """
        {"type": "object", "properties": {"children": {"type": "array",
          "description": "REF:common_types.json#/$defs/ChildList", "items": {"type": "string"}}}}
        """
    )
    let childSchema = try Schema(
      instance: """
        {"type": "object", "properties": {"child": {"type": "string",
          "description": "REF:common_types.json#/$defs/ComponentId"}}}
        """
    )
    let slotsSchema = try Schema(
      instance: """
        {"type": "object", "properties": {"slots": {"type": "array", "items": {
          "$ref": "https://a2ui.org/specification/v1_0/common_types.json#/$defs/ComponentId"}}}}
        """,
      remoteSchemas: A2UICommonSchema.allSchemas
    )
    let textSchema = try Schema(instance: #"{"type": "object"}"#)
    let schemas = [
      "Column": listSchema, "Row": listSchema, "Card": childSchema, "Stack": slotsSchema,
      "Text": textSchema,
    ]
    return Catalog(
      id: Self.catalogID,
      protocolVersion: "1.0",
      components: schemas.map { name, schema in
        AnyComponentAPI(
          name: name,
          schema: schema,
          allowedParents: constraints[name]?.allowedParents,
          allowedChildren: constraints[name]?.allowedChildren
        )
      }
    )
  }
}

/// A seeded generator, so that the random sequences are the same on every run.
private struct SplitMix64: RandomNumberGenerator {
  private var state: UInt64

  init(seed: UInt64) {
    state = seed
  }

  mutating func next() -> UInt64 {
    state &+= 0x9E37_79B9_7F4A_7C15
    var value = state
    value = (value ^ (value >> 30)) &* 0xBF58_476D_1CE4_E5B9
    value = (value ^ (value >> 27)) &* 0x94D0_49BB_1331_11EB
    return value ^ (value >> 31)
  }
}

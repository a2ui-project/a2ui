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

import 'dart:collection';
import 'dart:math';

import 'package:a2ui_core/a2ui_core.dart';
import 'package:a2ui_core/src/core/component_graph_bound.dart';
import 'package:a2ui_core/src/validation/component_refs.dart';
import 'package:test/test.dart';

import 'support/test_catalog.dart';

/// How `SurfaceComponentsModel.checkComponentsUpdate` checks a batch after
/// the one before it was applied, walking only the part of the graph the
/// batch reaches, against the walk of the whole graph it otherwise takes.
void main() {
  const relaxed = ValidationConfig(
    allowOrphanComponents: true,
    allowDanglingReferences: true,
    allowMissingRoot: true,
    maxDepth: 4,
  );

  /// Applies [batch] to [model] as `MessageProcessor` does, and reports it
  /// applied when [report] is true.
  void apply(
    SurfaceComponentsModel model,
    List<Map<String, Object?>> batch, {
    bool report = true,
  }) {
    for (final entry in batch) {
      final id = entry['id']! as String;
      final type = entry['component']! as String;
      final Map<String, Object?> properties = {
        for (final MapEntry<String, Object?> e in entry.entries)
          if (e.key != 'id' && e.key != 'component') e.key: e.value,
      };
      final ComponentModel? existing = model.get(id);
      if (existing != null && existing.type == type) {
        existing.properties = properties;
        continue;
      }
      if (existing != null) model.removeComponent(id);
      model.addComponent(ComponentModel(id, type, properties));
    }
    if (report) model.componentsUpdateApplied(batch);
  }

  /// The error [check] throws, as its type and message, or null.
  String? outcome(void Function() check) {
    try {
      check();
      return null;
    } on A2uiError catch (e) {
      return '${e.runtimeType}: ${e.message}';
    }
  }

  Map<String, Object?> column(String id, List<String> children) => {
    'id': id,
    'component': 'Column',
    'children': children,
  };

  for (final config in [
    relaxed,
    const ValidationConfig(
      allowOrphanComponents: true,
      allowDanglingReferences: true,
      maxDepth: 4,
    ),
  ]) {
    test('reaches the verdict the whole graph does, '
        'allowMissingRoot: ${config.allowMissingRoot}', () {
      final List<String> ids = ['root', for (var i = 0; i < 9; i++) 'c$i'];
      for (var seed = 0; seed < 300; seed++) {
        final random = Random(seed);
        // Only the first model is told each batch was applied, so only it
        // starts from what the check before found.
        final bounded = SurfaceComponentsModel(catalog: TestCatalog());
        final whole = SurfaceComponentsModel(catalog: TestCatalog());
        for (var step = 0; step < 30; step++) {
          final List<Map<String, Object?>> batch = [
            for (final String id in (ids.toList()..shuffle(random)).take(
              1 + random.nextInt(3),
            ))
              random.nextInt(3) == 0
                  ? {'id': id, 'component': 'Text', 'text': 'x'}
                  : column(id, [
                      for (var k = random.nextInt(3); k > 0; k--)
                        ids[random.nextInt(ids.length)],
                    ]),
          ];
          final String? expected = outcome(
            () => whole.checkComponentsUpdate(batch, config, whole.refFields),
          );
          expect(
            outcome(
              () => bounded.checkComponentsUpdate(
                batch,
                config,
                bounded.refFields,
              ),
            ),
            expected,
            reason: 'seed $seed, step $step, batch $batch',
          );
          if (expected == null) {
            apply(whole, batch, report: false);
            apply(bounded, batch);
          }
        }
        bounded.dispose();
        whole.dispose();
      }
    });
  }

  test('reads only the references of the batch once the one before it is '
      'applied', () {
    final model = SurfaceComponentsModel(catalog: TestCatalog());
    final reads = _CountingMap(model.refFields);
    final List<Map<String, Object?>> first = [
      column('root', [for (var i = 0; i < 200; i++) 'c$i']),
      for (var i = 0; i < 199; i++) {'id': 'c$i', 'component': 'Text'},
    ];
    model.checkComponentsUpdate(first, relaxed, reads);
    apply(model, first);
    reads.count = 0;
    model.checkComponentsUpdate(
      [
        {'id': 'c199', 'component': 'Text'},
      ],
      relaxed,
      reads,
    );
    expect(reads.count, lessThan(10));
  });

  test('walks the whole graph again after a component changes outside a '
      'check', () {
    final model = SurfaceComponentsModel(catalog: TestCatalog());
    final List<Map<String, Object?>> first = [
      column('root', ['a']),
      column('a', []),
    ];
    model.checkComponentsUpdate(first, relaxed, model.refFields);
    apply(model, first);
    model.get('a')!.properties = {
      'children': ['root'],
    };
    expect(
      () => model.checkComponentsUpdate(
        [
          {'id': 'b', 'component': 'Text'},
        ],
        relaxed,
        model.refFields,
      ),
      throwsA(isA<A2uiIntegrityError>()),
    );
  });

  test('walks the whole graph again after a check whose batch was not '
      'applied', () {
    final model = SurfaceComponentsModel(catalog: TestCatalog());
    final List<Map<String, Object?>> first = [
      column('root', ['a']),
    ];
    model.checkComponentsUpdate(first, relaxed, model.refFields);
    apply(model, first);
    // Checked, then applied without being reported, as an update another
    // check approved might be.
    final List<Map<String, Object?>> unreported = [
      column('a', ['root']),
    ];
    expect(
      () => model.checkComponentsUpdate(unreported, relaxed, model.refFields),
      throwsA(isA<A2uiIntegrityError>()),
    );
    apply(model, unreported, report: false);
    expect(
      () => model.checkComponentsUpdate(
        [
          {'id': 'b', 'component': 'Text'},
        ],
        relaxed,
        model.refFields,
      ),
      throwsA(isA<A2uiIntegrityError>()),
    );
  });

  test('rejects incremental batches that exceed maxExpandedNodes', () {
    final model = SurfaceComponentsModel(catalog: TestCatalog());
    final bound = ComponentGraphBound.of({
      'leaf': ('Text', <String, Object?>{}),
      'L1': (
        'Column',
        <String, Object?>{
          'children': ['leaf', 'leaf'],
        },
      ),
    }, model.refFields);
    bool held(String id) => id == 'leaf' || id == 'L1';

    // Adding L2 -> [L1, L1] gives 1 + 2 * 3 = 7 expanded nodes (passes at 7).
    expect(
      bound.admits(
        {
          'L2': (
            'Column',
            <String, Object?>{
              'children': ['L1', 'L1'],
            },
          ),
        },
        model.refFields,
        12,
        held,
        maxExpandedNodes: 7,
      ),
      isTrue,
    );

    // Invalid maxExpandedNodes (< 1) returns false for full-check fallback.
    expect(
      bound.admits(
        {'extra': ('Text', <String, Object?>{})},
        model.refFields,
        12,
        (id) => held(id) || id == 'L2',
        maxExpandedNodes: 0,
      ),
      isFalse,
    );

    // Adding root -> [L2, L2] gives 1 + 2 * 7 = 15 expanded nodes (exceeds 10).
    expect(
      bound.admits(
        {
          'root': (
            'Column',
            <String, Object?>{
              'children': ['L2', 'L2'],
            },
          ),
        },
        model.refFields,
        12,
        (id) => held(id) || id == 'L2',
        maxExpandedNodes: 10,
      ),
      isFalse,
    );
  });

  test('rejects a streamed DAG bomb under deferred ValidationConfig', () {
    const deferredConfig = ValidationConfig(
      allowOrphanComponents: true,
      allowDanglingReferences: true,
      allowMissingRoot: true,
      maxDepth: 12,
      maxExpandedNodes: 50,
    );
    final model = SurfaceComponentsModel(catalog: TestCatalog());

    void streamBatch(List<Map<String, Object?>> batch) {
      model.checkComponentsUpdate(batch, deferredConfig, model.refFields);
      apply(model, batch);
    }

    streamBatch([
      {'id': 'leaf', 'component': 'Text'},
    ]);
    streamBatch([
      column('L1', ['leaf', 'leaf', 'leaf', 'leaf']),
    ]);
    streamBatch([
      column('L2', ['L1', 'L1', 'L1', 'L1']),
    ]);
    // L2 has 1 + 4 * 5 = 21 expanded nodes; L3 -> [L2 x 4] has 85 > 50.
    expect(
      () => streamBatch([
        column('L3', ['L2', 'L2', 'L2', 'L2']),
      ]),
      throwsA(
        isA<A2uiRecursionError>().having(
          (e) => e.message,
          'message',
          contains('Expanded component tree limit exceeded'),
        ),
      ),
    );
  });

  test('rejects a top-down streamed DAG bomb via ancestor delta '
      'propagation', () {
    const deferredConfig = ValidationConfig(
      allowOrphanComponents: true,
      allowDanglingReferences: true,
      allowMissingRoot: true,
      maxDepth: 12,
      maxExpandedNodes: 50,
    );
    final model = SurfaceComponentsModel(catalog: TestCatalog());

    void streamBatch(List<Map<String, Object?>> batch) {
      model.checkComponentsUpdate(batch, deferredConfig, model.refFields);
      apply(model, batch);
    }

    // Stream parents before children so pendingDelta and _parentMultiplicity
    // propagate upward when L1 arrives.
    streamBatch([
      column('L3', ['L2', 'L2', 'L2', 'L2']),
    ]);
    streamBatch([
      column('L2', ['L1', 'L1', 'L1', 'L1']),
    ]);
    // L3 is now 1 + 4 * (1 + 4) = 21 <= 50. Adding L1 -> [leaf x 4] expands
    // L1 from 1 to 5 (delta +4), L2 by +16 to 21, and L3 by +64 to 85 > 50.
    expect(
      () => streamBatch([
        column('L1', ['leaf', 'leaf', 'leaf', 'leaf']),
      ]),
      throwsA(
        isA<A2uiRecursionError>().having(
          (e) => e.message,
          'message',
          contains('Expanded component tree limit exceeded'),
        ),
      ),
    );
  });

  test('guards against 64-bit signed integer overflow in deep binary DAGs', () {
    final model = SurfaceComponentsModel(catalog: TestCatalog());

    // 65-level binary DAG: expanded size is 2^66 - 1, which wraps 64-bit
    // signed int without overflow guards.
    final graph = <String, (String, Map<String, Object?>)>{
      'L00': ('Text', <String, Object?>{}),
    };
    for (var i = 1; i <= 65; i++) {
      final prev = 'L${(i - 1).toString().padLeft(2, '0')}';
      graph['L${i.toString().padLeft(2, '0')}'] = (
        'Column',
        <String, Object?>{
          'children': [prev, prev],
        },
      );
    }

    final bound = ComponentGraphBound.of(graph, model.refFields);
    expect(
      bound.admits(
        {'extra': ('Text', <String, Object?>{})},
        model.refFields,
        100,
        graph.containsKey,
      ),
      isFalse,
    );

    // Top-down delta multiplication guard: delta * mult would wrap 64-bit
    // signed int when maxExpandedNodes is near the 64-bit limit.
    const int hugeCap = 1 << 61;
    final topDown = ComponentGraphBound.of({
      'parent': (
        'Column',
        <String, Object?>{
          'children': ['mid', 'mid', 'mid', 'mid'],
        },
      ),
      'mid': ('Text', <String, Object?>{}),
    }, model.refFields);
    // Replace mid with a chain whose expansion pushes parent past hugeCap;
    // build a 61-level chain so delta * 4 > hugeCap without overflowing.
    final bigBatch = <String, (String, Map<String, Object?>)>{
      'b0': ('Text', <String, Object?>{}),
    };
    for (var i = 1; i <= 60; i++) {
      bigBatch['b$i'] = (
        'Column',
        <String, Object?>{
          'children': ['b${i - 1}', 'b${i - 1}'],
        },
      );
    }
    bigBatch['mid'] = (
      'Column',
      <String, Object?>{
        'children': ['b60'],
      },
    );
    expect(
      topDown.admits(
        bigBatch,
        model.refFields,
        100,
        (id) => id == 'parent' || id == 'mid',
        maxExpandedNodes: hugeCap,
      ),
      isFalse,
    );
  });
}

/// A map that counts its lookups.
class _CountingMap extends MapView<String, ComponentRefFields> {
  _CountingMap(super.map);

  int count = 0;

  @override
  ComponentRefFields? operator [](Object? key) {
    count++;
    return super[key];
  }
}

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

import 'dart:async';

import 'package:a2ui_core/a2ui_core.dart';
import 'package:a2ui_core/src/core/catalog.dart' show SchemaOnlyFunction;
import 'package:json_schema_builder/json_schema_builder.dart';
import 'package:test/test.dart';

import 'conformance_harness.dart';

typedef _RendererCatalog = Catalog<ComponentApi, FunctionImplementation>;

/// Runs the shared suite `conformance/core/agent_function_routing.yaml`: the
/// v1.0 fallback routing of function calls to the agent with
/// `callAgentFunction`.
void main() {
  final List<ConformanceTestCase> cases = loadConformanceSuite(
    'core/agent_function_routing.yaml',
  );

  group('conformance core/agent_function_routing.yaml', () {
    test('suite has cases', () => expect(cases, isNotEmpty));

    runConformanceSuite(
      cases,
      _runCase,
      suite: 'core/agent_function_routing.yaml',
      skipReason: (testCase) => _knownDivergences[testCase['name']],
    );
  });
}

/// Cases this core's behavior does not fit, by name, with the reason.
const Map<String, String> _knownDivergences = {
  'test_agent_routing_cancelled_call_is_sent_again_on_unrelated_change':
      'Known divergence: a nested call re-evaluates only when its own '
      'arguments change, so an unrelated path change does not re-evaluate '
      'it; the rule is covered by '
      'test_agent_routing_cancelled_call_is_sent_again_when_its_value_'
      'is_rewritten.',
};

/// The component that check rules and actions are bound to, resolved by a
/// [GenericBinder] as a renderer's component would be.
final Schema _probeSchema = Schema.combined(
  allOf: [
    CommonSchemas.checkable,
    Schema.object(properties: {'action': CommonSchemas.action}),
  ],
);

/// Builds the catalogs of a case. `localFunctions` take this SDK's basic
/// catalog implementations for the case's protocol version, and
/// `agentFunctions` are declared as [SchemaOnlyFunction]s.
List<_RendererCatalog> _catalogs(
  ConformanceTestCase testCase,
  A2uiProtocolVersion version,
) {
  final _RendererCatalog basic = version.isAtLeast(A2uiProtocolVersion.v1_0)
      ? BasicCatalog.v1_0()
      : BasicCatalog.v0_9();
  return [
    for (final Map<String, Object?> raw
        in (testCase['catalogs'] as List<Object?>).cast())
      _RendererCatalog(
        id: raw['catalogId']! as String,
        protocolVersion: version,
        components: const [],
        functions: [
          for (final Object? name
              in raw['localFunctions'] as List<Object?>? ?? const [])
            basic.functions[name]!,
          for (final MapEntry<String, Object?> entry
              in (raw['agentFunctions'] as Map<String, Object?>? ?? const {})
                  .entries)
            _schemaOnly(entry.key, entry.value! as Map<String, Object?>),
        ],
      ),
  ];
}

/// The schema-only function [name] a case's `agentFunctions` declares.
SchemaOnlyFunction _schemaOnly(String name, Map<String, Object?> declaration) =>
    SchemaOnlyFunction(
      name: name,
      argumentSchema: Schema.fromMap(
        declaration['args']! as Map<String, Object?>,
      ),
      returnType: switch (declaration['returnType']) {
        final String returnType => A2uiReturnType.fromJson(returnType),
        _ => A2uiReturnType.any,
      },
      allowedCallers: switch (declaration['allowedCallers']) {
        final String callers => AllowedCallers.fromJson(callers),
        _ => null,
      },
      requiresUserActivation: declaration['requiresUserActivation'] as bool?,
    );

/// Lets futures that already completed, and those they schedule, run.
Future<void> _flush() async {
  for (var i = 0; i < 5; i++) {
    await Future<void>.delayed(Duration.zero);
  }
}

/// Whether the check rule bound by [binder] passes. A rule that awaits the
/// agent's answer does not fail, so it passes.
Object? _checkOutcome(GenericBinder binder) =>
    binder.resolvedProps.value['isValid'];

/// The fields of a dispatched [action] that a case compares.
Map<String, Object?> _actionFields(A2uiRendererAction action) => {
  'name': action.name,
  'context': action.context,
  if (action.userMessage case final String userMessage)
    'userMessage': userMessage,
};

Future<void> _runCase(ConformanceTestCase testCase) async {
  final A2uiProtocolVersion version = A2uiProtocolVersion.tryParseSemVer(
    caseVersion(testCase)!,
  )!;
  final Map<String, Object?> surfaceBlock =
      testCase['surface'] as Map<String, Object?>? ?? const {};
  final outbound = <CallAgentFunctionMessage>[];
  final processor = MessageProcessor<ComponentApi>(
    catalogs: _catalogs(testCase, version),
    defaultVersion: version,
    outboundListener: surfaceBlock['outboundListener'] == false
        ? null
        : (message) {
            if (message is! CallAgentFunctionMessage) {
              fail('Unexpected outbound message $message.');
            }
            outbound.add(message);
          },
  );
  addTearDown(processor.dispose);
  processor.processMessages({
    'version': version.jsonValue,
    'createSurface': {
      'surfaceId': 'main',
      if (surfaceBlock['catalogId'] case final String catalogId)
        'catalogId': catalogId,
    },
  });
  final SurfaceModel<ComponentApi> surface = processor.model.getSurface(
    'main',
  )!;
  if (testCase['dataModel'] case final Map<String, Object?> data) {
    surface.dataModel.set('/', data);
  }
  final errors = <A2uiRendererError>[];
  surface.onError.subscribe(errors.add);
  final actions = <A2uiRendererAction>[];
  surface.onAction.subscribe(actions.add);

  // Reads the current value of each binding and check evaluation, in order.
  final evaluations = <Object? Function()>[];
  var probes = 0;
  var outboundSeen = 0;
  var errorsSeen = 0;
  var actionsSeen = 0;

  final steps = testCase['steps']! as List<Object?>;
  for (var index = 0; index < steps.length; index++) {
    final step = steps[index]! as Map<String, Object?>;
    final label = 'step $index';
    if (step['evaluate'] case final Map<String, Object?> call) {
      final String kind = step['as'] as String? ?? 'binding';
      final id = 'probe${probes++}';
      switch (kind) {
        case 'binding':
          // A component binding resolves its value through its data context.
          final ReadonlySignal<Object?> value = ComponentContext(
            surface,
            ComponentModel(id, 'Probe', {}),
          ).dataContext.resolveSignal(call);
          evaluations.add(() => value.value);
        case 'check' || 'action' || 'event':
          final component = ComponentModel(
            id,
            'Probe',
            {
              if (kind == 'check')
                'checks': [
                  {'condition': call, 'message': 'Check failed'},
                ]
              else if (kind == 'event')
                'action': {'event': call}
              else
                'action': {'functionCall': call},
            },
            catalog: surface.defaultCatalog == null
                ? processor.catalogs.first.id
                : null,
          );
          surface.componentsModel.addComponent(component);
          final binder = GenericBinder(
            ComponentContext(surface, component),
            _probeSchema,
          );
          addTearDown(binder.dispose);
          if (kind == 'check') {
            evaluations.add(() => _checkOutcome(binder));
          } else {
            final callback =
                binder.resolvedProps.value['action'] as Future<void> Function();
            unawaited(callback());
          }
        default:
          fail('$label: unknown evaluation kind $kind.');
      }
      // Reading a value evaluates it, which is what makes the call.
      if (kind == 'binding' || kind == 'check') evaluations.last();
    } else if (step['respond'] case final Map<String, Object?> respond) {
      final CallAgentFunctionMessage message =
          outbound[respond['call']! as int];
      processor.processMessages({
        'version': '1.0',
        'agentFunctionResponse': {
          'functionCallId': message.functionCallId,
          for (final MapEntry<String, Object?> entry in respond.entries)
            if (entry.key != 'call') entry.key: entry.value,
        },
      });
    } else if (step['updateData'] case final Map<String, Object?> update) {
      surface.dataModel.set(update['path']! as String, update['value']);
      // Signals are lazy: a rendered component reads its bindings again when
      // the data changes, which is what re-evaluates them.
      for (final read in evaluations) {
        read();
      }
    } else if (step['cancelSurfaceCalls'] == true) {
      processor.rpc.cancelSurfaceCalls('main');
    } else if (step['deleteSurface'] == true) {
      processor.processMessages({
        'version': version.jsonValue,
        'deleteSurface': {'surfaceId': 'main'},
      });
    } else {
      fail(
        "$label: a step needs 'evaluate', 'respond', 'updateData', "
        "'cancelSurfaceCalls' or 'deleteSurface'.",
      );
    }
    await _flush();

    final List<CallAgentFunctionMessage> sent = outbound.sublist(outboundSeen);
    outboundSeen = outbound.length;
    for (final message in sent) {
      expect(message.surfaceId, 'main', reason: '$label: surfaceId');
    }
    final List<Object?> expectedOutbound =
        step['expectOutbound'] as List<Object?>? ?? const [];
    expect(
      [for (final message in sent) message.callFunction],
      step['outboundInAnyOrder'] == true
          ? unorderedEquals(expectedOutbound)
          : expectedOutbound,
      reason: '$label: outbound callFunction payloads',
    );

    final List<A2uiRendererError> reported = errors.sublist(errorsSeen);
    errorsSeen = errors.length;
    final List<Object?> expectedErrors =
        step['expectErrors'] as List<Object?>? ?? const [];
    expect(
      reported,
      hasLength(expectedErrors.length),
      reason:
          '$label: reported errors '
          '${[for (final e in reported) '${e.code}: ${e.message}']}',
    );
    for (var i = 0; i < expectedErrors.length; i++) {
      final expected = expectedErrors[i]! as Map<String, Object?>;
      expect(reported[i].code, expected['code'], reason: '$label: code');
      if (expected['message'] case final String message) {
        expect(reported[i].message, contains(message), reason: label);
      }
    }

    final List<A2uiRendererAction> dispatched = actions.sublist(actionsSeen);
    actionsSeen = actions.length;
    expect(
      [for (final action in dispatched) _actionFields(action)],
      step['expectActions'] ?? const <Object?>[],
      reason: '$label: dispatched actions',
    );

    if (step.containsKey('expectValues')) {
      expect(
        [for (final read in evaluations) read()],
        step['expectValues'],
        reason: '$label: values',
      );
    }
  }
}

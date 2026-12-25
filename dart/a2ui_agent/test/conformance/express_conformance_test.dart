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

import 'dart:convert';

import 'package:a2ui_agent/a2ui_agent.dart';
import 'package:a2ui_core/a2ui_core.dart';
import 'package:test/test.dart';

import 'suites.dart';

/// Runs the shared `conformance/agent/express/` suites against the Express
/// format, in each [SuiteVersion].
///
/// Lowered to v0.9, the harness moves messages between v1.0 and v0.9 as
/// `suites.dart` describes. The Express suites write a created surface in the
/// joined v1.0 form, a `createSurface` carrying its `components` and
/// `dataModel`.
///
/// A case whose catalog already declares a version before v1.0 has nothing to
/// lower, so it runs as written in v1.0 only. A case that needs something
/// this SDK does not implement is skipped with the reason.
const Map<String, Set<String>> _knownKeys = {
  'case:compile': {
    ...caseMetadataKeys,
    'args',
    'expect',
    'expect_error',
    'expect_present',
    'input',
  },
  'case:decompile': {
    ...caseMetadataKeys,
    'args',
    'expect_absent',
    'expect_contains',
    'expect_error',
    'expect_recompiled',
    'expect_round_trip',
    'messages',
  },
  'case:generate_prompt_snippet': {
    ...caseMetadataKeys,
    'args',
    'expect_absent',
    'expect_callable_functions',
    'expect_contains',
    'expect_deterministic',
    'expect_error',
  },
  'case:has_format_content': {...caseMetadataKeys, 'args', 'expect', 'input'},
  'case:parse_chunk': {
    ...caseMetadataKeys,
    'args',
    'expect_close',
    'expect_error',
    'expect_matches_single_shot',
    'steps',
  },
  'case:parse_response': {
    ...caseMetadataKeys,
    'args',
    'expect',
    'expect_error',
    'input',
  },
  'case:unwrap': {...caseMetadataKeys, 'args', 'expect', 'input'},
  'case:wrap': {
    ...caseMetadataKeys,
    'args',
    'expect_contains',
    'expect_output',
    'expect_round_trip',
    'parts',
  },
  'args:compile': {'catalog', 'catalogs', 'format'},
  'args:decompile': {'catalog', 'catalogs', 'format'},
  'args:generate_prompt_snippet': {
    'allowed_messages',
    'catalogs',
    'examples',
    'format',
  },
  'args:has_format_content': {'complete', 'format'},
  'args:parse_chunk': {
    'after_rejected_block',
    'catalog',
    'format',
    'progressive_keys',
    'wrapped',
  },
  'args:parse_response': {'catalog', 'format', 'wrapped'},
  'args:unwrap': {'format'},
  'args:wrap': {'format'},
  'step:parse_chunk': {
    'expect',
    'expect_error',
    'expect_in_block',
    'expect_partial_results',
    'input',
  },
};

void main() {
  final allCaseNames = <String>{};
  for (final suite in [
    'compiler',
    'response_parser',
    'response_streaming',
    'prompt_generator',
    'decompiler',
  ]) {
    final path = 'agent/express/$suite.yaml';
    for (final SuiteVersion version in SuiteVersion.values) {
      group('conformance $path ${version.label}', () {
        final List<Map<String, Object?>> cases = loadSuite(path);
        test('suite is not empty', () => expect(cases, isNotEmpty));
        for (final testCase in cases) {
          final name = testCase['name']! as String;
          allCaseNames.add(name);
          if (version == SuiteVersion.v0_9 &&
              caseTargetsPreV1(testCase['args']! as Map<String, Object?>)) {
            continue;
          }
          test(name, () => _runCase(testCase, version));
        }
      });
    }
  }
  verifyNoUnusedEntries('express', allCaseNames, _v1OnlyCases.keys);
}

const String _oneCatalogPerSurface =
    'v0.9 names one catalog per surface, so the case runs as written in v1.0 '
    'only.';

const String _reservedPlainKeys =
    'v0.9 reserves the plain path and call keys for data bindings and '
    'function calls, so a map literal that uses them runs as written in v1.0 '
    'only.';

const String _noUserMessage =
    'The v0.9 Action has no userMessage field, so an event carrying one runs '
    'as written in v1.0 only.';

const String _noSystemFunctions =
    'v0.9 defines no system functions, so a call to @index runs as written '
    'in v1.0 only.';

const String _noBareAccessibility =
    'Lowered to v0.9, the components of the simplified catalog declare no '
    'bare accessibility property, which the v0.9 validator rejects, so the '
    'case runs as written in v1.0 only.';

const String _noLiveOrHidden =
    'v0.9 accessibility attributes have no live or hidden field, so a case '
    'setting them runs as written in v1.0 only.';

const String _customEnvelopePropsTestName =
    'test_decompile_express_custom_metadata_and_catalog_id_properties_'
    'beside_mixins';

/// Cases that state what v0.9 cannot, so they run in [SuiteVersion.v1_0] (as
/// written) only, with the reason for each.
const Map<String, String> _v1OnlyCases = {
  'test_compile_express_index_system_function': _noSystemFunctions,
  'test_compile_express_index_system_function_positional_offset':
      _noSystemFunctions,
  'test_compile_express_index_system_function_named_offset': _noSystemFunctions,
  'test_compile_express_index_system_function_with_several_catalogs_'
          'names_no_catalog':
      _noSystemFunctions,
  'test_decompile_express_index_system_function': _noSystemFunctions,
  'test_decompile_express_index_system_function_with_several_catalogs':
      _noSystemFunctions,
  'test_express_snippet_lists_system_functions_from_v1_0': _noSystemFunctions,
  'test_compile_express_system_function_with_catalog_id_is_a_validation_error':
      _noSystemFunctions,
  'test_compile_express_unknown_system_function_is_a_validation_error':
      _noSystemFunctions,
  'test_compile_express_unreferenced_variable_holding_a_system_function_'
          'call_with_catalog_id_is_a_validation_error':
      _noSystemFunctions,
  'test_compile_express_unreferenced_variable_holding_an_unknown_system_'
          'function_is_a_validation_error':
      _noSystemFunctions,
  'test_compile_express_root_holding_an_unknown_system_function_is_a_'
          'validation_error':
      _noSystemFunctions,
  'test_compile_express_variable_holding_a_system_function_call_is_inlined':
      _noSystemFunctions,
  'test_compile_express_variable_holding_a_system_function_call_with_'
          'catalog_id_is_a_validation_error':
      _noSystemFunctions,
  'test_decompile_express_system_function_with_catalog_id_is_a_'
          'validation_error':
      _noSystemFunctions,
  'test_decompile_express_unknown_system_function_is_a_validation_error':
      _noSystemFunctions,
  'test_compile_express_event_user_message': _noUserMessage,
  'test_compile_express_event_user_message_binding_with_context':
      _noUserMessage,
  'test_decompile_express_event_action_with_user_message': _noUserMessage,
  'test_compile_express_event_user_message_function_call': _noUserMessage,
  'test_decompile_express_event_action_with_function_call_user_message':
      _noUserMessage,
  'test_express_snippet_teaches_event_user_message_from_v1_0': _noUserMessage,
  'test_compile_express_surface_targeting_names_a_catalog':
      _oneCatalogPerSurface,
  'test_compile_express_component_outside_pinned_surface_catalog_'
          'is_a_validation_error':
      _oneCatalogPerSurface,
  'test_express_snippet_names_both_catalogs_and_their_ids':
      _oneCatalogPerSurface,
  'test_express_snippet_with_two_catalogs_and_pruning': _oneCatalogPerSurface,
  'test_express_snippet_renders_multi_catalog_examples': _oneCatalogPerSurface,
  'test_express_snippet_preserves_supplied_example_order':
      _oneCatalogPerSurface,
  'test_express_snippet_is_deterministic': _oneCatalogPerSurface,
  'test_decompile_express_two_surfaces_in_two_catalogs': _oneCatalogPerSurface,
  'test_decompile_express_event_action_with_nested_context':
      'A v0.9 DynamicValue holds no map, so a map in an event\'s context runs '
      'as written in v1.0 only.',
  'test_decompile_express_non_identifier_id_from_v1_0_is_a_validation_error':
      'Before v1.0, component ids that are not UAX 31 identifiers are derived '
      'into variables rather than rejected.',
  'test_compile_express_non_identifier_id_from_v1_0_is_a_validation_error':
      'Before v1.0, component ids need not be UAX 31 identifiers.',
  'test_compile_express_map_literal_keeps_keys_named_like_express_constructs':
      _reservedPlainKeys,
  'test_compile_express_map_literal_keeps_quoted_keys_named_like_constructs':
      _reservedPlainKeys,
  'test_compile_express_map_literals_in_function_arguments_keep_their_keys':
      _reservedPlainKeys,
  'test_decompile_express_map_with_keys_named_like_express_constructs':
      _reservedPlainKeys,
  'test_decompile_express_map_with_plain_call_and_args_keys':
      _reservedPlainKeys,
  'test_decompile_express_map_with_a_binding_key_beside_other_keys':
      'Lowered to v0.9, the @path key becomes the plain path key, which '
      'v0.9 reserves for data bindings, so the case runs as written in v1.0 '
      'only.',
  'test_compile_express_map_with_call_like_keys_still_rejects_bindings':
      'Lowered to v0.9, this SDK does not reject a binding nested in a '
      'free-form object property.',
  'test_compile_express_surface_extensions_variable_reference':
      'Surface extensions are only supported in A2UI v1.0 or later.',
  'test_compile_express_empty_extensions_preserved':
      'Surface and component extensions require A2UI v1.0 or later.',
  'test_compile_express_standalone_call_renderer_or_agent_function':
      'Protocol v0.9 has no callRendererFunction message.',
  'test_compile_express_standalone_call_agent_only_function':
      'Protocol v0.9 has no callRendererFunction message.',
  'test_compile_express_standalone_call_renderer_only_function'
          '_is_validation_error':
      'Protocol v0.9 has no callRendererFunction message.',
  'test_compile_express_standalone_call_user_activation_function'
          '_is_validation_error':
      'Protocol v0.9 has no callRendererFunction message.',
  'test_express_snippet_names_only_agent_callable_functions'
          '_for_standalone_calls':
      'Protocol v0.9 function schema does not support allowedCallers.',
  'test_decompile_express_component_metadata_writes_extensions':
      'Surface and component extensions require A2UI v1.0 or later.',
  'test_decompile_express_legacy_bare_metadata_on_v1_0':
      'Surface and component extensions require A2UI v1.0 or later.',
  'test_decompile_express_legacy_bare_catalog_id_on_v1_0':
      _oneCatalogPerSurface,
  _customEnvelopePropsTestName: _oneCatalogPerSurface,
  'test_compile_express_component_accessibility': _noBareAccessibility,
  'test_compile_express_component_accessibility_takes_dynamic_strings':
      _noBareAccessibility,
  'test_decompile_express_component_accessibility_writes_keyword':
      _noBareAccessibility,
  'test_compile_express_component_accessibility_live_and_hidden':
      _noLiveOrHidden,
  'test_decompile_express_component_accessibility_live_and_hidden':
      _noLiveOrHidden,
};

/// Why this SDK cannot run [testCase] in [version], or null if it can.
String? _skipReason(Map<String, Object?> testCase, SuiteVersion version) {
  if (version == SuiteVersion.v1_0) return null;
  if (_v1OnlyCases[testCase['name']] case final String reason) return reason;
  if (jsonEncode(testCase).contains('"callRendererFunction"')) {
    return 'Protocol v0.9 has no callRendererFunction message.';
  }
  return null;
}

void _runCase(Map<String, Object?> testCase, SuiteVersion version) {
  if (_skipReason(testCase, version) case final String reason) {
    markTestSkipped(reason);
    return;
  }
  final action = testCase['action'] as String?;
  final Set<String>? allowedCaseKeys = _knownKeys['case:$action'];
  if (allowedCaseKeys == null) {
    throw UnsupportedError('Unknown action $action');
  }
  assertKnownKeys(testCase, allowedCaseKeys, 'case:$action');
  final args = testCase['args']! as Map<String, Object?>;
  assertKnownKeys(args, _knownKeys['args:$action']!, 'args:$action');
  expect(args['format'], 'express');
  if (action == 'parse_chunk') {
    _runChunks(testCase, version);
    return;
  }
  final Object? error = testCase['expect_error'];
  if (error != null) {
    expectThrowsCategory(() => _perform(testCase, version), error);
    return;
  }
  final Object? result = _perform(testCase, version);
  switch (action) {
    case 'generate_prompt_snippet':
      _checkSnippet(testCase, version, result! as String);
    case 'wrap':
      _checkWrapped(testCase, version, result! as String);
    case 'decompile':
      _checkDecompiled(testCase, version, result! as String);
    case 'compile':
      final messages = result! as List<Object?>;
      for (final Object? pointer
          in (testCase['expect_present'] as List<Object?>?) ?? const []) {
        _removePresent(messages, pointer! as String);
      }
      expect(messages, testCase['expect']);
    default:
      expect(result, withoutFinalFlags(testCase['expect']));
  }
}

void _runChunks(Map<String, Object?> testCase, SuiteVersion version) {
  final args = testCase['args']! as Map<String, Object?>;
  final bool wrapped = args['wrapped'] as bool? ?? true;
  final String? catalogId = version.injectedCatalog(testCase);
  List<Object?> lift(List<StreamPart> parts) =>
      version.partsJson(parts, injectedCatalogId: catalogId, join: true);
  final Parser parser = _format(testCase, version).createParser();
  final ResponseReader<StreamPart> stream =
      args['after_rejected_block'] == 'continue'
      ? parser.openContinuingStream(wrapped: wrapped)
      : parser.openStream(wrapped: wrapped);
  void expectInBlock(Map<String, Object?> step, int i) {
    if (step['expect_in_block'] case final bool inBlock) {
      expect(stream.isInBlock, inBlock, reason: 'step $i: in block');
    }
  }

  final chunks = <String>[];
  final yielded = <Object?>[];
  for (final (int i, Object? step)
      in (testCase['steps']! as List<Object?>).indexed) {
    final stepCase = step! as Map<String, Object?>;
    assertKnownKeys(
      stepCase,
      _knownKeys['step:parse_chunk']!,
      'step:parse_chunk',
    );
    final chunk = stepCase['input']! as String;
    chunks.add(chunk);
    if (stepCase['expect_error'] case final Object error) {
      A2uiError? thrown;
      expectThrowsCategory(
        () {
          try {
            stream.feed(chunk);
          } on A2uiError catch (e) {
            thrown = e;
            rethrow;
          }
        },
        error,
        reason: 'step $i',
      );
      if (stepCase['expect_partial_results'] case final Object partial) {
        expect(
          lift(thrown!.partialResults),
          partial,
          reason: 'step $i: partial results',
        );
      }
      expectInBlock(stepCase, i);
      return;
    }
    final List<Object?> parts = lift(stream.feed(chunk));
    expect(parts, stepCase['expect'], reason: 'step $i: ${stepCase['input']}');
    expectInBlock(stepCase, i);
    yielded.addAll(parts);
  }
  if (testCase['expect_error'] case final Object error) {
    expectThrowsCategory(stream.close, error, reason: 'close');
    return;
  }
  final List<Object?> closed = lift(stream.close());
  if (testCase['expect_close'] case final Object expected) {
    expect(closed, expected, reason: 'close');
  }
  yielded.addAll(closed);
  if (testCase['expect_matches_single_shot'] == true) {
    expect(
      _mergeAdjacentText(yielded),
      _mergeAdjacentText(
        lift(parser.parseResponse(chunks.join(), wrapped: wrapped)),
      ),
    );
  }
}

List<Object?> _mergeAdjacentText(List<Object?> parts) {
  final merged = <Object?>[];
  for (final part in parts) {
    if (merged.isNotEmpty &&
        merged.last is Map<String, Object?> &&
        part is Map<String, Object?> &&
        (merged.last as Map<String, Object?>).containsKey('text') &&
        part.containsKey('text')) {
      final lastMap = Map<String, Object?>.from(
        merged.last as Map<String, Object?>,
      );
      lastMap['text'] = '${lastMap['text']}${part['text']}';
      merged[merged.length - 1] = lastMap;
    } else {
      merged.add(part);
    }
  }
  return merged;
}

InferenceFormat _format(Map<String, Object?> testCase, SuiteVersion version) {
  final args = testCase['args']! as Map<String, Object?>;
  final progressiveKeys = args['progressive_keys'] as List<Object?>?;
  return ExpressFormatFactory(
    allowedMessages: (args['allowed_messages'] as List<Object?>?)
        ?.cast<String>(),
    progressiveKeys: progressiveKeys == null
        ? defaultExpressProgressiveKeys
        : {for (final Object? key in progressiveKeys) key! as String},
  ).createFormat(
    version.catalogs(args),
    examples: [
      for (final Object? path in args['examples'] as List<Object?>? ?? const [])
        version.example(path! as String),
    ],
  );
}

/// Performs the call a case names, with its result in the suite's
/// vocabulary.
Object? _perform(Map<String, Object?> testCase, SuiteVersion version) {
  final args = testCase['args']! as Map<String, Object?>;
  final InferenceFormat format = _format(testCase, version);
  final input = testCase['input'] as String?;
  switch (testCase['action']) {
    case 'generate_prompt_snippet':
      return format.promptGenerator.generate();
    case 'wrap':
      return format.createParser().wrap(
        rawParts(testCase['parts']! as List<Object?>),
      );
    case 'has_format_content':
      return format.createParser().hasFormatContent(
        input!,
        complete: args['complete'] as bool? ?? false,
      );
    case 'unwrap':
      return [
        for (final RawResponsePart part in format.createParser().unwrap(input!))
          rawPartJson(part),
      ];
    case 'compile':
      return version.messagesJson(
        format.createParser().compile(input!),
        join: true,
      );
    case 'decompile':
      return format.createParser().decompile(
        version.messages(testCase['messages']! as List<Object?>),
      );
    case 'parse_response':
      return version.partsJson(
        format.createParser().parseResponse(
          input!,
          wrapped: args['wrapped'] as bool? ?? true,
        ),
        join: true,
      );
    default:
      throw UnsupportedError('Unknown action ${testCase['action']}');
  }
}

/// Checks the output of a `wrap` case, and that unwrapping it returns the
/// parts the case supplied when the case asks.
void _checkWrapped(
  Map<String, Object?> testCase,
  SuiteVersion version,
  String output,
) {
  if (testCase['expect_output'] case final String expected) {
    expect(output, expected);
  }
  for (final Object? text
      in (testCase['expect_contains'] as List<Object?>?) ?? const []) {
    expect(output, contains(text));
  }
  if (testCase['expect_round_trip'] == true) {
    expect([
      for (final RawResponsePart part in _format(
        testCase,
        version,
      ).createParser().unwrap(output))
        rawPartJson(part),
    ], withoutFinalFlags(testCase['parts']));
  }
}

/// Checks the output of a `decompile` case, and that compiling it returns
/// the messages the case started from when the case asks.
void _checkDecompiled(
  Map<String, Object?> testCase,
  SuiteVersion version,
  String output,
) {
  for (final Object? text
      in (testCase['expect_contains'] as List<Object?>?) ?? const []) {
    expect(output, contains(text));
  }
  for (final Object? text
      in (testCase['expect_absent'] as List<Object?>?) ?? const []) {
    expect(output, isNot(contains(text)));
  }
  if (testCase['expect_round_trip'] == true) {
    expect(
      version.messagesJson(
        _format(testCase, version).createParser().compile(output),
        join: true,
      ),
      testCase['messages'],
      reason: 'Express written:\n$output',
    );
  }
  if (testCase['expect_recompiled'] case final Object expected) {
    expect(
      version.messagesJson(
        _format(testCase, version).createParser().compile(output),
        join: true,
      ),
      expected,
      reason: 'Express written:\n$output',
    );
  }
}

void _checkSnippet(
  Map<String, Object?> testCase,
  SuiteVersion version,
  String snippet,
) {
  expectSnippet(snippet, testCase);
  if (testCase['expect_callable_functions'] case final List<Object?> expected) {
    final args = testCase['args']! as Map<String, Object?>;
    expect(agentCallableFunctions(version.catalogs(args)), expected);
    for (final name in expected) {
      expect(snippet, contains(name));
    }
  }
  if (testCase['expect_deterministic'] == true) {
    expect(_perform(testCase, version), snippet);
  }
}

/// Asserts that the JSON Pointer [pointer] names a value that is not empty
/// in [messages], and removes it.
void _removePresent(List<Object?> messages, String pointer) {
  final List<String> keys = pointer.split('/').skip(1).toList();
  Object? parent = messages;
  for (final String key in keys.take(keys.length - 1)) {
    parent = parent is List ? parent[int.parse(key)] : (parent! as Map)[key];
  }
  final Object? value = (parent! as Map).remove(keys.last);
  expect(value, isNotNull, reason: '$pointer is present');
  expect(value, isNot(isEmpty), reason: '$pointer is not empty');
}

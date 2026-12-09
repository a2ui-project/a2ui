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

import 'package:a2ui_core/a2ui_core.dart';
import 'package:meta/meta.dart';

import '../models.dart';
import '../runtime.dart';

/// Error code emitted when a session exceeds its predicate rate limit.
@experimental
const String rateLimitedErrorCode = 'RATE_LIMITED';

const Set<String> _forbiddenGenericNames = {'judge', 'classify'};
const String _genericPredicateErrorMessage =
    'Decision predicate evaluation failed.';
const String _rateLimitErrorMessage = 'Decision predicate rate limit exceeded.';
const double _yesProbabilityThreshold = 0.5;

/// Server-owned boolean decision predicate exposed as an [AgentFunction].
@experimental
@immutable
final class NamedPredicateSpec {
  NamedPredicateSpec({
    required this.name,
    required this.questionPrompt,
    this.maxInputLength = 2000,
    this.timeout = const Duration(seconds: 5),
  }) {
    if (name.trim().isEmpty) {
      throw ArgumentError(
        'NamedPredicateSpec.name must be a non-empty string.',
      );
    }
    if (!isValidUax31Identifier(name)) {
      throw ArgumentError(
        "NamedPredicateSpec.name '$name' must be a valid UAX 31 identifier.",
      );
    }
    if (_forbiddenGenericNames.contains(name)) {
      throw ArgumentError(
        "Generic predicate name '$name' is forbidden; register a "
        'domain-specific server-owned predicate instead.',
      );
    }
    if (questionPrompt.trim().isEmpty) {
      throw ArgumentError(
        'NamedPredicateSpec.questionPrompt must be a non-empty string.',
      );
    }
    if (maxInputLength < 1) {
      throw ArgumentError(
        'NamedPredicateSpec.maxInputLength must be a positive integer, '
        'got $maxInputLength.',
      );
    }
    if (timeout <= Duration.zero) {
      throw ArgumentError(
        'NamedPredicateSpec.timeout must be a positive Duration, '
        'got $timeout.',
      );
    }
  }

  final String name;
  final String questionPrompt;
  final int maxInputLength;
  final Duration timeout;
}

/// Monotonic process clock, so wall-clock adjustments cannot shift windows.
final Stopwatch _monotonicClock = Stopwatch()..start();

Duration _defaultClock() => _monotonicClock.elapsed;

/// Per-session sliding-window rate limiter for decision agent functions.
///
/// The optional `clock` returns the current time as an offset from any fixed
/// origin; it defaults to a monotonic process clock.
@experimental
class SessionRateLimiter {
  SessionRateLimiter({
    this.maxCalls = 10,
    this.window = const Duration(seconds: 60),
    Duration Function()? clock,
    this._maxSessions = 4096,
  }) : _clock = clock ?? _defaultClock {
    if (maxCalls < 1) {
      throw ArgumentError(
        'maxCalls must be a positive integer, got $maxCalls.',
      );
    }
    if (window <= Duration.zero) {
      throw ArgumentError('window must be a positive Duration, got $window.');
    }
    if (_maxSessions < 1) {
      throw ArgumentError(
        'maxSessions must be a positive integer, got $_maxSessions.',
      );
    }
  }

  final int maxCalls;
  final Duration window;
  final Duration Function() _clock;
  final int _maxSessions;
  final Map<String, Queue<Duration>> _buckets = {};

  void _evictStale(Duration cutoff) {
    _buckets.removeWhere(
      (String _, Queue<Duration> bucket) =>
          bucket.isEmpty || bucket.last <= cutoff,
    );
  }

  /// Records one call for [sessionId] if within quota, returning `true`.
  bool tryAcquire(String sessionId) {
    if (sessionId.trim().isEmpty) {
      throw ArgumentError('sessionId must be a non-empty string.');
    }
    final Duration now = _clock();
    final Duration cutoff = now - window;
    Queue<Duration>? bucket = _buckets[sessionId];
    if (bucket == null) {
      if (_buckets.length >= _maxSessions) {
        _evictStale(cutoff);
        if (_buckets.length >= _maxSessions) return false;
      }
      bucket = Queue<Duration>();
      _buckets[sessionId] = bucket;
    }
    while (bucket.isNotEmpty && bucket.first <= cutoff) {
      bucket.removeFirst();
    }
    if (bucket.length >= maxCalls) return false;
    bucket.addLast(now);
    return true;
  }

  /// Records one call for [sessionId] or throws [A2uiRpcError] with
  /// [rateLimitedErrorCode].
  void acquire(String sessionId) {
    if (!tryAcquire(sessionId)) {
      throw A2uiRpcError.custom(_rateLimitErrorMessage, rateLimitedErrorCode);
    }
  }

  /// Clears recorded call history for [sessionId], or all sessions when `null`.
  void reset([String? sessionId]) {
    if (sessionId == null) {
      _buckets.clear();
    } else {
      _buckets.remove(sessionId);
    }
  }
}

String _extractValidatedValue(
  Map<String, Object?> args,
  NamedPredicateSpec spec,
) {
  if (args.length != 1 || !args.containsKey('value')) {
    throw A2uiRpcError(
      "Function '${spec.name}' accepts only the 'value' string argument.",
      RpcErrorCode.invalidFunctionCall,
    );
  }
  final Object? value = args['value'];
  if (value is! String) {
    throw A2uiRpcError(
      "Argument 'value' for '${spec.name}' must be a string.",
      RpcErrorCode.invalidFunctionCall,
    );
  }
  if (value.runes.length > spec.maxInputLength) {
    throw A2uiRpcError(
      "Argument 'value' for '${spec.name}' exceeds maxLength "
      '(${spec.maxInputLength}).',
      RpcErrorCode.invalidFunctionCall,
    );
  }
  return value;
}

AgentFunction _buildSinglePredicateFunction(
  DecisionModel decisionModel,
  NamedPredicateSpec spec, {
  required String sessionId,
  required SessionRateLimiter rateLimiter,
}) {
  final question = DecisionQuestion(
    id: 'predicate:${spec.name}',
    kind: QuestionKind.boolean,
    prompt: spec.questionPrompt,
    allowNone: false,
  );
  final CatalogApi declarationCatalog = Catalog.fromJson(<String, Object?>{
    r'$schema': Catalog.jsonSchemaDialect,
    'catalogId': 'urn:a2ui:predicate:${spec.name}',
    'functions': <String, Object?>{
      spec.name: <String, Object?>{
        'returnType': 'boolean',
        'parameters': <String, Object?>{
          'type': 'object',
          'properties': <String, Object?>{
            'value': <String, Object?>{
              'type': 'string',
              'maxLength': spec.maxInputLength,
            },
          },
          'required': <String>['value'],
          'additionalProperties': false,
        },
      },
    },
  });

  Future<bool> handle(
    Map<String, dynamic> args,
    AgentFunctionContext context,
  ) async {
    final String value = _extractValidatedValue(args, spec);
    rateLimiter.acquire(sessionId);
    final batch = DecisionBatch(state: value, questions: [question]);
    final List<DecisionAnswer> answers;
    try {
      answers = await invokeDecisionModel(
        decisionModel,
        batch,
        timeout: spec.timeout,
      );
    } catch (_) {
      throw A2uiRpcError(
        _genericPredicateErrorMessage,
        RpcErrorCode.executionError,
      );
    }
    final DecisionAnswer? ans = answers
        .where((DecisionAnswer a) => a.questionId == question.id)
        .firstOrNull;
    final double? yesProb = ans?.distribution.probabilities['yes'];
    if (yesProb == null ||
        !yesProb.isFinite ||
        yesProb < 0.0 ||
        yesProb > 1.0) {
      throw A2uiRpcError(
        _genericPredicateErrorMessage,
        RpcErrorCode.executionError,
      );
    }
    return yesProb >= _yesProbabilityThreshold;
  }

  return AgentFunction.fromApi(
    declarationCatalog.functions[spec.name]!,
    handle,
  );
}

/// Builds per-session [AgentFunction] handlers for named decision predicates.
@experimental
List<AgentFunction> buildPredicateAgentFunctions(
  DecisionModel decisionModel,
  Iterable<NamedPredicateSpec> specs, {
  required String sessionId,
  required SessionRateLimiter rateLimiter,
}) {
  if (sessionId.trim().isEmpty) {
    throw ArgumentError('sessionId must be a non-empty string.');
  }
  final seenNames = <String>{};
  final functions = <AgentFunction>[];
  for (final spec in specs) {
    if (!seenNames.add(spec.name)) {
      throw A2uiCatalogError(
        "Duplicate decision predicate name: '${spec.name}'.",
      );
    }
    functions.add(
      _buildSinglePredicateFunction(
        decisionModel,
        spec,
        sessionId: sessionId,
        rateLimiter: rateLimiter,
      ),
    );
  }
  return functions;
}

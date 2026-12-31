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

final RegExp _gaIdentifierPattern = RegExp(r'^[A-Za-z][A-Za-z0-9_]*$');

const Set<String> _allowedEventNames = <String>{
  'command_finished',
  'analytics_enabled',
};

/// Exception thrown when an analytics payload violates Measurement Protocol
/// constraints.
class AnalyticsPayloadException implements Exception {
  /// Description of the validation failure.
  final String message;

  /// Creates an [AnalyticsPayloadException].
  const AnalyticsPayloadException(this.message);

  @override
  String toString() => 'AnalyticsPayloadException: $message';
}

/// Validates that [body] conforms to GA4 Measurement Protocol limits and the
/// CLI's allowlisted event names.
///
/// Throws [AnalyticsPayloadException] if any field violates constraints.
void validateAnalyticsPayload(Map<String, Object?> body) {
  for (final String key in body.keys) {
    if (key != 'client_id' && key != 'events') {
      throw AnalyticsPayloadException('Unexpected top-level key "$key".');
    }
  }

  final Object? clientId = body['client_id'];
  if (clientId is! String || clientId.isEmpty) {
    throw const AnalyticsPayloadException(
      'client_id must be a non-empty string.',
    );
  }

  final Object? events = body['events'];
  if (events is! List || events.isEmpty || events.length > 25) {
    throw const AnalyticsPayloadException(
      'events must be a list with 1 to 25 entries.',
    );
  }

  for (final Object? entry in events) {
    if (entry is! Map<String, Object?>) {
      throw const AnalyticsPayloadException('Each event must be a JSON map.');
    }

    final Object? eventName = entry['name'];
    if (eventName is! String ||
        eventName.isEmpty ||
        eventName.length > 40 ||
        !_gaIdentifierPattern.hasMatch(eventName)) {
      throw AnalyticsPayloadException('Invalid event name "$eventName".');
    }
    if (!_allowedEventNames.contains(eventName)) {
      throw AnalyticsPayloadException(
        'Event name "$eventName" is not in the allowlist.',
      );
    }

    final Object? params = entry['params'];
    if (params is! Map<String, Object?>) {
      throw AnalyticsPayloadException(
        'Event "$eventName" must carry a params map.',
      );
    }
    if (params.length > 25) {
      throw AnalyticsPayloadException(
        'Event "$eventName" exceeds the 25-parameter limit.',
      );
    }

    final Object? sessionId = params['session_id'];
    if (sessionId is! int || sessionId <= 0) {
      throw AnalyticsPayloadException(
        'Event "$eventName" requires a positive integer session_id.',
      );
    }
    final Object? engagement = params['engagement_time_msec'];
    if (engagement is! int || engagement < 1) {
      throw AnalyticsPayloadException(
        'Event "$eventName" requires engagement_time_msec >= 1.',
      );
    }

    for (final MapEntry<String, Object?> param in params.entries) {
      final String key = param.key;
      final Object? value = param.value;

      if (key.isEmpty ||
          key.length > 40 ||
          !_gaIdentifierPattern.hasMatch(key)) {
        throw AnalyticsPayloadException(
          'Invalid parameter name "$key" on event "$eventName".',
        );
      }
      if (value is! String &&
          value is! int &&
          value is! double &&
          value is! bool) {
        throw AnalyticsPayloadException(
          'Parameter "$key" on event "$eventName" has unsupported type '
          '${value.runtimeType}.',
        );
      }
      if (value is String && value.length > 100) {
        throw AnalyticsPayloadException(
          'Parameter "$key" on event "$eventName" exceeds 100 characters.',
        );
      }
    }
  }
}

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
import 'dart:io' as io;

/// Default host for the Google Analytics 4 Measurement Protocol endpoint.
const String measurementProtocolHost = 'www.google-analytics.com';

/// Default path for the Google Analytics 4 Measurement Protocol endpoint.
const String measurementProtocolPath = '/mp/collect';

/// Transport interface for sending serialized analytics payloads.
abstract interface class AnalyticsTransport {
  /// Sends a single Measurement Protocol [payload].
  Future<void> send(Map<String, Object?> payload);

  /// Releases any underlying resources and aborts pending connections.
  void close();
}

/// Sends Measurement Protocol payloads over HTTPS using `dart:io`'s
/// [io.HttpClient].
final class MeasurementProtocolTransport implements AnalyticsTransport {
  final Uri _targetUri;
  final io.HttpClient Function() _httpClientFactory;
  io.HttpClient? _client;
  bool _closed = false;

  /// Creates a [MeasurementProtocolTransport] targeting [measurementId] and
  /// [apiSecret].
  MeasurementProtocolTransport({
    required String measurementId,
    required String apiSecret,
    Uri? endpoint,
    io.HttpClient Function()? httpClientFactory,
  }) : _targetUri = _buildUri(
         measurementId: measurementId,
         apiSecret: apiSecret,
         endpoint: endpoint,
       ),
       _httpClientFactory = httpClientFactory ?? _defaultHttpClientFactory;

  static io.HttpClient _defaultHttpClientFactory() =>
      io.HttpClient()..userAgent = null;

  static Uri _buildUri({
    required String measurementId,
    required String apiSecret,
    Uri? endpoint,
  }) {
    final queryParameters = <String, String>{
      'measurement_id': measurementId,
      'api_secret': apiSecret,
    };
    if (endpoint != null) {
      return endpoint.replace(
        queryParameters: <String, String>{
          ...endpoint.queryParameters,
          ...queryParameters,
        },
      );
    }
    return Uri.https(
      measurementProtocolHost,
      measurementProtocolPath,
      queryParameters,
    );
  }

  @override
  Future<void> send(Map<String, Object?> payload) async {
    if (_closed) {
      return;
    }
    try {
      final io.HttpClient client = _client ??= _httpClientFactory();
      final io.HttpClientRequest request = await client.postUrl(_targetUri);
      final List<int> bytes = utf8.encode(jsonEncode(payload));
      request.headers.set(
        io.HttpHeaders.contentTypeHeader,
        'application/json; charset=UTF-8',
      );
      request.contentLength = bytes.length;
      request.add(bytes);
      final io.HttpClientResponse response = await request.close();
      await response.drain<void>();
    } catch (_) {
      // Swallow network and abort errors so analytics never affects CLI exit.
    }
  }

  @override
  void close() {
    _closed = true;
    try {
      _client?.close(force: true);
    } catch (_) {
      // Ignore close errors.
    }
    _client = null;
  }
}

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
import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:http/http.dart' as http;

import 'chat_controller.dart';

/// Hidden turns that tell the model about a pause.
class _Note {
  static const String resume =
      '(The answer above was paused by the user and is now resumed. '
      'Continue it exactly where it stopped, without repeating anything.)';
  static const String interrupted =
      '(The user stopped the answer above before it was finished.)';
}

/// Streams answers from the Gemini API, called directly from the app.
class GeminiAssistant implements Assistant {
  GeminiAssistant({
    required this.apiKey,
    required this.systemPrompt,
    @visibleForTesting http.Client Function()? newClient,
  }) : _newClient = newClient ?? http.Client.new;

  final String apiKey;
  final String systemPrompt;

  /// Makes the client for one answer.
  final http.Client Function() _newClient;

  static const String model = 'gemini-flash-latest';

  static final Uri _endpoint = Uri.parse(
    'https://generativelanguage.googleapis.com/v1beta/models/'
    '$model:streamGenerateContent?alt=sse',
  );

  @override
  Stream<AnswerChunk> answer(List<ChatMessage> history) {
    final request = http.Request('POST', _endpoint)
      ..headers['Content-Type'] = 'application/json'
      ..headers['x-goog-api-key'] = apiKey
      ..body = jsonEncode({
        'systemInstruction': {
          'parts': [
            {'text': systemPrompt},
          ],
        },
        'contents': contentsOf(history),
        'generationConfig': {
          'thinkingConfig': {'includeThoughts': true},
        },
      });

    // A client per answer, so that closing it aborts this answer only. It is
    // closed as soon as the listener cancels, rather than at the next chunk,
    // which an `async*` generator would wait for.
    final http.Client client = _newClient();
    late final StreamController<AnswerChunk> controller;

    Future<void> run() async {
      try {
        final http.StreamedResponse response = await client.send(request);
        if (response.statusCode != 200) {
          throw http.ClientException('Gemini returned ${response.statusCode}.');
        }

        // Server-sent events: each 'data:' line holds one JSON response.
        final Stream<String> lines = response.stream
            .transform(utf8.decoder)
            .transform(const LineSplitter());
        await for (final String line in lines) {
          if (controller.isClosed) break;
          if (!line.startsWith('data:')) continue;
          final String payload = line.substring(5).trim();
          if (payload.isEmpty || payload == '[DONE]') continue;
          final json = jsonDecode(payload) as Map<String, Object?>;
          checkFailure(json);
          for (final Map<String, Object?> part in _parts(json)) {
            final text = part['text'] as String?;
            if (text == null || text.isEmpty) continue;
            controller.add((text: text, isThought: part['thought'] == true));
          }
        }
      } catch (error, stackTrace) {
        // After a cancel, closing the client fails the request on purpose.
        if (!controller.isClosed) controller.addError(error, stackTrace);
      } finally {
        client.close();
        if (!controller.isClosed) await controller.close();
      }
    }

    controller = StreamController<AnswerChunk>(
      onListen: run,
      onCancel: () {
        client.close();
        unawaited(controller.close());
      },
    );
    return controller.stream;
  }

  /// Throws when a streamed [json] response reports an error or a blocked
  /// prompt, which come without candidates and would otherwise end the
  /// answer empty and silently.
  @visibleForTesting
  static void checkFailure(Map<String, Object?> json) {
    final error = json['error'] as Map<String, Object?>?;
    if (error != null) {
      throw http.ClientException('Gemini failed: ${error['message']}');
    }
    final feedback = json['promptFeedback'] as Map<String, Object?>?;
    final Object? blockReason = feedback?['blockReason'];
    if (blockReason != null) {
      throw http.ClientException('Gemini blocked the prompt: $blockReason.');
    }
  }

  static List<Map<String, Object?>> _parts(Map<String, Object?> json) {
    final List<Object?> candidates =
        json['candidates'] as List<Object?>? ?? const [];
    if (candidates.isEmpty) return const [];
    final candidate = candidates.first as Map<String, Object?>;
    final content = candidate['content'] as Map<String, Object?>?;
    final List<Object?> parts = content?['parts'] as List<Object?>? ?? const [];
    return parts.cast<Map<String, Object?>>();
  }

  /// The conversation in Gemini's format, with notes about paused answers.
  ///
  /// Gemini expects the roles to alternate, so consecutive turns of one role,
  /// such as context added during a pause, are merged into one.
  @visibleForTesting
  static List<Map<String, Object?>> contentsOf(List<ChatMessage> history) {
    final List<(Role, String)> turns = [];
    for (final message in history) {
      if (message.text.isEmpty) continue;
      turns.add((message.role, message.text));
      if (message.interrupted) {
        final bool isLast = identical(message, history.last);
        turns.add((Role.user, isLast ? _Note.resume : _Note.interrupted));
      }
    }

    final List<Map<String, Object?>> contents = [];
    Role? previous;
    for (final (Role role, String text) in turns) {
      final part = {'text': text};
      if (role == previous) {
        (contents.last['parts'] as List<Object?>).add(part);
      } else {
        contents.add({
          'role': role == Role.model ? 'model' : 'user',
          'parts': <Object?>[part],
        });
      }
      previous = role;
    }
    return contents;
  }
}

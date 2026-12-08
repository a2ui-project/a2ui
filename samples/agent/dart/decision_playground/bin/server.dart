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

import 'dart:io';

import 'package:a2ui_decision_playground/adapters.dart';
import 'package:a2ui_decision_playground/agent.dart';
import 'package:a2ui_decision_playground/server.dart';

String? _readFlag(List<String> args, String name) {
  final int idx = args.indexOf(name);
  if (idx != -1 && idx + 1 < args.length) return args[idx + 1];
  final prefix = '$name=';
  for (final arg in args) {
    if (arg.startsWith(prefix)) return arg.substring(prefix.length);
  }
  return null;
}

Future<void> main(List<String> args) async {
  final String host = _readFlag(args, '--host') ?? 'localhost';
  final int port = int.parse(_readFlag(args, '--port') ?? '10010');
  final String modeStr =
      _readFlag(args, '--mode') ??
      Platform.environment['A2UI_PLAYGROUND_MODE'] ??
      'cascade';
  final String backendKind =
      _readFlag(args, '--backend') ??
      Platform.environment['A2UI_DECISION_BACKEND'] ??
      'mock';

  final PlaygroundMode mode =
      PlaygroundMode.tryParse(modeStr) ?? PlaygroundMode.cascade;
  final PlaygroundBackend backend = createPlaygroundModel(
    backendKind: backendKind,
  );
  final agent = PlaygroundAgent(backend: backend, initialMode: mode);
  final server = PlaygroundServer(agent);
  await server.start(host: host, port: port);
  stdout.writeln(
    'A2UI Decision Playground (Dart) listening on ${server.baseUrl} '
    '(mode=${mode.wireValue}, backend=${agent.backendKind}/${agent.modelId})',
  );
  ProcessSignal.sigint.watch().listen((_) async {
    await server.close();
    exit(0);
  });
}

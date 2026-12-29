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

import 'package:a2ui_cli/a2ui_cli.dart';
import 'package:a2ui_cli/src/update_check.dart';

Future<void> main(List<String> args) async {
  final UpdateCheck? updateCheck = _startUpdateCheck();
  final int exitCode = await runCli(args);
  final String? notice = await updateCheck?.finish();
  if (notice != null) {
    stderr.writeln(notice);
  }
  exit(exitCode);
}

UpdateCheck? _startUpdateCheck() {
  try {
    return UpdateCheck.forCurrentProcess()..start();
  } catch (_) {
    return null;
  }
}

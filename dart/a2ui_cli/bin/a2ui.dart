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

import 'package:a2ui_cli/src/analytics/analytics_client.dart';
import 'package:a2ui_cli/src/cli.dart';

Future<void> main(List<String> args) async {
  Analytics analytics;
  try {
    analytics = createCliAnalytics(args: args);
  } catch (_) {
    analytics = const NoOpAnalytics();
  }
  final int exitCode;
  try {
    exitCode = await runCliWithAnalytics(args, analytics: analytics);
  } finally {
    await analytics.close();
  }
  exit(exitCode);
}

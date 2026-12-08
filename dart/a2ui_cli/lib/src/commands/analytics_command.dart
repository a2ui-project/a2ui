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

import 'dart:io' as io;

import 'package:args/command_runner.dart';

import '../analytics/analytics_client.dart';

/// CLI command for inspecting usage analytics.
class AnalyticsCommand extends Command<int> {
  /// Output sink for status messages and usage text.
  final StringSink outSink;

  @override
  final String name = 'analytics';

  @override
  final String description = 'Show A2UI CLI usage analytics information.';

  /// Creates an [AnalyticsCommand] backed by [analytics].
  AnalyticsCommand({StringSink? outSink, Analytics? analytics})
    : outSink = outSink ?? io.stdout {
    addSubcommand(
      _AnalyticsStatusCommand(
        outSink: this.outSink,
        analytics: analytics ?? const NoOpAnalytics(),
      ),
    );
  }

  @override
  void printUsage() {
    outSink.writeln(usage);
  }
}

class _AnalyticsStatusCommand extends Command<int> {
  final StringSink outSink;
  final Analytics analytics;

  @override
  final String name = 'status';

  @override
  final String description = 'Show current A2UI CLI usage analytics status.';

  _AnalyticsStatusCommand({required this.outSink, required this.analytics});

  @override
  void printUsage() {
    outSink.writeln(usage);
  }

  @override
  Future<int> run() async {
    outSink.writeln(analytics.describeStatus());
    return 0;
  }
}

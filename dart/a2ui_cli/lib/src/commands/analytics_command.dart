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

/// CLI command for managing usage analytics preferences.
class AnalyticsCommand extends Command<int> {
  /// Output sink for status messages and usage text.
  final StringSink outSink;

  /// Error sink for failures writing analytics preferences.
  final StringSink errSink;

  @override
  final String name = 'analytics';

  @override
  final String description = 'Manage A2UI CLI usage analytics.';

  /// Creates an [AnalyticsCommand] backed by [analytics].
  AnalyticsCommand({
    StringSink? outSink,
    StringSink? errSink,
    Analytics? analytics,
  }) : outSink = outSink ?? io.stdout,
       errSink = errSink ?? io.stderr {
    final Analytics resolvedAnalytics = analytics ?? const NoOpAnalytics();
    addSubcommand(
      _AnalyticsToggleCommand(
        enable: false,
        outSink: this.outSink,
        errSink: this.errSink,
        analytics: resolvedAnalytics,
      ),
    );
    addSubcommand(
      _AnalyticsToggleCommand(
        enable: true,
        outSink: this.outSink,
        errSink: this.errSink,
        analytics: resolvedAnalytics,
      ),
    );
    addSubcommand(
      _AnalyticsStatusCommand(
        outSink: this.outSink,
        analytics: resolvedAnalytics,
      ),
    );
  }

  @override
  void printUsage() {
    outSink.writeln(usage);
  }
}

class _AnalyticsToggleCommand extends Command<int> {
  final bool enable;
  final StringSink outSink;
  final StringSink errSink;
  final Analytics analytics;

  @override
  String get name => enable ? 'enable' : 'disable';

  @override
  String get description => enable
      ? 'Enable A2UI CLI usage analytics.'
      : 'Disable A2UI CLI usage analytics and delete the local client id.';

  _AnalyticsToggleCommand({
    required this.enable,
    required this.outSink,
    required this.errSink,
    required this.analytics,
  });

  @override
  void printUsage() {
    outSink.writeln(usage);
  }

  @override
  Future<int> run() async {
    final bool updated = await analytics.setEnabled(enable);
    if (!updated) {
      errSink.writeln(
        'Error: Could not update analytics preferences in the user state '
        'directory.',
      );
      return 1;
    }

    if (!analytics.isConfigured) {
      outSink.writeln(
        'Preference saved. This build of the A2UI CLI has no analytics '
        'configured and never sends usage data.',
      );
      return 0;
    }

    if (enable) {
      outSink.writeln('A2UI CLI usage analytics enabled.');
    } else {
      outSink.writeln('A2UI CLI usage analytics disabled.');
    }
    return 0;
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

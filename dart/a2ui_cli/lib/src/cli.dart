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

import 'package:a2ui_core/a2ui_core.dart' show A2uiError;
import 'package:args/args.dart';
import 'package:args/command_runner.dart';

import 'analytics/analytics_client.dart';
import 'analytics/analytics_event.dart';
import 'analytics/analytics_state.dart' show analyticsFirstRunNotice;
import 'commands/codegen_command.dart';
import 'commands/lint_command.dart';

const String _defaultPackageVersion = '0.6.0';

/// Where the CLI asks users to report an unexpected exception.
const String _issueTrackerUrl =
    'https://github.com/a2ui-project/a2ui/issues/new/choose';

/// The current version of the A2UI CLI package. Can be overridden at
/// compile-time via `-DCLI_VERSION=<version>` during binary builds.
const String packageVersion = String.fromEnvironment(
  'CLI_VERSION',
  defaultValue: _defaultPackageVersion,
);

class A2uiCommandRunner extends CommandRunner<int> {
  final StringSink outSink;
  final StringSink errSink;
  final Analytics _analytics;

  String? _lastCommandName;
  CodegenLanguage? _lastCodegenLang;
  bool? _lastLintFatalWarnings;
  bool _skipCommandFinishedEvent = false;

  A2uiCommandRunner({StringSink? outSink, StringSink? errSink})
    : this._withAnalytics(
        const NoOpAnalytics(),
        outSink: outSink,
        errSink: errSink,
      );

  A2uiCommandRunner._withAnalytics(
    this._analytics, {
    StringSink? outSink,
    StringSink? errSink,
  }) : outSink = outSink ?? io.stdout,
       errSink = errSink ?? io.stderr,
       super(
         'a2ui',
         'A2UI CLI developer tool and typesafe component generator',
       ) {
    argParser
      ..addFlag(
        'version',
        abbr: 'v',
        negatable: false,
        help: 'Output the current version.',
      )
      ..addFlag(
        'suppress-analytics',
        negatable: false,
        help: 'Suppress usage analytics for this invocation.',
      )
      ..addFlag(
        'disable-analytics',
        negatable: false,
        help: 'Disable usage analytics and delete the local client id.',
      )
      ..addFlag(
        'enable-analytics',
        negatable: false,
        help: 'Enable usage analytics.',
      );
    addCommand(CodegenCommand(outSink: this.outSink, errSink: this.errSink));
    addCommand(LintCommand(outSink: this.outSink, errSink: this.errSink));
  }

  @override
  void printUsage() {
    outSink.writeln(usage);
  }

  @override
  Future<int?> runCommand(ArgResults topLevelResults) async {
    _lastCommandName = null;
    _lastCodegenLang = null;
    _lastLintFatalWarnings = null;
    _skipCommandFinishedEvent = false;

    if (topLevelResults['help'] == true) {
      _skipCommandFinishedEvent = true;
      return super.runCommand(topLevelResults);
    }

    // Toggle flags change the preference on their own and cannot be combined
    // with a command or other arguments. `--disable-analytics` wins when both
    // flags are given.
    final disableAnalytics = topLevelResults['disable-analytics'] == true;
    final enableAnalytics = topLevelResults['enable-analytics'] == true;
    if (disableAnalytics || enableAnalytics) {
      _skipCommandFinishedEvent = true;
      if (topLevelResults.command != null ||
          topLevelResults.rest.isNotEmpty ||
          topLevelResults['version'] == true) {
        final flag = disableAnalytics
            ? '--disable-analytics'
            : '--enable-analytics';
        usageException(
          '$flag cannot be used with a command or other arguments. '
          'Run "a2ui $flag" on its own, or pass --suppress-analytics to '
          'suppress analytics for a single run.',
        );
      }
      return _setAnalyticsEnabled(!disableAnalytics);
    }

    if (topLevelResults['version'] == true) {
      _skipCommandFinishedEvent = true;
      outSink.writeln(packageVersion);
      return 0;
    }

    final ArgResults? cmdResults = topLevelResults.command;
    if (cmdResults != null) {
      final String? cmdName = cmdResults.name;
      if (cmdName != null && commands.containsKey(cmdName)) {
        _lastCommandName = cmdName;
      }

      if (cmdName == 'help' || _hasHelpFlag(cmdResults)) {
        _skipCommandFinishedEvent = true;
      } else if (cmdName == 'codegen') {
        if (cmdResults.options.contains('lang')) {
          final Object? rawLang = cmdResults['lang'];
          if (rawLang is String) {
            _lastCodegenLang = CodegenLanguage.fromFlag(rawLang);
          }
        }
      } else if (cmdName == 'lint') {
        if (cmdResults.options.contains('fatal-warnings')) {
          final Object? rawFatal = cmdResults['fatal-warnings'];
          if (rawFatal is bool) {
            _lastLintFatalWarnings = rawFatal;
          }
        }
      }
    }

    return super.runCommand(topLevelResults);
  }

  Future<int> _setAnalyticsEnabled(bool enabled) async {
    final bool updated = await _analytics.setEnabled(enabled);
    if (!updated) {
      errSink.writeln(
        'Error: Could not update analytics preferences in the user state '
        'directory.',
      );
      return 1;
    }

    if (!_analytics.isConfigured) {
      outSink.writeln(
        'Preference saved. This build of the A2UI CLI has no analytics '
        'configured and never sends usage data.',
      );
      return 0;
    }

    if (enabled) {
      outSink.writeln('A2UI CLI usage analytics enabled.');
    } else {
      outSink.writeln('A2UI CLI usage analytics disabled.');
    }
    return 0;
  }

  static bool _hasHelpFlag(ArgResults results) {
    ArgResults? current = results;
    while (current != null) {
      if (current.options.contains('help') && current['help'] == true) {
        return true;
      }
      current = current.command;
    }
    return false;
  }
}

/// Runs the A2UI CLI with [args] and returns the process exit code.
///
/// Never sends analytics events.
Future<int> runCli(
  List<String> args, {
  StringSink? stdout,
  StringSink? stderr,
}) async {
  Analytics analytics;
  try {
    analytics = createCliAnalytics(
      args: args,
      measurementId: '',
      apiSecret: '',
    );
  } catch (_) {
    analytics = const NoOpAnalytics();
  }
  try {
    return await runCliWithAnalytics(
      args,
      stdout: stdout,
      stderr: stderr,
      analytics: analytics,
    );
  } finally {
    await analytics.close();
  }
}

/// Runs the A2UI CLI with [args] using [analytics] and returns the exit code.
///
/// The caller owns closing [analytics].
Future<int> runCliWithAnalytics(
  List<String> args, {
  StringSink? stdout,
  StringSink? stderr,
  required Analytics analytics,
}) async {
  final StringSink out = stdout ?? io.stdout;
  final StringSink err = stderr ?? io.stderr;
  final runner = A2uiCommandRunner._withAnalytics(
    analytics,
    outSink: out,
    errSink: err,
  );
  final stopwatch = Stopwatch()..start();

  var exitCode = 0;
  var shouldSendCommandEvent = false;
  String? exceptionType;
  String? exceptionFrame;
  if (args.isEmpty) {
    runner.printUsage();
    exitCode = 0;
  } else {
    shouldSendCommandEvent = true;
    try {
      final int? result = await runner.run(args);
      exitCode = result ?? 0;
    } on UsageException catch (e) {
      final RegExpMatch? unknownOpt = RegExp(
        r'Could not find an option named "([^"]+)"',
      ).firstMatch(e.message);
      final RegExpMatch? unknownFlag = RegExp(
        r'Could not find an option or flag "([^"]+)"',
      ).firstMatch(e.message);
      if (unknownOpt != null) {
        final String name = unknownOpt.group(1)!;
        final formatted = name.startsWith('-') ? name : '--$name';
        err.writeln("error: unknown option '$formatted'");
      } else if (unknownFlag != null) {
        final String name = unknownFlag.group(1)!;
        final formatted = name.startsWith('-') ? name : '-$name';
        err.writeln("error: unknown option '$formatted'");
      } else {
        err.writeln(e.message);
      }
      exitCode = 64;
    } catch (e, stackTrace) {
      if (e is ArgumentError) {
        err.writeln('Error: ${e.message}');
        exitCode = 64;
      } else {
        err.writeln('Error: $e');
        exitCode = 1;
        exceptionType = exceptionTypeLabel(e);
        exceptionFrame = exceptionFrameLabel(stackTrace);
        // An invalid catalog or a file system failure is the user's to fix.
        // Anything else is a bug in the CLI.
        if (e is! A2uiError && e is! io.IOException) {
          err
            ..writeln(stackTrace)
            ..writeln(
              'This is a bug in the A2UI CLI ($packageVersion). Please '
              'report it, with the output above, at:',
            )
            ..writeln(_issueTrackerUrl);
        }
      }
    }
  }

  stopwatch.stop();
  _finishAnalytics(
    analytics: analytics,
    runner: runner,
    args: args,
    errSink: err,
    exitCode: exitCode,
    durationMs: stopwatch.elapsedMilliseconds,
    shouldSendCommandEvent: shouldSendCommandEvent,
    exceptionType: exceptionType,
    exceptionFrame: exceptionFrame,
  );
  return exitCode;
}

void _finishAnalytics({
  required Analytics analytics,
  required A2uiCommandRunner runner,
  required List<String> args,
  required StringSink errSink,
  required int exitCode,
  required int durationMs,
  required bool shouldSendCommandEvent,
  String? exceptionType,
  String? exceptionFrame,
}) {
  try {
    if (shouldSendCommandEvent && !runner._skipCommandFinishedEvent) {
      final String command =
          runner._lastCommandName ??
          _resolveRegisteredCommandName(args, runner.commands.keys.toSet());
      analytics.send(
        CommandFinishedEvent(
          command: command,
          outcome: CommandOutcome.fromExitCode(exitCode),
          durationMs: durationMs,
          lang: command == 'codegen' ? runner._lastCodegenLang : null,
          fatalWarnings: command == 'lint'
              ? runner._lastLintFatalWarnings
              : null,
          exceptionType: exceptionType,
          exceptionFrame: exceptionFrame,
        ),
      );
    }

    if (analytics.shouldShowNotice && analytics.recordNoticeShown()) {
      errSink.writeln();
      errSink.writeln(analyticsFirstRunNotice);
    }
  } catch (_) {
    // Analytics must never alter command output or exit code.
  }
}

String _resolveRegisteredCommandName(
  List<String> args,
  Set<String> registeredCommands,
) {
  for (final arg in args) {
    if (arg == '--') {
      break;
    }
    if (arg.startsWith('-')) {
      continue;
    }
    return registeredCommands.contains(arg) ? arg : 'unknown';
  }
  return 'unknown';
}

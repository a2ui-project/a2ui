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
import 'dart:io' as io;

import 'package:args/args.dart';
import 'package:args/command_runner.dart';

import '../cli.dart';
import '../verifier/a2a_verifier_server.dart';
import '../verifier/inbound_schema_validator.dart';
import '../verifier/verifier_case.dart';
import '../verifier/verifier_engine.dart';
import '../verifier/verifier_loader.dart';
import '../verifier/verifier_report.dart';

const int _defaultInteractivePort = 10020;

/// Parent command grouping A2UI conformance verification subcommands.
class VerifyCommand extends Command<int> {
  /// Output sink for usage text.
  final StringSink outSink;

  /// Error sink for diagnostics.
  final StringSink errSink;

  @override
  final String name = 'verify';

  @override
  final String description =
      'Verifies A2UI implementations against protocol schemas and conformance '
      'suites.';

  /// Creates a [VerifyCommand].
  VerifyCommand({
    StringSink? outSink,
    StringSink? errSink,
    Future<void>? shutdownSignal,
    void Function(Uri baseUrl)? onServerStarted,
  }) : outSink = outSink ?? io.stdout,
       errSink = errSink ?? io.stderr {
    addSubcommand(
      VerifyClientCommand(
        outSink: this.outSink,
        errSink: this.errSink,
        shutdownSignal: shutdownSignal,
        onServerStarted: onServerStarted,
      ),
    );
  }

  @override
  void printUsage() {
    outSink.writeln(usage);
  }
}

/// Runs a standalone A2A v1.0 wire-level verifier server for A2UI clients.
class VerifyClientCommand extends Command<int> {
  /// Output sink for server status and summaries.
  final StringSink outSink;

  /// Error sink for CLI and runtime errors.
  final StringSink errSink;

  final Future<void>? _shutdownSignal;
  final void Function(Uri baseUrl)? _onServerStarted;

  @override
  final String name = 'client';

  @override
  final String description =
      'Starts an A2A v1.0 wire verifier server for interactive or CI client '
      'testing.';

  /// Creates a [VerifyClientCommand].
  VerifyClientCommand({
    StringSink? outSink,
    StringSink? errSink,
    this._shutdownSignal,
    this._onServerStarted,
  }) : outSink = outSink ?? io.stdout,
       errSink = errSink ?? io.stderr {
    argParser
      ..addOption(
        'host',
        defaultsTo: '127.0.0.1',
        help: 'Bind address for the verifier HTTP server.',
      )
      ..addOption(
        'port',
        help:
            'Listen port (defaults to $_defaultInteractivePort interactively, '
            'or 0 for an ephemeral port with --cmd).',
      )
      ..addMultiOption(
        'scenario',
        splitCommas: false,
        help: 'Exact conformance case name to select (repeatable).',
      )
      ..addOption(
        'mode',
        allowed: const <String>['all', 'auto', 'interactive'],
        defaultsTo: 'all',
        help: 'Filter selected cases by interaction mode.',
      )
      ..addOption(
        'suite',
        help:
            'Directory of conformance YAML files to load instead of the '
            'embedded v1.0 bundle.',
      )
      ..addOption(
        'cmd',
        help:
            'Shell command to execute while the server runs, with '
            'A2UI_VERIFIER_URL set in its environment.',
      )
      ..addOption(
        'timeout',
        defaultsTo: '120',
        help: 'Overall timeout in seconds for --cmd execution.',
      )
      ..addOption(
        'probe-timeout',
        defaultsTo: '5',
        help:
            'Seconds before an unanswered pending auto case is marked failed.',
      )
      ..addOption(
        'chunk-delay-ms',
        defaultsTo: '0',
        help: 'Delay in milliseconds between streamed SSE part groups.',
      )
      ..addOption(
        'report-json',
        help: 'File path where the final JSON report is written.',
      )
      ..addOption(
        'manifest-dir',
        help:
            'Directory where executed-case manifest JSONL (<harness>.jsonl) '
            'is written.',
      )
      ..addOption(
        'harness',
        defaultsTo: 'verify-client',
        help: 'Harness identifier recorded in emitted manifest JSONL lines.',
      );
  }

  @override
  void printUsage() {
    outSink.writeln(usage);
  }

  @override
  Future<int> run() async {
    final ArgResults parsed = argResults!;
    final _ParsedOptions? options = _parseOptions(parsed);
    if (options == null) return 64;

    final VerifierBundle bundle;
    final List<VerifierCase> allCases;
    try {
      bundle = options.suiteDir == null
          ? defaultVerifierBundle()
          : loadVerifierBundleFromDirectory(options.suiteDir!);
      allCases = loadVerifierCases(bundle);
    } on Object catch (error) {
      errSink.writeln('Error loading verifier suite: $error');
      return 1;
    }

    final knownNames = <String>{for (final c in allCases) c.name};
    for (final String name in options.scenarios) {
      if (!knownNames.contains(name)) {
        errSink.writeln(
          'Error: Unknown verifier case "$name". Run without --scenario to '
          'inspect available cases.',
        );
        return 64;
      }
    }
    final List<VerifierCase> selectedCases = selectVerifierCases(
      allCases,
      scenarioNames: options.scenarios,
      mode: options.mode,
    );

    final int runnableCount = selectedCases.where((c) => !c.isSkipped).length;
    if (runnableCount == 0) {
      errSink.writeln(
        'Error: no runnable cases matched the --scenario/--mode filter.',
      );
      return 64;
    }

    final engine = VerifierEngine(
      allCases: allCases,
      selectedCases: selectedCases,
      validator: InboundSchemaValidator.fromSchemaTexts(bundle.schemas),
      verifierVersion: packageVersion,
      probeTimeout: Duration(seconds: options.probeTimeoutSec),
      onLog: outSink.writeln,
    );
    final server = A2aVerifierServer(
      engine: engine,
      verifierVersion: packageVersion,
      host: options.host,
      port: options.port,
      chunkDelay: Duration(milliseconds: options.chunkDelayMs),
      onError: errSink.writeln,
    );

    final Uri baseUrl;
    try {
      baseUrl = await server.start();
    } on Object catch (error) {
      errSink.writeln(
        'Error starting verifier server on ${options.host}:${options.port}: '
        '$error',
      );
      return 1;
    }
    _onServerStarted?.call(baseUrl);

    var childExitCode = 0;
    var timedOut = false;
    var outputWriteFailed = false;
    try {
      if (options.cmd != null) {
        final ({int exitCode, bool timedOut}) result = await _runCommand(
          options.cmd!,
          baseUrl: baseUrl,
          timeout: Duration(seconds: options.timeoutSec),
        );
        childExitCode = result.exitCode;
        timedOut = result.timedOut;
      } else {
        _printInteractiveBanner(baseUrl, runnableCount, selectedCases.length);
        await _waitForShutdown();
      }
    } finally {
      final VerifierReport report = engine.finalize();
      outSink.write(formatVerifierReportSummary(report));
      outputWriteFailed = !_writeOutputs(options, report);
      await server.close(force: true);
    }

    if (outputWriteFailed) return 1;
    if (options.cmd == null) return 0;
    if (timedOut) {
      errSink.writeln(
        'Error: --cmd timed out after ${options.timeoutSec} second(s).',
      );
      return 1;
    }
    if (childExitCode != 0) {
      errSink.writeln('Error: --cmd exited with code $childExitCode.');
      return 1;
    }
    return engine.getReport().allPassed ? 0 : 1;
  }

  _ParsedOptions? _parseOptions(ArgResults parsed) {
    final String host = (parsed['host'] as String).trim();
    if (host.isEmpty) {
      errSink.writeln('Error: --host must not be empty.');
      return null;
    }
    final rawCmd = parsed['cmd'] as String?;
    if (rawCmd != null && rawCmd.trim().isEmpty) {
      errSink.writeln('Error: --cmd must not be empty.');
      return null;
    }
    final rawPort = parsed['port'] as String?;
    final int port;
    if (rawPort == null) {
      port = rawCmd == null ? _defaultInteractivePort : 0;
    } else {
      final int? maybePort = int.tryParse(rawPort);
      if (maybePort == null || maybePort < 0 || maybePort > 65535) {
        errSink.writeln(
          'Error: --port must be an integer between 0 and 65535, got "$rawPort".',
        );
        return null;
      }
      port = maybePort;
    }

    final int? timeoutSec = _parsePositiveInt(
      parsed['timeout'] as String,
      '--timeout',
    );
    if (timeoutSec == null) return null;
    final int? probeTimeoutSec = _parsePositiveInt(
      parsed['probe-timeout'] as String,
      '--probe-timeout',
    );
    if (probeTimeoutSec == null) return null;
    final rawDelay = parsed['chunk-delay-ms'] as String;
    final int? chunkDelayMs = int.tryParse(rawDelay);
    if (chunkDelayMs == null || chunkDelayMs < 0) {
      errSink.writeln(
        'Error: --chunk-delay-ms must be a non-negative integer, got '
        '"$rawDelay".',
      );
      return null;
    }

    final String harness = (parsed['harness'] as String).trim();
    if (harness.isEmpty ||
        harness.contains('/') ||
        harness.contains(r'\') ||
        harness == '.' ||
        harness == '..') {
      errSink.writeln(
        'Error: --harness must be a non-empty filename-safe identifier.',
      );
      return null;
    }

    final VerifierMode? mode = switch (parsed['mode'] as String) {
      'auto' => VerifierMode.auto,
      'interactive' => VerifierMode.interactive,
      _ => null,
    };

    return _ParsedOptions(
      host: host,
      port: port,
      scenarios: parsed['scenario'] as List<String>,
      mode: mode,
      suiteDir: parsed['suite'] as String?,
      cmd: rawCmd,
      timeoutSec: timeoutSec,
      probeTimeoutSec: probeTimeoutSec,
      chunkDelayMs: chunkDelayMs,
      reportJson: parsed['report-json'] as String?,
      manifestDir: parsed['manifest-dir'] as String?,
      harness: harness,
    );
  }

  int? _parsePositiveInt(String raw, String flag) {
    final int? value = int.tryParse(raw);
    if (value == null || value <= 0) {
      errSink.writeln('Error: $flag must be a positive integer, got "$raw".');
      return null;
    }
    return value;
  }

  Future<({int exitCode, bool timedOut})> _runCommand(
    String command, {
    required Uri baseUrl,
    required Duration timeout,
  }) async {
    final executable = io.Platform.isWindows ? 'cmd' : '/bin/sh';
    final arguments = io.Platform.isWindows
        ? <String>['/c', command]
        : <String>['-c', command];
    final io.Process process = await io.Process.start(
      executable,
      arguments,
      environment: <String, String>{'A2UI_VERIFIER_URL': baseUrl.toString()},
    );
    const decoder = Utf8Decoder(allowMalformed: true);
    final StreamSubscription<String> stdoutSub = decoder
        .bind(process.stdout)
        .listen(outSink.write, onError: (Object _) {});
    final StreamSubscription<String> stderrSub = decoder
        .bind(process.stderr)
        .listen(errSink.write, onError: (Object _) {});
    final Future<void> stdoutDone = stdoutSub.asFuture<void>();
    final Future<void> stderrDone = stderrSub.asFuture<void>();

    var timedOut = false;
    var exitCode = 1;
    try {
      exitCode = await process.exitCode.timeout(timeout);
    } on TimeoutException {
      timedOut = true;
      process.kill();
      try {
        await process.exitCode.timeout(const Duration(seconds: 2));
      } on TimeoutException {
        if (!io.Platform.isWindows) {
          process.kill(io.ProcessSignal.sigkill);
          await process.exitCode
              .timeout(const Duration(seconds: 1))
              .catchError((Object _) => -1);
        }
      }
    } finally {
      // Cancel rather than wait forever if a timed-out shell left a grandchild
      // holding stdout/stderr descriptors open.
      if (timedOut) {
        await stdoutSub.cancel();
        await stderrSub.cancel();
      } else {
        await Future.wait<void>(<Future<void>>[
          stdoutDone.catchError((Object _) {}),
          stderrDone.catchError((Object _) {}),
        ]).timeout(
          const Duration(seconds: 2),
          onTimeout: () async {
            await stdoutSub.cancel();
            await stderrSub.cancel();
            return const <void>[];
          },
        );
      }
    }
    return (exitCode: exitCode, timedOut: timedOut);
  }

  Future<void> _waitForShutdown() async {
    final Future<void>? injected = _shutdownSignal;
    if (injected != null) {
      await injected;
      return;
    }
    final completer = Completer<void>();
    void trigger(io.ProcessSignal _) {
      if (!completer.isCompleted) completer.complete();
    }

    final StreamSubscription<io.ProcessSignal> sigintSub = io
        .ProcessSignal
        .sigint
        .watch()
        .listen(trigger);
    final StreamSubscription<io.ProcessSignal>? sigtermSub =
        io.Platform.isWindows
        ? null
        : io.ProcessSignal.sigterm.watch().listen(trigger);
    try {
      await completer.future;
    } finally {
      await sigintSub.cancel();
      await sigtermSub?.cancel();
    }
  }

  bool _writeOutputs(_ParsedOptions options, VerifierReport report) {
    var ok = true;
    if (options.reportJson case final String path) {
      try {
        writeVerifierReportJson(path, report);
      } on Object catch (error) {
        errSink.writeln('Error writing report JSON to $path: $error');
        ok = false;
      }
    }
    if (options.manifestDir case final String dir) {
      try {
        writeVerifierManifestJsonl(
          manifestDir: dir,
          harness: options.harness,
          report: report,
        );
      } on Object catch (error) {
        errSink.writeln('Error writing manifest to $dir: $error');
        ok = false;
      }
    }
    return ok;
  }

  void _printInteractiveBanner(Uri baseUrl, int runnable, int selectedTotal) {
    outSink
      ..writeln(
        'A2UI v$verifierProtocolVersion client verifier listening at $baseUrl',
      )
      ..writeln(
        '  Agent card: ${baseUrl.resolve('.well-known/agent-card.json')}',
      )
      ..writeln(
        '  Scenarios:  ${baseUrl.resolve('verify/scenarios')} ($runnable runnable / $selectedTotal selected)',
      )
      ..writeln('  Report:     ${baseUrl.resolve('verify/report')}')
      ..writeln('  Reset:      POST ${baseUrl.resolve('verify/reset')}')
      ..writeln(
        'Chat commands: list, run auto, run <name>, next, status (Ctrl-C to stop).',
      );
  }
}

final class _ParsedOptions {
  final String host;
  final int port;
  final List<String> scenarios;
  final VerifierMode? mode;
  final String? suiteDir;
  final String? cmd;
  final int timeoutSec;
  final int probeTimeoutSec;
  final int chunkDelayMs;
  final String? reportJson;
  final String? manifestDir;
  final String harness;

  const _ParsedOptions({
    required this.host,
    required this.port,
    required this.scenarios,
    required this.mode,
    required this.suiteDir,
    required this.cmd,
    required this.timeoutSec,
    required this.probeTimeoutSec,
    required this.chunkDelayMs,
    required this.reportJson,
    required this.manifestDir,
    required this.harness,
  });
}
